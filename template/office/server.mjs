#!/usr/bin/env node
// Virtual Office server — local only (127.0.0.1), zero npm deps, Node >= 18.
//   node office/server.mjs [--workspace <agents-workflow root>] [--port 4777] [--no-codex]
//   (normally started with `aw office`)
// "API" here = local UI plumbing, NOT a paid model API. Agents run only through subscription CLIs.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { CODE_DIR, requireWorkspace, officePaths, ensureDir, ensureGitignore, readJson, writeJson, parseArgs, loadConfig, workspaceLang, ENGINES, ROLE_INFO, workspaceInfo } from './lib/paths.mjs';
import { roster as loadTeam, kindOf, ORCHESTRATOR } from './lib/team.mjs';
import { resumeInfo, isRunning, SessionError, START_SKILL, END_SKILL } from './lib/sessions.mjs';
import { createWorld } from './lib/world.mjs';
import { hasSkill, listSkills, SKILL_DIRS } from './lib/skills.mjs';
import { createViewCache } from './lib/viewcache.mjs';
import { configuredFont, fontState } from './lib/fonts.mjs';
import { appendEvent, readEvents, tailEvents, compactEvents, pathRoots, scrubEventPaths } from './lib/events.mjs';
import { scrubPaths } from './lib/redact.mjs';
import { mergePersistedLimits } from './lib/limits.mjs';
import { reduce } from './lib/reducer.mjs';
import { writeHandoff, ensureNotes } from './lib/handoff.mjs';
import { ledgerView } from './lib/ledger.mjs';
import { deriveTasks } from './lib/tasks.mjs';
import { taskLogPath } from './lib/tasklog.mjs';
import { createCodexWatcher } from './lib/codex-watch.mjs';
import { permissionsFor, checkSubscriptionLoginAsync } from './lib/engines.mjs';
import { mediaConfig, mediaKey, findUpload, cleanUploads, uploadUrl, fileUrl, verifyMedia, resolveMediaFile, allowedRoots, MediaError, UPLOAD_ID_RE, downloadUrl, uploadDownloadUrl, resolveDownload, readNoFollow, attachmentDisposition, unb64 } from './lib/media.mjs';
import { accessRoots, foldersView, extraFolders, FolderError, homeDir } from './lib/folders.mjs';
import { mergedFolders } from './lib/workspace.mjs';
import { officeToken, stateDirFor } from './lib/fullaccess.mjs';
import { readThreads, threadsDir, externalSessions, EXT_SESSION_RE, threadKey } from './lib/threads.mjs';
import { readPage, readSince, peekTitles, TranscriptError, PAGE_ITEMS } from './lib/transcript.mjs';
import { codexHomeDir, isThreadImagePath } from './lib/codex-images.mjs';

const HOST = '127.0.0.1';
const WEB_DIR = path.join(CODE_DIR, 'web');
const MAX_BODY = 64 * 1024;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};


// state.roles[] — the roster (lib/roster.mjs via lib/team.mjs) + what each role may do in the console.
// `permissions` stays { work, plan } (console permission sets, as before round 8); the roster's permission
// kind is `kind`. GET /api/roster returns the roster entries unchanged (contract D shape).
// eslint-disable-next-line no-unused-vars
const publicPermissions = ({ claudeAllowed, claudeDisallowed, ...shape }) => shape;
const rolesRoster = (root) =>
  loadTeam(root).roles.map((r) => {
    const kind = r.permissions || kindOf(root, r.id);
    // the public state carries the permission SHAPE only. The enforced rule lists (claudeAllowed /
    // claudeDisallowed: absolute paths, one deny rule per git dir found by a walk of every writable folder) are built
    // where a run starts (lib/engines.mjs), never here — they were ~1 MB of the payload and seconds of fs walking.
    const work = publicPermissions(permissionsFor(r.id, 'work', kind));
    return {
      id: r.id, name: r.name, name_en: r.name_en, en: r.name_en, job: ROLE_INFO[r.id]?.job || '', match: r.match, room: r.room, kind,
      sprite: r.sprite, accessory: r.accessory, builtin: r.builtin, source: r.source, access: work.access, roam: r.roam !== false,
      permissions: { work, plan: publicPermissions(permissionsFor(r.id, 'plan', kind)) },
    };
  });

// warmLogin: probe both CLI logins in the background at startup, so the first chat / request hits the cache.
export const startServer = async ({ workspace, port, token = crypto.randomBytes(24).toString('hex'), watchCodex = true, quiet = false, chatOptions = {}, warmLogin = false } = {}) => {
  const root = requireWorkspace(workspace); // refuses to fall back to the package's template/ folder
  const loginCheck = chatOptions.loginCheck || checkSubscriptionLoginAsync;
  const p = officePaths(root);
  const config = loadConfig(root);
  const lang = workspaceLang(root, config);
  const media = mediaConfig(config);
  const idleMs = Math.round(Number(chatOptions.externalIdleMs) > 0 ? Number(chatOptions.externalIdleMs) : config.externalIdleMinutes * 60000);
  ensureDir(p.context);
  ensureGitignore(root);
  ensureNotes(root);
  compactEvents(root);
  // retention: attached images older than media.retentionDays (default 14, 0 = keep) go at every start
  if (media.retentionDays > 0) {
    try {
      cleanUploads(root, { olderThanMs: media.retentionDays * 86400000 });
    } catch {
      /* best effort */
    }
  }
  const mkey = mediaKey(token);
  const signOpts = { ttlSeconds: media.urlTtlSeconds };
  const sign = (kind, ref) => (kind === 'upload' ? uploadUrl(mkey, ref, signOpts) : kind === 'upload-file' ? uploadDownloadUrl(mkey, ref, signOpts) : kind === 'download' ? downloadUrl(mkey, ref, signOpts) : fileUrl(mkey, ref, signOpts));
  // round 11: previews / downloads may come from any READABLE root (workspace + office/config.json extraFolders)
  const mediaRoots = () => {
    try {
      return accessRoots(root, null, { home }).read;
    } catch {
      return allowedRoots(workspaceInfo(root).folders);
    }
  };
  const home = chatOptions.home || homeDir();
  // kill-tree options (tests pass a mocked platform / kill)
  const treeOpts = { platform: chatOptions.platform || process.platform, ...(chatOptions.kill ? { kill: chatOptions.kill } : {}), ...(chatOptions.taskkill ? { taskkill: chatOptions.taskkill } : {}) };

  // ---- in-memory state ----------------------------------------------------------------------
  let events = readEvents(root, { limit: 5000 });
  let offset = 0;
  try {
    offset = fs.statSync(p.events).size;
  } catch {
    offset = 0;
  }
  let handoff = { updatedAt: null, markdown: '' };
  const clients = new Set();

  // dispatch budget (spawn.mjs ledger) → view; re-derived only when the ledger file changes
  let view = ledgerView(root);
  let ledgerSig = '';
  const fileSig = (f) => {
    try {
      const st = fs.statSync(f);
      return `${st.size}:${st.mtimeMs}`;
    } catch {
      return '-';
    }
  };

  const pidAlive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return err.code === 'EPERM';
    }
  };
  const registry = () => {
    const reg = readJson(p.agents, {});
    let dirty = false;
    for (const a of Object.values(reg)) {
      if (a.status === 'running' && a.pid) {
        a.alive = pidAlive(a.pid);
        if (!a.alive) { a.status = 'lost'; dirty = true; }
      }
    }
    if (dirty) try { writeJson(p.agents, reg); } catch { /* best effort */ }
    return reg;
  };

  // r19: the thread index (lib/threads.mjs), re-read only when its folder changes
  let threadCache = { sig: '', map: new Map() };
  const threadIndex = () => {
    const sig = fileSig(threadsDir(root));
    if (sig !== threadCache.sig) threadCache = { sig, map: readThreads(root) };
    return threadCache.map;
  };
  const transcriptOpts = { home, ttlMs: chatOptions.peekTtlMs ?? 5000, ...(chatOptions.codexHome ? { codexSessions: path.join(chatOptions.codexHome, 'sessions') } : {}) };
  // full reducer output (agents with feed/files/media) + sessions + seats
  let lastSeats = null;
  const world = createWorld(root, config);
  let scrubCache = { at: 0, opts: null };
  const scrubOpts = (now) => {
    if (!scrubCache.opts || now - scrubCache.at > 5000) scrubCache = { at: now, opts: { roots: pathRoots(root), home } };
    return scrubCache.opts;
  };
  const snapshot = (now = Date.now()) => {
    const merged = events;
    const reg = registry();
    const r = reduce(merged, { now, registry: reg });
    // r21 (r21 QA): task / report also come from the spawn registry, chat titles and older logs —
    // the same path rule as event ingestion, once more on the way out (no absolute path in /api/state)
    const po = scrubOpts(now);
    for (const a of r.agents) {
      if (a.task) a.task = scrubPaths(a.task, po);
      if (a.report) a.report = scrubPaths(a.report, po);
      if (a.activity) a.activity = scrubPaths(a.activity, po);
      for (const f of a.feed || []) if (typeof f.text === 'string') f.text = scrubPaths(f.text, po);
    }
    r.timeline = r.timeline.map((ev) => scrubEventPaths({ ...ev, detail: { ...(ev.detail || {}) } }, po));
    // r19: VS Code / terminal / Codex sessions outside the console → their own session records (one per thread)
    const threads = threadIndex();
    const titles = new Map();
    for (const a of r.agents) {
      if (a.sessionId || a.parentAgentId || a.role !== ORCHESTRATOR || !a.threadId) continue;
      const rec = threads.get(threadKey(a.engine, a.threadId));
      const t = rec ? peekTitles(rec, transcriptOpts) : null;
      if (t && (t.explicit || t.ai)) titles.set(`ext-${a.engine === 'codex' ? 'codex' : 'claude'}-${a.threadId}`, t);
    }
    const external = externalSessions(r.agents, { now, idleMs, threads, titles });
    const sessions = [...external];
    const team = loadTeam(root);
    for (const a of r.agents) a.stop = stopInfo(a, reg);
    // round 12: the last seats are remembered so a visitor keeps its seat (same as web/seats.js `prev`)
    // r20: the world (classic map | v2 S/M/L) picks the room capacities; v2 sizes itself from this demand (lib/world.mjs)
    const { seats, layout } = world.seats({ agents: r.agents, sessions, roles: team.roles, now, roomByTask: config.roomByTask !== false, prev: lastSeats, bossSeats: config.bossSeats });
    lastSeats = seats;
    return { ...r, limits: mergePersistedLimits(r.limits, root, now), sessions, seats, layout, team, reg, threads };
  };
  // Stop semantics per delegation path (contract C)
  const stopInfo = (a, reg) => {
    const running = isRunning(a);
    if (a.via === 'subagent') return { supported: false, reason: 'subagent' }; // Native helpers have no separate Office process handle.
    if (!running) return { supported: false, reason: 'not_running' };
    const entry = reg[a.agentId];
    if (entry && entry.pid && entry.status === 'running') return { supported: true, how: 'process' };
    return { supported: false, reason: 'no_process' };
  };
  const lite = (a) => {
    const { feed, files, media, firstPrompt, liveTitle, ...rest } = a;
    return { ...rest, feed: feed.slice(-3), filesCount: files.length, mediaCount: media.length };
  };
  const gaugeOf = (_limits, _now) => ({ claude: 'shown', claudeReason: null, codex: 'shown' });
  // the parts of /api/state that depend on the workspace's CONFIGURATION, not on what the agents do — roles with
  // their permission sets (a git-dir walk over every writable folder, per role and mode), the folder list (realpath /
  // exists per folder), skills (a scan per engine), the font. They used to be rebuilt on every request and every SSE
  // tick (seconds on a Windows workspace with ~40 project folders). Re-derived when a config file changes, else at most
  // every 60 s in the background (stale-while-revalidate; lib/viewcache.mjs).
  let wsFileSeen = null; // the .code-workspace path the last compute found (a new one changes the parent folder's mtime)
  // a directory's mtime only changes on add/remove — stat each roster file too so an in-place edit (e.g. a persona's
  // `permissions:`) is picked up on the next request, not after the TTL
  const rosterFiles = () => {
    const out = [];
    for (const d of [path.join(root, 'persona'), path.join(root, '.claude', 'agents'), path.join(root, '.agents', 'agents')]) {
      try {
        for (const n of fs.readdirSync(d)) if (n.endsWith('.md')) out.push(path.join(d, n));
      } catch {
        /* missing dir */
      }
    }
    return out;
  };
  const staticSig = () => {
    return [p.config, wsFileSeen, path.dirname(root), path.join(root, 'persona'), path.join(root, '.claude', 'agents'), path.join(root, '.agents', 'agents'), path.join(root, SKILL_DIRS.claude), path.join(root, SKILL_DIRS.codex), ...rosterFiles()].map((f) => (f ? fileSig(f) : '-')).join('|');
  };
  const staticView = createViewCache({
    sig: staticSig,
    compute: () =>
      (() => {
        const t = loadTeam(root);
        wsFileSeen = workspaceInfo(root).file;
        const extra = extraFolders(root, null, { home });
        let merged = [];
        try {
          merged = mergedFolders(root, { home }).folders;
        } catch {
          merged = [];
        }
        return {
          roles: rolesRoster(root),
          rosterWarnings: t.warnings.slice(0, 20),
          skills: { sessionStart: { claude: hasSkill(root, 'claude', START_SKILL), codex: hasSkill(root, 'codex', START_SKILL) }, sessionEnd: { claude: hasSkill(root, 'claude', END_SKILL), codex: hasSkill(root, 'codex', END_SKILL) } },
          ui: { lang, font: fontState(configuredFont(root, config)) },
          // round 14: `list` = the merged list (no absolute paths in the public state: display only)
          folders: { extra: extra.map(({ display, mode, ok }) => ({ display, mode, ok })), count: extra.length, list: merged.map(({ name, display, inVSCode, access, builtin, ok }) => ({ name, display, inVSCode, access, builtin, ok })) },
        };
      })(),
    ttlMs: chatOptions.staticTtlMs || 60000,
  });
  const buildState = () => {
    const now = Date.now();
    const { agents, limits, timeline, sessions, seats, layout } = snapshot(now);
    const st = staticView.get();
    return {
      workspace: path.basename(path.dirname(root)) || path.basename(root),
      now: new Date(now).toISOString(),
      gauge: gaugeOf(limits, now),
      roles: st.roles,
      rosterWarnings: st.rosterWarnings,
      agents: agents.map(lite),
      sessions: sessions.map(({ team: t, threadId, ...x }) => ({ ...x, teamCount: agents.filter((a) => a.sessionId === x.sessionId && a.agentId !== x.agentId).length, runningCount: agents.filter((a) => a.sessionId === x.sessionId && a.agentId !== x.agentId && isRunning(a)).length })),
      seats,
      layout,
      limits,
      handoff,
      timeline,
      budget: view.budget,
      // Both engines can delegate to native subagents.
      delegation: { claude: true, codex: true },
      skills: st.skills,
      ui: st.ui,
      media: { maxUploadBytes: media.maxUploadBytes, maxAttachments: media.maxAttachments, types: ['*'], imageTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] },
      folders: st.folders,
    };
  };

  const regenHandoff = () => {
    try {
      const res = writeHandoff(root, { events: [...events], registry: readJson(p.agents, {}) });
      handoff = { updatedAt: res.updatedAt, markdown: res.markdown };
    } catch (err) {
      if (!quiet) console.error(`handoff regen failed: ${err.message}`);
    }
  };
  regenHandoff();

  // ---- SSE broadcast (state ≤ 1/sec) ---------------------------------------------------------
  const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  let stateTimer = null;
  let lastStateAt = 0;
  const scheduleState = () => {
    if (stateTimer) return;
    const wait = Math.max(0, 1000 - (Date.now() - lastStateAt));
    stateTimer = setTimeout(() => {
      stateTimer = null;
      lastStateAt = Date.now();
      if (!clients.size) return;
      const st = buildState();
      for (const c of clients) send(c, 'state', st);
    }, wait);
  };
  let handoffTimer = null;
  const scheduleHandoff = () => {
    clearTimeout(handoffTimer);
    handoffTimer = setTimeout(() => {
      regenHandoff();
      scheduleState();
    }, 3000);
  };

  const broadcast = (list) => {
    for (const ev of list) for (const c of clients) send(c, 'evt', ev);
  };
  // tokenClients: tabs connected with the office token — used for transcript watcher hello events
  const tokenClients = new Set();
  const ingest = (newEvents) => {
    if (!newEvents.length) return;
    events.push(...newEvents);
    if (events.length > 6000) events = events.slice(-5000);
    broadcast(newEvents);
    scheduleState();
    scheduleHandoff();
  };
  const pollEvents = () => {
    try {
      const r = tailEvents(root, offset);
      offset = r.offset;
      ingest(r.events);
    } catch {
      /* keep serving */
    }
  };
  const pollLedger = (force = false) => {
    const sig = fileSig(p.ledger);
    if (!force && sig === ledgerSig) return;
    ledgerSig = sig;
    try {
      view = ledgerView(root);
      scheduleState();
      scheduleHandoff();
    } catch {
      /* keep serving */
    }
  };
  pollLedger(true);
  // ---- task map (GET /api/tasks): derived from projects/task-log.jsonl + the ledger, re-derived only when either
  // file's size/mtime changes; SSE `tasks` = a content-free "changed" ping (the data itself needs the token)
  const taskSig = () => `${fileSig(taskLogPath(root))}#${fileSig(p.ledger)}`;
  let tasksCache = { sig: null, data: null, text: null, gz: null };
  const tasksView = () => {
    const sig = taskSig();
    if (tasksCache.sig !== sig || !tasksCache.data) tasksCache = { sig, data: { ...deriveTasks(root, { home }), sig }, text: null, gz: null };
    return tasksCache.data;
  };
  // the serialized (and gzipped) body is kept per sig: re-stringifying MBs on every GET is the heavy part once derived
  const tasksBody = (data) => {
    if (!tasksCache.text || tasksCache.data !== data) tasksCache.text = JSON.stringify({ ok: true, ...data });
    return tasksCache;
  };
  let tasksPingSig = taskSig();
  const pollTasks = () => {
    const sig = taskSig();
    if (sig === tasksPingSig) return;
    tasksPingSig = sig;
    for (const c of clients) send(c, 'tasks', { sig, at: new Date().toISOString() });
  };
  const pollTimer = setInterval(() => {
    pollEvents();
    pollLedger();
    pollTasks();
  }, 500);
  let watcher = null;
  try {
    watcher = fs.watch(path.dirname(p.events), { persistent: false }, () => pollEvents());
  } catch {
    /* polling is enough */
  }

  const codex = createCodexWatcher(root); // also ingests queued notify when rollout following is disabled
  const pollCodex = () => codex.tick({ rollouts: watchCodex });
  const codexTimer = setInterval(pollCodex, 3000);
  pollCodex();
  const heartbeat = setInterval(() => {
    for (const c of clients) c.write(': ping\n\n');
    scheduleState(); // keep time-derived statuses (idle after 90s) fresh
  }, 15000);

  // GET /api/sessions — every session + its team (ended: the snapshot kept at the end; otherwise live).
  const sessionsWithTeams = () => {
    const snap = snapshot();
    return snap.sessions.map((x) => ({ ...x, team: x.team || [] }));
  };

  // ---- r19: transcript reader (read-only; server-side index only; never in events.jsonl / the public state) ----------
  const codexHome = chatOptions.codexHome || codexHomeDir({ home });
  const readerCtx = {
    root,
    home,
    // a Codex image_gen savedPath → bytes, only for THIS thread's generated_images folder (lib/codex-images.mjs rules)
    imageFile: (threadId, p0) => (isThreadImagePath(codexHome, threadId, p0) ? readNoFollow(p0, 1536 * 1024) : null),
  };
  // { agent } or { session } → the thread record (or null). Only ids the current snapshot knows (workspace scope).
  const threadFor = ({ agent, session }, snap = snapshot()) => {
    const threads = snap.threads;
    if (typeof session === 'string' && session) {
      const m = EXT_SESSION_RE.exec(session);
      if (m) return snap.sessions.some((x) => x.sessionId === session) ? threads.get(threadKey(m[1], m[2])) || null : null;
      const ses = snap.sessions.find((x) => x.sessionId === session);
      if (!ses || !ses.agentId) return null;
      agent = ses.agentId;
    }
    if (typeof agent !== 'string' || !agent) return null;
    const a = snap.agents.find((x) => x.agentId === agent);
    if (!a) return null;
    let best = null;
    for (const r of threads.values()) if (r.agentId === agent && (!best || String(r.updatedAt) > String(best.updatedAt))) best = r;
    if (!best && a.threadId) best = threads.get(threadKey(a.engine, a.threadId)) || null;
    return best;
  };
  const transcriptPage = (q) => {
    const rec = threadFor(q);
    if (!rec) throw new TranscriptError(404, 'no_transcript', 'no transcript for this cat');
    const limit = Math.max(10, Math.min(200, Number(q.limit) || PAGE_ITEMS));
    const page = readPage(rec, { before: q.before === undefined || q.before === null || q.before === '' ? null : Number(q.before), limit, ctx: readerCtx, ...transcriptOpts });
    return { key: threadKey(rec.engine, rec.threadId), engine: rec.engine, nested: Boolean(rec.parentThreadId), ...page };
  };
  // live tail over the EXISTING /api/events stream (no extra EventSource): a token tab gets `hello {client}`, then
  // POST /api/transcript/watch { client, agent|session, offset, ino } → `transcript` events with new items for that tab
  const watchers = new Map(); // client id → { res, rec, key, cursor }
  const pollTranscripts = () => {
    for (const [id, w] of watchers) {
      if (!w.rec) continue;
      try {
        const r = readSince(w.rec, w.cursor, { ctx: readerCtx, ...transcriptOpts });
        w.cursor = r.cursor;
        if (r.reset || r.items.length) send(w.res, 'transcript', { key: w.key, items: r.items, reset: r.reset, offset: r.cursor.offset });
      } catch {
        send(w.res, 'transcript', { key: w.key, items: [], gone: true });
        w.rec = null;
      }
      if (!clients.has(w.res)) watchers.delete(id);
    }
  };
  const transcriptTimer = setInterval(pollTranscripts, 1000);
  transcriptTimer.unref?.();

  // GET /api/agent/:id — the teammate drawer (signed media URLs; never raw text)
  const agentDetail = (agentId) => {
    const snap = snapshot();
    const a = snap.agents.find((x) => x.agentId === agentId);
    if (!a) throw new SessionError(404, 'unknown_agent', 'unknown agent');
    const roots = mediaRoots();
    const signed = (rel) => {
      try {
        resolveMediaFile(root, rel, roots, { maxBytes: media.maxServeBytes });
        return sign('file', rel);
      } catch {
        return null;
      }
    };
    const out = [];
    const seen = new Set();
    const add = (m) => {
      if (m.path && seen.has(m.path)) return;
      if (m.path) seen.add(m.path);
      out.push(m);
    };
    for (const m of a.media) add({ path: m.path, ext: m.ext, ts: m.ts, url: m.path ? signed(m.path) : null });
    const parent = a.parentAgentId ? snap.agents.find((x) => x.agentId === a.parentAgentId) : null;
    const session = a.sessionId ? snap.sessions.find((x) => x.sessionId === a.sessionId) : null;
    return {
      ...a,
      liveTitle: undefined, // v1.8.1: the session title source (= session.titleFull), not an agent field
      media: out.filter((m) => !m.path || m.url),
      parent: parent ? { agentId: parent.agentId, role: parent.role, engine: parent.engine } : a.parentAgentId ? { agentId: a.parentAgentId } : null,
      session: session ? { sessionId: session.sessionId, title: session.title, titleFull: session.titleFull || session.title, state: session.state, engine: session.engine, source: session.source || null, external: Boolean(session.external), createdAt: session.createdAt || null } : null,
      transcript: Boolean(threadFor({ agent: agentId }, snap)),
      chatId: null,
      ...resumeInfo(a, null, isRunning(a)), // { resumable, resumeReason }
      injectable: false, // a running headless agent cannot take new messages (contract C)
    };
  };
  if (warmLogin) for (const engine of ENGINES) loginCheck(engine, root).catch?.(() => {}); // background, never awaited

  // ---- HTTP ---------------------------------------------------------------------------------
  let actualPort = port;
  const allowedHosts = () => [`${HOST}:${actualPort}`, `localhost:${actualPort}`];
  const json = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  // the two big GETs (state ~200 KB, tasks up to MBs) are sent gzip-compressed when the client accepts it
  // (every browser does; the loopback cost is a few ms, but a remote-desktop / VPN / antivirus-scanned Windows
  // loopback is not free). `body` is a string or a Buffer; `gz` (optional) a cached gzip of it.
  const wantsGzip = (req) => /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
  const sendJsonText = (req, res, code, text, cachedGz = null) => {
    const head = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', vary: 'Accept-Encoding' };
    if (text.length < 1024 || !wantsGzip(req)) {
      res.writeHead(code, head);
      res.end(text);
      return undefined;
    }
    const done = (gz) => {
      res.writeHead(code, { ...head, 'content-encoding': 'gzip', 'content-length': gz.length });
      res.end(gz);
    };
    if (cachedGz) return done(cachedGz);
    zlib.gzip(text, { level: 1 }, (err, gz) => {
      if (err) {
        res.writeHead(code, head);
        res.end(text);
      } else done(gz);
    });
    return undefined;
  };
  const readBody = (req) =>
    new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          // Stop reading but keep the socket: the handler answers 413 first, then closes the connection.
          req.removeAllListeners('data');
          req.pause();
          reject(Object.assign(new Error('body too large'), { status: 413, closeAfter: true }));
        } else chunks.push(c);
      });
      req.on('end', () => {
        try {
          resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
        } catch {
          reject(Object.assign(new Error('invalid JSON'), { status: 400 }));
        }
      });
      req.on('error', reject);
    });

  const tokenOk = (t) => {
    const s = String(t || '');
    return s.length === token.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(token));
  };
  // POSTs (and private GETs) need the token; a browser Origin, when sent, must be our own.
  const authorize = (req, url) => {
    if (!tokenOk(req.headers['x-office-token'] || (req.method === 'GET' ? url.searchParams.get('token') : ''))) return 'missing or wrong X-Office-Token';
    const origin = req.headers.origin;
    if (origin && !allowedHosts().map((h) => `http://${h}`).includes(origin)) return `origin ${origin} not allowed`;
    return null;
  };

  const serveStatic = (req, res, urlPath) => {
    let rel;
    try {
      rel = decodeURIComponent(urlPath);
    } catch {
      return json(res, 400, { error: 'bad path' });
    }
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.resolve(WEB_DIR, `.${rel}`);
    if (!file.startsWith(WEB_DIR + path.sep)) return json(res, 403, { error: 'forbidden' });
    fs.readFile(file, (err, data) => {
      if (err) return json(res, 404, { error: 'not found' });
      const type = MIME[path.extname(file)] || 'application/octet-stream';
      let body = data;
      if (path.basename(file) === 'index.html') {
        // Same-origin pages can read the token; cross-origin pages cannot (no CORS headers are ever sent).
        const meta = `<meta name="office-token" content="${token}">`;
        const html = data.toString('utf8');
        body = html.includes('</head>') ? html.replace('</head>', `${meta}\n</head>`) : `${meta}\n${html}`;
      }
      res.writeHead(200, {
        'content-type': type,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'",
      });
      res.end(body);
    });
  };

  // GET /fonts/custom.<ext> — only the ONE configured font file; anything else under /fonts/ is 404.
  // The name is compared literally (no decoding, no path joins from the URL) → no traversal, no listing.
  const serveFont = (req, res, route) => {
    const font = configuredFont(root, config);
    if (!font || route !== `/fonts/${font.file}`) return json(res, 404, { error: 'not found' });
    const etag = `"${font.size.toString(16)}-${Math.floor(font.mtimeMs).toString(16)}"`;
    const head = { 'content-type': font.mime, 'cache-control': 'private, no-cache', etag, 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin' };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, head);
      return res.end();
    }
    fs.readFile(font.path, (err, data) => {
      if (err) return json(res, 404, { error: 'not found' });
      res.writeHead(200, { ...head, 'content-length': data.length });
      res.end(data);
    });
    return undefined;
  };

  // GET /media/upload/<id>?exp&sig  ·  GET /media/file?path=<rel>&exp&sig
  // Authorised by the HMAC signature (works in <img src>) or by the X-Office-Token header. Images only,
  // inside the workspace folders only (realpath), never a listing; bytes re-sniffed on every request.
  const serveMedia = (req, res, url, route) => {
    let target;
    let kind;
    let ref;
    const headerOk = tokenOk(req.headers['x-office-token']);
    const origin = req.headers.origin;
    if (origin && !allowedHosts().map((h) => `http://${h}`).includes(origin)) return json(res, 403, { error: 'origin not allowed' });
    try {
      if (route.startsWith('/media/upload/')) {
        kind = 'u';
        ref = route.slice('/media/upload/'.length);
        if (!UPLOAD_ID_RE.test(ref)) return json(res, 404, { error: 'not found' });
      } else if (route === '/media/file') {
        kind = 'f';
        ref = url.searchParams.get('path') || '';
      } else return json(res, 404, { error: 'not found' });
      if (!headerOk && !verifyMedia(mkey, kind, ref, url.searchParams.get('exp'), url.searchParams.get('sig'))) return json(res, 403, { error: 'link expired or invalid — reload the console' });
      if (kind === 'u') {
        const u = findUpload(root, ref);
        if (!u) return json(res, 404, { error: 'not found' });
        target = resolveMediaFile(root, path.relative(path.dirname(root), u.file), [fs.realpathSync(path.dirname(u.file))], { maxBytes: media.maxUploadBytes });
      } else target = resolveMediaFile(root, ref, mediaRoots(), { maxBytes: media.maxServeBytes });
    } catch (err) {
      if (err instanceof MediaError) return json(res, err.status === 400 ? 400 : 404, { error: err.status === 403 ? 'not found' : err.message });
      return json(res, 404, { error: 'not found' });
    }
    // Read through an fd opened without following a symlink, re-checked with fstat: a file swapped for a
    // symlink (or grown past the cap) after the checks above is still refused.
    let data;
    try {
      const fd = fs.openSync(target.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      try {
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.size > (kind === 'u' ? media.maxUploadBytes : media.maxServeBytes)) throw new Error('changed');
        data = Buffer.alloc(st.size);
        let off = 0;
        while (off < st.size) {
          const n = fs.readSync(fd, data, off, st.size - off, off);
          if (!n) break;
          off += n;
        }
        data = data.subarray(0, off);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return json(res, 404, { error: 'not found' });
    }
    res.writeHead(200, {
      'content-type': target.mime,
      'content-length': data.length,
      'cache-control': 'private, max-age=300',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cross-origin-resource-policy': 'same-origin',
      'referrer-policy': 'no-referrer',
      'content-disposition': 'inline',
    });
    res.end(data);
    return undefined;
  };

  // GET /download/file?ref=<base64url abs>&exp&sig · GET /download/upload/<id>?exp&sig (round 11)
  // Any file type, Content-Disposition: attachment, inside the readable roots only, size-capped, never inline.
  const serveDownload = (req, res, url, route) => {
    const origin = req.headers.origin;
    if (origin && !allowedHosts().map((h) => `http://${h}`).includes(origin)) return json(res, 403, { error: 'origin not allowed' });
    const headerOk = tokenOk(req.headers['x-office-token']);
    let target;
    try {
      if (route === '/download/file') {
        const ref = url.searchParams.get('ref') || '';
        if (!headerOk && !verifyMedia(mkey, 'd', ref, url.searchParams.get('exp'), url.searchParams.get('sig'))) return json(res, 403, { error: 'link expired or invalid — reload the console' });
        target = resolveDownload(unb64(ref), mediaRoots(), { maxBytes: media.maxServeBytes });
      } else if (route.startsWith('/download/upload/')) {
        const id = route.slice('/download/upload/'.length);
        if (!UPLOAD_ID_RE.test(id)) return json(res, 404, { error: 'not found' });
        if (!headerOk && !verifyMedia(mkey, 'u', id, url.searchParams.get('exp'), url.searchParams.get('sig'))) return json(res, 403, { error: 'link expired or invalid — reload the console' });
        const u = findUpload(root, id);
        if (!u) return json(res, 404, { error: 'not found' });
        target = resolveDownload(u.file, [fs.realpathSync(path.dirname(u.file))], { maxBytes: media.maxUploadBytes });
      } else return json(res, 404, { error: 'not found' });
    } catch (err) {
      if (err instanceof MediaError && err.status === 413) return json(res, 413, { error: err.message, code: err.code });
      return json(res, 404, { error: 'not found' });
    }
    let data = null;
    try {
      data = readNoFollow(target.file, media.maxServeBytes);
    } catch {
      data = null;
    }
    if (!data) return json(res, 404, { error: 'not found' });
    res.writeHead(200, {
      'content-type': 'application/octet-stream', // never rendered by the browser, whatever the file is
      'content-length': data.length,
      'content-disposition': attachmentDisposition(target.name),
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cross-origin-resource-policy': 'same-origin',
      'referrer-policy': 'no-referrer',
    });
    res.end(data);
    return undefined;
  };

  const sseHead = (res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
  };

  // Viewer guard: every non-GET /api/* request is blocked unless it is in VIEWER_POSTS (the two read-only POSTs).
  const VIEWER_POSTS = new Set(['/api/media/sign', '/api/transcript/watch']);

  const server = http.createServer(async (req, res) => {
    try {
      // DNS-rebinding guard: only our own host names.
      if (!allowedHosts().includes(String(req.headers.host || ''))) return json(res, 403, { error: 'bad host' });
      const url = new URL(req.url, `http://${HOST}:${actualPort}`);
      const route = url.pathname;

      if (req.method === 'GET' && route === '/api/state') return sendJsonText(req, res, 200, JSON.stringify(buildState()));
      if (req.method === 'GET' && route === '/api/health') return json(res, 200, { ok: true });
      if (req.method === 'GET' && route === '/api/roster') {
        const t = loadTeam(root);
        return json(res, 200, { roles: t.roles, warnings: t.warnings.slice(0, 50) });
      }
      if (req.method === 'GET' && route === '/api/events') {
        sseHead(res);
        clients.add(res);
        // ?token= (optional): this tab may also hear chat_media (paths + signed URLs); a wrong token just doesn't
        let clientId = null;
        if (url.searchParams.get('token') && !authorize(req, url)) {
          tokenClients.add(res);
          clientId = crypto.randomBytes(12).toString('hex');
          watchers.set(clientId, { res, rec: null, key: null, cursor: null });
          send(res, 'hello', { client: clientId });
        }
        send(res, 'state', buildState());
        req.on('close', () => {
          clients.delete(res);
          tokenClients.delete(res);
          if (clientId) watchers.delete(clientId);
        });
        return undefined;
      }

      // r19: GET /api/transcript?agent=<id>|session=<id>[&before=<byte>&limit=n] — the read-only reader (token only)
      if (req.method === 'GET' && route === '/api/transcript') {
        const denied = authorize(req, url);
        if (denied) return json(res, 403, { ok: false, error: denied });
        return json(res, 200, { ok: true, ...transcriptPage({ agent: url.searchParams.get('agent'), session: url.searchParams.get('session'), before: url.searchParams.get('before'), limit: url.searchParams.get('limit') }) });
      }

      // private GETs: session list, workspace folders, skills, agent drawer, task map (token via header or ?token=)
      if (req.method === 'GET' && (route === '/api/sessions' || route === '/api/workspace' || route === '/api/skills' || route === '/api/tasks' || /^\/api\/agent\/[^/]+$/.test(route))) {
        const denied = authorize(req, url);
        if (denied) return json(res, 403, { ok: false, error: denied });
        if (route === '/api/tasks') {
          // ?since=<sig>: nothing changed → 304-like { ok, unchanged } (cheap poll for the task map tab)
          const data = tasksView();
          if (url.searchParams.get('since') && url.searchParams.get('since') === data.sig) return json(res, 200, { ok: true, unchanged: true, sig: data.sig });
          const c = tasksBody(data);
          if (c.text.length >= 1024 && wantsGzip(req) && !c.gz) {
            const text = c.text;
            return zlib.gzip(text, { level: 1 }, (err, gz) => {
              if (!err && tasksCache.text === text) tasksCache.gz = gz;
              sendJsonText(req, res, 200, text, err ? null : gz);
            });
          }
          return sendJsonText(req, res, 200, c.text, c.gz);
        }
        if (route === '/api/sessions') return json(res, 200, { sessions: sessionsWithTeams() });
        if (route.startsWith('/api/agent/')) return json(res, 200, { ok: true, agent: agentDetail(decodeURIComponent(route.slice('/api/agent/'.length))) });
        if (route === '/api/workspace') return json(res, 200, workspaceInfo(root));
        if (route === '/api/skills') return json(res, 200, listSkills(root));
        return json(res, 404, { ok: false, error: 'unknown endpoint' });
      }

      // Viewer guard (defence in depth): every non-GET /api/* except the two read-only POSTs → 403.
      if (route.startsWith('/api/') && req.method !== 'GET' && !VIEWER_POSTS.has(route)) {
        // Send Connection:close so the client opens a fresh socket — avoids keep-alive parse confusion
        // when the request body is not consumed.
        res.setHeader('connection', 'close');
        return json(res, 403, { ok: false, code: 'viewer_mode', error: 'viewer mode — write not allowed' });
      }

      // GET /api/folders — the settings panel reads the folder list (viewer-only)
      if (route === '/api/folders' && req.method === 'GET') {
        const denied = authorize(req, url);
        if (denied) return json(res, 403, { ok: false, error: denied });
        return json(res, 200, { ok: true, ...foldersView(root, { home }), ...mergedFolders(root, { home }) });
      }

      if (req.method === 'POST' && route.startsWith('/api/')) {
        const denied = authorize(req, url);
        if (denied) return json(res, 403, { ok: false, error: denied });
        const body = await readBody(req);

        // r19: POST /api/transcript/watch { client, agent | session, offset, ino } — follow one transcript on this tab's SSE
        if (route === '/api/transcript/watch') {
          const w = watchers.get(String(body.client || ''));
          if (!w) return json(res, 404, { ok: false, error: 'unknown client — reconnect', code: 'unknown_client' });
          if (!body.agent && !body.session) {
            Object.assign(w, { rec: null, key: null, cursor: null });
            return json(res, 200, { ok: true, watching: null });
          }
          const rec = threadFor({ agent: body.agent, session: body.session });
          if (!rec) return json(res, 404, { ok: false, error: 'no transcript for this cat', code: 'no_transcript' });
          Object.assign(w, { rec, key: threadKey(rec.engine, rec.threadId), cursor: { offset: Number(body.offset) || 0, ino: Number(body.ino) || 0 } });
          return json(res, 200, { ok: true, watching: w.key });
        }

        // POST /api/media/sign { items: [{ path } | { uploadId }] } → fresh signed URLs (old ones expire).
        if (route === '/api/media/sign') {
          const items = Array.isArray(body.items) ? body.items.slice(0, 100) : [];
          const roots = mediaRoots();
          return json(res, 200, {
            ok: true,
            items: items.map((it) => {
              try {
                if (it && typeof it.file === 'string') {
                  const d = resolveDownload(it.file, roots, { maxBytes: media.maxServeBytes });
                  return { file: it.file, url: sign('download', d.file), bytes: d.bytes };
                }
                if (it && typeof it.uploadId === 'string') {
                  if (!findUpload(root, it.uploadId)) return { uploadId: it.uploadId, error: 'not found' };
                  return { uploadId: it.uploadId, url: sign('upload', it.uploadId) };
                }
                const rel = it && it.path;
                const m = resolveMediaFile(root, rel, roots, { maxBytes: media.maxServeBytes });
                return { path: rel, url: sign('file', rel), bytes: m.bytes };
              } catch (err) {
                // round 12 (r11 QA): a file over the serve cap says so (413 too_big) instead of "not found"
                const key = it && typeof it.file === 'string' ? { file: it.file } : { path: it && it.path };
                return err && err.code === 'too_big' ? { ...key, error: 'too_big', code: 'too_big' } : { ...key, error: 'not found' };
              }
            }),
          });
        }

        return json(res, 404, { ok: false, error: 'unknown endpoint' });
      }

      if (req.method === 'GET' && (route === '/fonts' || route.startsWith('/fonts/'))) return serveFont(req, res, route);
      if (req.method === 'GET' && (route === '/media' || route.startsWith('/media/'))) return serveMedia(req, res, url, route);
      if (req.method === 'GET' && route.startsWith('/download/')) return serveDownload(req, res, url, route);
      if (req.method === 'GET' && !route.startsWith('/api/')) return serveStatic(req, res, route);
      return json(res, 405, { error: 'method not allowed' });
    } catch (err) {
      if (err instanceof FolderError) return json(res, err.status, { ok: false, error: err.message, code: err.code, ...(err.th ? { error_th: err.th } : {}) });
      if (err instanceof SessionError) {
        const { status, code, message, stack, ...extra } = err;
        return json(res, status, { ok: false, error: message, code, ...extra });
      }
      if (err instanceof MediaError) return json(res, err.status, { ok: false, error: err.message, code: err.code });
      if (err instanceof TranscriptError) return json(res, err.status, { ok: false, error: err.message, code: err.code });
      if (err.closeAfter) {
        // 413: answer first, then DRAIN (discard) what the client is still sending. Closing a socket with unread data
        // makes the OS send a reset (RST) that can wipe the response from the client's buffer — on Windows it did
        // ("read ECONNRESET"). The watchdog bounds the drain: a client that never stops is cut after a few seconds.
        res.writeHead(err.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: err.message, ...(err.code ? { code: err.code } : {}) }));
        const cut = setTimeout(() => req.destroy(), 3000);
        cut.unref();
        req.once('end', () => clearTimeout(cut));
        req.once('close', () => clearTimeout(cut));
        req.resume();
        return undefined;
      }
      return json(res, err.status || 500, { ok: false, error: err.status ? err.message : 'internal error' });
    }
  });

  // v1.8.1: waits (≤ 3 s) for the running turns it stops — their wrappers write into .office/ on the way out
  const close = async () => {
    clearInterval(pollTimer);
    clearInterval(heartbeat);
    clearInterval(transcriptTimer);
    if (codexTimer) clearInterval(codexTimer);
    clearTimeout(stateTimer);
    clearTimeout(handoffTimer);
    watcher?.close();
    for (const c of clients) c.end();
    await new Promise((resolve) => {
      server.close(() => resolve());
      if (server.closeAllConnections) server.closeAllConnections(); // Node >= 18.2
    });
  };

  try {
    staticView.get(); // prewarm: the first /api/state of a heavy workspace must not pay for the roster / folder / skill scans
  } catch {
    /* built on the first request instead */
  }
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port === undefined ? config.port : port, HOST, resolve);
    });
    actualPort = server.address().port;
  } catch (err) {
    await close();
    throw err;
  }

  return { server, port: actualPort, token, root, lang, close, buildState, url: `http://${HOST}:${actualPort}/?token=${token}` };
};

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseArgs(process.argv.slice(2), { booleans: ['no-codex', 'rotate-token'] });
  // v1.7.1: the token persists per workspace in the server-private state dir (lib/fullaccess.mjs officeToken), so an
  // open tab survives a restart. startServer() itself (tests) still defaults to a random per-start token.
  const tokenInfo = (() => {
    try {
      const root = requireWorkspace(args.workspace);
      let writeRoots = [];
      try {
        writeRoots = accessRoots(root).write;
      } catch {
        writeRoots = [root];
      }
      return officeToken(stateDirFor(root), { rotate: Boolean(args['rotate-token']), writeRoots, defer: true });
    } catch {
      return { token: crypto.randomBytes(24).toString('hex'), persisted: false, rotated: false };
    }
  })();
  startServer({ workspace: args.workspace, port: args.port !== undefined ? Number(args.port) : undefined, watchCodex: !args['no-codex'], warmLogin: true, token: tokenInfo.token })
    .then(({ url, root, lang, close, buildState }) => {
      const th = lang === 'th';
      // r19: a rotated token is saved only now that this server is listening (QA r18 ⚠️)
      if (tokenInfo.pending) {
        const ok = tokenInfo.commit();
        tokenInfo.rotated = ok;
        tokenInfo.persisted = ok;
      }
      const font = buildState().ui.font;
      console.log(`🐱 Virtual Office — ${root}`);
      console.log(`   UI: ${url}`);
      if (tokenInfo.rotated) console.log(th ? '   🔑 เปลี่ยน token แล้ว — แท็บเก่าต้องเปิดลิงก์ด้านบนใหม่' : '   🔑 New token — old tabs must open the link above again');
      else if (tokenInfo.pending) console.log(th ? '   ⚠️  บันทึก token ใหม่ไม่ได้ — ใช้ได้เฉพาะรอบนี้' : '   ⚠️  Could not save the new token — it lasts for this run only');
      else if (!tokenInfo.persisted) console.log(th ? '   ⚠️  token ใช้ได้เฉพาะรอบนี้ (เก็บไว้ในโฟลเดอร์ state ส่วนตัวไม่ได้)' : '   ⚠️  This token lasts for this run only (could not keep it in the private state folder)');
      if (font) console.log(th ? `   ฟอนต์: ${font.name} (${font.url}, เก็บในเครื่องเท่านั้น)` : `   Font: ${font.name} (${font.url}, local only)`);
      console.log(th ? '   เฉพาะเครื่องนี้ (127.0.0.1) · viewer, transcript reader, monitor panel · เปิดด้วยลิงก์ด้านบน (มี token) จึงอ่าน transcript ได้ · กด Ctrl+C เพื่อปิด' : '   Local only (127.0.0.1) · viewer, transcript reader, monitor panel · open the link above (token) to access transcripts · Ctrl+C to stop');
      if (process.send) process.send({ ready: true, url });
      const stop = () => close().then(() => process.exit(0));
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
    })
    .catch((err) => {
      let th = false;
      try {
        th = workspaceLang(requireWorkspace(args.workspace)) === 'th';
      } catch {
        /* no workspace → English */
      }
      if (err.code === 'EADDRINUSE') console.error(th ? '❌ port ถูกใช้อยู่ — ลอง: aw office --port 0  (หรือ --port 4778)' : '❌ port in use — try: aw office --port 0  (or --port 4778)');
      if (tokenInfo.pending) console.error(th ? '   token เดิมยังใช้อยู่ (ยังไม่ได้เปลี่ยน เพราะ office ไม่ได้เริ่ม)' : '   The token was NOT rotated (the office did not start) — the current one still works');
      else console.error(th ? `❌ office server ผิดพลาด: ${err.message}` : `❌ office server: ${err.message}`);
      process.exit(1);
    });
}

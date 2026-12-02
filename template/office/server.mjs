#!/usr/bin/env node
// Virtual Office server — local only (127.0.0.1), zero npm deps, Node >= 18.
//   node office/server.mjs [--workspace <agents-workflow root>] [--port 4777] [--no-codex]
//   (normally started with `aw office`)
// "API" here = local UI plumbing, NOT a paid model API. Agents run only through subscription CLIs.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CODE_DIR, requireWorkspace, officePaths, ensureDir, ensureGitignore, readJson, parseArgs, loadConfig, workspaceLang, ENGINES, ROLE_INFO } from './lib/paths.mjs';
import { roster as loadTeam, isRole, roleIds, kindOf, ORCHESTRATOR } from './lib/team.mjs';
import { planEnd, teamOf, teamSnapshot, resumeInfo, isRunning, effectiveState, SessionError, START_SKILL, END_SKILL, END_POLICIES } from './lib/sessions.mjs';
import { createWorld } from './lib/world.mjs';
import { hasSkill } from './lib/skills.mjs';
import { configuredFont, fontState } from './lib/fonts.mjs';
import { appendEvent, readEvents, tailEvents, compactEvents, pathRoots, scrubEventPaths } from './lib/events.mjs';
import { scrubPaths } from './lib/redact.mjs';
import { mergePersistedLimits } from './lib/limits.mjs';
import { reduce } from './lib/reducer.mjs';
import { writeHandoff, ensureNotes, pickContinueRole } from './lib/handoff.mjs';
import { bridgeView, ledgerEvents, ledgerRegistry, buildPacket, writePacket, dispatch, pickEngine, AskError } from './lib/bridge.mjs';
import { createChatManager, workspaceInfo, ChatError } from './lib/chat.mjs';
import { createCodexWatcher } from './lib/codex-watch.mjs';
import { permissionsFor, checkSubscriptionLoginAsync } from './lib/engines.mjs';
import { CONTINUE_INSTRUCTION } from './lib/continue.mjs';
import { listSkills, parseSkillCommand } from './lib/skills.mjs';
import { mediaConfig, mediaKey, saveUpload, findUpload, deleteUpload, cleanUploads, uploadUrl, fileUrl, verifyMedia, resolveMediaFile, allowedRoots, displayName, MediaError, UPLOAD_ID_RE, downloadUrl, uploadDownloadUrl, resolveDownload, readNoFollow, attachmentDisposition, copyInto, unb64, IMAGE_TYPES } from './lib/media.mjs';
import { accessRoots, foldersView, setFolder, extraFolders, FolderError, displayPath, homeDir } from './lib/folders.mjs';
import { createProposalStore, ProposalError } from './lib/proposals.mjs';
import { mergedFolders, checkFolder, addWorkspaceFolder, removeWorkspaceFolder, setFolderAccess } from './lib/workspace.mjs';
import { PersonaError } from './lib/persona.mjs';
import { drawTask, installSprite, DrawError, MANIFEST_REL, SPRITE_ID_RE } from './lib/draw.mjs';
import { killTree } from './lib/killtree.mjs';
import { officeToken, stateDirFor } from './lib/fullaccess.mjs';
import { readThreads, threadsDir, externalSessions, EXT_SESSION_RE, threadKey, getThread } from './lib/threads.mjs';
import { readPage, readSince, peekTitles, TranscriptError, PAGE_ITEMS } from './lib/transcript.mjs';
import { codexHomeDir, isThreadImagePath } from './lib/codex-images.mjs';

// r19 — VIEWER MODE (office/config.json "mode": "viewer", the default): the office only shows what each cat does. Every
// endpoint that starts, stops, steers, ends, hands off, approves or changes access answers 403 "viewer mode"; these
// stay open: GET state / events SSE / roster / media / downloads / fonts / transcript + the read-only POSTs below.
const VIEWER_POSTS = new Set(['/api/media/sign', '/api/transcript/watch']);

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
const rolesRoster = (root) =>
  loadTeam(root).roles.map((r) => {
    const kind = r.permissions || kindOf(root, r.id);
    const work = permissionsFor(r.id, 'work', kind, root);
    return {
      id: r.id, name: r.name, name_en: r.name_en, en: r.name_en, job: ROLE_INFO[r.id]?.job || '', match: r.match, room: r.room, kind,
      sprite: r.sprite, accessory: r.accessory, builtin: r.builtin, source: r.source, access: work.access, roam: r.roam !== false,
      permissions: { work, plan: permissionsFor(r.id, 'plan', kind, root) },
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
  const viewer = config.mode === 'viewer';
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

  // bridge ledger → view + synthesized events; re-derived only when the ledger / lock files change
  let view = bridgeView(root, { limit: 200, ...(chatOptions.codexHome ? { codexHome: chatOptions.codexHome } : {}) });
  let ledEvents = ledgerEvents(root, view);
  let ledgerSig = '';
  const fileSig = (f) => {
    try {
      const st = fs.statSync(f);
      return `${st.size}:${st.mtimeMs}`;
    } catch {
      return '-';
    }
  };
  const lockSig = () => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => fileSig(i ? `${p.lock}.${i}` : p.lock)).join('|');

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
    for (const a of Object.values(reg)) if (a.status === 'running' && a.pid) a.alive = pidAlive(a.pid);
    return { ...reg, ...ledgerRegistry(view) };
  };

  let chats = null;
  // console chats by agent id (session / direct) — the reducer marks via + sessionId from them
  const chatAgents = () => {
    const out = {};
    for (const c of chats ? chats.all() : []) if (c.agentId) out[c.agentId] = { chatId: c.chatId, sessionId: c.kind === 'session' ? c.chatId : c.sessionId || null, kind: c.kind, title: c.title };
    return out;
  };
  // r19: the thread index (lib/threads.mjs), re-read only when its folder changes
  let threadCache = { sig: '', map: new Map() };
  const threadIndex = () => {
    const sig = fileSig(threadsDir(root));
    if (sig !== threadCache.sig) threadCache = { sig, map: readThreads(root) };
    return threadCache.map;
  };
  const transcriptOpts = { home, ...(chatOptions.codexHome ? { codexSessions: path.join(chatOptions.codexHome, 'sessions') } : {}) };
  // full reducer output (agents with feed/files/media) + sessions + seats
  let lastSeats = null;
  const world = createWorld(root, config);
  let scrubCache = { at: 0, opts: null };
  const scrubOpts = (now) => {
    if (!scrubCache.opts || now - scrubCache.at > 5000) scrubCache = { at: now, opts: { roots: pathRoots(root), home } };
    return scrubCache.opts;
  };
  const snapshot = (now = Date.now()) => {
    const merged = [...events, ...ledEvents].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
    const officeSessions = (chats ? chats.sessions(now) : []).map((x) => ({ ...x, source: 'office' }));
    const keepSessions = new Set(officeSessions.filter((x) => x.state !== 'ended').map((x) => x.sessionId));
    const reg = registry();
    const r = reduce(merged, { now, registry: reg, chats: chatAgents(), keepSessions });
    // r21 (r21 QA): task / report also come from the spawn registry, the bridge ledger, chat titles and older logs —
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
    const sessions = [...officeSessions, ...external];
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
    if (a.via === 'session' || a.via === 'console') return { supported: true, how: 'chat' };
    const entry = reg[a.agentId];
    if (a.via === 'bridge') return entry?.bridgePid ? { supported: true, how: 'bridge' } : { supported: false, reason: 'no_process' };
    if (entry && entry.pid && entry.status === 'running') return { supported: true, how: 'process' };
    return { supported: false, reason: 'no_process' };
  };
  const lite = (a) => {
    const { feed, files, media, firstPrompt, liveTitle, ...rest } = a;
    return { ...rest, feed: feed.slice(-3), filesCount: files.length, mediaCount: media.length };
  };
  // r19: the Claude usage gauge in viewer mode has no console stream of its own: it is shown only while a read-only source
  // (the statusline — terminal sessions —, a stream-json run, or the transcript) reported within the last 6 hours
  const GAUGE_FRESH_MS = 6 * 3600 * 1000;
  const gaugeOf = (limits, now) => {
    const c = limits.claude || {};
    const fresh = c.updatedAt && now - Date.parse(c.updatedAt) < GAUGE_FRESH_MS && c.source !== 'unknown' && c.source !== 'manual';
    return { claude: viewer ? (fresh ? 'shown' : 'hidden') : 'shown', claudeReason: viewer && !fresh ? 'no_readonly_source' : null, codex: 'shown' };
  };
  const buildState = () => {
    const now = Date.now();
    const { agents, limits, timeline, sessions, seats, layout, team } = snapshot(now);
    return {
      workspace: path.basename(path.dirname(root)) || path.basename(root),
      now: new Date(now).toISOString(),
      mode: config.mode,
      gauge: gaugeOf(limits, now),
      roles: rolesRoster(root),
      rosterWarnings: team.warnings.slice(0, 20),
      agents: agents.map(lite),
      sessions: sessions.map(({ team: t, threadId, ...x }) => ({ ...x, teamCount: agents.filter((a) => a.sessionId === x.sessionId && a.agentId !== x.agentId).length, runningCount: agents.filter((a) => a.sessionId === x.sessionId && a.agentId !== x.agentId && isRunning(a)).length })),
      seats,
      layout,
      limits,
      handoff,
      timeline,
      requests: view.requests.slice(0, 20).map(({ budget, ...r }) => ({ ...r, budgetRemaining: budget ? budget.remaining : null })),
      bridge: { workers: view.workers, budget: view.budget },
      chats: { running: chats ? chats.running() : 0, max: config.maxConcurrentChats },
      // v1.7.0: agents whose running console turn was dispatched with Full access (the cat's warning badge)
      fullAccess: { agents: chats ? chats.fullAgents() : [] },
      // Both engines can delegate to native subagents.
      delegation: { claude: true, codex: true },
      skills: { sessionStart: { claude: hasSkill(root, 'claude', START_SKILL), codex: hasSkill(root, 'codex', START_SKILL) }, sessionEnd: { claude: hasSkill(root, 'claude', END_SKILL), codex: hasSkill(root, 'codex', END_SKILL) } },
      ui: { lang, font: fontState(configuredFont(root, config)) },
      media: { maxUploadBytes: media.maxUploadBytes, maxAttachments: media.maxAttachments, types: ['*'], imageTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] },
      folders: (() => {
        const extra = extraFolders(root, null, { home });
        let merged = [];
        try {
          merged = mergedFolders(root, { home }).folders;
        } catch {
          merged = [];
        }
        // round 14: `list` = the merged list (no absolute paths in the public state: display only)
        return { extra: extra.map(({ display, mode, ok }) => ({ display, mode, ok })), count: extra.length, list: merged.map(({ name, display, inVSCode, access, builtin, ok }) => ({ name, display, inVSCode, access, builtin, ok })) };
      })(),
      access: { pending: chats ? chats.pendingAccess().length : 0 },
      proposals: { pending: proposals.pending(), items: proposals.list().slice(0, 20) },
      drawing: [...drawing.keys()],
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
  // r17c: a chat's produced image → every tab on /api/events that connected WITH the office token (the stream itself is
  // public; paths + signed URLs are not). Each tab keeps only its open chat's. Live only: never written to events.jsonl.
  const tokenClients = new Set();
  const broadcastChatMedia = (chat, d) => {
    if (!tokenClients.size || !d?.eid || d.file) return;
    const out = { chatId: chat.chatId, eid: d.eid, path: d.path, url: d.url, kind: d.kind, bytes: d.bytes, ...(d.source ? { source: d.source } : {}) };
    for (const c of tokenClients) send(c, 'chat_media', out);
  };
  const ingest = (newEvents) => {
    if (!newEvents.length) return;
    // round 12: `aw persona add|remove` inside a session logs a proposal → load + validate it, show the card
    for (const e of newEvents) if (e.kind === 'proposal' && e.detail?.action === 'created' && (e.detail?.type === 'persona' || e.detail?.type === 'git' || e.detail?.type === 'folder' || e.detail?.type === 'handoff') && typeof e.detail.proposalId === 'string') onPersonaProposal(e.detail.proposalId);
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
    const sig = `${fileSig(p.ledger)}#${lockSig()}`;
    if (!force && sig === ledgerSig) return;
    ledgerSig = sig;
    try {
      view = bridgeView(root, { limit: 200, ...(chatOptions.codexHome ? { codexHome: chatOptions.codexHome } : {}) });
      const seen = new Set(ledEvents.map((e) => e.id));
      ledEvents = ledgerEvents(root, view);
      const fresh = ledEvents.filter((e) => !seen.has(e.id));
      broadcast(fresh);
      pushBridgeMedia(fresh);
      scheduleState();
      scheduleHandoff();
    } catch {
      /* keep serving */
    }
  };
  // v1.7.0: a bridge reply's images (a Codex worker's generated picture, or images it names) also appear in the chat that
  // asked — the caller's agent id (requestedBy.agentId, set by bin/spawn.mjs for console turns), else its session chat.
  // Only NEW ledger media (the startup snapshot is never replayed); chats.pushMedia re-resolves every path.
  function pushBridgeMedia(fresh) {
    if (!chats) return;
    const reqIds = new Set(fresh.filter((e) => e.kind === 'media' && e.detail?.reqId).map((e) => e.detail.reqId));
    for (const reqId of reqIds) {
      const r = view.requests.find((x) => x.reqId === reqId);
      if (!r?.media?.length) continue;
      const all = chats.all();
      const target = (r.fromAgentId && all.find((c) => c.agentId === r.fromAgentId)) || (r.sessionId && chats.get(r.sessionId)) || null;
      if (target) {
        try {
          chats.pushMedia(target.chatId, r.media);
        } catch {
          /* best effort */
        }
      }
    }
  }
  pollLedger(true);
  const pollTimer = setInterval(() => {
    pollEvents();
    pollLedger();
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

  // a session that just ended keeps a snapshot of its team (history view: who was summoned, task, report)
  const onChatChange = (chat, info = {}) => {
    if (info.turnEnded && chat.kind === 'session') {
      if (chat.engine === 'codex') pollCodex();
      pollEvents();
      clearTimeout(handoffTimer);
      regenHandoff();
    }
    if (info.ended && chat.kind === 'session') {
      try {
        const snap = snapshot();
        chats.patch(chat.chatId, { team: teamSnapshot(teamOf(snap.agents, chat)) });
      } catch {
        /* history is best-effort */
      }
    }
    scheduleState();
  };
  // ---- proposals (round 12): persona + protected-file changes the user approves --------------------------------
  const proposalChat = (pr) => pr.by?.chatId || pr.by?.sessionId || null;
  const proposals = createProposalStore({
    root,
    home,
    writeRoots: () => {
      try {
        return accessRoots(root, null, { home }).write;
      } catch {
        return [root];
      }
    },
    onChange: (pr, what) => {
      if (what !== 'created' && chats) {
        const chatId = proposalChat(pr);
        if (chatId) chats.emitTo(chatId, 'proposal_resolved', { id: pr.id, status: pr.status, type: pr.type, target: pr.target, error: pr.error || null });
      }
      scheduleState();
    },
  });
  function onPersonaProposal(pid) {
    try {
      const pr = proposals.fromPersonaDisk(pid);
      if (pr && chats) {
        const chatId = proposalChat(pr);
        if (chatId) chats.emitTo(chatId, 'proposal', proposals.summary(pr.id));
      }
    } catch {
      /* a broken proposal file shows nothing */
    }
  }
  proposals.scan();
  chats = createChatManager({ root, config, onChange: onChatChange, onMedia: broadcastChatMedia, sign, ...chatOptions, home, loginCheck, proposals });

  // ---- sessions (contract A/G/H) -------------------------------------------------------------
  const END_MESSAGE = `/${END_SKILL}`;
  const sessionChat = (id) => {
    const chat = chats.get(id);
    if (!chat || chat.kind !== 'session') throw new SessionError(404, 'unknown_session', 'unknown session');
    return chat;
  };
  // One-button handoff / an approved handoff card: write the handoff, then a new chat for the role on `to` whose first turn
  // states the previous session's state (lib/continue.mjs — an ENDED session is summarised, never resumed by itself).
  // r16c ⚠️1: "from" = the engine the previous session really ran on (the card's by.engine, else that session's engine).
  const startContinue = async ({ to, role = null, cwd = null, previousSessionId = null, fromEngine = null }) => {
    if (!ENGINES.includes(to)) throw new SessionError(400, 'bad_engine', 'to must be codex|claude');
    if (role && !isRole(root, role)) throw new SessionError(400, 'unknown_role', 'unknown role');
    const { role: picked } = writeHandoff(root, { role: role || undefined, engine: to });
    const r = role || picked;
    handoff = { updatedAt: new Date().toISOString(), markdown: fs.readFileSync(p.handoff, 'utf8') };
    const list = chats.sessions();
    const prev = (previousSessionId && list.find((x) => x.sessionId === previousSessionId)) || list[0] || null;
    // v1.7.1: unknown → null (a neutral "previous session"), never a guessed "the other engine"
    const from = ENGINES.includes(fromEngine) ? fromEngine : ENGINES.includes(prev?.engine) ? prev.engine : null;
    appendEvent({ engine: to, role: r, agentId: `handoff-${r}-${to}`, kind: 'handoff', summary: `handoff ${from || 'previous session'} → ${to} (${r})`, detail: { from, to } }, root);
    pollEvents();
    const started = await chats.start({ role: r, engine: to, message: CONTINUE_INSTRUCTION(from, to, { previous: prev ? prev.state : null }), cwd, mode: 'work', auto: true });
    return { role: r, previous: prev ? prev.state : null, ...started };
  };
  // Stop one agent (contract C). → { stopped: bool, how?, reason? }
  const stopAgent = (agentId, snap = snapshot()) => {
    const a = snap.agents.find((x) => x.agentId === agentId);
    if (!a) throw new SessionError(404, 'unknown_agent', 'unknown agent');
    const info = a.stop;
    if (!info.supported) return { stopped: false, reason: info.reason };
    if (info.how === 'chat') {
      const chat = chats.all().find((c) => c.agentId === agentId);
      return { stopped: chat ? chats.stop(chat.chatId) : false, how: 'chat' };
    }
    const entry = snap.reg[agentId] || {};
    if (info.how === 'bridge') {
      // the bridge turns SIGINT into a clean shutdown of the worker's process group + a "finished" ledger record
      const slot = view.workers.slots.find((x) => x.alive && x.pid === entry.bridgePid);
      if (!slot) return { stopped: false, reason: 'no_process' };
      // POSIX: SIGINT → the bridge shuts the worker's group down cleanly and writes a "finished" ledger record.
      // win32: a signal would only TerminateProcess the bridge (the worker kept running) → taskkill /T /F the tree.
      const ok = treeOpts.platform === 'win32' ? killTree(entry.bridgePid, treeOpts) : killTree(entry.bridgePid, { ...treeOpts, signal: 'SIGINT', group: false });
      if (!ok) return { stopped: false, reason: 'no_process' };
      setTimeout(() => pollLedger(true), 1500);
      return { stopped: true, how: 'bridge' };
    }
    // POSIX: SIGTERM to bin/spawn.mjs, which forwards it to the CLI and records the exit; win32: the whole tree
    if (!killTree(entry.pid, { ...treeOpts, signal: 'SIGTERM', group: false })) return { stopped: false, reason: 'no_process' };
    return { stopped: true, how: 'process' };
  };
  // v1.7.0 (field report): Stop / End of a session stops EVERYTHING it started — its own turn and every running teammate
  // carrying its session id (console chats linked to it, `aw handoff` / spawn.mjs workers, bridge workers from `aw ask`).
  const stopSessionChildren = (chat, snap = snapshot()) => teamOf(snap.agents, chat).filter(isRunning).map((a) => {
    try {
      return { agentId: a.agentId, ...stopAgent(a.agentId, snap) };
    } catch (err) {
      return { agentId: a.agentId, stopped: false, reason: err.code || 'error' };
    }
  });
  const stopChat = (chatId) => {
    const chat = chats.get(chatId);
    if (!chat) throw new ChatError(404, 'unknown chat');
    const stopped = chats.stop(chatId);
    const children = chat.kind === 'session' ? stopSessionChildren(chat) : [];
    scheduleState();
    return { stopped, children };
  };
  // "End without running the skill" (stuck / session_end_failed): stop the team + the turn, mark ended (the cats walk out)
  const forceEnd = (chatId) => {
    const chat = sessionChat(chatId);
    if (effectiveState(chat) === 'ended') throw new SessionError(409, 'session_ended', 'this session has already ended');
    const children = stopSessionChildren(chat);
    const r = chats.forceEnd(chatId);
    scheduleState();
    return { ...r, forced: true, stopped: children };
  };
  const runEnd = (chat) => {
    if (!hasSkill(root, chat.engine, END_SKILL)) throw new SessionError(400, 'no_end_skill', `the ${END_SKILL} skill is missing for ${chat.engine} (.claude/skills or .agents/skills)`);
    return chats.start({ role: chat.role, engine: chat.engine, chatId: chat.chatId, message: END_MESSAGE, mode: 'work', auto: true });
  };
  // POST /api/session/:id/end { policy?: wait|stop|detach, cancel?: true }
  const requestEnd = async (chatId, policy, { cancel = false, force = false, confirm = false } = {}) => {
    const chat = sessionChat(chatId);
    if (effectiveState(chat) === 'ended') throw new SessionError(409, 'session_ended', 'this session has already ended');
    if (force) {
      if (confirm !== true) throw new SessionError(400, 'confirm_required', 'ending without the session-end skill needs confirm: true');
      return forceEnd(chatId);
    }
    if (cancel) {
      chats.patch(chatId, { pendingEnd: null });
      return { cancelled: true };
    }
    if (chat.status === 'running') throw new SessionError(409, 'busy', 'อั่งเปา is still working on a turn — wait for it (or stop it) first');
    const snap = snapshot();
    const teammates = teamOf(snap.agents, chat);
    const plan = planEnd(teammates, policy || null);
    const brief = (list) => list.map((a) => ({ agentId: a.agentId, role: a.role, engine: a.engine, status: a.status, task: a.task }));
    if (plan.action === 'ask') throw new SessionError(409, 'teammates_running', 'teammates are still working — choose: wait | stop | detach', { running: brief(plan.running), policies: END_POLICIES });
    if (plan.action === 'defer') {
      chats.patch(chatId, { pendingEnd: 'wait' });
      return { deferred: true, running: brief(plan.running) };
    }
    const stopped = plan.stop.map((id) => ({ agentId: id, ...stopAgent(id, snap) }));
    chats.patch(chatId, { pendingEnd: null });
    const r = await runEnd(chat);
    return { started: true, policy: policy || null, stopped, detached: policy === 'detach' ? brief(plan.running) : [], ...r };
  };
  // "wait" → end once the team is done (checked every few seconds)
  let endBusy = false;
  const checkPendingEnds = async () => {
    if (endBusy) return;
    const pending = chats.all().filter((c) => c.kind === 'session' && c.pendingEnd === 'wait' && c.status !== 'running' && effectiveState(c) !== 'ended');
    if (!pending.length) return;
    endBusy = true;
    try {
      const snap = snapshot();
      for (const c of pending) {
        if (teamOf(snap.agents, c).some(isRunning)) continue;
        chats.patch(c.chatId, { pendingEnd: null });
        await runEnd(c).catch((err) => chats.patch(c.chatId, { lastError: 'session_end_failed', lastErrorMessage: String(err.message || err).slice(0, 200) }));
      }
    } finally {
      endBusy = false;
    }
  };
  const endTimer = setInterval(() => checkPendingEnds().catch(() => {}), 3000);
  endTimer.unref?.();

  // GET /api/sessions — every session + its team (ended: the snapshot kept at the end; otherwise live).
  const sessionsWithTeams = () => {
    const snap = snapshot();
    return snap.sessions.map((x) => (x.state === 'ended' ? x : { ...x, team: teamSnapshot(teamOf(snap.agents, { chatId: x.sessionId, agentId: x.agentId })) }));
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
    let a = snap.agents.find((x) => x.agentId === agentId);
    if (!a) {
      // r9 QA: right after POST /api/chat the agent has no event yet — answer from the chat instead of a 404
      const c = chats.all().find((x) => x.agentId === agentId);
      if (!c) throw new SessionError(404, 'unknown_agent', 'unknown agent');
      const ts = c.updatedAt || new Date().toISOString();
      a = {
        agentId, role: c.role, engine: c.engine, status: c.status === 'running' ? 'thinking' : 'idle', activity: '', activityCode: c.status === 'running' ? 'starting' : null,
        task: c.title || '', since: ts, startedAt: ts, lastActivityAt: ts, doneAt: null, parentAgentId: null,
        sessionId: c.kind === 'session' ? c.chatId : c.sessionId || null, via: c.kind === 'session' ? 'session' : 'console',
        taskType: null, taskSource: null, index: 1, report: '', feed: [], files: [], media: [], pending: true,
      };
      a.stop = stopInfo(a, snap.reg);
    }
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
    const chat = chats.all().find((c) => c.agentId === agentId);
    for (const m of chat?.media || []) if (m.kind === 'produced') add({ path: m.path, ext: path.extname(m.path).slice(1), ts: m.at, url: signed(m.path) });
    if (a.via === 'bridge') {
      const req = view.requests.find((r) => `bridge-${r.reqId}` === agentId);
      for (const m of req?.media || []) add({ path: m.path, ext: m.ext, ts: req.updatedAt, url: signed(m.path) });
    }
    const parent = a.parentAgentId ? snap.agents.find((x) => x.agentId === a.parentAgentId) : null;
    const session = a.sessionId ? snap.sessions.find((x) => x.sessionId === a.sessionId) : null;
    return {
      ...a,
      liveTitle: undefined, // v1.8.1: the session title source (= session.titleFull), not an agent field
      media: out.filter((m) => !m.path || m.url),
      parent: parent ? { agentId: parent.agentId, role: parent.role, engine: parent.engine } : a.parentAgentId ? { agentId: a.parentAgentId } : null,
      session: session ? { sessionId: session.sessionId, title: session.title, titleFull: session.titleFull || session.title, state: session.state, engine: session.engine, source: session.source || null, external: Boolean(session.external), createdAt: session.createdAt || null } : null,
      transcript: Boolean(threadFor({ agent: agentId }, snap)),
      mode: config.mode,
      chatId: chat ? chat.chatId : null,
      ...resumeInfo(a, chat || null, isRunning(a)), // { resumable, resumeReason }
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

  // Raw request body (uploads) with its own cap; 413 + close when it is exceeded. Round 12 (r11 QA): the message
  // says "image" only for an image upload (any file type can be attached since round 11).
  const readRaw = (req, max) =>
    new Promise((resolve, reject) => {
      const what = /^image\//i.test(String(req.headers['content-type'] || '')) ? 'image' : 'file';
      const tooBig = () => Object.assign(new Error(`${what} is larger than ${(max / 1048576).toFixed(0)} MB / ไฟล์ใหญ่เกิน ${(max / 1048576).toFixed(0)} MB`), { status: 413, code: 'too_big', closeAfter: true });
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > max) return reject(tooBig());
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > max) {
          req.removeAllListeners('data');
          req.pause();
          reject(tooBig());
        } else chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
      return undefined;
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
        // r19: viewer mode never injects it — the map is public on loopback, but transcripts / media need the link that
        // `aw office` prints (?token=…, kept in sessionStorage). Console mode keeps the v1.6 meta for its control tabs.
        const meta = viewer ? `<meta name="office-mode" content="viewer">` : `<meta name="office-token" content="${token}">`;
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

  // full proposal + a thumbnail for the persona's pool sprite (static asset, same origin)
  const proposalView = (pid) => {
    const pr = proposals.get(pid);
    if (pr.persona) pr.persona.spriteUrl = `assets/sprites/pool/${pr.persona.sprite}.png`;
    return pr;
  };

  // "ให้ Codex วาดใหม่" — one draw per persona at a time; the bridge runs in the background
  const drawing = new Map();
  const startDraw = async (id) => {
    if (!SPRITE_ID_RE.test(id)) throw new DrawError('bad_id', 'invalid persona id');
    const role = loadTeam(root).roles.find((r) => r.id === id);
    if (!role) throw new DrawError('unknown_role', `no persona "${id}"`);
    if (role.builtin) throw new DrawError('builtin', 'built-in roles keep their own sprites');
    if (drawing.has(id)) return { started: false, taskId: drawing.get(id), reason: 'already_drawing' };
    const packet = buildPacket(root, { ...drawTask(id), sources: [path.join(root, MANIFEST_REL)], from: { role: 'user', engine: null, via: 'office draw' } });
    const file = writePacket(root, packet);
    drawing.set(id, packet.taskId);
    scheduleState();
    const done = (ok, error = null) => {
      drawing.delete(id);
      appendEvent({ engine: 'codex', role: 'timsum', agentId: 'office-draw', kind: 'proposal', summary: `sprite ${ok ? 'installed' : 'failed'}: ${id}`, detail: { type: 'sprite', action: ok ? 'applied' : 'failed', target: id, personaId: id, code: ok ? 'sprite_installed' : 'sprite_failed', ...(error ? { error } : {}) } }, root);
      pollEvents();
      scheduleState();
    };
    dispatch({ root, packetFile: file, provider: 'codex', profile: 'economy', wait: true, loginCheck })
      .then((r) => {
        if (r.code !== 0) return done(false, 'bridge_failed');
        try {
          installSprite(root, id);
          return done(true);
        } catch (err) {
          return done(false, err.code || 'install_failed');
        }
      })
      .catch((err) => done(false, err.code || 'bridge_failed'));
    setTimeout(() => pollLedger(true), 1500);
    return { started: true, taskId: packet.taskId, output: `office/web/assets/sprites/custom/${id}.png` };
  };

  const handleRequest = async (body) => {
    const toRole = body.toRole;
    if (!isRole(root, toRole)) throw new AskError('bad_role', `toRole must be one of ${roleIds(root).join(', ')}`);
    const st = buildState();
    const engine = pickEngine({ toRole, toEngine: body.toEngine || null, config, callerEngine: null, limits: st.limits });
    const packet = buildPacket(root, {
      toRole,
      task: body.task,
      workMode: body.mode || undefined,
      own: Array.isArray(body.own) ? body.own.map(String) : [],
      taskId: body.taskId || undefined,
      attachments: (Array.isArray(body.attachments) ? body.attachments : []).slice(0, media.maxAttachments + 1).map((id) => {
        const u = findUpload(root, id);
        if (!u) throw new AskError('bad_attachment', 'unknown attachment — upload it again');
        return u.file;
      }),
      maxAttachments: media.maxAttachments,
      from: { role: 'user', engine: null, via: 'office', sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined },
    });
    // dryRun = validate only: no packet, no ledger, no event, no .gitignore change.
    if (body.dryRun === true) return { taskId: packet.taskId, toRole, toEngine: engine, packet: null, dryRun: true };
    const file = writePacket(root, packet);
    try {
      // Office-originated requests always use the economy profile: premium needs a written premiumReason (model-budget-policy).
      // dispatch() checks the subscription login (async, cached) before the bridge starts.
      await dispatch({ root, packetFile: file, provider: engine, profile: 'economy', wait: false, loginCheck });
    } catch (err) {
      fs.rmSync(file, { force: true }); // nothing was dispatched: drop the raw task text
      throw err;
    }
    return { taskId: packet.taskId, toRole, toEngine: engine, packet: path.relative(root, file) };
  };

  const server = http.createServer(async (req, res) => {
    try {
      // DNS-rebinding guard: only our own host names.
      if (!allowedHosts().includes(String(req.headers.host || ''))) return json(res, 403, { error: 'bad host' });
      const url = new URL(req.url, `http://${HOST}:${actualPort}`);
      const route = url.pathname;

      if (req.method === 'GET' && route === '/api/state') return json(res, 200, buildState());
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

      // private GETs: chat list, chat stream, workspace folders, skills (token via header or ?token=)
      if (req.method === 'GET' && (route === '/api/chats' || route === '/api/sessions' || route === '/api/workspace' || route === '/api/skills' || route === '/api/proposals' || /^\/api\/proposals\/[^/]+$/.test(route) || /^\/api\/chat\/[^/]+\/stream$/.test(route) || /^\/api\/agent\/[^/]+$/.test(route))) {
        const denied = authorize(req, url);
        if (denied) return json(res, 403, { ok: false, error: denied });
        // GET /api/proposals[?all=1] · GET /api/proposals/:id (full: before / after / unified diff)
        if (route === '/api/proposals') return json(res, 200, { ok: true, proposals: proposals.list({ all: url.searchParams.get('all') === '1' }) });
        if (route.startsWith('/api/proposals/')) return json(res, 200, { ok: true, proposal: proposalView(decodeURIComponent(route.slice('/api/proposals/'.length))) });
        if (route === '/api/chats') return json(res, 200, { chats: chats.list(), running: chats.running(), max: config.maxConcurrentChats });
        if (route === '/api/sessions') return json(res, 200, { sessions: sessionsWithTeams() });
        if (route.startsWith('/api/agent/')) return json(res, 200, { ok: true, agent: agentDetail(decodeURIComponent(route.slice('/api/agent/'.length))) });
        if (route === '/api/workspace') return json(res, 200, workspaceInfo(root));
        if (route === '/api/skills') return json(res, 200, listSkills(root));
        const chatId = decodeURIComponent(route.split('/')[3]);
        sseHead(res);
        let sub;
        try {
          sub = chats.subscribe(chatId, (item) => send(res, item.event, item.data));
        } catch (err) {
          // fatal: the tab closes this stream (no EventSource auto-reconnect loop on an unknown chat)
          send(res, 'error', { message: err.message, fatal: true });
          return res.end();
        }
        const ping = setInterval(() => res.write(': ping\n\n'), 15000);
        req.on('close', () => {
          clearInterval(ping);
          sub.unsubscribe();
        });
        return undefined;
      }

      // r19: viewer mode → nothing that starts / stops / steers / ends / hands off / approves / changes access
      if (viewer && route.startsWith('/api/') && req.method !== 'GET' && !(req.method === 'POST' && VIEWER_POSTS.has(route))) {
        return json(res, 403, { ok: false, error: 'viewer mode', code: 'viewer_mode' });
      }

      // PATCH /api/sessions/:id {title} — rename (string) or reset to the automatic title (null / "")
      const renameMatch = route.match(/^\/api\/sessions?\/([^/]+)$/);
      if (req.method === 'PATCH' && renameMatch) {
        const denied = authorize(req, url);
        if (denied) return json(res, 403, { ok: false, error: denied });
        const body = await readBody(req);
        if (!body || typeof body !== 'object' || !('title' in body)) return json(res, 400, { ok: false, error: 'send {title: string | null}' });
        return json(res, 200, { ok: true, ...chats.rename(decodeURIComponent(renameMatch[1]), body.title) });
      }

      // PATCH /api/proposals/:id { changes: { name, nameEn, role, room, permissions, sprite, accessory, fur, description, body } }
      const propPatch = route.match(/^\/api\/proposals\/([^/]+)$/);
      if (req.method === 'PATCH' && propPatch) {
        const denied = authorize(req, url);
        if (denied) return json(res, 403, { ok: false, error: denied });
        const body = await readBody(req);
        const pid = decodeURIComponent(propPatch[1]);
        proposals.edit(pid, body && typeof body.changes === 'object' ? body.changes : {});
        return json(res, 200, { ok: true, proposal: proposalView(pid) });
      }

      // DELETE /api/uploads/<id>
      if (req.method === 'DELETE' && route.startsWith('/api/uploads/')) {
        const denied = authorize(req, url);
        if (denied) return json(res, 403, { ok: false, error: denied });
        const id = route.slice('/api/uploads/'.length);
        if (!UPLOAD_ID_RE.test(id)) return json(res, 404, { ok: false, error: 'unknown upload' });
        return json(res, 200, { ok: true, deleted: deleteUpload(root, id) });
      }

      // POST /api/uploads — raw bytes of ANY file type (round 11), optional X-File-Name (URI-encoded; gives the
      // extension of a non-image). Images are recognised by magic bytes only.
      if (req.method === 'POST' && route === '/api/uploads') {
        const denied = authorize(req, url);
        if (denied) return json(res, 403, { ok: false, error: denied });
        const buf = await readRaw(req, media.maxUploadBytes);
        const u = saveUpload(root, buf, { maxBytes: media.maxUploadBytes, name: req.headers['x-file-name'] || '' });
        const image = u.kind === 'image';
        return json(res, 200, { ok: true, id: u.id, kind: u.kind, ext: u.ext, url: sign(image ? 'upload' : 'upload-file', u.id), name: displayName(req.headers['x-file-name'], u.ext), mime: u.mime, bytes: u.bytes, ...(u.w ? { w: u.w, h: u.h } : {}) });
      }

      // GET /api/folders · PATCH /api/folders { path, mode: read | write | null } (round 11: allowed folders)
      // Round 14: one merged list (workspace + extra) in `folders`; POST /api/folders adds (to VS Code and/or the team),
      // DELETE /api/folders { path } removes from both, POST /api/folders/check { path } validates without writing.
      if ((route === '/api/folders' && ['GET', 'PATCH', 'POST', 'DELETE'].includes(req.method)) || (route === '/api/folders/check' && req.method === 'POST')) {
        const denied = authorize(req, url);
        if (denied) return json(res, 403, { ok: false, error: denied });
        const view = (extra = {}) => ({ ok: true, ...extra, ...foldersView(root, { home }), ...mergedFolders(root, { home }) });
        if (req.method === 'GET') return json(res, 200, view());
        const body = (await readBody(req)) || {};
        const p0 = typeof body.path === 'string' ? body.path : req.method === 'DELETE' && url.searchParams.get('path') !== null ? url.searchParams.get('path') : undefined;
        if (typeof p0 !== 'string') return json(res, 400, { ok: false, error: 'send {path: string, …}', code: 'bad_request' });
        // relative paths make no sense from a browser: ~ or absolute only (and listed names for PATCH / DELETE)
        const absOk = p0.startsWith('~') || path.isAbsolute(p0);
        if (route === '/api/folders/check') {
          if (!absOk) return json(res, 200, { ok: true, check: { input: p0.slice(0, 1024), ok: false, exists: false, isDir: false, git: null, error: { code: 'bad_path', message: 'give an absolute path or one starting with ~/', th: 'ใส่ path แบบเต็ม หรือขึ้นต้นด้วย ~/' } } });
          return json(res, 200, { ok: true, check: checkFolder(root, p0, { home, base: path.sep }) });
        }
        if (req.method === 'POST') {
          if (!absOk) return json(res, 400, { ok: false, error: 'give an absolute path or one starting with ~/', code: 'bad_path' });
          const r = addWorkspaceFolder(root, { path: p0, name: typeof body.name === 'string' ? body.name : null, mode: body.mode === undefined ? 'read' : body.mode, vscode: body.vscode !== false }, { home, base: path.sep });
          scheduleState();
          return json(res, 200, view({ added: r.added }));
        }
        if (req.method === 'DELETE') {
          const r = removeWorkspaceFolder(root, p0, { home, base: path.sep });
          scheduleState();
          return json(res, 200, view({ removed: r.removed }));
        }
        // PATCH
        if (!('mode' in body)) return json(res, 400, { ok: false, error: 'send {path: string, mode: "read" | "write" | null}', code: 'bad_request' });
        if (body.mode === null || body.mode === 'none') {
          const r = removeWorkspaceFolder(root, p0, { home, base: path.sep });
          scheduleState();
          return json(res, 200, view({ removed: r.removed }));
        }
        // a folder not listed yet → round-11 behaviour (allow it for the team, not in VS Code)
        let listed = true;
        try {
          setFolderAccess(root, p0, body.mode, { home, base: path.sep });
        } catch (err) {
          if (err.code !== 'not_listed') throw err;
          listed = false;
        }
        if (!listed) {
          if (!absOk) return json(res, 400, { ok: false, error: 'give an absolute path or one starting with ~/', code: 'bad_path' });
          setFolder(root, p0, body.mode, { home, base: path.sep });
        }
        scheduleState();
        return json(res, 200, view());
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

        // POST /api/access/:id { decision: read | write | deny } — answer to an access_request card (round 11)
        const accessMatch = route.match(/^\/api\/access\/([^/]+)$/);
        if (accessMatch) {
          const r = chats.resolveAccess(decodeURIComponent(accessMatch[1]), body.decision);
          scheduleState();
          return json(res, 200, { ok: true, ...r, folders: foldersView(root, { home }) });
        }
        // POST /api/proposals/:id { decision: approve | deny, confirm?: "high-risk", changes?: {…persona fields} } (round 12)
        const propMatch = route.match(/^\/api\/proposals\/([^/]+)$/);
        if (propMatch) {
          const r = proposals.resolve(decodeURIComponent(propMatch[1]), { decision: body.decision, confirm: body.confirm || null, changes: body.changes && typeof body.changes === 'object' ? body.changes : null });
          // v1.7.0: an approved handoff card → the office opens the continuation chat (the agent never spawned it)
          if (r.proposal.type === 'handoff' && r.proposal.status === 'applied') {
            const h = r.proposal.handoff || {};
            const c = await startContinue({ to: h.to, role: h.role, previousSessionId: r.proposal.by?.sessionId || null, fromEngine: r.proposal.by?.engine || null });
            pollEvents();
            scheduleState();
            return json(res, 200, { ok: true, ...r, continued: c });
          }
          pollEvents();
          scheduleState();
          const roleNow = r.proposal.type === 'persona' && r.proposal.action === 'add' && r.proposal.status === 'applied' ? rolesRoster(root).find((x) => x.id === r.proposal.target) || null : null;
          return json(res, 200, { ok: true, ...r, role: roleNow });
        }
        // POST /api/persona/:id/draw — "ให้ Codex วาดใหม่": timsum@codex draws .office/sprites/<id>.png, then the server
        // checks and installs it as office/web/assets/sprites/custom/<id>.png
        const drawMatch = route.match(/^\/api\/persona\/([^/]+)\/draw$/);
        if (drawMatch) return json(res, 200, { ok: true, ...(await startDraw(decodeURIComponent(drawMatch[1]))) });
        // POST /api/files/save { path, folder } — "Save to…": copy a file from a readable root into a write-mode extra folder
        if (route === '/api/files/save') {
          const roots = accessRoots(root, null, { home });
          const d = resolveDownload(String(body.path || ''), roots.read, { maxBytes: media.maxServeBytes });
          let folder = null;
          try {
            folder = fs.realpathSync(String(body.folder || ''));
          } catch {
            folder = null;
          }
          if (!folder || !roots.extra.some((f) => f.mode === 'write' && f.path === folder)) return json(res, 400, { ok: false, error: 'folder must be one of the write-mode allowed folders', code: 'bad_folder' });
          const dst = copyInto(d.file, folder);
          return json(res, 200, { ok: true, savedTo: { path: dst, display: displayPath(dst, home) } });
        }

        if (route === '/api/chat') {
          // "/session-end" typed in a session's console goes through the same teammate check (409 → ask)
          const cmd = parseSkillCommand(typeof body.message === 'string' ? body.message : '');
          const target = body.chatId ? chats.get(body.chatId) : null;
          if (cmd && cmd.name === END_SKILL && target && target.kind === 'session') return json(res, 200, { ok: true, ...(await requestEnd(target.chatId, body.endPolicy || null)) });
          // v1.7.0: access ('standard' | 'full', new chats only — full needs confirmFull: true); interrupt (running chats)
          const r = await chats.start({ role: body.role, engine: body.engine, message: body.message, sessionKey: body.sessionKey || null, chatId: body.chatId || null, cwd: body.cwd || null, mode: body.mode || 'work', attachments: body.attachments, sessionId: body.sessionId || null, access: typeof body.access === 'string' ? body.access : null, confirmFull: body.confirmFull === true, interrupt: body.interrupt === true });
          scheduleState();
          return json(res, 200, { ok: true, ...r });
        }
        const stopMatch = route.match(/^\/api\/chat\/([^/]+)\/stop$/);
        if (stopMatch) return json(res, 200, { ok: true, ...stopChat(decodeURIComponent(stopMatch[1])) });
        // v1.7.0 — POST /api/chat/:id/access { access: standard | full, confirm: true } (the human's switch; next turn)
        const accessSet = route.match(/^\/api\/chat\/([^/]+)\/access$/);
        if (accessSet) {
          const r = chats.setAccess(decodeURIComponent(accessSet[1]), body.access, { confirm: body.confirm === true });
          scheduleState();
          return json(res, 200, { ok: true, ...r });
        }
        // POST /api/chat/:id/interrupt { message?, attachments? } — stop the current turn (then send the message)
        const intMatch = route.match(/^\/api\/chat\/([^/]+)\/interrupt$/);
        if (intMatch) return json(res, 200, { ok: true, ...(await chats.interrupt(decodeURIComponent(intMatch[1]), { message: body.message, attachments: body.attachments })) });
        // POST /api/chat/:id/queue/:msg/cancel · POST /api/chat/:id/queue/send { messageId? }
        const qCancel = route.match(/^\/api\/chat\/([^/]+)\/queue\/([^/]+)\/cancel$/);
        if (qCancel) return json(res, 200, { ok: true, message: chats.cancelQueued(decodeURIComponent(qCancel[1]), decodeURIComponent(qCancel[2])) });
        const qSend = route.match(/^\/api\/chat\/([^/]+)\/queue\/send$/);
        if (qSend) return json(res, 200, { ok: true, ...(await chats.sendQueued(decodeURIComponent(qSend[1]), typeof body.messageId === 'string' ? body.messageId : null)) });

        // POST /api/session { engine, cwd?, mode? } → new อั่งเปา session; first turn = the session-start skill
        if (route === '/api/session') {
          const engine = body.engine || 'claude';
          if (!ENGINES.includes(engine)) return json(res, 400, { ok: false, error: 'engine must be claude or codex' });
          const message = hasSkill(root, engine, START_SKILL) ? `/${START_SKILL}` : 'Start the session following WORKFLOW.md (session-start protocol) and summarise the handoff. / เริ่ม session ตาม WORKFLOW.md แล้วสรุป handoff';
          const r = await chats.start({ role: ORCHESTRATOR, engine, message, cwd: body.cwd || null, mode: body.mode === 'plan' ? 'plan' : 'work', auto: true });
          return json(res, 200, { ok: true, skill: message.startsWith('/') ? START_SKILL : null, ...r });
        }
        const sessMatch = route.match(/^\/api\/session\/([^/]+)\/(pause|resume|end)$/);
        if (sessMatch) {
          const id = decodeURIComponent(sessMatch[1]);
          if (sessMatch[2] === 'end') return json(res, 200, { ok: true, ...(await requestEnd(id, body.policy || null, { cancel: body.cancel === true, force: body.force === true, confirm: body.confirm === true })) });
          sessionChat(id);
          return json(res, 200, { ok: true, state: chats.setSession(id, sessMatch[2]) });
        }
        const agentStop = route.match(/^\/api\/agent\/([^/]+)\/stop$/);
        if (agentStop) {
          const r = stopAgent(decodeURIComponent(agentStop[1]));
          scheduleState();
          return json(res, 200, { ok: true, ...r });
        }

        if (route === '/api/handoff') {
          const to = body.to || 'codex';
          if (!ENGINES.includes(to)) return json(res, 400, { ok: false, error: 'to must be codex|claude' });
          if (body.role && !isRole(root, body.role)) return json(res, 400, { ok: false, error: 'unknown role' });
          // dryRun = preview only: no handoff.md rewrite, no event, no chat.
          if (body.dryRun === true) return json(res, 200, { ok: true, role: body.role || pickContinueRole(buildState().agents), dryRun: true });
          const r = await startContinue({ to, role: body.role || null, cwd: body.cwd || null });
          return json(res, 200, { ok: true, ...r });
        }
        if (route === '/api/limit') {
          if (!ENGINES.includes(body.engine) || !['ok', 'warn', 'hit'].includes(body.level)) {
            return json(res, 400, { ok: false, error: 'engine must be claude|codex, level ok|warn|hit' });
          }
          appendEvent({ engine: body.engine, role: 'user', agentId: 'user', kind: 'limit', summary: `set ${body.engine} = ${body.level} (manual)`, detail: { level: body.level, source: 'manual' } }, root);
          pollEvents();
          return json(res, 200, { ok: true });
        }
        if (route === '/api/request') {
          const r = await handleRequest(body);
          setTimeout(() => pollLedger(true), 1500);
          return json(res, 200, { ok: true, ...r });
        }
        return json(res, 404, { ok: false, error: 'unknown endpoint' });
      }

      if (req.method === 'GET' && (route === '/fonts' || route.startsWith('/fonts/'))) return serveFont(req, res, route);
      if (req.method === 'GET' && (route === '/media' || route.startsWith('/media/'))) return serveMedia(req, res, url, route);
      if (req.method === 'GET' && route.startsWith('/download/')) return serveDownload(req, res, url, route);
      if (req.method === 'GET' && !route.startsWith('/api/')) return serveStatic(req, res, route);
      return json(res, 405, { error: 'method not allowed' });
    } catch (err) {
      if (err instanceof ChatError) return json(res, err.status, { ok: false, error: err.message, ...(err.code ? { code: err.code } : {}) });
      if (err instanceof FolderError) return json(res, err.status, { ok: false, error: err.message, code: err.code, ...(err.th ? { error_th: err.th } : {}) });
      if (err instanceof SessionError) {
        const { status, code, message, stack, ...extra } = err;
        return json(res, status, { ok: false, error: message, code, ...extra });
      }
      if (err instanceof AskError) return json(res, 400, { ok: false, error: err.message, code: err.code });
      if (err instanceof MediaError) return json(res, err.status, { ok: false, error: err.message, code: err.code });
      if (err instanceof ProposalError) return json(res, err.status, { ok: false, error: err.message, code: err.code, ...(err.th ? { error_th: err.th } : {}) });
      if (err instanceof PersonaError) return json(res, err.status, { ok: false, error: err.message, error_th: err.th, code: err.code });
      if (err instanceof DrawError) return json(res, 400, { ok: false, error: err.message, code: err.code });
      if (err instanceof TranscriptError) return json(res, err.status, { ok: false, error: err.message, code: err.code });
      if (err.closeAfter) {
        // 413: answer first, then drop the connection (the rest of the body is never read).
        res.writeHead(err.status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', connection: 'close' });
        res.end(JSON.stringify({ ok: false, error: err.message, ...(err.code ? { code: err.code } : {}) }), () => req.destroy());
        return undefined;
      }
      return json(res, err.status || 500, { ok: false, error: err.status ? err.message : 'internal error' });
    }
  });

  // v1.8.1: waits (≤ 3 s) for the running turns it stops — their wrappers write into .office/ on the way out
  const close = async () => {
    clearInterval(pollTimer);
    clearInterval(heartbeat);
    clearInterval(endTimer);
    clearInterval(transcriptTimer);
    if (codexTimer) clearInterval(codexTimer);
    clearTimeout(stateTimer);
    clearTimeout(handoffTimer);
    watcher?.close();
    const stopped = chats.stopAll();
    for (const c of clients) c.end();
    await new Promise((resolve) => {
      server.close(() => resolve());
      if (server.closeAllConnections) server.closeAllConnections(); // Node >= 18.2
    });
    await stopped;
  };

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

  return { server, port: actualPort, token, root, lang, close, buildState, chats, url: `http://${HOST}:${actualPort}/?token=${token}` };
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
      if (buildState().mode === 'viewer') console.log(th ? '   เฉพาะเครื่องนี้ (127.0.0.1) · โหมดดูอย่างเดียว: สั่งงานใน VS Code / terminal แล้วมาดูที่นี่ · เปิดด้วยลิงก์ด้านบน (มี token) จึงอ่าน transcript ได้ · กด Ctrl+C เพื่อปิด' : '   Local only (127.0.0.1) · viewer mode: command in VS Code / a terminal, watch here · open the link above (it carries the token) to read transcripts · Ctrl+C to stop');
      else console.log(th ? '   เฉพาะเครื่องนี้ (127.0.0.1) · ต้องใช้ token ในลิงก์จึงจะสั่งงานได้ · กด Ctrl+C เพื่อปิด' : '   Local only (127.0.0.1) · the token in the link is needed to send work · Ctrl+C to stop');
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

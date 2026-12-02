// r19 — the workspace-scoped THREAD INDEX (Claude sessions + Codex threads), used for watcher attribution, wrapper
// registration, cat clicks, boss seats and transcript authorization (one source of truth, server-side only).
//
// Identity = (engine, runtime thread / session id). A wrapper run id, the parent and an office session id are separate
// fields. One record per thread: .office/cache/threads/<engine>-<id>.json (0600, gitignored with .office/):
//   { engine, threadId, parentThreadId?, agentId?, transcriptPath?, cwd?, source?, title?, createdAt, updatedAt }
// Writers: hooks/claude-hook.mjs (every Claude session + native subagent), bin/spawn.mjs (wrapper children),
// lib/codex-watch.mjs (admitted Codex threads). The path is a HINT: lib/transcript.mjs re-validates it on every read
// (canonical containment under ~/.claude/projects or $CODEX_HOME/sessions, regular file, no symlink, id match).
// Never in events.jsonl or the public state.
import fs from 'node:fs';
import path from 'node:path';
import { officePaths } from './paths.mjs';
import { summarize } from './redact.mjs';
import { normalizeSource } from './source.mjs';
import { pickTitle, promptTitle } from './title.mjs';

export const THREAD_ID_OK = /^[A-Za-z0-9_-]{1,120}$/;
export const threadsDir = (root) => path.join(officePaths(root).cache, 'threads');
export const threadKey = (engine, id) => `${engine === 'codex' ? 'codex' : 'claude'}-${id}`;
export const TITLE_MAX = 28;

const fileOf = (root, engine, id) => path.join(threadsDir(root), `${threadKey(engine, id)}.json`);

const readRec = (file) => {
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8'));
    return r && typeof r === 'object' && THREAD_ID_OK.test(r.threadId || '') ? r : null;
  } catch {
    return null;
  }
};

export const getThread = (root, engine, id) => (THREAD_ID_OK.test(id || '') ? readRec(fileOf(root, engine, id)) : null);

// Merge a patch into the record. `title` = the first MEANINGFUL prompt (kept once set unless `force`; a slash command, a
// skill body or an acknowledgement never sets it). v1.8.1: `latestTitle` = the latest meaningful prompt (an ack keeps the
// previous one); `threadName` = an explicit name (a Codex thread name) — both overwrite.
export const registerThread = (root, { engine = 'claude', threadId, ...patch }, { forceTitle = false } = {}) => {
  if (!THREAD_ID_OK.test(threadId || '')) return null;
  const file = fileOf(root, engine, threadId);
  const prev = readRec(file) || {};
  const now = new Date().toISOString();
  const next = { ...prev, engine: engine === 'codex' ? 'codex' : 'claude', threadId, createdAt: prev.createdAt || now, updatedAt: now };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || v === null || v === '') continue;
    if (k === 'title' && prev.title && !forceTitle) continue;
    if (k === 'title' || k === 'latestTitle') {
      const t = promptTitle(v);
      if (t) next[k] = t;
      continue;
    }
    if (k === 'threadName') {
      const t = summarize(String(v).replace(/\s+/g, ' ').trim(), 120);
      if (t) next.threadName = t;
      continue;
    }
    if (k === 'source') {
      // office wins over a later guess (a resumed office thread stays "office")
      const s = normalizeSource(v);
      if (s && !(prev.source === 'office' && s !== 'office')) next.source = s;
      continue;
    }
    if (k === 'transcriptPath' || k === 'cwd') next[k] = typeof v === 'string' && path.isAbsolute(v) ? v : prev[k];
    else if (['parentThreadId', 'agentId', 'parentAgentId', 'officeSessionId', 'role', 'runId'].includes(k)) next[k] = String(v).slice(0, 120);
    else if (k === 'ended') next.ended = v ? now : undefined;
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    return null;
  }
  return next;
};

// All records (bounded): Map "<engine>-<id>" → record
export const readThreads = (root, { max = 2000 } = {}) => {
  const out = new Map();
  let names = [];
  try {
    names = fs.readdirSync(threadsDir(root)).filter((n) => n.endsWith('.json'));
  } catch {
    return out;
  }
  for (const n of names.slice(-max)) {
    const r = readRec(path.join(threadsDir(root), n));
    if (r) out.set(threadKey(r.engine, r.threadId), r);
  }
  return out;
};

// A title: the first line of a prompt, without internal tags (system reminders, slash-command wrappers), PDPA-redacted.
export const cleanTitle = (s) => {
  const t = String(s || '')
    .replace(/<(system-reminder|command-[a-z-]+|local-command-[a-z-]+|ide_[a-z_]+)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]{1,40}>/g, ' ');
  return summarize(t, 120);
};
// "short" chip text (~28 chars) + the full title for the tooltip — redaction happened in cleanTitle (or summarize)
export const shortTitle = (s, max = TITLE_MAX) => {
  const full = cleanTitle(s);
  return { short: full.length > max ? `${full.slice(0, max - 1)}…` : full, full };
};

const engineOf = (a) => (a.engine === 'codex' ? 'codex' : 'claude');
export const externalSessionId = (engine, threadId) => `ext-${engine}-${threadId}`;
export const EXT_SESSION_RE = /^ext-(claude|codex)-([A-Za-z0-9_-]{1,120})$/;

// r19 — top-level sessions that run OUTSIDE the office console (VS Code extension, a terminal, Codex) become session
// records too, so every orchestrator cat maps to exactly ONE session: its own (the drawer bug: web/app.js fell back to
// the selected office session). Mutates `agents`: the orchestrator and its whole delegation tree get that session id.
//   state: active | away (no event for idleMs — the cat walks out, nothing is ended) | ended (SessionEnd)
// Event time is used (never the server start), so a restart does not wake stale cats.
export const externalSessions = (agents, { now = Date.now(), idleMs = 20 * 60 * 1000, threads = new Map(), titles = new Map() } = {}) => {
  const byId = new Map(agents.map((a) => [a.agentId, a]));
  const RUN = ['working', 'thinking', 'waiting'];
  // r20 (r19 QA): a boss whose team is still busy is not idle — children (nested too) keep the session active
  const kids = new Map();
  for (const a of agents) if (a.parentAgentId) (kids.get(a.parentAgentId) || kids.set(a.parentAgentId, []).get(a.parentAgentId)).push(a);
  const teamActivity = (root) => {
    const team = [];
    let last = 0;
    let running = false;
    const seen = new Set([root.agentId]);
    const stack = [...(kids.get(root.agentId) || [])];
    while (stack.length) {
      const c = stack.pop();
      if (seen.has(c.agentId)) continue;
      seen.add(c.agentId);
      const cLast = Date.parse(c.lastActivityAt || c.startedAt || 0) || 0;
      // r20b: a child still "waiting" after the idle timeout never got its stop (the reducer's 90 s window clears a
      // silent working / thinking child unless it is a live registered process — that one keeps its boss active)
      if (RUN.includes(c.status) && !(c.status === 'waiting' && now - cLast > idleMs)) running = true;
      last = Math.max(last, cLast);
      team.push(c);
      stack.push(...(kids.get(c.agentId) || []));
    }
    return { running, last, team };
  };
  const out = [];
  for (const a of agents) {
    if (a.sessionId || a.parentAgentId || a.role !== 'angpao') continue;
    if (a.via && a.via !== 'external') continue; // console / session / spawn / bridge / subagent cats are not external
    const threadId = a.threadId;
    if (!threadId || !THREAD_ID_OK.test(threadId)) continue;
    const engine = engineOf(a);
    const rec = threads.get(threadKey(engine, threadId)) || {};
    const sid = externalSessionId(engine, threadId);
    const team = teamActivity(a);
    const last = Math.max(Date.parse(a.lastActivityAt || a.startedAt || 0) || 0, team.last);
    const running = RUN.includes(a.status);
    const state = a.ended ? 'ended' : !running && !team.running && now - last > idleMs ? 'away' : 'active';
    // r20b: the boss walked out (away) or ended → its orphans settle (idle) instead of "thinking" forever
    if (state !== 'active') {
      for (const c of team.team) {
        if (!RUN.includes(c.status)) continue;
        c.status = 'idle';
        c.since = new Date(Math.min(now, last + idleMs)).toISOString();
        if (state === 'ended') c.ended = true;
      }
    }
    // v1.8.1: what the session is doing NOW — explicit title → latest meaningful prompt → first one → ai-title (pickTitle).
    // `titles` (from the transcript): { explicit, ai } (a plain string = an explicit title, as before).
    const hint = titles.get(sid);
    const tx = typeof hint === 'string' ? { explicit: hint } : hint || {};
    const raw = pickTitle({ explicit: [tx.explicit, rec.threadName], latest: [a.liveTitle, rec.latestTitle], first: [rec.title, a.firstPrompt], ai: [tx.ai] });
    const t = shortTitle(raw);
    a.sessionId = sid;
    a.via = 'external';
    out.push({
      sessionId: sid, external: true, kind: 'external', engine, threadId, agentId: a.agentId, role: 'angpao',
      source: a.source || rec.source || (engine === 'codex' ? 'codex' : 'cli'), state, status: running ? 'running' : 'idle',
      title: t.short, titleFull: t.full, createdAt: a.startedAt, updatedAt: a.lastActivityAt, lastActivityAt: a.lastActivityAt,
      awaySince: state === 'away' ? new Date(last + idleMs).toISOString() : null,
    });
  }
  // the delegation tree inherits the session (nested children too)
  const sessionOf = (a, seen = new Set()) => {
    if (a.sessionId || !a.parentAgentId || seen.has(a.agentId)) return a.sessionId;
    seen.add(a.agentId);
    const p = byId.get(a.parentAgentId);
    a.sessionId = (p && sessionOf(p, seen)) || null;
    return a.sessionId;
  };
  for (const a of agents) sessionOf(a);
  return out;
};

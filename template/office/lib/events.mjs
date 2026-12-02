// Append / read / tail the redacted JSONL event log (.office/events.jsonl).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { officePaths, ensureDir, randomId, normalizeRole, normalizeEngine, workspaceInfo } from './paths.mjs';
import { summarize, redactDeep, scrubPaths } from './redact.mjs';

export const KINDS = [
  'session_start', 'turn_start', 'turn_end', 'prompt', 'tool_start', 'tool_end', 'status', 'subagent_spawn',
  'subagent_done', 'stop', 'limit', 'handoff', 'error', 'request', 'reply', 'media', 'proposal',
];
// proposal = round 12: a persona / protected-file change waiting for (or resolved by) the user — lib/proposals.mjs
// request / reply are synthesized from the bridge ledger (lib/bridge.mjs), never written by hooks.
// media = an image attached / produced (console or bridge): extension + bytes only, never a file name.

export const SESSION_ID_RE = /^chat_[A-Za-z0-9]{4,40}$/;
export const validCodexId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(id) && !Object.hasOwn(Object.prototype, id);

// Build a contract-shaped event. Everything free-text is redacted here, once.
export const makeEvent = (partial = {}) => {
  const detail = partial.detail && typeof partial.detail === 'object' ? redactDeep(partial.detail) : {};
  // Codex uses these protocol identifiers for joins. Redacting digits inside an ID breaks the join.
  if (partial.engine === 'codex') {
    for (const key of ['turnId', 'callId', 'parentAgentId']) {
      if (validCodexId(partial.detail?.[key])) detail[key] = partial.detail[key];
    }
  } else if (validCodexId(partial.detail?.parentAgentId) || validCodexId(partial.detail?.childAgentId)) {
    // r19: a parent given as a Claude session id (spawn --parent-session / CLAUDE_CODE_SESSION_ID) is a join key too —
    // an all-digit UUID used to come out as "[card]-[card]" and the child lost its session
    if (validCodexId(partial.detail?.parentAgentId)) detail.parentAgentId = partial.detail.parentAgentId;
  }
  // v1.8.2: the child an Agent / spawn_agent call started — the exact topic join key (never redacted)
  if (validCodexId(partial.detail?.childAgentId)) detail.childAgentId = partial.detail.childAgentId;
  for (const k of Object.keys(detail)) if (detail[k] === undefined || detail[k] === null) delete detail[k];
  return {
    v: 1,
    ts: partial.ts || new Date().toISOString(),
    id: partial.id || randomId('evt_'),
    engine: normalizeEngine(partial.engine),
    role: normalizeRole(partial.role),
    agentId: String(partial.agentId || 'unknown').slice(0, 120),
    sessionId: partial.sessionId ? String(partial.sessionId).slice(0, 120) : null, // the ENGINE's session / thread id
    // the office session (= the อั่งเปา console chat id) that summoned this agent; inherited by nested delegation
    officeSessionId: SESSION_ID_RE.test(partial.officeSessionId || '') ? partial.officeSessionId : null,
    // r19: where the session runs (lib/source.mjs) — office | vscode | cli | codex; omitted when unknown
    ...(['office', 'vscode', 'cli', 'codex'].includes(partial.source) ? { source: partial.source } : {}),
    kind: KINDS.includes(partial.kind) ? partial.kind : 'status',
    summary: summarize(partial.summary || ''),
    detail,
  };
};

// r21 (r21 QA): the path roots for scrubPaths — workflow root → ".", each project root of the .code-workspace → its
// folder name (both the given and the real path, so /tmp vs /private/tmp both match). Home is added by the caller.
const realOr = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};
export const pathRoots = (root) => {
  if (!root) return [];
  const out = [];
  const add = (p, label) => {
    for (const x of [p, realOr(p)]) if (x && !out.some((o) => o[0] === x)) out.push([x, label]);
  };
  add(path.resolve(root), '.');
  try {
    for (const f of workspaceInfo(root).folders) add(path.resolve(f.path), path.basename(f.path));
  } catch {
    /* the workflow root alone */
  }
  return out;
};
// Free text that becomes agents[].task / report (and the feed): no absolute path is ever stored.
const PATH_TEXT_KEYS = ['brief', 'report', 'task', 'error', 'topic'];
export const scrubEventPaths = (ev, opts) => {
  ev.summary = scrubPaths(ev.summary, opts);
  for (const k of PATH_TEXT_KEYS) if (typeof ev.detail?.[k] === 'string') ev.detail[k] = scrubPaths(ev.detail[k], opts);
  return ev;
};

export const appendEvent = (partial, root) => {
  const ev = scrubEventPaths(makeEvent(partial), { roots: pathRoots(root), home: os.homedir() });
  const { events } = officePaths(root);
  ensureDir(path.dirname(events));
  fs.appendFileSync(events, `${JSON.stringify(ev)}\n`);
  return ev;
};

const parseLines = (text) => {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const ev = JSON.parse(line);
      if (ev && ev.v === 1 && ev.kind) out.push(ev);
    } catch {
      /* skip torn / garbage lines */
    }
  }
  return out;
};

// Read the last `limit` events (reads at most `maxBytes` from the end of the file).
export const readEvents = (root, { limit = 5000, maxBytes = 8 * 1024 * 1024 } = {}) => {
  const { events } = officePaths(root);
  let fd;
  try {
    fd = fs.openSync(events, 'r');
  } catch {
    return [];
  }
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    let text = buf.toString('utf8');
    if (start > 0) text = text.slice(text.indexOf('\n') + 1);
    const list = parseLines(text);
    return list.slice(-limit);
  } finally {
    fs.closeSync(fd);
  }
};

// Incremental tail: returns new complete events since `offset` and the next offset.
export const tailEvents = (root, offset = 0) => {
  const { events } = officePaths(root);
  let fd;
  try {
    fd = fs.openSync(events, 'r');
  } catch {
    return { events: [], offset: 0 };
  }
  try {
    const size = fs.fstatSync(fd).size;
    if (size < offset) offset = 0; // file was truncated/rotated
    if (size === offset) return { events: [], offset };
    const buf = Buffer.alloc(size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset);
    const text = buf.toString('utf8');
    const lastNl = text.lastIndexOf('\n');
    if (lastNl === -1) return { events: [], offset };
    const complete = text.slice(0, lastNl + 1);
    return { events: parseLines(complete), offset: offset + Buffer.byteLength(complete) };
  } finally {
    fs.closeSync(fd);
  }
};

// Keep the log bounded: if over maxBytes, keep the newest keepLines lines.
export const compactEvents = (root, { maxBytes = 20 * 1024 * 1024, keepLines = 20000 } = {}) => {
  const { events } = officePaths(root);
  try {
    if (fs.statSync(events).size <= maxBytes) return false;
    const lines = fs.readFileSync(events, 'utf8').split('\n').filter(Boolean).slice(-keepLines);
    const tmp = `${events}.tmp`;
    fs.writeFileSync(tmp, `${lines.join('\n')}\n`);
    fs.renameSync(tmp, events);
    return true;
  } catch {
    return false;
  }
};

// ---- Agent-tool briefs (hooks/claude-hook.mjs: PreToolUse(Agent) → SubagentStart) -------------------
// SubagentStart has no prompt/description (verified on Claude Code 2.1.333), so the parent's PreToolUse parks a
// redacted brief (one 0600 file per call) and SubagentStart claims the oldest of the same session + type.
const BRIEF_TTL_MS = 60 * 60 * 1000;
const safeKey = (s) => String(s || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);

export const parkBrief = (dir, { sessionId, toolUseId, subagentType, description, prompt }, sum = summarize) => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${safeKey(sessionId)}.${Date.now()}.${safeKey(toolUseId) || Math.random().toString(36).slice(2)}.json`);
  const brief = { type: String(subagentType || ''), description: sum(description || "", 80), prompt: sum(prompt || "", 300), toolUseId: safeKey(toolUseId) };
  fs.writeFileSync(file, JSON.stringify(brief), { mode: 0o600 });
  return file;
};

export const claimBrief = (dir, { sessionId, agentType }) => {
  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  } catch {
    return null;
  }
  const now = Date.now();
  const mine = [];
  for (const f of files) {
    const [sid, at] = f.split('.');
    if (now - Number(at) > BRIEF_TTL_MS) fs.rmSync(path.join(dir, f), { force: true }); // stale
    else if (sid === safeKey(sessionId)) mine.push(f);
  }
  const read = (f) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    } catch {
      return null;
    }
  };
  // same subagent_type first, else the oldest of this session
  const ordered = [...mine.filter((f) => read(f)?.type === agentType), ...mine];
  for (const f of ordered) {
    const claimed = path.join(dir, `${f}.${process.pid}.claimed`);
    try {
      fs.renameSync(path.join(dir, f), claimed); // atomic: only one SubagentStart wins
    } catch {
      continue;
    }
    try {
      return JSON.parse(fs.readFileSync(claimed, 'utf8'));
    } catch {
      return null;
    } finally {
      fs.rmSync(claimed, { force: true });
    }
  }
  return null;
};


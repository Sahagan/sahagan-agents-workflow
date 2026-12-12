// Follow Codex JSONL rollouts and publish their redacted Office events. Console thread ownership
// comes from chats.json, written on thread.started. Inherited notify env never assigns ownership.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { officePaths, readJson, writeJson, isInside } from './paths.mjs';
import { appendEvent, tailEvents, validCodexId } from './events.mjs';
import { fromCodexRateLimits, recordLimit, textLooksLimited } from './limits.mjs';
import { shortCommand, execInputSummary } from './redact.mjs';
import { matchRoleId, roster } from './team.mjs';
import { codexNotifyDir, codexOwnersDir } from './codex-ingest.mjs';
import { codexSource } from './source.mjs';
import { promptTitle, briefTopic, messageTopic } from './title.mjs';
import { registerThread } from './threads.mjs';

// r19 (viewer): a top-level Codex thread whose session_meta.cwd is inside the workflow root and that was started from the
// VS Code extension (originator codex_vscode / source vscode) or the interactive CLI is admitted on its own — it is the
// user's อั่งเปา there. `codex exec` threads (source exec: spawned workers, scripts) are admitted only when a wrapper
// (bin/spawn.mjs) registered them in codex-thread-owners/, or through notify. Unknown surfaces (source 'codex' — e.g.
// ChatGPT desktop app) are NOT auto-admitted; they require the notify hook (external=true) or chats.json registration.
// Discovery is a BOUNDED index: today and yesterday every tick, and every DISCOVER_MS the newest DISCOVER_DAYS day
// folders by file mtime, so an old thread resumed today is found too.
const DISCOVER_MS = 30_000;
const DISCOVER_DAYS = 30;
const ORCHESTRATOR = 'angpao';

const RECENT_MS = 6 * 3600 * 1000;
const HELPER = 'unassigned';
const CALLS = new Set(['function_call', 'custom_tool_call', 'local_shell_call']);
const RESULTS = new Set(['function_call_output', 'custom_tool_call_output']);
const TERMINAL = new Map([['completed', 0], ['errored', 1], ['failed', 1], ['shutdown', 1], ['cancelled', 1]]);
const turnKey = (threadId, turnId) => `${threadId}.${turnId}`;
const entries = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};
const json = (value) => {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

export const codexSessionsDir = (env = process.env) => path.join(env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');

const recentRollouts = (base) => {
  const out = [];
  for (let back = 0; back < 2; back++) {
    const day = new Date();
    day.setDate(day.getDate() - back);
    const dir = path.join(base, String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'));
    for (const f of entries(dir)) if (f.isFile() && f.name.startsWith('rollout-') && f.name.endsWith('.jsonl')) out.push(path.join(dir, f.name));
  }
  return out;
};

// newest day folders first: sessions/YYYY/MM/DD
const dayDirs = (base, max) => {
  const out = [];
  const num = (d) => entries(d).filter((e) => e.isDirectory() && /^\d+$/.test(e.name)).map((e) => e.name).sort().reverse();
  for (const y of num(base)) {
    for (const m of num(path.join(base, y))) {
      for (const d of num(path.join(base, y, m))) {
        out.push(path.join(base, y, m, d));
        if (out.length >= max) return out;
      }
    }
  }
  return out;
};

const archivedRollouts = function* (dir) {
  for (const f of entries(dir)) {
    const file = path.join(dir, f.name);
    if (f.isDirectory()) yield* archivedRollouts(file);
    else if (f.isFile() && f.name.startsWith('rollout-') && f.name.endsWith('.jsonl')) yield file;
  }
};

const readMeta = (file) => {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(Math.min(fs.fstatSync(fd).size, 4 * 1024 * 1024));
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    const end = buf.indexOf(10, 0);
    if (end < 0 || end >= bytes) return null;
    const meta = json(buf.toString('utf8', 0, end));
    return meta?.type === 'session_meta' ? { ...meta.payload, timestamp: meta.payload?.timestamp || meta.timestamp } : null;
  } finally {
    fs.closeSync(fd);
  }
};

// r22c: Codex keeps explicit thread names (/rename) in $CODEX_HOME/session_index.jsonl — one JSON line per change,
// {id, thread_name, updated_at}, the last line for an id wins. Only the tail is read (bounded), and only names of threads
// this watcher follows are used. Missing file / bad lines = no names.
const INDEX_TAIL = 1024 * 1024;
export const readSessionIndex = (file) => {
  const names = new Map();
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - INDEX_TAIL);
    const buf = Buffer.alloc(size - start);
    const read = fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8', 0, read).split('\n');
    if (start > 0) lines.shift(); // a partial first line
    for (const line of lines) {
      const o = json(line.trim());
      if (!o || !validCodexId(o.id) || typeof o.thread_name !== 'string') continue;
      const name = o.thread_name.replace(/\s+/g, ' ').trim();
      if (name) names.set(o.id, name);
      else names.delete(o.id);
    }
  } catch {
    // no index (older Codex, nothing renamed yet)
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return names;
};

export const createCodexWatcher = (root, { sessionsDir = codexSessionsDir(), sessionIndex = path.join(path.dirname(sessionsDir), 'session_index.jsonl'), onEvent = () => {} } = {}) => {
  const p = officePaths(root);
  const stateFile = path.join(p.cache, 'codex-watch.json');
  const notifyDir = codexNotifyDir(root);
  const saved = readJson(stateFile, {}) || {};
  const state = saved.version === 2 ? saved : { version: 2, threads: {}, stops: {} };
  let dirty = false;
  // Recover a Stop appended before an interruption that prevented the cursor checkpoint.
  for (const ev of tailEvents(root).events) {
    if (ev.engine === 'codex' && ev.kind === 'stop' && validCodexId(ev.sessionId) && validCodexId(ev.detail?.turnId)) {
      const key = turnKey(ev.sessionId, ev.detail.turnId);
      if (!state.stops[key]) {
        state.stops[key] = true;
        dirty = true;
      }
    }
  }
  const files = new Map();
  const ignored = new Set();
  const lastArchiveLookup = new Map();

  const rememberFile = (file, { recent = false } = {}) => {
    if (ignored.has(file)) return;
    try {
      if (recent && Date.now() - fs.statSync(file).mtimeMs > RECENT_MS) return;
      const meta = readMeta(file);
      if (!validCodexId(meta?.id)) return;
      const child = meta.source?.subagent?.thread_spawn;
      // Keep structural metadata only. In particular, session_meta can carry base instructions.
      files.set(meta.id, {
        file, cwd: meta.cwd, ts: meta.timestamp, parent: child?.parent_thread_id, source: codexSource(meta),
        exec: meta.source === 'exec' || meta.originator === 'codex_exec',
        agentPath: [child?.agent_path, meta.agent_path].find((value) => typeof value === 'string'),
        agentRole: child?.agent_role || meta.agent_role,
      });
      ignored.add(file);
    } catch {
      // A partially written or removed file can be retried on the next tick.
    }
  };

  const emit = (threadId, owner, partial) => {
    const ev = appendEvent({
      engine: 'codex', role: owner.role, agentId: owner.agentId, sessionId: threadId,
      officeSessionId: owner.officeSessionId, source: owner.source || (owner.officeSessionId ? 'office' : undefined), ...partial,
      detail: { ...(owner.parentAgentId ? { parentAgentId: owner.parentAgentId } : {}), ...partial.detail },
    }, root);
    onEvent(ev);
  };

  const stop = (threadId, owner, { turnId, ts, report, source }) => {
    if (!validCodexId(turnId)) return;
    const key = turnKey(threadId, turnId);
    if (state.stops[key]) return;
    emit(threadId, owner, {
      ts, kind: 'stop', summary: report || 'codex turn complete',
      detail: { turnId, source, ...(report ? { report } : { code: 'codex_turn_complete' }) },
    });
    state.stops[key] = true;
    dirty = true;
  };

  const done = (threadId, owner, f, { ts, exitCode, report }) => {
    if (!owner.parentAgentId || owner.wrapped || f.done || (f.startedAt && Date.parse(ts) < Date.parse(f.startedAt))) return;
    emit(threadId, owner, {
      ts, kind: 'subagent_done', summary: report || (exitCode ? 'Codex helper failed' : 'Codex helper finished'),
      detail: { via: 'subagent', exitCode, report },
    });
    f.done = true;
    dirty = true;
  };

  const spawnRole = (args) => {
    const role = matchRoleId(root, args?.agent_type) || matchRoleId(root, args?.task_name) || matchRoleId(root, args?.role);
    if (role) return role;
    const prompt = args?.message ?? args?.prompt;
    if (typeof prompt !== 'string') return null;
    const roles = new Set();
    for (const [, marker] of prompt.matchAll(/^[ \t]*(?:[-*][ \t]+)?(?:role|role_id|office_role)[ \t]*[:=][ \t]*([^\r\n]+)$/gim)) {
      const name = marker.trim().replace(/^[`'"]|[`'"]$/g, '').toLowerCase();
      const id = matchRoleId(root, name);
      const definition = roster(root).roles.find((r) => r.id === id);
      if (definition && [definition.id, definition.name, definition.name_en, ...definition.match].some((alias) => alias.trim().toLowerCase() === name)) roles.add(id);
    }
    return roles.size === 1 ? [...roles][0] : null;
  };

  // v1.8.2: the child's topic from the parent's spawn_agent call — the delegated message, else a task_name that is not
  // just a roster role ("fix_login_bug" → "fix login bug"). Only the cleaned ≤120-char topic is kept in the cursor state.
  const spawnTopic = (args) => {
    const msg = args?.message ?? args?.prompt;
    // r23b: the `Task:` line / first non-preamble line — never "Role brief: you are …"; nothing → null (child prompt wins)
    const fromMsg = typeof msg === 'string' ? messageTopic(msg.slice(0, 1200)) : null;
    if (fromMsg) return fromMsg;
    const name = typeof args?.task_name === 'string' ? args.task_name.split('/').pop().replace(/[_-]+/g, ' ').trim() : '';
    return name && !matchRoleId(root, name) && !matchRoleId(root, args.task_name) ? briefTopic(name) : null;
  };
  const CHILD_KEY = /^\/root\/[\w/-]+$/;

  const handleLine = (threadId, owner, f, o) => {
    const pl = o?.payload || {};
    const ts = o?.timestamp;
    if (o?.type === 'event_msg') {
      // r19: the title comes from user DISPLAY items (never a raw role:user response row). v1.8.1: the latest meaningful
      // one is the live title (a "$skill" / "ok" keeps the previous one — lib/title.mjs); the first meaningful one stays `title`
      if (pl.type === 'item_completed' && pl.item?.type === 'UserMessage') {
        const text = Array.isArray(pl.item.content) ? pl.item.content.map((c) => c?.text || '').join(' ') : '';
        const t = text.trim() ? promptTitle(text) : null;
        if (t) registerThread(root, { engine: 'codex', threadId, title: text, latestTitle: text });
      }
      // (an explicit Codex thread name comes from $CODEX_HOME/session_index.jsonl — readSessionIndex below)
      // r22c: the title is computed from the FULL message (the event summary is cut at 140 chars)
      if (pl.type === 'user_message' && pl.message) emit(threadId, owner, { ts, kind: 'prompt', summary: pl.message, detail: { title: promptTitle(pl.message) || '' } });
      else if (pl.type === 'task_started') {
        f.startedAt = ts;
        f.turnId = pl.turn_id;
        f.done = false;
        emit(threadId, owner, { ts, kind: 'status', summary: 'codex เริ่ม turn', detail: { code: 'codex_turn_start', turnId: pl.turn_id } });
      } else if (pl.type === 'task_complete') {
        const report = pl.last_agent_message;
        stop(threadId, owner, { ts, turnId: pl.turn_id || f.turnId, report, source: 'rollout' });
        done(threadId, owner, f, { ts, exitCode: 0, report });
      } else if (pl.type === 'turn_aborted') {
        // v1.7.0: SIGINT ("interrupt & send" / Ctrl-C) ends a turn with turn_aborted instead of task_complete (verified on
        // codex-cli 0.172.0) — settle the feed and a native child's status the same way, as an interrupted turn.
        stop(threadId, owner, { ts, turnId: pl.turn_id || f.turnId, report: 'codex turn interrupted', source: 'rollout' });
        done(threadId, owner, f, { ts, exitCode: 130, report: 'interrupted' });
      } else if (pl.type === 'token_count' && pl.rate_limits) {
        const ev = recordLimit(fromCodexRateLimits(pl.rate_limits), { ...owner, sessionId: threadId }, root);
        if (ev) onEvent(ev);
      } else if ((pl.type === 'error' || pl.type === 'stream_error') && textLooksLimited(pl.message)) {
        const ev = recordLimit({ engine: 'codex', level: 'hit', usedPercent: null, resetAt: null, source: 'transcript' }, { ...owner, sessionId: threadId }, root);
        if (ev) onEvent(ev);
      }
      return;
    }
    if (o?.type !== 'response_item') return;
    if (CALLS.has(pl.type)) {
      const tool = pl.name || pl.type;
      const args = json(pl.arguments);
      const cmd = pl.action?.command || args?.cmd || args?.command;
      const command = cmd ? shortCommand(cmd) : tool === 'exec' ? execInputSummary(pl.input) : '';
      const summary = command ? `${tool}: ${command}` : tool;
      const detail = { tool, command: command || undefined, callId: pl.call_id };
      if (validCodexId(pl.call_id)) f.calls[pl.call_id] = { detail, summary, ...(tool === 'spawn_agent' ? { role: spawnRole(args), topic: spawnTopic(args) } : {}) };
      emit(threadId, owner, { ts, kind: 'tool_start', summary, detail });
    } else if (RESULTS.has(pl.type)) {
      const call = Object.hasOwn(f.calls, pl.call_id) ? f.calls[pl.call_id] : null;
      if (!call) return;
      delete f.calls[pl.call_id];
      const result = json(pl.output);
      const output = typeof pl.output === 'string' ? pl.output : pl.output?.output || '';
      const exit = /^(?:Process )?exit(?:ed with)? code\s*[: ]\s*(-?\d+)/im.exec(output);
      const ok = !pl.is_error && !result?.is_error && !result?.error &&
        (exit ? Number(exit[1]) === 0 : result?.exit_code == null || result.exit_code === 0);
      emit(threadId, owner, { ts, kind: 'tool_end', summary: call.summary, detail: { ...call.detail, ok } });
      if (call.detail.tool === 'spawn_agent' && ok) {
        // v1.8.2: Codex 0.172 v2 answers with the canonical path in `task_name` only (joined to the child's
        // session_meta agent_path); v1 with agent_id; older builds thread_id / agent_path
        for (const key of [result?.agent_id, result?.thread_id, result?.agent_path, result?.task_name]) {
          if (typeof key !== 'string' || !(validCodexId(key) || CHILD_KEY.test(key))) continue;
          f.children[key] = call.role;
          if (call.topic) (f.topics ||= {})[key] = call.topic;
        }
      } else if (call.detail.tool === 'wait_agent' && !result?.timed_out && result?.status && typeof result.status === 'object') {
        for (const [id, status] of Object.entries(result.status)) {
          const label = typeof status === 'string' ? status.toLowerCase() : Object.keys(status || {}).find((x) => TERMINAL.has(x.toLowerCase()))?.toLowerCase();
          if (TERMINAL.has(label) && (validCodexId(id) || /^\/root\/[\w/-]+$/.test(id))) {
            f.completed ||= {};
            f.completed[id] = { ts, exitCode: TERMINAL.get(label) };
          }
        }
      }
    } else if (pl.type === 'web_search_call') {
      emit(threadId, owner, { ts, kind: 'tool_start', summary: 'WebSearch', detail: { tool: 'WebSearch' } });
    }
  };

  const scan = (threadId, owner, { rollouts }) => {
    const meta = files.get(threadId);
    if (!meta) return;
    let f = state.threads[threadId];
    if (!f) {
      const old = saved.files?.[meta.file];
      // Preserve old cursors; the old watcher recorded stops without a turn id.
      f = state.threads[threadId] = { file: meta.file, offset: old?.mine ? old.offset : 0, calls: {}, children: {} };
      // r19: the thread index (transcript reader, cat → thread); the path is re-validated on every read
      registerThread(root, { engine: 'codex', threadId, agentId: owner.agentId, parentAgentId: owner.parentAgentId, officeSessionId: owner.officeSessionId, transcriptPath: meta.file, cwd: typeof meta.cwd === 'string' ? meta.cwd : undefined, source: owner.source || meta.source, role: owner.role });
      if (owner.parentAgentId && !owner.wrapped) {
        emit(threadId, owner, { ts: meta.ts, kind: 'subagent_spawn', summary: 'Codex helper started', detail: { via: 'subagent', ...(owner.topic ? { topic: owner.topic, topicSource: 'join' } : {}) } });
        if (owner.topic) f.topicSent = owner.topic;
      } else if (!old?.mine) emit(threadId, owner, { ts: meta.ts, kind: 'session_start', summary: 'codex session' });
      dirty = true;
    }
    // v1.8.2: the parent's spawn_agent result arrived after the child was first seen → its topic now (lifecycle untouched)
    if (owner.topic && owner.parentAgentId && !owner.wrapped && f.topicSent !== owner.topic) {
      emit(threadId, owner, { kind: 'status', summary: '', detail: { topic: owner.topic, topicSource: 'join' } });
      f.topicSent = owner.topic;
      dirty = true;
    }
    if (!rollouts || fs.statSync(meta.file).size <= f.offset) return;
    const fd = fs.openSync(meta.file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      if (size <= f.offset) return;
      const buf = Buffer.alloc(size - f.offset);
      const read = fs.readSync(fd, buf, 0, buf.length, f.offset);
      const end = buf.lastIndexOf(10, read - 1);
      if (!read || end < 0) return;
      const lines = buf.toString('utf8', 0, end).split('\n');
      if (f.offset === 0) lines.shift();
      for (const line of lines) handleLine(threadId, owner, f, json(line));
      f.offset += end + 1;
      dirty = true;
    } finally {
      fs.closeSync(fd);
    }
  };

  for (const f of Object.values(state.threads)) {
    if (f.file) rememberFile(f.file);
  }

  // r22c: explicit Codex thread names → the thread index (threadName wins over prompts in lib/title.mjs pickTitle)
  let indexStamp = '';
  const named = new Map();
  const applyThreadNames = (resolved) => {
    let st;
    try {
      st = fs.statSync(sessionIndex);
    } catch {
      return;
    }
    const stamp = `${st.size}:${st.mtimeMs}:${resolved.size}`;
    if (stamp === indexStamp) return;
    indexStamp = stamp;
    for (const [id, name] of readSessionIndex(sessionIndex)) {
      const owner = resolved.get(id);
      if (!owner || owner.parentAgentId || named.get(id) === name) continue;
      registerThread(root, { engine: 'codex', threadId: id, threadName: name });
      named.set(id, name);
    }
  };

  let lastDiscover = 0;
  const discover = () => {
    if (Date.now() - lastDiscover < DISCOVER_MS) return;
    lastDiscover = Date.now();
    for (const dir of dayDirs(sessionsDir, DISCOVER_DAYS)) {
      for (const e of entries(dir)) if (e.isFile() && e.name.startsWith('rollout-') && e.name.endsWith('.jsonl')) rememberFile(path.join(dir, e.name), { recent: true });
    }
  };

  const tick = ({ rollouts = true } = {}) => {
    const owners = new Map();
    for (const chat of Object.values(readJson(p.chats, {}))) {
      if (chat.engine !== 'codex' || !chat.agentId || !validCodexId(chat.sessionKey)) continue;
      owners.set(chat.sessionKey, { agentId: chat.agentId, role: chat.role, officeSessionId: chat.sessionId || (chat.kind === 'session' ? chat.chatId : null) });
    }
    for (const f of entries(codexOwnersDir(root))) {
      const id = path.basename(f.name, '.json');
      if (!f.isFile() || !f.name.endsWith('.json') || !validCodexId(id) || owners.has(id)) continue;
      const owner = readJson(path.join(codexOwnersDir(root), f.name), null);
      // r19: a wrapper (bin/spawn.mjs) owns this run's process lifecycle → the rollout never emits spawn / done for it
      if (owner?.agentId) owners.set(id, { ...owner, wrapped: true });
    }
    const notifications = entries(notifyDir).filter((f) => f.isFile() && f.name.endsWith('.json')).map((f) => {
      const file = path.join(notifyDir, f.name);
      return { file, note: readJson(file, null) };
    });
    if (rollouts || notifications.length) {
      for (const file of recentRollouts(sessionsDir)) rememberFile(file, { recent: true });
      if (rollouts) discover();
      const wanted = new Set([...(rollouts ? owners.keys() : []), ...notifications.map(({ note }) => note?.threadId)]);
      for (const meta of files.values()) if (meta.parent) wanted.add(meta.parent);
      for (const id of wanted) {
        if (!validCodexId(id) || files.has(id) || Date.now() - (lastArchiveLookup.get(id) || 0) < 30_000) wanted.delete(id);
      }
      if (wanted.size) {
        for (const file of archivedRollouts(sessionsDir)) {
          for (const id of wanted) {
            if (!file.endsWith(`-${id}.jsonl`)) continue;
            rememberFile(file);
            if (files.has(id)) wanted.delete(id);
            break;
          }
          if (!wanted.size) break;
        }
        for (const id of wanted) lastArchiveLookup.set(id, Date.now());
      }
    }
    // r19: a top-level external thread is the user's อั่งเปา over there (no longer a nameless helper)
    for (const [id, f] of Object.entries(state.threads)) {
      if (f.external && !owners.has(id)) owners.set(id, { agentId: `codex-${id}`, role: ORCHESTRATOR, source: files.get(id)?.source || 'codex' });
    }
    for (const { note } of notifications) {
      const meta = files.get(note?.threadId);
      if (note?.external && meta && !meta.parent && typeof meta.cwd === 'string' && isInside(meta.cwd, root) && !owners.has(note.threadId)) {
        owners.set(note.threadId, { agentId: `codex-${note.threadId}`, role: ORCHESTRATOR, source: meta.source || 'codex' });
      }
    }
    if (rollouts) {
      for (const [id, meta] of files) {
        if (owners.has(id) || meta.parent || meta.exec || !['vscode', 'cli'].includes(meta.source)) continue;
        if (typeof meta.cwd !== 'string' || !isInside(meta.cwd, root)) continue;
        owners.set(id, { agentId: `codex-${id}`, role: ORCHESTRATOR, source: meta.source });
        const f = state.threads[id];
        if (f && !f.external) {
          f.external = true;
          dirty = true;
        }
      }
    }

    const seen = new Set();
    const resolved = new Map();
    const follow = (id) => {
      if (seen.has(id)) return resolved.get(id);
      seen.add(id);
      const meta = files.get(id);
      let owner = owners.get(id);
      if (meta?.parent) {
        const parent = follow(meta.parent);
        if (!parent) return null;
        const children = state.threads[meta.parent]?.children || {};
        const match = [id, meta.agentPath].find((key) => Object.hasOwn(children, key) && children[key]);
        const role = (match && children[match]) ||
          matchRoleId(root, meta.agentPath?.split('/').at(-1)) || matchRoleId(root, meta.agentRole) || HELPER;
        const topics = state.threads[meta.parent]?.topics || {};
        const tkey = [id, meta.agentPath].find((key) => typeof key === 'string' && Object.hasOwn(topics, key));
        owner = { agentId: `codex-${id}`, role, parentAgentId: parent.agentId, officeSessionId: parent.officeSessionId, source: parent.source, ...(tkey ? { topic: topics[tkey] } : {}) };
      }
      if (!owner) return null;
      resolved.set(id, owner);
      try {
        scan(id, owner, { rollouts });
      } catch {
        // A missing or broken file must not stop ingestion of other threads.
      }
      return owner;
    };

    for (const id of rollouts ? new Set([...owners.keys(), ...files.keys()]) : notifications.map(({ note }) => note?.threadId)) follow(id);
    if (rollouts) applyThreadNames(resolved);
    for (const [id, owner] of resolved) {
      const meta = files.get(id);
      const f = state.threads[id];
      const pending = state.threads[meta?.parent]?.completed;
      if (!f || !pending) continue;
      for (const target of new Set([id, meta.agentPath])) {
        if (!Object.hasOwn(pending, target)) continue;
        done(id, owner, f, pending[target]);
        delete pending[target];
        dirty = true;
      }
    }
    for (const { file, note } of notifications) {
      const id = note?.threadId;
      const owner = resolved.get(id);
      if (owner) {
        stop(id, owner, { ...note, source: 'notify' });
        const f = state.threads[id];
        if (f && note.external && !owner.parentAgentId && owner.agentId === `codex-${id}` && !f.external) {
          f.external = true;
          dirty = true;
        }
        // A delayed notify for a previous turn must not finish a reused native helper.
        if (f && (!f.turnId || f.turnId === note.turnId)) done(id, owner, f, { ...note, exitCode: 0 });
      } else if (note && Date.now() - Date.parse(note.ts) < RECENT_MS) continue;
      try {
        fs.rmSync(file, { force: true });
      } catch {
        // A queued duplicate is harmless.
      }
    }
    if (dirty) {
      try {
        writeJson(stateFile, state);
        dirty = false;
      } catch {
        // Retry the checkpoint next tick.
      }
    }
  };

  return { tick };
};

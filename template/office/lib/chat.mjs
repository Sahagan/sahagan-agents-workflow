// Office Console — talk to one role on one engine from the browser (a person's own session, like a
// terminal). Round 8: every อั่งเปา (orchestrator) chat is an office SESSION (lib/sessions.mjs): its chat id is
// the sessionId that every teammate it wakes carries (OFFICE_SESSION_ID → hooks, spawn, `aw ask` → bridge).
// The orchestrator delegates from inside its own turn (native agents / Claude bridge, lib/engines.mjs); other roles
// are "Advanced" direct chats and may be linked to a session with `sessionId`.
//
// Each turn = one headless CLI process via bin/spawn.mjs (API-key env stripped, login checked,
// registry + office events, raw output only in .office/logs/<agentId>.log). Continuing a chat resumes
// the engine's own session id (`claude --resume`, `codex exec resume`).
// Persisted: .office/chats.json metadata only (titles redacted, ≤60 chars). Message bodies are kept
// in memory for the live stream only.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { CODE_DIR, officePaths, readJson, writeJson, randomId, ENGINES, isInside, workspaceInfo } from './paths.mjs';
import { isRole, roleIds, kindOf, ORCHESTRATOR } from './team.mjs';
import { transition, effectiveState, SessionError, defaultTitle, END_SKILL } from './sessions.mjs';
import { summarize, shortCommand } from './redact.mjs';
import { isAck, isCommandPrompt } from './title.mjs';
import { parseSkillCommand, hasSkill, turnPrompt, skillBody } from './skills.mjs';
import { buildContext, chatCommand, claudeStdin, stdinFor, isStreamJsonInput, checkSubscriptionLoginAsync, scrubApiEnv, permissionsFor } from './engines.mjs';
import { appendEvent } from './events.mjs';
import { fromClaudeRateLimitEvent, recordLimit } from './limits.mjs';
import { findUpload, mediaConfig, resolveProduced, imagePathsInText, allowedRoots, toMediaRel, resolveDownload, IMAGE_EXT_RE } from './media.mjs';
import { accessRoots, setFolder, displayPath, homeDir } from './folders.mjs';
import { createAccessTracker, ACCESS_NOTE } from './access.mjs';
import { protectedPaths } from './protect.mjs';
import { findGitDirs, checkAfterTurn } from './gitguard.mjs';
import { writeGitProposal } from './proposals.mjs';
import { createStateStore, stateDirFor, stateDirUnsafe, normalizeAccess, reconcileDelivery, MESSAGE_ID_RE, psInfo } from './fullaccess.mjs';
import { killTree, stopTree } from './killtree.mjs';
import { collectGenerated, codexHomeDir } from './codex-images.mjs';

// v1.7.0 — Full access + messages sent while a chat works (office/README.md "Access modes", "Steering").
//  - access: 'standard' (default) | 'full', per chat, set ONLY by the human (setAccess, token-checked API). Stored in the
//    server-private state folder (lib/fullaccess.mjs), never in .office/. Plan mode always wins (read-only). The policy
//    actually dispatched is sent with every 'start' event (the badge shows that, not the wish).
//  - a message sent while a turn runs is queued durably (state folder) and delivered exactly once:
//      Claude STANDARD: written to the open stdin as another stream-json user line → consumed at the next tool boundary
//        (replay = delivery evidence). Only when the running turn has the same access + mode as the chat now; else next turn.
//      Claude FULL (r16c: text input, so the claude.ai connectors load — lib/engines.mjs claudeInputFormat) and Codex:
//        no input mid-turn → the next turn (`--resume` / `exec resume`) right after this one ends.
//    "interrupt & send": live Claude → control_request interrupt + the line; full Claude / Codex → ONE SIGINT to the
//    spawn wrapper (it forwards it once to the CLI; codex writes turn_aborted) → the queue runs as the next turn.
//    After a restart, entries that were being sent are reconciled against the engine's own transcript (delivered /
//    uncertain); queued ones wait for the human (Send now / cancel). Nothing is resent blindly.
const CLAUDE_INTERRUPT = `${JSON.stringify({ type: 'control_request', request_id: 'office_interrupt', request: { subtype: 'interrupt' } })}\n`;
const INTERRUPT_GRACE_MS = 15000;
const LIVE_IDLE_MS = 90000;

export class ChatError extends Error {
  constructor(status, message, code = undefined) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

const MAX_REQUESTS = 200; // access requests kept in memory (per server run)
const MAX_FILES_PER_TURN = 20; // ⬇ download chips per turn
const MAX_MESSAGE = 20000;
const MAX_BUFFER = 1000;
const MAX_MEDIA_INDEX = 50; // per chat, in chats.json (paths only — never image bytes)
const CLAUDE_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const MAX_TITLE = 60;

// Title from a message the user really typed: redacted, ≤60 chars. null for a "/skill" command
// ("/session-start", "/session-end", …) — those never name a session. Once named, an office session keeps that title (an
// explicit title: the user's rename, else its first real message — r9).
export const titleFromMessage = (text) => {
  const t = typeof text === 'string' ? text.trim() : '';
  // v1.8.1: nor a skill body / command wrapper, nor a pure acknowledgement ("ok", "ลุยต่อ") — lib/title.mjs
  if (!t || parseSkillCommand(t) || isCommandPrompt(t) || isAck(t)) return null;
  return summarize(t, MAX_TITLE) || null;
};

// r20 (r19 QA): two sessions must never share an automatic title (two "Session · … 14:21" cats looked alike) →
// " · 2", " · 3", … on the newer one. `taken` = the titles of the OTHER sessions. A title the user typed is kept as-is.
export const uniqueTitle = (title, taken) => {
  const set = taken instanceof Set ? taken : new Set(taken);
  if (!set.has(title)) return title;
  for (let n = 2; n < 1000; n += 1) if (!set.has(`${title} · ${n}`)) return `${title} · ${n}`;
  return title;
};

// workspaceInfo moved to lib/paths.mjs (round 10: engines.mjs scopes Edit/Write to these folders); re-exported here.
export { workspaceInfo };

// Path-traversal guard: cwd must resolve (symlinks included) inside an allowed folder.
export const resolveCwd = (root, cwd) => {
  if (!cwd) return root;
  if (typeof cwd !== 'string' || cwd.includes('\0')) throw new ChatError(400, 'invalid cwd');
  let real;
  try {
    real = fs.realpathSync(path.resolve(root, cwd));
  } catch {
    throw new ChatError(400, 'cwd does not exist');
  }
  if (!fs.statSync(real).isDirectory()) throw new ChatError(400, 'cwd is not a directory');
  const allowed = workspaceInfo(root).folders.map((f) => {
    try {
      return fs.realpathSync(f.path);
    } catch {
      return f.path;
    }
  });
  if (!allowed.some((dir) => isInside(real, dir))) throw new ChatError(403, 'cwd is outside the workspace folders');
  return real;
};

const relTo = (root, f) => {
  if (typeof f !== 'string') return '';
  const rel = path.relative(root, f);
  return rel && !rel.startsWith('..') ? rel : path.basename(f);
};

// One parsed stream line → console events. Only short descriptors for tools (never raw input/output).
export const parseStreamLine = (engine, line, root) => {
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    return [];
  }
  if (!o || typeof o !== 'object') return [];
  const out = [];
  if (engine === 'claude') {
    if (o.type === 'system' && o.subtype === 'init' && o.session_id) out.push({ type: 'session', sessionKey: o.session_id });
    // --replay-user-messages: the CLI echoes each stdin user line when it consumes it (tool results are not replays)
    if (o.type === 'user' && o.isReplay === true) out.push({ type: 'replay' });
    if (o.type === 'assistant' && Array.isArray(o.message?.content)) {
      for (const c of o.message.content) {
        if (c.type === 'text' && c.text) out.push({ type: 'delta', text: c.text });
        else if (c.type === 'tool_use') {
          const inp = c.input || {};
          const fp = inp.file_path || inp.notebook_path;
          const target = fp ? relTo(root, fp) : inp.pattern || inp.description || '';
          out.push({ type: 'tool', tool: c.name, summary: summarize(`${c.name}${target ? ` ${target}` : ''}`, 120) });
          if (CLAUDE_WRITE_TOOLS.has(c.name) && typeof fp === 'string' && IMAGE_EXT_RE.test(fp)) out.push({ type: 'media_candidate', path: fp });
        }
      }
    }
    if (o.type === 'result') out.push({ type: 'result', ok: !o.is_error && o.subtype === 'success', summary: summarize(o.result || o.subtype || '', 140), sessionKey: o.session_id || null });
    if (o.type === 'rate_limit_event') {
      const limit = fromClaudeRateLimitEvent(o);
      if (limit) out.push({ type: 'limit', limit });
    }
    return out;
  }
  // codex exec --json (codex-cli 0.172.0)
  if (o.type === 'thread.started' && o.thread_id) out.push({ type: 'session', sessionKey: o.thread_id });
  if (o.type === 'turn.started') out.push({ type: 'replay' }); // the prompt was accepted (delivery evidence)
  const item = o.item || {};
  if (o.type === 'item.completed' && item.type === 'agent_message' && item.text) out.push({ type: 'delta', text: item.text });
  if (o.type === 'item.completed' && item.type !== 'agent_message' && item.type !== 'reasoning') {
    // file changes, and any item that names an output file (image generation saves, etc.)
    const paths = [...(Array.isArray(item.changes) ? item.changes.map((c) => c && c.path) : []), item.path, item.saved_path, item.output_path, item.file_path];
    for (const fp of paths) if (typeof fp === 'string' && IMAGE_EXT_RE.test(fp)) out.push({ type: 'media_candidate', path: fp });
  }
  if (o.type === 'item.started' && item.type && item.type !== 'agent_message' && item.type !== 'reasoning') {
    const what = item.type === 'command_execution' ? (shortCommand(item.command) ? `shell: ${shortCommand(item.command)}` : 'shell') : item.type === 'web_search' ? 'WebSearch' : item.type === 'file_change' ? `edit ${(item.changes || []).map((c) => relTo(root, c.path)).join(', ')}` : item.type;
    out.push({ type: 'tool', tool: item.type === 'web_search' ? 'WebSearch' : item.type, summary: summarize(what, 120) });
  }
  if (o.type === 'turn.completed') out.push({ type: 'result', ok: true, summary: '' });
  if (o.type === 'turn.failed' || o.type === 'error') out.push({ type: 'error', message: summarize(o.error?.message || o.message || 'codex error', 200) });
  return out;
};

// Upload ids → stored files ({ id, kind, file, mime, bytes, ext }). Throws ChatError on a bad / unknown id or too many.
export const resolveAttachments = (root, ids, max) => {
  if (ids === undefined || ids === null) return [];
  if (!Array.isArray(ids)) throw new ChatError(400, 'attachments must be an array of upload ids');
  if (ids.length > max) throw new ChatError(413, `at most ${max} files per message (office/config.json media.maxAttachments)`);
  const out = [];
  for (const id of ids) {
    const u = findUpload(root, id);
    if (!u) throw new ChatError(400, 'unknown attachment — upload it again');
    if (!out.some((x) => x.id === u.id)) out.push(u);
  }
  return out;
};

// sign(kind, ref) → URL: kind "upload" (ref = upload id) | "file" (ref = media path). Given by the server
// (it owns the HMAC key); tests may pass their own.
export const createChatManager = ({ root, config, spawnScript = path.join(CODE_DIR, 'bin', 'spawn.mjs'), loginCheck = checkSubscriptionLoginAsync, onChange = () => {}, sign = (kind, ref) => (kind === 'upload' ? `/media/upload/${ref}` : kind === 'upload-file' ? `/download/upload/${ref}` : kind === 'download' ? `/download/file?ref=${Buffer.from(ref).toString('base64url')}` : `/media/file?path=${encodeURIComponent(ref)}`), folders = null, home = homeDir(), proposals = null, stateDir = null, transcripts = {}, platform = process.platform, processInfo = psInfo, kill = undefined, taskkill = undefined, codexHome = null, onMedia = () => {} }) => {
  const p = officePaths(root);
  const media = mediaConfig(config);
  // v1.7.0: where Codex saves generated images ($CODEX_HOME/generated_images/<thread>/); tests pass their own
  const codexDir = codexHome || codexHomeDir({ home });
  const chats = new Map();
  // v1.7.0: server-private state (stateDir is a server option only — tests; never env / argv / a file)
  const store = createStateStore(stateDir || stateDirFor(root));
  const treeOpts = { platform, ...(kill ? { kill } : {}), ...(taskkill ? { taskkill } : {}) };
  // r16 QA ⚠️6: a full turn that outlived a crashed server (its wrapper died on EPIPE, the CLI was re-parented) is stopped
  // now — only when pid AND start time still match the record (never a reused pid). Then nothing runs at boot.
  for (const [pid, t] of Object.entries(store.turns())) {
    const it = processInfo(Number(pid));
    if (it && t && it.start === t.start) killTree(Number(pid), { ...treeOpts, signal: 'SIGKILL' });
  }
  store.clearTurns();
  for (const c of Object.values(readJson(p.chats, {}))) {
    if (!c || !c.chatId) continue;
    const chat = { ...c, kind: c.kind || (c.role === ORCHESTRATOR ? 'session' : 'direct'), media: Array.isArray(c.media) ? c.media : [], status: c.status === 'running' ? 'stopped' : c.status, buffer: [], subscribers: new Set(), child: null };
    if (chat.kind === 'session' && !chat.state) chat.state = 'active';
    // before round 9 a session was titled by its first turn ("/session-start") → date fallback until a real message
    if (chat.kind === 'session' && !chat.titleSource) Object.assign(chat, titleFromMessage(chat.title) ? { titleSource: 'message', autoTitle: chat.title } : { titleSource: 'default', autoTitle: null, title: defaultTitle(chat.createdAt || chat.updatedAt) });
    Object.assign(chat, transition(chat, 'boot')); // nothing can still be running: active → paused
    chats.set(c.chatId, chat);
  }
  { // r20: older chats.json may hold duplicate automatic titles → make them distinct (oldest keeps the plain one)
    const seen = new Set();
    for (const c of [...chats.values()].filter((x) => x.kind === 'session').sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))) {
      if (c.titleSource !== 'user') c.title = uniqueTitle(c.title, seen);
      seen.add(c.title);
    }
  }
  const otherTitles = (chat) => new Set([...chats.values()].filter((c) => c !== chat && c.kind === 'session').map((c) => c.title));
  const autoTitled = (chat, title) => uniqueTitle(title, otherTitles(chat));
  const roots = () => allowedRoots(folders ? folders() : workspaceInfo(root).folders);
  const requests = new Map(); // access-request id → request (round 11)

  // ---- v1.7.0 access mode -------------------------------------------------------------------------------------------
  const writeRootsNow = () => {
    try {
      return accessRoots(root, null, { home }).write;
    } catch {
      return [root];
    }
  };
  // full access is refused while the state folder could be written by an agent (it would hold a forgeable grant)
  const fullAllowed = () => !stateDirUnsafe(store.dir, writeRootsNow());
  // the authoritative mode: a full record that is still bound to this chat's engine, role, cwd and engine session
  const accessOf = (chat) => {
    const rec = store.accessRecord(chat.chatId);
    if (!rec) return 'standard';
    const bound = rec.engine === chat.engine && rec.role === chat.role && rec.cwd === chat.cwd && (rec.sessionKey || null) === (chat.sessionKey || null);
    return bound && fullAllowed() ? 'full' : 'standard';
  };
  // the policy a turn would get: plan always wins (read-only), even on a chat set to full
  const dispatchedAccess = (chat, mode) => (mode === 'plan' ? 'standard' : accessOf(chat));
  // POST /api/chat/:id/access { access, confirm } — the human only (token + Origin + Host checked route). Applies from the
  // next turn. Full needs confirm === true (the one-time warning in the console).
  const setAccess = (chatId, access, { confirm = false } = {}) => {
    const chat = chats.get(chatId);
    if (!chat) throw new ChatError(404, 'unknown chat');
    if (access !== 'standard' && access !== 'full') throw new ChatError(400, 'access must be standard or full', 'bad_access');
    if (access === 'full') {
      if (confirm !== true) throw new ChatError(400, 'turning on Full access needs confirm: true', 'confirm_required');
      if (!fullAllowed()) throw new ChatError(409, 'Full access is off: the office state folder is inside a writable folder', 'state_unsafe');
    }
    store.setAccess(chatId, access, { engine: chat.engine, role: chat.role, cwd: chat.cwd, sessionKey: chat.sessionKey || null });
    const now = accessOf(chat);
    emit(chat, 'access_mode', { access: now, applies: chat.status === 'running' ? 'next_turn' : 'now' });
    onChange(chat);
    return { chatId, access: now, applies: chat.status === 'running' ? 'next_turn' : 'now' };
  };

  // ---- v1.7.0 queue -----------------------------------------------------------------------------------------------
  const autoDrain = new Set(); // chats whose queue runs by itself when the current turn ends (this server run only)
  const queueView = (e) => ({ id: e.id, state: e.state, text: e.text || '', interrupt: Boolean(e.interrupt), attachments: (e.attachments || []).length, at: e.at });
  const openQueue = (chatId) => store.queue(chatId).filter((e) => e.state === 'queued' || e.state === 'sending' || e.state === 'uncertain').map(queueView);
  const emitQueue = (chat, e) => e && emit(chat, 'queue', queueView(e));
  // restart: whatever was "sending" when the server stopped → the engine's own transcript decides (never resent blindly)
  for (const [chatId, list] of Object.entries(store.allQueues())) {
    if (!Array.isArray(list)) continue;
    const chat = chats.get(chatId);
    for (const e of list.filter((x) => x.state === 'sending')) {
      const verdict = chat && chat.sessionKey ? reconcileDelivery(chat.engine, chat.sessionKey, e.text, { ...transcripts, since: e.sendingAt || e.at }) : 'uncertain';
      store.transition(chatId, e.id, verdict);
    }
  }

  // POST /api/access/:id { decision: read | write | deny } — the user's answer to an access_request card.
  // read / write → office/config.json extraFolders (applies to the NEXT turn: argv is built at turn start).
  const resolveAccess = (id, decision) => {
    const r = requests.get(id);
    if (!r) throw new ChatError(404, 'unknown or expired access request', 'unknown_request');
    if (!['read', 'write', 'deny'].includes(decision)) throw new ChatError(400, 'decision must be read, write or deny', 'bad_decision');
    if (decision !== 'deny') {
      if (!r.approvable) throw new ChatError(400, 'this folder can never be allowed', `forbidden_${r.reason || 'folder'}`);
      if (!(r.current === 'write' && decision === 'read')) setFolder(root, r.folder.path, decision, { home, base: path.sep });
    }
    requests.delete(id);
    const chat = chats.get(r.chatId);
    if (chat) emit(chat, 'access_resolved', { id, decision, folder: r.folder });
    return { id, decision, folder: r.folder };
  };
  const pendingAccess = () => [...requests.values()];

  const persist = () => {
    const out = {};
    for (const c of [...chats.values()].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)).slice(0, 200)) {
      out[c.chatId] = { chatId: c.chatId, sessionKey: c.sessionKey, role: c.role, engine: c.engine, mode: c.mode, cwd: c.cwd, title: c.title, titleSource: c.titleSource || null, autoTitle: c.autoTitle || null, status: c.status, updatedAt: c.updatedAt, agentId: c.agentId, media: c.media || [], kind: c.kind, sessionId: c.sessionId || null, ...(c.kind === 'session' ? { state: c.state, createdAt: c.createdAt || null, endedAt: c.endedAt || null, resumedAt: c.resumedAt || null, lastError: c.lastError || null, pendingEnd: c.pendingEnd || null, forcedEnd: c.forcedEnd || false, team: c.team || [] } : {}) };
    }
    try {
      writeJson(p.chats, out);
    } catch {
      /* best effort */
    }
  };

  const emit = (chat, event, data) => {
    const item = { event, data };
    chat.buffer.push(item);
    if (chat.buffer.length > MAX_BUFFER) chat.buffer.splice(0, chat.buffer.length - MAX_BUFFER);
    for (const fn of chat.subscribers) fn(item);
  };

  const running = () => [...chats.values()].filter((c) => c.status === 'running').length;

  const list = () =>
    [...chats.values()]
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
      .map((c) => {
        const { chatId, sessionKey, role, engine, mode, title, titleSource, status, updatedAt, cwd, media: m, kind, sessionId } = c;
        // access = the chat's setting (next turn); turnAccess = what the running turn was dispatched with
        return { chatId, sessionKey, role, engine, mode, title, titleSource: titleSource || null, status, updatedAt, cwd: relTo(path.dirname(root), cwd) || cwd, media: m || [], kind, sessionId: sessionId || null, access: accessOf(c), turnAccess: c.live?.access || c.turnAccess || null, steer: c.child ? (c.live ? 'live' : 'queue') : null, queue: openQueue(chatId) };
      });

  // Sessions (orchestrator chats), newest first: { sessionId, chatId, engine, title, state, … }
  const sessions = (now = Date.now()) =>
    [...chats.values()]
      .filter((c) => c.kind === 'session')
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
      .map((c) => ({
        sessionId: c.chatId, chatId: c.chatId, engine: c.engine, mode: c.mode, title: c.title, titleSource: c.titleSource || 'message', agentId: c.agentId || null,
        state: effectiveState(c, now), status: c.status, createdAt: c.createdAt || null, updatedAt: c.updatedAt, endedAt: c.endedAt || null,
        resumedAt: c.resumedAt || null, lastError: c.lastError || null, pendingEnd: c.pendingEnd || null, team: c.state === 'ended' ? c.team || [] : undefined,
      }));

  const apply = (chat, event, data) => {
    Object.assign(chat, transition(chat, event, Date.now(), data));
  };
  // explicit pause / resume (tab closed / session picked in the switcher)
  const setSession = (chatId, event) => {
    const chat = chats.get(chatId);
    if (!chat || chat.kind !== 'session') throw new ChatError(404, 'unknown session');
    if (event === 'pause' && chat.status === 'running') return effectiveState(chat); // a running turn keeps it active
    try {
      apply(chat, event);
    } catch (err) {
      if (err instanceof SessionError) throw new ChatError(err.status, err.message);
      throw err;
    }
    persist();
    onChange(chat);
    return effectiveState(chat);
  };
  const patch = (chatId, fields) => {
    const chat = chats.get(chatId);
    if (!chat) throw new ChatError(404, 'unknown chat');
    Object.assign(chat, fields);
    persist();
    onChange(chat);
    return chat;
  };

  // PATCH /api/sessions/:id {title}. A string → user title (redacted, ≤60 chars; 'user' sticks over later
  // messages). null / "" → back to the automatic title (first real message, else the date fallback).
  const rename = (chatId, title) => {
    const chat = chats.get(chatId);
    if (!chat || chat.kind !== 'session') throw new ChatError(404, 'unknown session');
    if (title !== null && title !== undefined && typeof title !== 'string') throw new ChatError(400, 'title must be a string (or null to reset)');
    const t = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : '';
    if (t.length > 200) throw new ChatError(400, 'title is too long (it is cut to 60 characters; send at most 200)');
    if (t) {
      const red = summarize(t, MAX_TITLE);
      if (!red) throw new ChatError(400, 'title is empty');
      Object.assign(chat, { title: red, titleSource: 'user' });
    } else Object.assign(chat, chat.autoTitle ? { title: autoTitled(chat, chat.autoTitle), titleSource: 'message' } : { title: autoTitled(chat, defaultTitle(chat.createdAt)), titleSource: 'default' });
    persist();
    onChange(chat);
    return { sessionId: chat.chatId, title: chat.title, titleSource: chat.titleSource };
  };

  // v1.7.0: the same produced image (same file, unchanged) already shown in this chat in the last 10 min is not shown again (a bridge reply pushed it
  // mid-turn, then the agent names the same file in its answer).
  const SEEN_MS = 10 * 60 * 1000;
  // keyed by path + size + mtime: an image rewritten under the same name (a new chart.png) is shown again
  const seenRecently = (chat, rel) => {
    const now = Date.now();
    let stamp = '';
    try {
      const st = fs.statSync(path.resolve(path.dirname(root), rel));
      stamp = `${st.size}:${st.mtimeMs}`;
    } catch {
      stamp = '-';
    }
    const key = `${rel}\n${stamp}`;
    if (!chat.mediaSeen) chat.mediaSeen = new Map();
    for (const [k, t] of chat.mediaSeen) if (now - t > SEEN_MS) chat.mediaSeen.delete(k);
    if (chat.mediaSeen.has(key)) return true;
    chat.mediaSeen.set(key, now);
    return false;
  };

  // Media event → SSE + chats.json index (path + kind only) + a filename-free office event (🖼️ in the timeline).
  // source: who drew a produced image ('codex' = Codex's image tool) → the UI's "drawn by Codex" caption
  const emitMedia = (chat, { rel, kind, bytes, ext, uploadId = null, file = false, mime = null, via = 'console', log = true, source = null }) => {
    if (kind === 'produced' && seenRecently(chat, rel)) return false;
    const url = kind === 'attached' && uploadId ? sign(file ? 'upload-file' : 'upload', uploadId) : sign('file', rel);
    // eid (produced only — the UI shows those): one id per emit, so a tab hearing it on two streams (turn stream +
    // the /api/events chat_media broadcast) shows it once
    const data = { ...(kind === 'produced' ? { eid: randomId('m_') } : {}), path: rel, url, kind, bytes, ...(source ? { source } : {}), ...(uploadId ? { uploadId } : {}), ...(file ? { file: true, name: path.basename(rel), ext, mime } : {}) };
    emit(chat, 'media', data);
    // r17c: produced images also go to the server's /api/events (token-holding tabs only; never events.jsonl), so a
    // chat with NO open turn (aw ask --no-wait, Codex finishing a picture late) shows them without an extra stream
    if (kind === 'produced') try {
      onMedia(chat, data);
    } catch {
      /* best effort */
    }
    // index: skip paths the redactor would change (they carry personal data) — the live stream still shows them
    if (summarize(rel, 1024) === rel) {
      chat.media = [...(chat.media || []).filter((m) => m.path !== rel), { path: rel, kind, at: new Date().toISOString() }].slice(-MAX_MEDIA_INDEX);
    }
    // the bridge ledger already puts a 🖼️ in the timeline for a pushed bridge image (log: false)
    if (log) try {
      appendEvent({ engine: chat.engine, role: chat.role, agentId: chat.agentId || 'console', kind: 'media', summary: file ? `📎 attached file (.${ext})` : `🖼️ ${kind === 'attached' ? 'attached' : 'produced'} image (.${ext})`, detail: { media: kind, ext, bytes, via, ...(file ? { file: true } : {}) } }, root);
    } catch {
      /* timeline is best-effort */
    }
    return true;
  };

  // async: the login check runs a CLI (cached 10 min) and must never block the server's event loop.
  // sessionId (direct chats only): link this chat's agent to an อั่งเปา session (Advanced → talk to a teammate).
  // access (new chats only, from the human's composer): 'full' needs confirmFull === true. Internal starts never pass it.
  // interrupt (a message to a running chat): stop the current turn first, then deliver this message.
  // fromQueue (internal): the queue entries this turn delivers.
  const start = async ({ role, engine, message, sessionKey = null, chatId = null, cwd = null, mode = 'work', attachments = [], sessionId = null, auto = false, access = null, confirmFull = false, interrupt = false, fromQueue = null } = {}) => {
    if (!isRole(root, role)) throw new ChatError(400, `role must be one of ${roleIds(root).join(', ')}`);
    if (!ENGINES.includes(engine)) throw new ChatError(400, 'engine must be claude or codex');
    if (!['work', 'plan'].includes(mode)) throw new ChatError(400, 'mode must be work or plan');
    if (access !== null && access !== 'standard' && access !== 'full') throw new ChatError(400, 'access must be standard or full', 'bad_access');
    const files = resolveAttachments(root, attachments, media.maxAttachments);
    let text = typeof message === 'string' ? message.trim() : '';
    if (!text && files.length) text = files.every((f) => f.kind === 'image') ? (files.length > 1 ? 'Look at the attached images. / ดูรูปที่แนบ' : 'Look at the attached image. / ดูรูปที่แนบ') : 'Look at the attached files. / ดูไฟล์ที่แนบ';
    if (!text) throw new ChatError(400, 'message is required');
    if (text.length > MAX_MESSAGE) throw new ChatError(413, `message is longer than ${MAX_MESSAGE} characters`);

    let chat = (chatId && chats.get(chatId)) || (sessionKey && [...chats.values()].find((c) => c.sessionKey === sessionKey)) || null;
    if ((chatId || sessionKey) && !chat) throw new ChatError(404, 'unknown chat');
    if (chat && (chat.role !== role || chat.engine !== engine)) throw new ChatError(409, 'a chat keeps its role and engine — start a new chat (or hand off) to switch');
    if (chat && effectiveState(chat) === 'ended') throw new ChatError(409, 'this session has ended — start a new session (it reads the handoff)');
    // v1.7.0: a message to a running chat is queued (and delivered mid-turn on Claude), not refused
    if (chat && (chat.status === 'running' || chat.status === 'stopping' || chat.child)) {
      if (fromQueue || auto) throw new ChatError(409, 'this chat is still running');
      return enqueue(chat, { text, files, mode, interrupt });
    }
    if (!chat && access === 'full') {
      if (confirmFull !== true) throw new ChatError(400, 'turning on Full access needs confirmFull: true', 'confirm_required');
      if (!fullAllowed()) throw new ChatError(409, 'Full access is off: the office state folder is inside a writable folder', 'state_unsafe');
    }
    if (running() >= config.maxConcurrentChats) throw new ChatError(429, `max ${config.maxConcurrentChats} running chats (office/config.json maxConcurrentChats)`);
    const link = sessionId ? chats.get(sessionId) : null;
    if (sessionId && (!link || link.kind !== 'session')) throw new ChatError(400, 'unknown sessionId');

    const dir = chat ? chat.cwd : resolveCwd(root, cwd);
    const login = await loginCheck(engine, root, scrubApiEnv(process.env).env);
    if (!login?.ok) throw new ChatError(400, login?.message || `${engine} is not logged in with a subscription`);
    // re-check after the await: another request may have started meanwhile
    if (chat && (chat.status === 'running' || chat.child)) {
      if (fromQueue || auto) throw new ChatError(409, 'this chat is still running');
      return enqueue(chat, { text, files, mode, interrupt });
    }
    if (running() >= config.maxConcurrentChats) throw new ChatError(429, `max ${config.maxConcurrentChats} running chats (office/config.json maxConcurrentChats)`);

    const isNew = !chat || !chat.sessionKey;
    const newSessionId = isNew && engine === 'claude' ? crypto.randomUUID() : null;
    if (!chat) {
      const kind = kindOf(root, role) === 'orchestrator' ? 'session' : 'direct';
      const now = new Date().toISOString();
      chat = { chatId: randomId('chat_'), sessionKey: null, role, engine, mode, cwd: dir, title: summarize(text, MAX_TITLE), status: 'idle', updatedAt: now, createdAt: now, agentId: null, kind, buffer: [], subscribers: new Set(), child: null };
      if (kind === 'session') Object.assign(chat, { state: 'active', sessionId: chat.chatId, team: [], title: autoTitled(chat, defaultTitle(now)), titleSource: 'default', autoTitle: null });
      else chat.sessionId = link ? link.chatId : null;
      chats.set(chat.chatId, chat);
      if (access === 'full') store.setAccess(chat.chatId, 'full', { engine, role, cwd: dir, sessionKey: null });
    } else if (chat.kind !== 'session' && link) chat.sessionId = link.chatId;
    // a session is named by the user's first real message (not "/session-start", not a server-made prompt)
    const real = auto ? null : titleFromMessage(text);
    if (chat.kind === 'session' && real && chat.titleSource === 'default') Object.assign(chat, { title: autoTitled(chat, real), titleSource: 'message', autoTitle: real });
    chat.mode = mode;
    // resolved BEFORE the new session id is set (a full record made for a new chat is bound to "no session yet")
    const boundAtDispatch = accessOf(chat) === 'full';
    const turnAccess = mode === 'plan' ? 'standard' : boundAtDispatch ? 'full' : 'standard';
    if (newSessionId) chat.sessionKey = newSessionId;
    // "/name args" + the engine has that skill → the verified per-engine form (lib/skills.mjs)
    const cmd = parseSkillCommand(text);
    const skill = cmd && hasSkill(root, engine, cmd.name) ? cmd : null;
    try {
      apply(chat, 'turn_start', { skill: skill?.name });
    } catch (err) {
      if (err instanceof SessionError) throw new ChatError(err.status, err.message);
      throw err;
    }
    const turnSkill = skill?.name || null;
    const context = isNew ? (engine === 'codex' && mode === 'work' && turnAccess !== 'full' ? `${buildContext(root, role, mode, 'standard', engine)}\n\n${ACCESS_NOTE}` : buildContext(root, role, mode, turnAccess, engine)) : null;
    // standard Claude turns load no project settings → the office expands "/skill" itself (lib/skills.mjs)
    const inline = skill && engine === 'claude' && turnAccess !== 'full' ? skillBody(root, 'claude', skill.name) : null;
    const { prompt, systemPrompt } = turnPrompt({ engine, text, context, skill, inline });
    let systemPromptFile = null;
    if (systemPrompt) {
      // persona/context for a first-turn Claude skill: a private file, never argv; removed when the turn ends
      const tmpDir = path.join(officePaths(root).cache, 'prompts');
      fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
      systemPromptFile = path.join(tmpDir, `${chat.chatId}-${crypto.randomBytes(4).toString('hex')}.md`);
      fs.writeFileSync(systemPromptFile, systemPrompt, { mode: 0o600, flag: 'wx' });
    }
    const dropSystemPrompt = () => {
      if (systemPromptFile) fs.rmSync(systemPromptFile, { force: true });
      systemPromptFile = null;
    };
    const argv = chatCommand({ engine, role, mode, root, cwd: dir, sessionKey: isNew ? null : chat.sessionKey, newSessionId, attachments: files, systemPromptFile, access: turnAccess });
    let stdinText;
    try {
      stdinText = stdinFor(argv, prompt, files); // the argv's input format decides (r16c ❌1)
    } catch {
      dropSystemPrompt();
      throw new ChatError(400, 'could not read an attachment — upload it again');
    }
    const agentId = `${role}-${engine}-${chat.chatId.slice(5)}`;
    chat.agentId = agentId;
    const officeSession = chat.kind === 'session' ? chat.chatId : chat.sessionId || null;
    const spawnArgs = [spawnScript, '--tee', '--stdin', '--console-turn', '--skip-login-check', '--workspace', root, '--role', role, '--engine', engine, '--agent-id', agentId, '--cwd', dir, '--task', `console: ${chat.title}`, ...(officeSession ? ['--session', officeSession] : []), '--', ...argv];
    const childEnv = { ...scrubApiEnv(process.env).env, OFFICE_WORKSPACE: root };
    delete childEnv.OFFICE_SESSION_ID; // spawn.mjs sets it from --session only
    // v1.7.0 (field report): the session-end turn and everything it starts know the session is closing — `aw handoff`
    // then only writes the handoff and never starts or proposes a successor (bin/handoff.mjs). Forging it only refuses more.
    delete childEnv.OFFICE_SESSION_ENDING;
    if (turnSkill === END_SKILL && chat.kind === 'session') childEnv.OFFICE_SESSION_ENDING = '1';
    // round 14: git dirs before the turn — any NEW one with exec config / hooks is quarantined when the turn ends
    let gitRoots = [];
    let gitBaseline = [];
    try {
      gitRoots = accessRoots(root, null, { home }).write;
      gitBaseline = findGitDirs(gitRoots);
    } catch {
      gitRoots = [];
    }
    // the queue entries this turn carries: "sending" BEFORE the process exists (durable — a crash right after is reconciled)
    const carried = [];
    for (const id of fromQueue || []) {
      const e = store.transition(chat.chatId, id, 'sending');
      if (e) carried.push(e.id);
    }
    const child = spawn(process.execPath, spawnArgs, { cwd: root, env: childEnv, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    // full turns are recorded (pid + start time) so `aw ask` from inside this process tree can inherit full access
    const fullTurnPid = turnAccess === 'full' && child.pid && store.addTurn(child.pid, chat.chatId) ? child.pid : null;
    // Claude: stdin stays open for mid-turn messages. pending = written lines not yet replayed (FIFO of queue ids; null =
    // the turn's own prompt when it carries no queue entry).
    const live = engine === 'claude' && isStreamJsonInput(argv) ? { access: turnAccess, mode, pending: [carried.length ? carried : null], closed: false } : null;
    chat.live = live;
    chat.turnAccess = turnAccess;
    chat.interrupting = false;
    const appendTurn = (event) => {
      try {
        appendEvent({ engine, role, agentId, officeSessionId: officeSession, ...event }, root);
      } catch {
        // The chat can continue when the Office feed is unavailable.
      }
    };
    appendTurn({ kind: 'turn_start', summary: 'Console turn started', detail: { code: 'console_turn_start' } });
    chat.child = child;
    chat.status = 'running';
    chat.updatedAt = new Date().toISOString();
    chat.buffer = [];
    const perm = permissionsFor(role, mode, kindOf(root, role), root, turnAccess);
    emit(chat, 'start', { chatId: chat.chatId, role, engine, mode, access: turnAccess, steer: live ? 'live' : 'queue', permissions: perm, cwd: relTo(path.dirname(root), dir), attachments: files.length, sessionId: officeSession, skill: turnSkill, ...(carried.length ? { fromQueue: carried, text } : {}) });
    for (const id of carried) emitQueue(chat, store.queue(chat.chatId).find((e) => e.id === id));
    const allowed = roots();
    for (const f of files) {
      const rel = toMediaRel(root, f.file, allowed) || `.office/uploads/${path.basename(f.file)}`;
      emitMedia(chat, { rel, kind: 'attached', bytes: f.bytes, ext: f.ext, uploadId: f.id, file: f.kind === 'file', mime: f.mime });
    }
    // round 11: refused paths → access_request cards; written files → ⬇ chips at the end of the turn
    const turnRoots = accessRoots(root, null, { home });
    // round 12: a refused write into a protected path (or a PROPOSE_FILE marker) → a file proposal card
    const by = { sessionId: officeSession, chatId: chat.chatId, agentId, role, engine };
    const tracker = createAccessTracker({
      engine, cwd: dir, roots: turnRoots, home, info: { chatId: chat.chatId, agentId, role },
      onRequest: (r) => {
        requests.set(r.id, r);
        if (requests.size > MAX_REQUESTS) requests.delete(requests.keys().next().value);
      },
      protect: proposals && perm.access === 'write' ? protectedPaths(root, turnRoots.write) : [],
      protectRoots: proposals && perm.access === 'write' ? turnRoots.write : [],
      onProtected: ({ tool, abs, input }) => (proposals ? proposals.summary(proposals.fromWrite({ abs, tool, input, by }).id) : null),
      onPropose: (rel) => (proposals ? proposals.summary(proposals.fromStaged(rel, by).id) : null),
    });
    const emitProposals = () => {
      for (const pr of tracker.takeProposals()) emit(chat, 'proposal', pr);
    };
    const emitFiles = () => {
      let n = 0;
      for (const f of tracker.files()) {
        if (n >= MAX_FILES_PER_TURN) break;
        try {
          const d = resolveDownload(f.abs, turnRoots.read, { maxBytes: media.maxServeBytes });
          const inWs = turnRoots.workspace.find((w) => d.file === w || d.file.startsWith(w + path.sep));
          const display = inWs ? path.relative(path.dirname(inWs), d.file).split(path.sep).join('/') : displayPath(d.file, home);
          emit(chat, 'file', { eid: randomId('f_'), path: d.file, display, name: d.name, bytes: d.bytes, ext: d.ext, action: f.action, url: sign('download', d.file) });
          n += 1;
        } catch {
          /* gone, outside, or too big — no chip */
        }
      }
    };
    child.stdin.on('error', () => {});
    if (live) child.stdin.write(stdinText);
    else child.stdin.end(stdinText);
    // delivery evidence (replay / codex turn.started) for the queue entries carried by a line
    const delivered = (ids) => {
      for (const id of ids || []) emitQueue(chat, store.transition(chat.chatId, id, 'delivered'));
    };
    let accepted = false;
    const closeStdin = () => {
      if (!live || live.closed) return;
      live.closed = true;
      try {
        child.stdin.end();
      } catch {
        /* gone */
      }
    };
    if (live) {
      live.write = (line, ids) => {
        live.pending.push(ids);
        child.stdin.write(line);
      };
      live.interrupt = () => child.stdin.write(CLAUDE_INTERRUPT);
    }

    // produced images: tool/file-change candidates are checked as the turn goes on (the file exists only after
    // the tool ran) and once more at the end, together with image paths named in the final answer.
    const pending = new Set();
    const shown = new Set();
    let answer = '';
    // v1.7.0: Codex's built-in image tool saves outside the workspace and `exec --json` reports nothing for it → list
    // THIS turn's thread folder (thread id from the trusted stream) and copy new images into .office/generated/.
    const turnStartedMs = Date.now() - 2000;
    const flushGenerated = () => {
      if (engine !== 'codex' || !chat.sessionKey || (isNew && !sessionSeen)) return; // a resumed turn keeps its thread
      for (const m of collectGenerated(root, chat.sessionKey, { codexHome: codexDir, sinceMs: turnStartedMs, maxBytes: media.maxServeBytes })) {
        if (shown.has(m.abs)) continue;
        shown.add(m.abs);
        emitMedia(chat, { rel: m.rel, kind: 'produced', bytes: m.bytes, ext: m.ext, via: 'codex-imagegen', source: 'codex' });
      }
    };
    const flushMedia = (extra = []) => {
      flushGenerated();
      if (!pending.size && !extra.length) return;
      const found = resolveProduced(root, [...pending, ...extra], [dir, root, path.dirname(root)], allowed, { maxBytes: media.maxServeBytes }); // + the workspace folder (v1.7.0)
      for (const m of found) {
        if (shown.has(m.abs)) continue;
        shown.add(m.abs);
        for (const c of pending) if (path.resolve(dir, c) === m.abs || c === m.abs) pending.delete(c);
        emitMedia(chat, { rel: m.rel, kind: 'produced', bytes: m.bytes, ext: m.ext });
      }
    };

    let partial = '';
    let resultSeen = null;
    let sessionSeen = false;
    let idleTimer = null;
    const armIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(closeStdin, LIVE_IDLE_MS);
      idleTimer.unref?.();
    };
    child.stdout.on('data', (chunk) => {
      if (idleTimer) armIdle();
      partial += chunk.toString('utf8');
      const lines = partial.split('\n');
      partial = lines.pop();
      for (const line of lines) {
        // Full access: nothing is refused, so no access / protected-file cards (nothing may wait on the user)
        if (turnAccess !== 'full') try {
          for (const r of tracker.line(line)) emit(chat, 'access_request', r);
          emitProposals();
        } catch {
          /* detection is best-effort */
        }
        for (const ev of parseStreamLine(engine, line, dir)) {
          // text-input Claude (full): the first model output = the prompt (and the queue entries it carries) was taken
          if (!live && !accepted && engine === 'claude' && (ev.type === 'delta' || ev.type === 'tool' || ev.type === 'result')) {
            accepted = true;
            delivered(carried);
          }
          if (ev.type === 'session') {
            if (engine === 'codex' && sessionSeen) continue;
            sessionSeen = true;
            chat.sessionKey = ev.sessionKey;
            // a full record follows the session id the CLI itself reports (any turn of this chat — e.g. a plan turn in
            // between; no-op without a record). Only this trusted stream can move the binding, never chats.json.
            // Only when the record was still bound at dispatch (a tampered chat that fell back to standard never re-binds).
            if (boundAtDispatch) store.bindSession(chat.chatId, ev.sessionKey);
            persist(); // Codex watcher keys ownership off the thread.started sessionKey.
          } else if (ev.type === 'replay') {
            if (live) delivered(live.pending.shift());
            else if (!accepted) {
              accepted = true;
              delivered(carried);
            }
          } else if (ev.type === 'delta') {
            answer = (answer + ev.text).slice(-100000);
            emit(chat, 'delta', { text: ev.text });
          } else if (ev.type === 'media_candidate') pending.add(ev.path);
          else if (ev.type === 'tool') emit(chat, 'tool', { tool: ev.tool, summary: ev.summary });
          else if (ev.type === 'result') {
            resultSeen = ev;
            // Claude: every written line was consumed → no more input; the process ends after this result.
            // A line written but not replayed yet starts another turn in the same process; if the CLI never replays it
            // (an older CLI), stdin is closed after LIVE_IDLE_MS without output so the process cannot hang.
            if (live && !live.pending.length) closeStdin();
            else if (live) armIdle();
          }
          else if (ev.type === 'error') emit(chat, 'error', { message: ev.message });
          else if (ev.type === 'limit') {
            try {
              recordLimit(ev.limit, { role: chat.role, agentId: chat.agentId || undefined, sessionId: chat.sessionId || chat.chatId }, root);
            } catch {
              /* the gauge is best-effort */
            }
          }
        }
      }
      try {
        flushMedia();
      } catch {
        /* detection is best-effort */
      }
    });
    let errTail = '';
    child.stderr.on('data', (c) => {
      errTail = (errTail + c.toString('utf8')).slice(-2000);
    });
    child.on('error', (err) => emit(chat, 'error', { message: `could not start: ${err.code || err.message}` }));
    child.on('close', (code) => {
      chat.child = null;
      clearTimeout(idleTimer);
      clearTimeout(chat.interruptTimer);
      if (fullTurnPid) store.removeTurn(fullTurnPid);
      dropSystemPrompt();
      if (isNew && !sessionSeen) chat.sessionKey = null; // the engine never opened the session — nothing to resume
      // lines this process took but never confirmed: the engine's transcript decides (never resent blindly)
      const unconfirmed = live ? live.pending.flat().filter(Boolean) : accepted ? [] : carried;
      if (live) live.closed = true;
      chat.live = null;
      for (const id of unconfirmed) {
        const e = store.queue(chat.chatId).find((x) => x.id === id);
        if (!e || e.state !== 'sending') continue;
        // Codex: no turn.started at all → the CLI never accepted the prompt → back to queued (shown, not auto-resent)
        const verdict = !live && !sessionSeen ? 'queued' : chat.sessionKey ? reconcileDelivery(engine, chat.sessionKey, e.text, { ...transcripts, since: e.sendingAt || e.at }) : 'uncertain';
        emitQueue(chat, store.transition(chat.chatId, id, verdict));
        if (verdict === 'queued') autoDrain.delete(chat.chatId);
      }
      const interrupted = chat.interrupting;
      chat.interrupting = false;
      const ok = code === 0 && (!resultSeen || resultSeen.ok);
      try {
        if (partial && turnAccess !== 'full') for (const r of tracker.line(partial)) emit(chat, 'access_request', r);
        if (turnAccess !== 'full') emitProposals();
        flushMedia(imagePathsInText(answer));
        emitFiles();
      } catch {
        /* detection is best-effort */
      }
      if (perm.access === 'write' && gitRoots.length) {
        try {
          for (const q of checkAfterTurn(gitRoots, gitBaseline)) {
            const shown = displayPath(q.gitdir, home);
            if (q.stamp) writeGitProposal(root, { gitdir: q.gitdir, stamp: q.stamp, finding: q.finding, by, display: shown });
            emit(chat, 'error', { code: 'git_quarantined', message: `⚠ ${q.stamp ? 'Quarantined' : 'Could NOT quarantine'} a git folder created in this turn that can run commands: ${shown} (${[...q.finding.config, ...q.finding.worktreeConfig, ...q.finding.hooks.map((h) => `hooks/${h}`)].slice(0, 4).join(', ')}). Do not run git there until you have checked it.` });
          }
        } catch {
          /* the scan is best-effort; the launch-time protection still applies */
        }
      }
      chat.status = chat.status === 'stopping' || (interrupted && !ok) ? 'stopped' : ok ? 'done' : 'error';
      chat.updatedAt = new Date().toISOString();
      const before = effectiveState(chat);
      try {
        apply(chat, 'turn_end', { ok: ok && chat.status === 'done', skill: turnSkill });
      } catch {
        /* never blocks the close */
      }
      const ended = before !== 'ended' && effectiveState(chat) === 'ended';
      if (!ok && chat.status === 'error') emit(chat, 'error', { message: summarize(errTail.split('\n').filter(Boolean).pop() || `exit ${code}`, 200) });
      emit(chat, 'done', { ok, status: chat.status, exitCode: code, summary: resultSeen?.summary || '', access: turnAccess, ...(interrupted ? { interrupted: true } : {}), ...(chat.kind === 'session' ? { sessionState: effectiveState(chat), lastError: chat.lastError || null } : {}) });
      const failed = chat.status === 'error';
      appendTurn({
        sessionId: sessionSeen ? chat.sessionKey : null, kind: 'turn_end',
        summary: failed ? (code ? `Console turn failed (exit ${code})` : 'Console turn failed') : 'Console turn finished',
        detail: { code: failed ? (code ? 'exit' : 'error') : 'console_turn_end', exitCode: code, ok, stopped: chat.status === 'stopped' },
      });
      persist();
      onChange(chat, { turnEnded: true, ended });
      // the queue runs next (this chat first; then any chat that waited for a free slot). A user Stop keeps it waiting.
      if (chat.status === 'stopped' && !interrupted) autoDrain.delete(chat.chatId);
      setImmediate(() => drainAll(chat.chatId));
    });
    persist();
    onChange(chat);
    return { chatId: chat.chatId, sessionKey: chat.sessionKey, agentId, sessionId: officeSession, kind: chat.kind, access: turnAccess };
  };

  // ---- v1.7.0: queue / steer / interrupt ----------------------------------------------------------------------------
  const findEntry = (chatId, id) => {
    if (typeof id !== 'string' || !MESSAGE_ID_RE.test(id)) throw new ChatError(400, 'bad message id', 'bad_message');
    const e = store.queue(chatId).find((x) => x.id === id);
    if (!e) throw new ChatError(404, 'unknown message', 'unknown_message');
    return e;
  };
  // write one queued entry into the running Claude process (same access + mode only)
  const deliverLive = (chat, e, files) => {
    const live = chat.live;
    if (!live || live.closed || !chat.child) return false;
    if (live.access !== dispatchedAccess(chat, e.mode || chat.mode) || live.mode !== (e.mode || chat.mode)) return false;
    let line;
    try {
      line = claudeStdin(e.text, files);
    } catch {
      return false; // an attachment vanished → it stays queued (next turn reports the problem)
    }
    const sent = store.transition(chat.chatId, e.id, 'sending');
    if (!sent) return false;
    if (e.interrupt) {
      chat.interrupting = true;
      live.interrupt();
    }
    live.write(line, [e.id]);
    emitQueue(chat, sent);
    return true;
  };
  // ONE graceful signal to the spawn wrapper (it forwards it once to the CLI: codex writes turn_aborted). The process
  // group is killed only if it does not exit in INTERRUPT_GRACE_MS.
  const interruptProcess = (chat) => {
    if (!chat.child) return false;
    chat.interrupting = true;
    if (chat.live && !chat.live.closed) {
      chat.live.interrupt(); // Claude: control_request interrupt (the process stays for the next line)
      return true;
    }
    const pid = chat.child.pid;
    // win32 has no SIGINT for another process (process.kill = TerminateProcess of the wrapper only, the CLI would keep
    // running) → the whole tree, at once. POSIX keeps Codex's graceful path: ONE SIGINT, the group only after the grace.
    if (platform === 'win32') return killTree(pid, treeOpts);
    try {
      (kill || process.kill.bind(process))(pid, 'SIGINT');
    } catch {
      return false;
    }
    clearTimeout(chat.interruptTimer);
    chat.interruptTimer = setTimeout(() => killTree(pid, { ...treeOpts, signal: 'SIGTERM' }), INTERRUPT_GRACE_MS);
    chat.interruptTimer.unref?.();
    return true;
  };
  const enqueue = (chat, { text, files = [], mode = chat.mode, interrupt = false }) => {
    const e = store.enqueue(chat.chatId, { text, attachments: files.map((f) => f.id), interrupt, mode });
    if (!e) throw new ChatError(429, 'too many queued messages for this chat — wait or cancel some', 'queue_full');
    autoDrain.add(chat.chatId);
    emitQueue(chat, e);
    let how = 'next_turn';
    if (chat.engine === 'claude' && deliverLive(chat, e, files)) how = 'live';
    else if (interrupt) {
      interruptProcess(chat);
      how = 'after_interrupt';
    }
    onChange(chat);
    const now = store.queue(chat.chatId).find((x) => x.id === e.id) || e;
    return { chatId: chat.chatId, sessionKey: chat.sessionKey, agentId: chat.agentId, sessionId: chat.kind === 'session' ? chat.chatId : chat.sessionId || null, kind: chat.kind, queued: true, message: queueView(now), delivery: how };
  };
  // run the chat's queued messages as ONE next turn (in order, with their attachments)
  const drain = async (chat) => {
    if (!autoDrain.has(chat.chatId) || chat.child || chat.status === 'running') return false;
    const queued = store.queue(chat.chatId).filter((e) => e.state === 'queued');
    // r16 QA ⚠️4: one turn = the leading run of messages with the SAME mode (a plan message never rides a work/full turn)
    const firstMode = queued[0]?.mode || chat.mode;
    const cut = queued.findIndex((e) => (e.mode || chat.mode) !== firstMode);
    const entries = cut === -1 ? queued : queued.slice(0, cut);
    if (!entries.length) {
      autoDrain.delete(chat.chatId);
      return false;
    }
    if (effectiveState(chat) === 'ended') return false;
    const text = entries.map((e) => e.text).join('\n\n');
    const ids = [...new Set(entries.flatMap((e) => e.attachments || []))].filter((id) => findUpload(root, id)).slice(0, media.maxAttachments);
    try {
      await start({ role: chat.role, engine: chat.engine, chatId: chat.chatId, message: text, mode: firstMode, attachments: ids, fromQueue: entries.map((e) => e.id) });
      return true;
    } catch (err) {
      if (err instanceof ChatError && err.status === 409) return false; // started meanwhile — its close drains again
      emit(chat, 'error', { code: 'queue_blocked', message: `queued message not sent yet: ${summarize(err.message || String(err), 160)}` });
      if (!(err instanceof ChatError && err.status === 429)) autoDrain.delete(chat.chatId); // 429: retried at the next free slot
      return false;
    }
  };
  let draining = false;
  const drainAll = async (firstId = null) => {
    if (draining) return;
    draining = true;
    try {
      const order = [...autoDrain].sort((a, b) => (a === firstId ? -1 : b === firstId ? 1 : 0));
      for (const id of order) {
        const chat = chats.get(id);
        if (!chat) {
          autoDrain.delete(id);
          continue;
        }
        if (running() >= config.maxConcurrentChats) break;
        await drain(chat);
      }
    } finally {
      draining = false;
    }
  };
  // POST /api/chat/:id/queue/:msg/cancel — before delivery only (queued or uncertain)
  const cancelQueued = (chatId, id) => {
    const chat = chats.get(chatId);
    if (!chat) throw new ChatError(404, 'unknown chat');
    const e = findEntry(chatId, id);
    const out = store.transition(chatId, e.id, 'cancelled');
    if (!out) throw new ChatError(409, e.state === 'delivered' ? 'already delivered' : 'already being sent — it cannot be cancelled now', 'not_cancellable');
    emitQueue(chat, out);
    onChange(chat);
    return queueView(out);
  };
  // POST /api/chat/:id/queue/send { messageId? } — "Send now": queued ones (after a restart / a Stop) run as the next turn;
  // an uncertain one is put back in the queue first (the human decided to resend it).
  const sendQueued = async (chatId, id = null) => {
    const chat = chats.get(chatId);
    if (!chat) throw new ChatError(404, 'unknown chat');
    if (id) {
      const e = findEntry(chatId, id);
      if (e.state === 'uncertain') emitQueue(chat, store.transition(chatId, e.id, 'queued'));
      else if (e.state !== 'queued') throw new ChatError(409, `message is ${e.state}`, 'not_queued');
    }
    autoDrain.add(chatId);
    if (chat.child) return { chatId, waiting: true };
    const started = await drain(chat);
    return { chatId, started };
  };
  // POST /api/chat/:id/interrupt { message?, attachments? } — stop the current turn; with a message: then send it
  const interrupt = async (chatId, { message = '', attachments = [] } = {}) => {
    const chat = chats.get(chatId);
    if (!chat) throw new ChatError(404, 'unknown chat');
    const hasMessage = (typeof message === 'string' && message.trim()) || (Array.isArray(attachments) && attachments.length);
    if (hasMessage) return start({ role: chat.role, engine: chat.engine, chatId, message, mode: chat.mode, attachments, interrupt: true });
    if (!chat.child) return { chatId, interrupted: false };
    autoDrain.add(chatId); // whatever is queued runs after the interrupted turn
    return { chatId, interrupted: interruptProcess(chat) };
  };

  const stop = (chatId) => {
    const chat = chats.get(chatId);
    if (!chat) throw new ChatError(404, 'unknown chat');
    if (!chat.child) return false;
    chat.status = 'stopping';
    // the whole tree: POSIX process group (spawn.mjs + the CLI + its tools), SIGKILL after 5 s; win32 taskkill /T /F
    if (!stopTree(chat.child.pid, treeOpts)) {
      try {
        chat.child.kill('SIGTERM');
      } catch {
        /* gone */
      }
    }
    return true;
  };

  // v1.7.0 — "End without running the skill": stop the running turn (tree) and mark the session ended. The server stops
  // the session's teammates first (it owns the agent snapshot). Its queued messages are dropped from the auto-run.
  const forceEnd = (chatId) => {
    const chat = chats.get(chatId);
    if (!chat || chat.kind !== 'session') throw new ChatError(404, 'unknown session');
    if (effectiveState(chat) === 'ended') throw new ChatError(409, 'this session has already ended', 'session_ended');
    autoDrain.delete(chatId);
    const wasRunning = Boolean(chat.child);
    if (wasRunning) stop(chatId);
    apply(chat, 'force_end');
    chat.updatedAt = new Date().toISOString();
    emit(chat, 'done', { ok: true, status: chat.status, forcedEnd: true, sessionState: 'ended', lastError: null });
    try {
      appendEvent({ engine: chat.engine, role: chat.role, agentId: chat.agentId || 'console', officeSessionId: chat.chatId, kind: 'status', summary: 'session ended without the session-end skill (force end)', detail: { code: 'session_force_end' } }, root);
    } catch {
      /* the feed is best-effort */
    }
    persist();
    onChange(chat, { ended: true });
    return { sessionId: chatId, state: 'ended', stoppedTurn: wasRunning };
  };

  const subscribe = (chatId, fn) => {
    const chat = chats.get(chatId);
    if (!chat) throw new ChatError(404, 'unknown chat');
    for (const item of chat.buffer) fn(item); // replay what the tab missed
    chat.subscribers.add(fn);
    return { chat, unsubscribe: () => chat.subscribers.delete(fn) };
  };

  // v1.8.1 (release-gate flake: ENOTEMPTY when a test removed the workspace): resolves once every stopped turn process
  // has exited — its wrapper (bin/spawn.mjs) writes its exit event / registry on the way out — or after `waitMs`
  const stopAll = (waitMs = 3000) => {
    const waits = [];
    for (const c of chats.values()) {
      if (!c.child) continue;
      const child = c.child;
      waits.push(new Promise((resolve) => child.once('close', resolve)));
      stop(c.chatId);
    }
    if (!waits.length) return Promise.resolve();
    let timer;
    const bound = new Promise((resolve) => {
      timer = setTimeout(resolve, waitMs);
      timer.unref?.();
    });
    return Promise.race([Promise.all(waits), bound]).finally(() => clearTimeout(timer));
  };

  // round 12: server → a chat's live stream (persona proposals made by `aw persona` inside this session)
  const emitTo = (chatId, event, data) => {
    const chat = chats.get(chatId);
    if (!chat) return false;
    emit(chat, event, data);
    return true;
  };

  // v1.7.0: images a bridge worker produced for this chat (aw ask from inside it) → shown in THIS chat too. items are
  // media paths (relative to the workspace folder) the server already checked; each is re-resolved here.
  const pushMedia = (chatId, items = []) => {
    const chat = chats.get(chatId);
    if (!chat) return 0;
    let n = 0;
    for (const it of items.slice(0, 8)) {
      try {
        const [m] = resolveProduced(root, [path.resolve(path.dirname(root), String(it.path || ''))], [root], roots(), { maxBytes: media.maxServeBytes });
        if (m && emitMedia(chat, { rel: m.rel, kind: 'produced', bytes: m.bytes, ext: m.ext, via: 'bridge', log: false, source: it.generated ? 'codex' : null })) n += 1;
      } catch {
        /* gone / outside — nothing shown */
      }
    }
    if (n) persist();
    return n;
  };

  return { emitTo, pushMedia, resolveAccess, pendingAccess, start, stop, forceEnd, list, setAccess, accessOf, cancelQueued, sendQueued, interrupt, queue: openQueue, stateDir: store.dir, fullAgents: () => [...chats.values()].filter((c) => c.child && c.turnAccess === 'full').map((c) => c.agentId), sessions, setSession, patch, rename, subscribe, running, stopAll, get: (id) => chats.get(id), all: () => [...chats.values()] };
};

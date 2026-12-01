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
import { transition, effectiveState, SessionError, defaultTitle } from './sessions.mjs';
import { summarize, shortCommand } from './redact.mjs';
import { parseSkillCommand, hasSkill, turnPrompt } from './skills.mjs';
import { buildContext, chatCommand, claudeStdin, codexPrompt, checkSubscriptionLoginAsync, scrubApiEnv, permissionsFor } from './engines.mjs';
import { appendEvent } from './events.mjs';
import { fromClaudeRateLimitEvent, recordLimit } from './limits.mjs';
import { findUpload, mediaConfig, resolveProduced, imagePathsInText, allowedRoots, toMediaRel, resolveDownload, IMAGE_EXT_RE } from './media.mjs';
import { accessRoots, setFolder, displayPath, homeDir } from './folders.mjs';
import { createAccessTracker, ACCESS_NOTE } from './access.mjs';
import { protectedPaths } from './protect.mjs';
import { findGitDirs, checkAfterTurn } from './gitguard.mjs';
import { writeGitProposal } from './proposals.mjs';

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
// ("/session-start", "/session-end", …) — those never name a session.
export const titleFromMessage = (text) => {
  const t = typeof text === 'string' ? text.trim() : '';
  if (!t || parseSkillCommand(t)) return null;
  return summarize(t, MAX_TITLE) || null;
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
export const createChatManager = ({ root, config, spawnScript = path.join(CODE_DIR, 'bin', 'spawn.mjs'), loginCheck = checkSubscriptionLoginAsync, onChange = () => {}, sign = (kind, ref) => (kind === 'upload' ? `/media/upload/${ref}` : kind === 'upload-file' ? `/download/upload/${ref}` : kind === 'download' ? `/download/file?ref=${Buffer.from(ref).toString('base64url')}` : `/media/file?path=${encodeURIComponent(ref)}`), folders = null, home = homeDir(), proposals = null }) => {
  const p = officePaths(root);
  const media = mediaConfig(config);
  const chats = new Map();
  for (const c of Object.values(readJson(p.chats, {}))) {
    if (!c || !c.chatId) continue;
    const chat = { ...c, kind: c.kind || (c.role === ORCHESTRATOR ? 'session' : 'direct'), media: Array.isArray(c.media) ? c.media : [], status: c.status === 'running' ? 'stopped' : c.status, buffer: [], subscribers: new Set(), child: null };
    if (chat.kind === 'session' && !chat.state) chat.state = 'active';
    // before round 9 a session was titled by its first turn ("/session-start") → date fallback until a real message
    if (chat.kind === 'session' && !chat.titleSource) Object.assign(chat, titleFromMessage(chat.title) ? { titleSource: 'message', autoTitle: chat.title } : { titleSource: 'default', autoTitle: null, title: defaultTitle(chat.createdAt || chat.updatedAt) });
    Object.assign(chat, transition(chat, 'boot')); // nothing can still be running: active → paused
    chats.set(c.chatId, chat);
  }
  const roots = () => allowedRoots(folders ? folders() : workspaceInfo(root).folders);
  const requests = new Map(); // access-request id → request (round 11)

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
      out[c.chatId] = { chatId: c.chatId, sessionKey: c.sessionKey, role: c.role, engine: c.engine, mode: c.mode, cwd: c.cwd, title: c.title, titleSource: c.titleSource || null, autoTitle: c.autoTitle || null, status: c.status, updatedAt: c.updatedAt, agentId: c.agentId, media: c.media || [], kind: c.kind, sessionId: c.sessionId || null, ...(c.kind === 'session' ? { state: c.state, createdAt: c.createdAt || null, endedAt: c.endedAt || null, resumedAt: c.resumedAt || null, lastError: c.lastError || null, pendingEnd: c.pendingEnd || null, team: c.team || [] } : {}) };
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
      .map(({ chatId, sessionKey, role, engine, mode, title, titleSource, status, updatedAt, cwd, media: m, kind, sessionId }) => ({ chatId, sessionKey, role, engine, mode, title, titleSource: titleSource || null, status, updatedAt, cwd: relTo(path.dirname(root), cwd) || cwd, media: m || [], kind, sessionId: sessionId || null }));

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
    } else Object.assign(chat, chat.autoTitle ? { title: chat.autoTitle, titleSource: 'message' } : { title: defaultTitle(chat.createdAt), titleSource: 'default' });
    persist();
    onChange(chat);
    return { sessionId: chat.chatId, title: chat.title, titleSource: chat.titleSource };
  };

  // Media event → SSE + chats.json index (path + kind only) + a filename-free office event (🖼️ in the timeline).
  const emitMedia = (chat, { rel, kind, bytes, ext, uploadId = null, file = false, mime = null }) => {
    const url = kind === 'attached' && uploadId ? sign(file ? 'upload-file' : 'upload', uploadId) : sign('file', rel);
    emit(chat, 'media', { path: rel, url, kind, bytes, ...(uploadId ? { uploadId } : {}), ...(file ? { file: true, name: path.basename(rel), ext, mime } : {}) });
    // index: skip paths the redactor would change (they carry personal data) — the live stream still shows them
    if (summarize(rel, 1024) === rel) {
      chat.media = [...(chat.media || []).filter((m) => m.path !== rel), { path: rel, kind, at: new Date().toISOString() }].slice(-MAX_MEDIA_INDEX);
    }
    try {
      appendEvent({ engine: chat.engine, role: chat.role, agentId: chat.agentId || 'console', kind: 'media', summary: file ? `📎 attached file (.${ext})` : `🖼️ ${kind === 'attached' ? 'attached' : 'produced'} image (.${ext})`, detail: { media: kind, ext, bytes, via: 'console', ...(file ? { file: true } : {}) } }, root);
    } catch {
      /* timeline is best-effort */
    }
  };

  // async: the login check runs a CLI (cached 10 min) and must never block the server's event loop.
  // sessionId (direct chats only): link this chat's agent to an อั่งเปา session (Advanced → talk to a teammate).
  const start = async ({ role, engine, message, sessionKey = null, chatId = null, cwd = null, mode = 'work', attachments = [], sessionId = null, auto = false } = {}) => {
    if (!isRole(root, role)) throw new ChatError(400, `role must be one of ${roleIds(root).join(', ')}`);
    if (!ENGINES.includes(engine)) throw new ChatError(400, 'engine must be claude or codex');
    if (!['work', 'plan'].includes(mode)) throw new ChatError(400, 'mode must be work or plan');
    const files = resolveAttachments(root, attachments, media.maxAttachments);
    let text = typeof message === 'string' ? message.trim() : '';
    if (!text && files.length) text = files.every((f) => f.kind === 'image') ? (files.length > 1 ? 'Look at the attached images. / ดูรูปที่แนบ' : 'Look at the attached image. / ดูรูปที่แนบ') : 'Look at the attached files. / ดูไฟล์ที่แนบ';
    if (!text) throw new ChatError(400, 'message is required');
    if (text.length > MAX_MESSAGE) throw new ChatError(413, `message is longer than ${MAX_MESSAGE} characters`);

    let chat = (chatId && chats.get(chatId)) || (sessionKey && [...chats.values()].find((c) => c.sessionKey === sessionKey)) || null;
    if ((chatId || sessionKey) && !chat) throw new ChatError(404, 'unknown chat');
    if (chat && (chat.role !== role || chat.engine !== engine)) throw new ChatError(409, 'a chat keeps its role and engine — start a new chat (or hand off) to switch');
    if (chat && chat.status === 'running') throw new ChatError(409, 'this chat is still running');
    if (chat && effectiveState(chat) === 'ended') throw new ChatError(409, 'this session has ended — start a new session (it reads the handoff)');
    if (running() >= config.maxConcurrentChats) throw new ChatError(429, `max ${config.maxConcurrentChats} running chats (office/config.json maxConcurrentChats)`);
    const link = sessionId ? chats.get(sessionId) : null;
    if (sessionId && (!link || link.kind !== 'session')) throw new ChatError(400, 'unknown sessionId');

    const dir = chat ? chat.cwd : resolveCwd(root, cwd);
    const login = await loginCheck(engine, root, scrubApiEnv(process.env).env);
    if (!login?.ok) throw new ChatError(400, login?.message || `${engine} is not logged in with a subscription`);
    // re-check after the await: another request may have started meanwhile
    if (chat && chat.status === 'running') throw new ChatError(409, 'this chat is still running');
    if (running() >= config.maxConcurrentChats) throw new ChatError(429, `max ${config.maxConcurrentChats} running chats (office/config.json maxConcurrentChats)`);

    const isNew = !chat || !chat.sessionKey;
    const newSessionId = isNew && engine === 'claude' ? crypto.randomUUID() : null;
    if (!chat) {
      const kind = kindOf(root, role) === 'orchestrator' ? 'session' : 'direct';
      const now = new Date().toISOString();
      chat = { chatId: randomId('chat_'), sessionKey: null, role, engine, mode, cwd: dir, title: summarize(text, MAX_TITLE), status: 'idle', updatedAt: now, createdAt: now, agentId: null, kind, buffer: [], subscribers: new Set(), child: null };
      if (kind === 'session') Object.assign(chat, { state: 'active', sessionId: chat.chatId, team: [], title: defaultTitle(now), titleSource: 'default', autoTitle: null });
      else chat.sessionId = link ? link.chatId : null;
      chats.set(chat.chatId, chat);
    } else if (chat.kind !== 'session' && link) chat.sessionId = link.chatId;
    // a session is named by the user's first real message (not "/session-start", not a server-made prompt)
    const real = auto ? null : titleFromMessage(text);
    if (chat.kind === 'session' && real && chat.titleSource === 'default') Object.assign(chat, { title: real, titleSource: 'message', autoTitle: real });
    chat.mode = mode;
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
    const context = isNew ? (engine === 'codex' && mode === 'work' ? `${buildContext(root, role, mode)}\n\n${ACCESS_NOTE}` : buildContext(root, role, mode)) : null;
    const { prompt, systemPrompt } = turnPrompt({ engine, text, context, skill });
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
    const argv = chatCommand({ engine, role, mode, root, cwd: dir, sessionKey: isNew ? null : chat.sessionKey, newSessionId, attachments: files, systemPromptFile });
    let stdinText;
    try {
      stdinText = engine === 'claude' ? claudeStdin(prompt, files) : codexPrompt(prompt, files);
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
    // round 14: git dirs before the turn — any NEW one with exec config / hooks is quarantined when the turn ends
    let gitRoots = [];
    let gitBaseline = [];
    try {
      gitRoots = accessRoots(root, null, { home }).write;
      gitBaseline = findGitDirs(gitRoots);
    } catch {
      gitRoots = [];
    }
    const child = spawn(process.execPath, spawnArgs, { cwd: root, env: childEnv, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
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
    const perm = permissionsFor(role, mode, kindOf(root, role), root);
    emit(chat, 'start', { chatId: chat.chatId, role, engine, mode, permissions: perm, cwd: relTo(path.dirname(root), dir), attachments: files.length, sessionId: officeSession, skill: turnSkill });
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
          emit(chat, 'file', { path: d.file, display, name: d.name, bytes: d.bytes, ext: d.ext, action: f.action, url: sign('download', d.file) });
          n += 1;
        } catch {
          /* gone, outside, or too big — no chip */
        }
      }
    };
    child.stdin.on('error', () => {});
    child.stdin.end(stdinText);

    // produced images: tool/file-change candidates are checked as the turn goes on (the file exists only after
    // the tool ran) and once more at the end, together with image paths named in the final answer.
    const pending = new Set();
    const shown = new Set();
    let answer = '';
    const flushMedia = (extra = []) => {
      if (!pending.size && !extra.length) return;
      const found = resolveProduced(root, [...pending, ...extra], [dir, root], allowed, { maxBytes: media.maxServeBytes });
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
    child.stdout.on('data', (chunk) => {
      partial += chunk.toString('utf8');
      const lines = partial.split('\n');
      partial = lines.pop();
      for (const line of lines) {
        try {
          for (const r of tracker.line(line)) emit(chat, 'access_request', r);
          emitProposals();
        } catch {
          /* detection is best-effort */
        }
        for (const ev of parseStreamLine(engine, line, dir)) {
          if (ev.type === 'session') {
            if (engine === 'codex' && sessionSeen) continue;
            sessionSeen = true;
            chat.sessionKey = ev.sessionKey;
            persist(); // Codex watcher keys ownership off the thread.started sessionKey.
          } else if (ev.type === 'delta') {
            answer = (answer + ev.text).slice(-100000);
            emit(chat, 'delta', { text: ev.text });
          } else if (ev.type === 'media_candidate') pending.add(ev.path);
          else if (ev.type === 'tool') emit(chat, 'tool', { tool: ev.tool, summary: ev.summary });
          else if (ev.type === 'result') resultSeen = ev;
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
      dropSystemPrompt();
      if (isNew && !sessionSeen) chat.sessionKey = null; // the engine never opened the session — nothing to resume
      const ok = code === 0 && (!resultSeen || resultSeen.ok);
      try {
        if (partial) for (const r of tracker.line(partial)) emit(chat, 'access_request', r);
        emitProposals();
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
      chat.status = chat.status === 'stopping' ? 'stopped' : ok ? 'done' : 'error';
      chat.updatedAt = new Date().toISOString();
      const before = effectiveState(chat);
      try {
        apply(chat, 'turn_end', { ok: ok && chat.status === 'done', skill: turnSkill });
      } catch {
        /* never blocks the close */
      }
      const ended = before !== 'ended' && effectiveState(chat) === 'ended';
      if (!ok && chat.status === 'error') emit(chat, 'error', { message: summarize(errTail.split('\n').filter(Boolean).pop() || `exit ${code}`, 200) });
      emit(chat, 'done', { ok, status: chat.status, exitCode: code, summary: resultSeen?.summary || '', ...(chat.kind === 'session' ? { sessionState: effectiveState(chat), lastError: chat.lastError || null } : {}) });
      const failed = chat.status === 'error';
      appendTurn({
        sessionId: sessionSeen ? chat.sessionKey : null, kind: 'turn_end',
        summary: failed ? (code ? `Console turn failed (exit ${code})` : 'Console turn failed') : 'Console turn finished',
        detail: { code: failed ? (code ? 'exit' : 'error') : 'console_turn_end', exitCode: code, ok, stopped: chat.status === 'stopped' },
      });
      persist();
      onChange(chat, { turnEnded: true, ended });
    });
    persist();
    onChange(chat);
    return { chatId: chat.chatId, sessionKey: chat.sessionKey, agentId, sessionId: officeSession, kind: chat.kind };
  };

  const stop = (chatId) => {
    const chat = chats.get(chatId);
    if (!chat) throw new ChatError(404, 'unknown chat');
    if (!chat.child) return false;
    chat.status = 'stopping';
    try {
      process.kill(-chat.child.pid, 'SIGTERM'); // the whole process group: spawn.mjs + the CLI
    } catch {
      try {
        chat.child.kill('SIGTERM');
      } catch {
        /* gone */
      }
    }
    const pid = chat.child.pid;
    setTimeout(() => {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }, 5000).unref();
    return true;
  };

  const subscribe = (chatId, fn) => {
    const chat = chats.get(chatId);
    if (!chat) throw new ChatError(404, 'unknown chat');
    for (const item of chat.buffer) fn(item); // replay what the tab missed
    chat.subscribers.add(fn);
    return { chat, unsubscribe: () => chat.subscribers.delete(fn) };
  };

  const stopAll = () => {
    for (const c of chats.values()) if (c.child) stop(c.chatId);
  };

  // round 12: server → a chat's live stream (persona proposals made by `aw persona` inside this session)
  const emitTo = (chatId, event, data) => {
    const chat = chats.get(chatId);
    if (!chat) return false;
    emit(chat, event, data);
    return true;
  };

  return { emitTo, resolveAccess, pendingAccess, start, stop, list, sessions, setSession, patch, rename, subscribe, running, stopAll, get: (id) => chats.get(id), all: () => [...chats.values()] };
};

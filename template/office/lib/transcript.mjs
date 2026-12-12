// r19 — the read-only TRANSCRIPT READER behind a cat click (viewer mode). Pure file reading, no writes anywhere.
//
// Sources (one per thread, from the server-side thread index — lib/threads.mjs; never a path from the browser):
//   claude  ~/.claude/projects/<project>/<session>.jsonl                       (hook payload transcript_path)
//           ~/.claude/projects/<project>/<session>/subagents/agent-<id>.jsonl  (a native subagent)
//   codex   $CODEX_HOME/sessions/YYYY/MM/DD/rollout-…-<thread>.jsonl            (lib/codex-watch.mjs)
// Security (codex r19 consult): canonical containment under that base, a regular file (lstat: no symlink), the file name
// and the in-file id equal the requested thread, re-checked on EVERY read (a cached cursor too); bounded byte windows of
// complete newline-terminated records, a line-size cap, truncation / inode change → reset. Output is PDPA-redacted, with
// internal instructions (system prompts, reminders, attachments, API blobs, thinking), raw tool output and absolute
// paths left out. Markdown is rendered by the browser as text nodes only (O.renderMarkdown).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redact, shortCommand, scrubPaths } from './redact.mjs';
import { sniffImage } from './media.mjs';

export class TranscriptError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const PAGE_ITEMS = 60;
const WINDOW = 1024 * 1024; // bytes read per backwards step
const MAX_SCAN = 8 * 1024 * 1024; // per request
const MAX_LINE = 4 * 1024 * 1024; // longer records (API blobs, huge tool output) are skipped unparsed
const TEXT_MAX = 6000; // per item
const IMAGE_MAX = 1536 * 1024; // inline image cap (decoded bytes)
const ID_RE = /^[A-Za-z0-9_-]{1,120}$/;

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};
const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
};

export const claudeProjectsDir = (home = os.homedir()) => path.join(home, '.claude', 'projects');
export const codexSessionsBase = (env = process.env, home = os.homedir()) => path.join(env.CODEX_HOME || path.join(home, '.codex'), 'sessions');

// rec: a thread-index record. → { file, ino, size } — throws TranscriptError 404 for anything that does not check out.
export const resolveTranscript = (rec, { home = os.homedir(), codexSessions = codexSessionsBase(process.env, home) } = {}) => {
  const no = (why) => new TranscriptError(404, 'no_transcript', why);
  if (!rec || !ID_RE.test(rec.threadId || '') || typeof rec.transcriptPath !== 'string' || !path.isAbsolute(rec.transcriptPath)) throw no('no transcript for this session');
  const base = real(rec.engine === 'codex' ? codexSessions : claudeProjectsDir(home));
  if (!base) throw no('transcript folder not found');
  let lst;
  try {
    lst = fs.lstatSync(rec.transcriptPath);
  } catch {
    throw no('transcript not found');
  }
  if (lst.isSymbolicLink() || !lst.isFile()) throw no('not a regular file');
  const file = real(rec.transcriptPath);
  if (!file || !inside(file, base)) throw no('outside the transcript folder');
  const name = path.basename(file);
  if (rec.engine === 'codex') {
    if (!name.startsWith('rollout-') || !name.endsWith(`-${rec.threadId}.jsonl`)) throw no('file / thread mismatch');
  } else if (rec.parentThreadId) {
    if (!ID_RE.test(rec.parentThreadId) || name !== `agent-${rec.threadId}.jsonl` || path.basename(path.dirname(file)) !== 'subagents' || path.basename(path.dirname(path.dirname(file))) !== rec.parentThreadId) throw no('file / thread mismatch');
  } else if (name !== `${rec.threadId}.jsonl`) throw no('file / thread mismatch');
  const st = fs.statSync(file);
  return { file, ino: st.ino, size: st.size };
};

// ---- text hygiene --------------------------------------------------------------------------------------
const INTERNAL_TAGS = /<(system-reminder|command-message|command-name|command-args|local-command-stdout|local-command-stderr|local-command-caveat|environment_context|user_instructions|permissions instructions|ide_selection|ide_opened_file|turn_aborted|user_shell_command)[^>]*>[\s\S]*?<\/\1>/gi;
export const scrubText = (s, { root = null, home = os.homedir(), max = TEXT_MAX } = {}) => {
  let t = String(s || '').replace(INTERNAL_TAGS, ' ');
  // root → ".", home → "~", any other absolute path → …/<basename> (shared with event ingestion: redact.mjs scrubPaths)
  t = scrubPaths(t, { roots: root ? [[root, '.']] : [], home });
  t = redact(t).trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
// r20 (r19 QA): a console turn that ran a skill carries the whole SKILL.md (lib/skills.mjs inlineSkillPrompt, after the
// persona context on a first turn) → show it collapsed as "/name args (skill)", never 26 KB of instructions
const SKILL_HEAD = /(?:^|\n)# Skill \/([A-Za-z0-9][A-Za-z0-9._-]{0,63})\n_\(expanded by the Virtual Office[^\n]*\n/;
export const collapseSkillPrompt = (s) => {
  const t = String(s || '');
  const m = SKILL_HEAD.exec(t);
  if (!m) return null;
  const args = /\n\nArguments: ([^\n]{0,200})\s*$/.exec(t);
  return `/${m[1]}${args ? ` ${args[1]}` : ''} (skill)`;
};
const userText = (s, ctx) => {
  const c = collapseSkillPrompt(s);
  return c ? scrubText(c, ctx) : scrubText(s, ctx);
};
const oneLine = (s, ctx, max = 120) => scrubText(String(s || '').replace(/\s+/g, ' '), { ...ctx, max });

const dataUrl = (buf) => {
  const sn = buf && buf.length <= IMAGE_MAX ? sniffImage(buf) : null;
  return sn ? `data:${sn.mime};base64,${buf.toString('base64')}` : null;
};

// ---- Claude records → display items -----------------------------------------------------------------
const toolArgs = (name, input = {}, ctx) => {
  if (name === 'Bash') return oneLine(input.description || shortCommand(input.command || ''), ctx);
  if (name === 'Agent' || name === 'Task') return oneLine(`${input.subagent_type || 'agent'}: ${input.description || ''}`, ctx);
  for (const k of ['file_path', 'notebook_path', 'path']) if (typeof input[k] === 'string') return oneLine(input[k], ctx);
  if (typeof input.pattern === 'string') return oneLine(input.pattern, ctx, 60);
  if (typeof input.query === 'string') return oneLine(input.query, ctx, 80);
  if (typeof input.url === 'string') return oneLine(input.url.replace(/[?#].*$/, ''), ctx, 80);
  return '';
};
export const claudeItems = (o, off, ctx = {}) => {
  if (!o || typeof o !== 'object' || o.isMeta || o.isCompactSummary === true) {
    return o && o.isCompactSummary ? [{ id: `c${off}`, off, ts: o.timestamp, kind: 'note', code: 'compacted' }] : [];
  }
  const out = [];
  const m = o.message || {};
  const ts = o.timestamp;
  if (o.type === 'user') {
    const ct = m.content;
    if (typeof ct === 'string') {
      const text = userText(ct, ctx);
      if (text) out.push({ id: `u${off}`, off, ts, kind: 'user', text });
      return out;
    }
    if (!Array.isArray(ct)) return out;
    let i = 0;
    for (const b of ct) {
      i++;
      if (b.type === 'text') {
        const text = userText(b.text, ctx);
        if (text) out.push({ id: `u${off}.${i}`, off, ts, kind: 'user', text });
      } else if (b.type === 'image' && b.source && b.source.type === 'base64') {
        let buf = null;
        try {
          buf = String(b.source.data || '').length <= IMAGE_MAX * 1.4 ? Buffer.from(b.source.data, 'base64') : null;
        } catch {
          buf = null;
        }
        const url = buf ? dataUrl(buf) : null;
        out.push({ id: `i${off}.${i}`, off, ts, kind: 'image', url, role: 'user' });
      } else if (b.type === 'tool_result') {
        // status only — never the raw output
        out.push({ id: `r${off}.${i}`, off, ts, kind: 'result', ref: String(b.tool_use_id || '').slice(0, 80), ok: b.is_error !== true });
      }
    }
    return out;
  }
  if (o.type === 'assistant' && Array.isArray(m.content)) {
    let i = 0;
    for (const b of m.content) {
      i++;
      if (b.type === 'text') {
        const text = scrubText(b.text, ctx);
        if (text) out.push({ id: `a${off}.${i}`, off, ts, kind: 'assistant', text });
      } else if (b.type === 'tool_use') {
        const agent = b.name === 'Agent' || b.name === 'Task';
        out.push({ id: `t${off}.${i}`, off, ts, kind: agent ? 'spawn' : 'tool', tool: String(b.name || '').slice(0, 60), args: toolArgs(b.name, b.input || {}, ctx), ref: String(b.id || '').slice(0, 80) });
      }
    }
  }
  return out;
};
export const claudeTitle = (o) => (o && o.type === 'ai-title' && typeof o.aiTitle === 'string' ? o.aiTitle : o && o.type === 'summary' && typeof o.summary === 'string' ? o.summary : o && o.type === 'custom-title' && typeof o.customTitle === 'string' ? o.customTitle : null);

// ---- Codex rollout records → display items ------------------------------------------------------------
const codexText = (content) => (Array.isArray(content) ? content.map((c) => (c && typeof c.text === 'string' ? c.text : '')).join('\n') : typeof content === 'string' ? content : '');
const pathsIn = (v, acc = [], depth = 0) => {
  if (depth > 3 || acc.length > 5) return acc;
  if (Array.isArray(v)) for (const x of v) pathsIn(x, acc, depth + 1);
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if ((k === 'path' || k === 'file' || k === 'move_path') && typeof x === 'string') acc.push(x);
      else if (path.isAbsolute(k) && depth < 2) acc.push(k);
      else pathsIn(x, acc, depth + 1);
    }
  }
  return acc;
};
// legacy = the file has no item_completed display items (older Codex): use user_message / agent_message instead
export const codexItems = (o, off, ctx = {}, { legacy = false, threadId = null, imageFile = null } = {}) => {
  const out = [];
  if (!o || o.type !== 'event_msg') return out;
  const p = o.payload || {};
  const ts = o.timestamp;
  if (p.type === 'item_completed' && p.item && typeof p.item === 'object') {
    const it = p.item;
    if (it.type === 'UserMessage') {
      const text = scrubText(codexText(it.content), ctx);
      if (text) out.push({ id: `u${off}`, off, ts, kind: 'user', text });
    } else if (it.type === 'AgentMessage') {
      const text = scrubText(codexText(it.content), ctx);
      if (text) out.push({ id: `a${off}`, off, ts, kind: 'assistant', text });
    } else if (it.type === 'CommandExecution') {
      out.push({ id: `t${off}`, off, ts, kind: 'tool', tool: 'shell', args: oneLine(shortCommand(it.command || ''), ctx), ok: it.exit_code == null ? undefined : it.exit_code === 0 });
    } else if (it.type === 'FileChange') {
      out.push({ id: `t${off}`, off, ts, kind: 'tool', tool: 'edit', args: oneLine(pathsIn(it.changes || it).map((x) => path.basename(x)).join(', '), ctx), ok: it.status ? it.status === 'completed' : undefined });
    } else if (it.type === 'CollabAgentToolCall') {
      out.push({ id: `t${off}`, off, ts, kind: 'spawn', tool: 'agent', args: oneLine(it.task_name || it.tool || it.kind || '', ctx) });
    } else if (it.type === 'Extension') {
      if (/image_gen/i.test(String(it.kind || '')) && typeof it.savedPath === 'string') {
        let url = null;
        try {
          const f = imageFile ? imageFile(threadId, it.savedPath) : null;
          url = f ? dataUrl(f) : null;
        } catch {
          url = null;
        }
        out.push({ id: `i${off}`, off, ts, kind: 'image', url, role: 'assistant' });
      } else if (/search/i.test(String(it.kind || '')) || typeof it.query === 'string') {
        out.push({ id: `t${off}`, off, ts, kind: 'tool', tool: 'WebSearch', args: oneLine(it.query || '', ctx, 80) });
      }
    }
    return out;
  }
  if (legacy && p.type === 'user_message' && typeof p.message === 'string') {
    const text = scrubText(p.message, ctx);
    if (text) out.push({ id: `u${off}`, off, ts, kind: 'user', text });
  } else if (legacy && p.type === 'agent_message' && typeof p.message === 'string') {
    const text = scrubText(p.message, ctx);
    if (text) out.push({ id: `a${off}`, off, ts, kind: 'assistant', text });
  }
  return out;
};

// ---- bounded reading -------------------------------------------------------------------------------------
const openChecked = (rec, opts) => {
  const r = resolveTranscript(rec, opts);
  const fd = fs.openSync(r.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  const st = fs.fstatSync(fd);
  if (!st.isFile() || st.ino !== r.ino) {
    fs.closeSync(fd);
    throw new TranscriptError(404, 'no_transcript', 'file changed');
  }
  return { fd, size: st.size, ino: st.ino, file: r.file };
};
const readRange = (fd, start, end) => {
  const buf = Buffer.alloc(Math.max(0, end - start));
  let got = 0;
  while (got < buf.length) {
    const n = fs.readSync(fd, buf, got, buf.length - got, start + got);
    if (!n) break;
    got += n;
  }
  return buf.subarray(0, got);
};
// complete lines inside [start, end): [{ off, text }] (a line cut at `start` is dropped unless start = 0)
const linesIn = (buf, start, { dropFirst }) => {
  const out = [];
  let i = 0;
  if (dropFirst) {
    const nl = buf.indexOf(10);
    if (nl < 0) return { lines: out, firstOff: start + buf.length };
    i = nl + 1;
  }
  const firstOff = start + i;
  while (i < buf.length) {
    const nl = buf.indexOf(10, i);
    if (nl < 0) break;
    if (nl - i <= MAX_LINE) out.push({ off: start + i, text: buf.toString('utf8', i, nl) });
    i = nl + 1;
  }
  return { lines: out, firstOff };
};
const parseLine = (t) => {
  // cheap skip of records that never show (huge API blobs) before JSON.parse
  if (/^\{"type":"(api-request|api-request-blob|api-request-shape|attachment|file-history-snapshot|queue-operation|atis-latch|session-owner|tools-used|response_item|token_usage_record|world_state|turn_context)"/.test(t)) return null;
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
};

const flagCache = new Map(); // file#ino → { legacy }
const codexLegacy = (fd, key, size) => {
  if (flagCache.has(key)) return flagCache.get(key);
  const head = readRange(fd, 0, Math.min(size, 2 * 1024 * 1024)).toString('utf8');
  const legacy = !head.includes('"item_completed"') && size <= 2 * 1024 * 1024;
  if (flagCache.size > 200) flagCache.clear();
  flagCache.set(key, legacy);
  return legacy;
};

// r20 (r19 QA): the Codex rollout's session_meta id is checked for EVERY page and the live tail (not only the page that
// holds offset 0): the first line is read once per file#inode and cached.
const metaCache = new Map(); // file#ino → id | ''
const codexMetaId = (fd, key, size) => {
  if (metaCache.has(key)) return metaCache.get(key);
  const head = readRange(fd, 0, Math.min(size, MAX_LINE + 1));
  const nl = head.indexOf(10);
  let id = '';
  if (nl > 0) {
    try {
      const o = JSON.parse(head.toString('utf8', 0, nl));
      if (o && o.type === 'session_meta' && o.payload && typeof o.payload.id === 'string') id = o.payload.id;
    } catch {
      id = '';
    }
  }
  if (nl > 0) { // a first line still being written is not cached
    if (metaCache.size > 200) metaCache.clear();
    metaCache.set(key, id);
  }
  return id;
};

const itemsOf = (rec, lines, ctx, fd, key, size) => {
  const out = [];
  const legacy = rec.engine === 'codex' ? codexLegacy(fd, key, size) : false;
  if (rec.engine === 'codex') {
    const id = codexMetaId(fd, key, size);
    if (id && id !== rec.threadId) throw new TranscriptError(404, 'no_transcript', 'thread id mismatch');
  }
  for (const { off, text } of lines) {
    const o = parseLine(text);
    if (!o) continue;
    if (rec.engine === 'codex') {
      if (o.type === 'session_meta') continue; // checked above (codexMetaId)
      out.push(...codexItems(o, off, ctx, { legacy, threadId: rec.threadId, imageFile: ctx.imageFile }));
    } else {
      // the in-file session id must be the requested one (a subagent's lines carry its parent's)
      const want = rec.parentThreadId || rec.threadId;
      if (typeof o.sessionId === 'string' && o.sessionId !== want) throw new TranscriptError(404, 'no_transcript', 'session id mismatch');
      out.push(...claudeItems(o, off, ctx));
    }
  }
  return out;
};

// A page of the newest items before byte `before` (default: end of file). → { items, start, end, hasMore, ino }
// `end` = where live tailing continues (readSince).
export const readPage = (rec, { before = null, limit = PAGE_ITEMS, ctx = {}, home, codexSessions } = {}) => {
  const h = openChecked(rec, { home, codexSessions });
  try {
    const key = `${h.file}#${h.ino}`;
    const end = before === null || before === undefined || !(Number(before) >= 0) ? h.size : Math.min(Number(before), h.size);
    let start = end;
    let items = [];
    let scanned = 0;
    while (start > 0 && items.length < limit && scanned < MAX_SCAN) {
      const from = Math.max(0, start - WINDOW);
      const buf = readRange(h.fd, from, start);
      scanned += buf.length;
      const { lines, firstOff } = linesIn(buf, from, { dropFirst: from > 0 });
      if (!lines.length && from > 0 && firstOff >= start) {
        // one record longer than the window: step over it
        start = from;
        continue;
      }
      items = itemsOf(rec, lines, ctx, h.fd, key, h.size).concat(items);
      start = from > 0 ? firstOff : 0;
    }
    if (items.length > limit) {
      const cut = items.length - limit;
      // never split one record's items across pages
      let i = cut;
      while (i < items.length && items[i].off === items[cut - 1].off) i++;
      start = i < items.length ? items[i].off : start;
      items = items.slice(i);
    }
    return { items, start, end, hasMore: start > 0, ino: h.ino };
  } finally {
    fs.closeSync(h.fd);
  }
};

// New items after `cursor` { offset, ino }. → { items, cursor, reset } — reset: the file was truncated or replaced
// (the reader reloads its last page).
export const readSince = (rec, cursor, { ctx = {}, home, codexSessions, maxBytes = 2 * 1024 * 1024 } = {}) => {
  const h = openChecked(rec, { home, codexSessions });
  try {
    if (!cursor || cursor.ino !== h.ino || cursor.offset > h.size) return { items: [], cursor: { offset: h.size, ino: h.ino }, reset: true };
    if (cursor.offset === h.size) return { items: [], cursor, reset: false };
    const to = Math.min(h.size, cursor.offset + maxBytes);
    const buf = readRange(h.fd, cursor.offset, to);
    const { lines } = linesIn(buf, cursor.offset, { dropFirst: false });
    const lastNl = buf.lastIndexOf(10);
    const next = lastNl >= 0 ? cursor.offset + lastNl + 1 : cursor.offset;
    return { items: itemsOf(rec, lines, ctx, h.fd, `${h.file}#${h.ino}`, h.size), cursor: { offset: next, ino: h.ino }, reset: false };
  } finally {
    fs.closeSync(h.fd);
  }
};

// Title hints from the transcript itself, cached by size. v1.8.1: { explicit, ai } — `summary` / `custom-title` records are
// an explicit title; Claude Code 2.1.x writes only `ai-title`, made ONCE from the first prompt ("ขั้นตอน /session-start"
// for a skill-first session), so it is only a fallback below the latest prompt (lib/title.mjs pickTitle).
const titleCache = new Map();
const TITLE_REC = /"type":"(ai-title|summary|custom-title)"/;
// /api/state is built on every request and SSE tick for every external session. Opening the transcript (realpath,
// lstat, open, fstat) per session each time, and re-reading the 512 KB tail every time an ACTIVE transcript grows, was a
// large part of the cost. A title cannot change faster than a person renames a session: with opts.ttlMs (the server passes
// 5000) the cached answer is returned without touching the disk. Default 0 = always look (the file-size cache below stays).
const peekFresh = new Map(); // `${engine}:${threadId}:${path}` → { at, titles }
export const peekTitles = (rec, { home, codexSessions, ttlMs = 0, now = Date.now() } = {}) => {
  const none = { explicit: null, ai: null };
  if (!rec || rec.engine === 'codex') return none;
  const fkey = `${rec.engine}:${rec.threadId}:${rec.transcriptPath}`;
  const fresh = peekFresh.get(fkey);
  if (ttlMs > 0 && fresh && now - fresh.at < ttlMs) return fresh.titles;
  const titles = peekTitlesNow(rec, { home, codexSessions }, none);
  if (peekFresh.size > 2000) peekFresh.clear();
  peekFresh.set(fkey, { at: now, titles });
  return titles;
};
const peekTitlesNow = (rec, { home, codexSessions }, none) => {
  let h;
  try {
    h = openChecked(rec, { home, codexSessions });
  } catch {
    return none;
  }
  try {
    const key = `${h.file}#${h.ino}`;
    const hit = titleCache.get(key);
    if (hit && hit.size === h.size) return hit.titles;
    const from = Math.max(0, h.size - 512 * 1024);
    const { lines } = linesIn(readRange(h.fd, from, h.size), from, { dropFirst: from > 0 });
    const titles = hit ? { ...hit.titles } : { ...none };
    let gotExplicit = false;
    let gotAi = false;
    for (let i = lines.length - 1; i >= 0 && !(gotExplicit && gotAi); i--) {
      if (!TITLE_REC.test(lines[i].text)) continue;
      try {
        const o = JSON.parse(lines[i].text);
        const t = claudeTitle(o);
        if (!t) continue;
        if (o.type === 'ai-title') {
          if (!gotAi) [titles.ai, gotAi] = [t, true];
        } else if (!gotExplicit) [titles.explicit, gotExplicit] = [t, true];
      } catch {
        /* torn line */
      }
    }
    if (titleCache.size > 500) titleCache.clear();
    titleCache.set(key, { size: h.size, titles });
    return titles;
  } catch {
    return none;
  } finally {
    fs.closeSync(h.fd);
  }
};
// the single best hint (explicit, else ai-title) — kept for older callers
export const peekTitle = (rec, opts) => {
  const t = peekTitles(rec, opts);
  return t.explicit || t.ai || null;
};

// v1.8.1 — session titles show what the session is doing NOW (the latest meaningful prompt), never a slash command or a
// skill body, and never flicker on a short follow-up ("ok", "ลุยต่อ", "เป็นไงบ้าง"). Pure string work, no I/O.
//
// Order (pickTitle): an explicit title (an office session title, a Codex thread name, a transcript `summary` /
// `custom-title`) → the latest meaningful prompt → the first meaningful prompt → Claude's `ai-title` (written ONCE from the
// first prompt — "ขั้นตอน /session-start" for a session that began with the skill) unless it names a command → ''.
// Everything goes through the PDPA redactor (summarize).
import { summarize, scrubPaths } from './redact.mjs';

export const TITLE_MIN = 8; // shorter (after cleaning) = a follow-up, keeps the previous title …
const SHORT_LETTERS = 5; // … unless it still has ≥5 letters in 2+ words or in Thai ("แก้ bug", "fix bug", "แก้บั๊กหน้า")
const TITLE_LEN = 120;

// internal wrappers that are never something the user typed as a task
const INTERNAL = 'system-reminder|command-[a-z-]+|local-command-[a-z-]+|ide_[a-z_]+|task-notification|user-prompt-submit-hook';
const TAG_BLOCK = new RegExp(`<(${INTERNAL})\\b[^>]*>[\\s\\S]*?<\\/\\1>`, 'gi');
// r22c: an internal block whose closing tag is missing (a prompt cut at 140 chars) runs to the end of the text
const TAG_OPEN = new RegExp(`<(${INTERNAL})\\b[\\s\\S]*$`, 'i');
// a prompt that STARTS with an internal tag (<task-notification> from a finished background subagent, a system
// reminder, a command wrapper) is Claude Code talking, never the user — even when the closing tag was cut off
const INTERNAL_START = new RegExp(`^\\s*<(${INTERNAL})\\b`, 'i');
const COMMANDISH = /<(command-name|command-message|command-args|local-command-[a-z-]+)>|^\s*Base directory for this skill:|^\s*Caveat: The messages below were generated/i;
// "/session-start", "/session-end args", "$skill" (Codex) — a slash-command / skill invocation. r22c: lower-case names
// only, so "$HOME …" (an env var) is a real prompt; and a leading "/tmp …" / "/Users/…" is a path, not a command.
const COMMAND_RE = /^(?:\/([a-z][\w:.-]{0,63})|\$[a-z][a-z0-9_:.-]{0,63})(\s|$)/;
const FS_ROOTS = new Set([
  'tmp', 'private', 'var', 'usr', 'etc', 'opt', 'home', 'users', 'bin', 'sbin', 'dev', 'lib', 'lib64', 'mnt', 'media',
  'proc', 'root', 'run', 'srv', 'sys', 'volumes', 'library', 'system', 'applications', 'cores', 'nix', 'snap', 'workspace',
  'workspaces', 'data', 'app', 'src', 'code',
]);
const isCommandLine = (t) => {
  const m = COMMAND_RE.exec(t);
  return !!m && !(m[1] && FS_ROOTS.has(m[1].toLowerCase()));
};
const THAI = /[\u0E00-\u0E7F]/;
// a command named inside a title ("ขั้นตอน /session-start") — Claude's ai-title of a skill-first session
const NAMES_COMMAND_RE = /(^|\s)[/$][a-z][\w-]*-[\w-]+(\s|$)|(^|\s)[/$]session[\w-]*(\s|$)/i;

// pure acknowledgements / status pings (lower-cased, particles and punctuation stripped before matching)
const ACKS = new Set([
  'ok', 'okay', 'oke', 'okie', 'k', 'kk', 'yes', 'yep', 'yeah', 'y', 'no', 'nope', 'sure', 'go', 'go on', 'go ahead', 'continue',
  'next', 'done', 'lgtm', 'thanks', 'thank you', 'thx', 'ty', 'nice', 'great', 'good', 'cool', 'approve', 'approved', 'proceed',
  'status', 'progress', 'any update', 'update', 'how is it going', 'hows it going', 'whats the status', 'keep going', 'carry on',
  'ลุย', 'ลุยต่อ', 'ลุยเลย', 'ต่อ', 'ต่อเลย', 'ทำต่อ', 'ไปต่อ', 'ทำเลย', 'เอาเลย', 'ได้', 'ได้เลย', 'โอเค', 'โอเคร', 'เค', 'ใช่',
  'ไม่', 'ไม่ใช่', 'ขอบคุณ', 'ขอบใจ', 'ดีมาก', 'เยี่ยม', 'เป็นไง', 'เป็นไงบ้าง', 'เป็นยังไงบ้าง', 'ถึงไหนแล้ว', 'คืบหน้า',
  'คืบหน้ายังไง', 'เสร็จยัง', 'เสร็จหรือยัง', 'อนุมัติ', 'ตกลง', 'จัดไป', 'จัดเลย', 'ต่อจากเดิม', 'ทำต่อจากเดิม',
]);
const PARTICLES = /(ครับผม|ครับ|คับ|ค่ะ|คะ|นะครับ|นะคะ|นะ|จ้า|จ้ะ|เลย|please|pls|plz)$/g;

// r22c: internal blocks (closed or cut off) and absolute paths (an <output-file>, a home folder) never reach a title
const strip = (s) =>
  scrubPaths(String(s ?? '').replace(TAG_BLOCK, ' ').replace(TAG_OPEN, ' ').replace(/<[^>]{1,40}>/g, ' ').replace(/\s+/g, ' ').trim()).trim();

/** Long enough to name a session: ≥8 chars, or ≥5 letters (Thai vowel / tone marks not counted) in 2+ words or in Thai */
const meaningful = (t) => {
  if (t.length >= TITLE_MIN) return true;
  const letters = (t.match(/\p{L}/gu) || []).length;
  return letters >= SHORT_LETTERS && (THAI.test(t) || t.split(' ').filter((w) => /\p{L}/u.test(w)).length >= 2);
};

/** A pure acknowledgement / status ping ("ok", "ลุยต่อครับ", "เป็นไงบ้าง?") */
export const isAck = (text) => {
  let t = strip(text).toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, ' ').trim();
  const bare = (s) => {
    let x = s.trim();
    for (let i = 0; i < 3; i++) x = x.replace(PARTICLES, '').trim();
    return x;
  };
  t = bare(t);
  if (!t || ACKS.has(t) || ACKS.has(t.replace(/\s+/g, ''))) return true;
  // a few ack phrases in a row ("ok go ahead", "ok, continue please", "ได้ ลุยต่อ")
  const w = t.split(' ');
  if (w.length > 8) return false;
  const ok = [true];
  for (let j = 1; j <= w.length; j++) {
    ok[j] = false;
    for (let k = Math.max(0, j - 4); k < j && !ok[j]; k++) {
      const p = bare(w.slice(k, j).join(' '));
      ok[j] = ok[k] && (!p || ACKS.has(p));
    }
  }
  return ok[w.length];
};

/** Claude Code talking, not the user: a prompt that starts with an internal tag (<task-notification>, <system-reminder> …) */
export const isInternalPrompt = (text) => INTERNAL_START.test(String(text ?? ''));

/** A slash-command / skill invocation or a skill body — never a title */
export const isCommandPrompt = (text) => {
  const raw = String(text ?? '');
  return INTERNAL_START.test(raw) || COMMANDISH.test(raw) || isCommandLine(strip(raw));
};

/** The title a prompt gives (redacted, ≤120 chars), or null when it must not replace the current one */
export const promptTitle = (text) => {
  if (isCommandPrompt(text)) return null;
  const t = strip(text);
  if (!meaningful(t) || isAck(t)) return null;
  return summarize(t, TITLE_LEN) || null;
};

/** A title from somewhere other than a prompt (ai-title, an older index entry): cleaned, redacted, null if it names a command */
export const cleanTitle = (s) => {
  const t = strip(s);
  if (!t || INTERNAL_START.test(String(s ?? '')) || COMMANDISH.test(String(s ?? '')) || isCommandLine(t) || NAMES_COMMAND_RE.test(t)) return null;
  return summarize(t, TITLE_LEN) || null;
};

// ---- v1.8.2: a spawned child's TOPIC (cat label · Monitor row · drawer header) -------------------------------------
// One short line saying what the child works on. Sources, strongest first (lib/reducer.mjs TOPIC_RANK): the explicit
// brief (wrapper --task, bridge goal, the parent's Agent description / spawn_agent message joined by its exact id) → a
// guessed brief (Claude SubagentStart claims the oldest brief of its type) → the child's own first meaningful prompt.
// Cleaning: internal blocks out, URLs and path tokens DROPPED (not shortened to a basename), PDPA redaction, ≤120 chars
// for the tooltip, ≤ TOPIC_LEN graphemes for the label.
export const TOPIC_LEN = 28;
const TOPIC_FULL = 120;
const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
// an absolute / home / relative path token ("/Users/x/y", "~/a", "./b", "…/c", "src/lib/x.mjs", "lib/title.mjs") — not
// "UX/UI" or "and/or" (no leading root, one slash, no file extension)
// r23b: Windows paths too — a drive path ("C:\Users\x\a.ts", "D:/a/b", which scrubPaths already made "D:…/b") and a UNC path ("\\server\share\x") always drop
const PATH_TOKEN = /(^|[\s(`'"=:,])(?:[A-Za-z]:(?:[\\/]|…\/)[^\s`'"),;]*|\\\\[^\s\\`'"),;]+(?:\\[^\s\\`'"),;]*)*|(?:~|\.{1,2}|…)?\/[\w.@+-]+(?:\/[\w.@+-]*)*|[\w.@+-]+(?:\/[\w.@+-]+){2,}\/?|[\w.@+-]+\/[\w@+-]+\.[A-Za-z0-9]{1,6})(?=$|[\s)`'",;:])/g;
// r23b: a preposition left dangling where a dropped path was ("fix totals in", "look at", "แก้บั๊กใน") goes too
const DANGLING = /(?:\s+(?:in|at|on|into|from|of|to|for|under|inside)|\s*(?:ใน|ที่))$/i;
const PATH_GAP = '\u0000';
const dropPaths = (s) => {
  // only a preposition right before a removed path / URL is dangling ("meet in the morning" stays)
  const parts = s.replace(URL_RE, ` ${PATH_GAP} `).replace(PATH_TOKEN, `$1${PATH_GAP}`).split(PATH_GAP);
  const t = parts.map((p, i) => (i < parts.length - 1 ? p.replace(/\s+$/, '').replace(DANGLING, '') : p)).join(' ');
  return t.replace(/\s+/g, ' ').replace(/^[\s,:;·—-]+|[\s,:;·—-]+$/g, '').trim();
};
const SEG = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
/** cut to n graphemes (a Thai vowel / tone mark never splits from its consonant), "…" when cut */
export const cutGraphemes = (s, n = TOPIC_LEN) => {
  const g = SEG ? [...SEG.segment(String(s ?? ''))].map((x) => x.segment) : [...String(s ?? '')];
  return g.length > n ? `${g.slice(0, n - 1).join('').trimEnd()}…` : g.join('');
};

/**
 * A topic from a brief someone wrote for the child (--task, a bridge goal, an Agent description, a spawn_agent message):
 * the cleaned, redacted text (≤120) or null when nothing displayable is left (a command, a bare path, internal tags).
 */
export const briefTopic = (text) => {
  const raw = String(text ?? '');
  if (!raw.trim() || INTERNAL_START.test(raw) || COMMANDISH.test(raw)) return null;
  const t = dropPaths(strip(raw));
  if (!t || isCommandLine(t) || !/\p{L}/u.test(t)) return null;
  return summarize(t, TOPIC_FULL) || null;
};

// r23b: a delegation message starts with a one-line task title, then the role brief, ownership and permissions. The
// preamble lines never name the task, so they are skipped; a message that is nothing but preamble gives no topic.
const TASK_LINE = /^\s*(?:[-*>#]+\s*)?(?:\*\*)?(?:task|งาน)(?:\*\*)?\s*[:：]\s*(?:\*\*)?\s*(.+)$/i;
const PREAMBLE_LINE = /^\s*(?:[-*>#]+\s*)?(?:\*\*)?(?:role\b|you\s+are\b|you're\b|คุณคือ|ownership\b|permissions?\b|สิทธิ์|role\s+brief\b)/i;
/** The topic of a Codex spawn_agent message: its `Task:` / `งาน:` line, else its first non-preamble line, else null */
export const messageTopic = (text) => {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const l of lines) {
    const m = TASK_LINE.exec(l);
    if (m) {
      const t = briefTopic(m[1].replace(/\*\*\s*$/, ''));
      if (t) return t;
    }
  }
  // one-line form: "You are พายุ (dev-lead). Task: fix the login loop"
  const inline = /(?:^|[\s.;,)])(?:task|งาน)\s*[:：]\s*([^\n]+)/i.exec(lines.join('\n'));
  if (inline) {
    const t = briefTopic(inline[1]);
    if (t) return t;
  }
  for (const l of lines) {
    if (PREAMBLE_LINE.test(l)) continue;
    const t = briefTopic(l);
    if (t) return t;
  }
  return null;
};

/** A topic from the child's own prompt: as briefTopic, but a follow-up ("ok", "ลุยต่อ") or a command never counts */
export const promptTopic = (text) => {
  if (isCommandPrompt(text)) return null;
  const t = briefTopic(text);
  return t && meaningful(t) && !isAck(t) ? t : null;
};

/**
 * explicit: titles someone set (taken as-is, cleaned); latest / first: prompt texts; ai: Claude's first-prompt ai-title.
 * → the redacted title or ''.
 */
export const pickTitle = ({ explicit = [], latest = [], first = [], ai = [] } = {}) => {
  const list = (v) => (Array.isArray(v) ? v : [v]);
  for (const s of list(explicit)) {
    const t = s ? summarize(strip(s), TITLE_LEN) : '';
    if (t) return t;
  }
  for (const s of [...list(latest), ...list(first)]) {
    const t = s ? promptTitle(s) : null;
    if (t) return t;
  }
  for (const s of list(ai)) {
    const t = s ? cleanTitle(s) : null;
    if (t) return t;
  }
  return '';
};

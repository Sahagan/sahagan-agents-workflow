// PDPA redactor — every string that reaches .office/ goes through here.
// Masks: emails, LINE IDs, Thai phone numbers, 13-digit national IDs, card-like numbers,
// tokens/keys (sk-, ghp_, AKIA, Bearer, Basic/Authorization, JWT, key=value secrets, long hex/base64).
// File paths stay readable (they are allowed by the contract).

const RULES = [
  // Credentials first, so later rules don't half-mask them.
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[secret]'],
  // Authorization header values of any scheme (Basic user:pass base64, Digest, Token…).
  [/\b(Authorization\s*["']?\s*[:=]\s*["']?)(?:[A-Za-z]+\s+)?[^\s"',;]+/gi, '$1[secret]'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [secret]'],
  // Bare "Basic <base64>" — only base64-looking values (a digit, "+", "/", "=" or mixed case), so prose like
  // "Basic information" survives.
  [/\bBasic\s+(?=[A-Za-z0-9+/]*(?:[0-9+/=]|[a-z][A-Z]|[A-Z][a-z]*[A-Z]))[A-Za-z0-9+/]{8,}={0,2}/g, 'Basic [secret]'],
  [/\b(?:sk|rk|pk)-(?:[A-Za-z0-9]+-)*[A-Za-z0-9_-]{16,}/g, '[secret]'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g, '[secret]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[secret]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[secret]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[secret]'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[secret]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[secret]'],
  [
    /\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|auth)(\s*["']?\s*[:=]\s*["']?)[^\s"',;]+/gi,
    '$1$2[secret]',
  ],
  // Personal data.
  // LINE IDs (personal data under org policy): "LINE id @x", "LINE ID: x", "LINE: @x", "line@x", "ไลน์ x", "ไอดีไลน์ x".
  // Requires "id", "@" or ":@" after "LINE" so "line 42" / "line breaks" in logs stay readable.
  [/\b(line)(\s*(?:id\b\s*[:：=]?\s*@?|[:：=]\s*@|@))[A-Za-z0-9._-]{2,}/gi, '$1$2[line-id]'],
  [/((?:ไอดี\s*)?ไลน์(?:\s*(?:ไอดี|id))?\s*[:：=]?\s*@?)[A-Za-z0-9._-]{2,}/gi, '$1[line-id]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]'],
  // International Thai phone (+66 / 0066) before the 13-digit ID rule — 0066812345678 is 13 digits.
  [/(?:\+66|0066)[ -]?\(?0?\)?[ -]?[1-9](?:[ -]?\d){7,8}(?![\d])/g, '[phone]'],
  // Thai national ID: 13 digits, optionally formatted 1-2345-67890-12-3.
  [/(?<![\d])\d[ -]?\d{4}[ -]?\d{5}[ -]?\d{2}[ -]?\d(?![\d])/g, '[id]'],
  // Card-like numbers: 13–19 digits with optional spaces/dashes.
  [/(?<![\d])\d(?:[ -]?\d){12,18}(?![\d])/g, '[card]'],
  // Thai mobile: 06/08/09 + 8 digits, or +66 / 0066 forms.
  [/(?<![\d])0[689](?:[ -]?\d){8}(?![\d])/g, '[phone]'],
  // Thai landline: 02-xxx-xxxx and provincial 03x–07x (9 digits total).
  [/(?<![\d])0[2-7](?:[ -]?\d){7}(?![\d])/g, '[phone]'],
  // Long opaque blobs (no "/" so file paths survive): hex ≥32, base64-ish ≥40 with letters+digits.
  [/\b[0-9a-fA-F]{32,}\b/g, '[secret]'],
  [/(?<![A-Za-z0-9+_=-])(?=[A-Za-z0-9+_=-]*\d)(?=[A-Za-z0-9+_=-]*[A-Za-z])[A-Za-z0-9+_=-]{40,}/g, '[secret]'],
];

// r16 QA ⚠️1: the office's own ids (prop_<16 hex>, msg_<16 hex>, chat_…) are random hex — ~0.6 % of them contain a run
// of digits that the phone / card rules masked (`prop_062625269bfa1244` → `prop_[phone]bfa1244`), so the server never
// found the proposal. They carry no personal data: they are set aside before the rules and put back after.
const SYSTEM_ID_RE = /\b(?:prop|msg|chat)_[A-Za-z0-9]{6,48}\b/g;
// index → letters only (a, b, … z, ba, bb …): no digit for the phone / card rules to see
const slot = (i) => {
  let k = '';
  do {
    k = String.fromCharCode(97 + (i % 26)) + k;
    i = Math.floor(i / 26);
  } while (i > 0);
  return `\u0000${k}\u0000`;
};
const unslot = (k) => [...k].reduce((n, c) => n * 26 + (c.charCodeAt(0) - 97), 0);
export const redact = (input) => {
  if (input === null || input === undefined) return '';
  const ids = [];
  let s = String(input).replace(SYSTEM_ID_RE, (m) => slot(ids.push(m) - 1));
  for (const [re, rep] of RULES) s = s.replace(re, rep);
  return ids.length ? s.replace(/\u0000([a-z]+)\u0000/g, (m, k) => ids[unslot(k)] ?? m) : s;
};

// One-line, redacted, ≤ max chars (default 140, per contract).
export const summarize = (input, max = 140) => {
  const s = redact(String(input ?? '').replace(/\s+/g, ' ').trim());
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

// r21 (r21 QA): absolute paths out of free text — the rule the transcript reader and the feed use.
// roots: [[absPath, label], …] (workflow root → ".", a project root → its folder name), then home → "~",
// then any other absolute path → "…/<basename>". Pure string work: callers pass the roots they know.
// Windows (v2.0.0): roots / text with drive paths (`C:\Users\x\proj`, `C:/Users/x/proj`, mixed separators, any drive
// case) are handled the same way — backslashes inside drive paths become "/" first, so the result is "/"-separated.
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const WIN_DRIVE = /^[A-Za-z]:\//;
const slashed = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
export const scrubPaths = (input, { roots = [], home = null } = {}) => {
  let t = String(input ?? '');
  // C:\a\b → C:/a/b (only runs that start with a drive letter; stops at whitespace and quotes)
  t = t.replace(/(^|[^\w])([A-Za-z]:[\\/][^\s"'`<>|*?]*)/g, (m, pre, p) => pre + p.replace(/\\/g, '/'));
  if (!t.includes('/')) return t;
  const pairs = roots
    .filter((r) => Array.isArray(r) && typeof r[0] === 'string' && r[0].length > 1 && (r[0].startsWith('/') || WIN_DRIVE.test(r[0].replace(/\\/g, '/'))))
    .map(([p, label]) => [slashed(p), label]);
  if (typeof home === 'string' && home.length > 1) pairs.push([slashed(home), '~']);
  pairs.sort((a, b) => b[0].length - a[0].length); // the most specific root wins
  for (const [abs, label] of pairs) t = t.replace(new RegExp(`${escRe(abs)}(?=$|[/\\s\`'"),;:\\]])`, WIN_DRIVE.test(abs) ? 'gi' : 'g'), label);
  t = t.replace(/(^|[\s(`'"=])([A-Za-z]:(?:\/[\w.@+~-]+)+\/?)/g, (m, pre, p) => `${pre}…/${p.replace(/\/+$/, '').split('/').pop()}`);
  return t.replace(/(^|[\s(`'"=:])((?:\/[\w.@+-]+){2,}\/?)/g, (m, pre, p) => `${pre}…/${p.replace(/\/+$/, '').split('/').pop()}`);
};

// Redact every string inside a JSON-ish value (for `detail`).
export const redactDeep = (value, depth = 0) => {
  if (depth > 5) return null;
  if (typeof value === 'string') return redact(value).slice(0, 500);
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redactDeep(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v, depth + 1);
    return out;
  }
  return value;
};

// Shell feed labels use the program, known aw subcommands, or the basename of a Node script.
// cmd: string | string[] (a ["bash", "-lc", "<script>"] wrapper is unwrapped).
export const shortCommand = (cmd) => {
  let s = cmd;
  if (Array.isArray(s)) {
    const i = s.findIndex((x) => x === '-lc' || x === '-c');
    s = i >= 0 && typeof s[i + 1] === 'string' ? s[i + 1] : s.join(' ');
  }
  if (typeof s !== 'string') return '';
  // round 12: `sh -c "git status"` / `bash -lc '…'` as ONE string → the program inside the script
  const wrapped = /^\s*(?:\S*\/)?(?:sh|bash|zsh)\s+-l?c\s+(['"])([\s\S]*?)\1/.exec(s);
  if (wrapped && wrapped[2].trim()) s = wrapped[2];
  const first = s.trim().split('\n')[0].split(/\s*(?:&&|\|\||;|\|)\s*/)[0];
  const words = first.split(/\s+/).filter(Boolean).map((w) => w.replace(/^['"(]+|['"]$/g, ''));
  const prog = (words[0] || '').split(/[\\/]/).pop();
  if (!/^[a-zA-Z0-9][\w.-]{0,39}$/.test(prog)) return '';
  if (prog === 'aw' && ['ask', 'handoff'].includes(words[1])) return `aw ${words[1]}`;
  if (prog === 'node' && words[1] && !words[1].startsWith('-')) {
    const script = words[1].split(/[\\/]/).pop();
    if (/^[a-zA-Z0-9][\w.-]{0,45}\.(?:js|mjs|cjs)$/.test(script)) return summarize(`node ${script}`, 60);
  }
  return summarize(prog, 40);
};

// Custom exec calls carry JavaScript. Use literal command/tool labels and never echo the input.
export const execInputSummary = (input) => {
  if (typeof input !== 'string' || !input.trim()) return '';
  const src = input.slice(0, 20000);
  const call = /\btools\.([A-Za-z_][\w]*)\s*\(/.exec(src);
  if (!call) return '';
  if (call[1] !== 'exec_command') return summarize(call[1], 40);
  const args = src.slice(call.index + call[0].length);
  const cmd = /^\s*\{[^}]*?\bcmd['"]?\s*:\s*(`|'|")((?:\\.|(?!\1)[^\\])*)\1/.exec(args);
  return cmd ? shortCommand(cmd[2].replace(/\\(['"`\\])/g, '$1')) : '';
};

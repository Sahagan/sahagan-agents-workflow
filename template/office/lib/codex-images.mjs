// v1.7.0 — images Codex generates with its built-in image tool → the office media store → the chat.
//
// Verified on codex-cli 0.172.0 (real generation):
//   - `codex exec --json` stdout has NO item for the generation; only `{"type":"thread.started","thread_id":"<uuid>"}`.
//   - plain `codex exec` (the bridge) prints the thread id in its stderr header: `session id: <uuid>`.
//   - the rollout records it: {"type":"event_msg","payload":{"type":"item_completed","thread_id":"<uuid>",
//       "item":{"type":"Extension","kind":"image_gen.generation","status":"completed","savedPath":"…/<uuid>/<name>.png"}}}
//   - the file is written to $CODEX_HOME/generated_images/<thread id>/<name>.png (outside the workspace).
//
// So: know the thread of THIS run, list only that thread's folder, copy new images (regular files, no symlinks, magic
// bytes, size cap) into .office/generated/<letters>.<ext> (0600 in a 0700 folder). The copy is named by its content
// (letters only: no thread id, no Codex file name, nothing the PDPA redactor would touch), so re-scans never duplicate.
// Nothing outside <CODEX_HOME>/generated_images/<thread>/ is ever read.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { officePaths } from './paths.mjs';
import { sniffImage, readNoFollow, mediaBase, MEDIA_DEFAULTS } from './media.mjs';

export const THREAD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}\.(?:png|jpe?g|webp|gif)$/i;
const MAX_PER_SCAN = 8;

export const codexHomeDir = ({ env = process.env, home = os.homedir() } = {}) => env.CODEX_HOME || path.join(home, '.codex');
export const generatedRoot = (codexHome) => path.join(codexHome, 'generated_images');
export const officeGeneratedDir = (root) => path.join(officePaths(root).dir, 'generated');

// ---- event shapes ----------------------------------------------------------------------------------
// One `codex exec --json` line or one rollout line → { threadId, savedPath? } or null.
export const parseCodexImageLine = (line) => {
  let o;
  try {
    o = typeof line === 'string' ? JSON.parse(line) : line;
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object') return null;
  if (o.type === 'thread.started' && typeof o.thread_id === 'string' && THREAD_ID_RE.test(o.thread_id)) return { threadId: o.thread_id };
  const p = o.payload;
  const item = p && typeof p === 'object' ? p.item : null;
  if (o.type === 'event_msg' && p?.type === 'item_completed' && item && item.type === 'Extension' && item.kind === 'image_gen.generation' && item.status === 'completed') {
    const threadId = typeof p.thread_id === 'string' && THREAD_ID_RE.test(p.thread_id) ? p.thread_id : null;
    if (threadId && typeof item.savedPath === 'string') return { threadId, savedPath: item.savedPath };
  }
  return null;
};

// The thread id in plain `codex exec` stderr: the FIRST "session id:" line of the header (first 4 KB only — the worker's
// own output comes after the header and can never move it).
export const threadIdFromStderr = (text) => {
  const m = /^session id:\s*([0-9a-f-]{36})\s*$/im.exec(String(text || '').slice(0, 4096));
  return m && THREAD_ID_RE.test(m[1]) ? m[1].toLowerCase() : null;
};

// Is p exactly <codexHome>/generated_images/<threadId>/<image name>? (no "..", no nesting)
export const isThreadImagePath = (codexHome, threadId, p) => {
  if (typeof p !== 'string' || !THREAD_ID_RE.test(threadId || '') || !path.isAbsolute(p)) return false;
  const norm = path.normalize(p);
  return path.dirname(norm) === path.join(generatedRoot(codexHome), threadId) && NAME_RE.test(path.basename(norm));
};

// ---- copy ------------------------------------------------------------------------------------------
const realOr = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};
const ensurePrivateDir = (dir) => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    /* Windows */
  }
};
// sha256 → 20 lowercase letters (no digits: nothing for the phone / card / hex rules of the redactor)
const letters = (buf) => [...crypto.createHash('sha256').update(buf).digest().subarray(0, 20)].map((b) => String.fromCharCode(97 + (b % 26))).join('');

// The thread's folder, only when it is a real directory exactly where it should be (a symlinked thread folder or a
// symlinked generated_images pointing elsewhere is refused).
const threadDir = (codexHome, threadId) => {
  if (!THREAD_ID_RE.test(String(threadId || ''))) return null;
  const base = generatedRoot(codexHome);
  const dir = path.join(base, threadId);
  let st;
  try {
    st = fs.lstatSync(dir);
  } catch {
    return null;
  }
  if (!st.isDirectory()) return null;
  const realBase = realOr(base);
  if (!realBase || realOr(dir) !== path.join(realBase, threadId)) return null;
  return dir;
};

// Copy one validated image buffer into .office/generated/. Returns { abs, rel, bytes, ext } (rel = media path).
export const storeGenerated = (root, buf) => {
  const type = sniffImage(buf);
  if (!type) return null;
  const dir = officeGeneratedDir(root);
  ensurePrivateDir(path.dirname(dir));
  ensurePrivateDir(dir);
  const abs = path.join(dir, `${letters(buf)}.${type.ext}`);
  let have = null;
  try {
    have = fs.lstatSync(abs);
  } catch {
    have = null;
  }
  if (!have || !have.isFile() || have.size !== buf.length) {
    if (have) fs.rmSync(abs, { force: true }); // a symlink / partial file planted under that name is replaced
    const tmp = `${abs}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, buf, { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, abs);
  }
  const base = realOr(mediaBase(root)) || mediaBase(root);
  return { abs, rel: path.relative(base, realOr(abs) || abs).split(path.sep).join('/'), bytes: buf.length, ext: type.ext };
};

// New images of one Codex thread (mtime ≥ sinceMs) → copies in the media store. Never throws.
export const collectGenerated = (root, threadId, { codexHome = codexHomeDir(), sinceMs = 0, maxBytes = MEDIA_DEFAULTS.maxUploadBytes, max = MAX_PER_SCAN } = {}) => {
  const out = [];
  const dir = threadDir(codexHome, threadId);
  if (!dir) return out;
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => NAME_RE.test(n)).sort();
  } catch {
    return out;
  }
  for (const name of names) {
    if (out.length >= max) break;
    const file = path.join(dir, name);
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.size > maxBytes || st.mtimeMs < sinceMs) continue;
      const buf = readNoFollow(file, maxBytes);
      if (!buf || !sniffImage(buf)) continue;
      const m = storeGenerated(root, buf);
      if (m && !out.some((x) => x.abs === m.abs)) out.push(m);
    } catch {
      /* unreadable / changed / not an image */
    }
  }
  return out;
};

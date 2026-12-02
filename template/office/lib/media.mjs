// Media for the Office Console: images the user attaches (uploads) and images agents produce.
//
// Uploads: .office/uploads/<24 hex>.<ext> (folder 0700, files 0600, gitignored with .office/). Only
//   png / jpeg / webp / gif, checked by magic bytes (the extension and Content-Type are never trusted).
//   Nothing is ever sent anywhere except to the local CLI child of a chat / bridge run.
// Serving: GET /media/upload/<id> and GET /media/file?path=<rel> — images only, inside the workspace
//   folders only (realpath), size-capped, authorised by a short-lived HMAC signature in the URL
//   (so <img src> works without headers) or by the X-Office-Token header.
// Privacy: events.jsonl never gets a file name (extension only); chats.json keeps a path index only.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { officePaths, isInside } from './paths.mjs';
import { summarize } from './redact.mjs';

export const IMAGE_TYPES = {
  png: { mime: 'image/png' },
  jpg: { mime: 'image/jpeg' },
  jpeg: { mime: 'image/jpeg' },
  webp: { mime: 'image/webp' },
  gif: { mime: 'image/gif' },
};
export const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;

export const MEDIA_DEFAULTS = {
  maxUploadBytes: 10 * 1024 * 1024, // per attached image
  maxAttachments: 4, // per message
  retentionDays: 14, // uploads older than this are removed when the server starts (0 = never)
  maxServeBytes: 25 * 1024 * 1024, // largest produced image /media/file will serve
  urlTtlSeconds: 1800, // lifetime of a signed media URL
};

export class MediaError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// office/config.json "media": { maxUploadBytes, maxAttachments, retentionDays, maxServeBytes, urlTtlSeconds }
export const mediaConfig = (config = {}) => {
  const user = config && typeof config.media === 'object' && config.media ? config.media : {};
  const num = (k, min, max) => {
    const n = Number(user[k]);
    return Number.isFinite(n) && n >= min && n <= max ? Math.floor(n) : MEDIA_DEFAULTS[k];
  };
  return {
    maxUploadBytes: num('maxUploadBytes', 1024, 50 * 1024 * 1024),
    maxAttachments: num('maxAttachments', 1, 10),
    retentionDays: num('retentionDays', 0, 3650),
    maxServeBytes: num('maxServeBytes', 1024, 200 * 1024 * 1024),
    urlTtlSeconds: num('urlTtlSeconds', 60, 24 * 3600),
  };
};

// ---- sniffing ------------------------------------------------------------------------------------
// Magic bytes → { ext, mime } or null. Never trusts the name or the Content-Type.
export const sniffImage = (buf) => {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG' && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return { ext: 'png', mime: 'image/png' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return { ext: 'webp', mime: 'image/webp' };
  const g = buf.toString('latin1', 0, 6);
  if (g === 'GIF87a' || g === 'GIF89a') return { ext: 'gif', mime: 'image/gif' };
  return null;
};

// Width/height from the header (bounds-checked; null when unknown). No decoding.
export const imageSize = (buf, ext) => {
  try {
    if (ext === 'png' && buf.length >= 24 && buf.toString('latin1', 12, 16) === 'IHDR') return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (ext === 'gif' && buf.length >= 10) return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
    if (ext === 'webp' && buf.length >= 30) {
      const chunk = buf.toString('latin1', 12, 16);
      if (chunk === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
      if (chunk === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
      if (chunk === 'VP8L' && buf.length >= 25) {
        const b = buf.readUInt32LE(21);
        return { w: 1 + (b & 0x3fff), h: 1 + ((b >> 14) & 0x3fff) };
      }
    }
    if (ext === 'jpg' || ext === 'jpeg') {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) return null;
        const marker = buf[i + 1];
        if (marker === 0xff) {
          i += 1;
          continue;
        }
        const len = buf.readUInt16BE(i + 2);
        // SOF0..SOF15 except DHT(c4), JPG(c8), DAC(cc)
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
        if (len < 2) return null;
        i += 2 + len;
      }
    }
  } catch {
    /* truncated header */
  }
  return null;
};

// ---- uploads ---------------------------------------------------------------------------------------
export const UPLOAD_ID_RE = /^[a-f0-9]{24}$/;
export const uploadsDir = (root) => path.join(officePaths(root).dir, 'uploads');

const ensurePrivateDir = (dir) => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    /* not supported (Windows) */
  }
  return dir;
};

// Display-only name: the base name, control/odd characters removed, ≤ 80 chars. Returned to the uploader
// only — never stored, never logged.
export const displayName = (raw, ext) => {
  let s = '';
  try {
    s = decodeURIComponent(String(raw || ''));
  } catch {
    s = String(raw || '');
  }
  s = path.basename(s.replace(/\\/g, '/')).replace(/[^\p{L}\p{M}\p{N} ._()-]/gu, '').trim().slice(0, 80);
  return s || `image.${ext}`;
};

// Round 11: any file type. Images are still recognised by magic bytes (never by name / Content-Type); every
// other file is stored as <id>.<ext> with the extension taken from the uploader's file name (a–z0–9, ≤ 10 chars,
// else "bin"; an image extension on a non-image becomes "bin"). Files are only ever handed to the local CLI
// child by path, never executed or rendered.
export const FILE_MIME = {
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json',
  xml: 'application/xml', html: 'text/html', htm: 'text/html', yaml: 'application/yaml', yml: 'application/yaml', zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', doc: 'application/msword', xls: 'application/vnd.ms-excel',
  svg: 'image/svg+xml', mp3: 'audio/mpeg', mp4: 'video/mp4', wav: 'audio/wav',
};
export const mimeOf = (ext) => (IMAGE_TYPES[ext] ? IMAGE_TYPES[ext].mime : FILE_MIME[ext] || 'application/octet-stream');
export const fileExt = (name) => {
  let s = '';
  try {
    s = decodeURIComponent(String(name || ''));
  } catch {
    s = String(name || '');
  }
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(path.basename(s.replace(/\\/g, '/')));
  const ext = m ? m[1].toLowerCase() : 'bin';
  return IMAGE_TYPES[ext] ? 'bin' : ext;
};

// Validate + store one upload. Returns { id, kind: 'image'|'file', ext, mime, bytes, w?, h?, file }.
export const saveUpload = (root, buf, { maxBytes = MEDIA_DEFAULTS.maxUploadBytes, name = '' } = {}) => {
  if (!Buffer.isBuffer(buf) || !buf.length) throw new MediaError(400, 'empty', 'empty upload');
  if (buf.length > maxBytes) throw new MediaError(413, 'too_big', `file is larger than ${(maxBytes / 1048576).toFixed(0)} MB`);
  const type = sniffImage(buf);
  const ext = type ? type.ext : fileExt(name);
  const dir = ensurePrivateDir(uploadsDir(root));
  // v1.8.1 (release-gate flake): a random hex id can contain a digit run the PDPA redactor reads as a phone number
  // ("…050767967…"); the chat index skips any path the redactor would change, so that attachment fell out of the
  // chat history. Draw again until the id survives redaction unchanged (≈ 1 in 75 ids needs a second draw).
  let id = crypto.randomBytes(12).toString('hex');
  for (let i = 0; i < 20 && summarize(id, 64) !== id; i++) id = crypto.randomBytes(12).toString('hex');
  const file = path.join(dir, `${id}.${ext}`);
  fs.writeFileSync(file, buf, { mode: 0o600, flag: 'wx' });
  if (type) return { id, kind: 'image', ext, mime: type.mime, bytes: buf.length, ...(imageSize(buf, ext) || {}), file };
  return { id, kind: 'file', ext, mime: mimeOf(ext), bytes: buf.length, file };
};

// The stored file of an upload id, or null. Regular files only (a planted symlink is ignored).
export const findUpload = (root, id) => {
  if (typeof id !== 'string' || !UPLOAD_ID_RE.test(id)) return null;
  const dir = uploadsDir(root);
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.startsWith(`${id}.`) && /^[a-f0-9]{24}\.[a-z0-9]{1,10}$/.test(n));
  } catch {
    return null;
  }
  if (names.length !== 1) return null;
  const file = path.join(dir, names[0]);
  const ext = names[0].slice(25);
  let st;
  try {
    st = fs.lstatSync(file);
  } catch {
    return null;
  }
  if (!st.isFile()) return null;
  return { id, file, ext, kind: IMAGE_TYPES[ext] ? 'image' : 'file', mime: mimeOf(ext), bytes: st.size, mtimeMs: st.mtimeMs };
};

export const deleteUpload = (root, id) => {
  const u = findUpload(root, id);
  if (!u) return false;
  fs.rmSync(u.file, { force: true });
  return true;
};

// Remove uploads (and bridge attachment copies, generated-image copies) older than olderThanMs (0 = everything). Returns the count.
export const cleanUploads = (root, { olderThanMs = 0, now = Date.now() } = {}) => {
  let removed = 0;
  const sweep = (dir, depth = 0) => {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const file = path.join(dir, name);
      let st;
      try {
        st = fs.lstatSync(file);
      } catch {
        continue;
      }
      if (st.isDirectory() && depth === 0) {
        sweep(file, 1);
        try {
          if (!fs.readdirSync(file).length) fs.rmdirSync(file);
        } catch {
          /* not empty / gone */
        }
        continue;
      }
      if (!st.isFile() && !st.isSymbolicLink()) continue;
      if (olderThanMs > 0 && now - st.mtimeMs < olderThanMs) continue;
      fs.rmSync(file, { force: true });
      removed += 1;
    }
  };
  sweep(uploadsDir(root));
  sweep(bridgeAttachmentsDir(root));
  sweep(path.join(officePaths(root).dir, 'generated')); // v1.7.0: copies of Codex-generated images (lib/codex-images.mjs)
  return removed;
};

// "7d", "12h", "30m", "90s", "0" → ms (null when invalid).
export const parseDuration = (s) => {
  const m = String(s ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*([smhd]?)$/i);
  if (!m) return null;
  const unit = { '': 86400000, d: 86400000, h: 3600000, m: 60000, s: 1000 }[m[2].toLowerCase()];
  return Math.round(Number(m[1]) * unit);
};

// ---- bridge attachments ------------------------------------------------------------------------------
// Copies for bridge workers live next to the packets (already gitignored: context/agent-bridge-packets/).
export const bridgeAttachmentsDir = (root) => path.join(officePaths(root).packets, 'attachments');

// Validate an image file on disk (regular file, size, magic). Returns { file, ext, mime, bytes }.
export const validateImageFile = (file, { maxBytes = MEDIA_DEFAULTS.maxUploadBytes } = {}) => {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    throw new MediaError(400, 'missing', `image not found: ${path.basename(String(file))}`);
  }
  if (!st.isFile()) throw new MediaError(400, 'not_file', 'attachment is not a regular file');
  if (st.size > maxBytes) throw new MediaError(413, 'too_big', `image is larger than ${(maxBytes / 1048576).toFixed(0)} MB`);
  const head = readHead(file, 32);
  const type = sniffImage(head);
  if (!type) throw new MediaError(415, 'bad_type', 'only PNG, JPEG, WebP or GIF images can be attached');
  return { file: path.resolve(file), ext: type.ext, mime: type.mime, bytes: st.size };
};

// Copy validated attachments to context/agent-bridge-packets/attachments/<taskId>/<n>.<ext> (0600).
export const copyBridgeAttachments = (root, taskId, list) => {
  if (!list.length) return [];
  const dir = ensurePrivateDir(path.join(ensurePrivateDir(bridgeAttachmentsDir(root)), `${taskId}-${Date.now().toString(36)}`));
  return list.map((a, i) => {
    const dst = path.join(dir, `${i + 1}.${a.ext}`);
    fs.copyFileSync(a.file, dst);
    fs.chmodSync(dst, 0o600);
    return { path: dst, mime: a.mime, bytes: a.bytes };
  });
};

const readHead = (file, n) => {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(n);
    const got = fs.readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, got);
  } finally {
    fs.closeSync(fd);
  }
};

// ---- signed media URLs ----------------------------------------------------------------------------------
// sig = HMAC-SHA256(key, "<kind>\n<ref>\n<exp>") base64url, key derived from the per-run office token,
// so every URL dies when the server restarts. kind = "u" (upload id) | "f" (file path).
export const mediaKey = (token) => crypto.createHmac('sha256', String(token)).update('office-media-v1').digest();

const mac = (key, kind, ref, exp) => crypto.createHmac('sha256', key).update(`${kind}\n${ref}\n${exp}`).digest('base64url');

export const signMedia = (key, kind, ref, { ttlSeconds = MEDIA_DEFAULTS.urlTtlSeconds, now = Date.now() } = {}) => {
  const exp = Math.floor(now / 1000) + ttlSeconds;
  return { exp, sig: mac(key, kind, ref, exp) };
};

export const verifyMedia = (key, kind, ref, exp, sig, { now = Date.now() } = {}) => {
  const e = Number(exp);
  if (!Number.isInteger(e) || e < Math.floor(now / 1000)) return false;
  const want = Buffer.from(mac(key, kind, ref, e));
  const got = Buffer.from(String(sig || ''));
  return got.length === want.length && crypto.timingSafeEqual(got, want);
};

export const uploadUrl = (key, id, opts) => {
  const { exp, sig } = signMedia(key, 'u', id, opts);
  return `/media/upload/${id}?exp=${exp}&sig=${sig}`;
};
export const fileUrl = (key, rel, opts) => {
  const { exp, sig } = signMedia(key, 'f', rel, opts);
  return `/media/file?path=${encodeURIComponent(rel)}&exp=${exp}&sig=${sig}`;
};

// ---- workspace paths ------------------------------------------------------------------------------------
// Media paths in the API are relative to the workspace folder (the folder holding <name>.code-workspace,
// i.e. the parent of agents-workflow/) — the same base the console uses for a chat's cwd.
export const mediaBase = (root) => path.dirname(root);

const realOr = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

// abs path → API path (posix separators), or null when outside the allowed folders.
export const toMediaRel = (root, abs, allowed) => {
  const real = realOr(abs);
  if (!real || !allowed.some((d) => isInside(real, d))) return null;
  const base = realOr(mediaBase(root)) || mediaBase(root);
  return path.relative(base, real).split(path.sep).join('/');
};

// Resolve an API path to a servable image, or throw MediaError(404/403/413/415). realpath → the target
// must be inside one of the allowed folders (symlinks pointing outside are refused), regular file,
// image extension, ≤ maxBytes, magic bytes of an image.
export const resolveMediaFile = (root, rel, allowed, { maxBytes = MEDIA_DEFAULTS.maxServeBytes } = {}) => {
  if (typeof rel !== 'string' || !rel || rel.length > 1024 || rel.includes('\0')) throw new MediaError(400, 'bad_path', 'bad path');
  if (path.isAbsolute(rel) || /^[a-zA-Z]:/.test(rel)) throw new MediaError(400, 'bad_path', 'path must be relative to the workspace');
  if (!IMAGE_EXT_RE.test(rel)) throw new MediaError(415, 'bad_type', 'only image files are served');
  const real = realOr(path.resolve(mediaBase(root), rel));
  if (!real) throw new MediaError(404, 'missing', 'not found');
  if (!allowed.some((d) => isInside(real, d))) throw new MediaError(403, 'outside', 'outside the workspace folders');
  if (!IMAGE_EXT_RE.test(real)) throw new MediaError(415, 'bad_type', 'only image files are served');
  const st = fs.statSync(real);
  if (!st.isFile()) throw new MediaError(404, 'missing', 'not found');
  if (st.size > maxBytes) throw new MediaError(413, 'too_big', 'image is too large to preview');
  const type = sniffImage(readHead(real, 32));
  if (!type) throw new MediaError(415, 'bad_type', 'not an image');
  return { file: real, ...type, bytes: st.size, mtimeMs: st.mtimeMs };
};

// ---- produced-media detection ---------------------------------------------------------------------------
// Image paths mentioned in free text (assistant message, bridge reply): absolute, ./relative or
// dir/relative paths ending in an image extension, with or without `backticks` / quotes / markdown links.
const PATH_IN_TEXT = /(?:^|[\s`'"(<\[])((?:[A-Za-z]:[\\/]|\/|\.{1,2}\/|~\/)?[\p{L}\p{M}\p{N}_.\-\\/]*?[\p{L}\p{M}\p{N}_.\-]+\.(?:png|jpe?g|webp|gif))(?=$|[\s`'")>\],:;!?])/giu;

export const imagePathsInText = (text, max = 8) => {
  const out = [];
  const s = String(text || '').slice(0, 200000);
  for (const m of s.matchAll(PATH_IN_TEXT)) {
    const p = m[1].trim();
    if (!p || /^https?:/i.test(p) || out.includes(p)) continue;
    out.push(p);
    if (out.length >= max) break;
  }
  return out;
};

// Candidate paths (absolute or relative to one of `bases`) → existing images inside `allowed`.
// Returns [{ abs, rel, bytes, ext }] deduplicated by realpath.
export const resolveProduced = (root, candidates, bases, allowed, { maxBytes = MEDIA_DEFAULTS.maxServeBytes } = {}) => {
  const seen = new Set();
  const out = [];
  for (const c of candidates) {
    if (typeof c !== 'string' || !IMAGE_EXT_RE.test(c)) continue;
    const tries = path.isAbsolute(c) ? [c] : bases.map((b) => path.resolve(b, c.replace(/^~\//, '')));
    for (const t of tries) {
      const rel = toMediaRel(root, t, allowed);
      if (!rel) continue;
      try {
        const m = resolveMediaFile(root, rel, allowed, { maxBytes });
        if (seen.has(m.file)) break;
        seen.add(m.file);
        out.push({ abs: m.file, rel, bytes: m.bytes, ext: m.ext });
      } catch {
        /* not an image we can show */
      }
      break;
    }
  }
  return out;
};

// Allowed media roots: realpaths of the workspace folders (workflow root + .code-workspace folders).
export const allowedRoots = (folders) => folders.map((f) => realOr(f.path) || f.path);

// ---- downloads (round 11) -------------------------------------------------------------------------------
// Files an agent created / edited (any type) inside the allowed READ roots (workspace + extra folders), served
// as attachments: GET /download/file?ref=<base64url abs path>&exp&sig (kind "d") and GET /download/upload/<id>
// (kind "u", same signature as /media/upload). Size-capped (media.maxServeBytes), realpath'd on every request.
const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64url');
export const unb64 = (s) => {
  try {
    return Buffer.from(String(s || ''), 'base64url').toString('utf8');
  } catch {
    return '';
  }
};
export const downloadUrl = (key, abs, opts) => {
  const ref = b64(abs);
  const { exp, sig } = signMedia(key, 'd', ref, opts);
  return `/download/file?ref=${ref}&exp=${exp}&sig=${sig}`;
};
export const uploadDownloadUrl = (key, id, opts) => {
  const { exp, sig } = signMedia(key, 'u', id, opts);
  return `/download/upload/${id}?exp=${exp}&sig=${sig}`;
};

// abs path → { file (realpath), bytes, name, ext, mime }, or MediaError (400/403/404/413).
export const resolveDownload = (abs, roots, { maxBytes = MEDIA_DEFAULTS.maxServeBytes } = {}) => {
  if (typeof abs !== 'string' || !abs || abs.length > 4096 || abs.includes('\0') || !path.isAbsolute(abs)) throw new MediaError(400, 'bad_path', 'bad path');
  const real = realOr(abs);
  if (!real) throw new MediaError(404, 'not_found', 'not found');
  if (!roots.some((d) => isInside(real, d))) throw new MediaError(403, 'outside', 'outside the allowed folders');
  const st = fs.statSync(real);
  if (!st.isFile()) throw new MediaError(404, 'not_found', 'not found');
  if (st.size > maxBytes) throw new MediaError(413, 'too_big', 'file is too large to download from the console');
  const ext = (path.extname(real).slice(1) || '').toLowerCase();
  return { file: real, bytes: st.size, name: path.basename(real), ext, mime: mimeOf(ext) };
};

// Read a whole file through an fd opened without following symlinks; re-checks size. null on any change.
export const readNoFollow = (file, maxBytes) => {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) return null;
    const data = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = fs.readSync(fd, data, off, st.size - off, off);
      if (!n) break;
      off += n;
    }
    return data.subarray(0, off);
  } finally {
    fs.closeSync(fd);
  }
};

// Content-Disposition: attachment with an ASCII fallback + RFC 5987 UTF-8 name.
export const attachmentDisposition = (name) => {
  const clean = String(name || 'download').replace(/[\r\n"\\/]/g, '_').slice(0, 200) || 'download';
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
};

// "Save to…": copy src into folder (never overwrites: "name (1).ext", "name (2).ext", …). Returns the new path.
export const copyInto = (src, folder) => {
  const base = path.basename(src);
  const ext = path.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  for (let i = 0; i < 1000; i++) {
    const dst = path.join(folder, i ? `${stem} (${i})${ext}` : base);
    try {
      fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
      return dst;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
  throw new MediaError(409, 'exists', 'too many files with this name in the folder');
};

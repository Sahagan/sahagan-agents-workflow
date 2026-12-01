// Bring-your-own font for the Virtual Office.
// The package NEVER ships a font: `aw office --font <file>` copies the user's own font into
// <workspace>/.office/fonts/custom.<ext> (gitignored with .office/) and records it in office/config.json.
// Commercial fonts often forbid redistribution — that is why it lives only in the local .office/ folder.
// Node >= 18, zero deps.
import fs from 'node:fs';
import path from 'node:path';
import { officePaths, readJson, writeJson, ensureDir } from './paths.mjs';

export const FONT_MAX_BYTES = 20 * 1024 * 1024;
export const FONT_FAMILY_ALIAS = 'OfficeCustom'; // the CSS family the UI uses (never the raw name → no CSS injection)

// ext → { format (CSS @font-face format()), mime, magics (first 4 bytes) }
const TRUETYPE = ['00010000', '74727565']; // 0x00010000 | 'true'
const OPENTYPE_CFF = ['4f54544f']; // 'OTTO'
export const FONT_TYPES = {
  ttf: { mime: 'font/ttf', magics: [...TRUETYPE, ...OPENTYPE_CFF] },
  otf: { mime: 'font/otf', magics: [...OPENTYPE_CFF, ...TRUETYPE] },
  woff: { mime: 'font/woff', magics: ['774f4646'] }, // 'wOFF'
  woff2: { mime: 'font/woff2', magics: ['774f4632'] }, // 'wOF2'
};
const formatFor = (ext, magic) => {
  if (ext === 'woff') return 'woff';
  if (ext === 'woff2') return 'woff2';
  return OPENTYPE_CFF.includes(magic) ? 'opentype' : 'truetype';
};

export class FontError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // bad_ext | missing | not_file | too_big | too_small | bad_magic
  }
}

// Read the family name from an SFNT (ttf/otf) name table: nameID 16 (typographic family) then 1.
// Best effort, fully bounds-checked; null when not found. woff/woff2 tables are compressed → null.
export const readFamilyName = (buf) => {
  try {
    if (buf.length < 12) return null;
    const numTables = buf.readUInt16BE(4);
    let nameOff = -1;
    let nameLen = 0;
    for (let i = 0; i < numTables; i++) {
      const rec = 12 + i * 16;
      if (rec + 16 > buf.length) return null;
      if (buf.toString('latin1', rec, rec + 4) === 'name') {
        nameOff = buf.readUInt32BE(rec + 8);
        nameLen = buf.readUInt32BE(rec + 12);
        break;
      }
    }
    if (nameOff < 0 || nameOff + 6 > buf.length || nameOff + nameLen > buf.length) return null;
    const count = buf.readUInt16BE(nameOff + 2);
    const strBase = nameOff + buf.readUInt16BE(nameOff + 4);
    const found = {};
    for (let i = 0; i < count; i++) {
      const r = nameOff + 6 + i * 12;
      if (r + 12 > buf.length) break;
      const platform = buf.readUInt16BE(r);
      const nameId = buf.readUInt16BE(r + 6);
      const len = buf.readUInt16BE(r + 8);
      const start = strBase + buf.readUInt16BE(r + 10);
      if ((nameId !== 1 && nameId !== 16) || start + len > buf.length || found[nameId]) continue;
      let s;
      if (platform === 0 || platform === 3) {
        const be = buf.subarray(start, start + (len & ~1));
        const le = Buffer.alloc(be.length);
        for (let j = 0; j < be.length; j += 2) {
          le[j] = be[j + 1];
          le[j + 1] = be[j];
        }
        s = le.toString('utf16le');
      } else if (platform === 1) s = buf.toString('latin1', start, start + len);
      else continue;
      const clean = sanitizeFamily(s);
      if (clean) found[nameId] = clean;
    }
    return found[16] || found[1] || null;
  } catch {
    return null;
  }
};

// Display-only name: letters, digits, space, - _ . — max 64 chars.
export const sanitizeFamily = (s) => {
  const out = String(s || '').replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 64);
  return out || null;
};

// Validate a font file on disk: extension, regular file, size, magic bytes. Returns { ext, format, mime, size, family }.
export const validateFontFile = (file) => {
  const ext = path.extname(String(file || '')).slice(1).toLowerCase();
  const type = FONT_TYPES[ext];
  if (!type) throw new FontError('bad_ext', `unsupported font type ".${ext}" — use .ttf, .otf, .woff or .woff2`);
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    throw new FontError('missing', `font file not found: ${file}`);
  }
  if (!st.isFile()) throw new FontError('not_file', `not a regular file: ${file}`);
  if (st.size > FONT_MAX_BYTES) throw new FontError('too_big', `font is over the ${FONT_MAX_BYTES / 1048576} MB limit (${(st.size / 1048576).toFixed(2)} MB)`);
  if (st.size < 12) throw new FontError('too_small', 'font file is too small to be a font');
  const buf = fs.readFileSync(file);
  const magic = buf.subarray(0, 4).toString('hex');
  if (!type.magics.includes(magic)) throw new FontError('bad_magic', `the file does not look like a .${ext} font (bad header)`);
  const format = formatFor(ext, magic);
  const family = ext === 'ttf' || ext === 'otf' ? readFamilyName(buf) : null;
  return { ext, format, mime: type.mime, size: st.size, family: family || FONT_FAMILY_ALIAS, buf };
};

const fontsDir = (root) => path.join(officePaths(root).dir, 'fonts');
const readConfig = (root) => readJson(officePaths(root).config, null) || {};

// Copy + record. Removes any previous custom.* so only one font is ever served.
export const installFont = (root, src) => {
  const v = validateFontFile(src);
  const dir = ensureDir(fontsDir(root));
  for (const f of fs.readdirSync(dir)) if (/^custom\./.test(f)) fs.rmSync(path.join(dir, f), { force: true });
  const file = `custom.${v.ext}`;
  const tmp = path.join(dir, `.${file}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, v.buf);
  fs.renameSync(tmp, path.join(dir, file));
  const cfg = readConfig(root);
  cfg.font = { file, family: v.family };
  writeJson(officePaths(root).config, cfg);
  return { file, family: v.family, format: v.format, size: v.size };
};

export const removeFont = (root) => {
  const dir = fontsDir(root);
  let removed = false;
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      if (/^custom\./.test(f)) {
        fs.rmSync(path.join(dir, f), { force: true });
        removed = true;
      }
    }
  }
  const cfg = readConfig(root);
  if (cfg.font !== undefined) {
    delete cfg.font;
    writeJson(officePaths(root).config, cfg);
    removed = true;
  }
  return removed;
};

// The configured font, if its file is present and sane. null otherwise (UI falls back to system fonts).
// Returns { file, ext, mime, format, name, path } — `file` is always exactly custom.<known ext>.
export const configuredFont = (root, config) => {
  const f = config && config.font;
  if (!f || typeof f !== 'object') return null;
  const m = /^custom\.(ttf|otf|woff2?)$/.exec(String(f.file || ''));
  if (!m) return null;
  const ext = m[1];
  const full = path.join(fontsDir(root), f.file);
  let st;
  try {
    st = fs.lstatSync(full);
  } catch {
    return null;
  }
  if (!st.isFile() || st.size > FONT_MAX_BYTES || st.size < 12) return null; // no symlinks, no oversize
  let magic = '';
  try {
    const fd = fs.openSync(full, 'r');
    const head = Buffer.alloc(4);
    fs.readSync(fd, head, 0, 4, 0);
    fs.closeSync(fd);
    magic = head.toString('hex');
  } catch {
    return null;
  }
  if (!FONT_TYPES[ext].magics.includes(magic)) return null;
  return { file: f.file, ext, mime: FONT_TYPES[ext].mime, format: formatFor(ext, magic), name: sanitizeFamily(f.family) || FONT_FAMILY_ALIAS, path: full, size: st.size, mtimeMs: st.mtimeMs };
};

// What /api/state exposes as ui.font.
export const fontState = (font) => (font ? { family: FONT_FAMILY_ALIAS, name: font.name, url: `/fonts/${font.file}`, format: font.format } : null);

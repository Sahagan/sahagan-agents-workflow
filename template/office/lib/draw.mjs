// Round 12 — "ให้ Codex วาดใหม่" / `aw office --draw <id>`: a custom sprite sheet for a persona.
//
// Since round 12 office/ is a protected path: a spawned worker (timsum@codex) can no longer write
// office/web/assets/sprites/custom/<id>.png. So the worker draws into .office/sprites/<id>.png (writable, gitignored)
// and the CALLER — the user's own `aw office --draw` in a terminal, or the office server after the user pressed the
// button — checks it (real PNG by magic bytes, 32-px grid, ≤ 2048 px, ≤ 2 MB) and installs it (temp + rename).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { officePaths } from './paths.mjs';
import { sniffImage, imageSize } from './media.mjs';

export const SPRITE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const MAX_SPRITE_BYTES = 2 * 1024 * 1024;
export const MANIFEST_REL = 'office/web/assets/sprites/manifest.json';
export const stagedSpriteRel = (id) => `.office/sprites/${id}.png`;
export const customSpriteRel = (id) => `office/web/assets/sprites/custom/${id}.png`;

export class DrawError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const drawTask = (id) => ({
  toRole: 'timsum',
  task: `Draw a transparent pixel-art cat sprite sheet for persona "${id}" at ${stagedSpriteRel(id)}. Create the parent directory if needed. Use 32×32 px frames and follow the characters.angpao.anims row indices and frame counts from ${MANIFEST_REL}, with each animation starting in column zero. Write ONLY that file (office/ is protected — the office installs it after checking).`,
  own: [stagedSpriteRel(id)],
  accept: [
    'Produce one PNG with alpha. Use the maximum frame count for the sheet width and the highest row index plus one for its height.',
    'Keep unused cells transparent. Verify the PNG dimensions and animation row layout against the manifest.',
  ],
});

// The staged PNG → office/web/assets/sprites/custom/<id>.png. Returns the installed relpath.
export const installSprite = (root, id) => {
  if (!SPRITE_ID_RE.test(id)) throw new DrawError('bad_id', 'invalid persona id');
  const real = fs.realpathSync(root);
  const staged = path.join(officePaths(real).dir, 'sprites', `${id}.png`);
  const st = fs.lstatSync(staged, { throwIfNoEntry: false });
  if (!st || !st.isFile()) throw new DrawError('missing', `${stagedSpriteRel(id)} was not created`);
  if (st.size > MAX_SPRITE_BYTES) throw new DrawError('too_big', 'sprite sheet is larger than 2 MB');
  const fd = fs.openSync(staged, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let buf;
  try {
    buf = fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (sniffImage(buf)?.ext !== 'png') throw new DrawError('not_png', 'the sprite sheet is not a PNG');
  const size = imageSize(buf, 'png');
  if (!size || !size.w || !size.h || size.w % 32 || size.h % 32 || size.w > 2048 || size.h > 2048) throw new DrawError('bad_size', `sprite sheet must be a 32-px grid ≤ 2048 px (got ${size ? `${size.w}×${size.h}` : 'unknown'})`);
  // every folder on the way must be a plain folder inside the workspace
  let dir = real;
  for (const part of path.posix.dirname(customSpriteRel(id)).split('/')) {
    dir = path.join(dir, part);
    const s = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!s) fs.mkdirSync(dir);
    else if (s.isSymbolicLink() || !s.isDirectory()) throw new DrawError('unsafe_path', `${path.relative(real, dir)} is not a plain folder`);
  }
  const target = path.join(dir, `${id}.png`);
  const t = fs.lstatSync(target, { throwIfNoEntry: false });
  if (t && !t.isFile()) throw new DrawError('unsafe_path', `${customSpriteRel(id)} is not a regular file`);
  const tmp = path.join(dir, `.${id}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, buf, { flag: 'wx', mode: 0o644 });
  fs.renameSync(tmp, target);
  fs.rmSync(staged, { force: true });
  return customSpriteRel(id);
};

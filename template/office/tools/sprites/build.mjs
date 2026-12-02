// The procedural fx sheet (speech bubble, thinking dots, alert, z's, envelope, …) → web/assets/sprites/fx.png and the
// manifest's "fx" entry. Dev tool only (excluded from the npm package).
//
// r20: the cats and the furniture are no longer drawn here — they are the approved Codex packs, built by
// cats/build_cats.py and world/build_sheets.py and imported by import_packs.py (which owns "characters", "pool",
// "world" and "interactions" in the manifest). This script only rewrites "fx" and keeps everything else.
import { readFileSync, writeFileSync } from 'node:fs';
import { Bitmap } from './pixels.mjs';
import { fxAnimations, drawEffect } from './effects.mjs';

const spriteDir = new URL('../../web/assets/sprites/', import.meta.url);
const fxFrame = { w: 16, h: 16 };

const width = Math.max(...fxAnimations.map(([, frames]) => frames));
const sheet = new Bitmap(width * fxFrame.w, fxAnimations.length * fxFrame.h);
const anims = {};
fxAnimations.forEach(([id, frames, fps, loop], row) => {
  anims[id] = { row, frames, fps, loop };
  for (let col = 0; col < frames; col++) sheet.paste(drawEffect(id, col), fxFrame.w * col, fxFrame.h * row);
});
anims.speech_bubble.nineSlice = { left: 7, top: 3, right: 3, bottom: 5 };
writeFileSync(new URL('fx.png', spriteDir), sheet.png());

const manifestUrl = new URL('manifest.json', spriteDir);
const manifest = JSON.parse(readFileSync(manifestUrl, 'utf8'));
manifest.fx = { sheet: 'sprites/fx.png', frame: fxFrame, anims };
writeFileSync(manifestUrl, JSON.stringify(manifest, null, 2) + '\n');
console.log(`fx: ${Object.keys(anims).length} anims → sprites/fx.png`);

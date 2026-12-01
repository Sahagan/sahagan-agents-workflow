import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Bitmap } from './pixels.mjs';
import { cats, poolCats, catAnimations, drawCat } from './cats.mjs';
import { fxAnimations, drawEffect } from './effects.mjs';
import { drawTiles, tileItems } from './tiles.mjs';
import { makePreview } from './preview.mjs';

const assets = new URL('../../web/assets/', import.meta.url);
const spriteDir = new URL('sprites/', assets);
const poolDir = new URL('pool/', spriteDir);
const tileDir = new URL('tiles/', assets);
mkdirSync(poolDir, { recursive: true });

function makeSheet(frame, animations, draw) {
  const width = Math.max(...animations.map(([, frames]) => frames));
  const sheet = new Bitmap(width * frame.w, animations.length * frame.h);
  const samples = [];
  const anims = {};
  animations.forEach(([id, frames, fps, loop], row) => {
    anims[id] = { row, frames, fps, loop };
    const images = Array.from({ length: frames }, (_, col) => {
      const sample = draw(id, col);
      sheet.paste(sample, frame.w * col, frame.h * row);
      return sample;
    });
    samples.push([id, images]);
  });
  return { sheet, anims, samples };
}

const frame = { w: 32, h: 32 };
const fxFrame = { w: 16, h: 16 };
const characterSamples = [];
function buildCats(roster, dir, sheetPath) {
  const entries = {};
  for (const id of Object.keys(roster)) {
    const { sheet, anims, samples } = makeSheet(frame, catAnimations, (action, col) => drawCat(id, action, col));
    entries[id] = { sheet: `${sheetPath}${id}.png`, anims };
    characterSamples.push([id, samples]);
    writeFileSync(new URL(`${id}.png`, dir), sheet.png());
  }
  return entries;
}
const characters = buildCats(cats, spriteDir, 'sprites/');
const pool = buildCats(poolCats, poolDir, 'sprites/pool/');

const fx = makeSheet(fxFrame, fxAnimations, drawEffect);
fx.anims.speech_bubble.nineSlice = { left: 7, top: 3, right: 3, bottom: 5 };
writeFileSync(new URL('fx.png', spriteDir), fx.sheet.png());

const tiles = drawTiles();
const tileFile = new URL('office.png', tileDir);
const tilePng = tiles.png();
if (!existsSync(tileFile) || !readFileSync(tileFile).equals(tilePng)) {
  mkdirSync(tileDir, { recursive: true });
  writeFileSync(tileFile, tilePng);
}
const manifest = {
  frame,
  scale: 3,
  characters,
  fx: { sheet: 'sprites/fx.png', frame: fxFrame, anims: fx.anims },
  tiles: { sheet: 'tiles/office.png', tile: { w: 16, h: 16 }, items: tileItems },
  pool,
};
writeFileSync(new URL('manifest.json', spriteDir), JSON.stringify(manifest, null, 2) + '\n');

const preview = makePreview(characterSamples, fx.samples, tiles, tileItems);
writeFileSync(new URL('./preview.png', import.meta.url), preview.png());

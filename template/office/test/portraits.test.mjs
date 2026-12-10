// v1.10.2: the roster lists show each cat's "cool pose" portrait; the in-office animations are unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = fileURLToPath(new URL('../web', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(WEB, rel), 'utf8');

test('extras.json has a portrait strip for every built-in and pool cat, and the files exist with the declared size', () => {
  const x = JSON.parse(read('assets/sprites/extras/extras.json'));
  const m = JSON.parse(read('assets/sprites/manifest.json'));
  const ids = [...Object.keys(m.characters), ...Object.keys(m.pool)];
  for (const id of ids) {
    const a = (x.characters && x.characters[id] && x.characters[id].portrait) || (x.pool && x.pool[id] && x.pool[id].portrait);
    assert.ok(a, `${id} has a portrait`);
    const file = path.join(WEB, 'assets', a.sheet);
    assert.ok(fs.existsSync(file), `${a.sheet} exists`);
    const png = fs.readFileSync(file);
    const w = png.readUInt32BE(16);
    const h = png.readUInt32BE(20);
    assert.ok(w >= a.frames * (a.w || 32) && h >= (a.row + 1) * (a.h || 32), `${id}: ${w}x${h} holds ${a.frames} frames on row ${a.row}`);
  }
});

test('the All-cats monitor and the drawer header draw the portrait; office animations still use the sheet rows', () => {
  assert.match(read('monitor.js'), /drawAvatar\(av, r\.role, \{ anim: [^}]*'portrait' \}/);
  assert.match(read('drawer.js'), /drawAvatar\(\$\('drAvatar'\), a\.role, \{[^}]*anim: 'portrait' \}/);
  const sprites = read('sprites.js');
  assert.match(sprites, /assets\/sprites\/extras\/extras\.json/);
  assert.match(sprites, /SH\.portraitFor = function/);
  assert.match(sprites, /if \(anim === 'portrait'\)[\s\S]{0,900}anim = 'idle';/, 'no portrait yet → falls back to the idle frame');
  assert.doesNotMatch(read('office.js'), /portrait/, 'in-office animation untouched');
});

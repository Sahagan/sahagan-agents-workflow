// r20 art integration: the approved packs in web/assets (cats + the furniture atlas), the manifest contract the
// renderer (web/worldart.js) relies on, the cat-over-furniture draw order, reduced motion, and the r19 carry-over UI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { OFFICE_DIR } from './helpers.mjs';
import { LAYOUTS } from '../lib/world.mjs';

const WEB = path.join(OFFICE_DIR, 'web');
const ASSETS = path.join(WEB, 'assets');
const SIZES = ['s', 'm', 'l'];
const manifest = JSON.parse(fs.readFileSync(path.join(ASSETS, 'sprites', 'manifest.json'), 'utf8'));
const pngSize = (file) => {
  const b = fs.readFileSync(file);
  assert.equal(b.toString('latin1', 1, 4), 'PNG', `${file} is a PNG`);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
};
const NEW_ROWS = ['sleep_bed', 'doze_desk', 'paint', 'read', 'lab', 'drink', 'perch', 'bench_sit', 'stretch', 'deliver'];
const SHEET_ROWS = [
  'idle', 'type', 'think', 'eureka', 'talk', 'walk_down', 'walk_up', 'walk_side', 'carry_report_side',
  'raise_paw', 'sleep', 'celebrate', 'exhausted', 'error', 'sit_sofa', ...NEW_ROWS,
  'walk_left', 'carry_report_down', 'carry_report_up', 'carry_report_left',
];
const EIGHT_FRAME_ROWS = [
  'type', 'bench_sit', 'sleep_bed', 'read', 'paint', 'lab', 'walk_down', 'walk_up', 'walk_side', 'walk_left',
  'carry_report_side', 'carry_report_down', 'carry_report_up', 'carry_report_left',
];

test('cats: all 29 rows retain their assigned slots, including the new paper-report and left-facing rows', () => {
  const groups = { ...manifest.characters, ...manifest.pool };
  assert.deepEqual(Object.keys(manifest.characters).sort(), ['angpao', 'bonus', 'phayu', 'taifoon', 'timsum']);
  assert.equal(Object.keys(manifest.pool).length, 6);
  assert.deepEqual(manifest.frame, { w: 32, h: 32 });
  for (const [id, c] of Object.entries(groups)) {
    const { w, h } = pngSize(path.join(ASSETS, c.sheet));
    assert.deepEqual([w, h], [8 * manifest.frame.w, SHEET_ROWS.length * manifest.frame.h], id);
    assert.deepEqual(Object.keys(c.anims).sort(), [...SHEET_ROWS, 'carry_side'].sort(), id);
    for (const [index, row] of SHEET_ROWS.entries()) assert.equal(c.anims[row].row, index, `${id}.${row}: assigned slot`);
    for (const r of NEW_ROWS) assert.ok(c.anims[r], `${id}: row ${r}`);
    for (const r of EIGHT_FRAME_ROWS) assert.equal(c.anims[r].frames, 8, `${id}.${r}: eight frames`);
    assert.deepEqual(c.anims.carry_side, c.anims.carry_report_side, `${id}: compatibility alias draws the paper report`);
    for (const [name, a] of Object.entries(c.anims)) {
      assert.ok((a.row + 1) * manifest.frame.h <= h, `${id}.${name}: row inside the sheet`);
      assert.ok(a.frames * manifest.frame.w <= w, `${id}.${name}: frames inside the sheet`);
    }
  }
  assert.deepEqual(manifest.anchor, { x: 16, y: 30 });
  assert.ok(!manifest.tiles, 'the r6 procedural tile sheet is gone');
  assert.ok(!fs.existsSync(path.join(ASSETS, 'tiles')), 'no dead tile asset');
});

test('world atlas: every sprite the layouts and the renderer use is in the atlas, inside the PNG, anchors match', () => {
  const W = manifest.world;
  const { w, h } = pngSize(path.join(ASSETS, W.sheet));
  assert.deepEqual([w, h], [W.w, W.h]);
  for (const [name, s] of Object.entries(W.sprites)) {
    const n = s.frames || 1;
    assert.ok(s.x >= 0 && s.y >= 0 && s.x + s.w * n <= w && s.y + s.h <= h, `${name}: rect inside the atlas`);
  }
  const art = fs.readFileSync(path.join(WEB, 'worldart.js'), 'utf8');
  const named = new Set([...art.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).filter((x) => W.sprites[x]));
  for (const x of ['night_grass', 'garden_path', 'interior_wall_top', 'interior_wall_side', 'partition_horizontal', 'partition_vertical', 'partition_door', 'lounge_brick_wall', 'window_light_spill', 'street_lamp_glow', 'fireflies']) assert.ok(named.has(x), `worldart draws ${x}`);
  for (const s of SIZES) {
    const L = LAYOUTS[s];
    for (const f of L.furniture) {
      const sp = W.sprites[f.sprite];
      assert.ok(sp, `${s}: ${f.sprite} in the atlas`);
      assert.deepEqual([f.w, f.h, f.ax, f.ay], [sp.w, sp.h, sp.ax, sp.ay], `${s} ${f.id}: size + anchor from sheets.json`);
    }
    for (const r of Object.values(L.rooms)) if (r.floor) assert.ok(W.sprites[r.floor], `${s}: floor ${r.floor}`);
    const tree = L.furniture.find((f) => f.id === 'tree');
    assert.equal(W.sprites[tree.sprite].frames, 6, 'the courtyard tree sways in 6 frames');
    assert.ok(L.lights.some((l) => l.kind === 'street_lamp') && L.lights.some((l) => l.kind === 'window_spill') && L.fireflies.length >= 6, `${s}: exterior lights + fireflies`);
  }
  assert.deepEqual(Object.keys(manifest.interactions).sort(), [...NEW_ROWS].sort());
});

const loadWorld = () => {
  const ctx = { window: {}, console, document: { createElement: () => ({ getContext: () => ({}) }) } };
  ctx.window.window = ctx.window;
  vm.createContext(ctx);
  for (const f of ['worldkit.js', 'layouts/s.js', 'layouts/m.js', 'layouts/l.js', 'world2.js', 'worldart.js']) vm.runInContext(fs.readFileSync(path.join(WEB, f), 'utf8').replace('(function () {', '(function () { const window = globalThis.window;'), ctx, { filename: f });
  return ctx.window.Office;
};

test('draw order: a cat is drawn OVER its furniture for the approved interactions; an awake boss stays behind his desk', () => {
  const O = loadWorld();
  for (const s of SIZES) {
    const W = O.World2.get(s);
    const z = new Map(W.FURNITURE.map((f) => [f.id, f.y]));
    for (const sl of LAYOUTS[s].slots) {
      const spot = W.slotSpot(sl.id);
      if (['lab', 'paint', 'read', 'sleep_bed', 'bench_sit', 'perch'].includes(sl.activity)) assert.ok(W.catZ(spot, sl.activity, sl.y) > z.get(sl.furniture), `${s} ${sl.id}: cat over ${sl.furniture}`);
      if (sl.activity === 'boss_desk') {
        assert.ok(W.catZ(spot, 'doze_desk', sl.y) > z.get(sl.furniture), `${s} ${sl.id}: dozing over the desk`);
        for (const awake of ['idle', 'talk', 'type']) assert.ok(W.catZ(spot, awake, sl.y) < z.get(sl.furniture), `${s} ${sl.id}: ${awake} behind the desk`);
      }
      if (sl.fg) assert.ok(W.catZ(spot, sl.activity, sl.y) < z.get(`${sl.furniture}#fg`), `${s} ${sl.id}: the foreground crop stays in front`);
      if (sl.secondary && sl.activity === 'lab') assert.ok(z.get(sl.secondary) > W.catZ(spot, 'lab', sl.y), `${s} ${sl.id}: microscope in front of the tester`);
    }
    // walking cats sort by their feet
    assert.equal(W.catZ(null, 'walk_side', 123), 123);
  }
});

test('reduced motion: the tree, lamps and work furniture hold their first frame; work screens animate only when busy', () => {
  const O = loadWorld();
  const tree = LAYOUTS.l.furniture.find((f) => f.id === 'tree');
  const desk = LAYOUTS.l.furniture.find((f) => /^dual_desk/.test(f.sprite));
  const sTree = manifest.world.sprites[tree.sprite];
  const sDesk = manifest.world.sprites[desk.sprite];
  const A = O.WorldArt;
  const frames = new Set();
  for (let t = 0; t < 2000; t += 100) frames.add(A.frameFor(tree, sTree, { now: t, reduced: false }) % 6);
  assert.ok(frames.size >= 5, 'the tree sways through its frames');
  for (let t = 0; t < 2000; t += 100) assert.equal(A.frameFor(tree, sTree, { now: t, reduced: true }), 0);
  assert.equal(A.frameFor(desk, sDesk, { now: 900, reduced: false, busy: new Set() }), 0, 'an empty desk is still');
  const busy = new Set();
  for (let t = 0; t < 2000; t += 100) busy.add(A.frameFor(desk, sDesk, { now: t, reduced: false, busy: new Set([desk.id]) }) % 3);
  assert.ok(busy.size > 1, 'a coder brings the screens to life');
  const art = fs.readFileSync(path.join(WEB, 'worldart.js'), 'utf8');
  assert.match(art, /env\.reduced \? 0 : 10 \* Math\.sin/, 'fireflies hold still for reduced motion');
});

test('r19 carry-over: dozing tooltip, external sessions read-only in the console drawer, no console-chat stat in the viewer, labels on walls', () => {
  const i18n = fs.readFileSync(path.join(WEB, 'i18n.js'), 'utf8');
  assert.match(i18n, /'scene\.pose\.doze': 'งีบอยู่'/);
  assert.match(i18n, /'scene\.pose\.doze': 'dozing'/);
  const office = fs.readFileSync(path.join(WEB, 'office.js'), 'utf8');
  assert.match(office, /if \(c\.pose === 'sleep-desk'\) return O\.t\('scene\.pose\.sleepDesk'\);/, 'only a paused session is "asleep (paused)"');
  const drawer = fs.readFileSync(path.join(WEB, 'drawer.js'), 'utf8');
  assert.match(drawer, /for \(const id of \['drSesTalk', 'drSesEnd', 'drSesRename'\]\) \$\(id\)\.hidden = external;/);
  const O = loadWorld();
  for (const s of SIZES) {
    const W = O.World2.get(s);
    const L = LAYOUTS[s];
    for (const [k, , y] of W.LABELS) {
      if (k === 'courtyard' || k === 'entrance') continue;
      const T = L.tile;
      const row = Math.floor(y / T);
      assert.ok(L.walls.some((w) => row >= w.rect[1] && row < w.rect[1] + w.rect[3]), `${s} ${k}: label on a wall row`);
    }
  }
});

test('package: the sprite build tools + sources stay out of npm; the art assets ship', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(OFFICE_DIR, '..', '..', 'package.json'), 'utf8'));
  assert.ok(pkg.files.includes('!template/office/tools/**'));
  for (const f of ['import_packs.py', 'build.mjs', 'world/build_sheets.py', 'cats/build_cats.py']) assert.ok(fs.existsSync(path.join(OFFICE_DIR, 'tools', 'sprites', f)), f);
  const html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
  const at = (f) => html.indexOf(`<script src="${f}">`);
  assert.ok(at('worldart.js') > at('world2.js') && at('worldart.js') < at('office.js'), 'worldart.js loads after world2.js, before office.js');
});

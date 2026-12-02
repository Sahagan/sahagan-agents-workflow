// r20b — QA r20 ⚠️ UI: walls / glass railings occlude the cats north of them (z-sorted, not background only), and the
// engine tags stay legible in every interaction (carried envelope beside the tag, the two readers' nameplates apart,
// half-size tags on the buffer's pixel grid).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { OFFICE_DIR } from './helpers.mjs';

const WEB = path.join(OFFICE_DIR, 'web');
const SIZES = ['s', 'm', 'l'];

const loadWorld2 = () => {
  const ctx = { console, Math, JSON, Map, Set, WeakMap, Uint8Array, Int32Array, Float64Array, Number, Object, Array, String };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['worldkit.js', 'layouts/s.js', 'layouts/m.js', 'layouts/l.js', 'world2.js']) vm.runInContext(fs.readFileSync(path.join(WEB, f), 'utf8'), ctx, { filename: f });
  return ctx.Office;
};
const O = loadWorld2();

test('z-order: every east–west wall and railing is a z-sorted occluder keyed by its base line, door gaps cut out', () => {
  for (const s of SIZES) {
    const W = O.World2.get(s);
    const L = W.L;
    const T = L.tile;
    const ew = L.walls.filter((w) => w.rect[3] === 1 && w.rect[2] > 1);
    assert.equal(W.OCCLUDERS.length, ew.length, `${s}: one occluder per east–west wall`);
    for (const o of W.OCCLUDERS) {
      assert.ok(W.FURNITURE.includes(o), 'sorted with the furniture and the cats');
      assert.ok(o.y >= (o.wall.rect[1] + 1) * T, 'keyed at (or below) the wall base');
      for (const d of L.doors.filter((d) => d.rect[1] === o.wall.rect[1])) {
        const [g0, g1] = [d.rect[0] * T, (d.rect[0] + d.rect[2]) * T];
        for (const [a, c] of o.pieces) assert.ok(c <= g0 || a >= g1, `${s}: door ${d.between.join('/')} stays open (a cat in the doorway is visible)`);
      }
    }
    // every railing occludes
    for (const r of L.walls.filter((w) => w.kind === 'railing')) assert.ok(W.OCCLUDERS.some((o) => o.wall === r), `${s}: railing ${r.rect}`);
  }
});

test('z-order: a cat just north of the hall railing is drawn BEFORE (behind) it; one just south, after (in front)', () => {
  const W = O.World2.get('s');
  const T = W.L.tile;
  const railing = W.OCCLUDERS.find((o) => o.wall.kind === 'railing');
  const north = (railing.wall.rect[1] - 0.5) * T; // feet in the office row above the railing
  const south = (railing.wall.rect[1] + 1.5) * T; // feet in the hall row below
  const order = (catY) => [...W.FURNITURE.map((f) => ({ y: f.y, f })), { y: catY, c: true }].sort((a, b) => a.y - b.y || (a.c ? -1 : 1));
  const idx = (list, pred) => list.findIndex(pred);
  const n = order(north);
  assert.ok(idx(n, (x) => x.c) < idx(n, (x) => x.f === railing), 'north cat behind the railing');
  const so = order(south);
  assert.ok(idx(so, (x) => x.c) > idx(so, (x) => x.f === railing), 'south cat in front of the railing');
});

test('z-order: the occluder repaints its strip from the painted background (exact art), translucent for glass', () => {
  const W = O.World2.get('s');
  const calls = [];
  let alpha = 1;
  const g = {
    get globalAlpha() { return alpha; },
    set globalAlpha(v) { alpha = v; },
    save() {}, restore() { alpha = 1; },
    drawImage: (...a) => calls.push({ a, alpha }),
    fillRect() {},
  };
  const bg = { width: W.W * 2, height: W.H * 2 };
  const railing = W.OCCLUDERS.find((o) => o.wall.kind === 'railing');
  railing.draw(g, { bg, px: 2 });
  assert.equal(calls.length, railing.pieces.length);
  for (const c of calls) {
    assert.equal(c.a[0], bg);
    assert.equal(c.a[1], c.a[5] * 2, 'source px = 2 × dest units');
    assert.ok(c.alpha < 1 && c.alpha > 0.5, 'glass: the cat behind shows a little');
  }
  calls.length = 0;
  W.OCCLUDERS.find((o) => o.wall.kind === 'front').draw(g, { bg, px: 2 });
  for (const c of calls) assert.equal(c.alpha, 1, 'a brick wall is opaque');
});

test('tags: two cats at one piece of furniture sit far enough apart that their full-size desk nameplates never touch', () => {
  const CLAUDE_W = 'CLAUDE'.length * 4 - 1 + 2 + 2; // sprites.js makeBadge: textWidth + pad + 2 (widest engine tag)
  for (const s of SIZES) {
    const L = O.World2.get(s).L;
    const desky = new Set(['read', 'type', 'boss_desk', 'lab', 'paint']);
    const by = new Map();
    for (const sl of L.slots.filter((x) => desky.has(x.activity))) by.set(sl.furniture, [...(by.get(sl.furniture) || []), sl]);
    for (const [f, list] of by) {
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        if (list[i].y !== list[j].y) continue;
        assert.ok(Math.abs(list[i].x - list[j].x) >= CLAUDE_W + 2, `${s} ${f}: ${list[i].id}/${list[j].id} ${Math.abs(list[i].x - list[j].x)} apart`);
      }
    }
  }
});

test('tags: the carried envelope sits beside the head tag and half-size tags are snapped to the pixel grid (office.js)', () => {
  const src = fs.readFileSync(path.join(WEB, 'office.js'), 'utf8');
  assert.match(src, /const snapPx = \(v\) => Math\.round\(v \* PX\) \/ PX/);
  assert.match(src, /const bx = snapPx\(/, 'the head / desk tag x is on the buffer pixel grid');
  assert.match(src, /const ex = engine && !atDesk \? tagRight \+ 5 : cx;/, 'the envelope rides right of the tag');
  assert.doesNotMatch(src, /drawFx\(g, 'envelope', fxFrame\('envelope', 0, t\), cx \* PX, \(top - 3\) \* PX\)/, 'not centred on the tag any more');
  assert.match(src, /bg: scene\.bg, px: PX/, 'the occluders get the painted background');
});

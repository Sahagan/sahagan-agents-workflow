// v1.8.1 — r20b minors + one release-gate flake: the overflow hall fallback is slot-booked (cats never stack) and engine tags of walking cats
// do not collide (a boss desk nameplate, two subagents entering together at the door). The corner-graze fix is in
// test/r20b-paths.test.mjs (the exhaustive walk test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { OFFICE_DIR, tmpWorkspace, rm } from './helpers.mjs';
import { saveUpload } from '../lib/media.mjs';
import { summarize } from '../lib/redact.mjs';
import { solidPng } from './png-fixture.mjs';

const WEB = path.join(OFFICE_DIR, 'web');
const plain = (x) => JSON.parse(JSON.stringify(x)); // vm-realm objects → this realm (deepStrictEqual checks prototypes)
const loadWorld2 = () => {
  const ctx = { console, Math, JSON, Map, Set, WeakMap, Uint8Array, Int32Array, Float64Array, Number, Object, Array, String };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['worldkit.js', 'layouts/s.js', 'layouts/m.js', 'layouts/l.js', 'world2.js']) vm.runInContext(fs.readFileSync(path.join(WEB, f), 'utf8'), ctx, { filename: f });
  return ctx.Office;
};

test('overflow hall fallback: every hall spot is booked through the SlotBook — N cats get N different spots, stable', () => {
  const O = loadWorld2();
  const K = O.WorldKit;
  for (const s of ['s', 'm', 'l']) {
    const W = O.World2.get(s);
    const keys = W.HALL.map((x) => x.key);
    assert.equal(new Set(keys).size, keys.length, `${s}: hall keys are unique`);
    const book = new K.SlotBook();
    const cats = keys.map((_, i) => `overflow-cat-${i}`);
    const got = cats.map((c) => book.pick(c, keys));
    assert.equal(new Set(got).size, keys.length, `${s}: no two cats on one hall spot`);
    assert.deepEqual(plain(cats.map((c) => book.pick(c, keys))), plain(got), `${s}: a cat keeps its spot`);
    assert.equal(book.pick('one-too-many', keys), null, `${s}: full → the caller's last-resort spot`);
  }
  const src = fs.readFileSync(path.join(WEB, 'office.js'), 'utf8');
  const fn = src.slice(src.indexOf('function overflowSpot('), src.indexOf('function assignTargetsV2('));
  assert.match(fn, /slots\.pick\(c\.id, Wd\.HALL\.map\(\(x\) => x\.key\)\)/, 'overflowSpot books the hall spot');
});

test('tags: two subagents entering together at the door — the second tag steps up, no overlap; a still cat never moves', () => {
  const K = loadWorld2().WorldKit;
  const tag = (x, y) => ({ x, y, w: 14, h: 4 });
  const out = K.layoutTags([
    { id: 'still', rect: tag(100, 50), walking: false },
    { id: 'a', rect: tag(10, 20), walking: true },
    { id: 'b', rect: tag(12, 20), walking: true },
  ]);
  assert.equal(out.has('still'), false);
  assert.deepEqual(plain(out.get('a')), { dy: 0, fade: false });
  const b = out.get('b');
  assert.ok(b.dy < 0, 'stepped up');
  assert.equal(K.rectsOverlap(Object.assign({}, tag(12, 20), { y: 20 + b.dy }), tag(10, 20)), false);
  assert.equal(b.fade, false);
});

test('tags: a walking cat passing a boss desk nameplate fades (only while it overlaps); three in a row: the third fades', () => {
  const K = loadWorld2().WorldKit;
  const plate = { x: 40, y: 60, w: 28, h: 8 };
  const over = K.layoutTags([{ id: 'boss', rect: plate, walking: false }, { id: 'w', rect: { x: 50, y: 62, w: 14, h: 4 }, walking: true }]);
  assert.equal(over.get('w').fade, true);
  const clear = K.layoutTags([{ id: 'boss', rect: plate, walking: false }, { id: 'w', rect: { x: 90, y: 62, w: 14, h: 4 }, walking: true }]);
  assert.deepEqual(plain(clear.get('w')), { dy: 0, fade: false });
  const pile = K.layoutTags(['a', 'b', 'c', 'd'].map((id) => ({ id, rect: { x: 0, y: 30, w: 14, h: 4 }, walking: true })));
  assert.deepEqual(plain([...pile.values()].map((x) => x.dy)), [0, -5, -10, -10], 'at most two rows up');
  assert.deepEqual(plain([...pile.values()].map((x) => x.fade)), [false, false, false, true]);
});

test('tags wiring: office.js draws each engine tag with the layout offset and fade', () => {
  const src = fs.readFileSync(path.join(WEB, 'office.js'), 'utf8');
  const draw = src.slice(src.indexOf('function drawOverlays('), src.indexOf('// fx (sheet pixels'));
  assert.match(draw, /const tagFix = layoutTags\(t\)/);
  assert.match(draw, /by = gm\.by \+ \(fix \? fix\.dy : 0\)/);
  assert.match(draw, /if \(fix && fix\.fade\) g\.globalAlpha = baseAlpha \* 0\.3/);
  assert.match(src, /WK\.layoutTags\(items\)/);
});

// ---- the release-gate flake (test/media.test.mjs "attachments reach each engine") --------------------------------------
test('upload ids never look like personal data to the redactor (else the attachment fell out of the chat index)', () => {
  // ~1.3% of random 24-hex ids hold a digit run the PDPA redactor reads as a phone number: 500 uploads hit one with
  // ~99.9% probability without the fix
  assert.notEqual(summarize('46c0f050767967bf7504a780', 64), '46c0f050767967bf7504a780', 'the id from the failing run');
  const root = tmpWorkspace();
  try {
    const png = solidPng(2, 2, [0, 0, 255, 255]);
    for (let i = 0; i < 500; i++) {
      const u = saveUpload(root, png);
      assert.match(u.id, /^[0-9a-f]{24}$/);
      assert.equal(summarize(u.id, 64), u.id, u.id);
    }
  } finally {
    rm(root);
  }
});

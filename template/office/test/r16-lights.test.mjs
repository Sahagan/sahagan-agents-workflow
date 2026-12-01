// r16: night lighting — every room has at least one light pool, fixtures never cover cats or seats,
// and the lightmap is repainted only when the lit desks or the map size change (not every frame).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const WEB = process.env.OFFICE_WEB || fileURLToPath(new URL('../web', import.meta.url));
function loadWorld() {
  const window = { Office: {} };
  vm.runInNewContext(fs.readFileSync(WEB + '/world.js', 'utf8'), { window, Math, Object, Number, Array, String });
  return window.Office.World;
}
const inside = (l, r) => l.x >= r.x && l.x < r.x + r.w && l.y >= r.y && l.y < r.y + r.h;
const emptyEnv = () => ({ seats: new Map() });

test('every room is lit at night even with nobody at a desk', () => {
  const W = loadWorld();
  const lights = W.lights(emptyEnv());
  const dark = Object.entries(W.ROOMS).filter(([, r]) => r.h > 0 && !lights.some((l) => inside(l, r))).map(([k]) => k);
  assert.deepEqual(dark, []);
});

test('the hot-desk annex gets lights for every row it grows', () => {
  const W = loadWorld();
  assert.equal(W.setRows(3), true);
  const annex = W.ROOMS.annex;
  const lights = W.lights(emptyEnv()).filter((l) => inside(l, annex));
  for (let r = 0; r < 2; r++) {
    const top = annex.y + r * 36;
    assert.ok(lights.some((l) => l.y >= top && l.y < top + 36), 'annex row ' + r + ' has a light');
  }
});

test('light fixtures paint under cats and stay clear of every seat', () => {
  const W = loadWorld();
  assert.ok(W.FIXTURES.length >= 8);
  for (const f of W.FIXTURES) assert.equal(f.y, -1, 'a fixture sorts under every cat and desk');
  const spots = Object.values(W.SPOT_BY_KEY);
  const hits = [];
  for (const f of W.FIXTURES) {
    const [x0, y0, x1, y1] = f.fixture.box;
    for (const s of spots) {
      // a seated / standing cat's body box (sprite ~14 units wide, ~14 tall above its feet)
      const cx0 = s.pos.x - 6, cx1 = s.pos.x + 6, cy0 = s.pos.y - 14, cy1 = s.pos.y;
      if (x0 <= cx1 && x1 >= cx0 && y0 <= cy1 && y1 >= cy0) hits.push(f.fixture.kind + '@' + x0 + ',' + y0 + ' vs ' + s.key);
    }
  }
  assert.deepEqual(hits, []);
});

test('the lightmap is cached: repainted only when lit desks change', () => {
  const W = loadWorld();
  let paints = 0;
  const lg = { canvas: { width: W.W, height: W.H }, fillRect() { paints++; }, beginPath() {}, arc() {}, fill() {} };
  const g = { drawImage() {} };
  const env = emptyEnv();
  W.applyLightmap(g, lg, env);
  W.applyLightmap(g, lg, env);
  W.applyLightmap(g, lg, env);
  assert.equal(paints, 1);
  env.seats.set('dev0', { status: 'working' });
  W.applyLightmap(g, lg, env);
  W.applyLightmap(g, lg, env);
  assert.equal(paints, 2);
  env.seats.set('dev0', { status: 'idle' });
  W.applyLightmap(g, lg, env);
  assert.equal(paints, 3);
  W.invalidateLights();
  W.applyLightmap(g, lg, env);
  assert.equal(paints, 4);
});

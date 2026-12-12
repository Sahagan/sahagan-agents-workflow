// v1.9.0 — owner-drawn LANES + wall COLLISION gate (2026-12-08).
//
// The owner rejected the diagonal grid routes and asked for (1) axis-aligned LANES — right-angle trunk
// corridors with short perpendicular spurs into each seat, no free diagonal shortcuts — and (2) walls that
// cats actually COLLIDE with (the old world teleported a cat through a wall on a resize). This gate proves:
//   • every walked step of every entrance→seat→boss route is axis-aligned (no diagonal not in the data)
//   • every trunk LANE polyline, sampled every 2 px, stays inside the floor and off every collider
//   • a time-stepped SIMULATION of many agents (random targets + random resizes, N simulated minutes) never
//     puts a cat inside a collider and never lets a single frame step cross one
//   • clampToCollider pulls any point that lands in a wall back onto an open lane node
//   • negative controls: a diagonal across the atrium fails; removing a wall collider lets a lane cross it
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { OFFICE_DIR } from './helpers.mjs';

const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);
const LAYOUTS_DIR = path.join(OFFICE_DIR, 'web', 'layouts');
const Nav = require(path.join(LAYOUTS_DIR, 'highrise-nav.js'));
const loadLayout = (size) => require(path.join(LAYOUTS_DIR, `highrise-${size}.js`));
const SIZES = ['s', 'm', 'l'];

// tiny deterministic PRNG (mulberry32) so the simulation is reproducible across runs
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TRANS = (k) => k === 'use' || k === 'board' || k === 'stair' || k === 'elevator';

// Expand a nav route into the walked polyline the browser follows (world-highrise.pathBetween): node
// coords, stair/elevator edges flagged as transitions (the cat rides the stair/shaft, exempt from the
// collider test), then collapse straight runs. Returns [{x,y,level,trans}].
function expand(layout, from, to) {
  const g = Nav.graphFor(layout);
  const route = Nav.route(layout, from, to);
  if (!route) return null;
  const stairWp = (layout.mezzanine && layout.mezzanine.stair && layout.mezzanine.stair.waypoints) || [];
  const pts = [];
  for (let i = 0; i < route.length; i++) {
    const n = g.nodes[route[i].id], via = route[i].via;
    if (via && via.kind === 'stair' && stairWp.length) {
      const up = n.level === 1, wps = up ? stairWp.slice().reverse() : stairWp.slice();
      for (const w of wps) pts.push({ x: w[0], y: w[1], level: n.level, trans: true });
      continue;
    }
    if (via && via.kind === 'elevator') { pts.push({ x: n.x, y: n.y, level: n.level, trans: true }); continue; }
    pts.push({ x: n.x, y: n.y, level: n.level, trans: TRANS(via && via.kind) });
  }
  // axis-aligned simplify (keep corners / transition boundaries)
  if (pts.length <= 2) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1], b = pts[i], c = pts[i + 1];
    const corner = Math.sign(b.x - a.x) !== Math.sign(c.x - b.x) || Math.sign(b.y - a.y) !== Math.sign(c.y - b.y);
    if (b.trans || c.trans || a.level !== b.level || b.level !== c.level || corner) out.push(b);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

for (const size of SIZES) {
  test(`highrise-${size}: data carries explicit lanes + spurs (the owner's routes)`, () => {
    const d = loadLayout(size);
    assert.ok(Array.isArray(d.lanes) && d.lanes.length > 0, 'layout has trunk lanes');
    assert.ok(Array.isArray(d.spurs) && d.spurs.length >= d.slots.length - 2, 'layout has a spur per seat');
    for (const [x1, y1, x2, y2] of d.lanes) {
      assert.ok(Math.abs(x1 - x2) < 0.01 || Math.abs(y1 - y2) < 0.01, `lane ${x1},${y1}->${x2},${y2} is axis-aligned`);
    }
  });

  test(`highrise-${size}: NO walked step is a diagonal (lanes are right angles)`, () => {
    const d = loadLayout(size);
    Nav._clearCache();
    const offenders = [];
    for (const s of d.slots) {
      const r = Nav.validateStation(d, s, true);
      if (r.diagonals.length) offenders.push(`${s.id}×${r.diagonals.length}`);
    }
    assert.equal(offenders.length, 0, `diagonal walked steps: ${offenders.join(' ')}`);
  });

  test(`highrise-${size}: every trunk LANE, sampled every 2 px, stays off every collider`, () => {
    const d = loadLayout(size);
    const g = Nav.graphFor(d);
    const bad = [];
    for (const [x1, y1, x2, y2, lv] of d.lanes) {
      if (!Nav.segClear(x1, y1, x2, y2, lv || 0, g.walk, g.blockers, 0)) bad.push([x1, y1, x2, y2, lv]);
    }
    assert.equal(bad.length, 0, `lanes crossing a collider: ${JSON.stringify(bad.slice(0, 4))}`);
  });

  test(`highrise-${size}: clampToCollider pulls a point out of every wall collider`, () => {
    const d = loadLayout(size);
    for (const b of d.blockers) {
      const lv = b.level === 1 ? 1 : 0;
      const cx = b.x + b.w / 2, cy = b.y + b.h / 2;      // dead centre of the collider
      const q = Nav.clampToCollider(d, cx, cy, lv);
      assert.ok(!Nav.inCollider(d, q.x, q.y, lv), `clamp from inside ${b.id} still in a collider`);
    }
  });
}

// ---- the time-stepped movement simulation (the owner's "run the cat loop for many agents / minutes") ----
test('highrise: simulate many agents walking lanes + resizing — no cat is ever in or crosses a collider', () => {
  const layouts = Object.fromEntries(SIZES.map((s) => [s, loadLayout(s)]));
  const rand = rng(0xC0FFEE);
  const SPEED = 2.2;            // px per frame (office.js SPEED budget order of magnitude)
  const FRAMES = 30 * 60 * 3;   // ~3 simulated minutes at 30 fps
  const AGENTS = 24;
  let steps = 0, teleports = 0;

  // each agent: a fixed home size, a current position, a current walked polyline
  const agents = Array.from({ length: AGENTS }, (_, i) => {
    const size = SIZES[i % SIZES.length];
    const d = layouts[size];
    return { size, d, x: d.entrance.feet[0], y: d.entrance.feet[1], level: 0, poly: null, pi: 0 };
  });

  const pickTarget = (a) => {
    const seats = a.d.slots;
    const s = seats[Math.floor(rand() * seats.length)];
    a.poly = expand(a.d, 'entrance', `st:${s.id}`);
    a.pi = 1;
    a.target = s;
  };

  for (let f = 0; f < FRAMES; f++) {
    for (const a of agents) {
      // occasional resize teleport: mapPoint-style drop onto a random walkable point, then clamp
      if (rand() < 0.004) {
        const walk = a.d.walkable[Math.floor(rand() * a.d.walkable.length)];
        const px = walk.x + rand() * walk.w, py = walk.y + rand() * walk.h;
        const lv = walk.level === 1 ? 1 : 0;
        const q = Nav.clampToCollider(a.d, px, py, lv);
        assert.ok(!Nav.inCollider(a.d, q.x, q.y, lv), `resize left agent in a collider at ${q.x},${q.y}`);
        a.x = q.x; a.y = q.y; a.level = lv; a.poly = null; teleports++;
        continue;
      }
      if (!a.poly || a.pi >= a.poly.length) { if (rand() < 0.03 || !a.poly) pickTarget(a); if (!a.poly) continue; }
      // walk toward the next waypoint
      let budget = SPEED;
      while (budget > 0 && a.poly && a.pi < a.poly.length) {
        const p = a.poly[a.pi];
        const dx = p.x - a.x, dy = p.y - a.y, dd = Math.hypot(dx, dy);
        const prevLevel = a.level;
        const stepping = Math.min(dd, budget);
        const nx = dd <= budget ? p.x : a.x + (dx / dd) * stepping;
        const ny = dd <= budget ? p.y : a.y + (dy / dd) * stepping;
        // the segment the cat physically crosses this frame must be collider-free UNLESS it is a transition
        // (stair/elevator ride) or the final `use` spur onto its seat (the destination furniture).
        const isUseSpur = a.pi === a.poly.length - 1;
        if (!p.trans && !isUseSpur && prevLevel === p.level) {
          assert.ok(Nav.segClear(a.x, a.y, nx, ny, prevLevel, a.d.walkable, a.d.blockers, 0),
            `agent crossed a collider walking to ${p.x},${p.y} (level ${prevLevel})`);
        }
        a.x = nx; a.y = ny; a.level = p.level;
        if (dd <= budget) { a.pi++; budget -= dd; } else budget = 0;
        steps++;
      }
    }
  }
  assert.ok(steps > 10000, `simulation actually moved (${steps} steps)`);
  assert.ok(teleports > 0, `simulation exercised resizes (${teleports})`);
});

// ---- negative controls ----
test('highrise negative control: a diagonal shortcut across the atrium statue samples as NOT clear', () => {
  const d = loadLayout('m');
  const g = Nav.graphFor(d);
  const st = d.atrium.statue;                                   // [x,y,w,h] of the gold statue
  // a diagonal straight across the statue centre must be rejected (this is the shortcut the owner banned)
  const diag = Nav.segClear(st[0] - 40, st[1] - 20, st[0] + st[2] + 40, st[1] + st[3] + 20, 0, g.walk, g.blockers, 0);
  assert.equal(diag, false, 'a diagonal through the statue must sample not-clear');
});

test('highrise negative control: removing a wall collider lets a lane cross where the wall was', () => {
  const d = loadLayout('s');
  const g = Nav.graphFor(d);
  const div = d.blockers.find((b) => b.id === 'divider_left');
  // a horizontal segment ALONG the divider wall (above the QA furniture below it), entirely inside the
  // lower-left walkable shelf, so the ONLY thing blocking it is the divider collider itself.
  const yi = div.y + 8;
  const seg = [div.x + 16, yi, div.x + div.w - 10, yi];   // start past the side façade, end before the divider's right edge
  // with the divider present the crossing is blocked …
  assert.equal(Nav.segClear(...seg, 0, g.walk, g.blockers, 0), false, 'divider blocks the crossing');
  // … remove that one collider and the very same segment now samples clear → the collider was doing its job.
  const without = g.blockers.filter((b) => b.id !== 'divider_left');
  assert.equal(Nav.segClear(...seg, 0, g.walk, without, 0), true, 'without the divider the crossing is clear');
});

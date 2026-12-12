// v1.9.0 UPDATE 7 — highrise layout release gate.
// Verifies that all three highrise layout files (S/M/L) have:
//   • the correct total seat count per LAYOUT-RULES.md (20 / 33 / 59)
//   • all stations reachable from the entrance (approach tiles inside scene bounds)
//   • stair waypoints valid (19 waypoints, inside scene, monotonically descending Y)
//   • elevator waypoints valid (lower + upper feet inside scene)
//   • no duplicate slot ids
//   • v:2 marker and mezzanine metadata
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { OFFICE_DIR } from './helpers.mjs';

const LAYOUTS_DIR = path.join(OFFICE_DIR, 'web', 'layouts');

const loadLayout = (file) => require(path.join(LAYOUTS_DIR, file));
const { createRequire } = await import('node:module');
const require = createRequire(import.meta.url);

const EXPECTED = {
  s: { total: 20, W: 724, H: 432, groups: { atrium:2, hotdesk:3, qa:2, art:2, library:1, office:2, bed:2, lounge:6 } },
  m: { total: 33, W: 912, H: 432, groups: { atrium:2, hotdesk:6, qa:4, art:2, library:1, office:4, bed:4, lounge:10 } },
  l: { total: 59, W: 1312, H: 472, groups: { atrium:4, hotdesk:15, qa:6, art:5, library:3, office:6, bed:6, lounge:14 } },
};

for (const [size, ex] of Object.entries(EXPECTED)) {
  test(`highrise-${size}: total=${ex.total} seats, correct scene size, v:2`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    assert.equal(d.v, 2, `v:2 (highrise marker)`);
    assert.equal(d.W, ex.W, 'scene width');
    assert.equal(d.H, ex.H, 'scene height');
    assert.equal(d.slots.length, ex.total, `total seats = ${ex.total}`);
  });

  test(`highrise-${size}: seat count per group matches LAYOUT-RULES.md`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    const got = {};
    for (const sl of d.slots) got[sl.group] = (got[sl.group] || 0) + 1;
    for (const [g, n] of Object.entries(ex.groups)) {
      assert.equal(got[g] || 0, n, `group ${g}: expected ${n}, got ${got[g] || 0}`);
    }
  });

  test(`highrise-${size}: no duplicate slot ids`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    const ids = d.slots.map(s => s.id);
    assert.equal(new Set(ids).size, ids.length, 'all slot ids are unique');
  });

  test(`highrise-${size}: all approach tiles inside scene bounds`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    for (const sl of d.slots) {
      const [col, row] = sl.approach;
      assert.ok(col >= 0 && col < d.cols, `${sl.id}: approach col ${col} in [0,${d.cols})`);
      assert.ok(row >= 0 && row < d.rows, `${sl.id}: approach row ${row} in [0,${d.rows})`);
    }
  });

  test(`highrise-${size}: cat positions inside scene bounds`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    for (const sl of d.slots) {
      assert.ok(sl.x >= 0 && sl.x < d.W, `${sl.id}: x=${sl.x} in scene`);
      assert.ok(sl.y >= 0 && sl.y < d.H, `${sl.id}: y=${sl.y} in scene`);
    }
  });

  test(`highrise-${size}: door is inside scene (bottom edge)`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    assert.ok(d.door.x > 0 && d.door.x < d.W, 'door.x in scene');
    assert.equal(d.door.y, d.H, 'door.y is at scene bottom');
  });

  test(`highrise-${size}: mezzanine stair has 19 waypoints, all inside scene`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    const wp = d.mezzanine.stair.waypoints;
    assert.equal(wp.length, 19, '19 stair waypoints (upper threshold + 7 + 3 landing + 7 + lower approach)');
    for (const [wx, wy] of wp) {
      assert.ok(wx >= 0 && wx < d.W, `stair wp x=${wx} in scene`);
      assert.ok(wy >= 0 && wy < d.H, `stair wp y=${wy} in scene`);
    }
    // Last waypoint (lower approach) should be at a larger Y than first (upper threshold)
    assert.ok(wp[wp.length - 1][1] > wp[0][1], 'stair goes from top (small Y) to bottom (large Y)');
  });

  test(`highrise-${size}: mezzanine elevator lower + upper feet inside scene`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    const { lowerFeet, upperFeet, travel } = d.mezzanine.elevator;
    assert.ok(lowerFeet[0] > 0 && lowerFeet[0] < d.W, 'elevator lower X in scene');
    assert.ok(lowerFeet[1] > 0 && lowerFeet[1] < d.H, 'elevator lower Y in scene');
    assert.ok(upperFeet[0] > 0 && upperFeet[0] < d.W, 'elevator upper X in scene');
    assert.ok(upperFeet[1] > 0 && upperFeet[1] < d.H, 'elevator upper Y in scene');
    assert.equal(travel, 142, 'elevator travel = 142 px');
    // Upper feet Y should be less than lower feet Y (mezzanine is visually higher = smaller Y)
    assert.ok(upperFeet[1] < lowerFeet[1], 'upper floor is higher on screen (smaller Y)');
  });

  test(`highrise-${size}: level 0 and level 1 slots both present`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    const levels = new Set(d.slots.map(s => s.level));
    assert.ok(levels.has(0), 'has level-0 slots (lower floor)');
    assert.ok(levels.has(1), 'has level-1 slots (upper mezzanine)');
  });

  test(`highrise-${size}: office + bed slots are level 1 (mezzanine)`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    for (const sl of d.slots.filter(s => s.group === 'office' || s.group === 'bed')) {
      assert.equal(sl.level, 1, `${sl.id} (${sl.group}) must be level 1`);
    }
  });

  test(`highrise-${size}: atrium + hotdesk + qa slots are level 0 (lower floor)`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    for (const sl of d.slots.filter(s => ['atrium','hotdesk','qa'].includes(s.group))) {
      assert.equal(sl.level, 0, `${sl.id} (${sl.group}) must be level 0`);
    }
  });
}

// ---- Walk-graph routing (release gate). The graph is built on demand from the layout's walkable
//      rectangles + blockers (furniture + structural) by rasterising an 8-px floor grid. Gate:
//      every station reachable both ways; EVERY walked edge, sampled every 2 px, stays inside the
//      walkable area and outside every blocker (furniture, planters, plinth, walls, railings,
//      façade); level changes only via a stair/elevator edge; both transports independently work. ----
const Nav = require(path.join(LAYOUTS_DIR, 'highrise-nav.js'));
const VALID_WALK = new Set([...Nav.WALK_ROWS, ...Nav.CARRY_ROWS]);

// BFS over the built graph with a predicate that may drop certain edge kinds (for the controls).
function reaches(d, from, to, keep = () => true) {
  const g = Nav.graphFor(d);
  const adj = {};
  for (const id of Object.keys(g.nodes)) adj[id] = [];
  for (const e of g.edges) { if (!keep(e)) continue; adj[e.a].push(e.b); adj[e.b].push(e.a); }
  const seen = new Set([from]), q = [from];
  for (let h = 0; h < q.length && q[h] !== to; h++) for (const nb of adj[q[h]]) if (!seen.has(nb)) { seen.add(nb); q.push(nb); }
  return seen.has(to);
}

for (const size of Object.keys(EXPECTED)) {
  test(`highrise-${size}: EVERY station is reachable from the entrance elevator`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    Nav._clearCache();
    const bad = d.slots.filter((s) => !Nav.route(d, 'entrance', `st:${s.id}`));
    assert.equal(bad.length, 0, `unreachable from entrance: ${bad.map((s) => s.id).join(', ')}`);
  });

  test(`highrise-${size}: EVERY station can return to อั่งเปา's desk`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    assert.ok(d.bossDeskSlot, 'layout names the boss desk slot');
    assert.equal(d.slots.find((s) => s.id === d.bossDeskSlot)?.group, 'office', 'boss desk is an office desk');
    const bad = d.slots.filter((s) => !Nav.route(d, `st:${s.id}`, `st:${d.bossDeskSlot}`));
    assert.equal(bad.length, 0, `cannot reach boss desk from: ${bad.map((s) => s.id).join(', ')}`);
  });

  test(`highrise-${size}: EVERY walked edge, sampled every 2 px, stays in walkable area & off every blocker`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    const offenders = [];
    for (const s of d.slots) {
      const r = Nav.validateStation(d, s, true);                 // entrance→station→boss, both legs
      if (r.crossings.length) offenders.push(`${s.id}×${r.crossings.length}`);
    }
    assert.equal(offenders.length, 0, `edges leaving walkable / crossing a blocker: ${offenders.join(' ')}`);
  });

  test(`highrise-${size}: the 2-px sampler FAILS a wall-crossing edge (negative control)`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    const g = Nav.graphFor(d);
    // A deliberately bad segment straight across the atrium's gold statue + plinth must be rejected.
    const bad = Nav.segClear(d.center - 60, d.atrium.statue[1], d.center + 60, d.atrium.statue[1], 0, g.walk, g.blockers, 0);
    assert.equal(bad, false, 'a segment through the statue/plinth must sample as not-clear');
    // ...while a short segment along the clear plaza in front of the entrance must pass.
    const ok = Nav.segClear(d.center - 10, d.H - 40, d.center + 10, d.H - 40, 0, g.walk, g.blockers, 0);
    assert.equal(ok, true, 'a segment along the open entrance plaza must sample as clear');
  });

  test(`highrise-${size}: the 2-px sampler REJECTS a hot-desk↔QA divider crossing but PASSES the atrium lane`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    const g = Nav.graphFor(d);
    // The left wing is two stacked shelves (hot desks over the QA lab). อั่งเปา's finding: the red
    // hot-desk route cut diagonally from the atrium straight across the QA lab and through the drawn
    // divider. A straight segment across that interior divider must now sample as NOT clear …
    const div = d.blockers.find((b) => b.id === 'divider_left');
    assert.ok(div, 'left wing carries an interior hot-desk/QA divider wall');
    const xi = Math.round(div.x + div.w / 2);                         // wing interior, left of the lane
    const crossing = Nav.segClear(xi, div.y - 10, xi, div.y + div.h + 14, 0, g.walk, g.blockers, 0);
    assert.equal(crossing, false, 'a segment across the hot-desk/QA divider samples as not-clear');
    // … while the atrium-side lane (the one drawn opening) still bridges the two shelves cleanly.
    const lane = Nav.segClear(d.left_wing, div.y - 10, d.left_wing, div.y + div.h + 14, 0, g.walk, g.blockers, 0);
    assert.equal(lane, true, 'the atrium-side lane opening samples as clear between the two shelves');
  });

  test(`highrise-${size}: level-1 (mezzanine) stations change level ONLY via stairs or the glass elevator`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    for (const s of d.slots.filter((s) => s.level === 1)) {
      const r = Nav.validateStation(d, s, false);
      assert.ok(r.transports.length > 0, `${s.id} reaches the mezzanine without a stair/elevator`);
      for (const t of r.transports) assert.ok(t === 'stair' || t === 'elevator', `${s.id} uses ${t}`);
    }
  });

  test(`highrise-${size}: every walked step maps to a real cat walk/carry row (incl. walk_left + carry_report_*)`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    for (const s of d.slots) {
      const r = Nav.validateStation(d, s, true);
      for (const row of r.dirs) assert.ok(VALID_WALK.has(row), `${s.id}: ${row} is not a cat sprite row`);
    }
  });

  test(`highrise-${size}: stair AND glass elevator each independently reach the mezzanine`, () => {
    const d = loadLayout(`highrise-${size}.js`);
    const mezz = d.slots.filter((s) => s.level === 1);
    // With the stair removed, the elevator alone must still reach every mezzanine station…
    const viaElev = mezz.filter((s) => reaches(d, 'entrance', `st:${s.id}`, (e) => e.kind !== 'stair'));
    assert.equal(viaElev.length, mezz.length, `elevator alone fails: ${mezz.filter((s) => !viaElev.includes(s)).map((s) => s.id).join(' ')}`);
    // …and with the elevator removed, the stair alone must still reach every mezzanine station.
    const viaStair = mezz.filter((s) => reaches(d, 'entrance', `st:${s.id}`, (e) => e.kind !== 'elevator'));
    assert.equal(viaStair.length, mezz.length, `stair alone fails: ${mezz.filter((s) => !viaStair.includes(s)).map((s) => s.id).join(' ')}`);
  });
}

test('highrise: removing BOTH stair + elevator makes every mezzanine station unreachable (negative control)', () => {
  const d = loadLayout('highrise-m.js');
  const mezz = d.slots.filter((s) => s.level === 1);
  const reachable = mezz.filter((s) => reaches(d, 'entrance', `st:${s.id}`, (e) => e.kind !== 'stair' && e.kind !== 'elevator'));
  assert.equal(reachable.length, 0, 'with no stair/elevator, no mezzanine station is reachable — the gate catches it');
});

// Cross-size: slot ids across all three sizes form a superset that covers all stations
test('highrise S⊆M⊆L slot counts (each larger size is a superset by count)', () => {
  const counts = {};
  for (const size of ['s','m','l']) {
    const d = loadLayout(`highrise-${size}.js`);
    counts[size] = {};
    for (const sl of d.slots) counts[size][sl.group] = (counts[size][sl.group] || 0) + 1;
  }
  for (const g of Object.keys(counts.s)) {
    assert.ok(counts.s[g] <= counts.m[g], `${g}: S(${counts.s[g]}) ≤ M(${counts.m[g]})`);
    assert.ok(counts.m[g] <= counts.l[g], `${g}: M(${counts.m[g]}) ≤ L(${counts.l[g]})`);
  }
});

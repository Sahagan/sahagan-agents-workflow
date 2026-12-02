// r20b — QA r20 ❌1/❌2: walk the REAL polyline a cat walks (its seat position → every waypoint → the target seat),
// not the tile centres, for EVERY slot-to-slot pair (plus the front door and the hall spots) at S / M / L.
// Zero wall crossings (doors excepted) and zero furniture crossings, except the cat's OWN furniture on its first leg
// (stepping out of its seat) and the target's furniture on its last leg (stepping into its seat).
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

/** tile → what blocks it: 'wall' | furniture id | null */
function blockMap(L) {
  const at = new Map();
  const inDoor = (x, y) => L.doors.some((d) => x >= d.rect[0] && x < d.rect[0] + d.rect[2] && y >= d.rect[1] && y < d.rect[1] + d.rect[3]);
  for (const w of L.walls) for (let y = w.rect[1]; y < w.rect[1] + w.rect[3]; y++) for (let x = w.rect[0]; x < w.rect[0] + w.rect[2]; x++) if (!inDoor(x, y)) at.set(`${x},${y}`, 'wall');
  for (const f of L.furniture) for (const b of f.block || []) for (let y = b[1]; y < b[1] + b[3]; y++) for (let x = b[0]; x < b[0] + b[2]; x++) at.set(`${x},${y}`, f.id);
  return at;
}

/** the tiles a real segment p→q touches (¼-unit samples + both side tiles at an exact diagonal corner + all 4 tiles
 *  around a sample that lies exactly on a tile corner) */
function segTiles(L, p, q) {
  const T = L.tile;
  const tile = (x, y) => [Math.floor(x / T), Math.floor(y / T)];
  const n = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) * 4));
  let prev = tile(p.x, p.y);
  const out = [prev];
  // v1.8.1: a sample exactly on a tile corner touches all 4 tiles (QA r20b: hall0→head0 / hall13→head3 at M grazed a wall)
  const corner = (x, y) => {
    const cx = Math.round(x / T);
    const cy = Math.round(y / T);
    if (Math.abs(x - cx * T) < 1e-6 && Math.abs(y - cy * T) < 1e-6) out.push([cx - 1, cy - 1], [cx, cy - 1], [cx - 1, cy], [cx, cy]);
  };
  corner(p.x, p.y);
  for (let i = 1; i <= n; i++) {
    const x = p.x + ((q.x - p.x) * i) / n;
    const y = p.y + ((q.y - p.y) * i) / n;
    corner(x, y);
    const t = tile(x, y);
    if (t[0] === prev[0] && t[1] === prev[1]) continue;
    if (t[0] !== prev[0] && t[1] !== prev[1]) out.push([t[0], prev[1]], [prev[0], t[1]]);
    out.push(t);
    prev = t;
  }
  return out;
}

/** a CLIMB slot (the cat tree perch, 49 px up a 64 px tree): the climb is drawn over the wall band behind the tree, so
 *  tiles inside the tree's own sprite box count as the tree (that leg is vertical, on the furniture — not a walk) */
const climbBox = (L, spot) => {
  const s = spot && spot.key && L.slots.find((x) => x.id === spot.key);
  if (!s || !s.climb) return null;
  const f = L.furniture.find((x) => x.id === s.furniture);
  const T = L.tile;
  return [Math.floor((f.x - f.ax) / T), Math.floor((f.y - f.ay) / T), Math.floor((f.x - f.ax + f.w - 1) / T), Math.floor((f.y - f.ay + f.h - 1) / T)];
};
const inBox = (b, x, y) => !!b && x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];

const ownPieces = (L, spot) => {
  if (!spot || !spot.key) return new Set();
  const s = L.slots.find((x) => x.id === spot.key);
  return new Set(s ? [s.furniture, s.secondary].filter(Boolean) : []);
};

function crossings(L, at, from, to, pts) {
  const poly = [from.pos, ...pts];
  const ownA = ownPieces(L, from);
  const ownB = ownPieces(L, to);
  const climbA = climbBox(L, from);
  const climbB = climbBox(L, to);
  const bad = [];
  for (let i = 1; i < poly.length; i++) {
    const first = i === 1;
    const last = i === poly.length - 1;
    for (const [x, y] of segTiles(L, poly[i - 1], poly[i])) {
      const what = at.get(`${x},${y}`);
      if (!what) continue;
      if ((first && inBox(climbA, x, y)) || (last && inBox(climbB, x, y))) continue;
      if (what !== 'wall' && ((first && ownA.has(what)) || (last && ownB.has(what)))) continue;
      bad.push(`${from.key}→${to.key} leg ${i}: ${what} at ${x},${y}`);
    }
  }
  return bad;
}

test('r20b: the REAL polyline (seat → waypoints → seat) of every slot-to-slot walk crosses no wall and no furniture (S/M/L)', () => {
  const O = loadWorld2();
  for (const s of SIZES) {
    const W = O.World2.get(s);
    const L = W.L;
    const at = blockMap(L);
    const spots = [W.DOOR, ...W.HALL, ...L.slots.map((x) => W.slotSpot(x.id))];
    const walls = [];
    const furn = [];
    let n = 0;
    for (const from of spots) {
      for (const to of spots) {
        if (from === to) continue;
        const pts = W.pathBetween(from, to);
        const last = pts[pts.length - 1];
        assert.deepEqual([last.x, last.y], [to.pos.x, to.pos.y], `${s} ${from.key}→${to.key} ends at the seat`);
        for (const b of crossings(L, at, from, to, pts)) (b.includes(': wall') ? walls : furn).push(b);
        n += 1;
      }
    }
    assert.ok(n > 300, `${s}: ${n} walks`);
    assert.deepEqual(walls, [], `${s}: walks through a wall`);
    assert.deepEqual(furn, [], `${s}: walks through furniture`);
  }
});

test('r20b: a boss leaves his desk BEHIND it (the approach tile) and comes back the same way — never through the desk', () => {
  const O = loadWorld2();
  for (const s of SIZES) {
    const W = O.World2.get(s);
    const L = W.L;
    const T = L.tile;
    const centre = (t) => ({ x: t[0] * T + T / 2, y: t[1] * T + T / 2 });
    for (const h of W.SEATS.head) {
      const desk = L.furniture.find((f) => f.id === h.furniture);
      const deskTiles = new Set();
      for (const b of desk.block) for (let y = b[1]; y < b[1] + b[3]; y++) for (let x = b[0]; x < b[0] + b[2]; x++) deskTiles.add(`${x},${y}`);
      const seatTile = `${Math.floor(h.pos.x / T)},${Math.floor(h.pos.y / T)}`;
      for (const to of [h.bed, h.deliver, W.DOOR, W.REST[0]]) {
        // leaving: the first waypoint is the desk's approach tile, the step there touches only the seat's own tile
        const out = W.pathBetween(h, to);
        assert.deepEqual([out[0].x, out[0].y], [centre(h.approach).x, centre(h.approach).y], `${s} ${h.key}→${to.key}: steps out to the approach tile`);
        for (const [x, y] of segTiles(L, h.pos, out[0])) if (deskTiles.has(`${x},${y}`)) assert.equal(`${x},${y}`, seatTile, `${s} ${h.key}: through the desk`);
        // coming back: the last tile before the seat is the same approach tile
        const back = W.pathBetween(to, h);
        const before = back[back.length - 2];
        assert.deepEqual([before.x, before.y], [centre(h.approach).x, centre(h.approach).y], `${s} ${to.key}→${h.key}: arrives via the approach tile`);
        for (const [x, y] of segTiles(L, before, h.pos)) if (deskTiles.has(`${x},${y}`)) assert.equal(`${x},${y}`, seatTile, `${s} ${h.key}: in through the desk`);
      }
      // the south-first nearest free tile is in FRONT of the desk: the old bug started the walk there
      assert.ok(h.approach[1] < desk.block[0][1], `${s} ${h.key}: approach is behind the desk`);
    }
  }
});

test('r20b: a cat on a free tile walks straight only where its real position sees the waypoint (door → office desks)', () => {
  const O = loadWorld2();
  const W = O.World2.get('l');
  const K = O.WorldKit;
  const g = K.buildGrid(W.L);
  for (const h of W.SEATS.head) {
    const pts = W.pathBetween(W.DOOR, h);
    assert.ok(K.segClear(W.L, g, W.DOOR.pos, pts[0]), `door → first waypoint is clear (${h.key})`);
  }
});

test('v1.8.1: no exact-corner graze at the office doors (M: hall0→head0, hall13→head3) — the walk keeps the door waypoint', () => {
  const O = loadWorld2();
  const K = O.WorldKit;
  for (const [s, pairs] of [['m', [['hall0', 'head0'], ['hall13', 'head3'], ['hall9', 'head2_bed']]], ['l', [['hall0', 'head0'], ['hall11', 'head3']]]]) {
    const W = O.World2.get(s);
    const g = K.buildGrid(W.L);
    const T = W.L.tile;
    const spot = (k) => [W.DOOR, ...W.HALL, ...W.L.slots.map((x) => W.slotSpot(x.id))].find((x) => x.key === k);
    // the old bug, directly: the straight hall → door-tile line passes exactly through the wall corner
    for (const [a, b] of pairs) {
      const from = spot(a);
      const to = spot(b);
      assert.ok(from && to, `${s} ${a} / ${b} exist`);
      const poly = [from.pos, ...W.pathBetween(from, to)];
      for (let i = 1; i < poly.length; i++) {
        for (const [x, y] of segTiles(W.L, poly[i - 1], poly[i])) {
          const inSeat = i === poly.length - 1;
          if (!inSeat) assert.ok(K.walkable(g, x, y), `${s} ${a}→${b} leg ${i} touches blocked ${x},${y}`);
        }
      }
      assert.ok(poly.length > 2, `${s} ${a}→${b}: walks via a waypoint, not one straight line`);
    }
    assert.equal(K.segClear(W.L, g, { x: 8 * T - T / 2, y: 8 * T + T / 2 }, { x: 8 * T + T / 2, y: 8 * T - T / 2 }), K.walkable(g, 7, 7) && K.walkable(g, 8, 7) && K.walkable(g, 7, 8) && K.walkable(g, 8, 8), `${s}: a diagonal through an exact corner needs all 4 tiles`);
  }
});

// ---- ⚠️ overflow work: no work loop in a bed / at the water cooler -------------------------------------------------
test('r20b overflow: a working cat with no station gets a spare desk / library table, else a bench or sofa to THINK on — never a bed, the cat tree or the cooler', () => {
  const O = loadWorld2();
  const K = O.WorldKit;
  for (const s of SIZES) {
    const L = O.World2.get(s).L;
    const byId = new Map(L.slots.map((x) => [x.id, x]));
    // all desks free: a coder's first pick is a coding desk (types), a researcher's a library table (reads)
    assert.equal(K.overflowCandidates(L, [], 'type')[0].activity, 'type');
    assert.equal(K.overflowCandidates(L, [], 'read')[0].activity, 'read');
    // every desk-like station taken: only benches / sofas, and the cat thinks there
    const allDesks = [...L.seats.dev, ...L.seats.research];
    const c = K.overflowCandidates(L, new Set(allDesks), 'type');
    assert.ok(c.length > 0, `${s}: a bench or sofa`);
    for (const x of c) {
      assert.equal(x.activity, 'think', `${s} ${x.id}`);
      assert.ok(['bench_sit', 'sit_sofa'].includes(byId.get(x.id).activity), `${s} ${x.id}: ${byId.get(x.id).activity}`);
    }
    // no candidate ever plays a work loop on a rest slot
    for (const taken of [[], allDesks.slice(1), allDesks]) {
      for (const x of K.overflowCandidates(L, taken, 'lab')) {
        if (K.isRestSlot(L, x.id)) assert.equal(x.activity, 'think', `${s} ${x.id}`);
        assert.ok(!['sleep_bed', 'perch', 'drink'].includes(byId.get(x.id).activity), `${s} ${x.id}`);
      }
    }
  }
});

test('r20b overflow wiring: office.js planSpot sends a station-less worker to overflowSpot (no plan.activity on a rest slot); doorOpen uses the layout door', () => {
  const src = fs.readFileSync(path.join(WEB, 'office.js'), 'utf8');
  const plan = src.slice(src.indexOf('function planSpot('), src.indexOf('function assignTargetsV2('));
  assert.match(plan, /return overflowSpot\(c, plan\.activity\)/);
  assert.match(plan, /WK\.overflowCandidates\(Wd\.L, claimedStations, want\)/);
  assert.doesNotMatch(plan, /activity: plan\.activity \|\| spot\.activity/, 'the old rest fallback typed in beds');
  assert.match(src, /Wd\.v2 \? Wd\.atFrontDoor\(c\.x, c\.y\)/);
  const O = loadWorld2();
  for (const s of SIZES) {
    const W = O.World2.get(s);
    const d = W.L.doors.find((x) => x.between.includes('garden'));
    assert.ok(W.atFrontDoor(W.DOOR.pos.x, W.DOOR.pos.y) || W.atFrontDoor((d.rect[0] + 1) * W.L.tile, d.rect[1] * W.L.tile + 8), `${s}: a cat in the doorway opens it`);
    assert.equal(W.atFrontDoor(W.DOOR.pos.x, W.DOOR.pos.y - 6 * W.L.tile), false, `${s}: far inside does not`);
  }
});

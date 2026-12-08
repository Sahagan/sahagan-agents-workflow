// r20 — the v2 office world: layout data (S/M/L), pathfinding, size selection + hysteresis, the interaction state
// machine, slot reservation, the deliver target, the server's seats per size, and the browser adapter (VM).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { OFFICE_DIR, rm } from './helpers.mjs';
import { assignSeats } from '../lib/seats.mjs';
import { createWorld, LAYOUTS, engineOf, worldFile } from '../lib/world.mjs';

const require = createRequire(import.meta.url);
const WEB = path.join(OFFICE_DIR, 'web');
const K = require(path.join(WEB, 'worldkit.js'));
const SIZES = ['s', 'm', 'l'];
const T0 = Date.parse('2026-12-02T05:00:00.000Z');
const MIN = 60000;

// cats.json interaction offsets (the approved cat pack): cat anchor = furniture anchor + offset
const CATS_OFFSETS = {
  sleep_bed: [0, -8], doze_desk: [0, -13], paint: [18, -8], read: [8, -15], lab: [26, -17], drink: [16, 1], perch: [5, -49], bench_sit: [0, -4], deliver: [-21, 2],
};
// sheets.json anchors of the pieces the cats interact with (the approved furniture pack)
const SHEET_ANCHORS = {
  boss_desk: [64, 32, 32, 30], bed_blue: [32, 32, 16, 30], basket_padded: [32, 32, 16, 30], cat_tree: [48, 64, 24, 62], dual_desk_code: [32, 32, 16, 30],
  easel_painting: [36, 48, 18, 46], qa_bench: [80, 42, 40, 40], reading_table: [64, 38, 32, 36], water_cooler: [20, 38, 10, 36], courtyard_bench: [40, 20, 20, 19],
};

// ---- 1. layout data ----------------------------------------------------------------------------------------------
test('layouts S/M/L validate: every seat reachable from the door, no overlapping furniture, no furniture in a wall, doors open', () => {
  for (const s of SIZES) assert.deepEqual(K.validateLayout(LAYOUTS[s]), [], s);
});

test('layouts follow the plan: offices 2/4/6 (desk + bed each), coding 4/8/12, lounge beds 4/8/12, cat tree only in L, QA+library combined only in S', () => {
  const want = { s: [2, 4, 4], m: [4, 8, 8], l: [6, 12, 12] };
  for (const s of SIZES) {
    const L = LAYOUTS[s];
    const [offices, desks, beds] = want[s];
    assert.equal(L.seats.head.length, offices, `${s} offices`);
    for (const h of L.seats.head) for (const k of ['desk', 'bed', 'deliver']) assert.ok(L.slots.find((x) => x.id === h[k]), `${s} ${k}`);
    assert.equal(Object.values(L.rooms).filter((r) => r.kind === 'office').length, offices);
    assert.equal(L.seats.dev.length, desks, `${s} desks`);
    assert.equal(L.slots.filter((x) => x.group === 'rest' && x.activity === 'sleep_bed').length, beds, `${s} lounge beds`);
    assert.equal(L.slots.some((x) => x.activity === 'perch'), s === 'l', `${s} cat tree`);
    assert.equal(!!L.rooms.library, s !== 's', `${s} library room`);
    assert.equal(!!L.rooms.qa.alsoLibrary, s === 's');
    for (const r of ['boss', 'hall', 'dev', 'courtyard', 'design', 'qa', 'lounge', 'entrance', 'garden']) assert.ok(L.rooms[r], `${s} ${r}`);
    assert.ok(L.furniture.some((f) => f.id === 'tree' && f.anim && f.anim.frames >= 6), 'the courtyard tree sways');
    assert.ok(L.lights.some((l) => l.kind === 'street_lamp') && L.lights.some((l) => l.kind === 'window_spill'), 'outdoor night lighting');
    // stations by room: dev desks type · art easels paint · library tables read · lab benches
    for (const id of L.seats.dev) assert.equal(L.slots.find((x) => x.id === id).activity, 'type');
    for (const id of L.seats.design) assert.equal(L.slots.find((x) => x.id === id).activity, 'paint');
    for (const id of L.seats.research) assert.equal(L.slots.find((x) => x.id === id).activity, 'read');
    for (const id of L.seats.qa) assert.equal(L.slots.find((x) => x.id === id).activity, 'lab');
    // the size grows to the right and down (straight orthographic walls: every wall is a whole-tile rect)
    for (const w of L.walls) assert.ok(w.rect.every((n) => Number.isInteger(n)) && (w.rect[2] === 1 || w.rect[3] === 1), 'one tile thick');
  }
  assert.ok(LAYOUTS.s.W < LAYOUTS.m.W && LAYOUTS.m.W < LAYOUTS.l.W);
});

test('placement: cats.json offsets and sheets.json anchors (the "tune" slots are flagged)', () => {
  for (const s of SIZES) {
    const L = LAYOUTS[s];
    const furn = new Map(L.furniture.map((f) => [f.id, f]));
    for (const f of L.furniture) {
      const a = SHEET_ANCHORS[f.sprite];
      if (a) assert.deepEqual([f.w, f.h, f.ax, f.ay], a, `${s} ${f.id}`);
    }
    for (const sl of L.slots) {
      const off = CATS_OFFSETS[sl.activity];
      if (!off || sl.note) continue;
      const f = furn.get(sl.furniture);
      assert.deepEqual([sl.x - f.x, sl.y - f.y], off, `${s} ${sl.id}`);
    }
    // foreground crops copied for the pieces a cat sits IN
    for (const sl of L.slots.filter((x) => ['sleep_bed', 'perch', 'bench_sit', 'read'].includes(x.activity))) assert.ok(sl.fg, `${s} ${sl.id} fg crop`);
  }
});

// ---- 2. pathfinding --------------------------------------------------------------------------------------------------
test('paths: every segment stays on walkable tiles (no walls, no furniture), through doors, and ends exactly at the seat', () => {
  for (const s of SIZES) {
    const L = LAYOUTS[s];
    const g = K.buildGrid(L);
    const targets = L.slots.filter((x) => x.approach);
    const froms = [L.door, ...targets.filter((_, i) => i % 3 === 0).map((x) => ({ x: x.x, y: x.y }))];
    let n = 0;
    for (const from of froms) {
      for (const to of targets.filter((_, i) => i % 2 === 0)) {
        const pts = K.findPath(L, from, to, to.climb ? null : to.approach);
        const last = pts[pts.length - 1];
        assert.deepEqual([last.x, last.y], [to.x, to.y]);
        // r20b: every REAL leg but the step out of the start seat / into the target seat: a clear line over walkable
        // tiles (the full seat → waypoint → seat check, own furniture excepted, is test/r20b-paths.test.mjs)
        const legs = [from, ...pts.slice(0, -1)];
        const startFree = K.walkable(g, ...K.tileOf(L, from));
        for (let i = startFree ? 1 : 2; i < legs.length; i++) assert.ok(K.segClear(L, g, legs[i - 1], legs[i]), `${s}: ${JSON.stringify(legs[i - 1])}→${JSON.stringify(legs[i])}`);
        const walk = [K.nearestWalkable(g, K.tileOf(L, from)), ...pts.slice(0, -1).map((p) => K.tileOf(L, p))];
        for (const t of walk) assert.ok(!g.wallAt[t[1] * g.cols + t[0]] || L.doors.some((d) => t[0] >= d.rect[0] && t[0] < d.rect[0] + d.rect[2] && t[1] >= d.rect[1] && t[1] < d.rect[1] + d.rect[3]), 'a wall tile is only crossed at a door');
        n += 1;
      }
    }
    assert.ok(n > 20);
  }
});

test('paths: a coder walks to ITS boss through doors (dev room → courtyard/hall → office door), cached', () => {
  const L = LAYOUTS.m;
  const g = K.buildGrid(L);
  const from = L.slots.find((x) => x.id === 'dev5');
  const to = L.slots.find((x) => x.id === L.seats.head[3].deliver);
  const pts = K.findPath(L, from, to, to.approach);
  const cells = [];
  let prev = K.nearestWalkable(g, K.tileOf(L, from));
  for (const p of pts.slice(0, -1)) {
    const t = K.tileOf(L, p);
    const a = K.astar(g, prev, t);
    cells.push(...a);
    prev = t;
  }
  const doorsHit = new Set();
  for (const [x, y] of cells) for (const d of L.doors) if (x >= d.rect[0] && x < d.rect[0] + d.rect[2] && y >= d.rect[1] && y < d.rect[1] + d.rect[3]) doorsHit.add(d.between.join('/'));
  assert.ok([...doorsHit].some((d) => d.startsWith('office3')), [...doorsHit].join(','));
  assert.ok([...doorsHit].some((d) => d.includes('dev')));
  const size = g.paths.size;
  K.findPath(L, from, to, to.approach);
  assert.equal(g.paths.size, size, 'the second lookup is a cache hit');
});

test('S → M → L: a cat keeps its room and relative spot (snapped to a free tile)', () => {
  for (const [a, b] of [['s', 'm'], ['m', 'l'], ['l', 's']]) {
    for (const id of ['dev1', 'des0', 'bed1', 'bench0', 'cooler']) {
      const sl = LAYOUTS[a].slots.find((x) => x.id === id);
      const p = K.mapPoint(LAYOUTS[a], LAYOUTS[b], { x: sl.x, y: sl.y });
      assert.equal(K.roomAt(LAYOUTS[b], p.x, p.y), K.roomAt(LAYOUTS[a], sl.x, sl.y), `${a}→${b} ${id}`);
      assert.ok(K.walkable(K.buildGrid(LAYOUTS[b]), ...K.tileOf(LAYOUTS[b], p)));
    }
  }
  // an office that does not exist in the smaller world → the suite hall
  const off = LAYOUTS.l.slots.find((x) => x.id === 'head5');
  assert.equal(K.roomAt(LAYOUTS.s, ...Object.values(K.mapPoint(LAYOUTS.l, LAYOUTS.s, off))), 'hall');
});

// ---- 3. size selection + hysteresis ------------------------------------------------------------------------------------
const D = (bosses, cats, working = 0) => ({ bosses, cats, working });
test('size: smallest fit, grows at once, shrinks only after shrinkAfterMinutes under the margin, config override', () => {
  const cfg = K.worldConfig({ shrinkAfterMinutes: 10, shrinkMargin: 2 });
  assert.equal(K.chooseSize(null, D(1, 3), T0, cfg).size, 's');
  assert.equal(K.chooseSize(null, D(3, 4), T0, cfg).size, 'm', 'three bosses do not fit S (2 offices)');
  assert.equal(K.chooseSize(null, D(1, 9), T0, cfg).size, 'm', 'nine cats');
  assert.equal(K.chooseSize(null, D(5, 9), T0, cfg).size, 'l');
  assert.equal(K.chooseSize(null, D(1, 3, 13), T0, cfg).size, 'l', 'more workers than M has stations');
  // grow immediately
  const g = K.chooseSize({ size: 's', lowSince: null }, D(1, 8), T0, cfg);
  assert.deepEqual([g.size, g.reason], ['m', 'grow']);
  // shrink: pending, then after 10 min
  let st = { size: 'm', lowSince: null };
  let r = K.chooseSize(st, D(1, 3), T0, cfg);
  assert.deepEqual([r.size, r.reason, r.lowSince], ['m', 'shrink-pending', T0]);
  r = K.chooseSize({ size: 'm', lowSince: r.lowSince }, D(1, 3), T0 + 9 * MIN, cfg);
  assert.equal(r.size, 'm');
  r = K.chooseSize({ size: 'm', lowSince: r.lowSince }, D(1, 3), T0 + 10 * MIN, cfg);
  assert.deepEqual([r.size, r.reason], ['s', 'shrink']);
  // inside the margin (S holds 7 cats; 6 is within the 2-cat margin) → no shrink at all
  r = K.chooseSize({ size: 'm', lowSince: null }, D(1, 6), T0, cfg);
  assert.deepEqual([r.size, r.reason, r.lowSince], ['m', 'hold', null]);
  // L → M (not straight to S) when the demand fits M with margin but not S
  r = K.chooseSize({ size: 'l', lowSince: T0 }, D(3, 8), T0 + 11 * MIN, cfg);
  assert.equal(r.size, 'm');
  // override
  assert.deepEqual(K.chooseSize({ size: 'm' }, D(6, 30), T0, K.worldConfig({ size: 's' })).size, 's');
  assert.equal(K.worldConfig({ size: 'xl', shrinkAfterMinutes: -3 }).size, 'auto');
  assert.equal(K.worldConfig({ shrinkAfterMinutes: -3 }).shrinkAfterMinutes, 10);
});

test('size: no flapping — demand bouncing around a threshold never shrinks before a full quiet spell', () => {
  const cfg = K.worldConfig({ shrinkAfterMinutes: 10, shrinkMargin: 2 });
  let st = { size: 's', lowSince: null };
  const sizes = [];
  // every minute for an hour: 8 cats (grows to M), then 3, 8, 3, … — a spike every 4 minutes
  for (let m = 0; m < 60; m++) {
    const d = m % 4 === 0 ? D(1, 8) : D(1, 3);
    const r = K.chooseSize(st, d, T0 + m * MIN, cfg);
    st = { size: r.size, lowSince: r.lowSince };
    sizes.push(r.size);
  }
  assert.ok(sizes.slice(1).every((x) => x === 'm'), sizes.join(''));
  // then quiet: shrinks exactly once, 10 minutes after the last spike
  const changes = [];
  for (let m = 60; m < 90; m++) {
    const r = K.chooseSize(st, D(1, 3), T0 + m * MIN, cfg);
    if (r.size !== st.size) changes.push(m);
    st = { size: r.size, lowSince: r.lowSince };
  }
  assert.deepEqual(changes, [67], 'the last spike was minute 56: the timer started at 57, so the shrink lands at 67');
});

test('size is persisted (.office/cache/world.json): a restart keeps the size and the pending shrink timer', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'office-r20-world-'));
  try {
    fs.mkdirSync(path.join(root, '.office', 'cache'), { recursive: true });
    const config = { world: { engine: 'v2', shrinkAfterMinutes: 10 } };
    const sessions = [1, 2, 3].map((i) => ({ sessionId: `s${i}`, agentId: `b${i}`, state: 'active', status: 'idle', lastActivityAt: new Date(T0 + i).toISOString() }));
    const agents = sessions.map((x) => ({ agentId: x.agentId, role: 'angpao', status: 'idle', sessionId: x.sessionId }));
    const roles = [{ id: 'angpao', room: 'head' }];
    const w1 = createWorld(root, config);
    const r1 = w1.seats({ agents, sessions, roles, now: T0 });
    assert.equal(r1.layout.world.size, 'm', 'three bosses → M');
    assert.equal(r1.seats.filter((x) => x.room === 'head').length, 3);
    assert.equal(JSON.parse(fs.readFileSync(worldFile(root), 'utf8')).size, 'm');
    // one session left: pending shrink; a "restart" (new selector) keeps M and the timer
    const one = { agents: agents.slice(0, 1), sessions: sessions.slice(0, 1), roles };
    assert.equal(w1.seats({ ...one, now: T0 + MIN }).layout.world.size, 'm');
    const w2 = createWorld(root, config);
    assert.equal(w2.current(), 'm');
    assert.equal(w2.seats({ ...one, now: T0 + 5 * MIN }).layout.world.size, 'm', 'no flap after a reload');
    const r3 = w2.seats({ ...one, now: T0 + 11 * MIN });
    assert.equal(r3.layout.world.size, 's');
    assert.equal(r3.layout.rooms.head, 2);
    // v1.9.0: the highrise world is the default engine; config world.engine "v2"/"classic" opt back out
    assert.equal(engineOf({}), 'highrise');
    assert.equal(engineOf({ world: { engine: 'v2' } }), 'v2');
    assert.equal(engineOf({ world: { engine: 'classic' } }), 'classic');
    assert.equal(createWorld(root, { world: { engine: 'classic' } }).seats(one).layout.world.engine, 'classic');
  } finally {
    rm(root);
  }
});

// ---- 4. seats per size ---------------------------------------------------------------------------------------------------
test('seats with v2 caps: offices per size, stations per room, a roaming cat takes a free station (no visitor seats)', () => {
  const caps = K.seatCaps(LAYOUTS.s);
  assert.deepEqual(caps, { head: 2, dev: 4, qa: 2, design: 2, research: 2 });
  const roles = [{ id: 'angpao', room: 'head' }, { id: 'phayu', room: 'dev' }, { id: 'timsum', room: 'design' }];
  const sessions = [1, 2, 3].map((i) => ({ sessionId: `s${i}`, agentId: `b${i}`, state: 'active', status: 'idle', lastActivityAt: new Date(T0 + i).toISOString() }));
  const agents = [
    ...sessions.map((x) => ({ agentId: x.agentId, role: 'angpao', status: 'idle', sessionId: x.sessionId })),
    { agentId: 'p1', role: 'phayu', status: 'working', sessionId: 's1', taskType: 'design', startedAt: new Date(T0).toISOString() },
  ];
  const r = assignSeats({ agents, sessions, roles, caps, now: T0 });
  assert.equal(r.seats.filter((x) => x.room === 'head').length, 2, 'S has two offices');
  assert.equal(r.seats.filter((x) => x.role === 'angpao' && x.room === 'living').length, 1, 'the third boss overflows (and the size grows)');
  const p = r.seats.find((x) => x.agentId === 'p1');
  assert.deepEqual([p.room, p.kind, p.reason], ['design', 'desk', 'task'], 'a design task → an easel in the art studio');
  assert.deepEqual(r.layout.visitors, { dev: 0, qa: 0, design: 0, research: 0 });
});

// ---- 5. interaction state machine -----------------------------------------------------------------------------------------
test('planCat: agent state → place + activity', () => {
  const cfg = K.worldConfig({ dozeAfterSeconds: 15, bedAfterMinutes: 3 });
  const P = (a) => K.planCat(a, cfg);
  // workers by room
  assert.deepEqual(P({ status: 'working', pose: 'work', room: 'dev' }), { place: 'station', activity: 'type' });
  assert.deepEqual(P({ status: 'working', pose: 'laptop', room: 'design' }), { place: 'station', activity: 'paint' });
  assert.deepEqual(P({ status: 'thinking', pose: 'work', room: 'research' }), { place: 'station', activity: 'read' });
  assert.deepEqual(P({ status: 'working', pose: 'work', room: 'qa' }), { place: 'station', activity: 'lab' });
  assert.deepEqual(P({ status: 'working', pose: 'laptop', room: 'living' }), { place: 'rest', activity: 'type' }, 'overflow: a laptop in the lounge');
  // off duty → a rest slot (its furniture decides)
  assert.deepEqual(P({ status: 'done', pose: 'nap', room: 'living' }), { place: 'rest', activity: null });
  assert.deepEqual(P({ status: 'idle', pose: 'idle', room: 'dev' }), { place: 'rest', activity: null });
  // the boss: works at the desk, idles, dozes, then sleeps on ITS office bed
  assert.deepEqual(P({ boss: true, status: 'working', pose: 'work' }), { place: 'desk', activity: 'type' });
  assert.deepEqual(P({ boss: true, status: 'thinking', pose: 'work' }), { place: 'desk', activity: 'think' });
  assert.deepEqual(P({ boss: true, status: 'idle', pose: 'idle', idleMs: 5000 }), { place: 'desk', activity: 'idle' });
  assert.deepEqual(P({ boss: true, status: 'idle', pose: 'idle', idleMs: 16000 }), { place: 'desk', activity: 'doze_desk' });
  assert.deepEqual(P({ boss: true, status: 'idle', pose: 'sleep-desk', idleMs: 0 }), { place: 'desk', activity: 'doze_desk' }, 'paused session');
  assert.deepEqual(P({ boss: true, status: 'idle', pose: 'idle', idleMs: 3 * MIN }), { place: 'bed', activity: 'sleep_bed' });
  // wake → stretch
  assert.equal(K.wakeAnim('sleep_bed', 'type'), 'stretch');
  assert.equal(K.wakeAnim('doze_desk', 'idle'), 'stretch');
  assert.equal(K.wakeAnim('perch', 'paint'), 'stretch');
  assert.equal(K.wakeAnim('sleep_bed', 'doze_desk'), null);
  assert.equal(K.wakeAnim('type', 'lab'), null);
  assert.equal(K.wakeAnim(null, 'type'), null);
});

// ---- 6. slot reservation --------------------------------------------------------------------------------------------------
test('SlotBook: never two cats on one slot, stable random picks, release and retain', () => {
  const b = new K.SlotBook();
  assert.equal(b.reserve('a', 'bed0'), true);
  assert.equal(b.reserve('b', 'bed0'), false, 'taken');
  assert.equal(b.ownerOf('bed0'), 'a');
  assert.equal(b.reserve('a', 'bed1'), true, 'moving releases the old one');
  assert.equal(b.ownerOf('bed0'), null);
  const ids = LAYOUTS.l.rest;
  const first = new K.SlotBook().pick('cat-x', ids);
  assert.equal(new K.SlotBook().pick('cat-x', ids), first, 'the same cat picks the same slot every time');
  // 18 cats on 18 L rest slots: all different; the 19th gets nothing
  const book = new K.SlotBook();
  const got = Array.from({ length: ids.length }, (_, i) => book.pick(`c${i}`, ids));
  assert.equal(new Set(got).size, ids.length);
  assert.equal(book.pick('c-extra', ids), null);
  // spread: the picks are not just "the first free slot" in order
  const spread = new K.SlotBook();
  const p3 = ['x1', 'x2', 'x3'].map((c) => ids.indexOf(spread.pick(c, ids)));
  assert.notDeepEqual(p3, [0, 1, 2]);
  // keeps its slot while it is a candidate; retain drops the gone cats
  assert.equal(book.pick('c0', ids), got[0]);
  book.retain(['c0', 'c1']);
  assert.equal(book.ownerOf(got[2]), null);
  assert.equal(book.ownerOf(got[1]), 'c1');
  // prefer: the sofa last
  const sofaLast = new K.SlotBook().pick('z', ids, (k) => (k.startsWith('sofa') ? 1 : 0));
  assert.ok(!sofaLast.startsWith('sofa'));
});

// ---- 7. deliver target ----------------------------------------------------------------------------------------------------
test('deliverTarget: the report goes to the deliver slot of the cat\'s OWN orchestrator', () => {
  const L = LAYOUTS.m;
  const bosses = [{ id: 'b1', sessionId: 's1', seatIndex: 0 }, { id: 'b2', sessionId: 's2', seatIndex: 2 }, { id: 'b3', sessionId: 's3', seatIndex: 3 }];
  assert.deepEqual(K.deliverTarget(L, { sessionId: 's2' }, bosses), { boss: 'b2', own: true, slot: L.seats.head[2].deliver });
  assert.deepEqual(K.deliverTarget(L, { sessionId: 's3' }, bosses), { boss: 'b3', own: true, slot: L.seats.head[3].deliver });
  assert.equal(K.deliverTarget(L, { sessionId: 'gone' }, bosses).own, false, 'own boss not in the office → another one');
  assert.equal(K.deliverTarget(L, { sessionId: 's1' }, []), null);
  // the deliver spot sits in front of that office's desk, inside that office
  for (let i = 0; i < L.seats.head.length; i++) {
    const d = L.slots.find((x) => x.id === L.seats.head[i].deliver);
    assert.equal(K.roomAt(L, d.x, d.y), `office${i}`);
    assert.equal(d.facing, 'right');
  }
});

// ---- 8. the browser adapter (VM) ----------------------------------------------------------------------------------------------
const loadWorld2 = () => {
  const ctx = { console, Math, JSON, Map, Set, WeakMap, Uint8Array, Int32Array, Float64Array, Number, Object, Array, String };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['worldkit.js', 'layouts/s.js', 'layouts/m.js', 'layouts/l.js', 'world2.js']) vm.runInContext(fs.readFileSync(path.join(WEB, f), 'utf8'), ctx, { filename: f });
  return ctx.Office;
};
test('world2: the World API on v2 data (seats, deliver front, beds, paths) and the z-order rules', () => {
  const O = loadWorld2();
  for (const s of SIZES) {
    const W = O.World2.get(s);
    assert.equal(W.v2, true);
    assert.equal(W.W, LAYOUTS[s].W);
    assert.equal(W.SEATS.head.length, LAYOUTS[s].seats.head.length);
    const h0 = W.spotFor('head', 0);
    assert.equal(h0.kind, 'desk');
    assert.ok(h0.front && h0.deliver && h0.bed, 'boss desk → front (hand-in), deliver, bed');
    assert.equal(W.spotFor('dev', 1).activity, 'type');
    assert.equal(W.spotFor('design', 0).facing, 'left');
    const p = W.pathBetween(W.DOOR, h0.bed);
    assert.deepEqual([p[p.length - 1].x, p[p.length - 1].y], [h0.bed.pos.x, h0.bed.pos.y]);
    assert.ok(W.LABELS.every(([k]) => W.ROOMS[k] && W.ROOMS[k].labelKey));
    // z-order: a sleeper is drawn over its bed, under the bed's foreground crop; a boss / tester sits behind its desk;
    // r20 art: a coder sits IN FRONT of its dual desk (monitors face the viewer), its chair back in front of it
    const z = new Map(W.FURNITURE.map((f) => [f.id, f.y]));
    for (const sl of LAYOUTS[s].slots) {
      if (sl.fg && !sl.climb) {
        assert.ok(z.get(sl.furniture) < sl.y, `${s} ${sl.id}: furniture behind the sitter`);
        assert.ok(z.get(`${sl.furniture}#fg`) > sl.y, `${s} ${sl.id}: crop in front`);
      }
      if (['doze_desk', 'lab'].includes(sl.activity) || sl.activity === 'boss_desk') assert.ok(z.get(sl.furniture) > sl.y, `${s} ${sl.id}: desk in front`);
      if (sl.activity === 'type') {
        assert.ok(z.get(sl.furniture) < sl.y, `${s} ${sl.id}: coder in front of the desk`);
        assert.equal(sl.facing, 'up', `${s} ${sl.id}: seen from behind`);
      }
    }
    // secondary pieces: the easel stool behind the painter, the microscope in front of the tester
    for (const sl of LAYOUTS[s].slots.filter((x) => x.secondary)) {
      const f = LAYOUTS[s].furniture.find((x) => x.id === sl.secondary);
      if (f.sprite === 'studio_stool') assert.ok(z.get(f.id) < sl.y);
      if (f.sprite === 'microscope') assert.ok(z.get(f.id) > sl.y);
      if (f.sprite === 'office_chair_north') assert.ok(z.get(f.id) > sl.y, `${s} ${sl.id}: chair back in front of the coder`);
    }
  }
  assert.equal(O.World2.get('xl'), null);
});

test('wiring: the v2 scripts load before office.js; office.js swaps the world from layout.world; generators stay out of the package', () => {
  const html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
  assert.match(html, /<script src="worldkit\.js"><\/script>[\s\S]*<script src="layouts\/s\.js"><\/script>[\s\S]*<script src="world2\.js"><\/script>[\s\S]*<script src="office\.js"><\/script>/);
  const office = fs.readFileSync(path.join(WEB, 'office.js'), 'utf8');
  assert.match(office, /applyWorld\(layout && layout\.world\)/);
  const pkg = JSON.parse(fs.readFileSync(path.join(OFFICE_DIR, '..', '..', 'package.json'), 'utf8'));
  assert.ok(pkg.files.includes('!template/office/tools/**'), 'tools/ (sprite + layout generators) excluded');
});

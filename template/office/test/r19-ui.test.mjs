// r19 UI polish (ติ่มซำ): click gestures at human speed, the camera's safe margin, the done → report route (no lounge
// detour), the multi-desk boss room, and the "All cats" monitor model. Browser scripts run in a vm with tiny stubs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const WEB = process.env.OFFICE_WEB || fileURLToPath(new URL('../web', import.meta.url));
const require = createRequire(import.meta.url);
const G = require(path.join(WEB, 'gesture.js'));
const C = require(path.join(WEB, 'camera.js'));

/* ---------------- 1. click / double-click at human speed (r18 QA blocker) ---------------- */
test('a double-click 300–450 ms apart opens the cat the FIRST click hit, even after the camera moved', () => {
  for (const gap of [120, 300, 350, 400, 450]) {
    const m = G.createTapMemory();
    const t0 = 10_000;
    assert.equal(m.click(t0, 'phayu-1', 1), 'phayu-1', 'click 1 hits the cat');
    // the follow-zoom moved the camera: a re-hit-test at the 2nd click would find empty floor (null) or another cat
    assert.equal(m.click(t0 + gap, null, 2), 'phayu-1', `click 2 at +${gap} ms reuses the first cat`);
    assert.equal(m.dbl(t0 + gap + 2), 'phayu-1', `dblclick at +${gap} ms opens the first cat (no zoom)`);
  }
});
test('a double-click on empty floor still zooms; stale memory never opens a cat', () => {
  const m = G.createTapMemory();
  m.click(0, null, 1);
  assert.equal(m.click(300, null, 2), null);
  assert.equal(m.dbl(302), null, 'empty floor → null → the caller zooms in');
  const m2 = G.createTapMemory();
  m2.click(0, 'angpao', 1);
  assert.equal(m2.dbl(G.DBL_MS + 50), null, 'outside the window: not a double-click on that cat');
  // a fresh single click after a double is a new first click
  m2.click(5000, 'taifoon', 1);
  assert.equal(m2.click(5400, 'bonus', 2), 'taifoon');
  assert.equal(m2.dbl(5401), 'taifoon');
  assert.equal(m2.dbl(5402), null, 'the memory is consumed once');
});

/* ---------------- 2. camera safe margin + exact max zoom ---------------- */
test('camera pad: the view may scroll past the bottom-right edge by the controls width (default unchanged)', () => {
  const world = { W: 384, H: 208 };
  const view = { w: 800, h: 450 };
  const S = 6; // zoomed: 133 × 75 units on screen
  const far = { S, cx: 999, cy: 999 };
  const plain = C.clampCenter(far, view, world);
  assert.equal(plain.cx, world.W - view.w / 2 / S);
  const pad = { r: 120, b: 60 };
  const padded = C.clampCenter(far, view, world, pad);
  assert.ok(Math.abs(padded.cx - (plain.cx + 120 / S)) < 1e-9, 'right margin');
  assert.ok(Math.abs(padded.cy - (plain.cy + 60 / S)) < 1e-9, 'bottom margin');
  // the far corner (a cat in the library's bottom-right) now lands left of a 120 px control column
  const sx = C.worldToScreen(padded, view, world.W - 4, world.H - 4).x;
  assert.ok(sx <= view.w - 120 + 4 * S, 'the corner cat is clear of the controls: ' + sx);
  // a whole-office (letterboxed) axis is still centred
  assert.equal(C.clampCenter({ S: 1, cx: 0, cy: 0 }, view, world, pad).cx, world.W / 2);
  // panBy / zoomAt carry the pad
  assert.ok(C.panBy(padded, -500, 0, view, world, pad).cx <= padded.cx + 1e-9);
  assert.equal(C.panBy(plain, -500, 0, view, world).cx, plain.cx);
});

/* ---------------- 3. the scene: done → report → nap (vm) ---------------- */
function loadScene({ reduced = false } = {}) {
  let clock = 0;
  const timers = [];
  const ctx = {
    console, Math, Object, Number, Array, String, Map, Set, JSON, Date, Promise, Error, Boolean, Symbol, Infinity, NaN,
    performance: { now: () => clock },
    setTimeout: (fn, ms) => (timers.push({ at: clock + (ms || 0), fn }), timers.length),
    clearTimeout: () => {},
    requestAnimationFrame: () => 0,
  };
  ctx.window = ctx;
  ctx.Office = {
    t: (k) => k, roleName: (r) => r, engineLabel: (e) => e, truncate: (s) => s, srvText: (s) => s,
    ROLES: { angpao: { room: 'head' }, phayu: { room: 'dev' }, taifoon: { room: 'qa' } },
    ROLE_ORDER: ['angpao', 'phayu', 'taifoon'],
    STATUS: {},
    Sprites: { cats: { phayu: { bw: 16, bh: 20, frames: {} } }, badges: {}, index: [] },
    Sheets: { has: () => false },
    isViewer: () => true,
  };
  vm.createContext(ctx);
  for (const f of ['world.js', 'camera.js', 'gesture.js', 'seats.js', 'office.js']) vm.runInContext(fs.readFileSync(path.join(WEB, f), 'utf8'), ctx, { filename: f });
  const O = ctx.Office;
  O.Scene.setReducedMotion(reduced);
  const run = (ms, step = 40, onTick) => {
    const end = clock + ms;
    while (clock < end) {
      clock += step;
      for (const t of timers.splice(0)) (t.at <= clock ? t.fn() : timers.push(t));
      O.Scene.debugTick(clock);
      if (onTick) onTick(O.Scene.debugCats(), clock);
    }
  };
  return { O, run, now: () => clock };
}
const STATE = (phayuStatus, phayuSeat) => ({
  now: new Date(0).toISOString(),
  agents: [
    { agentId: 'a0', role: 'angpao', engine: 'claude', status: 'idle', sessionId: 's1' },
    { agentId: 'p1', role: 'phayu', engine: 'claude', status: phayuStatus, sessionId: 's1', parentAgentId: 'a0' },
  ],
  sessions: [{ sessionId: 's1', agentId: 'a0', engine: 'claude', state: 'active', status: 'idle', source: 'vscode', title: 'x' }],
  seats: [
    // this session's อั่งเปา sits at a FRONT-ROW boss desk (index 1) — the route must still go straight there
    { key: 'session:s1', agentId: 'a0', sessionId: 's1', role: 'angpao', room: 'head', index: 1, kind: 'desk', pose: 'idle' },
    Object.assign({ key: 'p1', agentId: 'p1', sessionId: 's1', role: 'phayu' }, phayuSeat),
  ],
  layout: { rooms: { head: 4 }, livingRows: 1 },
});
const AT_DESK = { room: 'dev', index: 0, kind: 'desk', pose: 'work' };
const NAPPING = { room: 'living', index: 0, kind: 'sofa', pose: 'nap' };

test('done → report: desk → its own อั่งเปา (corridor only, no lounge detour) → hand in → THEN the nap seat', () => {
  const { O, run } = loadScene();
  O.Scene.setOffice(STATE('working', AT_DESK)); // first state: everyone placed instantly
  run(200);
  assert.equal(O.Scene.debugCats().p1.loc, 'dev0');
  O.Scene.setOffice(STATE('done', NAPPING)); // finished: the server already gives it the sofa
  const trail = [];
  const stages = [];
  run(30_000, 40, (cats) => {
    const p = cats.p1;
    trail.push({ x: p.x, y: p.y, errand: p.errand, anim: p.anim });
    if (stages[stages.length - 1] !== p.errand) stages.push(p.errand);
  });
  assert.deepEqual(stages, ['go', 'talk', 'back', null], 'go to the boss → talk → back → done');
  const W = O.World;
  const front = W.BOSS_DESKS[1].front;
  const firstTalk = trail.findIndex((p) => p.errand === 'talk');
  const before = trail.slice(0, firstTalk);
  const lounge = before.filter((p) => W.roomAt(p.x, p.y) === 'lounge' || p.y >= W.ROOMS.lounge.y);
  assert.deepEqual(lounge, [], 'never enters the living room before the report');
  assert.deepEqual([trail[firstTalk].x, trail[firstTalk].y], [front.x, front.y], "hands in at its own อั่งเปา's desk (front-row desk 1)");
  // no circling: x only moves toward the boss room once the cat leaves its room (monotone along the corridor)
  const lane = before.filter((p) => p.y === W.LANE);
  for (let i = 1; i < lane.length; i++) assert.ok(lane[i].x <= lane[i - 1].x, 'corridor walk heads straight west');
  assert.deepEqual(trail.filter((p) => p.errand === 'talk' && p.anim === 'sleep'), [], 'awake while it hands the report in');
  // and only then the nap seat
  const end = O.Scene.debugCats().p1;
  assert.equal(end.loc, 'sofa0');
  assert.equal(end.errand, null);
  assert.equal(end.pose, 'nap');
});

test('done → report with reduced motion: no walk at all — straight to the nap seat', () => {
  const { O, run } = loadScene({ reduced: true });
  O.Scene.setOffice(STATE('working', AT_DESK));
  run(100);
  O.Scene.setOffice(STATE('done', NAPPING));
  const p = O.Scene.debugCats().p1;
  assert.equal(p.errand, null);
  assert.equal(p.loc, 'sofa0');
  assert.equal(p.walking, false);
});

test('an idle อั่งเปา dozes at ANY boss desk (owner: keep the sleeping-at-desk animation)', () => {
  const { O, run } = loadScene();
  O.Scene.setOffice(STATE('working', AT_DESK));
  run(1000);
  assert.notEqual(O.Scene.debugCats()['session:s1'].anim, 'sleep', 'awake right after it sat down');
  run(16_000);
  const boss = O.Scene.debugCats()['session:s1'];
  assert.equal(boss.loc, 'head1', 'a secondary (front-row) desk');
  assert.equal(boss.anim, 'sleep');
});

/* ---------------- 4. the boss room (world.js) + the browser seat port ---------------- */
test('boss room: 6 desks with distinct seats, hand-in spots inside the room, only the configured ones drawn', () => {
  const { O } = loadScene();
  const W = O.World;
  assert.equal(W.BOSS_DESKS.length, 6);
  const seats = W.SEATS.head;
  for (let i = 0; i < 6; i++) {
    assert.equal(W.spotFor('head', i, 'desk'), seats[i]);
    assert.equal(W.roomAt(seats[i].pos.x, seats[i].pos.y), 'head');
    assert.equal(W.roomAt(seats[i].front.x, seats[i].front.y), 'head', 'hand-in spot ' + i);
    for (let j = 0; j < i; j++) {
      const a = seats[i].pos;
      const b = seats[j].pos;
      assert.ok(Math.abs(a.x - b.x) >= 18 || Math.abs(a.y - b.y) >= 22, `desks ${j} and ${i} are not on top of each other`);
    }
  }
  assert.equal(W.setBossSeats(6), true);
  assert.equal(W.bossSeats(), 6);
  assert.equal(W.setBossSeats(99), false, 'clamped to 6 (unchanged)');
  assert.equal(W.setBossSeats(0), true);
  assert.equal(W.bossSeats(), 1);
});

test('browser seat port (mock / old servers): 1–6 sessions get stable boss desks, the rest overflow', () => {
  const { O } = loadScene();
  const ses = (i) => ({ sessionId: 's' + i, agentId: 'a' + i, engine: 'claude', state: i === 2 ? 'paused' : 'active', status: 'idle', updatedAt: new Date(1000 * (10 - i)).toISOString() });
  for (const n of [1, 2, 4, 6]) {
    const sessions = Array.from({ length: n }, (_, i) => ses(i));
    const r = O.assignSeats({ sessions, agents: [], roles: [], bossSeats: 4 });
    const head = r.seats.filter((x) => x.room === 'head');
    assert.equal(head.length, Math.min(n, 4), n + ' sessions → desks');
    assert.equal(r.seats.filter((x) => x.room === 'living').length, Math.max(0, n - 4), 'overflow to the living room');
    assert.equal(r.layout.rooms.head, 4);
    assert.equal(new Set(head.map((x) => x.index)).size, head.length, 'one session per desk');
    if (n >= 3) assert.equal(r.seats.find((x) => x.sessionId === 's2').pose, 'sleep-desk', 'a paused session dozes at its desk');
    // stable: a newer event on another session does not shuffle desks
    sessions[n - 1].updatedAt = new Date(99_000).toISOString();
    const r2 = O.assignSeats({ sessions, agents: [], roles: [], bossSeats: 4, prev: r.seats });
    for (const x of r2.seats.filter((y) => y.room === 'head')) assert.equal(x.index, r.seats.find((y) => y.key === x.key).index, 'seat kept: ' + x.key);
  }
  const six = O.assignSeats({ sessions: Array.from({ length: 6 }, (_, i) => ses(i)), agents: [], roles: [], bossSeats: 6 });
  assert.equal(six.seats.filter((x) => x.room === 'head').length, 6);
});

/* ---------------- 5. the "All cats" monitor model ---------------- */
function loadMonitor() {
  const ctx = { console, Math, Object, Number, Array, String, Map, Set, JSON, Date, setInterval: () => 0, clearInterval: () => {} };
  ctx.window = ctx;
  ctx.Office = { t: (k) => k };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(WEB, 'monitor.js'), 'utf8'), ctx);
  const M = ctx.Office.Monitor;
  const J = (x) => JSON.parse(JSON.stringify(x)); // plain objects (the vm has its own Array realm)
  return { model: (st, f) => J(M.model(st, f)) };
}
test('monitor: one row per cat on the map, grouped under its session, children indented, working first, filters', () => {
  const M = loadMonitor();
  const iso = (s) => new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString();
  const agents = [
    { agentId: 'a1', role: 'angpao', engine: 'claude', status: 'idle', sessionId: 's1', since: iso(1) },
    { agentId: 'p1', role: 'phayu', engine: 'claude', status: 'idle', sessionId: 's1', parentAgentId: 'a1', since: iso(2) },
    { agentId: 'p2', role: 'phayu', engine: 'claude', status: 'working', sessionId: 's1', parentAgentId: 'p1', index: 2, activity: 'Bash npm test', since: iso(3) },
    { agentId: 't1', role: 'taifoon', engine: 'codex', status: 'waiting', sessionId: 's1', parentAgentId: 'a1', since: iso(4) },
    { agentId: 'a2', role: 'angpao', engine: 'codex', status: 'working', sessionId: 's2', since: iso(5) },
    { agentId: 'b1', role: 'bonus', engine: 'codex', status: 'error', sessionId: 's2', parentAgentId: 'a2', since: iso(6) },
    { agentId: 'x1', role: 'kanom', engine: 'claude', status: 'done', sessionId: null, since: iso(7) },
    { agentId: 'gone', role: 'timsum', engine: 'claude', status: 'done', sessionId: 's1' }, // not on the map → not listed
  ];
  const sessions = [
    { sessionId: 's1', agentId: 'a1', engine: 'claude', source: 'vscode', state: 'active', title: 'Plan' },
    { sessionId: 's2', agentId: 'a2', engine: 'codex', source: 'codex', state: 'active', title: 'Lint' },
  ];
  const seat = (key, agentId, sessionId, role) => ({ key, agentId, sessionId, role, room: 'dev', index: 0 });
  const seats = [
    seat('session:s1', 'a1', 's1', 'angpao'), seat('p1', 'p1', 's1', 'phayu'), seat('p2', 'p2', 's1', 'phayu'), seat('t1', 't1', 's1', 'taifoon'),
    seat('session:s2', 'a2', 's2', 'angpao'), seat('b1', 'b1', 's2', 'bonus'), seat('x1', 'x1', null, 'kanom'),
  ];
  const st = { agents, sessions, seats };
  const m = M.model(st, {});
  assert.equal(m.total, 7);
  // s2 has a working orchestrator (best rank) → first; "no session" last
  assert.deepEqual(m.groups.map((g) => g.sessionId), ['s2', 's1', null]);
  const g1 = m.groups[1];
  assert.equal(g1.rows[0].catId, 'session:s1', 'the orchestrator heads its group');
  assert.equal(g1.rows[0].orchestrator, true);
  assert.equal(g1.rows[0].source, 'vscode', 'a row carries the source of its session');
  // tree order: พายุ (idle) keeps its working child right under it; siblings working-first (t1 waiting before p1 idle)
  assert.deepEqual(g1.rows.slice(1).map((r) => r.agentId), ['t1', 'p1', 'p2'], 'siblings waiting → idle, child under its parent');
  assert.equal(g1.rows.find((r) => r.agentId === 'p2').depth, 2, 'a child of a child is indented twice');
  assert.equal(g1.rows.find((r) => r.agentId === 't1').depth, 1);
  // filters
  const codex = M.model(st, { engine: 'codex' });
  assert.deepEqual(codex.groups.flatMap((g) => g.rows.filter((r) => !r.context).map((r) => r.agentId)).sort(), ['a2', 'b1', 't1']);
  assert.equal(codex.groups.find((g) => g.sessionId === 's1').rows[0].context, true, 'a filtered-out orchestrator still heads (dimmed)');
  const err = M.model(st, { state: 'error' });
  assert.equal(err.shown, 1);
  assert.equal(M.model(st, { state: 'working', engine: 'claude' }).shown, 1);
  // a long list stays one row per cat
  const many = { agents: [], sessions: [sessions[0]], seats: [] };
  for (let i = 0; i < 18; i++) {
    many.agents.push({ agentId: 'c' + i, role: 'phayu', engine: i % 2 ? 'codex' : 'claude', status: i % 3 ? 'working' : 'idle', sessionId: 's1', index: i + 1 });
    many.seats.push(seat('c' + i, 'c' + i, 's1', 'phayu'));
  }
  const big = M.model(many, {});
  assert.equal(big.total, 18);
  assert.equal(big.groups[0].rows.length, 18);
  const order = big.groups[0].rows.map((r) => r.bucket);
  assert.ok(order.indexOf('idle') > order.lastIndexOf('working'), 'working rows first');
});

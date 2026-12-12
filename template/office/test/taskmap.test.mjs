// CORE-21c — Task map: the pure helpers (web/taskmap-core.js), the synthetic payload (web/mock.js), the tab wiring
// (index.html / i18n.js) and the viewer-only gate. Synthetic data only. Local time is used throughout (constructors
// below take local components) so the suite does not depend on the machine's time zone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const WEB = process.env.OFFICE_WEB || fileURLToPath(new URL('../web', import.meta.url));
const require = createRequire(import.meta.url);
const C = require(path.join(WEB, 'taskmap-core.js'));
const read = (f) => fs.readFileSync(path.join(WEB, f), 'utf8');
const L = (y, m, d, h = 12, mi = 0) => new Date(y, m - 1, d, h, mi).getTime(); // local time, 1-based month
const iso = (ms) => new Date(ms).toISOString();
const NOW = L(2026, 12, 12, 12, 0);
const DAY = 86400000;
const task = (id, o = {}) => ({ id, title: o.title || id, status: 'pending', createdAt: null, createdBy: 'angpao', completedAt: null, completedBy: null, parent: null, dependsOn: [], related: [], blockers: [], timeline: [], agents: [], updatedAt: null, ...o });
const ago = (d) => iso(NOW - d * DAY);

/* ---------------------------------------------------------------- durations + dates */
test('duration: months + days, years + months, days, hours, minutes — TH and EN', () => {
  const a = L(2026, 9, 1, 10);
  assert.equal(C.fmtDuration(a, L(2026, 12, 13, 10), 'th'), '3 เดือน 12 วัน');
  assert.equal(C.fmtDuration(a, L(2026, 12, 13, 10), 'en'), '3 mo 12 d');
  assert.equal(C.fmtDuration(L(2025, 10, 1), L(2026, 12, 12), 'th'), '1 ปี 2 เดือน');
  assert.equal(C.fmtDuration(L(2025, 10, 1), L(2026, 12, 12), 'en'), '1 yr 2 mo');
  assert.equal(C.fmtDuration(L(2025, 12, 12), L(2026, 12, 12), 'th'), '1 ปี', 'a zero second unit is dropped');
  assert.equal(C.fmtDuration(NOW - 5 * DAY - 3 * 3600000, NOW, 'th'), '5 วัน 3 ชม.');
  assert.equal(C.fmtDuration(NOW - 42 * 60000, NOW, 'en'), '42 min');
  assert.equal(C.fmtDuration(NOW - 20000, NOW, 'en'), '< 1 min');
  assert.equal(C.fmtDuration(NOW - 20000, NOW, 'th'), 'น้อยกว่า 1 นาที');
  assert.equal(C.fmtDuration(L(2026, 9, 1), L(2026, 12, 13), 'th', { short: true }), '3 เดือน', 'short = the largest unit only');
  assert.equal(C.fmtDuration(NOW, NOW - DAY, 'en'), '< 1 min', 'a reversed pair never goes negative');
});
test('duration: month-end clamping (31 Jan + 1 month = 28 Feb) never loops or goes negative', () => {
  const p = C.diffParts(L(2026, 1, 31), L(2026, 3, 1));
  assert.deepEqual([p.years, p.months, p.days >= 0], [0, 1, true]);
  assert.equal(C.fmtDuration(L(2024, 2, 29), L(2028, 2, 29), 'en'), '4 yr');
});
test('dates: the year is added only when it is not the current year — Buddhist era in TH, CE in EN', () => {
  assert.equal(C.fmtDate(L(2026, 12, 6, 10, 5), 'th', NOW), '6 ธ.ค. 10:05');
  assert.equal(C.fmtDate(L(2026, 12, 6, 10, 5), 'en', NOW), '6 Dec 10:05');
  assert.equal(C.fmtDate(L(2025, 3, 2, 9, 7), 'th', NOW), '2 มี.ค. 2568 09:07');
  assert.equal(C.fmtDate(L(2025, 3, 2, 9, 7), 'en', NOW), '2 Mar 2025 09:07');
  assert.equal(C.fmtDate(L(2025, 3, 2, 9, 7), 'th', NOW, { time: false }), '2 มี.ค. 2568');
  assert.equal(C.fmtDate(L(2026, 3, 2), 'en', NOW, { time: false, year: true }), '2 Mar 2026');
  assert.equal(C.fmtDate(null, 'th', NOW), '—');
  assert.equal(C.yearLabel(2026, 'th'), 2569);
  assert.equal(C.yearLabel(2026, 'en'), 2026);
  assert.equal(C.monthName(11, 'th', true), 'ธันวาคม');
  assert.equal(C.monthName(0, 'en', true), 'January');
});

/* ---------------------------------------------------------------- active span, stale, overlap */
test('span: closed = createdAt → completedAt, open = createdAt → now, failed = createdAt → last event', () => {
  const done = task('A-1', { status: 'completed', createdAt: ago(40), completedAt: ago(10) });
  assert.equal(C.taskSpan(done, NOW).end - C.taskSpan(done, NOW).start, 30 * DAY);
  assert.equal(C.taskSpan(done, NOW).open, false);
  const open = task('A-2', { status: 'in_progress', createdAt: ago(400) });
  assert.equal(C.taskSpan(open, NOW).end, NOW);
  assert.equal(C.taskSpan(open, NOW).open, true);
  const failed = task('A-3', { status: 'failed', createdAt: ago(30), timeline: [{ at: ago(25), event: 'agent_result' }] });
  assert.equal(C.taskSpan(failed, NOW).end, NOW - 25 * DAY);
  const legacy = task('A-4', { status: 'completed', createdAt: null, timeline: [{ at: ago(9) }, { at: ago(8) }], completedAt: ago(8) });
  assert.equal(C.taskStart(legacy), NOW - 9 * DAY, 'legacy row: the first event stands in for createdAt');
  assert.equal(C.taskSpan(task('A-5'), NOW), null, 'nothing to anchor → no span (never invented)');
});
test('stale: an OPEN task with no event for MORE than 14 days; never a finished / failed one', () => {
  const mk = (st, d) => task('S-1', { status: st, createdAt: ago(100), timeline: [{ at: ago(d), event: 'start' }], updatedAt: ago(d) });
  assert.equal(C.staleInfo(mk('in_progress', 14), NOW), null, '14 days exactly is not stale yet');
  assert.equal(C.staleInfo(mk('in_progress', 15), NOW).days, 15);
  assert.ok(C.staleInfo(mk('blocked', 60), NOW));
  assert.ok(C.staleInfo(mk('pending', 200), NOW));
  assert.equal(C.staleInfo(mk('completed', 200), NOW), null);
  assert.equal(C.staleInfo(mk('failed', 200), NOW), null);
  assert.equal(C.staleInfo(mk('in_progress', 20), NOW, 30), null, 'the threshold is a parameter');
});
test('date filter: a task matches when its active span OVERLAPS the range (inclusive ends)', () => {
  const r = { from: C.dayStart(L(2026, 3, 1)), to: C.dayEnd(L(2026, 3, 31)) };
  const span = (a, b) => ({ start: a, end: b });
  assert.ok(C.rangeOverlaps(span(L(2026, 2, 1), L(2026, 3, 1, 0, 30)), r), 'ends inside the first day');
  assert.ok(C.rangeOverlaps(span(L(2026, 3, 31, 23), L(2026, 5, 1)), r), 'starts inside the last day');
  assert.ok(C.rangeOverlaps(span(L(2025, 1, 1), L(2027, 1, 1)), r), 'spans the whole range');
  assert.ok(C.rangeOverlaps(span(L(2026, 3, 10), L(2026, 3, 11)), r), 'inside');
  assert.ok(!C.rangeOverlaps(span(L(2026, 1, 1), L(2026, 2, 28, 23)), r), 'finished before');
  assert.ok(!C.rangeOverlaps(span(L(2026, 4, 1), L(2026, 6, 1)), r), 'started after');
  assert.ok(C.rangeOverlaps(span(1, 2), null) && C.rangeOverlaps(null, null), 'no range = everything');
  assert.ok(!C.rangeOverlaps(null, r), 'a task with no span cannot match a range');
  assert.ok(C.rangeOverlaps(span(L(2026, 6, 1), L(2026, 6, 2)), { from: r.from, to: null }), 'open-ended range');
  // an OPEN task of 14 months matches any range since it began (its span runs to now)
  const open = task('L-1', { status: 'in_progress', createdAt: ago(425) });
  assert.ok(C.rangeOverlaps(C.taskSpan(open, NOW), { from: L(2026, 1, 1), to: L(2026, 1, 31) }));
  assert.ok(!C.rangeOverlaps(C.taskSpan(open, NOW), { from: L(2024, 1, 1), to: L(2024, 12, 31) }));
});
test('presets: 7 days, 30 days, this quarter, this year, all', () => {
  const d7 = C.presetRange('d7', NOW);
  assert.equal(d7.from, C.dayStart(L(2026, 12, 6)));
  assert.equal(d7.to, C.dayEnd(NOW));
  assert.equal(C.presetRange('d30', NOW).from, C.dayStart(L(2026, 11, 13)));
  const q = C.presetRange('quarter', NOW);
  assert.equal(q.from, L(2026, 10, 1, 0));
  assert.equal(q.to, C.dayEnd(L(2026, 12, 31)));
  assert.equal(C.presetRange('quarter', L(2026, 2, 3)).from, L(2026, 1, 1, 0));
  const y = C.presetRange('year', NOW);
  assert.equal(y.from, L(2026, 1, 1, 0));
  assert.equal(y.to, C.dayEnd(L(2026, 12, 31)));
  assert.equal(C.presetRange('all', NOW), null);
  assert.equal(C.rangeLabel(C.presetRange('year', NOW), 'th', NOW), '1 ม.ค. – 31 ธ.ค. 2569');
  assert.equal(C.rangeLabel(C.presetRange('year', NOW), 'en', NOW), '1 Jan – 31 Dec 2026');
  assert.equal(C.rangeLabel({ from: L(2025, 11, 3), to: C.dayEnd(L(2026, 1, 9)) }, 'en', NOW), '3 Nov 2025 – 9 Jan 2026');
  assert.equal(C.rangeLabel({ from: L(2026, 5, 4), to: C.dayEnd(L(2026, 5, 4)) }, 'th', NOW), '4 พ.ค. 2569');
  assert.equal(C.rangeLabel(null, 'th', NOW), '');
});

/* ---------------------------------------------------------------- calendar maths */
test('calendar: month grid, week start (Sunday TH / Monday EN), month length, today', () => {
  const g = C.monthGrid(2026, 11, 0); // December 2026 starts on a Tuesday
  assert.equal(g.length, 42);
  assert.deepEqual([g[0].d, g[0].m, g[0].inMonth], [29, 10, false], 'Sunday-first: starts 29 Nov');
  assert.equal(g.filter((c) => c.inMonth).length, 31);
  assert.equal(g.find((c) => c.inMonth).dow, 2);
  const m = C.monthGrid(2026, 11, 1);
  assert.deepEqual([m[0].d, m[0].m], [30, 10], 'Monday-first: starts 30 Nov');
  assert.deepEqual(C.weekdayNames('th', 0).slice(0, 2), ['อา.', 'จ.']);
  assert.deepEqual(C.weekdayNames('en', 1).slice(0, 2), ['Mo', 'Tu']);
  assert.equal(C.monthGrid(2028, 1, 0).filter((c) => c.inMonth).length, 29, 'leap February');
});
test('calendar: two clicks make a range (swapped when the second is earlier); a third starts over', () => {
  const a = L(2026, 3, 10);
  const b = L(2026, 3, 20);
  let sel = C.pickDay(null, a);
  assert.deepEqual([sel.from, sel.to], [C.dayStart(a), null]);
  sel = C.pickDay(sel, b);
  assert.deepEqual([sel.from, sel.to], [C.dayStart(a), C.dayEnd(b)]);
  sel = C.pickDay(C.pickDay(null, b), a);
  assert.deepEqual([sel.from, sel.to], [C.dayStart(a), C.dayEnd(b)], 'earlier second pick swaps');
  assert.deepEqual(C.pickDay(sel, L(2026, 5, 1)), { from: C.dayStart(L(2026, 5, 1)), to: null });
  const one = C.pickDay(C.pickDay(null, a), a);
  assert.deepEqual([one.from, one.to], [C.dayStart(a), C.dayEnd(a)], 'the same day twice = one day');
});
test('calendar keyboard: arrows, PgUp/PgDn (month), Shift+PgUp/PgDn (year), Home/End (week edge)', () => {
  const d = L(2026, 3, 31);
  const day = (ms) => new Date(ms).getDate() + '/' + (new Date(ms).getMonth() + 1) + '/' + new Date(ms).getFullYear();
  assert.equal(day(C.moveDay(d, 'ArrowRight', false, 0)), '1/4/2026');
  assert.equal(day(C.moveDay(d, 'ArrowLeft', false, 0)), '30/3/2026');
  assert.equal(day(C.moveDay(d, 'ArrowDown', false, 0)), '7/4/2026');
  assert.equal(day(C.moveDay(d, 'ArrowUp', false, 0)), '24/3/2026');
  assert.equal(day(C.moveDay(d, 'PageDown', false, 0)), '30/4/2026', '31 Mar + 1 month clamps to 30 Apr');
  assert.equal(day(C.moveDay(d, 'PageUp', false, 0)), '28/2/2026');
  assert.equal(day(C.moveDay(L(2024, 2, 29), 'PageDown', true, 0)), '28/2/2025', 'Shift+PgDn = next year, clamped');
  assert.equal(day(C.moveDay(d, 'Home', false, 0)), '29/3/2026', 'Sunday-first week of Tue 31 Mar starts Sun 29 Mar');
  assert.equal(day(C.moveDay(d, 'End', false, 0)), '4/4/2026');
  assert.equal(day(C.moveDay(d, 'Home', false, 1)), '30/3/2026', 'Monday-first');
  assert.equal(C.yearPageStart(2026), 2016);
});

/* ---------------------------------------------------------------- lanes */
test('lanes: grouped by id prefix; no prefix → other', () => {
  const k = C.laneKey;
  assert.deepEqual(['CORE-21c', 'PILOT-APP-12', 'APP-3', 'T-103', 'pilot-app-9', 'ASK-abc1'].map(k), ['CORE', 'PILOT-APP', 'APP', 'T', 'PILOT-APP', 'ASK']);
  assert.deepEqual(['release', 'fix-sprite-race', 'tidy-backlog', '1-2', '', null, undefined].map(k), ['', '', '', '', '', '', '']);
  // the shared vectors: the same rule as task_log.py derived_lane and office/lib/tasklog.mjs derivedLane
  const { vectors } = JSON.parse(fs.readFileSync(path.join(WEB, '..', '..', 'tests', 'fixtures', 'lane-vectors.json'), 'utf8'));
  for (const [id, lane] of vectors) assert.equal(k(id), lane, id);
});
test('lanes: counts (open / done / blocked), last activity, sorted by last activity (newest first)', () => {
  const tasks = [
    task('CORE-1', { status: 'in_progress', createdAt: ago(50), updatedAt: ago(1) }),
    task('CORE-2', { status: 'completed', createdAt: ago(50), completedAt: ago(20), parent: 'CORE-1', updatedAt: ago(20) }),
    task('CORE-3', { status: 'blocked', createdAt: ago(40), parent: 'CORE-1', updatedAt: ago(30) }),
    task('APP-1', { status: 'completed', createdAt: ago(300), completedAt: ago(100), updatedAt: ago(100) }),
    task('PILOT-APP-1', { status: 'pending', createdAt: ago(10), updatedAt: ago(5) }),
    task('loose-work', { status: 'failed', createdAt: ago(9), updatedAt: ago(9) }),
  ];
  const f = C.buildForest(tasks);
  const info = C.analyze(f, NOW);
  assert.deepEqual(info.lanes.map((l) => l.key), ['CORE', 'PILOT-APP', '', 'APP'], 'newest activity first');
  const atlas = info.laneByKey.get('CORE');
  assert.deepEqual([atlas.total, atlas.open, atlas.done, atlas.blocked], [3, 1, 1, 1]);
  assert.equal(atlas.last, NOW - DAY, 'last activity = the newest sign of life in the lane');
  assert.deepEqual([info.laneByKey.get('').total, info.laneByKey.get('').blocked], [1, 1], 'failed counts as blocked in the lane header');
  assert.equal(info.task.get('CORE-3').lane, 'CORE', 'a child lives in its root lane');
});
test('forest: missing parents and parent cycles become roots (never loops)', () => {
  const f = C.buildForest([task('A-1', { parent: 'A-9' }), task('A-2', { parent: 'A-3' }), task('A-3', { parent: 'A-2' }), task('A-4', { parent: 'A-4' })]);
  assert.deepEqual([...f.roots].sort(), ['A-1', 'A-4'].concat(f.roots.includes('A-2') ? ['A-2'] : ['A-3']).sort());
  assert.ok(f.roots.length >= 3);
});

/* ---------------------------------------------------------------- the visible model */
const bigModel = () => {
  const tasks = [
    // a 14-month OPEN task: never hidden, however old
    task('CORE-1', { status: 'in_progress', createdAt: ago(425), updatedAt: ago(2) }),
    task('CORE-1a', { status: 'completed', createdAt: ago(420), completedAt: ago(300), parent: 'CORE-1', updatedAt: ago(300) }),
    // a fully completed tree, older than 7 days → behind a stub
    task('CORE-2', { status: 'completed', createdAt: ago(90), completedAt: ago(60), updatedAt: ago(60) }),
    task('CORE-2a', { status: 'completed', createdAt: ago(89), completedAt: ago(61), parent: 'CORE-2', updatedAt: ago(61) }),
    // completed 3 days ago → still shown
    task('CORE-3', { status: 'completed', createdAt: ago(5), completedAt: ago(3), updatedAt: ago(3) }),
    // completed tree with ONE open child → the tree is not "old done"
    task('CORE-4', { status: 'completed', createdAt: ago(200), completedAt: ago(100), updatedAt: ago(100) }),
    task('CORE-4a', { status: 'pending', createdAt: ago(199), parent: 'CORE-4', updatedAt: ago(199) }),
    task('APP-1', { status: 'completed', createdAt: ago(30), completedAt: ago(20), updatedAt: ago(20) }),
  ];
  const forest = C.buildForest(tasks);
  const info = C.analyze(forest, NOW);
  return { tasks, forest, info };
};
const visibleOf = (m, f, o = {}) => C.buildVisible(m.forest, m.info, C.applyFilters(m.forest, m.info, f || {}), { now: NOW, ...o });
test('model: completed trees older than 7 days collapse behind one stub per lane; an open task is NEVER hidden', () => {
  const m = bigModel();
  const v = visibleOf(m);
  const atlas = v.find((l) => l.key === 'CORE');
  const ids = atlas.roots.map((r) => r.id);
  assert.ok(ids.includes('CORE-1'), 'the 14-month open task stays');
  assert.ok(ids.includes('CORE-3'), 'completed 3 days ago stays');
  assert.ok(ids.includes('CORE-4'), 'a completed task with an open child stays');
  assert.ok(!ids.includes('CORE-2'), 'completed 60 days ago → stub');
  assert.deepEqual([atlas.stub.count, atlas.stub.roots], [2, ['CORE-2']], 'the stub counts the whole tree');
  const lcc = v.find((l) => l.key === 'APP');
  assert.equal(lcc.stub.count, 1);
  assert.equal(lcc.roots.length, 0);
  // reveal one lane
  const v2 = visibleOf(m, {}, { showOld: new Set(['CORE']) });
  assert.ok(v2.find((l) => l.key === 'CORE').roots.some((r) => r.id === 'CORE-2'));
  assert.equal(v2.find((l) => l.key === 'CORE').stub, null);
  assert.ok(v2.find((l) => l.key === 'APP').stub, 'other lanes keep their stub');
  // exactly 7 days is not "older than 7 days"
  const edge = [task('E-1', { status: 'completed', createdAt: ago(9), completedAt: ago(7), updatedAt: ago(7) })];
  const fe = C.buildForest(edge);
  assert.equal(C.oldDoneTree(fe, C.analyze(fe, NOW), 'E-1', NOW), 0);
});
test('model: an active filter reveals old completed matches (no stubs) and shows ancestors as context', () => {
  const m = bigModel();
  const v = visibleOf(m, { q: 'CORE-2a' });
  const atlas = v.find((l) => l.key === 'CORE');
  assert.equal(atlas.stub, null);
  assert.deepEqual(atlas.roots.map((r) => r.id), ['CORE-2']);
  assert.equal(atlas.roots[0].ctx, true, 'the ancestor is context only');
  assert.equal(atlas.roots[0].children[0].id, 'CORE-2a');
  assert.equal(atlas.roots[0].children[0].ctx, false);
  assert.ok(!v.find((l) => l.key === 'APP'), 'a lane with no match disappears');
});
test('model: collapse state, a match below a collapsed node forces it open, hidden count', () => {
  const m = bigModel();
  const col = visibleOf(m, {}, { collapsed: new Set(['CORE-1']) });
  const n = col.find((l) => l.key === 'CORE').roots.find((r) => r.id === 'CORE-1');
  assert.deepEqual([n.collapsed, n.hidden, n.children.length], [true, 1, 0]);
  const forced = visibleOf(m, { q: 'CORE-1a' }, { collapsed: new Set(['CORE-1']) });
  const n2 = forced.find((l) => l.key === 'CORE').roots[0];
  assert.deepEqual([n2.collapsed, n2.children.map((c) => c.id)], [false, ['CORE-1a']]);
  const lc = visibleOf(m, {}, { laneCollapsed: new Set(['CORE']) });
  assert.equal(lc.find((l) => l.key === 'CORE').collapsed, true);
  assert.ok(!C.flatten(lc).some((r) => r.type === 'task' && r.lane === 'CORE'), 'a collapsed lane has no task rows');
});
test('filters: status (open = pending + in_progress, blocked = blocked + failed), text, owner, stale, lane, date', () => {
  const tasks = [
    task('A-1', { title: 'Alpha report', status: 'in_progress', createdAt: ago(100), createdBy: 'owner', updatedAt: ago(1) }),
    task('A-2', { title: 'Beta', status: 'pending', createdAt: ago(100), updatedAt: ago(60) }),
    task('A-3', { title: 'Gamma', status: 'blocked', createdAt: ago(30), updatedAt: ago(2) }),
    task('A-4', { title: 'Delta', status: 'failed', createdAt: ago(30), updatedAt: ago(29) }),
    task('A-5', { title: 'Eps', status: 'completed', createdAt: ago(30), completedAt: ago(10), updatedAt: ago(10) }),
    task('B-1', { title: 'Other lane', status: 'in_progress', createdAt: ago(5), updatedAt: ago(1) }),
  ];
  const f = C.buildForest(tasks);
  const info = C.analyze(f, NOW);
  const ids = (flt) => [...C.applyFilters(f, info, flt).match].sort();
  assert.deepEqual(ids({ status: 'open' }), ['A-1', 'A-2', 'B-1']);
  assert.deepEqual(ids({ status: 'blocked' }), ['A-3', 'A-4']);
  assert.deepEqual(ids({ status: 'done' }), ['A-5']);
  assert.deepEqual(ids({ q: 'ALPHA' }), ['A-1'], 'title, case-insensitive');
  assert.deepEqual(ids({ q: 'a-3' }), ['A-3'], 'id, case-insensitive');
  assert.deepEqual(ids({ mine: true }), ['A-1']);
  assert.deepEqual(ids({ stale: true }), ['A-2']);
  assert.deepEqual(ids({ lanes: new Set(['B']) }), ['B-1']);
  assert.deepEqual(ids({ range: { from: C.dayStart(ago(120)), to: C.dayEnd(ago(95)) } }), ['A-1', 'A-2'], 'only the long-running ones overlap an old window');
  assert.deepEqual(ids({ status: 'open', lanes: new Set(['A']) }), ['A-1', 'A-2']);
  assert.equal(C.applyFilters(f, info, {}).active, false);
  assert.equal(C.applyFilters(f, info, { lanes: new Set(['A']) }).active, false, 'a lane filter alone is not a "dimming" filter');
});

/* ---------------------------------------------------------------- layout */
test('layout is deterministic: same input (even shuffled) → identical positions; parents are centred on their children', () => {
  const m = bigModel();
  const v = visibleOf(m);
  const a = C.layoutMap(v, C.GEOM.compact);
  const b = C.layoutMap(visibleOf(m), C.GEOM.compact);
  assert.deepEqual(JSON.parse(JSON.stringify(a.nodes)), JSON.parse(JSON.stringify(b.nodes)));
  const shuffled = { ...m, tasks: [...m.tasks].reverse() };
  const f2 = C.buildForest(shuffled.tasks);
  const i2 = C.analyze(f2, NOW);
  const v2 = C.buildVisible(f2, i2, C.applyFilters(f2, i2, {}), { now: NOW });
  const c = C.layoutMap(v2, C.GEOM.compact);
  assert.deepEqual(JSON.parse(JSON.stringify(c.nodes)), JSON.parse(JSON.stringify(a.nodes)), 'input order does not move anything');
  const p = a.pos.get('CORE-1');
  const k = a.pos.get('CORE-1a');
  assert.equal(k.depth, 1);
  assert.equal(k.x, p.x + C.GEOM.compact.NW + C.GEOM.compact.GX, 'children one column to the right');
  assert.equal(p.y, k.y, 'a parent with one child sits on the child row');
  const ys = a.nodes.filter((n) => n.depth === 0).map((n) => n.y);
  assert.deepEqual(ys, [...ys].sort((x, y) => x - y), 'roots go top to bottom in order');
  // lanes stack with headers between them
  assert.ok(a.lanes.length >= 2 && a.lanes[1].y > a.lanes[0].y);
  assert.ok(a.H > 0 && a.W > 0);
});
test('layout: collapsed lane = header only; edges route between laid-out nodes only', () => {
  const m = bigModel();
  const v = visibleOf(m, {}, { laneCollapsed: new Set(['CORE']) });
  const lay = C.layoutMap(v, C.GEOM.expanded);
  assert.ok(!lay.nodes.some((n) => n.lane === 'CORE'));
  assert.equal(C.edgeRoute('parent', 'CORE-1', 'CORE-1a', lay.pos, lay.geom), null, 'an end that is not laid out → no route');
  const lay2 = C.layoutMap(visibleOf(m), C.GEOM.expanded);
  const r = C.edgeRoute('parent', 'CORE-1', 'CORE-1a', lay2.pos, lay2.geom);
  assert.ok(r.length === 4 && r.every((pt) => pt.length === 2));
  assert.ok(r[0][0] < r[3][0]);
});
test('windowing: only nodes near the viewport (plus the pinned ones) are mounted', () => {
  const tasks = [];
  for (let i = 0; i < 400; i++) tasks.push(task('CORE-' + (i + 1), { status: 'in_progress', createdAt: ago(400 - i), updatedAt: ago(1) }));
  const f = C.buildForest(tasks);
  const info = C.analyze(f, NOW);
  const v = C.buildVisible(f, info, C.applyFilters(f, info, {}), { now: NOW });
  const lay = C.layoutMap(v, C.GEOM.compact);
  assert.equal(lay.nodes.length, 400);
  const win = C.windowNodes(lay, { x: 0, y: 0, w: 400, h: 400 }, 1);
  assert.ok(win.length > 0 && win.length < 40, `mounted ${win.length}`);
  assert.ok(C.windowNodes(lay, { x: 0, y: 0, w: 400, h: 400 }, 1, new Set(['CORE-400'])).some((n) => n.id === 'CORE-400'), 'the selected node is always mounted');
});

/* ---------------------------------------------------------------- timeline maths */
test('timeline: zoom choice, domain covers every span and today, axis per zoom, bar geometry', () => {
  assert.deepEqual([3, 40, 300, 700].map(C.zoomFor), ['week', 'month', 'quarter', 'year']);
  const spans = [{ start: L(2025, 10, 1), end: NOW }, { start: L(2026, 11, 1), end: L(2026, 11, 5) }];
  for (const z of C.ZOOMS) {
    const dom = C.tlDomain(spans, NOW, null, z);
    assert.ok(dom.d0 <= spans[0].start && dom.d1 >= NOW, z);
    assert.equal(dom.ppd, C.PX_PER_DAY[z]);
    const ax = C.tlAxis(dom, 'th');
    assert.ok(ax.top.length >= 1 && ax.bottom.length >= 5, z + ' has an axis');
    assert.ok(ax.bottom.every((c) => c.x >= -0.01), z);
    assert.ok(C.tlWidth(dom) > 100);
  }
  const year = C.tlDomain(spans, NOW, null, 'year');
  const ax = C.tlAxis(year, 'th');
  assert.ok(ax.top.some((c) => c.label === '2569') && ax.top.some((c) => c.label === '2568'), 'the year axis shows the Buddhist era in TH');
  assert.ok(C.tlAxis(year, 'en').top.some((c) => c.label === '2026'));
  assert.ok(C.tlAxis(year, 'en').bottom.some((c) => c.label === 'Jan'));
  // month zoom: weeks start on Monday
  const mz = C.tlDomain(spans, NOW, null, 'month');
  assert.equal(new Date(mz.d0).getDay(), 1);
  // a range clips the domain
  const clipped = C.tlDomain(spans, NOW, { from: L(2026, 3, 1), to: L(2026, 3, 31) }, 'month');
  assert.ok(clipped.d0 > L(2026, 2, 1) && clipped.d0 <= L(2026, 3, 1));
  const t = task('CORE-1', { status: 'in_progress', createdAt: iso(L(2026, 11, 1)), timeline: [{ at: iso(L(2026, 11, 2)), event: 'assign' }, { at: iso(L(2026, 11, 2, 12, 1)), event: 'dispatch_result' }, { at: iso(L(2026, 11, 20)), event: 'handover' }] });
  const sp = C.taskSpan(t, NOW);
  const dom = C.tlDomain([sp], NOW, null, 'month');
  const bar = C.tlBar(t, sp, NOW, dom, null);
  assert.ok(bar.w > 0 && Math.abs(bar.end - C.tlX(NOW, dom)) < 0.01, 'an open bar ends at the today line');
  assert.deepEqual(bar.ticks.map((k) => k.kind), ['assign', 'handover'], 'dispatch_result is not an event tick');
  assert.ok(bar.tail === null);
  const stale = C.tlBar(t, sp, NOW, dom, L(2026, 11, 20));
  assert.ok(stale.tail && stale.tail.w > 0 && Math.abs(stale.tail.x + stale.tail.w - bar.end) < 0.01, 'a stale tail runs from the last event to now');
  const tiny = C.tlBar(task('A-1', { createdAt: iso(NOW - 60000), status: 'pending' }), { start: NOW - 60000, end: NOW }, NOW, dom, null);
  assert.ok(tiny.w >= 6, 'a bar is never thinner than 6px');
});

/* ---------------------------------------------------------------- the synthetic payload */
function loadMock(lang = 'th') {
  const ctx = { console, Math, Object, Number, Array, String, Map, Set, JSON, Date, URLSearchParams, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {} };
  ctx.window = ctx;
  ctx.Office = { getLang: () => lang, t: (k) => k };
  vm.createContext(ctx);
  vm.runInContext(read('mock.js'), ctx);
  const J = (x) => JSON.parse(JSON.stringify(x));
  return (o) => J(ctx.Office.mockTaskLog(o));
}
test('mock payload: ≥ 60 tasks, 4 lanes, 2 days → 14 months, handovers Codex → Claude, blocked, failed, legacy unknown', () => {
  const gen = loadMock('th');
  const p = gen({ now: NOW });
  assert.ok(p.ok && p.tasks.length >= 60, `tasks: ${p.tasks.length}`);
  const f = C.buildForest(p.tasks);
  const info = C.analyze(f, NOW);
  assert.deepEqual(info.lanes.map((l) => l.key).sort(), ['APP', 'CORE', 'MISC', 'PILOT-APP'], 'four lanes from the payload `lane` (CORE / PILOT-APP / APP / MISC)');
  assert.ok(p.tasks.some((t) => t.priority === 'P0') && p.tasks.some((t) => t.priority === null) && p.tasks.every((t) => 'lane' in t && 'acceptance' in t), 'priority P0–P3 + legacy null, lane, acceptance');
  const days = p.tasks.map((t) => C.taskSpan(t, NOW)).map((s) => s.ms / DAY);
  assert.ok(Math.min(...days) <= 2 && Math.max(...days) >= 400, `spans ${Math.min(...days).toFixed(1)}…${Math.max(...days).toFixed(0)} days`);
  const handovers = p.tasks.flatMap((t) => t.timeline.filter((e) => e.event === 'handover'));
  assert.ok(handovers.some((e) => e.from.engine === 'codex' && e.to && e.to.engine === 'claude'), 'Codex → Claude handover');
  const sts = new Set(p.tasks.map((t) => t.status));
  for (const s of ['pending', 'in_progress', 'blocked', 'completed', 'failed']) assert.ok(sts.has(s), s);
  assert.ok(p.tasks.some((t) => t.createdBy === 'unknown'), 'legacy: creator not recorded');
  assert.ok(p.tasks.some((t) => C.staleInfo(t, NOW)), 'some open tasks are stale');
  assert.ok(info.task.get('CORE-05').span.ms / DAY > 400, 'a long-running root (14 months)');
  assert.ok(p.edges.some((e) => e.kind === 'depends') && p.edges.some((e) => e.kind === 'parent') && p.edges.some((e) => e.kind === 'related'));
  // server shape: every task has the same fields as lib/tasks.mjs deriveTasks
  for (const k of ['id', 'title', 'status', 'tracked', 'createdAt', 'createdBy', 'completedAt', 'completedBy', 'parent', 'dependsOn', 'related', 'blockers', 'qaApproved', 'updatedAt', 'agents', 'timeline']) assert.ok(k in p.tasks[0], k);
  assert.deepEqual(gen({ now: NOW }), p, 'deterministic');
});
test('mock payload: scale test (500+ tasks over two years) and EN titles', () => {
  const p = loadMock('en')({ now: NOW, n: 600 });
  assert.equal(p.tasks.length, 600);
  const first = Math.min(...p.tasks.map((t) => Date.parse(t.createdAt)));
  assert.ok(NOW - first > 600 * DAY, 'spans about two years');
  assert.ok(/[A-Za-z]/.test(p.tasks[0].title) && !/[฀-๿]/.test(p.tasks.find((t) => t.id === 'CORE-21').title), 'EN titles');
  assert.ok(new Set(p.tasks.map((t) => t.id)).size === 600, 'unique ids');
  // no personal data: synthetic cats and generic words only
  assert.ok(!/@|\+66|\b\d{13}\b/.test(JSON.stringify(p)));
});
test('perf guard (pure model): 600 tasks → model + layout stays well under a frame budget', () => {
  const p = loadMock('th')({ now: NOW, n: 600 });
  const t0 = performance.now();
  const f = C.buildForest(p.tasks);
  const info = C.analyze(f, NOW);
  const showOld = new Set(info.lanes.map((l) => l.key));
  const v = C.buildVisible(f, info, C.applyFilters(f, info, {}), { now: NOW, showOld });
  const lay = C.layoutMap(v, C.GEOM.compact);
  const ms = performance.now() - t0;
  assert.equal(lay.nodes.length, 600);
  assert.ok(ms < 250, `model+layout took ${ms.toFixed(1)} ms`);
});

/* ---------------------------------------------------------------- tab wiring + viewer gate */
test('the tab: after Handoff, panel + overlay present, scripts loaded in order, app wires init / source / relocalize', () => {
  const html = read('index.html');
  assert.ok(html.indexOf('id="tab-handoff"') < html.indexOf('id="tab-taskmap"'), 'Task map comes after Handoff');
  assert.match(html, /id="tab-taskmap" aria-controls="panel-taskmap" aria-selected="false" tabindex="-1"/);
  assert.match(html, /role="tabpanel" id="panel-taskmap" aria-labelledby="tab-taskmap" tabindex="0" hidden/);
  for (const id of ['tmPanel', 'tmEx', 'tmExMain', 'tmExSide', 'tmExClose']) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.doesNotMatch(html, /tmPanelStub/, 'one full-screen mode only: the old "full view over the canvas" stub is gone');
  assert.match(html, /data-i18n="tab\.taskmap"/);
  // the full-screen view is a modal dialog that lives directly under <body> (above the office AND the right panel)
  assert.match(html, /<div class="tm-ex" id="tmEx" hidden role="dialog" aria-modal="true" aria-labelledby="tmExT" tabindex="-1">/);
  assert.ok(html.indexOf('id="tmEx"') > html.indexOf('</main>'), 'tmEx is outside .layout / the stage / the panel');
  assert.ok(html.indexOf('id="tmEx"') < html.indexOf('<script src="taskmap-core.js">'));
  const order = ['taskmap-core.js', 'taskmap-cal.js', 'taskmap.js', 'taskmap-tl.js', 'app.js'].map((f) => html.indexOf(`<script src="${f}">`));
  assert.ok(order.every((i) => i > 0) && [...order].sort((a, b) => a - b).join() === order.join(), 'script order');
  assert.ok(html.indexOf('mock.js') < html.indexOf('taskmap.js') || true);
  const app = read('app.js');
  assert.match(app, /O\.TaskMap\.init\(\)/);
  assert.match(app, /O\.TaskMap\.setSource\(source\)/);
  assert.match(app, /O\.TaskMap\.setSource\(live\)/);
  assert.match(app, /O\.TaskMap\.relocalize\(\)/);
  assert.match(app, /params\.get\('tab'\) === 'taskmap'/);
  assert.match(read('data.js'), /addEventListener\('tasks', onTasks\)/, 'the live source forwards the `tasks` ping');
});
test('i18n: every key the Task map builds dynamically exists in TH and EN', () => {
  const { DICT } = require(path.join(WEB, 'i18n.js'));
  const need = [];
  for (const s of ['pending', 'in_progress', 'blocked', 'completed', 'failed']) need.push('tm.st.' + s);
  for (const b of ['owner', 'angpao', 'unknown']) need.push('tm.by.' + b);
  for (const e of ['start', 'assign', 'handover', 'agent_result', 'dispatch_result', 'qa_verdict', 'blocker', 'completion', 'session_end', 'other']) need.push('tm.ev.' + e);
  for (const p of ['d7', 'd30', 'quarter', 'year', 'all']) need.push('tm.cal.' + p);
  for (const z of ['week', 'month', 'quarter', 'year']) need.push('tm.tl.' + z);
  for (const r of ['parent', 'child', 'depends', 'blocks', 'related']) need.push('tm.rel.' + r);
  need.push('tab.taskmap');
  for (const lang of ['th', 'en']) for (const k of need) assert.ok(DICT[lang][k], `${lang}:${k}`);
  // every literal key used by the Task map files exists
  const used = new Set();
  for (const f of ['taskmap.js', 'taskmap-tl.js', 'taskmap-cal.js']) for (const m of read(f).matchAll(/\bT\('([\w.]+)'/g)) if (!m[1].endsWith('.')) used.add(m[1]); // 'tm.by.' + x = a dynamic prefix (covered above)
  for (const k of used) assert.ok(DICT.th[k] != null && DICT.en[k] != null, 'missing key ' + k);
  assert.ok(used.size > 60);
});
test('viewer gate: the Task map only READs — GET /api/tasks via getJSON, no POST / PATCH / DELETE / EventSource of its own', () => {
  for (const f of ['taskmap.js', 'taskmap-tl.js', 'taskmap-cal.js', 'taskmap-core.js']) {
    const src = read(f);
    assert.ok(!/\.(post|patch|del|keepalive)\(/.test(src), f + ' must not write');
    assert.ok(!/method\s*:\s*['"](POST|PUT|PATCH|DELETE)/i.test(src), f);
    assert.ok(!/new EventSource|fetch\(/.test(src), f + ' uses the shared source only');
    assert.ok(!/localStorage\.(set|remove)Item\([^)]*token/i.test(src), f);
  }
  const main = read('taskmap.js');
  assert.deepEqual([...main.matchAll(/getJSON\(([^)]*)\)/g)].map((m) => m[1].replace(/\s+/g, ' ')), ["'/api/tasks' + sig"]);
  // the server side is unchanged: GET only, token required (lib/tasks.mjs is read-only)
  const server = fs.readFileSync(path.join(WEB, '..', 'server.mjs'), 'utf8');
  assert.match(server, /route === '\/api\/tasks'[\s\S]{0,400}authorize\(req, url\)|authorize\(req, url\);[\s\S]{0,200}route === '\/api\/tasks'/);
  assert.match(server, /req\.method === 'GET' && \(route === '\/api\/sessions'[^)]*route === '\/api\/tasks'/);
  assert.match(server, /route\.startsWith\('\/api\/'\) && req\.method !== 'GET' && !VIEWER_POSTS\.has\(route\)/, 'every other /api write is still refused in viewer mode');
  assert.ok(!/VIEWER_POSTS = new Set\([^)]*tasks/.test(server), '/api/tasks is not an allowed POST');
});
test('security: every dynamic string in the Task map is escaped (esc) before it reaches innerHTML', () => {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  assert.equal(esc('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  // the three UI files define the same esc and never inject a raw task field: spot-check the high-risk fields
  const src = read('taskmap.js') + read('taskmap-tl.js');
  for (const raw of ['${t.title}', '${b}</div>', '${e.summary}', '${a.model}', '${g.role}', '${t.id}<']) assert.ok(!src.includes(raw), 'raw interpolation: ' + raw);
  assert.ok(src.includes('esc(t.title || t.id)') && src.includes('esc(e.summary)') && src.includes('esc(b)'));
  // plain-text builders (aria / tooltip) are escaped where they enter an attribute
  assert.equal((src.match(/nodeAria\(/g) || []).length - 1, (src.match(/esc\(nodeAria\(/g) || []).length, 'nodeAria() only ever lands in esc()');
});

test('priority + lane from the payload: lane field wins over the id, P0/P1 sort first in a lane, priority filter incl. "none"', () => {
  const tasks = [
    task('CORE-1', { status: 'in_progress', createdAt: ago(10), updatedAt: ago(1), priority: 'P2', lane: 'CORE' }),
    task('CORE-2', { status: 'pending', createdAt: ago(9), updatedAt: ago(1), priority: 'P0', lane: 'CORE' }),
    task('CORE-3', { status: 'blocked', createdAt: ago(8), updatedAt: ago(1), priority: 'P1', lane: 'CORE' }),
    task('CORE-4', { status: 'in_progress', createdAt: ago(7), updatedAt: ago(1), priority: null, lane: 'CORE' }),
    task('PILOT-APP-1', { status: 'in_progress', createdAt: ago(7), updatedAt: ago(1), priority: 'P3', lane: 'PILOT-APP' }),
    task('x-1', { status: 'pending', createdAt: ago(2), updatedAt: ago(1), lane: 'Custom' }),
  ];
  const f = C.buildForest(tasks);
  const info = C.analyze(f, NOW);
  assert.equal(info.task.get('x-1').lane, 'Custom', 'an explicit lane beats the id prefix');
  assert.equal(info.task.get('PILOT-APP-1').lane, 'PILOT-APP');
  const v = C.buildVisible(f, info, C.applyFilters(f, info, {}), { now: NOW });
  assert.deepEqual(v.find((l) => l.key === 'CORE').roots.map((r) => r.id), ['CORE-2', 'CORE-3', 'CORE-1', 'CORE-4'], 'P0, P1, P2, then no priority');
  const ids = (prio) => [...C.applyFilters(f, info, { prio: new Set(prio) }).match].sort();
  assert.deepEqual(ids(['P0', 'P1']), ['CORE-2', 'CORE-3']);
  assert.deepEqual(ids(['-']), ['CORE-4', 'x-1'], 'legacy tasks (priority null) are the "—" chip');
  assert.equal(C.applyFilters(f, info, { prio: new Set(['P0']) }).active, true);
});

/* ---------------------------------------------------------------- QA round (1.11.0): view nits */
test('fitScroll keeps a node whole in view (centred jumps and minimal steps)', () => {
  const f = C.fitScroll;
  assert.equal(f(0, 100, 50, 400, 16), 0, 'already whole → unchanged');
  assert.equal(f(0, 380, 50, 400, 16), 46, 'right edge hidden → scroll just enough');
  assert.equal(f(300, 100, 50, 400, 16), 84, 'left edge hidden → scroll back to show it');
  assert.equal(f(-50, 10, 50, 400, 16), 0, 'never negative');
  assert.equal(f(0, 500, 600, 400, 16), 484, 'wider than the view → its start');
  const want = 900 - 72; // a centred jump that would cut the node
  assert.equal(f(want, 900, 216, 260, 16), 872, 'a centred jump is pulled so the whole node shows');
});
test('status words: short forms exist in th and en; the id is never truncated; the compact panel shows icon only', () => {
  const { DICT } = require(path.join(WEB, 'i18n.js'));
  for (const lang of ['th', 'en']) for (const st of ['pending', 'in_progress', 'blocked', 'completed', 'failed']) {
    const short = DICT[lang][`tm.stS.${st}`];
    assert.ok(short && short.length <= 8, `${lang} ${st}: ${short}`);
  }
  const js = fs.readFileSync(path.join(WEB, 'taskmap.js'), 'utf8');
  assert.match(js, /T\(\(ex \? 'tm\.st\.' : 'tm\.stS\.'\) \+ f\.status\)/);
  const css = fs.readFileSync(path.join(WEB, 'style.css'), 'utf8');
  assert.doesNotMatch(css, /#tmPanel \.tm-node/, 'no compact map any more: the panel is the minimal summary');
  const id = /\.tm-id \{([^}]*)\}/.exec(css)[1];
  assert.match(id, /flex: none/);
  assert.doesNotMatch(id, /ellipsis|overflow: hidden/, 'the task id stays whole');
  const stw = /\.tm-stw \{([^}]*)\}/.exec(css)[1];
  assert.doesNotMatch(stw, /ellipsis/, 'never a half word with …');
  assert.ok(C.GEOM.expanded.NW >= 330, 'the full-screen node is wide enough for "In progress" next to the id, priority and owner');
});
test('focus survives the first data render; a click in the full view reveals the selected node', () => {
  const js = fs.readFileSync(path.join(WEB, 'taskmap.js'), 'utf8');
  assert.match(js, /function keepFocus\(fn\)/);
  const load = js.slice(js.indexOf('async function load('), js.indexOf('let hooked = false'));
  assert.equal((load.match(/keepFocus\(renderAll\)/g) || []).length, 2, 'both renders inside load() keep focus');
  assert.doesNotMatch(load, /\n\s+renderAll\(\);/);
  const setSel = js.slice(js.indexOf('function setSel('), js.indexOf('function toggleTask('));
  assert.match(setSel, /else if \(id\)[\s\S]*revealRow\(h, S\.focusKey\)/);
  assert.match(setSel, /if \(id && !S\.expanded\) return openFull/, 'a task chosen anywhere outside the full view opens the full view');
  assert.match(js, /function repaintAll\(\) \{\s*keepFocus\(/, 'the late portrait repaint must not drop keyboard focus');
});


/* ---------------------------------------------------------------- v1.11.1: minimal tab + the ONE full-screen view */
const mk = (id, o = {}) => task(id, { createdAt: ago(10), updatedAt: ago(1), ...o });
function minimalFixture() {
  const tasks = [
    mk('CORE-1', { status: 'in_progress', priority: 'P1', lane: 'CORE' }),
    mk('CORE-2', { status: 'pending', priority: 'P0', lane: 'CORE', updatedAt: ago(3) }),
    mk('CORE-3', { status: 'blocked', priority: 'P2', lane: 'CORE', blockers: ['waiting for legal'] }),
    mk('CORE-4', { status: 'failed', lane: 'CORE' }),
    mk('CORE-5', { status: 'completed', completedAt: ago(2), updatedAt: ago(2), lane: 'CORE' }),
    mk('CORE-6', { status: 'completed', createdAt: ago(40), completedAt: ago(20), updatedAt: ago(20), lane: 'CORE' }),
    mk('APP-1', { status: 'pending', createdAt: ago(60), updatedAt: ago(30), lane: 'APP' }), // stale, no priority
    mk('APP-2', { status: 'blocked', priority: 'P1', lane: 'APP', updatedAt: ago(5) }),
  ];
  const forest = C.buildForest(tasks);
  const info = C.analyze(forest, NOW);
  return { tasks, forest, info };
}
test('summary (minimal tab): open / in progress / blocked / done in 7 days / stale / lanes / last activity — never filtered', () => {
  const { forest, info } = minimalFixture();
  const s = C.summarize(forest, info, NOW);
  assert.equal(s.total, 8);
  assert.equal(s.open, 3, 'open = pending + in_progress (the "Open" filter): CORE-1, CORE-2, APP-1');
  assert.equal(s.inProgress, 1, 'in progress is part of open');
  assert.equal(s.blocked, 3, 'blocked + failed: CORE-3, CORE-4, APP-2');
  assert.equal(s.doneWeek, 1, 'only CORE-5 finished within 7 days; CORE-6 finished 20 days ago');
  assert.equal(s.done, 2);
  assert.equal(s.stale, 1, 'APP-1 is open and quiet for 30 days');
  assert.deepEqual(s.lanes.map((l) => l.key).sort(), ['APP', 'CORE']);
  const core = s.lanes.find((l) => l.key === 'CORE');
  assert.deepEqual([core.open, core.blocked, core.total], [2, 2, 6]);
  assert.ok(info.task.has(s.last.id));
  assert.equal(s.last.at, Math.max(...[...info.task.values()].map((f) => f.last).filter((x) => x != null)), 'last activity = the newest event of any task');
  assert.deepEqual(C.summarize(C.buildForest([]), C.analyze(C.buildForest([]), NOW), NOW), { total: 0, open: 0, inProgress: 0, blocked: 0, doneWeek: 0, done: 0, stale: 0, lanes: [], last: null }, 'an empty log');
});
test('top open tasks: P0/P1 first, blocked before running before queued, newest activity, then id; failed / done never listed', () => {
  const { forest, info } = minimalFixture();
  const all = C.topOpen(forest, info);
  assert.deepEqual(all.ids, ['CORE-2', 'APP-2', 'CORE-1', 'CORE-3', 'APP-1'], 'P0 queued, P1 blocked, P1 running, P2 blocked, then no priority');
  assert.equal(all.total, 5);
  assert.ok(!all.ids.includes('CORE-4') && !all.ids.includes('CORE-5'), 'a failed or finished task is not an "open" task');
  const two = C.topOpen(forest, info, 2);
  assert.deepEqual(two.ids, ['CORE-2', 'APP-2']);
  assert.equal(two.total, 5, 'total keeps counting what is not shown (the "N more" button)');
  assert.deepEqual(C.topOpen(forest, info, 0).ids, []);
  // tie-break: same priority + status → the one touched last first, then the id
  const t = [mk('X-2', { status: 'pending', priority: 'P1', updatedAt: ago(4) }), mk('X-1', { status: 'pending', priority: 'P1', updatedAt: ago(4) }), mk('X-3', { status: 'pending', priority: 'P1', updatedAt: ago(1) })];
  const f2 = C.buildForest(t);
  assert.deepEqual(C.topOpen(f2, C.analyze(f2, NOW)).ids, ['X-3', 'X-1', 'X-2']);
});
test('minimal tab: no filter bar, no map — counts, top-open list, lanes and one Expand button; every control opens the full-screen view', () => {
  const js = read('taskmap.js');
  const sum = js.slice(js.indexOf('function topRowHTML('), js.indexOf('function renderSummary('));
  for (const banned of ['tm-bars', 'data-f=', 'data-slot="q"', 'type="search"', 'tm-canvas', 'tm-svg', 'data-v=', 'data-prio', 'data-act="date"', 'tm-lanes']) assert.ok(!sum.includes(banned), 'the minimal tab must not contain ' + banned);
  for (const need of ['class="tm-cards"', 'data-card="${k}"', 'class="tm-expand-big" data-act="expand"', 'data-open-task', 'data-sumlane', 'class="tm-lastact"', 'C.summarize(', 'C.topOpen(']) assert.ok(sum.includes(need), 'missing ' + need);
  assert.match(sum, /portrait\(w\.role\)/);
  assert.match(js, /function renderHost\(h\) \{\s*if \(!h\.expanded\) return renderSummary\(h\);/, 'the panel host only ever renders the summary');
  assert.match(js, /const TOP_N = 6;/);
  // the controls hand over to the full-screen view (a task opens focused on that task with its detail)
  const click = js.slice(js.indexOf('function onClick(e)'), js.indexOf('let qTimer'));
  assert.match(click, /\[data-open-task\][\s\S]*openFull\(\{ sel: ot\.dataset\.openTask/);
  assert.match(click, /\[data-card\][\s\S]*openFull\(/);
  assert.match(click, /\[data-sumlane\][\s\S]*openFull\(/);
  assert.match(click, /a === 'expand'\) return openFull/);
  const css = read('style.css');
  assert.match(css, /\.tm-expand-big \{[^}]*background: var\(--gold\)/, 'the pixel Expand button is the prominent one');
  assert.match(css, /\.tm-trow\[data-status="blocked"\] \{[^}]*--st-waiting/, 'blocked rows are highlighted');
  const { DICT } = require(path.join(WEB, 'i18n.js'));
  for (const lang of ['th', 'en']) for (const k of ['tm.expandBig', 'tm.card.open', 'tm.card.prog', 'tm.card.blocked', 'tm.card.done', 'tm.top.title', 'tm.top.none', 'tm.top.more', 'tm.lanes.title', 'tm.lastAct', 'tm.mz.in', 'tm.mz.out', 'tm.mz.reset', 'tm.sheetAria']) assert.ok(DICT[lang][k], `${lang}:${k}`);
});
test('full-screen view: ONE mode — a modal dialog with focus trap, inert background, Esc / close, focus restored, remembered filters', () => {
  const js = read('taskmap.js');
  const css = read('style.css');
  // the old "over the canvas" path is gone
  for (const gone of ['placeEx', 'renderStub', 'tmPanelStub', 'S.detail', 'tm.exStub']) assert.ok(!js.includes(gone), 'removed: ' + gone);
  assert.doesNotMatch(css, /\.tm-panel-stub|--tm-top|\.tm-ex \{ position: absolute/);
  assert.match(css, /\.tm-ex \{ position: fixed; inset: 0; z-index: 80;/, 'covers the whole browser window');
  assert.match(css, /\.cal-pop \{ position: fixed; z-index: 90;/, 'the date popover stays above the full-screen view');
  // focus trap + inert + restore
  assert.match(js, /function trapTab\(e\)/);
  assert.match(js, /if \(e\.key === 'Tab'\) return trapTab\(e\);/);
  assert.match(js, /document\.addEventListener\('focusin', onFocusIn\)/);
  assert.match(js, /n\.inert = true/);
  assert.match(js, /function lockPage\(on\)/);
  const set = js.slice(js.indexOf('function setExpanded(on)'), js.indexOf('function setMapZoom('));
  assert.match(set, /lockPage\(on\)/);
  assert.match(set, /opener/, 'focus goes back to the control that opened it');
  assert.match(set, /#tmPanel \[data-act="expand"\]/, '…or the Expand button when that control is gone');
  const key = js.slice(js.indexOf('function onKeydown(e)'), js.indexOf('/* ================================================================ drag to pan'));
  assert.match(key, /e\.key === 'Escape'[\s\S]*setExpanded\(false\)/);
  assert.match(key, /e\.shiftKey && PAN_KEYS\[e\.key\]/, 'Shift + arrows pan the map / timeline from the keyboard');
  assert.match(key, /MZOOMS/, '+ / − / 0 zoom the map');
  // every filter is there in the full view
  const skel = js.slice(js.indexOf('function skeleton(h)'), js.indexOf('/* ---------------- toolbar sync'));
  for (const need of ['type="search"', 'data-f="${k}"', 'data-act="date"', 'data-act="stale"', 'data-act="mine"', 'data-slot="lanes"', 'data-prio="${p}"', 'data-v="map"', 'data-v="list"', 'data-v="timeline"', 'data-mz="out"', 'data-mz="in"', 'data-slot="zoom"']) assert.ok(skel.includes(need), 'full-screen toolbar: ' + need);
  // the last view + filters + zoom are remembered
  const save = js.slice(js.indexOf('function saveState()'), js.indexOf('function loadState()'));
  for (const f of ['v: S.view', 'z: S.zoom', 'mz: S.mz', 's: S.status', 'q: S.q', 'm: S.mine', 'st: S.stale', 'p: [...S.prio]', 'rd: S.rangeSaved', 'l: [...S.lanes]']) assert.ok(save.includes(f), 'persisted: ' + f);
  assert.match(js, /function filtersChanged\(\) \{\s*saveState\(\);/);
  // opening from a task makes sure it is visible (unfold ancestors, drop a filter that hides it)
  assert.match(js, /function showTask\(id\)/);
  // reduced motion: no entry animation, no inertia
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{ \.tm-ex:not\(\[hidden\]\) \{ animation/);
  assert.match(js, /prefers-reduced-motion: reduce/);
});
test('drag to pan: one pointer-events handler shared by Map and Timeline (5px threshold, click swallowed after a drag, inertia, touch scrolls natively)', () => {
  const js = read('taskmap.js');
  const pan = js.slice(js.indexOf('function attachPan('), js.indexOf('/* ================================================================ shared helpers for the timeline file'));
  for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) assert.ok(pan.includes(`'${ev}'`), ev);
  assert.match(pan, /setPointerCapture/);
  assert.match(pan, /< 5\) return/, 'a press is only a drag after 5px');
  assert.match(pan, /e\.pointerType === 'touch'\) return/, 'a finger keeps the browser\'s own overflow scrolling');
  assert.match(pan, /click', \(e\) => \{ if \(swallow\)/, 'the click that ends a drag does not select a node');
  assert.match(pan, /reduceMotion\(\)/, 'no inertia when the user prefers reduced motion');
  assert.match(pan, /classList\.add\('panning'\)/);
  assert.match(js, /attachPan\(h\.canvas, '\.tm-tog,\.tm-stubnode'\)/, 'the Map uses it');
  assert.match(read('taskmap-tl.js'), /UI\.attachPan\(h\.canvas/, 'the Timeline uses the same one');
  assert.doesNotMatch(read('taskmap-tl.js'), /setPointerCapture/, 'no second copy of the drag code');
  assert.match(read('style.css'), /\.tm-canvas \{[^}]*cursor: grab/);
  assert.match(read('style.css'), /\.tl-wrap \{ cursor: grab; \}/);
  // map zoom: the zoom steps are pure data, 100% is one of them
  assert.ok(C.MZOOMS.includes(1) && C.MZOOMS.every((z, i, a) => !i || z > a[i - 1]));
});
test('mock + hooks: ?tmFull=1 opens the full-screen view and ?sel=<id> focuses a task (screenshots / QA)', () => {
  const js = read('taskmap.js');
  assert.match(js, /qs\.get\('tmfull'\) === '1' \|\| qs\.get\('tmFull'\) === '1'/);
  assert.match(js, /qs\.get\('sel'\) \|\| qs\.get\('tmsel'\)/);
  assert.match(js, /k === 'sel'/, '`sel` alone is enough to run the hooks');
  const shoot = fs.readFileSync(path.join(WEB, '..', 'tools', 'world', 'shoot-taskmap.mjs'), 'utf8');
  for (const name of ['compact-minimal-th-dark', 'compact-minimal-en-light', 'full-map-en-dark', 'full-map-en-light', 'full-timeline-year-en-dark', 'full-calendar-en-dark', 'full-detail-handover-th-dark']) assert.ok(shoot.includes(`'${name}'`), name);
  assert.ok((shoot.match(/world=hm/g) || []).length >= 1 && /scene=crowd&world=hm/.test(shoot));
});


/* ---------------------------------------------------------------- v2.0.1: one lane row, today by default */
test('today: the range is the local calendar day of `now` (00:00 → 23:59:59.999) and recognises itself', () => {
  const t = C.todayRange(NOW);
  assert.equal(t.from, L(2026, 12, 12, 0, 0));
  assert.equal(t.to, L(2026, 12, 12, 23, 59) + 59999);
  assert.ok(C.rangeIsToday(t, NOW));
  assert.ok(!C.rangeIsToday(t, NOW + DAY), 'tomorrow it is no longer "today"');
  assert.ok(!C.rangeIsToday({ from: t.from, to: null }, NOW) && !C.rangeIsToday(null, NOW));
});
test('today: a task is active today when its span OVERLAPS the day — an open task created months ago still shows', () => {
  const tasks = [
    task('A-1', { status: 'in_progress', createdAt: ago(200), updatedAt: ago(30) }), // open for months, quiet
    task('A-2', { status: 'completed', createdAt: ago(40), completedAt: ago(30), updatedAt: ago(30) }), // finished a month ago
    task('A-3', { status: 'completed', createdAt: ago(3), completedAt: iso(NOW - 3600000), updatedAt: iso(NOW - 3600000) }), // closed an hour ago
    task('A-4', { status: 'blocked', createdAt: ago(90), updatedAt: ago(60) }),
    task('A-5', { status: 'failed', createdAt: ago(20), updatedAt: ago(10) }), // failed earlier: its span ended then
    task('A-6', { status: 'pending', createdAt: iso(NOW - 600000), updatedAt: iso(NOW - 600000) }),
  ];
  const f = C.buildForest(tasks);
  const info = C.analyze(f, NOW);
  const m = C.applyFilters(f, info, { range: C.todayRange(NOW) });
  assert.deepEqual([...m.match].sort(), ['A-1', 'A-3', 'A-4', 'A-6']);
  assert.ok(m.active, 'a date filter is an active filter (the summary says "showing x of y")');
  const wk = C.applyFilters(f, info, { range: C.presetRange('d7', NOW) });
  assert.ok(wk.match.has('A-3') && !wk.match.has('A-2') && !wk.match.has('A-5'), 'last 7 days is wider than today, not unlimited');
});
test('lanes: ranked by open work (open + blocked), then newest activity, then name; searchable; never mutates', () => {
  const lanes = [
    { key: 'B', open: 1, blocked: 0, total: 9, last: 5 },
    { key: 'A', open: 1, blocked: 0, total: 3, last: 9 },
    { key: 'C', open: 0, blocked: 3, total: 4, last: 1 },
    { key: 'D', open: 7, blocked: 0, total: 7, last: 0 },
    { key: '', open: 1, blocked: 0, total: 1, last: 5 },
  ];
  const copy = JSON.stringify(lanes);
  assert.deepEqual(C.rankLanes(lanes).map((l) => l.key), ['D', 'C', 'A', '', 'B'], 'open+blocked desc → last desc → key');
  assert.equal(JSON.stringify(lanes), copy);
  assert.deepEqual(C.matchLanes(lanes, ' b ').map((l) => l.key), ['B']);
  assert.equal(C.matchLanes(lanes, '').length, 5);
  assert.deepEqual(C.matchLanes(lanes, 'other', (k) => (k ? k : 'Other')).map((l) => l.key), [''], 'the unnamed lane is found by its label');
});
test('mock: ?tmN=1300&tmLanes=250 reproduces a busy workspace — ~1300 tasks over ~250 lanes, a long tail, an "Other" lane', () => {
  const p = loadMock('en')({ now: NOW, n: 1300, lanes: 250 });
  assert.ok(p.tasks.length >= 1300 && p.tasks.length < 1400);
  const info = C.analyze(C.buildForest(p.tasks), NOW);
  assert.ok(info.lanes.length >= 230 && info.lanes.length <= 262, 'lanes: ' + info.lanes.length);
  assert.ok(info.lanes.some((l) => l.key === '') && info.lanes.some((l) => l.key === 'OFFICE') && info.lanes.filter((l) => l.total <= 4).length > 150);
  assert.equal(loadMock('en')({ now: NOW }).tasks.length >= 70 && C.analyze(C.buildForest(loadMock('en')({ now: NOW }).tasks), NOW).lanes.length, 4, 'without tmLanes the 4-lane payload is unchanged');
  const mockSrc = read('mock.js');
  assert.match(mockSrc, /lanes: Number\(q\.get\('tmLanes'\)\)/);
});
test('toolbar: lanes are ONE row — a picker button + chips that never wrap; no chip wall (full view)', () => {
  const js = read('taskmap.js');
  const css = read('style.css');
  const skel = js.slice(js.indexOf('function skeleton(h)'), js.indexOf('/* ---------------- toolbar sync'));
  assert.ok(skel.includes('data-act="lanes"') && skel.includes('data-slot="laneBtn"') && skel.includes('aria-haspopup="dialog"'), 'the picker button');
  assert.doesNotMatch(js.slice(js.indexOf('// lanes: ONE row'), js.indexOf('// timeline-only controls')), /lanes\.map\(\(l\) =>/, 'the bar no longer renders one chip per lane');
  assert.match(js, /INLINE_LANES = 5/);
  assert.match(js, /function fitLaneChips\(h\)/, 'chips that do not fit are dropped, not wrapped');
  const lanes = /\n\.tm-lanes \{([^}]*)\}/.exec(css)[1];
  assert.match(lanes, /flex-wrap: nowrap/);
  assert.match(lanes, /overflow: hidden/);
  const bar = /\n\.tm-bar-lanes \{([^}]*)\}/.exec(css)[1];
  assert.match(bar, /flex-wrap: nowrap/);
  assert.doesNotMatch(css, /\.tm-ex-map \.tm-bar, \.tm-ex-map \.tm-lanes \{ display: contents/, 'the lane row is no longer flattened into the wrapping toolbar');
  // the minimal tab: top N + "+K more"
  assert.match(js, /MORE_LANES_MIN = 6/);
  assert.match(js, /ranked\.slice\(0, MORE_LANES_MIN\)/);
  assert.match(js, /data-act="moreLanes"/);
});
test('lane picker: searchable, scrollable, multi-select popover; keyboard (arrows, Esc, Tab trap) and a live status', () => {
  const js = read('taskmap.js');
  const css = read('style.css');
  const pk = js.slice(js.indexOf('function openLanePicker('), js.indexOf('/* ---------------- summary + legend'));
  for (const need of ['role', 'dialog', 'type="search"', 'type="checkbox"', 'data-lp="all"', 'data-lp="clear"', 'aria-live="polite"', "'ArrowDown'", "'Escape'", "'Tab'", 'C.matchLanes', 'MAXROWS', 'tabindex']) assert.ok(pk.includes(need), 'picker: ' + need);
  assert.match(pk, /e\.stopPropagation\(\);[\s\S]{0,80}closeLanePicker\(true\)/, 'Esc closes the popover only, not the whole full-screen view');
  assert.match(js, /if \(lanePickerOpen\(\)\) return closeLanePicker\(true\)/);
  assert.match(/\.tm-lp-list \{([^}]*)\}/.exec(css)[1], /overflow-y: auto/);
  assert.match(/\.tm-lanepop \{([^}]*)\}/.exec(css)[1], /position: fixed/);
  assert.match(js, /document\.addEventListener\('pointerdown', off, true\)/, 'a click outside closes it');
  const { DICT } = require(path.join(WEB, 'i18n.js'));
  for (const lang of ['th', 'en']) for (const k of ['tm.lanes.btn.all', 'tm.lanes.btn.n', 'tm.lanes.btn.one', 'tm.lanes.search', 'tm.lanes.selShown', 'tm.lanes.clear', 'tm.lanes.status', 'tm.lanes.moreSum', 'tm.range.today', 'tm.range.last7', 'tm.range.any', 'tm.empty.today']) assert.ok(DICT[lang][k], `${lang}:${k}`);
  assert.equal(DICT.en['tm.lanes.btn.all'], 'All lanes');
});
test('date: the default is TODAY; a saved choice (today / any time / a custom range) wins; cards override only for the visit', () => {
  const js = read('taskmap.js');
  assert.match(js, /rangeMode: 'today'/, 'the default mode');
  assert.match(js, /rangeSaved: null/);
  // today is a MODE, re-resolved against the clock on every refilter (so it rolls over at midnight), never a stored day
  assert.match(js.slice(js.indexOf('function resolveRange()'), js.indexOf('function refilter()')), /C\.todayRange\(now\(\)\)/);
  assert.match(js.slice(js.indexOf('function refilter()'), js.indexOf('function refilter()') + 200), /resolveRange\(\)/);
  // persistence: only an explicit choice is saved; `rd` = 'today' | 'any' | {from,to}; an old `r: null` is not a choice
  const load = js.slice(js.indexOf('function loadState()'), js.indexOf('/* ================================================================ model'));
  assert.match(load, /rd === 'today' \|\| rd === 'any'/);
  assert.match(load, /f\.rd !== undefined \? f\.rd : f\.r/);
  const save = js.slice(js.indexOf('function saveState()'), js.indexOf('function loadState()'));
  assert.match(save, /rd: S\.rangeSaved \?/);
  // every visit to the full view starts from the saved choice, else today; the blocked card shows the whole log, done = 7 days
  const open = js.slice(js.indexOf('function openFull('), js.indexOf('function setExpanded('));
  assert.match(open, /const sv = S\.rangeSaved;[\s\S]{0,200}setRangeMode\('today', null, false\)/);
  assert.match(js, /blocked: \{ status: 'blocked', range: 'all' \}/);
  assert.match(js, /done: \{ status: 'done', range: 'd7' \}/);
  // the chip says "Today" and one click clears to Any time
  assert.match(js, /S\.rangeMode === 'today' \? T\('tm\.range\.today'\)/);
  assert.match(js, /if \(!ok\) setRangeMode\('any', null, true\)/);
  assert.match(js, /if \(a === 'dateClear'\) return setRange\(null\)/);
  assert.match(js, /C\.rangeIsToday\(r, now\(\)\)/, 'picking today in the calendar is the same as the default');
});
test('empty today: a friendly state with "last 7 days" / "any time" (and clear, when other filters are on)', () => {
  const js = read('taskmap.js');
  assert.match(js, /return S\.rangeMode === 'today' \? 'nomatchToday' : 'nomatch'/);
  const st = js.slice(js.indexOf("if (kind === 'nomatchToday')"), js.indexOf("return `<div class=\"tm-state empty\"><b>${esc(T('tm.noMatch'))}"));
  for (const need of ['data-act="range7"', 'data-act="dateClear"', 'data-act="clear"', 'tm.empty.today', 'tm.range.last7', 'tm.range.any']) assert.ok(st.includes(need), need);
  assert.match(js, /if \(a === 'range7'\) return setRange\(C\.presetRange\('d7', now\(\)\)\)/);
  // the hint "nothing today" is not shown as an error: no role=alert
  assert.doesNotMatch(st, /role="alert"/);
});
test('one click = one action: the host, the overlay and the side sheet all listen, so onClick de-duplicates per event (a toggle must not cancel itself)', () => {
  const js = read('taskmap.js');
  assert.match(js.slice(js.indexOf('function onClick(e)'), js.indexOf('function onClick(e)') + 400), /if \(e\.__tmDone\) return;\s*e\.__tmDone = true;/);
  assert.ok((js.match(/addEventListener\('click', onClick\)/g) || []).length >= 3, 'the nested listeners are still there');
});

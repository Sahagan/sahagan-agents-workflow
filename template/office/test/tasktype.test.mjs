// Round 10: task type → task room. Classifier, live hint + hysteresis, reducer fields, seats, roster roam.
// Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { classifyTask, scoreTask, liveHint, newTaskState, retype, RESEAT_MS, LIVE_MIN } from '../lib/tasktype.mjs';
import { reduce } from '../lib/reducer.mjs';
import { assignSeats, VISITORS, ROOMS, MEETING_ORDER } from '../lib/seats.mjs';
import { ledgerEvents } from '../lib/bridge.mjs';
import { loadRoster } from '../lib/roster.mjs';
import { ev, tmpWorkspace } from './helpers.mjs';

const T0 = Date.parse('2026-12-01T10:00:00Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();

// ---- classifier ----------------------------------------------------------------------------------
test('classifyTask: EN + TH keywords per type', () => {
  const cases = [
    ['Research how other apps do offline sync and compare the options', 'research'],
    ['Investigate the docs and summarize the findings', 'research'],
    ['หาข้อมูล framework ที่เหมาะ แล้วสรุปให้หน่อย', 'research'],
    ['ค้นคว้าและเปรียบเทียบ 3 ทางเลือก', 'research'],
    ['Implement the login endpoint', 'dev'],
    ['Fix the bug in the payment refactor', 'dev'],
    ['เขียนโค้ด API ใหม่', 'dev'],
    ['แก้บั๊กหน้าชำระเงิน', 'dev'],
    ['Design the onboarding mockup', 'design'],
    ['Redesign the colour palette for the sprites', 'design'],
    ['ออกแบบหน้าจอ dashboard', 'design'],
    ['Review the PR and verify the tests pass', 'qa'],
    ['Audit auth for regressions', 'qa'],
    ['ตรวจโค้ดรอบนี้ แล้วทดสอบ', 'qa'],
    ['รีวิว PR ให้หน่อย', 'qa'],
  ];
  for (const [text, want] of cases) assert.equal(classifyTask(text), want, text);
});

test('classifyTask: whole words only, ties and nothing → null (home room)', () => {
  assert.equal(classifyTask('run codex'), null, '"code" does not match "codex"');
  assert.equal(classifyTask('rebuild'), null, '"ui"/"build" need word boundaries');
  assert.equal(classifyTask(''), null);
  assert.equal(classifyTask('say hello'), null);
  assert.equal(classifyTask('fix the UI layout and design it'), 'design', 'design 2+1+1 beats dev 2');
  assert.equal(classifyTask('fix the layout'), 'dev', 'dev 2 beats design 1');
  assert.equal(classifyTask('test and implement'), null, 'qa 2 = dev 2 → tie → home');
  assert.equal(classifyTask('review the code'), 'qa', 'verb (2) beats noun (1)');
  assert.deepEqual(Object.keys(scoreTask('x')).sort(), ['design', 'dev', 'qa', 'research']);
});

test('classifyTask: bridge workMode review → qa regardless of the goal text', () => {
  assert.equal(classifyTask('implement everything', { workMode: 'review' }), 'qa');
  assert.equal(classifyTask('implement everything', { workMode: 'write' }), 'dev');
});

// ---- live hint + hysteresis ----------------------------------------------------------------------
test('liveHint: ≥ 60% of the last 8 tools are web tools, needs LIVE_MIN calls', () => {
  assert.equal(liveHint(['WebSearch']), null, 'one call is not enough');
  assert.equal(liveHint(Array(LIVE_MIN).fill('WebSearch')), 'research');
  assert.equal(liveHint(['Read', 'Read', 'WebSearch', 'WebFetch', 'WebSearch']), 'research', '3/5 = 60%');
  assert.equal(liveHint(['Read', 'Read', 'Read', 'WebFetch', 'WebSearch']), null, '2/5');
  assert.equal(liveHint(['WebSearch', 'WebSearch', 'WebSearch', 'WebSearch', 'WebSearch', 'Edit', 'Edit', 'Edit', 'Edit', 'Edit']), null, 'only the last 8 count (3/8)');
  assert.equal(liveHint(['web_search_call', 'web_search_call', 'web_search_call', 'Read', 'Read']), 'research', 'codex web search');
});

test('retype: first type is free, later switches wait RESEAT_MS', () => {
  const st = newTaskState();
  st.base = 'dev';
  retype(st, at(0));
  assert.equal(st.type, 'dev');
  st.tools = Array(8).fill('WebSearch');
  retype(st, at(10));
  assert.equal(st.type, 'dev', 'too soon');
  retype(st, new Date(T0 + RESEAT_MS).toISOString());
  assert.deepEqual([st.type, st.source], ['research', 'live']);
  st.tools = Array(8).fill('Edit');
  retype(st, new Date(T0 + RESEAT_MS + 1000).toISOString());
  assert.equal(st.type, 'research', 'no ping-pong back within a minute');
  retype(st, new Date(T0 + 2 * RESEAT_MS).toISOString());
  assert.deepEqual([st.type, st.source], ['dev', 'task']);
});

// ---- reducer -------------------------------------------------------------------------------------
test('reducer: subagent brief → taskType; the "<type> เริ่มงาน" placeholder is not classified; orchestrator never typed', () => {
  const evs = [
    ev('subagent_spawn', { ts: at(0), agentId: 's1', role: 'phayu', summary: 'x', detail: { via: 'subagent', brief: 'Research — compare three charting libraries' } }),
    ev('subagent_spawn', { ts: at(0), agentId: 's2', role: 'taifoon', summary: 'qa-lead เริ่มงาน', detail: { via: 'subagent' } }),
    ev('subagent_spawn', { ts: at(0), agentId: 's3', role: 'angpao', summary: 'x', detail: { via: 'spawn', brief: 'review all' } }),
  ];
  const st = reduce(evs, { now: T0 + 1000 });
  const by = Object.fromEntries(st.agents.map((a) => [a.agentId, a]));
  assert.deepEqual([by.s1.taskType, by.s1.taskSource], ['research', 'task']);
  assert.deepEqual([by.s2.taskType, by.s2.taskSource], [null, null]);
  assert.equal(by.s3.taskType, null);
});

test('reducer: bridge ledger carries workMode → qa; spawn brief → type', () => {
  const view = { requests: [{ reqId: 'r1', taskId: 'T1', fromRole: 'angpao', toRole: 'phayu', toEngine: 'codex', summary: 'implement x', workMode: 'review', status: 'running', createdAt: at(0) }] };
  const led = ledgerEvents(null, view);
  const spawn = led.find((e) => e.kind === 'subagent_spawn');
  assert.equal(spawn.detail.workMode, 'review');
  const evs = [...led, ev('subagent_spawn', { ts: at(1), agentId: 'p1', role: 'timsum', summary: 'x', detail: { via: 'spawn', brief: 'ออกแบบหน้าจอ settings' } })];
  const by = Object.fromEntries(reduce(evs, { now: T0 + 2000 }).agents.map((a) => [a.agentId, a]));
  assert.equal(by['bridge-r1'].taskType, 'qa');
  assert.equal(by.p1.taskType, 'design');
});

test('reducer: live WebSearch hint moves a dev task to research after the hysteresis, flushes at `now`', () => {
  const evs = [ev('subagent_spawn', { ts: at(0), agentId: 's1', role: 'phayu', summary: 'x', detail: { via: 'subagent', brief: 'implement the parser' } })];
  for (let i = 0; i < 6; i++) evs.push(ev('tool_start', { ts: at(5 + i), agentId: 's1', detail: { tool: i === 0 ? 'Read' : 'WebSearch' } }));
  const early = reduce(evs, { now: T0 + 20_000 }).agents[0];
  assert.deepEqual([early.taskType, early.taskSource], ['dev', 'task'], 'held back: within 60 s of the first seat');
  const due = reduce(evs, { now: T0 + 61_000 }).agents[0];
  assert.deepEqual([due.taskType, due.taskSource], ['research', 'live'], 'the pending switch lands at now');
});

// ---- seats ---------------------------------------------------------------------------------------
const ROLES = [
  { id: 'angpao', room: 'head' }, { id: 'phayu', room: 'dev' }, { id: 'taifoon', room: 'qa' }, { id: 'timsum', room: 'design' },
  { id: 'bonus', room: 'research' }, { id: 'kanom', room: 'hotdesk' }, { id: 'pinned', room: 'dev', roam: false },
];
const agent = (id, extra = {}) => ({ agentId: id, role: 'phayu', status: 'working', sessionId: null, startedAt: at(0), lastActivityAt: at(0), doneAt: null, taskType: null, ...extra });
const seatOf = (r, id) => r.seats.find((s) => s.agentId === id);

test('seats: a working teammate goes to its task room (visitor seat, laptop); home task stays home', () => {
  const r = assignSeats({ agents: [agent('p1', { taskType: 'research' }), agent('t1', { role: 'taifoon', taskType: 'qa' }), agent('k1', { role: 'kanom', taskType: 'design' })], roles: ROLES, now: T0 });
  assert.deepEqual(['room', 'kind', 'pose', 'reason', 'seatId', 'taskType'].map((k) => seatOf(r, 'p1')[k]), ['research', 'visitor', 'laptop', 'task', 'research-visitor-1', 'research']);
  assert.deepEqual(['room', 'kind', 'pose', 'reason'].map((k) => seatOf(r, 't1')[k]), ['qa', 'desk', 'work', 'home']);
  assert.deepEqual(['room', 'kind', 'reason'].map((k) => seatOf(r, 'k1')[k]), ['design', 'visitor', 'task'], 'hot-desk personas roam too');
  assert.deepEqual(r.layout.visitors, VISITORS);
  assert.equal(r.layout.roomByTask, true);
});

test('seats: visitors full → free desk (laptop) → living room overflow; owners keep their desks; never two per seat', () => {
  const owners = Array.from({ length: ROOMS.research }, (_, i) => agent(`b${i}`, { role: 'bonus', startedAt: at(100 + i) }));
  const roamers = Array.from({ length: VISITORS.research + 2 }, (_, i) => agent(`p${i}`, { taskType: 'research', startedAt: at(i) }));
  const r = assignSeats({ agents: [...roamers, ...owners], roles: ROLES, now: T0 });
  for (const o of owners) assert.deepEqual([seatOf(r, o.agentId).room, seatOf(r, o.agentId).reason], ['research', 'home'], 'a visitor never takes the owner desk');
  const kinds = roamers.map((a) => [seatOf(r, a.agentId).room, seatOf(r, a.agentId).kind, seatOf(r, a.agentId).reason, seatOf(r, a.agentId).pose]);
  assert.deepEqual(kinds.slice(0, VISITORS.research).map((k) => k.slice(0, 3)), [['research', 'visitor', 'task'], ['research', 'visitor', 'task']]);
  assert.deepEqual(kinds.slice(VISITORS.research).map((k) => [k[0], k[2], k[3]]), [['living', 'overflow', 'laptop'], ['living', 'overflow', 'laptop']]);
  const ids = r.seats.map((s) => s.seatId);
  assert.equal(new Set(ids).size, ids.length);

  // no owners → the free desks are used after the visitor seats
  const r2 = assignSeats({ agents: Array.from({ length: 3 }, (_, i) => agent(`q${i}`, { taskType: 'research', startedAt: at(i) })), roles: ROLES, now: T0 });
  assert.deepEqual(['room', 'kind', 'pose', 'reason'].map((k) => seatOf(r2, 'q2')[k]), ['research', 'desk', 'laptop', 'task']);
});

test('seats: office.roam false, roomByTask false, idle teammates and the orchestrator never roam', () => {
  const r = assignSeats({ agents: [agent('x1', { role: 'pinned', taskType: 'research' })], roles: ROLES, now: T0 });
  assert.deepEqual([seatOf(r, 'x1').room, seatOf(r, 'x1').reason], ['dev', 'home']);
  const off = assignSeats({ agents: [agent('p1', { taskType: 'research' })], roles: ROLES, now: T0, roomByTask: false });
  assert.deepEqual([seatOf(off, 'p1').room, seatOf(off, 'p1').pose], ['dev', 'work']);
  assert.equal(off.layout.roomByTask, false);
  const idle = assignSeats({ agents: [agent('p1', { status: 'idle', taskType: 'research' })], roles: ROLES, now: T0 });
  assert.equal(seatOf(idle, 'p1').room, 'dev');
  const orch = assignSeats({ agents: [agent('o1', { role: 'angpao', taskType: 'research' })], roles: ROLES, now: T0 });
  assert.equal(seatOf(orch, 'o1').room, 'head');
});

test('seats: open sessions take the boss desks newest first (r19 — no longer the meeting table)', () => {
  const sess = (id, ms) => ({ sessionId: id, agentId: `angpao-${id}`, state: 'active', status: 'done', updatedAt: at(ms) });
  const r = assignSeats({ sessions: [sess('chat_aaaa1', 2), sess('chat_bbbb1', 1), sess('chat_cccc1', 0)], roles: ROLES, now: T0 });
  const s = r.seats.map((x) => [x.room, x.index, x.reason]);
  assert.deepEqual(s, [['head', 0, 'home'], ['head', 1, 'home'], ['head', 2, 'home']]);
  assert.ok(MEETING_ORDER.length >= 1, 'the meeting table stays for welcomes');
});

// ---- roster --------------------------------------------------------------------------------------
test('roster: office.roam false pins personas and built-ins; default roams', () => {
  const root = tmpWorkspace();
  fs.writeFileSync(path.join(root, 'persona', 'helper.md'), '---\nname: Helper\noffice:\n  id: helper\n  room: dev\n  roam: false\n---\nsynthetic');
  fs.writeFileSync(path.join(root, 'persona', 'other.md'), '---\nname: Other\noffice:\n  id: other\n  room: qa\n---\nsynthetic');
  fs.writeFileSync(path.join(root, 'persona', 'qa-lead.md'), '---\noffice:\n  roam: false\n---\nsynthetic');
  const roles = Object.fromEntries(loadRoster(root).roles.map((r) => [r.id, r]));
  assert.equal(roles.helper.roam, false);
  assert.equal(roles.other.roam, true);
  assert.equal(roles.taifoon.roam, false, 'built-in override via its persona file');
  assert.equal(roles.phayu.roam, true);
});

// Round 12 (r11 QA ⚠️): idle owners are never displaced by visitors; the server remembers seats like web/seats.js.
const loadWebSeats = () => {
  const window = {};
  new Function('window', fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'web', 'seats.js'), 'utf8'))(window);
  return window.Office.assignSeats;
};

test('seats r12: 3–4 visitors in qa never send an IDLE qa owner to the living room (server + web)', () => {
  const webAssign = loadWebSeats();
  for (const n of [3, 4]) {
    const owner = agent('t-owner', { role: 'taifoon', status: 'idle', startedAt: at(500) });
    const visitors = Array.from({ length: n }, (_, i) => agent(`v${i}`, { taskType: 'qa', startedAt: at(i) }));
    for (const fn of [assignSeats, (o) => webAssign({ ...o, napMs: 120000 })]) {
      const r = fn({ agents: [...visitors, owner], roles: ROLES, now: T0 });
      assert.deepEqual([seatOf(r, 't-owner').room, seatOf(r, 't-owner').kind, seatOf(r, 't-owner').pose], ['qa', 'desk', 'idle'], `${n} visitors`);
      const deskVisitors = visitors.filter((v) => seatOf(r, v.agentId).room === 'qa' && seatOf(r, v.agentId).kind === 'desk').length;
      assert.equal(deskVisitors, Math.min(n - VISITORS.qa, ROOMS.qa - 1), 'visitors may still use the desks the owner does not need');
      const ids = r.seats.map((s) => s.seatId);
      assert.equal(new Set(ids).size, ids.length);
    }
  }
});

test('seats r12: prev keeps an earlier visitor on its seat when a later cat joins the room (server = web)', () => {
  const webAssign = loadWebSeats();
  for (const fn of [assignSeats, (o) => webAssign({ ...o, napMs: 120000 })]) {
    // v-late started earlier (so it sorts first) but changes room later; v-early already sits on visitor 1
    const vEarly = agent('v-early', { taskType: 'research', startedAt: at(50) });
    const first = fn({ agents: [vEarly, agent('v-late', { taskType: null, startedAt: at(1) })], roles: ROLES, now: T0 });
    assert.equal(seatOf(first, 'v-early').seatId, 'research-visitor-1');
    const second = fn({ agents: [vEarly, agent('v-late', { taskType: 'research', startedAt: at(1) })], roles: ROLES, now: T0, prev: first.seats });
    assert.equal(seatOf(second, 'v-early').seatId, 'research-visitor-1', 'not bumped');
    assert.equal(seatOf(second, 'v-late').seatId, 'research-visitor-2');
    const noMemory = fn({ agents: [vEarly, agent('v-late', { taskType: 'research', startedAt: at(1) })], roles: ROLES, now: T0 });
    assert.equal(seatOf(noMemory, 'v-late').seatId, 'research-visitor-1', 'without prev the order decides (what the server did before)');
  }
});

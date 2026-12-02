// Round 8: อั่งเปา session lifecycle (G), teams (H) and seats (F). Pure functions — synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveState, transition, planEnd, teamOf, teamSnapshot, SessionError, PAUSE_AFTER_MS, NAP_MS } from '../lib/sessions.mjs';
import { assignSeats, ROOMS, LIVING_ROW } from '../lib/seats.mjs';

const T0 = Date.parse('2026-12-01T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const session = (extra = {}) => ({ chatId: 'chat_s1aaaa', kind: 'session', role: 'angpao', state: 'active', status: 'done', updatedAt: iso(T0), agentId: 'angpao-claude-s1aaaa', ...extra });

test('effectiveState: running → active, quiet > PAUSE_AFTER_MS → paused, explicit pause, ended wins, direct chats → null', () => {
  assert.equal(effectiveState(session(), T0 + 1000), 'active');
  assert.equal(effectiveState(session(), T0 + PAUSE_AFTER_MS + 1), 'paused');
  assert.equal(effectiveState(session({ status: 'running' }), T0 + PAUSE_AFTER_MS * 9), 'active');
  assert.equal(effectiveState(session({ state: 'paused' }), T0), 'paused');
  assert.equal(effectiveState(session({ state: 'ended', status: 'running' }), T0), 'ended');
  assert.equal(effectiveState({ kind: 'direct', role: 'phayu' }, T0), null);
});

test('transitions: pause/resume, resume after pause stamps resumedAt, boot pauses, direct chats untouched', () => {
  const s = session();
  assert.deepEqual(transition(s, 'pause', T0), { state: 'paused' });
  const paused = { ...s, state: 'paused' };
  const r = transition(paused, 'resume', T0 + 5000);
  assert.equal(r.state, 'active');
  assert.equal(r.resumedAt, iso(T0 + 5000));
  assert.equal(transition(paused, 'turn_start', T0 + 7000).resumedAt, iso(T0 + 7000), 'a turn on a paused session resumes it');
  assert.equal(transition(s, 'turn_start', T0).resumedAt, undefined, 'an active session is not "resumed"');
  assert.deepEqual(transition(s, 'boot', T0), { state: 'paused' });
  assert.deepEqual(transition({ ...s, state: 'ended' }, 'boot', T0), {});
  assert.deepEqual(transition({ kind: 'direct' }, 'turn_start', T0), {});
  assert.throws(() => transition(s, 'nope', T0), SessionError);
});

test('session-end: success → ended (+endedAt), failure → stays active with an error badge; ended is read-only', () => {
  const s = session({ pendingEnd: 'wait' });
  const ok = transition(s, 'turn_end', T0, { ok: true, skill: 'session-end' });
  assert.deepEqual(ok, { state: 'ended', endedAt: iso(T0), lastError: null, pendingEnd: null });
  const bad = transition(s, 'turn_end', T0, { ok: false, skill: 'session-end' });
  assert.equal(bad.state, 'active');
  assert.equal(bad.lastError, 'session_end_failed');
  assert.deepEqual(transition(s, 'turn_end', T0, { ok: true, skill: 'session-start' }), { state: 'active' }, 'other skills never end a session');
  assert.deepEqual(transition(s, 'turn_end', T0, { ok: true, skill: null }), { state: 'active' });
  assert.equal(transition({ ...s, lastError: 'session_end_failed' }, 'turn_start', T0, { skill: 'session-end' }).lastError, null, 'retrying clears the badge');
  const ended = { ...s, ...ok };
  for (const ev of ['turn_start', 'pause', 'resume']) {
    assert.throws(() => transition(ended, ev, T0), (e) => e instanceof SessionError && e.status === 409 && e.code === 'session_ended', ev);
  }
});

const agent = (id, extra = {}) => ({ agentId: id, role: 'phayu', engine: 'claude', status: 'done', sessionId: 'chat_s1aaaa', startedAt: iso(T0), lastActivityAt: iso(T0), doneAt: null, ...extra });

test('planEnd: no running teammates → end; running + no policy → ask; wait → defer; stop → stop them; detach → end and let them run', () => {
  const done = agent('a1');
  const run1 = agent('a2', { status: 'working' });
  const run2 = agent('a3', { status: 'thinking', role: 'taifoon' });
  assert.deepEqual(planEnd([done], null), { action: 'end', stop: [], running: [] });
  assert.equal(planEnd([done, run1], null).action, 'ask');
  assert.deepEqual(planEnd([done, run1], null).running.map((a) => a.agentId), ['a2']);
  assert.equal(planEnd([run1], 'wait').action, 'defer');
  assert.deepEqual(planEnd([run1, run2, done], 'stop').stop, ['a2', 'a3']);
  const d = planEnd([run1], 'detach');
  assert.equal(d.action, 'end');
  assert.deepEqual(d.stop, []);
  assert.throws(() => planEnd([run1], 'kill'), SessionError);
});

test('teamOf: same sessionId, minus the session orchestrator itself; snapshot keeps summaries only', () => {
  const s = session();
  const list = [agent('angpao-claude-s1aaaa', { role: 'angpao' }), agent('a1'), agent('a2', { sessionId: 'chat_other1' }), agent('a3', { sessionId: null })];
  assert.deepEqual(teamOf(list, s).map((a) => a.agentId), ['a1']);
  const snap = teamSnapshot([{ ...agent('a1'), task: 't', report: 'r', feed: [{ text: 'x' }], files: [{ path: 'p' }] }]);
  assert.deepEqual(Object.keys(snap[0]).sort(), ['agentId', 'doneAt', 'engine', 'report', 'role', 'startedAt', 'status', 'task', 'via'].sort());
});

// ---- seats ---------------------------------------------------------------------------------------
const ROLES = [
  { id: 'angpao', room: 'head' }, { id: 'phayu', room: 'dev' }, { id: 'taifoon', room: 'qa' }, { id: 'timsum', room: 'design' }, { id: 'bonus', room: 'research' }, { id: 'kanom', room: 'hotdesk' },
];
const sess = (id, extra = {}) => ({ sessionId: id, chatId: id, agentId: `angpao-claude-${id.slice(5)}`, state: 'active', status: 'done', updatedAt: iso(T0), resumedAt: null, ...extra });
const seatOf = (r, key) => r.seats.find((s) => s.key === key || s.agentId === key);

test('seats: newest open session gets the main boss desk, the next one a second boss desk (r19); paused sleeps; ended is not drawn', () => {
  const sessions = [sess('chat_new111', { updatedAt: iso(T0 + 1000), status: 'running' }), sess('chat_old111', { state: 'paused' }), sess('chat_end111', { state: 'ended' })];
  const r = assignSeats({ sessions, roles: ROLES, now: T0 + 2000 });
  assert.deepEqual(['room', 'seatId', 'pose'].map((k) => seatOf(r, 'session:chat_new111')[k]), ['head', 'head-1', 'work']);
  assert.deepEqual(['room', 'seatId', 'pose'].map((k) => seatOf(r, 'session:chat_old111')[k]), ['head', 'head-2', 'sleep-desk']);
  assert.equal(seatOf(r, 'session:chat_end111'), undefined);
});

test('seats: running teammates take home desks; a full room overflows to the living room with a laptop; never two cats per seat', () => {
  const sessions = [sess('chat_s1aaaa')];
  const devs = Array.from({ length: ROOMS.dev + 3 }, (_, i) => agent(`dev${i}`, { status: 'working', startedAt: iso(T0 + i) }));
  const r = assignSeats({ agents: devs, sessions, roles: ROLES, now: T0 + 10000 });
  const mine = devs.map((a) => seatOf(r, a.agentId));
  assert.deepEqual(mine.slice(0, ROOMS.dev).map((s) => s.seatId), ['dev-1', 'dev-2', 'dev-3', 'dev-4'], 'first come, first desk (stable)');
  for (const s of mine.slice(ROOMS.dev)) {
    assert.equal(s.room, 'living');
    assert.equal(s.pose, 'laptop', 'overflow cats are clearly working');
  }
  const ids = r.seats.map((s) => s.seatId);
  assert.equal(new Set(ids).size, ids.length, 'unique seats');
});

test('seats: living room grows rows instead of stacking; personas without a room (hotdesk) work there', () => {
  const many = Array.from({ length: LIVING_ROW.length * 2 + 1 }, (_, i) => agent(`k${i}`, { role: 'kanom', status: 'working', startedAt: iso(T0 + i) }));
  const r = assignSeats({ agents: many, sessions: [sess('chat_s1aaaa')], roles: ROLES, now: T0 });
  assert.equal(r.layout.livingRows, 3);
  assert.ok(many.every((a) => seatOf(r, a.agentId).room === 'living'));
  assert.deepEqual(seatOf(r, 'k0').kind, 'sofa');
  assert.deepEqual(seatOf(r, `k${LIVING_ROW.length}`).row, 1);
  const unknown = assignSeats({ agents: [agent('x', { role: 'not-in-roster', status: 'working' })], sessions: [sess('chat_s1aaaa')], roles: ROLES, now: T0 });
  assert.equal(seatOf(unknown, 'x').room, 'living');
});

test('seats: finished teammate naps (NAP_MS) then leaves; paused team naps; resumed team is back at desks; ended team leaves', () => {
  const finished = agent('f1', { doneAt: iso(T0) });
  const active = [sess('chat_s1aaaa')];
  assert.equal(seatOf(assignSeats({ agents: [finished], sessions: active, roles: ROLES, now: T0 + 1000 }), 'f1').pose, 'nap');
  assert.equal(seatOf(assignSeats({ agents: [finished], sessions: active, roles: ROLES, now: T0 + NAP_MS + 1 }), 'f1'), undefined, 'walked out');
  const paused = [sess('chat_s1aaaa', { state: 'paused' })];
  const p = seatOf(assignSeats({ agents: [finished], sessions: paused, roles: ROLES, now: T0 + NAP_MS * 10 }), 'f1');
  assert.deepEqual([p.room, p.pose], ['living', 'nap']);
  const resumed = [sess('chat_s1aaaa', { resumedAt: iso(T0 + NAP_MS * 10) })];
  const back = seatOf(assignSeats({ agents: [finished], sessions: resumed, roles: ROLES, now: T0 + NAP_MS * 11 }), 'f1');
  assert.deepEqual([back.room, back.pose], ['dev', 'idle']);
  const ended = [sess('chat_s1aaaa', { state: 'ended' })];
  assert.equal(seatOf(assignSeats({ agents: [finished], sessions: ended, roles: ROLES, now: T0 + 1000 }), 'f1'), undefined);
});

test('seats: end-session cascade — "let them finish" keeps running teammates at work after the session ended', () => {
  const ended = [sess('chat_s1aaaa', { state: 'ended' })];
  const agents = [agent('run', { status: 'working' }), agent('done', { doneAt: iso(T0) })];
  const r = assignSeats({ agents, sessions: ended, roles: ROLES, now: T0 + 1000 });
  assert.equal(seatOf(r, 'run').pose, 'work');
  assert.equal(seatOf(r, 'done'), undefined);
  // a teammate whose session is unknown (history pruned) is treated as ended
  assert.equal(seatOf(assignSeats({ agents: [agent('ghost', { sessionId: 'chat_gone11', doneAt: iso(T0) })], sessions: [], roles: ROLES, now: T0 + 1 }), 'ghost'), undefined);
});

test('seats: two sessions never share seats (teams scoped by sessionId)', () => {
  const sessions = [sess('chat_aaaaaa', { updatedAt: iso(T0 + 5) }), sess('chat_bbbbbb')];
  const agents = [
    agent('a-dev', { sessionId: 'chat_aaaaaa', status: 'working' }),
    agent('b-dev', { sessionId: 'chat_bbbbbb', status: 'working' }),
    agent('b-qa', { sessionId: 'chat_bbbbbb', role: 'taifoon', status: 'working' }),
  ];
  const r = assignSeats({ agents, sessions, roles: ROLES, now: T0 });
  assert.equal(seatOf(r, 'a-dev').sessionId, 'chat_aaaaaa');
  assert.equal(seatOf(r, 'b-qa').sessionId, 'chat_bbbbbb');
  const ids = r.seats.map((s) => s.seatId);
  assert.equal(new Set(ids).size, ids.length);
});

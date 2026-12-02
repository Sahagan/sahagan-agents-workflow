// Seat assignment (round 8, contract F + G/H). Pure: no I/O, `now` injected. The server sends the result in
// /api/state → `seats`, so the UI only maps (room, index) to tiles and draws — it never decides who sits where.
//
// Rooms and capacity (desks):  head 1 (+ 4 meeting-table seats) · dev 4 · qa 2 · design 2 · research 2
// Living room (ห้องนั่งเล่น): rows of 8 — 3 sofa, 2 bean bags, 3 floor cushions — and as many rows as needed
// (layout.livingRows), so two cats never share a seat. Personas with room "hotdesk" (or no room) sit there.
//
// Who is drawn, where, in which pose:
//   session orchestrator   active → head desk "work"/"idle" · paused → head desk "sleep-desk" · ended → not drawn
//                          (the newest open session gets the head desk; other open sessions the meeting table)
//   teammate running       home-room desk "work"; room full → living room "laptop" (clearly working)
//   teammate not running   session paused → living "nap" · session ended → gone
//                          session active → finished < NAP_MS ago → living "nap" (after the envelope);
//                          the session was resumed after it finished → back at its desk "idle"; else gone
//   no session (a terminal session, old events) → running/idle at the desk, finished → nap rule
//
// Round 10 — task rooms (roomByTask, default on; persona office.roam: false opts out):
//   a RUNNING teammate whose agent.taskType points at another room works there with a laptop:
//   a visitor seat of that room first (VISITORS, kind "visitor"), then a free desk (kind "desk"), pose "laptop";
//   both full → living room "laptop" (reason "overflow"). Never two cats on one seat.
//   Every seat says why it was picked: reason 'home' | 'task' | 'overflow', plus the agent's taskType.
//   Idle / napping teammates are never moved by their task (home desk / living room as before).
// Round 12 (r11 QA): (1) a visitor never displaces an idle owner — a task seat may fall back to a desk only while
// enough desks stay free for that room's owners who will sit at home (idle at their desk); (2) `prev` (the last
// result — the server keeps it in memory) keeps a visitor on the visitor seat it already has and seats settled
// visitors before newcomers to that room, so a cat that changes room later never bumps one already sitting
// (same as web/seats.js).
// Round 10 QA (r9): a second open session sits at the far side of the meeting table (MEETING_ORDER), so its
// name tag does not cover the head desk's.
// r19 — the boss room holds several อั่งเปา sessions: `bossSeats` desks (office/config.json, default 4, 1–6; web/world.js
// SEATS.head draws them). Every visible orchestrator session — an open office session or an active VS Code / terminal /
// Codex session (lib/threads.mjs externalSessions) — gets its own desk, STABLE per session (the previous result keeps it).
// Desk 0 is the main desk: its occupant keeps it while visible; when it frees up the most recently active session
// takes it. Beyond capacity → the living room (overflow). An "away" (idle walk-out) or ended session is not drawn, and
// neither are its resting teammates.
import { NAP_MS, isRunning } from './sessions.mjs';
import { TASK_ROOM } from './tasktype.mjs';

export const ROOMS = { head: 1, dev: 4, qa: 2, design: 2, research: 2 };
export const MEETING_SEATS = 4;
export const MEETING_ORDER = [1, 2, 3, 0]; // tile indexes (web/world.js MEETING), farthest from the head desk first
export const VISITORS = { dev: 2, qa: 2, design: 2, research: 2 };
export const LIVING_ROW = ['sofa', 'sofa', 'sofa', 'beanbag', 'beanbag', 'cushion', 'cushion', 'cushion'];
const ORCHESTRATOR = 'angpao';

const homeRoom = (roleRoom) => (roleRoom && Object.prototype.hasOwnProperty.call(ROOMS, roleRoom) ? roleRoom : 'living');

// agents: reducer output · sessions: chat.sessions() · roles: roster roles [{ id, room, roam? }]
// roomByTask: office/config.json "roomByTask" (default true)
// → { seats: [{ key, agentId, sessionId, role, room, seatId, index, row, kind, pose, reason, taskType }], layout }
export const BOSS_SEATS = 4;
// r20: `caps` = the room capacities of the current world size (web/worldkit.js seatCaps(layout): head = private offices,
// dev / qa / design / research = furniture stations). Then there are no separate visitor seats: a roaming cat uses a free
// station of its task room (an easel, a lab bench…). Without caps: the classic office (ROOMS, VISITORS, bossSeats).
export const assignSeats = ({ agents = [], sessions = [], roles = [], now = Date.now(), roomByTask = true, prev = null, bossSeats = BOSS_SEATS, caps = null } = {}) => {
  const bossCap = caps ? Math.max(1, Number(caps.head) || 1) : Math.max(1, Math.min(6, Number(bossSeats) || BOSS_SEATS));
  const CAP = caps ? { dev: caps.dev | 0, qa: caps.qa | 0, design: caps.design | 0, research: caps.research | 0 } : ROOMS;
  const VIS = caps ? { dev: 0, qa: 0, design: 0, research: 0 } : VISITORS;
  const roleById = new Map(roles.map((r) => [r.id, r]));
  const prevByKey = new Map((Array.isArray(prev) ? prev : []).map((x) => [x.key, x]));
  const ownersWaiting = { dev: 0, qa: 0, design: 0, research: 0 }; // idle owners not seated yet, per room
  const sessionById = new Map(sessions.map((s) => [s.sessionId, s]));
  const taken = { head: new Set(), meeting: new Set(), dev: new Set(), qa: new Set(), design: new Set(), research: new Set(), living: new Set() };
  const visitorsTaken = { dev: new Set(), qa: new Set(), design: new Set(), research: new Set() };
  const seats = [];

  const free = (set, cap) => {
    for (let i = 0; cap === undefined || i < cap; i++) if (!set.has(i)) return i;
    return -1;
  };
  const push = (entry, room, index, kind, pose, reason, seatId = `${room}-${index + 1}`) =>
    seats.push({ ...entry, room, seatId, index, row: room === 'living' ? Math.floor(index / LIVING_ROW.length) : 0, kind, pose, reason });
  const toLiving = (entry, pose, reason) => {
    const index = free(taken.living);
    taken.living.add(index);
    push(entry, 'living', index, LIVING_ROW[index % LIVING_ROW.length], pose, reason);
  };
  // home seat: head desk → meeting table; a room desk; full → living room "laptop" (overflow)
  const place = (entry, room, pose) => {
    if (room === 'living') return toLiving(entry, pose, 'home');
    if (room === 'head') {
      const index = free(taken.head, bossCap);
      if (index >= 0) {
        taken.head.add(index);
        return push(entry, 'head', index, 'desk', pose, 'home');
      }
    } else {
      const index = free(taken[room], CAP[room]);
      if (index >= 0) {
        taken[room].add(index);
        return push(entry, room, index, 'desk', pose, 'home');
      }
    }
    return toLiving(entry, pose === 'work' ? 'laptop' : pose, 'overflow'); // a working cat works there with a laptop
  };
  // task seat (round 10): visitor seat → free desk in the task room, pose "laptop"; full → living "laptop"
  const placeTask = (entry, room) => {
    const was = prevByKey.get(entry.key);
    let v = was && was.room === room && was.kind === 'visitor' && was.index < VIS[room] && !visitorsTaken[room].has(was.index) ? was.index : -1;
    if (v < 0 && VIS[room] > 0) v = free(visitorsTaken[room], VIS[room]);
    if (v >= 0) {
      visitorsTaken[room].add(v);
      return push(entry, room, v, 'visitor', 'laptop', 'task', `${room}-visitor-${v + 1}`);
    }
    const d = free(taken[room], CAP[room]);
    if (d >= 0 && CAP[room] - taken[room].size > ownersWaiting[room]) {
      taken[room].add(d);
      return push(entry, room, d, 'desk', 'laptop', 'task');
    }
    return toLiving(entry, 'laptop', 'overflow');
  };

  // 1. open sessions' orchestrators → boss desks (r19: several, stable per session; see the header)
  const sessionAgents = new Set();
  const recent = (x) => x.lastActivityAt || x.updatedAt || '';
  const open = sessions.filter((s) => s.state === 'active' || s.state === 'paused').sort((a, b) => (recent(a) < recent(b) ? 1 : recent(a) > recent(b) ? -1 : 0));
  const key = (s) => `session:${s.sessionId}`;
  const poseOf = (s) => {
    const agent = s.agentId ? agents.find((a) => a.agentId === s.agentId) : null;
    return s.state === 'paused' ? 'sleep-desk' : s.status === 'running' || (agent && isRunning(agent)) ? 'work' : 'idle';
  };
  const entryOf = (s) => ({ key: key(s), agentId: s.agentId || null, sessionId: s.sessionId, role: ORCHESTRATOR, taskType: null });
  const deskOf = new Map(); // session id → boss desk index
  // a) keep last time's desks (stable seats)
  for (const s of open) {
    const was = prevByKey.get(key(s));
    if (was && was.room === 'head' && was.index < bossCap && !taken.head.has(was.index)) {
      taken.head.add(was.index);
      deskOf.set(s.sessionId, was.index);
    }
  }
  // b) the main desk is free → the most recently active session moves there (only then: no shuffling on every event)
  if (!taken.head.has(0)) {
    const s = open[0];
    if (s) {
      if (deskOf.has(s.sessionId)) taken.head.delete(deskOf.get(s.sessionId));
      taken.head.add(0);
      deskOf.set(s.sessionId, 0);
    }
  }
  // c) newcomers: the next free desk, most recent first; full → living room
  for (const s of open) {
    if (s.agentId) sessionAgents.add(s.agentId);
    if (deskOf.has(s.sessionId)) push(entryOf(s), 'head', deskOf.get(s.sessionId), 'desk', poseOf(s), 'home');
    else place(entryOf(s), 'head', poseOf(s));
  }
  for (const s of sessions) if (s.agentId) sessionAgents.add(s.agentId); // an ended session's own cat is never a teammate

  // 2. everyone else: running first (they need desks), then by first appearance (stable seats).
  //    Running cats at home are seated before running roamers, so a visitor never takes an owner's desk.
  const taskRoomOf = (a, home) => {
    if (!roomByTask || a.role === ORCHESTRATOR || roleById.get(a.role)?.roam === false) return null;
    const room = TASK_ROOM[a.taskType];
    return room && room !== home ? room : null;
  };
  const homeOf = (a) => (a.role === ORCHESTRATOR ? 'head' : homeRoom(roleById.get(a.role)?.room));
  const roams = (a) => isRunning(a) && taskRoomOf(a, homeOf(a)) !== null;
  // a visitor that already sits in its task room is seated before newcomers to that room
  const settled = (a) => {
    const w = prevByKey.get(a.agentId);
    return w && w.kind === 'visitor' && w.room === TASK_ROOM[a.taskType] ? 0 : 1;
  };
  // where a teammate that is NOT running goes: 'nap' (living room) | 'idle' (home desk) | null (not drawn)
  const resting = (a) => {
    const s = a.sessionId ? sessionById.get(a.sessionId) : null;
    const state = s ? s.state : a.sessionId ? 'ended' : null; // a session we no longer know about is history
    if (state === 'ended' || state === 'away') return null; // r19: an away session's team walked out with it
    if (state === 'paused') return 'nap';
    const doneAt = a.doneAt ? Date.parse(a.doneAt) : null;
    if (doneAt !== null && now - doneAt < NAP_MS) return 'nap';
    const resumedAt = s && s.resumedAt ? Date.parse(s.resumedAt) : null;
    if (resumedAt !== null && resumedAt >= (doneAt ?? Date.parse(a.lastActivityAt || 0))) return 'idle'; // resumed → back at their desks
    if (!a.sessionId && doneAt === null) return 'idle'; // no session: the old idle-at-desk behaviour
    return null;
  };
  const rest = agents
    .filter((a) => !sessionAgents.has(a.agentId) && a.role !== 'user')
    .sort(
      (a, b) =>
        Number(isRunning(b)) - Number(isRunning(a)) ||
        Number(roams(a)) - Number(roams(b)) ||
        (roams(a) && roams(b) ? settled(a) - settled(b) : 0) ||
        Date.parse(a.startedAt || a.lastActivityAt || 0) - Date.parse(b.startedAt || b.lastActivityAt || 0),
    );
  for (const a of rest) if (!isRunning(a) && resting(a) === 'idle' && homeOf(a) in ownersWaiting) ownersWaiting[homeOf(a)] += 1;
  for (const a of rest) {
    const room = homeOf(a);
    const entry = { key: a.agentId, agentId: a.agentId, sessionId: a.sessionId || null, role: a.role, taskType: a.taskType || null };
    if (isRunning(a)) {
      const task = taskRoomOf(a, room);
      if (task) placeTask(entry, task);
      else place(entry, room, 'work');
      continue;
    }
    const plan = resting(a);
    if (plan === 'nap') place(entry, 'living', 'nap');
    else if (plan === 'idle') {
      if (room in ownersWaiting) ownersWaiting[room] -= 1;
      place(entry, room, 'idle');
    }
  }

  const livingUsed = taken.living.size ? Math.max(...taken.living) + 1 : 0;
  return {
    seats,
    layout: {
      rooms: { ...ROOMS, ...CAP, head: bossCap, meeting: MEETING_SEATS },
      visitors: { ...VIS },
      roomByTask,
      livingRowSize: LIVING_ROW.length,
      livingRow: LIVING_ROW,
      livingRows: Math.max(1, Math.ceil(livingUsed / LIVING_ROW.length)),
    },
  };
};

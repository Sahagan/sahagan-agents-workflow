/* Agent Office — seat assignment, browser port of lib/seats.mjs (round 8, contract F + G/H; round 10: task rooms).
 * The live server sends state.seats and the UI only renders them; this port is used by the mock source and
 * as a fallback for a server that predates round 8 (no `seats` in /api/state). Keep the two in sync.
 * Round 10: a RUNNING teammate whose agent.taskType is another room's work sits there on a laptop — a visitor
 * seat first (kind 'visitor', its own index space), then a free desk; both full → living room 'laptop' ('overflow').
 * `prev` (the last result) keeps a visitor on the seat it already has, so a cat that re-seats later never bumps one
 * that is sitting down already (round 12: the server does the same). Round 12: a visitor's desk fallback leaves
 * enough desks for that room's idle owners — a visitor never displaces an idle owner. */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});
  const ROOMS = { head: 1, dev: 4, qa: 2, design: 2, research: 2 };
  const MEETING_SEATS = 4;
  const MEETING_ORDER = [1, 2, 3, 0]; // farthest from the head desk first (r9 QA: no tag overlap)
  const VISITORS = { dev: 2, qa: 2, design: 2, research: 2 };
  const LIVING_ROW = ['sofa', 'sofa', 'sofa', 'beanbag', 'beanbag', 'cushion', 'cushion', 'cushion'];
  const RUNNING = new Set(['working', 'thinking', 'waiting', 'limited']);
  const ORCH = 'angpao';
  const TASK_ROOM = { research: 'research', dev: 'dev', design: 'design', qa: 'qa' };
  O.isRunningAgent = (a) => !!a && RUNNING.has(a.status);

  O.assignSeats = function ({ agents = [], sessions = [], roles = [], now = Date.now(), napMs = 120000, roomByTask = true, prev = null } = {}) {
    const roleById = new Map(roles.map((r) => [r.id, r]));
    const sessionById = new Map(sessions.map((s) => [s.sessionId, s]));
    const prevByKey = new Map((Array.isArray(prev) ? prev : []).map((x) => [x.key, x]));
    const ownersWaiting = { dev: 0, qa: 0, design: 0, research: 0 };
    const taken = { head: new Set(), meeting: new Set(), dev: new Set(), qa: new Set(), design: new Set(), research: new Set(), living: new Set() };
    const visitorsTaken = { dev: new Set(), qa: new Set(), design: new Set(), research: new Set() };
    const seats = [];
    const homeRoom = (r) => (r && Object.prototype.hasOwnProperty.call(ROOMS, r) ? r : 'living');
    const free = (set, cap) => {
      for (let i = 0; cap === undefined || i < cap; i++) if (!set.has(i)) return i;
      return -1;
    };
    const push = (entry, room, index, kind, pose, reason, seatId) =>
      seats.push(Object.assign({}, entry, { room, seatId: seatId || `${room}-${index + 1}`, index, row: room === 'living' ? Math.floor(index / LIVING_ROW.length) : 0, kind, pose, reason }));
    const toLiving = (entry, pose, reason) => {
      const index = free(taken.living);
      taken.living.add(index);
      push(entry, 'living', index, LIVING_ROW[index % LIVING_ROW.length], pose, reason);
    };
    const place = (entry, room, pose) => {
      if (room === 'living') return toLiving(entry, pose, 'home');
      if (room === 'head') {
        const index = free(taken.head, ROOMS.head);
        if (index >= 0) {
          taken.head.add(index);
          return push(entry, 'head', index, 'desk', pose, 'home');
        }
        const m = MEETING_ORDER.find((i) => !taken.meeting.has(i));
        if (m !== undefined) {
          taken.meeting.add(m);
          return push(entry, 'meeting', m, 'meeting', pose, 'home');
        }
      } else {
        const index = free(taken[room], ROOMS[room]);
        if (index >= 0) {
          taken[room].add(index);
          return push(entry, room, index, 'desk', pose, 'home');
        }
      }
      return toLiving(entry, pose === 'work' ? 'laptop' : pose, 'overflow');
    };
    const placeTask = (entry, room) => {
      const was = prevByKey.get(entry.key);
      let v = was && was.room === room && was.kind === 'visitor' && !visitorsTaken[room].has(was.index) && was.index < VISITORS[room] ? was.index : -1;
      if (v < 0) v = free(visitorsTaken[room], VISITORS[room]);
      if (v >= 0) {
        visitorsTaken[room].add(v);
        return push(entry, room, v, 'visitor', 'laptop', 'task', `${room}-visitor-${v + 1}`);
      }
      const d = free(taken[room], ROOMS[room]);
      if (d >= 0 && ROOMS[room] - taken[room].size > ownersWaiting[room]) {
        taken[room].add(d);
        return push(entry, room, d, 'desk', 'laptop', 'task');
      }
      return toLiving(entry, 'laptop', 'overflow');
    };

    const sessionAgents = new Set();
    const open = sessions.filter((s) => s.state === 'active' || s.state === 'paused').sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    for (const s of open) {
      const agent = s.agentId ? agents.find((a) => a.agentId === s.agentId) : null;
      if (s.agentId) sessionAgents.add(s.agentId);
      const pose = s.state === 'paused' ? 'sleep-desk' : s.status === 'running' || (agent && O.isRunningAgent(agent)) ? 'work' : 'idle';
      place({ key: `session:${s.sessionId}`, agentId: s.agentId || null, sessionId: s.sessionId, role: ORCH, taskType: null }, 'head', pose);
    }
    for (const s of sessions) if (s.agentId) sessionAgents.add(s.agentId);
    const t = (x) => Date.parse(x || 0) || 0;
    const taskRoomOf = (a, home) => {
      if (!roomByTask || a.role === ORCH || (roleById.get(a.role) || {}).roam === false) return null;
      const room = TASK_ROOM[a.taskType];
      return room && room !== home ? room : null;
    };
    const homeOf = (a) => (a.role === ORCH ? 'head' : homeRoom((roleById.get(a.role) || {}).room));
    const roams = (a) => O.isRunningAgent(a) && taskRoomOf(a, homeOf(a)) !== null;
    // a visitor that already sits in its task room is seated before newcomers to that room
    const settled = (a) => {
      const w = prevByKey.get(a.agentId);
      return w && w.kind === 'visitor' && w.room === TASK_ROOM[a.taskType] ? 0 : 1;
    };
    const rest = agents
      .filter((a) => !sessionAgents.has(a.agentId) && a.role !== 'user')
      .sort((a, b) => Number(O.isRunningAgent(b)) - Number(O.isRunningAgent(a)) || Number(roams(a)) - Number(roams(b)) ||
        (roams(a) && roams(b) ? settled(a) - settled(b) : 0) || t(a.startedAt || a.lastActivityAt) - t(b.startedAt || b.lastActivityAt));
    const resting = (a) => {
      const s = a.sessionId ? sessionById.get(a.sessionId) : null;
      const state = s ? s.state : a.sessionId ? 'ended' : null;
      if (state === 'ended') return null;
      if (state === 'paused') return 'nap';
      const doneAt = a.doneAt ? t(a.doneAt) : null;
      if (doneAt !== null && now - doneAt < napMs) return 'nap';
      const resumedAt = s && s.resumedAt ? t(s.resumedAt) : null;
      if (resumedAt !== null && resumedAt >= (doneAt != null ? doneAt : t(a.lastActivityAt))) return 'idle';
      if (!a.sessionId && doneAt === null) return 'idle';
      return null;
    };
    for (const a of rest) if (!O.isRunningAgent(a) && resting(a) === 'idle' && homeOf(a) in ownersWaiting) ownersWaiting[homeOf(a)] += 1;
    for (const a of rest) {
      const room = homeOf(a);
      const entry = { key: a.agentId, agentId: a.agentId, sessionId: a.sessionId || null, role: a.role, taskType: a.taskType || null };
      if (O.isRunningAgent(a)) {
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
        rooms: Object.assign({}, ROOMS, { meeting: MEETING_SEATS }), visitors: Object.assign({}, VISITORS), roomByTask,
        livingRowSize: LIVING_ROW.length, livingRow: LIVING_ROW, livingRows: Math.max(1, Math.ceil(livingUsed / LIVING_ROW.length)),
      },
    };
  };
})();

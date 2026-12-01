// Synthetic Codex rollouts only. The UUIDs, messages, and tool inputs are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createChatManager } from '../lib/chat.mjs';
import { assignSeats } from '../lib/seats.mjs';
import { roster } from '../lib/team.mjs';
import { createCodexWatcher } from '../lib/codex-watch.mjs';
import { officePaths, writeJson } from '../lib/paths.mjs';
import { readEvents } from '../lib/events.mjs';
import { buildHandoff, writeHandoff } from '../lib/handoff.mjs';
import { reduce } from '../lib/reducer.mjs';
import { OFFICE_DIR, POSIX_ONLY, fakeBin, rm, tmpWorkspace, waitFor, withPath } from './helpers.mjs';

const PARENT = '10000000-0000-4000-8000-000000000000';
const CHILDREN = [
  { role: 'phayu', id: '20000000-0000-4000-8000-000000000001', agentPath: '/root/worker-a', args: { task_name: 'phayu' } },
  { role: 'timsum', id: '20000000-0000-4000-8000-000000000002', agentPath: '/root/timsum', args: { task_name: 'worker-b' } },
  { role: 'bonus', id: '30000000-0000-4000-8000-000000000003', agentPath: '/root/worker-c', args: { message: 'Role: โบนัส\nSynthetic roll-call.' } },
];
const parentTurnId = (n) => `07123456-9012-4000-8000-00000000000${n}`;
const helperTurnId = (i) => `07123457-9012-4000-8000-00000000000${i}`;
const NOTIFY = path.join(OFFICE_DIR, 'hooks', 'codex-notify.mjs');

// Runs inside the fake CLI launched by the real Console wrapper.
function replayTurn({ parent, children, notify }, parentTurnId, helperTurnId) {
  const fs = require('node:fs');
  const path = require('node:path');
  const { spawnSync } = require('node:child_process');
  const root = process.env.OFFICE_WORKSPACE;
  const counter = path.join(root, 'turn-count');
  const n = fs.existsSync(counter) ? Number(fs.readFileSync(counter)) + 1 : 1;
  fs.writeFileSync(counter, String(n));
  if (n > 1 && (!process.argv.includes('resume') || !process.argv.includes(parent))) process.exit(9);
  console.log(JSON.stringify({ type: 'thread.started', thread_id: parent }));
  const home = process.env.CODEX_HOME;
  const now = new Date();
  const day = [String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')];
  const old = path.join(home, 'sessions', '2001', '01', '01');
  const recent = path.join(home, 'sessions', ...day);
  const file = (dir, id) => path.join(dir, `rollout-synthetic-${id}.jsonl`);
  const add = (where, type, payload) => fs.appendFileSync(where, JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + '\n');
  const rollout = file(old, parent);
  fs.mkdirSync(old, { recursive: true });
  fs.mkdirSync(recent, { recursive: true });
  if (n === 1) add(rollout, 'session_meta', { id: parent, cwd: root, source: 'exec' });
  const start = (where, turn) => add(where, 'event_msg', { type: 'task_started', turn_id: turn });
  const stop = (where, turn) => add(where, 'event_msg', { type: 'task_complete', turn_id: turn, last_agent_message: 'Synthetic result.' });
  const hook = (id, turn) => {
    const payload = { type: 'agent-turn-complete', 'thread-id': id, 'turn-id': turn, 'last-assistant-message': 'Synthetic result.' };
    const result = spawnSync(process.execPath, [notify, JSON.stringify(payload)]);
    if (result.status !== 0) process.exit(8);
  };
  const call = (type, name, id, value) => {
    const payload = { type, name, call_id: id };
    if (type === 'function_call') payload.arguments = JSON.stringify(value);
    else if (type === 'custom_tool_call') payload.input = value;
    else payload.output = typeof value === 'string' ? value : JSON.stringify(value);
    add(rollout, 'response_item', payload);
  };
  const turn = parentTurnId(n);
  start(rollout, turn);
  const gate = path.join(root, `release-${n}`);
  const finish = () => {
    if (!fs.existsSync(gate)) return setTimeout(finish, 20);
    if (n === 2) {
      for (const [i, child] of children.entries()) {
        call('function_call', 'spawn_agent', `spawn-${i}`, child.args);
        call('function_call_output', undefined, `spawn-${i}`, { agent_id: child.id, agent_path: child.agentPath });
        const where = file(recent, child.id);
        const subTurn = helperTurnId(i);
        // The hook sees the same OFFICE_* environment as Angpao, even on a child notification.
        hook(child.id, subTurn);
        add(where, 'session_meta', { id: child.id, cwd: root, source: { subagent: { thread_spawn: { parent_thread_id: parent, agent_path: child.agentPath, agent_role: null } } } });
        start(where, subTurn);
        stop(where, subTurn);
        call('function_call', 'wait_agent', `wait-${i}`, { targets: [child.agentPath] });
        call('function_call_output', undefined, `wait-${i}`, { status: { [child.agentPath]: { completed: 'Synthetic result.' } }, timed_out: false });
      }
    }
    if (n === 4) {
      const commands = [
        "text(await tools.exec_command({cmd:'aw handoff --quiet'}))",
        "text(await tools.exec_command({cmd:'aw ask --check SYNTHETIC'}))",
        "text(await tools.exec_command({cmd:'node scripts/check.mjs --synthetic'}))",
        `const syntheticPrivateCode = "cmd: 'SYNTHETIC_HIDDEN'"; text(syntheticPrivateCode)`,
      ];
      const callId = (i) => `call_1234567890abcdefghijklmnopqrstuvwxyz${i}`;
      commands.forEach((input, i) => call('custom_tool_call', 'exec', callId(i), input));
      // Overlapping calls finish out of order. Keep their outcomes attached to the right label.
      [3, 1, 0, 2].forEach((i) => call('custom_tool_call_output', undefined, callId(i), `Chunk ID: synthetic\nProcess exited with code ${i === 1 ? 2 : 0}\nSYNTHETIC_OUTPUT`));
      fs.writeFileSync(path.join(root, 'context', 'session-state.json'), JSON.stringify({ taskId: 'ROLLCALL-03', goal: 'Synthetic roll-call', status: 'in_progress' }));
      fs.appendFileSync(path.join(root, 'projects', 'task-log.jsonl'), JSON.stringify({ taskId: 'ROLLCALL-03', status: 'completed', task: 'Synthetic roll-call' }) + '\n');
    }
    stop(rollout, turn);
    hook(parent, turn);
    console.log(JSON.stringify({ type: 'turn.completed' }));
  };
  finish();
}

test('four Codex Console turns replay three native roles, stable seats, one stop per turn and a completed handoff', { skip: POSIX_ONLY }, async (t) => {
  const root = tmpWorkspace();
  const home = path.join(root, 'codex-home');
  const bin = fakeBin({ codex: `(${replayTurn})(${JSON.stringify({ parent: PARENT, children: CHILDREN, notify: NOTIFY })}, ${parentTurnId}, ${helperTurnId});` });
  const restore = withPath(bin);
  const previousHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => {
    restore();
    if (previousHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousHome;
    rm(bin);
    rm(root);
  });
  const skill = path.join(root, '.agents', 'skills', 'session-end');
  fs.mkdirSync(skill, { recursive: true });
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: session-end\ndescription: Synthetic end\n---\n');
  let watcher = createCodexWatcher(root);
  let handoff;
  const chats = createChatManager({
    root, config: { maxConcurrentChats: 3 }, loginCheck: () => ({ ok: true }),
    onChange: (_chat, { turnEnded } = {}) => {
      if (!turnEnded) return;
      watcher.tick();
      handoff = writeHandoff(root);
    },
  });
  let previousSeats;
  const state = () => {
    const events = readEvents(root).sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
    const { agents } = reduce(events);
    const sessions = chats.sessions();
    const { seats } = assignSeats({ agents, sessions, roles: roster(root).roles, prev: previousSeats });
    previousSeats = seats;
    return { agents, sessions, seats, handoff };
  };
  const start = (message, chatId) => chats.start({ role: 'angpao', engine: 'codex', chatId, message });
  t.after(() => chats.stopAll());
  const session = await start('Synthetic first turn');
  const sid = session.chatId;
  const seatKey = `session:${sid}`;
  const seatPos = new Set();
  for (let n = 1; n <= 4; n++) {
    if (n > 1) await start(n === 4 ? '/session-end' : `Synthetic turn ${n}`, sid);
    let st = state();
    const seat = st.seats.find((s) => s.key === seatKey);
    assert.equal(seat?.pose, 'work');
    seatPos.add(seat.seatId);
    fs.writeFileSync(path.join(root, `release-${n}`), '');
    await waitFor(() => chats.get(sid).status === 'done');
    st = state();
    assert.equal(st.agents.find((a) => a.agentId === session.agentId).status, 'idle');
    if (n < 4) {
      const resting = st.seats.find((s) => s.key === seatKey);
      assert.equal(resting?.pose, 'idle');
      seatPos.add(resting.seatId);
    }
    if (n === 2) {
      const team = st.agents.filter((a) => a.parentAgentId === session.agentId);
      assert.equal(team.length, 3);
      for (const child of CHILDREN) {
        const agent = team.find((a) => a.agentId === `codex-${child.id}`);
        assert.deepEqual([agent?.role, agent?.sessionId, agent?.status], [child.role, sid, 'done']);
      }
      watcher = createCodexWatcher(root); // Resume the old rollout with its saved byte cursor.
    }
  }
  assert.equal(seatPos.size, 1);
  const st = state();
  assert.equal(st.sessions.find((s) => s.sessionId === sid).state, 'ended');
  assert.equal(st.seats.some((s) => s.key === seatKey), false);
  assert.match(st.handoff.markdown, /สถานะปัจจุบัน[^\n]+: completed/);
  assert.match(st.handoff.markdown, /ROLLCALL-03 \[completed\]/);

  const events = readEvents(root);
  const parent = events.filter((e) => e.agentId === session.agentId);
  assert.equal(parent.filter((e) => e.kind === 'turn_start').length, 4);
  assert.equal(parent.filter((e) => e.kind === 'turn_end').length, 4);
  assert.ok(parent.every((e) => !['subagent_spawn', 'subagent_done'].includes(e.kind)));
  const stops = events.filter((e) => e.kind === 'stop');
  assert.equal(stops.length, 7);
  assert.deepEqual(new Set(stops.map((e) => e.detail.turnId)),
    new Set([1, 2, 3, 4].map(parentTurnId).concat([0, 1, 2].map(helperTurnId))));
  assert.equal(new Set(stops.map((e) => `${e.sessionId}:${e.detail.turnId}`)).size, stops.length);
  const labels = parent.filter((e) => e.kind === 'tool_end' && e.detail.tool === 'exec');
  assert.deepEqual(Object.fromEntries(labels.map((e) => [e.summary, e.detail.ok])), {
    'exec: aw ask': false, 'exec: aw handoff': true, 'exec: node check.mjs': true, exec: true,
  });
  const feed = reduce(events).agents.find((a) => a.agentId === session.agentId).feed;
  assert.equal(feed.find((e) => e.text === 'exec: aw ask').ok, false);
  assert.equal(feed.find((e) => e.text === 'exec: aw handoff').ok, true);
  assert.doesNotMatch(JSON.stringify(events), /syntheticPrivateCode|SYNTHETIC_HIDDEN|SYNTHETIC_OUTPUT|scripts\/check/);

  spawnSync(process.execPath, [NOTIFY, JSON.stringify({ type: 'agent-turn-complete', 'thread-id': CHILDREN[0].id, 'turn-id': helperTurnId(0) })], {
    env: { ...process.env, OFFICE_WORKSPACE: root, OFFICE_AGENT_ID: session.agentId, OFFICE_ROLE: 'angpao', OFFICE_SESSION_ID: sid },
  });
  // Restart the watcher with a persisted cursor and deliver an already-processed turn again.
  createCodexWatcher(root).tick();
  assert.equal(readEvents(root).length, events.length);
});

test('an unattributed child waits for its parent, remains unassigned and thinks after a timed-out wait', (t) => {
  const root = tmpWorkspace();
  t.after(() => rm(root));
  const now = new Date();
  const day = [String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')];
  const sessionsDir = path.join(root, 'sessions');
  const dir = path.join(sessionsDir, ...day);
  fs.mkdirSync(dir, { recursive: true });
  const child = '40000000-0000-4000-8000-000000000001';
  const stamp = (type, payload) => JSON.stringify({ type, timestamp: new Date().toISOString(), payload }) + '\n';
  const parentFile = path.join(dir, `rollout-synthetic-${PARENT}.jsonl`);
  const childFile = path.join(dir, `rollout-synthetic-${child}.jsonl`);
  fs.writeFileSync(parentFile, stamp('session_meta', { id: PARENT, cwd: root }));
  fs.writeFileSync(childFile, stamp('session_meta', {
    id: child, cwd: root, source: { subagent: { thread_spawn: { parent_thread_id: PARENT, agent_path: '/root/helper' } } },
  }));
  fs.appendFileSync(childFile, stamp('event_msg', { type: 'task_started', turn_id: 'child-turn' }));
  const wait = (callId, status, timedOut) =>
    stamp('response_item', { type: 'function_call', name: 'wait_agent', call_id: callId }) +
    stamp('response_item', { type: 'function_call_output', call_id: callId, output: JSON.stringify({ status: { [child]: status }, timed_out: timedOut }) });
  fs.appendFileSync(parentFile, wait('wait-1', 'running', true));
  const watcher = createCodexWatcher(root, { sessionsDir });
  watcher.tick();
  assert.deepEqual(readEvents(root), []);
  const sid = 'chat_synthetic';
  writeJson(officePaths(root).chats, { [sid]: { chatId: sid, kind: 'session', sessionKey: PARENT, sessionId: sid, role: 'angpao', engine: 'codex', agentId: 'console-parent' } });
  watcher.tick();
  let events = readEvents(root);
  const agent = reduce(events).agents.find((a) => a.agentId === `codex-${child}`);
  assert.deepEqual([agent?.role, agent?.parentAgentId, agent?.sessionId, agent?.status], ['unassigned', 'console-parent', sid, 'thinking']);
  assert.equal(agent.activityCode, 'codex_turn_start');
  assert.match(buildHandoff({ events }), /สถานะปัจจุบัน[^\n]+: idle/, 'busy agents cannot supply a task status');
  fs.appendFileSync(parentFile, wait('wait-2', { errored: 'Synthetic failure.' }, false));
  watcher.tick();
  events = readEvents(root);
  assert.equal(events.filter((e) => e.kind === 'subagent_done' && e.agentId === agent.agentId).length, 1);
  assert.equal(reduce(events).agents.find((a) => a.agentId === agent.agentId).status, 'error');
});

// Synthetic Codex rollouts only. The UUIDs, messages, and tool inputs are invented.
//
// DROPPED: 'four Codex Console turns replay three native roles, stable seats, one stop per turn and a completed
//   handoff' — depends on createChatManager from lib/chat.mjs (removed with console mode).
//
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createCodexWatcher } from '../lib/codex-watch.mjs';
import { officePaths, writeJson } from '../lib/paths.mjs';
import { readEvents } from '../lib/events.mjs';
import { buildHandoff } from '../lib/handoff.mjs';
import { reduce } from '../lib/reducer.mjs';
import { rm, tmpWorkspace } from './helpers.mjs';

const PARENT = '10000000-0000-4000-8000-000000000000';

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

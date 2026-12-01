import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduce } from '../lib/reducer.mjs';
import { ev } from './helpers.mjs';

const T0 = Date.parse('2026-12-01T07:00:00.000Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();

test('prompt → thinking → working → idle(stop)', () => {
  const evs = [
    ev('session_start', { ts: at(0) }),
    ev('prompt', { ts: at(1), summary: 'แก้ bug login' }),
  ];
  let st = reduce(evs, { now: T0 + 2000 });
  assert.equal(st.agents[0].status, 'thinking');
  assert.equal(st.agents[0].task, 'แก้ bug login');

  evs.push(ev('tool_start', { ts: at(3), summary: 'Edit src/x.ts', detail: { tool: 'Edit', file: 'src/x.ts' } }));
  st = reduce(evs, { now: T0 + 4000 });
  assert.equal(st.agents[0].status, 'working');
  assert.equal(st.agents[0].activity, 'Edit src/x.ts');

  evs.push(ev('stop', { ts: at(5), summary: 'เสร็จ' }));
  st = reduce(evs, { now: T0 + 6000 });
  assert.equal(st.agents[0].status, 'idle');
});

test('working goes idle after 90s of silence', () => {
  const evs = [ev('tool_start', { ts: at(0), detail: { tool: 'Bash' } })];
  assert.equal(reduce(evs, { now: T0 + 30_000 }).agents[0].status, 'working');
  assert.equal(reduce(evs, { now: T0 + 91_000 }).agents[0].status, 'idle');
});

test('Notification → waiting; subagent spawn/done; error exit code', () => {
  const evs = [
    ev('status', { ts: at(0), detail: { state: 'waiting' }, summary: 'ต้องการ permission' }),
    ev('subagent_spawn', { ts: at(1), agentId: 'c1', role: 'taifoon', summary: 'review', detail: { parentAgentId: 'a1' } }),
    ev('subagent_spawn', { ts: at(2), agentId: 'c2', role: 'taifoon', summary: 'review 2' }),
    ev('subagent_done', { ts: at(3), agentId: 'c1', role: 'taifoon', detail: { exitCode: 0 } }),
    ev('subagent_done', { ts: at(4), agentId: 'c2', role: 'taifoon', detail: { exitCode: 2 } }),
  ];
  const st = reduce(evs, { now: T0 + 5000 });
  const by = Object.fromEntries(st.agents.map((a) => [a.agentId, a]));
  assert.equal(by.a1.status, 'waiting');
  assert.equal(by.c1.status, 'done');
  assert.equal(by.c1.parentAgentId, 'a1');
  assert.equal(by.c2.status, 'error');
  assert.equal(by.c1.index, 1);
  assert.equal(by.c2.index, 2);
});

test('limit events → limits + limited status; reset clears', () => {
  const evs = [
    ev('tool_start', { ts: at(0), detail: { tool: 'Edit' } }),
    ev('limit', { ts: at(1), detail: { level: 'warn', usedPercent: 85, source: 'statusline' } }),
  ];
  let st = reduce(evs, { now: T0 + 2000 });
  assert.equal(st.limits.claude.level, 'warn');
  assert.equal(st.limits.claude.usedPercent, 85);
  assert.equal(st.limits.codex.level, 'ok');

  evs.push(ev('limit', { ts: at(2), detail: { level: 'hit', usedPercent: 100, resetAt: at(600), source: 'statusline' } }));
  st = reduce(evs, { now: T0 + 3000 });
  assert.equal(st.agents[0].status, 'limited');
  assert.equal(st.limits.claude.level, 'hit');

  st = reduce(evs, { now: T0 + 601_000 });
  assert.equal(st.limits.claude.level, 'ok');
  assert.notEqual(st.agents[0].status, 'limited');
});

test('registry: dead running process → error; alive child stays thinking', () => {
  const evs = [ev('subagent_spawn', { ts: at(0), agentId: 'k1' }), ev('subagent_spawn', { ts: at(0), agentId: 'k2' })];
  const registry = { k1: { status: 'running', alive: false }, k2: { status: 'running', alive: true, task: 'งานยาว' } };
  const st = reduce(evs, { now: T0 + 200_000, registry });
  const by = Object.fromEntries(st.agents.map((a) => [a.agentId, a]));
  assert.equal(by.k1.status, 'error');
  assert.equal(by.k2.status, 'thinking');
});

test('timeline newest first, capped', () => {
  const evs = Array.from({ length: 80 }, (_, i) => ev('tool_end', { ts: at(i), summary: `e${i}` }));
  const st = reduce(evs, { now: T0 + 81_000 });
  assert.equal(st.timeline.length, 50);
  assert.equal(st.timeline[0].summary, 'e79');
});

test('role mapping covers all five roles (subagent agent_type / packet role keywords)', async () => {
  const { roleFromText, ROLES } = await import('../lib/paths.mjs');
  assert.deepEqual(ROLES, ['angpao', 'phayu', 'taifoon', 'timsum', 'bonus']);
  const cases = { 'โบนัส Research Specialist': 'bonus', researcher: 'bonus', 'พายุ Dev Lead': 'phayu', 'dev-lead': 'phayu', 'ใต้ฝุ่น QA Lead': 'taifoon', 'qa-lead': 'taifoon', 'ติ่มซำ UX/UI Designer': 'timsum', 'uxui-designer': 'timsum', orchestrator: 'angpao', 'general-purpose': null };
  for (const [text, role] of Object.entries(cases)) assert.equal(roleFromText(text), role, text);
});

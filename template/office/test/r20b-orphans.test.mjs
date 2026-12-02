// r20b — QA r20 ⚠️: children of an ENDED (or walked-out) session whose SubagentStop came with an empty agent_type
// stayed "thinking" forever and pinned the office at size L. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { OFFICE_DIR, viewerWorkspace, rm, readJsonl, ev } from './helpers.mjs';
import { reduce } from '../lib/reducer.mjs';
import { externalSessions } from '../lib/threads.mjs';
import { assignSeats } from '../lib/seats.mjs';

const HOOK = path.join(OFFICE_DIR, 'hooks', 'claude-hook.mjs');
const T0 = Date.parse('2026-12-02T05:00:00.000Z');
const at = (ms) => new Date(T0 + ms).toISOString();
const S1 = '11111111-1111-4111-8111-111111111111';
const ROLES = [{ id: 'angpao', room: 'head' }, { id: 'phayu', room: 'dev' }, { id: 'taifoon', room: 'qa' }];
const RUN = ['working', 'thinking', 'waiting'];

const hook = (p, root) => {
  const env = { ...process.env, OFFICE_WORKSPACE: root };
  for (const k of Object.keys(env)) if (k.startsWith('OFFICE_') && k !== 'OFFICE_WORKSPACE') delete env[k];
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(p), env, encoding: 'utf8', timeout: 5000 });
  assert.equal(r.status, 0, r.stderr);
};

// a terminal session S1 → child c1 (phayu) → nested c2 (taifoon, still "waiting" — the reducer's 90 s window never
// clears waiting), both missing their SubagentStop; then S1 ends
const tree = (endAt) => [
  ev('prompt', { ts: at(0), role: 'angpao', agentId: S1, sessionId: S1, source: 'cli', summary: 'plan' }),
  ev('subagent_spawn', { ts: at(1000), role: 'phayu', agentId: 'c1', detail: { parentAgentId: S1, via: 'subagent' } }),
  ev('subagent_spawn', { ts: at(2000), role: 'taifoon', agentId: 'c2', detail: { parentAgentId: 'c1', via: 'subagent' } }),
  ev('status', { ts: at(3000), role: 'taifoon', agentId: 'c2', summary: 'permission', detail: { state: 'waiting' } }),
  ...(endAt ? [ev('status', { ts: at(endAt), role: 'angpao', agentId: S1, sessionId: S1, detail: { code: 'session_end', ended: true } })] : []),
];

test('r20b: a session that ENDS settles its orphan children (nested too): idle, ended, never drawn, no size demand', () => {
  const now = T0 + 10_000;
  const before = reduce(tree(0), { now });
  assert.equal(before.agents.find((a) => a.agentId === 'c2').status, 'waiting', 'the bug: a waiting orphan stays running');
  const r = reduce(tree(5000), { now });
  for (const id of ['c1', 'c2']) {
    const a = r.agents.find((x) => x.agentId === id);
    assert.ok(!RUN.includes(a.status), `${id} settled (${a.status})`);
    assert.equal(a.ended, true, `${id} ended with its session`);
  }
  const sessions = externalSessions(r.agents, { now, idleMs: 20 * 60_000 });
  assert.equal(sessions[0].state, 'ended');
  const seats = assignSeats({ agents: r.agents, sessions, roles: ROLES, now }).seats;
  assert.deepEqual(seats, [], 'nobody of the ended session is drawn (the size can shrink)');
});

test('r20b: a child that is still busy AFTER the end (a newer event) is not settled; a live registered process neither', () => {
  const now = T0 + 10_000;
  const evs = [...tree(5000), ev('tool_start', { ts: at(6000), role: 'phayu', agentId: 'c1', detail: { tool: 'Bash' } })];
  const r = reduce(evs, { now });
  assert.equal(r.agents.find((a) => a.agentId === 'c1').status, 'working');
  const reg = { c2: { status: 'running', alive: true } };
  assert.equal(reduce(tree(5000), { now, registry: reg }).agents.find((a) => a.agentId === 'c2').status, 'waiting');
});

test('r20b: the boss walks out (away / idle beyond the timeout): a child left WAITING past the timeout no longer holds it active, and settles', () => {
  const idleMs = 20 * 60_000;
  const mk = (childLast) => [
    { agentId: 'S1', role: 'angpao', threadId: 'S1', engine: 'claude', status: 'idle', startedAt: at(0), lastActivityAt: at(0) },
    { agentId: 'c1', role: 'phayu', parentAgentId: 'S1', status: 'waiting', startedAt: at(0), lastActivityAt: childLast },
    { agentId: 'c2', role: 'taifoon', parentAgentId: 'c1', status: 'waiting', startedAt: at(0), lastActivityAt: childLast },
  ];
  // a child that spoke recently still keeps its boss active (r20 rule kept)
  let agents = mk(at(55 * 60_000));
  assert.equal(externalSessions(agents, { now: T0 + 60 * 60_000, idleMs })[0].state, 'active');
  assert.equal(agents[1].status, 'waiting');
  // silent beyond the timeout: the boss is away and the orphans settle
  agents = mk(at(0));
  const sessions = externalSessions(agents, { now: T0 + 60 * 60_000, idleMs });
  assert.equal(sessions[0].state, 'away');
  for (const a of agents.slice(1)) assert.equal(a.status, 'idle', `${a.agentId} settled`);
  assert.deepEqual(assignSeats({ agents, sessions, roles: ROLES, now: T0 + 60 * 60_000 }).seats, []);
  // a silent THINKING child past the reducer's window is a live registered process (a long codex exec): it still
  // keeps its boss active (r20 rule) and is not settled
  agents = mk(at(0));
  agents[2].status = 'thinking';
  assert.equal(externalSessions(agents, { now: T0 + 60 * 60_000, idleMs })[0].state, 'active');
  assert.equal(agents[2].status, 'thinking');
});

test('r20b hook: a visible subagent whose SubagentStop comes with an EMPTY agent_type still reports done (bare helpers stay invisible)', () => {
  const root = viewerWorkspace();
  try {
    const base = { session_id: S1, transcript_path: '/tmp/x.jsonl', cwd: root };
    hook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'synthetic' }, root);
    hook({ ...base, hook_event_name: 'SubagentStart', agent_id: 'a-vis-1', agent_type: 'some-unknown-type' }, root);
    hook({ ...base, hook_event_name: 'SubagentStop', agent_id: 'a-vis-1', agent_type: '', last_assistant_message: 'synthetic report' }, root);
    hook({ ...base, hook_event_name: 'SubagentStop', agent_id: 'a-bare-1', agent_type: '', last_assistant_message: 'synthetic helper' }, root);
    const evs = readJsonl(path.join(root, '.office/events.jsonl'));
    assert.deepEqual(evs.filter((e) => e.agentId === 'a-vis-1').map((e) => e.kind), ['subagent_spawn', 'subagent_done']);
    assert.equal(evs.filter((e) => e.agentId === 'a-bare-1').length, 0, 'the flood fix still drops bare helpers');
    // v1.8.1 (r22 QA): a real Agent-tool type with no roster match keeps its own generic helper cat (as in v1.8.0) —
    // only empty / built-in internal helper types (web-fetch) fold into their session (test/r22-helpers.test.mjs)
    const r = reduce(evs, { now: Date.now() });
    assert.equal(r.agents.find((a) => a.agentId === 'a-vis-1').status, 'done');
    assert.equal(r.agents.find((a) => a.agentId === S1).status, 'thinking', 'its done never finishes the orchestrator');
  } finally {
    rm(root);
  }
});

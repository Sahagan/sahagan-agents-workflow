// v1.8.1 — stray "unassigned helper" cats. Claude Code runs WebFetch (and other built-in tools) in an internal subagent
// whose SubagentStart / SubagentStop carry an EMPTY agent_type while its tool events carry the PARENT's session id. The
// office drew it as its own "unassigned" cat outside any session, and it never left after the parent finished.
// fixtures/r22-webfetch-helper.jsonl = the field evidence (two wrapper-spawned children, b6ff116c + 0b0cfcd9, helpers
// ac3fd429… + acacd628…) with every summary / prompt / path replaced by synthetic text: only kinds, roles, ids, times
// and tool names are left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { OFFICE_DIR, viewerWorkspace, rm, readJsonl, ev } from './helpers.mjs';
import { reduce } from '../lib/reducer.mjs';
import { externalSessions } from '../lib/threads.mjs';
import { assignSeats } from '../lib/seats.mjs';
import { NAP_MS } from '../lib/sessions.mjs';

const FIXTURE = path.join(OFFICE_DIR, 'test', 'fixtures', 'r22-webfetch-helper.jsonl');
const EVIDENCE = fs.readFileSync(FIXTURE, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const BONUS = 'bonus-claude-mx5zow4y3lcu1o';
const TIMSUM = 'timsum-claude-mx619qnq4km6s9';
const HELPERS = ['ac3fd4296fd6c61f0', 'acacd6280ad5f1514'];
const ROLES = [{ id: 'angpao', room: 'head' }, { id: 'phayu', room: 'dev' }, { id: 'taifoon', room: 'qa' }, { id: 'bonus', room: 'research' }, { id: 'timsum', room: 'design' }];
const RUN = ['working', 'thinking', 'waiting'];
const ms = (ts) => Date.parse(ts);
const drawn = (events, now) => {
  const r = reduce(events, { now });
  const sessions = externalSessions(r.agents, { now, idleMs: 20 * 60_000 });
  return { ...r, sessions, seats: assignSeats({ agents: r.agents, sessions, roles: ROLES, now }).seats };
};

test('r22 evidence: replaying it never yields an unassigned cat, at any point of the replay', () => {
  for (let i = 1; i <= EVIDENCE.length; i++) {
    const cut = EVIDENCE.slice(0, i);
    const now = ms(cut[i - 1].ts) + 1000;
    const { agents, seats } = drawn(cut, now);
    assert.deepEqual(agents.filter((a) => a.role === 'unassigned' || HELPERS.includes(a.agentId)).map((a) => a.agentId), [], `event ${i}`);
    assert.ok(!seats.some((s) => s.role === 'unassigned' || HELPERS.includes(s.agentId)), `no helper seat after event ${i}`);
  }
});

test('r22 evidence: the helper WebFetch calls are the parent\'s activity (feed + monitor row)', () => {
  for (const [helper, parent, count] of [[HELPERS[0], BONUS, 6], [HELPERS[1], TIMSUM, 1]]) {
    const i = EVIDENCE.findIndex((e) => e.agentId === helper);
    const last = EVIDENCE.findLastIndex((e) => e.agentId === helper);
    const cut = EVIDENCE.slice(0, last + 1);
    const a = reduce(cut, { now: ms(EVIDENCE[last].ts) + 500 }).agents.find((x) => x.agentId === parent);
    assert.equal(a.status, 'working', `${parent} works while its helper fetches`);
    assert.equal(a.activity, 'WebFetch', 'monitor row: the parent is fetching');
    const fetches = a.feed.filter((f) => f.tool === 'WebFetch');
    assert.equal(fetches.length, count, `${parent} feed has the helper's WebFetch calls`);
    const ends = cut.slice(i).filter((e) => e.agentId === helper && e.kind === 'tool_end').length;
    assert.equal(fetches.filter((f) => f.ok === true).length, ends, 'each helper tool_end closes the parent\'s feed entry');
  }
});

test('r22 evidence: nothing lingers after the parents finish (live, and on a replay at boot)', () => {
  const lastDone = Math.max(...[BONUS, TIMSUM].map((id) => ms(EVIDENCE.findLast((e) => e.agentId === id && e.kind === 'subagent_done').ts)));
  for (const now of [lastDone + 1000, lastDone + NAP_MS + 1000, lastDone + 6 * 3600_000]) {
    const { agents, seats } = drawn(EVIDENCE, now);
    for (const a of agents) assert.ok(!RUN.includes(a.status), `${a.agentId} settled (${a.status})`);
    for (const id of [BONUS, TIMSUM]) {
      const a = agents.find((x) => x.agentId === id);
      if (a) assert.equal(a.status, 'done');
    }
    if (now > lastDone + NAP_MS) assert.deepEqual(seats, [], 'past the nap nobody of these runs is drawn');
    else assert.ok(seats.every((s) => s.pose === 'nap'), 'just finished: naps, never at a desk');
  }
});

// ---- the same path end to end through the real hook (synthetic payloads) ---------------------------------------
const HOOK = path.join(OFFICE_DIR, 'hooks', 'claude-hook.mjs');
const S1 = '22222222-2222-4222-8222-222222222222';
const hook = (p, root, env = {}) => {
  const e = { ...process.env, OFFICE_WORKSPACE: root };
  for (const k of Object.keys(e)) if (k.startsWith('OFFICE_') && k !== 'OFFICE_WORKSPACE') delete e[k];
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(p), env: { ...e, OFFICE_HOOK_HANDOFF: '0', ...env }, encoding: 'utf8', timeout: 5000 });
  assert.equal(r.status, 0, r.stderr);
};

test('r22 hook → reducer: a wrapper child\'s WebFetch helper (empty SubagentStart, unknown type on its tools) folds into the child', () => {
  const root = viewerWorkspace();
  try {
    const env = { OFFICE_AGENT_ID: 'bonus-claude-synthetic', OFFICE_ROLE: 'bonus' };
    const base = { session_id: S1, transcript_path: '/tmp/x.jsonl', cwd: root };
    hook({ ...base, hook_event_name: 'SessionStart', source: 'startup' }, root, env);
    hook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'synthetic research task' }, root, env);
    hook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 't1', tool_input: { subagent_type: 'web-fetch', description: 'read docs', prompt: 'synthetic' } }, root, env);
    hook({ ...base, hook_event_name: 'SubagentStart', agent_id: 'a0123456789abcdef', agent_type: '' }, root, env);
    for (const n of [1, 2]) {
      hook({ ...base, hook_event_name: 'PreToolUse', agent_id: 'a0123456789abcdef', agent_type: 'web-fetch', tool_name: 'WebFetch', tool_use_id: `w${n}`, tool_input: { url: 'https://example.invalid/' } }, root, env);
      hook({ ...base, hook_event_name: 'PostToolUse', agent_id: 'a0123456789abcdef', agent_type: 'web-fetch', tool_name: 'WebFetch', tool_use_id: `w${n}`, tool_input: {} }, root, env);
    }
    const evs = readJsonl(path.join(root, '.office/events.jsonl'));
    assert.ok(evs.some((e) => e.role === 'unassigned'), 'the hook still records the helper (attribution happens in the reducer)');
    const now = ms(evs.at(-1).ts) + 100;
    const r = reduce(evs, { now });
    assert.deepEqual(r.agents.map((a) => a.agentId), ['bonus-claude-synthetic']);
    const a = r.agents[0];
    assert.equal(a.feed.filter((f) => f.tool === 'WebFetch' && f.ok === true).length, 2);
    assert.ok(!JSON.stringify(evs).includes('example.invalid'), 'no URL in the ledger');
  } finally {
    rm(root);
  }
});

// ---- (b) a wrapper child's whole tree settles when its process exits or its session stops -----------------------
const T0 = Date.parse('2026-12-02T05:00:00.000Z');
const at = (x) => new Date(T0 + x).toISOString();
const wrapperTree = (end) => [
  ev('subagent_spawn', { ts: at(0), role: 'bonus', agentId: 'w1', detail: { parentAgentId: S1, via: 'spawn' } }),
  ev('prompt', { ts: at(500), role: 'bonus', agentId: 'w1', sessionId: 'sw1', summary: 'synthetic' }),
  // a roster subagent of the wrapper child that never gets its SubagentStop
  ev('subagent_spawn', { ts: at(1000), role: 'phayu', agentId: 'aaaaaaaaaaaaaaaa1', sessionId: 'sw1', detail: { parentAgentId: 'w1', via: 'subagent' } }),
  ev('tool_start', { ts: at(2000), role: 'phayu', agentId: 'aaaaaaaaaaaaaaaa1', sessionId: 'sw1', detail: { tool: 'Read' } }),
  ev('status', { ts: at(2500), role: 'phayu', agentId: 'aaaaaaaaaaaaaaaa1', sessionId: 'sw1', summary: 'permission', detail: { state: 'waiting' } }),
  // an unknown-type helper of the same session
  ev('tool_start', { ts: at(3000), role: 'unassigned', agentId: 'abbbbbbbbbbbbbbbb', sessionId: 'sw1', summary: 'WebFetch', detail: { tool: 'WebFetch' } }),
  ...end,
];

test('r22 (b): the wrapper child\'s process exits → its children settle at the exit time', () => {
  const evs = wrapperTree([ev('subagent_done', { ts: at(5000), role: 'bonus', agentId: 'w1', summary: 'done', detail: { exitCode: 0, parentAgentId: S1 } })]);
  const before = reduce(wrapperTree([]), { now: T0 + 6000 });
  assert.equal(before.agents.find((a) => a.agentId === 'aaaaaaaaaaaaaaaa1').status, 'waiting', 'the bug: it waits forever');
  const r = reduce(evs, { now: T0 + 6000 });
  assert.deepEqual(r.agents.map((a) => a.agentId).sort(), ['aaaaaaaaaaaaaaaa1', 'w1'], 'the helper has no cat');
  const kid = r.agents.find((a) => a.agentId === 'aaaaaaaaaaaaaaaa1');
  assert.deepEqual([kid.status, kid.ended, kid.doneAt], ['done', true, at(5000)]);
  assert.ok(r.agents.find((a) => a.agentId === 'w1').feed.some((f) => f.tool === 'WebFetch'));
  // (c) replayed hours later (a server boot): settled at the EVENT time → past its nap → not drawn
  const later = T0 + 3 * 3600_000;
  assert.deepEqual(drawn(evs, later).seats, []);
});

test('r22 (b): the wrapper child\'s session stops (claude -p Stop) → its children settle too; a child busy after it does not', () => {
  const stop = ev('stop', { ts: at(5000), role: 'bonus', agentId: 'w1', sessionId: 'sw1', summary: 'synthetic report' });
  const r = reduce(wrapperTree([stop]), { now: T0 + 6000 });
  const kid = r.agents.find((a) => a.agentId === 'aaaaaaaaaaaaaaaa1');
  assert.equal(kid.status, 'done');
  assert.equal(kid.activityCode, 'session_end');
  const busy = reduce([...wrapperTree([stop]), ev('tool_start', { ts: at(5500), role: 'phayu', agentId: 'aaaaaaaaaaaaaaaa1', sessionId: 'sw1', detail: { tool: 'Bash' } })], { now: T0 + 6000 });
  assert.equal(busy.agents.find((a) => a.agentId === 'aaaaaaaaaaaaaaaa1').status, 'working');
  // a new prompt reopens the wrapper's turn: its stop no longer settles anything
  const resumed = reduce([...wrapperTree([stop]), ev('prompt', { ts: at(5200), role: 'bonus', agentId: 'w1', sessionId: 'sw1', summary: 'again' })], { now: T0 + 6000 });
  assert.equal(resumed.agents.find((a) => a.agentId === 'aaaaaaaaaaaaaaaa1').status, 'waiting');
});

test('r22: a helper with no known owner keeps the old behaviour; a late helper event never wakes a finished parent', () => {
  const lone = reduce([ev('tool_start', { ts: at(0), role: 'unassigned', agentId: 'acccccccccccccccc', sessionId: 'nobody', detail: { tool: 'WebFetch' } })], { now: T0 + 1000 });
  assert.deepEqual(lone.agents.map((a) => a.role), ['unassigned']);
  const evs = wrapperTree([
    ev('subagent_done', { ts: at(5000), role: 'bonus', agentId: 'w1', summary: 'done', detail: { exitCode: 0 } }),
    ev('tool_end', { ts: at(5100), role: 'unassigned', agentId: 'abbbbbbbbbbbbbbbb', sessionId: 'sw1', summary: 'WebFetch', detail: { tool: 'WebFetch', ok: true } }),
    ev('tool_start', { ts: at(5200), role: 'unassigned', agentId: 'abbbbbbbbbbbbbbbb', sessionId: 'sw1', summary: 'WebFetch', detail: { tool: 'WebFetch' } }),
  ]);
  const w = reduce(evs, { now: T0 + 6000 }).agents.find((a) => a.agentId === 'w1');
  assert.equal(w.status, 'done');
});

// ---- r22 QA ⚠️: folding is limited to internal helpers (empty agent_type or a built-in one such as web-fetch) ---------
test('r22 QA: real Agent-tool types with no roster match (Explore, general-purpose, Plan) keep their own helper cat in their session', () => {
  const root = viewerWorkspace();
  try {
    const base = { session_id: S1, transcript_path: '/tmp/x.jsonl', cwd: root };
    hook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'synthetic orchestration task' }, root);
    const types = { Explore: 'a1111111111111111', 'general-purpose': 'a2222222222222222', Plan: 'a3333333333333333' };
    for (const [type, id] of Object.entries(types)) {
      hook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: `t-${id}`, tool_input: { subagent_type: type, description: `synthetic ${type}`, prompt: 'synthetic' } }, root);
      hook({ ...base, hook_event_name: 'SubagentStart', agent_id: id, agent_type: type }, root);
      hook({ ...base, hook_event_name: 'PreToolUse', agent_id: id, agent_type: type, tool_name: 'Grep', tool_use_id: `g-${id}`, tool_input: { pattern: 'x' } }, root);
    }
    const evs = readJsonl(path.join(root, '.office/events.jsonl'));
    assert.ok(evs.filter((e) => e.kind === 'tool_start' && e.detail.tool === 'Grep').every((e) => e.detail.agentType), 'subagent tool events carry their agent_type');
    const now = ms(evs.at(-1).ts) + 100;
    const r = reduce(evs, { now });
    const sessions = externalSessions(r.agents, { now, idleMs: 20 * 60_000 });
    for (const id of Object.values(types)) {
      const a = r.agents.find((x) => x.agentId === id);
      assert.ok(a, `${id} has its own cat (v1.8.0)`);
      assert.deepEqual([a.role, a.status, a.activity, a.parentAgentId], ['unassigned', 'working', 'Grep', S1]);
      assert.equal(a.sessionId, sessions[0].sessionId, 'attached to its session');
    }
    const boss = r.agents.find((x) => x.agentId === S1);
    assert.ok(!boss.feed.some((f) => f.tool === 'Grep'), 'their work is not shown as the boss\'s activity');
  } finally {
    rm(root);
  }
});

test('r22 QA: an internal helper folds — empty type, web-fetch (any case), and legacy events with no type at all', () => {
  const S = 'sw2';
  const owner = ev('prompt', { ts: at(0), role: 'angpao', agentId: S, sessionId: S, summary: 'synthetic' });
  const helper = (id, type) => [
    ev('subagent_spawn', { ts: at(100), role: 'unassigned', agentId: id, sessionId: S, detail: { parentAgentId: S, via: 'subagent', ...(type === undefined ? {} : { agentType: type }) } }),
    ev('tool_start', { ts: at(200), role: 'unassigned', agentId: id, sessionId: S, detail: { tool: 'WebFetch', ...(type === undefined ? {} : { agentType: type }) } }),
  ];
  for (const type of ['', 'web-fetch', 'Web-Fetch', undefined]) {
    const r = reduce([owner, ...helper('adddddddddddddddd', type)], { now: T0 + 1000 });
    assert.deepEqual(r.agents.map((a) => a.agentId), [S], `type ${JSON.stringify(type)} folds`);
    assert.equal(r.agents[0].activity, 'WebFetch');
  }
  const kept = reduce([owner, ...helper('adddddddddddddddd', 'Explore')], { now: T0 + 1000 });
  assert.deepEqual(kept.agents.map((a) => a.agentId).sort(), ['adddddddddddddddd', S]);
});

test('r22 QA: a WebFetch helper launched by a roster subagent is THAT subagent\'s activity, not the session owner\'s', () => {
  const S = 'sw3';
  const PHAYU = 'aeeeeeeeeeeeeeeee';
  const HELP = 'affffffffffffffff';
  const evs = [
    ev('prompt', { ts: at(0), role: 'angpao', agentId: S, sessionId: S, summary: 'synthetic' }),
    ev('tool_start', { ts: at(100), role: 'angpao', agentId: S, sessionId: S, detail: { tool: 'Agent' } }), // spawns phayu — stays open
    ev('subagent_spawn', { ts: at(200), role: 'phayu', agentId: PHAYU, sessionId: S, detail: { parentAgentId: S, via: 'subagent', agentType: 'พายุ Dev Lead' } }),
    ev('tool_start', { ts: at(300), role: 'phayu', agentId: PHAYU, sessionId: S, detail: { tool: 'WebFetch', agentType: 'พายุ Dev Lead' } }),
    ev('tool_start', { ts: at(400), role: 'unassigned', agentId: HELP, sessionId: S, detail: { tool: 'WebFetch', agentType: 'web-fetch' } }),
    ev('tool_end', { ts: at(500), role: 'unassigned', agentId: HELP, sessionId: S, detail: { tool: 'WebFetch', agentType: 'web-fetch', ok: true } }),
  ];
  const r = reduce(evs, { now: T0 + 600 });
  assert.deepEqual(r.agents.map((a) => a.agentId).sort(), [PHAYU, S].sort(), 'no helper cat');
  const phayu = r.agents.find((a) => a.agentId === PHAYU);
  const boss = r.agents.find((a) => a.agentId === S);
  assert.ok(phayu.feed.some((f) => f.tool === 'WebFetch' && f.ok === true), 'phayu shows the fetch');
  assert.ok(!boss.feed.some((f) => f.tool === 'WebFetch'), 'the boss does not');
  // once phayu's own call is closed, a later helper falls back to the boss's still-open Agent call
  const after = reduce([
    ...evs,
    ev('tool_end', { ts: at(600), role: 'phayu', agentId: PHAYU, sessionId: S, detail: { tool: 'WebFetch', ok: true } }),
    ev('tool_start', { ts: at(700), role: 'unassigned', agentId: 'a0000000000000009', sessionId: S, detail: { tool: 'WebFetch', agentType: 'web-fetch' } }),
  ], { now: T0 + 800 });
  assert.equal(after.agents.find((a) => a.agentId === S).activity, 'WebFetch');
});

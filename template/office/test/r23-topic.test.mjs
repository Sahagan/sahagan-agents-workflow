// v1.8.2 — every spawned child shows its TOPIC (cat label · Monitor row · drawer header), for Claude and Codex children.
// Synthetic payloads / rollouts only: invented ids, prompts and descriptions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { briefTopic, promptTopic, messageTopic, cutGraphemes, TOPIC_LEN } from '../lib/title.mjs';
import { reduce } from '../lib/reducer.mjs';
import { readEvents, appendEvent } from '../lib/events.mjs';
import { createCodexWatcher } from '../lib/codex-watch.mjs';
import { delegationNote, fullDelegationNote } from '../lib/engines.mjs';
import { officePaths, writeJson } from '../lib/paths.mjs';
import { OFFICE_DIR, rm, tmpWorkspace, viewerWorkspace } from './helpers.mjs';

const HOOK = path.join(OFFICE_DIR, 'hooks', 'claude-hook.mjs');
const SPAWN = path.join(OFFICE_DIR, 'bin', 'spawn.mjs');
const S1 = '33333333-3333-4333-8333-333333333333';
const hook = (p, root, env = {}) => {
  const e = { ...process.env, OFFICE_WORKSPACE: root };
  for (const k of Object.keys(e)) if (k.startsWith('OFFICE_') && k !== 'OFFICE_WORKSPACE') delete e[k];
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(p), env: { ...e, OFFICE_HOOK_HANDOFF: '0', ...env }, encoding: 'utf8', timeout: 5000 });
  assert.equal(r.status, 0, r.stderr);
};
const agentOf = (root, id) => reduce(readEvents(root)).agents.find((a) => a.agentId === id);
const T0 = Date.parse('2026-12-02T03:00:00.000Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();

// ---- cleaning ---------------------------------------------------------------------------------------------------
test('topic cleaning: paths and URLs dropped (not shortened), PDPA redaction, commands / internal tags / acks rejected', () => {
  assert.equal(briefTopic('fix the login loop in /Users/someone/proj/src/auth.ts now'), 'fix the login loop now');
  assert.equal(briefTopic('refactor src/lib/cache.mjs and lib/title.mjs'), 'refactor and');
  assert.equal(briefTopic('review UX/UI copy and/or layout'), 'review UX/UI copy and/or layout');
  assert.equal(briefTopic('read https://example.invalid/a/b docs'), 'read docs');
  assert.equal(briefTopic('call 0812345678 about the invoice'), 'call [phone] about the invoice');
  assert.equal(briefTopic('<system-reminder>synthetic</system-reminder>'), null);
  assert.equal(briefTopic('/session-start'), null);
  assert.equal(briefTopic('/Users/someone/only/a/path'), null);
  assert.equal(promptTopic('ok ลุยต่อ'), null, 'a follow-up is never a topic');
  assert.equal(promptTopic('ตรวจหน้า checkout ให้หน่อย'), 'ตรวจหน้า checkout ให้หน่อย');
  const long = cutGraphemes('ปรับปรุงหน้าตั้งค่าผู้ใช้งานให้รองรับภาษาไทยทั้งหมดและทดสอบ');
  assert.ok([...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(long)].length <= TOPIC_LEN);
  assert.ok(long.endsWith('…'));
  assert.equal(cutGraphemes('short topic'), 'short topic');
});

// ---- reducer precedence ------------------------------------------------------------------------------------------
test('reducer: explicit --task beats a later wrapper prompt; first prompt stays; orchestrators carry no topic', () => {
  const base = { v: 1, engine: 'claude', role: 'phayu', agentId: 'phayu-claude-x1', sessionId: S1, officeSessionId: null };
  const ev = [
    { ...base, ts: at(0), role: 'angpao', agentId: S1, kind: 'prompt', summary: 'plan the synthetic release', detail: {} },
    { ...base, ts: at(1), kind: 'subagent_spawn', summary: 'fix checkout totals', detail: { via: 'spawn', parentAgentId: S1, brief: 'fix checkout totals', topic: 'fix checkout totals', topicSource: 'task' } },
    { ...base, ts: at(2), kind: 'prompt', summary: 'synthetic persona dev-lead — please also rewrite the whole billing module', detail: {} },
    { ...base, ts: at(3), kind: 'prompt', summary: 'and another later instruction for the child', detail: {} },
  ];
  const out = reduce(ev, { now: T0 + 5000 }).agents;
  const child = out.find((a) => a.agentId === 'phayu-claude-x1');
  assert.equal(child.topic, 'fix checkout totals');
  assert.equal(child.task, 'fix checkout totals', 'the drawer body keeps the brief of a wrapper child too');
  assert.equal(out.find((a) => a.agentId === S1).topic, '', 'an orchestrator label is its session title, not a topic');

  // a native child with no brief: its first meaningful prompt; a later one never replaces it
  const n = { v: 1, engine: 'codex', role: 'unassigned', agentId: 'codex-c1', sessionId: 'c1', officeSessionId: null };
  const ev2 = [
    { ...n, ts: at(0), kind: 'subagent_spawn', summary: 'Codex helper started', detail: { via: 'subagent', parentAgentId: 'p' } },
    { ...n, ts: at(1), kind: 'prompt', summary: 'ok', detail: { title: '' } },
    { ...n, ts: at(2), kind: 'prompt', summary: 'Profile the synthetic cache layer', detail: {} },
    { ...n, ts: at(3), kind: 'prompt', summary: 'Now write a summary of everything', detail: {} },
  ];
  assert.equal(reduce(ev2, { now: T0 + 5000 }).agents[0].topic, cutGraphemes('Profile the synthetic cache layer'));
  assert.equal(reduce(ev2, { now: T0 + 5000 }).agents[0].topicFull, 'Profile the synthetic cache layer');

  // bridge: a legacy spawn event (brief only) is explicit; a registry entry whose packet had no goal (topic '') is none
  const b = { v: 1, engine: 'codex', role: 'bonus', agentId: 'bridge-run1', sessionId: null, officeSessionId: null };
  const ev3 = [{ ...b, ts: at(0), kind: 'subagent_spawn', summary: 'survey synthetic vendors', detail: { via: 'bridge', brief: 'survey synthetic vendors' } }];
  assert.equal(reduce(ev3, { now: T0 + 5000 }).agents[0].topic, 'survey synthetic vendors');
  const ev4 = [{ ...b, agentId: 'bridge-run2', ts: at(0), kind: 'status', summary: 'x', detail: {} }];
  const reg = { 'bridge-run2': { status: 'running', alive: true, task: 'TASK-77', topic: '', via: 'bridge', parentAgentId: S1 } };
  assert.equal(reduce(ev4, { now: T0 + 5000, registry: reg }).agents[0].topic, '');
});

// ---- Claude Agent tool: reversed same-type starts, exact join by agent id -------------------------------------------
test('Claude: two same-type children starting out of order get their own brief once PostToolUse names them', () => {
  const root = viewerWorkspace();
  try {
    const b = { session_id: S1, transcript_path: path.join(root, 'x.jsonl'), cwd: root };
    const A = 'a1111111111111111';
    const B = 'b2222222222222222';
    hook({ ...b, hook_event_name: 'UserPromptSubmit', prompt: 'synthetic parent task' }, root);
    hook({ ...b, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_A', tool_input: { subagent_type: 'Explore', description: 'audit login flow', prompt: 'synthetic A' } }, root);
    hook({ ...b, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_B', tool_input: { subagent_type: 'Explore', description: 'draft release notes', prompt: 'synthetic B' } }, root);
    // B starts first and claims the oldest brief of its type (A's) — a wrong guess
    hook({ ...b, hook_event_name: 'SubagentStart', agent_id: B, agent_type: 'Explore' }, root);
    hook({ ...b, hook_event_name: 'SubagentStart', agent_id: A, agent_type: 'Explore' }, root);
    assert.equal(agentOf(root, B).topic, 'audit login flow', 'precondition: the claim guessed wrong');
    // the results name the children → exact
    hook({ ...b, hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'toolu_B', tool_input: { subagent_type: 'Explore', description: 'draft release notes', prompt: 'synthetic B' }, tool_response: { status: 'completed', agentId: B, content: [] } }, root);
    hook({ ...b, hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'toolu_A', tool_input: { subagent_type: 'Explore', description: 'audit login flow', prompt: 'synthetic A' }, tool_response: JSON.stringify({ status: 'completed', agentId: A }) }, root);
    assert.equal(agentOf(root, A).topic, 'audit login flow');
    assert.equal(agentOf(root, B).topic, 'draft release notes');
    assert.equal(agentOf(root, S1).topic, '');
    const join = readEvents(root).find((e) => e.kind === 'tool_end' && e.detail.childAgentId === A);
    assert.ok(join && join.detail.topicSource === 'join');
  } finally {
    rm(root);
  }
});

test('Claude: a background launch result before SubagentStart still lands on the child (pending join)', () => {
  const root = viewerWorkspace();
  try {
    const b = { session_id: S1, transcript_path: path.join(root, 'x.jsonl'), cwd: root };
    const C = 'c3333333333333333';
    hook({ ...b, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_C', tool_input: { subagent_type: 'Explore', description: 'map the synthetic API', prompt: 'p' } }, root);
    hook({ ...b, hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'toolu_C', tool_input: { subagent_type: 'Explore', description: 'map the synthetic API', prompt: 'p' }, tool_response: { status: 'async_launched', agentId: C } }, root);
    hook({ ...b, hook_event_name: 'SubagentStart', agent_id: C, agent_type: 'Explore' }, root);
    const c = agentOf(root, C);
    assert.equal(c.topic, 'map the synthetic API');
    assert.equal(c.status, 'thinking', 'the join never changes the lifecycle');
  } finally {
    rm(root);
  }
});

// ---- wrapper: --task survives the child's own prompts -------------------------------------------------------------
test('wrapper: spawn --task is the topic; the wrapped Claude child\'s later prompt never overwrites it', () => {
  const root = viewerWorkspace();
  try {
    const child = `const { spawnSync } = require('node:child_process');
const p = { hook_event_name: 'UserPromptSubmit', session_id: '${S1}', transcript_path: 'x.jsonl', cwd: process.cwd(), prompt: 'synthetic persona text then an unrelated much longer instruction' };
const r = spawnSync(process.execPath, [${JSON.stringify(HOOK)}], { input: JSON.stringify(p), env: process.env });
process.exit(r.status);`;
    const env = { ...process.env, OFFICE_WORKSPACE: root, OFFICE_HOOK_HANDOFF: '0' };
    for (const k of Object.keys(env)) if (k.startsWith('OFFICE_') && !['OFFICE_WORKSPACE', 'OFFICE_HOOK_HANDOFF'].includes(k)) delete env[k];
    delete env.CLAUDE_CODE_SESSION_ID;
    const r = spawnSync(process.execPath, [SPAWN, '--workspace', root, '--role', 'phayu', '--engine', 'claude', '--agent-id', 'phayu-claude-t1', '--parent', S1,
      '--task', 'fix checkout totals in /Users/someone/shop/cart.ts', '--skip-login-check', '--', process.execPath, '-e', child], { env, encoding: 'utf8', timeout: 15000 });
    assert.equal(r.status, 0, r.stderr);
    const a = agentOf(root, 'phayu-claude-t1');
    assert.equal(a.topic, 'fix checkout totals');
    assert.ok(readEvents(root).some((e) => e.kind === 'prompt' && e.agentId === 'phayu-claude-t1'), 'the child prompt arrived');
    const reg = JSON.parse(fs.readFileSync(officePaths(root).agents, 'utf8'));
    assert.equal(reg['phayu-claude-t1'].topic, 'fix checkout totals', 'the registry holds the cleaned topic, no path');
  } finally {
    rm(root);
  }
});

// ---- Codex native spawn_agent: v2 task_name-only result arriving after the child ------------------------------------
test('Codex: a v2 task_name-only spawn result after the child replaces its prompt topic with the delegated message', () => {
  const root = tmpWorkspace();
  try {
    const PARENT = '50000000-0000-4000-8000-000000000000';
    const CHILD = '60000000-0000-4000-8000-000000000001';
    const now = new Date();
    const day = [String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')];
    const sessionsDir = path.join(root, 'sessions');
    const dir = path.join(sessionsDir, ...day);
    fs.mkdirSync(dir, { recursive: true });
    const stamp = (type, payload) => JSON.stringify({ type, timestamp: new Date().toISOString(), payload }) + '\n';
    const parentFile = path.join(dir, `rollout-synthetic-${PARENT}.jsonl`);
    const childFile = path.join(dir, `rollout-synthetic-${CHILD}.jsonl`);
    fs.writeFileSync(parentFile, stamp('session_meta', { id: PARENT, cwd: root }));
    fs.writeFileSync(childFile, stamp('session_meta', { id: CHILD, cwd: root, source: { subagent: { thread_spawn: { parent_thread_id: PARENT, agent_path: '/root/fix_redirect' } } } }));
    fs.appendFileSync(childFile, stamp('event_msg', { type: 'task_started', turn_id: 'child-turn' }));
    fs.appendFileSync(childFile, stamp('event_msg', { type: 'user_message', message: 'Look into the synthetic redirect issue' }));
    const sid = 'chat_synthetic';
    writeJson(officePaths(root).chats, { [sid]: { chatId: sid, kind: 'session', sessionKey: PARENT, sessionId: sid, role: 'angpao', engine: 'codex', agentId: 'console-parent' } });
    const watcher = createCodexWatcher(root, { sessionsDir });
    watcher.tick();
    let a = agentOf(root, `codex-${CHILD}`);
    assert.equal(a.topicFull, 'Look into the synthetic redirect issue', 'the child\'s own prompt first');
    // the parent's call + its v2 output (canonical path in task_name only) arrive later
    fs.appendFileSync(parentFile, stamp('response_item', { type: 'function_call', name: 'spawn_agent', call_id: 'spawn-1', arguments: JSON.stringify({ task_name: 'fix_redirect', message: 'Fix the login redirect loop in /Users/someone/app/routes.ts' }) }));
    fs.appendFileSync(parentFile, stamp('response_item', { type: 'function_call_output', call_id: 'spawn-1', output: JSON.stringify({ task_name: '/root/fix_redirect', nickname: 'Synthetic' }) }));
    watcher.tick();
    a = agentOf(root, `codex-${CHILD}`);
    assert.equal(a.topicFull, 'Fix the login redirect loop');
    assert.equal(a.topic, cutGraphemes('Fix the login redirect loop'));
    assert.equal(a.status, 'thinking', 'the late join leaves the lifecycle alone');
    watcher.tick();
    const joins = readEvents(root).filter((e) => e.agentId === `codex-${CHILD}` && e.detail?.topicSource === 'join');
    assert.equal(joins.length, 1, 'emitted once');
    assert.ok(!JSON.stringify(readEvents(root)).includes('/Users/someone'), 'no path in any event');
  } finally {
    rm(root);
  }
});

test('Codex: a spawn result before the child carries the topic in its spawn event; a role-only task_name is no topic', () => {
  const root = tmpWorkspace();
  try {
    const PARENT = '70000000-0000-4000-8000-000000000000';
    const CHILD = '80000000-0000-4000-8000-000000000001';
    const CHILD2 = '80000000-0000-4000-8000-000000000002';
    const now = new Date();
    const day = [String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')];
    const sessionsDir = path.join(root, 'sessions');
    const dir = path.join(sessionsDir, ...day);
    fs.mkdirSync(dir, { recursive: true });
    const stamp = (type, payload) => JSON.stringify({ type, timestamp: new Date().toISOString(), payload }) + '\n';
    const parentFile = path.join(dir, `rollout-synthetic-${PARENT}.jsonl`);
    fs.writeFileSync(parentFile, stamp('session_meta', { id: PARENT, cwd: root }));
    fs.appendFileSync(parentFile, stamp('response_item', { type: 'function_call', name: 'spawn_agent', call_id: 's1', arguments: JSON.stringify({ task_name: 'phayu', message: 'Benchmark the synthetic parser' }) }));
    fs.appendFileSync(parentFile, stamp('response_item', { type: 'function_call_output', call_id: 's1', output: JSON.stringify({ agent_id: CHILD }) }));
    fs.appendFileSync(parentFile, stamp('response_item', { type: 'function_call', name: 'spawn_agent', call_id: 's2', arguments: JSON.stringify({ task_name: 'phayu' }) }));
    fs.appendFileSync(parentFile, stamp('response_item', { type: 'function_call_output', call_id: 's2', output: JSON.stringify({ agent_id: CHILD2 }) }));
    for (const id of [CHILD, CHILD2]) fs.writeFileSync(path.join(dir, `rollout-synthetic-${id}.jsonl`), stamp('session_meta', { id, cwd: root, source: { subagent: { thread_spawn: { parent_thread_id: PARENT, agent_path: `/root/${id.slice(-1)}` } } } }));
    const sid = 'chat_synthetic';
    writeJson(officePaths(root).chats, { [sid]: { chatId: sid, kind: 'session', sessionKey: PARENT, sessionId: sid, role: 'angpao', engine: 'codex', agentId: 'console-parent' } });
    createCodexWatcher(root, { sessionsDir }).tick();
    const spawnEv = readEvents(root).find((e) => e.kind === 'subagent_spawn' && e.agentId === `codex-${CHILD}`);
    assert.equal(spawnEv.detail.topic, 'Benchmark the synthetic parser');
    const a = agentOf(root, `codex-${CHILD}`);
    assert.deepEqual([a.role, a.topicFull, a.topic], ['phayu', 'Benchmark the synthetic parser', 'Benchmark the synthetic par…']);
    assert.equal(agentOf(root, `codex-${CHILD2}`).topic, '', 'a task_name that only names the role is not a topic');
    appendEvent({ engine: 'codex', role: 'phayu', agentId: `codex-${CHILD}`, kind: 'prompt', summary: 'A later different prompt for the child' }, root);
    assert.equal(agentOf(root, `codex-${CHILD}`).topicFull, 'Benchmark the synthetic parser');
  } finally {
    rm(root);
  }
});

// ---- r23b: real role-brief-shaped spawn_agent messages (synthetic text, the shape the delegation note asks for) -------
const EN_BRIEF = [
  'Task: Benchmark the synthetic parser on the large fixture',
  'Role brief: you are phayu, the dev lead. Keep changes minimal and pragmatic.',
  'Ownership: src/parser/** only.',
  'Permissions: write inside the workspace; no network.',
].join('\n');
const TH_BRIEF = [
  'งาน: ตรวจหน้า checkout ให้คำนวณยอดรวมถูก',
  'คุณคือ พายุ (dev-lead) ดูแลโค้ดฝั่ง web',
  'Ownership: web/checkout/**',
  'Permissions: แก้ไฟล์ใน workspace ได้',
].join('\n');
// the OLD shape (role brief first) that leaked the preamble as the topic in r23
const OLD_EN = 'Role brief: you are phayu, the dev lead. Keep changes small.\nOwnership: src/auth/**\nPermissions: write in the workspace\nFix the synthetic login redirect loop';
const OLD_TH = 'You are พายุ (dev-lead). Own the web folder.\nRole: dev-lead\nPermissions: write\nแก้บั๊ก login วนซ้ำในหน้า synthetic';
const ONLY_PREAMBLE = 'Role brief: you are phayu, the dev lead.\nYou are พายุ (dev-lead). Own the parser.\nคุณคือ พายุ\nOwnership: src/**\nPermissions: write';

test('r23b messageTopic: Task:/งาน: line first, else the first non-preamble line, else null (TH + EN)', () => {
  assert.equal(messageTopic(EN_BRIEF), 'Benchmark the synthetic parser on the large fixture');
  assert.equal(messageTopic(TH_BRIEF), 'ตรวจหน้า checkout ให้คำนวณยอดรวมถูก');
  assert.equal(messageTopic(OLD_EN), 'Fix the synthetic login redirect loop');
  assert.equal(messageTopic(OLD_TH), 'แก้บั๊ก login วนซ้ำในหน้า synthetic');
  assert.equal(messageTopic('You are พายุ (dev-lead). Task: tidy the synthetic cache keys'), 'tidy the synthetic cache keys', 'one-line form');
  assert.equal(messageTopic('**Task:** audit the synthetic export job\nRole brief: you are taifoon'), 'audit the synthetic export job');
  assert.equal(messageTopic(ONLY_PREAMBLE), null, 'nothing but preamble → null, the child prompt decides');
  for (const m of [EN_BRIEF, TH_BRIEF, OLD_EN, OLD_TH]) assert.doesNotMatch(messageTopic(m), /^(Role|You are|คุณคือ|Ownership|Permissions)/i);
  // the delegation instructions ask for exactly this shape
  for (const note of [delegationNote(null), fullDelegationNote(null)]) assert.match(note, /Start the message with a one-line task title \(e\.g\. `Task: …`\), then the role brief, ownership and permissions|start the message with a one-line task title \(e\.g\. `Task: …`\), then the role brief, ownership and permissions/);
  assert.match(fs.readFileSync(path.join(OFFICE_DIR, '..', 'WORKFLOW.md'), 'utf8'), /ขึ้นต้น message ด้วยชื่องานบรรทัดเดียว \(เช่น `Task: …`\)/);
});

test('r23b cleaning: Windows / UNC paths dropped; a dangling preposition before a dropped path goes too', () => {
  assert.equal(briefTopic('fix C:\\Users\\someone\\proj\\a.ts now'), 'fix now');
  assert.equal(briefTopic('open \\\\fileserver\\share\\x.docx please'), 'open please');
  assert.equal(briefTopic('clean D:/data/x.csv today'), 'clean today');
  assert.doesNotMatch(briefTopic('fix C:\\Users\\someone\\proj\\a.ts now'), /someone/);
  assert.equal(briefTopic('fix checkout totals in src/lib/cart.mjs'), 'fix checkout totals');
  assert.equal(briefTopic('look at /Users/someone/x/y'), 'look');
  assert.equal(briefTopic('แก้บั๊กใน src/a/b.ts'), 'แก้บั๊ก');
  assert.equal(briefTopic('ดูไฟล์ที่ C:\\x\\y.ts'), 'ดูไฟล์');
  assert.equal(briefTopic('meet in the morning at ten'), 'meet in the morning at ten', 'no path → prepositions stay');
  assert.equal(briefTopic('time 10:30 ratio 3:4'), 'time 10:30 ratio 3:4');
});

test('r23b Codex: role-brief messages give the task (TH + EN); a preamble-only message leaves the child prompt as topic', () => {
  const root = tmpWorkspace();
  try {
    const PARENT = '90000000-0000-4000-8000-000000000000';
    const C = ['90000000-0000-4000-8000-000000000001', '90000000-0000-4000-8000-000000000002', '90000000-0000-4000-8000-000000000003'];
    const now = new Date();
    const day = [String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')];
    const sessionsDir = path.join(root, 'sessions');
    const dir = path.join(sessionsDir, ...day);
    fs.mkdirSync(dir, { recursive: true });
    const stamp = (type, payload) => JSON.stringify({ type, timestamp: new Date().toISOString(), payload }) + '\n';
    const parentFile = path.join(dir, `rollout-synthetic-${PARENT}.jsonl`);
    fs.writeFileSync(parentFile, stamp('session_meta', { id: PARENT, cwd: root }));
    [EN_BRIEF, TH_BRIEF, ONLY_PREAMBLE].forEach((message, i) => {
      fs.appendFileSync(parentFile, stamp('response_item', { type: 'function_call', name: 'spawn_agent', call_id: `b${i}`, arguments: JSON.stringify({ task_name: 'phayu', message }) }));
      fs.appendFileSync(parentFile, stamp('response_item', { type: 'function_call_output', call_id: `b${i}`, output: JSON.stringify({ agent_id: C[i] }) }));
      const f = path.join(dir, `rollout-synthetic-${C[i]}.jsonl`);
      fs.writeFileSync(f, stamp('session_meta', { id: C[i], cwd: root, source: { subagent: { thread_spawn: { parent_thread_id: PARENT, agent_path: `/root/b${i}` } } } }));
      fs.appendFileSync(f, stamp('event_msg', { type: 'user_message', message: 'Synthetic child prompt about the cache layer' }));
    });
    const sid = 'chat_synthetic';
    writeJson(officePaths(root).chats, { [sid]: { chatId: sid, kind: 'session', sessionKey: PARENT, sessionId: sid, role: 'angpao', engine: 'codex', agentId: 'console-parent' } });
    createCodexWatcher(root, { sessionsDir }).tick();
    assert.equal(agentOf(root, `codex-${C[0]}`).topicFull, 'Benchmark the synthetic parser on the large fixture');
    assert.equal(agentOf(root, `codex-${C[1]}`).topicFull, 'ตรวจหน้า checkout ให้คำนวณยอดรวมถูก');
    assert.equal(agentOf(root, `codex-${C[2]}`).topicFull, 'Synthetic child prompt about the cache layer', 'preamble only → the child\'s own prompt');
    const raw = JSON.stringify(readEvents(root).map((e) => e.detail?.topic).filter(Boolean));
    assert.doesNotMatch(raw, /Role brief|You are|คุณคือ|Ownership|Permissions/);
  } finally {
    rm(root);
  }
});

test('r23b reducer: a late topic-only event never wakes or extends a finished child; unknown child → pending', () => {
  const base = { v: 1, engine: 'codex', role: 'phayu', agentId: 'codex-late-1', sessionId: 'late-1', officeSessionId: null };
  const ev = [
    { ...base, ts: at(0), kind: 'subagent_spawn', summary: '', detail: { via: 'native', parentAgentId: 'p' } },
    { ...base, ts: at(5), kind: 'subagent_done', summary: 'done', detail: {} },
    { ...base, ts: undefined, kind: 'status', summary: '', detail: { topic: 'late synthetic topic', topicSource: 'join' } },
    { ...base, agentId: 'codex-late-2', ts: undefined, kind: 'status', summary: '', detail: { topic: 'early synthetic topic', topicSource: 'join' } },
  ];
  const before = reduce(ev.slice(0, 2), { now: T0 + 10_000 }).agents.find((a) => a.agentId === 'codex-late-1');
  const out = reduce(ev, { now: T0 + 10_000 }).agents;
  const a = out.find((x) => x.agentId === 'codex-late-1');
  assert.equal(a.topicFull, 'late synthetic topic');
  assert.deepEqual([a.status, a.lastTs], [before.status, before.lastTs], 'status and lastTs untouched');
  assert.equal(out.find((x) => x.agentId === 'codex-late-2'), undefined, 'a topic alone never creates a cat');
  const later = reduce([...ev, { ...base, agentId: 'codex-late-2', ts: at(6), kind: 'subagent_spawn', summary: '', detail: { via: 'native', parentAgentId: 'p' } }], { now: T0 + 10_000 }).agents;
  assert.equal(later.find((x) => x.agentId === 'codex-late-2').topicFull, 'early synthetic topic', 'pending topic lands when the child appears');
});

// ---- the three displays + the canvas pace (no browser: the Monitor model in a vm, source guards for canvas / drawer) --
test('UI: Monitor rows carry the topic; drawer header, cat tag, tooltip and chip use it; idle / hidden-tab pacing', async () => {
  const vm = await import('node:vm');
  const WEB = path.join(OFFICE_DIR, 'web');
  const ctx = { console, Math, Object, Number, Array, String, Map, Set, JSON, Date, setInterval: () => 0, clearInterval: () => {} };
  ctx.window = ctx;
  ctx.Office = { t: (k) => k };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(WEB, 'monitor.js'), 'utf8'), ctx);
  const rows = JSON.parse(JSON.stringify(ctx.Office.Monitor.model({
    agents: [
      { agentId: 'a1', role: 'angpao', engine: 'claude', status: 'working', sessionId: 's1', topic: '', topicFull: '' },
      { agentId: 'p1', role: 'phayu', engine: 'claude', status: 'working', sessionId: 's1', parentAgentId: 'a1', topic: 'fix checkout totals', topicFull: 'fix checkout totals' },
    ],
    sessions: [{ sessionId: 's1', agentId: 'a1', title: 'synthetic', state: 'active' }],
    seats: [{ key: 'session:s1', agentId: 'a1', sessionId: 's1', role: 'angpao' }, { key: 'p1', agentId: 'p1', sessionId: 's1', role: 'phayu' }],
  }, {})));
  const flat = (rows.groups || rows).flatMap((g) => g.rows || [g]);
  const p1 = flat.find((r) => r.agentId === 'p1');
  assert.equal(p1.topic, 'fix checkout totals');
  assert.equal(flat.find((r) => r.agentId === 'a1').topic, '');
  const mon = fs.readFileSync(path.join(WEB, 'monitor.js'), 'utf8');
  assert.match(mon, /class: 'mon-topic', title: r\.topicFull, text: r\.topic/);
  const drawer = fs.readFileSync(path.join(WEB, 'drawer.js'), 'utf8');
  assert.match(drawer, /class: 'dr-topic', text: ' · ' \+ a\.topic/);
  const office = fs.readFileSync(path.join(WEB, 'office.js'), 'utf8');
  assert.match(office, /const kids = \[\.\.\.scene\.ents\.values\(\)\]\.filter\([^\n]*c\.agent\.topic\)/, 'child cats get a topic tag');
  assert.match(office, /a\.topicFull \? ' · ' \+ a\.topicFull : ''/, 'tooltip shows the full topic');
  assert.match(office, /addEventListener\('visibilitychange'/);
  assert.match(office, /if \(document\.hidden && !shot\) return;/, 'a hidden tab parks the loop');
  assert.match(office, /const fm = scene\.reduced \|\| quiet \? IDLE_FRAME_MS : FRAME_MS;/, 'reduced motion keeps its 4 fps; idle joins it');
  const css = fs.readFileSync(path.join(WEB, 'style.css'), 'utf8');
  assert.match(css, /\.mon-topic \{/);
});

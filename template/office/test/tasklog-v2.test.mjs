// Task log v2: lib/tasklog.mjs (prefix parsing, automatic events, handover), the Claude hook's [TASK-ID] Agent path,
// bin/spawn.mjs --task-id events (Python writer + Node fallback, best-effort on a read-only log), lib/tasks.mjs
// derivation (legacy + v2 + ledger), GET /api/tasks (token gate, viewer mode, cache, `since`). Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { OFFICE_DIR, TEMPLATE_DIR, tmpWorkspace, viewerWorkspace, rm, readJsonl, PYTHON } from './helpers.mjs';
import { appendTaskEvent, taskIdOfAgentCall, taskIdPrefix, stripTaskPrefix, detectEngine, tryTaskEvent } from '../lib/tasklog.mjs';
import { deriveTasks, engineOf } from '../lib/tasks.mjs';
import { buildSnapshot } from '../mcp/tasklog.mjs';
import { startServer } from '../server.mjs';

const HOOK = path.join(OFFICE_DIR, 'hooks', 'claude-hook.mjs');
const SPAWN = path.join(OFFICE_DIR, 'bin', 'spawn.mjs');
const logOf = (root) => path.join(root, 'projects', 'task-log.jsonl');
const write = (root, rows) => fs.writeFileSync(logOf(root), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
const seed = (root, extra = {}) => write(root, [{ taskId: 'T-1', agent: 'phayu', task: 'สร้าง task map', status: 'in_progress', createdBy: 'owner', createdAt: '2026-12-01T01:00:00Z', updatedAt: '2026-12-01T01:00:00Z', ...extra }]);
const cleanEnv = (extra = {}) => {
  const env = { ...process.env };
  for (const k of ['OFFICE_ENGINE', 'OFFICE_ROLE', 'OFFICE_AGENT_ID', 'CODEX_THREAD_ID', 'CLAUDE_CODE_SESSION_ID', 'OFFICE_SESSION_ID', 'OFFICE_TASKLOG_NODE']) delete env[k];
  return { ...env, OFFICE_HOOK_HANDOFF: '0', ...extra };
};

// ---- lib/tasklog.mjs -------------------------------------------------------------------------------------------
test('task id prefix: description first, then the prompt first line / Task: line', () => {
  assert.equal(taskIdPrefix('[CORE-21a] build data layer'), 'CORE-21a');
  assert.equal(taskIdPrefix('  [T.1_x] go'), 'T.1_x');
  assert.equal(taskIdPrefix('build [T-1]'), null);
  assert.equal(taskIdPrefix('[bad id] x'), null);
  assert.equal(stripTaskPrefix('[T-1]  review the diff'), 'review the diff');
  assert.equal(taskIdOfAgentCall({ description: '[T-1] review', prompt: '[T-2] x' }), 'T-1');
  assert.equal(taskIdOfAgentCall({ description: 'review', prompt: '\n[T-2] check it\nmore' }), 'T-2');
  assert.equal(taskIdOfAgentCall({ description: 'review', prompt: 'Role brief: you are QA\nTask: [T-3] verify' }), 'T-3');
  assert.equal(taskIdOfAgentCall({ description: 'review', prompt: 'Task-Id: T-4\nverify' }), 'T-4');
  assert.equal(taskIdOfAgentCall({ description: 'review', prompt: 'Task: verify it' }), null);
  assert.equal(taskIdOfAgentCall({}), null);
});

test('engine detection: OFFICE_ENGINE → CODEX_THREAD_ID → CLAUDE_CODE_SESSION_ID', () => {
  assert.equal(detectEngine({ OFFICE_ENGINE: 'codex', CLAUDE_CODE_SESSION_ID: 's' }), 'codex');
  assert.equal(detectEngine({ CODEX_THREAD_ID: 't', CLAUDE_CODE_SESSION_ID: 's' }), 'codex');
  assert.equal(detectEngine({ CLAUDE_CODE_SESSION_ID: 's' }), 'claude');
  assert.equal(detectEngine({}), null);
});

test('appendTaskEvent: no status, unknown task refused, handover on a different role/engine, one write', () => {
  const root = tmpWorkspace();
  try {
    assert.throws(() => appendTaskEvent(logOf(root), { taskId: 'T-1', event: 'assign', actor: { role: 'phayu', engine: 'claude' } }), (e) => e.code === 'UNKNOWN_TASK');
    seed(root);
    assert.throws(() => appendTaskEvent(logOf(root), { taskId: 'T-1', event: 'assign', status: 'completed' }), /never carries status/);
    assert.throws(() => appendTaskEvent(logOf(root), { taskId: 'T-1', event: 'completion' }), /event must be one of assign/);
    assert.throws(() => appendTaskEvent(logOf(root), { taskId: 'T-1', event: 'assign', actor: { role: 'phayu', engine: 'gpt' } }), /actor.engine/);
    const one = appendTaskEvent(logOf(root), { taskId: 'T-1', event: 'assign', actor: { role: 'phayu', engine: 'claude', runId: 'r1' } }, { env: {} });
    assert.equal(one.length, 1);
    const two = appendTaskEvent(logOf(root), { taskId: 'T-1', event: 'assign', actor: { role: 'phayu', engine: 'codex', runId: 'r2' }, summary: 'ทำต่อ' }, { env: {} });
    assert.deepEqual(two.map((l) => JSON.parse(l).event), ['handover', 'assign']);
    const handover = JSON.parse(two[0]);
    assert.deepEqual([handover.from, handover.to], [{ role: 'phayu', engine: 'claude' }, { role: 'phayu', engine: 'codex' }]);
    const auto = appendTaskEvent(logOf(root), { taskId: 'T-1', event: 'agent_result', result: { exitCode: 0, durationMs: 5 } }, { env: { OFFICE_ROLE: 'phayu', CODEX_THREAD_ID: 't' } });
    assert.deepEqual(JSON.parse(auto[0]).actor, { role: 'phayu', engine: 'codex' }, 'actor detected from env when absent');
    const rows = readJsonl(logOf(root));
    assert.equal(rows.length, 5);
    assert.ok(rows.slice(1).every((r) => !('status' in r) && r.auto === true));
    // the Python reader accepts every row the Node writer wrote
    const dir = path.join(root, 'scripts');
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(path.join(TEMPLATE_DIR, 'scripts', 'task_log.py'), path.join(dir, 'task_log.py'));
    const check = spawnSync(PYTHON ?? 'python3', [path.join(dir, 'task_log.py'), 'check'], { encoding: 'utf8' });
    if (!check.error) assert.equal(check.status, 0, check.stderr);
  } finally {
    rm(root);
  }
});

test('tryTaskEvent is best-effort on a read-only log (never throws, log untouched)', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  const root = tmpWorkspace();
  try {
    seed(root);
    const before = fs.readFileSync(logOf(root));
    fs.chmodSync(logOf(root), 0o444);
    const res = tryTaskEvent(root, { taskId: 'T-1', event: 'assign', actor: { role: 'phayu', engine: 'claude' } }, { quiet: true });
    assert.equal(res.ok, false);
    assert.deepEqual(fs.readFileSync(logOf(root)), before);
  } finally {
    fs.chmodSync(logOf(root), 0o644);
    rm(root);
  }
});

test('mcp buildSnapshot (Node) = task_log.py v2: createdBy required, event fields not inherited, completedBy', () => {
  assert.throws(() => buildSnapshot({}, { taskId: 'T-9', agent: 'phayu', task: 'x', status: 'pending' }), /createdBy is required/);
  const created = buildSnapshot({}, { taskId: 'T-9', agent: 'phayu', task: 'x', status: 'pending', createdBy: 'angpao', priority: 'P2' }, { env: {} });
  assert.equal(created.createdBy, 'angpao');
  assert.ok(created.createdAt.endsWith('Z'));
  const next = buildSnapshot({ ...created, event: 'handover', summary: 's', from: { role: 'a' }, to: { role: 'b' } }, { status: 'completed' }, { env: { OFFICE_ROLE: 'angpao', CLAUDE_CODE_SESSION_ID: 's' }, worker: { role: 'phayu', engine: 'codex' } });
  for (const k of ['event', 'summary', 'from', 'to']) assert.ok(!(k in next), k);
  assert.deepEqual(next.completedBy, { role: 'phayu', engine: 'codex' });
  assert.deepEqual(next.actor, { role: 'angpao', engine: 'claude' });
  assert.equal(next.createdAt, created.createdAt);
  assert.equal(buildSnapshot(next, { status: 'in_progress' }, { env: {} }).completedBy, null);
});

// ---- Claude hook: [TASK-ID] Agent calls ---------------------------------------------------------------------------
const runHook = (root, payload, env = {}) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload), env: cleanEnv({ OFFICE_WORKSPACE: root, ...env }), encoding: 'utf8', timeout: 5000 });

test('claude hook: [TASK-ID] Agent call → assign at PreToolUse, agent_result at SubagentStop; others untouched', () => {
  const root = tmpWorkspace();
  try {
    seed(root);
    const base = { session_id: 'sess-1', transcript_path: path.join(root, 'x.jsonl'), cwd: root };
    const steps = [
      { ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_1', tool_input: { description: '[T-1] ตรวจ data layer', prompt: 'do it', subagent_type: 'ใต้ฝุ่น QA Lead' } },
      { ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_2', tool_input: { description: 'no task id here', prompt: 'x', subagent_type: 'Explore' } },
      { ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_3', tool_input: { description: '[NOPE-1] unknown task', prompt: 'x', subagent_type: 'Explore' } },
      { ...base, hook_event_name: 'SubagentStart', agent_id: 'agent-qa-1', agent_type: 'ใต้ฝุ่น QA Lead' },
      { ...base, hook_event_name: 'SubagentStop', agent_id: 'agent-qa-1', agent_type: 'ใต้ฝุ่น QA Lead', last_assistant_message: 'ผ่าน' },
    ];
    for (const s of steps) {
      const r = runHook(root, s);
      assert.equal(r.status, 0);
      assert.equal(r.stdout, '', 'the hook prints nothing');
      assert.equal(r.stderr, '', 'quiet best-effort');
    }
    const rows = readJsonl(logOf(root));
    assert.deepEqual(rows.map((r) => r.event || 'seed'), ['seed', 'assign', 'agent_result']);
    const [, assign, result] = rows;
    assert.deepEqual(assign.actor, { role: 'taifoon', engine: 'claude', runId: 'toolu_1' });
    assert.equal(assign.summary, 'ตรวจ data layer');
    assert.equal(result.actor.runId, 'toolu_1');
    assert.equal(result.actor.role, 'taifoon');
    assert.equal(result.result.status, 'stopped');
    assert.ok(Number.isInteger(result.result.durationMs));
    assert.ok(!fs.existsSync(path.join(root, '.office', 'cache', 'task-runs', 'agent-agent-qa-1.json')), 'the run mapping is consumed');
  } finally {
    rm(root);
  }
});

test('claude hook: PostToolUse exact child id carries the run when SubagentStart did not claim it', () => {
  const root = tmpWorkspace();
  try {
    seed(root);
    const base = { session_id: 'sess-2', transcript_path: path.join(root, 'x.jsonl'), cwd: root };
    runHook(root, { ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_9', tool_input: { description: '[T-1] background job', prompt: 'x', subagent_type: 'พายุ Dev Lead' } });
    runHook(root, { ...base, hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 'toolu_9', tool_input: { description: '[T-1] background job', subagent_type: 'พายุ Dev Lead' }, tool_response: { agentId: 'agent-bg-1', status: 'async_launched' } });
    assert.ok(fs.existsSync(path.join(root, '.office', 'cache', 'task-runs', 'agent-agent-bg-1.json')));
    runHook(root, { ...base, hook_event_name: 'SubagentStop', agent_id: 'agent-bg-1', agent_type: 'พายุ Dev Lead' });
    const rows = readJsonl(logOf(root));
    assert.deepEqual(rows.map((r) => r.event || 'seed'), ['seed', 'assign', 'agent_result']);
    assert.equal(rows[2].actor.role, 'phayu');
  } finally {
    rm(root);
  }
});

// ---- spawn.mjs --task-id ----------------------------------------------------------------------------------------
const runSpawn = (root, args, env = {}) => spawnSync(process.execPath, [SPAWN, '--workspace', root, '--skip-login-check', ...args], { env: cleanEnv(env), encoding: 'utf8', timeout: 20000 });
const withPython = (root) => {
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(TEMPLATE_DIR, 'scripts', 'task_log.py'), path.join(root, 'scripts', 'task_log.py'));
};

for (const [label, setup, env] of [['python writer', withPython, {}], ['node fallback', () => {}, { OFFICE_TASKLOG_NODE: '1' }]]) {
  test(`spawn --task-id (${label}): assign + agent_result, handover when another engine picks the task up`, () => {
    const root = tmpWorkspace();
    try {
      setup(root);
      seed(root);
      const a = runSpawn(root, ['--role', 'phayu', '--engine', 'claude', '--task', 'build the data layer', '--task-id', 'T-1', '--', process.execPath, '-e', 'process.exit(0)'], env);
      assert.equal(a.status, 0, a.stderr);
      const b = runSpawn(root, ['--role', 'phayu', '--engine', 'codex', '--task', 'continue the data layer', '--task-id', 'T-1', '--', process.execPath, '-e', 'process.exit(3)'], env);
      assert.equal(b.status, 3, b.stderr);
      const rows = readJsonl(logOf(root));
      assert.deepEqual(rows.map((r) => r.event || 'seed'), ['seed', 'assign', 'agent_result', 'handover', 'assign', 'agent_result']);
      assert.equal(rows[1].actor.role, 'phayu');
      assert.equal(rows[1].actor.engine, 'claude');
      assert.match(rows[1].actor.runId, /^phayu-claude-/);
      assert.equal(rows[1].summary, 'build the data layer');
      assert.equal(rows[2].result.exitCode, 0);
      assert.equal(rows[2].result.status, 'succeeded');
      assert.ok(Number.isInteger(rows[2].result.durationMs));
      assert.deepEqual([rows[3].from, rows[3].to], [{ role: 'phayu', engine: 'claude' }, { role: 'phayu', engine: 'codex' }]);
      assert.equal(rows[5].result.exitCode, 3);
      assert.equal(rows[5].result.status, 'failed');
      assert.ok(rows.slice(1).every((r) => !('status' in r)), 'status stays Angpao\'s decision');
    } finally {
      rm(root);
    }
  });
}

test('spawn --task-id is best-effort: unknown task warns, a read-only log never stops the run', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, () => {
  const root = tmpWorkspace();
  try {
    withPython(root);
    const unknown = runSpawn(root, ['--role', 'phayu', '--engine', 'claude', '--task', 'x', '--task-id', 'T-404', '--', process.execPath, '-e', 'process.exit(0)']);
    assert.equal(unknown.status, 0, unknown.stderr);
    assert.match(unknown.stderr, /T-404 is not in projects\/task-log\.jsonl/);
    seed(root);
    const before = fs.readFileSync(logOf(root));
    fs.chmodSync(logOf(root), 0o444);
    for (const env of [{}, { OFFICE_TASKLOG_NODE: '1' }]) {
      const r = runSpawn(root, ['--role', 'phayu', '--engine', 'claude', '--task', 'x', '--task-id', 'T-1', '--', process.execPath, '-e', 'process.exit(0)'], env);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stderr, /task-log assign for T-1 not recorded/);
    }
    fs.chmodSync(logOf(root), 0o644);
    assert.deepEqual(fs.readFileSync(logOf(root)), before);
  } finally {
    try {
      fs.chmodSync(logOf(root), 0o644);
    } catch {
      /* gone */
    }
    rm(root);
  }
});

// ---- lib/tasks.mjs ----------------------------------------------------------------------------------------------
const mixedLog = (root) => {
  write(root, [
    // legacy (v1) rows: no createdBy, no actor, inherited event
    { taskId: 'OLD-1', agent: 'phayu', task: `แก้ ${root}/src/a.ts`, status: 'in_progress', event: 'start', startedAt: '2026-11-01T01:00:00Z', updatedAt: '2026-11-01T01:00:00Z', runtime: 'codex' },
    { taskId: 'OLD-1', status: 'completed', event: 'completion', lastAction: 'done', updatedAt: '2026-11-02T01:00:00Z', completedAt: '2026-11-02T01:00:00Z' },
    // v2
    { taskId: 'MAP-1', agent: 'angpao', task: 'Task map', title: 'Task map tab', status: 'in_progress', createdBy: 'owner', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', at: '2026-12-01T00:00:00Z', event: 'start', actor: { role: 'angpao', engine: 'claude' }, relatedTaskIds: ['OLD-1'] },
    { taskId: 'MAP-2', agent: 'phayu', task: 'Data layer', status: 'in_progress', createdBy: 'angpao', createdAt: '2026-12-01T00:05:00Z', updatedAt: '2026-12-01T00:05:00Z', at: '2026-12-01T00:05:00Z', parentTaskId: 'MAP-1', dependsOn: ['OLD-1', 'GONE-1'], actor: { role: 'angpao', engine: 'claude' } },
    { taskId: 'MAP-2', event: 'assign', actor: { role: 'phayu', engine: 'claude', model: 'm-1', runId: 'run-a' }, summary: 'เริ่ม', at: '2026-12-01T00:06:00Z', auto: true },
    { taskId: 'MAP-2', event: 'agent_result', actor: { role: 'phayu', engine: 'claude', runId: 'run-a' }, result: { exitCode: 1, durationMs: 1000, status: 'failed' }, at: '2026-12-01T00:10:00Z', auto: true },
    { taskId: 'MAP-2', event: 'handover', from: { role: 'phayu', engine: 'claude' }, to: { role: 'phayu', engine: 'codex' }, actor: { role: 'phayu', engine: 'codex' }, summary: 'ต่อ', at: '2026-12-01T00:11:00Z', auto: true },
    { taskId: 'MAP-2', event: 'assign', actor: { role: 'phayu', engine: 'codex', runId: 'run-b' }, at: '2026-12-01T00:11:00Z', auto: true },
    { taskId: 'MAP-2', agent: 'phayu', task: 'Data layer', status: 'completed', event: 'completion', completedAt: '2026-12-01T01:00:00Z', completedBy: { role: 'phayu', engine: 'codex' }, qaApproved: true, at: '2026-12-01T01:00:00Z', updatedAt: '2026-12-01T01:00:00Z', actor: { role: 'angpao', engine: 'claude' } },
  ]);
  fs.appendFileSync(logOf(root), '{broken\n');
  fs.writeFileSync(path.join(root, 'context', 'agent-bridge-ledger.jsonl'), [
    { event: 'started', taskId: 'MAP-2', runId: 'run-b', role: 'phayu', engine: 'codex', at: 1764547860 }, // already in the log → skipped
    { event: 'started', taskId: 'ASK-1', runId: 'run-c', role: 'dev-lead', provider: 'claude', model: 'claude-x', at: 1764547200 },
    { event: 'finished', taskId: 'ASK-1', runId: 'run-c', returncode: 0, status: 'process_succeeded', at: 1764547260 },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
};

test('deriveTasks: legacy + v2 + ledger-only runs → tasks, timeline, agents, edges (no absolute paths)', () => {
  const root = tmpWorkspace();
  try {
    mixedLog(root);
    const out = deriveTasks(root, { now: new Date('2026-12-12T00:00:00Z') });
    assert.equal(out.generatedAt, '2026-12-12T00:00:00.000Z');
    assert.equal(out.malformed, 1);
    const byId = Object.fromEntries(out.tasks.map((t) => [t.id, t]));
    assert.deepEqual(Object.keys(byId).sort(), ['ASK-1', 'MAP-1', 'MAP-2', 'OLD-1']);
    const old = byId['OLD-1'];
    assert.equal(old.createdBy, 'unknown');
    assert.equal(old.createdAt, '2026-11-01T01:00:00Z');
    assert.equal(old.status, 'completed');
    assert.deepEqual(old.timeline[0].actor, { role: 'phayu', engine: 'codex' }, 'legacy actor = agent, engine from runtime');
    assert.ok(!JSON.stringify(out).includes(root), 'no absolute path in the payload');
    assert.match(old.title, /\.\/src\/a\.ts/);
    const map2 = byId['MAP-2'];
    assert.equal(map2.createdBy, 'angpao');
    assert.equal(map2.parent, 'MAP-1');
    assert.deepEqual(map2.completedBy, { role: 'phayu', engine: 'codex' });
    assert.equal(map2.completedAt, '2026-12-01T01:00:00Z');
    assert.equal(map2.qaApproved, true);
    assert.deepEqual(map2.timeline.map((e) => e.event), ['update', 'assign', 'agent_result', 'handover', 'assign', 'completion']);
    assert.deepEqual(map2.timeline[3].from, { role: 'phayu', engine: 'claude' });
    assert.equal(map2.timeline[2].result.exitCode, 1);
    assert.equal(map2.timeline[1].actor.model, 'm-1');
    assert.ok(map2.timeline.every((e) => e.source === 'log'), 'run-b is in the log, so the ledger copy is skipped');
    assert.deepEqual(map2.agents.map((a) => `${a.role}/${a.engine}:${a.events}`).sort(), ['angpao/claude:2', 'phayu/claude:2', 'phayu/codex:2']);
    assert.equal(byId['MAP-1'].title, 'Task map tab');
    assert.equal(byId['MAP-1'].createdBy, 'owner');
    const ask = byId['ASK-1'];
    assert.equal(ask.tracked, false);
    assert.equal(ask.status, null);
    assert.deepEqual(ask.timeline.map((e) => [e.event, e.source, e.actor.engine]), [['assign', 'ledger', 'claude'], ['agent_result', 'ledger', 'claude']]);
    assert.deepEqual(out.edges, [
      { from: 'MAP-1', to: 'OLD-1', kind: 'related' },
      { from: 'MAP-1', to: 'MAP-2', kind: 'parent' },
      { from: 'MAP-2', to: 'OLD-1', kind: 'depends' },
    ]);
  } finally {
    rm(root);
  }
});

test('deriveTasks: empty / missing log → empty map; engineOf guesses from model names', () => {
  const root = tmpWorkspace();
  try {
    const out = deriveTasks(root);
    assert.deepEqual([out.tasks, out.edges, out.malformed], [[], [], 0]);
  } finally {
    rm(root);
  }
  assert.equal(engineOf({ modelActual: 'claude-opus-x' }), 'claude');
  assert.equal(engineOf({ model: 'gpt-5.5' }), 'codex');
  assert.equal(engineOf({ provider: 'codex' }), 'codex');
  assert.equal(engineOf({}), 'unknown');
});

// ---- GET /api/tasks -----------------------------------------------------------------------------------------------
const req = (port, method, p, headers = {}) =>
  new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body: body ? JSON.parse(body) : null }));
    });
    r.on('error', reject);
    r.end();
  });

for (const [mode, make] of [['viewer', viewerWorkspace], ['console', tmpWorkspace]]) {
  test(`GET /api/tasks (${mode}): token required, derived JSON, cached by mtime, since=<sig> short answer`, async () => {
    const root = make();
    let srv;
    try {
      mixedLog(root);
      srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
      assert.equal((await req(srv.port, 'GET', '/api/tasks')).status, 403, 'token required');
      assert.equal((await req(srv.port, 'GET', '/api/tasks', { 'x-office-token': 'wrong' })).status, 403);
      const r = await req(srv.port, 'GET', '/api/tasks', { 'x-office-token': srv.token });
      assert.equal(r.status, 200);
      assert.equal(r.body.ok, true);
      assert.equal(r.body.tasks.length, 4);
      assert.equal(r.body.edges.length, 3);
      assert.ok(r.body.sig && r.body.generatedAt);
      const again = await req(srv.port, 'GET', `/api/tasks?token=${srv.token}`);
      assert.equal(again.body.generatedAt, r.body.generatedAt, 'cached while the files are unchanged');
      const same = await req(srv.port, 'GET', `/api/tasks?since=${encodeURIComponent(r.body.sig)}`, { 'x-office-token': srv.token });
      assert.deepEqual(same.body, { ok: true, unchanged: true, sig: r.body.sig });
      fs.appendFileSync(logOf(root), JSON.stringify({ taskId: 'MAP-3', agent: 'timsum', task: 'UI', status: 'pending', createdBy: 'angpao', createdAt: '2026-12-02T00:00:00Z' }) + '\n');
      const fresh = await req(srv.port, 'GET', `/api/tasks?since=${encodeURIComponent(r.body.sig)}`, { 'x-office-token': srv.token });
      assert.equal(fresh.body.tasks.length, 5);
      assert.notEqual(fresh.body.sig, r.body.sig);
      assert.equal((await req(srv.port, 'POST', '/api/tasks', { 'x-office-token': srv.token })).status, 403, 'read-only in every mode');
    } finally {
      if (srv) await srv.close();
      rm(root);
    }
  });
}

// ---- 1.11.1: legacy inherited fields are normalised, "unknown" creator ------------------------------------------
test('buildSnapshot: a row on a legacy task with v1 shapes just works (only the new row is validated)', () => {
  const legacy = { taskId: 'L-1', owner: 'phayu', goal: 'legacy goal', status: 'in_progress', startedAt: '2026-12-03', blockers: [{ type: 'dependency', description: 'waits for the API' }, 'plain'], priority: 'high' };
  const row = buildSnapshot(legacy, { taskId: 'L-1', status: 'pending', priority: 'P2' }, { env: {} });
  assert.equal(row.agent, 'phayu');
  assert.equal(row.task, 'legacy goal');
  assert.equal(row.startedAt, '2026-12-03T00:00:00Z');
  assert.deepEqual(row.blockers, ['dependency: waits for the API', 'plain']);
  assert.equal(row.priority, 'P2');
  const bare = buildSnapshot({ taskId: 'L-3', status: 'blocked', lastAction: 'only text', createdAt: '2026-11-01' }, { taskId: 'L-3', status: 'pending' }, { env: {} });
  assert.equal(bare.task, 'only text');
  assert.ok(bare.agent);
  assert.equal(bare.createdAt, '2026-11-01T00:00:00Z');
  // the NEW row is still validated; a new task still needs its fields
  assert.throws(() => buildSnapshot(legacy, { taskId: 'L-1', status: 'pending', priority: 'urgent' }, { env: {} }), /priority must be one of/);
  assert.throws(() => buildSnapshot(legacy, { taskId: 'L-1', status: 'pending', blockers: [{ type: 'x' }] }, { env: {} }), /array of strings/);
  assert.throws(() => buildSnapshot({}, { taskId: 'N-1', status: 'pending', priority: 'P2' }, { env: {} }), /agent must be/);
});

test('createdBy "unknown": only on an existing task, never overwrites a real creator, audit-neutral', () => {
  assert.throws(() => buildSnapshot({}, { taskId: 'N-1', agent: 'a', task: 't', status: 'pending', priority: 'P2', createdBy: 'unknown' }, { env: {} }), /createdBy must be one of owner, angpao/);
  const prev = { taskId: 'L-1', agent: 'a', task: 't', status: 'pending' };
  const a = buildSnapshot(prev, { taskId: 'L-1', status: 'pending', createdBy: 'unknown' }, { env: {} });
  assert.equal(a.createdBy, 'unknown');
  assert.equal(buildSnapshot(a, { taskId: 'L-1', status: 'in_progress' }, { env: {} }).createdBy, 'unknown');
  assert.equal(buildSnapshot(a, { taskId: 'L-1', status: 'in_progress', createdBy: 'owner' }, { env: {} }).createdBy, 'owner');
  const owned = buildSnapshot({ ...prev, createdBy: 'owner' }, { taskId: 'L-1', status: 'pending', createdBy: 'unknown' }, { env: {} });
  assert.equal(owned.createdBy, 'owner');
});

test('task map shows a createdBy:"unknown" row as unknown', () => {
  const rows = [{ taskId: 'L-1', agent: 'a', task: 't', status: 'pending', updatedAt: '2026-12-01T00:00:00Z' }, { taskId: 'L-1', event: 'migrate', auto: true, createdBy: 'unknown', at: '2026-12-02T00:00:00Z' }];
  const root = tmpWorkspace();
  try {
    write(root, rows);
    const t = deriveTasks(root).tasks.find((x) => x.id === 'L-1');
    assert.equal(t.createdBy, 'unknown');
  } finally {
    rm(root);
  }
});

test('legacy task without agent: the default actor role is "legacy" and non-string files become compact JSON (same as Python)', () => {
  const legacy = { taskId: 'L-2', task: 'legacy', status: 'in_progress', files: ['a/b.py', 5, true, { k: 'é', n: 1 }, null], updatedAt: '2020-01-01T00:00:00Z' };
  const snap = buildSnapshot(legacy, { taskId: 'L-2', status: 'completed', completedBy: { role: 'phayu', engine: 'claude' } }, { env: {} });
  assert.equal(snap.agent, 'legacy');
  assert.deepEqual(snap.files, ['a/b.py', '5', 'true', '{"k":"é","n":1}', 'null']);
  const root = tmpWorkspace();
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.copyFileSync(path.join(TEMPLATE_DIR, 'scripts', 'task_log.py'), path.join(root, 'scripts', 'task_log.py'));
  try {
    write(root, [legacy]);
    const lines = appendTaskEvent(logOf(root), { taskId: 'L-2', event: 'assign', summary: 'x' }, { env: {} });
    assert.equal(JSON.parse(lines[lines.length - 1]).actor.role, 'legacy');
    // the workspace's own copy of task_log.py (tmpWorkspace copies it) writes the same actor
    if (PYTHON) {
      const py = spawnSync(PYTHON, [path.join(root, 'scripts', 'task_log.py'), 'event', JSON.stringify({ taskId: 'L-2', event: 'assign', summary: 'y' })], { encoding: 'utf8', env: cleanEnv(), cwd: root });
      assert.equal(py.status, 0, py.stderr);
      assert.equal(JSON.parse(py.stdout.trim().split('\n').pop()).actor.role, 'legacy');
    }
  } finally {
    rm(root);
  }
});

// 1.11.0 task intake in the Node half: priority / lane / acceptance validation (parity with task_log.py), the task map
// passthrough (priority, lane, acceptance) + `migrate` backfill rows, MCP log_task schema, and the settings merge that
// keeps exactly one workflow re-anchor hook entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { TEMPLATE_DIR, tmpWorkspace, rm, PYTHON } from './helpers.mjs';
import { validateTaskFields, taskLane, PRIORITIES, EVENTS, EVENT_FIELDS, appendTaskEvent, mergeLatest, parseRows } from '../lib/tasklog.mjs';
import { deriveTasks } from '../lib/tasks.mjs';
import { buildSnapshot } from '../mcp/tasklog.mjs';
import { mergeClaudeSettings, removeOfficeHooks } from '../lib/settings.mjs';

const logOf = (root) => path.join(root, 'projects', 'task-log.jsonl');
const write = (root, rows) => fs.writeFileSync(logOf(root), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');

test('priority / lane / acceptance: same rules as task_log.py', () => {
  assert.deepEqual(PRIORITIES, ['P0', 'P1', 'P2', 'P3']);
  assert.ok(EVENTS.includes('migrate'));
  assert.ok(EVENT_FIELDS.includes('migratedFrom'));
  assert.throws(() => validateTaskFields({ taskId: 'A-1', priority: 'high' }), /priority must be one of P0, P1, P2, P3/);
  assert.throws(() => validateTaskFields({ taskId: 'A-1', lane: ' ' }), /lane must be a non-empty string/);
  assert.throws(() => validateTaskFields({ taskId: 'A-1', acceptance: '' }), /acceptance must be a non-empty string/);
  validateTaskFields({ taskId: 'A-1', priority: 'P0', lane: 'web', acceptance: 'tests pass' });
  assert.throws(() => buildSnapshot({}, { taskId: 'T-9', agent: 'phayu', task: 'x', status: 'pending', createdBy: 'owner' }, { env: {} }), /priority is required for a new task/);
  const created = buildSnapshot({}, { taskId: 'T-9', agent: 'phayu', task: 'x', status: 'pending', createdBy: 'owner', priority: 'P1' }, { env: {} });
  assert.equal(created.priority, 'P1');
  // a legacy task (no createdBy / priority) keeps working
  const legacy = buildSnapshot({ taskId: 'OLD', agent: 'phayu', task: 'x', status: 'pending' }, { status: 'completed' }, { env: {} });
  assert.ok(!('priority' in legacy));
  const { vectors } = JSON.parse(fs.readFileSync(path.join(TEMPLATE_DIR, 'tests', 'fixtures', 'lane-vectors.json'), 'utf8'));
  for (const [id, lane] of vectors) assert.equal(taskLane({ taskId: id }), lane, id);
  assert.equal(taskLane({ taskId: 'X-1', lane: 'web' }), 'web');
});

test('task map: priority / lane / acceptance passthrough; a migrate backfill fills legacy dates, title, lane, engine — not the timeline', () => {
  const root = tmpWorkspace();
  try {
    write(root, [
      { taskId: 'NEW-1', agent: 'phayu', task: 'งานใหม่', status: 'in_progress', createdBy: 'owner', priority: 'P0', lane: 'web', acceptance: 'test ผ่าน', createdAt: '2026-12-10T00:00:00Z', updatedAt: '2026-12-10T00:00:00Z' },
      { taskId: 'OLD-1', agent: 'phayu', task: 'งานเก่า', status: 'completed', updatedAt: '2026-01-02T00:00:00Z' },
      { taskId: 'OLD-1', event: 'migrate', auto: true, migratedFrom: 'v1', createdAt: '2026-01-02T00:00:00Z', title: 'งานเก่า', lane: 'OLD', actor: { role: 'phayu', engine: 'codex' }, completedBy: { role: 'phayu', engine: 'codex' }, summary: 'backfill', at: '2026-12-12T00:00:00Z' },
    ]);
    const { tasks } = deriveTasks(root);
    const fresh = tasks.find((t) => t.id === 'NEW-1');
    assert.deepEqual([fresh.priority, fresh.lane, fresh.acceptance], ['P0', 'web', 'test ผ่าน']);
    const old = tasks.find((t) => t.id === 'OLD-1');
    assert.equal(old.priority, null);
    assert.equal(old.lane, 'OLD');
    assert.equal(old.createdAt, '2026-01-02T00:00:00Z');
    assert.equal(old.title, 'งานเก่า');
    assert.equal(old.createdBy, 'unknown');                          // never invented
    assert.deepEqual(old.completedBy, { role: 'phayu', engine: 'codex' });
    assert.deepEqual(old.timeline.map((e) => e.event), ['update']);   // the backfill is not an event of the task
    assert.equal(old.timeline[0].actor.engine, 'codex');               // … but its engine fills the legacy row's unknown
    assert.equal(old.updatedAt, '2026-01-02T00:00:00Z');               // nor does it make the task look active today
  } finally {
    rm(root);
  }
});

test('task map: default lane is the taskId prefix (ledger-only tasks too)', () => {
  const root = tmpWorkspace();
  try {
    write(root, [{ taskId: 'SHOP-3', agent: 'phayu', task: 'x', status: 'pending', createdBy: 'owner', priority: 'P2' }]);
    assert.equal(deriveTasks(root).tasks[0].lane, 'SHOP');
  } finally {
    rm(root);
  }
});

test('settings merge: the workflow hook entry is upgraded in place, never duplicated, and survives office uninstall', () => {
  const template = JSON.parse(fs.readFileSync(path.join(TEMPLATE_DIR, '.claude', 'settings.json'), 'utf8'));
  const oldEntry = { hooks: [{ type: 'command', command: 'python3 scripts/workflow_hook.py', timeout: 5 }] };
  const mine = { permissions: { allow: ['Bash(ls:*)'] }, hooks: { SessionStart: [oldEntry, { hooks: [{ type: 'command', command: 'echo mine' }] }] } };
  const { settings } = mergeClaudeSettings(mine, template);
  const start = settings.hooks.SessionStart;
  assert.equal(start.filter((e) => JSON.stringify(e).includes('workflow_hook.py')).length, 1);
  assert.deepEqual(start[0], template.hooks.SessionStart[0]);
  assert.ok(start.some((e) => JSON.stringify(e).includes('echo mine')));
  assert.equal(mergeClaudeSettings(settings, template).changed, false);
  const office = JSON.parse(fs.readFileSync(path.join(TEMPLATE_DIR, 'office', 'claude-settings.office.json'), 'utf8'));
  const both = mergeClaudeSettings(settings, office).settings;
  assert.equal(both.hooks.SessionStart.length, 3);
  const removed = removeOfficeHooks(both);
  assert.equal(removed.hooks.SessionStart.filter((e) => JSON.stringify(e).includes('workflow_hook.py')).length, 1);
});

test('settings merge: the Claude Stop hook (batch guard) is added once, next to the office Stop hook, and upgraded in place', () => {
  const template = JSON.parse(fs.readFileSync(path.join(TEMPLATE_DIR, '.claude', 'settings.json'), 'utf8'));
  const office = JSON.parse(fs.readFileSync(path.join(TEMPLATE_DIR, 'office', 'claude-settings.office.json'), 'utf8'));
  assert.ok(JSON.stringify(template.hooks.Stop).includes('workflow_hook.py'));
  // a workspace from before 2.0.2: office Stop hook only
  const before = mergeClaudeSettings({}, office).settings;
  const officeStop = before.hooks.Stop.length;
  assert.ok(officeStop >= 1);
  const merged = mergeClaudeSettings(before, template).settings;
  assert.equal(merged.hooks.Stop.length, officeStop + 1);
  assert.equal(merged.hooks.Stop.filter((e) => JSON.stringify(e).includes('workflow_hook.py')).length, 1);
  assert.equal(merged.hooks.Stop.filter((e) => JSON.stringify(e).includes('claude-hook.mjs')).length, officeStop);
  assert.equal(mergeClaudeSettings(merged, template).changed, false);           // idempotent
  assert.equal(mergeClaudeSettings(merged, office).changed, false);             // re-wiring the office adds nothing
  const stale = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'python3 scripts/workflow_hook.py', timeout: 5 }] }] } };
  const upgraded = mergeClaudeSettings(stale, template).settings.hooks.Stop;
  assert.equal(upgraded.length, 1);
  assert.deepEqual(upgraded[0], template.hooks.Stop[0]);
  assert.equal(removeOfficeHooks(merged).hooks.Stop.filter((e) => JSON.stringify(e).includes('workflow_hook.py')).length, 1);
});

test('mcp log_task: priority / lane / acceptance in the schema and passed through', () => {
  const server = fs.readFileSync(path.join(TEMPLATE_DIR, 'office', 'mcp', 'server.mjs'), 'utf8');
  for (const key of ['priority', 'lane', 'acceptance']) assert.match(server, new RegExp(`${key}: \\{ type: 'string'`));
  assert.match(server, /\['createdBy', 'priority', 'lane', 'acceptance',/);
});

test('python and node agree: a migrate row written by task_log.py is accepted by the Node reader', { skip: PYTHON ? false : 'no python' }, () => {
  const root = tmpWorkspace();
  try {
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.copyFileSync(path.join(TEMPLATE_DIR, 'scripts', 'task_log.py'), path.join(root, 'scripts', 'task_log.py'));
    write(root, [{ taskId: 'OLD-7', agent: 'taifoon', task: 'ตรวจ', status: 'in_progress', updatedAt: '2026-02-01T00:00:00Z', modelActual: 'claude-sonnet' }]);
    const r = spawnSync(PYTHON, [path.join(root, 'scripts', 'task_log.py'), 'migrate'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const t = deriveTasks(root).tasks.find((x) => x.id === 'OLD-7');
    assert.equal(t.createdAt, '2026-02-01T00:00:00Z');
    assert.equal(t.lane, 'OLD');
    assert.equal(t.timeline[0].actor.engine, 'claude');
  } finally {
    rm(root);
  }
});

test('appendTaskEvent: oncePerRun and at (parity with task_log.append_event)', () => {
  const root = tmpWorkspace();
  try {
    write(root, [{ taskId: 'R-1', agent: 'phayu', task: 'x', status: 'in_progress', createdBy: 'owner', priority: 'P2' }]);
    const ev = { taskId: 'R-1', event: 'assign', actor: { role: 'phayu', engine: 'codex', runId: 'codex-call_1' } };
    const first = appendTaskEvent(logOf(root), ev, { env: {}, oncePerRun: true, at: '2026-12-12T10:00:01.000Z' });
    assert.equal(first.length, 1);
    assert.equal(JSON.parse(first[0]).at, '2026-12-12T10:00:01Z');
    assert.deepEqual(appendTaskEvent(logOf(root), ev, { env: {}, oncePerRun: true }), [], 'same run → nothing');
    assert.equal(appendTaskEvent(logOf(root), { ...ev, event: 'agent_result' }, { env: {}, oncePerRun: true }).length, 1, 'another event of the run is written');
    assert.equal(appendTaskEvent(logOf(root), ev, { env: {} }).length, 1, 'without oncePerRun: written as before');
  } finally {
    rm(root);
  }
});

test('prototype safety: a "__proto__" / "constructor" taskId never reaches Object.prototype', () => {
  const content = ['{"taskId":"__proto__","status":"pending","polluted":"yes","agent":"x"}', '{"taskId":"constructor","status":"pending","agent":"y"}', '{"taskId":"T-1","status":"pending","agent":"phayu","task":"x"}'].join('\n');
  const { rows, malformed } = parseRows(content);
  assert.equal(malformed, 1, '__proto__ is not a task id');
  const latest = mergeLatest(rows);
  assert.equal(({}).polluted, undefined);
  assert.equal(({}).agent, undefined);
  assert.equal(Object.getPrototypeOf(latest), null);
  assert.equal(latest.constructor.agent, 'y', '"constructor" is an ordinary task');
  const root = tmpWorkspace();
  try {
    fs.writeFileSync(logOf(root), content + '\n');
    appendTaskEvent(logOf(root), { taskId: 'T-1', event: 'assign', actor: { role: 'phayu', engine: 'claude' } }, { env: {} });
    assert.equal(({}).agent, undefined);
    assert.ok(deriveTasks(root).tasks.some((t) => t.id === 'constructor'));
    assert.equal(({}).status, undefined);
  } finally {
    rm(root);
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { writeJson, officePaths } from '../lib/paths.mjs';
import { createCodexWatcher } from '../lib/codex-watch.mjs';
import { OFFICE_DIR, tmpWorkspace, rm, readJsonl } from './helpers.mjs';

const HOOK = path.join(OFFICE_DIR, 'hooks', 'claude-hook.mjs');
const STATUS = path.join(OFFICE_DIR, 'hooks', 'claude-statusline.mjs');
const NOTIFY = path.join(OFFICE_DIR, 'hooks', 'codex-notify.mjs');

const run = (script, input, root, extraEnv = {}, args = []) => {
  const env = { ...process.env, OFFICE_WORKSPACE: root, ...extraEnv };
  delete env.OFFICE_AGENT_ID;
  delete env.OFFICE_ROLE;
  Object.assign(env, extraEnv);
  return spawnSync(process.execPath, [script, ...args], { input, env, encoding: 'utf8', timeout: 5000 });
};

test('claude-hook exits 0 and writes nothing on garbage / empty stdin', () => {
  const root = tmpWorkspace();
  try {
    for (const input of ['', 'not json', '{"broken":', '[]', 'null', '\u0000\u0001']) {
      const r = run(HOOK, input, root);
      assert.equal(r.status, 0, `input=${JSON.stringify(input)} stderr=${r.stderr}`);
      assert.equal(r.stdout, '');
    }
    assert.deepEqual(readJsonl(path.join(root, '.office/events.jsonl')), []);
  } finally {
    rm(root);
  }
});

test('claude-hook maps hook payloads to redacted events', () => {
  const root = tmpWorkspace();
  try {
    const base = { session_id: 'sess-1', transcript_path: '/tmp/x.jsonl', cwd: root };
    const payloads = [
      { ...base, hook_event_name: 'SessionStart', source: 'startup' },
      { ...base, hook_event_name: 'UserPromptSubmit', prompt: 'ช่วยโทรหา 0812345678 หรือ mail test@example.com' },
      { ...base, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(root, 'src/a.ts'), old_string: 'SECRET', new_string: 'x' }, tool_use_id: 't1' },
      { ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'cat /etc/passwd', description: 'list files' }, tool_response: { stdout: 'raw output' }, tool_use_id: 't2' },
      { ...base, hook_event_name: 'Notification', message: 'Claude needs your permission', notification_type: 'permission_prompt' },
      { ...base, hook_event_name: 'SubagentStart', agent_id: 'sub-1', agent_type: 'ใต้ฝุ่น QA Lead' },
      { ...base, hook_event_name: 'SubagentStop', agent_id: 'sub-1', agent_type: 'ใต้ฝุ่น QA Lead', agent_transcript_path: '/tmp/y', stop_hook_active: false, last_assistant_message: 'ผ่าน ✅' },
      { ...base, hook_event_name: 'PreCompact', trigger: 'auto', custom_instructions: null },
      { ...base, hook_event_name: 'StopFailure', error: 'rate_limit' },
    ];
    for (const p of payloads) assert.equal(run(HOOK, JSON.stringify(p), root).status, 0);
    const evs = readJsonl(path.join(root, '.office/events.jsonl'));
    const kinds = evs.map((e) => e.kind);
    assert.deepEqual(kinds, ['session_start', 'prompt', 'tool_start', 'tool_end', 'status', 'subagent_spawn', 'subagent_done', 'status', 'error', 'limit']);
    const text = JSON.stringify(evs);
    assert.ok(!text.includes('0812345678'));
    assert.ok(!text.includes('test@example.com'));
    assert.ok(!text.includes('SECRET'), 'tool_input contents must not be stored');
    assert.ok(!text.includes('/etc/passwd'), 'raw Bash commands must not be stored');
    assert.ok(!text.includes('raw output'));
    assert.equal(evs[2].detail.file, 'src/a.ts');
    assert.equal(evs[0].role, 'angpao');
    assert.equal(evs[0].agentId, 'sess-1');
    assert.equal(evs[5].role, 'taifoon');
    assert.equal(evs[5].agentId, 'sub-1');
    assert.equal(evs[9].detail.level, 'hit');
  } finally {
    rm(root);
  }
});

test('claude-hook uses OFFICE_* env from spawn wrapper', () => {
  const root = tmpWorkspace();
  try {
    const p = { hook_event_name: 'PreToolUse', session_id: 's', transcript_path: '', cwd: root, tool_name: 'Read', tool_input: {}, tool_use_id: 'x' };
    run(HOOK, JSON.stringify(p), root, { OFFICE_ROLE: 'timsum', OFFICE_AGENT_ID: 'timsum-claude-1' });
    const [e] = readJsonl(path.join(root, '.office/events.jsonl'));
    assert.equal(e.role, 'timsum');
    assert.equal(e.agentId, 'timsum-claude-1');
  } finally {
    rm(root);
  }
});

test('statusline prints a line and records rate limits once', () => {
  const root = tmpWorkspace();
  try {
    const input = JSON.stringify({
      session_id: 's1',
      model: { display_name: 'Opus' },
      context_window: { used_percentage: 41.2 },
      rate_limits: { five_hour: { used_percentage: 86, resets_at: 1796125927 }, seven_day: { used_percentage: 20, resets_at: 1796712727 } },
    });
    const r1 = run(STATUS, input, root);
    assert.equal(r1.status, 0);
    assert.match(r1.stdout, /Opus/);
    assert.match(r1.stdout, /5h 86%/);
    run(STATUS, input, root); // unchanged → no duplicate event
    const evs = readJsonl(path.join(root, '.office/events.jsonl'));
    assert.equal(evs.length, 1);
    assert.equal(evs[0].kind, 'limit');
    assert.equal(evs[0].detail.level, 'warn');
    assert.equal(evs[0].detail.usedPercent, 86);
    assert.equal(run(STATUS, 'garbage', root).status, 0);
  } finally {
    rm(root);
  }
});

test('codex-notify handles agent-turn-complete and ignores garbage', () => {
  const root = tmpWorkspace();
  try {
    assert.equal(run(NOTIFY, '', root, {}, ['not-json']).status, 0);
    const payload = { type: 'agent-turn-complete', 'thread-id': 'abcdef1234', 'turn-id': '1', cwd: root, 'input-messages': ['x'], 'last-assistant-message': 'เสร็จแล้ว ส่ง test@example.com' };
    assert.equal(run(NOTIFY, '', root, { OFFICE_ROLE: 'phayu', OFFICE_AGENT_ID: 'phayu-codex-1' }, [JSON.stringify(payload)]).status, 0);
    assert.deepEqual(readJsonl(path.join(root, '.office/events.jsonl')), []);
    writeJson(officePaths(root).chats, { chat: { engine: 'codex', role: 'phayu', agentId: 'registered-agent', sessionKey: 'abcdef1234' } });
    const sessionsDir = path.join(root, 'sessions');
    createCodexWatcher(root, { sessionsDir }).tick({ rollouts: false });
    const [e] = readJsonl(path.join(root, '.office/events.jsonl'));
    assert.equal(e.engine, 'codex');
    assert.equal(e.kind, 'stop');
    assert.equal(e.agentId, 'registered-agent');
    assert.equal(e.detail.turnId, '1');
    assert.ok(!e.summary.includes('@'));
    const dateDir = path.join(sessionsDir, '2001', '01', '01');
    fs.mkdirSync(dateDir, { recursive: true });
    fs.writeFileSync(path.join(dateDir, 'rollout-synthetic-abcdef1234.jsonl'), [
      { type: 'session_meta', payload: { id: 'abcdef1234', cwd: root } },
      { type: 'event_msg', payload: { type: 'task_complete', turn_id: '1', last_agent_message: 'Synthetic late rollout' } },
    ].map((line) => JSON.stringify(line)).join('\n') + '\n');
    createCodexWatcher(root, { sessionsDir }).tick();
    assert.deepEqual(readJsonl(path.join(root, '.office/events.jsonl')).filter((ev) => ev.kind === 'stop'), [e]);
  } finally {
    rm(root);
  }
});

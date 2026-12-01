import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { mergeClaudeSettings, removeOfficeHooks, officeHooksWired } from '../lib/settings.mjs';
import { buildHandoff, writeHandoff } from '../lib/handoff.mjs';
import { reduce } from '../lib/reducer.mjs';
import { OFFICE_DIR, TEMPLATE_DIR, tmpWorkspace, bridgeWorkspace, fakeBin, withPath, rm, ev, POSIX_ONLY } from './helpers.mjs';
import { findPython } from '../lib/bridge.mjs';

const BLOCK = JSON.parse(fs.readFileSync(path.join(OFFICE_DIR, 'claude-settings.office.json'), 'utf8'));
const TEMPLATE_SETTINGS = JSON.parse(fs.readFileSync(path.join(TEMPLATE_DIR, '.claude', 'settings.json'), 'utf8'));

test('settings merge keeps permissions and existing hooks, is idempotent, removable', () => {
  const mine = { ...TEMPLATE_SETTINGS, hooks: { ...TEMPLATE_SETTINGS.hooks, Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } };
  const once = mergeClaudeSettings(mine, BLOCK);
  assert.ok(once.changed);
  assert.deepEqual(once.settings.permissions, TEMPLATE_SETTINGS.permissions);
  assert.equal(once.settings.hooks.Stop.length, 2, 'user hook kept, ours appended');
  assert.equal(once.settings.hooks.Stop[0].hooks[0].command, 'echo mine');
  assert.ok(officeHooksWired(once.settings));
  assert.ok(!('_readme' in once.settings));
  assert.equal(Object.keys(BLOCK.hooks).length, 12);
  const twice = mergeClaudeSettings(once.settings, BLOCK);
  assert.equal(twice.changed, false);
  assert.deepEqual(twice.settings, once.settings);
  const removed = removeOfficeHooks(once.settings);
  assert.ok(!officeHooksWired(removed));
  assert.equal(removed.hooks.Stop.length, 1);
  assert.ok(!removed.statusLine);
});

test('settings merge never replaces a user statusLine', () => {
  const r = mergeClaudeSettings({ statusLine: { type: 'command', command: 'my-line' } }, BLOCK);
  assert.equal(r.settings.statusLine.command, 'my-line');
  assert.match(r.notes.join(' '), /kept/);
});

test('hook commands are guarded (node -e, any shell) so a project without office/ runs nothing', () => {
  for (const cmd of [BLOCK.hooks.Stop[0].hooks[0].command, BLOCK.statusLine.command]) {
    assert.ok(!cmd.includes('[ -f'), 'no POSIX-only test');
    // shell: true → /bin/sh on POSIX, cmd.exe on Windows (CI runs both)
    const r = spawnSync(cmd, { shell: true, env: { ...process.env, CLAUDE_PROJECT_DIR: path.join(TEMPLATE_DIR, 'no-such-dir') }, input: '{}', encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
  }
});

test('guarded hook command runs the real hook when office/ exists', () => {
  const root = tmpWorkspace();
  try {
    fs.cpSync(OFFICE_DIR, path.join(root, 'office'), { recursive: true, filter: (src) => !src.includes(`${path.sep}web${path.sep}`) && !src.includes(`${path.sep}.office`) });
    const cmd = BLOCK.hooks.SessionStart[0].hooks[0].command;
    const payload = JSON.stringify({ hook_event_name: 'SessionStart', session_id: 's-guard', source: 'startup', cwd: root });
    const r = spawnSync(cmd, { shell: true, cwd: root, env: { ...process.env, CLAUDE_PROJECT_DIR: root }, input: payload, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(fs.readFileSync(path.join(root, '.office', 'events.jsonl'), 'utf8'), /session_start/);
  } finally {
    rm(root);
  }
});

test('settings merge upgrades an old POSIX-guarded office entry in place (no duplicate)', () => {
  const OLD = '[ -f "$CLAUDE_PROJECT_DIR/office/hooks/claude-hook.mjs" ] && node "$CLAUDE_PROJECT_DIR/office/hooks/claude-hook.mjs" || true';
  const mine = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }, { hooks: [{ type: 'command', command: OLD, timeout: 5 }] }] }, statusLine: { type: 'command', command: '[ -f x/office/hooks/claude-statusline.mjs ] && node x' } };
  const r = mergeClaudeSettings(mine, BLOCK);
  assert.equal(r.settings.hooks.Stop.length, 2);
  assert.equal(r.settings.hooks.Stop[0].hooks[0].command, 'echo mine');
  assert.equal(r.settings.hooks.Stop[1].hooks[0].command, BLOCK.hooks.Stop[0].hooks[0].command);
  assert.equal(r.settings.statusLine.command, BLOCK.statusLine.command, 'our old statusLine is upgraded');
  assert.equal(mergeClaudeSettings(r.settings, BLOCK).changed, false);
});

test('aw upgrade merge: template settings over the user file keeps user permissions, statusLine and hooks', () => {
  const user = {
    permissions: { allow: ['Bash(git:*)', 'Bash(npm test:*)'], deny: ['Read(.env)'] },
    statusLine: { type: 'command', command: 'my-status' },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] },
    env: { FOO: '1' },
  };
  const r = mergeClaudeSettings(user, TEMPLATE_SETTINGS);
  assert.ok(r.settings.permissions.allow.includes('Bash(npm test:*)'), 'user permission kept');
  for (const a of TEMPLATE_SETTINGS.permissions.allow) assert.ok(r.settings.permissions.allow.includes(a), `template permission ${a}`);
  assert.deepEqual(r.settings.permissions.deny, ['Read(.env)']);
  assert.equal(r.settings.statusLine.command, 'my-status');
  assert.equal(r.settings.hooks.Stop[0].hooks[0].command, 'echo mine');
  assert.deepEqual(r.settings.env, { FOO: '1' });
  assert.equal(mergeClaudeSettings(r.settings, TEMPLATE_SETTINGS).changed, false, 'idempotent');
});

test('handoff uses exactly the headings of context/handoff.template.md and session-state fields', () => {
  const tpl = fs.readFileSync(path.join(TEMPLATE_DIR, 'context', 'handoff.template.md'), 'utf8');
  const tplHeadings = tpl.split('\n').filter((l) => l.startsWith('## '));
  const events = [ev('prompt', { summary: 'ทำ login page', ts: '2026-12-01T07:00:00.000Z' }), ev('tool_start', { ts: '2026-12-01T07:00:05.000Z', detail: { tool: 'Edit', file: 'src/login.ts' } })];
  const md = buildHandoff({
    events,
    state: reduce(events, { now: Date.parse('2026-12-01T07:00:10.000Z') }),
    gitFiles: ['src/login.ts'],
    tasks: [{ taskId: 'PROJ-7', status: 'in_progress', agent: 'phayu', task: 'login page for a@b.co.th' }],
    sessionState: { taskId: 'PROJ-7', goal: 'Ship login', nextAction: 'ส่งใต้ฝุ่นตรวจ', validation: { independentQa: 'pending', checks: ['tsc passed'] }, shared_context: { decisions: ['use JWT'] } },
    root: '/w',
    now: new Date('2026-12-01T07:00:10.000Z'),
  });
  const headings = md.split('\n').filter((l) => l.startsWith('## '));
  assert.deepEqual(headings, tplHeadings);
  assert.match(md, /^# Handoff — PROJ-7/);
  assert.match(md, /Goal: Ship login/);
  assert.match(md, /use JWT/);
  assert.match(md, /ส่งใต้ฝุ่นตรวจ/);
  assert.match(md, /src\/login\.ts/);
  assert.ok(!md.includes('a@b.co.th'), 'redacted');
});

test('writeHandoff includes bridge dispatches and remaining budget; aw ask CLI front-end', { skip: (!findPython() && 'python 3.9+ missing') || POSIX_ONLY }, () => {
  const root = bridgeWorkspace();
  const bin = fakeBin({ codex: 'process.stdout.write("wrote hello.txt")' });
  const restore = withPath(bin);
  try {
    const ask = path.join(OFFICE_DIR, 'bin', 'ask.mjs');
    const env = { ...process.env, OFFICE_WORKSPACE: root, OFFICE_ENGINE: 'claude', OFFICE_ROLE: 'angpao' };
    const r = spawnSync(process.execPath, [ask, '--to', 'phayu', '--task', 'write hello.txt', '--own', 'hello.txt', '--task-id', 'ASK-CLI-1'], { env, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'wrote hello.txt');
    assert.match(r.stderr, /ASK-CLI-1 → phayu@codex/);
    assert.match(r.stderr, /budget 1\/4, left 3/);
    const list = spawnSync(process.execPath, [ask, '--list'], { env, encoding: 'utf8' });
    assert.match(list.stdout, /ASK-CLI-1 {2}phayu@codex {2}\[done\]/);
    const check = spawnSync(process.execPath, [ask, '--check', 'ASK-CLI-1'], { env, encoding: 'utf8' });
    assert.equal(check.status, 0);
    assert.match(check.stdout, /wrote hello\.txt/);
    const bad = spawnSync(process.execPath, [ask, '--to', 'taifoon', '--task', 'x', '--mode', 'write'], { env, encoding: 'utf8' });
    assert.equal(bad.status, 2);
    const { markdown } = writeHandoff(root);
    assert.match(markdown, /ASK-CLI-1 → phayu@codex \[done\]: wrote hello\.txt/);
    assert.match(markdown, /ASK-CLI-1: 1\/4 dispatches \(เหลือ 3\)/);
  } finally {
    restore();
    rm(root);
    rm(bin);
  }
});

// Final2 QA ⚠️ items: Claude general-purpose subagents mapped by their brief, one `stop` per Claude turn,
// handoff paths keep their first character. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { OFFICE_DIR, TEMPLATE_DIR, tmpWorkspace, rm, readJsonl, POSIX_ONLY } from './helpers.mjs';
import { gitChangedFiles } from '../lib/handoff.mjs';
import { matchRoleId } from '../lib/team.mjs';

const HOOK = path.join(OFFICE_DIR, 'hooks', 'claude-hook.mjs');
const hook = (p, root) => {
  const env = { ...process.env, OFFICE_WORKSPACE: root };
  for (const k of ['OFFICE_AGENT_ID', 'OFFICE_ROLE', 'OFFICE_SESSION_ID', 'OFFICE_BRIDGE_ROLE']) delete env[k];
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(p), env, encoding: 'utf8', timeout: 5000 });
  assert.equal(r.status, 0, r.stderr);
};

test('claude-hook: a general-purpose subagent takes the role named in its brief (and keeps it for later events)', () => {
  const root = tmpWorkspace();
  try {
    const base = { session_id: 'sess-gp', transcript_path: '/tmp/x.jsonl', cwd: root };
    hook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'tu1', tool_input: { subagent_type: 'general-purpose', description: 'โบนัส: research caching options', prompt: 'compare two libraries' } }, root);
    hook({ ...base, hook_event_name: 'SubagentStart', agent_id: 'sub-gp', agent_type: 'general-purpose' }, root);
    hook({ ...base, hook_event_name: 'PreToolUse', agent_id: 'sub-gp', agent_type: 'general-purpose', tool_name: 'Read', tool_input: { file_path: path.join(root, 'a.md') }, tool_use_id: 'tu2' }, root);
    hook({ ...base, hook_event_name: 'SubagentStop', agent_id: 'sub-gp', agent_type: 'general-purpose', last_assistant_message: 'done' }, root);
    // no teammate named → stays with the orchestrator
    hook({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'tu3', tool_input: { subagent_type: 'general-purpose', description: 'look around', prompt: 'list files' } }, root);
    hook({ ...base, hook_event_name: 'SubagentStart', agent_id: 'sub-gp2', agent_type: 'general-purpose' }, root);
    const evs = readJsonl(path.join(root, '.office/events.jsonl')).filter((e) => e.agentId === 'sub-gp' || e.agentId === 'sub-gp2');
    assert.deepEqual(evs.filter((e) => e.agentId === 'sub-gp').map((e) => [e.kind, e.role]), [['subagent_spawn', 'bonus'], ['tool_start', 'bonus'], ['subagent_done', 'bonus']]);
    assert.equal(evs.find((e) => e.agentId === 'sub-gp2').role, 'unassigned'); // r19: a generic helper, never a new อั่งเปา
    assert.ok(!fs.existsSync(path.join(root, '.office/cache/subagent-roles/sub-gp.json')), 'role file removed at SubagentStop');
  } finally {
    rm(root);
  }
});

test('template .claude/agents/researcher.md maps to โบนัส (bonus)', () => {
  const text = fs.readFileSync(path.join(TEMPLATE_DIR, '.claude', 'agents', 'researcher.md'), 'utf8');
  const name = /^name:\s*(.+)$/m.exec(text)[1].trim();
  const root = tmpWorkspace();
  try {
    assert.equal(matchRoleId(root, name), 'bonus');
    assert.match(text, /^tools:\s*Read, Glob, Grep/m, 'research is read-only');
  } finally {
    rm(root);
  }
});

test('claude-hook: Stop + SessionEnd in one `claude -p` turn → one stop event; SessionEnd alone still stops', () => {
  const root = tmpWorkspace();
  try {
    const base = { session_id: 'sess-stop', transcript_path: '/tmp/x.jsonl', cwd: root };
    hook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'hi' }, root);
    hook({ ...base, hook_event_name: 'Stop', last_assistant_message: 'answer' }, root);
    hook({ ...base, hook_event_name: 'SessionEnd' }, root);
    hook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'again' }, root);
    hook({ ...base, hook_event_name: 'Stop', last_assistant_message: 'answer 2' }, root);
    hook({ ...base, hook_event_name: 'SessionEnd' }, root);
    hook({ ...base, session_id: 'sess-cut', hook_event_name: 'SessionEnd' }, root);
    const stops = readJsonl(path.join(root, '.office/events.jsonl')).filter((e) => e.kind === 'stop');
    assert.deepEqual(stops.map((e) => [e.sessionId, e.summary]), [['sess-stop', 'answer'], ['sess-stop', 'answer 2'], ['sess-cut', 'session end']]);
  } finally {
    rm(root);
  }
});

test('handoff: a porcelain line starting with a space keeps the first character of its path', { skip: spawnSync('git', ['--version']).status !== 0 ? 'git not installed' : POSIX_ONLY }, () => {
  const root = tmpWorkspace();
  try {
    const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
    const git = (...a) => spawnSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], { cwd: root, env, encoding: 'utf8' });
    git('init', '-q');
    fs.writeFileSync(path.join(root, 'context', 'session-state.json'), '{}');
    git('add', '-A');
    git('commit', '-qm', 'x');
    fs.writeFileSync(path.join(root, 'context', 'session-state.json'), '{"a":1}');
    assert.deepEqual(gitChangedFiles(root), ['context/session-state.json']);
  } finally {
    rm(root);
  }
});

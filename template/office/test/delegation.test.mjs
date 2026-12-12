// Round 8: อั่งเปา delegation (contract B) + sessionId propagation through all 3 paths (H). Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { OFFICE_DIR, TEMPLATE_DIR, tmpWorkspace, rm, readJsonl, ev } from './helpers.mjs';
import { permissionsFor, chatCommand, buildContext, DELEGATION_NOTE_HEADING, claudeAgentNames } from '../lib/engines.mjs';
import { buildPacket, bridgeView, ledgerEvents, ledgerRegistry, findPython } from '../lib/bridge.mjs';
import { reduce } from '../lib/reducer.mjs';
import { makeEvent, parkBrief, claimBrief } from '../lib/events.mjs';
import { kindOf } from '../lib/team.mjs';

const HOOK = path.join(OFFICE_DIR, 'hooks', 'claude-hook.mjs');
const SPAWN = path.join(OFFICE_DIR, 'bin', 'spawn.mjs');
const SID = 'chat_sess01abcd';

const cleanEnv = (root, extra = {}) => {
  const env = { ...process.env, OFFICE_WORKSPACE: root };
  for (const k of Object.keys(env)) if (k.startsWith('OFFICE_') && k !== 'OFFICE_WORKSPACE') delete env[k];
  return { ...env, ...extra };
};
const hook = (root, payload, env = {}) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload), env: cleanEnv(root, env), encoding: 'utf8', timeout: 8000 });

test('permissions: only the orchestrator in work mode may delegate (Agent + narrow Bash for aw ask); plan mode never', () => {
  const root = tmpWorkspace();
  try {
    const p = permissionsFor('angpao', 'work', kindOf(root, 'angpao'), root);
    assert.equal(p.delegate, true);
    assert.equal(p.claudeTools, 'Read,Glob,Grep,Edit,Write,Agent,Bash');
    const allowed = p.claudeAllowed.split(',');
    assert.ok(allowed.includes('Agent'));
    assert.ok(allowed.includes('Bash(aw ask:*)') && allowed.includes('Bash(node office/bin/ask.mjs:*)'));
    assert.ok(allowed.includes(`Bash(node ${path.join(root, 'office', 'bin', 'ask.mjs')}:*)`));
    assert.ok(!allowed.includes('Bash'), 'never general Bash');
    const taskLog = path.join(root, 'scripts', 'task_log.py').replace(/\\/g, '/');
    const taskLogRules = [`Bash(python3 ${taskLog}:*)`, `Bash(python ${taskLog}:*)`];
    for (const rule of taskLogRules) assert.ok(allowed.includes(rule));
    for (const rule of allowed.filter((r) => r.startsWith('Bash') && !taskLogRules.includes(r))) {
      assert.match(rule, /^Bash\((aw ask|aw persona|aw workspace|aw handoff|node \S*office\/bin\/(ask|persona|workspace|handoff)\.mjs):\*\)$/);
    }
    const plan = permissionsFor('angpao', 'plan', 'orchestrator', root);
    assert.equal(plan.delegate, false);
    assert.equal(plan.claudeTools, 'Read,Glob,Grep');
    assert.equal(plan.claudeAllowed, `Read(/${root}/**)`, 'round 11: reads scoped to the workspace too');
    for (const role of ['phayu', 'taifoon', 'timsum', 'bonus']) {
      const q = permissionsFor(role, 'work', kindOf(root, role), root);
      assert.equal(q.delegate, false, role);
      assert.doesNotMatch(`${q.claudeTools},${q.claudeAllowed}`, /Agent|Bash/, role);
    }
    // the argv: --tools has Agent,Bash; --allowedTools has only the narrow rules
    const argv = chatCommand({ engine: 'claude', role: 'angpao', root, newSessionId: 'u-1' });
    assert.equal(argv[argv.indexOf('--tools') + 1], p.claudeTools);
    assert.equal(argv[argv.indexOf('--allowedTools') + 1], p.claudeAllowed);
    assert.equal(argv[argv.indexOf('--permission-mode') + 1], 'dontAsk');
    const codex = chatCommand({ engine: 'codex', role: 'angpao', root, cwd: root });
    assert.ok(codex.includes('sandbox_mode="workspace-write"') && codex.includes('default_permissions="office"') && !codex.includes('--sandbox'), 'codex orchestrator: workspace-write profile, never full access');
    assert.ok(argv[argv.indexOf('--disallowedTools') + 1].includes(`Write(/${root}/office/**)`), 'orchestrator cannot edit the office code it runs');
    // subagent_type = the agents' frontmatter name (verified: the file stem is "not found")
    fs.mkdirSync(path.join(root, '.claude', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude', 'agents', 'dev-lead.md'), '---\nname: พายุ Dev Lead\ndescription: x\n---\nbody');
    fs.writeFileSync(path.join(root, '.claude', 'agents', 'plain.md'), 'no frontmatter');
    assert.deepEqual(claudeAgentNames(root), ['พายุ Dev Lead', 'plain']);
    const ctx = buildContext(root, 'angpao', 'work');
    assert.ok(ctx.includes(DELEGATION_NOTE_HEADING) && ctx.includes('"พายุ Dev Lead"'));
    assert.ok(!buildContext(root, 'angpao', 'plan').includes(DELEGATION_NOTE_HEADING));
    assert.ok(!buildContext(root, 'phayu', 'work').includes(DELEGATION_NOTE_HEADING));
  } finally {
    rm(root);
  }
});

test('path 1 — Claude Agent tool: brief from PreToolUse(Agent), roster role from agent_type, parent + office session on every event', () => {
  const root = tmpWorkspace();
  try {
    const env = { OFFICE_ROLE: 'angpao', OFFICE_AGENT_ID: 'angpao-claude-sess01abcd', OFFICE_SESSION_ID: SID };
    const base = { session_id: 'claude-sess-1', transcript_path: '/tmp/x.jsonl', cwd: root, prompt_id: 'p1' };
    for (const payload of [
      { ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_A', tool_input: { subagent_type: 'พายุ Dev Lead', description: 'fix the bug', prompt: 'Edit src/a.ts; call 0812345678 when done' } },
      { ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'toolu_B', tool_input: { subagent_type: 'ใต้ฝุ่น QA Lead', description: 'review it', prompt: 'Review src/a.ts' } },
      { ...base, hook_event_name: 'SubagentStart', agent_id: 'sub-qa-1', agent_type: 'ใต้ฝุ่น QA Lead' },
      { ...base, hook_event_name: 'SubagentStart', agent_id: 'sub-dev-1', agent_type: 'พายุ Dev Lead' },
      { ...base, hook_event_name: 'PreToolUse', agent_id: 'sub-dev-1', agent_type: 'พายุ Dev Lead', tool_name: 'Edit', tool_use_id: 't9', tool_input: { file_path: path.join(root, 'src/a.ts') } },
      { ...base, hook_event_name: 'PostToolUse', agent_id: 'sub-dev-1', agent_type: 'พายุ Dev Lead', tool_name: 'Edit', tool_use_id: 't9', tool_input: { file_path: path.join(root, 'src/a.ts') } },
      { ...base, hook_event_name: 'SubagentStop', agent_id: 'sub-dev-1', agent_type: 'พายุ Dev Lead', last_assistant_message: 'Fixed src/a.ts, tests pass' },
    ]) assert.equal(hook(root, payload, env).status, 0);
    const evs = readJsonl(path.join(root, '.office/events.jsonl'));
    const spawnDev = evs.find((e) => e.kind === 'subagent_spawn' && e.agentId === 'sub-dev-1');
    const spawnQa = evs.find((e) => e.kind === 'subagent_spawn' && e.agentId === 'sub-qa-1');
    assert.equal(spawnDev.role, 'phayu');
    assert.equal(spawnQa.role, 'taifoon');
    assert.match(spawnDev.detail.brief, /^fix the bug — Edit src\/a\.ts/, 'each subagent claims the brief of its own type (parallel calls)');
    assert.match(spawnQa.detail.brief, /^review it/);
    assert.doesNotMatch(JSON.stringify(evs), /0812345678/, 'briefs are redacted');
    assert.equal(spawnDev.detail.parentAgentId, 'angpao-claude-sess01abcd');
    assert.equal(spawnDev.detail.via, 'subagent');
    for (const e of evs) assert.equal(e.officeSessionId, SID, `${e.kind} carries the office session`);
    assert.equal(fs.readdirSync(path.join(root, '.office/cache/agent-briefs')).length, 0, 'briefs are consumed');
    const { agents } = reduce(evs, { now: Date.parse(evs.at(-1).ts) + 1000 });
    const dev = agents.find((a) => a.agentId === 'sub-dev-1');
    assert.equal(dev.sessionId, SID);
    assert.equal(dev.parentAgentId, 'angpao-claude-sess01abcd');
    assert.equal(dev.via, 'subagent');
    assert.equal(dev.status, 'done');
    assert.match(dev.task, /fix the bug/);
    assert.equal(dev.report, 'Fixed src/a.ts, tests pass');
    assert.deepEqual(dev.files.map((f) => [f.path, f.op]), [['src/a.ts', 'write']]);
    assert.equal(dev.feed.find((f) => f.kind === 'tool').ok, true);
  } finally {
    rm(root);
  }
});

test('briefs: parked one per call, claimed atomically by type, stale ones dropped', () => {
  const root = tmpWorkspace();
  const dir = path.join(root, '.office/cache/agent-briefs');
  try {
    parkBrief(dir, { sessionId: 's1', toolUseId: 'a', subagentType: 'dev-lead', description: 'one', prompt: 'p1' });
    parkBrief(dir, { sessionId: 's1', toolUseId: 'b', subagentType: 'dev-lead', description: 'two', prompt: 'p2' });
    parkBrief(dir, { sessionId: 's2', toolUseId: 'c', subagentType: 'dev-lead', description: 'other session', prompt: 'p3' });
    assert.equal(claimBrief(dir, { sessionId: 's1', agentType: 'dev-lead' }).description, 'one');
    assert.equal(claimBrief(dir, { sessionId: 's1', agentType: 'qa-lead' }).description, 'two', 'falls back to the oldest of the session');
    assert.equal(claimBrief(dir, { sessionId: 's1', agentType: 'dev-lead' }), null);
    fs.writeFileSync(path.join(dir, `s3.${Date.now() - 2 * 3600 * 1000}.x.json`), '{"type":"dev-lead"}');
    assert.equal(claimBrief(dir, { sessionId: 's3', agentType: 'dev-lead' }), null, 'stale brief ignored');
    assert.equal(claimBrief(path.join(root, 'nope'), { sessionId: 's1' }), null);
  } finally {
    rm(root);
  }
});

test('path 2 — spawn wrapper: --session → OFFICE_SESSION_ID for the child; a nested spawn inherits it; registry + events carry it', () => {
  const root = tmpWorkspace();
  try {
    // child = node script that prints its env and runs a nested spawn.mjs (no --session) printing the grandchild env
    const inner = "console.log(JSON.stringify({s:process.env.OFFICE_SESSION_ID||null,p:process.env.OFFICE_PARENT_AGENT_ID||null}))";
    const outer = `const {spawnSync}=require('child_process');console.log(JSON.stringify({s:process.env.OFFICE_SESSION_ID}));const r=spawnSync(process.execPath,[${JSON.stringify(SPAWN)},'--tee','--role','taifoon','--engine','claude','--agent-id','nested-1','--task','nested','--',process.execPath,'-e',${JSON.stringify(inner)}],{encoding:'utf8'});process.stdout.write(r.stdout)`;
    const r = spawnSync(process.execPath, [SPAWN, '--tee', '--role', 'phayu', '--engine', 'claude', '--agent-id', 'outer-1', '--session', SID, '--task', 'outer', '--', process.execPath, '-e', outer], { env: cleanEnv(root), encoding: 'utf8', timeout: 15000 });
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines[0].s, SID);
    assert.deepEqual(lines[1], { s: SID, p: 'outer-1' }, 'nested delegation inherits the session, parent = outer');
    const reg = JSON.parse(fs.readFileSync(path.join(root, '.office/agents.json'), 'utf8'));
    assert.equal(reg['outer-1'].sessionId, SID);
    assert.equal(reg['nested-1'].sessionId, SID);
    assert.equal(reg['nested-1'].parentAgentId, 'outer-1');
    const evs = readJsonl(path.join(root, '.office/events.jsonl'));
    assert.ok(evs.filter((e) => e.agentId === 'nested-1').every((e) => e.officeSessionId === SID));
    // a bogus --session is ignored (never trusted into env / events)
    const bad = spawnSync(process.execPath, [SPAWN, '--tee', '--role', 'phayu', '--engine', 'claude', '--agent-id', 'bad-1', '--session', '../../etc', '--', process.execPath, '-e', inner], { env: cleanEnv(root), encoding: 'utf8' });
    assert.equal(JSON.parse(bad.stdout.trim()).s, null);
  } finally {
    rm(root);
  }
});

test('path 3 — bridge: packet requestedBy carries session + caller; ledger view and events expose them; registry knows the bridge pid', () => {
  const root = tmpWorkspace();
  try {
    const packet = buildPacket(root, { toRole: 'phayu', task: 'tiny task', from: { role: 'angpao', engine: 'claude', via: 'aw ask', sessionId: SID, agentId: 'angpao-claude-sess01abcd' } });
    assert.deepEqual(packet.requestedBy, { role: 'angpao', engine: 'claude', via: 'aw ask', sessionId: SID, agentId: 'angpao-claude-sess01abcd' });
    const junk = buildPacket(root, { toRole: 'phayu', task: 't', from: { sessionId: 'x; rm -rf', agentId: '../../x' } });
    assert.equal(junk.requestedBy.sessionId, undefined);
    assert.equal(junk.requestedBy.agentId, undefined);
    const pfile = path.join(root, 'context', 'agent-bridge-packets', 'p.json');
    fs.mkdirSync(path.dirname(pfile), { recursive: true });
    fs.writeFileSync(pfile, JSON.stringify(packet));
    const at = Math.floor(Date.now() / 1000);
    fs.writeFileSync(path.join(root, 'context', 'agent-bridge-ledger.jsonl'), `${JSON.stringify({ event: 'started', taskId: packet.taskId, runId: 'run000000001', role: 'dev-lead', provider: 'codex', profile: 'economy', packet: pfile, pid: process.pid, sessionId: SID, at })}\n`);
    const view = bridgeView(root);
    const r = view.requests[0];
    assert.equal(r.sessionId, SID);
    assert.equal(r.fromAgentId, 'angpao-claude-sess01abcd');
    assert.equal(r.toRole, 'phayu');
    assert.equal(r.status, 'running');
    const evs = ledgerEvents(root, view);
    const sp = evs.find((e) => e.kind === 'subagent_spawn');
    assert.equal(sp.officeSessionId, SID);
    assert.equal(sp.detail.parentAgentId, 'angpao-claude-sess01abcd');
    assert.equal(ledgerRegistry(view)['bridge-run000000001'].bridgePid, process.pid);
    const { agents } = reduce(evs.map((e) => makeEvent(e)).map((e, i) => ({ ...e, ...evs[i] })), { now: Date.now(), registry: ledgerRegistry(view) });
    const w = agents.find((a) => a.agentId === 'bridge-run000000001');
    assert.equal(w.sessionId, SID);
    assert.equal(w.via, 'bridge');
    assert.equal(w.parentAgentId, 'angpao-claude-sess01abcd');
  } finally {
    rm(root);
  }
});

test('bridge worker env: caller identity replaced by bridge-<runId>, session kept, parent recorded (python)', { skip: findPython() ? false : 'python 3.9+ not found' }, () => {
  const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(TEMPLATE_DIR, 'scripts'))})
import agent_bridge as b
env = b.office_worker_env({"PATH": "/bin", "OFFICE_ROLE": "angpao", "OFFICE_AGENT_ID": "angpao-claude-x", "OFFICE_SESSION_ID": "${SID}", "OFFICE_DEPTH": "0"}, {"role": "dev-lead", "requestedBy": {"sessionId": "${SID}"}}, "run1")
plain = b.office_worker_env({"PATH": "/bin"}, {"role": "qa-lead"}, "run2")
print(json.dumps([env, plain]))`;
  const r = spawnSync(findPython(), ['-c', code], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const [env, plain] = JSON.parse(r.stdout);
  // 1.11.0: a bridge worker is a leaf → the workflow re-anchor hook is off for it
  assert.deepEqual(env, { PATH: '/bin', OFFICE_AGENT_ID: 'bridge-run1', OFFICE_BRIDGE_ROLE: 'dev-lead', AW_WORKFLOW_HOOK: 'off', OFFICE_PARENT_AGENT_ID: 'angpao-claude-x', OFFICE_SESSION_ID: SID });
  assert.deepEqual(plain, { PATH: '/bin', OFFICE_AGENT_ID: 'bridge-run2', OFFICE_BRIDGE_ROLE: 'qa-lead', AW_WORKFLOW_HOOK: 'off' });
});

test('bridge worker hooks: tool events land on bridge-<runId> with the packet role, not on the caller', () => {
  const root = tmpWorkspace();
  try {
    const env = { OFFICE_AGENT_ID: 'bridge-run1', OFFICE_BRIDGE_ROLE: 'qa-lead', OFFICE_PARENT_AGENT_ID: 'angpao-claude-x', OFFICE_SESSION_ID: SID };
    hook(root, { session_id: 'w1', hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: path.join(root, 'a.md') } }, env);
    const [e] = readJsonl(path.join(root, '.office/events.jsonl'));
    assert.deepEqual([e.agentId, e.role, e.officeSessionId], ['bridge-run1', 'taifoon', SID]);
  } finally {
    rm(root);
  }
});

test('reducer: nested delegation inherits the session through parents; console chats mark via/session; open sessions are never forgotten', () => {
  const t = (s) => new Date(Date.parse('2026-12-01T10:00:00Z') + s * 1000).toISOString();
  const evs = [
    ev('subagent_spawn', { ts: t(0), agentId: 'angpao-claude-sess01abcd', role: 'angpao', detail: { via: 'spawn' } }),
    ev('subagent_spawn', { ts: t(1), agentId: 'kid', role: 'phayu', detail: { parentAgentId: 'angpao-claude-sess01abcd', via: 'spawn' } }),
    ev('subagent_spawn', { ts: t(2), agentId: 'grandkid', role: 'taifoon', detail: { parentAgentId: 'kid', via: 'subagent' } }),
    ev('subagent_done', { ts: t(3), agentId: 'grandkid', role: 'taifoon', summary: 'ok', detail: { via: 'subagent' } }),
    ev('subagent_spawn', { ts: t(4), agentId: 'other', role: 'bonus', officeSessionId: 'chat_other1234' }),
  ];
  const chats = { 'angpao-claude-sess01abcd': { chatId: SID, sessionId: SID, kind: 'session' } };
  const now = Date.parse(t(5));
  const { agents } = reduce(evs, { now, chats });
  const by = Object.fromEntries(agents.map((a) => [a.agentId, a]));
  assert.equal(by['angpao-claude-sess01abcd'].via, 'session');
  assert.equal(by.kid.sessionId, SID);
  assert.equal(by.grandkid.sessionId, SID, 'grandchild inherits through kid');
  assert.equal(by.other.sessionId, 'chat_other1234');
  // scoping filter (what the UI does): this session's team only
  assert.deepEqual(agents.filter((a) => a.sessionId === SID).map((a) => a.agentId).sort(), ['angpao-claude-sess01abcd', 'grandkid', 'kid']);
  const later = now + 5 * 3600 * 1000;
  assert.equal(reduce(evs, { now: later, chats }).agents.length, 0, 'forgotten after 1h');
  assert.equal(reduce(evs, { now: later, chats, keepSessions: new Set([SID]) }).agents.length, 3, 'a paused session keeps its team');
});

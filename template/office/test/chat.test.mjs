import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseStreamLine, resolveCwd, workspaceInfo, createChatManager, ChatError } from '../lib/chat.mjs';
import { chatCommand, permissionsFor } from '../lib/engines.mjs';
import { tmpWorkspace, fakeBin, withPath, rm, waitFor, POSIX_ONLY } from './helpers.mjs';

const OK_LOGIN = () => ({ ok: true, message: 'test' });

test('permissions follow accessMode: write roles workspace-write, QA and plan read-only, never full access', () => {
  for (const role of ['angpao', 'phayu', 'timsum', 'bonus']) assert.equal(permissionsFor(role).codexSandbox, 'workspace-write');
  assert.equal(permissionsFor('taifoon').codexSandbox, 'read-only');
  assert.equal(permissionsFor('taifoon').claudeTools, 'Read,Glob,Grep');
  assert.equal(permissionsFor('phayu', 'plan').claudeTools, 'Read,Glob,Grep');
  assert.equal(permissionsFor('phayu', 'plan').claudePermissionMode, 'plan');
  assert.match(permissionsFor('bonus').claudeTools, /WebSearch/);
  assert.doesNotMatch(permissionsFor('phayu').claudeTools, /Bash/);
});

test('chatCommand: verified flag shapes for new and resumed turns', () => {
  const root = tmpWorkspace();
  try {
    const cNew = chatCommand({ engine: 'claude', role: 'phayu', root, newSessionId: 'u-1' });
    assert.deepEqual(cNew.slice(0, 5), ['claude', '-p', '--output-format', 'stream-json', '--verbose']);
    assert.ok(cNew.includes('--session-id') && cNew.includes('dontAsk'));
    const cRes = chatCommand({ engine: 'claude', role: 'phayu', root, sessionKey: 's-1' });
    assert.deepEqual(cRes.slice(-2), ['--resume', 's-1']);
    const xNew = chatCommand({ engine: 'codex', role: 'phayu', root, cwd: root });
    assert.deepEqual(xNew.slice(0, 4), ['codex', '-a', 'never', 'exec']);
    assert.ok(xNew.includes('--json'));
    assert.ok(!xNew.includes('--sandbox'), 'round 12: write turns use the permissions profile (--sandbox would override it)');
    assert.ok(xNew.includes('sandbox_mode="workspace-write"') && xNew.includes('default_permissions="office"'));
    const xProfile = xNew.find((a) => a.startsWith('permissions.office.filesystem='));
    assert.ok(xProfile.includes(`${JSON.stringify(path.join(root, 'office'))}="read"`) && xProfile.includes(`${JSON.stringify(root)}="write"`), xProfile);
    assert.equal(xNew.at(-1), '-');
    const xRes = chatCommand({ engine: 'codex', role: 'taifoon', root, sessionKey: 'th-1' });
    // v1.7.0: `exec resume` has no -s / -C of its own; read-only goes BETWEEN exec and resume (explicit on every resume —
    // a resume without a selection reuses the thread's stored permissions, e.g. a previous full turn)
    assert.ok(!xRes.includes('-C'), 'exec resume has no -C on 0.172.0');
    assert.deepEqual(xRes.slice(0, 7), ['codex', '-a', 'never', 'exec', '--sandbox', 'read-only', 'resume']);
    assert.deepEqual(xRes.slice(-2), ['th-1', '-']);
    for (const argv of [cNew, cRes, xNew, xRes]) assert.ok(!argv.join(' ').includes('danger-full-access') && !argv.includes('bypassPermissions'));
  } finally {
    rm(root);
  }
});

test('parseStreamLine: claude stream-json and codex --json', () => {
  const root = '/w';
  assert.deepEqual(parseStreamLine('claude', JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1' }), root), [{ type: 'session', sessionKey: 's1' }]);
  const a = parseStreamLine('claude', JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }, { type: 'tool_use', name: 'Edit', input: { file_path: '/w/src/a.ts', old_string: 'SECRET' } }] } }), root);
  assert.deepEqual(a, [{ type: 'delta', text: 'hi' }, { type: 'tool', tool: 'Edit', summary: 'Edit src/a.ts' }]);
  assert.equal(parseStreamLine('claude', JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }), root)[0].ok, true);
  assert.deepEqual(parseStreamLine('codex', JSON.stringify({ type: 'thread.started', thread_id: 't1' }), root), [{ type: 'session', sessionKey: 't1' }]);
  assert.deepEqual(parseStreamLine('codex', JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'yo' } }), root), [{ type: 'delta', text: 'yo' }]);
  assert.equal(parseStreamLine('codex', JSON.stringify({ type: 'item.started', item: { type: 'command_execution', command: 'cat secret' } }), root)[0].summary, 'shell: cat', 'program name only — never the arguments');
  assert.deepEqual(parseStreamLine('codex', 'not json', root), []);
});

test('resolveCwd: workspace folders allowed; traversal, outside paths and symlink escapes refused', () => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-ws-')));
  const root = path.join(parent, 'agents-workflow');
  const repo = path.join(parent, 'my-repo');
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.writeFileSync(path.join(parent, 'demo.code-workspace'), JSON.stringify({ folders: [{ name: 'wf', path: './agents-workflow' }, { name: 'repo', path: './my-repo' }] }));
  fs.symlinkSync(os.tmpdir(), path.join(root, 'escape'));
  try {
    assert.equal(workspaceInfo(root).name, 'demo');
    assert.equal(workspaceInfo(root).folders.length, 2);
    assert.equal(resolveCwd(root, null), root);
    assert.equal(resolveCwd(root, path.join(repo, 'src')), path.join(repo, 'src'));
    assert.equal(resolveCwd(root, '../my-repo'), repo);
    for (const bad of ['/', os.homedir(), '../../', path.join(root, 'escape')]) {
      assert.throws(() => resolveCwd(root, bad), (e) => e instanceof ChatError && e.status === 403, bad);
    }
    assert.throws(() => resolveCwd(root, 'nope'), /does not exist/);
  } finally {
    rm(parent);
  }
});

test('chat manager: runs a turn through spawn.mjs, streams events, persists redacted title, caps concurrency', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  const bin = fakeBin({
    claude: `const sid = process.argv[process.argv.indexOf('--session-id') + 1] || 'resumed';
      const out = [{type:'system',subtype:'init',session_id:sid},{type:'assistant',message:{content:[{type:'text',text:'echo:'+input.slice(-12)},{type:'tool_use',name:'Read',input:{file_path:'${root}/x.md'}}]}},{type:'result',subtype:'success',is_error:false,result:'ok',session_id:sid}];
      out.forEach(o => console.log(JSON.stringify(o)));
      if (input.includes('SLOW')) setTimeout(()=>{}, 3000);`,
  });
  const restore = withPath(bin);
  const mgr = createChatManager({ root, config: { maxConcurrentChats: 1 }, loginCheck: OK_LOGIN });
  try {
    const r = await mgr.start({ role: 'phayu', engine: 'claude', message: 'mail me at test@example.com please' });
    const items = [];
    mgr.subscribe(r.chatId, (i) => items.push(i));
    await waitFor(() => items.find((i) => i.event === 'done'));
    assert.deepEqual(items.map((i) => i.event), ['start', 'delta', 'tool', 'done']);
    assert.equal(items[0].data.permissions.claudeTools, 'Read,Glob,Grep,Edit,Write');
    assert.equal(items[2].data.summary, 'Read x.md');
    assert.equal(items[3].data.ok, true);
    const saved = JSON.parse(fs.readFileSync(path.join(root, '.office', 'chats.json'), 'utf8'))[r.chatId];
    assert.equal(saved.title, 'mail me at [email] please');
    assert.equal(saved.sessionKey, r.sessionKey);
    assert.ok(fs.existsSync(path.join(root, '.office', 'logs', `${r.agentId}.log`)), 'raw output only in the local log');
    const events = fs.readFileSync(path.join(root, '.office', 'events.jsonl'), 'utf8');
    assert.ok(!events.includes('test@example.com'));

    // follow-up resumes the same engine session; persona is not re-sent
    const r2 = await mgr.start({ role: 'phayu', engine: 'claude', message: 'second turn', chatId: r.chatId });
    assert.equal(r2.chatId, r.chatId);
    await waitFor(() => mgr.get(r.chatId).status === 'done');
    await assert.rejects(() => mgr.start({ role: 'taifoon', engine: 'claude', message: 'x', chatId: r.chatId }), /keeps its role/);

    // concurrency cap
    const slow = await mgr.start({ role: 'timsum', engine: 'claude', message: 'SLOW' });
    await assert.rejects(() => mgr.start({ role: 'bonus', engine: 'claude', message: 'x' }), (e) => e.status === 429);
    assert.equal(mgr.stop(slow.chatId), true);
    await waitFor(() => mgr.get(slow.chatId).status === 'stopped');
    assert.equal(mgr.list().length, 2);
  } finally {
    mgr.stopAll();
    restore();
    rm(root);
    rm(bin);
  }
});

test('chat manager: refuses unknown role/engine, empty message, and a failed login', async () => {
  const root = tmpWorkspace();
  try {
    const mgr = createChatManager({ root, config: { maxConcurrentChats: 3 }, loginCheck: () => ({ ok: false, message: 'not logged in with a subscription' }) });
    await assert.rejects(() => mgr.start({ role: 'cat', engine: 'claude', message: 'x' }), /role/);
    await assert.rejects(() => mgr.start({ role: 'phayu', engine: 'gpt', message: 'x' }), /engine/);
    await assert.rejects(() => mgr.start({ role: 'phayu', engine: 'claude', message: '  ' }), /message/);
    await assert.rejects(() => mgr.start({ role: 'phayu', engine: 'claude', message: 'x', cwd: '/' }), (e) => e.status === 403);
    await assert.rejects(() => mgr.start({ role: 'phayu', engine: 'claude', message: 'x' }), /subscription/);
    assert.equal(mgr.list().length, 0);
  } finally {
    rm(root);
  }
});

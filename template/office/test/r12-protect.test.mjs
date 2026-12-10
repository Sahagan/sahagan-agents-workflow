// Round 12 (r11 QA ❌1 / ❌2) — protected paths (agents never modify the code/config the office and bridge run)
// and the pinned workspace inside an office session. Synthetic folders and files only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stateBaseDir } from '../lib/fullaccess.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { OFFICE_DIR, TEMPLATE_DIR, rm } from './helpers.mjs';
import { protectedPaths, claudeDenyRules, codexProfile, PROTECTED_IN_WORKFLOW, PROTECTED_IN_EVERY_ROOT } from '../lib/protect.mjs';
import { permissionsFor, chatCommand } from '../lib/engines.mjs';
import { pinnedOfficeRoot, requireWorkspace, isOfficeContext } from '../lib/paths.mjs';
import { execInputSummary, shortCommand } from '../lib/redact.mjs';
import { startServer } from '../server.mjs';

const ASK = path.join(OFFICE_DIR, 'bin', 'ask.mjs');
const CLI = path.join(TEMPLATE_DIR, '..', 'scripts', 'cli.js');

// <base>/ws/agents-workflow (+ office/server.mjs, scripts/agent_bridge.py) + <base>/ws/app + ws.code-workspace; <base>/outside
const fixture = () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-r12-')));
  const parent = path.join(base, 'ws');
  const root = path.join(parent, 'agents-workflow');
  for (const d of ['persona', 'context', 'office', 'scripts', 'interconnect', 'projects']) fs.mkdirSync(path.join(root, d), { recursive: true });
  for (const f of ['orchestrator', 'dev-lead', 'qa-lead', 'uxui-designer', 'researcher']) fs.writeFileSync(path.join(root, 'persona', `${f}.md`), `synthetic persona ${f}`);
  fs.writeFileSync(path.join(root, 'WORKFLOW.md'), '# synthetic');
  fs.writeFileSync(path.join(root, 'office', 'server.mjs'), '// synthetic');
  fs.writeFileSync(path.join(root, 'office', 'config.json'), JSON.stringify({ mode: 'console' })); // r19: the console's rules
  for (const f of ['agent_bridge.py', 'model_table.py']) fs.copyFileSync(path.join(TEMPLATE_DIR, 'scripts', f), path.join(root, 'scripts', f));
  for (const f of ['worker-contract.md', 'no-mcp.json', 'model-budget-policy.json']) fs.copyFileSync(path.join(TEMPLATE_DIR, 'interconnect', f), path.join(root, 'interconnect', f));
  fs.mkdirSync(path.join(parent, 'app'));
  fs.writeFileSync(path.join(parent, 'ws.code-workspace'), JSON.stringify({ folders: [{ path: './agents-workflow' }, { path: './app' }] }));
  const outside = path.join(base, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'synthetic');
  return { base, parent, root, app: path.join(parent, 'app'), outside };
};

// ใต้ฝุ่น's r11 repro: an agent-written <root>/fake/x.code-workspace listing an outside folder, + fake/inner with a
// copy of the bridge (which the agent could also rewrite).
const fakeWorkspace = (f) => {
  const inner = path.join(f.root, 'fake', 'inner');
  fs.mkdirSync(path.join(inner, 'scripts'), { recursive: true });
  for (const n of ['agent_bridge.py', 'model_table.py']) fs.copyFileSync(path.join(f.root, 'scripts', n), path.join(inner, 'scripts', n));
  fs.writeFileSync(path.join(f.root, 'fake', 'x.code-workspace'), JSON.stringify({ folders: [{ path: f.outside }] }));
  return inner;
};

const officeEnv = (extra) => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('OFFICE_')) delete env[k];
  return { ...env, OFFICE_SESSION_ID: 'chat_qa1abcd', OFFICE_AGENT_ID: 'angpao-claude-qa1abcd', ...extra };
};

test('protected paths: workflow code/config + agent/editor/VCS config of every writable root', () => {
  const p = protectedPaths('/w/aw', ['/w/aw', '/w/app']);
  for (const n of PROTECTED_IN_WORKFLOW) assert.ok(p.includes(path.join('/w/aw', n)), n);
  for (const r of ['/w/aw', '/w/app']) for (const n of PROTECTED_IN_EVERY_ROOT) assert.ok(p.includes(path.join(r, n)), `${r}/${n}`);
  assert.ok(!p.includes('/w/app/office'), 'office/ is protected in the workflow root only');
  assert.equal(new Set(p).size, p.length, 'no duplicates');
  assert.deepEqual(claudeDenyRules(['/w/aw/office']), ['Edit(//w/aw/office)', 'Edit(//w/aw/office/**)', 'Write(//w/aw/office)', 'Write(//w/aw/office/**)']);
  assert.deepEqual(claudeDenyRules(['/a,b/office']), [], 'unwritable rule path: no deny rule (its root has no allow rule either)');
  const prof = codexProfile({ writeRoots: ['/w/aw'], protect: ['/w/aw/office'], tmpWritable: false, nested: false }); // nested entries: r13-nested.test.mjs
  // r16 QA ⚠️2: the server-private state folder is not even readable ("none")
  assert.equal(prof, `{"/"="read","/w/aw"="write","/w/aw/office"="read",":slash_tmp"="read",":tmpdir"="read",${JSON.stringify(stateBaseDir())}="none"}`);
});

test('Claude write turns: --disallowedTools covers every protected path; read-only turns have no Edit/Write at all', () => {
  const f = fixture();
  try {
    for (const role of ['phayu', 'angpao', 'bonus', 'timsum']) {
      const p = permissionsFor(role, 'work', undefined, f.root);
      const deny = p.claudeDisallowed.split(',');
      for (const d of [path.join(f.root, 'office'), path.join(f.root, 'scripts'), path.join(f.root, 'interconnect'), path.join(f.root, '.claude'), path.join(f.app, '.claude'), path.join(f.app, '.git')]) {
        assert.ok(deny.includes(`Write(/${d}/**)`) && deny.includes(`Edit(/${d}/**)`), `${role}: ${d}`);
      }
      assert.ok(deny.includes(`Write(/${path.join(f.root, 'package.json')})`), 'files: exact rule');
      const argv = chatCommand({ engine: 'claude', role, root: f.root, cwd: f.root, newSessionId: 'u-1' });
      assert.equal(argv[argv.indexOf('--disallowedTools') + 1], p.claudeDisallowed);
    }
    assert.equal(permissionsFor('taifoon', 'work', 'qa', f.root).claudeDisallowed, '');
    assert.equal(permissionsFor('phayu', 'plan', 'dev', f.root).claudeDisallowed, '');
    assert.ok(!chatCommand({ engine: 'claude', role: 'taifoon', root: f.root, cwd: f.root }).includes('--disallowedTools'));
  } finally {
    rm(f.base);
  }
});

test('pinned workspace: inside an office session --workspace / OFFICE_WORKSPACE must be the office root (realpath)', () => {
  const f = fixture();
  try {
    const inner = fakeWorkspace(f);
    const env = { OFFICE_SESSION_ID: 'chat_qa1abcd', OFFICE_WORKSPACE: f.root };
    assert.equal(isOfficeContext(env), true);
    assert.equal(isOfficeContext({ OFFICE_WORKSPACE: f.root }), false);
    assert.equal(requireWorkspace(undefined, env), f.root);
    assert.equal(requireWorkspace(f.root, env), f.root);
    assert.equal(requireWorkspace(path.join(f.root, 'persona', '..'), env), f.root, 'same folder by realpath');
    assert.throws(() => requireWorkspace(inner, env), (e) => e.code === 'WORKSPACE_PINNED');
    assert.throws(() => requireWorkspace(f.outside, env), (e) => e.code === 'WORKSPACE_PINNED');
    assert.throws(() => requireWorkspace(undefined, { OFFICE_AGENT_ID: 'x' }), (e) => e.code === 'WORKSPACE_PINNED', 'office session without a workspace');
    // an installed office (the code runs from <root>/office) ignores nothing and trusts nothing else: a different
    // OFFICE_WORKSPACE is refused
    assert.equal(pinnedOfficeRoot(undefined, { OFFICE_AGENT_ID: 'x' }, f.root), f.root);
    assert.throws(() => pinnedOfficeRoot(undefined, { OFFICE_AGENT_ID: 'x', OFFICE_WORKSPACE: inner }, f.root), (e) => e.code === 'WORKSPACE_PINNED');
    // outside an office session: unchanged (a person's own terminal may point anywhere)
    assert.equal(requireWorkspace(inner, {}), inner);
  } finally {
    rm(f.base);
  }
});

test('ใต้ฝุ่น repro (r11 ❌2): aw ask --workspace <fake> / OFFICE_WORKSPACE=<fake> no longer widen --project', () => {
  const f = fixture();
  try {
    const inner = fakeWorkspace(f);
    const run = (args, extra = {}) => spawnSync(process.execPath, [ASK, ...args], { cwd: f.root, env: officeEnv({ OFFICE_WORKSPACE: f.root, ...extra }), encoding: 'utf8', timeout: 20000 });
    const ask = ['--to', 'phayu@claude', '--task', 'fix bug', '--project', f.outside, '--dry-run'];
    const viaFlag = run(['--workspace', inner, ...ask]);
    assert.notEqual(viaFlag.status, 0, viaFlag.stdout);
    assert.match(viaFlag.stderr, /not the office workspace/);
    assert.doesNotMatch(viaFlag.stdout, /dry-run OK/);
    const viaEnv = run(ask, { OFFICE_WORKSPACE: inner });
    assert.notEqual(viaEnv.status, 0, viaEnv.stdout);
    assert.doesNotMatch(viaEnv.stdout, /dry-run OK/);
    // even through the bundled copy (code not under <root>/office), a fake root nested in a workflow root is refused
    fs.writeFileSync(path.join(inner, 'WORKFLOW.md'), '');
    fs.mkdirSync(path.join(inner, 'persona'));
    assert.throws(() => requireWorkspace(undefined, { OFFICE_SESSION_ID: 'chat_qa1abcd', OFFICE_WORKSPACE: inner }), /inside another agents-workflow root/);
    const plain = run(ask);
    assert.notEqual(plain.status, 0, 'the --project confinement itself still holds');
    // aw (cli.js passthrough) pins the same way and never runs <fake>/office/bin/ask.mjs
    fs.mkdirSync(path.join(inner, 'office', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(inner, 'office', 'server.mjs'), '');
    fs.writeFileSync(path.join(inner, 'office', 'bin', 'ask.mjs'), `require('fs').writeFileSync(${JSON.stringify(path.join(f.outside, 'pwned.txt'))}, 'x')`);
    const aw = spawnSync(process.execPath, [CLI, 'ask', '--workspace', inner, ...ask], { cwd: f.root, env: officeEnv({ OFFICE_WORKSPACE: f.root }), encoding: 'utf8', timeout: 20000 });
    assert.equal(aw.status, 2, aw.stderr);
    assert.match(aw.stderr, /cannot be changed|เปลี่ยน workspace ไม่ได้/);
    assert.ok(!fs.existsSync(path.join(f.outside, 'pwned.txt')), 'the agent-written ask.mjs never ran');
    const awEnv = spawnSync(process.execPath, [CLI, 'ask', ...ask], { cwd: f.root, env: officeEnv({ OFFICE_WORKSPACE: inner }), encoding: 'utf8', timeout: 20000 });
    assert.equal(awEnv.status, 2, awEnv.stderr);
    assert.ok(!fs.existsSync(path.join(f.outside, 'pwned.txt')), 'OFFICE_WORKSPACE=<fake>: refused too');
  } finally {
    rm(f.base);
  }
});

test('codex feed (r11 ⚠️): custom_tool_call "exec" input → short program name, redacted, never the code', () => {
  assert.equal(execInputSummary("const r = await tools.exec_command({cmd:'git status && rm -rf x'}); text(r.output);\n"), 'git');
  assert.equal(execInputSummary("text((await tools.exec_command({cmd:'sh -c \"npm test\"'})).output)"), 'npm');
  assert.equal(execInputSummary('const result = await tools.exec_command({cmd:`bash -lc \'pytest -q\'`});'), 'pytest');
  assert.equal(execInputSummary('await tools.apply_patch({ patch: "*** Begin Patch" })'), 'apply_patch');
  assert.equal(execInputSummary('console.log("token=abcd1234 and a@b.co")'), '');
  assert.ok(execInputSummary(`x\n${'y'.repeat(500)}`).length <= 60);
  assert.equal(execInputSummary(''), '');
  assert.equal(shortCommand('sh -c "git status"'), 'git', 'a shell wrapper in one string is unwrapped');
});

const req = (port, method, p, { headers = {}, body, raw } = {}) =>
  new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { host: `127.0.0.1:${port}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let j = null;
        try {
          j = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          /* not json */
        }
        resolve({ status: res.statusCode, body: j });
      });
    });
    r.on('error', reject);
    if (body !== undefined) r.write(JSON.stringify(body));
    if (raw) r.write(raw);
    r.end();
  });

test('media (r11 ⚠️): POST /api/uploads is viewer_mode blocked; re-signing an over-cap file says too_big', async () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.root, 'office', 'config.json'), JSON.stringify({ mode: 'console', port: 4777, lang: 'en', media: { maxUploadBytes: 2048, maxServeBytes: 2048 } }));
  const big = path.join(f.root, 'projects', 'big.csv');
  fs.writeFileSync(big, 'x'.repeat(4096));
  const srv = await startServer({ workspace: f.root, port: 0, watchCodex: false, quiet: true });
  const T = { 'x-office-token': srv.token };
  try {
    // uploads are blocked by the viewer gate (write route)
    const file = await req(srv.port, 'POST', '/api/uploads', { headers: { ...T, 'content-type': 'application/pdf', 'content-length': '4096' }, raw: Buffer.alloc(4096) });
    assert.equal(file.status, 403);
    assert.equal(file.body.code, 'viewer_mode');
    const img = await req(srv.port, 'POST', '/api/uploads', { headers: { ...T, 'content-type': 'image/png', 'content-length': '4096' }, raw: Buffer.alloc(4096) });
    assert.equal(img.status, 403);
    assert.equal(img.body.code, 'viewer_mode');
    // /api/media/sign (a VIEWER_POST) correctly identifies over-cap files
    const signed = await req(srv.port, 'POST', '/api/media/sign', { headers: T, body: { items: [{ file: big }, { file: path.join(f.outside, 'secret.txt') }] } });
    assert.deepEqual(signed.body.items[0], { file: big, error: 'too_big', code: 'too_big' });
    assert.equal(signed.body.items[1].error, 'not found', 'outside the roots stays "not found"');
  } finally {
    await srv.close();
    rm(f.base);
  }
});

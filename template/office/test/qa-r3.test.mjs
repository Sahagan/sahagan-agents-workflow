// Regressions for ใต้ฝุ่น's QA round 3: subscription login on every dispatch (❌1), raw task text never
// reaches git (❌2), dryRun without side effects, 413 before close, workspace guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startServer } from '../server.mjs';
import { buildPacket, writePacket, dispatch, findPython, AskError } from '../lib/bridge.mjs';
import { ensureGitignore, missingGitignore, requireWorkspace, LOCAL_ONLY_PATTERNS } from '../lib/paths.mjs';
import { resolveCommand } from '../lib/engines.mjs';
import { OFFICE_DIR, tmpWorkspace, bridgeWorkspace, fakeBin, withPath, rm, POSIX_ONLY } from './helpers.mjs';

const HAVE_PY = Boolean(findPython());
const ASK = path.join(OFFICE_DIR, 'bin', 'ask.mjs');
const ledgerFile = (root) => path.join(root, 'context', 'agent-bridge-ledger.jsonl');
const packetsDir = (root) => path.join(root, 'context', 'agent-bridge-packets');
const listPackets = (root) => (fs.existsSync(packetsDir(root)) ? fs.readdirSync(packetsDir(root)) : []);
// A fake codex WITHOUT a working `login status` (QA's repro: `login status` just prints "unknown command").
// It writes a marker if it is ever executed as a worker.
const unloggedCodex = (marker) => fakeBin({ codex: `if (process.argv[2] === 'login') { console.error('error: unknown command login'); process.exit(2); } require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran'); process.stdout.write('should never run')` }, { login: false });

const post = (port, p, token, body, raw) =>
  new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method: 'POST', path: p, headers: { host: `127.0.0.1:${port}`, 'x-office-token': token, 'content-type': 'application/json' } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
    });
    r.on('error', reject);
    r.end(raw ?? JSON.stringify(body));
  });

test('❌1 dispatch refuses a CLI that is not logged in with a subscription — the CLI never runs', { skip: (!HAVE_PY && 'python 3.9+ missing') || POSIX_ONLY }, async () => {
  const root = bridgeWorkspace();
  const marker = path.join(root, 'ran.txt');
  const bin = unloggedCodex(marker);
  const restore = withPath(bin);
  try {
    const file = writePacket(root, buildPacket(root, { toRole: 'phayu', task: 'x', own: ['x.txt'], taskId: 'ASK-NOLOGIN-1' }));
    await assert.rejects(dispatch({ root, packetFile: file, provider: 'codex' }), (e) => e instanceof AskError && e.code === 'not_logged_in' && /codex login/.test(e.message));
    await assert.rejects(dispatch({ root, packetFile: file, provider: 'codex', wait: false }), (e) => e.code === 'not_logged_in');
    assert.ok(!fs.existsSync(marker), 'fake codex was never executed');
    assert.ok(!fs.existsSync(ledgerFile(root)), 'nothing reached the ledger');
    // dry runs never execute a CLI, so they need no login
    const dry = await dispatch({ root, packetFile: file, provider: 'codex', dryRun: true });
    assert.equal(dry.report.status, 'dry_run');
  } finally {
    restore();
    rm(root);
    rm(bin);
  }
});

test('❌1 aw ask with an unlogged CLI: exit 2, no packet left, CLI never runs', { skip: (!HAVE_PY && 'python 3.9+ missing') || POSIX_ONLY }, () => {
  const root = bridgeWorkspace();
  const marker = path.join(root, 'ran.txt');
  const bin = unloggedCodex(marker);
  const restore = withPath(bin);
  try {
    const env = { ...process.env, OFFICE_WORKSPACE: root, OFFICE_ENGINE: 'claude' };
    const r = spawnSync(process.execPath, [ASK, '--to', 'phayu@codex', '--task', 'write x', '--own', 'x.txt'], { env, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /not logged in with ChatGPT/);
    assert.ok(!fs.existsSync(marker));
    assert.deepEqual(listPackets(root), [], 'packet removed when nothing was dispatched');
  } finally {
    restore();
    rm(root);
    rm(bin);
  }
});

test('❌1 POST /api/request with an unlogged CLI → 400 not_logged_in, nothing dispatched', { skip: (!HAVE_PY && 'python 3.9+ missing') || POSIX_ONLY }, async () => {
  const root = bridgeWorkspace();
  const marker = path.join(root, 'ran.txt');
  const bin = unloggedCodex(marker);
  const restore = withPath(bin);
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
  try {
    const r = await post(srv.port, '/api/request', srv.token, { toRole: 'phayu', toEngine: 'codex', task: 'write x' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'not_logged_in');
    await new Promise((res) => setTimeout(res, 300));
    assert.ok(!fs.existsSync(marker));
    assert.deepEqual(listPackets(root), []);
    assert.ok(!fs.existsSync(ledgerFile(root)));
  } finally {
    await srv.close();
    restore();
    rm(root);
    rm(bin);
  }
});

test('❌2 bridge runtime paths are gitignored (idempotent; tolerant of leading/trailing slashes)', () => {
  const root = tmpWorkspace();
  try {
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n/.office\n');
    assert.deepEqual(ensureGitignore(root), LOCAL_ONLY_PATTERNS.filter((p) => p !== '.office/'));
    assert.deepEqual(ensureGitignore(root), []);
    const text = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
    assert.deepEqual(missingGitignore(text), []);
    assert.equal(text.match(/agents-workflow runtime data/g).length, 1);
    // git agrees: every runtime path is ignored
    if (spawnSync('git', ['--version']).status === 0) {
      spawnSync('git', ['init', '-q'], { cwd: root });
      for (const f of ['context/agent-bridge-packets/A.json', 'context/agent-bridge-runs/A.stdout.txt', 'context/agent-bridge-ledger.jsonl', 'context/agent-bridge-ledger.jsonl.mutex', 'context/agent-bridge.lock', 'context/agent-bridge.lock.2', '.office/events.jsonl']) {
        fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
        fs.writeFileSync(path.join(root, f), 'x');
      }
      const st = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, encoding: 'utf8' }).stdout;
      assert.equal(st.trim().split('\n').filter((l) => !/\.gitignore|persona\/|projects\/|office\/config\.json/.test(l)).join('\n'), '');
    }
  } finally {
    rm(root);
  }
});

test('❌2 + dryRun: POST /api/request dryRun writes no packet, ledger or event; a real request gitignores first', { skip: (!HAVE_PY && 'python 3.9+ missing') || POSIX_ONLY }, async () => {
  const root = bridgeWorkspace();
  const bin = fakeBin({ codex: 'process.stdout.write("ok")' });
  const restore = withPath(bin);
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
  try {
    const eventsBefore = fs.existsSync(path.join(root, '.office', 'events.jsonl')) ? fs.readFileSync(path.join(root, '.office', 'events.jsonl'), 'utf8') : '';
    const dry = await post(srv.port, '/api/request', srv.token, { toRole: 'phayu', toEngine: 'codex', task: 'review x email a@b.co', dryRun: true });
    assert.equal(dry.status, 200);
    assert.equal(dry.body.dryRun, true);
    assert.equal(dry.body.packet, null);
    const hand = await post(srv.port, '/api/handoff', srv.token, { to: 'codex', role: 'phayu', dryRun: true });
    assert.equal(hand.status, 200);
    assert.deepEqual(listPackets(root), []);
    assert.ok(!fs.existsSync(ledgerFile(root)));
    const eventsAfter = fs.existsSync(path.join(root, '.office', 'events.jsonl')) ? fs.readFileSync(path.join(root, '.office', 'events.jsonl'), 'utf8') : '';
    assert.equal(eventsAfter, eventsBefore, 'no handoff event on dryRun');

    const real = await post(srv.port, '/api/request', srv.token, { toRole: 'phayu', toEngine: 'codex', task: 'write x', own: ['x.txt'] });
    assert.equal(real.status, 200);
    assert.deepEqual(missingGitignore(fs.readFileSync(path.join(root, '.gitignore'), 'utf8')), []);
  } finally {
    await srv.close();
    restore();
    rm(root);
    rm(bin);
  }
});

test('aw ask --dry-run writes nothing into the workspace', { skip: (!HAVE_PY && 'python 3.9+ missing') || POSIX_ONLY }, () => {
  const root = bridgeWorkspace();
  const bin = fakeBin({ codex: 'process.stdout.write("x")' }, { login: false });
  const restore = withPath(bin);
  try {
    const r = spawnSync(process.execPath, [ASK, '--to', 'phayu@codex', '--task', 'x', '--own', 'x.txt', '--dry-run'], { env: { ...process.env, OFFICE_WORKSPACE: root }, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /dry-run OK/);
    assert.ok(!fs.existsSync(packetsDir(root)));
    assert.ok(!fs.existsSync(path.join(root, '.gitignore')));
    assert.ok(!fs.existsSync(path.join(root, '.office')));
  } finally {
    restore();
    rm(root);
    rm(bin);
  }
});

test('body over 64 KB gets a 413 response (not a connection reset)', async () => {
  const root = tmpWorkspace();
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
  try {
    const r = await post(srv.port, '/api/limit', srv.token, null, JSON.stringify({ pad: 'x'.repeat(200 * 1024) }));
    assert.equal(r.status, 413);
    assert.match(r.body.error, /too large/);
  } finally {
    await srv.close();
    rm(root);
  }
});

test('no workspace → refuse instead of writing into the package template', async () => {
  assert.throws(() => requireWorkspace(undefined, {}), (e) => e.code === 'NO_WORKSPACE');
  if (!process.env.OFFICE_WORKSPACE) await assert.rejects(startServer({ port: 0, watchCodex: false, quiet: true }), (e) => e.code === 'NO_WORKSPACE');
  const root = tmpWorkspace();
  try {
    assert.equal(requireWorkspace(root, {}), root);
    assert.equal(requireWorkspace(undefined, { OFFICE_WORKSPACE: root }), root);
  } finally {
    rm(root);
  }
});

test('Windows: claude/codex .cmd shims resolve to a real entrypoint (no shell)', () => {
  const base = 'C:\\npm';
  const files = new Set([path.join(base, 'node_modules', '@openai', 'codex', 'bin', 'codex.js'), path.join(base, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')]);
  const exists = (f) => files.has(f);
  const codex = resolveCommand('codex', { platform: 'win32', where: () => [path.join(base, 'codex'), path.join(base, 'codex.cmd')], exists });
  assert.deepEqual(codex, { file: process.execPath, args: [path.join(base, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')] });
  const claude = resolveCommand('claude', { platform: 'win32', where: () => [path.join(base, 'claude.cmd')], exists });
  assert.equal(claude.file, process.execPath);
  assert.deepEqual(resolveCommand('claude', { platform: 'win32', where: () => ['C:\\bin\\claude.exe'], exists }), { file: 'C:\\bin\\claude.exe', args: [] });
  assert.throws(() => resolveCommand('codex', { platform: 'win32', where: () => ['C:\\x\\codex.cmd'], exists: () => false }), /cannot resolve/);
  assert.deepEqual(resolveCommand('codex', { platform: 'darwin' }), { file: 'codex', args: [] });
});

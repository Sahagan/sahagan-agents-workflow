// Regressions for ใต้ฝุ่น's QA round 3: runtime data never reaches git (❌2), 413 before close, workspace guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startServer } from '../server.mjs';
import { ensureGitignore, missingGitignore, requireWorkspace, LOCAL_ONLY_PATTERNS } from '../lib/paths.mjs';
import { resolveCommand } from '../lib/engines.mjs';
import { tmpWorkspace, rm } from './helpers.mjs';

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

test('❌2 dispatch ledger path is gitignored (idempotent; tolerant of leading/trailing slashes)', () => {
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
      for (const f of ['context/agent-bridge-ledger.jsonl', 'context/agent-bridge-ledger.jsonl.mutex', '.office/events.jsonl']) {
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

test('body over 64 KB gets a 413 response (not a connection reset)', async () => {
  // /api/limit is now viewer_mode blocked; use /api/media/sign (a VIEWER_POST) to test the body-size guard.
  const root = tmpWorkspace();
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
  try {
    const r = await post(srv.port, '/api/media/sign', srv.token, null, JSON.stringify({ items: [], pad: 'x'.repeat(200 * 1024) }));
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

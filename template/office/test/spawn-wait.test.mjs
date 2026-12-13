// 2.0.2 — a foreground Codex parent can read an `aw spawn` child's result: the closing summary line, the `-o` last-message
// file for `codex exec`, and the calling session recorded in the ledger / registry (what the Codex Stop hook matches on).
// Synthetic data only; fake CLIs on PATH, no model calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { OFFICE_DIR, viewerWorkspace, fakeBin, rm, readJsonl, POSIX_ONLY } from './helpers.mjs';

const SPAWN = path.join(OFFICE_DIR, 'bin', 'spawn.mjs');
const THREAD = '01a2bbbb-0000-7000-8000-000000000001';
const run = (root, args, env = {}, bin = null) =>
  spawnSync(process.execPath, [SPAWN, '--workspace', root, '--skip-login-check', ...args], {
    env: { ...process.env, CODEX_SANDBOX: '', OFFICE_WORKSPACE: root, ...(bin ? { PATH: `${bin}${path.delimiter}${process.env.PATH}` } : {}), ...env },
    encoding: 'utf8',
    timeout: 20000,
  });
const SUMMARY = /^office: done (\S+) exit=(\d+) log=(\S+?)(?: last=(\S+))?$/m;
// the fake codex records its argv and writes its "final message" to the -o file, like `codex exec -o`
const FAKE_CODEX = "const a=process.argv.slice(2);require('fs').writeFileSync(process.env.ARGV_OUT,JSON.stringify(a));const i=a.findIndex(x=>x==='-o'||x==='--output-last-message'||/^-o./.test(x));if(i>=0){const f=a[i]==='-o'||a[i]==='--output-last-message'?a[i+1]:a[i].slice(2);require('fs').writeFileSync(f,'final answer\\n');}console.log('child stdout');";

test('spawn prints one summary line when the child ends: id, exit code, log path', () => {
  const root = viewerWorkspace();
  try {
    const r = run(root, ['--role', 'phayu', '--engine', 'claude', '--task', 'wait test', '--', process.execPath, '-e', "console.log('hello')"]);
    assert.equal(r.status, 0, r.stderr);
    const m = SUMMARY.exec(r.stdout);
    assert.ok(m, `summary line in stdout:\n${r.stdout}`);
    assert.equal(m[2], '0');
    assert.equal(m[4], undefined, 'no last= for a non-codex command');
    assert.match(r.stdout, /^office: \S+ pid=\d+ log=/m, 'the start line is unchanged');
    assert.ok(fs.readFileSync(path.resolve(m[3]), 'utf8').includes('hello'));
  } finally {
    rm(root);
  }
});

test('spawn: the summary carries the child exit code and the exit code is propagated', () => {
  const root = viewerWorkspace();
  try {
    const r = run(root, ['--role', 'phayu', '--engine', 'claude', '--task', 'fails', '--', process.execPath, '-e', 'process.exit(7)']);
    assert.equal(r.status, 7);
    assert.equal(SUMMARY.exec(r.stdout)[2], '7');
  } finally {
    rm(root);
  }
});

test('spawn --tee: the child stream stays on stdout, the summary goes to stderr', () => {
  const root = viewerWorkspace();
  try {
    const r = run(root, ['--role', 'phayu', '--engine', 'claude', '--task', 'tee', '--tee', '--', process.execPath, '-e', "console.log('streamed')"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /streamed/);
    assert.doesNotMatch(r.stdout, /office: done/);
    assert.match(r.stderr, /office: done \S+ exit=0 log=/);
  } finally {
    rm(root);
  }
});

test('spawn: a codex exec child gets -o <log dir>/<id>.last.txt and the summary names it', { skip: POSIX_ONLY }, () => {
  const root = viewerWorkspace();
  const bin = fakeBin({ codex: FAKE_CODEX });
  const out = path.join(root, 'argv.json');
  try {
    const r = run(root, ['--role', 'taifoon', '--engine', 'codex', '--task', 'review', '--', 'codex', '-a', 'never', 'exec', '--sandbox', 'read-only', 'go'], { ARGV_OUT: out }, bin);
    assert.equal(r.status, 0, r.stderr);
    const m = SUMMARY.exec(r.stdout);
    assert.ok(m && m[4], `last= in the summary:\n${r.stdout}`);
    assert.equal(fs.readFileSync(path.resolve(m[4]), 'utf8'), 'final answer\n');
    const argv = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(argv[argv.indexOf('exec') + 1], '-o', 'inserted right after exec');
    assert.equal(argv.filter((a) => a === '-o').length, 1);
    assert.equal(path.basename(argv[argv.indexOf('-o') + 1]), `${m[1]}.last.txt`);
    const entry = Object.values(JSON.parse(fs.readFileSync(path.join(root, '.office', 'agents.json'), 'utf8')))[0];
    assert.equal(entry.lastMessage, path.join('.office', 'logs', `${m[1]}.last.txt`));
  } finally {
    rm(root);
    rm(bin);
  }
});

test('spawn: a command that already has -o / --output-last-message, or exec resume/review, is left alone', { skip: POSIX_ONLY }, () => {
  const root = viewerWorkspace();
  const bin = fakeBin({ codex: FAKE_CODEX });
  const out = path.join(root, 'argv.json');
  try {
    const mine = path.join(root, 'mine.txt');
    for (const own of [['-o', mine], [`--output-last-message=${mine}`], [`-o${mine}`]]) {
      const r = run(root, ['--role', 'taifoon', '--engine', 'codex', '--task', 'own -o', '--', 'codex', 'exec', ...own, 'go'], { ARGV_OUT: out }, bin);
      assert.equal(r.status, 0, r.stderr);
      const argv = JSON.parse(fs.readFileSync(out, 'utf8'));
      assert.equal(argv.filter((a) => /^(-o|--output-last-message)/.test(a)).length, 1, JSON.stringify(argv));
      assert.ok(!SUMMARY.exec(r.stdout)[4], 'no last= for a file the caller owns');
    }
    for (const sub of ['resume', 'review']) {
      const r = run(root, ['--role', 'taifoon', '--engine', 'codex', '--task', sub, '--', 'codex', 'exec', sub, 'go'], { ARGV_OUT: out }, bin);
      assert.equal(r.status, 0, r.stderr);
      assert.ok(!JSON.parse(fs.readFileSync(out, 'utf8')).includes('-o'), `${sub} untouched`);
    }
  } finally {
    rm(root);
    rm(bin);
  }
});

test('spawn: the calling Codex thread and the taskId are recorded for the Stop-hook guard', () => {
  const root = viewerWorkspace();
  try {
    const r = run(root, ['--role', 'phayu', '--engine', 'claude', '--task', 'recorded', '--task-id', 'T-WAIT-1', '--', process.execPath, '-e', '0'], { CODEX_THREAD_ID: THREAD });
    assert.equal(r.status, 0, r.stderr);
    const started = readJsonl(path.join(root, 'context', 'agent-bridge-ledger.jsonl')).find((e) => e.event === 'started');
    assert.equal(started.parentSession, THREAD);
    const entry = Object.values(JSON.parse(fs.readFileSync(path.join(root, '.office', 'agents.json'), 'utf8')))[0];
    assert.equal(entry.parentSession, THREAD);
    assert.equal(entry.taskId, 'T-WAIT-1');
    assert.equal(entry.parentAgentId, `codex-${THREAD}`);
    // --parent-session wins and a `codex-` prefix is dropped
    const r2 = run(root, ['--role', 'phayu', '--engine', 'claude', '--task', 'explicit', '--task-id', 'T-WAIT-2', '--parent-session', `codex-${THREAD}`, '--', process.execPath, '-e', '0']);
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(readJsonl(path.join(root, 'context', 'agent-bridge-ledger.jsonl')).find((e) => e.taskId === 'T-WAIT-2' && e.event === 'started').parentSession, THREAD);
  } finally {
    rm(root);
  }
});

test('spawn: inside the Codex sandbox a claude/codex child is refused with a clear "run outside the sandbox" message (exit 3, no child)', () => {
  const root = viewerWorkspace();
  try {
    for (const bin of ['claude', 'codex']) {
      const r = run(root, ['--role', 'bonus', '--engine', bin, '--task', 'sandbox test', '--', bin, '-p', 'hi'], { CODEX_SANDBOX: 'seatbelt' });
      assert.equal(r.status, 3, r.stderr);
      assert.match(r.stderr, /inside the Codex sandbox/);
      assert.match(r.stderr, /require_escalated/);
      assert.doesNotMatch(r.stdout, /office: done/, 'the child never started');
    }
    // a non-CLI command is not affected
    const ok = run(root, ['--role', 'bonus', '--engine', 'claude', '--task', 'sandbox test', '--', process.execPath, '-e', '0'], { CODEX_SANDBOX: 'seatbelt' });
    assert.equal(ok.status, 0, ok.stderr);
  } finally {
    rm(root);
  }
});

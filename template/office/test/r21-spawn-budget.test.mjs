// spawn.mjs budget ledger: writes a 'started' entry per --task-id, enforces maxExecutionsPerTask cap,
// and continues past the cap with --over-budget (writing an 'over_budget' entry instead of exiting 5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { OFFICE_DIR, viewerWorkspace, fakeBin, rm, readJsonl } from './helpers.mjs';

const SPAWN = path.join(OFFICE_DIR, 'bin', 'spawn.mjs');
const ledgerFile = (root) => path.join(root, 'context', 'agent-bridge-ledger.jsonl');
const ledgerEntries = (root) => {
  try { return fs.readFileSync(ledgerFile(root), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
};
const run = (args, root, extraEnv = {}) =>
  spawnSync(process.execPath, [SPAWN, ...args], {
    env: { ...process.env, OFFICE_WORKSPACE: root, ...extraEnv },
    encoding: 'utf8', timeout: 15000,
  });

test('spawn: writes a started ledger entry for --task-id; via = spawn, role, engine set', () => {
  const root = viewerWorkspace();
  // the child is a node one-liner (a shebang fake CLI cannot run on Windows)
  try {
    const child = "console.log(JSON.stringify({type:'thread.started',thread_id:'019a0000-0000-7000-8000-bbbbbbbbbbbb'}));console.log(JSON.stringify({type:'turn.completed'}));";
    const r = run(['--role', 'phayu', '--engine', 'codex', '--task', 'budget test', '--task-id', 'TASK-LEDGER-1', '--skip-login-check', '--', process.execPath, '-e', child], root);
    assert.equal(r.status, 0, r.stderr);
    const entries = ledgerEntries(root);
    const started = entries.find((e) => e.event === 'started' && e.taskId === 'TASK-LEDGER-1');
    assert.ok(started, 'started entry written');
    assert.equal(started.via, 'spawn');
    assert.equal(started.role, 'phayu');
    assert.equal(started.engine, 'codex');
    assert.ok(typeof started.runId === 'string' && started.runId.length > 0);
    assert.ok(typeof started.pid === 'number');
  } finally {
    rm(root);
  }
});

test('spawn: cap refusal — exits 5 when task-id count ≥ maxExecutionsPerTask, writes an error event', () => {
  const root = viewerWorkspace();
  const bin = fakeBin({ codex: "process.exit(0);" });
  try {
    fs.mkdirSync(path.join(root, 'interconnect'), { recursive: true });
    fs.writeFileSync(path.join(root, 'interconnect', 'model-budget-policy.local.json'), JSON.stringify({ limits: { maxExecutionsPerTask: 1 } }));
    fs.appendFileSync(ledgerFile(root), JSON.stringify({ event: 'started', taskId: 'TASK-CAP-1', runId: 'run_000', role: 'phayu', engine: 'codex', via: 'spawn', at: 1 }) + '\n');
    const env = { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    const r = run(['--role', 'phayu', '--engine', 'codex', '--task', 'capped task', '--task-id', 'TASK-CAP-1', '--skip-login-check', '--', 'codex', 'exec', '--json', 'go'], root, env);
    assert.equal(r.status, 5, `expected exit 5, got ${r.status}: ${r.stderr}`);
    const events = readJsonl(path.join(root, '.office', 'events.jsonl'));
    const errEvent = events.find((e) => e.kind === 'error');
    assert.ok(errEvent, 'error event written');
    assert.match(errEvent.summary, /dispatch cap/);
    // the ledger must NOT have a new 'started' entry for this task
    const started = ledgerEntries(root).filter((e) => e.event === 'started' && e.taskId === 'TASK-CAP-1');
    assert.equal(started.length, 1, 'only the pre-populated entry, no new started written');
  } finally {
    rm(root);
    rm(bin);
  }
});

test('spawn: --over-budget continues past the cap; writes an over_budget ledger entry and runs the child', () => {
  const root = viewerWorkspace();
  try {
    const child = "console.log(JSON.stringify({type:'thread.started',thread_id:'019a0000-0000-7000-8000-cccccccccccc'}));console.log(JSON.stringify({type:'turn.completed'}));";
    fs.mkdirSync(path.join(root, 'interconnect'), { recursive: true });
    fs.writeFileSync(path.join(root, 'interconnect', 'model-budget-policy.local.json'), JSON.stringify({ limits: { maxExecutionsPerTask: 1 } }));
    fs.appendFileSync(ledgerFile(root), JSON.stringify({ event: 'started', taskId: 'TASK-OB-1', runId: 'run_000', role: 'phayu', engine: 'codex', via: 'spawn', at: 1 }) + '\n');
    const r = run(['--role', 'phayu', '--engine', 'codex', '--task', 'over-budget task', '--task-id', 'TASK-OB-1', '--over-budget', 'plan approved to exceed cap', '--skip-login-check', '--', process.execPath, '-e', child], root);
    assert.equal(r.status, 0, `expected exit 0 (child ran), got ${r.status}: ${r.stderr}`);
    const entries = ledgerEntries(root);
    const ob = entries.find((e) => e.event === 'over_budget' && e.taskId === 'TASK-OB-1');
    assert.ok(ob, 'over_budget entry written');
    assert.equal(ob.reason, 'plan approved to exceed cap');
    assert.equal(ob.via, 'spawn');
    const started = entries.filter((e) => e.event === 'started' && e.taskId === 'TASK-OB-1');
    assert.equal(started.length, 2, 'over-budget still writes a started entry for the new run');
  } finally {
    rm(root);
  }
});

test('spawn: --task "[ID] …" without --task-id takes ID as the task id, so the cap applies (exit 5) and a free run is ledgered', () => {
  const root = viewerWorkspace();
  const bin = fakeBin({ codex: 'process.exit(0);' });
  try {
    fs.mkdirSync(path.join(root, 'interconnect'), { recursive: true });
    fs.writeFileSync(path.join(root, 'interconnect', 'model-budget-policy.local.json'), JSON.stringify({ limits: { maxExecutionsPerTask: 1 } }));
    fs.appendFileSync(ledgerFile(root), JSON.stringify({ event: 'started', taskId: 'TASK-PFX-1', runId: 'run_000', role: 'phayu', engine: 'codex', via: 'spawn', at: 1 }) + '\n');
    const env = { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    const capped = run(['--role', 'phayu', '--engine', 'codex', '--task', '[TASK-PFX-1] do the thing', '--skip-login-check', '--', 'codex', 'exec', '--json', 'go'], root, env);
    assert.equal(capped.status, 5, capped.stderr);
    assert.match(capped.stderr, /no --task-id given; using \[TASK-PFX-1\]/);
    assert.equal(ledgerEntries(root).filter((e) => e.event === 'started' && e.taskId === 'TASK-PFX-1').length, 1);
    const free = run(['--role', 'phayu', '--engine', 'codex', '--task', '[TASK-PFX-2] another', '--skip-login-check', '--', process.execPath, '-e', '0'], root, env);
    assert.equal(free.status, 0, free.stderr);
    assert.ok(ledgerEntries(root).some((e) => e.event === 'started' && e.taskId === 'TASK-PFX-2'));
    const plain = run(['--role', 'phayu', '--engine', 'codex', '--task', 'no prefix here', '--skip-login-check', '--', process.execPath, '-e', '0'], root, env);
    assert.equal(plain.status, 0, plain.stderr);
    assert.doesNotMatch(plain.stderr, /no --task-id given/);
  } finally {
    rm(root);
    rm(bin);
  }
});

test('spawn: a tag like [draft] / [WIP] / [1] at the start of --task is NOT taken as a task id', () => {
  const root = viewerWorkspace();
  try {
    for (const tag of ['[draft] rewrite intro', '[WIP] spike', '[1] first']) {
      const r = run(['--role', 'phayu', '--engine', 'codex', '--task', tag, '--skip-login-check', '--', process.execPath, '-e', '0'], root);
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.stderr, /no --task-id given/);
    }
    assert.equal(ledgerEntries(root).filter((e) => e.event === 'started').length, 0, 'nothing ledgered without a task id');
  } finally {
    rm(root);
  }
});

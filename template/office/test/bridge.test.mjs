import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pairRuns, budgetFor, bridgeView, ledgerEvents, ledgerRegistry, buildPacket, writePacket, dispatch, pickEngine, findPython, AskError } from '../lib/bridge.mjs';
import { reduce } from '../lib/reducer.mjs';
import { tmpWorkspace, bridgeWorkspace, fakeBin, withPath, rm, POSIX_ONLY } from './helpers.mjs';

const LIMITS = { maxExecutionsPerTask: 4, maxPremiumExecutionsPerTask: 1 };
const writeLedger = (root, rows) => fs.writeFileSync(path.join(root, 'context', 'agent-bridge-ledger.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
const HAVE_PY = Boolean(findPython());

test('pairRuns: runId pairing and 1.5.0 ledgers without runId', () => {
  const runs = pairRuns([
    { event: 'started', taskId: 'T1', provider: 'codex', profile: 'economy', at: 1 },
    { event: 'finished', taskId: 'T1', processStatus: 'process_succeeded', status: 'process_succeeded', at: 2 },
    { event: 'started', taskId: 'T2', runId: 'a', at: 3 },
    { event: 'started', taskId: 'T2', runId: 'b', at: 4 },
    { event: 'finished', taskId: 'T2', runId: 'a', processStatus: 'timeout', status: 'timeout', at: 5 },
    { event: 'voided', taskId: 'T2', runId: 'b', at: 6 },
  ]);
  assert.equal(runs.length, 3);
  assert.equal(runs[0].finished.at, 2);
  assert.equal(runs[1].finished.processStatus, 'timeout');
  assert.equal(runs[2].voided, true);
});

test('budgetFor: voided dispatches are refunded, premium counted separately', () => {
  const b = budgetFor(
    [
      { event: 'started', taskId: 'T', profile: 'economy' },
      { event: 'started', taskId: 'T', profile: 'premium' },
      { event: 'voided', taskId: 'T', profile: 'premium' },
      { event: 'started', taskId: 'T', profile: 'economy' },
      { event: 'stale_lock_released', taskId: 'T' },
    ],
    LIMITS,
  );
  assert.deepEqual(b[0], { taskId: 'T', used: 2, max: 4, remaining: 2, premiumUsed: 0, premiumMax: 1, premiumRemaining: 1 });
});

test('bridgeView: requests, replies, running worker, budget — artifacts outside agent-bridge-runs are ignored', () => {
  const root = tmpWorkspace();
  try {
    const runs = path.join(root, 'context', 'agent-bridge-runs');
    fs.mkdirSync(runs, { recursive: true });
    fs.writeFileSync(path.join(runs, 'T1.stdout.txt'), JSON.stringify({ result: '## เสร็จแล้ว\nแก้ไฟล์ a.ts — ติดต่อ test@example.com' }));
    const packetFile = writePacket(root, buildPacket(root, { toRole: 'bonus', task: 'research caching options', from: { role: 'timsum', engine: 'claude' } }));
    writeLedger(root, [
      { event: 'started', taskId: 'T1', runId: 'r1', role: 'dev-lead', provider: 'codex', profile: 'economy', at: 100 },
      { event: 'finished', taskId: 'T1', runId: 'r1', processStatus: 'process_succeeded', status: 'process_succeeded', returncode: 0, artifacts: { stdout: path.join(runs, 'T1.stdout.txt') }, at: 110 },
      { event: 'started', taskId: 'T2', runId: 'r2', role: 'researcher', provider: 'claude', profile: 'economy', packet: packetFile, pid: process.pid, at: 120 },
      { event: 'started', taskId: 'T3', runId: 'r3', role: 'qa-lead', provider: 'claude', profile: 'economy', at: 130 },
      { event: 'finished', taskId: 'T3', runId: 'r3', processStatus: 'process_succeeded', status: 'process_succeeded', artifacts: { stdout: '/etc/hosts' }, at: 131 },
    ]);
    const v = bridgeView(root);
    const [t3, t2, t1] = v.requests;
    assert.equal(t1.status, 'done');
    assert.equal(t1.toRole, 'phayu');
    assert.equal(t1.replySummary, 'เสร็จแล้ว');
    assert.equal(t2.status, 'running');
    assert.equal(t2.toRole, 'bonus');
    assert.equal(t2.fromRole, 'timsum');
    assert.equal(t2.summary, 'research caching options');
    assert.equal(t3.replySummary, null, 'stdout artifact outside agent-bridge-runs/ is never read');
    assert.equal(v.workers.running, 1);
    assert.equal(v.workers.max, 1, 'no policy file → single-flight default');
    assert.equal(v.budget.tasks.find((b) => b.taskId === 'T1').remaining, 3);

    const evs = ledgerEvents(root, v);
    assert.deepEqual([...new Set(evs.map((e) => e.kind))].sort(), ['reply', 'request', 'subagent_done', 'subagent_spawn']);
    const st = reduce(evs.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts)), { now: 200_000, registry: ledgerRegistry(v) });
    const bonus = st.agents.find((a) => a.role === 'bonus');
    assert.ok(bonus, 'bonus appears as an agent');
    assert.equal(bonus.status, 'thinking', 'running bridge worker stays active past the idle window');
    assert.equal(st.agents.find((a) => a.agentId === 'bridge-r1').status, 'done');
  } finally {
    rm(root);
  }
});

test('buildPacket: role → persona role, QA forced read-only, unsafe input rejected', () => {
  const root = tmpWorkspace();
  try {
    const qa = buildPacket(root, { toRole: 'taifoon', task: 'review src/a.ts' });
    assert.equal(qa.role, 'qa-lead');
    assert.equal(qa.accessMode, 'readonly');
    assert.equal(qa.workMode, 'review');
    assert.equal(qa.billingBasis, 'subscription');
    const dev = buildPacket(root, { toRole: 'phayu', task: 'implement x', own: ['src/x.ts'] });
    assert.deepEqual([dev.role, dev.workMode, dev.accessMode, dev.projectRoot], ['dev-lead', 'write', 'write', root]);
    assert.equal(buildPacket(root, { toRole: 'bonus', task: 'research' }).role, 'researcher');
    assert.throws(() => buildPacket(root, { toRole: 'taifoon', task: 'x', workMode: 'write' }), AskError);
    assert.throws(() => buildPacket(root, { toRole: 'nobody', task: 'x' }), /unknown role/);
    assert.throws(() => buildPacket(root, { toRole: 'phayu', task: '' }), /task/);
    assert.throws(() => buildPacket(root, { toRole: 'phayu', task: 'x', own: ['../escape'] }), /safe relative/);
    assert.throws(() => buildPacket(root, { toRole: 'phayu', task: 'x', own: ['/abs'] }), /safe relative/);
    assert.throws(() => buildPacket(root, { toRole: 'phayu', task: 'x', sources: ['/no/such/file'] }), /does not exist/);
    assert.throws(() => buildPacket(root, { toRole: 'phayu', task: 'x', taskId: 'bad id!' }), /taskId/);
  } finally {
    rm(root);
  }
});

test('pickEngine: cross-engine default, config pin, no silent fallback on limit', () => {
  assert.equal(pickEngine({ toRole: 'phayu', callerEngine: 'claude' }), 'codex');
  assert.equal(pickEngine({ toRole: 'phayu', callerEngine: 'codex' }), 'claude');
  assert.equal(pickEngine({ toRole: 'phayu', toEngine: 'claude', callerEngine: 'claude' }), 'claude');
  assert.equal(pickEngine({ toRole: 'timsum', config: { roles: { timsum: { defaultEngine: 'claude' } } }, callerEngine: 'claude' }), 'claude');
  assert.throws(() => pickEngine({ toRole: 'phayu', toEngine: 'codex', limits: { codex: { level: 'hit' } } }), /usage limit/);
  assert.throws(() => pickEngine({ toRole: 'phayu', toEngine: 'gpt' }), /unknown engine/);
});

test('real bridge dry-run: packets validate; write → workspace-write, QA → read-only, never full access', { skip: (!HAVE_PY && 'python 3.9+ missing') || POSIX_ONLY }, async () => {
  const root = bridgeWorkspace();
  const bin = fakeBin({ codex: 'process.stdout.write("x")', claude: 'process.stdout.write("{}")' });
  const restore = withPath(bin);
  try {
    for (const [role, provider, expect] of [['phayu', 'codex', 'sandbox_mode="workspace-write"'], ['taifoon', 'codex', 'read-only'], ['bonus', 'claude', 'Read,Glob,Grep,Edit,Write'], ['taifoon', 'claude', 'Read,Glob,Grep']]) {
      const file = writePacket(root, buildPacket(root, { toRole: role, task: `dry ${role}` }));
      const r = await dispatch({ root, packetFile: file, provider, dryRun: true });
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.report.status, 'dry_run');
      assert.ok(r.report.command.includes(expect), `${role}@${provider} → ${expect}`);
      assert.ok(!r.report.command.includes('danger-full-access'));
    }
    assert.ok(!fs.existsSync(path.join(root, 'context', 'agent-bridge-ledger.jsonl')), 'dry-run never touches the ledger');
  } finally {
    restore();
    rm(root);
    rm(bin);
  }
});

test('real bridge execute with a fake codex: reply, budget decrement, API keys stripped', { skip: (!HAVE_PY && 'python 3.9+ missing') || POSIX_ONLY }, async () => {
  const root = bridgeWorkspace();
  const bin = fakeBin({ codex: 'process.stdout.write("done: wrote hello.txt\\nkey=" + (process.env.OPENAI_API_KEY ? "present" : "none") + " anth=" + (process.env.ANTHROPIC_API_KEY ? "present" : "none"))' });
  const restore = withPath(bin);
  try {
    const packet = buildPacket(root, { toRole: 'phayu', task: 'write hello.txt', own: ['hello.txt'], taskId: 'ASK-TEST-1', from: { role: 'angpao', engine: 'claude' } });
    const file = writePacket(root, packet);
    const r = await dispatch({ root, packetFile: file, provider: 'codex', env: { ...process.env, OPENAI_API_KEY: 'sk-test-000000000000000000000', ANTHROPIC_API_KEY: 'sk-ant-test-0000000000000000' } });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.report.status, 'process_succeeded');
    assert.match(r.reply, /key=none anth=none/);
    assert.deepEqual(r.removed.sort(), ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY']);
    const v = bridgeView(root);
    assert.equal(v.requests[0].status, 'done');
    assert.equal(v.requests[0].fromRole, 'angpao');
    assert.equal(v.requests[0].replySummary, 'done: wrote hello.txt');
    assert.deepEqual([v.budget.tasks[0].used, v.budget.tasks[0].remaining], [1, 3]);
    assert.ok(!fs.existsSync(path.join(root, 'context', 'agent-bridge.lock')));
  } finally {
    restore();
    rm(root);
    rm(bin);
  }
});

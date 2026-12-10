// 1.10.0 model table: lib/models.mjs resolver (= scripts/model_table.py), spawn.mjs injection / refusal / recording,
// native-file sync. Synthetic data only; fake CLIs on PATH, no model calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { OFFICE_DIR, TEMPLATE_DIR, viewerWorkspace, bridgeWorkspace, fakeBin, withPath, rm, readJsonl, POSIX_ONLY } from './helpers.mjs';
import { resolve, loadPolicy, mergePolicy, resolvedTable, commandModel, injectModel, findCli, setFrontmatter, setTomlKey, syncNative, ModelTableError } from '../lib/models.mjs';
import { findPython, buildPacket, writePacket, dispatch } from '../lib/bridge.mjs';

const SPAWN = path.join(OFFICE_DIR, 'bin', 'spawn.mjs');
const PY = findPython();
const shipped = () => JSON.parse(fs.readFileSync(path.join(TEMPLATE_DIR, 'interconnect', 'model-budget-policy.json'), 'utf8'));

const tableWorkspace = (local = null) => {
  const root = viewerWorkspace();
  fs.mkdirSync(path.join(root, 'interconnect'), { recursive: true });
  fs.copyFileSync(path.join(TEMPLATE_DIR, 'interconnect', 'model-budget-policy.json'), path.join(root, 'interconnect', 'model-budget-policy.json'));
  if (local) fs.writeFileSync(path.join(root, 'interconnect', 'model-budget-policy.local.json'), JSON.stringify(local));
  return root;
};
const argvBin = () => fakeBin({
  claude: "require('fs').writeFileSync(process.env.ARGV_OUT, JSON.stringify(process.argv.slice(2)));",
  codex: "require('fs').writeFileSync(process.env.ARGV_OUT, JSON.stringify(process.argv.slice(2)));",
});
const runSpawn = (root, bin, args) => {
  const out = path.join(root, 'argv.json');
  const r = spawnSync(process.execPath, [SPAWN, '--workspace', root, '--skip-login-check', ...args], {
    env: { ...process.env, OFFICE_WORKSPACE: root, PATH: `${bin}${path.delimiter}${process.env.PATH}`, ARGV_OUT: out },
    encoding: 'utf8',
    timeout: 15000,
  });
  return { ...r, argv: fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : null };
};
const ledger = (root) => readJsonl(path.join(root, 'context', 'agent-bridge-ledger.jsonl'));

test('models: role defaults, explicit category wins, unknown category / engine errors', () => {
  const policy = shipped();
  const expect = { angpao: 'orchestration', phayu: 'implementation', taifoon: 'review', timsum: 'design', bonus: 'research' };
  for (const [role, cat] of Object.entries(expect)) {
    for (const engine of ['claude', 'codex']) {
      const r = resolve(policy, { engine, role });
      assert.equal(r.category, cat);
      assert.equal(r.categorySource, 'role');
      assert.equal(r.model, policy.taskModels[cat][engine].model);
      assert.equal(r.reasoningEffort, policy.taskModels[cat][engine].reasoningEffort);
    }
  }
  assert.equal(resolve(policy, { engine: 'codex', role: 'dev-lead' }).category, 'implementation', 'packet role alias');
  assert.equal(resolve(policy, { engine: 'claude', role: 'someone-new' }).categorySource, 'default');
  const arch = resolve(policy, { engine: 'claude', role: 'bonus', category: 'architecture' });
  assert.deepEqual([arch.category, arch.categorySource, arch.model, arch.budgetProfile], ['architecture', 'explicit', 'opus', 'premium']);
  assert.throws(() => resolve(policy, { engine: 'claude', role: 'phayu', category: 'nope' }), (e) => e instanceof ModelTableError && /unknown category "nope"/.test(e.message));
  assert.throws(() => resolve(policy, { engine: 'gemini', role: 'phayu' }), /engine must be/);
  assert.equal(resolve(policy, { engine: 'codex', role: 'phayu', profile: 'premium' }).model, 'gpt-6.2-astra', 'legacy --profile premium alias');
  assert.throws(() => resolve(policy, { engine: 'claude', category: 'architecture', profile: 'economy' }), /does not match/);
});

test('models: an override needs a reason; an unlisted model counts as premium', () => {
  const policy = shipped();
  assert.throws(() => resolve(policy, { engine: 'claude', role: 'phayu', model: 'opus' }), /differs from the model table/);
  assert.equal(resolve(policy, { engine: 'claude', role: 'phayu', model: 'sonnet', effort: 'medium' }).modelSource, 'table');
  const up = resolve(policy, { engine: 'claude', role: 'phayu', model: 'opus', overrideReason: 'owner asked' });
  assert.deepEqual([up.model, up.budgetProfile, up.modelSource, up.overrideReason, up.tableModel], ['opus', 'premium', 'override', 'owner asked', 'sonnet']);
  assert.equal(resolve(policy, { engine: 'codex', role: 'phayu', model: 'gpt-6-luna', overrideReason: 'tiny' }).budgetProfile, 'economy');
});

test('models: local override deep-merges; a local `profiles` warns; legacy policy still resolves', () => {
  const root = tableWorkspace({ _readme: 'x', taskModels: { implementation: { codex: { model: 'gpt-local' } } }, profiles: { codex: { economy: { model: 'old' } } } });
  try {
    const { policy, warnings } = loadPolicy(root);
    assert.deepEqual(policy.taskModels.implementation.codex, { model: 'gpt-local', reasoningEffort: 'medium' });
    assert.equal(policy.taskModels.implementation.claude.model, 'sonnet');
    assert.equal(policy.limits.maxExecutionsPerTask, 4);
    assert.match(warnings[0], /profiles/);
    assert.equal(resolve(policy, { engine: 'codex', role: 'phayu' }).model, 'gpt-local');
  } finally {
    rm(root);
  }
  const legacy = { profiles: { claude: { economy: { model: 'a', reasoningEffort: 'medium' } } } };
  assert.equal(resolve(legacy, { engine: 'claude', role: 'phayu' }).model, 'a');
  assert.deepEqual(mergePolicy({ a: { b: 1, c: 2 } }, { a: { b: 3 }, _x: 1 }), { a: { b: 3, c: 2 } });
});

test('models: the JS resolver and scripts/model_table.py agree on every role × category × engine', { skip: !PY && 'python 3.9+ missing' }, () => {
  const policy = shipped();
  const roles = ['angpao', 'phayu', 'taifoon', 'timsum', 'bonus', 'qa-lead', 'custom-x'];
  for (const engine of ['claude', 'codex']) {
    for (const role of roles) {
      for (const category of [null, ...Object.keys(policy.taskModels)]) {
        const args = [path.join(TEMPLATE_DIR, 'scripts', 'model_table.py'), '--workspace', TEMPLATE_DIR, '--engine', engine, '--role', role, ...(category ? ['--category', category] : [])];
        const py = JSON.parse(spawnSync(PY, args, { encoding: 'utf8' }).stdout);
        assert.deepEqual(resolve(policy, { engine, role, category }), py, `${engine} ${role} ${category}`);
      }
    }
  }
  const pyTable = JSON.parse(spawnSync(PY, [path.join(TEMPLATE_DIR, 'scripts', 'model_table.py'), '--workspace', TEMPLATE_DIR, '--table'], { encoding: 'utf8' }).stdout);
  assert.deepEqual(resolvedTable(policy), pyTable);
});

test('models: commandModel / injectModel for both CLIs', () => {
  const pick = (r) => [r.models, r.efforts, r.model, r.effort];
  assert.deepEqual(pick(commandModel('claude', ['claude', '-p', '--model=opus', '--effort', 'high'])), [['opus'], ['high'], 'opus', 'high']);
  assert.deepEqual(pick(commandModel('claude', ['claude', '--model', 'a', '--model=b', '--effort=low', '--', '--model', 'c'])), [['a', 'b'], ['low'], 'b', 'low'], 'every form, last wins, stops at --');
  assert.deepEqual(pick(commandModel('codex', ['codex', 'exec', '-c', 'model_reasoning_effort="low"', '--config', "model='x'"])), [['x'], ['low'], 'x', 'low']);
  // QA B1: every Codex form
  const forms = commandModel('codex', ['codex', 'exec', '-mA', '-m', 'B', '--model=C', '--model', 'D', '-cmodel=E', '--config=model=F', '-cmodel_reasoning_effort=max', '--config=model_reasoning_effort="low"']);
  assert.deepEqual(pick(forms), [['A', 'B', 'C', 'D', 'E', 'F'], ['max', 'low'], 'F', 'low']);
  for (const argv of [['codex', '-p', 'fast'], ['codex', '-pfast'], ['codex', '--profile=fast'], ['codex', '--profile', 'fast'], ['codex', '-c', 'profile=fast'], ['codex', '-cprofile="fast"'], ['codex', '--config=profile=fast']]) {
    assert.equal(commandModel('codex', argv).profile, 'fast', argv.join(' '));
  }
  assert.equal(commandModel('claude', ['claude', '-p', 'hi']).profile, null, 'claude -p is print, not a profile');
  assert.equal(commandModel('claude', ['claude', '--fallback-model=haiku']).fallback, 'haiku');
  assert.deepEqual(findCli(['env', 'A=1', '-u', 'B', 'claude', '-p']), { index: 4, bin: 'claude' });
  assert.deepEqual(findCli(['npx', '-y', '@openai/codex@0.172.0', 'exec']), { index: 2, bin: 'codex' });
  assert.deepEqual(findCli(['C:\\tools\\codex.CMD', 'exec']), { index: 0, bin: 'codex' });
  assert.equal(findCli(['bash', 'run.sh']), null);
  const row = { model: 'M', reasoningEffort: 'low' };
  assert.deepEqual(injectModel('claude', ['claude', '-p', 'hi'], row), ['claude', '--model', 'M', '--effort', 'low', '-p', 'hi']);
  assert.deepEqual(injectModel('codex', ['codex', '-a', 'never', 'exec', '--json', 'go'], row), ['codex', '-a', 'never', 'exec', '-m', 'M', '-c', 'model_reasoning_effort="low"', '--json', 'go']);
  assert.deepEqual(injectModel('codex', ['codex', 'exec', '-m', 'M', 'go'], row, { needModel: false }), ['codex', 'exec', '-c', 'model_reasoning_effort="low"', '-m', 'M', 'go']);
});

test('spawn: injects the role default model + effort into a claude child and records it', { skip: POSIX_ONLY }, () => {
  const root = tableWorkspace();
  const bin = argvBin();
  try {
    const r = runSpawn(root, bin, ['--role', 'taifoon', '--engine', 'claude', '--task', 'review it', '--task-id', 'T-MODEL-1', '--', 'claude', '-p', 'hello']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.argv.slice(0, 4), ['--model', 'sonnet', '--effort', 'medium']);
    const started = ledger(root).find((e) => e.event === 'started' && e.taskId === 'T-MODEL-1');
    assert.deepEqual([started.category, started.model, started.reasoningEffort, started.modelSource, started.profile], ['review', 'sonnet', 'medium', 'table', 'economy']);
    const reg = JSON.parse(fs.readFileSync(path.join(root, '.office', 'agents.json'), 'utf8'));
    const entry = Object.values(reg)[0];
    assert.deepEqual([entry.category, entry.model, entry.reasoningEffort], ['review', 'sonnet', 'medium']);
  } finally {
    rm(root);
    rm(bin);
  }
});

test('spawn: --category beats the role; codex flags go after exec; local override applies', { skip: POSIX_ONLY }, () => {
  const root = tableWorkspace({ taskModels: { prose: { codex: { model: 'gpt-local-prose' } } } });
  const bin = argvBin();
  try {
    const r = runSpawn(root, bin, ['--role', 'phayu', '--engine', 'codex', '--category', 'prose', '--task', 'docs', '--', 'codex', 'exec', '--json', 'go']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.argv, ['exec', '-m', 'gpt-local-prose', '-c', 'model_reasoning_effort="medium"', '--json', 'go']);
  } finally {
    rm(root);
    rm(bin);
  }
});

test('spawn: a different model is refused (exit 6) unless --model-override; the override is recorded as premium', { skip: POSIX_ONLY }, () => {
  const root = tableWorkspace();
  const bin = argvBin();
  try {
    const refused = runSpawn(root, bin, ['--role', 'phayu', '--engine', 'claude', '--task', 'x', '--', 'claude', '--model', 'opus', '-p', 'hi']);
    assert.equal(refused.status, 6, refused.stderr);
    assert.match(refused.stderr, /differs from the model table/);
    assert.equal(refused.argv, null, 'the child never started');
    const fallback = runSpawn(root, bin, ['--role', 'phayu', '--engine', 'claude', '--task', 'x', '--', 'claude', '--fallback-model', 'haiku', '-p', 'hi']);
    assert.equal(fallback.status, 6);
    const ok = runSpawn(root, bin, ['--role', 'phayu', '--engine', 'claude', '--task', 'x', '--task-id', 'T-OVR', '--model-override', 'owner asked for opus', '--', 'claude', '--model', 'opus', '-p', 'hi']);
    assert.equal(ok.status, 0, ok.stderr);
    assert.deepEqual(ok.argv.slice(0, 4), ['--effort', 'medium', '--model', 'opus'], 'only the missing effort is injected');
    const started = ledger(root).find((e) => e.event === 'started' && e.taskId === 'T-OVR');
    assert.deepEqual([started.modelSource, started.model, started.profile, started.overrideReason], ['override', 'opus', 'premium', 'owner asked for opus']);
  } finally {
    rm(root);
    rm(bin);
  }
});

test('spawn: premium needs a reason and counts against maxPremiumExecutionsPerTask', { skip: POSIX_ONLY }, () => {
  const root = tableWorkspace();
  const bin = argvBin();
  try {
    const noReason = runSpawn(root, bin, ['--role', 'phayu', '--engine', 'codex', '--category', 'architecture', '--task', 'x', '--task-id', 'T-PREM', '--', 'codex', 'exec', 'go']);
    assert.equal(noReason.status, 6);
    assert.match(noReason.stderr, /premium-reason/);
    const first = runSpawn(root, bin, ['--role', 'phayu', '--engine', 'codex', '--category', 'architecture', '--premium-reason', 'cross-system', '--task', 'x', '--task-id', 'T-PREM', '--', 'codex', 'exec', 'go']);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.argv[first.argv.indexOf('-m') + 1], 'gpt-6.2-astra');
    const second = runSpawn(root, bin, ['--role', 'phayu', '--engine', 'codex', '--category', 'architecture', '--premium-reason', 'again', '--task', 'x', '--task-id', 'T-PREM', '--', 'codex', 'exec', 'go']);
    assert.equal(second.status, 5, second.stderr);
    assert.match(second.stderr, /premium cap/);
    const economy = runSpawn(root, bin, ['--role', 'phayu', '--engine', 'codex', '--task', 'x', '--task-id', 'T-PREM', '--', 'codex', 'exec', 'go']);
    assert.equal(economy.status, 0, 'economy dispatches still run under the task cap');
  } finally {
    rm(root);
    rm(bin);
  }
});

test('spawn: a launcher (not claude/codex) gets the model in env and a warning', { skip: POSIX_ONLY }, () => {
  const root = tableWorkspace();
  const bin = fakeBin({ launcher: "require('fs').writeFileSync(process.env.ARGV_OUT, JSON.stringify([process.env.OFFICE_MODEL, process.env.OFFICE_EFFORT, process.env.ANTHROPIC_MODEL, process.env.CLAUDE_CODE_EFFORT_LEVEL, process.env.OFFICE_TASK_CATEGORY]));" });
  try {
    const r = runSpawn(root, bin, ['--role', 'bonus', '--engine', 'claude', '--task', 'x', '--', 'launcher']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.argv, ['sonnet', 'low', 'sonnet', 'low', 'research']);
    assert.match(r.stderr, /cannot be checked/);
  } finally {
    rm(root);
    rm(bin);
  }
});

test('models: setFrontmatter / setTomlKey / syncNative follow a local override; template files already match', () => {
  assert.equal(setFrontmatter('---\nname: a\nmodel: x\n---\nbody', { model: 'y', effort: 'low' }), '---\nname: a\nmodel: y\neffort: low\n---\nbody');
  assert.equal(setTomlKey('model = "a"\n\n[agents]\nx = 1\n', 'default_subagent_model', 'b', 'agents'), 'model = "a"\n\n[agents]\nx = 1\ndefault_subagent_model = "b"\n');
  // QA 7: a trailing comment stays; a multi-line string is never read as keys or headers
  const toml = 'developer_instructions = """\nmodel = "inside"\n[agents]\n"""\nmodel = "a"   # main\n\n[agents]\nx = 1\n';
  assert.equal(setTomlKey(toml, 'model', 'b'), toml.replace('model = "a"   # main', 'model = "b" # main'));
  assert.equal(setTomlKey('notes = """\nmodel = "in"\n"""\n', 'model', 'z'), 'notes = """\nmodel = "in"\n"""\nmodel = "z"\n');
  assert.deepEqual(syncNative(TEMPLATE_DIR, { dryRun: true }).changed, [], 'shipped native files follow the shipped table');
  const root = tableWorkspace({ taskModels: { research: { claude: { model: 'haiku' }, codex: { reasoningEffort: 'low' } }, implementation: { codex: { model: 'gpt-local' } } } });
  try {
    for (const rel of ['.claude/agents/researcher.md', '.claude/agents/dev-lead.md', '.codex/agents/bonus.toml', '.codex/config.toml']) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.copyFileSync(path.join(TEMPLATE_DIR, rel), path.join(root, rel));
    }
    const res = syncNative(root);
    assert.deepEqual(res.changed.sort(), ['.claude/agents/researcher.md', '.codex/agents/bonus.toml', '.codex/config.toml']);
    assert.match(fs.readFileSync(path.join(root, '.claude/agents/researcher.md'), 'utf8'), /\r?\nmodel: haiku\r?\neffort: low\r?\n/);
    assert.match(fs.readFileSync(path.join(root, '.codex/agents/bonus.toml'), 'utf8'), /\r?\nmodel_reasoning_effort = "low"\r?\n/);
    const config = fs.readFileSync(path.join(root, '.codex/config.toml'), 'utf8');
    assert.match(config, /\r?\ndefault_subagent_model = "gpt-local"\r?\n/);
    assert.match(config, /\r?\nmodel = "gpt-6.2-sol"\r?\n/, 'main model = roleDefaults.angpao (orchestration)');
    assert.deepEqual(syncNative(root).changed, [], 'idempotent');
  } finally {
    rm(root);
  }
});

test('aw ask path: dispatch passes --category / override flags and the bridge argv uses the table', { skip: (!PY && 'python 3.9+ missing') || POSIX_ONLY }, async () => {
  const root = bridgeWorkspace();
  const bin = fakeBin({ codex: 'process.stdout.write("x")', claude: 'process.stdout.write("{}")' });
  const restore = withPath(bin);
  try {
    const file = writePacket(root, buildPacket(root, { toRole: 'phayu', task: 'tidy the changelog' }));
    const byRole = await dispatch({ root, packetFile: file, provider: 'codex', dryRun: true });
    assert.equal(byRole.code, 0, byRole.stderr);
    assert.deepEqual([byRole.report.category, byRole.report.model, byRole.report.reasoningEffort], ['implementation', 'gpt-6.2-sol', 'medium']);
    const routine = await dispatch({ root, packetFile: file, provider: 'claude', category: 'routine', dryRun: true });
    const cmd = routine.report.command;
    assert.deepEqual([cmd[cmd.indexOf('--model') + 1], cmd[cmd.indexOf('--effort') + 1], routine.report.category], ['haiku', 'low', 'routine']);
    const refused = await dispatch({ root, packetFile: file, provider: 'claude', model: 'opus', dryRun: true });
    assert.equal(refused.code, 2);
    assert.match(refused.report.error, /differs from the model table/);
    const override = await dispatch({ root, packetFile: file, provider: 'claude', effort: 'high', modelReason: 'hard bug', dryRun: true });
    assert.deepEqual([override.code, override.report.modelSource, override.report.reasoningEffort], [0, 'override', 'high']);
  } finally {
    restore();
    rm(root);
    rm(bin);
  }
});

test('spawn: every flag form that would beat the injected model is refused (QA B1)', { skip: POSIX_ONLY }, () => {
  const root = tableWorkspace();
  const bin = argvBin();
  try {
    const refused = [
      ['codex', 'exec', '-mgpt-6.2-astra', 'go'],
      ['codex', 'exec', '-cmodel=gpt-6.2-astra', 'go'],
      ['codex', 'exec', '--config=model=gpt-6.2-astra', 'go'],
      ['codex', 'exec', '-c', 'model_reasoning_effort="max"', 'go'],
      ['codex', 'exec', '-m', 'gpt-6.2-sol', '-m', 'gpt-6.2-astra', 'go'],
      ['codex', 'exec', '-c', 'model_reasoning_effort="medium"', '-cmodel_reasoning_effort=medium', 'go'],
      ['codex', 'exec', '-p', 'fast', 'go'],
      ['codex', 'exec', '-c', 'profile=fast', 'go'],
      ['env', 'X=1', 'codex', 'exec', '--model=gpt-6.2-astra', 'go'],
    ];
    for (const cmd of refused) {
      const r = runSpawn(root, bin, ['--role', 'phayu', '--engine', 'codex', '--task', 'x', '--task-id', 'T-B1', '--', ...cmd]);
      assert.equal(r.status, 6, `${cmd.join(' ')} → ${r.status}: ${r.stderr}`);
      assert.equal(r.argv, null, `${cmd.join(' ')} never started`);
    }
    for (const cmd of [['claude', '--model=opus', '-p', 'x'], ['claude', '--effort=max', '-p', 'x'], ['claude', '--model', 'sonnet', '--model', 'opus', '-p', 'x']]) {
      const r = runSpawn(root, bin, ['--role', 'phayu', '--engine', 'claude', '--task', 'x', '--', ...cmd]);
      assert.equal(r.status, 6, `${cmd.join(' ')}: ${r.stderr}`);
    }
    // the same flag twice is refused even with an override reason
    const dup = runSpawn(root, bin, ['--role', 'phayu', '--engine', 'codex', '--task', 'x', '--model-override', 'r', '--', 'codex', 'exec', '-m', 'a', '-mb', 'go']);
    assert.equal(dup.status, 6);
    assert.ok(!ledger(root).some((e) => e.taskId === 'T-B1'), 'no ledger row for refused spawns');
    // a matching compact form is accepted and not duplicated
    const ok = runSpawn(root, bin, ['--role', 'phayu', '--engine', 'codex', '--task', 'x', '--', 'codex', 'exec', '-mgpt-6.2-sol', 'go']);
    assert.equal(ok.status, 0, ok.stderr);
    assert.deepEqual(ok.argv, ['exec', '-c', 'model_reasoning_effort="medium"', '-mgpt-6.2-sol', 'go']);
    // env / .cmd-style launchers of the real CLI are checked and injected, not warn-only
    const viaEnv = runSpawn(root, bin, ['--role', 'taifoon', '--engine', 'claude', '--task', 'x', '--', 'env', 'FOO=1', 'claude', '-p', 'hi']);
    assert.equal(viaEnv.status, 0, viaEnv.stderr);
    assert.deepEqual(viaEnv.argv.slice(0, 4), ['--model', 'sonnet', '--effort', 'medium']);
    assert.doesNotMatch(viaEnv.stderr, /cannot be checked/);
  } finally {
    rm(root);
    rm(bin);
  }
});

test('spawn: an effort above the row is premium; unknown role warns; CLAUDE_CODE_SUBAGENT_MODEL is stripped', { skip: POSIX_ONLY }, () => {
  const root = tableWorkspace();
  const bin = fakeBin({ claude: "require('fs').writeFileSync(process.env.ARGV_OUT, JSON.stringify({ argv: process.argv.slice(2), sub: process.env.CLAUDE_CODE_SUBAGENT_MODEL || null }));" });
  try {
    const out = path.join(root, 'argv.json');
    const run = (args, env = {}) => spawnSync(process.execPath, [SPAWN, '--workspace', root, '--skip-login-check', ...args], { env: { ...process.env, OFFICE_WORKSPACE: root, PATH: `${bin}${path.delimiter}${process.env.PATH}`, ARGV_OUT: out, ...env }, encoding: 'utf8', timeout: 15000 });
    const r = run(['--role', 'phayu', '--engine', 'claude', '--task', 'x', '--task-id', 'T-EFF', '--model-override', 'hard bug', '--', 'claude', '--effort', 'max', '-p', 'x']);
    assert.equal(r.status, 0, r.stderr);
    const started = ledger(root).find((e) => e.event === 'started' && e.taskId === 'T-EFF');
    assert.deepEqual([started.profile, started.reasoningEffort, started.modelSource], ['premium', 'max', 'override']);
    const again = run(['--role', 'phayu', '--engine', 'claude', '--task', 'x', '--task-id', 'T-EFF', '--model-override', 'hard bug', '--', 'claude', '--effort', 'xhigh', '-p', 'x']);
    assert.equal(again.status, 5, 'the premium cap applies to effort overrides too');
    const unknown = run(['--role', 'scribe', '--engine', 'claude', '--task', 'x', '--', 'claude', '-p', 'x'], { CLAUDE_CODE_SUBAGENT_MODEL: 'opus' });
    assert.equal(unknown.status, 0, unknown.stderr);
    assert.match(unknown.stderr, /role "scribe" has no roleDefaults entry/);
    assert.match(unknown.stderr, /removed CLAUDE_CODE_SUBAGENT_MODEL/);
    assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).sub, null);
  } finally {
    rm(root);
    rm(bin);
  }
});

test('spawn: fails closed on a broken or table-less policy; legacy profiles run with a warning (QA B2)', { skip: POSIX_ONLY }, () => {
  const bin = argvBin();
  const go = (root) => runSpawn(root, bin, ['--role', 'phayu', '--engine', 'claude', '--task', 'x', '--', 'claude', '-p', 'x']);
  const cases = [
    ['{not json', 6, /model table not enforceable: invalid JSON/],
    [JSON.stringify({ taskModels: null }), 6, /neither taskModels nor profiles/],
  ];
  for (const [local, status, re] of cases) {
    const root = tableWorkspace();
    try {
      fs.writeFileSync(path.join(root, 'interconnect', 'model-budget-policy.local.json'), local);
      const r = go(root);
      assert.equal(r.status, status, `${local}: ${r.stderr}`);
      assert.match(r.stderr, re);
      assert.equal(r.argv, null);
    } finally {
      rm(root);
    }
  }
  const legacy = viewerWorkspace();
  try {
    fs.mkdirSync(path.join(legacy, 'interconnect'), { recursive: true });
    fs.writeFileSync(path.join(legacy, 'interconnect', 'model-budget-policy.json'), JSON.stringify({ profiles: { claude: { economy: { model: 'sonnet', reasoningEffort: 'medium' } } }, limits: {} }));
    const r = go(legacy);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /legacy policy .* not enforced/);
    assert.deepEqual(r.argv, ['-p', 'x'], 'nothing injected without a table');
  } finally {
    rm(legacy);
    rm(bin);
  }
});

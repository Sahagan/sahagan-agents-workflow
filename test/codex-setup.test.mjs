// 1.11.1 Codex setup: project trust + hook review status in aw init / upgrade / doctor / audit, and the explicit
// `aw codex-setup` (Codex itself writes ~/.codex/config.toml — aw only reads it). Synthetic workspaces, a temp
// CODEX_HOME and a fake `codex` on PATH; the real ~/.codex is never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

for (const k of Object.keys(process.env)) if (k.startsWith('OFFICE_') || k === 'CLAUDE_CODE_SESSION_ID' || k === 'CODEX_THREAD_ID') delete process.env[k];
// the CLI skips the Codex prompt on CI (cli.js codexSetupFlow); these tests drive it on a fake terminal, so a CI runner's flags must not leak in
// (the one test that checks the CI behaviour passes CI itself).
for (const k of ['CI', 'GITHUB_ACTIONS', 'CONTINUOUS_INTEGRATION']) delete process.env[k];

const CLI = path.resolve(fileURLToPath(new URL('../scripts/cli.js', import.meta.url)));
const SKIP = process.platform === 'win32' && 'posix shell needed for the fake codex';
const GIT_ENV = { GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid' };
// the exact shape codex-cli 0.172 writes after the interactive hook review (one entry per registered event)
const EVENTS = ['session_start', 'user_prompt_submit', 'subagent_start', 'subagent_stop', 'stop'];
const reviewedToml = (root, events = EVENTS) => events.map((e) => `\n[hooks.state."${root}/.codex/config.toml:${e}:0:0"]\ntrusted_hash = "sha256:abc"\n`).join('');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-cx-')));
const cleanup = (d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

function setup() {
  const parent = tmp();
  const codexHome = path.join(parent, 'codex-home');
  const bin = path.join(parent, 'bin');
  fs.mkdirSync(codexHome);
  fs.mkdirSync(bin);
  const log = path.join(parent, 'fake-codex.log');
  // fake codex: --version ok; `exec --trust` saves trust into $CODEX_HOME/config.toml like the real CLI does
  fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex-cli 0.172.0"; exit 0; fi
echo "cwd=$(pwd -P) args=$*" >> "${log}"
if [ $# -eq 0 ]; then
  if [ "$FAKE_REVIEW" = "1" ]; then for e in session_start user_prompt_submit subagent_start subagent_stop stop; do printf '\n[hooks.state."%s/.codex/config.toml:%s:0:0"]\ntrusted_hash = "sha256:abc"\n' "$(pwd -P)" "$e" >> "$CODEX_HOME/config.toml"; done; fi
  exit 0
fi
case "$*" in *--trust*) printf '\\n[projects."%s"]\\ntrust_level = "trusted"\\n' "$(pwd -P)" >> "$CODEX_HOME/config.toml";; esac
exit 0
`, { mode: 0o755 });
  const env = { HOME: parent, CODEX_HOME: codexHome, PATH: `${bin}${path.delimiter}${process.env.PATH}`, ...GIT_ENV };
  const aw = (args, opts = {}) => spawnSync(process.execPath, [CLI, ...args], { cwd: parent, encoding: 'utf8', timeout: 120000, env: { ...process.env, ...env, ...(opts.env || {}) }, input: opts.input });
  const init = aw(['init', 'cx', parent, '--yes', '--lang', 'en', '--tool', 'both', '--no-office', '--no-skills']);
  assert.equal(init.status, 0, init.stderr);
  const wf = path.join(parent, 'workspace-cx', 'agents-workflow');
  const cfg = path.join(codexHome, 'config.toml');
  return { parent, wf, codexHome, cfg, log, aw, env, init, audit: (extra = {}) => {
    const r = spawnSync('python3', [path.join(wf, 'scripts', 'task_log.py'), 'audit', '--json'], { cwd: wf, encoding: 'utf8', env: { ...process.env, ...env, ...extra } });
    return JSON.parse(r.stdout);
  } };
}

test('aw init / doctor / audit: untrusted → both steps shown; trusted → hooks step; reviewed → all good; AW_CODEX_CHECK=off → silent', { skip: SKIP }, () => {
  const w = setup();
  try {
    assert.match(w.init.stdout, /Codex setup is incomplete/);
    assert.match(w.init.stdout, /1\. Trust the folder: not done/);
    assert.match(w.init.stdout, /aw codex-setup/);
    let doc = w.aw(['doctor', '--workspace', w.wf]);
    assert.match(doc.stdout, /Codex setup is incomplete/);
    assert.equal(w.audit().counts.codex_untrusted, 1);
    assert.equal(w.audit().counts.codex_hooks_unreviewed, 0);

    // trusted (root recorded as a Codex project), hooks not reviewed
    fs.writeFileSync(w.cfg, `model = "x"\n\n[projects."${w.wf}"]\ntrust_level = "trusted"\n`);
    doc = w.aw(['doctor', '--workspace', w.wf]);
    assert.match(doc.stdout, /1\. Trust the folder: done/);
    assert.match(doc.stdout, /2\. Review the hooks \(once\): not detected/);
    const a = w.audit();
    assert.equal(a.counts.codex_untrusted, 0);
    assert.equal(a.counts.codex_hooks_unreviewed, 1);
    assert.match(w.audit().findings[0].detail, /Trust all and continue/);

    // an untrusted entry for the folder is not trust
    fs.writeFileSync(w.cfg, `[projects."${w.wf}"]\ntrust_level = "untrusted"\n`);
    assert.equal(w.audit().counts.codex_untrusted, 1);

    // hooks reviewed (state entry naming this root) → all good
    fs.writeFileSync(w.cfg, `[projects."${w.wf}"]\ntrust_level = "trusted"\n${reviewedToml(w.wf)}`);
    assert.equal(w.audit().total, 0);
    doc = w.aw(['doctor', '--workspace', w.wf]);
    assert.match(doc.stdout, /Codex: this folder is trusted and its hooks are reviewed/);
    assert.doesNotMatch(doc.stdout, /setup is incomplete/);

    // the opt-out and a workspace without the Codex tool stay silent
    fs.writeFileSync(w.cfg, '');
    assert.equal(w.audit({ AW_CODEX_CHECK: 'off' }).total, 0);
    assert.doesNotMatch(w.aw(['doctor', '--workspace', w.wf], { env: { AW_CODEX_CHECK: 'off' } }).stdout, /Codex setup/);
    fs.renameSync(path.join(w.wf, 'AGENTS.md'), path.join(w.wf, 'AGENTS.md.off'));
    assert.equal(w.audit().total, 0);
  } finally { cleanup(w.parent); }
});

test('aw upgrade prints the Codex status; the Claude session-start hook line names the missing step', { skip: SKIP }, () => {
  const w = setup();
  try {
    const up = w.aw(['upgrade', w.wf, '--yes', '--lang', 'en', '--tool', 'both', '--no-office', '--no-skills', '--no-self-update']);
    assert.equal(up.status, 0, up.stderr);
    assert.match(up.stdout, /Codex setup is incomplete/);
    const hook = spawnSync('python3', [path.join(w.wf, 'scripts', 'workflow_hook.py')], { cwd: w.wf, input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', cwd: w.wf }), encoding: 'utf8', env: { ...process.env, ...w.env, CLAUDE_PROJECT_DIR: w.wf, CLAUDE_CODE_SESSION_ID: 's1' } });
    assert.match(hook.stdout, /Codex setup: codex_untrusted[^"]*aw codex-setup/);
  } finally { cleanup(w.parent); }
});

test('aw codex-setup: asks first (no answer → nothing runs); --yes runs `codex exec --trust` in the root; aw never writes the config itself', { skip: SKIP }, () => {
  const w = setup();
  try {
    fs.writeFileSync(w.cfg, 'model = "keep-me"\n');
    const before = fs.readFileSync(w.cfg, 'utf8');
    const no = w.aw(['codex-setup', '--workspace', w.wf], { input: 'n\n' });
    assert.equal(no.status, 0, no.stderr);
    assert.match(no.stdout, /Cancelled/);
    assert.ok(!fs.existsSync(w.log), 'codex was not run');
    assert.equal(fs.readFileSync(w.cfg, 'utf8'), before);

    const yes = w.aw(['codex-setup', '--workspace', w.wf, '--yes']);
    assert.equal(yes.status, 0, yes.stderr + yes.stdout);
    const ran = fs.readFileSync(w.log, 'utf8');
    assert.match(ran, new RegExp(`cwd=${w.wf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} args=exec --trust`));
    assert.match(yes.stdout, /Codex saved trust for this folder/);
    assert.match(yes.stdout, /Trust all and continue/);
    assert.ok(fs.readFileSync(w.cfg, 'utf8').startsWith(before), 'the earlier config content is untouched');
    assert.equal(w.audit().counts.codex_untrusted, 0);
    assert.equal(w.audit().counts.codex_hooks_unreviewed, 1);
    // running it again when trusted does not call codex again
    fs.rmSync(w.log);
    const again = w.aw(['codex-setup', '--workspace', w.wf, '--yes']);
    assert.equal(again.status, 0);
    assert.ok(!fs.existsSync(w.log));
    assert.match(again.stdout, /Trust all and continue/);
  } finally { cleanup(w.parent); }
});

test('the intake rules reach Codex without hooks: developer_instructions and AGENTS.md carry them', () => {
  const tpl = path.join(path.dirname(CLI), '..', 'template');
  const cfg = fs.readFileSync(path.join(tpl, '.codex', 'config.toml'), 'utf8');
  const agents = fs.readFileSync(path.join(tpl, 'AGENTS.md'), 'utf8');
  for (const text of [cfg, agents]) {
    assert.match(text, /task_log\.py find/);
    assert.match(text, /createdBy/);
    assert.match(text, /P0/);
  }
});

// ---- 1.11.1: the start-up prompt (init / upgrade) --------------------------------------------------------------
const INIT_NOYES = ['init', 'cx', '__PARENT__', '--lang', 'en', '--tool', 'both', '--no-office', '--no-skills'];
function bare() {
  const w = setup();
  cleanup(path.join(w.parent, 'workspace-cx'));
  fs.rmSync(w.log, { force: true });
  fs.writeFileSync(w.cfg, 'model = "keep-me"\n');
  return w;
}
const initTty = (w, input, env = {}) => w.aw(INIT_NOYES.map((a) => (a === '__PARENT__' ? w.parent : a)), { input, env: { AW_FORCE_TTY: '1', ...env } });

test('init on a terminal: answering yes runs `codex exec --trust`, then opens `codex` with the hint; state re-checked', { skip: SKIP }, () => {
  const w = bare();
  try {
    const r = initTty(w, 'y\n', { FAKE_REVIEW: '1' });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /Set up Codex for this workspace now\? \(trust this folder \+ review the workflow hooks\) \[Y\/n\]/);
    assert.match(r.stdout, /Choose 'Trust all and continue', then type \/quit/);
    assert.match(r.stdout, /Codex: this folder is trusted and its hooks are reviewed/);
    const calls = fs.readFileSync(w.log, 'utf8').trim().split('\n');
    assert.equal(calls.length, 2, calls.join('\n'));
    assert.match(calls[0], /args=exec --trust /);
    assert.match(calls[1], /args=$/, 'the interactive codex has no arguments');
    assert.ok(!calls.join('').includes('dangerously-bypass-hook-trust'));
    assert.ok(fs.readFileSync(w.cfg, 'utf8').startsWith('model = "keep-me"'));
    const manifest = JSON.parse(fs.readFileSync(path.join(w.wf, '.aw', 'manifest.json'), 'utf8'));
    assert.match(manifest.codexHooks, /^[0-9a-f]{64}$/);
  } finally { cleanup(w.parent); }
});

test('init: an empty answer means yes; "n", --yes and a non-terminal never launch anything and print the steps', { skip: SKIP }, () => {
  let w = bare();
  try {
    const enter = initTty(w, '\n');
    assert.match(enter.stdout, /Choose 'Trust all and continue'/);
    assert.match(enter.stdout, /Trusted, but the hook review was not detected/);
  } finally { cleanup(w.parent); }
  w = bare();
  try {
    const no = initTty(w, 'n\n');
    assert.match(no.stdout, /Codex setup is incomplete/);
    assert.match(no.stdout, /1\. Trust the folder: not done/);
    assert.ok(!fs.existsSync(w.log));
    assert.equal(fs.readFileSync(w.cfg, 'utf8'), 'model = "keep-me"\n');
    fs.rmSync(path.join(w.parent, 'workspace-cx'), { recursive: true, force: true });
    const yes = w.aw(INIT_NOYES.map((a) => (a === '__PARENT__' ? w.parent : a)).concat('--yes'), { env: { AW_FORCE_TTY: '1' } });
    assert.match(yes.stdout, /Codex setup is incomplete/);
    assert.ok(!yes.stdout.includes('Set up Codex for this workspace now'));
    fs.rmSync(path.join(w.parent, 'workspace-cx'), { recursive: true, force: true });
    const ci = initTty(w, 'y\n', { CI: '1' });
    assert.ok(!ci.stdout.includes('Set up Codex for this workspace now'));
    fs.rmSync(path.join(w.parent, 'workspace-cx'), { recursive: true, force: true });
    const pipe = w.aw(INIT_NOYES.map((a) => (a === '__PARENT__' ? w.parent : a)), { input: 'y\n' }); // no AW_FORCE_TTY, piped stdin
    assert.ok(!pipe.stdout.includes('Set up Codex for this workspace now'));
    assert.match(pipe.stdout, /Codex setup is incomplete/);
    assert.ok(!fs.existsSync(w.log), 'codex was never run');
    assert.equal(fs.readFileSync(w.cfg, 'utf8'), 'model = "keep-me"\n');
  } finally { cleanup(w.parent); }
});

test('hook review is exact: every registered event needs its own `<root>/.codex/config.toml:<event>:0:0` entry', { skip: SKIP }, () => {
  const w = setup();
  try {
    const cfgToml = fs.readFileSync(path.join(w.wf, '.codex', 'config.toml'), 'utf8');
    assert.deepEqual([...cfgToml.matchAll(/^hooks\.([A-Za-z]+) =/gm)].map((m) => m[1]), ['SessionStart', 'UserPromptSubmit', 'SubagentStart', 'SubagentStop', 'Stop']);
    const trusted = `[projects."${w.wf}"]\ntrust_level = "trusted"\n`;
    const unreviewed = () => w.audit().counts.codex_hooks_unreviewed;
    fs.writeFileSync(w.cfg, trusted + reviewedToml(w.wf));
    assert.equal(unreviewed(), 0);
    assert.equal(w.audit().total, 0);
    fs.writeFileSync(w.cfg, trusted + reviewedToml(w.wf, EVENTS.slice(0, 4)));
    assert.equal(unreviewed(), 1, 'one event missing');
    fs.writeFileSync(w.cfg, trusted + reviewedToml(path.join(w.parent, 'elsewhere')));
    assert.equal(unreviewed(), 1, 'another workspace\'s review does not count');
    fs.writeFileSync(w.cfg, trusted + reviewedToml(w.wf).replace(/:0:0/g, ':1:0'));
    assert.equal(unreviewed(), 1, 'wrong group index');
    fs.writeFileSync(w.cfg, trusted + reviewedToml(`${w.wf}-copy`));
    assert.equal(unreviewed(), 1, 'a root that merely starts with this path does not count');
    fs.writeFileSync(w.cfg, trusted + reviewedToml(w.wf).replace(/trusted_hash = "sha256:abc"/g, ''));
    assert.equal(unreviewed(), 1, 'an entry without trusted_hash is not a review');
    // the realpath of the root counts too (a workspace opened through a symlink; Node keeps the path as given)
    const link = path.join(w.parent, 'link');
    fs.symlinkSync(path.join(w.parent, 'workspace-cx'), link);
    fs.writeFileSync(w.cfg, `[projects."${w.wf}"]\ntrust_level = "trusted"\n` + reviewedToml(w.wf));
    const viaLink = w.aw(['doctor', '--workspace', path.join(link, 'agents-workflow')]);
    assert.match(viaLink.stdout, /trusted and its hooks are reviewed/);
  } finally { cleanup(w.parent); }
});

test('upgrade: no prompt when review is detected; a changed hook block needs a new review (hash in .aw/manifest.json) and asks again', { skip: SKIP }, () => {
  const w = bare();
  try {
    assert.match(initTty(w, 'y\n', { FAKE_REVIEW: '1' }).stdout, /Set up Codex/); // TUI writes the exact entries, hash stored
    fs.rmSync(w.log);
    const UP = ['upgrade', w.wf, '--lang', 'en', '--tool', 'both', '--no-office', '--no-skills', '--no-self-update'];
    const same = w.aw(UP, { input: 'y\n', env: { AW_FORCE_TTY: '1' } });
    assert.equal(same.status, 0, same.stderr);
    assert.ok(!same.stdout.includes('Set up Codex for this workspace now'));
    assert.match(same.stdout, /trusted and its hooks are reviewed/);
    assert.ok(!fs.existsSync(w.log));
    assert.equal(w.audit().total, 0);
    // the hook block changes (as an aw upgrade that touches hooks.* would do): the old review no longer counts
    fs.appendFileSync(path.join(w.wf, '.codex', 'config.toml'), '\nhooks.PreCompact = [{ hooks = [{ type = "command", command = "true" }] }]\n');
    assert.equal(w.audit().counts.codex_hooks_unreviewed, 1);
    const changed = w.aw(UP, { input: 'n\n', env: { AW_FORCE_TTY: '1' } });
    assert.match(changed.stdout, /Set up Codex for this workspace now/);
    assert.ok(!fs.existsSync(w.log), 'answered no');
    // yes: codex opens for the review (the fake writes the entries for every registered event), the hash is recorded
    fs.appendFileSync(w.cfg, reviewedToml(w.wf, ['pre_compact']));
    const yes = w.aw(UP, { input: 'y\n', env: { AW_FORCE_TTY: '1', FAKE_REVIEW: '1' } });
    assert.match(yes.stdout, /Choose 'Trust all and continue'/);
    assert.match(yes.stdout, /trusted and its hooks are reviewed/);
    assert.equal(w.audit().total, 0);
  } finally { cleanup(w.parent); }
});

test('aw codex-setup on a terminal confirms once, trusts, then opens codex for the hook review', { skip: SKIP }, () => {
  const w = setup();
  try {
    fs.writeFileSync(w.cfg, '');
    fs.rmSync(w.log, { force: true });
    const r = w.aw(['codex-setup', '--workspace', w.wf], { input: 'y\n', env: { AW_FORCE_TTY: '1', FAKE_REVIEW: '1' } });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /Choose 'Trust all and continue', then type \/quit/);
    assert.match(r.stdout, /trusted and its hooks are reviewed/);
    assert.equal(fs.readFileSync(w.log, 'utf8').trim().split('\n').length, 2);
  } finally { cleanup(w.parent); }
});

test('hooks changed since the recorded review: reported as hooks_changed (not never-reviewed), remedy is `aw codex-setup`, which re-records the hash', { skip: SKIP }, () => {
  const w = setup();
  try {
    fs.writeFileSync(w.cfg, `[projects."${w.wf}"]\ntrust_level = "trusted"\n${reviewedToml(w.wf)}`);
    assert.equal(w.audit().total, 0);
    const manifest = path.join(w.wf, '.aw', 'manifest.json');
    const m = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    fs.writeFileSync(manifest, JSON.stringify({ ...m, codexHooks: 'f'.repeat(64) }, null, 2));
    const a = w.audit();
    assert.equal(a.counts.codex_hooks_changed, 1);
    assert.equal(a.counts.codex_hooks_unreviewed, 0, 'distinct from never reviewed');
    assert.match(a.findings[0].detail, /aw codex-setup/);
    const doc = w.aw(['doctor', '--workspace', w.wf]);
    assert.match(doc.stdout, /aw changed the hooks since your last review — run `aw codex-setup`/);
    // aw codex-setup opens codex for the review and re-records the hash afterwards
    fs.rmSync(w.log, { force: true });
    const r = w.aw(['codex-setup', '--workspace', w.wf], { input: 'y\n', env: { AW_FORCE_TTY: '1', FAKE_REVIEW: '1' } });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /Choose 'Trust all and continue'/);
    assert.match(r.stdout, /trusted and its hooks are reviewed/);
    assert.equal(w.audit().total, 0);
    assert.notEqual(JSON.parse(fs.readFileSync(manifest, 'utf8')).codexHooks, 'f'.repeat(64));
  } finally { cleanup(w.parent); }
});

test('aw codex-setup on a workspace that does not use Codex exits early and never runs codex', { skip: SKIP }, () => {
  const w = setup();
  try {
    fs.renameSync(path.join(w.wf, 'AGENTS.md'), path.join(w.wf, 'AGENTS.md.off')); // Claude-only: no AGENTS.md
    for (const args of [['codex-setup', '--workspace', w.wf, '--yes'], ['codex-setup', '--workspace', w.wf]]) {
      const r = w.aw(args, { input: 'y\n', env: { AW_FORCE_TTY: '1' } });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /does not use Codex/);
      assert.match(r.stdout, /codex was not run/);
    }
    assert.ok(!fs.existsSync(w.log), 'codex was never run (not even --version)');
    assert.ok(!fs.existsSync(w.cfg) || !fs.readFileSync(w.cfg, 'utf8').includes('trust_level'));
  } finally { cleanup(w.parent); }
});

test('trust is recognised in the dotted form projects."<path>".trust_level too (audit and doctor agree)', { skip: SKIP }, () => {
  const w = setup();
  try {
    fs.writeFileSync(w.cfg, `projects."${w.wf}".trust_level = "trusted"\n${reviewedToml(w.wf)}`);
    assert.equal(w.audit().total, 0);
    assert.match(w.aw(['doctor', '--workspace', w.wf]).stdout, /trusted and its hooks are reviewed/);
    fs.writeFileSync(w.cfg, `projects."${w.wf}".trust_level = "untrusted"\n`);
    assert.equal(w.audit().counts.codex_untrusted, 1);
    assert.match(w.aw(['doctor', '--workspace', w.wf]).stdout, /1\. Trust the folder: not done/);
  } finally { cleanup(w.parent); }
});

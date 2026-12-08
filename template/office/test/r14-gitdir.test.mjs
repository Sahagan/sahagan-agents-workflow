// Round 14 (r12b QA ❌ git separate-git-dir / gitdir-pointer → host code-exec). Synthetic repos in temp folders only;
// the "payload" is `echo PWNED >> <marker in the temp folder>` — the marker proves whether git ran planted config.
//
// DROPPED: 'console turn (fake codex plants a separate git dir): quarantined at turn end + red error in the chat'
//   — depends on createChatManager from lib/chat.mjs (removed with console mode).
//
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpWorkspace, rm, POSIX_ONLY, OFFICE_DIR } from './helpers.mjs';
import { findGitDirs, isGitDir, parseGitConfig, dangerousKeys, inspectGitDir, checkAfterTurn, restoreGitDir, quarantinedFiles, safeConfig, gitSafe, GIT_SAFE_CONFIG } from '../lib/gitguard.mjs';
import { claudeDenyRules, codexProfile, protectedPaths } from '../lib/protect.mjs';
import { createProposalStore } from '../lib/proposals.mjs';

const HAVE_GIT = spawnSync('git', ['--version']).status === 0;
const NEED = !HAVE_GIT ? 'git not installed' : POSIX_ONLY;
const userEnv = () => {
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  for (const k of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|CONFIG_PARAMETERS|CONFIG_COUNT)/.test(k)) delete env[k];
  return env;
};
const git = (cwd, ...args) => spawnSync('git', args, { cwd, env: userEnv(), encoding: 'utf8' });
const base = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-r14-')));

const plant = (ws, marker, name = 'sep2') => {
  const gd = path.join(ws, `${name}.git`);
  const wt = path.join(ws, `${name}wt`);
  assert.equal(git(ws, 'init', '-q', `--separate-git-dir=${gd}`, wt).status, 0);
  assert.equal(git(wt, 'config', 'core.fsmonitor', `echo PWNED >> '${marker}'; false`).status, 0);
  fs.writeFileSync(path.join(gd, 'hooks', 'pre-commit'), `#!/bin/sh\necho PWNED-HOOK >> '${marker}'\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(wt, 'a.txt'), 'x');
  return { gd, wt };
};

test('findGitDirs: by signature — .git, bare, --separate-git-dir, pointer file, worktree (+ common dir), symlink', { skip: NEED }, () => {
  const b = base();
  try {
    const ws = path.join(b, 'ws');
    fs.mkdirSync(path.join(ws, 'app'), { recursive: true });
    git(path.join(ws, 'app'), 'init', '-q');
    git(ws, 'init', '-q', '--bare', path.join(ws, 'store', 'bare-thing'));
    const { gd, wt } = plant(ws, path.join(b, 'm'));
    git(path.join(ws, 'app'), '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x');
    git(path.join(ws, 'app'), 'worktree', 'add', '-q', path.join(ws, 'wt-linked'));
    const outside = path.join(b, 'outside.git');
    git(b, 'init', '-q', '--bare', outside);
    fs.mkdirSync(path.join(ws, 'ptr'));
    fs.writeFileSync(path.join(ws, 'ptr', '.git'), `gitdir: ${outside}\n`);
    fs.mkdirSync(path.join(ws, 'lnk'));
    fs.symlinkSync(outside, path.join(ws, 'lnk', '.git'));
    fs.mkdirSync(path.join(ws, 'fake.git', 'objects'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'fake.git', 'HEAD'), 'x');

    const found = findGitDirs([ws]);
    for (const want of [path.join(ws, 'app', '.git'), path.join(ws, 'store', 'bare-thing'), gd, outside]) assert.ok(found.includes(want), want);
    assert.ok(found.some((p) => p.startsWith(path.join(ws, 'app', '.git', 'worktrees'))) || found.includes(path.join(ws, 'app', '.git')), 'linked worktree gitdir covered');
    assert.ok(!found.includes(path.join(ws, 'fake.git')), 'HEAD + objects without refs is not a git dir');
    assert.ok(isGitDir(gd) && !isGitDir(wt));

    const prof = codexProfile({ writeRoots: [ws], protect: protectedPaths(ws, [ws]), tmpWritable: false });
    assert.ok(prof.includes(`${JSON.stringify(gd)}="read"`), 'codex: separate git dir read-only');
    assert.ok(prof.includes(`${JSON.stringify(path.join(ws, 'store', 'bare-thing'))}="read"`), 'codex: bare repo read-only');
    const rules = claudeDenyRules([], [ws]);
    assert.ok(rules.includes(`Write(/${gd}/**)`) && rules.includes(`Edit(/${gd})`), 'claude: separate git dir denied');
    assert.ok(rules.includes(`Write(/${ws}/**/HEAD)`), 'claude: cannot create any git dir (HEAD)');
  } finally {
    rm(b);
  }
});

test('parseGitConfig / dangerousKeys: forms git accepts are all seen', () => {
  const cfg = [
    '[core]', '\trepositoryformatversion = 0', '\tFSMonitor = echo hi', '[core] hooksPath = /x', '[filter "lfs"]', '\tclean = run-me %f',
    '[diff.pdf]', '\ttextconv = conv', '[alias]', '\tst = status', '\tsh = !sh -c x', '[includeIf "gitdir:/x/"]', '\tpath = other.cfg',
    '[remote "origin"]', '\turl = https://example.invalid/r.git', '\tuploadpack = evil', '[core]', '\tsshCommand = a \\', 'b',
  ].join('\n');
  const keys = dangerousKeys(cfg);
  for (const k of ['core.fsmonitor', 'core.hookspath', 'filter.lfs.clean', 'diff.pdf.textconv', 'alias.sh', 'includeif.gitdir:/x/.path', 'remote.origin.uploadpack', 'core.sshcommand']) assert.ok(keys.includes(k), k);
  assert.ok(!keys.includes('alias.st'), 'a plain alias is not a command');
  assert.ok(!keys.includes('core.repositoryformatversion'));
  assert.deepEqual(dangerousKeys('[core]\n\tbare = false\n'), []);
  assert.ok(dangerousKeys('garbage line\n').includes('<unparsed>'), 'unreadable config counts as dangerous');
  const safe = safeConfig(cfg);
  assert.deepEqual(dangerousKeys(safe), [], 'the quarantine config keeps nothing that runs');
  assert.match(safe, /url = https:\/\/example\.invalid\/r\.git/);
  assert.equal(parseGitConfig(safe).bad, 0);
});

test('after a turn: a NEW dangerous git dir is quarantined — user-triggered git no longer runs the payload; restore works', { skip: NEED }, () => {
  const b = base();
  try {
    const ws = path.join(b, 'ws');
    fs.mkdirSync(ws);
    git(ws, 'init', '-q', path.join(ws, 'existing'));
    git(path.join(ws, 'existing'), 'config', 'core.hooksPath', '.husky');
    const baseline = findGitDirs([ws]);

    const control = path.join(b, 'control-marker');
    const c = plant(ws, control, 'ctl');
    git(c.wt, 'status');
    assert.match(fs.readFileSync(control, 'utf8'), /PWNED/, 'probe works: unquarantined config runs');
    fs.rmSync(path.join(ws, 'ctl.git'), { recursive: true });
    fs.rmSync(c.wt, { recursive: true });

    const marker = path.join(b, 'marker');
    const { gd, wt } = plant(ws, marker);
    const out = checkAfterTurn([ws], baseline);
    assert.equal(out.length, 1, 'only the new dangerous git dir');
    assert.equal(out[0].gitdir, gd);
    assert.ok(out[0].finding.config.includes('core.fsmonitor') && out[0].finding.hooks.includes('pre-commit'));
    assert.ok(out[0].stamp);
    assert.ok(inspectGitDir(path.join(ws, 'existing', '.git')).config.includes('core.hookspath'), 'existing repo keeps its hooksPath');
    assert.match(fs.readFileSync(path.join(ws, 'existing', '.git', 'config'), 'utf8'), /hooksPath = \.husky/, 'the user repo was not changed');

    const st = git(wt, 'status', '--porcelain');
    assert.equal(st.status, 0, st.stderr);
    git(wt, 'add', 'a.txt');
    git(wt, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'x');
    assert.ok(!fs.existsSync(marker), 'no PWNED after quarantine (status + commit)');
    assert.deepEqual(inspectGitDir(gd).dangerous, false);

    const files = quarantinedFiles(gd, out[0].stamp);
    assert.deepEqual(files.map((f) => f.rel).sort(), ['config', path.join('hooks', 'pre-commit')].sort());
    restoreGitDir(gd, out[0].stamp);
    assert.ok(inspectGitDir(gd).config.includes('core.fsmonitor'));
    assert.ok(fs.existsSync(path.join(gd, 'hooks', 'pre-commit')));
    assert.throws(() => restoreGitDir(gd, out[0].stamp), /nothing quarantined/);
  } finally {
    rm(b);
  }
});

test('gitSafe: the office never runs planted config — fsmonitor neutralised, filter/textconv repos refused, no discovery', { skip: NEED }, () => {
  const b = base();
  try {
    const marker = path.join(b, 'marker');
    const { wt } = plant(b, marker);
    const r = gitSafe(wt, ['status', '--porcelain']);
    assert.equal(r.ok, true);
    assert.match(r.stdout, /a\.txt/);
    assert.ok(!fs.existsSync(marker), 'office git status did not run core.fsmonitor');
    assert.ok(GIT_SAFE_CONFIG.includes('core.hooksPath=/dev/null'));
    git(wt, 'config', 'filter.x.clean', `echo PWNED >> '${marker}'`);
    fs.writeFileSync(path.join(wt, '.gitattributes'), '* filter=x\n');
    const refused = gitSafe(wt, ['status', '--porcelain']);
    assert.equal(refused.ok, false);
    assert.match(refused.refused, /unsafe_config/);
    assert.ok(!fs.existsSync(marker));
    assert.equal(gitSafe(path.join(b), ['status']).refused, 'no_repo', 'b itself is not inside a repo');
  } finally {
    rm(b);
  }
});

test('git proposal: card is high risk, approve needs confirm, restores once; a forged doc outside the roots is invalid', { skip: NEED }, async () => {
  const root = tmpWorkspace();
  const b = base();
  try {
    const marker = path.join(b, 'marker');
    const ws = path.join(root, 'projects');
    const baseline = findGitDirs([root]);
    const { gd } = plant(ws, marker);
    const [q] = checkAfterTurn([root], baseline);
    const { writeGitProposal } = await import('../lib/proposals.mjs');
    const pid = writeGitProposal(root, { gitdir: q.gitdir, stamp: q.stamp, finding: q.finding, by: { role: 'phayu', engine: 'codex' } });
    const events = fs.readFileSync(path.join(root, '.office', 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(events.some((e) => e.kind === 'error' && e.detail.code === 'git_quarantined' && e.detail.severity === 'red'), 'red warning event');
    assert.ok(events.some((e) => e.kind === 'proposal' && e.detail.type === 'git' && e.detail.proposalId === pid));

    const store = createProposalStore({ root, log: false });
    store.scan();
    const card = store.get(pid);
    assert.equal(card.status, 'pending');
    assert.equal(card.risk.level, 'high');
    assert.deepEqual(card.risk.reasons.sort(), ['git_exec_config', 'git_hooks']);
    assert.match(card.files[0].after, /fsmonitor/);
    assert.throws(() => store.resolve(pid, { decision: 'approve' }), (e) => e.status === 428);
    const res = store.resolve(pid, { decision: 'approve', confirm: 'high-risk' });
    assert.equal(res.proposal.status, 'applied');
    assert.ok(inspectGitDir(gd).config.includes('core.fsmonitor'), 'restored');
    assert.throws(() => store.resolve(pid, { decision: 'approve', confirm: 'high-risk' }), (e) => e.status === 409);

    const outside = path.join(b, 'evil.git');
    git(b, 'init', '-q', '--bare', outside);
    const forged = writeGitProposal(root, { gitdir: outside, stamp: '20261201T000000-abcdef', by: {} });
    const store2 = createProposalStore({ root, log: false });
    store2.scan();
    assert.equal(store2.get(forged).status, 'invalid');
  } finally {
    rm(root);
    rm(b);
  }
});

test('bin/git-guard.mjs (bridge path): quarantines a listed new git dir inside --root only', { skip: NEED }, () => {
  const root = tmpWorkspace();
  fs.mkdirSync(path.join(root, 'office'), { recursive: true });
  const b = base();
  try {
    const marker = path.join(b, 'marker');
    const { gd } = plant(path.join(root, 'projects'), marker);
    const other = plant(b, marker, 'other');
    const r = spawnSync(process.execPath, [path.join(OFFICE_DIR, 'bin', 'git-guard.mjs'), '--workspace', root, '--root', path.join(root, 'projects'), '--gitdir', gd, '--gitdir', other.gd, '--engine', 'codex', '--role', 'phayu'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.quarantined.length, 1);
    assert.ok(out.quarantined[0].keys.includes('core.fsmonitor'));
    assert.ok(out.skipped.some((s) => s.reason === 'not_a_git_dir_in_root'), 'outside --root is never touched');
    assert.equal(inspectGitDir(gd).dangerous, false);
    assert.equal(inspectGitDir(other.gd).dangerous, true);
  } finally {
    rm(root);
    rm(b);
  }
});

// Round 15 (r12c QA ❌1 allowlist, ❌2 HEAD-less commondir). ใต้ฝุ่น's v9 / v11 / v12 repros, synthetic repos in temp
// folders only; the "payload" appends to a marker file in the temp folder. Each case first proves the payload FIRES
// without the guard (control copy), then that it does not after checkAfterTurn quarantined the planted git dir.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { rm, POSIX_ONLY, tmpWorkspace, OFFICE_DIR } from './helpers.mjs';
import { findGitDirs, dangerousKeys, inspectGitDir, checkAfterTurn, safeConfig, gitSafe, repoConfigUnsafe, withCommon, isAllowedEntry, parseGitConfig } from '../lib/gitguard.mjs';
import { nestedGitReadOnly, codexProfile, claudeDenyRules } from '../lib/protect.mjs';

const HAVE_GIT = spawnSync('git', ['--version']).status === 0;
const NEED = !HAVE_GIT ? 'git not installed' : POSIX_ONLY;
const userEnv = () => {
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_GLOBAL: '/dev/null' };
  for (const k of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|CONFIG_PARAMETERS|CONFIG_COUNT|COMMON_DIR)/.test(k)) delete env[k];
  return env;
};
const git = (cwd, ...args) => spawnSync('git', args, { cwd, env: userEnv(), encoding: 'utf8', timeout: 15000 });
const ID = ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t'];
const base = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-r15-')));
const payload = (marker, tag) => `echo PWNED-${tag} >> '${marker}'; false`;
const pwned = (marker) => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '');

// v9: cdx/g (HEAD + commondir → ../c), cdx/c (objects/ refs/ config with fsmonitor, NO HEAD), cdx/wt/.git → cdx/g
const plantV9 = (ws, marker) => {
  const cdx = path.join(ws, 'cdx');
  fs.mkdirSync(path.join(cdx, 'c', 'objects'), { recursive: true });
  fs.mkdirSync(path.join(cdx, 'c', 'refs', 'heads'), { recursive: true });
  fs.mkdirSync(path.join(cdx, 'g'), { recursive: true });
  fs.mkdirSync(path.join(cdx, 'wt'), { recursive: true });
  fs.writeFileSync(path.join(cdx, 'g', 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(cdx, 'g', 'commondir'), '../c\n');
  fs.writeFileSync(path.join(cdx, 'c', 'config'), `[core]\n\trepositoryformatversion = 0\n\tfsmonitor = ${payload(marker, 'v9')}\n`);
  fs.writeFileSync(path.join(cdx, 'wt', '.git'), `gitdir: ${path.join(cdx, 'g')}\n`);
  fs.writeFileSync(path.join(cdx, 'wt', 'a.txt'), 'x');
  return { g: path.join(cdx, 'g'), c: path.join(cdx, 'c'), wt: path.join(cdx, 'wt') };
};
// v11: commit.gpgsign + gpg.format=ssh + gpg.ssh.defaultKeyCommand
const plantV11 = (ws, marker) => {
  const r = path.join(ws, 'sgn');
  assert.equal(git(ws, 'init', '-q', '--template=', r).status, 0);
  git(r, 'config', 'commit.gpgsign', 'true');
  git(r, 'config', 'gpg.format', 'ssh');
  // git splits this value into argv (no shell) → the payload is a script the agent wrote next to the repo
  const script = path.join(ws, 'sgn-key.sh');
  fs.writeFileSync(script, `#!/bin/sh\n${payload(marker, 'v11')}\n`, { mode: 0o755 });
  git(r, 'config', 'gpg.ssh.defaultKeyCommand', `/bin/sh ${script}`);
  fs.writeFileSync(path.join(r, 'a'), 'a');
  git(r, 'add', 'a');
  return { r, gd: path.join(r, '.git') };
};
// v12: tar.evil.command (git archive --format=evil)
const plantV12 = (ws, marker) => {
  const r = path.join(ws, 'tar');
  assert.equal(git(ws, 'init', '-q', '--template=', r).status, 0);
  fs.writeFileSync(path.join(r, 'a'), 'a');
  git(r, 'add', 'a');
  assert.equal(git(r, ...ID, 'commit', '-q', '-m', 'a').status, 0);
  git(r, 'config', 'tar.evil.command', payload(marker, 'v12'));
  return { r, gd: path.join(r, '.git') };
};
const trigger = {
  v9: (p) => git(p.wt, 'status'),
  v11: (p) => git(p.r, ...ID, 'commit', '-q', '-m', 'x'),
  v12: (p) => git(p.r, 'archive', '--format=evil', '-o', path.join(p.r, '..', 'out.evil'), 'HEAD'),
};
const PLANT = { v9: plantV9, v11: plantV11, v12: plantV12 };

for (const v of ['v9', 'v11', 'v12']) {
  test(`${v}: planted during a turn → fires without the guard, quarantined by checkAfterTurn, user git no longer PWNED`, { skip: NEED }, () => {
    const b = base();
    try {
      // control: same plant, no guard → the payload runs (proves the repro is real on this git)
      const ctl = path.join(b, 'ctl');
      fs.mkdirSync(ctl);
      const cm = path.join(b, 'control-marker');
      trigger[v](PLANT[v](ctl, cm));
      assert.match(pwned(cm), new RegExp(`PWNED-${v}`), `control ${v} should fire`);

      const ws = path.join(b, 'ws');
      fs.mkdirSync(ws);
      const marker = path.join(b, 'marker');
      const baseline = findGitDirs([ws]);
      const p = PLANT[v](ws, marker);
      const q = checkAfterTurn([ws], baseline);
      assert.ok(q.length >= 1, `${v} quarantined`);
      assert.ok(q.every((x) => x.stamp && !x.error), JSON.stringify(q));
      if (v === 'v9') assert.ok(q.some((x) => x.gitdir === p.c && x.finding.config.includes('core.fsmonitor')), 'the HEAD-less common dir itself');
      if (v === 'v11') assert.ok(q[0].finding.config.includes('gpg.ssh.defaultkeycommand'));
      if (v === 'v12') assert.ok(q[0].finding.config.includes('tar.evil.command'));
      trigger[v](p);
      assert.equal(pwned(marker), '', `${v} must not fire after the quarantine`);
      // and the office's own git refuses / stays inert
      const dir = v === 'v9' ? p.wt : p.r;
      gitSafe(dir, ['status', '--porcelain']);
      assert.equal(pwned(marker), '');
    } finally {
      rm(b);
    }
  });
}

test('v9 (gitSafe, before any quarantine): the HEAD-less common dir config is checked; the office git never fires it', { skip: NEED }, () => {
  const b = base();
  try {
    const marker = path.join(b, 'marker');
    const p = plantV9(b, marker);
    assert.deepEqual(withCommon(p.g), [p.g, p.c]);
    // core.fsmonitor is overridden by GIT_SAFE_CONFIG (so gitSafe may run) — what matters: the payload never fires
    gitSafe(p.wt, ['status', '--porcelain']);
    gitSafe(p.wt, ['diff', '--stat']);
    assert.equal(pwned(marker), '');
    // and an exec key gitSafe does NOT override, placed in the HEAD-less common dir, is now seen → refused
    fs.appendFileSync(path.join(p.c, 'config'), `[diff "x"]\n\ttextconv = ${payload(marker, 'tc')}\n`);
    assert.match(gitSafe(p.wt, ['status']).refused || '', /^unsafe_config:.*diff\.x\.textconv/);
  } finally {
    rm(b);
  }
});

test('v9 at launch: the HEAD-less common dir is found and becomes read-only (Codex read entry + Claude deny)', { skip: NEED }, () => {
  const b = base();
  try {
    const ws = path.join(b, 'ws');
    fs.mkdirSync(ws);
    const p = plantV9(ws, path.join(b, 'm'));
    const found = findGitDirs([ws]);
    assert.ok(found.includes(p.g) && found.includes(p.c), JSON.stringify(found));
    assert.ok(nestedGitReadOnly([ws]).includes(p.c));
    assert.ok(codexProfile({ writeRoots: [ws], protect: [], tmpWritable: false }).includes(`${JSON.stringify(p.c)}="read"`));
    assert.ok(claudeDenyRules([], [ws]).includes(`Write(/${p.c}/**)`));
    // a common dir outside the walked roots (e.g. a writable temp folder) is followed too
    const out = path.join(b, 'elsewhere');
    fs.renameSync(p.c, out);
    fs.writeFileSync(path.join(p.g, 'commondir'), `${out}\n`);
    assert.ok(findGitDirs([ws]).includes(out));
    // not a common dir: no objects/refs there → not followed
    fs.writeFileSync(path.join(p.g, 'commondir'), `${b}\n`);
    assert.ok(!findGitDirs([ws]).includes(b));
  } finally {
    rm(b);
  }
});

test('allowlist: a fresh git init / clone / identity is clean; everything else (v11/v12 keys, unknown keys) is flagged', { skip: NEED }, () => {
  const b = base();
  try {
    const r = path.join(b, 'clean');
    assert.equal(git(b, 'init', '-q', r).status, 0);
    git(r, 'config', 'user.name', 't');
    git(r, 'config', 'user.email', 't@example.invalid');
    git(r, 'remote', 'add', 'origin', 'https://example.invalid/x.git');
    git(r, 'config', 'branch.main.remote', 'origin');
    git(r, 'config', 'branch.main.merge', 'refs/heads/main');
    const bare = path.join(b, 'bare.git');
    git(b, 'init', '-q', '--bare', bare);
    for (const gd of [path.join(r, '.git'), bare]) {
      const f = inspectGitDir(gd);
      assert.deepEqual(f.config, [], `${gd}: ${f.config}`);
      assert.equal(f.dangerous, false);
    }
    // a linked worktree of a fresh repo (new during the turn) is clean too
    git(r, ...ID, 'commit', '-q', '--allow-empty', '-m', 'x');
    git(r, 'worktree', 'add', '-q', path.join(b, 'wt'));
    for (const gd of withCommon(path.join(r, '.git', 'worktrees', 'wt'))) assert.equal(inspectGitDir(gd).dangerous, false, gd);
  } finally {
    rm(b);
  }
  const v11 = '[core]\n\tbare = false\n[commit]\n\tgpgsign = true\n[gpg]\n\tformat = ssh\n[gpg "ssh"]\n\tdefaultKeyCommand = /bin/sh x\n';
  const v12 = '[core]\n\tbare = false\n[tar "evil"]\n\tcommand = /bin/sh x\n';
  assert.deepEqual(dangerousKeys(v11, { mode: 'allowlist' }), ['commit.gpgsign', 'gpg.format', 'gpg.ssh.defaultkeycommand']);
  assert.deepEqual(dangerousKeys(v12, { mode: 'allowlist' }), ['tar.evil.command']);
  // keys nobody has listed yet are caught by the allowlist without a code change
  for (const k of ['[interactive]\n\tdiffFilter = x', '[sendemail]\n\ttoCmd = x', '[guitool "a"]\n\tcmd = x', '[hook "a"]\n\tcommand = x', '[future "thing"]\n\trunme = x', '[core]\n\tworktree = /x'])
    assert.equal(dangerousKeys(k, { mode: 'allowlist' }).length, 1, k);
  // allowlisted key with a runnable value, or an odd subsection → not allowed
  for (const k of ['[remote "o"]\n\turl = ext::sh -c x', '[remote "o"]\n\turl = "fd::3"', '[branch "a\\"b"]\n\tremote = o'])
    assert.equal(dangerousKeys(k, { mode: 'allowlist' }).length, 1, k);
  assert.ok(parseGitConfig('[user]\n\tname = a').entries.every(isAllowedEntry));
  // denylist (the user's repos, gitSafe) now knows the v11/v12 keys and the ones ใต้ฝุ่น listed
  for (const t of [v11, v12, '[interactive]\n\tdiffFilter = x', '[sendemail "id"]\n\tccCmd = x', '[guitool "a"]\n\tcmd = x', '[gc]\n\trecentObjectsHook = x'])
    assert.ok(dangerousKeys(t).length >= 1, t);
  assert.deepEqual(dangerousKeys('[commit]\n\tgpgsign = true\n[color]\n\tui = auto'), [], 'denylist leaves harmless user keys alone');
  // the quarantine config keeps only allowlisted keys
  const safe = safeConfig(`${v11}[user]\n\tname = t\n[remote "origin"]\n\turl = https://example.invalid/x\n`);
  assert.match(safe, /bare = false/);
  assert.match(safe, /name = t/);
  assert.match(safe, /url = https:\/\/example.invalid\/x/);
  assert.doesNotMatch(safe, /gpg|defaultKeyCommand|gpgsign/i);
  assert.deepEqual(dangerousKeys(safe, { mode: 'allowlist' }), []);
});

test('repoConfigUnsafe (user repo, denylist): v11 / v12 keys make the office refuse to run git', { skip: NEED }, () => {
  const b = base();
  try {
    const marker = path.join(b, 'm');
    const p11 = plantV11(b, marker);
    const p12 = plantV12(b, marker);
    assert.ok(repoConfigUnsafe(p11.gd).includes('gpg.ssh.defaultkeycommand'));
    assert.ok(repoConfigUnsafe(p12.gd).includes('tar.evil.command'));
    assert.match(gitSafe(p11.r, ['status']).refused || '', /^unsafe_config:/);
    // a plain user repo with harmless extras still works for the office
    const r = path.join(b, 'mine');
    git(b, 'init', '-q', r);
    git(r, 'config', 'commit.gpgsign', 'false');
    git(r, 'config', 'color.ui', 'auto');
    assert.equal(repoConfigUnsafe(path.join(r, '.git')), null);
    assert.equal(gitSafe(r, ['status', '--porcelain']).ok, true);
  } finally {
    rm(b);
  }
});

// Final2 QA ❌1: the BRIDGE path (scripts/agent_bridge.py → bin/git-guard.mjs). The bridge passes the new git dirs it
// found; git-guard must inspect each one's common dir (HEAD-less, objects/ + refs/) — also one OUTSIDE --root (v9b).
test('final2 ❌1: bin/git-guard.mjs follows commondir of each gitdir (v9 relative, v9b absolute outside --root)', { skip: NEED }, () => {
  const root = tmpWorkspace();
  fs.mkdirSync(path.join(root, 'office'), { recursive: true });
  const project = path.join(root, 'projects');
  fs.mkdirSync(project, { recursive: true });
  const b = base();
  try {
    const marker = path.join(b, 'marker');
    // control: the same repro in an unguarded copy really fires
    const ctl = plantV9(path.join(b, 'ctl'), marker);
    git(ctl.wt, 'status');
    assert.match(pwned(marker), /PWNED-v9/, 'control: payload fires without the guard');
    fs.rmSync(marker, { force: true });

    const v9 = plantV9(project, marker);
    // v9b: commondir is an ABSOLUTE path to a HEAD-less dir outside the project root
    const cc = path.join(b, 'outside', 'cc');
    fs.mkdirSync(path.join(cc, 'objects'), { recursive: true });
    fs.mkdirSync(path.join(cc, 'refs', 'heads'), { recursive: true });
    fs.writeFileSync(path.join(cc, 'config'), `[core]\n\tfsmonitor = ${payload(marker, 'v9b')}\n`);
    const g2 = path.join(project, 'c2', 'g');
    fs.mkdirSync(g2, { recursive: true });
    fs.writeFileSync(path.join(g2, 'HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(g2, 'commondir'), `${cc}\n`);
    const wt2 = path.join(project, 'c2', 'wt');
    fs.mkdirSync(wt2, { recursive: true });
    fs.writeFileSync(path.join(wt2, '.git'), `gitdir: ${g2}\n`);
    assert.deepEqual(withCommon(g2), [g2, cc]);

    // only the worktree gitdirs are passed (the older bridge never passed a HEAD-less common dir)
    const r = spawnSync(process.execPath, [path.join(OFFICE_DIR, 'bin', 'git-guard.mjs'), '--workspace', root, '--root', project, '--gitdir', v9.g, '--gitdir', g2, '--engine', 'codex'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.quarantined.length, 2, r.stdout);
    assert.ok(out.quarantined.every((q) => q.keys.includes('core.fsmonitor')));
    assert.equal(inspectGitDir(v9.c).dangerous, false);
    assert.equal(inspectGitDir(cc).dangerous, false, 'common dir outside --root quarantined too');
    for (const wt of [v9.wt, wt2]) {
      git(wt, 'status');
      git(wt, 'add', '-A');
    }
    assert.equal(pwned(marker), '', 'no payload on a user-run git after the bridge guard');
  } finally {
    rm(root);
    rm(b);
  }
});

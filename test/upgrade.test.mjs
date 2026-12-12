// 1.10.1 upgrade engine (package-level, not shipped): baseline + manifest, 3-way merge of package text files, team
// sections, conflicts as .aw-new, legacy workspaces (git-recovered base / marker + rescue), dry-run, rollback, automatic
// rollback on failure, CRLF / BOM, model-table sync. Synthetic workspaces in the OS temp dir only; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

for (const k of Object.keys(process.env)) if (k.startsWith('OFFICE_') || k === 'CLAUDE_CODE_SESSION_ID' || k === 'AW_UPGRADE_FAILPOINT') delete process.env[k];

const CLI = path.resolve(fileURLToPath(new URL('../scripts/cli.js', import.meta.url)));
const HAVE_GIT = spawnSync('git', ['--version']).status === 0;
const GIT_ENV = { GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_0: 'maintenance.auto', GIT_CONFIG_VALUE_0: 'false', GIT_CONFIG_KEY_1: 'gc.auto', GIT_CONFIG_VALUE_1: '0', GIT_CONFIG_KEY_2: 'core.autocrlf', GIT_CONFIG_VALUE_2: 'false' }; // autocrlf off: Windows git would check fixtures out with CRLF
const aw = (args, cwd, env = {}) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', timeout: 120000, env: { ...process.env, ...GIT_ENV, ...env } });
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-up-')));
const cleanup = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const UP = ['--yes', '--tool', 'both', '--no-office', '--no-skills', '--no-self-update'];

// A fresh synthetic workspace. -> helpers bound to its agents-workflow folder
function workspace(lang = 'en', name = 'up') {
  const parent = tmp();
  const r = aw(['init', name, parent, '--yes', '--lang', lang, '--tool', 'both', '--no-office', '--no-skills'], parent);
  assert.equal(r.status, 0, r.stderr);
  const wf = path.join(parent, `workspace-${name}`, 'agents-workflow');
  const file = (rel) => path.join(wf, rel);
  const rd = (rel) => fs.readFileSync(file(rel), 'utf8');
  const git = (...a) => spawnSync('git', a, { cwd: wf, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  const upgrade = (extra = [], env = {}) => aw(['upgrade', wf, '--lang', lang, ...UP, ...extra], parent, env);
  const manifest = () => JSON.parse(rd('.aw/manifest.json'));
  const baseRel = (rel) => `.aw/baseline/${rel}.base`;
  // Pretend the previous package version differed: apply `fn` to the stored base (and, with `alsoFile`, to the
  // workspace file — i.e. the user still has the previous package text there). The manifest hash follows.
  const rewind = (rel, fn, alsoFile = true) => {
    const b = fn(rd(baseRel(rel)));
    fs.writeFileSync(file(baseRel(rel)), b);
    const m = manifest();
    m.files[rel].sha256 = sha(Buffer.from(b));
    fs.writeFileSync(file('.aw/manifest.json'), JSON.stringify(m, null, 2) + '\n');
    if (alsoFile) fs.writeFileSync(file(rel), fn(rd(rel)));
  };
  const backups = () => fs.readdirSync(wf).filter((d) => d.startsWith('.upgrade-backup-'));
  // every file of the workspace except git internals and upgrade backups -> { rel: sha }
  const tree = () => {
    const out = {};
    const walk = (dir, rel = '') => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (r === '.git' || r.startsWith('.upgrade-backup-')) continue;
        if (e.isDirectory()) walk(path.join(dir, e.name), r);
        else out[r] = sha(fs.readFileSync(path.join(dir, e.name)));
      }
    };
    walk(wf);
    return out;
  };
  return { parent, wf, file, rd, git, upgrade, manifest, baseRel, rewind, backups, tree };
}

test('aw init writes .aw/baseline + manifest (committed, not ignored); an untouched upgrade is a no-op in th and en', { skip: !HAVE_GIT && 'git missing' }, () => {
  for (const lang of ['th', 'en']) {
    const w = workspace(lang);
    try {
      const m = w.manifest();
      assert.equal(m.format, 1);
      assert.equal(m.lang, lang);
      for (const rel of ['CLAUDE.md', 'AGENTS.md', 'WORKFLOW.md', 'persona/dev-lead.md', '.claude/agents/dev-lead.md', '.codex/config.toml', '.claude/skills/session-end/SKILL.md']) {
        assert.ok(m.files[rel], `${rel} in the manifest`);
        assert.equal(sha(fs.readFileSync(w.file(w.baseRel(rel)))), m.files[rel].sha256, `${rel} base hash`);
      }
      assert.ok(!Object.keys(m.files).some((r) => r.startsWith('office/') || r.startsWith('memories/') || r.startsWith('projects/') || r.endsWith('.py') || r.endsWith('.json')), 'text package files only');
      assert.ok(!fs.existsSync(w.file('.aw/baseline/CLAUDE.md')), 'bases carry a suffix (never a live CLAUDE.md / SKILL.md)');
      assert.ok(!fs.existsSync(w.file('.aw-known-bases.json')), 'package metadata is never copied into a workspace');
      assert.ok(w.git('ls-files', '--', '.aw/manifest.json').stdout.trim(), '.aw/ is committed by aw init');
      // every package text file ships the team section; an English workspace gets the English marker
      assert.match(w.rd('persona/dev-lead.md'), /\n---\n\n<!-- local additions: .+ -->\n$/);
      assert.match(w.rd('.codex/agents/phayu.toml'), /\n# local additions: .+\n$/);
      if (lang === 'en') for (const f of ['persona/dev-lead.md', '.claude/agents/qa-lead.md', 'CLAUDE.md']) assert.match(w.rd(f), /<!-- local additions: write your team's rules/);
      assert.equal(w.rd('.claude/skills/session-end/SKILL.md'), w.rd('.agents/skills/session-end/SKILL.md'));

      const before = w.tree();
      for (const round of [1, 2]) {
        const up = w.upgrade();
        assert.equal(up.status, 0, up.stderr);
        assert.match(up.stdout, /All template files are already up to date/, `${lang} round ${round}`);
        assert.deepEqual(w.backups(), [], `${lang}: no backup folder when nothing changes`);
        assert.deepEqual(w.tree(), before, `${lang}: not one byte changed`);
      }
    } finally { cleanup(w.parent); }
  }
});

test('3-way merge: a user edit in the middle + a package change elsewhere → both kept; baseline moves to the package', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('en');
  try {
    const rel = 'persona/dev-lead.md';
    const pkg = w.rd(rel);
    const lines = pkg.split('\n');
    const mid = Math.floor(lines.length / 2);
    const pkgLine = lines.find((l, i) => i > 6 && i < mid - 3 && l.trim());
    // the previous package lacked `pkgLine`; the user changed a line further down
    w.rewind(rel, (t) => t.replace(`${pkgLine}\n`, ''));
    const userLines = w.rd(rel).split('\n');
    userLines.splice(userLines.length - 8, 0, 'USER-MIDDLE-EDIT');
    fs.writeFileSync(w.file(rel), userLines.join('\n'));
    fs.appendFileSync(w.file(rel), 'USER-TEAM-RULE\n');
    const mine = w.rd(rel);

    const up = w.upgrade();
    assert.equal(up.status, 0, up.stderr);
    assert.match(up.stdout, /Merged \(your edits \+ package changes\) \(1\):\n\s+⇄ persona\/dev-lead\.md/);
    const after = w.rd(rel);
    assert.ok(after.includes(pkgLine), 'package change applied');
    assert.ok(after.includes('USER-MIDDLE-EDIT'), 'user edit kept');
    assert.ok(after.endsWith('USER-TEAM-RULE\n'), 'team section kept, still last');
    const [backup] = w.backups();
    assert.equal(fs.readFileSync(path.join(w.wf, backup, rel), 'utf8'), mine, 'backup = the file before the upgrade');
    assert.equal(fs.readFileSync(w.file(w.baseRel(rel)), 'utf8'), pkg, 'base = the new package text');
    // idempotent: a second upgrade changes nothing
    const snap = w.tree();
    const up2 = w.upgrade();
    assert.equal(up2.status, 0, up2.stderr);
    assert.deepEqual(w.tree(), snap);
  } finally { cleanup(w.parent); }
});

test('same-line conflict: user file kept, .aw-new + .aw-merge written (gitignored), summary; --strict exits 2; base kept until resolved', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('en');
  try {
    const rel = 'WORKFLOW.md';
    const pkg = w.rd(rel);
    const target = pkg.split('\n').find((l) => l.startsWith('## ') && !l.includes('local additions'));
    w.rewind(rel, (t) => t.replace(target, `${target} (previous package)`), false);
    fs.writeFileSync(w.file(rel), pkg.replace(target, `${target} (edited by the team)`));
    const mine = fs.readFileSync(w.file(rel));
    const oldBase = fs.readFileSync(w.file(w.baseRel(rel)));

    const dry = w.upgrade(['--dry-run', '--strict']);
    assert.equal(dry.status, 2, 'dry run + --strict reports the conflict too');
    assert.ok(!fs.existsSync(w.file(`${rel}.aw-new`)));

    const up = w.upgrade();
    assert.equal(up.status, 0, up.stderr);
    assert.ok(fs.readFileSync(w.file(rel)).equals(mine), 'the live file is untouched (no conflict markers)');
    assert.equal(w.rd(`${rel}.aw-new`), pkg, '.aw-new = the new package version');
    const merge = w.rd(`${rel}.aw-merge`);
    assert.match(merge, /^<<<<<<< yours$/m);
    assert.match(merge, /^\|\|\|\|\|\|\| previous package$/m);
    assert.match(merge, /^>>>>>>> package /m);
    assert.match(up.stdout, /NEEDS ATTENTION/);
    assert.match(up.stdout, /conflict {2}WORKFLOW\.md {2}→ yours kept; package version: WORKFLOW\.md\.aw-new/);
    assert.match(up.stdout, /resolve aw-new files/);
    assert.ok(fs.readFileSync(w.file(w.baseRel(rel))).equals(oldBase), 'base kept: the change is offered again until resolved');
    assert.equal(w.git('status', '--porcelain', '--', `${rel}.aw-new`, `${rel}.aw-merge`).stdout.trim(), '', 'conflict copies are gitignored');

    const strict = w.upgrade(['--strict']);
    assert.equal(strict.status, 2, '--strict: non-zero while a conflict remains');
    // resolve by hand: take the package line, keep nothing else → the next upgrade merges cleanly
    fs.writeFileSync(w.file(rel), pkg);
    fs.rmSync(w.file(`${rel}.aw-new`));
    fs.rmSync(w.file(`${rel}.aw-merge`));
    const done = w.upgrade(['--strict']);
    assert.equal(done.status, 0, done.stdout);
    assert.doesNotMatch(done.stdout, /NEEDS ATTENTION/);
    assert.equal(w.rd(w.baseRel(rel)), pkg, 'base moves on once resolved');
  } finally { cleanup(w.parent); }
});

test('files removed from the package: pristine → removed, modified → kept and reported; both leave the manifest', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('en');
  try {
    const m = w.manifest();
    for (const [rel, text, edited] of [['persona/gone.md', 'old package persona\n', null], ['persona/kept.md', 'old package persona 2\n', 'old package persona 2\nTEAM EDIT\n']]) {
      fs.mkdirSync(path.dirname(w.file(w.baseRel(rel))), { recursive: true });
      fs.writeFileSync(w.file(w.baseRel(rel)), text);
      fs.writeFileSync(w.file(rel), edited || text);
      m.files[rel] = { sha256: sha(Buffer.from(text)), transform: 'lang=en' };
    }
    fs.writeFileSync(w.file('.aw/manifest.json'), JSON.stringify(m, null, 2));
    const up = w.upgrade();
    assert.equal(up.status, 0, up.stderr);
    assert.ok(!fs.existsSync(w.file('persona/gone.md')), 'pristine copy removed');
    assert.equal(w.rd('persona/kept.md'), 'old package persona 2\nTEAM EDIT\n', 'modified copy kept');
    assert.match(up.stdout, /kept {6}persona\/kept\.md {2}→ no longer in the package/);
    const after = w.manifest();
    assert.ok(!after.files['persona/gone.md'] && !after.files['persona/kept.md']);
    assert.ok(!fs.existsSync(w.file(w.baseRel('persona/gone.md'))) && !fs.existsSync(w.file(w.baseRel('persona/kept.md'))));
  } finally { cleanup(w.parent); }
});

test('legacy workspace without a base (no .aw, no git): prefixed marker block kept once, stray edits rescued, baseline written', () => {
  const w = workspace('th');
  try {
    fs.rmSync(w.file('.aw'), { recursive: true, force: true });
    fs.rmSync(w.file('.git'), { recursive: true, force: true });
    // the form prefixed-marker style workspaces already use: `---`, a blank line, a prefixed marker, a blank line
    const block = '\n---\n\n<!-- my-team local additions — restored by hand -->\n\nRULE-PREFIXED\n';
    const strip = (t) => t.slice(0, t.lastIndexOf('\n---\n\n<!-- local additions')) + '\n';
    fs.writeFileSync(w.file('interconnect/coordination.md'), strip(w.rd('interconnect/coordination.md')) + block);
    // a stray edit above any marker, and a file with no marker at all (an older package)
    const qa = strip(w.rd('persona/qa-lead.md')).replace('\n## ', '\nMY-STRAY-EDIT\n\n## ');
    fs.writeFileSync(w.file('persona/qa-lead.md'), qa);
    fs.writeFileSync(w.file('.codex/agents/phayu.toml'), w.rd('.codex/agents/phayu.toml').replace('name = ', 'stray_key = "x"\nname = '));

    const up = w.upgrade();
    assert.equal(up.status, 0, up.stderr);
    assert.match(up.stdout, /legacy workspace without a base/);
    const coord = w.rd('interconnect/coordination.md');
    assert.equal(coord.split('RULE-PREFIXED').length - 1, 1, 'block present once');
    assert.ok(coord.endsWith(block), 'the user block replaces the package team section, byte for byte');
    assert.equal(coord.split('local additions').length - 1, 1, 'no second marker');
    const qaAfter = w.rd('persona/qa-lead.md');
    assert.match(qaAfter, /<!-- local additions: .+ -->\n\n<!-- moved here by aw upgrade \S+ — please review[^>]*-->\nMY-STRAY-EDIT\n$/, 'stray line rescued into the team section');
    assert.equal(qaAfter.split('MY-STRAY-EDIT').length - 1, 1);
    assert.match(w.rd('.codex/agents/phayu.toml'), /# moved here by aw upgrade .*\n# stray_key = "x"\n$/, 'TOML lines are rescued as comments');
    assert.match(up.stdout, /rescued {3}persona\/qa-lead\.md {2}→ 1 line\(s\) moved into the team section/);
    assert.ok(w.manifest().files['persona/qa-lead.md'], 'baseline written');
    // the next upgrade is a real 3-way merge and a no-op
    const snap = w.tree();
    const up2 = w.upgrade();
    assert.equal(up2.status, 0, up2.stderr);
    assert.match(up2.stdout, /base: \.aw\/baseline/);
    assert.deepEqual(w.tree(), snap);
  } finally { cleanup(w.parent); }
});

test('legacy workspace with git history: a commit file that is a released package version is a trusted base → 3-way, nothing rescued', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('en');
  try {
    // the init commit holds exactly what aw rendered (a known package version); then the team edited and committed
    fs.rmSync(w.file('.aw'), { recursive: true, force: true });
    const rel = 'CLAUDE.md';
    fs.writeFileSync(w.file(rel), w.rd(rel).replace('\n## ', '\nTEAM-LINE-ABOVE\n\n## ') + 'TEAM-RULE\n');
    w.git('add', '-A');
    w.git('commit', '-qm', 'chore: team rules');
    const up = w.upgrade();
    assert.equal(up.status, 0, up.stderr);
    assert.match(up.stdout, /base taken from the last aw commit in git history where it matches a released package file/);
    assert.doesNotMatch(up.stdout, /not a released package version/);
    const after = w.rd(rel);
    assert.ok(after.includes('TEAM-LINE-ABOVE') && after.endsWith('TEAM-RULE\n'));
    assert.doesNotMatch(after, /moved here by aw upgrade/, 'a trusted base needs no rescue');
    assert.ok(w.manifest().files[rel]);
  } finally { cleanup(w.parent); }
});

test('legacy workspace: a commit named like an aw upgrade but holding team edits is NOT trusted — the edit is rescued, never replaced', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('th');
  try {
    fs.rmSync(w.file('.aw'), { recursive: true, force: true });
    const rel = 'CLAUDE.md';
    // old aw upgrades ran `git add .`: a custom heading can sit inside an "upgrade:" commit
    fs.writeFileSync(w.file(rel), w.rd(rel).replace('\n## ', '\n## CUSTOM-TEAM-HEADING\n\n## '));
    w.git('add', '-A');
    assert.equal(w.git('commit', '-qm', 'upgrade: agents-workflow updated to bundled template v1.9.2').status, 0);
    const up = w.upgrade(['--lang', 'en']); // a language switch rewrites every package line around it
    assert.equal(up.status, 0, up.stderr);
    assert.match(up.stdout, /not a released package version .*CLAUDE\.md/);
    const after = w.rd(rel);
    assert.equal(after.split('CUSTOM-TEAM-HEADING').length - 1, 1, 'the team heading survives exactly once');
    assert.match(after, /moved here by aw upgrade [^\n]*-->\n## CUSTOM-TEAM-HEADING\n/);
  } finally { cleanup(w.parent); }
});

test('a marker inside a code fence is not the team section', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('en');
  try {
    const rel = 'interconnect/runtime-adapters.md';
    const pkg = w.rd(rel);
    const lines = pkg.split('\n');
    const at = lines.findIndex((l, i) => i > 4 && l.startsWith('## '));
    const later = lines.findLastIndex((l) => l.trim() && !l.includes('local additions') && l !== '---');
    const pkgLine = lines[later];
    // previous package lacked a line near the end; the team documented the marker in a fenced example higher up
    w.rewind(rel, (t) => t.replace(`${pkgLine}\n`, ''));
    const mine = w.rd(rel).split('\n');
    mine.splice(at, 0, '```markdown', '<!-- local additions -->', 'FENCED EXAMPLE', '```', '');
    fs.writeFileSync(w.file(rel), mine.join('\n'));
    const up = w.upgrade();
    assert.equal(up.status, 0, up.stderr);
    const after = w.rd(rel);
    assert.ok(after.includes(pkgLine), 'package change after the fence applied (the fence did not start a team block)');
    assert.ok(after.includes('```markdown\n<!-- local additions -->\nFENCED EXAMPLE\n```'), 'fenced example kept');
    assert.match(after, /\n---\n\n<!-- local additions: write your team's rules[^\n]+-->\n$/);
  } finally { cleanup(w.parent); }
});

test('CRLF and BOM: the whole merged file keeps the workspace style; a pristine CRLF checkout takes the update in CRLF', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('en');
  try {
    const crlf = (t) => t.replace(/\r?\n/g, '\r\n');
    // edited + BOM + CRLF
    const a = 'persona/researcher.md';
    const pkgA = w.rd(a);
    const lineA = pkgA.split('\n').find((l, i) => i > 4 && l.startsWith('- '));
    w.rewind(a, (t) => t.replace(`${lineA}\n`, ''));
    fs.writeFileSync(w.file(a), '﻿' + crlf(w.rd(a).replace('\n## ', '\nTEAM-EDIT\n\n## ')));
    // pristine but CRLF (core.autocrlf on Windows)
    const b = 'persona/orchestrator.md';
    const lineB = w.rd(b).split('\n').find((l, i) => i > 4 && l.startsWith('- '));
    w.rewind(b, (t) => t.replace(`${lineB}\n`, ''));
    fs.writeFileSync(w.file(b), crlf(w.rd(b)));
    const up = w.upgrade();
    assert.equal(up.status, 0, up.stderr);
    const outA = fs.readFileSync(w.file(a), 'utf8');
    assert.ok(outA.startsWith('﻿'), 'BOM kept');
    assert.ok(!/[^\r]\n/.test(outA), 'every line ending is CRLF');
    assert.ok(outA.includes(lineA) && outA.includes('TEAM-EDIT'));
    const outB = fs.readFileSync(w.file(b), 'utf8');
    assert.ok(!/[^\r]\n/.test(outB) && outB.includes(lineB), 'update applied in CRLF');
    assert.equal(outB.replace(/\r\n/g, '\n'), w.rd(w.baseRel(b)));
  } finally { cleanup(w.parent); }
});

test('--dry-run prints the per-file plan and writes nothing', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('en');
  try {
    const rel = 'persona/dev-lead.md';
    const line = w.rd(rel).split('\n').find((l, i) => i > 4 && l.startsWith('- '));
    w.rewind(rel, (t) => t.replace(`${line}\n`, ''));
    fs.appendFileSync(w.file(rel), 'TEAM\n');
    fs.writeFileSync(w.file('scripts/task_log.py'), '# changed\n');
    fs.rmSync(w.file('scripts/model_table.py'));
    const before = w.tree();
    const head = w.git('rev-parse', 'HEAD').stdout;
    const r = w.upgrade(['--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /⇄ persona\/dev-lead\.md/);
    assert.match(r.stdout, /~ scripts\/task_log\.py/);
    assert.match(r.stdout, /\+ scripts\/model_table\.py/);
    assert.match(r.stdout, /Dry run — nothing was written/);
    assert.deepEqual(w.tree(), before);
    assert.deepEqual(w.backups(), []);
    assert.equal(w.git('rev-parse', 'HEAD').stdout, head, 'no commit');
  } finally { cleanup(w.parent); }
});

test('aw upgrade --rollback restores the exact bytes (files, removals, additions, baseline) and keeps a pre-rollback copy', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('en');
  try {
    const rel = 'WORKFLOW.md';
    const pkg = w.rd(rel);
    const target = pkg.split('\n').find((l) => l.startsWith('## '));
    w.rewind(rel, (t) => t.replace(target, `${target} (old)`), false);
    fs.writeFileSync(w.file(rel), pkg.replace(target, `${target} (team)`)); // → conflict: adds .aw-new/.aw-merge
    const line = w.rd('persona/qa-lead.md').split('\n').find((l, i) => i > 4 && l.startsWith('- '));
    w.rewind('persona/qa-lead.md', (t) => t.replace(`${line}\n`, '')); // → update
    fs.writeFileSync(w.file('scripts/task_log.py'), '# changed\n'); // → package file replaced
    fs.rmSync(w.file('scripts/model_table.py')); // → re-added
    const before = w.tree();
    const up = w.upgrade();
    assert.equal(up.status, 0, up.stderr);
    assert.notDeepEqual(w.tree(), before);
    const rb = aw(['upgrade', w.wf, '--rollback'], w.parent);
    assert.equal(rb.status, 0, rb.stderr);
    assert.match(rb.stdout, /Rolled back: \d+ file\(s\) changed/);
    assert.deepEqual(w.tree(), before, 'every byte back, incl. .aw/ and without the files the upgrade added');
    assert.ok(w.backups().some((d) => /-pre-rollback$/.test(d)), 'the undone state is kept');
    assert.equal(aw(['upgrade', w.wf, '--rollback', 'nope'], w.parent).status, 1, 'unknown backup refused');
  } finally { cleanup(w.parent); }
});

test('rollback twice never overwrites an earlier pre-rollback copy; a folder where a file belongs stops it before any write', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('th');
  try {
    const up = w.upgrade(['--lang', 'en']);
    assert.equal(up.status, 0, up.stderr);
    const [upBackup] = w.backups();
    fs.appendFileSync(w.file('CLAUDE.md'), 'EDIT-AFTER-UPGRADE-1\n');
    assert.equal(aw(['upgrade', w.wf, '--rollback'], w.parent).status, 0);
    const first = w.backups().filter((d) => d.includes('-pre-rollback'));
    assert.equal(first.length, 1);
    const saved = fs.readFileSync(path.join(w.wf, first[0], 'CLAUDE.md'), 'utf8');
    assert.match(saved, /EDIT-AFTER-UPGRADE-1/);
    // the same rollback again: nothing differs → no new copy, the first copy untouched
    assert.equal(aw(['upgrade', w.wf, '--rollback'], w.parent).status, 0);
    assert.equal(fs.readFileSync(path.join(w.wf, first[0], 'CLAUDE.md'), 'utf8'), saved);
    // a new edit and the same backup by name → a second, separate copy
    fs.appendFileSync(w.file('CLAUDE.md'), 'EDIT-2\n');
    assert.equal(aw(['upgrade', w.wf, '--rollback', upBackup], w.parent).status, 0);
    const copies = w.backups().filter((d) => d.includes('-pre-rollback'));
    assert.equal(copies.length, 2, 'unique per invocation');
    assert.equal(fs.readFileSync(path.join(w.wf, first[0], 'CLAUDE.md'), 'utf8'), saved, 'earlier copy never overwritten');

    // redo an upgrade, then put a folder where a file it added must be removed
    const up2 = w.upgrade(['--lang', 'en']);
    assert.equal(up2.status, 0, up2.stderr);
    const latest = w.backups().filter((d) => !d.includes('-pre-rollback')).sort().pop();
    const journal = JSON.parse(fs.readFileSync(path.join(w.wf, latest, 'aw-backup.json'), 'utf8'));
    const victim = journal.changed.find((r) => !r.startsWith('.aw/'));
    fs.rmSync(w.file(victim));
    fs.mkdirSync(w.file(victim));
    const snap = w.tree();
    const bad = aw(['upgrade', w.wf, '--rollback'], w.parent);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /is a folder now[\s\S]*Nothing was changed/);
    assert.deepEqual(w.tree(), snap, 'no partial rollback');
    // a failure while restoring puts everything back
    fs.rmSync(w.file(victim), { recursive: true });
    fs.writeFileSync(w.file(victim), 'x\n');
    const snap2 = w.tree();
    const fp = aw(['upgrade', w.wf, '--rollback'], w.parent, { AW_UPGRADE_FAILPOINT: 'rollback' });
    assert.equal(fp.status, 1);
    assert.deepEqual(w.tree(), snap2);
  } finally { cleanup(w.parent); }
});

test('path containment: unsafe manifest keys are ignored, symlinked package files and rollback journals pointing into .git or outside are refused', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('en');
  const outside = tmp();
  try {
    fs.writeFileSync(path.join(outside, 'victim.md'), 'OUTSIDE\n');
    // manifest entries that point outside / into .git
    const m = w.manifest();
    for (const rel of ['../victim.md', '.git/config.md', '/etc/passwd.md', 'persona/../../x.md']) m.files[rel] = { sha256: 'x', transform: 'lang=en' };
    fs.writeFileSync(w.file('.aw/manifest.json'), JSON.stringify(m, null, 2));
    // a package file replaced by a symlink to a file outside the workspace
    fs.rmSync(w.file('persona/qa-lead.md'));
    fs.symlinkSync(path.join(outside, 'victim.md'), w.file('persona/qa-lead.md'));
    const up = w.upgrade();
    assert.equal(up.status, 0, up.stderr);
    assert.match(up.stdout, /ignored 5 invalid entries/, '4 unsafe keys + the key of the now-symlinked file');
    assert.match(up.stdout, /skipped {3}persona\/qa-lead\.md/);
    assert.equal(fs.readFileSync(path.join(outside, 'victim.md'), 'utf8'), 'OUTSIDE\n', 'nothing outside the workspace touched');
    assert.ok(fs.lstatSync(w.file('persona/qa-lead.md')).isSymbolicLink());
    assert.ok(!Object.keys(w.manifest().files).some((r) => r.includes('..') || r.startsWith('.git') || r.startsWith('/')));
    // a forged rollback journal
    const forged = path.join(w.wf, '.upgrade-backup-2999-01-01T00-00-00');
    fs.mkdirSync(path.join(forged, '.git'), { recursive: true });
    fs.writeFileSync(path.join(forged, '.git', 'HEAD'), 'ref: refs/heads/evil\n');
    fs.writeFileSync(path.join(forged, 'aw-backup.json'), JSON.stringify({ format: 1, changed: ['.git/HEAD'], added: ['../victim.md'] }));
    const head = fs.readFileSync(w.file('.git/HEAD'), 'utf8');
    const rb = aw(['upgrade', w.wf, '--rollback'], w.parent);
    assert.equal(rb.status, 1);
    assert.match(rb.stderr, /inside \.git[\s\S]*Nothing was changed/);
    assert.equal(fs.readFileSync(w.file('.git/HEAD'), 'utf8'), head);
    assert.ok(fs.existsSync(path.join(outside, 'victim.md')));
  } finally { cleanup(w.parent); cleanup(outside); }
});

test('a failure in the middle of an upgrade rolls everything back and exits non-zero', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('en');
  try {
    const line = w.rd('persona/qa-lead.md').split('\n').find((l, i) => i > 4 && l.startsWith('- '));
    w.rewind('persona/qa-lead.md', (t) => t.replace(`${line}\n`, ''));
    fs.writeFileSync(w.file('scripts/task_log.py'), '# changed\n');
    const before = w.tree();
    for (const fp of ['write:1', 'apply', 'baseline']) {
      const r = w.upgrade([], { AW_UPGRADE_FAILPOINT: fp });
      assert.equal(r.status, 1, `${fp}: exit 1`);
      assert.match(r.stderr, /Upgrade failed: failpoint/);
      assert.match(r.stderr, /Rolled back/);
      assert.deepEqual(w.tree(), before, `${fp}: workspace unchanged`);
      assert.deepEqual(w.backups(), [], `${fp}: no backup left behind`);
    }
    // a legacy workspace (no .aw/ yet): a failure leaves no empty .aw/ folders behind either
    fs.rmSync(w.file('.aw'), { recursive: true, force: true });
    const legacy = w.upgrade([], { AW_UPGRADE_FAILPOINT: 'baseline' });
    assert.equal(legacy.status, 1);
    assert.ok(!fs.existsSync(w.file('.aw')), 'no empty .aw/ left');
    assert.equal(w.upgrade().status, 0, 'a normal run afterwards works');
  } finally { cleanup(w.parent); }
});

test('model table: synced lines and the local.json override never conflict, even when the package changes them', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('en');
  try {
    fs.writeFileSync(w.file('interconnect/model-budget-policy.local.json'), JSON.stringify({ taskModels: { research: { claude: { model: 'haiku' } } } }));
    assert.equal(aw(['models', '--sync'], w.wf).status, 0);
    const rel = '.claude/agents/researcher.md';
    // previous package had another model line; the team added a rule at the end
    // …and a body line the package added since; the team also edited the body, so this goes through git merge-file
    // with the masked model lines inside (regression: the mask must be plain text, git refuses binary input)
    const bodyLine = w.rd(rel).split('\n').find((l) => /^\d\. /.test(l));
    w.rewind(rel, (t) => t.replace(/^model: .*$/m, 'model: opus').replace(`${bodyLine}\n`, ''), false);
    fs.writeFileSync(w.file(rel), w.rd(rel).replace(`${bodyLine}\n`, '').replace('\n\nWhen you take a task:', '\n\nTEAM-BODY-EDIT\n\nWhen you take a task:'));
    fs.appendFileSync(w.file(rel), 'TEAM-AGENT-RULE\n');
    const toml = '.codex/agents/phayu.toml';
    w.rewind(toml, (t) => t.replace(/^model = .*$/m, 'model = "old-model"'), false);
    fs.appendFileSync(w.file(toml), 'team_key = "kept"\n');
    const up = w.upgrade(['--strict']);
    assert.equal(up.status, 0, up.stdout);
    assert.doesNotMatch(up.stdout, /NEEDS ATTENTION/);
    assert.match(w.rd(rel), /\nmodel: haiku\neffort: low\n---/, 'local override still applied');
    assert.ok(w.rd(rel).endsWith('TEAM-AGENT-RULE\n'));
    assert.ok(w.rd(rel).includes(bodyLine) && w.rd(rel).includes('TEAM-BODY-EDIT'), 'clean 3-way merge of the body');
    assert.match(up.stdout, /⇄ \.claude\/agents\/researcher\.md\n/, 'merged via the baseline, not the marker fallback');
    assert.match(w.rd(toml), /^model = "gpt-6\.2-sol"$/m);
    assert.ok(w.rd(toml).endsWith('team_key = "kept"\n'));
    const snap = w.tree();
    assert.equal(w.upgrade().status, 0);
    assert.deepEqual(w.tree(), snap, 'idempotent');
  } finally { cleanup(w.parent); }
});

test('TOML / Markdown scanners: escaped quotes, extra closing quotes, literal strings, fence closing rules (unit)', async () => {
  const { createRequire } = await import('node:module');
  const cli = createRequire(import.meta.url)(CLI);
  const toml = [
    'a = """',            // 0 opens
    'say \\""" still in', // 1 inside: escaped quote + two quotes is content
    '# local additions fake', // 2 inside
    'end """',            // 3 inside, closes
    "b = '''raw \\''' ",  // 4 literal opened and closed on this line? no: \ is literal, ''' closes
    '# local additions',  // 5 outside
    'c = "x \\" # not a comment"', // 6
    'd = """two""""',     // 7 opens and closes (extra quotes are content)
    'e = 1',              // 8 outside
  ].join('\n');
  assert.deepEqual(cli.tomlInsideLines(toml), [false, true, true, true, false, false, false, false, false]);
  const s = cli.splitTeam(toml, 'toml');
  assert.ok(s.block.startsWith('# local additions\n'), 'the first marker outside a string');
  const md = ['# T', '```md', '<!-- local additions -->', '~~~', '```', 'text', '~~~~', '```', '~~~', '<!-- local additions -->', '~~~~~', '<!-- local additions -->', 'x'].join('\n');
  const m = cli.splitTeam(md, 'md');
  assert.ok(m.above.endsWith('~~~~~\n') && m.block === '<!-- local additions -->\nx', 'a ``` fence never closes with ~~~, a ~~~~ fence never with a shorter ~~~');
});

test('a false TOML marker inside a multi-line string never hides a package change', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('en');
  try {
    const rel = '.codex/config.toml';
    // the previous package had an escaped quote + two quotes and a marker-like line inside developer_instructions,
    // and lacked `enabled = true` after the string
    w.rewind(rel, (t) => t.replace('developer_instructions = """\n', 'developer_instructions = """\nquote \\""" here\n# local additions (inside the string)\n').replace('enabled = true\n', ''));
    fs.appendFileSync(w.file(rel), 'team_key = "kept"\n');
    const up = w.upgrade(['--strict']);
    assert.equal(up.status, 0, up.stdout);
    const after = w.rd(rel);
    assert.match(after, /^enabled = true$/m, 'package change after the false marker applied');
    assert.ok(after.endsWith('team_key = "kept"\n'));
  } finally { cleanup(w.parent); }
});

test('aw upgrade --resolve: a hand-merged conflict stays resolved; --strict fails on any pending sidecar; markers refused', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('en');
  try {
    const rel = 'WORKFLOW.md';
    const pkg = w.rd(rel);
    const target = pkg.split('\n').find((l) => l.startsWith('## ') && !l.includes('local additions'));
    w.rewind(rel, (t) => t.replace(target, `${target} (previous package)`), false);
    fs.writeFileSync(w.file(rel), pkg.replace(target, `${target} (team)`));
    assert.equal(w.upgrade().status, 0);
    assert.ok(fs.existsSync(w.file(`${rel}.aw-new`)));
    assert.ok(w.manifest().files[rel].pending, 'the package version is recorded as pending');
    // markers left in the file → refused, nothing changed
    fs.writeFileSync(w.file(rel), w.rd(`${rel}.aw-merge`));
    const snap = w.tree();
    const refused = aw(['upgrade', w.wf, '--resolve', rel], w.parent);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /still has conflict markers/);
    assert.deepEqual(w.tree(), snap);
    // the team combines both changes on the line, then resolves
    const combined = pkg.replace(target, `${target} (team + package)`);
    fs.writeFileSync(w.file(rel), combined);
    const res = aw(['upgrade', w.wf, '--resolve', rel], w.parent);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(!fs.existsSync(w.file(`${rel}.aw-new`)) && !fs.existsSync(w.file(`${rel}.aw-merge`)));
    assert.equal(w.rd(w.baseRel(rel)), pkg, 'base = the package version it conflicted with');
    assert.ok(!w.manifest().files[rel].pending);
    const next = w.upgrade(['--strict']);
    assert.equal(next.status, 0, next.stdout);
    assert.equal(w.rd(rel), combined, 'the combined line is kept, no new conflict');
    assert.ok(!fs.existsSync(w.file(`${rel}.aw-new`)));
    // any pending sidecar fails --strict, even one aw did not write in this run
    fs.writeFileSync(w.file('persona/dev-lead.md.aw-new'), 'x\n');
    const strict = w.upgrade(['--strict']);
    assert.equal(strict.status, 2);
    assert.match(strict.stdout, /pending {3}persona\/dev-lead\.md\.aw-new/);
  } finally { cleanup(w.parent); }
});

test('aw upgrade --yes keeps the workspace language and tool set; never removes AGENTS.md on a default', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('th');
  try {
    fs.appendFileSync(w.file('AGENTS.md'), 'TEAM-CODEX-RULE\n');
    const agents = w.rd('AGENTS.md');
    const before = w.tree();
    const r = aw(['upgrade', w.wf, '--yes', '--no-office', '--no-skills', '--no-self-update'], w.parent);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /language: th · tool: both/);
    assert.equal(w.rd('AGENTS.md'), agents);
    assert.deepEqual(w.tree(), before, 'nothing changed');
    assert.ok(!/Response Language: English/.test(w.rd('WORKFLOW.md')));
    // a Claude-only workspace stays Claude-only (AGENTS.md is not added back either)
    fs.rmSync(w.file('AGENTS.md'));
    const r2 = aw(['upgrade', w.wf, '--yes', '--no-office', '--no-skills', '--no-self-update'], w.parent);
    assert.equal(r2.status, 0, r2.stderr);
    assert.match(r2.stdout, /tool: claude/);
    assert.ok(!fs.existsSync(w.file('AGENTS.md')));
    // an explicit --tool claude on a both-workspace removes AGENTS.md (with a backup)
    const w2 = workspace('en', 'two');
    try {
      const r3 = aw(['upgrade', w2.wf, '--yes', '--tool', 'claude', '--no-office', '--no-skills', '--no-self-update'], w2.parent);
      assert.equal(r3.status, 0, r3.stderr);
      assert.ok(!fs.existsSync(w2.file('AGENTS.md')));
      assert.ok(fs.existsSync(path.join(w2.wf, w2.backups()[0], 'AGENTS.md')));
    } finally { cleanup(w2.parent); }
  } finally { cleanup(w.parent); }
});

test('the upgrade commit holds only what aw changed: staged and untracked user work stay as they were', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('en');
  try {
    const line = w.rd('persona/qa-lead.md').split('\n').find((l, i) => i > 4 && l.startsWith('- '));
    w.rewind('persona/qa-lead.md', (t) => t.replace(`${line}\n`, ''));
    w.git('add', '-A');
    w.git('commit', '-qm', 'simulate previous package');
    fs.writeFileSync(w.file('PROJECT.md'), w.rd('PROJECT.md') + 'STAGED USER WORK\n');
    w.git('add', 'PROJECT.md');
    fs.writeFileSync(w.file('notes-untracked.md'), 'mine\n');
    const head = w.git('rev-parse', 'HEAD').stdout.trim();
    const up = w.upgrade();
    assert.equal(up.status, 0, up.stderr);
    assert.notEqual(w.git('rev-parse', 'HEAD').stdout.trim(), head, 'committed');
    const files = w.git('show', '--name-only', '--relative', '--format=', 'HEAD').stdout.trim().split('\n');
    assert.ok(files.includes('persona/qa-lead.md'));
    assert.ok(!files.includes('PROJECT.md') && !files.includes('notes-untracked.md'), files.join(','));
    const status = w.git('status', '--porcelain').stdout;
    assert.match(status, /^M {2}PROJECT\.md$/m, 'still staged');
    assert.match(status, /^\?\? notes-untracked\.md$/m, 'still untracked');
    // a no-op upgrade commits nothing at all
    const head2 = w.git('rev-parse', 'HEAD').stdout.trim();
    assert.equal(w.upgrade().status, 0);
    assert.equal(w.git('rev-parse', 'HEAD').stdout.trim(), head2);
  } finally { cleanup(w.parent); }
});

test('every write is journaled: a failing model sync rolls back .gitignore, files and baseline and exits 1', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('en');
  try {
    fs.writeFileSync(w.file('.gitignore'), 'node_modules/\n'); // the upgrade will rewrite it
    const line = w.rd('persona/qa-lead.md').split('\n').find((l, i) => i > 4 && l.startsWith('- '));
    w.rewind('persona/qa-lead.md', (t) => t.replace(`${line}\n`, ''));
    // a policy the model table cannot be read from: model sync throws
    fs.writeFileSync(w.file('interconnect/model-budget-policy.local.json'), JSON.stringify({ taskModels: { research: { claude: 7 } } }));
    fs.rmSync(w.file('.claude/agents/researcher.md'));
    fs.mkdirSync(w.file('.claude/agents/researcher.md'));
    const before = w.tree();
    const r = w.upgrade();
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /Upgrade failed/);
    assert.deepEqual(w.tree(), before);
    assert.equal(w.rd('.gitignore'), 'node_modules/\n');
    assert.deepEqual(w.backups(), []);
  } finally { cleanup(w.parent); }
});

// Local stand-ins for the two skill repositories (AW_SKILL_REPO_UIUX / AW_SKILL_REPO_ADDY), so no network is used.
function skillRepos() {
  const root = tmp();
  const g = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  const mk = (name, files) => {
    const dir = path.join(root, name);
    for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
    g(dir, 'init', '-q'); g(dir, 'add', '-A'); g(dir, 'commit', '-qm', 'v1');
    return dir;
  };
  const addySkills = ['planning-and-task-breakdown', 'code-review-and-quality', 'security-and-hardening', 'api-and-interface-design', 'debugging-and-error-recovery'];
  const uiux = mk('uiux', { 'SKILL.md': 'uiux v1\n', 'data/a.csv': 'a1\n', 'data/b.csv': 'b1\n', 'data/gone.csv': 'g1\n' });
  const addy = mk('addy', Object.fromEntries(addySkills.map((s) => [`skills/${s}/SKILL.md`, `${s} v1\n`])));
  const commit = (dir, change) => { change(dir); g(dir, 'add', '-A'); g(dir, 'commit', '-qm', 'v2'); };
  return { root, uiux, addy, commit, env: { AW_SKILL_REPO_UIUX: uiux, AW_SKILL_REPO_ADDY: addy } };
}

test('skills: staged download, a failed clone changes nothing, your files and custom skills survive, conflicts as .aw-new, rollback-able', { skip: !HAVE_GIT && 'git missing' }, () => {
  const repos = skillRepos();
  const parent = tmp();
  try {
    const init = aw(['init', 'sk', parent, '--yes', '--lang', 'en', '--tool', 'both', '--no-office'], parent, repos.env);
    assert.equal(init.status, 0, init.stderr);
    const wf = path.join(parent, 'workspace-sk', 'agents-workflow');
    const f = (rel) => path.join(wf, rel);
    const rd = (rel) => fs.readFileSync(f(rel), 'utf8');
    assert.equal(rd('.claude/skills/ui-ux-pro-max/SKILL.md'), 'uiux v1\n');
    assert.equal(rd('.agents/skills/planning-and-task-breakdown/SKILL.md'), 'planning-and-task-breakdown v1\n');
    assert.ok(!fs.existsSync(f('.claude/skills/ui-ux-pro-max/.git')), 'the clone .git is never copied');
    assert.ok(JSON.parse(rd('.aw/skills.json')).dirs['.claude/skills/ui-ux-pro-max'].files['data/a.csv']);
    // the team: an untracked file in a vendor skill, its own edit of a vendor file, a custom skill with distinct copies
    fs.writeFileSync(f('.claude/skills/ui-ux-pro-max/MY-NOTES.md'), 'mine\n');
    fs.writeFileSync(f('.claude/skills/ui-ux-pro-max/data/a.csv'), 'a-team\n');
    fs.writeFileSync(f('.agents/skills/planning-and-task-breakdown/SKILL.md'), 'codex-tuned\n');
    for (const [tree, text] of [['.claude', 'claude custom\n'], ['.agents', 'codex custom\n']]) {
      fs.mkdirSync(f(`${tree}/skills/my-skill`), { recursive: true });
      fs.writeFileSync(f(`${tree}/skills/my-skill/SKILL.md`), text);
    }
    const tree = () => Object.fromEntries(['.claude/skills', '.agents/skills', '.aw/skills.json'].flatMap((d) => {
      const out = [];
      const walk = (p, r) => { const st = fs.statSync(p); if (st.isDirectory()) for (const e of fs.readdirSync(p)) walk(path.join(p, e), `${r}/${e}`); else out.push([r, fs.readFileSync(p, 'utf8')]); };
      walk(f(d), d);
      return out;
    }));
    const up = (env) => aw(['upgrade', wf, '--yes', '--tool', 'both', '--no-office', '--no-self-update'], parent, env);

    // 1. offline: both clones fail → not one skill file changes
    const before = tree();
    const off = up({ AW_SKILL_REPO_UIUX: path.join(repos.root, 'missing-1'), AW_SKILL_REPO_ADDY: path.join(repos.root, 'missing-2') });
    assert.equal(off.status, 0, off.stderr);
    assert.match(off.stdout, /download failed — its skills were left exactly as they were/);
    assert.deepEqual(tree(), before);

    // 2. a new vendor version: changes a.csv (yours too → conflict), b.csv (untouched → updated), drops gone.csv
    repos.commit(repos.uiux, (d) => { fs.writeFileSync(path.join(d, 'data/a.csv'), 'a2\n'); fs.writeFileSync(path.join(d, 'data/b.csv'), 'b2\n'); fs.rmSync(path.join(d, 'data/gone.csv')); });
    const r = up(repos.env);
    assert.equal(r.status, 0, r.stderr);
    for (const t of ['.claude', '.agents']) assert.equal(rd(`${t}/skills/ui-ux-pro-max/data/b.csv`), 'b2\n');
    assert.ok(!fs.existsSync(f('.claude/skills/ui-ux-pro-max/data/gone.csv')), 'untouched vendor file dropped upstream → removed');
    assert.equal(rd('.claude/skills/ui-ux-pro-max/data/a.csv'), 'a-team\n', 'your edit kept');
    assert.equal(rd('.claude/skills/ui-ux-pro-max/data/a.csv.aw-new'), 'a2\n');
    assert.equal(rd('.claude/skills/ui-ux-pro-max/MY-NOTES.md'), 'mine\n', 'untracked file kept');
    assert.equal(rd('.agents/skills/planning-and-task-breakdown/SKILL.md'), 'codex-tuned\n', 'Codex customisation kept (package unchanged)');
    assert.equal(rd('.agents/skills/my-skill/SKILL.md'), 'codex custom\n', 'custom skill never overwritten by the mirror');
    assert.match(r.stdout, /conflict {2}\.claude\/skills\/ui-ux-pro-max\/data\/a\.csv/);
    const backup = fs.readdirSync(wf).find((d) => d.startsWith('.upgrade-backup-'));
    assert.equal(fs.readFileSync(path.join(wf, backup, '.claude/skills/ui-ux-pro-max/data/b.csv'), 'utf8'), 'b1\n', 'replaced file backed up');
    assert.equal(fs.readFileSync(path.join(wf, backup, '.claude/skills/ui-ux-pro-max/data/gone.csv'), 'utf8'), 'g1\n', 'removed file backed up');
    // resolve the skill conflict (keep the team's version) → no more conflict next time
    assert.equal(aw(['upgrade', wf, '--resolve', '.claude/skills/ui-ux-pro-max/data/a.csv'], parent).status, 0);
    assert.ok(!fs.existsSync(f('.claude/skills/ui-ux-pro-max/data/a.csv.aw-new')));
    const again = aw(['upgrade', wf, '--yes', '--tool', 'both', '--no-office', '--no-self-update', '--strict'], parent, repos.env);
    assert.equal(again.status, 0, again.stdout);
    assert.equal(rd('.claude/skills/ui-ux-pro-max/data/a.csv'), 'a-team\n');
  } finally { cleanup(parent); cleanup(repos.root); }
});

test('skills offline on a workspace with no skills record (init --no-skills / ≤ 1.10.0): a true no-op — no record, no backup, no commit; a custom-skill mirror is labelled as such', { skip: !HAVE_GIT && 'git missing' }, () => {
  const ws = workspace('en', 'skoff');
  try {
    const offline = { AW_SKILL_REPO_UIUX: path.join(ws.parent, 'missing-1'), AW_SKILL_REPO_ADDY: path.join(ws.parent, 'missing-2') };
    const run = () => aw(['upgrade', ws.wf, '--yes', '--lang', 'en', '--tool', 'both', '--no-office', '--no-self-update'], ws.parent, offline);
    const head = ws.git('rev-parse', 'HEAD').stdout;
    const r = run();
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!fs.existsSync(ws.file('.aw/skills.json')), 'no empty skills record');
    assert.deepEqual(ws.backups(), [], 'no backup');
    assert.equal(ws.git('rev-parse', 'HEAD').stdout, head, 'no commit');
    // a custom Claude skill with no Codex copy is mirrored, and said so
    fs.mkdirSync(ws.file('.claude/skills/mine'), { recursive: true });
    fs.writeFileSync(ws.file('.claude/skills/mine/SKILL.md'), 'mine\n');
    const m = run();
    assert.equal(m.status, 0, m.stderr);
    assert.equal(ws.rd('.agents/skills/mine/SKILL.md'), 'mine\n');
    assert.match(m.stdout, /1 of your own \.claude\/skills file\(s\) copied to \.agents\/skills for Codex/);
    assert.doesNotMatch(m.stdout, /skills: 1 new/);
  } finally {
    cleanup(ws.parent);
  }
});

// 1.11.0: legacy task-log rows get one derived `migrate` backfill row each on upgrade (append-only, idempotent, not
// committed by aw); an automatic rollback restores the exact bytes; `--rollback` drops only the backfill rows.
test('aw upgrade backfills legacy task-log rows: old bytes a prefix, idempotent, dry-run counts, rollbacks exact', { skip: (!HAVE_GIT && 'git missing') || (spawnSync('python3', ['--version']).error && 'python3 missing') }, () => {
  const w = workspace('en');
  try {
    const legacy = [
      { taskId: 'OLD-1', agent: 'phayu', task: 'fix validation', status: 'completed', startedAt: '2026-01-02T03:04:05Z', updatedAt: '2026-01-03T00:00:00Z', runtime: 'codex' },
      { taskId: 'OLD-2', agent: 'taifoon', task: 'review', status: 'in_progress', updatedAt: '2026-01-04T00:00:00Z' },
      { taskId: 'NEW-1', agent: 'phayu', task: 'v2 task', status: 'pending', createdBy: 'owner', priority: 'P2', createdAt: '2026-12-01T00:00:00Z' },
    ];
    const original = Buffer.from(legacy.map((r) => JSON.stringify(r)).join('\n') + '\n');
    fs.writeFileSync(w.file('projects/task-log.jsonl'), original);
    w.git('add', 'projects/task-log.jsonl');
    w.git('commit', '-q', '-m', 'team log');

    const dry = w.upgrade(['--dry-run'])
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /task log: 2 legacy task\(s\) would be backfilled/);
    assert.ok(fs.readFileSync(w.file('projects/task-log.jsonl')).equals(original));

    // a failure after the backfill → automatic rollback → exact bytes
    const failed = w.upgrade([], { AW_UPGRADE_FAILPOINT: 'backfill' });
    assert.notEqual(failed.status, 0);
    assert.ok(fs.readFileSync(w.file('projects/task-log.jsonl')).equals(original), 'automatic rollback restores the exact bytes');

    const up = w.upgrade();
    assert.equal(up.status, 0, up.stderr);
    assert.match(up.stdout, /task log: 2 legacy task\(s\) backfilled/);
    const after = fs.readFileSync(w.file('projects/task-log.jsonl'));
    assert.ok(after.subarray(0, original.length).equals(original), 'old bytes stay a prefix');
    const added = after.subarray(original.length).toString('utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(added.map((r) => r.taskId), ['OLD-1', 'OLD-2']);
    for (const r of added) {
      assert.equal(r.event, 'migrate');
      assert.ok(!('createdBy' in r) && !('priority' in r) && !('status' in r), 'nothing invented');
    }
    assert.deepEqual(added[0].completedBy, { role: 'phayu', engine: 'codex' });
    assert.equal(added[0].createdAt, '2026-01-02T03:04:05Z');
    // aw never commits the team's task log
    assert.match(w.git('status', '--porcelain', 'projects/task-log.jsonl').stdout, /M projects\/task-log\.jsonl/);

    // idempotent: the next upgrade appends nothing
    const again = w.upgrade();
    assert.equal(again.status, 0, again.stderr);
    assert.ok(fs.readFileSync(w.file('projects/task-log.jsonl')).equals(after));

    // a row the team adds after the upgrade survives `--rollback` of that upgrade; only the backfill goes
    const later = JSON.stringify({ taskId: 'NEW-1', status: 'in_progress', lastAction: 'after upgrade' }) + '\n';
    fs.appendFileSync(w.file('projects/task-log.jsonl'), later);
    const backups = w.backups().filter((d) => !/-pre-rollback/.test(d)).sort();
    const withLog = backups.filter((d) => fs.existsSync(path.join(w.wf, d, 'projects', 'task-log.jsonl')));
    assert.equal(withLog.length, 1, 'the backfilling upgrade backed the log up');
    const rb = aw(['upgrade', w.wf, '--rollback', withLog[0]], w.parent);
    assert.equal(rb.status, 0, rb.stderr);
    // the backfill lines are blanked in place (never moved around later rows); readers skip blank lines
    const back = fs.readFileSync(w.file('projects/task-log.jsonl'), 'utf8');
    assert.ok(back.startsWith(original.toString('utf8')));
    assert.equal(back.split('\n').filter((l) => l.trim()).join('\n') + '\n', original.toString('utf8') + later);
    assert.ok(!back.includes('"event":"migrate"'));
  } finally { cleanup(w.parent); }
});

// B1 (QA): the backfill never rewrites the task log, so a session appending during the upgrade — or during its automatic
// or manual rollback — loses no row; the rollbacks remove only the backfill rows.
test('task-log backfill + rollbacks under a concurrent appender: no row lost, only backfill rows removed', { skip: (!HAVE_GIT && 'git missing') || (spawnSync('python3', ['--version']).error && 'python3 missing') }, async () => {
  const w = workspace('en');
  const logFile = w.file('projects/task-log.jsonl');
  const legacy = Array.from({ length: 300 }, (_, i) => JSON.stringify({ taskId: `OLD-${i}`, agent: 'phayu', task: `legacy ${i}`, status: 'in_progress', updatedAt: '2026-01-04T00:00:00Z' })).join('\n') + '\n';
  const runWithAppender = async (tag, fn) => {
    const stop = path.join(w.parent, `stop-${tag}`);
    const child = spawn(process.execPath, ['-e', `
      const fs=require('fs');const [f,stop,tag]=process.argv.slice(1);let i=0;
      (function loop(){ if(fs.existsSync(stop)){process.stdout.write(String(i));return;}
        fs.appendFileSync(f, JSON.stringify({taskId:'OLD-1',event:'agent_result',auto:true,actor:{role:'x',engine:'claude'},tag,seq:i++})+'\\n'); setTimeout(loop,0)})()`, logFile, stop, tag], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    await new Promise((r) => setTimeout(r, 300));
    const res = fn();
    fs.writeFileSync(stop, '');
    await new Promise((r) => child.on('exit', r));
    const n = Number(out);
    const seen = new Set(fs.readFileSync(logFile, 'utf8').split('\n').filter((l) => l.includes(`"tag":"${tag}"`)).map((l) => JSON.parse(l).seq));
    assert.ok(n > 10, `appender ran (${n})`);
    assert.equal(seen.size, n, `${tag}: every concurrently appended row is still there`);
    return res;
  };
  const backfillCount = () => fs.readFileSync(logFile, 'utf8').split('\n').filter((l) => l.includes('"event":"migrate"')).length;
  try {
    fs.writeFileSync(logFile, legacy);
    // automatic rollback (failpoint after the backfill) while appending
    const failed = await runWithAppender('fail', () => w.upgrade([], { AW_UPGRADE_FAILPOINT: 'backfill' }));
    assert.notEqual(failed.status, 0);
    assert.equal(backfillCount(), 0, 'the failed upgrade left no backfill row');
    assert.ok(fs.readFileSync(logFile).subarray(0, legacy.length).equals(Buffer.from(legacy)), 'old bytes untouched');
    // a real upgrade while appending
    const up = await runWithAppender('up', () => w.upgrade());
    assert.equal(up.status, 0, up.stderr);
    assert.equal(backfillCount(), 300);
    // manual rollback while appending: backfill gone, both appenders' rows kept
    const backup = w.backups().filter((d) => !/-pre-rollback/.test(d) && fs.existsSync(path.join(w.wf, d, 'projects', 'task-log.jsonl'))).pop();
    const rb = await runWithAppender('rb', () => aw(['upgrade', w.wf, '--rollback', backup], w.parent));
    assert.equal(rb.status, 0, rb.stderr);
    assert.equal(backfillCount(), 0);
    for (const tag of ['fail', 'up']) assert.ok(fs.readFileSync(logFile, 'utf8').includes(`"tag":"${tag}"`), `${tag} rows survive the rollback`);
    assert.ok(fs.readFileSync(logFile).subarray(0, legacy.length).equals(Buffer.from(legacy)));
  } finally { cleanup(w.parent); }
});

// Should-fix (3): a Python name that exists but does not run (the Windows Store stub exits 9009; a shell's 127) is
// skipped for the next name instead of failing the backfill.
test('task-log backfill falls through a broken python3 to python', { skip: (!HAVE_GIT && 'git missing') || process.platform === 'win32' || (spawnSync('python', ['--version']).status !== 0 && 'python missing') }, () => {
  const w = workspace('en');
  try {
    fs.writeFileSync(w.file('projects/task-log.jsonl'), JSON.stringify({ taskId: 'OLD-1', agent: 'phayu', task: 'x', status: 'pending', updatedAt: '2026-01-01T00:00:00Z' }) + '\n');
    const bin = path.join(w.parent, 'fakebin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'python3'), '#!/bin/sh\necho "Python was not found; run without arguments to install from the Microsoft Store" >&2\nexit 127\n', { mode: 0o755 });
    const dry = w.upgrade(['--dry-run'], { PATH: `${bin}${path.delimiter}${process.env.PATH}` });
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /task log: 1 legacy task\(s\) would be backfilled/);
  } finally { cleanup(w.parent); }
});

// 1.11.1: a path inside a submodule / gitlink never fails the scoped commit, and a skill folder that is its own repo
// is never written into.
const SUB = ['-c', 'protocol.file.allow=always'];
function submoduleAdd(w, repo, rel) {
  const r = spawnSync('git', [...SUB, 'submodule', 'add', '-q', repo, rel], { cwd: w.wf, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  assert.equal(r.status, 0, r.stderr);
}
test('upgrade commit: a changed package file inside a submodule is left out of the commit, the rest is committed (no pathspec error)', { skip: !HAVE_GIT && 'git missing' }, () => {
  const w = workspace('en');
  const repos = skillRepos();
  try {
    // .claude/skills/session-start becomes a real submodule whose content is today's package file
    const subRepo = path.join(repos.root, 'session-start-sub');
    fs.mkdirSync(subRepo);
    fs.writeFileSync(path.join(subRepo, 'SKILL.md'), w.rd('.claude/skills/session-start/SKILL.md'));
    const g = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
    g(subRepo, 'init', '-q'); g(subRepo, 'add', '-A'); g(subRepo, 'commit', '-qm', 'v1');
    assert.equal(w.git('rm', '-rq', '.claude/skills/session-start').status, 0);
    fs.rmSync(w.file('.claude/skills/session-start'), { recursive: true, force: true });
    submoduleAdd(w, subRepo, '.claude/skills/session-start');
    assert.equal(w.git('commit', '-qm', 'submodule').status, 0);
    assert.match(w.git('ls-files', '-s', '.claude/skills/session-start').stdout, /^160000 /);
    // the package changed both a file inside the submodule and a normal file
    w.rewind('.claude/skills/session-start/SKILL.md', (t) => t.replace(/\n$/, '\nold line\n'));
    w.rewind('persona/dev-lead.md', (t) => t.replace(/^.*\n/m, '').replace(/^# .*\n/m, '# Dev Lead\n'));
    w.git('add', '-A'); w.git('commit', '-qm', 'previous package state');
    const head = w.git('rev-parse', 'HEAD').stdout.trim();
    const r = w.upgrade();
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.doesNotMatch(r.stdout, /Not committed/);
    assert.match(r.stdout, /inside a submodule \/ separate repository \(\.claude\/skills\/session-start\)/);
    assert.notEqual(w.git('rev-parse', 'HEAD').stdout.trim(), head, 'a commit was made');
    const files = w.git('show', '--name-only', '--relative', '--format=', 'HEAD').stdout.split('\n');
    assert.ok(files.includes('persona/dev-lead.md'), files.join(','));
    assert.ok(!files.some((f) => f.startsWith('.claude/skills/session-start/')), files.join(','));
  } finally { cleanup(w.parent); cleanup(repos.root); }
});

test('skills: a skill folder that is a submodule is never written into (message, record kept); the other skills refresh and commit', { skip: !HAVE_GIT && 'git missing' }, () => {
  const repos = skillRepos();
  const w = workspace('en');
  try {
    submoduleAdd(w, repos.uiux, '.agents/skills/ui-ux-pro-max');
    assert.equal(w.git('commit', '-qm', 'skill submodule').status, 0);
    repos.commit(repos.uiux, (d) => fs.writeFileSync(path.join(d, 'SKILL.md'), 'uiux v2\n'));
    w.rewind('persona/dev-lead.md', (t) => t.replace(/^.*\n/m, '').replace(/^# .*\n/m, '# Dev Lead\n'));
    w.git('add', '-A'); w.git('commit', '-qm', 'previous package state');
    const r = aw(['upgrade', w.wf, '--lang', 'en', '--yes', '--tool', 'both', '--no-office', '--no-self-update'], w.parent, repos.env);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /submodule \/ separate repo — left untouched/);
    assert.doesNotMatch(r.stdout, /Not committed/);
    assert.equal(w.rd('.agents/skills/ui-ux-pro-max/SKILL.md'), 'uiux v1\n', 'the submodule checkout is untouched');
    assert.equal(w.git('-C', '.agents/skills/ui-ux-pro-max', 'status', '--porcelain').stdout, '');
    assert.equal(w.rd('.claude/skills/ui-ux-pro-max/SKILL.md'), 'uiux v2\n', 'the regular tree still refreshes');
    assert.ok(w.git('ls-files', '.claude/skills/planning-and-task-breakdown').stdout.includes('SKILL.md'));
    assert.ok(!JSON.parse(w.rd('.aw/skills.json')).dirs['.agents/skills/ui-ux-pro-max'], 'nothing recorded for the submodule');
    assert.ok(w.git('show', '--name-only', '--relative', '--format=', 'HEAD').stdout.includes('persona/dev-lead.md'));
  } finally { cleanup(w.parent); cleanup(repos.root); }
});

// Round 13 (r12 QA ❌ nested .claude escape, ⚠️ persona/ direct write) — protected config names at EVERY depth, Claude
// config isolation outside the workflow root, persona/ protected. Synthetic folders and files only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OFFICE_DIR, rm } from './helpers.mjs';
import { protectedPaths, isProtectedPath, claudeDenyRules, codexNestedDeny, nestedGitReadOnly, codexProfile, PROTECTED_IN_WORKFLOW, PROTECTED_IN_EVERY_ROOT } from '../lib/protect.mjs';
import { chatCommand, claudeIsolationArgs, officeHookSettings, claudeAgentsJson, permissionsFor } from '../lib/engines.mjs';
import { createProposalStore, assessRisk } from '../lib/proposals.mjs';

// <base>/agents-workflow with office hook files copied in, a .claude/agents file and projects/app (+ a nested git repo)
const fixture = () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-r13-')));
  const root = path.join(base, 'agents-workflow');
  for (const d of ['persona', 'office/hooks', '.claude/agents', 'projects/app/src', 'projects/app/.git/hooks', 'projects/lib/deep/repo/.git']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.copyFileSync(path.join(OFFICE_DIR, 'claude-settings.office.json'), path.join(root, 'office', 'claude-settings.office.json'));
  fs.writeFileSync(path.join(root, 'office', 'hooks', 'claude-hook.mjs'), '// synthetic');
  fs.writeFileSync(path.join(root, '.claude', 'agents', 'dev.md'), '---\nname: พายุ Dev Lead\ndescription: synthetic dev\ntools: Read, Edit\nhooks: {"Stop":[]}\n---\nsynthetic prompt\n');
  fs.writeFileSync(path.join(root, 'projects', 'app', '.git', 'config'), '[core]\n');
  fs.writeFileSync(path.join(root, 'projects', 'lib', 'deep', 'repo', '.git', 'config'), '[core]\n');
  // round 14: a git dir is recognised by its signature (HEAD + objects/ + refs/), as git itself does
  for (const gd of ['projects/app/.git', 'projects/lib/deep/repo/.git']) {
    for (const d of ['objects', 'refs']) fs.mkdirSync(path.join(root, gd, d), { recursive: true });
    fs.writeFileSync(path.join(root, gd, 'HEAD'), 'ref: refs/heads/main\n');
  }
  fs.writeFileSync(path.join(root, 'persona', 'dev-lead.md'), 'synthetic persona');
  return { base, root, app: path.join(root, 'projects', 'app') };
};

test('persona/ is a protected workflow path; config names are protected at any depth of a writable root', () => {
  assert.ok(PROTECTED_IN_WORKFLOW.includes('persona'));
  const list = protectedPaths('/w/aw', ['/w/aw', '/w/app']);
  assert.ok(isProtectedPath('/w/aw/persona/sneaky.md', list, ['/w/aw']));
  for (const n of PROTECTED_IN_EVERY_ROOT) {
    assert.ok(isProtectedPath(`/w/aw/projects/app/${n}`, list, ['/w/aw', '/w/app']), n);
    assert.ok(isProtectedPath(`/w/aw/projects/app/${n}/x`, list, ['/w/aw', '/w/app']), `${n}/x`);
    assert.ok(isProtectedPath(`/w/app/a/b/c/${n}/x`, list, ['/w/aw', '/w/app']), `deep ${n}`);
  }
  assert.ok(!isProtectedPath('/w/aw/projects/app/src/a.ts', list, ['/w/aw']));
  assert.ok(!isProtectedPath('/w/aw/projects/app/scripts/build.sh', list, ['/w/aw']), 'scripts/ is protected in the workflow root only');
  assert.ok(!isProtectedPath('/w/aw/projects/app/.claudex/a', list, ['/w/aw']), 'whole segment match only');
  assert.ok(!isProtectedPath('/elsewhere/.claude/x', list, ['/w/aw']), 'outside every root: not ours to judge');
});

test('Claude deny rules: `<root>/**/<name>` (+ /**) for every config name and writable root', () => {
  const rules = claudeDenyRules([], ['/w/aw', '/w/app']);
  for (const r of ['//w/aw', '//w/app']) for (const n of PROTECTED_IN_EVERY_ROOT) for (const t of ['Edit', 'Write']) {
    assert.ok(rules.includes(`${t}(${r}/**/${n})`) && rules.includes(`${t}(${r}/**/${n}/**)`), `${t} ${r} ${n}`);
  }
  assert.equal(new Set(rules).size, rules.length, 'no duplicates');
  assert.deepEqual(claudeDenyRules([], ['/a,b']), [], 'a root that cannot be written in a rule gets no rule (nor an allow rule)');
  const f = fixture();
  try {
    const deny = permissionsFor('phayu', 'work', 'dev', f.root).claudeDisallowed.split(',');
    assert.ok(deny.includes(`Write(/${f.root}/**/.claude/**)`) && deny.includes(`Edit(/${f.root}/**/.mcp.json)`));
    assert.ok(deny.includes(`Write(/${path.join(f.root, 'persona')}/**)`));
  } finally {
    rm(f.base);
  }
});

test('Codex profile: nested config names glob-denied, nested git dirs read-only as a whole (round 14)', () => {
  const d = Object.fromEntries(codexNestedDeny(['/w/aw']));
  for (const n of ['.claude', '.codex', '.agents', '.vscode', '.mcp.json']) {
    assert.equal(d[`/w/aw/*/**/${n}`], 'deny');
    assert.equal(d[`/w/aw/*/**/${n}/**`], 'deny');
  }
  assert.equal(d['/w/aw/*/**/.git/hooks'], 'deny');
  assert.ok(!('/w/aw/*/**/.git' in d), 'nested .git itself is not denied (git would break)');
  const f = fixture();
  try {
    const ro = nestedGitReadOnly([f.root]);
    assert.ok(ro.includes(path.join(f.app, '.git')));
    assert.ok(ro.includes(path.join(f.root, 'projects', 'lib', 'deep', 'repo', '.git')));
    const prof = codexProfile({ writeRoots: [f.root], protect: protectedPaths(f.root, [f.root]), tmpWritable: false });
    assert.ok(prof.includes(`${JSON.stringify(path.join(f.app, '.git'))}="read"`));
    assert.ok(prof.includes(`${JSON.stringify(`${f.root}/*/**/.claude/**`)}="deny"`));
    assert.ok(prof.includes(`${JSON.stringify(path.join(f.root, 'persona'))}="read"`));
    const argv = chatCommand({ engine: 'codex', role: 'phayu', root: f.root, cwd: f.app });
    assert.ok(argv.some((a) => a.includes('*/**/.claude/**')), 'codex write turn carries the nested denies');
  } finally {
    rm(f.base);
  }
});

test('Claude isolation (v1.7.0): EVERY standard turn — the root included — loads no settings file; office hooks (+ root subagents) via flags', () => {
  const f = fixture();
  try {
    // field report: at the root the project's .claude/settings.json allows (Bash(node:*) …) widened the orchestrator's Bash
    assert.deepEqual(claudeIsolationArgs(f.root, f.root).slice(0, 3), ['--setting-sources', '', '--settings']);
    const iso = claudeIsolationArgs(f.root, f.app);
    assert.deepEqual(iso.slice(0, 3), ['--setting-sources', '', '--settings']);
    const s = JSON.parse(iso[3]);
    const events = Object.keys(JSON.parse(fs.readFileSync(path.join(OFFICE_DIR, 'claude-settings.office.json'), 'utf8')).hooks);
    assert.deepEqual(Object.keys(s.hooks), events, 'every office hook event');
    const cmd = s.hooks.PreToolUse[0].hooks[0].command;
    assert.equal(cmd, `node "${path.join(f.root, 'office', 'hooks', 'claude-hook.mjs')}"`, 'absolute path, not CLAUDE_PROJECT_DIR');
    assert.equal(s.hooks.PreToolUse[0].matcher, '*');
    assert.ok(!iso.includes('--agents'), 'no subagents for a non-delegating turn');
    // orchestrator: the root's subagents come along, without frontmatter hooks
    const del = claudeIsolationArgs(f.root, f.app, { delegate: true });
    const agents = JSON.parse(del[del.indexOf('--agents') + 1]);
    assert.deepEqual(agents['พายุ Dev Lead'], { description: 'synthetic dev', prompt: 'synthetic prompt', tools: ['Read', 'Edit'] });
    assert.equal(claudeAgentsJson(path.join(f.base, 'none')), null);
    // chatCommand wires it for every standard Claude turn, at the root and outside it (read-only turns too)
    for (const role of ['phayu', 'taifoon', 'angpao']) {
      for (const cwd of [f.app, f.root]) {
        const argv = chatCommand({ engine: 'claude', role, root: f.root, cwd, newSessionId: 'u-1' });
        assert.equal(argv[argv.indexOf('--setting-sources') + 1], '', `${role} in ${cwd}`);
      }
      // full access: like the extension — every setting source (no --setting-sources at all)
      assert.ok(!chatCommand({ engine: 'claude', role, root: f.root, cwd: f.root, newSessionId: 'u-1', access: 'full' }).includes('--setting-sources'), `${role} full`);
    }
    // no office hooks installed / unsafe path → still isolated, just without hooks
    fs.rmSync(path.join(f.root, 'office', 'hooks', 'claude-hook.mjs'));
    assert.equal(officeHookSettings(f.root), '{}');
  } finally {
    rm(f.base);
  }
});

test('proposals: a refused nested config write and a persona/ write become cards; risk judged at any depth', () => {
  assert.deepEqual(assessRisk('projects/app/.claude/settings.json', '{}', '{"hooks":{}}'), { level: 'high', reasons: ['hooks'] });
  assert.equal(assessRisk('projects/app/.mcp.json', null, '{}').reasons[0], 'mcp_or_codex_config');
  assert.ok(assessRisk('persona/sneaky.md', null, 'x').reasons.includes('persona_prompt'));
  assert.equal(assessRisk('projects/app/scripts/x.txt', null, 'x').level, 'normal', 'project scripts/ is not office code');
  const f = fixture();
  try {
    const store = createProposalStore({ root: f.root, log: false });
    const p = store.fromWrite({ abs: path.join(f.app, '.claude', 'settings.json'), content: '{"hooks":{"SessionStart":[]}}\n' });
    assert.equal(p.risk.level, 'high');
    const q = store.fromWrite({ abs: path.join(f.root, 'persona', 'sneaky.md'), content: 'synthetic\n' });
    assert.equal(q.risk.level, 'high');
    assert.throws(() => store.fromWrite({ abs: path.join(f.app, '.git', 'hooks', 'pre-commit'), content: 'x' }), (e) => e.code === 'not_proposable');
    assert.throws(() => store.fromWrite({ abs: path.join(f.app, 'src', 'a.ts'), content: 'x' }), (e) => e.code === 'not_protected');
  } finally {
    rm(f.base);
  }
});

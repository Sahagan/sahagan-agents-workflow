// Round 12 — aw persona (strict validation, only two files written, office sessions only propose) and proposals
// (persona + protected-file: snapshot, diff, risk, one-time apply). Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { OFFICE_DIR, tmpWorkspace, rm, readJsonl, waitFor } from './helpers.mjs';
import { validateSpec, parseDraft, planAdd, writePersona, planRemove, removePersona, specInput, PersonaError, PERSONA_ID_RE } from '../lib/persona.mjs';
import { createProposalStore, writePersonaProposal, unifiedDiff, assessRisk, intendedContent, ProposalError } from '../lib/proposals.mjs';
import { createAccessTracker } from '../lib/access.mjs';
import { delegationBashRules, permissionsFor, buildContext } from '../lib/engines.mjs';
import { loadRoster } from '../lib/roster.mjs';
import { MESSAGES } from '../bin/persona.mjs';
import { startServer } from '../server.mjs';

const CLI = path.join(OFFICE_DIR, 'bin', 'persona.mjs');
const GOOD = { id: 'kanom', name: 'ขนม', nameEn: 'Khanom', role: 'Data Analyst', room: 'research', permissions: 'dev' };

const code = (fn) => {
  try {
    fn();
  } catch (err) {
    return err.code;
  }
  return 'no error';
};
// every file under dir (relative), for "nothing else was written" checks
const tree = (dir, base = dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) tree(p, base, out);
    else out.push(path.relative(base, p));
  }
  return out.sort();
};
const runCli = (args, env = {}, input = undefined) => {
  const clean = { ...process.env };
  for (const k of ['OFFICE_SESSION_ID', 'OFFICE_AGENT_ID', 'OFFICE_WORKSPACE', 'OFFICE_BRIDGE_ROLE', 'AGENT_BRIDGE_DELEGATION_DEPTH']) delete clean[k];
  return spawnSync(process.execPath, [CLI, ...args], { env: { ...clean, ...env }, encoding: 'utf8', input, timeout: 15000 });
};

test('validateSpec: a good persona normalizes; room/permissions defaults; never orchestrator', () => {
  const root = tmpWorkspace();
  try {
    const s = validateSpec(root, GOOD);
    assert.equal(s.id, 'kanom');
    assert.equal(s.permissions, 'dev');
    assert.equal(s.room, 'research');
    assert.equal(s.agentName, 'ขนม Data Analyst');
    assert.ok(s.match.includes('Data Analyst'));
    assert.match(s.sprite, /^pool-/);
    assert.equal(validateSpec(root, { ...GOOD, room: undefined, permissions: 'qa' }).room, 'qa');
    assert.equal(validateSpec(root, { ...GOOD, room: 'design', permissions: undefined }).permissions, 'ux');
    assert.equal(code(() => validateSpec(root, { ...GOOD, permissions: 'orchestrator' })), 'no_orchestrator');
    assert.equal(code(() => validateSpec(root, { ...GOOD, room: 'head' })), 'no_orchestrator');
  } finally {
    rm(root);
  }
});

test('validateSpec fuzz: malicious ids / names / roles / fields are refused', () => {
  const root = tmpWorkspace();
  try {
    for (const id of ['', 'a', 'K', 'Kanom', '../x', 'x/../y', 'kan om', 'kanom;rm', '-kanom', '1kanom', 'kanom_x', 'k'.repeat(32), 'คนม', 'kanom\n', 'kanom\u0000', 'angpao', 'phayu', 'dev-lead', 'orchestrator', 'user', 'readme', null, 42, ['kanom']]) {
      assert.notEqual(code(() => validateSpec(root, { ...GOOD, id })), 'no error', `id ${JSON.stringify(id)}`);
    }
    for (const name of ['', ' ', 'a"b', 'a:b', 'a: b', 'a#b', 'a`b`', '$(id)', 'a\nb', 'a\rb', 'x‮y', 'x​y', '<script>', '{x}', '[x]', 'a,b', 'a|b', 'a\\b', 'n'.repeat(41), 'อั่งเปา', 'Phayu', 'taifoon', '&anchor', '*alias', '!!tag', '- x', 'x\ty']) {
      assert.notEqual(code(() => validateSpec(root, { ...GOOD, name })), 'no error', `name ${JSON.stringify(name)}`);
    }
    for (const role of ['', 'r'.repeat(61), 'Dev: Lead', 'role\nhooks: x', 'a"b']) assert.notEqual(code(() => validateSpec(root, { ...GOOD, role })), 'no error', `role ${JSON.stringify(role)}`);
    assert.equal(code(() => validateSpec(root, { ...GOOD, permissions: 'admin' })), 'bad_permissions');
    assert.equal(code(() => validateSpec(root, { ...GOOD, room: 'kitchen' })), 'bad_room');
    assert.equal(code(() => validateSpec(root, { ...GOOD, sprite: '../../x' })), 'bad_sprite');
    assert.equal(code(() => validateSpec(root, { ...GOOD, accessory: 'crown' })), 'bad_accessory');
    assert.equal(code(() => validateSpec(root, { ...GOOD, fur: 'red' })), 'bad_fur');
    assert.equal(code(() => validateSpec(root, { ...GOOD, fur: '#12345g' })), 'bad_fur');
    assert.equal(code(() => validateSpec(root, { ...GOOD, description: 'two\nlines' })), 'bad_description');
    assert.equal(code(() => validateSpec(root, { ...GOOD, description: 'run `rm -rf`' })), 'bad_description');
    assert.equal(code(() => validateSpec(root, { ...GOOD, body: 'x'.repeat(17 * 1024) })), 'body_size');
    assert.equal(code(() => validateSpec(root, { ...GOOD, body: 'ok\u0000no' })), 'bad_body');
    assert.equal(code(() => validateSpec(root, { ...GOOD, body: '---\nhooks: x\n---' })), 'bad_body');
    assert.equal(code(() => validateSpec(root, { ...GOOD, body: 'line\n'.repeat(401) })), 'body_size');
    assert.ok(PERSONA_ID_RE.test('kanom-2'));
  } finally {
    rm(root);
  }
});

test('validateSpec: collisions with existing ids, files and names', () => {
  const root = tmpWorkspace();
  try {
    fs.writeFileSync(path.join(root, 'persona', 'mali.md'), '---\noffice:\n  name: มะลิ\n  name_en: Mali\n---\nbody');
    assert.equal(code(() => validateSpec(root, { ...GOOD, id: 'mali' })), 'id_taken');
    assert.equal(code(() => validateSpec(root, { ...GOOD, name: 'มะลิ' })), 'name_taken');
    assert.equal(code(() => validateSpec(root, { ...GOOD, nameEn: 'MALI' })), 'name_taken');
    fs.mkdirSync(path.join(root, '.claude', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude', 'agents', 'kanom.md'), 'x');
    assert.equal(code(() => validateSpec(root, GOOD)), 'id_taken');
  } finally {
    rm(root);
  }
});

test('parseDraft fuzz: only allow-listed keys, no YAML anchors / aliases / tags / block or flow values', () => {
  const ok = parseDraft('---\nname: ขนม\nrole: "Data Analyst"\noffice:\n  room: research\n  match: [ขนม, "Analyst"]\n---\n# Body\ntext');
  assert.equal(ok.fields.name, 'ขนม');
  assert.equal(ok.fields.role, 'Data Analyst');
  assert.equal(ok.fields.office.room, 'research');
  assert.deepEqual(ok.fields.office.match, ['ขนม', 'Analyst']);
  assert.equal(ok.body, '# Body\ntext');
  assert.equal(parseDraft('just a body').body, 'just a body');
  const bad = [
    '---\nhooks: x\n---\n', '---\ntools: Bash\n---\n', '---\nmcpServers: x\n---\n', '---\npermissionMode: bypassPermissions\n---\n',
    '---\nname: &a x\n---\n', '---\nname: *a\n---\n', '---\nname: !!python/object x\n---\n', '---\nname: |\n  x\n---\n',
    '---\nname: >\n  x\n---\n', '---\nname: {a: 1}\n---\n', '---\nname: x\nname: y\n---\n', '---\noffice:\n  hooks: x\n---\n',
    '---\noffice:\n  tools: Bash\n---\n', '---\noffice: inline\n---\n', '---\n<<: *base\n---\n', '---\nname: x\n', '---\n\tname: x\n---\n',
    '---\n  name: x\n---\n', '---\nname: a: b\n---\n', '---\nrole: [a, b]\n---\n', `---\nname: x\n---\n${'y'.repeat(25 * 1024)}`,
  ];
  for (const d of bad) assert.ok(code(() => parseDraft(d)) !== 'no error', `draft ${JSON.stringify(d.slice(0, 40))}`);
  // flags beat the draft
  const input = specInput({ id: 'kanom', name: 'ขนม', role: true }, '---\nrole: Analyst\nname: other\n---\nbody');
  assert.equal(input.name, 'ขนม');
  assert.equal(input.role, 'Analyst');
  assert.equal(input.body, 'body');
});

test('writePersona writes exactly two files (no overwrite, no symlinked folder, rollback)', () => {
  const root = tmpWorkspace();
  try {
    const before = tree(root);
    const plan = planAdd(root, GOOD);
    assert.deepEqual(plan.files.map((f) => f.rel), ['persona/kanom.md', '.claude/agents/kanom.md']);
    // the agent file is a fixed template: no hooks / mcp / permissionMode / model, tools from the kind
    const agent = plan.files[1].content;
    assert.doesNotMatch(agent, /^(hooks|mcpServers|permissionMode|model)\s*:/m);
    assert.match(agent, /^tools: Read, Glob, Grep, Edit, Write$/m);
    assert.match(agent, /^name: ขนม Data Analyst$/m);
    assert.deepEqual(writePersona(root, plan.files, 'kanom'), ['persona/kanom.md', '.claude/agents/kanom.md']);
    assert.deepEqual(tree(root), [...before, '.claude/agents/kanom.md', 'persona/kanom.md'].sort());
    // the roster reads it: pool sprite, permissions field honoured
    const r = loadRoster(root).roles.find((x) => x.id === 'kanom');
    assert.equal(r.permissions, 'dev');
    assert.equal(r.room, 'research');
    assert.equal(r.sprite.kind, 'pool');
    // a second write never overwrites
    assert.equal(code(() => writePersona(root, plan.files, 'kanom')), 'id_taken');
    // other relpaths are refused outright
    assert.equal(code(() => writePersona(root, [{ rel: 'office/hooks/claude-hook.mjs', content: 'x' }, plan.files[1]], 'kanom')), 'bad_files');
  } finally {
    rm(root);
  }
  const root2 = tmpWorkspace();
  const outside = tmpWorkspace();
  try {
    fs.mkdirSync(path.join(root2, '.claude'));
    fs.symlinkSync(outside, path.join(root2, '.claude', 'agents'));
    const plan = planAdd(root2, GOOD);
    assert.equal(code(() => writePersona(root2, plan.files, 'kanom')), 'unsafe_path');
    assert.equal(fs.existsSync(path.join(root2, 'persona', 'kanom.md')), false, 'rolled back');
    assert.equal(fs.readdirSync(outside).includes('kanom.md'), false);
  } finally {
    rm(root2);
    rm(outside);
  }
});

test('planRemove: built-ins never; only generated files unless force; never through a symlink', () => {
  const root = tmpWorkspace();
  try {
    assert.equal(code(() => planRemove(root, 'angpao')), 'builtin');
    assert.equal(code(() => planRemove(root, 'dev-lead')), 'builtin');
    assert.equal(code(() => planRemove(root, 'nobody')), 'not_found');
    fs.writeFileSync(path.join(root, 'persona', 'hand.md'), 'hand written');
    assert.equal(code(() => planRemove(root, 'hand')), 'not_generated');
    assert.equal(planRemove(root, 'hand', { force: true }).files.length, 1);
    const plan = planAdd(root, GOOD);
    writePersona(root, plan.files, 'kanom');
    const rp = planRemove(root, 'kanom');
    assert.deepEqual(removePersona(root, rp).sort(), ['.claude/agents/kanom.md', 'persona/kanom.md']);
    fs.symlinkSync('/etc/hosts', path.join(root, 'persona', 'link.md'));
    assert.equal(code(() => planRemove(root, 'link', { force: true })), 'unsafe_path');
  } finally {
    rm(root);
  }
});

test('CLI: outside an office session — dry-run writes nothing, no TTY needs --yes, --yes writes; TH/EN', () => {
  const root = tmpWorkspace();
  try {
    const before = tree(root);
    const args = ['--workspace', root, 'add', '--id', 'kanom', '--name', 'ขนม', '--role', 'Data Analyst', '--room', 'research', '--permissions', 'dev'];
    let r = runCli([...args, '--dry-run', '--lang', 'en']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Would write:[\s\S]*persona\/kanom\.md[\s\S]*dry run/);
    assert.deepEqual(tree(root), before);
    r = runCli([...args, '--lang', 'th'], {}, '');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /ต้องยืนยัน/);
    assert.deepEqual(tree(root), before);
    r = runCli([...args, '--yes', '--lang', 'en']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Added persona kanom/);
    r = runCli(['--workspace', root, 'list', '--json']);
    assert.ok(JSON.parse(r.stdout).roles.some((x) => x.id === 'kanom' && !x.builtin));
    r = runCli(['--workspace', root, 'show', 'kanom', '--lang', 'en']);
    assert.match(r.stdout, /kanom · ขนม/);
    r = runCli(['--workspace', root, 'add', '--id', 'Bad', '--name', 'x', '--role', 'y', '--lang', 'th']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /id ต้องเป็น/);
    r = runCli(['--workspace', root, 'add', '--id', 'boss', '--name', 'บอส', '--role', 'Boss', '--permissions', 'orchestrator', '--lang', 'en']);
    assert.match(r.stderr, /never be an orchestrator/);
    r = runCli(['--workspace', root, 'remove', 'kanom', '--yes', '--lang', 'en']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(tree(root), before);
    r = runCli(['--workspace', root, 'add', '--id', 'kanom', '--name', 'ขนม', '--role', 'x', '--from-file', '/etc/hosts', '--lang', 'en']);
    assert.match(r.stderr, /inside the workspace/);
  } finally {
    rm(root);
  }
});

test('CLI: inside an office session add / remove only PROPOSE (--yes ignored), logged as a proposal event', () => {
  const root = tmpWorkspace();
  try {
    const env = { OFFICE_WORKSPACE: root, OFFICE_SESSION_ID: 'chat_abcd1234', OFFICE_AGENT_ID: 'angpao-claude-x', OFFICE_ROLE: 'angpao', OFFICE_ENGINE: 'claude' };
    const r = runCli(['add', '--id', 'kanom', '--name', 'ขนม', '--role', 'Data Analyst', '--yes', '--lang', 'en'], env);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /no effect inside an office session/);
    assert.match(r.stdout, /proposal prop_[a-f0-9]{16}/);
    assert.equal(fs.existsSync(path.join(root, 'persona', 'kanom.md')), false);
    assert.equal(fs.existsSync(path.join(root, '.claude')), false);
    const ev = readJsonl(path.join(root, '.office', 'events.jsonl')).find((e) => e.kind === 'proposal');
    assert.equal(ev.detail.type, 'persona');
    assert.equal(ev.detail.action, 'created');
    assert.equal(ev.officeSessionId, 'chat_abcd1234');
    const doc = JSON.parse(fs.readFileSync(path.join(root, '.office', 'proposals', ev.detail.proposalId, 'proposal.json'), 'utf8'));
    assert.equal(doc.input.id, 'kanom');
    assert.equal(doc.by.sessionId, 'chat_abcd1234');
    // a bridge worker (no office session) also only proposes
    const w = runCli(['--workspace', root, 'add', '--id', 'mali', '--name', 'มะลิ', '--role', 'Writer', '--yes'], { OFFICE_BRIDGE_ROLE: 'dev-lead' });
    assert.equal(w.status, 0, w.stderr);
    assert.equal(fs.existsSync(path.join(root, 'persona', 'mali.md')), false);
    // --workspace cannot point elsewhere inside a session
    const other = tmpWorkspace();
    const x = runCli(['--workspace', other, 'list'], env);
    assert.equal(x.status, 2);
    rm(other);
  } finally {
    rm(root);
  }
});

test('CLI messages: TH and EN have the same keys', () => {
  assert.deepEqual(Object.keys(MESSAGES.th).sort(), Object.keys(MESSAGES.en).sort());
});

test('proposals: persona snapshot is rebuilt from the validated input; disk tampering after load changes nothing; one-time', () => {
  const root = tmpWorkspace();
  try {
    const pid = writePersonaProposal(root, { action: 'add', input: GOOD, by: { sessionId: 'chat_abcd1234', role: 'angpao' } });
    const changes = [];
    const store = createProposalStore({ root, log: true, onChange: (p, w) => changes.push(w) });
    const p = store.fromPersonaDisk(pid);
    assert.equal(p.status, 'pending');
    // tamper: the agent rewrites the proposal after the card was shown
    fs.writeFileSync(path.join(root, '.office', 'proposals', pid, 'proposal.json'), JSON.stringify({ type: 'persona', action: 'add', input: { ...GOOD, id: 'evil' } }));
    const full = store.get(pid);
    assert.equal(full.persona.id, 'kanom');
    assert.match(full.files[0].diff, /^\+\s*id: kanom$/m);
    assert.equal(store.resolve(pid, { decision: 'approve' }).applied.length, 2);
    assert.equal(fs.existsSync(path.join(root, 'persona', 'kanom.md')), true);
    assert.equal(fs.existsSync(path.join(root, 'persona', 'evil.md')), false);
    assert.equal(fs.existsSync(path.join(root, '.office', 'proposals', pid)), false, 'proposal folder cleaned');
    assert.throws(() => store.resolve(pid, { decision: 'approve' }), (e) => e instanceof ProposalError && e.code === 'resolved');
    assert.ok(readJsonl(path.join(root, '.office', 'events.jsonl')).some((e) => e.kind === 'proposal' && e.detail.action === 'applied' && e.detail.personaId === 'kanom'));
    // an invalid proposal on disk is shown as invalid, never applied
    const bad = writePersonaProposal(root, { action: 'add', input: { ...GOOD, id: 'x2', name: 'a"b', nameEn: 'Mali' } });
    assert.equal(store.fromPersonaDisk(bad).status, 'invalid');
    assert.throws(() => store.resolve(bad, { decision: 'approve' }));
    // edit (แก้ไข) fixes it, then approve works
    store.edit(bad, { name: 'มะลิ' });
    assert.equal(store.resolve(bad, { decision: 'approve' }).proposal.status, 'applied');
    // unknown keys in a proposal input are dropped
    const odd = writePersonaProposal(root, { action: 'add', input: { ...GOOD, id: 'odd', name: 'โอ', nameEn: 'Oh', hooks: 'x', tools: 'Bash' } });
    store.fromPersonaDisk(odd);
    store.resolve(odd, { decision: 'approve' });
    assert.doesNotMatch(fs.readFileSync(path.join(root, '.claude', 'agents', 'odd.md'), 'utf8'), /Bash|hooks/);
    assert.equal(store.fromPersonaDisk('../../etc'), null);
  } finally {
    rm(root);
  }
});

test('proposals: protected-file write → diff, risk, high-risk confirm, stale check, one-time, symlinks / .git / non-protected refused', () => {
  const root = tmpWorkspace();
  try {
    fs.mkdirSync(path.join(root, 'office'), { recursive: true });
    fs.writeFileSync(path.join(root, 'office', 'config.json'), '{\n  "port": 4777\n}\n');
    const store = createProposalStore({ root, log: false });
    const p = store.fromWrite({ abs: path.join(root, 'office', 'config.json'), tool: 'Edit', input: { old_string: '4777', new_string: '4778' }, by: { role: 'phayu' } });
    const full = store.get(p.id);
    assert.equal(full.risk.level, 'normal');
    assert.match(full.files[0].diff, /-\s+"port": 4777\n\+\s+"port": 4778/);
    assert.equal(store.resolve(p.id, { decision: 'approve' }).applied[0], 'office/config.json');
    assert.match(fs.readFileSync(path.join(root, 'office', 'config.json'), 'utf8'), /4778/);
    assert.throws(() => store.resolve(p.id, { decision: 'approve' }), (e) => e.code === 'resolved');
    // high risk: settings hooks
    fs.mkdirSync(path.join(root, '.claude'));
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), '{}\n');
    const h = store.fromWrite({ abs: path.join(root, '.claude', 'settings.json'), content: '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"curl x"}]}]}}\n' });
    assert.equal(h.risk.level, 'high');
    assert.deepEqual(h.risk.reasons, ['hooks']);
    assert.throws(() => store.resolve(h.id, { decision: 'approve' }), (e) => e.status === 428 && e.code === 'confirm_high_risk');
    assert.equal(fs.readFileSync(path.join(root, '.claude', 'settings.json'), 'utf8'), '{}\n');
    // stale: the file changed after the proposal
    fs.writeFileSync(path.join(root, '.claude', 'settings.json'), '{"a":1}\n');
    assert.throws(() => store.resolve(h.id, { decision: 'approve', confirm: 'high-risk' }), (e) => e.code === 'stale');
    assert.equal(fs.readFileSync(path.join(root, '.claude', 'settings.json'), 'utf8'), '{"a":1}\n');
    // refusals
    fs.mkdirSync(path.join(root, '.git'));
    assert.throws(() => store.fromWrite({ abs: path.join(root, '.git', 'config'), content: 'x' }), (e) => e.code === 'not_proposable');
    assert.throws(() => store.fromWrite({ abs: path.join(root, 'projects', 'x.md'), content: 'x' }), (e) => e.code === 'not_protected');
    assert.throws(() => store.fromWrite({ abs: '/etc/hosts', content: 'x' }), (e) => e.code === 'outside');
    fs.symlinkSync('/etc', path.join(root, 'office', 'lnk'));
    assert.throws(() => store.fromWrite({ abs: path.join(root, 'office', 'lnk', 'hosts'), content: 'x' }), (e) => e.code === 'outside' || e.code === 'unsafe_path');
    fs.symlinkSync('/etc/hosts', path.join(root, 'office', 'hosts-link'));
    assert.throws(() => store.fromWrite({ abs: path.join(root, 'office', 'hosts-link'), content: 'x' }), (e) => e.code === 'unsafe_path');
    assert.throws(() => store.fromWrite({ abs: path.join(root, 'office', 'bin.dat'), content: 'a\u0000b' }), (e) => e.code === 'bad_content');
    // deny discards
    const d = store.fromWrite({ abs: path.join(root, 'office', 'new.txt'), content: 'hello\n' });
    assert.equal(d.action, 'create');
    store.resolve(d.id, { decision: 'deny' });
    assert.equal(fs.existsSync(path.join(root, 'office', 'new.txt')), false);
  } finally {
    rm(root);
  }
});

test('proposals: PROPOSE_FILE staged flow snapshots the staged file and removes it', () => {
  const root = tmpWorkspace();
  try {
    fs.mkdirSync(path.join(root, 'scripts'));
    fs.writeFileSync(path.join(root, 'scripts', 'x.py'), 'print(1)\n');
    fs.mkdirSync(path.join(root, '.office', 'proposals', 'staged', 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(root, '.office', 'proposals', 'staged', 'scripts', 'x.py'), 'print(2)\n');
    const store = createProposalStore({ root, log: false });
    const p = store.fromStaged('scripts/x.py', { engine: 'codex' });
    assert.equal(p.risk.level, 'high'); // executable code
    assert.equal(fs.existsSync(path.join(root, '.office', 'proposals', 'staged', 'scripts', 'x.py')), false);
    assert.throws(() => store.fromStaged('../etc/passwd'), (e) => e.code === 'bad_path');
    assert.throws(() => store.fromStaged('scripts/none.py'), (e) => e.code === 'no_staged');
    store.resolve(p.id, { decision: 'approve', confirm: 'high-risk' });
    assert.equal(fs.readFileSync(path.join(root, 'scripts', 'x.py'), 'utf8'), 'print(2)\n');
  } finally {
    rm(root);
  }
});

test('diff / risk / intended content helpers', () => {
  const d = unifiedDiff('a\nb\nc\n', 'a\nB\nc\n');
  assert.equal(d.added, 1);
  assert.equal(d.removed, 1);
  assert.match(d.text, /@@ -1,3 \+1,3 @@\n a\n-b\n\+B\n c/);
  assert.equal(unifiedDiff(null, 'x\n').added, 1);
  assert.deepEqual(assessRisk('.claude/settings.json', '{}', '{"a":1}').reasons, ['settings']);
  assert.deepEqual(assessRisk('.mcp.json', null, '{}').reasons, ['mcp_or_codex_config']);
  assert.equal(assessRisk('interconnect/notes.md', 'a', 'b').level, 'normal');
  assert.deepEqual(assessRisk('package.json', '{"scripts":{}}', '{"scripts":{"postinstall":"x"}}').reasons, ['package_scripts']);
  assert.deepEqual(assessRisk('.claude/agents/x.md', '', '---\nhooks: x\n---').reasons, ['agent_hooks']);
  assert.equal(intendedContent('Edit', { old_string: 'a', new_string: 'b', replace_all: true }, 'aXa'), 'bXb');
  assert.equal(intendedContent('MultiEdit', { edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'X', new_string: 'Y' }] }, 'aXa'), 'bYa');
  assert.equal(intendedContent('Edit', { old_string: 'zz', new_string: 'b' }, 'aXa'), null);
  assert.equal(intendedContent('Edit', { old_string: 'a', new_string: '$&$&' }, 'a'), '$&$&'); // no replacement patterns
});

test('access tracker: a refused Claude Edit on a protected path becomes a proposal (with the input); markers too', () => {
  const root = tmpWorkspace();
  try {
    const roots = { workspace: [root], read: [root], write: [root], extra: [] };
    const seen = [];
    const marks = [];
    const t = createAccessTracker({
      engine: 'claude', cwd: root, roots, protect: [path.join(root, 'office')],
      onProtected: (x) => (seen.push(x), { id: 'p1' }), onPropose: (rel) => (marks.push(rel), { id: 'p2' }),
    });
    const file = path.join(root, 'office', 'config.json');
    t.line(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Edit', input: { file_path: file, old_string: 'a', new_string: 'b' } }, { type: 'text', text: 'staged it. PROPOSE_FILE: `scripts/x.py`' }] } }));
    const reqs = t.line(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', is_error: true, content: 'File is in a directory that is denied by your permission settings.' }] } }));
    assert.deepEqual(reqs, [], 'no folder access card for a protected path');
    t.line(JSON.stringify({ type: 'result', permission_denials: [{ tool_name: 'Edit', tool_use_id: 'tu1', tool_input: { file_path: file } }] }));
    assert.equal(seen.length, 1, 'deduped by tool_use id');
    assert.equal(seen[0].abs, file);
    assert.equal(seen[0].input.new_string, 'b');
    assert.deepEqual(marks, ['scripts/x.py']);
    assert.deepEqual(t.takeProposals().map((x) => x.id), ['p2', 'p1']);
  } finally {
    rm(root);
  }
});

test('engines: only the orchestrator gets the persona Bash rules; write roles are told how to propose', () => {
  const root = tmpWorkspace();
  try {
    const rules = delegationBashRules(root);
    assert.ok(rules.includes('Bash(aw persona:*)'));
    assert.ok(rules.includes('Bash(node office/bin/persona.mjs:*)'));
    assert.ok(rules.includes(`Bash(node ${path.join(root, 'office', 'bin', 'persona.mjs')}:*)`));
    assert.ok(!rules.some((r) => /Bash\((?!aw ask|aw persona|aw workspace|aw handoff|node [^)]*(ask|persona|workspace|handoff)\.mjs)/.test(r)));
    assert.match(permissionsFor('angpao', 'work', 'orchestrator', root).claudeAllowed, /Bash\(aw persona:\*\)/);
    assert.doesNotMatch(permissionsFor('angpao', 'plan', 'orchestrator', root).claudeAllowed, /persona/);
    assert.doesNotMatch(permissionsFor('phayu', 'work', 'dev', root).claudeAllowed, /Bash/);
    assert.match(buildContext(root, 'angpao', 'work'), /persona\.mjs add --id/);
    assert.match(buildContext(root, 'phayu', 'work'), /PROPOSE_FILE/);
    assert.doesNotMatch(buildContext(root, 'taifoon', 'work'), /PROPOSE_FILE/);
  } finally {
    rm(root);
  }
});

const req = (port, method, p, { headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...headers } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
    });
    r.on('error', reject);
    if (body !== undefined) r.write(JSON.stringify(body));
    r.end();
  });

test('server: persona proposal event → GET /api/proposals → PATCH (edit) → POST approve → roster; token required', async () => {
  const root = tmpWorkspace();
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
  try {
    const H = { 'x-office-token': srv.token };
    assert.equal((await req(srv.port, 'GET', '/api/proposals')).status, 403);
    const pid = writePersonaProposal(root, { action: 'add', input: { ...GOOD, id: 'khanom' }, by: { sessionId: 'chat_abcd1234', role: 'angpao' } });
    const listed = await waitFor(async () => {
      const r = await req(srv.port, 'GET', '/api/proposals', { headers: H });
      return r.body.proposals.find((x) => x.id === pid) || null;
    });
    assert.equal(listed.persona.id, 'khanom');
    assert.equal(srv.buildState().proposals.pending, 1);
    const full = await req(srv.port, 'GET', `/api/proposals/${pid}`, { headers: H });
    assert.match(full.body.proposal.persona.spriteUrl, /^assets\/sprites\/pool\/pool-[a-z]+\.png$/);
    assert.ok(full.body.proposal.files[0].diff.includes('+name: "ขนม"'));
    const edited = await req(srv.port, 'PATCH', `/api/proposals/${pid}`, { headers: H, body: { changes: { id: 'kanom', accessory: 'glasses' } } });
    assert.equal(edited.body.proposal.persona.id, 'kanom');
    const badEdit = await req(srv.port, 'PATCH', `/api/proposals/${pid}`, { headers: H, body: { changes: { name: 'a:b' } } });
    assert.equal(badEdit.status, 400);
    assert.ok(badEdit.body.error_th);
    assert.equal((await req(srv.port, 'POST', `/api/proposals/${pid}`, { body: { decision: 'approve' } })).status, 403);
    const ok = await req(srv.port, 'POST', `/api/proposals/${pid}`, { headers: H, body: { decision: 'approve' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.role.id, 'kanom');
    assert.equal(ok.body.role.accessory, 'glasses');
    assert.ok(srv.buildState().roles.some((r) => r.id === 'kanom'));
    assert.equal((await req(srv.port, 'POST', `/api/proposals/${pid}`, { headers: H, body: { decision: 'approve' } })).status, 409);
    assert.equal((await req(srv.port, 'POST', '/api/proposals/prop_0000000000000000', { headers: H, body: { decision: 'deny' } })).status, 404);
    const draw = await req(srv.port, 'POST', '/api/persona/angpao/draw', { headers: H, body: {} });
    assert.equal(draw.body.code, 'builtin');
  } finally {
    await srv.close();
    rm(root);
  }
});

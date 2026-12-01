import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadRoster, matchRole, POOL } from '../lib/roster.mjs';

const BUILTINS = ['angpao', 'phayu', 'taifoon', 'timsum', 'bonus'];
const FILE_LIMIT = 64 * 1024;

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'office-roster-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(root, file, body = '# Persona\n') {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body);
  return full;
}

const office = (fields) => `---\noffice:\n${fields.map((field) => '  ' + field).join('\n')}\n---\n# Persona\n`;
const role = (roster, id) => roster.roles.find((entry) => entry.id === id);

test('five built-ins always have their own sprites, rooms, and permissions', (t) => {
  const root = workspace(t);
  const roster = loadRoster(root);
  assert.deepEqual(roster.roles.map(({ id }) => id), BUILTINS);
  assert.deepEqual(roster.warnings, []);
  for (const entry of roster.roles) {
    assert.equal(entry.builtin, true);
    assert.equal(entry.accessory, 'none');
    assert.deepEqual(entry.sprite, { kind: 'builtin', id: entry.id });
    assert.match(entry.source, /^persona\/.+\.md$/);
    assert.equal(matchRole(roster, entry.name), entry.id);
    assert.equal(matchRole(roster, entry.name_en.toUpperCase()), entry.id);
  }
  assert.deepEqual(roster.roles.map(({ room }) => room), ['head', 'dev', 'qa', 'design', 'research']);
  assert.deepEqual(roster.roles.map(({ permissions }) => permissions), ['orchestrator', 'dev', 'qa', 'ux', 'research']);
});

test('built-in aliases and names can be extended while identity, room and sprite stay fixed', (t) => {
  const root = workspace(t);
  write(root, 'persona/qa-lead.md', office([
    'id: new-qa', 'name: หัวหน้าทดสอบ', 'name_en: Test Lead', 'match: [Review Captain]', 'room: head', 'sprite: pool-cow',
  ]));
  write(root, '.claude/agents/qa-lead.md', office(['name: Other name', 'match: [Regression Lead]']));
  write(root, '.agents/agents/quality.md', office(['id: taifoon', 'match: [Quality]']));
  const roster = loadRoster(root);
  assert.deepEqual(roster.roles.map(({ id }) => id), BUILTINS);
  const qa = role(roster, 'taifoon');
  assert.equal(qa.name, 'หัวหน้าทดสอบ');
  assert.equal(qa.name_en, 'Test Lead');
  assert.equal(qa.room, 'qa');
  assert.equal(qa.permissions, 'qa');
  assert.deepEqual(qa.sprite, { kind: 'builtin', id: 'taifoon' });
  assert.equal(qa.source, 'persona/qa-lead.md');
  for (const name of ['QA-LEAD', 'review CAPTAIN', 'Regression Lead', 'Quality', 'ใต้ฝุ่น']) {
    assert.equal(matchRole(roster, name), 'taifoon');
  }
});

test('loads all sources with stable precedence and parses scalar and inline-list metadata', (t) => {
  const root = workspace(t);
  const text = [
    '\uFEFF---', 'name: Fallback', 'office: # directory entry', '    id: KaNom',
    "    name: 'ขนม # 1' # comment", '    name_en: "Dessert: Lab"',
    `    match: [ขนม, Data, "Data, Viz", 'D''Arcy', "R#D", , Analyst] # comment`,
    '    room: research', '    sprite: pool-siamese', '    fur: "#c58b5a"',
    '    accent: #3A7BD5 # accent', '    accessory: headphones', '...',
    'office:', '  name: Body ignored',
  ].join('\r\n');
  write(root, 'persona/dessert.md', text);
  write(root, '.claude/agents/a.md', office(['id: kanom', 'name: Losing duplicate']));
  write(root, '.claude/agents/scribe.md', '---\nname: Scribe Helper\nname_en: Scribe EN\n---\nBody');
  write(root, '.agents/agents/archivist.md', office(['room: design', 'accessory: beret']));
  write(root, 'persona/plain.md');
  write(root, 'persona/README.office.md', office(['id: docs']));
  write(root, '.agents/agents/nested/ignore.md');
  const roster = loadRoster(root);
  assert.deepEqual(roster.warnings, []);
  assert.deepEqual(roster.roles.slice(5).map(({ id }) => id), ['archivist', 'kanom', 'plain', 'scribe']);
  assert.deepEqual(role(roster, 'kanom'), {
    id: 'kanom', name: 'ขนม # 1', name_en: 'Dessert: Lab',
    match: ['kanom', 'dessert', 'ขนม # 1', 'Dessert: Lab', 'ขนม', 'Data', 'Data, Viz', "D'Arcy", 'R#D', 'Analyst'],
    room: 'research', permissions: 'research', sprite: { kind: 'pool', id: 'pool-siamese', palette: { fur: '#c58b5a', accent: '#3A7BD5' } },
    accessory: 'headphones', builtin: false, source: 'persona/dessert.md', roam: true,
  });
  assert.equal(role(roster, 'scribe').name, 'Scribe Helper');
  assert.equal(role(roster, 'scribe').name_en, 'Scribe EN');
  assert.equal(role(roster, 'archivist').permissions, 'ux');
  assert.equal(role(roster, 'archivist').accessory, 'beret');
  assert.equal(role(roster, 'plain').room, 'hotdesk');
});

test('ignores executable YAML, prototype keys, malformed fields, and body lookalikes', (t) => {
  const root = workspace(t);
  write(root, 'persona/safe.md', office([
    'id: ../../outside', 'name: !!js/function >', 'name_en: "control\\u0000character"',
    'match: [*alias, &anchor, !!str injected, researcher-x, {nested}]',
    'room: [head]', 'sprite: /tmp/evil.png', 'fur: url(evil)', 'accessory: [bow]',
    '__proto__: polluted', 'constructor: polluted', 'permissions: orchestrator',
    'other:', '  room: head',
  ]));
  write(root, 'persona/odd.md', '---\noffice:\n\tname: Tabbed\n  name: "Unclosed\n  match: [unclosed\n---\n');
  write(root, 'persona/bad.md', '---\noffice:\n  name: Missing close\n');
  write(root, 'persona/body.md', '# Title\n---\noffice:\n  id: ignored\n---');
  write(root, 'persona/ชื่อ.md', '# ชื่อ');
  const roster = loadRoster(root);
  assert.deepEqual(role(roster, 'safe').match, ['safe', 'researcher-x']);
  assert.equal(role(roster, 'safe').name, 'safe');
  assert.equal(role(roster, 'safe').name_en, 'safe');
  assert.equal(role(roster, 'safe').room, 'hotdesk');
  assert.equal(role(roster, 'safe').permissions, 'dev');
  assert.equal(role(roster, 'safe').accessory, 'none');
  assert.equal(role(roster, 'safe').sprite.palette, undefined);
  assert.equal(role(roster, 'odd').name, 'odd');
  assert.equal(role(roster, 'bad'), undefined);
  assert.equal(role(roster, 'body').name, 'body');
  assert.equal(role(roster, 'ignored'), undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.match(roster.warnings.join('\n'), /safe\.md: invalid office\.id/);
  assert.match(roster.warnings.join('\n'), /bad\.md: unterminated frontmatter/);
  assert.match(roster.warnings.join('\n'), /ชื่อ\.md: filename needs a valid office\.id/);
});

test('contains directory and file symlinks while accepting internal links', { skip: process.platform === 'win32' }, (t) => {
  const root = workspace(t);
  const outside = workspace(t);
  const externalFile = write(outside, 'agents/escaped.md', office(['id: escaped']));
  const internalFile = write(root, 'definitions/internal.md', office(['id: internal']));
  fs.mkdirSync(path.join(root, 'persona'));
  fs.mkdirSync(path.join(root, '.claude'));
  fs.symlinkSync(externalFile, path.join(root, 'persona', 'escape.md'));
  fs.symlinkSync(path.join(outside, 'agents'), path.join(root, '.claude', 'agents'), 'dir');
  fs.symlinkSync(internalFile, path.join(root, 'persona', 'inside.md'));
  fs.symlinkSync(path.join(root, 'missing.md'), path.join(root, 'persona', 'broken.md'));
  fs.mkdirSync(path.join(root, 'persona', 'directory.md'));
  const roster = loadRoster(root);
  assert.deepEqual(roster.roles.slice(5).map(({ id }) => id), ['internal']);
  assert.equal(role(roster, 'internal').source, 'persona/inside.md');
  assert.match(roster.warnings.join('\n'), /persona\/escape\.md: symlink escapes/);
  assert.match(roster.warnings.join('\n'), /\.claude\/agents: symlink escapes/);
  assert.match(roster.warnings.join('\n'), /broken\.md: cannot resolve/);
  assert.match(roster.warnings.join('\n'), /directory\.md: not a regular file/);
});

test('pool assignment is deterministic and collisions use deterministic palettes', (t) => {
  assert.deepEqual(POOL, ['pool-cow', 'pool-orange', 'pool-tuxedo', 'pool-khaomanee', 'pool-siamese', 'pool-mainecoon']);
  const roots = [workspace(t), workspace(t)];
  const ids = ['zebra', 'alpha', 'bravo', 'auto1', 'auto2', 'auto3', 'auto4', 'auto5', 'auto6', 'auto7'];
  roots.forEach((root, i) => {
    for (const id of i === 0 ? ids : [...ids].reverse()) {
      const sprite = id.startsWith('auto') ? 'sprite: pool-missing' : 'sprite: pool-cow';
      write(root, `persona/${id}.md`, office([sprite]));
    }
  });
  const [a, b] = roots.map(loadRoster);
  assert.deepEqual(a, b);
  assert.deepEqual(loadRoster(roots[0]), a);
  assert.deepEqual(role(a, 'alpha').sprite, { kind: 'pool', id: 'pool-cow' });
  assert.equal(role(a, 'bravo').sprite.kind, 'generated');
  assert.equal(role(a, 'bravo').sprite.id, 'pool-cow');
  assert.equal(role(a, 'zebra').sprite.kind, 'generated');
  assert.notDeepEqual(role(a, 'bravo').sprite.palette, role(a, 'zebra').sprite.palette);
  const automatic = a.roles.filter(({ id }) => id.startsWith('auto'));
  assert.ok(automatic.some(({ sprite }) => sprite.kind === 'generated'));
  for (const { sprite } of a.roles.slice(5)) {
    assert.ok(POOL.includes(sprite.id));
    if (sprite.kind === 'generated') {
      assert.match(sprite.palette.fur, /^#[0-9a-f]{6}$/);
      assert.match(sprite.palette.accent, /^#[0-9a-f]{6}$/);
    }
  }
});

test('custom sprite files take precedence and changes are visible without restarting', (t) => {
  const root = workspace(t);
  write(root, 'persona/alpha.md', office(['sprite: pool-cow']));
  write(root, 'persona/bravo.md', office(['sprite: pool-cow', 'accessory: scarf']));
  assert.equal(role(loadRoster(root), 'bravo').sprite.kind, 'generated');
  const output = write(root, 'office/web/assets/sprites/custom/alpha.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  write(root, 'office/web/assets/sprites/custom/phayu.png');
  let roster = loadRoster(root);
  assert.deepEqual(role(roster, 'alpha').sprite, { kind: 'custom', id: 'alpha' });
  assert.equal(role(roster, 'bravo').sprite.kind, 'pool');
  assert.equal(role(roster, 'bravo').accessory, 'scarf');
  assert.equal(role(roster, 'phayu').sprite.kind, 'builtin');
  fs.rmSync(output);
  roster = loadRoster(root);
  assert.equal(role(roster, 'bravo').sprite.kind, 'generated');
});

test('matches names, ids, and role keywords in Thai and case-insensitive English', (t) => {
  const root = workspace(t);
  write(root, 'persona/data.md', office(['id: kanom', 'name: ขนม', 'name_en: Khanom', 'match: [Data, Data Analyst, Café]']));
  const roster = loadRoster(root);
  for (const input of ['KANOM', ' khANom ', 'spawn DATA ANALYST@codex', '  ขนม ', 'เรียกขนมมาช่วย', 'cafe\u0301', 'agent:data']) {
    assert.equal(matchRole(roster, input), 'kanom');
  }
  assert.equal(matchRole(roster, 'QA-LEAD@codex'), 'taifoon');
  assert.equal(matchRole(roster, 'UX/UI DESIGNER'), 'timsum');
  assert.equal(matchRole(roster, 'database'), null);
  assert.equal(matchRole(roster, 'developer'), null);
  for (const input of ['', 'Unrelated', null, 5, {}, Symbol('x')]) assert.equal(matchRole(roster, input), null);
  for (const input of [null, {}, { roles: [null, false, { id: '' }] }]) assert.equal(matchRole(input, 'kanom'), null);
});

test('enforces the 64 KB byte limit and caps the roster at 50 including built-ins', (t) => {
  const root = workspace(t);
  const header = office(['name: Boundary']);
  const padding = FILE_LIMIT - Buffer.byteLength(header);
  write(root, 'persona/00-boundary.md', header + 'x'.repeat(padding));
  write(root, 'persona/01-oversized.md', header + 'x'.repeat(padding + 1));
  write(root, 'persona/02-multibyte.md', 'ก'.repeat(Math.ceil(FILE_LIMIT / 3)));
  for (let i = 0; i < 60; i++) write(root, `persona/worker-${String(i).padStart(2, '0')}.md`);
  write(root, '.agents/agents/renamed.md', office(['id: bonus', 'name_en: Bonus Plus']));
  const roster = loadRoster(root);
  assert.equal(roster.roles.length, 50);
  assert.deepEqual(roster.roles.slice(0, 5).map(({ id }) => id), BUILTINS);
  assert.equal(role(roster, 'bonus').name_en, 'Bonus Plus');
  assert.equal(role(roster, '00-boundary').name, 'Boundary');
  assert.equal(role(roster, '01-oversized'), undefined);
  assert.equal(role(roster, '02-multibyte'), undefined);
  assert.equal(role(roster, 'worker-43').id, 'worker-43');
  assert.equal(role(roster, 'worker-44'), undefined);
  assert.match(roster.warnings.join('\n'), /01-oversized\.md: exceeds 64 KB/);
  assert.match(roster.warnings.join('\n'), /02-multibyte\.md: exceeds 64 KB/);
  assert.match(roster.warnings.join('\n'), /limited to 50 roles/);
});

test('mtime cache updates on edit or removal and is isolated from callers', (t) => {
  const root = workspace(t);
  const file = write(root, 'persona/a.md', office(['name: Before']));
  const first = loadRoster(root);
  role(first, 'a').name = 'Caller mutation';
  assert.equal(role(loadRoster(root), 'a').name, 'Before');
  fs.writeFileSync(file, office(['name: Edited']));
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(file, later, later);
  assert.equal(role(loadRoster(root), 'a').name, 'Edited');
  fs.rmSync(file);
  assert.equal(role(loadRoster(root), 'a'), undefined);
});

test('bad roots and sources return warnings without throwing', (t) => {
  const root = workspace(t);
  const file = write(root, 'plain.txt', 'not a directory');
  for (const dir of [undefined, null, 5, {}, Symbol('x'), path.join(root, 'missing'), file]) {
    const roster = loadRoster(dir);
    assert.deepEqual(roster.roles.map(({ id }) => id), BUILTINS);
    assert.ok(roster.warnings.length);
  }
  write(root, 'persona', 'not a directory');
  assert.match(loadRoster(root).warnings.join('\n'), /persona: cannot list personas/);
  assert.equal(matchRole({ get roles() { throw new Error('bad roster'); } }, 'angpao'), null);
});

// Round 14 — folders of the VS Code workspace from the office: JSONC-preserving edits of the .code-workspace,
// validation (fuzzed), approval-only folder proposals, live refresh of the allowed roots, `aw workspace` CLI.
// Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseJsonc, parseTree } from '../lib/jsonc.mjs';
import { insertFolderText, removeFolderText, validateWorkspaceFolder, checkFolder, addWorkspaceFolder, removeWorkspaceFolder, setFolderAccess, mergedFolders, readWorkspace } from '../lib/workspace.mjs';
import { accessRoots, FolderError } from '../lib/folders.mjs';
import { codexWriteArgs, scopedRules } from '../lib/engines.mjs';
import { protectedPaths } from '../lib/protect.mjs';
import { workspaceInfo } from '../lib/paths.mjs';
import { createProposalStore, writeFolderProposal, proposalsDir } from '../lib/proposals.mjs';
import { main as workspaceCli } from '../bin/workspace.mjs';
import { startServer } from '../server.mjs';
import { POSIX_ONLY } from './helpers.mjs';

const JSONC = `{
  // the team workspace — keep this comment
  "folders": [
    { "name": "🐱 agents-workflow", "path": "./agents-workflow" }, // main
    /* the app */ { "path": "./app" },
  ],
  "settings": {
    "files.exclude": { "**/.office": true }, // hide office state
  },
  "extensions": { "recommendations": ["a.b"] }
}
`;

const fixture = ({ text = JSONC } = {}) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-r14-')));
  const home = path.join(base, 'home');
  for (const d of ['Downloads', 'proj/site', 'proj/docs', '.ssh', 'Library', 'outside']) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.writeFileSync(path.join(home, 'outside', 'file.txt'), 'x');
  const parent = path.join(base, 'ws');
  const root = path.join(parent, 'agents-workflow');
  for (const d of ['persona', 'context', 'office']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.mkdirSync(path.join(parent, 'app'), { recursive: true });
  fs.mkdirSync(path.join(parent, 'lib2'), { recursive: true });
  const wsFile = path.join(parent, 'ws.code-workspace');
  fs.writeFileSync(wsFile, text);
  fs.writeFileSync(path.join(root, 'office', 'config.json'), JSON.stringify({ mode: 'console', port: 4777, lang: 'en' }, null, 2));
  return { base, home, parent, root, wsFile, app: path.join(parent, 'app'), lib2: path.join(parent, 'lib2'), site: path.join(home, 'proj', 'site'), docs: path.join(home, 'proj', 'docs') };
};
const rm = (f) => fs.rmSync(f.base, { recursive: true, force: true });
const code = (fn) => {
  try {
    fn();
    return 'ok';
  } catch (err) {
    assert.ok(err instanceof FolderError, `${err}`);
    return err.code;
  }
};

// ---- JSONC ------------------------------------------------------------------------------------------------------
test('jsonc: comments, trailing commas, BOM, CRLF parse; strict errors on garbage', () => {
  assert.deepEqual(parseJsonc(JSONC).folders, [{ name: '🐱 agents-workflow', path: './agents-workflow' }, { path: './app' }]);
  assert.deepEqual(parseJsonc('\uFEFF{"a":[1,2,],}\r\n// x'), { a: [1, 2] });
  assert.deepEqual(parseJsonc('{"s":"// not a comment /* nor this */"}'), { s: '// not a comment /* nor this */' });
  assert.equal(parseJsonc('{"__proto__": {"x": 1}}').__proto__.x, 1); // own key, no prototype pollution
  assert.equal({}.x, undefined);
  for (const bad of ['{', '{"a":}', '{"a":1 "b":2}', '[1,,2]', '{"a":1}x', "{'a':1}", '{"a":1} /* open']) assert.throws(() => parseJsonc(bad), { code: 'bad_jsonc' }, bad);
  assert.equal(parseTree('[1, 2]').items[1].start, 4);
});

test('jsonc edit: insert/remove one folder keeps every comment, key order and setting', () => {
  const added = insertFolderText(JSONC, { name: 'site', path: '/abs/site' });
  for (const keep of ['// the team workspace — keep this comment', '// main', '/* the app */', '// hide office state', '"extensions"']) assert.ok(added.includes(keep), keep);
  const doc = parseJsonc(added);
  assert.deepEqual(doc.folders.at(-1), { name: 'site', path: '/abs/site' });
  assert.deepEqual(Object.keys(doc), ['folders', 'settings', 'extensions']);
  assert.deepEqual(doc.settings, parseJsonc(JSONC).settings);
  assert.ok(added.includes('{ "path": "./app" },\n    { "name": "site", "path": "/abs/site" },'), 'trailing-comma style kept');
  const back = removeFolderText(added, 2);
  assert.equal(back, JSONC, 'insert + remove = the original bytes');
  // no folders key / empty list / tabs / CRLF
  for (const t of ['{}', '{\n\t"settings": {}\n}', '{\r\n  "folders": []\r\n}', '{ "folders": [ /* none yet */ ] }']) {
    const a = insertFolderText(t, { name: 'n', path: './n' });
    assert.deepEqual(parseJsonc(a).folders, [{ name: 'n', path: './n' }], t);
    if (t.includes('\r\n')) assert.ok(!/[^\r]\n/.test(a), 'CRLF kept');
    if (t.includes('none yet')) assert.ok(a.includes('/* none yet */'));
  }
  // names / paths with quotes, backslashes, unicode are JSON-escaped
  const odd = insertFolderText('{"folders":[]}', { name: 'a"b\\c\u2028', path: 'C:\\x\\"y' });
  assert.deepEqual(parseJsonc(odd).folders[0], { name: 'a"b\\c\u2028', path: 'C:\\x\\"y' });
});

test('jsonc edit fuzz: random workspace files — every insert/remove changes exactly one entry, the rest is identical', () => {
  let seed = 1414;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const pick = (a) => a[rnd(a.length)];
  const comments = ['', ' // c', ' /* c */', '\n  // line'];
  for (let round = 0; round < 300; round++) {
    const nl = pick(['\n', '\r\n']);
    const ind = pick(['  ', '    ', '\t']);
    const n = rnd(5);
    const items = Array.from({ length: n }, (_, i) => `${ind}${ind}${pick(['', '/* x */ '])}{ "path": "./f${i}"${rnd(2) ? `, "name": "n${i}"` : ''} }`);
    const trailing = rnd(2) ? ',' : '';
    const folders = items.length ? `[${nl}${items.map((x, i) => x + (i < items.length - 1 ? `,${pick(comments)}` : trailing + pick(comments))).join(nl)}${nl}${ind}]` : `[${pick(['', ' ', ' /* e */ '])}]`;
    const members = [`${ind}"folders": ${folders}`, `${ind}"settings": { "x": ${rnd(9)}${rnd(2) ? ',' : ''} }`];
    if (rnd(2)) members.reverse();
    if (rnd(3) === 0) members.splice(members.findIndex((m) => m.includes('"folders"')), 1);
    const text = `${rnd(2) ? '// head' + nl : ''}{${nl}${members.join(`,${pick(comments)}${nl}`)}${rnd(2) ? ',' : ''}${nl}}${nl}`;
    const before = parseJsonc(text);
    const prev = Array.isArray(before.folders) ? before.folders : [];
    const added = insertFolderText(text, { name: `new${round}`, path: `./new${round}` });
    const after = parseJsonc(added);
    assert.deepEqual(after.folders, [...prev, { name: `new${round}`, path: `./new${round}` }], text);
    assert.deepEqual(after.settings, before.settings);
    for (const c of ['/* x */', '// head', '/* e */']) if (text.includes(c) && c !== '/* e */') assert.ok(added.includes(c), `${c} kept`);
    // remove each index from the grown file
    const all = after.folders;
    for (let i = 0; i < all.length; i++) {
      const r = removeFolderText(added, i);
      const d = parseJsonc(r);
      assert.deepEqual(d.folders, all.filter((_, k) => k !== i), `remove ${i} of\n${added}\n→\n${r}`);
      assert.deepEqual(d.settings, before.settings);
    }
  }
});

// ---- validation ------------------------------------------------------------------------------------------------
test('validation: refuses /, home, ~/.ssh, ~/Library, system folders, /private, the folder holding the .code-workspace, missing paths', () => {
  const f = fixture();
  try {
    const v = (p) => code(() => validateWorkspaceFolder(f.root, p, { home: f.home, base: '/' }));
    assert.equal(v('~/proj/site'), 'ok');
    assert.equal(v(f.app), 'ok'); // validate only — "already listed" is checked when adding
    assert.equal(v('/'), 'forbidden_root');
    assert.equal(v('~'), 'forbidden_home');
    assert.equal(v(path.dirname(f.home)), 'forbidden_home');
    assert.equal(v('~/.ssh'), 'forbidden_hidden');
    if (process.platform === 'darwin') assert.equal(v('~/Library'), 'forbidden_system');
    for (const sys of ['/etc', '/private', '/usr/bin']) assert.equal(v(sys), sys === '/private' ? 'forbidden_system' : 'forbidden_system', sys);
    if (fs.existsSync('/System')) assert.equal(v('/System'), 'forbidden_system');
    assert.equal(v(f.parent), 'exposes_workspace_file');
    fs.mkdirSync(path.join(f.base, 'outer', 'inner'), { recursive: true });
    fs.renameSync(f.parent, path.join(f.base, 'outer', 'inner', 'ws'));
    const root2 = path.join(f.base, 'outer', 'inner', 'ws', 'agents-workflow');
    assert.equal(code(() => validateWorkspaceFolder(root2, path.join(f.base, 'outer'), { home: f.home })), 'exposes_workspace_file', 'an ancestor of the file too');
    fs.renameSync(path.join(f.base, 'outer', 'inner', 'ws'), f.parent);
    assert.equal(v('~/nope'), 'not_found');
    assert.equal(v('~/outside/file.txt'), 'not_dir');
    assert.equal(v(''), 'bad_path');
    assert.equal(v('a\0b'), 'bad_path');
    spawnSync('git', ['init', '-q', '-b', 'feat/site', path.join(f.home, 'proj', 'site')]);
    fs.mkdirSync(path.join(f.home, 'proj', 'site', '.git', 'x'), { recursive: true });
    assert.equal(v('~/proj/site/.git/x'), 'forbidden_hidden');
    // check (the add form / the card): never throws, says why, in TH too
    const c = checkFolder(f.root, '~/.ssh', { home: f.home });
    assert.deepEqual([c.ok, c.error.code, typeof c.error.th], [false, 'forbidden_hidden', 'string']);
    const inside = checkFolder(f.root, path.join(f.root, 'persona'), { home: f.home });
    assert.equal(inside.error.code, 'already_listed' === inside.error.code ? 'already_listed' : 'inside_workspace');
    assert.equal(checkFolder(f.root, f.app, { home: f.home }).error.code, 'already_listed');
    const ok = checkFolder(f.root, '~/proj/site', { home: f.home });
    assert.deepEqual([ok.ok, ok.exists, ok.isDir, ok.suggestedName, ok.git.repo, ok.git.branch], [true, true, true, 'site', true, 'feat/site']); // hardened git read
  } finally {
    rm(f);
  }
});

test('validation fuzz: random path strings never crash and never admit a forbidden folder', () => {
  const f = fixture();
  try {
    let seed = 7;
    const rnd = (n) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const parts = ['..', '.', '~', '/', '//', '.ssh', 'Library', 'etc', 'private', 'proj', 'site', 'ws', f.parent, f.home, '\0', ' ', '\u2028', '%2e%2e', 'agents-workflow', '.git', 'x'.repeat(300)];
    for (let i = 0; i < 1500; i++) {
      const s = Array.from({ length: 1 + rnd(5) }, () => parts[rnd(parts.length)]).join(rnd(2) ? '/' : '');
      let out;
      try {
        out = validateWorkspaceFolder(f.root, s, { home: f.home, base: f.home });
      } catch (err) {
        assert.ok(err instanceof FolderError, `${JSON.stringify(s)} → ${err}`);
        assert.equal(typeof err.th === 'string' || err.th === undefined, true);
        continue;
      }
      const p = out.path;
      assert.notEqual(p, '/');
      assert.notEqual(p, f.home);
      assert.ok(!p.startsWith(`${f.home}${path.sep}.`), p);
      assert.ok(!f.wsFile.startsWith(p + path.sep), `${p} holds the workspace file`);
      assert.ok(!`${f.root}${path.sep}`.startsWith(p + path.sep), `${p} contains the workflow root`);
    }
  } finally {
    rm(f);
  }
});

// ---- add / remove / access ---------------------------------------------------------------------------------------
test('add to VS Code (write): relative path, comments kept, allowed roots refresh at once; remove takes it out of both', () => {
  const f = fixture();
  try {
    const before = accessRoots(f.root, null, { home: f.home });
    assert.ok(!before.write.includes(f.lib2));
    const r = addWorkspaceFolder(f.root, { path: f.lib2, name: 'Lib 2', mode: 'write', vscode: true }, { home: f.home, base: '/' });
    assert.deepEqual(r.added, { path: f.lib2, display: f.lib2, name: 'Lib 2', inVSCode: true, access: 'write' });
    const text = fs.readFileSync(f.wsFile, 'utf8');
    assert.ok(text.includes('// the team workspace — keep this comment') && text.includes('// hide office state'));
    assert.deepEqual(parseJsonc(text).folders.at(-1), { name: 'Lib 2', path: './lib2' });
    // live: the next turn's roots (computed per turn) include it — Claude Edit rule + Codex writable root
    const after = accessRoots(f.root, null, { home: f.home });
    assert.ok(after.write.includes(f.lib2));
    assert.ok(scopedRules(f.root, 'write').includes(`Edit(/${f.lib2}/**)`));
    assert.ok(workspaceInfo(f.root).folders.some((x) => x.path === f.lib2 && x.name === 'Lib 2'));
    const m = mergedFolders(f.root, { home: f.home });
    assert.deepEqual(m.folders.map((x) => [x.name, x.inVSCode, x.access, x.builtin]), [['🐱 agents-workflow', true, 'write', true], ['app', true, 'write', false], ['Lib 2', true, 'write', false]]);
    // twice → already listed; a folder inside it → inside_workspace
    assert.equal(code(() => addWorkspaceFolder(f.root, { path: f.lib2, mode: 'write' }, { home: f.home })), 'already_listed');
    fs.mkdirSync(path.join(f.lib2, 'sub'));
    assert.equal(code(() => addWorkspaceFolder(f.root, { path: path.join(f.lib2, 'sub'), mode: 'read' }, { home: f.home })), 'inside_workspace');
    // remove by name
    const gone = removeWorkspaceFolder(f.root, 'Lib 2', { home: f.home });
    assert.deepEqual(gone.removed.from, ['workspace']);
    assert.equal(fs.readFileSync(f.wsFile, 'utf8'), JSON_TEXT_OF(f), 'back to the original bytes');
    assert.ok(!accessRoots(f.root, null, { home: f.home }).write.includes(f.lib2));
    assert.equal(code(() => removeWorkspaceFolder(f.root, 'agents-workflow', { home: f.home })), 'workflow_root');
    assert.equal(code(() => removeWorkspaceFolder(f.root, '~/nope', { home: f.home })), 'not_listed');
  } finally {
    rm(f);
  }
});
const JSON_TEXT_OF = () => JSONC;

test('add read-only to VS Code: listed for VS Code, team may only read (Claude: no Edit rule; Codex: cwd there is not writable)', () => {
  const f = fixture();
  try {
    addWorkspaceFolder(f.root, { path: '~/proj/docs', mode: 'read', vscode: true }, { home: f.home, base: '/' });
    assert.deepEqual(parseJsonc(fs.readFileSync(f.wsFile, 'utf8')).folders.at(-1), { name: 'docs', path: f.docs }, 'outside the workspace folder → absolute');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.root, 'office', 'config.json'), 'utf8')).workspaceReadOnly, [f.docs], 'absolute: fail-closed under another HOME');
    const roots = accessRoots(f.root, null, { home: f.home });
    assert.ok(roots.read.includes(f.docs) && !roots.write.includes(f.docs));
    assert.deepEqual(roots.workspaceReadOnly, [f.docs]);
    const args = codexWriteArgs(f.root, f.docs, { config: {}, platform: 'darwin' }).join(' ');
    assert.ok(!args.includes(`"${f.docs}"="write"`) && !args.includes(`${f.docs}"]`), args);
    // switch to write and back
    setFolderAccess(f.root, f.docs, 'write', { home: f.home });
    assert.ok(accessRoots(f.root, null, { home: f.home }).write.includes(f.docs));
    setFolderAccess(f.root, 'docs', 'read', { home: f.home });
    assert.ok(!accessRoots(f.root, null, { home: f.home }).write.includes(f.docs));
    assert.equal(code(() => setFolderAccess(f.root, f.root, 'read', { home: f.home })), 'workflow_root');
    removeWorkspaceFolder(f.root, '~/proj/docs', { home: f.home, base: '/' });
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, 'office', 'config.json'), 'utf8')).workspaceReadOnly, undefined);
    // --no-vscode → office extraFolders (round 11), not in the workspace file
    addWorkspaceFolder(f.root, { path: '~/proj/site', mode: 'write', vscode: false }, { home: f.home });
    assert.equal(fs.readFileSync(f.wsFile, 'utf8'), JSONC);
    assert.ok(mergedFolders(f.root, { home: f.home }).folders.some((x) => x.path === f.site && !x.inVSCode && x.source === 'extra' && x.access === 'write'));
    removeWorkspaceFolder(f.root, '~/proj/site', { home: f.home });
    assert.ok(!accessRoots(f.root, null, { home: f.home }).read.includes(f.site));
  } finally {
    rm(f);
  }
});

test('the .code-workspace stays protected; a hand-edited folder that exposes it (or /, home) never becomes an allowed root', () => {
  const f = fixture({ text: JSON.stringify({ folders: [{ path: './agents-workflow' }, { path: '.' }, { path: '/' }, { path: './app' }] }) });
  try {
    const roots = accessRoots(f.root, null, { home: f.home });
    assert.ok(!roots.read.includes(f.parent) && !roots.read.includes('/'));
    assert.ok(roots.write.includes(f.app));
    const m = mergedFolders(f.root, { home: f.home }).folders;
    assert.equal(m.find((x) => x.path === f.parent).error, 'exposes_workspace_file');
    assert.equal(m.find((x) => x.path === '/').error, 'forbidden_root');
    assert.ok(protectedPaths(f.root, roots.write).includes(f.wsFile));
  } finally {
    rm(f);
  }
});

test('writes are safe: symlinked / unreadable workspace file refused, nothing half-written; no file → only --no-vscode', () => {
  const f = fixture();
  try {
    const real = path.join(f.base, 'real.code-workspace');
    fs.renameSync(f.wsFile, real);
    fs.symlinkSync(real, f.wsFile);
    assert.equal(code(() => addWorkspaceFolder(f.root, { path: f.lib2, mode: 'write' }, { home: f.home })), 'unsafe_file');
    fs.rmSync(f.wsFile);
    fs.writeFileSync(f.wsFile, '{ "folders": [ oops ] }');
    assert.equal(code(() => addWorkspaceFolder(f.root, { path: f.lib2, mode: 'write' }, { home: f.home })), 'workspace_unreadable');
    assert.equal(fs.readFileSync(f.wsFile, 'utf8'), '{ "folders": [ oops ] }');
    fs.writeFileSync(f.wsFile, '{ "folders": {} }');
    assert.equal(code(() => addWorkspaceFolder(f.root, { path: f.lib2, mode: 'write' }, { home: f.home })), 'folders_not_array');
    fs.rmSync(f.wsFile);
    assert.equal(code(() => addWorkspaceFolder(f.root, { path: f.lib2, mode: 'write' }, { home: f.home })), 'no_workspace_file');
    assert.equal(code(() => addWorkspaceFolder(f.root, { path: '~/proj/site', mode: 'read', vscode: false }, { home: f.home })), 'ok');
    assert.equal(fs.readdirSync(f.parent).filter((n) => n.includes('.tmp')).length, 0, 'no temp files left');
    assert.equal(code(() => addWorkspaceFolder(f.root, { path: f.lib2, name: 'x'.repeat(81), mode: 'write', vscode: false }, { home: f.home })), 'bad_name');
    assert.equal(code(() => addWorkspaceFolder(f.root, { path: f.lib2, mode: 'admin' }, { home: f.home })), 'bad_mode');
  } finally {
    rm(f);
  }
});

// ---- proposals: approval only -------------------------------------------------------------------------------------
test('folder proposal: CLI in an office session only proposes; the store re-validates; edit + approve applies; tampering → invalid', async () => {
  const f = fixture();
  const env = { OFFICE_SESSION_ID: 's1', OFFICE_AGENT_ID: 'a1', OFFICE_WORKSPACE: f.root, HOME: f.home };
  const logs = [];
  const orig = [console.log, console.error];
  console.log = (...a) => logs.push(a.join(' '));
  console.error = (...a) => logs.push(a.join(' '));
  let rc;
  let rcRemove;
  let rcBad;
  try {
    rc = await workspaceCli(['add', f.lib2, '--write', '--name', 'Lib'], env, { cwd: f.parent });
    rcRemove = await workspaceCli(['remove', 'app'], env, { cwd: f.parent });
    rcBad = await workspaceCli(['add', '/'], env, { cwd: f.parent });
  } finally {
    [console.log, console.error] = orig;
  }
  try {
    assert.equal(rc, 0, logs.join('\n'));
    assert.equal(rcRemove, 1);
    assert.equal(rcBad, 1, 'a forbidden folder is refused before any card');
    assert.equal(fs.readFileSync(f.wsFile, 'utf8'), JSONC, 'the CLI never wrote the workspace file');
    const pid = fs.readdirSync(proposalsDir(f.root)).find((n) => n.startsWith('prop_'));
    assert.ok(pid);
    const store = createProposalStore({ root: f.root, home: f.home, log: false });
    const p = store.fromPersonaDisk(pid);
    const s = store.summary(pid);
    assert.deepEqual([s.type, s.status, s.folder.name, s.folder.mode, s.folder.vscode, s.folder.git.repo, s.folder.workspaceFile, s.folder.storedPath], ['folder', 'pending', 'Lib', 'write', true, false, 'ws.code-workspace', './lib2']);
    assert.ok(store.get(pid).files[0].diff.includes('+    { "name": "Lib", "path": "./lib2" },'));
    assert.ok(p);
    // edit on the card: name + read-only
    store.edit(pid, { name: 'Library two', mode: 'read' });
    assert.deepEqual([store.summary(pid).folder.name, store.summary(pid).folder.mode], ['Library two', 'read']);
    assert.throws(() => store.edit(pid, { mode: 'root' }), { code: 'bad_mode' });
    const r = store.resolve(pid, { decision: 'approve' });
    assert.equal(r.proposal.status, 'applied');
    assert.deepEqual(parseJsonc(fs.readFileSync(f.wsFile, 'utf8')).folders.at(-1), { name: 'Library two', path: './lib2' });
    assert.ok(!accessRoots(f.root, null, { home: f.home }).write.includes(f.lib2) && accessRoots(f.root, null, { home: f.home }).read.includes(f.lib2));
    assert.ok(!fs.existsSync(path.join(proposalsDir(f.root), pid)), 'proposal folder cleaned');
    assert.throws(() => store.resolve(pid, { decision: 'approve' }), { code: 'resolved' });
    // tampered proposal file (agent-writable .office/) naming "/" → invalid card, approve refused
    const bad = writeFolderProposal(f.root, { input: { path: f.site, mode: 'write' } });
    const file = path.join(proposalsDir(f.root), bad, 'proposal.json');
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    doc.input.path = '/';
    fs.writeFileSync(file, JSON.stringify(doc));
    const pb = store.fromPersonaDisk(bad);
    assert.deepEqual([pb.status, pb.error.code], ['invalid', 'forbidden_root']);
    assert.throws(() => store.resolve(bad, { decision: 'approve' }), { code: 'resolved' });
    // relative path in a doc → refused
    const rel = writeFolderProposal(f.root, { input: { path: 'lib2', mode: 'read' } });
    assert.equal(store.fromPersonaDisk(rel).error.code, 'bad_path');
  } finally {
    rm(f);
  }
});

test('aw workspace (outside an office session): add / list --json / remove', async () => {
  const f = fixture();
  const env = { OFFICE_WORKSPACE: f.root, HOME: f.home };
  const logs = [];
  const orig = [console.log, console.error];
  console.log = (...a) => logs.push(a.join(' '));
  console.error = (...a) => logs.push(a.join(' '));
  const rcs = [];
  try {
    rcs.push(await workspaceCli(['add', 'lib2', '--write'], env, { cwd: f.parent }));
    rcs.push(await workspaceCli(['add', 'lib2', '--read', '--write'], env, { cwd: f.parent }));
    logs.length = 0;
    rcs.push(await workspaceCli(['list', '--json'], env, { cwd: f.parent }));
  } finally {
    [console.log, console.error] = orig;
  }
  try {
    assert.deepEqual(rcs, [0, 2, 0]);
    const list = JSON.parse(logs.join('\n'));
    assert.ok(list.folders.some((x) => x.path === f.lib2 && x.inVSCode && x.access === 'write'));
    console.log = () => {};
    try {
      assert.equal(await workspaceCli(['remove', './lib2'], env, { cwd: f.parent }), 0);
    } finally {
      console.log = orig[0];
    }
    assert.equal(fs.readFileSync(f.wsFile, 'utf8'), JSONC);
  } finally {
    rm(f);
  }
});

// ---- server -----------------------------------------------------------------------------------------------------
const req = (port, method, p, { headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const data = body !== undefined ? Buffer.from(JSON.stringify(body)) : null;
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { host: `127.0.0.1:${port}`, ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let j = null;
        try {
          j = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          /* not json */
        }
        resolve({ status: res.statusCode, body: j });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
const OK_LOGIN = async () => ({ ok: true });

test('server: merged /api/folders, check, add, remove (token); folder proposal card → PATCH → approve (token only)', { skip: POSIX_ONLY }, async () => {
  const f = fixture();
  const srv = await startServer({ workspace: f.root, port: 0, watchCodex: false, quiet: true, chatOptions: { loginCheck: OK_LOGIN, home: f.home } });
  const T = { 'x-office-token': srv.token };
  try {
    assert.equal((await req(srv.port, 'GET', '/api/folders')).status, 403);
    assert.equal((await req(srv.port, 'POST', '/api/folders', { body: { path: f.lib2 } })).status, 403);
    assert.equal((await req(srv.port, 'POST', '/api/folders/check', { body: { path: f.lib2 } })).status, 403);
    let r = await req(srv.port, 'GET', '/api/folders', { headers: T });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.folders.map((x) => x.name), ['🐱 agents-workflow', 'app']);
    assert.equal(r.body.workspaceFile.name, 'ws.code-workspace');
    // check
    r = await req(srv.port, 'POST', '/api/folders/check', { headers: T, body: { path: '~/.ssh' } });
    assert.deepEqual([r.status, r.body.check.ok, r.body.check.error.code], [200, false, 'forbidden_hidden']);
    r = await req(srv.port, 'POST', '/api/folders/check', { headers: T, body: { path: 'rel' } });
    assert.equal(r.body.check.error.code, 'bad_path');
    r = await req(srv.port, 'POST', '/api/folders/check', { headers: T, body: { path: f.lib2 } });
    assert.deepEqual([r.body.check.ok, r.body.check.suggestedName], [true, 'lib2']);
    // add (Settings)
    r = await req(srv.port, 'POST', '/api/folders', { headers: T, body: { path: f.lib2, name: 'L2', mode: 'write', vscode: true } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.added, { path: f.lib2, display: f.lib2, name: 'L2', inVSCode: true, access: 'write' });
    assert.ok(fs.readFileSync(f.wsFile, 'utf8').includes('// main'));
    r = await req(srv.port, 'POST', '/api/folders', { headers: T, body: { path: f.parent, mode: 'read' } });
    assert.deepEqual([r.status, r.body.code, typeof r.body.error_th], [400, 'exposes_workspace_file', 'string']);
    // PATCH access on a workspace folder, then DELETE
    r = await req(srv.port, 'PATCH', '/api/folders', { headers: T, body: { path: f.lib2, mode: 'read' } });
    assert.equal(r.body.folders.find((x) => x.path === f.lib2).access, 'read');
    r = await req(srv.port, 'DELETE', '/api/folders', { headers: T, body: { path: f.lib2 } });
    assert.deepEqual(r.body.removed.from, ['workspace']);
    assert.equal(fs.readFileSync(f.wsFile, 'utf8'), JSONC);
    // DELETE ?path= works too (no body)
    await req(srv.port, 'POST', '/api/folders', { headers: T, body: { path: f.lib2, mode: 'read', vscode: false } });
    r = await req(srv.port, 'DELETE', `/api/folders?path=${encodeURIComponent(f.lib2)}`, { headers: T });
    assert.deepEqual([r.status, r.body.removed.from], [200, ['extra']]);
    // agent proposal → card → edit → approve
    const pid = writeFolderProposal(f.root, { input: { path: '~/proj/site', mode: 'read' }, by: { sessionId: 's1', role: 'angpao' } });
    let card = null;
    for (let i = 0; i < 40 && !card; i++) {
      const l = await req(srv.port, 'GET', '/api/proposals', { headers: T });
      card = l.body.proposals.find((x) => x.id === pid) || null;
      if (!card) await new Promise((res) => setTimeout(res, 100));
    }
    assert.ok(card, 'the server picked up the folder proposal from the event log');
    assert.deepEqual([card.type, card.status, card.folder.display, card.folder.name, card.folder.mode, card.folder.vscode], ['folder', 'pending', '~/proj/site', 'site', 'read', true]);
    r = await req(srv.port, 'PATCH', `/api/proposals/${pid}`, { headers: T, body: { changes: { name: 'Website', vscode: false, mode: 'write' } } });
    assert.deepEqual([r.status, r.body.proposal.folder.name, r.body.proposal.folder.vscode, r.body.proposal.files.length], [200, 'Website', false, 0]);
    assert.equal((await req(srv.port, 'POST', `/api/proposals/${pid}`, { body: { decision: 'approve' } })).status, 403, 'no token, no approve');
    r = await req(srv.port, 'POST', `/api/proposals/${pid}`, { headers: T, body: { decision: 'approve' } });
    assert.deepEqual([r.status, r.body.proposal.status], [200, 'applied']);
    r = await req(srv.port, 'GET', '/api/folders', { headers: T });
    assert.ok(r.body.folders.some((x) => x.path === f.site && !x.inVSCode && x.access === 'write'));
    const st = await req(srv.port, 'GET', '/api/state');
    assert.ok(st.body.folders.list.some((x) => x.display === '~/proj/site' && x.access === 'write'));
    assert.ok(!JSON.stringify(st.body.folders.list).includes(f.home), 'public state: display paths only');
  } finally {
    await srv.close();
    rm(f);
  }
});

// Final2 QA ⚠️: the .code-workspace changed after the card was made → approve returns stale (the diff on the card is
// no longer what would be written); nothing is written.
test('folder proposal: .code-workspace changed after the card → stale, file untouched', () => {
  const f = fixture();
  try {
    const store = createProposalStore({ root: f.root, home: f.home, log: false });
    const pid = writeFolderProposal(f.root, { input: { path: f.lib2, mode: 'read', vscode: true } });
    assert.equal(store.fromPersonaDisk(pid).status, 'pending');
    const edited = JSONC.replace('"folders"', '// a comment the user added\n  "folders"');
    assert.notEqual(edited, JSONC);
    fs.writeFileSync(f.wsFile, edited);
    assert.throws(() => store.resolve(pid, { decision: 'approve' }), { code: 'stale' });
    assert.equal(store.summary(pid).status, 'stale');
    assert.equal(fs.readFileSync(f.wsFile, 'utf8'), edited, 'nothing written');
    // a fresh card built from the current file applies normally
    const again = writeFolderProposal(f.root, { input: { path: f.lib2, mode: 'read', vscode: true } });
    store.fromPersonaDisk(again);
    assert.equal(store.resolve(again, { decision: 'approve' }).proposal.status, 'applied');
  } finally {
    rm(f);
  }
});

// Round 15: *.code-workspace (any depth of any writable root + the ones next to the workflow root) is protected — the
// office reads the sibling .code-workspace to decide which folders are writable, so an agent writing one could widen
// its own allowed roots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rm } from './helpers.mjs';
import { protectedPaths, isProtectedPath, claudeDenyRules, codexNestedDeny, codexProfile, PROTECTED_GLOBS } from '../lib/protect.mjs';

test('isProtectedPath: *.code-workspace at the root and at any depth (case-insensitive); look-alikes are not', () => {
  const n = (p) => path.normalize(p); // native spelling (\\w\\aw on Windows), like every path the product handles
  const roots = [n('/w/aw'), n('/w/app')];
  for (const p of ['/w/aw/x.code-workspace', '/w/app/a/b/c/evil.code-workspace', '/w/app/deep/X.CODE-WORKSPACE', '/w/app/dir.code-workspace/inside'])
    assert.equal(isProtectedPath(n(p), [], roots), true, p);
  for (const p of ['/w/app/code-workspace.txt', '/w/app/a/code-workspace', '/w/app/x.code-workspace.bak', '/elsewhere/x.code-workspace'])
    assert.equal(isProtectedPath(n(p), [], roots), false, p);
});

test('Claude deny rules + Codex glob deny cover *.code-workspace in every writable root', () => {
  assert.deepEqual(PROTECTED_GLOBS, ['*.code-workspace']);
  const rules = claudeDenyRules([], ['/w/aw', '/w/app']);
  for (const r of ['//w/aw', '//w/app']) for (const t of ['Edit', 'Write']) assert.ok(rules.includes(`${t}(${r}/**/*.code-workspace)`), `${t} ${r}`);
  assert.equal(new Set(rules).size, rules.length, 'no duplicates');
  const d = Object.fromEntries(codexNestedDeny(['/w/app']));
  assert.equal(d[path.join('/w/app', '*.code-workspace')], 'deny');
  assert.equal(d[path.join('/w/app', '**', '*.code-workspace')], 'deny');
  const prof = codexProfile({ writeRoots: ['/w/app'], protect: [], tmpWritable: false, nested: true });
  assert.ok(prof.includes(`${JSON.stringify(path.join('/w/app', '**', '*.code-workspace'))}="deny"`), prof);
});

test('protectedPaths: the existing .code-workspace next to the workflow root is protected (exact path)', () => {
  const b = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-r15p-')));
  try {
    const root = path.join(b, 'agents-workflow');
    fs.mkdirSync(path.join(root, 'office'), { recursive: true });
    fs.writeFileSync(path.join(b, 'ws.code-workspace'), JSON.stringify({ folders: [{ path: './agents-workflow' }] }));
    fs.writeFileSync(path.join(b, 'notes.txt'), 'x');
    const p = protectedPaths(root, [root]);
    assert.ok(p.includes(path.join(b, 'ws.code-workspace')));
    assert.ok(!p.includes(path.join(b, 'notes.txt')));
    assert.equal(isProtectedPath(path.join(b, 'ws.code-workspace'), p, [root]), true);
    // the workspace folder itself listed as a writable folder ("." in the .code-workspace): any new one there is caught
    assert.equal(isProtectedPath(path.join(b, 'aaa.code-workspace'), p, [root, b]), true);
  } finally {
    rm(b);
  }
});

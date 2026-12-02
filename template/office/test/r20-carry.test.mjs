// r20 — carry-over fixes from the r19 QA report (synthetic data only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { OFFICE_DIR, TEMPLATE_DIR, viewerWorkspace, fakeBin, rm, readJsonl, POSIX_ONLY } from './helpers.mjs';
import { AGENT_VIA } from '../lib/reducer.mjs';
import { externalSessions, readThreads } from '../lib/threads.mjs';
import { uniqueTitle } from '../lib/chat.mjs';
import { readPage, readSince, claudeItems, codexItems, collapseSkillPrompt } from '../lib/transcript.mjs';
import { inlineSkillPrompt } from '../lib/skills.mjs';
import { solidPng } from './png-fixture.mjs';

const require = createRequire(import.meta.url);
const { DICT } = require(path.join(OFFICE_DIR, 'web', 'i18n.js'));
const T0 = Date.parse('2026-12-02T05:00:00.000Z');
const at = (ms) => new Date(T0 + ms).toISOString();

// ---- ❌ dr.via.external: every agent `via` the server can emit has a drawer label in both languages -------------
test('every agent via value has dr.via.* in TH and EN, and the emitters use only those values', () => {
  for (const v of AGENT_VIA) {
    assert.ok(DICT.th[`dr.via.${v}`], `th dr.via.${v}`);
    assert.ok(DICT.en[`dr.via.${v}`], `en dr.via.${v}`);
  }
  // scan the emitters: subagent_spawn details, the spawn registry, and direct `a.via = '…'` assignments
  const files = [];
  const walk = (d) => {
    for (const n of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, n.name);
      if (n.isDirectory() && !['test', 'web', 'tools', 'node_modules'].includes(n.name)) walk(p);
      else if (/\.mjs$/.test(n.name)) files.push(p);
    }
  };
  walk(OFFICE_DIR);
  const found = new Set();
  for (const f of files) {
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (/subagent_spawn|reg\[|registry/.test(line)) for (const m of line.matchAll(/\bvia: '([\w-]+)'/g)) found.add(m[1]);
      for (const m of line.matchAll(/\ba\.via = '([\w-]+)'/g)) found.add(m[1]);
      for (const m of line.matchAll(/\ba\.via = [^;]*\? '([\w-]+)' : '([\w-]+)'/g)) found.add(m[1]).add(m[2]);
    }
  }
  assert.ok(found.has('external') && found.has('spawn') && found.has('subagent'), [...found].join(','));
  assert.deepEqual([...found].filter((v) => !AGENT_VIA.includes(v)), []);
});

// ---- ⚠️ CLAUDE.md names the real subagent_type values ---------------------------------------------------------------
test('CLAUDE.md: subagent_type examples are the frontmatter names, not the file stems', () => {
  const md = fs.readFileSync(path.join(TEMPLATE_DIR, 'CLAUDE.md'), 'utf8');
  const line = md.split('\n').find((l) => l.includes('subagent_type'));
  const agentsDir = path.join(TEMPLATE_DIR, '.claude', 'agents');
  for (const f of fs.readdirSync(agentsDir).filter((n) => n.endsWith('.md'))) {
    const name = /^name:\s*(.+)$/m.exec(fs.readFileSync(path.join(agentsDir, f), 'utf8'))[1].trim();
    assert.ok(line.includes(`"${name}"`), name);
  }
  assert.ok(!/`dev-lead` พายุ/.test(line));
});

// ---- ⚠️ threads.mjs: the boss stays while the team works -----------------------------------------------------------
test('externalSessions: an idle boss with a working child (nested too) stays active; away once the team is quiet', () => {
  const now = T0 + 60 * 60 * 1000;
  const mk = (childStatus, childLast) => [
    { agentId: 'S1', role: 'angpao', threadId: 'S1', engine: 'claude', status: 'idle', startedAt: at(0), lastActivityAt: at(0) },
    { agentId: 'c1', role: 'phayu', parentAgentId: 'S1', status: 'done', startedAt: at(0), lastActivityAt: at(0) },
    { agentId: 'c2', role: 'taifoon', parentAgentId: 'c1', status: childStatus, startedAt: at(0), lastActivityAt: childLast },
  ];
  assert.equal(externalSessions(mk('thinking', at(0)), { now, idleMs: 20 * 60 * 1000 })[0].state, 'active');
  assert.equal(externalSessions(mk('done', at(55 * 60 * 1000)), { now, idleMs: 20 * 60 * 1000 })[0].state, 'active', 'recent team activity counts');
  assert.equal(externalSessions(mk('done', at(0)), { now, idleMs: 20 * 60 * 1000 })[0].state, 'away');
});

// ---- ⚠️ chat.mjs: automatic titles are unique ----------------------------------------------------------------------
test('uniqueTitle: a second identical automatic title gets " · 2", then " · 3"', () => {
  const t = 'Session · 2026-12-02 14:21';
  assert.equal(uniqueTitle(t, []), t);
  assert.equal(uniqueTitle(t, [t]), `${t} · 2`);
  assert.equal(uniqueTitle(t, new Set([t, `${t} · 2`])), `${t} · 3`);
});

// ---- ⚠️ transcript: Codex session_meta id on every page and the live tail ------------------------------------------
test('codex transcript: an older page and the live tail also check the session_meta id', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-r20-cx-')));
  try {
    const realId = '019a0000-0000-7000-8000-00000000c0de';
    const otherId = '019a0000-0000-7000-8000-00000000beef';
    const dir = path.join(home, '.codex', 'sessions', '2026', '12', '02');
    fs.mkdirSync(dir, { recursive: true });
    // the file NAME claims otherId; the content is realId's rollout → requesting otherId must fail on every page
    const file = path.join(dir, `rollout-2026-12-02T10-00-00-${otherId}.jsonl`);
    const L = (o) => JSON.stringify({ timestamp: at(0), ...o });
    const lines = [L({ type: 'session_meta', payload: { id: realId, cwd: '/w', source: 'cli' } })];
    for (let i = 0; i < 3000; i++) lines.push(L({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: `a${i}`, content: [{ type: 'text', text: `msg ${i} ${'x'.repeat(400)}` }] } } }));
    fs.writeFileSync(file, lines.join('\n') + '\n');
    const size = fs.statSync(file).size;
    assert.ok(size > 1.2 * 1024 * 1024, 'bigger than one read window, so the newest page does not hold offset 0');
    const opts = { home, codexSessions: path.join(home, '.codex', 'sessions') };
    const rec = { engine: 'codex', threadId: otherId, transcriptPath: file };
    assert.throws(() => readPage(rec, { ...opts, limit: 5 }), /mismatch/, 'the newest page');
    assert.throws(() => readPage(rec, { ...opts, before: Math.floor(size / 2), limit: 5 }), /mismatch/, 'an older page');
    assert.throws(() => readSince(rec, { offset: Math.floor(size / 2), ino: fs.statSync(file).ino }, opts), /mismatch/, 'live tail');
    // the right id passes (same content under its own name)
    const good = path.join(dir, `rollout-2026-12-02T10-00-00-${realId}.jsonl`);
    fs.copyFileSync(file, good);
    assert.equal(readPage({ engine: 'codex', threadId: realId, transcriptPath: good }, { ...opts, limit: 5 }).items.length, 5);
  } finally {
    rm(home);
  }
});

// ---- ⚠️ transcript: a skill-body prompt is collapsed -----------------------------------------------------------------
test('reader: an inline skill prompt shows as "/name args (skill)", not the SKILL.md body', () => {
  const body = `# Session start\n${'step\n'.repeat(5000)}`;
  const prompt = `PERSONA CONTEXT\n${inlineSkillPrompt('session-start', 'fast', body)}`;
  assert.equal(collapseSkillPrompt(prompt), '/session-start fast (skill)');
  const items = claudeItems({ type: 'user', timestamp: at(0), message: { role: 'user', content: prompt } }, 0, {});
  assert.deepEqual(items.map((i) => i.text), ['/session-start fast (skill)']);
  const arr = claudeItems({ type: 'user', timestamp: at(0), message: { role: 'user', content: [{ type: 'text', text: inlineSkillPrompt('hello', '', 'Say hi') }] } }, 0, {});
  assert.equal(arr[0].text, '/hello (skill)');
  assert.equal(collapseSkillPrompt('just a normal message about # Skill /x'), null);
});

// ---- ⚠️ reader images (unit) ----------------------------------------------------------------------------------------
test('reader images: a real PNG becomes a data URL; non-image bytes never do (Claude + Codex)', () => {
  const png = solidPng(4, 4);
  const ok = claudeItems({ type: 'user', timestamp: at(0), message: { content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } }] } }, 0, {});
  assert.equal(ok[0].kind, 'image');
  assert.match(ok[0].url, /^data:image\/png;base64,/);
  const fake = claudeItems({ type: 'user', timestamp: at(0), message: { content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from('<script>alert(1)</script>').toString('base64') } }] } }, 0, {});
  assert.equal(fake[0].url, null, 'a forged media_type is not trusted');
  const item = (savedPath) => ({ type: 'event_msg', timestamp: at(0), payload: { type: 'item_completed', item: { type: 'Extension', kind: 'image_gen', id: 'g1', savedPath } } });
  const files = { '/gen/a.png': png, '/gen/b.png': Buffer.from('not an image') };
  const imageFile = (_tid, p) => files[p] || null;
  const cx = codexItems(item('/gen/a.png'), 10, {}, { threadId: 't', imageFile });
  assert.match(cx[0].url, /^data:image\/png;base64,/);
  assert.equal(codexItems(item('/gen/b.png'), 10, {}, { threadId: 't', imageFile })[0].url, null);
  assert.equal(codexItems(item('/gen/missing.png'), 10, {}, { threadId: 't', imageFile })[0].url, null);
  assert.equal(codexItems(item('/gen/a.png'), 10, {}, { threadId: 't', imageFile: () => { throw new Error('denied'); } })[0].url, null);
});

// ---- ⚠️ hook: no absolute paths in the feed ---------------------------------------------------------------------------
test('hook: a Read outside the workflow root is shown as ~/… or …/name, never an absolute path', () => {
  const root = viewerWorkspace();
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-r20-home-')));
  try {
    const env = { ...process.env, OFFICE_WORKSPACE: root, HOME: home };
    for (const k of Object.keys(env)) if (k.startsWith('OFFICE_') && k !== 'OFFICE_WORKSPACE') delete env[k];
    const sid = '11111111-1111-4111-8111-111111111111';
    const run = (file) => spawnSync(process.execPath, [path.join(OFFICE_DIR, 'hooks', 'claude-hook.mjs')], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: sid, cwd: root, tool_name: 'Read', tool_use_id: `tu${Math.random()}`, tool_input: { file_path: file } }),
      env, encoding: 'utf8', timeout: 5000,
    });
    run(path.join(home, 'notes', 'secret-plan.md'));
    run('/etc/somewhere/deep/config.yaml');
    const text = JSON.stringify(readJsonl(path.join(root, '.office', 'events.jsonl')));
    assert.ok(!text.includes(home), 'no home path');
    assert.ok(!text.includes('/etc/somewhere'), 'no absolute path');
    assert.ok(text.includes('~/notes/secret-plan.md'), text);
    assert.ok(text.includes('…/config.yaml'), text);
  } finally {
    rm(root);
    rm(home);
  }
});

// ---- ⚠️ the wrapped Codex child has a source -----------------------------------------------------------------------------
test('spawn wrapper: a wrapped codex child gets source "cli" on its events and its thread record', { skip: POSIX_ONLY }, () => {
  const root = viewerWorkspace();
  const tid = '019a0000-0000-7000-8000-0000000000ab';
  const bin = fakeBin({ codex: `console.log(JSON.stringify({type:'thread.started',thread_id:'${tid}'}));` });
  try {
    const env = { ...process.env, OFFICE_WORKSPACE: root, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    for (const k of Object.keys(env)) if (k.startsWith('OFFICE_') && k !== 'OFFICE_WORKSPACE') delete env[k];
    delete env.CLAUDE_CODE_SESSION_ID;
    const r = spawnSync(process.execPath, [path.join(OFFICE_DIR, 'bin', 'spawn.mjs'), '--workspace', root, '--role', 'bonus', '--engine', 'codex', '--task', 'research', '--skip-login-check', '--', 'codex', 'exec', '--json', 'go'], { env, encoding: 'utf8', timeout: 15000 });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readThreads(root).get(`codex-${tid}`).source, 'cli');
    for (const e of readJsonl(path.join(root, '.office/events.jsonl'))) assert.equal(e.source, 'cli', e.kind);
  } finally {
    rm(root);
    rm(bin);
  }
});

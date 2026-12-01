import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { parseFrontmatter, listSkills, parseSkillCommand, hasSkill, turnPrompt, MAX_DESCRIPTION } from '../lib/skills.mjs';
import { chatCommand, buildContext, buildPrompt } from '../lib/engines.mjs';
import { createChatManager } from '../lib/chat.mjs';
import { startServer } from '../server.mjs';
import { tmpWorkspace, fakeBin, withPath, rm, waitFor, POSIX_ONLY } from './helpers.mjs';

const skill = (root, engine, name, body) => {
  const dir = path.join(root, engine === 'claude' ? '.claude' : '.agents', 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), body);
  return dir;
};
const fm = (o, rest = '\nbody\n') => `---\n${Object.entries(o).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---${rest}`;

test('parseFrontmatter: key: value, quotes, folded blocks, no frontmatter, junk never throws', () => {
  assert.deepEqual(parseFrontmatter(fm({ name: 'a', description: '"quoted: yes"' })), { name: 'a', description: 'quoted: yes' });
  assert.equal(parseFrontmatter('---\ndescription: >\n  line one\n  line two\n---\n').description, 'line one line two');
  assert.equal(parseFrontmatter('---\r\ndescription: crlf\r\n---\r\n').description, 'crlf');
  assert.deepEqual(parseFrontmatter('no frontmatter\ndescription: x'), {});
  assert.deepEqual(parseFrontmatter(''), {});
  assert.deepEqual(parseFrontmatter(null), {});
  assert.equal(parseFrontmatter('---\ndescription: first\ndescription: second\n---').description, 'first');
  assert.doesNotThrow(() => parseFrontmatter('---\n' + ': : :\n\u0000\n'.repeat(1000)));
});

test('listSkills: engines from .claude/.agents, ≤160-char description, user-invocable, bad names and symlink escapes ignored', () => {
  const root = tmpWorkspace();
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-outside-')));
  try {
    skill(root, 'claude', 'session-start', fm({ name: 'session-start', description: 'เริ่ม session' }));
    skill(root, 'codex', 'session-start', fm({ name: 'session-start', description: 'codex copy' }));
    skill(root, 'claude', 'claude-only', fm({ description: 'x'.repeat(500) }));
    skill(root, 'codex', 'codex-only', fm({ description: 'line\u0007with control' }));
    skill(root, 'claude', 'hidden', fm({ description: 'internal', 'user-invocable': 'false' }));
    skill(root, 'claude', 'no-frontmatter', '# just a heading\n');
    fs.mkdirSync(path.join(root, '.claude', 'skills', 'no-skill-md'), { recursive: true });
    fs.mkdirSync(path.join(root, '.claude', 'skills', '.hidden-dir'), { recursive: true });
    fs.writeFileSync(path.join(root, '.claude', 'skills', '.hidden-dir', 'SKILL.md'), fm({ description: 'dotdir' }));
    // symlink escaping the workspace → ignored; symlink staying inside → allowed
    fs.mkdirSync(path.join(outside, 'evil'));
    fs.writeFileSync(path.join(outside, 'evil', 'SKILL.md'), fm({ description: 'outside secret' }));
    fs.symlinkSync(path.join(outside, 'evil'), path.join(root, '.claude', 'skills', 'evil'));
    fs.symlinkSync(path.join(root, '.claude', 'skills', 'claude-only'), path.join(root, '.agents', 'skills', 'claude-only'));

    const list = listSkills(root);
    const by = Object.fromEntries(list.map((s) => [s.name, s]));
    assert.deepEqual(list.map((s) => s.name), ['claude-only', 'codex-only', 'hidden', 'no-frontmatter', 'session-start']);
    assert.deepEqual(by['session-start'], { name: 'session-start', description: 'เริ่ม session', engines: ['claude', 'codex'], userInvocable: true });
    assert.deepEqual(by['claude-only'].engines, ['claude', 'codex'], 'inside-workspace symlink is fine');
    assert.equal(by['claude-only'].description.length, MAX_DESCRIPTION);
    assert.ok(by['claude-only'].description.endsWith('…'));
    assert.equal(by['codex-only'].description, 'line with control');
    assert.deepEqual(by['codex-only'].engines, ['codex']);
    assert.equal(by.hidden.userInvocable, false);
    assert.equal(by['no-frontmatter'].description, '');
    assert.ok(!JSON.stringify(list).includes('outside secret'));

    assert.equal(hasSkill(root, 'claude', 'session-start'), true);
    assert.equal(hasSkill(root, 'codex', 'session-start'), true);
    assert.equal(hasSkill(root, 'codex', 'claude-only'), true);
    assert.equal(hasSkill(root, 'claude', 'codex-only'), false);
    assert.equal(hasSkill(root, 'claude', 'hidden'), false, 'user-invocable: false is not callable from the console');
    assert.equal(hasSkill(root, 'claude', 'evil'), false);
    assert.equal(hasSkill(root, 'claude', '../etc'), false);
    assert.equal(hasSkill(root, 'gpt', 'session-start'), false);

    // caps: count and bytes
    for (let i = 0; i < 12; i++) skill(root, 'codex', `bulk-${String(i).padStart(2, '0')}`, fm({ description: 'b' }));
    assert.equal(listSkills(root, { maxSkills: 5 }).length, 5);
    skill(root, 'claude', 'huge', `---\ndescription: big\n---\n${'z'.repeat(200000)}`);
    assert.equal(listSkills(root).find((s) => s.name === 'huge').description, 'big');
    assert.equal(listSkills(root, { maxBytes: 8 }).find((s) => s.name === 'huge').description, '', 'only maxBytes are read');
    assert.deepEqual(listSkills(path.join(root, 'missing')), []);
  } finally {
    rm(root);
    rm(outside);
  }
});

test('parseSkillCommand: only "/name" at the very start', () => {
  assert.deepEqual(parseSkillCommand('/session-start'), { name: 'session-start', args: '' });
  assert.deepEqual(parseSkillCommand('  /review  src/a.ts please\nline 2 '), { name: 'review', args: 'src/a.ts please\nline 2' });
  assert.equal(parseSkillCommand('please /review'), null);
  assert.equal(parseSkillCommand('/'), null);
  assert.equal(parseSkillCommand('/etc/hosts'), null);
  assert.equal(parseSkillCommand('/../x'), null);
});

test('turnPrompt + chatCommand: verified per-engine skill forms (Claude slash first + system-prompt file; Codex $mention)', () => {
  const root = tmpWorkspace();
  try {
    const context = buildContext(root, 'phayu');
    assert.equal(buildPrompt(root, 'phayu', 'hi'), `${context}\nhi`, 'buildPrompt unchanged');
    const sk = { name: 'session-start', args: 'quick' };
    // Claude, first turn: prompt starts with the slash; persona/context moves to the system-prompt file
    const c1 = turnPrompt({ engine: 'claude', text: '/session-start quick', context, skill: sk });
    assert.equal(c1.prompt, '/session-start quick');
    assert.equal(c1.systemPrompt, context);
    // Claude, resumed: just the slash command
    assert.deepEqual(turnPrompt({ engine: 'claude', text: '/session-start', context: null, skill: { name: 'session-start', args: '' } }), { prompt: '/session-start', systemPrompt: null, skill: { name: 'session-start', args: '' } });
    // Codex: persona stays in front, "$name" mention
    const x1 = turnPrompt({ engine: 'codex', text: '/session-start quick', context, skill: sk });
    assert.equal(x1.prompt, `${context}\n$session-start quick`);
    assert.equal(x1.systemPrompt, null);
    assert.equal(turnPrompt({ engine: 'codex', text: '/session-start', skill: { name: 'session-start', args: '' } }).prompt, '$session-start');
    // not a skill → unchanged
    assert.deepEqual(turnPrompt({ engine: 'claude', text: 'hello', context }), { prompt: `${context}\nhello`, systemPrompt: null, skill: null });

    const argv = chatCommand({ engine: 'claude', role: 'phayu', root, newSessionId: 'u-1', systemPromptFile: '/w/.office/cache/prompts/c.md' });
    assert.equal(argv[argv.indexOf('--append-system-prompt-file') + 1], '/w/.office/cache/prompts/c.md');
    assert.ok(!argv.some((a) => a.includes('synthetic persona')), 'the persona never goes in argv');
    assert.ok(!chatCommand({ engine: 'claude', role: 'phayu', root, newSessionId: 'u-1' }).includes('--append-system-prompt-file'));
    assert.ok(!chatCommand({ engine: 'codex', role: 'phayu', root, cwd: root, systemPromptFile: '/x' }).includes('--append-system-prompt-file'));
  } finally {
    rm(root);
  }
});

test('chat manager: a "/skill" message reaches each CLI in its verified form; the system-prompt file is private and removed', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  skill(root, 'claude', 'say-pong', fm({ description: 'test' }));
  skill(root, 'codex', 'say-pong', fm({ description: 'test' }));
  const cap = path.join(root, 'cap');
  fs.mkdirSync(cap);
  const bin = fakeBin({
    claude: `const fs=require('fs');const a=process.argv;const i=a.indexOf('--append-system-prompt-file');
      let sys=null,mode=null;if(i>0){sys=fs.readFileSync(a[i+1],'utf8');mode=(fs.statSync(a[i+1]).mode&0o777).toString(8);}
      fs.writeFileSync('${cap}/claude-'+Date.now()+Math.random()+'.json',JSON.stringify({argv:a.slice(2),input,sys,mode,file:i>0?a[i+1]:null}));
      const sid=a[a.indexOf('--session-id')+1]||'resumed';
      [{type:'system',subtype:'init',session_id:sid},{type:'result',subtype:'success',is_error:false,result:'ok',session_id:sid}].forEach(o=>console.log(JSON.stringify(o)));`,
    codex: `require('fs').writeFileSync('${cap}/codex-'+Date.now()+'.json',JSON.stringify({argv:process.argv.slice(2),input}));
      console.log(JSON.stringify({type:'thread.started',thread_id:'t1'}));console.log(JSON.stringify({type:'turn.completed'}));`,
  });
  const restore = withPath(bin);
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-state-')); // never the real ~/.agents-workflow
  const mgr = createChatManager({ root, config: { maxConcurrentChats: 3 }, loginCheck: () => ({ ok: true }), stateDir });
  const caps = (prefix) => fs.readdirSync(cap).filter((f) => f.startsWith(prefix)).sort().map((f) => JSON.parse(fs.readFileSync(path.join(cap, f), 'utf8')));
  try {
    // Claude STANDARD first turn (v1.7.0): no settings sources → the office expands the skill itself (persona in front)
    const r = await mgr.start({ role: 'phayu', engine: 'claude', message: '/say-pong loud' });
    await waitFor(() => mgr.get(r.chatId).status === 'done');
    let c = caps('claude-')[0];
    assert.match(c.input, /synthetic persona dev-lead[\s\S]*# Skill \/say-pong[\s\S]*\nbody\n[\s\S]*Arguments: loud$/, 'SKILL.md body inline, args appended');
    assert.equal(c.argv[c.argv.indexOf('--setting-sources') + 1], '');
    assert.equal(c.file, null, 'no system-prompt file needed');
    // Claude standard resumed turn: the skill again, without persona
    await mgr.start({ role: 'phayu', engine: 'claude', message: '/say-pong', chatId: r.chatId });
    await waitFor(() => caps('claude-').length === 2 && mgr.get(r.chatId).status === 'done');
    c = caps('claude-')[1];
    assert.match(c.input, /^# Skill \/say-pong/);
    assert.equal(c.file, null);
    // Claude FULL first turn: every setting source → the CLI expands "/say-pong" itself; persona in a private file
    const rf = await mgr.start({ role: 'phayu', engine: 'claude', message: '/say-pong loud', access: 'full', confirmFull: true });
    await waitFor(() => mgr.get(rf.chatId).status === 'done');
    c = caps('claude-')[2];
    assert.equal(c.input, '/say-pong loud', 'slash command is the whole prompt');
    assert.match(c.sys, /synthetic persona dev-lead/);
    assert.equal(c.mode, '600');
    assert.ok(!c.argv.join(' ').includes('synthetic persona'));
    assert.ok(!fs.existsSync(c.file), 'system-prompt file removed after the turn');
    // Claude: unknown skill → normal prompt (persona in front, no file)
    const r3 = await mgr.start({ role: 'timsum', engine: 'claude', message: '/not-a-skill hi' });
    await waitFor(() => mgr.get(r3.chatId).status === 'done');
    c = caps('claude-')[3];
    assert.match(c.input, /synthetic persona uxui-designer[\s\S]*\n\/not-a-skill hi$/);
    assert.equal(c.file, null);
    // Codex first turn: persona + "$say-pong"
    const x = await mgr.start({ role: 'bonus', engine: 'codex', message: '/say-pong' });
    await waitFor(() => mgr.get(x.chatId).status === 'done');
    const xc = caps('codex-')[0];
    assert.match(xc.input, /synthetic persona researcher[\s\S]*\n\$say-pong$/);
    assert.ok(!xc.argv.includes('--append-system-prompt-file'));
    assert.deepEqual(fs.readdirSync(path.join(root, '.office', 'cache', 'prompts')), []);
  } finally {
    mgr.stopAll();
    restore();
    rm(root);
    rm(bin);
    rm(stateDir);
  }
});

test('server: GET /api/skills needs the token like the other private GETs', async () => {
  const root = tmpWorkspace();
  skill(root, 'claude', 'session-start', fm({ description: 'start' }));
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
  const get = (p, headers = {}) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: srv.port, path: p, headers: { host: `127.0.0.1:${srv.port}`, ...headers } }, (res) => {
      let d = '';
      res.on('data', (x) => (d += x));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(d || 'null') }));
    }).on('error', reject);
  });
  try {
    assert.equal((await get('/api/skills')).status, 403);
    assert.equal((await get('/api/skills?token=wrong')).status, 403);
    const ok = await get('/api/skills', { 'x-office-token': srv.token });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, [{ name: 'session-start', description: 'start', engines: ['claude'], userInvocable: true }]);
    assert.equal((await get(`/api/skills?token=${srv.token}`)).status, 200);
  } finally {
    await srv.close();
    rm(root);
  }
});

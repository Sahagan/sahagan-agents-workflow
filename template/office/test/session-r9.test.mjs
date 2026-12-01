// Round 9 server: session title from the first real message + PATCH rename, /api/agent resume info,
// live team per session in GET /api/sessions, state.delegation. Fake CLIs, synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { startServer } from '../server.mjs';
import { defaultTitle, resumeInfo } from '../lib/sessions.mjs';
import { titleFromMessage } from '../lib/chat.mjs';
import { tmpWorkspace, fakeBin, withPath, rm, waitFor, POSIX_ONLY } from './helpers.mjs';

const req = (port, method, p, { token, body } = {}) =>
  new Promise((resolve, reject) => {
    const headers = { host: `127.0.0.1:${port}`, ...(token ? { 'x-office-token': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) };
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }));
    });
    r.on('error', reject);
    if (body !== undefined) r.write(JSON.stringify(body));
    r.end();
  });

const skill = (root, dir, name) => {
  fs.mkdirSync(path.join(root, dir, name), { recursive: true });
  fs.writeFileSync(path.join(root, dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: synthetic ${name}\n---\nbody\n`);
};

test('defaultTitle / titleFromMessage / resumeInfo (pure)', () => {
  assert.match(defaultTitle('2026-12-01T07:05:00.000Z'), /^Session · 2026-12-0[12] \d\d:05$/);
  assert.equal(titleFromMessage('/session-start'), null, 'a skill command never names a session');
  assert.equal(titleFromMessage('  '), null);
  assert.equal(titleFromMessage('mail me at a@b.co please'), 'mail me at [email] please', 'redacted');
  assert.ok(titleFromMessage('x'.repeat(200)).length <= 60);

  const chat = { kind: 'direct', sessionKey: 'k1' };
  assert.deepEqual(resumeInfo({ via: 'console' }, chat, false), { resumable: true, resumeReason: null });
  assert.deepEqual(resumeInfo({ via: 'console' }, chat, true), { resumable: false, resumeReason: 'running' });
  assert.deepEqual(resumeInfo({ via: 'console' }, { kind: 'direct', sessionKey: null }, false), { resumable: false, resumeReason: 'no_session_key' });
  assert.deepEqual(resumeInfo({ via: 'subagent' }, null, false), { resumable: false, resumeReason: 'subagent' });
  assert.deepEqual(resumeInfo({ via: 'bridge' }, null, false), { resumable: false, resumeReason: 'bridge' });
  assert.deepEqual(resumeInfo({ via: 'spawn' }, null, false), { resumable: false, resumeReason: 'no_chat' });
  assert.deepEqual(resumeInfo({ via: 'session' }, { kind: 'session', state: 'active', updatedAt: new Date().toISOString() }, false), { resumable: false, resumeReason: 'session' });
  assert.deepEqual(resumeInfo({ via: 'session' }, { kind: 'session', state: 'ended' }, false), { resumable: false, resumeReason: 'session_ended' });
});

test('r9: session title (date → first real message → rename/reset), resume info, live team, delegation', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  for (const n of ['session-start', 'session-end']) skill(root, '.claude/skills', n);
  const bin = fakeBin({
    claude: `const sid = process.argv[process.argv.indexOf('--session-id') + 1] || 'resumed';
      [{type:'system',subtype:'init',session_id:sid},{type:'assistant',message:{content:[{type:'text',text:'ok'}]}},{type:'result',subtype:'success',is_error:false,result:'ok',session_id:sid}].forEach(o => console.log(JSON.stringify(o)));`,
  });
  const restore = withPath(bin);
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true, chatOptions: { loginCheck: () => ({ ok: true, message: 'test' }) } });
  const { port, token } = srv;
  const state = async () => (await req(port, 'GET', '/api/state')).body;
  const sess = async (id) => (await state()).sessions.find((s) => s.sessionId === id);
  try {
    assert.deepEqual((await state()).delegation, { claude: true, codex: true });

    // new session: "/session-start" is not a title → date fallback
    const sid = (await req(port, 'POST', '/api/session', { token, body: { engine: 'claude' } })).body.chatId;
    await waitFor(async () => (await sess(sid))?.status === 'done');
    let s = await sess(sid);
    assert.match(s.title, /^Session · \d{4}-\d\d-\d\d \d\d:\d\d$/);
    assert.equal(s.titleSource, 'default');

    // first real message names it (redacted); later messages do not rename it
    const t1 = await req(port, 'POST', '/api/chat', { token, body: { role: 'angpao', engine: 'claude', chatId: sid, message: 'Fix the login page for a@b.co' } });
    assert.equal(t1.status, 200, JSON.stringify(t1.body));
    await waitFor(async () => (await sess(sid)).status === 'done');
    s = await sess(sid);
    assert.deepEqual([s.title, s.titleSource], ['Fix the login page for [email]', 'message']);
    await req(port, 'POST', '/api/chat', { token, body: { role: 'angpao', engine: 'claude', chatId: sid, message: 'and the signup page too' } });
    await waitFor(async () => (await sess(sid)).status === 'done');
    assert.equal((await sess(sid)).title, 'Fix the login page for [email]');

    // PATCH rename: token, validation, user title sticks, null resets to the automatic title
    assert.equal((await req(port, 'PATCH', `/api/sessions/${sid}`, { body: { title: 'x' } })).status, 403);
    assert.equal((await req(port, 'PATCH', `/api/sessions/${sid}`, { token, body: {} })).status, 400);
    assert.equal((await req(port, 'PATCH', `/api/sessions/${sid}`, { token, body: { title: 42 } })).status, 400);
    assert.equal((await req(port, 'PATCH', `/api/sessions/${sid}`, { token, body: { title: 'y'.repeat(201) } })).status, 400);
    assert.equal((await req(port, 'PATCH', '/api/sessions/chat_nope1234', { token, body: { title: 'x' } })).status, 404);
    const ren = await req(port, 'PATCH', `/api/sessions/${sid}`, { token, body: { title: '  Login   sprint 0812345678 ' } });
    assert.equal(ren.status, 200, JSON.stringify(ren.body));
    assert.equal(ren.body.titleSource, 'user');
    assert.ok(!ren.body.title.includes('0812345678'), 'rename is redacted too');
    assert.equal((await sess(sid)).title, ren.body.title);
    const reset = await req(port, 'PATCH', `/api/session/${sid}`, { token, body: { title: null } });
    assert.deepEqual([reset.body.title, reset.body.titleSource], ['Fix the login page for [email]', 'message']);
    const saved = JSON.parse(fs.readFileSync(path.join(root, '.office', 'chats.json'), 'utf8'))[sid];
    assert.deepEqual([saved.titleSource, saved.autoTitle], ['message', 'Fix the login page for [email]']);

    // resume info: the session's own agent → open the session console; a direct chat → resumable with chatId
    const sessAgent = (await sess(sid)).agentId;
    const sa = (await req(port, 'GET', `/api/agent/${sessAgent}`, { token })).body.agent;
    assert.deepEqual([sa.chatId, sa.resumable, sa.resumeReason], [sid, false, 'session']);
    const direct = (await req(port, 'POST', '/api/chat', { token, body: { role: 'phayu', engine: 'claude', message: 'hi' } })).body;
    await waitFor(async () => (await state()).chats.running === 0);
    // the chat process ending and the server tailing its last event are two steps: under load the reducer can
    // still see the agent "thinking" for a moment — wait for the agent itself to settle (r10: was flaky)
    await waitFor(async () => !['working', 'thinking'].includes((await req(port, 'GET', `/api/agent/${direct.agentId}`, { token })).body.agent?.status));
    const da = (await req(port, 'GET', `/api/agent/${direct.agentId}`, { token })).body.agent;
    assert.deepEqual([da.chatId, da.resumable, da.resumeReason], [direct.chatId, true, null]);

    // a subagent of this session: not resumable (reason), and listed in the live team of GET /api/sessions
    const now = new Date().toISOString();
    fs.appendFileSync(path.join(root, '.office', 'events.jsonl'), `${JSON.stringify({ v: 1, ts: now, id: 'evt_r9sub1', engine: 'claude', sessionId: null, kind: 'subagent_spawn', role: 'taifoon', agentId: 'tm-r9', officeSessionId: sid, summary: 'review it', detail: { via: 'subagent', parentAgentId: sessAgent } })}\n`);
    await waitFor(async () => (await state()).agents.some((a) => a.agentId === 'tm-r9'));
    const sub = (await req(port, 'GET', '/api/agent/tm-r9', { token })).body.agent;
    assert.deepEqual([sub.chatId, sub.resumable, sub.resumeReason], [null, false, 'subagent']);
    const live = (await req(port, 'GET', '/api/sessions', { token })).body.sessions.find((x) => x.sessionId === sid);
    assert.deepEqual(live.team.map((t) => [t.agentId, t.role, t.via]), [['tm-r9', 'taifoon', 'subagent']]);
    assert.equal((await sess(sid)).team, undefined, 'state stays light');
  } finally {
    await srv.close();
    restore();
    rm(root);
    rm(bin);
  }
});

test('boot: a pre-r9 session titled "/session-start" gets the date title; a real title is kept', async () => {
  const root = tmpWorkspace();
  fs.mkdirSync(path.join(root, '.office'), { recursive: true });
  const t = '2026-11-30T03:04:00.000Z';
  fs.writeFileSync(path.join(root, '.office', 'chats.json'), JSON.stringify({
    chat_aaaaaa9: { chatId: 'chat_aaaaaa9', role: 'angpao', engine: 'claude', status: 'done', title: '/session-start', createdAt: t, updatedAt: t, state: 'paused', kind: 'session' },
    chat_bbbbbb9: { chatId: 'chat_bbbbbb9', role: 'angpao', engine: 'claude', status: 'done', title: 'Ship the report', createdAt: t, updatedAt: t, state: 'paused', kind: 'session' },
  }));
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
  try {
    const by = Object.fromEntries((await req(srv.port, 'GET', '/api/state')).body.sessions.map((s) => [s.sessionId, s]));
    assert.deepEqual([by.chat_aaaaaa9.title, by.chat_aaaaaa9.titleSource], [defaultTitle(t), 'default']);
    assert.deepEqual([by.chat_bbbbbb9.title, by.chat_bbbbbb9.titleSource], ['Ship the report', 'message']);
  } finally {
    await srv.close();
    rm(root);
  }
});

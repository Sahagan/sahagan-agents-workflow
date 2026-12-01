import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startServer } from '../server.mjs';
import { OFFICE_DIR, tmpWorkspace, bridgeWorkspace, fakeBin, withPath, rm, readJsonl, waitFor, POSIX_ONLY } from './helpers.mjs';
import { findPython } from '../lib/bridge.mjs';

const SPAWN = path.join(OFFICE_DIR, 'bin', 'spawn.mjs');

const req = (port, method, p, { headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        let j = null;
        try {
          j = JSON.parse(data);
        } catch {
          /* text */
        }
        resolve({ status: res.statusCode, body: j, text: data });
      });
    });
    r.on('error', reject);
    if (body !== undefined) r.write(JSON.stringify(body));
    r.end();
  });

test('spawn.mjs: env set, API keys stripped, prompt via --stdin, log + registry + events, exit code passthrough', () => {
  const root = tmpWorkspace();
  try {
    const script = "let i='';process.stdin.on('data',c=>i+=c);process.stdin.on('end',()=>{console.log(JSON.stringify({role:process.env.OFFICE_ROLE,id:process.env.OFFICE_AGENT_ID,key:process.env.ANTHROPIC_API_KEY||null,okey:process.env.OPENAI_API_KEY||null,stdin:i}));process.exit(3)})";
    const r = spawnSync(process.execPath, [SPAWN, '--stdin', '--role', 'bonus', '--engine', 'codex', '--agent-id', 'bonus-codex-t1', '--task', 'synthetic task', '--', process.execPath, '-e', script], {
      env: { ...process.env, OFFICE_WORKSPACE: root, ANTHROPIC_API_KEY: 'sk-ant-fake-000000000000000000000', OPENAI_API_KEY: 'sk-fake-0000000000000000000000' },
      input: 'the prompt',
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(r.status, 3);
    const child = JSON.parse(fs.readFileSync(path.join(root, '.office/logs/bonus-codex-t1.log'), 'utf8').trim().split('\n').pop());
    assert.deepEqual(child, { role: 'bonus', id: 'bonus-codex-t1', key: null, okey: null, stdin: 'the prompt' });
    const evs = readJsonl(path.join(root, '.office/events.jsonl'));
    assert.deepEqual(evs.map((e) => e.kind), ['status', 'subagent_spawn', 'subagent_done']);
    assert.ok(!JSON.stringify(evs).includes('sk-'), 'never log key values');
    assert.match(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), /^\.office\/$/m);
  } finally {
    rm(root);
  }
});

test('server: empty state lists 5 roles; private endpoints need the token; Host / Origin guards', async () => {
  const root = tmpWorkspace();
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
  try {
    const { port, token } = srv;
    const st = await req(port, 'GET', '/api/state');
    assert.equal(st.status, 200);
    assert.deepEqual(st.body.roles.map((r) => r.id), ['angpao', 'phayu', 'taifoon', 'timsum', 'bonus']);
    assert.deepEqual(st.body.agents, []);
    assert.deepEqual(st.body.requests, []);
    assert.equal(st.body.bridge.workers.max, 1);
    assert.equal(st.body.roles.find((r) => r.id === 'taifoon').permissions.work.codexSandbox, 'read-only');
    assert.match(st.body.handoff.markdown, /^# Handoff — /);

    assert.equal((await req(port, 'GET', '/api/state', { headers: { host: 'evil.test' } })).status, 403);
    assert.equal((await req(port, 'GET', '/api/chats')).status, 403);
    assert.equal((await req(port, 'GET', `/api/chats?token=${token}`)).status, 200);
    const ws = await req(port, 'GET', '/api/workspace', { headers: { 'x-office-token': token } });
    assert.equal(ws.body.root, root);
    assert.equal((await req(port, 'POST', '/api/limit', { body: { engine: 'claude', level: 'warn' } })).status, 403);
    assert.equal((await req(port, 'POST', '/api/limit', { headers: { 'x-office-token': token, origin: 'http://evil.test' }, body: { engine: 'claude', level: 'warn' } })).status, 403);
    const ok = await req(port, 'POST', '/api/limit', { headers: { 'x-office-token': token, origin: `http://127.0.0.1:${port}` }, body: { engine: 'claude', level: 'warn' } });
    assert.equal(ok.status, 200);
    assert.equal((await req(port, 'POST', '/api/chat', { headers: { 'x-office-token': token }, body: { role: 'phayu', engine: 'claude', message: 'x', cwd: '/' } })).status, 403);
    assert.equal((await req(port, 'POST', '/api/request', { headers: { 'x-office-token': token }, body: { toRole: 'nobody', task: 'x' } })).status, 400);
    const html = await req(port, 'GET', '/');
    assert.match(html.text, /<meta name="office-token"/);
    assert.equal((await req(port, 'GET', '/..%2f..%2fpackage.json')).status, 403);
  } finally {
    await srv.close();
    rm(root);
  }
});

test('server: POST /api/request goes through the bridge and shows request → reply + budget in state', { skip: (!findPython() && 'python 3.9+ missing') || POSIX_ONLY }, async () => {
  const root = bridgeWorkspace({ maxConcurrentCliWorkflows: 3 });
  const bin = fakeBin({ claude: 'console.log(JSON.stringify({type:"result",subtype:"success",is_error:false,result:"report saved to research/x.md"}))' });
  const restore = withPath(bin);
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
  try {
    const r = await req(srv.port, 'POST', '/api/request', { headers: { 'x-office-token': srv.token }, body: { toRole: 'bonus', toEngine: 'claude', task: 'compare two caching libraries', own: ['research/x.md'] } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.toEngine, 'claude');
    const st = await waitFor(async () => {
      const s = (await req(srv.port, 'GET', '/api/state')).body;
      return s.requests[0]?.status === 'done' ? s : null;
    });
    const q = st.requests[0];
    assert.deepEqual([q.toRole, q.fromRole, q.replySummary, q.budgetRemaining], ['bonus', 'user', 'report saved to research/x.md', 3]);
    assert.equal(st.bridge.workers.max, 3, 'concurrency comes from model-budget-policy.local.json');
    assert.ok(st.timeline.some((e) => e.kind === 'reply'));
    assert.ok(st.agents.some((a) => a.role === 'bonus'));
  } finally {
    await srv.close();
    restore();
    rm(root);
    rm(bin);
  }
});

test('server: console chat over HTTP + SSE stream', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  const bin = fakeBin({ codex: 'console.log(JSON.stringify({type:"thread.started",thread_id:"th-9"}));console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"hello from fake codex"}}));console.log(JSON.stringify({type:"turn.completed"}))' });
  const restore = withPath(bin);
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true, chatOptions: { loginCheck: () => ({ ok: true }) } });
  try {
    const r = await req(srv.port, 'POST', '/api/chat', { headers: { 'x-office-token': srv.token }, body: { role: 'timsum', engine: 'codex', message: 'hi', mode: 'work' } });
    assert.equal(r.status, 200, r.text);
    await waitFor(async () => (await req(srv.port, 'GET', `/api/chats?token=${srv.token}`)).body.chats[0]?.status === 'done');
    const stream = await new Promise((resolve) => {
      http.get({ host: '127.0.0.1', port: srv.port, path: `/api/chat/${r.body.chatId}/stream?token=${srv.token}`, headers: { host: `127.0.0.1:${srv.port}` } }, (res) => {
        let data = '';
        res.on('data', (c) => {
          data += c;
          if (data.includes('event: done')) {
            res.destroy();
            resolve(data);
          }
        });
      });
    });
    assert.match(stream, /event: delta\ndata: \{"text":"hello from fake codex"\}/);
    const chats = (await req(srv.port, 'GET', `/api/chats?token=${srv.token}`)).body.chats;
    assert.equal(chats[0].sessionKey, 'th-9');
  } finally {
    await srv.close();
    restore();
    rm(root);
    rm(bin);
  }
});

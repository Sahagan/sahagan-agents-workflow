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
    const ws = await req(port, 'GET', '/api/workspace', { headers: { 'x-office-token': token } });
    assert.equal(ws.body.root, root);
    // viewer gate: all /api/* non-GET routes except VIEWER_POSTS → 403 viewer_mode (whether the token is valid or not)
    assert.equal((await req(port, 'POST', '/api/limit', { body: { engine: 'claude', level: 'warn' } })).status, 403);
    assert.equal((await req(port, 'POST', '/api/limit', { headers: { 'x-office-token': token, origin: 'http://evil.test' }, body: { engine: 'claude', level: 'warn' } })).status, 403);
    const limR = await req(port, 'POST', '/api/limit', { headers: { 'x-office-token': token, origin: `http://127.0.0.1:${port}` }, body: { engine: 'claude', level: 'warn' } });
    assert.equal(limR.status, 403);
    assert.equal(limR.body.code, 'viewer_mode');
    assert.equal((await req(port, 'POST', '/api/request', { headers: { 'x-office-token': token }, body: { toRole: 'nobody', task: 'x' } })).status, 403);
    const html = await req(port, 'GET', '/');
    assert.match(html.text, /<meta name="office-token"/);
    assert.equal((await req(port, 'GET', '/..%2f..%2fpackage.json')).status, 403);
  } finally {
    await srv.close();
    rm(root);
  }
});

test('server: POST /api/request blocked by viewer gate (viewer_mode 403)', async () => {
  // The bridge dispatch path is correct but /api/request is a write route: viewer gate returns 403.
  const root = bridgeWorkspace({ maxConcurrentCliWorkflows: 3 });
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
  try {
    const r = await req(srv.port, 'POST', '/api/request', { headers: { 'x-office-token': srv.token }, body: { toRole: 'bonus', toEngine: 'claude', task: 'compare two caching libraries', own: ['research/x.md'] } });
    assert.equal(r.status, 403, r.text);
    assert.equal(r.body.code, 'viewer_mode');
  } finally {
    await srv.close();
    rm(root);
  }
});


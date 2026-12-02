// Round 10: server state for task rooms + the backend items of the r9 QA report. Fake CLIs, synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { startServer } from '../server.mjs';
import { permissionsFor, pathRule } from '../lib/engines.mjs';
import { buildPacket, AskError } from '../lib/bridge.mjs';
import { allowedRoots } from '../lib/media.mjs';
import { workspaceInfo } from '../lib/paths.mjs';
import { shortCommand } from '../lib/redact.mjs';
import { reduce } from '../lib/reducer.mjs';
import { tmpWorkspace, fakeBin, withPath, rm, waitFor, ev, POSIX_ONLY } from './helpers.mjs';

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

// ---- r9 QA: Edit/Write scoped to the workspace folders ---------------------------------------------
test('permissionsFor: Edit/Write allowed only under the workspace folders; read-only and plan unchanged', () => {
  const root = tmpWorkspace();
  try {
    const w = permissionsFor('phayu', 'work', 'dev', root);
    assert.equal(w.claudeTools, 'Read,Glob,Grep,Edit,Write', '--tools still lists the tools');
    assert.ok(!/(^|,)Edit(,|$)|(^|,)Write(,|$)/.test(w.claudeAllowed), `no bare Edit/Write: ${w.claudeAllowed}`);
    assert.ok(w.claudeAllowed.includes(`Edit(/${root}/**)`) && w.claudeAllowed.includes(`Write(/${root}/**)`));
    const orch = permissionsFor('angpao', 'work', 'orchestrator', root);
    assert.ok(orch.claudeAllowed.includes(`Edit(/${root}/**)`) && orch.claudeAllowed.includes('Agent') && orch.claudeAllowed.includes('Bash(aw ask:*)'));
    const res = permissionsFor('bonus', 'work', 'research', root);
    assert.equal(res.claudeAllowed, `Read(/${root}/**),Edit(/${root}/**),Write(/${root}/**),WebSearch,WebFetch`);
    // round 11: no bare Read/Glob/Grep — the Read path rule also scopes Glob and Grep (verified on 2.1.333)
    assert.equal(permissionsFor('taifoon', 'work', 'qa', root).claudeAllowed, `Read(/${root}/**)`);
    assert.equal(permissionsFor('phayu', 'plan', 'dev', root).claudeAllowed, `Read(/${root}/**)`);
    assert.equal(permissionsFor('phayu', 'work', 'dev').claudeAllowed, 'Read,Glob,Grep,Edit,Write', 'no root → unchanged (unit callers)');
    // .code-workspace folders are writable too
    const proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-proj-')));
    fs.writeFileSync(path.join(path.dirname(root), 'x.code-workspace'), JSON.stringify({ folders: [{ path: path.basename(root) }, { path: proj }] }));
    assert.ok(permissionsFor('phayu', 'work', 'dev', root).claudeAllowed.includes(`Edit(/${proj}/**)`));
    fs.rmSync(path.join(path.dirname(root), 'x.code-workspace'));
    rm(proj);
  } finally {
    rm(root);
  }
  assert.equal(pathRule('Edit', 'C:\\Users\\x y'), 'Edit(//c/Users/x y/**)');
  assert.equal(pathRule('Write', '/a/b/'), 'Write(//a/b/**)');
  assert.equal(pathRule('Edit', '/a,b'), null, 'a comma would split --allowedTools: no rule (fails closed)');
  assert.equal(pathRule('Edit', 'rel/dir'), null);
});

// ---- r9 QA: aw ask --project / --source confined inside an office session --------------------------
test('buildPacket confine: --project and --source must resolve inside the workspace folders', () => {
  const root = tmpWorkspace();
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-out-')));
  try {
    fs.writeFileSync(path.join(outside, 'notes.md'), 'synthetic');
    fs.writeFileSync(path.join(root, 'in.md'), 'synthetic');
    fs.symlinkSync(outside, path.join(root, 'escape'));
    const confine = allowedRoots(workspaceInfo(root).folders);
    const base = { toRole: 'phayu', task: 'implement x', own: ['x.txt'], confine };
    assert.equal(buildPacket(root, { ...base, sources: [path.join(root, 'in.md')] }).projectRoot, root);
    const code = (fn) => {
      try {
        fn();
        return null;
      } catch (err) {
        assert.ok(err instanceof AskError);
        return err.code;
      }
    };
    assert.equal(code(() => buildPacket(root, { ...base, projectRoot: outside })), 'outside_roots');
    assert.equal(code(() => buildPacket(root, { ...base, projectRoot: path.join(root, 'escape') })), 'outside_roots', 'symlink out is resolved');
    assert.equal(code(() => buildPacket(root, { ...base, sources: [path.join(outside, 'notes.md')] })), 'outside_roots');
    assert.equal(code(() => buildPacket(root, { ...base, sources: [path.join(root, 'escape', 'notes.md')] })), 'outside_roots');
    assert.equal(buildPacket(root, { ...base, confine: null, projectRoot: outside }).projectRoot, outside, 'a person at the terminal is not confined');
  } finally {
    rm(root);
    rm(outside);
  }
});

// ---- r9 QA: Codex feed names the program; EN feed codes ---------------------------------------------
test('shortCommand: program name only, redacted; bash -lc unwrapped', () => {
  assert.equal(shortCommand(['bash', '-lc', 'git status && rm -rf x']), 'git');
  assert.equal(shortCommand('/usr/bin/curl -H "Authorization: Bearer abc" https://x'), 'curl');
  assert.equal(shortCommand('cat secrets/.env'), 'cat');
  assert.equal(shortCommand(''), '');
  assert.equal(shortCommand(null), '');
});

test('reducer: server placeholder texts carry feed[].code / activityCode for the UI language', () => {
  const T0 = Date.parse('2026-12-01T10:00:00Z');
  const at = (s) => new Date(T0 + s * 1000).toISOString();
  const evs = [
    ev('subagent_spawn', { ts: at(0), agentId: 'p1', summary: 'x', detail: { via: 'spawn', brief: 'implement x' } }),
    ev('subagent_done', { ts: at(1), agentId: 'p1', summary: 'เสร็จแล้ว (exit 0)', detail: { exitCode: 0, code: 'exit' } }),
    ev('status', { ts: at(0), agentId: 'c1', engine: 'codex', summary: 'codex เริ่ม turn', detail: { code: 'codex_turn_start' } }),
  ];
  const by = Object.fromEntries(reduce(evs, { now: T0 + 2000 }).agents.map((a) => [a.agentId, a]));
  const done = by.p1.feed.at(-1);
  assert.deepEqual([done.kind, done.code, done.exitCode, done.text], ['done', 'exit', 0, 'เสร็จแล้ว (exit 0)']);
  assert.equal(by.p1.activityCode, 'exit');
  assert.equal(by.p1.feed[0].code, undefined, 'a real brief has no code');
  assert.deepEqual([by.c1.feed[0].code, by.c1.activityCode], ['codex_turn_start', 'codex_turn_start']);
});

// ---- server: state fields + GET /api/agent right after POST /api/chat --------------------------------
test('server: /api/state carries taskType / seat reason / layout.visitors; agent detail exists before the first event', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  // visitor seats are the CLASSIC map's (r10); the v1.8.0 default world has stations per size instead (r20-world)
  const cfgFile = path.join(root, 'office', 'config.json');
  const cfg = fs.existsSync(cfgFile) ? JSON.parse(fs.readFileSync(cfgFile, 'utf8')) : {};
  fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, world: { engine: 'classic' } }));
  const bin = fakeBin({ claude: `setTimeout(() => { console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:'ok',session_id:'s'})); }, 1500);` });
  const restore = withPath(bin);
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true, chatOptions: { loginCheck: () => ({ ok: true, message: 'test' }) } });
  const { port, token } = srv;
  try {
    const chat = await req(port, 'POST', '/api/chat', { token, body: { role: 'phayu', engine: 'claude', message: 'hi' } });
    assert.equal(chat.status, 200, JSON.stringify(chat.body));
    const early = await req(port, 'GET', `/api/agent/${chat.body.agentId}`, { token });
    assert.equal(early.status, 200, JSON.stringify(early.body));
    assert.deepEqual([early.body.agent.role, early.body.agent.via, early.body.agent.chatId], ['phayu', 'console', chat.body.chatId]);
    assert.equal((await req(port, 'GET', '/api/agent/nobody-here', { token })).status, 404);

    const now = new Date().toISOString();
    fs.appendFileSync(path.join(root, '.office', 'events.jsonl'), `${JSON.stringify({ v: 1, ts: now, id: 'evt_r10a', engine: 'claude', sessionId: null, officeSessionId: null, kind: 'subagent_spawn', role: 'phayu', agentId: 'tm-r10', summary: 'x', detail: { via: 'subagent', brief: 'Research and compare two charting libraries' } })}\n`);
    await waitFor(async () => (await req(port, 'GET', '/api/state')).body.agents.some((a) => a.agentId === 'tm-r10'));
    const st = (await req(port, 'GET', '/api/state')).body;
    const a = st.agents.find((x) => x.agentId === 'tm-r10');
    assert.deepEqual([a.taskType, a.taskSource], ['research', 'task']);
    const seat = st.seats.find((x) => x.agentId === 'tm-r10');
    assert.deepEqual([seat.room, seat.kind, seat.pose, seat.reason, seat.taskType], ['research', 'visitor', 'laptop', 'task', 'research']);
    assert.deepEqual(st.layout.visitors, { dev: 2, qa: 2, design: 2, research: 2 });
    assert.equal(st.layout.roomByTask, true);
    assert.equal(st.roles.find((r) => r.id === 'phayu').roam, true);
    await waitFor(async () => (await req(port, 'GET', '/api/state')).body.chats.running === 0);
  } finally {
    await srv.close();
    restore();
    rm(root);
    rm(bin);
  }
});

test('server: office/config.json roomByTask false keeps everyone home', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  fs.mkdirSync(path.join(root, 'office'), { recursive: true });
  fs.writeFileSync(path.join(root, 'office', 'config.json'), JSON.stringify({ roomByTask: false }));
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true, chatOptions: { loginCheck: () => ({ ok: true, message: 'test' }) } });
  try {
    fs.mkdirSync(path.join(root, '.office'), { recursive: true });
    fs.appendFileSync(path.join(root, '.office', 'events.jsonl'), `${JSON.stringify({ v: 1, ts: new Date().toISOString(), id: 'evt_r10b', engine: 'claude', sessionId: null, officeSessionId: null, kind: 'subagent_spawn', role: 'phayu', agentId: 'tm-home', summary: 'x', detail: { via: 'subagent', brief: 'research the options' } })}\n`);
    await waitFor(async () => (await req(srv.port, 'GET', '/api/state')).body.seats.some((s) => s.agentId === 'tm-home'));
    const st = (await req(srv.port, 'GET', '/api/state')).body;
    const seat = st.seats.find((x) => x.agentId === 'tm-home');
    assert.deepEqual([seat.room, seat.reason, seat.taskType], ['dev', 'home', 'research'], 'taskType is still reported (drawer tag)');
    assert.equal(st.layout.roomByTask, false);
  } finally {
    await srv.close();
    rm(root);
  }
});

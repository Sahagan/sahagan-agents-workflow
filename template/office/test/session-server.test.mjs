// Round 8 server: sessions (A/G/H), teammate drawer + Stop (C), roster (D), seats (F). Fake CLIs, synthetic data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startServer } from '../server.mjs';
import { tmpWorkspace, fakeBin, withPath, rm, waitFor, POSIX_ONLY } from './helpers.mjs';

const req = (port, method, p, { token, body } = {}) =>
  new Promise((resolve, reject) => {
    const headers = { host: `127.0.0.1:${port}`, ...(token ? { 'x-office-token': token } : {}), ...(body ? { 'content-type': 'application/json' } : {}) };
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

test('sessions end to end: new session runs session-start; teammates scoped; end asks → wait/cancel → stop → ends with a team snapshot', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  for (const n of ['session-start', 'session-end']) skill(root, '.claude/skills', n);
  // a custom persona with an office block shows up in the roster / roles
  fs.writeFileSync(path.join(root, 'persona', 'kanom.md'), '---\nname: Kanom\noffice:\n  id: kanom\n  name: ขนม\n  name_en: Khanom\n  match: [Data, Analyst]\n  room: hotdesk\n---\nsynthetic persona\n');
  const prompts = path.join(root, 'prompts.txt');
  const bin = fakeBin({
    // v1.7.0: a standard Claude turn gets the skill expanded by the office ("# Skill /name" + SKILL.md, persona in front)
    claude: `require('fs').appendFileSync(${JSON.stringify(prompts)}, ((input.match(/# Skill \\/[a-z-]+/) || [])[0] || input.slice(0, 40)).replace(/\\n/g, ' ') + '\\n');
      const sid = process.argv[process.argv.indexOf('--session-id') + 1] || 'resumed';
      const fail = process.env.FAKE_END_FAIL === '1' && input.includes('# Skill /session-end');
      [{type:'system',subtype:'init',session_id:sid},{type:'assistant',message:{content:[{type:'text',text:'ok'}]}},{type:'result',subtype: fail ? 'error_during_execution' : 'success',is_error:fail,result:'ok',session_id:sid}].forEach(o => console.log(JSON.stringify(o)));
      process.exit(fail ? 1 : 0);`,
  });
  const restore = withPath(bin);
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true, chatOptions: { loginCheck: () => ({ ok: true, message: 'test' }) } });
  const { port, token } = srv;
  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 60000)'], { stdio: 'ignore' });
  const state = async () => (await req(port, 'GET', '/api/state')).body;
  try {
    // ---- roster
    const roster = await req(port, 'GET', '/api/roster');
    const kanom = roster.body.roles.find((r) => r.id === 'kanom');
    assert.equal(kanom.name, 'ขนม');
    assert.equal(kanom.permissions, 'dev', '/api/roster = contract D shape (permissions = kind)');
    const st0 = await state();
    assert.equal(st0.roles.find((r) => r.id === 'kanom').kind, 'dev');
    assert.equal(st0.roles.find((r) => r.id === 'angpao').permissions.work.delegate, true);
    assert.deepEqual(st0.sessions, []);
    assert.deepEqual(st0.seats, [], 'empty office');
    assert.equal(st0.skills.sessionStart.claude, true);

    // ---- A: new session → first turn is the session-start skill
    assert.equal((await req(port, 'POST', '/api/session', { body: { engine: 'claude' } })).status, 403, 'needs the token');
    const ns = await req(port, 'POST', '/api/session', { token, body: { engine: 'claude' } });
    assert.equal(ns.status, 200, JSON.stringify(ns.body));
    assert.equal(ns.body.skill, 'session-start');
    const sid = ns.body.chatId;
    assert.equal(ns.body.sessionId, sid);
    await waitFor(async () => (await state()).sessions.find((s) => s.sessionId === sid && s.status === 'done'));
    assert.match(fs.readFileSync(prompts, 'utf8'), /^# Skill \/session-start/m);
    let st = await state();
    assert.equal(st.sessions[0].state, 'active');
    const head = st.seats.find((s) => s.key === `session:${sid}`);
    assert.deepEqual([head.room, head.seatId, head.role], ['head', 'head-1', 'angpao']);

    // ---- H: teammates of this session (one Agent-tool subagent, one spawned process) + one from another session
    const now = new Date().toISOString();
    const evLine = (o) => `${JSON.stringify({ v: 1, ts: now, id: `evt_${Math.random().toString(36).slice(2)}`, engine: 'claude', sessionId: null, summary: '', detail: {}, ...o })}\n`;
    fs.writeFileSync(path.join(root, '.office', 'agents.json'), JSON.stringify({ 'tm-proc': { agentId: 'tm-proc', role: 'taifoon', engine: 'claude', pid: sleeper.pid, status: 'running', sessionId: sid, startedAt: now } }));
    fs.appendFileSync(path.join(root, '.office', 'events.jsonl'),
      evLine({ kind: 'subagent_spawn', role: 'phayu', agentId: 'tm-sub', officeSessionId: sid, summary: 'fix it', detail: { via: 'subagent', parentAgentId: ns.body.agentId, brief: 'fix it — edit a.ts' } }) +
      evLine({ kind: 'tool_start', role: 'phayu', agentId: 'tm-sub', officeSessionId: sid, summary: 'Edit src/a.ts', detail: { tool: 'Edit', file: 'src/a.ts' } }) +
      evLine({ kind: 'subagent_spawn', role: 'taifoon', agentId: 'tm-proc', officeSessionId: sid, summary: 'review', detail: { via: 'spawn' } }) +
      evLine({ kind: 'subagent_spawn', role: 'bonus', agentId: 'tm-other', officeSessionId: 'chat_someoneelse', summary: 'other team', detail: { via: 'spawn' } }));
    await waitFor(async () => (await state()).agents.some((a) => a.agentId === 'tm-proc'));
    st = await state();
    const sess = st.sessions.find((s) => s.sessionId === sid);
    assert.equal(sess.teamCount, 2);
    assert.equal(sess.runningCount, 2);
    const sub = st.agents.find((a) => a.agentId === 'tm-sub');
    assert.deepEqual([sub.sessionId, sub.parentAgentId, sub.via, sub.filesCount], [sid, ns.body.agentId, 'subagent', 1]);
    assert.equal(sub.stop.supported, false);
    assert.equal(sub.stop.reason, 'subagent');
    assert.equal(st.agents.find((a) => a.agentId === 'tm-proc').stop.how, 'process');
    assert.equal(st.seats.find((s) => s.agentId === 'tm-sub').seatId, 'dev-1');
    assert.equal(st.seats.find((s) => s.agentId === 'tm-proc').seatId, 'qa-1');

    // ---- C: drawer detail (private) + Stop semantics
    assert.equal((await req(port, 'GET', '/api/agent/tm-sub')).status, 403);
    const det = (await req(port, 'GET', '/api/agent/tm-sub', { token })).body.agent;
    assert.equal(det.task, 'fix it — edit a.ts');
    assert.deepEqual(det.files.map((f) => f.path), ['src/a.ts']);
    assert.equal(det.parent.agentId, ns.body.agentId);
    assert.equal(det.session.sessionId, sid);
    assert.equal(det.injectable, false);
    assert.deepEqual((await req(port, 'POST', '/api/agent/tm-sub/stop', { token, body: {} })).body, { ok: true, stopped: false, reason: 'subagent' });
    assert.equal((await req(port, 'GET', '/api/agent/nope', { token })).status, 404);

    // ---- G: end with running teammates → ask; wait → deferred; cancel
    const ask = await req(port, 'POST', `/api/session/${sid}/end`, { token, body: {} });
    assert.equal(ask.status, 409);
    assert.equal(ask.body.code, 'teammates_running');
    assert.deepEqual(ask.body.running.map((a) => a.agentId).sort(), ['tm-proc', 'tm-sub']);
    assert.deepEqual(ask.body.policies, ['wait', 'stop', 'detach']);
    // typing "/session-end" in the console goes through the same check
    const typed = await req(port, 'POST', '/api/chat', { token, body: { role: 'angpao', engine: 'claude', chatId: sid, message: '/session-end' } });
    assert.equal(typed.status, 409);
    const wait = await req(port, 'POST', `/api/session/${sid}/end`, { token, body: { policy: 'wait' } });
    assert.equal(wait.body.deferred, true);
    assert.equal((await state()).sessions.find((s) => s.sessionId === sid).pendingEnd, 'wait');
    await req(port, 'POST', `/api/session/${sid}/end`, { token, body: { cancel: true } });
    assert.equal((await state()).sessions.find((s) => s.sessionId === sid).pendingEnd, null);

    // Stop the spawned process; the subagent finishes on its own
    assert.deepEqual((await req(port, 'POST', '/api/agent/tm-proc/stop', { token, body: {} })).body, { ok: true, stopped: true, how: 'process' });
    await waitFor(() => sleeper.exitCode !== null || sleeper.signalCode !== null);
    fs.writeFileSync(path.join(root, '.office', 'agents.json'), JSON.stringify({ 'tm-proc': { agentId: 'tm-proc', role: 'taifoon', pid: sleeper.pid, status: 'failed', sessionId: sid } }));
    fs.appendFileSync(path.join(root, '.office', 'events.jsonl'),
      evLine({ kind: 'subagent_done', role: 'taifoon', agentId: 'tm-proc', officeSessionId: sid, summary: 'stopped', detail: { exitCode: 143 } }) +
      evLine({ kind: 'subagent_done', role: 'phayu', agentId: 'tm-sub', officeSessionId: sid, summary: 'Fixed a.ts', detail: { via: 'subagent', report: 'Fixed a.ts' } }));
    await waitFor(async () => (await state()).sessions.find((s) => s.sessionId === sid).runningCount === 0);

    // ---- now it ends: session-end skill turn succeeds → ended + history snapshot; read-only afterwards
    const end = await req(port, 'POST', `/api/session/${sid}/end`, { token, body: {} });
    assert.equal(end.status, 200, JSON.stringify(end.body));
    assert.equal(end.body.started, true);
    await waitFor(async () => (await state()).sessions.find((s) => s.sessionId === sid).state === 'ended');
    const hist = (await req(port, 'GET', '/api/sessions', { token })).body.sessions.find((s) => s.sessionId === sid);
    assert.ok(hist.endedAt);
    const snap = Object.fromEntries(hist.team.map((t) => [t.agentId, t]));
    assert.equal(snap['tm-sub'].report, 'Fixed a.ts');
    assert.equal(snap['tm-sub'].task, 'fix it — edit a.ts');
    assert.equal(snap['tm-other'], undefined, 'another session’s cat is not in this team');
    st = await state();
    assert.equal(st.seats.find((s) => s.key === `session:${sid}`), undefined, 'ended → อั่งเปา walked out');
    assert.equal(st.seats.find((s) => s.agentId === 'tm-sub' || s.agentId === 'tm-proc'), undefined, 'the team left with อั่งเปา');
    const again = await req(port, 'POST', '/api/chat', { token, body: { role: 'angpao', engine: 'claude', chatId: sid, message: 'hello' } });
    assert.equal(again.status, 409);

    // ---- a failed session-end keeps the session active with an error badge; pause / resume
    process.env.FAKE_END_FAIL = '1';
    const s2 = (await req(port, 'POST', '/api/session', { token, body: { engine: 'claude' } })).body.chatId;
    await waitFor(async () => (await state()).sessions.find((s) => s.sessionId === s2 && s.status === 'done'));
    assert.equal((await req(port, 'POST', `/api/session/${s2}/end`, { token, body: {} })).status, 200);
    await waitFor(async () => (await state()).sessions.find((s) => s.sessionId === s2 && s.status === 'error'));
    const failed = (await state()).sessions.find((s) => s.sessionId === s2);
    assert.deepEqual([failed.state, failed.lastError], ['active', 'session_end_failed']);
    delete process.env.FAKE_END_FAIL;
    assert.equal((await req(port, 'POST', `/api/session/${s2}/pause`, { token, body: {} })).body.state, 'paused');
    assert.equal((await state()).seats.find((s) => s.key === `session:${s2}`).pose, 'sleep-desk');
    assert.equal((await req(port, 'POST', `/api/session/${s2}/resume`, { token, body: {} })).body.state, 'active');
    assert.ok((await state()).sessions.find((s) => s.sessionId === s2).resumedAt);
    assert.equal((await req(port, 'POST', `/api/session/${sid}/resume`, { token, body: {} })).status, 409, 'an ended session cannot resume');
    assert.equal((await req(port, 'POST', '/api/session/chat_nope1234/pause', { token, body: {} })).status, 404);

    // ---- an Advanced direct chat can be linked to a session
    const direct = await req(port, 'POST', '/api/chat', { token, body: { role: 'phayu', engine: 'claude', message: 'hi', sessionId: s2 } });
    assert.equal(direct.body.sessionId, s2);
    assert.equal(direct.body.kind, 'direct');
    assert.equal((await req(port, 'POST', '/api/chat', { token, body: { role: 'phayu', engine: 'claude', message: 'x', sessionId: 'chat_unknown1' } })).status, 400);
    await waitFor(async () => (await state()).chats.running === 0);

    // ---- v1.7.0 (field report): Stop on a session stops what it started; a stuck session can be force-ended
    const hand = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 60000)'], { stdio: 'ignore' });
    const hand2 = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 60000)'], { stdio: 'ignore' });
    try {
      const t = new Date().toISOString();
      const ev2 = (o) => `${JSON.stringify({ v: 1, ts: t, id: `evt_${Math.random().toString(36).slice(2)}`, engine: 'claude', sessionId: null, summary: '', detail: {}, ...o })}\n`;
      fs.writeFileSync(path.join(root, '.office', 'agents.json'), JSON.stringify({
        'handoff-angpao-claude-x': { agentId: 'handoff-angpao-claude-x', role: 'angpao', engine: 'claude', pid: hand.pid, status: 'running', sessionId: s2, startedAt: t },
        'tm-ask': { agentId: 'tm-ask', role: 'phayu', engine: 'claude', pid: hand2.pid, status: 'running', sessionId: s2, startedAt: t },
      }));
      fs.appendFileSync(path.join(root, '.office', 'events.jsonl'),
        ev2({ kind: 'subagent_spawn', role: 'angpao', agentId: 'handoff-angpao-claude-x', officeSessionId: s2, summary: 'handoff claude→claude', detail: { via: 'spawn' } }) +
        ev2({ kind: 'subagent_spawn', role: 'phayu', agentId: 'tm-ask', officeSessionId: s2, summary: 'work', detail: { via: 'spawn' } }));
      await waitFor(async () => (await state()).sessions.find((s) => s.sessionId === s2).runningCount === 2);
      // Stop on the session (no turn running) → its children are stopped anyway
      const stop = await req(port, 'POST', `/api/chat/${s2}/stop`, { token, body: {} });
      assert.equal(stop.status, 200);
      assert.deepEqual(stop.body.children.map((c) => [c.agentId, c.stopped]).sort(), [['handoff-angpao-claude-x', true], ['tm-ask', true]]);
      await waitFor(() => hand.signalCode !== null && hand2.signalCode !== null);
      // force end: confirm required; then ended without any skill turn, the cats leave
      fs.writeFileSync(path.join(root, '.office', 'agents.json'), JSON.stringify({}));
      const turnsBefore = fs.readFileSync(prompts, 'utf8').split('\n').length;
      const noConfirm = await req(port, 'POST', `/api/session/${s2}/end`, { token, body: { force: true } });
      assert.deepEqual([noConfirm.status, noConfirm.body.code], [400, 'confirm_required']);
      const forced = await req(port, 'POST', `/api/session/${s2}/end`, { token, body: { force: true, confirm: true } });
      assert.equal(forced.status, 200, JSON.stringify(forced.body));
      assert.deepEqual([forced.body.forced, forced.body.state], [true, 'ended']);
      const after = await state();
      const ended = after.sessions.find((s) => s.sessionId === s2);
      assert.deepEqual([ended.state, ended.lastError], ['ended', null]);
      assert.equal(after.seats.find((s) => s.key === `session:${s2}`), undefined, 'อั่งเปา walked out');
      assert.equal(fs.readFileSync(prompts, 'utf8').split('\n').length, turnsBefore, 'no session-end skill turn ran');
      assert.equal((await req(port, 'POST', `/api/session/${s2}/end`, { token, body: { force: true, confirm: true } })).status, 409, 'already ended');
    } finally {
      hand.kill('SIGKILL');
      hand2.kill('SIGKILL');
    }
  } finally {
    delete process.env.FAKE_END_FAIL;
    try {
      sleeper.kill('SIGKILL');
    } catch {
      /* gone */
    }
    await srv.close();
    restore();
    rm(root);
    rm(bin);
  }
});

test('boot: sessions that were active come back paused (no turn can still be running); ended stays ended', async () => {
  const root = tmpWorkspace();
  fs.mkdirSync(path.join(root, '.office'), { recursive: true });
  const t = new Date().toISOString();
  fs.writeFileSync(path.join(root, '.office', 'chats.json'), JSON.stringify({
    chat_aaaaaa1: { chatId: 'chat_aaaaaa1', role: 'angpao', engine: 'claude', status: 'running', updatedAt: t, state: 'active', kind: 'session' },
    chat_bbbbbb1: { chatId: 'chat_bbbbbb1', role: 'angpao', engine: 'codex', status: 'done', updatedAt: t, state: 'ended', endedAt: t, kind: 'session', team: [{ agentId: 'x', role: 'phayu', task: 't', report: 'r' }] },
    chat_cccccc1: { chatId: 'chat_cccccc1', role: 'angpao', engine: 'claude', status: 'done', updatedAt: t }, // pre-1.6 record: no kind/state
    chat_dddddd1: { chatId: 'chat_dddddd1', role: 'phayu', engine: 'claude', status: 'done', updatedAt: t },
  }));
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
  try {
    const st = (await req(srv.port, 'GET', '/api/state')).body;
    const by = Object.fromEntries(st.sessions.map((s) => [s.sessionId, s]));
    assert.equal(by.chat_aaaaaa1.state, 'paused');
    assert.equal(by.chat_aaaaaa1.status, 'stopped');
    assert.equal(by.chat_bbbbbb1.state, 'ended');
    assert.equal(by.chat_cccccc1.state, 'paused', 'old orchestrator chats become sessions');
    assert.equal(by.chat_dddddd1, undefined, 'direct chats are not sessions');
    assert.equal(st.sessions.find((s) => s.sessionId === 'chat_bbbbbb1').team, undefined, 'state stays light: history team via GET /api/sessions');
    const list = (await req(srv.port, 'GET', '/api/sessions', { token: srv.token })).body.sessions;
    assert.equal(list.find((s) => s.sessionId === 'chat_bbbbbb1').team[0].report, 'r');
    assert.deepEqual(st.seats.map((s) => [s.key, s.room, s.pose]).sort(), [['session:chat_aaaaaa1', 'head', 'sleep-desk'], ['session:chat_cccccc1', 'meeting', 'sleep-desk']].sort());
  } finally {
    await srv.close();
    rm(root);
  }
});

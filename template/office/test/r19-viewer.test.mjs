// r19 — viewer mode, source badges, idle walk-out, dedupe, titles, boss seats, flood fix, drawer mapping, transcript
// reader, the spawn wrapper from a VS Code session, token rotation after listen. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startServer } from '../server.mjs';
import { OFFICE_DIR, tmpWorkspace, viewerWorkspace, fakeBin, rm, readJsonl, ev, POSIX_ONLY } from './helpers.mjs';
import { claudeSource, codexSource, findClaudeExe } from '../lib/source.mjs';
import { reduce } from '../lib/reducer.mjs';
import { externalSessions, shortTitle, registerThread, readThreads, getThread } from '../lib/threads.mjs';
import { assignSeats } from '../lib/seats.mjs';
import { readPage, readSince, resolveTranscript, scrubText } from '../lib/transcript.mjs';
import { appendEvent } from '../lib/events.mjs';
import { proposesHere } from '../lib/paths.mjs';
import { continueAction } from '../bin/handoff.mjs';
import { officeToken } from '../lib/fullaccess.mjs';

const HOOK = path.join(OFFICE_DIR, 'hooks', 'claude-hook.mjs');
const SPAWN = path.join(OFFICE_DIR, 'bin', 'spawn.mjs');
const T0 = Date.parse('2026-12-02T05:00:00.000Z');
const at = (ms) => new Date(T0 + ms).toISOString();
const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const S3 = '33333333-3333-4333-8333-333333333333';
const ROLES = [{ id: 'angpao', room: 'head' }, { id: 'phayu', room: 'dev' }, { id: 'taifoon', room: 'qa' }, { id: 'timsum', room: 'design' }, { id: 'bonus', room: 'research' }];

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
const hookEnv = (root, extra = {}) => {
  const env = { ...process.env, OFFICE_WORKSPACE: root };
  for (const k of Object.keys(env)) if (k.startsWith('OFFICE_') && k !== 'OFFICE_WORKSPACE' && k !== 'OFFICE_HOOK_HANDOFF') delete env[k];
  return { ...env, ...extra };
};
const hook = (p, root, extra = {}) => {
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(p), env: hookEnv(root, extra), encoding: 'utf8', timeout: 5000 });
  assert.equal(r.status, 0, r.stderr);
};
// a fake ~/.claude/projects/<proj>/<session>.jsonl (synthetic records in the real 2.1.333 shapes)
const claudeTranscript = (home, sid, lines) => {
  const dir = path.join(home, '.claude', 'projects', '-synthetic-workflow');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sid}.jsonl`);
  fs.writeFileSync(file, lines.map((o) => JSON.stringify({ sessionId: sid, timestamp: at(0), ...o })).join('\n') + '\n');
  return file;
};

// ---- 1. source detection (env fixtures) --------------------------------------------------------------------
test('source: office env, the VS Code extension binary, an inherited entrypoint, print mode, Codex metadata', () => {
  const VSCODE_EXE = '/Users/someone/.vscode/extensions/anthropic.claude-code-2.1.333-darwin-arm64/resources/native-binary/claude';
  assert.equal(claudeSource({ OFFICE_SOURCE: 'office', CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' }), 'office');
  assert.equal(claudeSource({ OFFICE_SESSION_ID: 'chat_abcd1234' }), 'office');
  assert.equal(claudeSource({ CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' }, { claudeExe: () => VSCODE_EXE }), 'vscode');
  assert.equal(claudeSource({ CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, { claudeExe: () => VSCODE_EXE }), 'vscode', 'the process wins');
  // verified on 2.1.333: a `claude -p` started from a VS Code session's Bash inherits CLAUDE_CODE_ENTRYPOINT=claude-vscode
  assert.equal(claudeSource({ CLAUDE_CODE_ENTRYPOINT: 'claude-vscode', VSCODE_PID: '1' }, { claudeExe: () => 'claude' }), 'cli');
  assert.equal(claudeSource({ CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' }, { claudeExe: () => '/usr/local/bin/claude' }), 'cli');
  assert.equal(claudeSource({ CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' }), 'vscode', 'no process info → the entrypoint');
  assert.equal(claudeSource({ CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }), 'cli');
  assert.equal(claudeSource({ CLAUDE_CODE_ENTRYPOINT: 'cli' }), 'cli');
  assert.equal(claudeSource({}), 'cli');
  assert.equal(claudeSource({}, { claudeExe: () => { throw new Error('ps failed'); } }), 'cli');
  assert.equal(claudeSource({}, { claudeExe: () => 'C:\\Users\\x\\.cursor\\extensions\\anthropic.claude-code-2\\claude.exe' }), 'vscode');
  // the ancestry walk: hook → sh → claude (PATH) → zsh → the extension's claude: the NEAREST claude decides
  const chain = { 100: '90 /bin/sh', 90: '80 claude', 80: '70 /bin/zsh', 70: `60 ${VSCODE_EXE}` };
  assert.equal(findClaudeExe(100, { ps: (pid) => chain[pid] }), 'claude');
  assert.equal(findClaudeExe(80, { ps: (pid) => chain[pid] }), VSCODE_EXE);
  assert.equal(findClaudeExe(100, { ps: () => '' }), null);
  assert.equal(codexSource({ originator: 'codex_vscode', source: 'vscode' }), 'vscode');
  assert.equal(codexSource({ originator: 'codex_exec', source: 'exec' }), 'cli');
  assert.equal(codexSource({ source: { subagent: {} } }), 'codex');
});

test('hook: a session registers its thread (transcript path, source cached, title = first prompt redacted) — never in events.jsonl', () => {
  const root = viewerWorkspace();
  try {
    const base = { session_id: S1, transcript_path: '/tmp/synthetic/x.jsonl', cwd: root };
    hook({ ...base, hook_event_name: 'SessionStart', source: 'startup' }, root, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' });
    hook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'วางแผนฟีเจอร์ dark mode ให้หน่อย โทร 0812345678' }, root, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' });
    hook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'second prompt never becomes the title' }, root, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' });
    const rec = getThread(root, 'claude', S1);
    assert.equal(rec.transcriptPath, '/tmp/synthetic/x.jsonl');
    assert.ok(['cli', 'vscode'].includes(rec.source));
    assert.match(rec.title, /dark mode/);
    assert.ok(!rec.title.includes('0812345678'), 'PDPA-redacted');
    const evs = readJsonl(path.join(root, '.office/events.jsonl'));
    assert.ok(evs.every((e) => e.source === rec.source), 'every event carries the (cached) source');
    assert.ok(!JSON.stringify(evs).includes('/tmp/synthetic'), 'the transcript path stays out of events.jsonl');
  } finally {
    rm(root);
  }
});

// ---- 2. flood (owner evidence r19-evidence/events.jsonl, synthetic copies of its shape) ---------------------------
test('flood regression: 8 bare SubagentStop rows (empty agent_type, no spawn) never become อั่งเปา cats', () => {
  const root = viewerWorkspace();
  try {
    const base = { session_id: S1, transcript_path: '/tmp/x.jsonl', cwd: root };
    hook({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'synthetic' }, root);
    for (let i = 0; i < 8; i++) hook({ ...base, hook_event_name: 'SubagentStop', agent_id: `a0${i}d66a2132b8630${i}`, agent_type: '', last_assistant_message: 'synthetic predicted prompt' }, root);
    hook({ ...base, hook_event_name: 'SubagentStart', agent_id: 'a-int-1', agent_type: '' }, root);
    hook({ ...base, hook_event_name: 'PreToolUse', agent_id: 'a-int-1', agent_type: '', tool_name: 'Read', tool_input: {} }, root);
    const evs = readJsonl(path.join(root, '.office/events.jsonl'));
    assert.deepEqual(evs.map((e) => e.kind), ['prompt'], 'internal helpers write nothing');
    // the reducer side: the ledger rows exactly as v1.7.0 wrote them (role angpao, via subagent, no spawn)
    const old = Array.from({ length: 8 }, (_, i) => ev('subagent_done', { ts: at(i * 1000), role: 'angpao', agentId: `a0${i}flood`, sessionId: S1, summary: 'synthetic', detail: { agentType: '', via: 'subagent' } }));
    const r = reduce([ev('prompt', { ts: at(0), role: 'angpao', agentId: S1, sessionId: S1, summary: 'hi' }), ...old], { now: T0 + 10000 });
    assert.equal(r.agents.filter((a) => a.role === 'angpao').length, 1, 'one Claude session id = one orchestrator cat');
    assert.equal(r.agents.length, 1);
    // an Agent-tool subagent with an unknown type → a generic helper, never angpao
    hook({ ...base, hook_event_name: 'SubagentStart', agent_id: 'a-gp-1', agent_type: 'some-unknown-type' }, root);
    const sp = readJsonl(path.join(root, '.office/events.jsonl')).find((e) => e.agentId === 'a-gp-1');
    assert.equal(sp.role, 'unassigned');
  } finally {
    rm(root);
  }
});

// ---- 3. idle walk-out + return, dedupe, titles ------------------------------------------------------------------
const extAgents = (events, now) => {
  const r = reduce(events, { now });
  const sessions = externalSessions(r.agents, { now, idleMs: 60_000 });
  return { ...r, sessions };
};
test('idle walk-out: a VS Code / CLI session with no event for N minutes is "away" (not drawn), and back on its next event', () => {
  const evs = [ev('prompt', { ts: at(0), role: 'angpao', agentId: S1, sessionId: S1, source: 'cli', summary: 'Dark-mode plan' }), ev('stop', { ts: at(5000), role: 'angpao', agentId: S1, sessionId: S1, source: 'cli' })];
  let r = extAgents(evs, T0 + 30_000);
  assert.equal(r.sessions[0].state, 'active');
  assert.equal(r.sessions[0].source, 'cli');
  r = extAgents(evs, T0 + 5000 + 61_000);
  assert.equal(r.sessions[0].state, 'away');
  let seats = assignSeats({ agents: r.agents, sessions: r.sessions, roles: ROLES, now: T0 + 70_000 }).seats;
  assert.equal(seats.length, 0, 'it walked out (never ended, never killed)');
  // a restart replays history with EVENT time: still away
  r = extAgents(evs, T0 + 3600_000 - 1);
  assert.equal(r.sessions[0].state, 'away');
  const back = [...evs, ev('prompt', { ts: at(90_000), role: 'angpao', agentId: S1, sessionId: S1, source: 'cli', summary: 'again' })];
  r = extAgents(back, T0 + 91_000);
  assert.equal(r.sessions[0].state, 'active');
  seats = assignSeats({ agents: r.agents, sessions: r.sessions, roles: ROLES, now: T0 + 91_000 }).seats;
  assert.deepEqual(seats.map((s) => [s.key, s.room]), [[`session:ext-claude-${S1}`, 'head']]);
  // SessionEnd of a VS Code session → leaves at once
  const ended = [...back, ev('status', { ts: at(92_000), role: 'angpao', agentId: S1, sessionId: S1, detail: { code: 'session_end', ended: true } })];
  r = extAgents(ended, T0 + 92_500);
  assert.equal(r.sessions[0].state, 'ended');
  // a running session never walks out
  const busy = [ev('tool_start', { ts: at(0), role: 'angpao', agentId: S2, sessionId: S2, detail: { tool: 'Bash' } })];
  const rb = reduce(busy, { now: T0 + 70_000, registry: {} });
  rb.agents[0].status = 'working';
  assert.equal(externalSessions(rb.agents, { now: T0 + 70_000, idleMs: 60_000 })[0].state, 'active');
});

test('dedupe: an office thread resumed from VS Code / a terminal stays ONE cat; the office session owns it', () => {
  const evs = [
    ev('session_start', { ts: at(0), role: 'angpao', agentId: 'angpao-claude-x1', sessionId: S1, officeSessionId: 'chat_abcd1234', source: 'office' }),
    ev('prompt', { ts: at(1000), role: 'angpao', agentId: 'angpao-claude-x1', sessionId: S1, officeSessionId: 'chat_abcd1234', source: 'office', summary: 'synthetic' }),
    ev('session_start', { ts: at(60_000), role: 'angpao', agentId: S1, sessionId: S1, source: 'vscode', summary: 'session resume' }),
    ev('prompt', { ts: at(61_000), role: 'angpao', agentId: S1, sessionId: S1, source: 'vscode', summary: 'resumed' }),
    ev('subagent_spawn', { ts: at(62_000), role: 'phayu', agentId: 'phayu-claude-k1', detail: { parentAgentId: S1, via: 'spawn' } }),
  ];
  const r = reduce(evs, { now: T0 + 63_000 });
  const orch = r.agents.filter((a) => a.role === 'angpao');
  assert.equal(orch.length, 1);
  assert.equal(orch[0].agentId, 'angpao-claude-x1');
  assert.equal(orch[0].source, 'office', 'office wins');
  assert.equal(r.agents.find((a) => a.agentId === 'phayu-claude-k1').parentAgentId, 'angpao-claude-x1', 'the wrapper child joins the owner');
  assert.equal(externalSessions(r.agents, { now: T0 + 63_000 }).length, 0, 'no second (external) session for that thread');
});

test('titles: PDPA-redacted, internal tags dropped, ~28 chars on the cat, the full title kept for the tooltip', () => {
  const t = shortTitle('<system-reminder>internal</system-reminder>วางแผนฟีเจอร์ dark mode สำหรับแอป ติดต่อ test@example.com หรือ 0812345678 ภายในสัปดาห์นี้');
  assert.ok(t.short.length <= 28);
  assert.ok(t.short.endsWith('…'));
  assert.ok(t.full.startsWith('วางแผนฟีเจอร์ dark mode'));
  assert.ok(!/internal|test@example\.com|0812345678/.test(t.full));
  assert.equal(shortTitle('short one').short, 'short one');
});

// ---- 4. boss room seats -----------------------------------------------------------------------------------------
test('boss seats: 1–6 orchestrator sessions — own desk each, stable across updates, main desk to the most recent when free, overflow', () => {
  const ses = (i, ms) => ({ sessionId: `ext-claude-s${i}`, agentId: `s${i}`, state: 'active', status: 'idle', updatedAt: at(ms), lastActivityAt: at(ms), external: true });
  for (let n = 1; n <= 6; n++) {
    const sessions = Array.from({ length: n }, (_, i) => ses(i, n - i));
    const r = assignSeats({ sessions, roles: ROLES, now: T0, bossSeats: 4 });
    const head = r.seats.filter((s) => s.room === 'head');
    assert.equal(head.length, Math.min(n, 4));
    assert.equal(new Set(head.map((s) => s.index)).size, head.length, 'never two cats on one desk');
    assert.equal(r.seats.filter((s) => s.room === 'living').length, Math.max(0, n - 4), 'beyond capacity → living room');
    assert.equal(r.layout.rooms.head, 4);
    assert.equal(r.seats.find((s) => s.key === 'session:ext-claude-s0').index, 0, 'the most recent gets the main desk');
  }
  // stability: activity order changes, desks do not
  const sessions = [ses(0, 3), ses(1, 2), ses(2, 1)];
  const first = assignSeats({ sessions, roles: ROLES, now: T0 }).seats;
  const reordered = [ses(0, 3), ses(1, 2), ses(2, 99)];
  const second = assignSeats({ sessions: reordered, roles: ROLES, now: T0, prev: first }).seats;
  const pairs = (list) => list.map((s) => `${s.key}@${s.index}`).sort();
  assert.deepEqual(pairs(second), pairs(first));
  // the main desk's session walks out → the most recently active one moves to the main desk
  const third = assignSeats({ sessions: [ses(1, 2), ses(2, 99)], roles: ROLES, now: T0, prev: second }).seats;
  assert.equal(third.find((s) => s.key === 'session:ext-claude-s2').index, 0);
  assert.equal(third.find((s) => s.key === 'session:ext-claude-s1').index, 1, 'the others keep their desks');
  // bossSeats is configurable (1–6)
  assert.equal(assignSeats({ sessions: Array.from({ length: 6 }, (_, i) => ses(i, i)), roles: ROLES, now: T0, bossSeats: 6 }).seats.filter((s) => s.room === 'head').length, 6);
  assert.equal(assignSeats({ sessions: [ses(0, 1), ses(1, 0)], roles: ROLES, now: T0, bossSeats: 1 }).seats.filter((s) => s.room === 'head').length, 1);
});

// ---- 5. viewer mode server + drawer mapping + transcript ------------------------------------------------------------
test('viewer server: two CLI + one VS Code session → three cats, three drawers, three transcripts; controls answer 403', async () => {
  const root = viewerWorkspace();
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-r19-home-')));
  let srv;
  try {
    const files = {};
    for (const [sid, src, text] of [[S1, 'cli', 'first CLI plan'], [S2, 'cli', 'second CLI review'], [S3, 'vscode', 'VS Code session work']]) {
      files[sid] = claudeTranscript(home, sid, [
        { type: 'user', message: { role: 'user', content: `${text} (call 0812345678)` } },
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hidden thoughts' }, { type: 'text', text: `**reply** for ${text} in ${home}/secret/dir/file.md` }, { type: 'tool_use', id: `tu-${sid.slice(0, 4)}`, name: 'Bash', input: { command: 'cat /etc/hosts', description: 'list hosts' } }] } },
        { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu-${sid.slice(0, 4)}`, content: 'RAW OUTPUT', is_error: false }] } },
        { type: 'api-request-blob', message: { role: 'system', content: [{ type: 'text', text: 'SYSTEM PROMPT' }] } },
        { type: 'ai-title', aiTitle: `${text} title` },
      ]);
      registerThread(root, { engine: 'claude', threadId: sid, agentId: sid, transcriptPath: files[sid], source: src, title: text });
      appendEvent({ engine: 'claude', role: 'angpao', agentId: sid, sessionId: sid, source: src, kind: 'prompt', summary: text }, root);
    }
    srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true, chatOptions: { home } });
    const T = { 'x-office-token': srv.token };
    const st = (await req(srv.port, 'GET', '/api/state')).body;
    assert.equal(st.mode, 'viewer');
    const ext = st.sessions.filter((s) => s.external);
    assert.equal(ext.length, 3);
    assert.deepEqual(ext.map((s) => s.source).sort(), ['cli', 'cli', 'vscode']);
    assert.ok(ext.every((s) => s.title.endsWith('title') || s.title.length <= 28), 'the transcript ai-title is the title');
    const boss = st.seats.filter((s) => s.role === 'angpao');
    assert.equal(boss.length, 3);
    assert.equal(new Set(boss.map((s) => s.sessionId)).size, 3, 'three cats, each its own session');
    assert.equal(new Set(boss.map((s) => `${s.room}-${s.index}`)).size, 3, 'three desks');
    assert.ok(st.agents.every((a) => !('firstPrompt' in a) && !('liveTitle' in a)), 'no extra prompt text in the public state');
    // drawers: each cat → its own session
    const drawers = [];
    for (const sid of [S1, S2, S3]) {
      const d = (await req(srv.port, 'GET', `/api/agent/${sid}`, { headers: T })).body.agent;
      assert.equal(d.session.sessionId, `ext-claude-${sid}`);
      assert.equal(d.transcript, true);
      drawers.push(d.session.sessionId);
    }
    assert.equal(new Set(drawers).size, 3);
    // transcripts: each its own text, redacted, no thinking / system / raw output / absolute path
    for (const sid of [S1, S2, S3]) {
      const t = (await req(srv.port, 'GET', `/api/transcript?session=ext-claude-${sid}`, { headers: T })).body;
      const text = JSON.stringify(t.items);
      assert.ok(t.ok && t.items.length >= 3);
      assert.ok(t.items.some((x) => x.kind === 'user'));
      assert.ok(t.items.some((x) => x.kind === 'assistant' && x.text.includes('**reply**')));
      assert.ok(t.items.some((x) => x.kind === 'tool' && x.args === 'list hosts'));
      assert.ok(t.items.some((x) => x.kind === 'result' && x.ok === true));
      for (const bad of ['0812345678', 'hidden thoughts', 'SYSTEM PROMPT', 'RAW OUTPUT', '/etc/hosts', home]) assert.ok(!text.includes(bad), bad);
      for (const other of [S1, S2, S3].filter((x) => x !== sid)) assert.ok(!text.includes(other === S1 ? 'first CLI' : other === S2 ? 'second CLI' : 'VS Code session'), 'never another session');
    }
    assert.equal((await req(srv.port, 'GET', `/api/transcript?session=ext-claude-${S1}`)).status, 403, 'token required');
    assert.equal((await req(srv.port, 'GET', `/api/transcript?session=ext-claude-99999999-9999-4999-8999-999999999999`, { headers: T })).status, 404);
    // viewer: nothing that starts / stops / steers / ends / hands off / approves / changes access
    const posts = [
      ['POST', '/api/chat', { role: 'angpao', message: 'x' }], ['POST', '/api/session', { engine: 'claude' }], ['POST', '/api/session/chat_abcd1234/end', {}],
      ['POST', '/api/session/chat_abcd1234/resume', {}], ['POST', '/api/chat/chat_abcd1234/stop', {}], ['POST', '/api/chat/chat_abcd1234/interrupt', {}],
      ['POST', '/api/chat/chat_abcd1234/queue/send', {}], ['POST', '/api/chat/chat_abcd1234/access', { access: 'full', confirm: true }], ['POST', '/api/handoff', { to: 'codex' }],
      ['POST', '/api/proposals/p1', { decision: 'approve' }], ['POST', '/api/access/r1', { decision: 'write' }], ['POST', '/api/folders', { path: '/tmp' }],
      ['PATCH', '/api/sessions/chat_abcd1234', { title: 'x' }], ['POST', '/api/agent/x/stop', {}], ['POST', '/api/request', { toRole: 'phayu', task: 'x' }],
      ['POST', '/api/persona/x/draw', {}], ['POST', '/api/uploads', {}], ['POST', '/api/limit', { engine: 'claude', level: 'hit' }], ['DELETE', '/api/folders', { path: '/tmp' }],
    ];
    for (const [m, p, body] of posts) {
      const r = await req(srv.port, m, p, { headers: { ...T, 'content-type': 'application/json' }, body });
      assert.equal(r.status, 403, `${m} ${p}`);
      assert.equal(r.body.code, 'viewer_mode', `${m} ${p}`);
    }
    assert.equal((await req(srv.port, 'POST', '/api/media/sign', { headers: T, body: { items: [] } })).status, 200, 'read-only POSTs stay');
    const page = await req(srv.port, 'GET', '/');
    assert.ok(!page.text.includes(srv.token), 'viewer mode never injects the token into the page');
    assert.match(page.text, /office-mode/);
  } finally {
    if (srv) await srv.close();
    rm(root);
    rm(home);
  }
});

test('viewer server: idle walk-out shows in /api/state during silence and the cat returns on the next event', async () => {
  const root = viewerWorkspace();
  let srv;
  try {
    appendEvent({ ts: new Date(Date.now() - 5000).toISOString(), engine: 'claude', role: 'angpao', agentId: S1, sessionId: S1, source: 'cli', kind: 'stop', summary: 'done' }, root);
    srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true, chatOptions: { externalIdleMs: 1500 } });
    const ses = async () => (await req(srv.port, 'GET', '/api/state')).body.sessions.find((s) => s.sessionId === `ext-claude-${S1}`);
    assert.equal((await ses()).state, 'away', 'older than the idle time at start (event time, not the server start)');
    appendEvent({ engine: 'claude', role: 'angpao', agentId: S1, sessionId: S1, source: 'cli', kind: 'prompt', summary: 'again' }, root);
    for (let i = 0; i < 40 && (await ses()).state !== 'active'; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal((await ses()).state, 'active');
    const st = (await req(srv.port, 'GET', '/api/state')).body;
    assert.ok(st.seats.some((s) => s.sessionId === `ext-claude-${S1}`), 'walked back in');
  } finally {
    if (srv) await srv.close();
    rm(root);
  }
});

// ---- 6. transcript security + paging -----------------------------------------------------------------------------
test('transcript reader: containment, symlinks, id match, paging, tail, truncation reset, scrubbing', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-r19-tr-')));
  try {
    const many = [];
    for (let i = 0; i < 150; i++) many.push({ type: i % 2 ? 'assistant' : 'user', message: i % 2 ? { role: 'assistant', content: [{ type: 'text', text: `answer ${i}` }] } : { role: 'user', content: `question ${i}` } });
    const file = claudeTranscript(home, S1, many);
    const rec = { engine: 'claude', threadId: S1, transcriptPath: file };
    const opts = { home };
    const p1 = readPage(rec, { limit: 60, ...opts });
    assert.equal(p1.items.length, 60);
    assert.equal(p1.items.at(-1).text, 'answer 149');
    assert.ok(p1.hasMore);
    const p2 = readPage(rec, { before: p1.start, limit: 60, ...opts });
    assert.equal(p2.items.at(-1).text, 'answer 89', 'the page right before, no gap, no overlap');
    const p3 = readPage(rec, { before: readPage(rec, { before: p2.start, limit: 60, ...opts }).start, limit: 60, ...opts });
    assert.equal(p3.items.length, 0);
    // tail
    fs.appendFileSync(file, JSON.stringify({ sessionId: S1, type: 'user', message: { role: 'user', content: 'live one' } }) + '\n');
    const t = readSince(rec, { offset: p1.end, ino: p1.ino }, opts);
    assert.deepEqual(t.items.map((x) => x.text), ['live one']);
    assert.equal(readSince(rec, t.cursor, opts).items.length, 0);
    // a torn last line is not consumed
    fs.appendFileSync(file, '{"sessionId":"' + S1 + '","type":"user","message":{"role":"user","content":"par');
    assert.equal(readSince(rec, t.cursor, opts).items.length, 0);
    // truncation → reset
    fs.writeFileSync(file, JSON.stringify({ sessionId: S1, type: 'user', message: { role: 'user', content: 'x' } }) + '\n');
    assert.equal(readSince(rec, t.cursor, opts).reset, true);
    // wrong in-file id
    const other = claudeTranscript(home, S2, [{ type: 'user', sessionId: S3, message: { role: 'user', content: 'not mine' } }]);
    assert.throws(() => readPage({ engine: 'claude', threadId: S2, transcriptPath: other }, opts), /mismatch/);
    // file name ≠ thread
    assert.throws(() => resolveTranscript({ engine: 'claude', threadId: S3, transcriptPath: file }, opts), /mismatch/);
    // outside ~/.claude/projects
    const outside = path.join(home, `${S3}.jsonl`);
    fs.writeFileSync(outside, '{}\n');
    assert.throws(() => resolveTranscript({ engine: 'claude', threadId: S3, transcriptPath: outside }, opts), /outside/);
    // a symlink inside the folder pointing outside
    const link = path.join(path.dirname(file), `${S3}.jsonl`);
    fs.symlinkSync(outside, link);
    assert.throws(() => resolveTranscript({ engine: 'claude', threadId: S3, transcriptPath: link }, opts), /regular file/);
    // a relative / missing path
    assert.throws(() => resolveTranscript({ engine: 'claude', threadId: S3, transcriptPath: 'x.jsonl' }, opts));
    // native subagent file layout
    const sub = path.join(path.dirname(file), S1, 'subagents', 'agent-a12345.jsonl');
    fs.mkdirSync(path.dirname(sub), { recursive: true });
    fs.writeFileSync(sub, JSON.stringify({ sessionId: S1, type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'sub says hi' }] } }) + '\n');
    assert.equal(readPage({ engine: 'claude', threadId: 'a12345', parentThreadId: S1, transcriptPath: sub }, opts).items[0].text, 'sub says hi');
    assert.throws(() => resolveTranscript({ engine: 'claude', threadId: 'a12345', parentThreadId: S2, transcriptPath: sub }, opts), /mismatch/);
    // scrubbing
    const s = scrubText(`see ${home}/work/a.md and /var/folders/zz/secret.txt <system-reminder>do X</system-reminder> mail a@b.co`, { home, root: '/nope' });
    assert.ok(!s.includes(home) && !s.includes('/var/folders') && !s.includes('do X') && !s.includes('a@b.co'), s);
    assert.match(s, /~\/work\/a\.md|…\/a\.md/);
  } finally {
    rm(home);
  }
});

test('transcript reader: Codex rollout display items, one representation each, thread id checked', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-r19-cx-')));
  try {
    const id = '019a0000-0000-7000-8000-00000000c0de';
    const dir = path.join(home, '.codex', 'sessions', '2026', '12', '02');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `rollout-2026-12-02T10-00-00-${id}.jsonl`);
    const L = (o) => JSON.stringify({ timestamp: at(0), ...o });
    fs.writeFileSync(file, [
      L({ type: 'session_meta', payload: { id, cwd: '/w', originator: 'codex_vscode', source: 'vscode', base_instructions: { text: 'BASE INSTRUCTIONS' } } }),
      L({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'RAW ROLE USER' }] } }),
      L({ type: 'event_msg', payload: { type: 'user_message', message: 'legacy duplicate' } }),
      L({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'review the plan' }] } } }),
      L({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Reasoning', id: 'r1', summary_text: ['hidden'] } } }),
      L({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', id: 'c1', command: ['bash', '-lc', 'ls -la'], exit_code: 0, aggregated_output: 'RAW LS' } } }),
      L({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'a1', content: [{ type: 'text', text: 'plan looks fine' }] } } }),
    ].join('\n') + '\n');
    const opts = { home, codexSessions: path.join(home, '.codex', 'sessions') };
    const p = readPage({ engine: 'codex', threadId: id, transcriptPath: file }, opts);
    assert.deepEqual(p.items.map((x) => x.kind), ['user', 'tool', 'assistant']);
    const text = JSON.stringify(p.items);
    for (const bad of ['RAW ROLE USER', 'legacy duplicate', 'BASE INSTRUCTIONS', 'hidden', 'RAW LS']) assert.ok(!text.includes(bad), bad);
    assert.equal(p.items[1].ok, true);
    assert.throws(() => readPage({ engine: 'codex', threadId: '019a0000-0000-7000-8000-00000000beef', transcriptPath: file }, opts), /mismatch/);
  } finally {
    rm(home);
  }
});

// ---- 7. CLI in viewer mode -----------------------------------------------------------------------------------------
test('viewer CLI: aw persona / workspace / handoff continue act like outside the office (no cards); bridge workers still propose', () => {
  const viewer = viewerWorkspace();
  const consoleWs = tmpWorkspace();
  try {
    const inOffice = { OFFICE_SESSION_ID: 'chat_abcd1234', OFFICE_AGENT_ID: 'angpao-claude-x' };
    assert.equal(proposesHere(viewer, inOffice), false);
    assert.equal(proposesHere(consoleWs, inOffice), true);
    assert.equal(proposesHere(viewer, { OFFICE_BRIDGE_ROLE: 'phayu' }), true);
    assert.equal(proposesHere(viewer, {}), false);
    assert.equal(continueAction(viewer, inOffice, { fullTurn: () => null }), 'spawn', '`aw handoff continue` runs directly');
    assert.equal(continueAction(consoleWs, inOffice, { fullTurn: () => null }), 'propose');
  } finally {
    rm(viewer);
    rm(consoleWs);
  }
});

// ---- 8. the spawn wrapper from a VS Code session -----------------------------------------------------------------
test('spawn wrapper: parent = the calling Claude session (env), child cwd in another repo gets the office hooks, stdin closed', { skip: POSIX_ONLY }, () => {
  const root = viewerWorkspace();
  const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-r19-otherrepo-')));
  const bin = fakeBin({ claude: "require('fs').writeFileSync(process.env.ARGV_OUT, JSON.stringify({argv:process.argv.slice(2),cwd:process.cwd(),ws:process.env.OFFICE_WORKSPACE,stdin:input,src:process.env.OFFICE_SOURCE||null}));" });
  try {
    const out = path.join(other, 'argv.json');
    const env = { ...hookEnv(root), PATH: `${bin}${path.delimiter}${process.env.PATH}`, CLAUDE_CODE_SESSION_ID: S1, ARGV_OUT: out };
    delete env.OFFICE_WORKSPACE;
    const r = spawnSync(process.execPath, [SPAWN, '--workspace', root, '--role', 'phayu', '--engine', 'claude', '--task', 'synthetic task', '--cwd', other, '--skip-login-check', '--', 'claude', '-p', 'do it'], { env, encoding: 'utf8', timeout: 15000 });
    assert.equal(r.status, 0, r.stderr);
    const got = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(got.cwd, other);
    assert.equal(got.ws, root, 'events still go to this workspace');
    assert.equal(got.stdin, '', 'stdin closed');
    assert.equal(got.src, null);
    const i = got.argv.indexOf('--settings');
    assert.ok(i >= 0, 'office hooks injected for a cwd outside the workflow root');
    const settings = JSON.parse(got.argv[i + 1]);
    assert.ok(settings.hooks.SubagentStart && settings.hooks.PreToolUse[0].matcher === '*');
    assert.ok(settings.hooks.SessionStart[0].hooks[0].command.includes(path.join('hooks', 'claude-hook.mjs')));
    assert.deepEqual(got.argv.slice(-2), ['-p', 'do it']);
    const evs = readJsonl(path.join(root, '.office/events.jsonl'));
    const spawnEv = evs.find((e) => e.kind === 'subagent_spawn');
    assert.equal(spawnEv.role, 'phayu');
    assert.equal(spawnEv.detail.parentAgentId, S1, 'parent = the calling VS Code / CLI session');
    // in the root: no injection (the project's own hooks fire)
    const r2 = spawnSync(process.execPath, [SPAWN, '--workspace', root, '--role', 'phayu', '--engine', 'claude', '--task', 't', '--skip-login-check', '--', 'claude', '-p', 'x'], { env, encoding: 'utf8', timeout: 15000 });
    assert.equal(r2.status, 0, r2.stderr);
    assert.ok(!JSON.parse(fs.readFileSync(out, 'utf8')).argv.includes('--settings'));
    // the reducer puts the child in that session's team
    appendEvent({ engine: 'claude', role: 'angpao', agentId: S1, sessionId: S1, source: 'vscode', kind: 'prompt', summary: 'orchestrate' }, root);
    const all = readJsonl(path.join(root, '.office/events.jsonl'));
    const red = reduce(all, { now: Date.now() });
    const ext = externalSessions(red.agents, { now: Date.now() });
    const child = red.agents.find((a) => a.agentId === spawnEv.agentId);
    assert.equal(child.sessionId, `ext-claude-${S1}`);
    assert.equal(ext[0].source, 'vscode');
  } finally {
    rm(root);
    rm(other);
    rm(bin);
  }
});

test('spawn wrapper: codex exec --json registers its thread with the parent even without --tee; the wrapper owns spawn/done', { skip: POSIX_ONLY }, () => {
  const root = viewerWorkspace();
  const bin = fakeBin({ codex: "console.log(JSON.stringify({type:'thread.started',thread_id:'019a0000-0000-7000-8000-0000000000aa'}));console.log(JSON.stringify({type:'turn.completed'}));" });
  try {
    const env = { ...hookEnv(root), PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    delete env.CLAUDE_CODE_SESSION_ID;
    const r = spawnSync(process.execPath, [SPAWN, '--workspace', root, '--role', 'bonus', '--engine', 'codex', '--task', 'research', '--parent-session', S2, '--skip-login-check', '--', 'codex', 'exec', '--json', 'go'], { env, encoding: 'utf8', timeout: 15000 });
    assert.equal(r.status, 0, r.stderr);
    const owner = JSON.parse(fs.readFileSync(path.join(root, '.office', 'cache', 'codex-thread-owners', '019a0000-0000-7000-8000-0000000000aa.json'), 'utf8'));
    assert.equal(owner.parentAgentId, S2);
    assert.equal(owner.role, 'bonus');
    const rec = readThreads(root).get('codex-019a0000-0000-7000-8000-0000000000aa');
    assert.equal(rec.parentAgentId, S2);
    const kinds = readJsonl(path.join(root, '.office/events.jsonl')).map((e) => e.kind);
    assert.deepEqual(kinds, ['subagent_spawn', 'subagent_done']);
  } finally {
    rm(root);
    rm(bin);
  }
});

// ---- 9. token rotation is saved only after listen --------------------------------------------------------------
test('rotate-token (QA r18 ⚠️): the new token is written only by commit(), after the server listens', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-r19-tok-'));
  try {
    const first = officeToken(dir).token;
    const r = officeToken(dir, { rotate: true, defer: true });
    assert.notEqual(r.token, first);
    assert.equal(officeToken(dir).token, first, 'not written yet (a busy port leaves the running office untouched)');
    assert.equal(r.commit(), true);
    assert.equal(officeToken(dir).token, r.token);
  } finally {
    rm(dir);
  }
});

test('SessionEnd: `claude -p` (reason "other", inherited claude-vscode entrypoint) → idle rule; an interactive exit → leaves now', () => {
  const root = viewerWorkspace();
  try {
    // the source is cached per session in the thread index (here: a terminal session)
    registerThread(root, { engine: 'claude', threadId: S1, source: 'cli' });
    registerThread(root, { engine: 'claude', threadId: S2, source: 'cli' });
    const env = { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' };
    hook({ session_id: S1, hook_event_name: 'UserPromptSubmit', prompt: 'x' }, root, env);
    hook({ session_id: S1, hook_event_name: 'Stop', last_assistant_message: 'done' }, root, env);
    hook({ session_id: S1, hook_event_name: 'SessionEnd', reason: 'other' }, root, env);
    hook({ session_id: S2, hook_event_name: 'UserPromptSubmit', prompt: 'y' }, root, env);
    hook({ session_id: S2, hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' }, root, env);
    const ends = readJsonl(path.join(root, '.office/events.jsonl')).filter((e) => e.detail && e.detail.code === 'session_end' && e.detail.ended);
    assert.deepEqual(ends.map((e) => e.sessionId), [S2]);
    assert.ok(getThread(root, 'claude', S2).ended);
    assert.ok(!getThread(root, 'claude', S1).ended);
  } finally {
    rm(root);
  }
});

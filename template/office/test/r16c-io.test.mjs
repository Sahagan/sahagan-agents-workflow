// r16c (QA r16b): Claude stdin must match the argv's input format at EVERY place that spawns Claude (console standard /
// full, `aw handoff continue`, the office handoff button; the bridge is covered in tests/test_agent_bridge.py), full
// turns use the plain text input (so claude.ai connectors load) with a queue + auto-continue instead of live steering,
// the continuation names the real source engine, and spawn.mjs notices a dead parent without writing. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { main as handoffCli, previousSessionEngine } from '../bin/handoff.mjs';
import { chatCommand, stdinFor, isStreamJsonInput, claudeInputFormat } from '../lib/engines.mjs';
import { createChatManager } from '../lib/chat.mjs';
import { saveUpload } from '../lib/media.mjs';
import { writeHandoffProposal } from '../lib/proposals.mjs';
import { startServer } from '../server.mjs';
import { solidPng } from './png-fixture.mjs';
import { tmpWorkspace, withPath, rm, waitFor, POSIX_ONLY, TEMPLATE_DIR } from './helpers.mjs';

const OK_LOGIN = () => ({ ok: true, message: 'test' });
const tmpState = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-state-')));

// A STRICT fake `claude`: like the real 2.1.333 it fails (exit 1, "Error parsing streaming input line") when a
// stream-json argv gets a non-JSON line; and it refuses an SDK JSON message sent to a text-input argv. Every turn is
// recorded ({ sj, ok, argv, text }) in $FAKE_LOG. A prompt containing SLOW keeps the turn busy until SIGINT.
const strictClaude = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-bin-'));
  const file = path.join(dir, 'claude');
  fs.writeFileSync(file, `#!${process.execPath}
const fs=require('fs');const a=process.argv.slice(2);
if(a[0]==='auth'){console.log(JSON.stringify({loggedIn:true,authMethod:'claude.ai',apiProvider:'firstParty'}));process.exit(0);}
const rec=(o)=>fs.appendFileSync(process.env.FAKE_LOG,JSON.stringify(o)+'\\n');
const out=(o)=>console.log(JSON.stringify(o));
const sj=a.includes('--input-format')&&a[a.indexOf('--input-format')+1]==='stream-json';
const sid=a.includes('--session-id')?a[a.indexOf('--session-id')+1]:a.includes('--resume')?a[a.indexOf('--resume')+1]:'00000000-0000-4000-8000-00000000c0de';
out({type:'system',subtype:'init',session_id:sid});
const answer=(text,done)=>{const go=()=>{out({type:'assistant',message:{content:[{type:'text',text:'ok'}]}});out({type:'result',subtype:'success',is_error:false,result:'ok',session_id:sid});if(done)done();};
  if(text.includes('SLOW')){const t=setTimeout(go,20000);process.on('SIGINT',()=>{clearTimeout(t);rec({sigint:true});out({type:'result',subtype:'error_during_execution',is_error:true,session_id:sid});process.exit(130);});}else go();};
let buf='';
if(sj){process.stdin.on('data',(c)=>{buf+=c;let i;while((i=buf.indexOf('\\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);if(!line.trim())continue;let o;
  try{o=JSON.parse(line);}catch{rec({sj,ok:false,argv:a,text:line});console.error('Error parsing streaming input line: SyntaxError');process.exit(1);}
  if(o.type==='control_request')continue;const ct=o.message&&o.message.content;const text=Array.isArray(ct)?ct.map((x)=>x.text||'').join(''):String(ct);
  rec({sj,ok:o.type==='user',argv:a,text,images:Array.isArray(ct)?ct.filter((x)=>x.type==='image').length:0});
  if(a.includes('--replay-user-messages'))out({type:'user',isReplay:true,message:o.message});answer(text);}});
  process.stdin.on('end',()=>process.exit(0));}
else{process.stdin.on('data',(c)=>(buf+=c));process.stdin.on('end',()=>{let json=false;try{json=JSON.parse(buf.trim()).type==='user';}catch{}
  rec({sj,ok:!json&&buf.trim().length>0,argv:a,text:buf});if(json){console.error('got an SDK message on text input');process.exit(1);}answer(buf,()=>process.exit(0));});}
`);
  fs.chmodSync(file, 0o755);
  return dir;
};
const readLog = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const withEnv = (vars) => {
  const old = {};
  for (const [k, v] of Object.entries(vars)) {
    old[k] = process.env[k];
    process.env[k] = v;
  }
  return () => {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
};

// ---- the rule itself --------------------------------------------------------------------------------------------------
test('input format: standard = stream-json (live steering), full = text (connectors); stdinFor always matches the argv', () => {
  const root = tmpWorkspace();
  try {
    assert.equal(claudeInputFormat({ full: false }), 'stream-json');
    assert.equal(claudeInputFormat({ full: true }), 'text');
    assert.equal(claudeInputFormat({ full: false, input: 'text' }), 'text');
    const img = { file: path.join(root, '.office', 'uploads', 'a.png'), mime: 'image/png', bytes: 10, kind: 'image' };
    const std = chatCommand({ engine: 'claude', role: 'phayu', root, cwd: root, newSessionId: 'u-1' });
    const full = chatCommand({ engine: 'claude', role: 'phayu', root, cwd: root, newSessionId: 'u-2', access: 'full', attachments: [img] });
    const cont = chatCommand({ engine: 'claude', role: 'phayu', root, cwd: root, input: 'text' });
    assert.ok(isStreamJsonInput(std) && std.includes('--replay-user-messages'));
    for (const a of [full, cont]) assert.ok(!a.includes('--input-format') && !a.includes('--replay-user-messages'), 'text input = a plain claude -p');
    // full + image: the image is opened by path → its folder is added, the prompt names it
    assert.equal(full[full.indexOf('--add-dir') + 1], path.dirname(img.file));
    const s = stdinFor(full, 'look', [img]);
    assert.ok(s.includes(img.file) && !s.startsWith('{'));
    assert.doesNotThrow(() => JSON.parse(stdinFor(std, 'hi')));
    assert.equal(stdinFor(['codex', 'exec', '-'], 'hi'), 'hi');
  } finally {
    rm(root);
  }
});

// ---- console: standard + full turns -----------------------------------------------------------------------------------
test('console: standard turn sends JSON to a stream-json argv; full turn sends text to a text argv (strict fake CLI)', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  const stateDir = tmpState();
  const log = path.join(stateDir, 'turns.jsonl');
  const bin = strictClaude();
  const restore = withPath(bin);
  const env = withEnv({ FAKE_LOG: log });
  const mgr = createChatManager({ root, config: { maxConcurrentChats: 2 }, loginCheck: OK_LOGIN, stateDir });
  try {
    const s = await mgr.start({ role: 'phayu', engine: 'claude', message: 'standard hello' });
    await waitFor(() => mgr.get(s.chatId).status !== 'running');
    assert.equal(mgr.get(s.chatId).status, 'done');
    const f = await mgr.start({ role: 'phayu', engine: 'claude', message: 'full hello', access: 'full', confirmFull: true });
    await waitFor(() => mgr.get(f.chatId).status !== 'running');
    assert.equal(mgr.get(f.chatId).status, 'done');
    const [a, b] = readLog(log);
    assert.deepEqual([a.sj, a.ok], [true, true]);
    assert.deepEqual([b.sj, b.ok], [false, true]);
    assert.ok(b.argv.includes('bypassPermissions') && b.text.includes('full hello'));
  } finally {
    mgr.stopAll();
    env();
    restore();
    rm(root);
    rm(stateDir);
    rm(bin);
  }
});

// ---- full: messages sent mid-turn are queued and run as the next turn (--resume); interrupt & send; images ---------------
test('full (claude): a mid-turn message is queued, then auto-continues with --resume; interrupt & send = one SIGINT; images by path', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  const stateDir = tmpState();
  const log = path.join(stateDir, 'turns.jsonl');
  const bin = strictClaude();
  const restore = withPath(bin);
  const env = withEnv({ FAKE_LOG: log });
  const mgr = createChatManager({ root, config: { maxConcurrentChats: 2 }, loginCheck: OK_LOGIN, stateDir });
  try {
    const r = await mgr.start({ role: 'phayu', engine: 'claude', message: 'SLOW full job', access: 'full', confirmFull: true });
    const items = [];
    mgr.subscribe(r.chatId, (i) => items.push(i));
    await waitFor(() => readLog(log).length === 1);
    assert.equal(mgr.list().find((c) => c.chatId === r.chatId).steer, 'queue', 'the UI is told this turn queues');
    const q = await mgr.start({ role: 'phayu', engine: 'claude', chatId: r.chatId, message: 'note while working' });
    assert.equal(q.delivery, 'next_turn', 'no live write into a text-input turn');
    // interrupt & send: one SIGINT, then the queue (both messages) runs as the next turn on the same session
    const i = await mgr.start({ role: 'phayu', engine: 'claude', chatId: r.chatId, message: 'and this, now', interrupt: true });
    assert.equal(i.delivery, 'after_interrupt');
    await waitFor(() => readLog(log).filter((x) => x.argv).length === 2, 15000);
    await waitFor(() => mgr.get(r.chatId).status === 'done');
    const runs = readLog(log);
    assert.equal(runs.filter((x) => x.sigint).length, 1, 'exactly one SIGINT');
    const next = runs.filter((x) => x.argv)[1];
    assert.deepEqual([next.sj, next.ok], [false, true]);
    assert.equal(next.argv[next.argv.indexOf('--resume') + 1], mgr.get(r.chatId).sessionKey, 'continues the same session');
    assert.ok(next.text.includes('note while working') && next.text.includes('and this, now'));
    const states = items.filter((x) => x.event === 'queue' && x.data.id === q.message.id).map((x) => x.data.state);
    assert.deepEqual(states.slice(-2), ['sending', 'delivered']);
    // a full turn with an image: plain text input, the image path in the prompt, its folder added
    const u = saveUpload(root, solidPng(4, 4, [0, 0, 255]));
    await mgr.start({ role: 'phayu', engine: 'claude', chatId: r.chatId, message: 'what colour is it?', attachments: [u.id] });
    await waitFor(() => readLog(log).filter((x) => x.argv).length === 3);
    await waitFor(() => mgr.get(r.chatId).status === 'done');
    const img = readLog(log).filter((x) => x.argv)[2];
    assert.deepEqual([img.sj, img.ok], [false, true]);
    assert.ok(img.text.includes(u.id) && img.argv.includes('--add-dir'));
  } finally {
    mgr.stopAll();
    env();
    restore();
    rm(root);
    rm(stateDir);
    rm(bin);
  }
});

// ---- aw handoff continue --to claude (QA r16b ❌1) + the source engine (⚠️1) -----------------------------------------
test('aw handoff continue --to claude: text argv + text stdin → exit 0; the prompt names the previous session engine', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  const stateDir = tmpState();
  const log = path.join(stateDir, 'turns.jsonl');
  const bin = strictClaude();
  const restore = withPath(bin);
  const env = withEnv({ FAKE_LOG: log });
  const quietSpawn = (cmd, args, o) => spawn(cmd, args, { ...o, stdio: ['pipe', 'ignore', 'ignore'] });
  const orig = [console.log, console.error];
  try {
    // the previous office session ran on claude (chats.json) → claude → claude, not "the previous codex session"
    fs.mkdirSync(path.join(root, '.office'), { recursive: true });
    fs.writeFileSync(path.join(root, '.office', 'chats.json'), JSON.stringify({ chat_prev0001: { chatId: 'chat_prev0001', kind: 'session', engine: 'claude', state: 'ended', updatedAt: new Date().toISOString() } }));
    const outside = { PATH: process.env.PATH, FAKE_LOG: log };
    assert.equal(previousSessionEngine(root, outside), 'claude');
    assert.equal(previousSessionEngine(root, { OFFICE_ENGINE: 'codex' }), 'codex', 'the caller engine first');
    console.log = () => {};
    console.error = () => {};
    const rc = await handoffCli(['continue', '--to', 'claude', '--role', 'phayu', '--workspace', root], outside, { spawnImpl: quietSpawn });
    [console.log, console.error] = orig;
    assert.equal(rc, 0, JSON.stringify(readLog(log)));
    const [run] = readLog(log);
    assert.deepEqual([run.sj, run.ok], [false, true]);
    assert.match(run.text, /## Handoff: continue from claude — you are now running on claude/);
    assert.match(run.text, /has ENDED/);
  } finally {
    [console.log, console.error] = orig;
    env();
    restore();
    rm(root);
    rm(stateDir);
    rm(bin);
  }
});

// ---- the office handoff button + an approved card (⚠️1: by.engine) --------------------------------------------------
test('server: handoff button and approved card spawn Claude with matching stdin; the card names its own engine', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  const stateDir = tmpState();
  const log = path.join(stateDir, 'turns.jsonl');
  const bin = strictClaude();
  const restore = withPath(bin);
  const env = withEnv({ FAKE_LOG: log });
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true, chatOptions: { loginCheck: OK_LOGIN, stateDir } });
  const req = (method, p, body) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: srv.port, method, path: p, headers: { host: `127.0.0.1:${srv.port}`, 'content-type': 'application/json', 'x-office-token': srv.token } }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, body: d ? JSON.parse(d) : null }));
    });
    r.on('error', reject);
    if (body !== undefined) r.write(JSON.stringify(body));
    r.end();
  });
  try {
    const b = await req('POST', '/api/handoff', { to: 'claude', role: 'phayu' });
    assert.equal(b.status, 200, JSON.stringify(b.body));
    await waitFor(() => readLog(log).length === 1);
    const pid = writeHandoffProposal(root, { to: 'claude', role: 'phayu', by: { sessionId: 'chat_nosuch01', role: 'angpao', engine: 'claude' } });
    await waitFor(async () => (await req('GET', '/api/proposals')).body.proposals.some((p) => p.id === pid));
    assert.equal((await req('POST', `/api/proposals/${pid}`, { decision: 'approve' })).status, 200);
    await waitFor(() => readLog(log).length === 2);
    const runs = readLog(log);
    for (const r of runs) assert.deepEqual([r.sj, r.ok], [true, true], 'standard console turn: JSON on a stream-json argv');
    assert.match(runs[1].text, /## Handoff: continue from claude — you are now running on claude/);
  } finally {
    await srv.close();
    env();
    restore();
    rm(root);
    rm(stateDir);
    rm(bin);
  }
});

// ---- spawn.mjs: a dead parent is noticed without a write (⚠️2) -----------------------------------------------------------
test('spawn.mjs: a quiet CLI is stopped when its parent dies (parent poll, no output needed)', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-bin-'));
  const pidFile = path.join(dir, 'cli.pid');
  const cli = path.join(dir, 'quiet.js');
  fs.writeFileSync(cli, `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`);
  const parent = path.join(dir, 'parent.js');
  // the parent starts the wrapper (tee, like a console turn) and stays silent — then it is SIGKILLed
  fs.writeFileSync(parent, `const { spawn } = require('child_process');
spawn(process.execPath, [${JSON.stringify(path.join(TEMPLATE_DIR, 'office', 'bin', 'spawn.mjs'))}, '--tee', '--skip-login-check', '--console-turn', '--workspace', ${JSON.stringify(root)}, '--role', 'phayu', '--engine', 'claude', '--', process.execPath, ${JSON.stringify(cli)}], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, OFFICE_PARENT_POLL_MS: '200' } });
setInterval(() => {}, 1000);`);
  const p = spawn(process.execPath, [parent], { stdio: 'ignore' });
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8'));
    const cliPid = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.ok(alive(cliPid));
    p.kill('SIGKILL');
    await waitFor(() => !alive(cliPid), 8000);
    // v1.8.1 (release-gate flake, ENOTEMPTY under load): the wrapper writes its registry entry on the way out — the
    // last write into the workspace — so wait for it before removing the workspace
    const finished = () => {
      try {
        const reg = JSON.parse(fs.readFileSync(path.join(root, '.office', 'agents.json'), 'utf8'));
        return Object.values(reg).some((a) => a.status && a.status !== 'running');
      } catch {
        return false;
      }
    };
    await waitFor(finished, 8000);
  } finally {
    try {
      p.kill('SIGKILL');
    } catch {
      /* gone */
    }
    rm(root);
    rm(dir);
  }
});

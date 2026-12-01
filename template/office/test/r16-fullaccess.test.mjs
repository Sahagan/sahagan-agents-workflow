// v1.7.0 — Full access mode + messages sent while a chat works. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { chatCommand, permissionsFor, buildContext, LOOPBACK_WEBFETCH_DENY } from '../lib/engines.mjs';
import { createChatManager, ChatError } from '../lib/chat.mjs';
import { createStateStore, stateDirFor, stateDirUnsafe, stateBaseDir, fullTurnOfProcess, mintBridgeGrant, consumeBridgeGrant, reconcileDelivery } from '../lib/fullaccess.mjs';
import { protectedPaths } from '../lib/protect.mjs';
import { fullGrantFor } from '../bin/ask.mjs';
import { startServer } from '../server.mjs';
import { tmpWorkspace, fakeBin, withPath, rm, waitFor, POSIX_ONLY } from './helpers.mjs';

const OK_LOGIN = () => ({ ok: true, message: 'test' });
const tmpState = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-state-')));
const BYPASS = '--dangerously-bypass-approvals-and-sandbox';

// ---- mode resolution + argv per engine / mode / access ------------------------------------------------------------
test('argv: claude standard vs full (root and outside), plan beats full, research WebFetch never reaches loopback', () => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-ws-')));
  const root = path.join(parent, 'agents-workflow');
  const repo = path.join(parent, 'repo');
  fs.mkdirSync(path.join(root, 'persona'), { recursive: true });
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(parent, 'x.code-workspace'), JSON.stringify({ folders: [{ path: './agents-workflow' }, { path: './repo' }] }));
  try {
    const std = chatCommand({ engine: 'claude', role: 'phayu', root, cwd: root, newSessionId: 'u-1' });
    assert.ok(std.includes('--tools') && std.includes('--allowedTools') && std.includes('dontAsk') && !std.includes('bypassPermissions'));
    assert.equal(std[std.indexOf('--input-format') + 1], 'stream-json');
    assert.ok(std.includes('--replay-user-messages'), 'replays are the delivery evidence for mid-turn messages');

    const full = chatCommand({ engine: 'claude', role: 'phayu', root, cwd: root, newSessionId: 'u-2', access: 'full' });
    assert.equal(full[full.indexOf('--permission-mode') + 1], 'bypassPermissions');
    for (const flag of ['--tools', '--allowedTools', '--disallowedTools', '--setting-sources', '--strict-mcp-config']) assert.ok(!full.includes(flag), `full has no ${flag}`);
    assert.ok(!full.includes('--settings'), 'at the root its own settings carry the office hooks');

    const fullOut = chatCommand({ engine: 'claude', role: 'angpao', root, cwd: repo, newSessionId: 'u-3', access: 'full' });
    assert.ok(!fullOut.includes('--setting-sources'), 'user + project + local settings load, like the extension');
    // outside the root the office hooks are ADDED with --settings (this synthetic root has no office/ → "{}")
    assert.ok(fullOut.includes('--settings'), 'office hooks are added outside the root');
    assert.equal(typeof JSON.parse(fullOut[fullOut.indexOf('--settings') + 1]), 'object');

    const planFull = chatCommand({ engine: 'claude', role: 'phayu', root, cwd: root, mode: 'plan', newSessionId: 'u-4', access: 'full' });
    assert.equal(planFull[planFull.indexOf('--permission-mode') + 1], 'plan', 'plan always wins');
    assert.equal(permissionsFor('phayu', 'plan', 'dev', root, 'full').access, 'readonly');
    assert.equal(permissionsFor('phayu', 'work', 'dev', root, 'full').access, 'full');

    const research = permissionsFor('bonus', 'work', 'research', root);
    for (const r of LOOPBACK_WEBFETCH_DENY) assert.ok(research.claudeDisallowed.split(',').includes(r), r);

    assert.ok(buildContext(root, 'phayu', 'work', 'full').includes('# Full access'));
    assert.ok(!buildContext(root, 'phayu', 'work', 'standard').includes('# Full access'));
  } finally {
    rm(parent);
  }
});

test('argv: codex full = bypass after exec / after resume, no profile; every restricted resume re-applies its mode', () => {
  const root = tmpWorkspace();
  try {
    const fNew = chatCommand({ engine: 'codex', role: 'phayu', root, cwd: root, access: 'full' });
    assert.deepEqual(fNew.slice(0, 3), ['codex', 'exec', BYPASS]);
    const fRes = chatCommand({ engine: 'codex', role: 'phayu', root, sessionKey: 'th-1', access: 'full' });
    assert.deepEqual(fRes.slice(0, 4), ['codex', 'exec', 'resume', BYPASS]);
    assert.deepEqual(fRes.slice(-2), ['th-1', '-']);
    for (const a of [fNew, fRes]) {
      assert.ok(!a.join(' ').includes('default_permissions') && !a.includes('-a'), 'the office profile would lose to the bypass anyway — not passed');
      assert.ok(a.some((x) => String(x).startsWith('notify=')) || !fs.existsSync(path.join(root, 'office', 'hooks', 'codex-notify.mjs')));
    }
    // downgrade on the SAME thread: standard → the profile again; plan → -s read-only between exec and resume
    const sRes = chatCommand({ engine: 'codex', role: 'phayu', root, sessionKey: 'th-1', access: 'standard' });
    assert.ok(!sRes.includes(BYPASS) && sRes.includes('default_permissions="office"'));
    const pRes = chatCommand({ engine: 'codex', role: 'phayu', root, sessionKey: 'th-1', mode: 'plan', access: 'full' });
    assert.deepEqual(pRes.slice(0, 7), ['codex', '-a', 'never', 'exec', '--sandbox', 'read-only', 'resume']);
    assert.ok(!pRes.includes(BYPASS), 'plan wins over full');
    const pNew = chatCommand({ engine: 'codex', role: 'taifoon', root, cwd: root });
    assert.equal(pNew[pNew.indexOf('--sandbox') + 1], 'read-only');
  } finally {
    rm(root);
  }
});

// ---- the state store / binding ------------------------------------------------------------------------------------
test('state folder: under the account home (not $HOME), protected for every write turn, unsafe inside a writable root', () => {
  const root = tmpWorkspace();
  const oldHome = process.env.HOME;
  try {
    process.env.HOME = path.join(root, 'forged-home');
    assert.ok(!stateDirFor(root).startsWith(root), '$HOME cannot move the grant folder into the workspace');
  } finally {
    process.env.HOME = oldHome;
  }
  try {
    assert.ok(protectedPaths(root, [root]).includes(stateBaseDir()));
    const s = tmpState();
    assert.equal(stateDirUnsafe(s, [root]), false);
    assert.equal(stateDirUnsafe(path.join(root, 'x'), [root]), true);
    rm(s);
  } finally {
    rm(root);
  }
});

const preChats = (root, chats) => {
  fs.mkdirSync(path.join(root, '.office'), { recursive: true });
  fs.writeFileSync(path.join(root, '.office', 'chats.json'), JSON.stringify(Object.fromEntries(chats.map((c) => [c.chatId, c]))));
};
const baseChat = (root, extra = {}) => ({ chatId: 'chat_aaaa1111', sessionKey: 'th-1', role: 'phayu', engine: 'codex', mode: 'work', cwd: root, title: 't', status: 'done', updatedAt: '2026-12-01T00:00:00Z', kind: 'direct', ...extra });

test('escalation: an agent writing .office files / env cannot make a chat full; a tampered binding drops a full chat to standard', async () => {
  const root = tmpWorkspace();
  const stateDir = tmpState();
  const oldEnv = { ...process.env };
  try {
    // what a workspace-write agent CAN write: .office/chats.json (+ any extra field), .office/*.json, its env
    preChats(root, [baseChat(root, { access: 'full', turnAccess: 'full', fullAccess: true })]);
    fs.writeFileSync(path.join(root, '.office', 'access.json'), JSON.stringify({ chat_aaaa1111: { access: 'full', engine: 'codex', role: 'phayu', cwd: root, sessionKey: 'th-1' } }));
    fs.writeFileSync(path.join(root, '.office', 'turns.json'), JSON.stringify({ [process.pid]: { chatId: 'chat_aaaa1111', start: 'x' } }));
    Object.assign(process.env, { OFFICE_ACCESS: 'full', OFFICE_FULL_ACCESS: '1', OFFICE_ACCESS_MODE: 'full' });
    const mgr = createChatManager({ root, config: { maxConcurrentChats: 2 }, loginCheck: OK_LOGIN, stateDir });
    assert.equal(mgr.accessOf(mgr.get('chat_aaaa1111')), 'standard');
    assert.equal(mgr.list()[0].access, 'standard');
    assert.equal(fullTurnOfProcess(stateDir), null, 'a forged turns.json in .office is never read');
    // the only way: the human's API (confirm required)
    assert.throws(() => mgr.setAccess('chat_aaaa1111', 'full'), (e) => e instanceof ChatError && e.code === 'confirm_required');
    assert.equal(mgr.setAccess('chat_aaaa1111', 'full', { confirm: true }).access, 'full');
    assert.equal(mgr.accessOf(mgr.get('chat_aaaa1111')), 'full');
    assert.ok(!fs.readdirSync(path.join(root, '.office')).some((f) => fs.readFileSync(path.join(root, '.office', f), 'utf8').includes('"setAt"')), 'the record is not in .office');
  } finally {
    process.env = oldEnv;
  }
  try {
    // a later boot after an agent re-pointed the full chat (other cwd / other thread) → standard
    for (const tamper of [{ cwd: path.join(root, 'projects') }, { sessionKey: 'th-evil' }, { role: 'bonus' }]) {
      preChats(root, [baseChat(root, tamper)]);
      const mgr = createChatManager({ root, config: { maxConcurrentChats: 2 }, loginCheck: OK_LOGIN, stateDir });
      assert.equal(mgr.accessOf(mgr.get('chat_aaaa1111')), 'standard', JSON.stringify(tamper));
    }
    preChats(root, [baseChat(root)]);
    const mgr = createChatManager({ root, config: { maxConcurrentChats: 2 }, loginCheck: OK_LOGIN, stateDir });
    assert.equal(mgr.accessOf(mgr.get('chat_aaaa1111')), 'full', 'untouched binding stays full');
    // the state folder inside a writable root → full is refused (fails closed)
    const inRoot = path.join(root, 'state-in-root');
    const mgr2 = createChatManager({ root, config: { maxConcurrentChats: 2 }, loginCheck: OK_LOGIN, stateDir: inRoot });
    assert.throws(() => mgr2.setAccess('chat_aaaa1111', 'full', { confirm: true }), (e) => e.code === 'state_unsafe');
  } finally {
    rm(root);
    rm(stateDir);
  }
});

test('escalation: a standard turn never gets bypass argv, whatever the agent wrote; a full turn does (fake CLI)', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  const stateDir = tmpState();
  const log = path.join(stateDir, 'argv.jsonl');
  const bin = fakeBin({
    codex: `require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2))+'\\n');
      console.log(JSON.stringify({type:'thread.started',thread_id:'0000aaaa-0000-0000-0000-000000000001'}));console.log(JSON.stringify({type:'turn.started'}));console.log(JSON.stringify({type:'turn.completed'}));`,
  });
  const restore = withPath(bin);
  const oldEnv = { ...process.env };
  const mgr = createChatManager({ root, config: { maxConcurrentChats: 2 }, loginCheck: OK_LOGIN, stateDir });
  try {
    process.env.OFFICE_ACCESS = 'full';
    const r = await mgr.start({ role: 'phayu', engine: 'codex', message: 'hi', access: 'standard' });
    await waitFor(() => mgr.get(r.chatId).status === 'done');
    // agent tampering after the turn: chats.json + env
    const cj = JSON.parse(fs.readFileSync(path.join(root, '.office', 'chats.json'), 'utf8'));
    cj[r.chatId].access = 'full';
    fs.writeFileSync(path.join(root, '.office', 'chats.json'), JSON.stringify(cj));
    await mgr.start({ role: 'phayu', engine: 'codex', message: 'again', chatId: r.chatId });
    await waitFor(() => mgr.get(r.chatId).status === 'done' && fs.readFileSync(log, 'utf8').trim().split('\n').length === 2);
    // a new chat asking for full without the confirmation is refused
    await assert.rejects(() => mgr.start({ role: 'phayu', engine: 'codex', message: 'x', access: 'full' }), (e) => e.code === 'confirm_required');
    const f = await mgr.start({ role: 'phayu', engine: 'codex', message: 'full please', access: 'full', confirmFull: true });
    assert.equal(f.access, 'full');
    await waitFor(() => mgr.get(f.chatId).status === 'done');
    const runs = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(!runs[0].includes(BYPASS) && !runs[1].includes(BYPASS), 'standard turns');
    assert.ok(runs[2].includes(BYPASS), 'the human-chosen full turn');
    // the thread reported by the CLI is now bound to the full record → the next turn is full too
    assert.equal(mgr.accessOf(mgr.get(f.chatId)), 'full');
  } finally {
    process.env = oldEnv;
    mgr.stopAll();
    restore();
    rm(root);
    rm(stateDir);
    rm(bin);
  }
});

// ---- Claude: a message written into the running process (stdin injection) ----------------------------------------
test('steer (claude): a message sent mid-turn is written to the open stdin, replayed (delivered), and stdin closes after the result', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  const stateDir = tmpState();
  const seen = path.join(stateDir, 'seen.jsonl');
  // first line: starts a "tool" and waits; second line: answers both in ONE result (like 2.1.333 at a tool boundary)
  const bin = fakeBin({
    claude: `const fs=require('fs');fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({pid:process.pid,input})+'\\n');
      globalThis.n=(globalThis.n||0)+1;
      if(globalThis.n===1){console.log(JSON.stringify({type:'system',subtype:'init',session_id:'s-1'}));console.log(JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',name:'Read',input:{file_path:'a.md'}}]}}));}
      else{console.log(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'both done'}]}}));console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:'ok',session_id:'s-1'}));}
      process.stdin.on('end',()=>fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({end:true})+'\\n'));`,
  });
  const restore = withPath(bin);
  const mgr = createChatManager({ root, config: { maxConcurrentChats: 2 }, loginCheck: OK_LOGIN, stateDir });
  try {
    const r = await mgr.start({ role: 'phayu', engine: 'claude', message: 'first task' });
    const items = [];
    mgr.subscribe(r.chatId, (i) => items.push(i));
    await waitFor(() => items.some((i) => i.event === 'tool'));
    const q = await mgr.start({ role: 'phayu', engine: 'claude', chatId: r.chatId, message: 'also do this' });
    assert.equal(q.queued, true);
    assert.equal(q.delivery, 'live');
    await waitFor(() => mgr.get(r.chatId).status === 'done');
    const lines = fs.readFileSync(seen, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const inputs = lines.filter((l) => l.input);
    assert.equal(inputs.length, 2);
    assert.equal(inputs[0].pid, inputs[1].pid, 'the same process got both messages');
    assert.equal(inputs[1].input, 'also do this');
    assert.ok(lines.some((l) => l.end), 'stdin was closed after the result');
    const states = items.filter((i) => i.event === 'queue').map((i) => i.data.state);
    assert.deepEqual(states, ['queued', 'sending', 'delivered']);
    assert.deepEqual(mgr.queue(r.chatId), [], 'nothing left open');
    const done = items.find((i) => i.event === 'done');
    assert.equal(done.data.ok, true);
  } finally {
    mgr.stopAll();
    restore();
    rm(root);
    rm(stateDir);
    rm(bin);
  }
});

test('steer (claude): interrupt & send = control_request interrupt + the line, the new message is answered in the same process', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  const stateDir = tmpState();
  const bin = fakeBin({
    claude: `globalThis.n=(globalThis.n||0)+1;
      globalThis.onInterrupt=()=>console.log(JSON.stringify({type:'result',subtype:'error_during_execution',is_error:true,result:'',session_id:'s-2'}));
      if(globalThis.n===1){console.log(JSON.stringify({type:'system',subtype:'init',session_id:'s-2'}));console.log(JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',name:'Read',input:{file_path:'a.md'}}]}}));}
      else console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:'PINEAPPLE '+input,session_id:'s-2'}));`,
  });
  const restore = withPath(bin);
  const mgr = createChatManager({ root, config: { maxConcurrentChats: 2 }, loginCheck: OK_LOGIN, stateDir });
  try {
    const r = await mgr.start({ role: 'phayu', engine: 'claude', message: 'long task' });
    const items = [];
    mgr.subscribe(r.chatId, (i) => items.push(i));
    await waitFor(() => items.some((i) => i.event === 'tool'));
    const q = await mgr.interrupt(r.chatId, { message: 'stop and do this' });
    assert.equal(q.delivery, 'live');
    await waitFor(() => mgr.get(r.chatId).status !== 'running' && items.some((i) => i.event === 'done'));
    const done = items.find((i) => i.event === 'done');
    assert.equal(done.data.ok, true, 'the final result answers the new message');
    assert.match(done.data.summary, /PINEAPPLE stop and do this/);
    assert.equal(items.filter((i) => i.event === 'queue').at(-1).data.state, 'delivered');
  } finally {
    mgr.stopAll();
    restore();
    rm(root);
    rm(stateDir);
    rm(bin);
  }
});

// ---- Codex: queue → next turn, cancel, interrupt (one SIGINT) ------------------------------------------------------
test('queue (codex): queued while running, cancel before delivery, interrupt = ONE SIGINT → the queue runs as the next turn', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  const stateDir = tmpState();
  const marks = path.join(stateDir, 'marks.jsonl');
  const bin = fakeBin({
    codex: `const fs=require('fs');const mark=(o)=>fs.appendFileSync(${JSON.stringify(marks)}, JSON.stringify(o)+'\\n');
      mark({argv:process.argv.slice(2), input});
      let sigint=0;process.on('SIGINT',()=>{sigint+=1;mark({sigint});console.log(JSON.stringify({type:'turn.failed',error:{message:'interrupted'}}));setTimeout(()=>process.exit(1),50);});
      process.on('SIGTERM',()=>{mark({sigterm:true});process.exit(143);});
      console.log(JSON.stringify({type:'thread.started',thread_id:'0000bbbb-0000-0000-0000-000000000002'}));console.log(JSON.stringify({type:'turn.started'}));
      if(input.includes('SLOW')) setTimeout(()=>{console.log(JSON.stringify({type:'turn.completed'}));},20000);
      else console.log(JSON.stringify({type:'turn.completed'}));`,
  });
  const restore = withPath(bin);
  const mgr = createChatManager({ root, config: { maxConcurrentChats: 2 }, loginCheck: OK_LOGIN, stateDir });
  try {
    const r = await mgr.start({ role: 'phayu', engine: 'codex', message: 'SLOW job' });
    const items = [];
    mgr.subscribe(r.chatId, (i) => items.push(i));
    await waitFor(() => fs.existsSync(marks));
    const a = await mgr.start({ role: 'phayu', engine: 'codex', chatId: r.chatId, message: 'message one' });
    const b = await mgr.start({ role: 'phayu', engine: 'codex', chatId: r.chatId, message: 'message two' });
    assert.equal(a.delivery, 'next_turn');
    assert.equal(mgr.queue(r.chatId).length, 2);
    // persisted in the server-private folder (a restart keeps them), not in .office
    assert.ok(fs.readFileSync(path.join(stateDir, 'queue.json'), 'utf8').includes('message one'));
    assert.ok(!fs.readFileSync(path.join(root, '.office', 'chats.json'), 'utf8').includes('message one'));
    assert.equal(mgr.cancelQueued(r.chatId, b.message.id).state, 'cancelled');
    assert.throws(() => mgr.cancelQueued(r.chatId, b.message.id), (e) => e.code === 'not_cancellable');
    const int = await mgr.interrupt(r.chatId);
    assert.equal(int.interrupted, true);
    await waitFor(() => fs.readFileSync(marks, 'utf8').trim().split('\n').filter((l) => l.includes('"argv"')).length === 2, 15000);
    await waitFor(() => mgr.get(r.chatId).status === 'done');
    const m = fs.readFileSync(marks, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(m.filter((x) => x.sigint).length, 1, 'exactly one SIGINT reached codex');
    assert.ok(!m.some((x) => x.sigterm), 'no SIGTERM on interrupt');
    const second = m.filter((x) => x.argv)[1];
    assert.deepEqual(second.argv.slice(0, 5), ['-a', 'never', 'exec', 'resume', '--json'], 'the next turn resumes the thread');
    assert.ok(second.input.includes('message one') && !second.input.includes('message two'), 'cancelled one never sent');
    const firstDone = items.find((i) => i.event === 'done');
    assert.equal(firstDone.data.interrupted, true);
    assert.equal(firstDone.data.status, 'stopped');
    assert.ok(!items.some((i) => i.event === 'error' && !/interrupted/.test(i.data.message)), 'an interrupt is not shown as a failure');
    const qa = items.filter((i) => i.event === 'queue' && i.data.id === a.message.id).map((i) => i.data.state);
    assert.deepEqual(qa, ['queued', 'sending', 'delivered']);
  } finally {
    mgr.stopAll();
    restore();
    rm(root);
    rm(stateDir);
    rm(bin);
  }
});

// ---- restart: exactly once ------------------------------------------------------------------------------------------
test('restart: "sending" entries are reconciled against the engine transcript (delivered / uncertain), never resent blindly', () => {
  const root = tmpWorkspace();
  const stateDir = tmpState();
  const claudeDir = tmpState();
  try {
    preChats(root, [baseChat(root, { engine: 'claude', sessionKey: '11111111-2222-3333-4444-555555555555' })]);
    const store = createStateStore(stateDir);
    const seen = store.enqueue('chat_aaaa1111', { text: 'already "taken" by the CLI' });
    const lost = store.enqueue('chat_aaaa1111', { text: 'never reached it' });
    const waiting = store.enqueue('chat_aaaa1111', { text: 'still waiting' });
    // r16 QA ⚠️5: "ok" was typed earlier in this chat — that old line is NOT proof that the new "ok" arrived
    const short = store.enqueue('chat_aaaa1111', { text: 'ok' });
    store.transition('chat_aaaa1111', seen.id, 'sending');
    store.transition('chat_aaaa1111', lost.id, 'sending');
    store.transition('chat_aaaa1111', short.id, 'sending');
    fs.mkdirSync(path.join(claudeDir, 'projects', 'p'), { recursive: true });
    const old = new Date(Date.now() - 3600e3).toISOString();
    const lines = [
      { type: 'user', timestamp: old, message: { content: [{ type: 'text', text: 'ok' }] } },
      { type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text: 'never reached it' }] } }, // not a user line
      { type: 'user', timestamp: new Date().toISOString(), message: { content: [{ type: 'text', text: 'already "taken" by the CLI' }] } },
    ];
    fs.writeFileSync(path.join(claudeDir, 'projects', 'p', '11111111-2222-3333-4444-555555555555.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const mgr = createChatManager({ root, config: { maxConcurrentChats: 2 }, loginCheck: OK_LOGIN, stateDir, transcripts: { env: { CLAUDE_CONFIG_DIR: claudeDir } } });
    const q = mgr.queue('chat_aaaa1111');
    assert.equal(q.find((e) => e.id === lost.id).state, 'uncertain', 'an assistant line quoting it is not delivery');
    assert.equal(q.find((e) => e.id === short.id).state, 'uncertain', 'an older identical user line is not delivery');
    assert.equal(q.find((e) => e.id === waiting.id).state, 'queued', 'queued ones wait for the human (Send now)');
    assert.ok(!q.some((e) => e.id === seen.id), 'delivered → no longer open');
    assert.equal(createStateStore(stateDir).queue('chat_aaaa1111').find((e) => e.id === seen.id).text, '', 'the body is dropped once delivered');
    assert.equal(reconcileDelivery('claude', 'not-a-uuid', 'x'), 'uncertain');
  } finally {
    rm(root);
    rm(stateDir);
    rm(claudeDir);
  }
});

// ---- `aw ask` from a full turn: one-shot grant from process ancestry -----------------------------------------------
test('bridge grant: only a process descending from a recorded full turn gets one; one-shot, bound to the packet bytes', () => {
  const root = tmpWorkspace();
  const stateDir = tmpState();
  try {
    const packet = path.join(root, 'context', 'p.json');
    fs.writeFileSync(packet, JSON.stringify({ taskId: 'T-1' }));
    // fake process tree: 300 (ask.mjs) → 200 (shell) → 100 (spawn wrapper of a full turn) → 1
    const tree = { 300: { ppid: 200, start: 'c' }, 200: { ppid: 100, start: 'b' }, 100: { ppid: 1, start: 'a' } };
    const info = (pid) => tree[pid] || null;
    const store = createStateStore(stateDir, { info });
    assert.equal(fullGrantFor(root, packet, { stateDir, pid: 300, info }), null, 'no full turn recorded → standard');
    store.addTurn(100, 'chat_full');
    assert.equal(fullGrantFor(root, packet, { stateDir, pid: 999, info }), null, 'not a descendant → standard');
    tree[100].start = 'reused';
    assert.equal(fullGrantFor(root, packet, { stateDir, pid: 300, info }), null, 'pid reuse (other start time) → standard');
    tree[100].start = 'a';
    const nonce = fullGrantFor(root, packet, { stateDir, pid: 300, info });
    assert.match(nonce, /^[0-9a-f]{48}$/);
    fs.writeFileSync(packet, JSON.stringify({ taskId: 'T-1', task: 'swapped' }));
    assert.equal(consumeBridgeGrant(stateDir, nonce, packet), false, 'another packet content → refused (and spent)');
    fs.writeFileSync(packet, JSON.stringify({ taskId: 'T-1' }));
    const n2 = mintBridgeGrant(stateDir, packet, 'chat_full');
    assert.equal(consumeBridgeGrant(stateDir, n2, packet), true);
    assert.equal(consumeBridgeGrant(stateDir, n2, packet), false, 'one-shot');
    const n3 = mintBridgeGrant(stateDir, packet, 'chat_full', Date.now() - 11 * 60 * 1000);
    assert.equal(consumeBridgeGrant(stateDir, n3, packet), false, 'expired');
    store.removeTurn(100);
    assert.equal(fullTurnOfProcess(stateDir, { pid: 300, info }), null);
  } finally {
    rm(root);
    rm(stateDir);
  }
});

// ---- the human API ---------------------------------------------------------------------------------------------------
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
        resolve({ status: res.statusCode, body: j });
      });
    });
    r.on('error', reject);
    if (body !== undefined) r.write(JSON.stringify(body));
    r.end();
  });

test('server: the access switch is the token + Origin + Host checked API only; it never lands in .office', async () => {
  const root = tmpWorkspace();
  const stateDir = tmpState();
  preChats(root, [baseChat(root)]);
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true, chatOptions: { loginCheck: OK_LOGIN, stateDir } });
  const { port, token } = srv;
  const url = '/api/chat/chat_aaaa1111/access';
  try {
    assert.equal((await req(port, 'POST', url, { body: { access: 'full', confirm: true } })).status, 403, 'no token');
    assert.equal((await req(port, 'POST', url, { headers: { 'x-office-token': token, origin: 'http://evil.test' }, body: { access: 'full', confirm: true } })).status, 403, 'foreign origin');
    assert.equal((await req(port, 'POST', url, { headers: { 'x-office-token': token, host: 'evil.test' }, body: { access: 'full', confirm: true } })).status, 403, 'DNS rebinding host');
    assert.equal((await req(port, 'POST', url, { headers: { 'x-office-token': token }, body: { access: 'full' } })).body.code, 'confirm_required');
    const ok = await req(port, 'POST', url, { headers: { 'x-office-token': token, origin: `http://127.0.0.1:${port}` }, body: { access: 'full', confirm: true } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.access, 'full');
    const list = await req(port, 'GET', '/api/chats', { headers: { 'x-office-token': token } });
    assert.equal(list.body.chats[0].access, 'full');
    assert.ok(!fs.readFileSync(path.join(root, '.office', 'chats.json'), 'utf8').includes('"access"'));
    const st = await req(port, 'GET', '/api/state');
    assert.deepEqual(st.body.fullAccess, { agents: [] });
    assert.equal((await req(port, 'POST', url, { headers: { 'x-office-token': token }, body: { access: 'standard' } })).body.access, 'standard');
    assert.equal((await req(port, 'POST', '/api/chat/chat_aaaa1111/queue/msg_0000000000000000/cancel', { headers: { 'x-office-token': token } })).status, 404);
  } finally {
    await srv.close();
    rm(root);
    rm(stateDir);
  }
});

test('escalation: a chat whose binding was tampered stays standard even after its CLI reports that (tampered) session', { skip: POSIX_ONLY }, async () => {
  const root = tmpWorkspace();
  const stateDir = tmpState();
  const log = path.join(stateDir, 'argv.jsonl');
  const bin = fakeBin({
    codex: `require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2))+'\\n');
      const i=process.argv.indexOf('resume');const t=i>0?process.argv[process.argv.length-2]:'0000cccc-0000-0000-0000-000000000003';
      console.log(JSON.stringify({type:'thread.started',thread_id:t}));console.log(JSON.stringify({type:'turn.started'}));console.log(JSON.stringify({type:'turn.completed'}));`,
  });
  const restore = withPath(bin);
  try {
    preChats(root, [baseChat(root, { sessionKey: '0000cccc-0000-0000-0000-00000000000a' })]);
    createStateStore(stateDir).setAccess('chat_aaaa1111', 'full', { engine: 'codex', role: 'phayu', cwd: root, sessionKey: '0000cccc-0000-0000-0000-00000000000a' });
    // an agent re-points the chat to another thread → standard
    preChats(root, [baseChat(root, { sessionKey: '0000cccc-0000-0000-0000-0000000000ee' })]);
    const mgr = createChatManager({ root, config: { maxConcurrentChats: 2 }, loginCheck: OK_LOGIN, stateDir });
    for (const m of ['one', 'two']) {
      await mgr.start({ role: 'phayu', engine: 'codex', chatId: 'chat_aaaa1111', message: m });
      await waitFor(() => mgr.get('chat_aaaa1111').status === 'done');
    }
    const runs = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(runs.every((r) => !r.includes(BYPASS)), 'never full again');
    assert.equal(mgr.accessOf(mgr.get('chat_aaaa1111')), 'standard');
    mgr.stopAll();
  } finally {
    restore();
    rm(root);
    rm(stateDir);
    rm(bin);
  }
});

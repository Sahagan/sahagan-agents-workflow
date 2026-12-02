// v1.7.0 — Codex image generation → the office media store → the chat (and the parent chat of a bridge ask).
// Synthetic images only (png-fixture.mjs); thread ids are made-up UUIDs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { parseCodexImageLine, threadIdFromStderr, isThreadImagePath, collectGenerated, officeGeneratedDir, generatedRoot } from '../lib/codex-images.mjs';
import { createChatManager } from '../lib/chat.mjs';
import { bridgeView, generatedMedia } from '../lib/bridge.mjs';
import { imagesOf } from '../bin/ask.mjs';
import { buildContext, IMAGES_NOTE, IMAGE_DELEGATION_NOTE } from '../lib/engines.mjs';
import { cleanUploads } from '../lib/media.mjs';
import { startServer } from '../server.mjs';
import { solidPng } from './png-fixture.mjs';
import { fakeBin, withPath, rm, waitFor, POSIX_ONLY } from './helpers.mjs';

const OK_LOGIN = () => ({ ok: true, message: 'test' });
const PNG = solidPng(8, 6, [255, 128, 0]);
const PNG2 = solidPng(4, 4, [0, 200, 50]);
const THREAD = '01a234fa-0000-7000-8000-00000000abcd';
const OTHER = '01a234fa-0000-7000-8000-00000000ffff';
const mode = (f) => fs.statSync(f).mode & 0o777;
const GEN_RE = /^agents-workflow\/\.office\/generated\/[a-z]{20}\.png$/;

// Trimmed from a real codex-cli 0.172.0 run (ids replaced): `exec --json` stdout + one rollout line + the plain stderr header.
const EXEC_JSON_FIXTURE = [
  { type: 'thread.started', thread_id: THREAD },
  { type: 'turn.started' },
  { type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: 'I will make a tiny pixel-art cat.' } },
  { type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command: "/bin/zsh -lc 'cat SKILL.md'", aggregated_output: '…', exit_code: 0, status: 'completed' } },
  { type: 'item.completed', item: { id: 'item_3', type: 'agent_message', text: 'Generated one pixel-art cat.' } },
  { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } },
].map((o) => JSON.stringify(o));
const ROLLOUT_FIXTURE = JSON.stringify({
  timestamp: '2026-12-01T07:07:38.957Z', ordinal: 42, type: 'event_msg',
  payload: { type: 'item_completed', thread_id: THREAD, turn_id: 'turn-x', item: { type: 'Extension', kind: 'image_gen.generation', id: 'exec-1', status: 'completed', revisedPrompt: 'cat', result: 'iVBORw0KGgo…', transparentBackground: true, failure: null, savedPath: `/h/.codex/generated_images/${THREAD}/exec-1.png`, generationId: 'g-1' } },
});
const STDERR_FIXTURE = `OpenAI Codex v0.172.0\n--------\nworkdir: /w\nmodel: m\nprovider: openai\napproval: never\nsandbox: read-only\nsession id: ${THREAD}\n--------\nuser\nsession id: ${OTHER}\n`;

const workspace = () => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-gen-')));
  const root = path.join(parent, 'agents-workflow');
  for (const d of ['persona', 'context']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.mkdirSync(path.join(parent, 'app'), { recursive: true });
  fs.writeFileSync(path.join(parent, 'demo.code-workspace'), JSON.stringify({ folders: [{ path: './agents-workflow' }, { path: './app' }] }));
  const codexHome = path.join(parent, 'codex-home');
  return { parent, root, codexHome };
};
const putGenerated = (codexHome, thread, name, buf) => {
  const dir = path.join(generatedRoot(codexHome), thread);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), buf);
  return path.join(dir, name);
};

test('event shapes (codex-cli 0.172.0 fixture): thread id from exec --json / stderr header, savedPath from the rollout', () => {
  const parsed = EXEC_JSON_FIXTURE.map(parseCodexImageLine).filter(Boolean);
  assert.deepEqual(parsed, [{ threadId: THREAD }], 'exec --json has no image item — only the thread id');
  assert.deepEqual(parseCodexImageLine(ROLLOUT_FIXTURE), { threadId: THREAD, savedPath: `/h/.codex/generated_images/${THREAD}/exec-1.png` });
  // a failed / unrelated Extension item, a bad thread id, junk → null
  const failed = JSON.parse(ROLLOUT_FIXTURE);
  failed.payload.item.status = 'failed';
  assert.equal(parseCodexImageLine(JSON.stringify(failed)), null);
  assert.equal(parseCodexImageLine(JSON.stringify({ type: 'thread.started', thread_id: '../../etc' })), null);
  assert.equal(parseCodexImageLine('not json'), null);
  // stderr: the FIRST "session id:" of the header wins (a later forged line is ignored)
  assert.equal(threadIdFromStderr(STDERR_FIXTURE), THREAD);
  assert.equal(threadIdFromStderr('no header here'), null);
  assert.equal(threadIdFromStderr(`${'x'.repeat(5000)}\nsession id: ${THREAD}`), null, 'only the first 4 KB');
  // a savedPath is accepted only directly inside that thread's folder
  const home = '/h/.codex';
  assert.equal(isThreadImagePath(home, THREAD, `/h/.codex/generated_images/${THREAD}/exec-1.png`), true);
  assert.equal(isThreadImagePath(home, THREAD, `/h/.codex/generated_images/${OTHER}/exec-1.png`), false);
  assert.equal(isThreadImagePath(home, THREAD, `/h/.codex/generated_images/${THREAD}/../${OTHER}/a.png`), false);
  assert.equal(isThreadImagePath(home, THREAD, `/h/.codex/generated_images/${THREAD}/sub/a.png`), false);
  assert.equal(isThreadImagePath(home, THREAD, `/h/.codex/generated_images/${THREAD}/a.svg`), false);
});

test('copy: 0600 in a 0700 .office/generated, letters-only content name, magic + size + age checks, idempotent', { skip: process.platform === 'win32' && 'POSIX modes' }, () => {
  const { parent, root, codexHome } = workspace();
  try {
    putGenerated(codexHome, THREAD, 'exec-1.png', PNG);
    putGenerated(codexHome, THREAD, 'exec-2.png', Buffer.from('<html><script>x</script></html> not a png at all')); // bad magic
    putGenerated(codexHome, THREAD, 'big.png', Buffer.concat([PNG, Buffer.alloc(4096)])); // over the cap below
    const old = putGenerated(codexHome, THREAD, 'old.png', PNG2);
    const past = (Date.now() - 3600 * 1000) / 1000;
    fs.utimesSync(old, past, past);
    putGenerated(codexHome, OTHER, 'exec-9.png', PNG2); // another thread: never read
    const got = collectGenerated(root, THREAD, { codexHome, sinceMs: Date.now() - 60000, maxBytes: PNG.length + 100 });
    assert.equal(got.length, 1);
    const [m] = got;
    assert.match(m.rel, GEN_RE);
    assert.equal(path.dirname(m.abs), officeGeneratedDir(root));
    assert.deepEqual(fs.readFileSync(m.abs), PNG);
    assert.equal(mode(m.abs), 0o600);
    assert.equal(mode(officeGeneratedDir(root)), 0o700);
    assert.ok(!m.rel.includes(THREAD) && !m.rel.includes('exec'), 'no thread id / Codex file name in the stored path');
    // again → same file, nothing new
    const again = collectGenerated(root, THREAD, { codexHome, sinceMs: Date.now() - 60000, maxBytes: PNG.length + 100 });
    assert.deepEqual(again.map((x) => x.abs), [m.abs]);
    assert.equal(fs.readdirSync(officeGeneratedDir(root)).length, 1);
    // unknown thread / bad id → nothing
    assert.deepEqual(collectGenerated(root, '01a234fa-0000-7000-8000-000000000000', { codexHome }), []);
    assert.deepEqual(collectGenerated(root, '../generated_images', { codexHome }), []);
    // retention sweeps the copies like uploads
    assert.ok(cleanUploads(root, { olderThanMs: 0 }) >= 1);
    assert.equal(fs.existsSync(m.abs), false);
  } finally {
    rm(parent);
  }
});

test('no path escape: symlinked files / thread folder / generated_images are refused', { skip: process.platform === 'win32' && 'symlinks' }, () => {
  const { parent, root, codexHome } = workspace();
  try {
    const secret = path.join(parent, 'outside.png');
    fs.writeFileSync(secret, PNG2);
    const dir = path.dirname(putGenerated(codexHome, THREAD, 'ok.png', PNG));
    fs.symlinkSync(secret, path.join(dir, 'link.png'));
    const got = collectGenerated(root, THREAD, { codexHome });
    assert.equal(got.length, 1);
    assert.deepEqual(fs.readFileSync(got[0].abs), PNG, 'the symlinked file is never copied');
    // the thread folder itself is a symlink to somewhere else
    const elsewhere = path.join(parent, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, 'x.png'), PNG2);
    fs.symlinkSync(elsewhere, path.join(generatedRoot(codexHome), OTHER));
    assert.deepEqual(collectGenerated(root, OTHER, { codexHome }), []);
    // the copy target cannot be redirected: a symlink planted under the content name is replaced, not followed
    rm(officeGeneratedDir(root));
    const victim = path.join(parent, 'app', 'victim.txt');
    fs.writeFileSync(victim, 'keep');
    fs.mkdirSync(officeGeneratedDir(root), { recursive: true });
    const name = path.basename(got[0].abs);
    fs.symlinkSync(victim, path.join(officeGeneratedDir(root), name));
    const again = collectGenerated(root, THREAD, { codexHome });
    assert.equal(fs.readFileSync(victim, 'utf8'), 'keep');
    assert.ok(fs.lstatSync(again[0].abs).isFile());
  } finally {
    rm(parent);
  }
});

test('codex console chat: a generated image of THIS thread → media event (standard and full), no names in events', { skip: POSIX_ONLY }, async () => {
  const { parent, root, codexHome } = workspace();
  // the fake codex "generates" like 0.172.0: the file lands in $CODEX_HOME/generated_images/<thread>/ and stdout says nothing
  const bin = fakeBin({
    codex: `const fs=require('fs'),path=require('path');const t=${JSON.stringify(THREAD)};
      const d=path.join(${JSON.stringify(generatedRoot(codexHome))},t);fs.mkdirSync(d,{recursive:true});
      console.log(JSON.stringify({type:'thread.started',thread_id:t}));console.log(JSON.stringify({type:'turn.started'}));
      fs.writeFileSync(path.join(d,'exec-'+Date.now()+'.png'),Buffer.from(${JSON.stringify(PNG.toString('base64'))},'base64'));
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Here is your cat.'}}));console.log(JSON.stringify({type:'turn.completed'}));`,
  });
  // an older image in another thread must not show
  putGenerated(codexHome, OTHER, 'exec-old.png', PNG2);
  const restore = withPath(bin);
  const mgr = createChatManager({ root, config: { maxConcurrentChats: 3 }, loginCheck: OK_LOGIN, sign: (k, r) => `/signed/${k}/${r}`, codexHome, stateDir: path.join(parent, 'state') });
  try {
    for (const access of [null, 'full']) {
      const r = await mgr.start({ role: 'phayu', engine: 'codex', message: 'draw a small pixel cat', ...(access ? { access, confirmFull: true } : {}) });
      const items = [];
      mgr.subscribe(r.chatId, (i) => items.push(i));
      await waitFor(() => items.find((i) => i.event === 'done'));
      const media = items.filter((i) => i.event === 'media').map((i) => i.data);
      assert.equal(media.length, 1, `one image (${access || 'standard'})`);
      assert.equal(media[0].kind, 'produced');
      assert.match(media[0].path, GEN_RE);
      assert.equal(media[0].url, `/signed/file/${media[0].path}`);
    }
    const evText = fs.readFileSync(path.join(root, '.office', 'events.jsonl'), 'utf8');
    const mev = evText.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.kind === 'media');
    assert.ok(mev.length >= 1 && mev.every((e) => e.detail.via === 'codex-imagegen' && e.detail.ext === 'png'));
    const mtext = JSON.stringify(mev);
    assert.ok(!mtext.includes(THREAD) && !mtext.includes('exec-') && !mtext.includes('.office/generated') && !evText.includes('exec-'), 'no thread id / file names in media events');
  } finally {
    mgr.stopAll();
    restore();
    rm(parent);
    rm(bin);
  }
});

// ---- bridge → parent chat ---------------------------------------------------------------------------------
const writeBridgeRun = (root, { runId, agentId = null, sessionId = null, stderr = STDERR_FIXTURE, at = Math.floor(Date.now() / 1000) }) => {
  const packets = path.join(root, 'context', 'agent-bridge-packets');
  const runs = path.join(root, 'context', 'agent-bridge-runs');
  fs.mkdirSync(packets, { recursive: true });
  fs.mkdirSync(runs, { recursive: true });
  const packet = path.join(packets, `${runId}.json`);
  fs.writeFileSync(packet, JSON.stringify({ taskId: `T-${runId}`, role: 'uxui-designer', goal: 'draw a cat', requestedBy: { role: 'angpao', engine: 'claude', agentId, sessionId } }));
  const out = path.join(runs, `${runId}.stdout.txt`);
  const err = path.join(runs, `${runId}.stderr.txt`);
  fs.writeFileSync(out, 'Generated one pixel-art cat.');
  fs.writeFileSync(err, stderr);
  const ledger = path.join(root, 'context', 'agent-bridge-ledger.jsonl');
  fs.appendFileSync(ledger, `${JSON.stringify({ event: 'started', taskId: `T-${runId}`, runId, provider: 'codex', profile: 'economy', packet, at: at - 5 })}\n${JSON.stringify({ event: 'finished', taskId: `T-${runId}`, runId, provider: 'codex', processStatus: 'process_succeeded', status: 'process_succeeded', returncode: 0, at, artifacts: { stdout: out, stderr: err } })}\n`);
};

test('bridge view: a Codex worker\'s generated image (thread from its own stderr artifact) → request.media; aw ask prints it', () => {
  const { parent, root, codexHome } = workspace();
  try {
    putGenerated(codexHome, THREAD, 'exec-1.png', PNG);
    putGenerated(codexHome, OTHER, 'exec-2.png', PNG2); // the forged later "session id:" line points here — never used
    writeBridgeRun(root, { runId: 'run_a' });
    // an artifact path outside the runs folder is never read
    writeBridgeRun(root, { runId: 'run_b', stderr: '' });
    const ledger = path.join(root, 'context', 'agent-bridge-ledger.jsonl');
    const lines = fs.readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const outside = path.join(parent, 'app', 'fake.stderr.txt');
    fs.writeFileSync(outside, STDERR_FIXTURE);
    lines[3].artifacts.stderr = outside;
    fs.writeFileSync(ledger, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
    const view = bridgeView(root, { codexHome });
    const a = view.requests.find((r) => r.reqId === 'run_a');
    const b = view.requests.find((r) => r.reqId === 'run_b');
    assert.equal(a.media.length, 1);
    assert.match(a.media[0].path, GEN_RE);
    assert.deepEqual(fs.readFileSync(path.join(parent, a.media[0].path)), PNG);
    assert.deepEqual(b.media, [], 'stderr outside the runs folder is ignored');
    // a Claude worker never gets Codex images
    assert.deepEqual(generatedMedia(root, { provider: 'claude', runId: 'x', startedAt: 1, finished: {} }, { codexHome }), []);
    assert.deepEqual(imagesOf(root, a), [path.join(parent, a.media[0].path)]);
  } finally {
    rm(parent);
  }
});

const get = (port, p) =>
  new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers: { host: `127.0.0.1:${port}` } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, buf: Buffer.concat(chunks) }));
    }).on('error', reject);
  });

test('server: an image from a bridge ask shows in the ORIGINAL (asking) chat, with a working signed URL; not twice', { skip: POSIX_ONLY }, async () => {
  const { parent, root, codexHome } = workspace();
  const bin = fakeBin({
    claude: `const sid=process.argv[process.argv.indexOf('--session-id')+1]||'s';
      [{type:'system',subtype:'init',session_id:sid},{type:'assistant',message:{content:[{type:'text',text:'Asked Codex for a cat.'}]}},{type:'result',subtype:'success',is_error:false,result:'ok',session_id:sid}].forEach(o=>console.log(JSON.stringify(o)));`,
  });
  const restore = withPath(bin);
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true, chatOptions: { loginCheck: OK_LOGIN, codexHome, stateDir: path.join(parent, 'state') } });
  try {
    const r = await srv.chats.start({ role: 'angpao', engine: 'claude', message: 'send me a picture of a cat' });
    const items = [];
    srv.chats.subscribe(r.chatId, (i) => items.push(i));
    await waitFor(() => srv.chats.get(r.chatId).status === 'done');
    const asker = srv.chats.get(r.chatId).agentId;
    // a bystander chat that did not ask gets nothing
    const other = await srv.chats.start({ role: 'phayu', engine: 'claude', message: 'hello' });
    const otherItems = [];
    srv.chats.subscribe(other.chatId, (i) => otherItems.push(i));
    await waitFor(() => srv.chats.get(other.chatId).status === 'done');
    putGenerated(codexHome, THREAD, 'exec-1.png', PNG);
    writeBridgeRun(root, { runId: 'run_p', agentId: asker, sessionId: r.sessionId });
    const media = await waitFor(() => items.find((i) => i.event === 'media')?.data);
    assert.equal(media.kind, 'produced');
    assert.match(media.path, GEN_RE);
    const res = await get(srv.port, media.url);
    assert.equal(res.status, 200);
    assert.deepEqual(res.buf, PNG);
    // the agent then names the same file in a later message → not shown twice (10-minute window)
    assert.equal(srv.chats.pushMedia(r.chatId, [{ path: media.path }]), 0);
    // a path outside the workspace is never pushed
    assert.equal(srv.chats.pushMedia(r.chatId, [{ path: '../../etc/hosts.png' }]), 0);
    await new Promise((ok) => setTimeout(ok, 700));
    assert.equal(items.filter((i) => i.event === 'media').length, 1);
    assert.equal(otherItems.filter((i) => i.event === 'media').length, 0, 'only the asking chat');
    // chats.json index keeps the path only
    const idx = JSON.parse(fs.readFileSync(path.join(root, '.office', 'chats.json'), 'utf8'))[r.chatId].media;
    assert.deepEqual(idx.map((m) => [m.path, m.kind]), [[media.path, 'produced']]);
  } finally {
    srv.chats.stopAll();
    await srv.close();
    restore();
    rm(parent);
    rm(bin);
  }
});

test('context: every turn learns "path in the reply → shown"; the Claude orchestrator learns to ask Codex for pictures', () => {
  const { parent, root } = workspace();
  try {
    const claudeLead = buildContext(root, 'angpao', 'work', 'standard', 'claude');
    assert.ok(claudeLead.includes(IMAGES_NOTE) && claudeLead.includes(IMAGE_DELEGATION_NOTE));
    assert.match(IMAGE_DELEGATION_NOTE, /ask\.mjs --to timsum@codex/);
    assert.ok(buildContext(root, 'angpao', 'work', 'full', 'claude').includes(IMAGE_DELEGATION_NOTE), 'full mode too');
    const codexLead = buildContext(root, 'angpao', 'work', 'standard', 'codex');
    assert.ok(codexLead.includes(IMAGES_NOTE) && !codexLead.includes(IMAGE_DELEGATION_NOTE), 'Codex draws itself');
    assert.ok(buildContext(root, 'phayu', 'work', 'standard', 'claude').includes(IMAGES_NOTE));
  } finally {
    rm(parent);
  }
});

test('claude chat: an EXISTING workspace image / a screenshot saved by Bash is shown when the reply names it; /tmp is not', { skip: POSIX_ONLY }, async () => {
  const { parent, root } = workspace();
  fs.mkdirSync(path.join(parent, 'app', 'shots'), { recursive: true });
  const shot = path.join(parent, 'app', 'shots', 'screen.png');
  const outside = path.join(os.tmpdir(), `office-outside-${process.pid}.png`);
  fs.writeFileSync(outside, PNG2);
  // the fake "takes a screenshot" with a shell command (no Write tool), then names both files in its answer
  const bin = fakeBin({
    claude: `const fs=require('fs');const sid=process.argv[process.argv.indexOf('--session-id')+1]||'s';
      fs.writeFileSync(${JSON.stringify(shot)},Buffer.from(${JSON.stringify(PNG.toString('base64'))},'base64'));
      [{type:'system',subtype:'init',session_id:sid},{type:'assistant',message:{content:[{type:'tool_use',name:'Bash',input:{command:'screencapture'}}]}},{type:'assistant',message:{content:[{type:'text',text:'Saved \`app/shots/screen.png\` (also ${outside})'}]}},{type:'result',subtype:'success',is_error:false,result:'ok',session_id:sid}].forEach(o=>console.log(JSON.stringify(o)));`,
  });
  const restore = withPath(bin);
  const mgr = createChatManager({ root, config: { maxConcurrentChats: 3 }, loginCheck: OK_LOGIN, sign: (k, r) => `/signed/${k}/${r}`, stateDir: path.join(parent, 'state') });
  try {
    const r = await mgr.start({ role: 'phayu', engine: 'claude', message: 'take a screenshot' });
    const items = [];
    mgr.subscribe(r.chatId, (i) => items.push(i));
    await waitFor(() => items.find((i) => i.event === 'done'));
    const media = items.filter((i) => i.event === 'media').map((i) => i.data);
    assert.deepEqual(media.map((m) => [m.path, m.kind]), [['app/shots/screen.png', 'produced']]);
  } finally {
    mgr.stopAll();
    restore();
    fs.rmSync(outside, { force: true });
    rm(parent);
    rm(bin);
  }
});

test('dedupe: the same unchanged image is shown once; rewritten under the same name it is shown again', { skip: POSIX_ONLY }, async () => {
  const { parent, root } = workspace();
  const chart = path.join(parent, 'app', 'chart.png');
  const bin = fakeBin({
    claude: `const fs=require('fs');const sid=process.argv[process.argv.indexOf('--session-id')+1]||'s';
      [{type:'system',subtype:'init',session_id:sid},{type:'assistant',message:{content:[{type:'text',text:'see app/chart.png'}]}},{type:'result',subtype:'success',is_error:false,result:'ok',session_id:sid}].forEach(o=>console.log(JSON.stringify(o)));`,
  });
  const restore = withPath(bin);
  const mgr = createChatManager({ root, config: { maxConcurrentChats: 3 }, loginCheck: OK_LOGIN, sign: (k, r) => `/signed/${k}/${r}`, stateDir: path.join(parent, 'state') });
  try {
    fs.writeFileSync(chart, PNG);
    const r = await mgr.start({ role: 'phayu', engine: 'claude', message: 'chart' });
    const items = [];
    mgr.subscribe(r.chatId, (i) => items.push(i));
    await waitFor(() => mgr.get(r.chatId).status === 'done');
    assert.equal(mgr.pushMedia(r.chatId, [{ path: 'app/chart.png' }]), 0, 'unchanged → not again');
    fs.writeFileSync(chart, PNG2);
    assert.equal(mgr.pushMedia(r.chatId, [{ path: 'app/chart.png' }]), 1, 'rewritten → shown again');
    assert.equal(items.filter((i) => i.event === 'media').length, 2);
  } finally {
    mgr.stopAll();
    restore();
    rm(parent);
    rm(bin);
  }
});

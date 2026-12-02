// r17b/r17c: media pushed while a chat has NO open turn (aw ask --no-wait, Codex finishing a picture after the turn ended)
// reaches the open chat live over the tab's ONE /api/events stream (chat_media, token tabs only) — no extra
// EventSource per tab (HTTP/1.1: 6 connections per host). A Codex-drawn image carries source:'codex'.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { startServer } from '../server.mjs';
import { officePaths } from '../lib/paths.mjs';
import { solidPng } from './png-fixture.mjs';
import { fakeBin, withPath, rm, waitFor, POSIX_ONLY } from './helpers.mjs';

const WEB = fileURLToPath(new URL('../web', import.meta.url));
const OK_LOGIN = () => ({ ok: true, message: 'test' });
const PNG = solidPng(6, 6, [10, 120, 200]);

const workspace = () => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-idle-')));
  const root = path.join(parent, 'agents-workflow');
  for (const d of ['persona', 'context']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.mkdirSync(path.join(parent, 'app'), { recursive: true });
  fs.writeFileSync(path.join(parent, 'demo.code-workspace'), JSON.stringify({ folders: [{ path: './agents-workflow' }, { path: './app' }] }));
  return { parent, root };
};

/** a raw SSE reader: [{event, data}] as they arrive; close() ends it */
const sse = (port, p) => {
  const events = [];
  let buf = '';
  const r = http.get({ host: '127.0.0.1', port, path: p, headers: { host: `127.0.0.1:${port}` } }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block);
        const data = /^data: (.*)$/m.exec(block);
        if (ev) events.push({ event: ev[1], data: data ? JSON.parse(data[1]) : null });
      }
    });
  });
  r.on('error', () => {});
  return { events, close: () => r.destroy() };
};

test('idle chat (r17c): a late image reaches token tabs on /api/events as chat_media; no extra stream, no file name in events.jsonl', { skip: POSIX_ONLY }, async () => {
  const { parent, root } = workspace();
  const bin = fakeBin({
    claude: `const sid=process.argv[process.argv.indexOf('--session-id')+1]||'s';
      [{type:'system',subtype:'init',session_id:sid},{type:'assistant',message:{content:[{type:'text',text:'Asked Codex; it will finish later.'}]}},{type:'result',subtype:'success',is_error:false,result:'ok',session_id:sid}].forEach(o=>console.log(JSON.stringify(o)));`,
  });
  const restore = withPath(bin);
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true, chatOptions: { loginCheck: OK_LOGIN, stateDir: path.join(parent, 'state') } });
  const streams = [];
  try {
    const r = await srv.chats.start({ role: 'angpao', engine: 'claude', message: 'draw me a cat, no rush' });
    await waitFor(() => srv.chats.get(r.chatId).status === 'done');
    // a tab: ONE events stream (with its token) + a turn stream for the open chat — nothing else
    const events = sse(srv.port, `/api/events?token=${encodeURIComponent(srv.token)}`);
    const anon = sse(srv.port, '/api/events'); // the public stream without a token
    const wrong = sse(srv.port, '/api/events?token=nope');
    const turn = sse(srv.port, `/api/chat/${encodeURIComponent(r.chatId)}/stream?token=${encodeURIComponent(srv.token)}`);
    streams.push(events, anon, wrong, turn);
    await waitFor(() => events.events.some((e) => e.event === 'state') && turn.events.some((e) => e.event === 'done'));
    // the chat is idle; Codex finished its picture afterwards (generated → source codex)
    fs.mkdirSync(path.join(parent, 'app', 'out'), { recursive: true });
    fs.writeFileSync(path.join(parent, 'app', 'out', 'cat.png'), PNG);
    assert.equal(srv.chats.get(r.chatId).status, 'done');
    assert.equal(srv.chats.pushMedia(r.chatId, [{ path: 'app/out/cat.png', generated: true }]), 1);
    const m = await waitFor(() => events.events.find((e) => e.event === 'chat_media')?.data);
    assert.equal(m.chatId, r.chatId, 'the tab filters to its open chat by chatId');
    assert.equal(m.kind, 'produced');
    assert.equal(m.path, 'app/out/cat.png');
    assert.equal(m.source, 'codex');
    assert.match(m.eid, /^m_/, 'one id per emit (the UI de-duplicates by it)');
    // the signed URL works for the tab as-is
    const img = await fetch(`http://127.0.0.1:${srv.port}${m.url}`);
    assert.equal(img.status, 200);
    assert.equal(Buffer.from(await img.arrayBuffer()).length, PNG.length);
    // an open turn stream hears the same emit (same eid → shown once)
    const t = await waitFor(() => turn.events.find((e) => e.event === 'media' && e.data.eid === m.eid)?.data);
    assert.equal(t.url, m.url);
    // a named (not generated) image carries no source
    fs.writeFileSync(path.join(parent, 'app', 'out', 'named.png'), solidPng(5, 5, [1, 2, 3]));
    assert.equal(srv.chats.pushMedia(r.chatId, [{ path: 'app/out/named.png' }]), 1);
    const n = await waitFor(() => events.events.filter((e) => e.event === 'chat_media')[1]?.data);
    assert.equal(n.source, undefined);
    await new Promise((ok) => setTimeout(ok, 100));
    // the public / wrong-token streams never carry paths or signed URLs
    assert.equal(anon.events.some((e) => e.event === 'chat_media'), false);
    assert.equal(wrong.events.some((e) => e.event === 'chat_media'), false);
    assert.equal(JSON.stringify(anon.events).includes('cat.png'), false);
    // PDPA: events.jsonl never gets the file names
    const txt = fs.readFileSync(officePaths(root).events, 'utf8');
    assert.ok(txt.length > 0, 'the turn did log');
    assert.equal(/cat\.png|named\.png|app\/out/.test(txt), false);
    // ?live=1 is gone: a plain chat stream always replays (no idle-watcher mode left on the server)
    const again = sse(srv.port, `/api/chat/${encodeURIComponent(r.chatId)}/stream?token=${encodeURIComponent(srv.token)}&live=1`);
    streams.push(again);
    await waitFor(() => again.events.some((e) => e.event === 'done'));
  } finally {
    for (const s of streams) s.close();
    srv.chats.stopAll();
    await srv.close();
    restore();
    rm(parent);
    rm(bin);
  }
});

test('unknown chat stream: event error is fatal → the tab closes it (no EventSource reconnect loop)', { skip: POSIX_ONLY }, async () => {
  const { parent, root } = workspace();
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true, chatOptions: { loginCheck: OK_LOGIN, stateDir: path.join(parent, 'state') } });
  try {
    const s = sse(srv.port, `/api/chat/nope/stream?token=${encodeURIComponent(srv.token)}`);
    const e = await waitFor(() => s.events.find((x) => x.event === 'error')?.data);
    s.close();
    assert.equal(e.fatal, true);
    assert.ok(e.message);
  } finally {
    await srv.close();
    rm(parent);
  }
});

/** load web/data.js in a vm with a counting EventSource: what ONE tab really opens */
const loadLiveSource = () => {
  const opened = [];
  class FakeES {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.ls = {};
      opened.push(this);
    }
    addEventListener(n, fn) {
      (this.ls[n] = this.ls[n] || []).push(fn);
    }
    removeEventListener(n, fn) {
      this.ls[n] = (this.ls[n] || []).filter((f) => f !== fn);
    }
    close() {
      this.readyState = 2;
    }
    fire(n, data) {
      for (const fn of this.ls[n] || []) fn({ data: JSON.stringify(data) });
    }
  }
  FakeES.CLOSED = 2;
  const store = { 'office.token': 'tok' };
  const window = { Office: { safeStorage: () => ({ get: (k) => store[k], set: (k, v) => (store[k] = v) }), t: (k) => k }, location: { href: 'http://127.0.0.1/', search: '' }, addEventListener() {}, history: { replaceState() {} } };
  const ctx = vm.createContext({ window, EventSource: FakeES, URL, URLSearchParams, document: { querySelector: () => null }, fetch: async () => ({ ok: true, headers: { get: () => 'application/json' }, json: async () => ({}) }), setTimeout, clearTimeout, AbortController, encodeURIComponent });
  vm.runInContext(fs.readFileSync(path.join(WEB, 'data.js'), 'utf8'), ctx);
  return { O: window.Office, opened };
};

test('one tab opens at most 2 EventSources (events + an active turn stream); idle media arrives via /api/events', async () => {
  const { O, opened } = loadLiveSource();
  const src = O.createLiveSource();
  await src.start({ onState() {}, onEvent() {}, onStatus() {} });
  assert.equal(opened.length, 1);
  assert.equal(opened[0].url, '/api/events?token=tok', 'the events stream carries the token (chat_media is token-only)');
  const got = [];
  const off = src.onChatMedia((d) => got.push(d));
  opened[0].fire('chat_media', { chatId: 'c1', eid: 'm_1', path: 'a.png', url: '/media/file?x', kind: 'produced', bytes: 3 });
  assert.equal(got.length, 1);
  assert.equal(got[0].eid, 'm_1');
  off();
  // an active turn: the second (and last) stream
  const errs = [];
  const done = [];
  const close = src.streamChat('c1', { error: (d) => errs.push(d), done: (d) => done.push(d) });
  assert.equal(opened.length, 2);
  assert.equal(opened.filter((e) => e.readyState !== 2).length, 2);
  // a normal mid-turn error keeps the stream; a fatal one closes it (no reconnect loop)
  opened[1].fire('error', { message: 'codex error' });
  assert.equal(opened[1].readyState, 0);
  opened[1].fire('error', { message: 'unknown chat', fatal: true });
  assert.equal(opened[1].readyState, 2);
  assert.equal(errs.length, 2);
  assert.equal(done.length, 1);
  close();
  // the whole web UI: exactly two EventSource constructors (data.js events + streamChat), one streamChat caller
  const all = fs.readdirSync(WEB).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(WEB, f), 'utf8'));
  assert.equal(all.join('\n').match(/new EventSource\(/g).length, 2);
  assert.equal(all.join('\n').match(/source\.streamChat\(/g).length, 1, 'only attach() opens a turn stream');
});

// The UI side (no DOM in node: static guards on the wiring)
test('console.js: idle media via chat_media (no watcher); media from both paths go through one de-duplicated showMedia', () => {
  const src = fs.readFileSync(path.join(WEB, 'console.js'), 'utf8');
  assert.equal(/watchOpenChat|\{ live: true \}/.test(src), false, 'the per-tab idle watcher is gone');
  assert.match(src, /source\.onChatMedia\(\(d\) => \{\n\s*if \(current && d\.chatId === current\.chatId\) showMedia\(current\.chatId, current, d\);/);
  assert.match(src, /setSource\(s\) \{[\s\S]*?source = s;\n\s*listenChatMedia\(\);/);
  assert.match(src, /myClose = closeStream = source\.streamChat[\s\S]*?media\(d\) \{\n\s*showMedia\(chatId, chat, d\);/, 'the turn stream uses the same path');
  assert.match(src, /if \(closeStream\) closeStream\(\);\n\s*const chat = current;/, 'attach() closes the previous turn stream first');
  assert.match(src, /function showMedia[\s\S]*?firstSight\(d\)[\s\S]*?appendItems\(item\)/, 'deduped, then follow / pill rules');
  assert.match(src, /cs\.drawnByCodex/);
  const data = fs.readFileSync(path.join(WEB, 'data.js'), 'utf8');
  assert.equal(/live=1/.test(data), false);
  const mock = fs.readFileSync(path.join(WEB, 'mock.js'), 'utf8');
  assert.match(mock, /onChatMedia\(fn\) \{/, 'the mock delivers late images the same way');
  assert.equal(/watchers/.test(mock), false);
});

test('console.js: Safari (no scroll anchoring) — in-place card / image swaps go through follow(); touchend catches up', () => {
  const src = fs.readFileSync(path.join(WEB, 'console.js'), 'utf8');
  assert.match(src, /O\.ChatLog = \{\n\s*change\(fn, node\) \{[\s\S]*?follow\(fn\);/);
  assert.match(src, /O\.ChatLog\.change\(\(\) => O\.Folders\.resolved\(d\)\)/);
  assert.match(src, /O\.ChatLog\.change\(\(\) => O\.Proposals\.resolved\(d\)\)/);
  assert.match(fs.readFileSync(path.join(WEB, 'app.js'), 'utf8'), /O\.ChatLog\.change\(fn\)/);
  assert.match(fs.readFileSync(path.join(WEB, 'media.js'), 'utf8'), /O\.ChatLog\.change\(swap, btn\)/);
  assert.match(src, /'touchend', 'touchcancel'\]\) \$\('csLog'\)\.addEventListener\(t, \(\) => \{\n\s*touching = false;[\s\S]*?if \(follow\$\.stick && !smoothing[^\n]*setTop\(b, b\.scrollHeight\)/);
});

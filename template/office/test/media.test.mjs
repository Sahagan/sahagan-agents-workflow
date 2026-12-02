// Round 7 — media: uploads, signed media URLs, per-engine attachment argv, produced-image detection.
// Synthetic images only (generated in memory by png-fixture.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import {
  sniffImage, imageSize, saveUpload, findUpload, deleteUpload, cleanUploads, parseDuration, uploadsDir, mediaKey, signMedia, verifyMedia,
  resolveMediaFile, imagePathsInText, resolveProduced, mediaConfig, MediaError, displayName, bridgeAttachmentsDir,
} from '../lib/media.mjs';
import { chatCommand, claudeStdin, CLAUDE_INLINE_MAX } from '../lib/engines.mjs';
import { createChatManager, parseStreamLine } from '../lib/chat.mjs';
import { buildPacket, writePacket, ledgerEvents } from '../lib/bridge.mjs';
import { startServer } from '../server.mjs';
import { solidPng, gifHeader, jpegHeader, webpHeader } from './png-fixture.mjs';
import { tmpWorkspace, fakeBin, withPath, rm, waitFor, POSIX_ONLY } from './helpers.mjs';

const OK_LOGIN = () => ({ ok: true, message: 'test' });
const PNG = solidPng(8, 6, [0, 128, 255]);
const mode = (f) => fs.statSync(f).mode & 0o777;

// workspace parent with a .code-workspace, the workflow root and one project folder
const workspace = () => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-media-')));
  const root = path.join(parent, 'agents-workflow');
  fs.mkdirSync(path.join(root, 'persona'), { recursive: true });
  fs.mkdirSync(path.join(root, 'context'), { recursive: true });
  fs.mkdirSync(path.join(parent, 'app', 'img'), { recursive: true });
  fs.writeFileSync(path.join(parent, 'demo.code-workspace'), JSON.stringify({ folders: [{ path: './agents-workflow' }, { path: './app' }] }));
  return { parent, root };
};

test('sniffImage / imageSize: magic bytes decide, never the name; html/svg/text refused', () => {
  assert.deepEqual(sniffImage(PNG), { ext: 'png', mime: 'image/png' });
  assert.deepEqual(imageSize(PNG, 'png'), { w: 8, h: 6 });
  assert.deepEqual(imageSize(gifHeader(3, 2), 'gif'), { w: 3, h: 2 });
  assert.equal(sniffImage(jpegHeader()).ext, 'jpg');
  assert.deepEqual(imageSize(jpegHeader(5, 7), 'jpg'), { w: 5, h: 7 });
  assert.equal(sniffImage(webpHeader()).ext, 'webp');
  assert.deepEqual(imageSize(webpHeader(9, 4), 'webp'), { w: 9, h: 4 });
  for (const bad of ['<html><script>alert(1)</script></html>', '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'just some text here']) assert.equal(sniffImage(Buffer.from(bad)), null);
  assert.equal(sniffImage(Buffer.alloc(4)), null);
});

test('uploads: stored 0600 in a 0700 folder under .office/uploads, size cap, bad magic, delete, symlink ignored', { skip: process.platform === 'win32' && 'POSIX modes' }, () => {
  const root = tmpWorkspace();
  try {
    const u = saveUpload(root, PNG);
    assert.match(u.id, /^[a-f0-9]{24}$/);
    assert.equal(u.ext, 'png');
    assert.equal(u.w, 8);
    assert.equal(path.dirname(u.file), uploadsDir(root));
    assert.equal(mode(u.file), 0o600);
    assert.equal(mode(uploadsDir(root)), 0o700);
    assert.equal(findUpload(root, u.id).bytes, PNG.length);
    // round 11: any file type — a non-image is stored as a file (extension from the name; never an image extension)
    const f = saveUpload(root, Buffer.from('<html>not an image at all</html>'), { name: 'fake.png' });
    assert.deepEqual([f.kind, f.ext, f.mime], ['file', 'bin', 'application/octet-stream']);
    assert.equal(findUpload(root, f.id).kind, 'file');
    assert.equal(saveUpload(root, Buffer.from('a,b\n'), { name: 'r%C3%A9sum%C3%A9.CSV' }).ext, 'csv');
    assert.throws(() => saveUpload(root, PNG, { maxBytes: 10 }), (e) => e.status === 413);
    assert.throws(() => saveUpload(root, Buffer.alloc(0)), (e) => e.status === 400);
    for (const bad of ['../x', 'zz', `${u.id}/..`, null, 42]) assert.equal(findUpload(root, bad), null);
    // a planted symlink with an id-shaped name is never served
    fs.symlinkSync('/etc/hosts', path.join(uploadsDir(root), 'aaaaaaaaaaaaaaaaaaaaaaaa.png'));
    assert.equal(findUpload(root, 'aaaaaaaaaaaaaaaaaaaaaaaa'), null);
    assert.equal(deleteUpload(root, u.id), true);
    assert.equal(deleteUpload(root, u.id), false);
    assert.equal(displayName('..%2F..%2Fetc%2Fpasswd', 'png'), 'passwd');
    assert.equal(displayName('', 'gif'), 'image.gif');
  } finally {
    rm(root);
  }
});

test('cleanUploads: --older-than age, everything with 0, bridge copies included; parseDuration', () => {
  const root = tmpWorkspace();
  try {
    const oldU = saveUpload(root, PNG);
    const newU = saveUpload(root, PNG);
    const past = Date.now() / 1000 - 10 * 86400;
    fs.utimesSync(oldU.file, past, past);
    const bdir = path.join(bridgeAttachmentsDir(root), 'T-1');
    fs.mkdirSync(bdir, { recursive: true });
    fs.writeFileSync(path.join(bdir, '1.png'), PNG);
    fs.utimesSync(path.join(bdir, '1.png'), past, past);
    assert.equal(cleanUploads(root, { olderThanMs: parseDuration('7d') }), 2);
    assert.equal(findUpload(root, oldU.id), null);
    assert.ok(findUpload(root, newU.id));
    assert.ok(!fs.existsSync(bdir), 'empty bridge folder removed');
    assert.equal(cleanUploads(root, { olderThanMs: 0 }), 1);
    assert.equal(parseDuration('12h'), 12 * 3600000);
    assert.equal(parseDuration('30m'), 1800000);
    assert.equal(parseDuration('7'), 7 * 86400000);
    assert.equal(parseDuration('0'), 0);
    assert.equal(parseDuration('soon'), null);
    assert.equal(mediaConfig({ media: { retentionDays: 3, maxAttachments: 99 } }).retentionDays, 3);
    assert.equal(mediaConfig({ media: { maxAttachments: 99 } }).maxAttachments, 4, 'out-of-range values fall back to defaults');
  } finally {
    rm(root);
  }
});

test('signed media tokens: valid, expired, tampered ref / sig / kind, other key', () => {
  const key = mediaKey('office-token-1');
  const now = Date.now();
  const { exp, sig } = signMedia(key, 'f', 'app/a.png', { ttlSeconds: 60, now });
  assert.equal(verifyMedia(key, 'f', 'app/a.png', exp, sig, { now }), true);
  assert.equal(verifyMedia(key, 'f', 'app/a.png', exp, sig, { now: now + 61000 }), false, 'expired');
  assert.equal(verifyMedia(key, 'f', 'app/b.png', exp, sig, { now }), false, 'other path');
  assert.equal(verifyMedia(key, 'u', 'app/a.png', exp, sig, { now }), false, 'other kind');
  assert.equal(verifyMedia(key, 'f', 'app/a.png', exp + 3600, sig, { now }), false, 'extended expiry');
  assert.equal(verifyMedia(key, 'f', 'app/a.png', exp, `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`, { now }), false, 'tampered sig'); // always a different last char
  assert.equal(verifyMedia(key, 'f', 'app/a.png', exp, '', { now }), false);
  assert.equal(verifyMedia(mediaKey('another-run'), 'f', 'app/a.png', exp, sig, { now }), false, 'restarted server');
});

test('resolveMediaFile: workspace folders only — traversal, absolute, symlink escape, non-image, fake image, size cap', () => {
  const { parent, root } = workspace();
  const allowed = [root, path.join(parent, 'app')];
  try {
    fs.writeFileSync(path.join(parent, 'app', 'img', 'ok.png'), PNG);
    fs.writeFileSync(path.join(parent, 'app', 'img', 'fake.png'), '<html>x</html>');
    fs.writeFileSync(path.join(parent, 'app', 'img', 'notes.txt'), 'x');
    fs.writeFileSync(path.join(parent, 'outside.png'), PNG); // in the parent, not a workspace folder
    fs.symlinkSync(path.join(parent, 'outside.png'), path.join(parent, 'app', 'img', 'link.png'));
    assert.equal(resolveMediaFile(root, 'app/img/ok.png', allowed).mime, 'image/png');
    const code = (rel, opts) => {
      try {
        resolveMediaFile(root, rel, allowed, opts);
        return 200;
      } catch (e) {
        return e.status;
      }
    };
    assert.equal(code('outside.png'), 403);
    assert.equal(code('app/img/link.png'), 403, 'symlink pointing outside');
    assert.equal(code('app/../outside.png'), 403);
    assert.equal(code('agents-workflow/../../../../etc/hosts.png'), 404);
    assert.equal(code('/etc/hosts'), 400);
    assert.equal(code(path.join(parent, 'app', 'img', 'ok.png')), 400, 'absolute paths refused');
    assert.equal(code('app/img/notes.txt'), 415);
    assert.equal(code('app/img/fake.png'), 415, 'magic bytes re-checked');
    assert.equal(code('app/img/ok.png', { maxBytes: 10 }), 413);
    assert.equal(code('app/img/none.png'), 404);
    assert.equal(code('a\0b.png'), 400);
  } finally {
    rm(parent);
  }
});

test('imagePathsInText + resolveProduced: finds existing workspace images named in an answer', () => {
  const { parent, root } = workspace();
  try {
    fs.writeFileSync(path.join(parent, 'app', 'img', 'chart.png'), PNG);
    fs.writeFileSync(path.join(parent, 'outside.png'), PNG);
    const text = `Saved to \`img/chart.png\` and ${path.join(parent, 'outside.png')}; see https://x.test/a.png and "missing.gif".`;
    const cands = imagePathsInText(text);
    assert.deepEqual(cands, ['img/chart.png', path.join(parent, 'outside.png'), 'missing.gif']);
    const found = resolveProduced(root, cands, [path.join(parent, 'app'), root], [root, path.join(parent, 'app')]);
    assert.deepEqual(found.map((f) => f.rel), ['app/img/chart.png']);
  } finally {
    rm(parent);
  }
});

test('attachment argv per engine (snapshots): codex --image before --json, claude stream-json or --add-dir', () => {
  const root = tmpWorkspace();
  try {
    const a = [{ file: '/w/.office/uploads/aa.png', mime: 'image/png', bytes: 100 }, { file: '/w/.office/uploads/bb.jpg', mime: 'image/jpeg', bytes: 200 }];
    const xNew = chatCommand({ engine: 'codex', role: 'phayu', root, cwd: root, attachments: a });
    assert.deepEqual(xNew.slice(0, 9), ['codex', '-a', 'never', 'exec', '--image', a[0].file, '--image', a[1].file, '--json']);
    assert.equal(xNew.at(-1), '-');
    const xRes = chatCommand({ engine: 'codex', role: 'phayu', root, sessionKey: 'th-9', attachments: a.slice(0, 1) });
    assert.deepEqual(xRes.slice(0, 8), ['codex', '-a', 'never', 'exec', 'resume', '--image', a[0].file, '--json']);
    assert.deepEqual(xRes.slice(-2), ['th-9', '-'], 'variadic --image never swallows the session id');
    const cIn = chatCommand({ engine: 'claude', role: 'taifoon', root, newSessionId: 'u-2', attachments: a });
    assert.equal(cIn[cIn.indexOf('--input-format') + 1], 'stream-json');
    assert.ok(!cIn.includes('--add-dir'));
    const big = [{ file: '/w/.office/uploads/cc.png', mime: 'image/png', bytes: CLAUDE_INLINE_MAX + 1 }];
    const cBig = chatCommand({ engine: 'claude', role: 'phayu', root, newSessionId: 'u-3', attachments: big });
    // v1.7.0: every console turn reads stream-json (stdin stays open for mid-turn messages), with or without images
    assert.equal(cBig[cBig.indexOf('--input-format') + 1], 'stream-json');
    assert.equal(cBig[cBig.indexOf('--add-dir') + 1], '/w/.office/uploads');
    const cNone = chatCommand({ engine: 'claude', role: 'phayu', root, newSessionId: 'u-4' });
    assert.ok(cNone.includes('--input-format') && cNone.includes('--replay-user-messages') && !cNone.includes('--add-dir'), 'no attachments → no --add-dir');

    const stdin = JSON.parse(claudeStdin('hello', a.slice(0, 1), () => PNG));
    assert.equal(stdin.type, 'user');
    assert.deepEqual(stdin.message.content[0], { type: 'text', text: 'hello' });
    assert.deepEqual(stdin.message.content[1], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') } });
    const byPath = JSON.parse(claudeStdin('hello', big, () => PNG));
    assert.equal(byPath.message.content.length, 1, 'a big image goes by path, not inline');
    assert.match(byPath.message.content[0].text, /^hello\n\n\[Attached file — open with the Read tool .*cc\.png\]$/);
  } finally {
    rm(root);
  }
});

test('parseStreamLine: image writes become media candidates (claude Write/Edit, codex file_change)', () => {
  const w = parseStreamLine('claude', JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: '/w/out/a.png', content: 'x' } }] } }), '/w');
  assert.deepEqual(w.at(-1), { type: 'media_candidate', path: '/w/out/a.png' });
  const r = parseStreamLine('claude', JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/w/a.png' } }] } }), '/w');
  assert.ok(!r.some((e) => e.type === 'media_candidate'), 'reading an image is not producing one');
  const x = parseStreamLine('codex', JSON.stringify({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: '/w/b.webp' }, { path: '/w/c.ts' }] } }), '/w');
  assert.deepEqual(x, [{ type: 'media_candidate', path: '/w/b.webp' }]);
});

test('chat: attachments reach each engine, produced image → media event, index without bytes or names in events', { skip: POSIX_ONLY }, async () => {
  const { parent, root } = workspace();
  const outPng = path.join(parent, 'app', 'img', 'made.png');
  const bin = fakeBin({
    claude: `const fs=require('fs');const sid=process.argv[process.argv.indexOf('--session-id')+1]||'r';
      fs.writeFileSync(${JSON.stringify(path.join(parent, 'claude-argv.json'))}, JSON.stringify({argv:process.argv.slice(2), input}));
      fs.writeFileSync(${JSON.stringify(outPng)}, Buffer.from(${JSON.stringify(PNG.toString('base64'))},'base64'));
      [{type:'system',subtype:'init',session_id:sid},{type:'assistant',message:{content:[{type:'tool_use',name:'Write',input:{file_path:${JSON.stringify(outPng)}}}]}},{type:'assistant',message:{content:[{type:'text',text:'blue. saved app/img/made.png'}]}},{type:'result',subtype:'success',is_error:false,result:'ok',session_id:sid}].forEach(o=>console.log(JSON.stringify(o)));`,
    codex: `const fs=require('fs');fs.writeFileSync(${JSON.stringify(path.join(parent, 'codex-argv.json'))}, JSON.stringify({argv:process.argv.slice(2), input}));
      [{type:'thread.started',thread_id:'t1'},{type:'item.completed',item:{type:'agent_message',text:'blue'}},{type:'turn.completed'}].forEach(o=>console.log(JSON.stringify(o)));`,
  });
  const restore = withPath(bin);
  const signed = [];
  const mgr = createChatManager({ root, config: { maxConcurrentChats: 3, media: { maxAttachments: 2 } }, loginCheck: OK_LOGIN, sign: (k, r) => (signed.push([k, r]), `/signed/${k}`) });
  try {
    const u = saveUpload(root, PNG);
    // claude: one stream-json message with the image block
    const r = await mgr.start({ role: 'phayu', engine: 'claude', message: 'what colour?', attachments: [u.id] });
    const items = [];
    mgr.subscribe(r.chatId, (i) => items.push(i));
    await waitFor(() => items.find((i) => i.event === 'done'));
    const media = items.filter((i) => i.event === 'media').map((i) => i.data);
    assert.equal(media.length, 2);
    assert.deepEqual(media[0], { path: `agents-workflow/.office/uploads/${u.id}.png`, url: '/signed/upload', kind: 'attached', bytes: PNG.length, uploadId: u.id });
    // r17b: a produced image carries a per-emit id (eid) — the UI shows an emit heard on two streams once
    const { eid, ...made } = media[1];
    assert.match(eid, /^m_/);
    assert.deepEqual(made, { path: 'app/img/made.png', url: '/signed/file', kind: 'produced', bytes: PNG.length });
    const ca = JSON.parse(fs.readFileSync(path.join(parent, 'claude-argv.json'), 'utf8'));
    assert.ok(ca.argv.includes('--input-format'));
    const msg = JSON.parse(ca.input);
    assert.equal(msg.message.content[1].source.data, PNG.toString('base64'));
    assert.match(msg.message.content[0].text, /what colour\?$/);

    // chats.json: path index only — no base64, no image bytes
    const chatsText = fs.readFileSync(path.join(root, '.office', 'chats.json'), 'utf8');
    assert.ok(!chatsText.includes(PNG.toString('base64').slice(0, 40)));
    assert.deepEqual(JSON.parse(chatsText)[r.chatId].media.map((m) => [m.path, m.kind]), [[`agents-workflow/.office/uploads/${u.id}.png`, 'attached'], ['app/img/made.png', 'produced']]);
    assert.deepEqual(mgr.list()[0].media.length, 2);
    // events.jsonl: media events carry the extension only
    const evText = fs.readFileSync(path.join(root, '.office', 'events.jsonl'), 'utf8');
    const mev = evText.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.kind === 'media');
    assert.equal(mev.length, 2);
    assert.ok(!evText.includes('made.png') && !evText.includes(u.id) && !evText.includes(PNG.toString('base64').slice(0, 40)));
    assert.deepEqual(mev.map((e) => e.detail.ext), ['png', 'png']);

    // codex: --image <file> on argv, prompt unchanged on stdin
    const x = await mgr.start({ role: 'phayu', engine: 'codex', message: 'colour?', attachments: [u.id] });
    await waitFor(() => mgr.get(x.chatId).status === 'done');
    const xa = JSON.parse(fs.readFileSync(path.join(parent, 'codex-argv.json'), 'utf8'));
    assert.equal(xa.argv[xa.argv.indexOf('--image') + 1], u.file);
    assert.match(xa.input, /colour\?$/);

    // limits: count, unknown id, attachments-only message gets a default prompt
    const u2 = saveUpload(root, PNG);
    const u3 = saveUpload(root, PNG);
    await assert.rejects(() => mgr.start({ role: 'phayu', engine: 'codex', message: 'x', attachments: [u.id, u2.id, u3.id] }), (e) => e.status === 413);
    await assert.rejects(() => mgr.start({ role: 'phayu', engine: 'codex', message: 'x', attachments: ['ffffffffffffffffffffffff'] }), /unknown attachment/);
    await assert.rejects(() => mgr.start({ role: 'phayu', engine: 'codex', message: 'x', attachments: 'nope' }), /array/);
    const only = await mgr.start({ role: 'phayu', engine: 'codex', message: '', attachments: [u2.id] });
    await waitFor(() => mgr.get(only.chatId).status === 'done');
  } finally {
    mgr.stopAll();
    restore();
    rm(parent);
    rm(bin);
  }
});

test('bridge: attachments validated, copied next to the packet (0600), produced images in replies become media events', () => {
  const { parent, root } = workspace();
  try {
    const src = path.join(parent, 'app', 'img', 'in.png');
    fs.writeFileSync(src, PNG);
    fs.writeFileSync(path.join(parent, 'app', 'img', 'bad.png'), 'not an image, really');
    const packet = buildPacket(root, { toRole: 'phayu', task: 'look', attachments: [src] });
    assert.deepEqual(packet.attachments, [{ path: src, mime: 'image/png', bytes: PNG.length }]);
    assert.throws(() => buildPacket(root, { toRole: 'phayu', task: 'look', attachments: [path.join(parent, 'app', 'img', 'bad.png')] }), /bad_attachment|PNG, JPEG/);
    assert.throws(() => buildPacket(root, { toRole: 'phayu', task: 'look', attachments: [src, src], maxAttachments: 1 }), /at most 1/);
    const file = writePacket(root, packet);
    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    const copy = written.attachments[0].path;
    assert.ok(copy.startsWith(bridgeAttachmentsDir(root)));
    assert.equal(mode(copy), 0o600);
    assert.deepEqual(fs.readFileSync(copy), PNG);

    fs.writeFileSync(path.join(parent, 'app', 'img', 'out.png'), PNG);
    const view = { requests: [{ reqId: 'run1', taskId: 'T1', fromRole: 'user', fromEngine: null, toRole: 'phayu', toEngine: 'codex', status: 'done', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), summary: 's', replySummary: 'r', media: [{ path: 'app/img/out.png', bytes: PNG.length, ext: 'png' }] }] };
    const mev = ledgerEvents(root, view).filter((e) => e.kind === 'media');
    assert.equal(mev.length, 1);
    assert.equal(mev[0].detail.via, 'bridge');
    assert.ok(!JSON.stringify(mev).includes('out.png'));
  } finally {
    rm(parent);
  }
});

// ---- HTTP ------------------------------------------------------------------------------------------
const req = (port, method, p, { headers = {}, body, raw } = {}) =>
  new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let j = null;
        try {
          j = JSON.parse(buf.toString('utf8'));
        } catch {
          /* binary */
        }
        resolve({ status: res.statusCode, body: j, buf, headers: res.headers });
      });
    });
    r.on('error', (e) => (e.code === 'ECONNRESET' || e.code === 'EPIPE' ? resolve({ status: 'reset' }) : reject(e)));
    if (raw !== undefined) r.write(raw);
    else if (body !== undefined) r.write(JSON.stringify(body));
    r.end();
  });

test('server: POST/DELETE /api/uploads, signed /media URLs, /media/file guard, /api/media/sign, retention at start', { skip: process.platform === 'win32' && 'POSIX symlinks' }, async () => {
  const { parent, root } = workspace();
  fs.mkdirSync(path.join(root, 'office'), { recursive: true });
  fs.writeFileSync(path.join(root, 'office', 'config.json'), JSON.stringify({ mode: 'console', media: { maxUploadBytes: 4096, retentionDays: 1 } }));
  // an upload older than retentionDays is removed when the server starts
  const stale = saveUpload(root, PNG);
  const past = Date.now() / 1000 - 3 * 86400;
  fs.utimesSync(stale.file, past, past);
  fs.writeFileSync(path.join(parent, 'app', 'img', 'shot.png'), PNG);
  fs.writeFileSync(path.join(parent, 'secret.png'), PNG);
  fs.symlinkSync(path.join(parent, 'secret.png'), path.join(parent, 'app', 'img', 'esc.png'));
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
  const { port, token } = srv;
  const T = { 'x-office-token': token };
  try {
    assert.equal(findUpload(root, stale.id), null, 'retention cleanup on start');
    const st = await req(port, 'GET', '/api/state');
    assert.deepEqual(st.body.media, { maxUploadBytes: 4096, maxAttachments: 4, types: ['*'], imageTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] });

    // auth: token + origin
    assert.equal((await req(port, 'POST', '/api/uploads', { headers: { 'content-type': 'image/png' }, raw: PNG })).status, 403);
    assert.equal((await req(port, 'POST', '/api/uploads', { headers: { ...T, 'content-type': 'image/png', origin: 'http://evil.test' }, raw: PNG })).status, 403);
    // type / magic / size
    // round 11: any file type is accepted — but a non-image is a FILE (download only, never served as an image)
    const html = await req(port, 'POST', '/api/uploads', { headers: { ...T, 'content-type': 'text/html', 'x-file-name': 'page.html' }, raw: '<html></html>' });
    assert.equal(html.status, 200);
    assert.deepEqual([html.body.kind, html.body.ext], ['file', 'html']);
    assert.match(html.body.url, /^\/download\/upload\/[a-f0-9]{24}\?exp=\d+&sig=/);
    const fake = await req(port, 'POST', '/api/uploads', { headers: { ...T, 'content-type': 'image/png', 'x-file-name': 'x.png' }, raw: '<svg onload=alert(1)></svg>' });
    assert.deepEqual([fake.status, fake.body.kind, fake.body.ext], [200, 'file', 'bin'], 'magic bytes decide: not an image');
    assert.equal((await req(port, 'GET', `/media/upload/${fake.body.id}`, { headers: T })).status, 404, 'a file is never served inline as media');
    const dl = await req(port, 'GET', html.body.url);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers['content-type'], 'application/octet-stream');
    assert.match(dl.headers['content-disposition'], /^attachment; filename="/);
    const big = await req(port, 'POST', '/api/uploads', { headers: { ...T, 'content-type': 'image/png' }, raw: Buffer.concat([PNG, Buffer.alloc(5000)]) });
    assert.ok(big.status === 413 || big.status === 'reset');

    const up = await req(port, 'POST', '/api/uploads', { headers: { ...T, 'content-type': 'image/png', 'x-file-name': encodeURIComponent('สีฟ้า.png') }, raw: PNG });
    assert.equal(up.status, 200);
    assert.deepEqual(Object.keys(up.body).sort(), ['bytes', 'ext', 'h', 'id', 'kind', 'mime', 'name', 'ok', 'url', 'w']);
    assert.equal(up.body.name, 'สีฟ้า.png');
    assert.match(up.body.url, /^\/media\/upload\/[a-f0-9]{24}\?exp=\d+&sig=[A-Za-z0-9_-]+$/);
    assert.equal(up.body.w, 8);
    assert.ok(fs.readdirSync(uploadsDir(root)).every((f) => /^[a-f0-9]{24}\.[a-z0-9]{1,10}$/.test(f)), 'original name never stored (id + extension only)');

    // signed upload URL: works without headers; tampered / no sig refused; header token also works
    const got = await req(port, 'GET', up.body.url);
    assert.equal(got.status, 200);
    assert.equal(got.headers['content-type'], 'image/png');
    assert.equal(got.headers['x-content-type-options'], 'nosniff');
    assert.match(got.headers['content-security-policy'], /default-src 'none'/);
    assert.deepEqual(got.buf, PNG);
    assert.equal((await req(port, 'GET', up.body.url.replace(/sig=./, 'sig=Z'))).status, 403);
    assert.equal((await req(port, 'GET', up.body.url.split('?')[0])).status, 403);
    assert.equal((await req(port, 'GET', up.body.url.replace(/exp=\d+/, 'exp=1'))).status, 403, 'expired');
    assert.equal((await req(port, 'GET', up.body.url.split('?')[0], { headers: T })).status, 200);

    // /media/file: sign → fetch; traversal / symlink / outside / non-image → 4xx even with the header token
    const signed = await req(port, 'POST', '/api/media/sign', { headers: { ...T, 'content-type': 'application/json' }, body: { items: [{ path: 'app/img/shot.png' }, { path: 'secret.png' }, { path: 'app/img/esc.png' }, { uploadId: up.body.id }, { path: '../../etc/passwd' }] } });
    assert.equal(signed.status, 200);
    const [ok, outside, esc, upl, trav] = signed.body.items;
    assert.match(ok.url, /^\/media\/file\?path=app%2Fimg%2Fshot\.png&exp=\d+&sig=/);
    assert.equal(ok.bytes, PNG.length);
    for (const bad of [outside, esc, trav]) assert.equal(bad.error, 'not found');
    assert.match(upl.url, /^\/media\/upload\//);
    assert.equal((await req(port, 'GET', ok.url)).status, 200);
    assert.equal((await req(port, 'POST', '/api/media/sign', { body: { items: [] } })).status, 403, 'sign needs the token');
    // a valid signature for one path does not open another
    const other = ok.url.replace('shot.png', 'esc.png');
    assert.equal((await req(port, 'GET', other)).status, 403);
    for (const p of ['secret.png', 'app/img/esc.png', '../secret.png', 'agents-workflow/office/config.json', '%2e%2e/secret.png']) {
      const r = await req(port, 'GET', `/media/file?path=${encodeURIComponent(p)}`, { headers: T });
      assert.ok([400, 404, 415].includes(r.status), `${p} → ${r.status}`);
    }
    assert.equal((await req(port, 'GET', '/media/', { headers: T })).status, 404, 'no listing');

    // DELETE
    assert.equal((await req(port, 'DELETE', `/api/uploads/${up.body.id}`)).status, 403);
    const del = await req(port, 'DELETE', `/api/uploads/${up.body.id}`, { headers: T });
    assert.deepEqual(del.body, { ok: true, deleted: true });
    assert.equal((await req(port, 'GET', up.body.url)).status, 404);
    assert.equal((await req(port, 'DELETE', '/api/uploads/..%2F..%2Fx', { headers: T })).status, 404);
  } finally {
    await srv.close();
    rm(parent);
  }
});

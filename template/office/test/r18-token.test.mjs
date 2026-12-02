// v1.7.1 (r18): the office token survives a restart (per workspace, server-private state dir, 0600) and
// `--rotate-token` mints a new one; a tab with a stale token gets a clear TH/EN message; the handoff source engine
// is never guessed; the hook's detached handoff refresh can be switched off (test flake). Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startServer } from '../server.mjs';
import { officeToken, TOKEN_RE } from '../lib/fullaccess.mjs';
import { CONTINUE_INSTRUCTION } from '../lib/continue.mjs';
import { previousSessionEngine, startContinuation } from '../bin/handoff.mjs';
import { OFFICE_DIR, tmpWorkspace, rm, waitFor, POSIX_ONLY } from './helpers.mjs';

const WEB = fileURLToPath(new URL('../web', import.meta.url));
const OK_LOGIN = () => ({ ok: true, message: 'test' });
const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const mode = (f) => fs.statSync(f).mode & 0o777;

// ---- 1. persistence -------------------------------------------------------------------------------------------
test('officeToken: same token across restarts, 0600 file in a 0700 dir; --rotate-token mints a new one', { skip: process.platform === 'win32' ? 'POSIX modes' : false }, () => {
  const base = tmp('office-tok-');
  const dir = path.join(base, 'office-state', 'abc');
  try {
    const a = officeToken(dir);
    assert.ok(TOKEN_RE.test(a.token));
    assert.deepEqual([a.persisted, a.rotated], [true, false]);
    assert.equal(mode(path.join(dir, 'token.json')), 0o600);
    assert.equal(mode(dir), 0o700);
    const b = officeToken(dir);
    assert.equal(b.token, a.token, 'a restart keeps the token');
    fs.chmodSync(path.join(dir, 'token.json'), 0o644);
    officeToken(dir);
    assert.equal(mode(path.join(dir, 'token.json')), 0o600, 'a loosened file is tightened again');
    const c = officeToken(dir, { rotate: true });
    assert.notEqual(c.token, a.token);
    assert.deepEqual([c.persisted, c.rotated], [true, true]);
    assert.equal(officeToken(dir).token, c.token, 'the rotated token is the one kept');
    assert.deepEqual(fs.readdirSync(dir), ['token.json'], 'no tmp files left behind');
  } finally {
    rm(base);
  }
});

test('officeToken: a state dir an agent could write (inside a write root) is never used → per-start token, nothing written', () => {
  const root = tmp('office-tok-ws-');
  const dir = path.join(root, '.state', 'x');
  try {
    const a = officeToken(dir, { writeRoots: [root] });
    const b = officeToken(dir, { writeRoots: [root] });
    assert.equal(a.persisted, false);
    assert.notEqual(a.token, b.token);
    assert.ok(!fs.existsSync(dir));
  } finally {
    rm(root);
  }
});

test('officeToken: a corrupt token file is replaced, not trusted', () => {
  const base = tmp('office-tok-');
  const dir = path.join(base, 's');
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'token.json'), JSON.stringify({ token: 'short' }));
    const a = officeToken(dir);
    assert.ok(TOKEN_RE.test(a.token));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'token.json'), 'utf8')).token, a.token);
  } finally {
    rm(base);
  }
});

const get = (port, p, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: p, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (c) => (body += c));
    res.on('end', () => resolve({ status: res.statusCode, body }));
  }).on('error', reject);
});
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));

test('server: a tab keeps working across a restart with the kept token; after a rotate the old token gets 403 X-Office-Token; the token is in no workspace file', async () => {
  const root = tmpWorkspace();
  const base = tmp('office-tok-');
  const dir = path.join(base, 'state');
  const opts = { workspace: root, port: 0, watchCodex: false, quiet: true, chatOptions: { loginCheck: OK_LOGIN, stateDir: path.join(base, 'chat-state') } };
  let srv = null;
  try {
    const t1 = officeToken(dir).token;
    srv = await startServer({ ...opts, token: t1 });
    assert.equal((await get(srv.port, '/api/chats', { 'x-office-token': t1 })).status, 200);
    await srv.close();
    // restart (same workspace) → same token → the tab's sessionStorage token still works
    srv = await startServer({ ...opts, token: officeToken(dir).token });
    assert.equal((await get(srv.port, '/api/chats', { 'x-office-token': t1 })).status, 200, 'old tab still authorised after restart');
    await srv.close();
    // rotate → the old tab is refused with the error data.js recognises; a reload gets the new token from the meta
    const t2 = officeToken(dir, { rotate: true }).token;
    srv = await startServer({ ...opts, token: t2 });
    const stale = await get(srv.port, '/api/chats', { 'x-office-token': t1 });
    assert.equal(stale.status, 403);
    assert.match(JSON.parse(stale.body).error, /X-Office-Token/);
    const page = await get(srv.port, '/');
    assert.ok(page.body.includes(`<meta name="office-token" content="${t2}">`));
    // Host check unchanged
    assert.equal((await get(srv.port, '/api/chats', { 'x-office-token': t2, host: 'evil.example:80' })).status, 403);
    await srv.close();
    srv = null;
    for (const f of walk(root)) {
      const text = fs.readFileSync(f, 'utf8');
      assert.ok(!text.includes(t1) && !text.includes(t2), `token leaked into ${path.relative(root, f)}`);
    }
  } finally {
    if (srv) await srv.close();
    rm(root);
    rm(base);
  }
});

test('server.mjs main: the token is not passed through env or argv to children (only startServer({ token }))', () => {
  const src = fs.readFileSync(path.join(OFFICE_DIR, 'server.mjs'), 'utf8');
  assert.ok(!/process\.env\.[A-Z_]*TOKEN\s*=/.test(src), 'no env export of the token');
  assert.ok(!/OFFICE_TOKEN/.test(src));
  for (const f of ['lib/chat.mjs', 'lib/bridge.mjs', 'bin/spawn.mjs', 'bin/ask.mjs']) {
    assert.ok(!/officeToken|token\.json/.test(fs.readFileSync(path.join(OFFICE_DIR, f), 'utf8')), `${f} must not read the office token`);
  }
});

// ---- 2. stale token in the browser ----------------------------------------------------------------------------
const loadData = (store, response) => {
  const window = { Office: { safeStorage: () => ({ get: (k) => store[k], set: (k, v) => (store[k] = v) }), t: (k) => k, errMsg: (e) => e.message }, location: { href: 'http://127.0.0.1/', search: '' }, addEventListener() {}, history: { replaceState() {} } };
  const fetch = async () => ({ ok: false, status: response.status, headers: { get: () => 'application/json' }, json: async () => response.body });
  const ctx = vm.createContext({ window, EventSource: class {}, URL, URLSearchParams, document: { querySelector: () => null }, fetch, setTimeout, clearTimeout, AbortController, encodeURIComponent });
  vm.runInContext(fs.readFileSync(path.join(WEB, 'data.js'), 'utf8'), ctx);
  return window.Office;
};

test('web: a 403 wrong-token while the tab has a token → STALE_TOKEN with the TH/EN restart message (not the raw server error)', async () => {
  const O = loadData({ 'office.token': 'old' }, { status: 403, body: { error: 'missing or wrong X-Office-Token' } });
  const src = O.createLiveSource();
  await assert.rejects(src.post('/api/chat', { message: 'x' }), (e) => e.code === 'STALE_TOKEN' && e.message === 'err.staleToken');
  await assert.rejects(src.getJSON('/api/chats'), (e) => e.code === 'STALE_TOKEN');
  // other 403s keep their own message
  const O2 = loadData({ 'office.token': 'old' }, { status: 403, body: { error: 'forbidden' } });
  await assert.rejects(O2.createLiveSource().post('/api/chat', {}), (e) => e.code !== 'STALE_TOKEN' && e.message === 'forbidden');
});

test('web: the reload meta token wins over an older sessionStorage token; i18n has the TH and EN banner', () => {
  const store = { 'office.token': 'old' };
  const window = { Office: { safeStorage: () => ({ get: (k) => store[k], set: (k, v) => (store[k] = v) }), t: (k) => k }, location: { href: 'http://127.0.0.1/', search: '' }, addEventListener() {}, history: { replaceState() {} } };
  const ctx = vm.createContext({ window, EventSource: class {}, URL, URLSearchParams, document: { querySelector: () => ({ content: 'new' }) }, fetch: async () => ({}), setTimeout, clearTimeout, AbortController, encodeURIComponent });
  vm.runInContext(fs.readFileSync(path.join(WEB, 'data.js'), 'utf8'), ctx);
  window.Office.captureToken();
  assert.equal(store['office.token'], 'new');
  const i18n = fs.readFileSync(path.join(WEB, 'i18n.js'), 'utf8');
  assert.match(i18n, /'err\.staleToken': 'office ถูกรีสตาร์ท\/เปลี่ยน token — เปิดลิงก์ใหม่จาก terminal หรือรัน aw office/);
  assert.match(i18n, /'err\.staleToken': 'The office restarted \/ its token changed — open the new link from the terminal or run aw office/);
  // the console clears the draft only after a successful post
  const cs = fs.readFileSync(path.join(WEB, 'console.js'), 'utf8');
  const sendFn = cs.slice(cs.indexOf('async function send(opts)'), cs.indexOf('async function sendText('));
  assert.ok(sendFn.indexOf("await source.post('/api/chat'") < sendFn.indexOf("input.value = ''"), 'draft cleared only after success');
  assert.match(sendFn, /err\.code === 'STALE_TOKEN' \? O\.errMsg\(err\)/);
});

// ---- 3. handoff source engine ---------------------------------------------------------------------------------
test('handoff: the source engine comes from the caller (OFFICE_ENGINE, CODEX_THREAD_ID, CLAUDECODE) or stays neutral', () => {
  const root = tmpWorkspace();
  try {
    assert.equal(previousSessionEngine(root, {}), null, 'bare terminal, no office session → unknown');
    assert.equal(previousSessionEngine(root, { CLAUDECODE: '1' }), 'claude');
    assert.equal(previousSessionEngine(root, { CODEX_THREAD_ID: 't-1' }), 'codex');
    assert.equal(previousSessionEngine(root, { OFFICE_ENGINE: 'claude', CODEX_THREAD_ID: 't-1' }), 'claude', 'office env first');
    const neutral = CONTINUE_INSTRUCTION(null, 'codex', { previous: null });
    assert.match(neutral, /^## Handoff: continue from the previous session — you are now running on codex/);
    assert.match(neutral, /- State: the previous session state is unknown/);
    assert.doesNotMatch(neutral, /previous (claude|codex) session/);
    assert.match(CONTINUE_INSTRUCTION('claude', 'codex', { previous: 'active' }), /the previous claude session is active/);
  } finally {
    rm(root);
  }
});

test('handoff continue from a bare terminal: prompt, event and task label say "previous session", never a guessed engine', () => {
  const root = tmpWorkspace();
  try {
    let input = '';
    let argv = null;
    const spawnImpl = (cmd, args) => {
      argv = args;
      return { stdin: { on() {}, end: (s) => (input = String(s)) }, on() {} };
    };
    startContinuation(root, { to: 'codex', role: 'phayu', from: null, spawnImpl });
    assert.match(input, /## Handoff: continue from the previous session — you are now running on codex/);
    assert.ok(argv.includes('handoff previous session→codex'));
    const evs = fs.readFileSync(path.join(root, '.office', 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const h = evs.find((e) => e.kind === 'handoff');
    assert.match(h.summary, /^handoff previous session → codex/);
  } finally {
    rm(root);
  }
});

// ---- 3. the hook's detached handoff refresh (production path still on) ---------------------------------------
test('claude-hook: Stop still refreshes handoff.md (detached) unless OFFICE_HOOK_HANDOFF=0', { skip: POSIX_ONLY }, async () => {
  const run = (root, extra) => {
    const env = { ...process.env, OFFICE_WORKSPACE: root, ...extra };
    for (const k of ['OFFICE_AGENT_ID', 'OFFICE_ROLE', 'OFFICE_SESSION_ID', 'OFFICE_BRIDGE_ROLE', 'OFFICE_HOOK_HANDOFF']) if (!(k in extra)) delete env[k];
    const r = spawnSync(process.execPath, [path.join(OFFICE_DIR, 'hooks', 'claude-hook.mjs')], { input: JSON.stringify({ session_id: 's-h', transcript_path: '/tmp/x.jsonl', cwd: root, hook_event_name: 'Stop', last_assistant_message: 'ok' }), env, encoding: 'utf8', timeout: 5000 });
    assert.equal(r.status, 0, r.stderr);
  };
  const off = tmpWorkspace();
  const on = tmpWorkspace();
  const handoff = (root) => path.join(root, '.office', 'context', 'handoff.md');
  try {
    run(off, { OFFICE_HOOK_HANDOFF: '0' });
    run(on, {});
    await waitFor(() => fs.existsSync(handoff(on)), 8000);
    await new Promise((r) => setTimeout(r, 300)); // let the detached child finish before cleanup
    assert.ok(!fs.existsSync(handoff(off)), 'switched off → no detached refresh');
  } finally {
    rm(off);
    rm(on);
  }
});

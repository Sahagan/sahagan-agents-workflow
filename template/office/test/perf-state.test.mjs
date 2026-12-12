// v2.0.1 — /api/state must stay fast and bounded on a HEAVY workspace (≈1300 tasks / ≈20k task-log rows, a big ledger,
// thousands of events, many sessions with long transcripts, a .code-workspace with ~45 project folders), the cache must
// notice a change, and the browser must never fall back to the demo because the server is slow. Synthetic data only.
// Thresholds are deliberately generous (CI on Windows): the bug was ~2 s PER REQUEST on a Mac, so ≥ 10x headroom still
// separates "fixed" from "regressed" without flaking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { startServer } from '../server.mjs';
import { createViewCache } from '../lib/viewcache.mjs';
import { OFFICE_DIR, rm, waitFor } from './helpers.mjs';
import { buildHeavyWorkspace } from './heavy-fixture.mjs';

const WEB = path.join(OFFICE_DIR, 'web');

const get = (port, p, { headers = {}, raw = false } = {}) =>
  new Promise((resolve, reject) => {
    const t0 = performance.now();
    const r = http.request({ host: '127.0.0.1', port, method: 'GET', path: p, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const wire = Buffer.concat(chunks);
        const body = res.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(wire) : wire;
        let j = null;
        try {
          j = JSON.parse(body.toString('utf8'));
        } catch {
          /* not json */
        }
        resolve({ status: res.statusCode, headers: res.headers, wire: wire.length, bytes: body.length, body: j, ms: performance.now() - t0, raw: raw ? body : null });
      });
    });
    r.on('error', reject);
    r.end();
  });
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

test('perf: /api/state on a heavy workspace — cold and warm are fast, the payload is bounded, gzip works', async () => {
  const fx = buildHeavyWorkspace({ transcripts: 25, transcriptKb: 300, treeDirs: 60 });
  let srv;
  try {
    assert.ok(fx.counts.taskRows >= 19000 && fx.counts.events >= 12000, 'the fixture really is heavy');
    srv = await startServer({ workspace: fx.root, port: 0, watchCodex: false, quiet: true, chatOptions: { home: fx.home } });
    const T = { 'x-office-token': srv.token };
    const cold = await get(srv.port, '/api/state');
    assert.equal(cold.status, 200);
    assert.ok(cold.ms < 5000, `cold /api/state ${Math.round(cold.ms)} ms`);
    const warm = [];
    for (let i = 0; i < 7; i++) warm.push((await get(srv.port, '/api/state')).ms);
    assert.ok(median(warm) < 600, `warm /api/state median ${Math.round(median(warm))} ms (${warm.map(Math.round)})`);
    // bounded: agents / timeline / feed windows, no per-role rule lists
    assert.ok(cold.bytes < 600 * 1024, `state payload ${Math.round(cold.bytes / 1024)} KB`);
    assert.ok(cold.body.agents.length <= 100 && cold.body.timeline.length <= 50);
    for (const a of cold.body.agents) assert.ok(a.feed.length <= 3);
    for (const r of cold.body.roles) {
      assert.ok(!('claudeDisallowed' in r.permissions.work) && !('claudeAllowed' in r.permissions.work), 'no rule lists (absolute paths) in the public state');
      assert.ok(['read-only', 'workspace-write'].includes(r.permissions.work.codexSandbox) || r.permissions.work.codexSandbox);
    }
    assert.equal(cold.body.folders.list.length, 46, 'workflow folder + 45 project folders');
    // gzip when the client accepts it
    const gz = await get(srv.port, '/api/state', { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.ok(gz.wire < gz.bytes / 3, `gzip ${gz.wire} < ${gz.bytes}/3`);
    assert.deepEqual(Object.keys(gz.body).sort(), Object.keys(cold.body).sort());
    const plain = await get(srv.port, '/api/state');
    assert.equal(plain.headers['content-encoding'], undefined);
    // tasks: derived once per file change, then served from the cached body
    const t1 = await get(srv.port, '/api/tasks', { headers: T });
    assert.equal(t1.status, 200);
    assert.ok(t1.body.tasks.length >= 1300);
    assert.ok(t1.ms < 5000, `cold /api/tasks ${Math.round(t1.ms)} ms`);
    const tw = [];
    for (let i = 0; i < 4; i++) tw.push((await get(srv.port, '/api/tasks', { headers: { ...T, 'accept-encoding': 'gzip' } })).ms);
    assert.ok(median(tw) < 1500, `warm /api/tasks median ${Math.round(median(tw))} ms`);
    const unchanged = await get(srv.port, `/api/tasks?since=${encodeURIComponent(t1.body.sig)}`, { headers: T });
    assert.equal(unchanged.body.unchanged, true);
    assert.ok(unchanged.bytes < 1024);
  } finally {
    await srv?.close();
    rm(fx.parent);
    rm(fx.home);
  }
});

test('cache: a config / persona / task-log / events change shows up immediately (the signature, not the TTL, invalidates)', async () => {
  const fx = buildHeavyWorkspace({ tasks: 30, events: 300, sessions: 5, ledgerRuns: 20, transcripts: 2, transcriptKb: 5, folders: 3, treeDirs: 2 });
  let srv;
  try {
    // a huge TTL: only the signature may refresh the static view
    srv = await startServer({ workspace: fx.root, port: 0, watchCodex: false, quiet: true, chatOptions: { home: fx.home, staticTtlMs: 3600000 } });
    const T = { 'x-office-token': srv.token };
    const s1 = (await get(srv.port, '/api/state')).body;
    assert.equal(s1.folders.list.length, 4);
    // 1. the .code-workspace changes
    const wsf = path.join(fx.parent, 'heavy.code-workspace');
    const ws = JSON.parse(fs.readFileSync(wsf, 'utf8'));
    fs.mkdirSync(path.join(fx.parent, 'proj-extra'));
    ws.folders.push({ path: 'proj-extra' });
    fs.writeFileSync(wsf, JSON.stringify(ws));
    fs.utimesSync(wsf, new Date(), new Date(Date.now() + 5000)); // coarse-mtime filesystems
    assert.equal((await get(srv.port, '/api/state')).body.folders.list.length, 5);
    // 2. office/config.json extraFolders
    const cfgf = path.join(fx.root, 'office', 'config.json');
    const extra = path.join(fx.parent, 'extra-read');
    fs.mkdirSync(extra);
    fs.writeFileSync(cfgf, JSON.stringify({ mode: 'viewer', extraFolders: [{ path: extra, mode: 'read' }] }));
    fs.utimesSync(cfgf, new Date(), new Date(Date.now() + 6000));
    assert.equal((await get(srv.port, '/api/state')).body.folders.extra.length, 1);
    // 3. a new persona file → a new role
    const before = (await get(srv.port, '/api/state')).body.roles.length;
    fs.writeFileSync(path.join(fx.root, 'persona', 'extra-helper.md'), '---\nname: Helper\nname_en: Helper\nrole: helper\noffice:\n  room: dev\n  permissions: dev\n---\nsynthetic persona\n');
    fs.utimesSync(path.join(fx.root, 'persona'), new Date(), new Date(Date.now() + 7000));
    assert.equal((await get(srv.port, '/api/state')).body.roles.length, before + 1, 'persona dir change is re-read');
    // 4. the task log grows → /api/tasks re-derives (new sig, the new task is there)
    const t1 = (await get(srv.port, '/api/tasks', { headers: T })).body;
    fs.appendFileSync(path.join(fx.root, 'projects', 'task-log.jsonl'), `${JSON.stringify({ taskId: 'NEW-1', agent: 'angpao', task: 'synthetic new task', status: 'pending', createdAt: '2026-12-01T00:00:00Z', createdBy: 'owner', priority: 'P1', updatedAt: '2026-12-01T00:00:00Z' })}\n`);
    const t2 = (await get(srv.port, '/api/tasks', { headers: T })).body;
    assert.notEqual(t2.sig, t1.sig);
    assert.ok(t2.tasks.some((t) => t.id === 'NEW-1') && !t1.tasks.some((t) => t.id === 'NEW-1'));
    // 5. events are tailed incrementally into the state
    fs.appendFileSync(path.join(fx.root, '.office', 'events.jsonl'), `${JSON.stringify({ v: 1, ts: new Date().toISOString(), id: 'evt_fresh', engine: 'claude', role: 'phayu', agentId: 'fresh-agent', sessionId: 'fresh-s', kind: 'tool_start', summary: 'synthetic fresh event', detail: {} })}\n`);
    await waitFor(async () => (await get(srv.port, '/api/state')).body.agents.some((a) => a.agentId === 'fresh-agent'), 5000);
  } finally {
    await srv?.close();
    rm(fx.parent);
    rm(fx.home);
  }
});

test('viewcache: sig change → sync recompute; ttl → stale value now, ONE background refresh; a throwing compute keeps the old value', () => {
  let n = 0;
  let sig = 'a';
  let t = 0;
  const later = [];
  const c = createViewCache({ compute: () => ++n, sig: () => sig, ttlMs: 100, now: () => t, defer: (f) => later.push(f) });
  assert.equal(c.get(), 1);
  assert.equal(c.get(), 1, 'same sig, fresh → cached');
  sig = 'b';
  assert.equal(c.get(), 2, 'sig changed → recomputed before answering');
  t = 500;
  assert.equal(c.get(), 2, 'expired → the stale value is returned …');
  assert.equal(c.get(), 2);
  assert.equal(later.length, 1, '… and only one refresh is queued');
  later.shift()();
  assert.equal(c.get(), 3);
  let k = 0;
  const bad = createViewCache({ compute: () => { if (k++ > 0) throw new Error('boom'); return 'v1'; }, sig: () => sig, ttlMs: 100, now: () => t, defer: (f) => f() });
  assert.equal(bad.get(), 'v1');
  sig = 'c';
  assert.equal(bad.get(), 'v1', 'compute threw → previous value kept');
  assert.throws(() => createViewCache({ compute: () => { throw new Error('first'); }, sig: () => '' }).get(), /first/);
});

// ---- client: a slow / failed /api/state never switches to the demo --------------------------------------------------
const loadData = ({ fetch, setTimeout: st = setTimeout, quiet = false }) => {
  class ES {
    static instances = [];
    constructor() {
      this.readyState = 0;
      this.handlers = {};
      ES.instances.push(this);
    }
    addEventListener(n, f) {
      this.handlers[n] = f;
    }
    removeEventListener() {}
    close() {}
  }
  const window = { Office: { safeStorage: () => ({ get: () => null, set() {} }), t: (k) => k }, location: { href: 'http://127.0.0.1/', search: '' }, addEventListener() {}, history: { replaceState() {} } };
  const ctx = vm.createContext({ window, EventSource: ES, URL, URLSearchParams, document: { querySelector: () => null }, fetch, setTimeout: st, clearTimeout, AbortController, encodeURIComponent, console: quiet ? { error() {} } : console });
  vm.runInContext(fs.readFileSync(path.join(WEB, 'data.js'), 'utf8'), ctx);
  return { O: window.Office, ES };
};
const handlersOf = () => {
  const log = { states: [], statuses: [] };
  return { log, h: { onState: (s) => log.states.push(s), onEvent() {}, onStatus: (m) => log.statuses.push(m) } };
};
const never = (_u, { signal }) => new Promise((_res, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
const FAST = { timeoutMs: 60, slowAfterMs: 20, backoffMs: [20, 20, 40] };

test('client: a /api/state that times out stays live ("slow"), retries with back-off and shows the state when it arrives — no demo', async () => {
  let calls = 0;
  const okRes = { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ agents: [{ agentId: 'a1' }] }) };
  const { O, ES } = loadData({ fetch: (u, o) => (++calls <= 2 ? never(u, o) : Promise.resolve(okRes)) });
  const { log, h } = handlersOf();
  const src = O.createLiveSource(FAST);
  await src.start(h); // resolves (a rejection would make app.js start the demo)
  assert.ok(log.statuses.includes('slow'), `statuses: ${log.statuses}`);
  assert.equal(log.states.length, 0, 'no state yet, and no demo');
  assert.equal(ES.instances.length, 1, 'the SSE stream is connected meanwhile');
  await waitFor(() => log.states.length === 1, 3000);
  assert.deepEqual(log.states[0].agents, [{ agentId: 'a1' }]);
  assert.ok(calls >= 3);
  const n = calls;
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(calls, n, 'retries stop once a state arrived');
  src.stop();
});

test('client: a network error / HTTP 5xx also retries instead of the demo; the first SSE state ends the retries', async () => {
  let calls = 0;
  const { O, ES } = loadData({ fetch: async () => { calls++; if (calls === 1) throw new TypeError('fetch failed'); return { ok: false, status: 503, headers: { get: () => 'text/plain' }, json: async () => ({}) }; } });
  const { log, h } = handlersOf();
  const src = O.createLiveSource(FAST);
  await src.start(h);
  assert.ok(log.statuses.includes('reconnecting') && !log.statuses.includes('mock'));
  await waitFor(() => calls >= 3, 2000);
  ES.instances[0].handlers.state({ data: JSON.stringify({ agents: [{ agentId: 'sse' }] }) });
  assert.equal(log.states.length, 1);
  const n = calls;
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(calls <= n + 1, 'no further fetch retries after the SSE state');
  src.stop();
});

test('client: only a server that is not an office server (404 / not JSON) rejects start() → demo; a good state is delivered at once', async () => {
  const notFound = loadData({ fetch: async () => ({ ok: false, status: 404, headers: { get: () => 'text/html' }, json: async () => ({}) }) });
  await assert.rejects(notFound.O.createLiveSource(FAST).start(handlersOf().h));
  const html = loadData({ fetch: async () => ({ ok: true, status: 200, headers: { get: () => 'text/html' }, json: async () => ({}) }) });
  await assert.rejects(html.O.createLiveSource(FAST).start(handlersOf().h));
  const good = loadData({ fetch: async () => ({ ok: true, status: 200, headers: { get: () => 'application/json; charset=utf-8' }, json: async () => ({ agents: [] }) }) });
  const { log, h } = handlersOf();
  const src = good.O.createLiveSource(FAST);
  await src.start(h);
  assert.equal(log.states.length, 1);
  assert.equal(log.statuses[0], 'connecting');
  src.stop();
  // a render error in the first state is not "no server"
  const bad = loadData({ quiet: true, fetch: async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}) }) });
  const src2 = bad.O.createLiveSource(FAST);
  await src2.start({ onState() { throw new Error('render bug'); }, onEvent() {}, onStatus() {} });
  src2.stop();
});

test('client: app.js shows the demo only for ?mock=1, file:, or a rejected start(); the 15 s timeout and panel status exist', () => {
  const app = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8');
  assert.match(app, /live\.start\(handlers\)\.catch\(\(\) => \{\s*live\.stop\(\);\s*startMock\('mock\.reason\.fail'\)/);
  const data = fs.readFileSync(path.join(WEB, 'data.js'), 'utf8');
  assert.match(data, /timeoutMs: 15000/);
  assert.match(fs.readFileSync(path.join(WEB, 'panel.js'), 'utf8'), /m === 'slow'/);
});

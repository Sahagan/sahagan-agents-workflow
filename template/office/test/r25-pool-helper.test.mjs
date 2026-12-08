// v1.9.0 — pool cat for unassigned helpers (UPDATE 4) + zombie pid reconciliation.
// Unassigned helpers (Claude Agent-tool subagents + Codex spawn_agent children with no matched role)
// must get a pool cat keyed by agentId via FNV-1a hash, NOT the matrix fallback (old blocky phayu).
// Zombie pid: a running agent whose pid is dead gets marked 'lost' in agents.json at next registry() call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { OFFICE_DIR, tmpWorkspace, rm } from './helpers.mjs';
import { startServer } from '../server.mjs';

const WEB = path.join(OFFICE_DIR, 'web');
const POOL_IDS = ['pool-cow', 'pool-orange', 'pool-tuxedo', 'pool-khaomanee', 'pool-siamese', 'pool-mainecoon'];

// Minimal vm context that lets sprites.js IIFE run without a browser.
function makeSpritesCtx() {
  const fakeCanvas = () => ({
    width: 32, height: 32,
    getContext: () => ({
      drawImage() {}, putImageData() {}, clearRect() {}, fillRect() {},
      get fillStyle() { return ''; }, set fillStyle(_v) {},
      getImageData: () => ({ data: new Uint8ClampedArray(4 * 32 * 32) }),
    }),
  });
  const manifest = {
    frame: { w: 32, h: 32 }, anchor: { x: 16, y: 30 }, scale: 3,
    characters: { phayu: { sheet: 'sprites/phayu.png', anims: { idle: { row: 0, frames: 2, fps: 4, loop: true } } } },
    pool: Object.fromEntries(POOL_IDS.map((id) => [id, { sheet: `sprites/${id}.png`, anims: { idle: { row: 0, frames: 2, fps: 4, loop: true } } }])),
    interactions: {},
  };
  function MockImage() {
    Object.defineProperty(this, 'src', {
      set(url) { Promise.resolve().then(() => { if (this.onload) this.onload(); }); },
      get() { return ''; },
    });
  }
  const ctx = {
    window: {},
    document: { createElement: (tag) => (tag === 'canvas' ? fakeCanvas() : {}) },
    console: { warn() {}, error() {} },
    setTimeout() {},
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(manifest) }),
  };
  ctx.window.window = ctx.window;
  ctx.window.console = ctx.console;
  ctx.window.fetch = ctx.fetch;
  ctx.Image = MockImage;
  ctx.window.Image = MockImage;
  vm.createContext(ctx);
  vm.runInContext(
    fs.readFileSync(path.join(WEB, 'sprites.js'), 'utf8').replace('(function () {', '(function () { const window = globalThis.window;'),
    ctx, { filename: 'sprites.js' },
  );
  return ctx.window.Office.Sheets;
}

// FNV-1a: must match sprites.js hash() — if the pool selection changes, this test catches it.
function fnv1a(str) {
  let h = 2166136261;
  for (const ch of String(str)) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  return h;
}
const expectedPool = (agentId) => POOL_IDS[fnv1a(agentId) % POOL_IDS.length];

// ---- 1. SH.ensureHelper exists and registers a spec keyed by agentId ----------------------------------------
test('SH.ensureHelper: Claude helper (unassigned, agentId) gets a pool cat spec registered under its agentId', () => {
  const SH = makeSpritesCtx();
  assert.equal(typeof SH.ensureHelper, 'function', 'SH.ensureHelper must be exported');

  const agentId = 'ac3fd4296fd6c61f0'; // synthetic Claude subagent id
  assert.ok(!SH.specs[agentId], 'no spec before ensureHelper');

  SH.ensureHelper(agentId);

  assert.ok(SH.specs[agentId], 'spec registered after ensureHelper');
  assert.equal(SH.specs[agentId].sprite.kind, 'generated', 'kind = generated (not builtin)');
  assert.ok(POOL_IDS.includes(SH.specs[agentId].sprite.id), 'sprite.id is a valid pool cat');
  assert.equal(SH.specs[agentId].sprite.id, expectedPool(agentId), 'pool cat chosen by FNV-1a hash of agentId');
});

// ---- 2. Codex helper: same mechanism, agentId='codex-<threadId>' -------------------------------------------
test('SH.ensureHelper: Codex helper (agentId=codex-<threadId>) gets a pool cat; engine badge is independent', () => {
  const SH = makeSpritesCtx();
  const codexId = 'codex-10000000-0000-4000-8000-000000000042'; // synthetic Codex thread id
  SH.ensureHelper(codexId);
  assert.ok(SH.specs[codexId], 'spec registered for Codex helper');
  assert.ok(POOL_IDS.includes(SH.specs[codexId].sprite.id), 'valid pool cat for Codex helper');
  assert.equal(SH.specs[codexId].sprite.id, expectedPool(codexId), 'FNV-1a is deterministic for Codex id');
});

// ---- 3. Same agentId always produces the same pool cat (idempotent) ----------------------------------------
test('SH.ensureHelper: calling twice with same agentId keeps the same pool cat (stable across renders)', () => {
  const SH = makeSpritesCtx();
  const id = 'helper-stable-abc987';
  SH.ensureHelper(id);
  const first = SH.specs[id].sprite.id;
  SH.ensureHelper(id); // second call: must not change the pool cat
  assert.equal(SH.specs[id].sprite.id, first, 'pool cat is stable (ensureRole is a no-op when sig unchanged)');
});

// ---- 4. Different agentIds producing different pool cats when hashes differ (coverage) ---------------------
test('SH.ensureHelper: two helpers with different hashes mod 6 get different pool cats', () => {
  // Find two ids whose expectedPool values differ — brute-force small search.
  let a = 'helper-0', b = 'helper-1', attempts = 0;
  while (expectedPool(a) === expectedPool(b) && attempts < 20) {
    attempts++;
    b = `helper-${attempts + 1}`;
  }
  if (expectedPool(a) === expectedPool(b)) return; // all ended up same (unlikely but skip gracefully)
  const SH = makeSpritesCtx();
  SH.ensureHelper(a);
  SH.ensureHelper(b);
  assert.notEqual(SH.specs[a].sprite.id, SH.specs[b].sprite.id, 'distinct agentIds with different hashes → different pool cats');
});

// ---- 5. ensureHelper with falsy agentId is a no-op ----------------------------------------------------------
test('SH.ensureHelper: falsy agentId (empty string, undefined) does not throw and registers nothing', () => {
  const SH = makeSpritesCtx();
  assert.doesNotThrow(() => SH.ensureHelper(''), 'empty string');
  assert.doesNotThrow(() => SH.ensureHelper(undefined), 'undefined');
  assert.ok(!SH.specs[''], 'no spec for empty string');
});

// ---- 6. office.js: no laptop carry drawing code (base packet) -----------------------------------------------
test('office.js: laptop carry prop drawing code is removed (base packet)', () => {
  const src = fs.readFileSync(path.join(WEB, 'office.js'), 'utf8');
  assert.ok(!src.includes('closed laptop held under an arm'), 'walking-laptop comment removed');
  assert.ok(!src.includes('working on a laptop: in the living room'), 'seated-laptop comment removed');
  assert.ok(!src.includes("fillRect(Math.round(c.x - 6), Math.round(c.y - 7)"), 'laptop base rect removed');
});

// ---- 7. office.js: drawCatInner uses sheetKey not role for sheet dispatch -----------------------------------
test('office.js: sheet dispatch uses c.sheetKey / this.sheetKey (not c.role / this.role)', () => {
  const src = fs.readFileSync(path.join(WEB, 'office.js'), 'utf8');
  // These patterns must NOT appear — role-based sheet dispatch is the bug being fixed
  assert.ok(!src.includes('useSheet(c.role)'), 'no useSheet(c.role) in render');
  assert.ok(!src.includes('SH.anim(c.role,'), 'no SH.anim(c.role) in render');
  assert.ok(!src.includes('SH.drawCat(g, c.role,'), 'no SH.drawCat(g, c.role) in render');
  // sheetKey-based dispatch must be present
  assert.ok(src.includes('useSheet(c.sheetKey)'), 'useSheet(c.sheetKey) in drawCatInner');
  assert.ok(src.includes('SH.anim(c.sheetKey,'), 'SH.anim(c.sheetKey) in drawCatInner');
  assert.ok(src.includes('SH.drawCat(g, c.sheetKey,'), 'SH.drawCat(g, c.sheetKey) in drawCatInner');
  // _scheduleExit must be present (UPDATE 3)
  assert.ok(src.includes('_scheduleExit'), '_scheduleExit method is defined');
});

// ---- 8. server: zombie pid → agent marked 'lost' in agents.json at next registry() call --------------------
test('server: running agent with dead pid gets marked lost in agents.json (zombie reconciliation)', async () => {
  // Spawn a process, let it exit — its pid is now dead.
  const child = spawnSync(process.execPath, ['-e', ''], { timeout: 2000 });
  const deadPid = child.pid;
  assert.ok(typeof deadPid === 'number' && deadPid > 0, 'got a real pid');

  const root = tmpWorkspace();
  try {
    const agentsPath = path.join(root, '.office', 'agents.json');
    fs.mkdirSync(path.dirname(agentsPath), { recursive: true });
    fs.writeFileSync(agentsPath, JSON.stringify({
      'zombie-agent-1': { agentId: 'zombie-agent-1', role: 'phayu', engine: 'claude', status: 'running', pid: deadPid, startedAt: new Date().toISOString() },
    }));

    const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
    try {
      // GET /api/state triggers snapshot() → registry() → zombie reconciliation → writes agents.json
      await new Promise((resolve) => {
        const r = http.request(
          { host: '127.0.0.1', port: srv.port, method: 'GET', path: '/api/state', headers: { host: `127.0.0.1:${srv.port}` } },
          (res) => { res.resume(); res.on('end', resolve); },
        );
        r.on('error', resolve);
        r.end();
      });

      const updated = JSON.parse(fs.readFileSync(agentsPath, 'utf8'));
      assert.equal(updated['zombie-agent-1'].status, 'lost', 'dead-pid running agent → status=lost written back');
    } finally {
      await srv.close();
    }
  } finally {
    rm(root);
  }
});

// v1.9.0 — sprite sheet isolation + Codex surface source fixes.
// RC1: ChatGPT desktop app sessions (source='codex') were excluded from auto-admission as angpao.
// RC2: a single character-sheet 404 killed Promise.all → SH.failed=true, every cat showed matrix sprites.
// RC3: before SH.ready, drawAvatar and drawCatInner fell back to matrix sprites (old look flash).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { OFFICE_DIR, tmpWorkspace, rm } from './helpers.mjs';
import { codexSource } from '../lib/source.mjs';
import { createCodexWatcher } from '../lib/codex-watch.mjs';
import { readEvents } from '../lib/events.mjs';

const WEB = path.join(OFFICE_DIR, 'web');

// ---- 1. Source classification ----------------------------------------------------------------------------------
test('source: unknown Codex originator (ChatGPT desktop app) classified as "codex"', () => {
  assert.equal(codexSource({}), 'codex', 'no fields → codex');
  assert.equal(codexSource({ originator: 'chatgpt_desktop' }), 'codex', 'chatgpt_desktop → codex');
  assert.equal(codexSource({ originator: 'codex_desktop', source: 'desktop' }), 'codex', 'unknown source → codex fallback');
  // known surfaces still classify correctly
  assert.equal(codexSource({ originator: 'codex_vscode' }), 'vscode');
  assert.equal(codexSource({ source: 'exec' }), 'cli');
  assert.equal(codexSource({ originator: 'codex_cli_rs' }), 'cli');
});

// ---- 2. ChatGPT desktop app: source detection and admission contract -------------------------------------------
// The ChatGPT desktop app likely uses SQLite (not JSONL rollouts) so the rollout watcher cannot see it.
// If it somehow does write rollout files, its originator is unknown → codexSource returns 'codex'.
// Design decision: 'codex' source is NOT auto-admitted from rollouts (requires notify hook or chats.json)
// to avoid falsely promoting unattributed sessions (codex exec workers etc.). The notify hook path
// (external=true) works for any source including 'codex', and is the right path for desktop-app integration.
test('codex-watch: source=codex workspace session NOT auto-admitted (needs notify hook or chats.json)', () => {
  const root = tmpWorkspace();
  const sessionsDir = path.join(root, 'sessions');
  const now = new Date();
  const dir = path.join(
    sessionsDir,
    String(now.getFullYear()),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  );
  fs.mkdirSync(dir, { recursive: true });
  try {
    const id = '10000000-0000-4000-8000-000000000001';
    const stamp = (type, payload) => JSON.stringify({ type, timestamp: new Date().toISOString(), payload }) + '\n';
    // No originator, no source field → codexSource returns 'codex' (ChatGPT desktop app pattern)
    fs.writeFileSync(path.join(dir, `rollout-${id}.jsonl`), stamp('session_meta', { id, cwd: root }));

    const watcher = createCodexWatcher(root, { sessionsDir });
    watcher.tick();

    // source='codex' sessions are intentionally not auto-admitted from rollout watching
    assert.deepEqual(readEvents(root), [], 'no events: source=codex is not in the auto-admit whitelist');
  } finally {
    rm(root);
  }
});

// ---- 3. Per-sheet failure isolation ----------------------------------------------------------------------------
test('sprite sheets: a 404 on one character sheet leaves the others loaded (SH.ready=true, no global fallback)', async () => {
  const retries = [];
  const fakeDocCanvas = () => ({
    width: 32, height: 32,
    getContext: () => ({
      drawImage() {}, putImageData() {}, clearRect() {}, fillRect() {},
      get fillStyle() { return ''; }, set fillStyle(_v) {},
      getImageData: () => ({ data: new Uint8ClampedArray(4 * 32 * 32) }),
    }),
  });
  const manifest = {
    frame: { w: 32, h: 32 }, anchor: { x: 16, y: 30 }, scale: 3,
    characters: {
      angpao: { sheet: 'sprites/angpao.png', anims: { idle: { row: 0, frames: 2, fps: 4, loop: true } } },
      phayu:  { sheet: 'sprites/phayu.png',  anims: { idle: { row: 0, frames: 2, fps: 4, loop: true } } },
    },
    pool: {}, interactions: {},
  };
  const ctx = {
    window: {},
    document: { createElement: (tag) => (tag === 'canvas' ? fakeDocCanvas() : {}) },
    console: { warn() {} },
    setTimeout: (fn, ms) => retries.push({ fn, ms }),
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve(manifest) }),
  };
  ctx.window.window = ctx.window;
  ctx.window.console = ctx.console;
  ctx.window.fetch = ctx.fetch;
  // Mock Image: angpao.png fails (microtask, not setTimeout so our setTimeout mock stays clean)
  function MockImage() {
    Object.defineProperty(this, 'src', {
      set(url) {
        this._url = url;
        const me = this;
        Promise.resolve().then(() => {
          if (url.includes('angpao')) { if (me.onerror) me.onerror(new Error('404')); }
          else { if (me.onload) me.onload(); }
        });
      },
      get() { return this._url; },
    });
  }
  ctx.Image = MockImage;
  ctx.window.Image = MockImage;
  vm.createContext(ctx);
  vm.runInContext(
    fs.readFileSync(path.join(WEB, 'sprites.js'), 'utf8').replace('(function () {', '(function () { const window = globalThis.window;'),
    ctx, { filename: 'sprites.js' },
  );
  const { Sheets: SH } = ctx.window.Office;

  await SH.load();

  assert.equal(SH.ready, true, 'SH.ready after partial failure');
  assert.equal(SH.failed, false, 'SH.failed stays false (only angpao missing)');
  assert.ok(SH.img.phayu, 'phayu sheet loaded');
  assert.ok(!SH.img.angpao, 'angpao sheet not loaded (failed)');
  assert.ok(retries.some((r) => r.ms === 10000), 'angpao retry scheduled in 10 s');
});

// ---- 4. Pre-ready draw suppression -----------------------------------------------------------------------------
test('drawAvatar: returns without drawing while sheets are still loading (SH.ready=false, SH.failed=false)', async () => {
  let draws = 0;
  const fakeCanvas = {
    width: 32, height: 32,
    getContext: () => ({
      clearRect() {},
      get imageSmoothingEnabled() { return false; },
      set imageSmoothingEnabled(_v) {},
      drawImage() { draws++; },
      fillRect() { draws++; },
      save() {}, restore() {}, scale() {},
    }),
  };
  const fakeDocCanvas = () => ({
    width: 32, height: 32,
    getContext: () => ({
      drawImage() {}, putImageData() {}, clearRect() {}, fillRect() {},
      get fillStyle() { return ''; }, set fillStyle(_v) {},
      getImageData: () => ({ data: new Uint8ClampedArray(0) }),
    }),
  });
  const ctx = {
    window: {},
    document: { createElement: (tag) => (tag === 'canvas' ? fakeDocCanvas() : {}) },
    console: { warn() {} },
    setTimeout() {},
    fetch: () => new Promise(() => {}), // never resolves → SH stays loading
  };
  ctx.window.window = ctx.window;
  ctx.window.console = ctx.console;
  ctx.window.fetch = ctx.fetch;
  function MockImage() {
    Object.defineProperty(this, 'src', { set() {}, get() { return ''; } });
  }
  ctx.Image = MockImage;
  ctx.window.Image = MockImage;
  vm.createContext(ctx);
  vm.runInContext(
    fs.readFileSync(path.join(WEB, 'sprites.js'), 'utf8').replace('(function () {', '(function () { const window = globalThis.window;'),
    ctx, { filename: 'sprites.js' },
  );
  const { Sheets: SH, Sprites: S } = ctx.window.Office;

  SH.load(); // starts but fetch never resolves → SH.ready=false, SH.failed=false
  await Promise.resolve(); // flush microtasks: fetch is in-flight but not settled

  assert.equal(SH.ready, false);
  assert.equal(SH.failed, false);
  S.drawAvatar(fakeCanvas, 'angpao', { anim: 'idle' });
  assert.equal(draws, 0, 'nothing drawn on the canvas while sheets are loading');
});

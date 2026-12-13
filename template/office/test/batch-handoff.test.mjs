// An open batch (task_log.py batch) is named in the handoff and in the continue instruction, so the other runtime adopts it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openBatches, buildHandoff } from '../lib/handoff.mjs';
import { CONTINUE_INSTRUCTION } from '../lib/continue.mjs';
import { reduce } from '../lib/reducer.mjs';

test('openBatches lists active / paused batches (id, status, size, owner runtime) and skips done and junk files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-bh-'));
  try {
    const dir = path.join(root, '.aw', 'state', 'batches');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'BATCH-1.json'), JSON.stringify({ id: 'BATCH-1', status: 'active', runtime: 'claude', items: ['A-1', 'A-2'] }));
    fs.writeFileSync(path.join(dir, 'BATCH-2.json'), JSON.stringify({ id: 'BATCH-2', status: 'active', paused: 'no_progress', runtime: 'codex', items: ['A-3'] }));
    fs.writeFileSync(path.join(dir, 'BATCH-3.json'), JSON.stringify({ id: 'BATCH-3', status: 'done', runtime: 'codex', items: ['A-4'] }));
    fs.writeFileSync(path.join(dir, 'bad.json'), '{nope');
    const lines = openBatches(root);
    assert.equal(lines.length, 2);
    assert.match(lines[0], /BATCH-1 \(active, 2 item\(s\), owner claude\)/);
    assert.match(lines[1], /BATCH-2 \(active\/no_progress/);
    const md = buildHandoff({ events: [], state: reduce([], { now: Date.now(), registry: {} }), batches: lines, root });
    assert.match(md, /batch adopt --batch/);
    assert.match(md, /BATCH-1/);
    assert.equal(openBatches(path.join(root, 'nowhere')).length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the continue instruction tells the new runtime to adopt an open batch', () => {
  assert.match(CONTINUE_INSTRUCTION('claude', 'codex', { previous: 'active' }), /batch adopt --batch/);
});

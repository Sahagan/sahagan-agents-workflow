// v1.7.0 — Codex image generation → the office media store → the chat (and the parent chat of a bridge ask).
// Synthetic images only (png-fixture.mjs); thread ids are made-up UUIDs.
//
// DROPPED (createChatManager removed with console mode):
//   'codex console chat: a generated image of THIS thread → media event (standard and full), no names in events'
//   'server: an image from a bridge ask shows in the ORIGINAL (asking) chat, with a working signed URL; not twice'
//   'claude chat: an EXISTING workspace image / a screenshot saved by Bash is shown when the reply names it; /tmp is not'
//   'dedupe: the same unchanged image is shown once; rewritten under the same name it is shown again'
//
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCodexImageLine, threadIdFromStderr, isThreadImagePath, collectGenerated, officeGeneratedDir, generatedRoot } from '../lib/codex-images.mjs';
import { bridgeView, generatedMedia } from '../lib/bridge.mjs';
import { imagesOf } from '../bin/ask.mjs';
import { buildContext, IMAGES_NOTE, IMAGE_DELEGATION_NOTE } from '../lib/engines.mjs';
import { cleanUploads } from '../lib/media.mjs';
import { solidPng } from './png-fixture.mjs';
import { rm } from './helpers.mjs';

const PNG = solidPng(8, 6, [255, 128, 0]);
const PNG2 = solidPng(4, 4, [0, 200, 50]);
const THREAD = '01a234fa-0000-7000-8000-00000000abcd';
const OTHER = '01a234fa-0000-7000-8000-00000000ffff';
const mode = (f) => fs.statSync(f).mode & 0o777;
const GEN_RE = /^agents-workflow\/\.office\/generated\/[a-z]{20}\.png$/;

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
  const failed = JSON.parse(ROLLOUT_FIXTURE);
  failed.payload.item.status = 'failed';
  assert.equal(parseCodexImageLine(JSON.stringify(failed)), null);
  assert.equal(parseCodexImageLine(JSON.stringify({ type: 'thread.started', thread_id: '../../etc' })), null);
  assert.equal(parseCodexImageLine('not json'), null);
  assert.equal(threadIdFromStderr(STDERR_FIXTURE), THREAD);
  assert.equal(threadIdFromStderr('no header here'), null);
  assert.equal(threadIdFromStderr(`${'x'.repeat(5000)}\nsession id: ${THREAD}`), null, 'only the first 4 KB');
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
    putGenerated(codexHome, THREAD, 'exec-2.png', Buffer.from('<html><script>x</script></html> not a png at all'));
    putGenerated(codexHome, THREAD, 'big.png', Buffer.concat([PNG, Buffer.alloc(4096)]));
    const old = putGenerated(codexHome, THREAD, 'old.png', PNG2);
    const past = (Date.now() - 3600 * 1000) / 1000;
    fs.utimesSync(old, past, past);
    putGenerated(codexHome, OTHER, 'exec-9.png', PNG2);
    const got = collectGenerated(root, THREAD, { codexHome, sinceMs: Date.now() - 60000, maxBytes: PNG.length + 100 });
    assert.equal(got.length, 1);
    const [m] = got;
    assert.match(m.rel, GEN_RE);
    assert.equal(path.dirname(m.abs), officeGeneratedDir(root));
    assert.deepEqual(fs.readFileSync(m.abs), PNG);
    assert.equal(mode(m.abs), 0o600);
    assert.equal(mode(officeGeneratedDir(root)), 0o700);
    assert.ok(!m.rel.includes(THREAD) && !m.rel.includes('exec'), 'no thread id / Codex file name in the stored path');
    const again = collectGenerated(root, THREAD, { codexHome, sinceMs: Date.now() - 60000, maxBytes: PNG.length + 100 });
    assert.deepEqual(again.map((x) => x.abs), [m.abs]);
    assert.equal(fs.readdirSync(officeGeneratedDir(root)).length, 1);
    assert.deepEqual(collectGenerated(root, '01a234fa-0000-7000-8000-000000000000', { codexHome }), []);
    assert.deepEqual(collectGenerated(root, '../generated_images', { codexHome }), []);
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
    const elsewhere = path.join(parent, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, 'x.png'), PNG2);
    fs.symlinkSync(elsewhere, path.join(generatedRoot(codexHome), OTHER));
    assert.deepEqual(collectGenerated(root, OTHER, { codexHome }), []);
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
    putGenerated(codexHome, OTHER, 'exec-2.png', PNG2);
    writeBridgeRun(root, { runId: 'run_a' });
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
    assert.deepEqual(generatedMedia(root, { provider: 'claude', runId: 'x', startedAt: 1, finished: {} }, { codexHome }), []);
    assert.deepEqual(imagesOf(root, a), [path.join(parent, a.media[0].path)]);
  } finally {
    rm(parent);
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

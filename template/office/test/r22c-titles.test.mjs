// r22c — internal tags never become a session title, even when the 140-char event summary cut the closing tag off
// (Claude Code 2.1.333 sends a <task-notification> UserPromptSubmit when a background subagent finishes); absolute paths
// never reach a title; "/tmp …" / "$HOME …" are real prompts; short Thai prompts count; Codex thread names come from
// $CODEX_HOME/session_index.jsonl. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { OFFICE_DIR, viewerWorkspace, rm, ev, readJsonl } from './helpers.mjs';
import { reduce } from '../lib/reducer.mjs';
import { externalSessions, readThreads, getThread } from '../lib/threads.mjs';
import { promptTitle, isAck, isCommandPrompt, isInternalPrompt, pickTitle } from '../lib/title.mjs';
import { summarize } from '../lib/redact.mjs';
import { officePaths } from '../lib/paths.mjs';
import { createCodexWatcher, readSessionIndex } from '../lib/codex-watch.mjs';

const T0 = Date.parse('2026-12-02T06:00:00.000Z');
const at = (x) => new Date(T0 + x).toISOString();
const S1 = '44444444-4444-4444-8444-444444444444';
const OUT = '/private/tmp/claude-000/-synthetic-workspace/44444444-4444-4444-8444-444444444444/tasks/a06925a022e82580a.output';
const NOTIFY = `<task-notification>\n<task-id>a06925a022e82580a</task-id>\n<tool-use-id>toolu_01SyntheticSyntheticSynth</tool-use-id>\n<output-file>${OUT}</output-file>\n<status>completed</status>\n<summary>Agent "Explore the repo" completed</summary>\n</task-notification>\nRead the output file to retrieve the result: ${OUT}`;
const LEAK = /toolu_|a06925a022e82580a|output-file|task-notification|\/private\/|\.output/;

test('r22c (a): a prompt that STARTS with an internal tag is never a title — closed, cut off at 140 chars, or bare', () => {
  assert.ok(NOTIFY.length > 140);
  const cut = summarize(NOTIFY); // what the prompt event stores
  assert.ok(!cut.includes('</task-notification>'), 'the closing tag is really cut off');
  for (const t of [NOTIFY, cut, '<task-notification><task-id>x', '<system-reminder>unclosed reminder text that goes on',
    '  <command-name>/x</command-name>', '<local-command-stdout>output', '<user-prompt-submit-hook>blocked', '<ide_selection>some code']) {
    assert.ok(isInternalPrompt(t) || isCommandPrompt(t), JSON.stringify(t));
    assert.equal(promptTitle(t), null, JSON.stringify(t));
  }
  // an internal block cut off mid-prompt is dropped too; the user's own words before it survive
  assert.equal(promptTitle(`วางแผน sprint ถัดไป <system-reminder>secret ${OUT}`), 'วางแผน sprint ถัดไป');
  assert.equal(pickTitle({ latest: [cut, 'รีวิว PR หน้า login'] }), 'รีวิว PR หน้า login');
});

test('r22c (b, c): reducer — an old truncated <task-notification> event (no hook title) keeps the real title and task', () => {
  const evs = [
    ev('prompt', { ts: at(0), role: 'angpao', agentId: S1, sessionId: S1, source: 'cli', summary: 'สำรวจ repo แล้วสรุป architecture' }),
    ev('prompt', { ts: at(1000), role: 'angpao', agentId: S1, sessionId: S1, source: 'cli', summary: summarize(NOTIFY) }),
  ];
  const r = reduce(evs, { now: T0 + 2000 });
  const a = r.agents.find((x) => x.agentId === S1);
  assert.equal(a.liveTitle, 'สำรวจ repo แล้วสรุป architecture');
  assert.equal(a.task, 'สำรวจ repo แล้วสรุป architecture', 'the notification is not the task (drawer tooltip)');
  const s = externalSessions(r.agents, { now: T0 + 2000 })[0];
  assert.equal(s.titleFull, 'สำรวจ repo แล้วสรุป architecture');
  assert.ok(!LEAK.test(s.title + s.titleFull));
  // a session whose only prompt was the notification has no title (the UI's date title), never the ids
  const only = externalSessions(reduce([evs[1]], { now: T0 + 2000 }).agents, { now: T0 + 2000 })[0];
  assert.equal(only.title, '');
});

test('r22c (b, c): hook end-to-end — a >140-char <task-notification> prompt never reaches the title, tooltip or task', () => {
  const root = viewerWorkspace();
  const HOOK = path.join(OFFICE_DIR, 'hooks', 'claude-hook.mjs');
  const run = (prompt) => {
    const p = { session_id: S1, transcript_path: '/tmp/x.jsonl', cwd: root, hook_event_name: 'UserPromptSubmit', prompt };
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(p), env: { ...process.env, OFFICE_WORKSPACE: root, OFFICE_HOOK_HANDOFF: '0' }, encoding: 'utf8', timeout: 5000 });
    assert.equal(r.status, 0, r.stderr);
  };
  try {
    run('สำรวจ repo แล้วสรุป architecture ให้หน่อย');
    run(NOTIFY);
    const events = readJsonl(officePaths(root).events).filter((e) => e.kind === 'prompt');
    assert.equal(events.length, 2);
    assert.equal(events[0].detail.title, 'สำรวจ repo แล้วสรุป architecture ให้หน่อย', 'the hook titles from the full prompt');
    assert.equal(events[1].detail.title, '', 'the notification gives no title');
    assert.equal(events[1].detail.internal, true);
    const rec = getThread(root, 'claude', S1);
    assert.equal(rec.latestTitle, 'สำรวจ repo แล้วสรุป architecture ให้หน่อย');
    const r = reduce(readJsonl(officePaths(root).events), { now: Date.now() });
    const s = externalSessions(r.agents, { now: Date.now(), threads: readThreads(root) })[0];
    assert.equal(s.titleFull, 'สำรวจ repo แล้วสรุป architecture ให้หน่อย');
    const a = r.agents.find((x) => x.agentId === S1 || x.sessionId === s.sessionId);
    assert.ok(!LEAK.test([s.title, s.titleFull, a.task, a.liveTitle, rec.title, rec.latestTitle].join(' ')));
  } finally {
    rm(root);
  }
});

test('r22c: absolute paths never reach a title (home / output folders become …/<name>)', () => {
  const t = promptTitle('ช่วยดูไฟล์ /Users/someone/project/src/app.ts หน่อย');
  assert.equal(t, 'ช่วยดูไฟล์ …/app.ts หน่อย');
  assert.ok(!/\/Users\/|\/private\//.test(pickTitle({ explicit: [`Review ${OUT}`] })));
});

test('r22c: "/tmp …" and "$HOME …" are real prompts; slash commands and $skills are still commands', () => {
  for (const t of ['/tmp ช่วยดูไฟล์นี้หน่อย', '$HOME ไม่ถูก set ในเครื่อง', '/Users/x/app/a.ts แก้ตรงนี้', '/var/log เต็มแล้ว ช่วยดู']) {
    assert.ok(!isCommandPrompt(t), JSON.stringify(t));
    assert.ok(promptTitle(t), JSON.stringify(t));
  }
  for (const t of ['/session-start', '/review 123', '/plugin:do-thing args', '$session-start', '$code-review now', '/clear']) {
    assert.ok(isCommandPrompt(t), JSON.stringify(t));
    assert.equal(promptTitle(t), null, JSON.stringify(t));
  }
});

test('r22c: short but meaningful (Thai-aware) prompts are titles; acknowledgements are not', () => {
  for (const t of ['แก้ bug', 'fix bug', 'แก้บั๊กหน้า', 'ทำ test']) assert.ok(promptTitle(t), JSON.stringify(t));
  for (const t of ['ok', 'ลุยต่อ', 'เป็นไงบ้าง', 'ได้', 'โอเค', 'do it', 'ok go', 'ได้เลยครับ']) {
    assert.equal(promptTitle(t), null, JSON.stringify(t));
  }
  assert.ok(isAck('โอเค') && isAck('ได้'));
});

test('r22c: Codex thread names come from $CODEX_HOME/session_index.jsonl (the last line for an id wins)', () => {
  const root = viewerWorkspace();
  try {
    const codexHome = path.join(root, 'codex-home');
    const now = new Date();
    const day = [String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')];
    const dir = path.join(codexHome, 'sessions', ...day);
    fs.mkdirSync(dir, { recursive: true });
    const T = '50000000-0000-4000-8000-000000000001';
    const stamp = (type, payload) => JSON.stringify({ type, timestamp: new Date().toISOString(), payload }) + '\n';
    fs.writeFileSync(path.join(dir, `rollout-synthetic-${T}.jsonl`),
      stamp('session_meta', { id: T, cwd: root, originator: 'codex_vscode', source: 'vscode' }) +
      stamp('event_msg', { type: 'user_message', message: 'ออกแบบหน้า report รายเดือน' }));
    const index = path.join(codexHome, 'session_index.jsonl');
    const watcher = createCodexWatcher(root, { sessionsDir: path.join(codexHome, 'sessions') });
    watcher.tick();
    assert.equal(getThread(root, 'codex', T)?.threadName, undefined, 'no index → no name');
    fs.writeFileSync(index, [
      { id: T, thread_name: 'Old name', updated_at: at(0) },
      { id: '60000000-0000-4000-8000-000000000009', thread_name: 'Not ours', updated_at: at(0) },
      'not json',
      { id: T, thread_name: 'Report redesign', updated_at: at(1000) },
    ].map((o) => (typeof o === 'string' ? o : JSON.stringify(o))).join('\n') + '\n');
    assert.equal(readSessionIndex(index).get(T), 'Report redesign');
    watcher.tick();
    assert.equal(getThread(root, 'codex', T).threadName, 'Report redesign');
    assert.equal(getThread(root, 'codex', '60000000-0000-4000-8000-000000000009'), null, 'threads we do not follow are ignored');
    const r = reduce(readJsonl(officePaths(root).events), { now: Date.now() });
    const s = externalSessions(r.agents, { now: Date.now(), threads: readThreads(root) }).find((x) => x.engine === 'codex');
    assert.equal(s.title, 'Report redesign', 'the thread name beats the latest prompt');
  } finally {
    rm(root);
  }
});

// v1.8.1 — session titles show what the session is doing NOW (lib/title.mjs): the latest meaningful prompt, never a
// slash command / skill body, stable on acknowledgements, PDPA-redacted, ~28 chars on the label with the full text kept
// for the tooltip; an explicit title (office session title, Codex thread name, transcript summary) wins. Synthetic data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { OFFICE_DIR, viewerWorkspace, rm, ev } from './helpers.mjs';
import { reduce } from '../lib/reducer.mjs';
import { externalSessions, registerThread, readThreads, getThread, threadKey } from '../lib/threads.mjs';
import { peekTitles } from '../lib/transcript.mjs';
import { promptTitle, isAck, isCommandPrompt, cleanTitle, pickTitle } from '../lib/title.mjs';
import { titleFromMessage } from '../lib/chat.mjs';

const T0 = Date.parse('2026-12-02T06:00:00.000Z');
const at = (x) => new Date(T0 + x).toISOString();
const S1 = '33333333-3333-4333-8333-333333333333';
const SKILL_BODY = 'Base directory for this skill: /synthetic/.claude/skills/session-start\n\n# ขั้นตอน\n1. โหลดกฎทีม';
const CMD = '<command-message>session-start</command-message>\n<command-name>/session-start</command-name>';

const session = (prompts, { titles, threads, now = T0 + 60_000 } = {}) => {
  const evs = prompts.map((p, i) => ev('prompt', { ts: at(i * 1000), role: 'angpao', agentId: S1, sessionId: S1, source: 'cli', summary: p }));
  const r = reduce(evs, { now });
  return externalSessions(r.agents, { now, idleMs: 20 * 60_000, titles, threads })[0];
};

test('title rules: slash commands, skill bodies and system reminders are never a title', () => {
  for (const t of ['/session-start', '/session-end quick', CMD, SKILL_BODY, '$session-start', '<system-reminder>internal</system-reminder>']) {
    assert.equal(promptTitle(t), null, JSON.stringify(t));
  }
  assert.ok(isCommandPrompt(CMD) && isCommandPrompt(SKILL_BODY) && isCommandPrompt('/session-start'));
  assert.ok(!isCommandPrompt('$100 budget for the ads plan'), 'a dollar amount is not a Codex skill');
  assert.ok(!isCommandPrompt('fix …/src/a.ts'));
  // Claude Code's ai-title of a skill-first session names the command → not usable
  assert.equal(cleanTitle('ขั้นตอน /session-start'), null);
  assert.equal(cleanTitle('Session plan for export CSV'), 'Session plan for export CSV');
  // an office session (lib/chat.mjs) is never named by a skill body or an acknowledgement either
  assert.equal(titleFromMessage(SKILL_BODY), null);
  assert.equal(titleFromMessage('ลุยต่อครับ'), null);
  assert.equal(titleFromMessage('Fix the login page'), 'Fix the login page');
});

test('title rules: acknowledgements and status pings keep the previous title', () => {
  for (const t of ['ok', 'OK!', 'ลุยต่อ', 'ลุยต่อครับ', 'เป็นไงบ้าง', 'เป็นไงบ้าง?', 'ทำต่อเลยนะครับ', 'ok go ahead', 'yes please', 'ขอบคุณครับ 🙏', 'ได้ ลุยต่อ', 'lgtm', 'ok, continue please']) {
    assert.ok(isAck(t), JSON.stringify(t));
    assert.equal(promptTitle(t), null, JSON.stringify(t));
  }
  for (const t of ['ok fix the login bug next', 'ไม่ ใช้ postgres แทน mongo', 'now add tests for the parser']) assert.ok(promptTitle(t), JSON.stringify(t));
  assert.equal(promptTitle('do it'), null, 'very short (< 8 chars, < 5 letters) keeps the previous title');
});

test('skill-first session: no title from /session-start (or its ai-title); the next real prompt names it', () => {
  const ai = { ai: 'ขั้นตอน /session-start' };
  let s = session(['/session-start'], { titles: new Map([[`ext-claude-${S1}`, ai]]) });
  assert.equal(s.title, '', 'falls back to the UI date title, never "ขั้นตอน /session-start"');
  s = session(['/session-start', 'วางแผนฟีเจอร์ export CSV ให้ทีมขาย'], { titles: new Map([[`ext-claude-${S1}`, ai]]) });
  assert.equal(s.titleFull, 'วางแผนฟีเจอร์ export CSV ให้ทีมขาย');
  // a usable ai-title is only a fallback when no prompt names the session
  s = session(['/session-start'], { titles: new Map([[`ext-claude-${S1}`, { ai: 'Dark mode plan' }]]) });
  assert.equal(s.title, 'Dark mode plan');
});

test('the title follows the latest meaningful prompt; acknowledgements do not replace it', () => {
  const steps = [
    ['/session-start', ''],
    ['วางแผนฟีเจอร์ export CSV ให้ทีมขาย', 'วางแผนฟีเจอร์ export CSV ให้ทีมขาย'],
    ['ok', 'วางแผนฟีเจอร์ export CSV ให้ทีมขาย'],
    ['ลุยต่อ', 'วางแผนฟีเจอร์ export CSV ให้ทีมขาย'],
    ['เป็นไงบ้าง', 'วางแผนฟีเจอร์ export CSV ให้ทีมขาย'],
    ['รีวิว PR หน้า login แล้วเขียน test', 'รีวิว PR หน้า login แล้วเขียน test'],
    ['/session-end', 'รีวิว PR หน้า login แล้วเขียน test'],
  ];
  const prompts = [];
  for (const [p, want] of steps) {
    prompts.push(p);
    assert.equal(session(prompts).titleFull, want, `after ${JSON.stringify(p)}`);
  }
});

test('the title is redacted and cut to ~28 chars on the label; the full text stays in the tooltip', () => {
  const s = session(['ช่วยโทรหาลูกค้า 0812345678 หรือส่งเมล test@example.com เรื่องสรุปยอดเดือนนี้']);
  assert.ok(!/0812345678|test@example\.com/.test(s.title + s.titleFull), 'PDPA redactor ran');
  assert.ok(s.titleFull.includes('[phone]') && s.titleFull.includes('[email]'));
  assert.equal(s.title.length, 28);
  assert.ok(s.title.endsWith('…'));
  assert.ok(s.titleFull.startsWith(s.title.slice(0, -1)));
  // the extra title text never reaches the public agent state
  const r = reduce([ev('prompt', { ts: at(0), role: 'angpao', agentId: S1, sessionId: S1, summary: 'Ship the quarterly report' })], { now: T0 + 1000 });
  assert.equal(r.agents[0].liveTitle, 'Ship the quarterly report'); // server.mjs drops it from /api/state (lite) and /api/agent
});

test('an explicit title wins: a transcript summary / custom title and a Codex thread name beat the latest prompt', () => {
  const later = ['/session-start', 'รีวิว PR หน้า login แล้วเขียน test'];
  assert.equal(session(later, { titles: new Map([[`ext-claude-${S1}`, { explicit: 'Release checklist', ai: 'ขั้นตอน /session-start' }]]) }).title, 'Release checklist');
  assert.equal(session(later, { titles: new Map([[`ext-claude-${S1}`, 'Release checklist']]) }).title, 'Release checklist', 'a plain string is explicit');
  assert.equal(pickTitle({ explicit: [null, 'Named'], latest: ['real prompt text here'] }), 'Named');
  // Codex: the latest UserMessage display item (thread index) — and the thread name wins over it
  const T = 'cdx-thread-0001';
  const root = viewerWorkspace();
  try {
    registerThread(root, { engine: 'codex', threadId: T, title: '$session-start', latestTitle: '$session-start' });
    assert.equal(getThread(root, 'codex', T).title, undefined, 'a skill invocation never sets the title');
    registerThread(root, { engine: 'codex', threadId: T, title: 'ออกแบบหน้า report รายเดือน', latestTitle: 'ออกแบบหน้า report รายเดือน' });
    registerThread(root, { engine: 'codex', threadId: T, title: 'ok', latestTitle: 'ok' });
    registerThread(root, { engine: 'codex', threadId: T, title: 'แก้ bug หน้า login ด่วน', latestTitle: 'แก้ bug หน้า login ด่วน' });
    let rec = getThread(root, 'codex', T);
    assert.deepEqual([rec.title, rec.latestTitle], ['ออกแบบหน้า report รายเดือน', 'แก้ bug หน้า login ด่วน'], 'first kept, latest follows, ack ignored');
    const codexAgents = () => reduce([ev('session_start', { ts: at(0), engine: 'codex', role: 'angpao', agentId: `codex-${T}`, sessionId: T })], { now: T0 + 1000 }).agents;
    const ses = () => externalSessions(codexAgents(), { now: T0 + 1000, threads: readThreads(root) })[0];
    assert.equal(ses().titleFull, 'แก้ bug หน้า login ด่วน');
    registerThread(root, { engine: 'codex', threadId: T, threadName: 'Report redesign' });
    assert.equal(ses().title, 'Report redesign');
    rec = readThreads(root).get(threadKey('codex', T));
    assert.equal(rec.threadName, 'Report redesign');
  } finally {
    rm(root);
  }
});

test('transcript hints: ai-title is a fallback, summary / custom-title are explicit (Claude Code 2.1.x writes only ai-title)', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-r22t-home-')));
  try {
    const dir = path.join(home, '.claude', 'projects', '-synthetic-workflow');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${S1}.jsonl`);
    const rows = [{ type: 'user', message: { role: 'user', content: '/session-start' } }, { type: 'ai-title', aiTitle: 'ขั้นตอน /session-start' }];
    fs.writeFileSync(file, rows.map((o) => JSON.stringify({ sessionId: S1, ...o })).join('\n') + '\n');
    const rec = { engine: 'claude', threadId: S1, transcriptPath: file };
    assert.deepEqual(peekTitles(rec, { home }), { explicit: null, ai: 'ขั้นตอน /session-start' });
    fs.appendFileSync(file, JSON.stringify({ type: 'summary', summary: 'Release checklist', leafUuid: 'x' }) + '\n');
    assert.deepEqual(peekTitles(rec, { home }), { explicit: 'Release checklist', ai: 'ขั้นตอน /session-start' });
  } finally {
    rm(home);
  }
});

test('hook → thread index: /session-start then a real prompt then "ok" → title = the real prompt, kept', () => {
  const root = viewerWorkspace();
  const HOOK = path.join(OFFICE_DIR, 'hooks', 'claude-hook.mjs');
  const run = (p) => {
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(p), env: { ...process.env, OFFICE_WORKSPACE: root, OFFICE_HOOK_HANDOFF: '0' }, encoding: 'utf8', timeout: 5000 });
    assert.equal(r.status, 0, r.stderr);
  };
  try {
    const base = { session_id: S1, transcript_path: '/tmp/x.jsonl', cwd: root, hook_event_name: 'UserPromptSubmit' };
    run({ ...base, prompt: '/session-start' });
    assert.equal(getThread(root, 'claude', S1).title, undefined);
    run({ ...base, prompt: 'วางแผน sprint ถัดไปของทีม data' });
    run({ ...base, prompt: 'ok' });
    const rec = getThread(root, 'claude', S1);
    assert.deepEqual([rec.title, rec.latestTitle], ['วางแผน sprint ถัดไปของทีม data', 'วางแผน sprint ถัดไปของทีม data']);
  } finally {
    rm(root);
  }
});

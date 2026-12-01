// Final2 QA ❌2: the Claude usage gauge from stream-json `rate_limit_event` (console chat + spawn), persisted in
// .office/cache/limits.json so it survives a restart; the statusline stays a second source (newest wins).
// Fixture: a sanitized real line (Claude Code 2.1.333) — uuid / session_id replaced, numbers kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpWorkspace, rm } from './helpers.mjs';
import { fromClaudeRateLimitEvent, fromClaudeStatusline, recordLimit, mergePersistedLimits, claudeLimitFromLog } from '../lib/limits.mjs';
import { parseStreamLine } from '../lib/chat.mjs';
import { readEvents } from '../lib/events.mjs';
import { reduce } from '../lib/reducer.mjs';

const FIXTURE = '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1796146800,"rateLimitType":"five_hour","overageStatus":"rejected","overageDisabledReason":"out_of_credits","isUsingOverage":false,"unifiedWindows":{"five_hour":{"utilization":0.43,"resetsAt":1796146800,"status":"allowed"},"seven_day":{"utilization":0.29,"resetsAt":1796562000,"status":"allowed"}}},"uuid":"00000000-0000-4000-8000-000000000000","session_id":"00000000-0000-4000-8000-000000000001"}';
const withInfo = (patch) => {
  const o = JSON.parse(FIXTURE);
  Object.assign(o.rate_limit_info, patch);
  return o;
};

test('rate_limit_event → limit: 5h + 7d windows, % and ISO reset, source stream', () => {
  const l = fromClaudeRateLimitEvent(JSON.parse(FIXTURE));
  assert.equal(l.engine, 'claude');
  assert.equal(l.source, 'stream');
  assert.equal(l.level, 'ok');
  assert.equal(l.usedPercent, 43);
  assert.equal(l.resetAt, new Date(1796146800 * 1000).toISOString());
  assert.deepEqual(l.windows, {
    fiveHour: { usedPercent: 43, resetAt: new Date(1796146800 * 1000).toISOString() },
    sevenDay: { usedPercent: 29, resetAt: new Date(1796562000 * 1000).toISOString() },
  });
});

test('rate_limit_event levels: warn ≥ 80% (either window), hit when status is not allowed', () => {
  const warn = withInfo({ unifiedWindows: { five_hour: { utilization: 0.8, resetsAt: 1796146800, status: 'allowed' }, seven_day: { utilization: 0.1, resetsAt: 1796562000, status: 'allowed' } } });
  assert.equal(fromClaudeRateLimitEvent(warn).level, 'warn');
  assert.equal(fromClaudeRateLimitEvent(warn).usedPercent, 80);
  const weekly = withInfo({ unifiedWindows: { five_hour: { utilization: 0.1, resetsAt: 1796146800, status: 'allowed' }, seven_day: { utilization: 0.91, resetsAt: 1796562000, status: 'allowed' } } });
  assert.equal(fromClaudeRateLimitEvent(weekly).level, 'warn', 'the 7-day window warns too');
  assert.equal(fromClaudeRateLimitEvent(withInfo({ status: 'allowed_warning' })).level, 'warn');
  assert.equal(fromClaudeRateLimitEvent(withInfo({ status: 'rejected' })).level, 'hit');
  assert.equal(fromClaudeRateLimitEvent({ type: 'assistant' }), null);
  assert.equal(fromClaudeRateLimitEvent({ type: 'rate_limit_event' }), null);
});

test('console stream: parseStreamLine(claude) yields a limit event', () => {
  const evs = parseStreamLine('claude', FIXTURE, '/tmp');
  assert.equal(evs.length, 1);
  assert.equal(evs[0].type, 'limit');
  assert.equal(evs[0].limit.usedPercent, 43);
  assert.deepEqual(parseStreamLine('codex', FIXTURE, '/tmp'), [], 'codex lines are not parsed as Claude limits');
});

test('recordLimit persists the last value (survives restart); newest source wins; reset passed → ok', () => {
  const root = tmpWorkspace();
  try {
    const stream = fromClaudeRateLimitEvent(JSON.parse(FIXTURE));
    assert.ok(recordLimit(stream, { role: 'angpao' }, root), 'first value writes an event');
    const ev = readEvents(root).find((e) => e.kind === 'limit');
    assert.deepEqual(ev.detail.windows, stream.windows);
    // "restart": a fresh reduce of the events + the persisted cache
    const now = Date.parse('2026-12-01T17:00:00Z');
    const fresh = mergePersistedLimits(reduce(readEvents(root), { now }).limits, root, now);
    assert.equal(fresh.claude.usedPercent, 43);
    assert.equal(fresh.claude.windows.sevenDay.usedPercent, 29);
    // even with the events gone (compacted), the cache alone keeps the gauge
    const empty = mergePersistedLimits(reduce([], { now }).limits, root, now);
    assert.equal(empty.claude.usedPercent, 43);
    assert.equal(empty.claude.source, 'stream');
    // the statusline (another source) arrives later with a small change: deduped event, but the newest value wins
    const sl = fromClaudeStatusline({ rate_limits: { five_hour: { used_percentage: 45, resets_at: 1796146800 }, seven_day: { used_percentage: 30, resets_at: 1796562000 } } });
    assert.equal(recordLimit(sl, {}, root), null, 'below the 5-point change threshold: no new event');
    const after = mergePersistedLimits(reduce(readEvents(root), { now }).limits, root, now);
    assert.equal(after.claude.usedPercent, 45);
    assert.equal(after.claude.source, 'statusline');
    assert.equal(after.claude.windows.sevenDay.usedPercent, 30);
    // after the reset time the gauge is no longer shown as used
    const later = mergePersistedLimits(reduce([], { now: Date.parse('2027-01-01T00:00:00Z') }).limits, root, Date.parse('2027-01-01T00:00:00Z'));
    assert.equal(later.claude.usedPercent, null);
  } finally {
    rm(root);
  }
});

test('spawn path: the last rate_limit_event in a stream-json log', () => {
  const root = tmpWorkspace();
  try {
    const log = path.join(root, 'run.log');
    const second = JSON.stringify(withInfo({ unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: 1796146800, status: 'allowed' } } }));
    fs.writeFileSync(log, ['{"type":"system","subtype":"init"}', FIXTURE, 'not json', second, '{"type":"result","subtype":"success"}', ''].join('\n'));
    const l = claudeLimitFromLog(log);
    assert.equal(l.usedPercent, 50);
    assert.equal(l.windows.sevenDay, null);
    fs.writeFileSync(log, '{"type":"result","result":"x"}\n');
    assert.equal(claudeLimitFromLog(log), null, '--output-format json: no stream, no value');
  } finally {
    rm(root);
  }
});

// v1.7.1 field fix: the console chat must not jump to the bottom while the reader is scrolled up.
// web/chatscroll.js holds the follow / hold-place decision as pure functions (DOM-less).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = process.env.OFFICE_WEB || fileURLToPath(new URL('../web', import.meta.url));
const require = createRequire(import.meta.url);
const CS = require(path.join(WEB, 'chatscroll.js'));

const at = (scrollTop, scrollHeight = 2000, clientHeight = 500) => ({ scrollTop, scrollHeight, clientHeight });
const BOTTOM = 1500;
const run = (s, ...evs) => evs.reduce((acc, ev) => {
  const r = CS.step(acc.state, ev);
  return { state: r.state, actions: [...acc.actions, r.action] };
}, { state: s, actions: [] });

test('near bottom: exact, within 48px, and further up', () => {
  assert.equal(CS.nearBottom(at(BOTTOM)), true);
  assert.equal(CS.nearBottom(at(BOTTOM - 40)), true);
  assert.equal(CS.nearBottom(at(BOTTOM - 200)), false);
  assert.equal(CS.gap(at(BOTTOM + 10)), 0); // overscroll never goes negative
});

test('scrolling up is intent to read, even inside the near zone; scrolling down to the bottom resumes', () => {
  assert.equal(CS.nextStick(BOTTOM, at(BOTTOM - 20)), false);
  assert.equal(CS.nextStick(BOTTOM - 200, at(BOTTOM - 30)), true); // came down into the near zone
  assert.equal(CS.nextStick(BOTTOM - 200, at(BOTTOM)), true);
  assert.equal(CS.nextStick(null, at(BOTTOM - 300)), false);
});

test('owner bug: scrolled up + new reply → hold the place, raise the pill with a count', () => {
  const r = run({ stick: true, unread: 0, pill: false },
    { type: 'scroll', prevTop: BOTTOM, metrics: at(600) },
    { type: 'content', items: [{ type: 'assistant' }], grew: true },
    { type: 'content', items: [], grew: true }, // more streamed words: no extra count
    { type: 'content', items: [{ type: 'tool' }] }, // a tool row shows the pill but is not a "message"
    { type: 'content', items: [{ type: 'assistant' }, { type: 'error' }] });
  assert.deepEqual(r.actions, ['none', 'keep', 'keep', 'keep', 'keep']);
  assert.deepEqual(r.state, { stick: false, unread: 3, pill: true });
});

test('at the bottom: every kind of new content follows', () => {
  const r = run(undefined,
    { type: 'content', items: [{ type: 'assistant' }] },
    { type: 'content', items: [], grew: true },
    { type: 'content', items: [{ type: 'tool' }] });
  assert.deepEqual(r.actions, ['bottom', 'bottom', 'bottom']);
  assert.deepEqual(r.state, { stick: true, unread: 0, pill: false });
});

test('a re-render while scrolled up (language switch, queued bubble redraw) keeps the place without a pill', () => {
  const r = run({ stick: false, unread: 0, pill: false }, { type: 'content' });
  assert.deepEqual(r.actions, ['keep']);
  assert.equal(r.state.pill, false);
});

test('programmatic scrolls never flip stick', () => {
  const up = { stick: false, unread: 2, pill: true };
  assert.deepEqual(CS.step(up, { type: 'scroll', programmatic: true, prevTop: 0, metrics: at(BOTTOM) }).state, up);
  const down = { stick: true, unread: 0, pill: false };
  assert.deepEqual(CS.step(down, { type: 'scroll', programmatic: true, prevTop: BOTTOM, metrics: at(100) }).state, down);
});

test('the reader scrolling back to the bottom hides the pill and resets the count', () => {
  const r = run({ stick: false, unread: 4, pill: true }, { type: 'scroll', prevTop: 800, metrics: at(BOTTOM) });
  assert.deepEqual(r.state, { stick: true, unread: 0, pill: false });
});

test('forced jumps (own send, open / switch chat, the pill) always go to the bottom and clear the pill', () => {
  const r = CS.step({ stick: false, unread: 5, pill: true }, { type: 'force' });
  assert.equal(r.action, 'bottom');
  assert.deepEqual(r.state, { stick: true, unread: 0, pill: false });
});

test('wheel-up intent stops following before its scroll event lands', () => {
  const r = run(undefined, { type: 'intent', up: true }, { type: 'content', items: [{ type: 'assistant' }], grew: true });
  assert.deepEqual(r.actions, ['none', 'keep']);
  assert.equal(r.state.unread, 1);
});

test('countsAsMessage: replies, media, files, cards and errors — not tool / start / done / notes', () => {
  for (const t of ['assistant', 'user', 'media', 'file', 'access', 'proposal', 'error']) assert.equal(CS.countsAsMessage({ type: t }), true, t);
  for (const t of ['tool', 'start', 'done', 'risk', 'note']) assert.equal(CS.countsAsMessage({ type: t }), false, t);
});

// r17b ❌ fix: the server emits SSE 'queue' BEFORE it answers the POST → the own send finds its bubble drawn already
test('own send while the chat runs: the queue event arrives before the POST reply → still a forced jump', () => {
  // 1) SSE 'queue' (not own, not drawn yet, first sight) → appended under the follow rules (reader scrolled up: held + pill)
  assert.equal(CS.queuedPlan({ own: false, drawn: false, isNew: true }), 'append');
  const held = run({ stick: false, unread: 0, pill: false }, { type: 'content', items: [{ type: 'user' }] });
  assert.deepEqual(held.actions, ['keep']);
  // 2) the POST reply (own, bubble already drawn, not new) → force: jump to the bottom and clear the pill
  assert.equal(CS.queuedPlan({ own: true, drawn: true, isNew: false }), 'force');
  const r = CS.step(held.state, { type: 'force' });
  assert.equal(r.action, 'bottom');
  assert.deepEqual(r.state, { stick: true, unread: 0, pill: false });
  // reply first (the old order) still forces; later state changes of the same bubble redraw in place
  assert.equal(CS.queuedPlan({ own: true, drawn: false, isNew: true }), 'force');
  assert.equal(CS.queuedPlan({ own: false, drawn: true, isNew: false }), 'redraw');
  assert.equal(CS.queuedPlan({ own: false, drawn: false, isNew: false }), 'none');
  // and console.js really routes upsertQueued through it, with the force branch jumping
  const src = fs.readFileSync(path.join(WEB, 'console.js'), 'utf8');
  const body = src.slice(src.indexOf('function upsertQueued('), src.indexOf('function findQNode('));
  assert.match(body, /CS\.queuedPlan\(\{ own: !!extra, drawn: !!node, isNew \}\)/);
  assert.match(body, /if \(plan === 'force'\) \{[\s\S]*?scrollEnd\(\);\n\s*\} else if \(plan === 'redraw'\)/);
});

// static guard: every console render path goes through follow()/appendItems(); scrollEnd() stays for forced cases only
test('console.js: scrollEnd() is called only from forced paths', () => {
  const src = fs.readFileSync(path.join(WEB, 'console.js'), 'utf8');
  const calls = [...src.matchAll(/\bscrollEnd\((true)?\);/g)].length;
  // renderTranscript (open / switch), own send ×2 (direct + queued), the pill
  assert.equal(calls, 4);
  assert.doesNotMatch(src, /\bstick\b\s*=/); // the old free-standing flag is gone (state lives in follow$)
  assert.match(fs.readFileSync(path.join(WEB, 'index.html'), 'utf8'), /<script src="chatscroll\.js"><\/script>\s*<script src="console\.js">/);
});

/* Agent Office — chat scroll follow rules (pure, DOM-less: shared by console.js and test/chatscroll.test.mjs).
 * A chat log follows new content only while the reader is at (or near) the bottom. Reading further up keeps
 * the reader's place; new content then raises a "New messages (N)" pill instead of yanking the log down. */
(function (root) {
  'use strict';
  const NEAR = 48; // px from the bottom that still counts as "at the bottom"
  const EXACT = 2; // px: sub-pixel rounding at the very bottom

  /** distance from the bottom of a scroll box ({scrollTop, scrollHeight, clientHeight}) */
  const gap = (m) => Math.max(0, m.scrollHeight - m.scrollTop - m.clientHeight);
  const nearBottom = (m, near) => gap(m) < (near == null ? NEAR : near);

  /** after a user scroll: does the log keep following? Scrolling up is intent to read → stop following at once
   *  (even inside the near zone); scrolling down into the near zone resumes it. */
  function nextStick(prevTop, m, near) {
    if (gap(m) < EXACT) return true;
    if (prevTop != null && m.scrollTop < prevTop) return false;
    return nearBottom(m, near);
  }

  /** items that count as a new "message" for the pill (tool rows, start/done lines and notes don't) */
  const MESSAGE_TYPES = ['assistant', 'user', 'media', 'file', 'access', 'proposal', 'error'];
  const countsAsMessage = (it) => !!(it && MESSAGE_TYPES.includes(it.type));

  /** the follow state machine: {stick, unread, pill} × event → {state, action}
   *  events: {type:'scroll', prevTop, metrics, programmatic} · {type:'content', items:[...], grew} · {type:'force'}
 *          · {type:'intent', up} (wheel up / PageUp before the scroll lands)
   *  actions: 'none' · 'bottom' (scroll to the end) · 'keep' (hold the reader's anchor) */
  function step(s, ev) {
    const st = Object.assign({ stick: true, unread: 0, pill: false }, s);
    if (ev.type === 'force') return { state: { stick: true, unread: 0, pill: false }, action: 'bottom' };
    // the reader asks to go up (wheel up, PageUp/↑/Home) — stop following *before* the scroll event lands,
    // so a streaming delta in the same frame cannot pull them back down
    if (ev.type === 'intent') return { state: ev.up ? Object.assign(st, { stick: false }) : st, action: 'none' };
    if (ev.type === 'scroll') {
      if (ev.programmatic) return { state: st, action: 'none' }; // our own scrolls never flip "stick"
      const stick = nextStick(ev.prevTop, ev.metrics);
      return { state: stick ? { stick, unread: 0, pill: false } : Object.assign(st, { stick }), action: 'none' };
    }
    if (ev.type === 'content') {
      if (st.stick) return { state: st, action: 'bottom' };
      const items = ev.items || [];
      const n = items.filter(countsAsMessage).length;
      // a pure re-render (no new items, nothing grew at the end) keeps the place without raising the pill;
      // a streaming reply that keeps growing below raises it even before it counts as a new message
      if (!items.length && !ev.grew) return { state: st, action: 'keep' };
      return { state: Object.assign(st, { pill: true, unread: st.unread + n }), action: 'keep' };
    }
    return { state: st, action: 'none' };
  }

  /** a queued-message bubble update (POST reply, SSE 'queue', GET /api/chats) → what the log does:
   *  own: the human's own send (the POST reply) · drawn: a bubble for this id is already in the log · isNew: first sight.
   *  The server emits SSE 'queue' BEFORE it answers the POST, so the own send often finds its bubble already drawn —
   *  it must still force the jump. → 'force' (draw / redraw + jump) · 'redraw' (in place, hold the place) ·
   *  'append' (follow rules) · 'none' */
  function queuedPlan(o) {
    if (o.own) return 'force';
    if (o.drawn) return 'redraw';
    return o.isNew ? 'append' : 'none';
  }

  const api = { NEAR, gap, nearBottom, nextStick, countsAsMessage, step, queuedPlan };
  if (root && root.Office) root.Office.ChatScroll = api;
  else if (root) (root.Office = root.Office || {}).ChatScroll = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);

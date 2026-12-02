/* Agent Office — r19 TRANSCRIPT READER (viewer mode, read-only): clicking a cat shows what THAT session / agent did —
 * user prompts, assistant text (markdown as text nodes), tool calls with short args + ✓/✕, subagent spawns, images.
 * Data: GET /api/transcript?agent=|session=[&before=<byte>] (token) for pages; new items ride the tab's EXISTING
 * /api/events stream (`hello` gives this tab's client id → POST /api/transcript/watch → `transcript` events): no extra
 * EventSource. Older content loads on scroll-up; following new content uses the r17 scroll rules (O.ChatScroll). */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});
  const $ = (id) => document.getElementById(id);
  const el = O.el;

  let source = null;
  let cur = null; // { target: {agent?|session?}, key, start, end, ino, hasMore, items: [], byRef: Map, loading, follow }
  let offTranscript = null;
  let offHello = null;
  let gen = 0;

  const query = (t) => (t.session ? 'session=' + encodeURIComponent(t.session) : 'agent=' + encodeURIComponent(t.agent));
  const sameTarget = (a, b) => !!a && !!b && a.agent === b.agent && a.session === b.session;

  function note(text) {
    const n = $('drReaderNote');
    n.hidden = !text;
    n.textContent = text || '';
  }
  /* r19 polish (ติ่มซำ): a chat-like log — the prompt as a right bubble ("คุณ"), the reply as a left bubble under the
   * cat's name, every run of tool calls folded into ONE collapsible row ("เครื่องมือ 4 ครั้ง · ล่าสุด Bash npm test ✓"),
   * a subagent spawn as its own pill (who was called), images in a frame that opens the lightbox. */
  const whoName = () => (cur && cur.target && cur.target.role ? O.roleName(cur.target.role) : O.t('rd.assistant'));
  function itemNode(it) {
    if (it.kind === 'user') {
      return el('li', { class: 'rd-item rd-user', dataset: { id: it.id, kind: 'user' } },
        el('span', { class: 'rd-who', text: O.t('rd.you') }),
        el('div', { class: 'rd-bubble' }, el('p', { class: 'rd-text', text: it.text })));
    }
    if (it.kind === 'assistant') {
      const body = el('div', { class: 'rd-md' });
      O.renderMarkdown(body, it.text, { maxLines: 400 });
      return el('li', { class: 'rd-item rd-assistant', dataset: { id: it.id, kind: 'assistant' } },
        el('span', { class: 'rd-who', text: whoName() }),
        el('div', { class: 'rd-bubble' }, body));
    }
    if (it.kind === 'spawn') {
      const ok = it.ok === true ? 'ok' : it.ok === false ? 'fail' : '';
      return el('li', { class: 'rd-item rd-spawn', dataset: { id: it.id, kind: 'spawn', ok, ref: it.ref || '' } },
        el('span', { class: 'rd-spawn-icon', 'aria-hidden': 'true' }, O.icon('start', 10)),
        el('span', { class: 'rd-spawn-lbl', text: O.t('rd.spawn') }),
        it.args ? el('span', { class: 'rd-tool-args', title: it.args, text: it.args }) : null,
        el('span', { class: 'dr-ok rd-ok', dataset: { ok }, text: ok === 'ok' ? '✓' : ok === 'fail' ? '✕' : '' }));
    }
    if (it.kind === 'tool') {
      const ok = it.ok === true ? 'ok' : it.ok === false ? 'fail' : '';
      return el('li', { class: 'rd-tool', dataset: { id: it.id, kind: 'tool', ok, ref: it.ref || '' } },
        el('code', { class: 'rd-tool-name', text: it.tool || '' }),
        it.args ? el('span', { class: 'rd-tool-args', title: it.args, text: it.args }) : null,
        el('span', { class: 'dr-ok rd-ok', dataset: { ok }, 'aria-label': ok === 'ok' ? O.t('rd.ok') : ok === 'fail' ? O.t('rd.fail1') : O.t('rd.running'), text: ok === 'ok' ? '✓' : ok === 'fail' ? '✕' : '…' }));
    }
    if (it.kind === 'image') {
      if (!it.url) return el('li', { class: 'rd-item rd-image', dataset: { id: it.id, kind: 'image' } }, el('span', { class: 'rd-image-gone muted', text: O.t('rd.imageGone') }));
      const btn = el('button', { type: 'button', class: 'rd-image-btn', 'aria-label': O.t('rd.imageOpen') }, el('img', { src: it.url, alt: O.t('rd.image'), loading: 'lazy' }));
      btn.addEventListener('click', () => O.Media && O.Media.open && O.Media.open({ url: it.url, path: it.path || '', name: it.name || O.t('rd.image') }, btn));
      return el('li', { class: 'rd-item rd-image', dataset: { id: it.id, kind: 'image' } }, el('span', { class: 'rd-who', text: whoName() }), btn);
    }
    if (it.kind === 'note') return el('li', { class: 'rd-item rd-note muted', dataset: { id: it.id, kind: 'note' }, text: O.t('rd.compacted') });
    return null;
  }
  /** a folded run of tool calls: <details> with a one-line summary (count, the latest call, ✓ / ✕ tally) */
  function toolGroup() {
    const ol = el('ol', { class: 'rd-tools-list' });
    const sum = el('summary', { class: 'rd-tools-sum' },
      el('span', { class: 'rd-tools-icon', 'aria-hidden': 'true' }, O.icon('tool', 10)),
      el('span', { class: 'rd-tools-count' }),
      el('span', { class: 'rd-tools-last' }),
      el('span', { class: 'rd-tools-tally' }));
    return el('li', { class: 'rd-item rd-tools' }, el('details', { class: 'rd-tools-box' }, sum, ol));
  }
  function updateGroup(li) {
    if (!li || !li.classList.contains('rd-tools')) return;
    const rows = [...li.querySelectorAll('.rd-tools-list > li')];
    const last = rows[rows.length - 1];
    const fail = rows.filter((r) => r.dataset.ok === 'fail').length;
    const open = rows.filter((r) => !r.dataset.ok).length;
    li.querySelector('.rd-tools-count').textContent = rows.length > 1 ? O.t('rd.tools', { n: rows.length }) : O.t('rd.tool1');
    const lastName = last ? (last.querySelector('.rd-tool-name') || {}).textContent || '' : '';
    const lastArgs = last ? (last.querySelector('.rd-tool-args') || {}).textContent || '' : '';
    li.querySelector('.rd-tools-last').textContent = [lastName, lastArgs].filter(Boolean).join(' ');
    const tally = li.querySelector('.rd-tools-tally');
    tally.dataset.state = fail ? 'fail' : open ? 'run' : 'ok';
    tally.textContent = fail ? '✕ ' + fail : open ? '…' : '✓';
    tally.setAttribute('aria-label', fail ? O.t('rd.failN', { n: fail }) : open ? O.t('rd.running') : O.t('rd.ok'));
  }
  const isGroup = (n) => !!n && n.classList && n.classList.contains('rd-tools');
  // a tool_result settles its call (✓ / ✕) — never shows the raw output
  function settle(it) {
    if (!it.ref) return;
    const li = document.querySelector('#drReaderList [data-ref="' + (window.CSS && CSS.escape ? CSS.escape(it.ref) : it.ref) + '"]');
    if (!li) return;
    li.dataset.ok = it.ok ? 'ok' : 'fail';
    const mark = li.querySelector('.rd-ok');
    if (mark) {
      mark.dataset.ok = li.dataset.ok;
      mark.textContent = it.ok ? '✓' : '✕';
      mark.setAttribute('aria-label', it.ok ? O.t('rd.ok') : O.t('rd.fail1'));
    }
    updateGroup(li.closest('.rd-tools'));
  }
  function draw(items, where) {
    const list = $('drReaderList');
    const frag = document.createDocumentFragment();
    const later = [];
    let grp = null;
    for (const it of items) {
      if (it.kind === 'result') {
        later.push(it);
        continue;
      }
      if (list.querySelector('[data-id="' + (window.CSS && CSS.escape ? CSS.escape(String(it.id)) : it.id) + '"]')) continue;
      const n = itemNode(it);
      if (!n) continue;
      if (it.kind === 'tool') {
        if (!grp) {
          grp = toolGroup();
          frag.append(grp);
        }
        grp.querySelector('.rd-tools-list').append(n);
      } else {
        grp = null;
        frag.append(n);
      }
    }
    const touched = [...frag.children].filter(isGroup);
    if (where === 'top') {
      const first = list.firstElementChild;
      const tail = frag.lastElementChild;
      if (isGroup(first) && isGroup(tail)) {
        first.querySelector('.rd-tools-list').prepend(...tail.querySelector('.rd-tools-list').children);
        tail.remove();
        touched.push(first);
      }
      list.prepend(frag);
    } else {
      const last = list.lastElementChild;
      const head = frag.firstElementChild;
      if (isGroup(last) && isGroup(head)) {
        last.querySelector('.rd-tools-list').append(...head.querySelector('.rd-tools-list').children);
        head.remove();
        touched.push(last);
      }
      list.append(frag);
    }
    for (const g of touched) if (g.isConnected) updateGroup(g);
    for (const r of later) settle(r);
  }

  /* ---------- scroll: follow at the bottom (r17 rules), load older at the top ---------- */
  let follow = { stick: true, unread: 0, pill: false };
  let lastTop = null;
  let programmatic = false;
  function toBottom() {
    const box = $('drReader');
    programmatic = true;
    box.scrollTop = box.scrollHeight;
    setTimeout(() => (programmatic = false), 0);
  }
  function onScroll() {
    const box = $('drReader');
    const m = { scrollTop: box.scrollTop, scrollHeight: box.scrollHeight, clientHeight: box.clientHeight };
    follow = O.ChatScroll.step(follow, { type: 'scroll', prevTop: lastTop, metrics: m, programmatic }).state;
    lastTop = box.scrollTop;
    if (box.scrollTop < 40 && cur && cur.hasMore && !cur.loading) loadOlder();
  }

  async function loadPage(before) {
    if (!cur || !source || !source.getJSON) return null;
    const my = gen;
    cur.loading = true;
    try {
      const r = await source.getJSON('/api/transcript?' + query(cur.target) + (before != null ? '&before=' + before : ''));
      if (my !== gen || !cur) return null;
      return r;
    } finally {
      if (my === gen && cur) cur.loading = false;
    }
  }
  async function loadOlder() {
    const box = $('drReader');
    const r = await loadPage(cur.start).catch(() => null);
    if (!r || !cur) return;
    const h0 = box.scrollHeight;
    cur.start = r.start;
    cur.hasMore = r.hasMore;
    draw(r.items, 'top');
    // keep the reader's place
    programmatic = true;
    box.scrollTop += box.scrollHeight - h0;
    setTimeout(() => (programmatic = false), 0);
    $('drReaderMore').hidden = !cur.hasMore;
  }
  function watch() {
    if (!cur || !source || !source.clientId || !source.post) return;
    const client = source.clientId();
    if (!client) return; // the stream says hello later → onHello re-runs this
    source.post('/api/transcript/watch', Object.assign({ client, offset: cur.end, ino: cur.ino }, cur.target.session ? { session: cur.target.session } : { agent: cur.target.agent })).catch(() => {});
  }
  function onDelta(d) {
    if (!cur || d.key !== cur.key) return;
    if (d.gone) return note(O.t('rd.gone'));
    if (d.reset) {
      open(cur.target, true);
      return;
    }
    if (typeof d.offset === 'number') cur.end = d.offset;
    if (!d.items || !d.items.length) return;
    draw(d.items, 'bottom');
    const shown = d.items.filter((x) => x.kind === 'user' || x.kind === 'assistant').map((x) => ({ type: x.kind }));
    const r = O.ChatScroll.step(follow, { type: 'content', items: shown, grew: true });
    follow = r.state;
    if (r.action === 'bottom') toBottom();
    $('drReaderPill').hidden = !follow.pill;
  }

  async function open(target, force) {
    const sec = $('drReaderSec');
    if (!target || (!target.agent && !target.session)) return close();
    if (!force && cur && sameTarget(cur.target, target)) return;
    gen++;
    cur = { target, key: null, start: 0, end: 0, ino: 0, hasMore: false, loading: false };
    follow = { stick: true, unread: 0, pill: false };
    lastTop = null;
    sec.hidden = false;
    O.clear($('drReaderList'));
    $('drReaderMore').hidden = true;
    $('drReaderPill').hidden = true;
    if (!O.getToken() && !(source && source.mode === 'mock')) return note(O.t('rd.noToken'));
    note(O.t('rd.loading'));
    let r = null;
    try {
      r = await loadPage(null);
    } catch (err) {
      if (cur && sameTarget(cur.target, target)) note(err && err.status === 404 ? O.t('rd.none') : O.t('rd.fail'));
      return;
    }
    if (!r || !cur) return;
    Object.assign(cur, { key: r.key, start: r.start, end: r.end, ino: r.ino, hasMore: r.hasMore });
    note(r.items.length ? '' : O.t('rd.empty'));
    draw(r.items, 'bottom');
    $('drReaderMore').hidden = !cur.hasMore;
    toBottom();
    watch();
  }
  function close() {
    gen++;
    if (cur && source && source.clientId && source.clientId()) source.post('/api/transcript/watch', { client: source.clientId() }).catch(() => {});
    cur = null;
    const sec = $('drReaderSec');
    if (sec) sec.hidden = true;
  }

  O.Reader = {
    init() {
      $('drReader').addEventListener('scroll', onScroll, { passive: true });
      $('drReader').addEventListener('wheel', (e) => {
        if (e.deltaY < 0) follow = O.ChatScroll.step(follow, { type: 'intent', up: true }).state;
      }, { passive: true });
      $('drReaderMore').addEventListener('click', () => cur && !cur.loading && loadOlder());
      $('drReaderPill').addEventListener('click', () => {
        follow = O.ChatScroll.step(follow, { type: 'force' }).state;
        $('drReaderPill').hidden = true;
        toBottom();
      });
    },
    setSource(s) {
      if (offTranscript) offTranscript();
      if (offHello) offHello();
      offTranscript = offHello = null;
      source = s;
      if (s && s.onTranscript) offTranscript = s.onTranscript(onDelta);
      if (s && s.onHello) offHello = s.onHello(() => watch());
      if (cur) open(cur.target, true);
    },
    open,
    close,
    relocalize() {
      if (cur) open(cur.target, true);
    },
  };
})();

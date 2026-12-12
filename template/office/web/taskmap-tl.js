/* Agent Office — Task map: the Timeline view (a pixel Gantt). Mounted into the same host as the Map / List views by
 * web/taskmap.js (shared state + helpers in O.TaskMapUI); the scale / axis / bar geometry is pure and lives in
 * web/taskmap-core.js (tlDomain, tlAxis, tlBar).
 *
 *   - one row per task (lanes group them, children are indented), a sticky label column and a sticky date axis
 *   - bars run from createdAt to completedAt (or now for an open task); status colour + icon; event ticks on the bar
 *     (assign / handover / QA / blocker / completion), the agent portrait at the bar end, a hatched tail where a stale
 *     open task has had no events, a "today" line
 *   - zoom: สัปดาห์ / เดือน / ไตรมาส / ปี, horizontal scroll, works for spans of years
 *   - windowed: only the rows near the viewport and the axis cells in view are in the DOM
 *   - clicking a bar or a label opens the same detail; the label is the keyboard target (roving tabindex, same keys as
 *     the Map and List views). Bars are aria-hidden: every fact is in the label's aria-label and in the detail. */
(function (root) {
  'use strict';
  const O = (root.Office = root.Office || {});
  let UI = null;
  const HEAD = 52;
  const RH = { lane: 34, task: 40, stub: 34 };

  const labW = (h) => (h.expanded ? 290 : 148);

  function domainOf(h) {
    const { S, M, C } = UI;
    const key = [S.data && S.data.sig, S.status, S.q, S.mine, S.stale, [...S.lanes].join(','), S.range && S.range.from, S.range && S.range.to, S.zoom, Math.floor(UI.now() / 3600000)].join('|');
    if (h.tlDom && h.tlKey === key) return h.tlDom;
    // the domain covers every task that passes the filters (not only the unfolded rows → collapsing never moves the axis)
    const spans = [];
    let maxDays = 0;
    for (const t of M.forest.byId.values()) {
      if (M.filt.active && !M.filt.match.has(t.id)) continue;
      const f = M.info.task.get(t.id);
      if (S.lanes.size && !S.lanes.has(f.lane)) continue;
      if (f.span) {
        spans.push(f.span);
        maxDays = Math.max(maxDays, f.span.ms / C.DAY);
      }
    }
    const zoom = S.zoom && C.ZOOMS.includes(S.zoom) ? S.zoom : C.zoomFor(maxDays);
    const prev = h.tlDom;
    h.tlDom = C.tlDomain(spans, UI.now(), S.range, zoom);
    h.tlKey = key;
    h.zoomNow = zoom;
    h.tlAxisCache = null;
    if (prev && h.canvas) h.tlRecenter = prev;
    return h.tlDom;
  }

  function offsets() {
    const { M } = UI;
    const off = new Array(M.rows.length + 1);
    off[0] = 0;
    M.rows.forEach((r, i) => { off[i + 1] = off[i] + RH[r.type]; });
    return off;
  }

  function mount(h, ui) {
    UI = ui;
    const { esc, T } = UI;
    h.slot.body.innerHTML = `<div class="tl-wrap" tabindex="-1"><div class="tl-inner"><div class="tl-hd"><div class="tl-corner"><span>${esc(T('tm.viewTimeline'))}</span></div><div class="tl-axis"><div class="tl-axis-top"></div><div class="tl-axis-bot"></div></div></div><div class="tl-grid" aria-hidden="true"></div><div class="tl-rows" role="tree" aria-label="${esc(T('tm.tl.aria'))}"></div><div class="tl-today" aria-hidden="true"></div></div></div>`;
    h.canvas = h.slot.body.firstElementChild;
    h.inner = h.canvas.firstElementChild;
    h.tlRows = h.inner.querySelector('.tl-rows');
    h.tlGrid = h.inner.querySelector('.tl-grid');
    h.tlTop = h.inner.querySelector('.tl-axis-top');
    h.tlBot = h.inner.querySelector('.tl-axis-bot');
    h.tlToday = h.inner.querySelector('.tl-today');
    h.nodeEls = new Map();
    h.tlDom = null;
    h.tlFirst = true;
    h.canvas.addEventListener('scroll', () => UI.schedulePaint(h), { passive: true });
    if (root.ResizeObserver) {
      if (h.ro) h.ro.disconnect();
      h.ro = new root.ResizeObserver(() => UI.schedulePaint(h));
      h.ro.observe(h.canvas);
    }
    let drag = null;
    h.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.tl-lab,.tl-bar,.tl-end,.tl-head,button')) return;
      drag = { x: e.clientX, y: e.clientY, sl: h.canvas.scrollLeft, st: h.canvas.scrollTop };
      h.canvas.setPointerCapture && h.canvas.setPointerCapture(e.pointerId);
      h.canvas.classList.add('panning');
    });
    h.canvas.addEventListener('pointermove', (e) => {
      if (!drag) return;
      h.canvas.scrollLeft = drag.sl - (e.clientX - drag.x);
      h.canvas.scrollTop = drag.st - (e.clientY - drag.y);
    });
    const end = () => { drag = null; h.canvas.classList.remove('panning'); };
    h.canvas.addEventListener('pointerup', end);
    h.canvas.addEventListener('pointercancel', end);
    h.mounted = 'timeline';
  }

  function labelHTML(h, r, i) {
    const { S, M, px, esc, T, lang, laneLabel, nodeAria } = UI;
    const W = labW(h);
    const tab = UI.fk() === r.key ? 0 : -1;
    if (r.type === 'lane') {
      const st = r.lane.stats;
      return `<div class="tl-lab tl-lab-lane" role="treeitem" data-key="${esc(r.key)}" data-lane="${esc(r.lane.key)}" aria-level="1" aria-expanded="${!r.lane.collapsed}" tabindex="${tab}" style="width:${W}px" title="${esc(laneLabel(r.lane.key) + ' · ' + T('tm.lane.counts', { o: st.open, d: st.done, b: st.blocked }))}">${px(r.lane.collapsed ? 'caret_r' : 'caret_d', 1.4, 'tm-ico')}<span class="tm-lane-k">${esc(laneLabel(r.lane.key))}</span><span class="tl-lab-n">${st.open + st.blocked}/${st.total}</span></div>`;
    }
    if (r.type === 'stub') {
      return `<div class="tl-lab tl-lab-stub" role="treeitem" data-key="${esc(r.key)}" data-stub="${esc(r.key.slice(2))}" aria-level="2" tabindex="${tab}" style="width:${W}px">${esc(T('tm.old', { n: r.stub.count }))} <span class="tm-stub-go">${esc(T('tm.oldShow'))}</span></div>`;
    }
    const t = M.forest.byId.get(r.id);
    const f = M.info.task.get(r.id);
    const nd = r.node;
    return `<div class="tl-lab" role="treeitem" data-key="${esc(r.key)}" data-id="${esc(r.id)}" data-status="${f.status}" ${f.stale ? 'data-stale="true"' : ''} data-ctx="${nd.ctx}" aria-level="${r.level}" ${nd.kids ? `aria-expanded="${!nd.collapsed}"` : ''} aria-selected="${S.sel === r.id}" tabindex="${tab}" aria-label="${esc(nodeAria(t, f))}" style="width:${W}px;padding-left:${6 + r.depth * 12}px" title="${esc(`${t.id} ${t.title || ''}`)}">${nd.kids ? `<button type="button" class="tm-tog tl-tog" tabindex="-1" data-tog="${esc(r.id)}" aria-label="${esc(T('tm.col'))}">${nd.collapsed ? '+' : '−'}</button>` : '<span class="tl-tog-sp"></span>'}${px(f.status, 1.4)}${UI.prioBadge(f.prio)}<span class="tl-lab-id">${esc(t.id)}</span><span class="tl-lab-t">${esc(t.title || '')}</span></div>`;
  }

  function barHTML(h, r, dom) {
    const { M, C, px, esc, T, lang, fmtD, portrait, whoOf, now } = UI;
    const t = M.forest.byId.get(r.id);
    const f = M.info.task.get(r.id);
    if (!f.span) return '';
    const bar = C.tlBar(t, f.span, now(), dom, f.stale ? f.stale.since : null);
    // a bar that begins before the domain (a date range clips it) starts at the left edge, with a dotted left side
    const cx = Math.max(0, bar.x);
    const clipped = bar.x < 0;
    const bw = Math.max(6, bar.end - cx);
    const dur = C.fmtDuration(f.span.start, f.span.end, lang());
    const tip = T('tm.tl.bar', { id: t.id, st: T('tm.st.' + f.status), from: fmtD(f.span.start, { time: false }), to: f.open ? T('tm.tl.today') : fmtD(f.span.end, { time: false }), dur });
    const ticks = bar.ticks.filter((k) => k.x >= cx).map((k) => `<i class="tl-tk" data-k="${esc(k.kind)}" style="left:${(k.x - cx).toFixed(1)}px" title="${esc(T('tm.ev.' + (['start', 'assign', 'handover', 'qa_verdict', 'blocker', 'completion'].includes(k.kind) ? k.kind : 'other')) + ' · ' + fmtD(k.at))}"></i>`).join('');
    const tail = bar.tail && bar.tail.w > 2 ? (() => { const tx = Math.max(cx, bar.tail.x); return `<i class="tl-tail" style="left:${(tx - cx).toFixed(1)}px;width:${Math.max(0, bar.end - tx).toFixed(1)}px" title="${esc(T('tm.tl.staleTail'))}"></i>`; })() : '';
    const w = whoOf(t);
    return `<div class="tl-bar" data-id="${esc(r.id)}" data-status="${f.status}" ${f.stale ? 'data-stale="true"' : ''} ${clipped ? 'data-clip="l"' : ''} data-sel="${UI.S.sel === r.id}" style="left:${cx.toFixed(1)}px;width:${bw.toFixed(1)}px" title="${esc(tip)}">${tail}<span class="tl-bar-in">${px(f.status, 1.2)}${UI.prioBadge(f.prio)}<span class="tl-bar-t">${esc(dur)}</span></span>${ticks}</div>${w ? `<span class="tl-end" data-id="${esc(r.id)}" style="left:${(bar.end + 6).toFixed(1)}px">${portrait(w.role)}</span>` : ''}`;
  }

  function paint(h) {
    const { S, M, C, esc, T, lang, now } = UI;
    if (!h.canvas || h.mounted !== 'timeline') return;
    const W = labW(h);
    const dom = domainOf(h);
    const chartW = C.tlWidth(dom);
    const off = offsets();
    const totalH = HEAD + off[off.length - 1] + 24;
    h.inner.style.width = W + chartW + 'px';
    h.inner.style.height = totalH + 'px';
    h.inner.style.setProperty('--labw', W + 'px');
    h.tlGrid.style.cssText = `left:${W}px;top:${HEAD}px;width:${chartW}px;height:${totalH - HEAD}px`;
    h.tlRows.style.cssText = `top:${HEAD}px;height:${off[off.length - 1]}px;width:${W + chartW}px`;
    const cv = h.canvas;
    // first paint / zoom / filter: put "today" (or the range) in view, or keep the date at the centre
    if (h.tlFirst) {
      h.tlFirst = false;
      h.tlRecenter = null;
      cv.scrollLeft = S.range && S.range.from != null ? Math.max(0, C.tlX(S.range.from, dom) - 12) : Math.max(0, C.tlX(now(), dom) - Math.max(80, (cv.clientWidth - W) * 0.72));
    } else if (h.tlRecenter) {
      const prev = h.tlRecenter;
      h.tlRecenter = null;
      const centerMs = prev.d0 + ((cv.scrollLeft + (cv.clientWidth - W) / 2) / prev.ppd) * C.DAY;
      cv.scrollLeft = Math.max(0, C.tlX(centerMs, dom) - (cv.clientWidth - W) / 2);
    }
    const sl = cv.scrollLeft;
    const vx0 = sl - 60;
    const vx1 = sl + Math.max(200, cv.clientWidth - W) + 60;
    h.tlTop.parentNode.style.cssText = `left:${W}px;width:${chartW}px`;
    // axis (only the cells in view)
    if (!h.tlAxisCache) h.tlAxisCache = C.tlAxis(dom, lang());
    const ax = h.tlAxisCache;
    h.tlTop.innerHTML = ax.top.filter((c) => c.x + c.w >= vx0 && c.x <= vx1).map((c) => `<span class="tl-ax-top${c.major ? ' major' : ''}" style="left:${c.x.toFixed(1)}px;width:${Math.max(0, c.w).toFixed(1)}px"><span class="tl-ax-sticky">${esc(c.label)}</span></span>`).join('');
    h.tlBot.innerHTML = ax.bottom.filter((c) => c.x + c.w >= vx0 && c.x <= vx1).map((c) => `<span class="tl-ax-bot${c.major ? ' major' : ''}" style="left:${c.x.toFixed(1)}px;width:${c.w.toFixed(1)}px" aria-hidden="true">${esc(c.label)}${c.sub && dom.ppd >= 30 ? `<small>${esc(c.sub)}</small>` : ''}</span>`).join('');
    h.tlGrid.innerHTML = ax.grid.filter((g) => g.x >= vx0 && g.x <= vx1).map((g) => `<i class="tl-gl${g.major ? ' major' : ''}" style="left:${g.x.toFixed(1)}px"></i>`).join('');
    const tx = C.tlX(now(), dom);
    h.tlToday.style.left = W + tx + 'px';
    h.tlBot.insertAdjacentHTML('beforeend', `<span class="tl-ax-today" style="left:${tx.toFixed(1)}px" aria-hidden="true">${esc(T('tm.tl.today'))}</span>`);
    // rows (vertical window)
    const top = cv.scrollTop;
    const ht = cv.clientHeight || 420;
    let lo = 0;
    let hi = M.rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (HEAD + off[mid + 1] < top - ht * 0.5) lo = mid + 1;
      else hi = mid;
    }
    const first = lo;
    let last = first;
    while (last < M.rows.length && HEAD + off[last] < top + ht * 1.5) last++;
    const want = new Map();
    for (let i = first; i < last; i++) want.set(M.rows[i].key, i);
    if (S.focusKey && M.rowIndex.has(S.focusKey) && !want.has(S.focusKey)) want.set(S.focusKey, M.rowIndex.get(S.focusKey));
    for (const [k, v] of h.nodeEls) if (!want.has(k)) { v.el.remove(); h.nodeEls.delete(k); }
    const active = document.activeElement;
    for (const [k, i] of want) {
      const r = M.rows[i];
      const sig = `${i}|${S.sel === r.id}|${UI.fk() === k}|${h.tlKey}|${r.node ? r.node.ctx + '' + r.node.collapsed + r.node.kids : r.type === 'lane' ? r.lane.collapsed + '' + r.lane.stats.open + r.lane.stats.total : ''}|${lang()}|${W}`;
      const cur = h.nodeEls.get(k);
      if (cur && cur.sig === sig) continue;
      const el = document.createElement('div');
      el.className = `tl-row tl-row-${r.type}`;
      el.style.cssText = `top:${off[i]}px;height:${RH[r.type]}px;width:${W + chartW}px`;
      if (r.type === 'task' && r.node.ctx) el.dataset.ctx = 'true';
      if (r.type === 'task' && S.sel === r.id) el.dataset.sel = 'true';
      el.innerHTML = `${labelHTML(h, r, i)}<div class="tl-bars" style="left:${W}px;width:${chartW}px">${r.type === 'task' ? barHTML(h, r, dom) : ''}</div>`;
      if (cur) {
        const had = cur.el.contains(active);
        cur.el.replaceWith(el);
        if (had) { const b = el.querySelector('[data-key]'); b && b.focus({ preventScroll: true }); }
      } else h.tlRows.appendChild(el);
      h.nodeEls.set(k, { el, sig });
    }
  }

  function reveal(h, key) {
    const i = UI.M.rowIndex.get(key);
    if (i == null || !h.canvas) return;
    const off = offsets();
    const cv = h.canvas;
    const y0 = HEAD + off[i];
    const y1 = HEAD + off[i + 1];
    if (y0 < cv.scrollTop + HEAD) cv.scrollTop = Math.max(0, y0 - HEAD);
    else if (y1 > cv.scrollTop + cv.clientHeight) cv.scrollTop = y1 - cv.clientHeight + 4;
    // and sideways: a task's bar should be in view when the label is the focus
    if (key.startsWith('T:')) {
      const f = UI.M.info.task.get(key.slice(2));
      if (f && f.span && h.tlDom) {
        const W = labW(h);
        const x0 = UI.C.tlX(f.span.start, h.tlDom);
        const x1 = UI.C.tlX(f.span.end, h.tlDom);
        const vis = cv.clientWidth - W;
        if (x1 < cv.scrollLeft || x0 > cv.scrollLeft + vis) cv.scrollLeft = Math.max(0, x0 - 24);
      }
    }
  }
  function scrollToToday(h) {
    if (!h || !h.canvas || !h.tlDom) return;
    const W = labW(h);
    h.canvas.scrollLeft = Math.max(0, UI.C.tlX(UI.now(), h.tlDom) - Math.max(80, (h.canvas.clientWidth - W) * 0.72));
    paint(h);
  }
  function scrollToRange(h) {
    if (!h || !h.canvas) return;
    h.tlFirst = true;
    UI.schedulePaint(h);
  }
  function setZoom(h, z) {
    if (!h) return;
    h.tlRecenter = h.tlDom || null;
    h.tlKey = null; // domain recomputed with the new zoom on the next paint
  }

  O.TaskMapTL = { mount, paint, reveal, scrollToToday, scrollToRange, setZoom };
})(typeof window !== 'undefined' ? window : globalThis);

/* Agent Office — Task map: the date-range calendar popover (pixel styled, keyboard accessible).
 *
 * O.TaskCal.open({ anchor, range, now, onChange(range|null), onClose() }) → { close() }
 *   - a month grid (Sunday-first in TH, Monday-first in EN), start/end picked with two clicks (or Enter), hover preview
 *   - month + year jump: the title opens a month grid, its year opens a 12-year page; « ‹ › » step years / months
 *   - presets: 7 วัน · 30 วัน · ไตรมาสนี้ · ปีนี้ · ทั้งหมด, and Clear
 *   - keyboard: arrows move the day, Home/End the week edge, PgUp/PgDn month, Shift+PgUp/PgDn year, Enter/Space picks,
 *     Esc closes (and returns focus to the anchor), Tab stays inside while it is open
 *   - TH shows the Buddhist year (พ.ศ.) and Thai month names; EN shows the CE year
 * Pure date maths lives in taskmap-core.js (TaskMapCore); this file is only DOM. Text always goes through esc(). */
(function (root) {
  'use strict';
  const O = (root.Office = root.Office || {});
  const C = () => O.TaskMapCore;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const T = (k, v) => O.t(k, v);

  const ARROW = {
    prev: ['0001000', '0011000', '0111000', '1111000', '0111000', '0011000', '0001000'],
    next: ['0010000', '0011000', '0011100', '0011110', '0011100', '0011000', '0010000'],
    prev2: ['0010010', '0110110', '1111110', '1111110', '0110110', '0010010', '0000000'],
    next2: ['0100100', '0110110', '0111111', '0111111', '0110110', '0100100', '0000000'],
  };
  const arrow = (name) => {
    let r = '';
    ARROW[name].forEach((row, y) => [...row].forEach((c, x) => { if (c === '1') r += `<rect x="${x}" y="${y}" width="1" height="1"/>`; }));
    return `<svg class="px-icon" width="14" height="14" viewBox="0 0 7 7" shape-rendering="crispEdges" fill="currentColor" aria-hidden="true">${r}</svg>`;
  };

  let current = null;

  function open(opts) {
    if (current) current.close(true);
    const core = C();
    const lang = O.getLang() === 'en' ? 'en' : 'th';
    const weekStart = lang === 'en' ? 1 : 0;
    const now = opts.now == null ? Date.now() : opts.now;
    const anchor = opts.anchor;
    let sel = opts.range && (opts.range.from != null || opts.range.to != null) ? { from: opts.range.from, to: opts.range.to } : null;
    const base = sel && sel.from != null ? sel.from : now;
    const bd = new Date(base);
    let view = 'days';
    let cur = { y: bd.getFullYear(), m: bd.getMonth() };
    let focusMs = core.dayStart(sel && sel.from != null ? sel.from : now);
    let hover = null;
    let yearPage = core.yearPageStart(cur.y);
    let closed = false;
    const prevFocus = document.activeElement;

    const pop = document.createElement('div');
    pop.className = 'cal-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', T('tm.cal.title'));
    pop.dataset.view = view;
    document.body.appendChild(pop);

    const dayLabel = (ms) => `${new Date(ms).getDate()} ${core.monthName(new Date(ms).getMonth(), lang, true)} ${core.yearLabel(new Date(ms).getFullYear(), lang)}`;
    const shortLabel = (ms) => core.fmtDate(ms, lang, now, { time: false, year: true });
    const title = () => `${core.monthName(cur.m, lang, true)} ${core.yearLabel(cur.y, lang)}`;

    function readout() {
      const f = sel && sel.from != null ? shortLabel(sel.from) : '—';
      const t = sel && sel.to != null ? shortLabel(sel.to) : '—';
      const hint = !sel || sel.from == null ? T('tm.cal.pickStart') : sel.to == null ? T('tm.cal.pickEnd') : '';
      return `<div class="cal-read" role="status"><span class="cal-rd"><b>${esc(T('tm.cal.start'))}</b> ${esc(f)}</span><span aria-hidden="true">→</span><span class="cal-rd"><b>${esc(T('tm.cal.end'))}</b> ${esc(t)}</span>${hint ? `<span class="cal-pend">${esc(hint)}</span>` : ''}</div>`;
    }

    function daysHTML() {
      const cells = core.monthGrid(cur.y, cur.m, weekStart);
      const names = core.weekdayNames(lang, weekStart);
      const from = sel && sel.from != null ? core.dayStart(sel.from) : null;
      let to = sel && sel.to != null ? core.dayStart(sel.to) : null;
      let pend = false;
      if (from != null && to == null && hover != null) {
        to = core.dayStart(hover);
        pend = true;
      }
      let lo = from;
      let hi = to;
      if (lo != null && hi != null && hi < lo) [lo, hi] = [hi, lo];
      const today = core.dayStart(now);
      const fm = core.dayStart(focusMs);
      let rows = '';
      for (let r = 0; r < 6; r++) {
        let row = '';
        for (let c = 0; c < 7; c++) {
          const cell = cells[r * 7 + c];
          const ds = cell.ms;
          const isStart = lo != null && ds === lo;
          const isEnd = hi != null && ds === hi;
          const inR = lo != null && hi != null && ds > lo && ds < hi;
          const cls = ['cal-day', cell.inMonth ? '' : 'out', isStart ? 'is-start' : '', isEnd ? 'is-end' : '', inR ? 'in-range' : '', ds === today ? 'is-today' : '', pend && (inR || isEnd) ? 'is-pend' : '', cell.dow === 0 || cell.dow === 6 ? 'we' : ''].filter(Boolean).join(' ');
          row += `<button type="button" role="gridcell" class="${cls}" data-ms="${ds}" tabindex="${ds === fm ? 0 : -1}" aria-selected="${isStart || isEnd || inR}" ${ds === today ? 'aria-current="date"' : ''} aria-label="${esc(dayLabel(ds))}">${cell.d}</button>`;
        }
        rows += `<div role="row" class="cal-row">${row}</div>`;
      }
      return `<div class="cal-wd" aria-hidden="true">${names.map((n) => `<span>${esc(n)}</span>`).join('')}</div><div role="grid" class="cal-grid" aria-label="${esc(T('tm.cal.grid', { m: title() }))}">${rows}</div>`;
    }
    function monthsHTML() {
      let out = '';
      for (let m = 0; m < 12; m++) out += `<button type="button" class="cal-cell${m === cur.m ? ' on' : ''}" data-m="${m}" aria-pressed="${m === cur.m}">${esc(core.monthName(m, lang, false))}</button>`;
      return `<div class="cal-pick" role="group" aria-label="${esc(T('tm.cal.pickMonth'))}">${out}</div>`;
    }
    function yearsHTML() {
      let out = '';
      for (let y = yearPage; y < yearPage + 12; y++) out += `<button type="button" class="cal-cell${y === cur.y ? ' on' : ''}" data-y="${y}" aria-pressed="${y === cur.y}">${core.yearLabel(y, lang)}</button>`;
      return `<div class="cal-pick" role="group" aria-label="${esc(T('tm.cal.pickYear'))}">${out}</div>`;
    }
    function headHTML() {
      const btn = (act, label, icon, dis) => `<button type="button" class="cal-nav" data-act="${act}" aria-label="${esc(label)}" title="${esc(label)}"${dis ? ' disabled' : ''}>${arrow(icon)}</button>`;
      if (view === 'years') {
        const a = core.yearLabel(yearPage, lang);
        const b = core.yearLabel(yearPage + 11, lang);
        return `<div class="cal-head">${btn('yp-prev', T('tm.cal.prevYears'), 'prev2')}<span class="cal-title cal-title-static" aria-live="polite">${a} – ${b}</span>${btn('yp-next', T('tm.cal.nextYears'), 'next2')}</div>`;
      }
      if (view === 'months') {
        return `<div class="cal-head">${btn('y-prev', T('tm.cal.prevYear'), 'prev2')}<button type="button" class="cal-title" data-act="to-years" aria-label="${esc(T('tm.cal.pickYear'))}">${core.yearLabel(cur.y, lang)}</button>${btn('y-next', T('tm.cal.nextYear'), 'next2')}</div>`;
      }
      return `<div class="cal-head">${btn('y-prev', T('tm.cal.prevYear'), 'prev2')}${btn('m-prev', T('tm.cal.prevMonth'), 'prev')}<button type="button" class="cal-title" data-act="to-months" aria-label="${esc(T('tm.cal.pickMonth'))}" aria-live="polite">${esc(title())}<span class="cal-caret" aria-hidden="true">▾</span></button>${btn('m-next', T('tm.cal.nextMonth'), 'next')}${btn('y-next', T('tm.cal.nextYear'), 'next2')}</div>`;
    }
    function presetsHTML() {
      const p = (k) => `<button type="button" class="cal-chip" data-preset="${k}">${esc(T('tm.cal.' + k))}</button>`;
      return `<div class="cal-presets" role="group" aria-label="${esc(T('tm.cal.presets'))}">${p('d7')}${p('d30')}${p('quarter')}${p('year')}${p('all')}</div>`;
    }

    function paint(focus) {
      pop.dataset.view = view;
      const body = view === 'days' ? daysHTML() : view === 'months' ? monthsHTML() : yearsHTML();
      pop.innerHTML = `${headHTML()}${view === 'days' ? readout() : `<div class="cal-read cal-read-sub"><button type="button" class="cal-back" data-act="to-days">← ${esc(T('tm.cal.back'))}</button></div>`}<div class="cal-body">${body}</div>${presetsHTML()}<div class="cal-foot"><button type="button" class="cal-chip" data-act="today">${esc(T('tm.cal.today'))}</button><button type="button" class="cal-chip cal-clear" data-act="clear">${esc(T('tm.cal.clear'))}</button></div><p class="cal-hint">${esc(T('tm.cal.hint'))}</p>`;
      if (focus) {
        const t = view === 'days' ? pop.querySelector('.cal-day[tabindex="0"]') : pop.querySelector('.cal-cell.on') || pop.querySelector('.cal-cell');
        if (t) t.focus({ preventScroll: true });
      }
    }

    function place() {
      const r = anchor.getBoundingClientRect();
      const w = pop.offsetWidth || 300;
      const h = pop.offsetHeight || 380;
      const vw = document.documentElement.clientWidth;
      const vh = document.documentElement.clientHeight;
      let left = Math.min(Math.max(8, r.left), Math.max(8, vw - w - 8));
      let top = r.bottom + 6;
      if (top + h > vh - 8) top = r.top - h - 6 >= 8 ? r.top - h - 6 : Math.max(8, vh - h - 8);
      pop.style.left = left + 'px';
      pop.style.top = top + 'px';
    }

    function finish(range) {
      if (opts.onChange) opts.onChange(range);
      close();
    }
    function close(silent) {
      if (closed) return;
      closed = true;
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
      pop.remove();
      if (current && current.pop === pop) current = null;
      if (!silent) {
        if (prevFocus && document.body.contains(prevFocus)) prevFocus.focus({ preventScroll: true });
        else if (anchor && document.body.contains(anchor)) anchor.focus({ preventScroll: true });
      }
      if (opts.onClose) opts.onClose();
    }
    function onOutside(e) {
      if (!pop.contains(e.target) && !(anchor && anchor.contains(e.target))) close(true);
    }
    function onResize() {
      place();
    }
    function onKey(e) {
      if (!pop.contains(document.activeElement) && e.key !== 'Escape') return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      }
      if (e.key === 'Tab') {
        const f = [...pop.querySelectorAll('button:not([disabled])')].filter((b) => b.tabIndex >= 0 || b === document.activeElement);
        if (!f.length) return;
        const i = f.indexOf(document.activeElement);
        const n = e.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : i === f.length - 1 ? 0 : i + 1;
        e.preventDefault();
        f[n].focus();
        return;
      }
      const day = e.target.closest && e.target.closest('.cal-day');
      if (day && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
        e.preventDefault();
        focusMs = core.moveDay(Number(day.dataset.ms), e.key, e.shiftKey, weekStart);
        const d = new Date(focusMs);
        cur = { y: d.getFullYear(), m: d.getMonth() };
        if (sel && sel.from != null && sel.to == null) hover = focusMs;
        paint(true);
        return;
      }
      const cell = e.target.closest && e.target.closest('.cal-cell');
      if (cell && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        e.preventDefault();
        const all = [...pop.querySelectorAll('.cal-cell')];
        const i = all.indexOf(cell);
        const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' ? -3 : 3;
        const n = all[Math.min(Math.max(i + step, 0), all.length - 1)];
        if (n) n.focus();
      }
    }
    function onClick(e) {
      const day = e.target.closest('.cal-day');
      if (day) {
        const ms = Number(day.dataset.ms);
        focusMs = ms;
        sel = core.pickDay(sel, ms);
        hover = null;
        const d = new Date(ms);
        if (!d.getFullYear()) return;
        if (sel.to != null) return finish({ from: sel.from, to: sel.to });
        if (!(d.getMonth() === cur.m && d.getFullYear() === cur.y)) cur = { y: d.getFullYear(), m: d.getMonth() };
        paint(true);
        return;
      }
      const preset = e.target.closest('[data-preset]');
      if (preset) return finish(core.presetRange(preset.dataset.preset, now));
      const mcell = e.target.closest('[data-m]');
      if (mcell) {
        cur.m = Number(mcell.dataset.m);
        focusMs = new Date(cur.y, cur.m, Math.min(new Date(focusMs).getDate(), core.daysInMonth(cur.y, cur.m))).getTime();
        view = 'days';
        return paint(true);
      }
      const ycell = e.target.closest('[data-y]');
      if (ycell) {
        cur.y = Number(ycell.dataset.y);
        view = 'months';
        return paint(true);
      }
      const act = e.target.closest('[data-act]');
      if (!act) return;
      const a = act.dataset.act;
      if (a === 'clear') return finish(null);
      if (a === 'today') {
        const d = new Date(now);
        cur = { y: d.getFullYear(), m: d.getMonth() };
        focusMs = core.dayStart(now);
        view = 'days';
        return paint(true);
      }
      if (a === 'm-prev' || a === 'm-next') {
        const t = new Date(cur.y, cur.m + (a === 'm-next' ? 1 : -1), 1);
        cur = { y: t.getFullYear(), m: t.getMonth() };
        focusMs = new Date(cur.y, cur.m, Math.min(new Date(focusMs).getDate(), core.daysInMonth(cur.y, cur.m))).getTime();
        paint(false);
        const b = pop.querySelector(`[data-act="${a}"]`);
        if (b) b.focus({ preventScroll: true });
        return;
      }
      if (a === 'y-prev' || a === 'y-next') {
        cur.y += a === 'y-next' ? 1 : -1;
        focusMs = new Date(cur.y, cur.m, Math.min(new Date(focusMs).getDate(), core.daysInMonth(cur.y, cur.m))).getTime();
        paint(false);
        const b = pop.querySelector(`[data-act="${a}"]`);
        if (b) b.focus({ preventScroll: true });
        return;
      }
      if (a === 'yp-prev' || a === 'yp-next') {
        yearPage += a === 'yp-next' ? 12 : -12;
        paint(false);
        const b = pop.querySelector(`[data-act="${a}"]`);
        if (b) b.focus({ preventScroll: true });
        return;
      }
      if (a === 'to-months') {
        view = 'months';
        return paint(true);
      }
      if (a === 'to-years') {
        yearPage = core.yearPageStart(cur.y);
        view = 'years';
        return paint(true);
      }
      if (a === 'to-days') {
        view = 'days';
        return paint(true);
      }
    }
    pop.addEventListener('click', onClick);
    pop.addEventListener('pointerover', (e) => {
      const day = e.target.closest && e.target.closest('.cal-day');
      if (!day || !sel || sel.from == null || sel.to != null) return;
      const ms = Number(day.dataset.ms);
      if (hover === ms) return;
      hover = ms;
      // repaint only the range classes (keep the hovered node alive)
      pop.querySelectorAll('.cal-day').forEach((b) => {
        const d = Number(b.dataset.ms);
        const lo = Math.min(core.dayStart(sel.from), ms);
        const hi = Math.max(core.dayStart(sel.from), ms);
        b.classList.toggle('in-range', d > lo && d < hi);
        b.classList.toggle('is-pend', d >= lo && d <= hi);
        b.classList.toggle('is-start', d === lo);
        b.classList.toggle('is-end', d === hi);
      });
    });
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    paint(true);
    place();
    current = { pop, close };
    return { close, el: pop };
  }

  O.TaskCal = { open, isOpen: () => !!current, close: () => current && current.close() };
})(typeof window !== 'undefined' ? window : globalThis);

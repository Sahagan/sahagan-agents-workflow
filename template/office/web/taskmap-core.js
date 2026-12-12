/* Agent Office — Task map: pure helpers (no DOM, no fetch). Loaded by index.html and by the node tests (UMD).
 *
 * Everything the Task map tab decides is here so it can be tested without a browser:
 *   - time: spans, human durations ("3 เดือน 12 วัน"), dates with the year only when it is not this year (พ.ศ. in TH)
 *   - long-running work: stale detection, date-range overlap ("a task matches when its active span overlaps the range")
 *   - many unrelated trees: lane grouping by task-id prefix, per-lane counts / last activity, lane ordering
 *   - the visible model (filters, collapse, "completed > 7 days" stubs), a deterministic map layout, windowing
 *   - the Gantt timeline scale / axis / bars, and the calendar grid + range-pick state machine
 * Local time throughout (what the viewer sees on their own clock). Nothing here invents data. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    const O = (root.Office = root.Office || {});
    O.TaskMapCore = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const MIN = 60000;
  const HOUR = 3600000;
  const DAY = 86400000;
  const STALE_DAYS = 14;
  const OLD_DONE_DAYS = 7;
  const STATUSES = ['pending', 'in_progress', 'blocked', 'completed', 'failed'];

  const TH_M_SHORT = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  const TH_M_LONG = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
  const EN_M_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const EN_M_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const TH_D_SHORT = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
  const EN_D_SHORT = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

  /* ------------------------------------------------------------------ time basics */
  const ts = (v) => {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v !== 'string' || !v) return null;
    const n = Date.parse(v);
    return Number.isNaN(n) ? null : n;
  };
  const dayStart = (ms) => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const dayEnd = (ms) => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999).getTime();
  };
  const addDays = (ms, n) => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()).getTime();
  };
  const daysInMonth = (y, m) => new Date(y, m + 1, 0).getDate();
  /** ms + n calendar months (the day of month is clamped: 31 Jan + 1 month = 28/29 Feb) */
  const addMonths = (ms, n) => {
    const d = new Date(ms);
    const total = d.getFullYear() * 12 + d.getMonth() + n;
    const y = Math.floor(total / 12);
    const m = total - y * 12;
    return new Date(y, m, Math.min(d.getDate(), daysInMonth(y, m)), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()).getTime();
  };
  const startOfMonth = (y, m) => new Date(y, m, 1).getTime();
  const yearLabel = (y, lang) => (lang === 'th' ? y + 543 : y);
  const monthName = (m, lang, long) => (lang === 'th' ? (long ? TH_M_LONG : TH_M_SHORT) : long ? EN_M_LONG : EN_M_SHORT)[((m % 12) + 12) % 12];
  const pad2 = (n) => String(n).padStart(2, '0');

  /** calendar difference between two instants: { years, months, days, hours, minutes, totalDays } */
  function diffParts(a, b) {
    if (!(b > a)) return { years: 0, months: 0, days: 0, hours: 0, minutes: 0, totalDays: 0 };
    let years = 0;
    while (addMonths(a, (years + 1) * 12) <= b) years++;
    let months = 0;
    while (addMonths(a, years * 12 + months + 1) <= b) months++;
    const rest = b - addMonths(a, years * 12 + months);
    const days = Math.floor(rest / DAY);
    const hours = Math.floor((rest % DAY) / HOUR);
    const minutes = Math.floor((rest % HOUR) / MIN);
    return { years, months, days, hours, minutes, totalDays: Math.floor((b - a) / DAY) };
  }
  const UNITS = {
    th: { years: 'ปี', months: 'เดือน', days: 'วัน', hours: 'ชม.', minutes: 'นาที', lt: 'น้อยกว่า 1 นาที' },
    en: { years: 'yr', months: 'mo', days: 'd', hours: 'h', minutes: 'min', lt: '< 1 min' },
  };
  /** "1 ปี 2 เดือน" · "3 เดือน 12 วัน" · "5 วัน 3 ชม." · "42 นาที". At most two units; a zero second unit is dropped.
   *  opts.short → the largest unit only. */
  function fmtDuration(a, b, lang, opts) {
    const L = UNITS[lang === 'en' ? 'en' : 'th'];
    const p = diffParts(a, b);
    const order = ['years', 'months', 'days', 'hours', 'minutes'];
    const first = order.findIndex((k) => p[k] > 0);
    if (first < 0) return L.lt;
    const out = [`${p[order[first]]} ${L[order[first]]}`];
    if (!(opts && opts.short)) {
      // a year is followed by months, a month by days, a day by hours, an hour by minutes
      const next = order[first + 1];
      if (next && p[next] > 0 && first < 4) out.push(`${p[next]} ${L[next]}`);
    }
    return out.join(' ');
  }

  /** "6 ธ.ค. 10:05" — the year is added when it is not the current year (พ.ศ. in TH, CE in EN) */
  function fmtDate(ms, lang, nowMs, opts) {
    if (ms == null || Number.isNaN(ms)) return '—';
    const o = opts || {};
    const d = new Date(ms);
    const cur = new Date(nowMs == null ? Date.now() : nowMs).getFullYear();
    const l = lang === 'en' ? 'en' : 'th';
    let s = `${d.getDate()} ${monthName(d.getMonth(), l)}`;
    if (o.year === true || (o.year !== false && d.getFullYear() !== cur)) s += ` ${yearLabel(d.getFullYear(), l)}`;
    if (o.time !== false) s += ` ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    return s;
  }

  /* ------------------------------------------------------------------ task facts */
  const normStatus = (t) => (STATUSES.includes(t && t.status) ? t.status : 'pending');
  const isOpenStatus = (s) => s === 'pending' || s === 'in_progress' || s === 'blocked';
  const taskStart = (t) => {
    const c = ts(t.createdAt);
    if (c != null) return c;
    let min = null;
    for (const e of t.timeline || []) {
      const x = ts(e.at);
      if (x != null && (min == null || x < min)) min = x;
    }
    return min;
  };
  /** the latest sign of life: updatedAt, any event, completion */
  const lastActivity = (t) => {
    let max = null;
    const take = (v) => {
      const x = ts(v);
      if (x != null && (max == null || x > max)) max = x;
    };
    take(t.updatedAt);
    take(t.completedAt);
    take(t.createdAt);
    for (const e of t.timeline || []) take(e.at);
    return max;
  };
  /** the active span [start, end]: end = completedAt for a finished task, the last event for a failed one, now for the rest */
  function taskSpan(t, now) {
    const start = taskStart(t);
    if (start == null) return null;
    const st = normStatus(t);
    const last = lastActivity(t);
    let end;
    if (st === 'completed') end = ts(t.completedAt) != null ? ts(t.completedAt) : last != null ? last : now;
    else if (st === 'failed') end = last != null ? last : now;
    else end = now;
    if (end < start) end = start;
    return { start, end, open: isOpenStatus(st), ms: end - start };
  }
  /** an open task with no event for more than `days` (default 14) */
  function staleInfo(t, now, days) {
    const st = normStatus(t);
    if (!isOpenStatus(st)) return null;
    const last = lastActivity(t);
    if (last == null) return null;
    const idle = now - last;
    return idle > (days || STALE_DAYS) * DAY ? { since: last, days: Math.floor(idle / DAY) } : null;
  }
  const hasHandover = (t) => (t.timeline || []).some((e) => e.event === 'handover');

  /* ------------------------------------------------------------------ date range */
  /** a range is { from, to } in ms (day-aligned), either end may be null (open) */
  function rangeOverlaps(span, range) {
    if (!range || (range.from == null && range.to == null)) return true;
    if (!span) return false;
    const from = range.from == null ? -Infinity : range.from;
    const to = range.to == null ? Infinity : range.to;
    return span.start <= to && span.end >= from;
  }
  function presetRange(key, now) {
    const d = new Date(now);
    const today = dayStart(now);
    if (key === 'd7') return { from: addDays(today, -6), to: dayEnd(now) };
    if (key === 'd30') return { from: addDays(today, -29), to: dayEnd(now) };
    if (key === 'quarter') {
      const q = Math.floor(d.getMonth() / 3) * 3;
      return { from: new Date(d.getFullYear(), q, 1).getTime(), to: dayEnd(new Date(d.getFullYear(), q + 3, 0).getTime()) };
    }
    if (key === 'year') return { from: new Date(d.getFullYear(), 0, 1).getTime(), to: dayEnd(new Date(d.getFullYear(), 11, 31).getTime()) };
    return null; // 'all'
  }
  /** today = the local calendar day of `now`: { from: 00:00, to: 23:59:59.999 } */
  function todayRange(now) {
    return { from: dayStart(now), to: dayEnd(now) };
  }
  const rangeIsToday = (range, now) => !!range && range.from != null && range.to != null && range.from === dayStart(now) && range.to === dayEnd(now);
  /** lanes in the order the picker shows them: most open work first, then the newest activity, then the name.
   *  `open` here is everything still needing work (pending + in progress + blocked / failed). Never mutates the input. */
  function rankLanes(lanes) {
    const act = (l) => (l.open || 0) + (l.blocked || 0);
    return [...lanes].sort((a, b) => act(b) - act(a) || (b.last ?? 0) - (a.last ?? 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }
  /** the picker's search: case-insensitive substring of the lane key (the empty key matches "other" / "อื่น" labels via `label`) */
  function matchLanes(lanes, q, label) {
    const s = String(q || '').trim().toLowerCase();
    if (!s) return lanes;
    return lanes.filter((l) => l.key.toLowerCase().includes(s) || (label && String(label(l.key)).toLowerCase().includes(s)));
  }
  function rangeLabel(range, lang, now) {
    if (!range || (range.from == null && range.to == null)) return '';
    const l = lang === 'en' ? 'en' : 'th';
    const f = range.from != null ? new Date(range.from) : null;
    const t = range.to != null ? new Date(range.to) : null;
    const one = (d, y) => `${d.getDate()} ${monthName(d.getMonth(), l)}${y ? ' ' + yearLabel(d.getFullYear(), l) : ''}`;
    if (f && !t) return (l === 'th' ? 'ตั้งแต่ ' : 'from ') + one(f, true);
    if (!f && t) return (l === 'th' ? 'ถึง ' : 'until ') + one(t, true);
    if (dayStart(range.from) === dayStart(range.to)) return one(f, true);
    if (f.getFullYear() === t.getFullYear()) return `${one(f, false)} – ${one(t, true)}`;
    return `${one(f, true)} – ${one(t, true)}`;
  }

  /* ------------------------------------------------------------------ calendar (month grid, keyboard moves, range pick) */
  function monthGrid(year, month, weekStart) {
    const ws = weekStart === 1 ? 1 : 0;
    const first = new Date(year, month, 1);
    const lead = (first.getDay() - ws + 7) % 7;
    const cells = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(year, month, 1 - lead + i);
      cells.push({ ms: d.getTime(), y: d.getFullYear(), m: d.getMonth(), d: d.getDate(), dow: d.getDay(), inMonth: d.getMonth() === month && d.getFullYear() === year });
    }
    return cells;
  }
  function weekdayNames(lang, weekStart) {
    const src = lang === 'en' ? EN_D_SHORT : TH_D_SHORT;
    return Array.from({ length: 7 }, (_, i) => src[(i + (weekStart === 1 ? 1 : 0)) % 7]);
  }
  /** arrow-key / paging moves of the focused day */
  function moveDay(ms, key, shift, weekStart) {
    const d = new Date(ms);
    const y = d.getFullYear();
    const m = d.getMonth();
    const day = d.getDate();
    const clampTo = (yy, mm) => {
      const first = new Date(yy, mm, 1);
      return new Date(first.getFullYear(), first.getMonth(), Math.min(day, daysInMonth(first.getFullYear(), first.getMonth()))).getTime();
    };
    switch (key) {
      case 'ArrowLeft': return addDays(ms, -1);
      case 'ArrowRight': return addDays(ms, 1);
      case 'ArrowUp': return addDays(ms, -7);
      case 'ArrowDown': return addDays(ms, 7);
      case 'PageUp': return shift ? clampTo(y - 1, m) : clampTo(y, m - 1);
      case 'PageDown': return shift ? clampTo(y + 1, m) : clampTo(y, m + 1);
      case 'Home': return addDays(ms, -((d.getDay() - (weekStart === 1 ? 1 : 0) + 7) % 7));
      case 'End': return addDays(ms, 6 - ((d.getDay() - (weekStart === 1 ? 1 : 0) + 7) % 7));
      default: return ms;
    }
  }
  /** first click = start (end open), second = end (swapped when earlier); a third starts over */
  function pickDay(sel, dayMs) {
    if (!sel || sel.from == null || sel.to != null) return { from: dayStart(dayMs), to: null };
    let a = sel.from;
    let b = dayStart(dayMs);
    if (b < a) [a, b] = [b, a];
    return { from: a, to: dayEnd(b) };
  }
  const yearPageStart = (y) => Math.floor(y / 12) * 12;

  /* ------------------------------------------------------------------ lanes: id prefix → lane */
  /** One lane rule with task_log.py derived_lane and office/lib/tasklog.mjs derivedLane (tests/fixtures/lane-vectors.json):
   *  the leading letter segments up to (not including) the first segment that starts with a digit, else a leading
   *  all-caps segment, else "" (other); upper-cased. "CORE-3QA" → "CORE" · "PILOT-APP-12" → "PILOT-APP" ·
   *  "APP-deck" → "APP" · "T-103" → "T" · "fix-sprite-race" / "release" → "". */
  function laneKey(id) {
    const s = String(id == null ? '' : id);
    const m = /^([A-Za-z][A-Za-z0-9]*(?:[-_.][A-Za-z]+)*)[-_.]\d/.exec(s) || /^([A-Z]{2,})[-_.]/.exec(s);
    return m ? m[1].toUpperCase() : '';
  }

  /** The scroll offset nearest to `want` that shows [pos, pos + size] whole with `pad` around it; an item larger than
   *  the view → its start (minus pad). Never negative. */
  function fitScroll(want, pos, size, view, pad) {
    const p = pad || 0;
    const lo = pos + size + p - view;
    const hi = pos - p;
    return Math.max(0, lo > hi ? hi : Math.min(hi, Math.max(lo, want)));
  }

  /* ------------------------------------------------------------------ forest + per-task / per-lane facts */
  function buildForest(tasks) {
    const byId = new Map();
    for (const t of tasks || []) if (t && typeof t.id === 'string') byId.set(t.id, t);
    const parentOf = new Map();
    for (const t of byId.values()) {
      let p = t.parent && t.parent !== t.id && byId.has(t.parent) ? t.parent : null;
      // cycle guard: walk up; a loop makes this task a root
      if (p) {
        let cur = p;
        const seen = new Set([t.id]);
        while (cur && !seen.has(cur)) {
          seen.add(cur);
          cur = parentOf.has(cur) ? parentOf.get(cur) : byId.get(cur).parent && byId.has(byId.get(cur).parent) ? byId.get(cur).parent : null;
        }
        if (cur) p = null;
      }
      parentOf.set(t.id, p);
    }
    const children = new Map();
    const roots = [];
    const startOf = (id) => taskStart(byId.get(id));
    for (const id of byId.keys()) children.set(id, []);
    for (const id of byId.keys()) {
      const p = parentOf.get(id);
      if (p) children.get(p).push(id);
      else roots.push(id);
    }
    const byCreated = (a, b) => (startOf(a) ?? 0) - (startOf(b) ?? 0) || (a < b ? -1 : a > b ? 1 : 0);
    for (const arr of children.values()) arr.sort(byCreated);
    roots.sort(byCreated);
    return { byId, parentOf, children, roots };
  }

  /** per-task facts + per-lane stats. info.task: id → { lane, root, status, open, stale, last, span } */
  function analyze(forest, now) {
    const task = new Map();
    const rootOf = (id) => {
      let c = id;
      let guard = 0;
      while (forest.parentOf.get(c) && guard++ < 1000) c = forest.parentOf.get(c);
      return c;
    };
    for (const t of forest.byId.values()) {
      const st = normStatus(t);
      task.set(t.id, { id: t.id, lane: '', root: rootOf(t.id), status: st, open: isOpenStatus(st), stale: staleInfo(t, now), last: lastActivity(t), span: taskSpan(t, now) });
    }
    // a tree lives in its root's lane
    // a tree lives in its root's lane: the server's `lane` (explicit, else the id prefix); laneKey() only when it is absent
    for (const f of task.values()) {
      const rt = forest.byId.get(f.root);
      f.lane = rt && typeof rt.lane === 'string' && rt.lane.trim() ? rt.lane.trim() : laneKey(f.root);
      f.prio = rt ? null : null;
    }
    for (const f of task.values()) f.prio = prioOf(forest.byId.get(f.id));
    const lanes = new Map();
    const laneOf = (key) => {
      if (!lanes.has(key)) lanes.set(key, { key, total: 0, open: 0, done: 0, blocked: 0, stale: 0, last: null, roots: [] });
      return lanes.get(key);
    };
    for (const id of forest.roots) laneOf(task.get(id).lane).roots.push(id);
    for (const f of task.values()) {
      const l = laneOf(f.lane);
      l.total++;
      if (f.status === 'completed') l.done++;
      else if (f.status === 'blocked' || f.status === 'failed') l.blocked++;
      else l.open++;
      if (f.stale) l.stale++;
      if (f.last != null && (l.last == null || f.last > l.last)) l.last = f.last;
    }
    const laneList = [...lanes.values()].sort((a, b) => (b.last ?? 0) - (a.last ?? 0) || (a.key < b.key ? -1 : 1));
    return { task, lanes: laneList, laneByKey: lanes };
  }

  /* ------------------------------------------------------------------ filters */
  const textMatch = (t, q) => !q || t.id.toLowerCase().includes(q) || String(t.title || '').toLowerCase().includes(q);
  function statusMatch(filter, status) {
    if (!filter || filter === 'all') return true;
    if (filter === 'open') return status === 'pending' || status === 'in_progress';
    if (filter === 'done') return status === 'completed';
    if (filter === 'blocked') return status === 'blocked' || status === 'failed';
    if (filter === 'stale') return false; // handled with the task facts
    return true;
  }
  /** f = { status, q, mine, range, stale, lanes:Set }. → { active, match:Set, keep:Set (matches + ancestors) } */
  function applyFilters(forest, info, f) {
    const q = String((f && f.q) || '').trim().toLowerCase();
    const lanes = f && f.lanes && f.lanes.size ? f.lanes : null;
    const active = !!(f && ((f.status && f.status !== 'all') || q || f.mine || f.stale || (f.prio && f.prio.size) || (f.range && (f.range.from != null || f.range.to != null))));
    const match = new Set();
    const keep = new Set();
    for (const t of forest.byId.values()) {
      const fa = info.task.get(t.id);
      if (lanes && !lanes.has(fa.lane)) continue;
      let ok = true;
      if (f && f.status && f.status !== 'all') ok = statusMatch(f.status, fa.status);
      if (ok && q) ok = textMatch(t, q);
      if (ok && f && f.mine) ok = t.createdBy === 'owner';
      if (ok && f && f.stale) ok = !!fa.stale;
      if (ok && f && f.prio && f.prio.size) ok = f.prio.has(fa.prio || '-');
      if (ok && f && f.range) ok = rangeOverlaps(fa.span, f.range);
      if (ok) match.add(t.id);
    }
    for (const id of match) {
      let c = id;
      let guard = 0;
      while (c && !keep.has(c) && guard++ < 1000) {
        keep.add(c);
        c = forest.parentOf.get(c);
      }
    }
    return { active, match, keep, laneSet: lanes };
  }

  /* ------------------------------------------------------------------ the visible model */
  const PRIOS = ['P0', 'P1', 'P2', 'P3'];
  const prioOf = (t) => (t && PRIOS.includes(t.priority) ? t.priority : null);
  const prioRank = (p) => (p ? PRIOS.indexOf(p) : 4);
  const rank = (s) => (s === 'blocked' || s === 'failed' ? 0 : s === 'in_progress' ? 1 : s === 'pending' ? 2 : 3);
  /** a completed tree older than `days`: every task completed and the newest completion/event older than the cutoff */
  function oldDoneTree(forest, info, rootId, now, days) {
    const cutoff = now - (days == null ? OLD_DONE_DAYS : days) * DAY;
    const stack = [rootId];
    let n = 0;
    while (stack.length) {
      const id = stack.pop();
      const f = info.task.get(id);
      if (f.status !== 'completed') return 0;
      const t = forest.byId.get(id);
      const when = ts(t.completedAt) != null ? ts(t.completedAt) : f.last;
      if (when == null || when >= cutoff) return 0;
      n++;
      for (const c of forest.children.get(id)) stack.push(c);
    }
    return n;
  }
  const countTree = (forest, id) => {
    let n = 0;
    const stack = [id];
    while (stack.length) {
      const x = stack.pop();
      n++;
      for (const c of forest.children.get(x)) stack.push(c);
    }
    return n;
  };
  /** opts: { collapsed:Set, laneCollapsed:Set, showOld:Set(lane keys), now, oldDays }
   *  → [{ key, stats, collapsed, roots:[node], stub:{count,roots}|null }]; node = { id, depth, children, ctx, hidden } */
  function buildVisible(forest, info, filt, opts) {
    const o = opts || {};
    const collapsed = o.collapsed || new Set();
    const laneCollapsed = o.laneCollapsed || new Set();
    const showOld = o.showOld || new Set();
    const now = o.now;
    const lanes = [];
    const filtering = !!filt.active;
    for (const lane of info.lanes) {
      if (filt.laneSet && !filt.laneSet.has(lane.key)) continue;
      const roots = [];
      const hiddenRoots = [];
      const rank0 = [...lane.roots];
      for (const id of rank0) {
        if (filtering) {
          if (!filt.keep.has(id)) continue;
        } else if (!showOld.has(lane.key)) {
          const n = oldDoneTree(forest, info, id, now, o.oldDays);
          if (n) {
            hiddenRoots.push({ id, count: n });
            continue;
          }
        }
        roots.push(id);
      }
      const mk = (id, depth) => {
        const kids = forest.children.get(id).filter((c) => !filtering || filt.keep.has(c));
        const forced = filtering && kids.length > 0; // a match below → show the way down
        const isCol = collapsed.has(id) && !forced && kids.length > 0;
        const node = { id, depth, children: [], ctx: filtering && !filt.match.has(id), hidden: isCol ? kids.reduce((s, c) => s + countTree(forest, c), 0) : 0, collapsed: isCol, kids: kids.length };
        if (!isCol) node.children = kids.map((c) => mk(c, depth + 1));
        return node;
      };
      roots.sort((a, b) => {
        const fa = info.task.get(a);
        const fb = info.task.get(b);
        return prioRank(fa.prio) - prioRank(fb.prio) || rank(fa.status) - rank(fb.status) || (fa.status === 'completed' && fb.status === 'completed' ? (ts(forest.byId.get(b).completedAt) ?? fb.last ?? 0) - (ts(forest.byId.get(a).completedAt) ?? fa.last ?? 0) : (fb.last ?? 0) - (fa.last ?? 0)) || (a < b ? -1 : 1);
      });
      const node = {
        key: lane.key,
        stats: lane,
        collapsed: laneCollapsed.has(lane.key),
        roots: roots.map((id) => mk(id, 0)),
        stub: hiddenRoots.length ? { count: hiddenRoots.reduce((s, r) => s + r.count, 0), roots: hiddenRoots.map((r) => r.id) } : null,
      };
      if (!node.roots.length && !node.stub && filtering) continue;
      lanes.push(node);
    }
    return lanes;
  }
  /** DFS rows shared by the List view, the Timeline rows and the keyboard: lane header → its task rows → the stub */
  function flatten(visible) {
    const rows = [];
    for (const lane of visible) {
      rows.push({ type: 'lane', key: lane.key, lane, level: 1 });
      if (lane.collapsed) continue;
      const walk = (n) => {
        rows.push({ type: 'task', id: n.id, node: n, depth: n.depth, level: n.depth + 2, lane: lane.key });
        for (const c of n.children) walk(c);
      };
      for (const r of lane.roots) walk(r);
      if (lane.stub) rows.push({ type: 'stub', key: lane.key, stub: lane.stub, level: 2 });
    }
    return rows;
  }

  /* ------------------------------------------------------------------ the compact tab: summary + top open tasks */
  /** the numbers behind the minimal tab. Never filtered (it is the whole log):
   *  open = pending + in_progress (the "Open" filter), inProgress is part of open, blocked = blocked + failed,
   *  doneWeek = completed within the last 7 days (completedAt, else the last event), stale = open and quiet > 14 days,
   *  lanes = per lane { key, open, blocked, total } (newest activity first), last = { at, id } of the newest event */
  function summarize(forest, info, now) {
    const s = { total: 0, open: 0, inProgress: 0, blocked: 0, doneWeek: 0, done: 0, stale: 0, lanes: [], last: null };
    const cut = now - 7 * DAY;
    for (const f of info.task.values()) {
      s.total++;
      if (f.status === 'completed') {
        s.done++;
        const t = forest.byId.get(f.id);
        const c = t ? ts(t.completedAt) : null;
        const at = c != null ? c : f.last;
        if (at != null && at >= cut && at <= now + DAY) s.doneWeek++;
      } else if (f.status === 'blocked' || f.status === 'failed') s.blocked++;
      else {
        s.open++;
        if (f.status === 'in_progress') s.inProgress++;
      }
      if (f.stale) s.stale++;
      if (f.last != null && (!s.last || f.last > s.last.at)) s.last = { at: f.last, id: f.id };
    }
    s.lanes = info.lanes.map((l) => ({ key: l.key, open: l.open, blocked: l.blocked, total: l.total }));
    return s;
  }
  /** the open tasks (pending / in_progress / blocked) in the order the compact list shows them: priority first
   *  (P0 → P3 → none), then blocked before running before queued, then the newest activity, then id.
   *  → { ids: first `limit` ids, total: how many are open } */
  function topOpen(forest, info, limit) {
    const rows = [];
    for (const f of info.task.values()) if (f.status === 'pending' || f.status === 'in_progress' || f.status === 'blocked') rows.push(f);
    rows.sort((a, b) => prioRank(a.prio) - prioRank(b.prio) || rank(a.status) - rank(b.status) || (b.last ?? 0) - (a.last ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const n = limit == null ? rows.length : Math.max(0, limit);
    return { ids: rows.slice(0, n).map((f) => f.id), total: rows.length };
  }

  /* ------------------------------------------------------------------ deterministic map layout */
  /** map zoom steps (full-screen Map only) */
  const MZOOMS = [0.6, 0.8, 1, 1.25, 1.5];
  const GEOM = {
    compact: { NW: 216, NH: 86, GX: 28, GY: 12, PAD: 10, LH: 30, LGAP: 10 },
    expanded: { NW: 336, NH: 82, GX: 44, GY: 14, PAD: 24, LH: 34, LGAP: 14 },
  };
  /** tidy tree per lane, lanes stacked: { nodes:[{id,x,y,w,h,depth,lane}], lanes:[{key,y,h}], stubs:[{key,x,y,w,h}], pos:Map, W, H } */
  function layoutMap(visible, geom) {
    const g = geom;
    const nodes = [];
    const lanes = [];
    const stubs = [];
    const pos = new Map();
    let y = g.PAD;
    let maxDepth = 0;
    for (const lane of visible) {
      lanes.push({ key: lane.key, y, h: g.LH });
      y += g.LH + 6;
      if (lane.collapsed) {
        y += g.LGAP;
        continue;
      }
      let row = 0;
      const base = y;
      const place = (n) => {
        if (!n.children.length) {
          n.row = row++;
        } else {
          n.children.forEach(place);
          n.row = (n.children[0].row + n.children[n.children.length - 1].row) / 2;
        }
        const nx = g.PAD + n.depth * (g.NW + g.GX);
        const ny = base + n.row * (g.NH + g.GY);
        const rec = { id: n.id, x: nx, y: ny, w: g.NW, h: g.NH, depth: n.depth, lane: lane.key };
        nodes.push(rec);
        pos.set(n.id, rec);
        if (n.depth > maxDepth) maxDepth = n.depth;
      };
      lane.roots.forEach(place);
      if (lane.stub) {
        const sy = base + row * (g.NH + g.GY);
        stubs.push({ key: lane.key, x: g.PAD, y: sy, w: g.NW, h: 40 });
        row += 0.55;
      }
      y = base + Math.max(row, lane.roots.length || lane.stub ? row : 0) * (g.NH + g.GY) + g.LGAP;
    }
    const W = g.PAD * 2 + (maxDepth + 1) * g.NW + maxDepth * g.GX + 56;
    return { nodes, lanes, stubs, pos, W, H: y + g.PAD - g.LGAP, geom: g };
  }
  /** orthogonal polyline (array of [x,y]) of one edge; null when an end is not in the layout */
  function edgeRoute(kind, from, to, pos, g) {
    const a = pos.get(from);
    const b = pos.get(to);
    if (!a || !b) return null;
    if (kind === 'parent') {
      const x1 = a.x + g.NW;
      const y1 = a.y + g.NH / 2;
      const xm = x1 + g.GX / 2 - 4;
      const y2 = b.y + g.NH / 2;
      return [[x1, y1], [xm, y1], [xm, y2], [b.x, y2]];
    }
    if (kind === 'depends') {
      // from = the dependent task, to = what it waits for → the arrow points into the dependent
      const dep = b; // the task waited for
      const me = a;
      const x1 = dep.depth === me.depth ? dep.x : dep.x + g.NW;
      const y1 = dep.y + g.NH / 2;
      const gx = me.x - 8;
      const y2 = me.y + g.NH / 2;
      return [[x1, y1], [gx, y1], [gx, y2], [me.x - 1, y2]];
    }
    const x1 = a.x + g.NW;
    const y1 = a.y + g.NH / 2;
    const x2 = a.depth === b.depth ? b.x + g.NW : b.x;
    const xm = x1 + 10;
    return [[x1, y1], [xm, y1], [xm, b.y + g.NH / 2], [x2, b.y + g.NH / 2]];
  }
  /** nodes whose box intersects the viewport ± margin (+ always the ids in `keep`) */
  function windowNodes(layout, vp, margin, keep) {
    const m = margin == null ? 1 : margin;
    const x0 = vp.x - vp.w * m;
    const x1 = vp.x + vp.w * (1 + m);
    const y0 = vp.y - vp.h * m;
    const y1 = vp.y + vp.h * (1 + m);
    const out = [];
    for (const n of layout.nodes) if ((n.x + n.w >= x0 && n.x <= x1 && n.y + n.h >= y0 && n.y <= y1) || (keep && keep.has(n.id))) out.push(n);
    return out;
  }

  /* ------------------------------------------------------------------ timeline (Gantt) */
  const ZOOMS = ['week', 'month', 'quarter', 'year'];
  const PX_PER_DAY = { week: 36, month: 12, quarter: 4, year: 1.6 };
  const EVENT_TICKS = new Set(['assign', 'handover', 'qa_verdict', 'blocker', 'completion', 'start']);
  /** the zoom that fits the longest span of what is shown */
  function zoomFor(maxSpanDays) {
    if (maxSpanDays <= 21) return 'week';
    if (maxSpanDays <= 100) return 'month';
    if (maxSpanDays <= 400) return 'quarter';
    return 'year';
  }
  /** domain [d0, d1] snapped to whole units, covering every row and "now"; a range clips it */
  function tlDomain(spans, now, range, zoom) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of spans) {
      if (!s) continue;
      if (s.start < lo) lo = s.start;
      if (s.end > hi) hi = s.end;
    }
    if (lo === Infinity) {
      lo = now - 14 * DAY;
      hi = now;
    }
    hi = Math.max(hi, now);
    if (range && range.from != null) lo = range.from;
    if (range && range.to != null) hi = Math.max(range.to, range.from != null ? range.from + DAY : 0);
    const pad = zoom === 'week' ? 2 : zoom === 'month' ? 7 : zoom === 'quarter' ? 14 : 30;
    let d0 = dayStart(addDays(lo, -Math.min(pad, 3)));
    let d1 = dayEnd(addDays(hi, pad));
    const dd = new Date(d0);
    if (zoom === 'year' || zoom === 'quarter') d0 = new Date(dd.getFullYear(), dd.getMonth(), 1).getTime();
    if (zoom === 'month' || zoom === 'week') d0 = addDays(d0, -((new Date(d0).getDay() + 6) % 7)); // Monday
    return { d0, d1, ppd: PX_PER_DAY[zoom], zoom };
  }
  const tlX = (ms, dom) => ((ms - dom.d0) / DAY) * dom.ppd;
  const tlWidth = (dom) => Math.ceil(((dom.d1 - dom.d0) / DAY) * dom.ppd) + 1;
  /** axis: { top:[{x,w,label}], bottom:[{x,w,label,major}], grid:[{x,major}] } for the [d0,d1] domain */
  function tlAxis(dom, lang) {
    const l = lang === 'en' ? 'en' : 'th';
    const top = [];
    const bottom = [];
    const grid = [];
    const X = (ms) => tlX(ms, dom);
    const months = (labelFn, into) => {
      let d = new Date(new Date(dom.d0).getFullYear(), new Date(dom.d0).getMonth(), 1);
      while (d.getTime() <= dom.d1) {
        const next = new Date(d.getFullYear(), d.getMonth() + 1, 1);
        const x0 = Math.max(0, X(d.getTime()));
        const x1 = X(Math.min(next.getTime(), dom.d1));
        into.push({ x: x0, w: x1 - x0, label: labelFn(d), major: d.getMonth() === 0 });
        d = next;
      }
    };
    if (dom.zoom === 'week' || dom.zoom === 'month') {
      months((d) => `${monthName(d.getMonth(), l, true)} ${yearLabel(d.getFullYear(), l)}`, top);
      if (dom.zoom === 'week') {
        for (let t = dom.d0; t <= dom.d1; t = addDays(t, 1)) {
          const d = new Date(t);
          bottom.push({ x: X(t), w: dom.ppd, label: String(d.getDate()), sub: (l === 'th' ? TH_D_SHORT : EN_D_SHORT)[d.getDay()], major: d.getDay() === 1 });
          grid.push({ x: X(t), major: d.getDay() === 1 });
        }
      } else {
        for (let t = dom.d0; t <= dom.d1; t = addDays(t, 7)) {
          const d = new Date(t);
          bottom.push({ x: X(t), w: dom.ppd * 7, label: String(d.getDate()), major: d.getDate() <= 7 });
          grid.push({ x: X(t), major: d.getDate() <= 7 });
        }
      }
    } else {
      // quarter / year: the top row = years, the bottom row = months
      let y = new Date(dom.d0).getFullYear();
      while (new Date(y, 0, 1).getTime() <= dom.d1) {
        const x0 = Math.max(0, X(new Date(y, 0, 1).getTime()));
        const x1 = X(Math.min(new Date(y + 1, 0, 1).getTime(), dom.d1));
        top.push({ x: x0, w: x1 - x0, label: String(yearLabel(y, l)), major: true });
        y++;
      }
      months((d) => monthName(d.getMonth(), l), bottom);
      for (const b of bottom) grid.push({ x: b.x, major: b.major });
    }
    return { top, bottom, grid };
  }
  /** one bar: { x, w, tail:{x,w}|null (a stale stretch), ticks:[{x,kind,at}], end:x } */
  function tlBar(t, span, now, dom, staleSince) {
    const x0 = tlX(span.start, dom);
    const x1 = tlX(span.end, dom);
    const w = Math.max(6, x1 - x0);
    const ticks = [];
    let lastX = -99;
    for (const e of t.timeline || []) {
      if (!EVENT_TICKS.has(e.event)) continue;
      const at = ts(e.at);
      if (at == null) continue;
      const x = tlX(at, dom);
      if (x < x0 - 1 || x > x0 + w + 1) continue;
      if (Math.abs(x - lastX) < 4 && e.event !== 'handover') continue;
      lastX = x;
      ticks.push({ x, kind: e.event, at });
      if (ticks.length >= 60) break;
    }
    let tail = null;
    if (staleSince != null) {
      const tx = tlX(Math.max(staleSince, span.start), dom);
      tail = { x: tx, w: Math.max(0, x0 + w - tx) };
    }
    return { x: x0, w, tail, ticks, end: x0 + w };
  }

  return {
    MIN, HOUR, DAY, STALE_DAYS, OLD_DONE_DAYS, STATUSES, ZOOMS, PX_PER_DAY, GEOM,
    ts, dayStart, dayEnd, addDays, addMonths, daysInMonth, startOfMonth, monthName, yearLabel, diffParts, fmtDuration, fmtDate,
    normStatus, isOpenStatus, taskStart, lastActivity, taskSpan, staleInfo, hasHandover,
    rangeOverlaps, presetRange, todayRange, rangeIsToday, rankLanes, matchLanes, rangeLabel, monthGrid, weekdayNames, moveDay, pickDay, yearPageStart,
    PRIOS, prioOf, prioRank, laneKey, fitScroll, summarize, topOpen, MZOOMS, buildForest, analyze, applyFilters, statusMatch, buildVisible, flatten, oldDoneTree, layoutMap, edgeRoute, windowNodes,
    zoomFor, tlDomain, tlX, tlWidth, tlAxis, tlBar,
  };
});

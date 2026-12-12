/* Agent Office — the "แผนที่งาน / Task map" tab (v1.11 Task map). READ-ONLY: it only GETs /api/tasks (token header, same as
 * the other panels) and re-reads when the server's `tasks` SSE ping arrives (or every 30 s while the tab is open).
 *
 * One component, three modes: Compact (in the 420px panel), Full view (an overlay on the office stage with the detail
 * sheet docked on the right; the panel stays usable) and — inside either — three views: Map (a tidy tree per lane),
 * List (an indented outline: the screen-reader / phone friendly one) and Timeline (a Gantt, web/taskmap-tl.js).
 *
 * Long-running work: every task shows its span + a human duration, open tasks show "open for …", an open task with no
 * event for > 14 days is marked "stale", and an OPEN task is never auto-collapsed however old. Many unrelated trees:
 * roots are grouped into collapsible lanes by task-id prefix. A date range (calendar popover, web/taskmap-cal.js)
 * keeps the tasks whose active span overlaps it. Everything is windowed (only what is near the viewport is mounted)
 * so 500+ tasks over two years stay smooth. All math lives in web/taskmap-core.js. Text always goes through esc(). */
(function (root) {
  'use strict';
  const O = (root.Office = root.Office || {});
  const C = O.TaskMapCore;
  const T = (k, v) => O.t(k, v);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const qs = new URLSearchParams(root.location ? root.location.search : '');
  const lang = () => (O.getLang() === 'en' ? 'en' : 'th');
  const STORE_KEY = 'office.taskmap.v1';
  const POLL_MS = 30000;

  /* ================================================================ pixel icons (7x7 bitmaps → crisp SVG rects) */
  const BM = {
    pending: ['1111111', '1000001', '1000001', '1000001', '1000001', '1000001', '1111111'],
    in_progress: ['0100000', '0110000', '0111000', '0111100', '0111000', '0110000', '0100000'],
    blocked: ['1111111', '1110111', '1110111', '1110111', '1111111', '1110111', '1111111'],
    completed: ['0000001', '0000011', '1000110', '1101100', '0111000', '0010000', '0000000'],
    failed: ['1100011', '0110110', '0011100', '0001000', '0011100', '0110110', '1100011'],
    start: ['0100000', '0110000', '0111000', '0111100', '0111000', '0110000', '0100000'],
    assign: ['0001000', '0000100', '0000010', '1111111', '0000010', '0000100', '0001000'],
    handover: ['0010000', '0111110', '0010000', '0000000', '0000100', '0111110', '0000100'],
    agent_result: ['0001000', '0011100', '0111110', '1111111', '0111110', '0011100', '0001000'],
    dispatch_result: ['0001000', '0010100', '0100010', '1000001', '0100010', '0010100', '0001000'],
    qa_verdict: ['0000001', '0000011', '1000110', '1101100', '0111000', '0010000', '0000000'],
    blocker: ['1111111', '1110111', '1110111', '1110111', '1111111', '1110111', '1111111'],
    completion: ['0000001', '0000011', '1000110', '1101100', '0111000', '0010000', '0000000'],
    session_end: ['0011100', '0110000', '1100000', '1100000', '1100000', '0110000', '0011100'],
    other: ['0000000', '0011100', '0111110', '0111110', '0111110', '0011100', '0000000'],
    expand: ['1111000', '1000000', '1011111', '1010001', '1010001', '0010001', '0011111'],
    shrink: ['0000111', '0000001', '1111101', '1000101', '1000101', '1000100', '1111100'],
    search: ['0111000', '1000100', '1000100', '1000100', '0111000', '0000100', '0000011'],
    cal: ['1010101', '1111111', '1000001', '1010101', '1000001', '1010101', '1111111'],
    zz: ['1111000', '0010000', '0100000', '1111000', '0001111', '0000010', '0000100'],
    clock: ['0111110', '1001001', '1001001', '1001111', '1000001', '1000001', '0111110'],
    close: ['1100011', '0110110', '0011100', '0001000', '0011100', '0110110', '1100011'],
    caret_r: ['0100000', '0110000', '0111000', '0111100', '0111000', '0110000', '0100000'],
    caret_d: ['0000000', '1111111', '0111110', '0011100', '0001000', '0000000', '0000000'],
    today: ['0001000', '0001000', '0011100', '1111111', '0011100', '0001000', '0001000'],
  };
  const bmCache = new Map();
  /** HTML of a pixel icon; `px` = size of one bitmap pixel (2 → 14px) */
  function px(name, size, cls) {
    const k = `${name}|${size}|${cls || ''}`;
    if (bmCache.has(k)) return bmCache.get(k);
    const rows = BM[name] || BM.other;
    let r = '';
    rows.forEach((row, y) => [...row].forEach((c, x) => { if (c === '1') r += `<rect x="${x}" y="${y}" width="1" height="1"/>`; }));
    const html = `<svg class="px-icon ${cls || 'tm-ico'}" width="${7 * size}" height="${7 * size}" viewBox="0 0 7 7" shape-rendering="crispEdges" fill="currentColor" aria-hidden="true">${r}</svg>`;
    bmCache.set(k, html);
    return html;
  }

  /* ================================================================ portraits (cached as CSS rules; letter fallback) */
  const portraitCss = new Map();
  let portraitStyle = null;
  let portraitMiss = false;
  function portraitUrl(role) {
    try {
      const cv = document.createElement('canvas');
      cv.width = 32;
      cv.height = 32;
      O.Sprites.drawAvatar(cv, role, { anim: 'portrait' });
      const d = cv.getContext('2d').getImageData(0, 0, 32, 32).data;
      for (let i = 3; i < d.length; i += 4) if (d[i]) return cv.toDataURL();
    } catch (e) { /* sprites not ready / tainted canvas: letter fallback */ }
    return null;
  }
  function portrait(role, cls) {
    const name = role === 'owner' ? T('tm.by.owner') : role === 'unknown' ? T('tm.by.unknown') : O.roleName(role);
    if (role === 'owner' || role === 'unknown' || !role) return `<span class="tm-pt ${cls || ''}" data-role="${role === 'owner' ? 'owner' : 'none'}" role="img" aria-label="${esc(name)}">${role === 'owner' ? 'OW' : '?'}</span>`;
    let ok = portraitCss.get(role);
    if (ok === undefined) {
      const u = portraitUrl(role);
      if (u) {
        if (!portraitStyle) {
          portraitStyle = document.createElement('style');
          portraitStyle.id = 'tmPortraits';
          document.head.appendChild(portraitStyle);
        }
        portraitStyle.appendChild(document.createTextNode(`.tm-pt[data-role="${String(role).replace(/[^\w-]/g, '')}"]{background-image:url(${u})}`));
        portraitCss.set(role, true);
        ok = true;
      } else {
        portraitMiss = true;
        ok = false;
      }
    }
    const letter = ok ? '' : esc(String(O.roleName(role) || role).slice(0, 1).toUpperCase());
    return `<span class="tm-pt ${cls || ''}" data-role="${esc(String(role).replace(/[^\w-]/g, ''))}" role="img" aria-label="${esc(name)}">${letter}</span>`;
  }
  const chip = (eng, cls) => `<span class="engine-chip sm ${cls || ''}" data-engine="${esc(eng)}">${esc(eng === 'codex' ? 'CODEX' : eng === 'claude' ? 'CLAUDE' : 'AGENT')}</span>`;
  const byTag = (c) => `<span class="tm-by" data-by="${esc(c)}"${c === 'unknown' ? ` title="${esc(T('tm.unknownHelp'))}"` : ''}>${esc(T('tm.by.' + (['owner', 'angpao'].includes(c) ? c : 'unknown')))}</span>`;
  const prioBadge = (p) => `<span class="tm-prio" data-p="${p ? esc(p) : 'none'}" title="${esc(T('tm.prio.label') + ': ' + (p || T('tm.prio.none')))}">${p ? esc(p) : '—'}</span>`;
  const roleName = (r) => (r === 'owner' ? T('tm.by.owner') : r === 'unknown' ? T('tm.by.unknown') : O.roleName(r));

  /* ================================================================ state */
  const S = {
    prio: new Set(),
    source: null,
    data: null, // { tasks, edges, sig, generatedAt }
    loading: false,
    err: null,
    status: 'all',
    q: '',
    mine: false,
    stale: false,
    range: null,
    lanes: new Set(),
    view: qs.get('tmview') || 'map',
    zoom: qs.get('tmzoom') || null, // null = auto
    collapsed: new Set(),
    laneCollapsed: new Set(),
    showOld: new Set(),
    sel: null,
    focusKey: null,
    detail: false,
    expanded: false,
    nowFixed: qs.get('tmNow') ? Date.parse(qs.get('tmNow')) || null : null,
    evAll: false,
  };
  const M = { forest: null, info: null, filt: null, visible: [], rows: [], rowIndex: new Map(), shown: 0, edges: [] };
  const hosts = [];

  const now = () => (S.nowFixed != null ? S.nowFixed : Date.now());
  const fmtD = (ms, o) => C.fmtDate(ms, lang(), now(), o);
  const span = (id) => M.info.task.get(id).span;
  const taskOf = (id) => (M.forest ? M.forest.byId.get(id) : null);

  function saveState() {
    try {
      root.localStorage.setItem(STORE_KEY, JSON.stringify({ c: [...S.collapsed], lc: [...S.laneCollapsed], v: S.view, z: S.zoom }));
    } catch (e) { /* private mode */ }
  }
  function loadState() {
    try {
      const j = JSON.parse(root.localStorage.getItem(STORE_KEY) || 'null');
      if (!j) return;
      if (Array.isArray(j.c)) S.collapsed = new Set(j.c.filter((x) => typeof x === 'string').slice(0, 5000));
      if (Array.isArray(j.lc)) S.laneCollapsed = new Set(j.lc.filter((x) => typeof x === 'string'));
      if (!qs.get('tmview') && ['map', 'list', 'timeline'].includes(j.v)) S.view = j.v;
      if (!qs.get('tmzoom') && C.ZOOMS.includes(j.z)) S.zoom = j.z;
    } catch (e) { /* ignore */ }
  }

  /* ================================================================ model */
  function recompute() {
    const tasks = S.data ? S.data.tasks : [];
    M.forest = C.buildForest(tasks);
    M.info = C.analyze(M.forest, now());
    M.edges = S.data ? S.data.edges || [] : [];
    refilter();
  }
  function refilter() {
    if (!M.forest) return;
    const f = { status: S.status, q: S.q, mine: S.mine, stale: S.stale, prio: S.prio, range: S.range, lanes: S.lanes };
    M.filt = C.applyFilters(M.forest, M.info, f);
    M.visible = C.buildVisible(M.forest, M.info, M.filt, { collapsed: S.collapsed, laneCollapsed: S.laneCollapsed, showOld: S.showOld, now: now() });
    M.rows = C.flatten(M.visible);
    M.rowIndex = new Map();
    M.rows.forEach((r, i) => {
      r.key = r.type === 'lane' ? 'L:' + r.key : r.type === 'stub' ? 'S:' + r.key : 'T:' + r.id;
      M.rowIndex.set(r.key, i);
    });
    M.shown = M.rows.filter((r) => r.type === 'task').length;
    for (const h of hosts) h.layout = null;
  }
  const laneLabel = (k) => (k ? k : T('tm.lane.other'));
  const hasFilters = () => S.status !== 'all' || S.q.trim() || S.mine || S.stale || S.prio.size || S.range || S.lanes.size;
  const rowKeyOfTask = (id) => 'T:' + id;
  /** the one row with tabindex=0 (roving tabindex): the remembered focus, else the first row */
  const fk = () => (S.focusKey && M.rowIndex.has(S.focusKey) ? S.focusKey : M.rows[0] ? M.rows[0].key : null);

  function counts() {
    const c = { all: 0, open: 0, done: 0, blocked: 0, stale: 0 };
    if (!M.info) return c;
    for (const f of M.info.task.values()) {
      c.all++;
      if (f.status === 'completed') c.done++;
      else if (f.status === 'blocked' || f.status === 'failed') c.blocked++;
      else c.open++;
      if (f.stale) c.stale++;
    }
    return c;
  }

  /* ================================================================ data */
  let loadTimer = 0;
  let pollTimer = 0;
  let inflight = false;
  /** run a re-render that may replace the focused element; focus moves to its equivalent (same data-key / data-slot /
   *  data-act / id in the same host), with the caret of a text field kept */
  function keepFocus(fn) {
    const a = document.activeElement;
    const host = a && a !== document.body && a.closest ? a.closest('#tmPanel, #tmEx') : null;
    if (!host) return fn();
    const d = a.dataset || {};
    const sel = d.key ? `[data-key="${CSS.escape(d.key)}"]` : d.slot ? `[data-slot="${CSS.escape(d.slot)}"]` : d.act ? `[data-act="${CSS.escape(d.act)}"]` : a.id ? '#' + CSS.escape(a.id) : null;
    const caret = typeof a.selectionStart === 'number' ? [a.selectionStart, a.selectionEnd] : null;
    const out = fn();
    if (!sel || (a.isConnected && document.activeElement === a)) return out;
    const root = document.getElementById(host.id);
    const next = root && root.querySelector(sel);
    if (next && !next.hidden) {
      next.focus({ preventScroll: true });
      if (caret && typeof next.setSelectionRange === 'function') try { next.setSelectionRange(caret[0], caret[1]); } catch { /* not a text field */ }
    }
    return out;
  }
  async function load(force) {
    if (!S.source || inflight) return;
    inflight = true;
    if (!S.data) {
      S.loading = true;
      keepFocus(renderAll);
    }
    try {
      const sig = S.data && S.data.sig && !force ? '?since=' + encodeURIComponent(S.data.sig) : '';
      const j = await S.source.getJSON('/api/tasks' + sig);
      if (j && j.unchanged) {
        S.err = null;
      } else if (j && Array.isArray(j.tasks)) {
        S.data = { tasks: j.tasks, edges: Array.isArray(j.edges) ? j.edges : [], sig: j.sig || null, generatedAt: j.generatedAt || null };
        S.err = null;
        recompute();
        if (S.sel && !taskOf(S.sel)) S.sel = null;
      } else throw new Error('bad payload');
    } catch (e) {
      S.err = e || new Error('x');
    } finally {
      S.loading = false;
      inflight = false;
    }
    keepFocus(renderAll);
    if (S.data && !hooked) {
      hooked = true;
      if ([...qs.keys()].some((k) => k.startsWith('tm') && k !== 'tmNow')) testHooks();
    }
  }
  let hooked = false;
  function ping() {
    clearTimeout(loadTimer);
    loadTimer = setTimeout(() => load(false), 300);
  }
  const tabVisible = () => {
    const p = document.getElementById('panel-taskmap');
    return S.expanded || (p && !p.hidden);
  };
  function startPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (document.hidden || !tabVisible()) return;
      load(false);
    }, POLL_MS);
  }

  /* ================================================================ host (compact panel / full-view overlay) */
  function makeHost(el, expanded) {
    const h = { el, expanded, layout: null, mounted: null, nodeEls: new Map(), edgeSig: '', canvas: null, inner: null, svg: null, raf: 0, ro: null, lastLangSig: '' };
    hosts.push(h);
    return h;
  }
  const hostOf = (n) => hosts.find((h) => h.el.contains(n));
  const activeHosts = () => (S.expanded ? hosts.filter((h) => h.expanded) : hosts.filter((h) => !h.expanded));

  function skeleton(h) {
    const ex = h.expanded;
    const iconBtn = (act, name, label, extra) => `<button type="button" class="tm-btn" data-act="${act}" ${extra || ''}>${px(name, 2)}<span>${esc(label)}</span></button>`;
    const seg = (k, lab, dot) => `<button type="button" class="mon-f" data-f="${k}" aria-pressed="false">${dot ? `<span class="dot" data-s="${dot}" aria-hidden="true"></span>` : ''}<span>${esc(lab)}</span> <span class="count" data-cnt="${k}">0</span></button>`;
    const viewSeg = `<div class="mon-seg" role="group" aria-label="${esc(T('tm.viewAria'))}"><button type="button" class="mon-f" data-v="map" aria-pressed="false">${esc(T('tm.viewMap'))}</button><button type="button" class="mon-f" data-v="list" aria-pressed="false">${esc(T('tm.viewList'))}</button><button type="button" class="mon-f" data-v="timeline" aria-pressed="false">${esc(T('tm.viewTimeline'))}</button></div>`;
    const zoomSeg = `<div class="mon-seg tm-zoom" role="group" aria-label="${esc(T('tm.tl.zoomAria'))}" data-slot="zoom">${C.ZOOMS.map((z) => `<button type="button" class="mon-f" data-zoom="${z}" aria-pressed="false">${esc(T('tm.tl.' + z))}</button>`).join('')}</div><button type="button" class="tm-btn" data-act="today" data-slot="today" title="${esc(T('tm.tl.goToday'))}">${px('today', 2)}<span>${esc(T('tm.tl.today'))}</span></button>`;
    h.el.innerHTML = `<div class="tm-main" data-slot="main">
      <div class="tm-bars">
        <div class="tm-bar tm-bar-top">
          <label class="tm-search"><span class="tm-search-ico" aria-hidden="true">${px('search', 2)}</span><input type="search" data-slot="q" value="${esc(S.q)}" placeholder="${esc(T('tm.search'))}" aria-label="${esc(T('tm.searchAria'))}" autocomplete="off"></label>
          ${ex ? '' : iconBtn('expand', 'expand', T('tm.full'))}
        </div>
        <div class="tm-bar"><div class="mon-seg" role="group" aria-label="${esc(T('tm.fAria'))}">${seg('all', T('tm.fAll'))}${seg('open', T('tm.fOpen'), 'working')}${seg('done', T('tm.fDone'), 'done')}${seg('blocked', T('tm.fBlocked'), 'waiting')}</div>
        </div>
        <div class="tm-bar tm-bar-date">
          <button type="button" class="tm-btn tm-date-btn" data-act="date" aria-haspopup="dialog" aria-expanded="false">${px('cal', 2)}<span data-slot="dateLabel">${esc(T('tm.date'))}</span></button>
          <span data-slot="chip"></span>
          <button type="button" class="tm-btn" data-act="stale" aria-pressed="false" title="${esc(T('tm.staleOnlyHelp'))}">${px('zz', 2)}<span>${esc(T('tm.staleOnly'))}</span> <span class="count" data-cnt="stale">0</span></button>
          <button type="button" class="tm-btn" data-act="mine" aria-pressed="false"><span class="tm-chk" aria-hidden="true"></span><span>${esc(T('tm.mine'))}</span></button>
        </div>
        <div class="tm-lanes" data-slot="lanes" role="group" aria-label="${esc(T('tm.lane.filter'))}"></div>
        <div class="tm-bar tm-prios" data-slot="prios" role="group" aria-label="${esc(T('tm.prio.filter'))}">${['P0', 'P1', 'P2', 'P3', '-'].map((p) => `<button type="button" class="tm-lchip tm-pchip" data-prio="${p}" aria-pressed="false">${prioBadge(p === '-' ? null : p)}</button>`).join('')}</div>
        <div class="tm-bar tm-bar-view">${viewSeg}<button type="button" class="tm-btn" data-act="collapseAll" data-slot="collapseAll"><span aria-hidden="true">−</span><span data-slot="collapseLabel">${esc(T('tm.collapseAll'))}</span></button>${zoomSeg}</div>
      </div>
      <p class="tm-sum" role="status" data-slot="sum"></p>
      <div class="tm-body" data-slot="body"></div>
      <ul class="tm-legend" data-slot="legend" aria-label="${esc(T('tm.legend.aria'))}"></ul>
      <p class="tm-hint" data-slot="hint"></p>
    </div>
    <div class="tm-detail" data-slot="detail" hidden></div>`;
    h.slot = {};
    h.el.querySelectorAll('[data-slot]').forEach((n) => { h.slot[n.dataset.slot] = n; });
    h.mounted = null;
    h.nodeEls = new Map();
    h.layout = null;
    h.lanesSig = '';
    h.chipSig = null;
    h.langSig = lang();
  }

  /* ---------------- toolbar sync ---------------- */
  function syncBar(h) {
    const c = counts();
    h.el.querySelectorAll('[data-f]').forEach((b) => b.setAttribute('aria-pressed', String(S.status === b.dataset.f)));
    h.el.querySelectorAll('[data-cnt]').forEach((n) => { n.textContent = c[n.dataset.cnt]; });
    h.el.querySelectorAll('[data-v]').forEach((b) => b.setAttribute('aria-pressed', String(S.view === b.dataset.v)));
    const set = (sel, v) => { const n = h.el.querySelector(sel); if (n) n.setAttribute('aria-pressed', String(v)); };
    set('[data-act="stale"]', S.stale);
    set('[data-act="mine"]', S.mine);
    const dateBtn = h.el.querySelector('[data-act="date"]');
    if (dateBtn) dateBtn.setAttribute('aria-expanded', String(!!(O.TaskCal && O.TaskCal.isOpen() && h.calOpen)));
    const chipSig = S.range ? `${S.range.from}|${S.range.to}|${lang()}` : '';
    if (chipSig !== h.chipSig) {
      h.chipSig = chipSig;
      h.slot.dateLabel.textContent = S.range ? T('tm.date') : T('tm.dateAny');
      if (S.range) {
        const lab = C.rangeLabel(S.range, lang(), now());
        h.slot.chip.innerHTML = `<span class="tm-chip"><span class="tm-chip-t">${esc(lab)}</span><button type="button" class="tm-chip-x" data-act="dateClear" aria-label="${esc(T('tm.dateChipAria', { r: lab }))}" title="${esc(T('tm.dateClear'))}">${px('close', 1.5)}</button></span>`;
      } else h.slot.chip.innerHTML = '';
    }
    h.el.querySelectorAll('[data-prio]').forEach((b) => b.setAttribute('aria-pressed', String(S.prio.has(b.dataset.prio))));
    // lanes
    const lanes = M.info ? M.info.lanes : [];
    const ls = lanes.map((l) => `${l.key}:${l.total}:${S.lanes.has(l.key)}`).join('|') + lang();
    if (ls !== h.lanesSig) {
      h.lanesSig = ls;
      h.slot.lanes.hidden = lanes.length < 2;
      h.slot.lanes.innerHTML = lanes.map((l) => `<button type="button" class="tm-lchip" data-lane="${esc(l.key)}" aria-pressed="${S.lanes.has(l.key)}"><span class="tm-lchip-k">${esc(laneLabel(l.key))}</span><span class="count">${l.total}</span></button>`).join('');
    }
    // timeline-only controls / collapse label
    const tl = S.view === 'timeline';
    if (h.slot.zoom) h.slot.zoom.hidden = !tl;
    if (h.slot.today) h.slot.today.hidden = !tl;
    h.el.querySelectorAll('[data-zoom]').forEach((b) => b.setAttribute('aria-pressed', String(h.zoomNow === b.dataset.zoom)));
    const anyCol = S.collapsed.size > 0;
    h.slot.collapseAll.hidden = false;
    h.slot.collapseAll.dataset.act = anyCol ? 'expandAll' : 'collapseAll';
    h.slot.collapseAll.firstElementChild.textContent = anyCol ? '+' : '−';
    h.slot.collapseLabel.textContent = anyCol ? T('tm.expandAll') : T('tm.collapseAll');
  }

  /* ---------------- summary + legend ---------------- */
  function syncSummary(h) {
    const c = counts();
    if (!c.all) {
      h.slot.sum.innerHTML = '';
      return;
    }
    const inf = M.info;
    const w = (st) => (([...inf.task.values()].filter((f) => f.status === st).length / c.all) * 100).toFixed(1) + '%';
    const filtered = M.filt && (M.filt.active || S.lanes.size);
    h.slot.sum.innerHTML = `<span>${esc(T('tm.sum', { n: '§n', d: '§d', o: '§o' })).replace('§n', `<b>${c.all}</b>`).replace('§d', `<b>${c.done}</b>`).replace('§o', `<b>${c.all - c.done}</b>`)}</span>${filtered ? `<span class="tm-sum-shown">${esc(T('tm.sumShown', { s: M.shown, n: c.all }))}</span>` : ''}${c.stale ? `<span class="tm-sum-stale">${px('zz', 1.5)}${esc(T('tm.sumStale', { n: c.stale }))}</span>` : ''}<span class="tm-prog" aria-hidden="true"><i style="width:${w('completed')};background:var(--st-done)"></i><i style="width:${w('in_progress')};background:var(--st-working)"></i><i style="width:${w('blocked')};background:var(--st-waiting)"></i><i style="width:${w('failed')};background:var(--st-error)"></i></span>`;
  }
  function syncLegend(h) {
    const key = lang() + S.view;
    if (h.legendKey === key) return;
    h.legendKey = key;
    const stIcon = (s) => `<span class="tm-lg-st" data-status="${s}">${px(s, 1.5)}${esc(T('tm.st.' + s))}</span>`;
    if (S.view === 'timeline') {
      h.slot.legend.innerHTML = `<li>${['pending', 'in_progress', 'blocked', 'completed', 'failed'].map((s) => stIcon(s)).join('</li><li>')}</li><li><span class="tl-lg-tick" data-k="handover" aria-hidden="true"></span>${esc(T('tm.handover'))}</li><li><span class="tl-lg-hatch" aria-hidden="true"></span>${esc(T('tm.tl.staleTail'))}</li><li><span class="tl-lg-today" aria-hidden="true"></span>${esc(T('tm.tl.today'))}</li>`;
      return;
    }
    h.slot.legend.innerHTML = `<li><svg class="l" width="26" height="6" aria-hidden="true"><path d="M0 3H26" stroke="var(--tm-edge)" stroke-width="2"/></svg>${esc(T('tm.legend.parent'))}</li><li><svg class="l" width="26" height="6" aria-hidden="true"><path d="M0 3H26" stroke="var(--tm-depends)" stroke-width="2" stroke-dasharray="6 4"/></svg>${esc(T('tm.legend.depends'))}</li><li><svg class="l" width="26" height="6" aria-hidden="true"><path d="M0 3H26" stroke="var(--text-faint)" stroke-width="2" stroke-dasharray="2 4"/></svg>${esc(T('tm.legend.related'))}</li><li>${['pending', 'in_progress', 'blocked', 'completed', 'failed'].map((s) => stIcon(s)).join('</li><li>')}</li><li><span class="tm-badge tm-badge-static" aria-hidden="true">⇄</span>${esc(T('tm.handover'))}</li><li><span class="tm-badge tm-badge-zz tm-badge-static" aria-hidden="true">${px('zz', 1.5, 'tm-ico')}</span>${esc(T('tm.stale'))}</li>`;
  }

  /* ---------------- text helpers shared by the views ---------------- */
  function durText(id, short) {
    const s = span(id);
    if (!s) return '';
    return C.fmtDuration(s.start, s.end, lang(), { short: !!short });
  }
  const whoOf = (t) => {
    if (t.completedBy) return { role: t.completedBy.role, engine: t.completedBy.engine, kind: 'done' };
    let best = null;
    for (const a of t.agents || []) if (a.role !== 'angpao' || !best) if (!best || String(a.lastAt) > String(best.lastAt)) best = a;
    // prefer a non-orchestrator when there is one
    const workers = (t.agents || []).filter((a) => a.role !== 'angpao');
    if (workers.length) best = workers.reduce((x, y) => (String(y.lastAt) > String(x.lastAt) ? y : x));
    return best ? { role: best.role, engine: best.engine, kind: normS(t) === 'in_progress' ? 'now' : 'last' } : null;
  };
  const normS = (t) => C.normStatus(t);
  const sinceText = (st) => T('tm.staleFor', { n: st.days });
  function createdText(t) {
    const s = C.taskStart(t);
    return s == null ? '—' : fmtD(s);
  }
  function nodeAria(t, f) {
    const w = whoOf(t);
    const s = f.span;
    return `${t.id} ${t.title || ''}. ${T('tm.prio.label')} ${f.prio || T('tm.prio.none')}. ${T('tm.st.' + f.status)}. ${T('tm.createdBy')} ${T('tm.by.' + (['owner', 'angpao'].includes(t.createdBy) ? t.createdBy : 'unknown'))} ${createdText(t)}.${s ? ' ' + (f.open ? T('tm.openFor', { t: C.fmtDuration(s.start, s.end, lang()) }) : T('tm.took', { t: C.fmtDuration(s.start, s.end, lang()) })) + '.' : ''}${f.stale ? ' ' + sinceText(f.stale) + '.' : ''}${w ? ` ${roleName(w.role)} ${w.engine}.` : ''}`;
  }

  /* ================================================================ MAP view */
  const geomOf = (h) => (h.expanded ? C.GEOM.expanded : C.GEOM.compact);
  const layoutOf = (h) => h.layout || (h.layout = C.layoutMap(M.visible, geomOf(h)));

  function nodeHTML(h, rec) {
    const t = taskOf(rec.id);
    const f = M.info.task.get(rec.id);
    const row = M.rows[M.rowIndex.get('T:' + rec.id)];
    const node = row && row.node;
    const w = whoOf(t);
    const sel = S.sel === rec.id;
    const ctx = !!(node && node.ctx);
    const match = !!S.q.trim() && M.filt.active && !ctx;
    const kids = node ? node.kids : 0;
    const col = !!(node && node.collapsed);
    const ex = h.expanded;
    // compact nodes keep icon + a SHORT status word (never an ellipsis); the full word is in the aria-label and detail
    const stName = T((ex ? 'tm.st.' : 'tm.stS.') + f.status);
    const tab = fk() === 'T:' + rec.id ? 0 : -1;
    const dur = f.span ? C.fmtDuration(f.span.start, f.span.end, lang(), { short: !ex }) : '';
    const dates = f.span ? (ex ? `${fmtD(f.span.start, { time: false })}${f.open ? '' : ' → ' + fmtD(f.span.end, { time: false })}` : '') : '';
    return `<div class="tm-node" role="treeitem" data-key="T:${esc(rec.id)}" data-id="${esc(rec.id)}" data-status="${f.status}" data-ctx="${ctx}" ${match ? 'data-match="true"' : ''} ${f.stale ? 'data-stale="true"' : ''} aria-level="${rec.depth + 2}" ${kids ? `aria-expanded="${!col}"` : ''} aria-selected="${sel}" aria-label="${esc(nodeAria(t, f))}" tabindex="${tab}" style="left:${rec.x}px;top:${rec.y}px;width:${rec.w}px;height:${rec.h}px">
      <span class="tm-main">
        <span class="tm-l1">${px(f.status, 2)}<span class="tm-id">${esc(t.id)}</span>${prioBadge(f.prio)}<span class="tm-stw">${esc(stName)}</span>${ex ? byTag(t.createdBy) : ''}</span>
        <span class="tm-title">${esc(t.title || t.id)}</span>
        <span class="tm-l3">${ex ? '' : byTag(t.createdBy)}${dates ? `<span class="tm-dates">${esc(dates)}</span>` : ''}${dur ? `<span class="tm-dur" title="${esc(f.open ? T('tm.openFor', { t: durText(rec.id) }) : T('tm.took', { t: durText(rec.id) }))}">${px('clock', 1.2)}${esc(dur)}</span>` : ''}</span>
      </span>
      <span class="tm-who">${w ? `${portrait(w.role)}${chip(w.engine)}` : `<span class="tm-by" data-by="unknown">—</span>`}${C.hasHandover(t) ? `<span class="tm-badge" title="${esc(T('tm.handover'))}" aria-hidden="true">⇄</span>` : ''}${f.stale ? `<span class="tm-badge tm-badge-zz" title="${esc(sinceText(f.stale))}" aria-hidden="true">${px('zz', 1.4, 'tm-ico')}</span>` : ''}</span>
      ${kids ? `<button type="button" class="tm-tog" tabindex="-1" data-tog="${esc(rec.id)}" aria-label="${esc(T('tm.col'))}" title="${esc(T('tm.col'))}">${col ? '+' : '−'}</button>` : ''}
      ${col && kids ? `<span class="tm-hidden-n">${esc(T('tm.hidden', { n: node.hidden }))}</span>` : ''}
    </div>`;
  }
  function laneHTML(h, lane, rec, widthPx) {
    const st = lane.stats;
    const label = laneLabel(lane.key);
    const last = st.last != null ? O.fmtAgo(new Date(st.last).toISOString(), now()) : '';
    const tab = fk() === 'L:' + lane.key ? 0 : -1;
    return `<div class="tm-lane" role="treeitem" data-key="L:${esc(lane.key)}" data-lane="${esc(lane.key)}" aria-level="1" aria-expanded="${!lane.collapsed}" tabindex="${tab}" aria-label="${esc(`${label}. ${T('tm.lane.counts', { o: st.open, d: st.done, b: st.blocked })}. ${last ? T('tm.lane.last', { t: last }) : ''}`)}" style="top:${rec.y}px;height:${rec.h}px;width:${widthPx}px">
      <span class="tm-lane-in"><span class="tm-lane-car" aria-hidden="true">${px(lane.collapsed ? 'caret_r' : 'caret_d', 1.5, 'tm-ico')}</span><span class="tm-lane-k">${esc(label)}</span><span class="tm-lane-n">${esc(T('tm.lane.counts', { o: st.open, d: st.done, b: st.blocked }))}</span>${st.stale ? `<span class="tm-lane-zz" title="${esc(T('tm.sumStale', { n: st.stale }))}">${px('zz', 1.4)}${st.stale}</span>` : ''}${last ? `<span class="tm-lane-last">${esc(T('tm.lane.last', { t: last }))}</span>` : ''}</span>
    </div>`;
  }
  function stubHTML(h, lane, rec) {
    const tab = fk() === 'S:' + lane.key ? 0 : -1;
    return `<button type="button" class="tm-stubnode" role="treeitem" data-key="S:${esc(lane.key)}" data-stub="${esc(lane.key)}" aria-level="2" tabindex="${tab}" style="left:${rec.x}px;top:${rec.y}px;width:${rec.w}px;height:${rec.h}px"><span>${esc(T('tm.old', { n: lane.stub.count }))}</span><span class="tm-stub-go">${esc(T('tm.oldShow'))}</span></button>`;
  }

  const tplEl = document.createElement('template');
  const build = (html) => {
    tplEl.innerHTML = html.trim();
    return tplEl.content.firstElementChild;
  };

  function mountMap(h) {
    const body = h.slot.body;
    body.innerHTML = `<div class="tm-canvas" data-ex="${h.expanded}" tabindex="-1"><div class="tm-inner" role="tree" aria-label="${esc(T('tm.mapAria'))}"><svg class="tm-svg" aria-hidden="true"><defs><marker id="tmah${h.expanded ? 'x' : 'c'}" viewBox="0 0 6 6" refX="6" refY="3" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" orient="auto"><path d="M0 0L6 3L0 6z" class="arr"/></marker></defs><g data-g></g></svg></div></div>`;
    h.canvas = body.firstElementChild;
    h.inner = h.canvas.firstElementChild;
    h.svgG = h.inner.querySelector('[data-g]');
    h.nodeEls = new Map();
    h.edgeSig = '';
    h.canvas.addEventListener('scroll', () => schedulePaint(h), { passive: true });
    if (root.ResizeObserver) {
      h.ro = new root.ResizeObserver(() => schedulePaint(h));
      h.ro.observe(h.canvas);
    }
    // drag to pan (pointer events; a click on a node is not a drag)
    let drag = null;
    h.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.tm-node,.tm-tog,.tm-lane,.tm-stubnode')) return;
      drag = { x: e.clientX, y: e.clientY, sl: h.canvas.scrollLeft, st: h.canvas.scrollTop };
      h.canvas.setPointerCapture && h.canvas.setPointerCapture(e.pointerId);
      h.canvas.classList.add('panning');
    });
    h.canvas.addEventListener('pointermove', (e) => {
      if (!drag) return;
      h.canvas.scrollLeft = drag.sl - (e.clientX - drag.x);
      h.canvas.scrollTop = drag.st - (e.clientY - drag.y);
    });
    const end = () => {
      drag = null;
      h.canvas.classList.remove('panning');
    };
    h.canvas.addEventListener('pointerup', end);
    h.canvas.addEventListener('pointercancel', end);
    h.mounted = 'map';
  }
  function schedulePaint(h) {
    if (h.raf) return;
    h.raf = requestAnimationFrame(() => {
      h.raf = 0;
      paintView(h);
    });
  }
  function edgeD(route) {
    return route.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join('');
  }
  function paintMap(h) {
    const L = layoutOf(h);
    h.inner.style.width = L.W + 'px';
    h.inner.style.height = L.H + 'px';
    h.svgG.parentNode.setAttribute('width', L.W);
    h.svgG.parentNode.setAttribute('height', L.H);
    const cv = h.canvas;
    const vp = { x: cv.scrollLeft, y: cv.scrollTop, w: cv.clientWidth || 600, h: cv.clientHeight || 420 };
    const keep = new Set([S.sel, S.focusKey && S.focusKey.startsWith('T:') ? S.focusKey.slice(2) : null].filter(Boolean));
    const win = C.windowNodes(L, vp, 0.6, keep);
    const want = new Map();
    const sigOf = (rec) => {
      const row = M.rows[M.rowIndex.get('T:' + rec.id)];
      const nd = row && row.node;
      return `${rec.x},${rec.y}|${S.sel === rec.id}|${nd && nd.ctx}|${nd && nd.collapsed}|${nd && nd.kids}|${fk() === 'T:' + rec.id}|${lang()}|${h.expanded}|${M.filt.active}|${!!S.q.trim()}`;
    };
    for (const rec of win) want.set('T:' + rec.id, { rec, sig: sigOf(rec) });
    const lanesByKey = new Map(M.visible.map((l) => [l.key, l]));
    const width = Math.max(L.W, vp.w);
    for (const lr of L.lanes) {
      const lane = lanesByKey.get(lr.key);
      want.set('L:' + lr.key, { rec: lr, lane, sig: `${lr.y}|${lane.collapsed}|${width}|${fk() === 'L:' + lr.key}|${lang()}|${lane.stats.total}|${lane.stats.open}|${lane.stats.last}` });
    }
    for (const sr of L.stubs) {
      const lane = lanesByKey.get(sr.key);
      want.set('S:' + sr.key, { rec: sr, lane, sig: `${sr.x},${sr.y}|${lane.stub.count}|${fk() === 'S:' + sr.key}|${lang()}` });
    }
    for (const [k, v] of h.nodeEls) {
      if (!want.has(k)) {
        v.el.remove();
        h.nodeEls.delete(k);
      }
    }
    const activeBefore = document.activeElement;
    for (const [k, w] of want) {
      const cur = h.nodeEls.get(k);
      if (cur && cur.sig === w.sig) continue;
      const html = k.startsWith('T:') ? nodeHTML(h, w.rec) : k.startsWith('L:') ? laneHTML(h, w.lane, w.rec, width) : stubHTML(h, w.lane, w.rec);
      const el = build(html);
      if (cur) {
        const hadFocus = cur.el === activeBefore;
        cur.el.replaceWith(el);
        if (hadFocus) el.focus({ preventScroll: true });
      } else h.inner.appendChild(el);
      h.nodeEls.set(k, { el, sig: w.sig });
    }
    // edges: parent always (windowed), depends / related for the selected task or while there are few of them
    const winIds = new Set(win.map((r) => r.id));
    const extra = M.edges.filter((e) => e.kind !== 'parent');
    const showAllExtra = extra.length <= 80;
    let svg = '';
    const hot = (e) => S.sel && (e.from === S.sel || e.to === S.sel);
    for (const e of M.edges) {
      if (!winIds.has(e.from) && !winIds.has(e.to)) continue;
      if (e.kind !== 'parent' && !showAllExtra && !hot(e)) continue;
      const route = C.edgeRoute(e.kind, e.from, e.to, L.pos, L.geom);
      if (!route) continue;
      const cls = `e-${e.kind}${S.sel ? (hot(e) ? ' hot' : ' dim') : ''}`;
      svg += `<path class="${cls}" d="${edgeD(route)}"${e.kind === 'depends' ? ` marker-end="url(#tmah${h.expanded ? 'x' : 'c'})"` : ''}/>`;
    }
    if (svg !== h.edgeSig) {
      h.edgeSig = svg;
      h.svgG.innerHTML = svg;
    }
  }

  /* ================================================================ LIST view */
  const LIST_H = { lane: 42, task: 62, stub: 46 };
  function listOffsets() {
    const off = new Array(M.rows.length + 1);
    off[0] = 0;
    M.rows.forEach((r, i) => { off[i + 1] = off[i] + LIST_H[r.type] + 4; });
    return off;
  }
  function mountList(h) {
    h.slot.body.innerHTML = `<div class="tm-listwrap" tabindex="-1"><ul class="tm-listin" role="tree" aria-label="${esc(T('tm.listAria'))}"></ul></div>`;
    h.canvas = h.slot.body.firstElementChild;
    h.inner = h.canvas.firstElementChild;
    h.nodeEls = new Map();
    h.canvas.addEventListener('scroll', () => schedulePaint(h), { passive: true });
    if (root.ResizeObserver) {
      h.ro = new root.ResizeObserver(() => schedulePaint(h));
      h.ro.observe(h.canvas);
    }
    h.mounted = 'list';
  }
  function listRowHTML(h, r, top, ht) {
    if (r.type === 'lane') {
      const st = r.lane.stats;
      return `<li role="none" class="tm-li" style="top:${top}px;height:${ht}px"><button type="button" role="treeitem" class="tm-orow tm-orow-lane" data-key="${esc(r.key)}" data-lane="${esc(r.lane.key)}" aria-level="1" aria-expanded="${!r.lane.collapsed}" tabindex="${fk() === r.key ? 0 : -1}">${px(r.lane.collapsed ? 'caret_r' : 'caret_d', 1.5, 'tm-ico')}<span class="tm-lane-k">${esc(laneLabel(r.lane.key))}</span><span class="tm-lane-n">${esc(T('tm.lane.counts', { o: st.open, d: st.done, b: st.blocked }))}</span></button></li>`;
    }
    if (r.type === 'stub') {
      return `<li role="none" class="tm-li" style="top:${top}px;height:${ht}px"><button type="button" role="treeitem" class="tm-orow tm-orow-stub" data-key="${esc(r.key)}" data-stub="${esc(r.stub && r.key.slice(2))}" aria-level="2" tabindex="${fk() === r.key ? 0 : -1}"><span>${esc(T('tm.old', { n: r.stub.count }))}</span><span class="tm-stub-go">${esc(T('tm.oldShow'))}</span></button></li>`;
    }
    const t = taskOf(r.id);
    const f = M.info.task.get(r.id);
    const w = whoOf(t);
    const nd = r.node;
    const dur = f.span ? C.fmtDuration(f.span.start, f.span.end, lang()) : '';
    return `<li role="none" class="tm-li" style="top:${top}px;height:${ht}px"><button type="button" role="treeitem" class="tm-orow" data-key="${esc(r.key)}" data-id="${esc(r.id)}" data-status="${f.status}" data-ctx="${nd.ctx}" ${f.stale ? 'data-stale="true"' : ''} aria-level="${r.level}" ${nd.kids ? `aria-expanded="${!nd.collapsed}"` : ''} aria-selected="${S.sel === r.id}" tabindex="${fk() === r.key ? 0 : -1}" aria-label="${esc(nodeAria(t, f))}" style="--ind:${r.depth * 16}px">
      ${px(f.status, 2)}
      <span class="tm-o-main"><span class="tm-o-top"><span class="tm-id">${esc(t.id)}</span>${prioBadge(f.prio)}${byTag(t.createdBy)}${C.hasHandover(t) ? `<span class="tm-badge tm-badge-static" aria-hidden="true">⇄</span>` : ''}${f.stale ? `<span class="tm-zzchip">${px('zz', 1.2)}${esc(T('tm.stale'))} ${f.stale.days}</span>` : ''}</span><span class="t">${esc(t.title || t.id)}</span><span class="tm-o-sub">${esc(fmtD(f.span ? f.span.start : null, { time: false }))}${f.span && !f.open ? ' → ' + esc(fmtD(f.span.end, { time: false })) : ''} · ${esc(f.open ? T('tm.openFor', { t: dur }) : dur)}</span></span>
      <span class="tm-who">${w ? `${portrait(w.role)}${chip(w.engine)}` : ''}</span>
    </button></li>`;
  }
  function paintList(h) {
    const off = listOffsets();
    h.inner.style.height = off[off.length - 1] + 'px';
    const top = h.canvas.scrollTop;
    const ht = h.canvas.clientHeight || 420;
    // binary search first visible row
    let lo = 0;
    let hi = M.rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (off[mid + 1] < top - ht * 0.5) lo = mid + 1;
      else hi = mid;
    }
    const first = lo;
    let last = first;
    while (last < M.rows.length && off[last] < top + ht * 1.5) last++;
    const want = new Map();
    for (let i = first; i < last; i++) {
      const r = M.rows[i];
      want.set(r.key, { i, r, sig: `${i}|${S.sel === r.id}|${fk() === r.key}|${r.node ? r.node.ctx + '' + r.node.collapsed + r.node.kids : r.type === 'lane' ? r.lane.collapsed + '' + r.lane.stats.total : ''}|${lang()}` });
    }
    if (S.focusKey && M.rowIndex.has(S.focusKey)) {
      const i = M.rowIndex.get(S.focusKey);
      if (!want.has(S.focusKey)) want.set(S.focusKey, { i, r: M.rows[i], sig: `${i}|f|${S.sel}|${lang()}` });
    }
    for (const [k, v] of h.nodeEls) if (!want.has(k)) { v.el.remove(); h.nodeEls.delete(k); }
    const active = document.activeElement;
    for (const [k, w] of want) {
      const cur = h.nodeEls.get(k);
      if (cur && cur.sig === w.sig) continue;
      const el = build(listRowHTML(h, w.r, off[w.i], LIST_H[w.r.type]));
      if (cur) {
        const had = cur.el.contains(active);
        cur.el.replaceWith(el);
        if (had) { const b = el.querySelector('[data-key]'); b && b.focus({ preventScroll: true }); }
      } else h.inner.appendChild(el);
      h.nodeEls.set(k, { el, sig: w.sig });
    }
  }

  /* ================================================================ detail */
  function relBtn(id, label) {
    const t = taskOf(id);
    if (!t) return '';
    const st = normS(t);
    return `<li><button type="button" data-goto="${esc(id)}" aria-label="${esc(`${label} ${id} ${t.title || ''}`)}">${px(st, 1.5)}<span class="k">${esc(label)}</span><span class="tm-mono">${esc(id)}</span></button></li>`;
  }
  function detailHTML(t, withBack) {
    const f = M.info.task.get(t.id);
    const st = f.status;
    const w = whoOf(t);
    const creator = t.createdBy === 'angpao' ? `${portrait('angpao')}<b>${esc(roleName('angpao'))}</b>${byTag('angpao')}` : t.createdBy === 'owner' ? `${portrait('owner')}${byTag('owner')}` : `${byTag('unknown')} <span class="muted tm-small">${esc(T('tm.unknownHelp'))}</span>`;
    const start = C.taskStart(t);
    const sp = f.span;
    const fin = t.completedAt && C.ts(t.completedAt) != null
      ? `<dt>${esc(T('tm.finished'))}</dt><dd>${esc(fmtD(C.ts(t.completedAt)))}</dd>${t.completedBy ? `<dt>${esc(T('tm.finishedBy'))}</dt><dd>${portrait(t.completedBy.role)}<b>${esc(roleName(t.completedBy.role))}</b>${chip(t.completedBy.engine)}</dd>` : ''}`
      : `<dt>${esc(T('tm.finished'))}</dt><dd><span class="muted">${esc(T('tm.notFinished'))}</span></dd><dt>${esc(st === 'in_progress' || !w ? T('tm.pickedUp') : T('tm.lastBy'))}</dt><dd>${w ? `${portrait(w.role)}<b>${esc(roleName(w.role))}</b>${chip(w.engine)}` : `<span class="muted">${esc(T('tm.waitingPick'))}</span>`}</dd>`;
    const durLine = sp ? `<dt>${esc(T('tm.span'))}</dt><dd><span class="tm-spanline">${esc(fmtD(sp.start, { time: false }))}${f.open ? '' : ' → ' + esc(fmtD(sp.end, { time: false }))}</span><b class="tm-durb">${px('clock', 1.4)}${esc(f.open ? T('tm.openFor', { t: C.fmtDuration(sp.start, sp.end, lang()) }) : T('tm.took', { t: C.fmtDuration(sp.start, sp.end, lang()) }))}</b></dd>` : '';
    const lastAct = C.lastActivity(t);
    const staleLine = f.stale ? `<div class="td-stale" role="note">${px('zz', 2, 'tm-ico')}<div><b>${esc(T('tm.staleFor', { n: f.stale.days }))}</b><div class="tm-small">${esc(T('tm.staleHelp', { n: f.stale.days }))} · ${esc(T('tm.lastEvent'))} ${esc(fmtD(lastAct))}</div></div></div>` : '';
    const rel = [];
    const parent = M.forest.parentOf.get(t.id);
    if (parent) rel.push(relBtn(parent, T('tm.rel.parent')));
    for (const c of M.forest.children.get(t.id) || []) rel.push(relBtn(c, T('tm.rel.child')));
    for (const e of M.edges) {
      if (e.kind === 'depends' && e.from === t.id) rel.push(relBtn(e.to, T('tm.rel.depends')));
      if (e.kind === 'depends' && e.to === t.id) rel.push(relBtn(e.from, T('tm.rel.blocks')));
      if (e.kind === 'related' && (e.from === t.id || e.to === t.id)) rel.push(relBtn(e.from === t.id ? e.to : e.from, T('tm.rel.related')));
    }
    const q = t.qaApproved ? ['pass', T('tm.qaPass')] : st === 'failed' ? ['fail', T('tm.qaFail')] : ['wait', T('tm.qaWait')];
    const tlAll = t.timeline || [];
    const cap = S.evAll ? tlAll.length : 80;
    const tlShown = tlAll.slice(Math.max(0, tlAll.length - cap));
    const hidden = tlAll.length - tlShown.length;
    const blockAt = (tlAll.filter((e) => e.event === 'blocker').pop() || {}).at;
    const tl = tlShown.map((e, i) => {
      const a = e.actor || { role: 'unknown', engine: 'unknown' };
      const when = fmtD(C.ts(e.at));
      if (e.event === 'handover') {
        const to = e.to || (tlShown.slice(i + 1).find((x) => x.actor && (x.actor.role !== a.role || x.actor.engine !== a.engine)) || {}).actor;
        const fromE = (e.from && e.from.engine) || a.engine;
        const sentence = to ? T('tm.hoText', { from: roleName(a.role), fromEng: String(fromE).toUpperCase(), to: roleName(to.role), toEng: String(to.engine).toUpperCase() }) : T('tm.hoLast', { from: roleName(a.role), fromEng: String(fromE).toUpperCase() });
        return `<li data-ev="handover"><div class="td-evrow td-evrow-ho"><div class="tm-w0"><div class="ho">${portrait(a.role)}<span>${esc(sentence)}</span></div>${e.summary ? `<p class="td-evsum">${esc(e.summary)}</p>` : ''}<div class="td-evtop tm-mt">${chip(fromE)}${to ? '<span class="ho arrow">→</span>' + chip(to.engine) : ''}<span class="td-evtime">${esc(when)}</span></div></div></div></li>`;
      }
      const label = T(BM[e.event] && ['start', 'assign', 'agent_result', 'dispatch_result', 'qa_verdict', 'blocker', 'completion', 'session_end'].includes(e.event) ? 'tm.ev.' + e.event : 'tm.ev.other');
      return `<li data-ev="${esc(e.event)}"><div class="td-evrow">${portrait(a.role)}<div class="tm-w0"><div class="td-evtop"><span class="td-evname">${esc(roleName(a.role))}</span>${chip(a.engine)}<span class="td-evkind">${px(BM[e.event] ? e.event : 'other', 1.4, 'tm-ico')}${esc(label)}</span><span class="td-evtime">${esc(when)}</span></div>${e.summary ? `<p class="td-evsum">${esc(e.summary)}</p>` : ''}${a.model ? `<span class="td-evmodel">${esc(a.model)}</span>` : ''}</div></div></li>`;
    }).join('');
    const ags = (t.agents || []).length ? t.agents.map((g) => `<li class="tm-ag">${portrait(g.role)}<b>${esc(roleName(g.role))}</b>${chip(g.engine)}<span class="muted tm-mono tm-small">${esc(fmtD(C.ts(g.firstAt), { time: false }))} → ${esc(fmtD(C.ts(g.lastAt), { time: false }))}</span></li>`).join('') : `<li class="muted tm-ag">${esc(T('tm.agentsNone'))}</li>`;
    const blockers = (t.blockers || []).length ? `<section aria-labelledby="tdB"><h4 class="td-sec-t" id="tdB">${esc(T('tm.sec.blockers'))}</h4>${t.blockers.map((b) => `<div class="td-block">${px('blocker', 2, 'tm-ico')}<div><div>${esc(b)}</div>${blockAt ? `<div class="muted tm-mono tm-small">${esc(fmtD(C.ts(blockAt)))}</div>` : ''}</div></div>`).join('')}</section>` : '';
    const lane = f.lane;
    return `<div class="td">
      ${withBack ? `<button type="button" class="tm-btn td-back" data-act="back">← ${esc(T('tm.back'))}</button>` : ''}
      <section class="td-head" data-status="${st}" aria-labelledby="tdT">
        <div class="td-id"><span>${esc(t.id)}</span><span class="td-status">${px(st, 1.5, 'tm-ico')}${esc(T('tm.st.' + st))}</span><span class="td-qa" data-q="${q[0]}">${esc(T('tm.qa'))}: ${esc(q[1])}</span>${prioBadge(f.prio)}${lane ? `<span class="td-lane">${esc(f.lane || lane)}</span>` : ''}</div>
        <h3 class="td-title" id="tdT">${esc(t.title || t.id)}</h3>
        ${t.acceptance ? `<p class="td-accept"><b>${esc(T('tm.acceptance'))}</b> ${esc(t.acceptance)}</p>` : ''}
        <dl class="td-facts"><dt>${esc(T('tm.created'))}</dt><dd>${esc(start != null ? fmtD(start) : '—')}</dd><dt>${esc(T('tm.createdBy'))}</dt><dd>${creator}</dd>${fin}${durLine}</dl>
        ${staleLine}
      </section>
      ${blockers}
      ${rel.length ? `<section aria-labelledby="tdR"><h4 class="td-sec-t" id="tdR">${esc(T('tm.sec.rel'))}</h4><ul class="td-rel">${rel.join('')}</ul></section>` : ''}
      <section aria-labelledby="tdA"><h4 class="td-sec-t" id="tdA">${esc(T('tm.sec.agents'))}</h4><ul class="tm-aglist">${ags}</ul></section>
      <section aria-labelledby="tdTL"><h4 class="td-sec-t" id="tdTL">${esc(T('tm.sec.timeline'))}</h4>${hidden > 0 ? `<button type="button" class="tm-btn tm-more" data-act="moreEv">${esc(T('tm.moreEvents', { n: hidden }))}</button>` : ''}<ol class="td-rail">${tl}</ol></section>
    </div>`;
  }

  /* ================================================================ states + body orchestration */
  function bodyState() {
    if (!S.data) return S.err ? 'error' : 'loading';
    if (!S.data.tasks.length) return 'empty';
    if (M.filt && (M.filt.active || S.lanes.size) && !M.rows.length) return 'nomatch';
    return null;
  }
  function stateHTML(kind) {
    if (kind === 'loading') return `<div class="tm-skel" role="status" aria-label="${esc(T('tm.loading'))}"><i></i><i></i><i></i><i></i></div>`;
    if (kind === 'empty') return `<div class="tm-state empty">${portrait('angpao', 'lg')}<b>${esc(T('tm.empty'))}</b></div>`;
    if (kind === 'error') return `<div class="tm-state empty" role="alert"><span class="tm-err-ico">${px('failed', 3, 'tm-ico')}</span><b>${esc(T('tm.err'))}</b><span class="muted">${esc(T('tm.errHelp'))}</span><button type="button" class="tm-btn" data-act="retry">${esc(T('tm.retry'))}</button></div>`;
    return `<div class="tm-state empty"><b>${esc(T('tm.noMatch'))}</b><button type="button" class="tm-btn" data-act="clear">${esc(T('tm.clear'))}</button></div>`;
  }
  function paintView(h) {
    if (!h.mounted || h.stateShown) return;
    if (S.view === 'map' && h.mounted === 'map') paintMap(h);
    else if (S.view === 'list' && h.mounted === 'list') paintList(h);
    else if (S.view === 'timeline' && h.mounted === 'timeline' && O.TaskMapTL) O.TaskMapTL.paint(h);
  }
  function renderBody(h) {
    const st = bodyState();
    h.slot.sum.hidden = !!(st === 'loading' || st === 'empty' || st === 'error');
    if (st) {
      h.slot.body.innerHTML = stateHTML(st);
      h.stateShown = st;
      h.mounted = null;
      h.nodeEls = new Map();
      return;
    }
    h.stateShown = null;
    const view = S.view;
    if (h.mounted !== view) {
      if (h.ro) { h.ro.disconnect(); h.ro = null; }
      if (view === 'map') mountMap(h);
      else if (view === 'list') mountList(h);
      else if (O.TaskMapTL) O.TaskMapTL.mount(h, UI);
    }
    paintView(h);
  }

  /* ---------------- render everything ---------------- */
  function renderHost(h) {
    if (!h.slot) skeleton(h);
    if (h.langSig !== lang()) skeleton(h);
    const stale = S.err && S.data;
    const hasDetail = !h.expanded && S.detail && S.sel && taskOf(S.sel);
    h.slot.main.hidden = !!hasDetail;
    h.slot.detail.hidden = !hasDetail;
    if (hasDetail) {
      h.slot.detail.innerHTML = detailHTML(taskOf(S.sel), true);
      return;
    }
    syncBar(h);
    syncSummary(h);
    syncLegend(h);
    h.slot.hint.innerHTML = (stale ? `<span class="tm-warn" role="status">${px('blocker', 1.4, 'tm-ico')}${esc(T('tm.errStale'))} <button type="button" class="tm-btn tm-btn-sm" data-act="retry">${esc(T('tm.retry'))}</button></span> ` : '') + esc(T('tm.hint'));
    renderBody(h);
    h.el.querySelectorAll('[data-zoom]').forEach((b) => b.setAttribute('aria-pressed', String(h.zoomNow === b.dataset.zoom)));
  }
  function renderSide() {
    const side = document.getElementById('tmExSide');
    if (!side) return;
    const t = S.sel && taskOf(S.sel);
    side.innerHTML = t ? detailHTML(t, false) : `<div class="tm-state empty">${px('search', 3, 'tm-ico')}<span>${esc(T('tm.openDetail'))}</span></div>`;
  }
  function renderStub() {
    const el = document.getElementById('tmPanelStub');
    if (!el) return;
    el.innerHTML = `<div class="tm-stub empty"><b>${esc(T('tm.exStub'))}</b><br><span class="muted">${esc(T('tm.exHint'))}</span><br><br><button type="button" class="tm-btn" data-act="collapse">${esc(T('tm.collapseEx'))}</button></div>`;
  }
  function renderAll() {
    const ex = document.getElementById('tmEx');
    if (ex) ex.hidden = !S.expanded;
    const stub = document.getElementById('tmPanelStub');
    const pm = hosts[0];
    if (stub) stub.hidden = !S.expanded;
    if (pm) pm.el.hidden = S.expanded;
    if (S.expanded) {
      renderStub();
      const eh = hosts[1];
      if (eh) renderHost(eh);
      renderSide();
    } else if (pm) renderHost(pm);
    document.body.classList.toggle('tm-expanded', S.expanded);
    const cnt = document.getElementById('tmCountSr');
    if (cnt && M.info) {
      const c = counts();
      cnt.textContent = ` ${c.open}`;
    }
    if (portraitMiss && !portraitRetry) {
      portraitMiss = false;
      portraitRetry = setInterval(() => {
        if (++portraitTries > 8) { clearInterval(portraitRetry); portraitRetry = 0; return; }
        if (!portraitUrl('angpao')) return; // the sprite sheets are not ready yet
        clearInterval(portraitRetry);
        portraitRetry = 0;
        portraitCss.clear();
        repaintAll();
      }, 500);
    }
  }
  let portraitRetry = 0;
  let portraitTries = 0;
  /** repaint cached nodes (selection / focus changes) without rebuilding the toolbar */
  function repaintAll() {
    for (const h of hosts) {
      h.nodeEls.forEach((v) => v.el.remove());
      h.nodeEls = new Map();
    }
    renderAll();
  }

  /* ================================================================ actions */
  function setSel(id, opts) {
    const o = opts || {};
    const wasDetail = S.detail;
    S.sel = id;
    if (id) S.focusKey = rowKeyOfTask(id);
    if (!S.expanded && o.open !== false && id) S.detail = true;
    renderAll();
    if (S.detail && !S.expanded) {
      // the map is hidden behind the detail: keep keyboard focus inside the panel (on "Back", or the heading when it is a jump between tasks)
      const h = hosts[0];
      const t = h && h.slot.detail.querySelector(wasDetail ? '.td-title' : '.td-back');
      if (t) {
        if (wasDetail) t.setAttribute('tabindex', '-1');
        t.focus({ preventScroll: false });
      }
    } else if (o.focus) focusKey(S.focusKey, true);
    else if (S.expanded && id) {
      // a click in the full view: the selected node stays fully visible next to the docked detail
      const h = hosts[1];
      if (h && h.mounted) {
        revealRow(h, S.focusKey);
        paintView(h);
      }
    }
  }
  function toggleTask(id, force) {
    const col = S.collapsed.has(id);
    const want = force == null ? !col : force; // want = collapsed?
    if (want) S.collapsed.add(id);
    else S.collapsed.delete(id);
    saveState();
    refilter();
    S.focusKey = rowKeyOfTask(id);
    renderAll();
    focusKey(S.focusKey, false);
  }
  function toggleLane(key, force) {
    const want = force == null ? !S.laneCollapsed.has(key) : force;
    if (want) S.laneCollapsed.add(key);
    else S.laneCollapsed.delete(key);
    saveState();
    refilter();
    S.focusKey = 'L:' + key;
    renderAll();
    focusKey(S.focusKey, false);
  }
  function revealStub(key) {
    S.showOld.add(key);
    refilter();
    renderAll();
  }
  function setRange(r) {
    S.range = r && (r.from != null || r.to != null) ? r : null;
    refilter();
    for (const h of hosts) h.tlDom = null;
    renderAll();
    if (S.view === 'timeline' && O.TaskMapTL) for (const h of activeHosts()) O.TaskMapTL.scrollToRange && O.TaskMapTL.scrollToRange(h);
  }
  function clearFilters() {
    S.status = 'all';
    S.q = '';
    S.mine = false;
    S.stale = false;
    S.prio = new Set();
    S.range = null;
    S.lanes = new Set();
    refilter();
    for (const h of hosts) { h.tlDom = null; if (h.slot && h.slot.q) h.slot.q.value = ''; }
    renderAll();
  }
  function setView(v) {
    if (S.view === v) return;
    S.view = v;
    saveState();
    renderAll();
  }
  function openCalendar(h, anchor) {
    if (O.TaskCal && O.TaskCal.isOpen()) {
      O.TaskCal.close();
      return;
    }
    h.calOpen = true;
    anchor.setAttribute('aria-expanded', 'true');
    O.TaskCal.open({
      anchor,
      range: S.range,
      now: now(),
      onChange: (r) => setRange(r),
      onClose: () => {
        h.calOpen = false;
        anchor.setAttribute('aria-expanded', 'false');
      },
    });
  }
  /** the Full view covers the whole left side (below the top bar, left of the panel) on wide screens */
  function placeEx() {
    const tb = document.querySelector('.topbar');
    if (tb) document.documentElement.style.setProperty('--tm-top', Math.round(tb.getBoundingClientRect().bottom) + 'px');
  }
  function setExpanded(on) {
    if (S.expanded === on) return;
    S.expanded = on;
    if (on) placeEx();
    for (const h of hosts) { h.mounted = null; h.nodeEls = new Map(); h.layout = null; }
    renderAll();
    const t = on ? document.querySelector('#tmEx [data-slot="q"]') : null;
    if (on) {
      const target = S.focusKey ? document.querySelector(`#tmEx [data-key="${CSS.escape(S.focusKey)}"]`) : null;
      (target || t || document.getElementById('tmEx')).focus({ preventScroll: true });
    } else {
      const b = document.querySelector('#tmPanel [data-act="expand"]');
      b && b.focus();
    }
  }

  /* ================================================================ focus + keyboard */
  /** scroll the row into the viewport, paint it, focus it */
  function focusKey(key, scroll) {
    if (!key) return;
    const h = activeHosts().find((x) => x.slot && !x.el.hidden && (!x.expanded || S.expanded)) || hosts[0];
    if (!h || !h.mounted) return;
    S.focusKey = key;
    revealRow(h, key);
    paintView(h);
    const el = h.el.querySelector(`[data-key="${CSS.escape(key)}"]`) || (h.mounted === 'timeline' ? null : null);
    if (el) {
      el.setAttribute('tabindex', '0');
      el.focus({ preventScroll: true });
    }
  }
  function revealRow(h, key) {
    const cv = h.canvas;
    if (!cv) return;
    if (h.mounted === 'map') {
      const L = layoutOf(h);
      let rec = null;
      if (key.startsWith('T:')) rec = L.pos.get(key.slice(2));
      else if (key.startsWith('L:')) rec = L.lanes.find((l) => l.key === key.slice(2));
      else rec = L.stubs.find((s) => s.key === key.slice(2));
      if (!rec) return;
      const w = rec.w || 40;
      const hh = rec.h || 30;
      const x = rec.x || 0;
      const pad = 16;
      const outside = rec.y + hh < cv.scrollTop || rec.y > cv.scrollTop + cv.clientHeight || x + w < cv.scrollLeft || x > cv.scrollLeft + cv.clientWidth;
      const fit = (want, pos, size, view) => C.fitScroll(want, pos, size, view, pad);
      if (outside) {
        // far away (a jump from a relation chip / a hook): centre it vertically, near the left edge — always whole
        cv.scrollTop = fit(rec.y + hh / 2 - cv.clientHeight / 2, rec.y, hh, cv.clientHeight);
        cv.scrollLeft = fit(x - Math.min(80, cv.clientWidth * 0.18), x, w, cv.clientWidth);
        return;
      }
      // a step to a neighbour (or a click on a half-hidden node): only the minimum scroll that shows it whole
      cv.scrollLeft = fit(cv.scrollLeft, x, w, cv.clientWidth);
      cv.scrollTop = fit(cv.scrollTop, rec.y, hh, cv.clientHeight);
    } else if (h.mounted === 'list') {
      const i = M.rowIndex.get(key);
      if (i == null) return;
      const off = listOffsets();
      if (off[i] < cv.scrollTop) cv.scrollTop = off[i];
      else if (off[i + 1] > cv.scrollTop + cv.clientHeight) cv.scrollTop = off[i + 1] - cv.clientHeight;
    } else if (h.mounted === 'timeline' && O.TaskMapTL) O.TaskMapTL.reveal(h, key);
  }
  function parentRowKey(row) {
    if (row.type === 'lane') return null;
    if (row.type === 'stub') return 'L:' + row.key.slice(2);
    const p = M.forest.parentOf.get(row.id);
    if (p && M.rowIndex.has('T:' + p)) return 'T:' + p;
    return 'L:' + row.lane;
  }
  function onTreeKey(e) {
    const el = e.target.closest('[data-key]');
    if (!el || e.altKey || e.ctrlKey || e.metaKey) return;
    const key = el.dataset.key;
    const i = M.rowIndex.get(key);
    if (i == null) return;
    const row = M.rows[i];
    const go = (j) => {
      e.preventDefault();
      const r = M.rows[Math.min(Math.max(j, 0), M.rows.length - 1)];
      if (r) {
        S.focusKey = r.key;
        if (S.expanded && r.type === 'task') {
          S.sel = r.id;
          renderSide();
        }
        focusKey(r.key, true);
        if (S.expanded) for (const hh of activeHosts()) paintView(hh);
      }
    };
    switch (e.key) {
      case 'ArrowDown': return go(i + 1);
      case 'ArrowUp': return go(i - 1);
      case 'Home': return go(0);
      case 'End': return go(M.rows.length - 1);
      case 'ArrowRight': {
        e.preventDefault();
        if (row.type === 'lane' && row.lane.collapsed) return toggleLane(row.lane.key, false);
        if (row.type === 'task' && row.node.collapsed) return toggleTask(row.id, false);
        const next = M.rows[i + 1];
        if (next && next.level > row.level) return go(i + 1);
        return;
      }
      case 'ArrowLeft': {
        e.preventDefault();
        if (row.type === 'lane' && !row.lane.collapsed) return toggleLane(row.lane.key, true);
        if (row.type === 'task' && !row.node.collapsed && row.node.kids) return toggleTask(row.id, true);
        const pk = parentRowKey(row);
        if (pk) return go(M.rowIndex.get(pk));
        return;
      }
      case 'Enter':
      case ' ': {
        e.preventDefault();
        if (row.type === 'lane') return toggleLane(row.lane.key);
        if (row.type === 'stub') return revealStub(row.key.slice(2));
        S.focusKey = row.key;
        return setSel(row.id, { focus: true });
      }
      case 'd':
      case 'D': {
        if (row.type !== 'task') return;
        const dep = M.edges.find((x) => x.kind === 'depends' && x.from === row.id);
        if (dep && M.rowIndex.has('T:' + dep.to)) return go(M.rowIndex.get('T:' + dep.to));
        return;
      }
      default:
    }
  }

  /* ================================================================ events */
  function onClick(e) {
    const h = hostOf(e.target) || (document.getElementById('tmEx') && document.getElementById('tmEx').contains(e.target) ? hosts[1] : null);
    const tog = e.target.closest('[data-tog]');
    if (tog) {
      e.stopPropagation();
      return toggleTask(tog.dataset.tog);
    }
    const f = e.target.closest('[data-f]');
    if (f) { S.status = f.dataset.f; refilter(); for (const x of hosts) x.tlDom = null; return renderAll(); }
    const v = e.target.closest('[data-v]');
    if (v) return setView(v.dataset.v);
    const z = e.target.closest('[data-zoom]');
    if (z) { S.zoom = z.dataset.zoom; saveState(); O.TaskMapTL && O.TaskMapTL.setZoom(h, z.dataset.zoom); return renderAll(); }
    const pc = e.target.closest('[data-prio]');
    if (pc) {
      const k = pc.dataset.prio;
      if (S.prio.has(k)) S.prio.delete(k);
      else S.prio.add(k);
      refilter();
      for (const x of hosts) x.tlDom = null;
      return renderAll();
    }
    const lane = e.target.closest('.tm-lchip:not([data-prio])');
    if (lane) {
      const k = lane.dataset.lane;
      if (S.lanes.has(k)) S.lanes.delete(k);
      else S.lanes.add(k);
      refilter();
      for (const x of hosts) x.tlDom = null;
      return renderAll();
    }
    const g = e.target.closest('[data-goto]');
    if (g) return setSel(g.dataset.goto, { focus: true });
    const act = e.target.closest('[data-act]');
    if (act) {
      const a = act.dataset.act;
      if (a === 'expand') return setExpanded(true);
      if (a === 'collapse') return setExpanded(false);
      if (a === 'mine') { S.mine = !S.mine; refilter(); for (const x of hosts) x.tlDom = null; return renderAll(); }
      if (a === 'stale') { S.stale = !S.stale; refilter(); for (const x of hosts) x.tlDom = null; return renderAll(); }
      if (a === 'date') return h && openCalendar(h, act);
      if (a === 'dateClear') return setRange(null);
      if (a === 'collapseAll') {
        for (const t of M.forest.byId.values()) if ((M.forest.children.get(t.id) || []).length) S.collapsed.add(t.id);
        saveState();
        refilter();
        return renderAll();
      }
      if (a === 'expandAll') { S.collapsed.clear(); S.laneCollapsed.clear(); saveState(); refilter(); return renderAll(); }
      if (a === 'clear') return clearFilters();
      if (a === 'back') { S.detail = false; renderAll(); return focusKey(S.focusKey, true); }
      if (a === 'retry') return load(true);
      if (a === 'today') return O.TaskMapTL && O.TaskMapTL.scrollToToday(h);
      if (a === 'moreEv') { S.evAll = true; return renderAll(); }
      return;
    }
    const stub = e.target.closest('[data-stub]');
    if (stub) return revealStub(stub.dataset.stub);
    const laneEl = e.target.closest('.tm-lane, .tm-orow-lane, .tl-lab[data-lane]');
    if (laneEl) return toggleLane(laneEl.dataset.lane);
    const n = e.target.closest('.tm-node, .tm-orow[data-id], .tl-bar[data-id], .tl-end[data-id], .tl-lab[data-id]');
    if (n) return setSel(n.dataset.id, { focus: false });
  }
  let qTimer = 0;
  function onInput(e) {
    if (!e.target.matches || !e.target.matches('[data-slot="q"]')) return;
    const v = e.target.value;
    clearTimeout(qTimer);
    qTimer = setTimeout(() => {
      S.q = v;
      for (const h of hosts) if (h.slot && h.slot.q && h.slot.q !== e.target) h.slot.q.value = v;
      refilter();
      for (const h of hosts) h.tlDom = null;
      renderAll();
    }, 120);
  }
  function onKeydown(e) {
    if (e.key === 'Escape') {
      if (O.TaskCal && O.TaskCal.isOpen()) return;
      const inTm = (e.target.closest && e.target.closest('#panel-taskmap, #tmEx')) || (e.target === document.body && tabVisible());
      if (!inTm) return;
      if (!S.expanded && S.detail) {
        e.preventDefault();
        S.detail = false;
        renderAll();
        return focusKey(S.focusKey, true);
      }
      if (S.expanded) {
        e.preventDefault();
        return setExpanded(false);
      }
      return;
    }
    if (e.target.closest && e.target.closest('[data-key]') && !e.target.matches('input')) onTreeKey(e);
  }

  /* ================================================================ shared helpers for the timeline file */
  const UI = {
    S, M, C, px, esc, T, lang, now, fmtD, portrait, chip, byTag, roleName, laneLabel, whoOf, nodeAria, durText, sinceText,
    schedulePaint, setSel, toggleLane, fk, prioBadge, revealStub, onTreeKey, focusKey, saveState, build,
  };
  O.TaskMapUI = UI;

  /* ================================================================ public API */
  let inited = false;
  function init() {
    if (inited) return;
    const panel = document.getElementById('tmPanel');
    if (!panel || !C) return;
    inited = true;
    loadState();
    makeHost(panel, false);
    const exMain = document.getElementById('tmExMain');
    if (exMain) makeHost(exMain, true);
    for (const h of hosts) h.el.addEventListener('click', onClick);
    const ex = document.getElementById('tmEx');
    if (ex) {
      ex.addEventListener('click', onClick);
      ex.addEventListener('input', onInput);
      document.getElementById('tmExClose').addEventListener('click', () => setExpanded(false));
    }
    const stub = document.getElementById('tmPanelStub');
    if (stub) stub.addEventListener('click', onClick);
    panel.addEventListener('input', onInput);
    document.addEventListener('keydown', onKeydown);
    const side = document.getElementById('tmExSide');
    if (side) side.addEventListener('click', onClick);
    // first look when the tab opens (and after: the SSE ping + a slow poll)
    const tab = document.getElementById('tab-taskmap');
    const onShow = () => {
      if (tab.getAttribute('aria-selected') === 'true') {
        tab.scrollIntoView({ inline: 'nearest', block: 'nearest' });
        if (!S.data && !inflight) load(true);
        else { renderAll(); load(false); }
      }
    };
    if (tab) {
      new MutationObserver(onShow).observe(tab, { attributes: true, attributeFilter: ['aria-selected'] });
      tab.addEventListener('click', () => setTimeout(onShow, 0));
    }
    root.addEventListener('resize', () => S.expanded && placeEx());
    startPolling();
    renderAll();
    if (qs.get('tab') === 'taskmap' || (tab && tab.getAttribute('aria-selected') === 'true')) onShow();
  }
  function testHooks() {
    // screenshot / QA hooks: ?tmsel=<id>&tmfull=1&tmq=<text>&tmstatus=open&tmrange=2026-01-01..2026-03-31&tmcal=1&tmdetail=1
    const sel = qs.get('tmsel');
    const q = qs.get('tmq');
    if (qs.get('tmstatus')) S.status = qs.get('tmstatus');
    if (q) S.q = q;
    if (qs.get('tmstale') === '1') S.stale = true;
    if (qs.get('tmmine') === '1') S.mine = true;
    const r = qs.get('tmrange');
    if (r) {
      const [a, b] = r.split('..');
      const pa = Date.parse(a);
      const pb = Date.parse(b);
      S.range = { from: Number.isNaN(pa) ? null : C.dayStart(pa), to: Number.isNaN(pb) ? null : C.dayEnd(pb) };
    }
    if (qs.get('tmprio')) S.prio = new Set(qs.get('tmprio').split(','));
    if (qs.get('tmlane')) S.lanes = new Set(qs.get('tmlane').split(',').map((x) => (x === 'other' ? '' : x)));
    if (qs.get('tmcollapse')) for (const id of qs.get('tmcollapse').split(',')) S.collapsed.add(id);
    refilter();
    if (sel && taskOf(sel)) {
      S.sel = sel;
      S.focusKey = 'T:' + sel;
      S.detail = qs.get('tmdetail') === '1';
    }
    if (qs.get('tmfull') === '1') {
      S.expanded = true;
      placeEx();
    }
    renderAll();
    if (sel) {
      for (const h of activeHosts()) if (h.slot && h.canvas && h.mounted) { revealRow(h, 'T:' + sel); paintView(h); }
    }
    if (qs.get('tmcal') === '1') {
      const h = activeHosts().find((x) => x.slot);
      const b = h && h.el.querySelector('[data-act="date"]');
      if (b) openCalendar(h, b);
    }
  }

  O.TaskMap = {
    init,
    setSource(src) {
      S.source = src;
      if (inited) {
        S.data = null;
        S.err = null;
        if (src && src.onTasks) src.onTasks(ping);
        const tab = document.getElementById('tab-taskmap');
        if (tab && (tab.getAttribute('aria-selected') === 'true')) load(true);
      } else if (src && src.onTasks) src.onTasks(ping);
    },
    /** language switched: rebuild the toolbars (strings) and repaint */
    relocalize() {
      if (!inited) return;
      for (const h of hosts) { if (h.slot) skeleton(h); h.mounted = null; h.chipSig = null; h.legendKey = null; }
      if (M.forest) recompute();
      renderAll();
    },
    refresh: () => load(true),
    hooks: testHooks,
    /** QA: the state + the model (read-only copies) */
    debug: { S, M, hosts, load, renderAll, refilter, recompute, setRange, setView, now, paint: (h) => paintView(h), cold: () => { for (const h of hosts) { if (h.slot) skeleton(h); h.mounted = null; h.chipSig = null; h.legendKey = null; h.layout = null; } renderAll(); } },
  };
})(typeof window !== 'undefined' ? window : globalThis);

/* Agent Office — r19 MONITOR "ทุกตัว / All cats" (owner: "อยากให้ monitor ได้หมดว่าแมวตัวไหนกำลังทำอะไรอยู่ ทั้ง codex ทั้ง claude").
 *
 * One row per cat on the map — Claude AND Codex, orchestrators, native subagents and wrapper-spawned children — grouped
 * under the อั่งเปา session it belongs to (children indented by parentAgentId depth). Each row: sprite, name + role,
 * engine badge, source badge, current state, the current / last action in one line, and how long it has been in that
 * state. Data: the /api/state the tab already streams (state.agents + state.sessions + state.seats) and the live
 * /api/events the tab already has open (no new EventSource). Click a row = follow that cat + open its transcript reader.
 * Filters: engine, state. Sort: working first.
 *
 * O.Monitor.model(state, filters) is pure (no DOM) — test/r19-ui.test.mjs covers grouping / filtering / sorting.
 */
(function (root) {
  'use strict';
  const O = (root.Office = root.Office || {});

  /** the five states the owner asked for (thinking counts as working; a rate limit is a kind of waiting) */
  const BUCKET = { working: 'working', thinking: 'working', waiting: 'waiting', limited: 'waiting', idle: 'idle', done: 'done', error: 'error' };
  const ORDER = { working: 0, waiting: 1, error: 2, idle: 3, done: 4 };
  const bucketOf = (a) => BUCKET[a && a.status] || 'idle';

  /**
   * state → { groups: [{ sessionId, title, titleFull, source, engine, rows: [row] }], total, shown }
   * row = { catId, agentId, sessionId, role, index, engine, source, status, bucket, depth, activity, activityCode,
   *         since, orchestrator, paused }
   * Only cats that are on the map (state.seats) are listed — the list and the map always agree.
   */
  function model(st, filters) {
    const f = filters || {};
    const agents = (st && Array.isArray(st.agents) ? st.agents : []).filter((a) => a && a.role !== 'user');
    const sessions = st && Array.isArray(st.sessions) ? st.sessions : [];
    const seats = st && Array.isArray(st.seats) ? st.seats : null;
    const byId = new Map(agents.map((a) => [a.agentId, a]));
    const sesById = new Map(sessions.map((s) => [s.sessionId, s]));
    const rows = [];
    const seen = new Set();
    const push = (a, catId, ses, extra) => {
      if (!a || seen.has(catId)) return;
      seen.add(catId);
      rows.push(Object.assign({
        catId, agentId: a.agentId, sessionId: (ses && ses.sessionId) || a.sessionId || null, role: a.role, index: a.index || 1,
        engine: a.engine || (ses && ses.engine) || null, source: (ses && ses.source) || a.source || null, status: a.status || 'idle',
        bucket: bucketOf(a), activity: a.activity || '', activityCode: a.activityCode || null, since: a.since || a.lastActivityAt || null,
        parentAgentId: a.parentAgentId || null, topic: a.topic || '', topicFull: a.topicFull || a.topic || '', orchestrator: false, paused: false, depth: 0, resident: !!a.resident,
      }, extra || {}));
    };
    const list = seats || agents.map((a) => ({ key: a.agentId, agentId: a.agentId, sessionId: a.sessionId, role: a.role }));
    for (const seat of list) {
      if (!seat || seat.role === 'user' || seat.welcome) continue;
      const ses = seat.sessionId ? sesById.get(seat.sessionId) : null;
      const orch = seat.role === 'angpao' && !!ses && String(seat.key || '').startsWith('session:');
      let a = seat.agentId ? byId.get(seat.agentId) : null;
      if (!a && orch) {
        // a sleeping / not-yet-active orchestrator: the session record stands in for its agent
        a = { agentId: ses.agentId || seat.key, role: 'angpao', engine: ses.engine, status: ses.state === 'paused' ? 'idle' : ses.status === 'running' ? 'working' : 'idle', since: ses.updatedAt, activity: '' };
      }
      if (!a) continue;
      push(a, seat.key || a.agentId, ses, orch ? { orchestrator: true, paused: !!ses && ses.state === 'paused' || seat.pose === 'sleep-desk' } : null);
    }
    // indentation: depth under the orchestrator by parentAgentId (a child of a child sits one step further in)
    const rowByAgent = new Map(rows.map((r) => [r.agentId, r]));
    for (const r of rows) {
      if (r.orchestrator) continue;
      let d = 1;
      let p = r.parentAgentId ? rowByAgent.get(r.parentAgentId) : null;
      const guard = new Set([r.agentId]);
      while (p && !p.orchestrator && !guard.has(p.agentId) && d < 3) {
        guard.add(p.agentId);
        d++;
        p = p.parentAgentId ? rowByAgent.get(p.parentAgentId) : null;
      }
      r.depth = r.sessionId ? d : 0;
    }
    const total = rows.length;
    const keep = (r) => (!f.engine || f.engine === 'all' || r.engine === f.engine) && (!f.state || f.state === 'all' || r.bucket === f.state);
    // group by session (orchestrator first), then "no session"
    const groups = new Map();
    for (const r of rows) {
      const key = r.sessionId && sesById.has(r.sessionId) ? r.sessionId : '';
      if (!groups.has(key)) {
        const ses = key ? sesById.get(key) : null;
        groups.set(key, { sessionId: key || null, title: ses ? ses.title || '' : '', titleFull: ses ? ses.titleFull || ses.title || '' : '', source: ses ? ses.source || null : null, engine: ses ? ses.engine : null, session: ses, rows: [] });
      }
      groups.get(key).rows.push(r);
    }
    const t = (x) => Date.parse(x || 0) || 0;
    const rank = (r) => ORDER[r.bucket] != null ? ORDER[r.bucket] : 9;
    const out = [];
    for (const g of groups.values()) {
      const orch = g.rows.filter((r) => r.orchestrator);
      // tree order: each child right under its parent; siblings working-first, then the most recent
      const sib = (a, b) => rank(a) - rank(b) || t(b.since) - t(a.since);
      const kids = g.rows.filter((r) => !r.orchestrator);
      const inGroup = new Set(kids.map((r) => r.agentId));
      const childrenOf = (id) => kids.filter((r) => r.parentAgentId === id).sort(sib);
      const tops = kids.filter((r) => !r.parentAgentId || !inGroup.has(r.parentAgentId)).sort(sib);
      const ordered = [];
      const walk = (r, guard) => {
        if (guard.has(r.agentId)) return;
        guard.add(r.agentId);
        ordered.push(r);
        for (const c of childrenOf(r.agentId)) walk(c, guard);
      };
      const guard = new Set();
      for (const r of tops) walk(r, guard);
      for (const r of kids) if (!guard.has(r.agentId)) ordered.push(r); // a parent cycle: still listed once
      const all = orch.concat(ordered);
      const shown = all.filter(keep);
      // a filtered-out orchestrator still heads its group (dimmed) so children keep their context
      g.rows = shown.length && orch.length && !shown.includes(orch[0]) ? [Object.assign({}, orch[0], { context: true })].concat(shown) : shown;
      g.best = all.length ? Math.min(...all.map(rank)) : 9;
      g.recent = Math.max(0, ...all.map((r) => t(r.since)));
      if (g.rows.length) out.push(g);
    }
    // working groups first, then the most recent; "no session" last
    out.sort((a, b) => (a.sessionId ? 0 : 1) - (b.sessionId ? 0 : 1) || a.best - b.best || b.recent - a.recent);
    const shownCount = out.reduce((n, g) => n + g.rows.filter((r) => !r.context).length, 0);
    return { groups: out, total, shown: shownCount };
  }

  /** "45 วิ" / "12 นาที" / "1 ชม. 5 นาที" — how long in this state */
  function fmtDur(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) return O.t('mon.dur.s', { n: s });
    const m = Math.floor(s / 60);
    if (m < 60) return O.t('mon.dur.m', { n: m });
    const h = Math.floor(m / 60);
    return O.t('mon.dur.h', { h, m: m % 60 });
  }
  /** the action line: the tool + target the server already summarised, else what the state means */
  function actionOf(r) {
    if (r.paused) return O.t('mon.act.asleep');
    const txt = r.activity ? (O.srvText ? O.srvText(r.activity, { activityCode: r.activityCode }) : r.activity) : '';
    if (r.status === 'thinking' && (!txt || r.activityCode === 'thinking')) return O.t('mon.act.thinking');
    if (r.status === 'waiting' && !txt) return O.t('mon.act.waiting');
    if (r.status === 'limited') return O.t('mon.act.limited');
    if (txt) return txt;
    if (r.bucket === 'idle') return r.orchestrator ? O.t('mon.act.dozing') : O.t('mon.act.idle');
    if (r.bucket === 'done') return O.t('mon.act.done');
    return '';
  }

  /* ---------------- DOM ---------------- */
  let state = null;
  const filters = { engine: 'all', state: 'all' };
  let timer = 0;
  const $ = (id) => document.getElementById(id);

  function nameOf(r) {
    return O.roleName(r.role) + (r.index > 1 && !r.orchestrator ? ' #' + r.index : '');
  }
  function rowNode(r, nowMs) {
    const el = O.el;
    const av = el('canvas', { class: 'mon-av', width: '32', height: '32', 'aria-hidden': 'true' });
    try {
      O.Sprites.drawAvatar(av, r.role, { anim: r.paused || (r.orchestrator && r.bucket === 'idle') ? 'sleep' : r.bucket === 'working' ? 'type' : 'idle' });
    } catch (e) { /* sheets not ready yet: next render */ }
    const job = (O.ROLES[r.role] || {}).job || '';
    const engine = r.engine ? el('span', { class: 'engine-chip sm', dataset: { engine: r.engine }, text: O.engineLabel(r.engine) }) : null;
    const src = r.source && O.sourceBadge ? O.sourceBadge(r.source, { compact: true }) : null;
    const stLabel = r.paused ? O.t('mon.st.asleep') : O.t('mon.st.' + r.bucket);
    const action = actionOf(r);
    const dur = r.since ? fmtDur(nowMs - (Date.parse(r.since) || nowMs)) : '';
    const btn = el('button', {
      type: 'button', class: 'mon-row', dataset: { bucket: r.bucket, depth: String(r.depth), cat: r.catId, orch: String(r.orchestrator), context: String(!!r.context) },
      'aria-label': O.t('mon.rowAria', { name: nameOf(r) + (r.topic && !r.orchestrator ? ' · ' + r.topicFull : ''), job, state: stLabel, action: action || '—', dur: dur || '—' }),
    },
    av,
    el('span', { class: 'mon-main' },
      el('span', { class: 'mon-line1' },
        el('strong', { class: 'mon-name', text: nameOf(r) }),
        // v1.8.2: a spawned child's topic beside its name (what it works on); the role's job line when it has none
        r.topic && !r.orchestrator ? el('span', { class: 'mon-topic', title: r.topicFull, text: r.topic }) : el('span', { class: 'mon-job', text: job }),
        engine, src),
      el('span', { class: 'mon-line2' },
        el('span', { class: 'mon-state', dataset: { bucket: r.paused ? 'idle' : r.bucket } }, el('span', { class: 'dot', dataset: { s: r.paused ? 'idle' : r.status }, 'aria-hidden': 'true' }), stLabel),
        el('span', { class: 'mon-act', title: action, text: action || '—' }))),
    el('span', { class: 'mon-dur mono', dataset: { since: r.since || '' }, text: dur }));
    btn.addEventListener('click', () => open(r, btn));
    return el('li', { class: 'mon-item' }, btn);
  }
  function groupNode(g, nowMs) {
    const el = O.el;
    const title = g.sessionId ? (O.sessionTitle && g.session ? O.sessionTitle(g.session) : g.title) || O.t('ses.untitled') : O.t('mon.noSession');
    const head = el('div', { class: 'mon-ghead' },
      g.source && O.sourceBadge ? O.sourceBadge(g.source, { compact: true }) : null,
      el('span', { class: 'mon-gtitle', title: g.titleFull || title, text: title }),
      el('span', { class: 'count', text: String(g.rows.filter((r) => !r.context).length) }));
    const ul = el('ul', { class: 'mon-rows' });
    for (const r of g.rows) ul.append(rowNode(r, nowMs));
    return el('li', { class: 'mon-group' }, head, ul);
  }
  function open(r, from) {
    // follow the cat on the map + open its reader (the same path as clicking the cat itself)
    if (O.Scene && O.Scene.select && O.Scene.select(r.catId)) return;
    const a = state && (state.agents || []).find((x) => x.agentId === r.agentId);
    if (r.orchestrator && r.sessionId) O.Drawer.openSession(r.sessionId, from, a || null, { id: r.catId, sessionId: r.sessionId });
    else if (a) O.Drawer.open(a, { id: r.catId }, from);
  }
  function renderBudget(bridge) {
    let box = $('monBudget');
    if (!box) {
      box = O.el('div', { id: 'monBudget', class: 'mon-budget' });
      const list = $('monList');
      if (list && list.parentNode) list.parentNode.insertBefore(box, list);
    }
    const bgt = bridge && bridge.budget;
    const wkr = bridge && bridge.workers;
    const tasks = (bgt && bgt.tasks || []).filter((t) => t.used > 0);
    if (!tasks.length && (!wkr || wkr.running === 0)) { box.hidden = true; return; }
    box.hidden = false;
    O.clear(box);
    const el = O.el;
    if (wkr && typeof wkr.max === 'number' && wkr.max > 0) {
      box.append(el('div', { class: 'mon-bgt-row' },
        el('span', { class: 'mon-bgt-label muted', text: 'bridge' }),
        el('span', { class: 'mon-bgt-val mono', text: `${wkr.running}/${wkr.max}` })));
    }
    for (const t of tasks) {
      const atCap = t.remaining <= 0;
      const short = t.taskId.length > 24 ? '…' + t.taskId.slice(-24) : t.taskId;
      box.append(el('div', { class: 'mon-bgt-row', dataset: { cap: String(atCap) } },
        el('span', { class: 'mon-bgt-task mono muted', title: t.taskId, text: short }),
        el('span', { class: 'mon-bgt-val mono', text: `${t.used}/${t.max}` }),
        atCap ? el('span', { class: 'tag mon-bgt-cap', text: 'cap' }) : null));
    }
  }

  function render() {
    const list = $('monList');
    if (!list) return;
    const nowMs = Date.now();
    const m = model(state, filters);
    const focused = document.activeElement && document.activeElement.closest && document.activeElement.closest('#monList') ? document.activeElement.dataset.cat : null;
    O.clear(list);
    for (const g of m.groups) list.append(groupNode(g, nowMs));
    $('countMonitor').textContent = String(m.total);
    const empty = $('monEmpty');
    empty.hidden = m.shown > 0;
    empty.textContent = m.total ? O.t('mon.emptyFiltered') : O.t('mon.empty');
    $('monSummary').textContent = O.t('mon.summary', { shown: m.shown, total: m.total, working: countBucket(m, 'working') });
    if (focused) {
      const b = list.querySelector('.mon-row[data-cat="' + (window.CSS && CSS.escape ? CSS.escape(focused) : focused) + '"]');
      if (b) b.focus({ preventScroll: true });
    }
  }
  const countBucket = (m, b) => m.groups.reduce((n, g) => n + g.rows.filter((r) => !r.context && r.bucket === b).length, 0);
  /** elapsed times tick without a full re-render */
  function tick() {
    const nowMs = Date.now();
    document.querySelectorAll('#monList .mon-dur').forEach((n) => {
      const t = Date.parse(n.dataset.since || '');
      if (t) n.textContent = fmtDur(nowMs - t);
    });
  }
  function initFilters() {
    document.querySelectorAll('#monFilters [data-filter]').forEach((b) => {
      b.addEventListener('click', () => {
        const kind = b.dataset.filter;
        filters[kind] = b.dataset.value;
        document.querySelectorAll('#monFilters [data-filter="' + kind + '"]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        render();
      });
    });
  }

  O.Monitor = {
    model,
    fmtDur,
    actionOf,
    init() {
      initFilters();
      clearInterval(timer);
      timer = setInterval(tick, 10000);
    },
    setState(s) {
      state = s;
      render();
      renderBudget(s && s.bridge);
    },
    /** live: a tool / prompt / status event updates that row's action line at once (the state refresh follows) */
    onEvent(e) {
      if (!e || !e.agentId || !/^(tool_start|prompt|status|stop|subagent_done|error)$/.test(e.kind || '')) return;
      const row = document.querySelector('#monList .mon-row[data-cat="' + (window.CSS && CSS.escape ? CSS.escape(e.agentId) : e.agentId) + '"] .mon-act');
      if (row && e.kind === 'tool_start' && e.summary) {
        row.textContent = e.summary;
        row.title = e.summary;
      }
    },
    relocalize: render,
  };
})(typeof window !== 'undefined' ? window : globalThis);

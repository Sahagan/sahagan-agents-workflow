/* Agent Office — HTML side panel (TH/EN via i18n.js). No innerHTML with data anywhere. */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});
  const $ = (id) => document.getElementById(id);
  const el = O.el;

  let post = null;
  let mode = 'connecting';
  let modeReason = null; // i18n key of the mock-mode reason
  let state = null;
  const cards = new Map(); // agentId → {li, refs, sig}
  let lastTimelineSig = '';
  let lastHandoffAt = '';
  let lastOrder = '';
  const handedOff = new Map(); // role → ms of the latest Claude → Codex handoff

  /* ---------------- toasts ---------------- */
  function toast(text, kind) {
    const box = $('toasts');
    const t = el('div', { class: 'toast', dataset: { kind: kind || 'info' } }, O.icon(kind === 'error' ? 'error' : kind === 'ok' ? 'check' : 'dot', 14), el('span', { text }));
    box.append(t);
    while (box.children.length > 4) box.firstChild.remove();
    setTimeout(() => t.classList.add('out'), 4200);
    setTimeout(() => t.remove(), 4700);
  }

  /* ---------------- tabs ---------------- */
  function initTabs() {
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    const select = (tab, focus) => {
      tabs.forEach((t) => {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        $(t.getAttribute('aria-controls')).hidden = !on;
      });
      if (focus) tab.focus();
    };
    tabs.forEach((t) => {
      t.addEventListener('click', () => select(t));
      t.addEventListener('keydown', (e) => {
        const vis = tabs.filter((x) => x.offsetParent !== null || x === t);
        const k = vis.indexOf(t);
        let j = -1;
        if (e.key === 'ArrowRight') j = (k + 1) % vis.length;
        else if (e.key === 'ArrowLeft') j = (k - 1 + vis.length) % vis.length;
        else if (e.key === 'Home') j = 0;
        else if (e.key === 'End') j = vis.length - 1;
        if (j >= 0) {
          e.preventDefault();
          select(vis[j], true);
        }
      });
    });
    O.Panel.selectTab = (id) => select($(id));
  }

  /* ---------------- gauges + CTA ---------------- */
  function renderGauges(limits, gauge) {
    const box = $('gauges');
    O.clear(box);
    for (const engine of ['claude', 'codex']) {
      // r19: viewer mode has no console stream of its own — the server hides the Claude gauge when no read-only source
      // (statusline of a terminal session / transcript) reported recently, and says why
      if (gauge && gauge[engine] === 'hidden') {
        box.append(el('div', { class: 'gauge gauge-hidden', dataset: { level: 'unknown' }, title: O.t('gauge.hiddenWhy') },
          el('div', { class: 'gauge-head' },
            el('span', { class: 'engine-chip', dataset: { engine }, text: O.engineLabel(engine) }),
            el('span', { class: 'gauge-level muted', text: O.t('gauge.hidden') })),
          el('div', { class: 'gauge-meta muted', text: O.t('gauge.hiddenWhy') })));
        continue;
      }
      const l = (limits && limits[engine]) || { level: 'ok', usedPercent: null, resetAt: null, source: 'unknown' };
      const level = l.level || 'ok';
      const pct = typeof l.usedPercent === 'number' ? Math.max(0, Math.min(100, l.usedPercent)) : null;
      const fill = el('div', { class: 'meter-fill' });
      fill.style.width = (pct != null ? pct : level === 'hit' ? 100 : level === 'warn' ? 80 : 0) + '%';
      const meter = el('div', {
        class: 'meter' + (pct == null ? ' meter-unknown' : ''),
        role: 'meter',
        'aria-label': O.t('gauge.aria', { engine: O.engineLabel(engine) }),
        'aria-valuemin': 0,
        'aria-valuemax': 100,
        'aria-valuenow': pct != null ? pct : null,
        'aria-valuetext': `${O.LEVEL_LABEL[level] || level} ${pct != null ? pct + '%' : O.t('gauge.unknownPct')}`,
      }, fill);
      // final2 ❌2: both windows when the source has them (5 ชม. / 7 วัน: % + local reset time; a 7-day reset shows the date)
      const winRows = [];
      const wins = l.windows && typeof l.windows === 'object' ? l.windows : null;
      for (const [key, long] of [['fiveHour', false], ['sevenDay', true]]) {
        const w = wins && wins[key];
        if (!w || typeof w.usedPercent !== 'number' || (w.resetAt && Date.parse(w.resetAt) <= Date.now())) continue;
        const args = { win: O.t('gauge.win.' + key), pct: Math.max(0, Math.min(100, w.usedPercent)) + '%' };
        winRows.push(el('div', { class: 'gauge-win', dataset: { win: key }, text: w.resetAt ? O.t('gauge.win.line', { ...args, time: long ? O.fmtDateTime(w.resetAt) : O.fmtTime(w.resetAt) }) : O.t('gauge.win.lineNoReset', args) }));
      }
      const meta = [];
      if (l.resetAt && !winRows.length) meta.push(O.t('gauge.reset', { time: O.fmtTime(l.resetAt) }));
      meta.push(O.t('gauge.source', { source: O.SOURCE_LABEL[l.source] || l.source || '—' }));
      box.append(el('div', { class: 'gauge', dataset: { level } },
        el('div', { class: 'gauge-head' },
          el('span', { class: 'engine-chip', dataset: { engine }, text: O.engineLabel(engine) }),
          el('span', { class: 'gauge-level' }, O.icon(level === 'ok' ? 'check' : level === 'warn' ? 'bolt' : 'battery', 12), O.LEVEL_LABEL[level] || level),
          el('span', { class: 'gauge-pct', text: pct != null ? pct + '%' : '—' })),
        meter,
        ...(winRows.length ? [el('div', { class: 'gauge-windows' }, ...winRows)] : []),
        el('div', { class: 'gauge-meta', text: meta.join(' · ') })));
    }
  }

  /* ---------------- agent cards (keyed, focus-safe) ---------------- */
  function sortAgents(list) {
    const rank = (r) => {
      const i = O.ROLE_ORDER.indexOf(r);
      return i < 0 ? 99 : i;
    };
    return list.slice().sort((a, b) => rank(a.role) - rank(b.role) || (a.index || 1) - (b.index || 1) || (a.engine > b.engine ? 1 : -1));
  }
  function makeCard(a) {
    const av = el('canvas', { class: 'avatar', width: 40, height: 40, 'aria-hidden': 'true' });
    const refs = {
      av,
      name: el('span', { class: 'agent-name' }),
      idx: el('span', { class: 'idx' }),
      engine: el('span', { class: 'engine-chip' }),
      job: el('span', { class: 'agent-job' }),
      status: el('span', { class: 'status-text' }),
      since: el('span', { class: 'since' }),
      activity: el('code', { class: 'activity' }),
      task: el('p', { class: 'task' }),
      btn: el('button', { type: 'button', class: 'btn btn-sm' }),
    };
    refs.btn.addEventListener('click', () => {
      const a = refs.agent;
      if (a) O.Drawer.open(a, null, refs.btn);
    });
    const li = el('li', { class: 'agent-card' },
      el('div', { class: 'avatar-wrap' }, av),
      el('div', { class: 'agent-main' },
        el('div', { class: 'agent-head' }, refs.name, refs.idx, refs.engine),
        refs.job,
        el('div', { class: 'agent-status' }, el('span', { class: 'dot', 'aria-hidden': 'true' }), refs.status, refs.since),
        el('div', { class: 'activity-row' }, refs.activity),
        refs.task),
      el('div', { class: 'card-actions' }, refs.btn));
    return { li, refs, sig: '' };
  }
  function updateCard(c, a, nowMs) {
    const r = c.refs;
    r.role = a.role;
    r.agent = a;
    const passed = isHandedOff(a);
    const sig = [a.role, a.status, a.engine, passed, O.Sheets && O.Sheets.ready, O.Sheets && O.Sheets.version].join('|');
    if (sig !== c.sig) {
      O.Sprites.drawAvatar(r.av, a.role, { dim: a.status === 'limited' && !passed, anim: a.resident ? 'sit_sofa' : null });
      c.sig = sig;
    }
    c.li.dataset.status = passed ? 'handoff' : a.resident ? 'idle' : a.status;
    c.li.dataset.resident = a.resident ? 'true' : 'false';
    r.name.textContent = O.roleName(a.role);
    r.idx.textContent = a.index && a.index > 1 ? '#' + a.index : '';
    r.idx.hidden = !(a.index && a.index > 1) || a.role === 'angpao'; // r19: orchestrators carry titles, not #n
    r.engine.textContent = O.engineLabel(a.engine);
    r.engine.dataset.engine = a.engine || '';
    r.engine.hidden = !a.engine;
    r.job.textContent = (O.ROLES[a.role] || {}).job || a.role;
    const boss = a.role === 'angpao';
    r.btn.textContent = O.t('card.details');
    r.btn.className = 'btn btn-sm';
    r.status.textContent = passed ? O.t('card.handedOff') : a.busyElsewhere ? O.t('card.otherSession') : a.resident ? O.t(boss ? 'card.free' : 'card.freeIdle') : O.STATUS[a.status] || a.status;
    r.since.textContent = a.since && !a.resident ? O.t('card.since', { time: O.fmtTime(a.since), ago: O.fmtAgo(a.since, nowMs) }) : '';
    r.activity.textContent = O.srvText(a.activity, a) || '—';
    r.activity.parentElement.hidden = !a.activity;
    r.task.textContent = a.task ? O.t('card.task', { task: a.task }) : '';
    r.task.hidden = !a.task;
    r.btn.setAttribute('aria-label', O.t('card.detailsAria', { name: O.roleName(a.role) }));
  }
  function isHandedOff(a) {
    if (a.engine !== 'claude' || a.resident) return false;
    const t = handedOff.get(a.role);
    if (!t) return false;
    const last = Date.parse(a.lastActivityAt || a.since || '') || 0;
    return a.status === 'limited' || last <= t + 1000;
  }
  /** round 9: the Team tab follows the selected session (same "all sessions" switch as the office) */
  function teamScope() {
    const S = O.Sessions;
    const sid = S && S.selected ? S.selected() : null;
    const ses = sid && S.byId ? S.byId(sid) : null;
    return { sid: ses ? sid : null, ses, all: !ses || (S && S.showAll && S.showAll()) };
  }
  function renderAgents(agents, nowMs) {
    const list = $('agentList');
    const everyone = (agents || []).filter((a) => a.role !== 'user' && O.ROLES[a.role]);
    const sc = teamScope();
    const real = sc.all ? everyone : everyone.filter((a) => a.sessionId === sc.sid);
    const box = $('teamScope');
    box.hidden = !sc.ses;
    if (sc.ses) $('teamScopeText').textContent = sc.all ? O.t('team.scopeAll') : O.t('team.scope', { title: O.sessionTitle(sc.ses) });
    // roster: every role gets a card; a role with no agent in view shows as free (or busy in another session)
    const roster = O.ROLE_ORDER.filter((r) => O.ROLES[r] && !real.some((a) => a.role === r))
      .map((r) => ({ agentId: 'home-' + r, role: r, engine: null, status: 'idle', activity: '', task: '', index: 1, resident: true,
        busyElsewhere: everyone.some((a) => a.role === r && O.isRunningAgent(a)) }));
    const sorted = sortAgents(real.concat(roster));
    const seen = new Set();
    for (const a of sorted) {
      let c = cards.get(a.agentId);
      if (!c) {
        c = makeCard(a);
        cards.set(a.agentId, c);
      }
      updateCard(c, a, nowMs);
      seen.add(a.agentId);
    }
    for (const [id, c] of cards) {
      if (!seen.has(id)) {
        c.li.remove();
        cards.delete(id);
      }
    }
    const order = sorted.map((a) => a.agentId).join(',');
    if (order !== lastOrder) {
      const focused = document.activeElement;
      sorted.forEach((a) => list.append(cards.get(a.agentId).li));
      if (focused && document.body.contains(focused) && document.activeElement !== focused) focused.focus();
      lastOrder = order;
    }
    $('teamEmpty').hidden = sorted.length > 0;
    $('countTeam').textContent = String(real.length);
  }

  /** media events carry no file name: describe them from detail, in the current language */
  function eventSummary(e) {
    const d = e.detail || {};
    // round 12: persona lifecycle + protected-path proposals (detail carries the id/name/path; text in the current language)
    if (/^persona/.test(e.kind)) {
      const action = d.action || e.kind.replace(/^persona_?/, '') || 'created';
      const k = 'tl.persona.' + action;
      const name = d.name || (d.id && O.ROLES[d.id] ? O.roleName(d.id) : d.id) || '';
      if (O.t(k) !== k && name) return O.t(k, { name });
    }
    if (/^proposal/.test(e.kind)) {
      // server: detail { type: persona|file|sprite, action: created|edited|applied|denied|failed|stale|superseded, op, target }
      const act = d.action || d.decision || e.kind.replace(/^proposal_?/, '') || 'created';
      const who = d.target && O.ROLES[d.target] ? O.roleName(d.target) : d.target || '';
      if (d.type === 'persona' && who) {
        const k = act === 'created' ? 'proposed' : act === 'applied' ? (d.op === 'remove' ? 'removed' : 'created') : act === 'edited' ? 'edited' : act === 'denied' ? 'denied' : act === 'failed' ? 'failed' : '';
        if (k) return O.t('tl.persona.' + k, { name: who });
      }
      if (d.type === 'sprite' && who) return O.t(act === 'applied' ? 'tl.persona.drawn' : 'tl.persona.drawFailed', { name: who });
      const path = d.display || d.path || d.target;
      if (path) {
        const k = /^approv|appl/.test(act) ? 'applied' : /^den|rej/.test(act) ? 'denied' : act === 'stale' ? 'stale' : act === 'failed' ? 'failed' : 'proposed';
        return O.t('tl.proposal.' + k, { path });
      }
    }
    if (e.kind !== 'media' || !d.media) return O.srvText(e.summary || '', { code: d.code, exitCode: d.exitCode });
    const what = O.t(d.media === 'attached' ? 'tl.mediaAttached' : 'tl.mediaProduced', { ext: d.ext || '?', size: d.bytes ? O.fmtBytes(d.bytes) : '—' });
    return d.via ? what + ' · ' + O.t('tl.viaConsole') : what;
  }

  /* ---------------- timeline ---------------- */
  let lastItems = [];
  let tlFilter = null; // { agentId, name } — drawer "Follow"
  function renderTimelineFilter() {
    let bar = $('tlFilter');
    if (!tlFilter) {
      if (bar) bar.remove();
      return;
    }
    if (!bar) {
      bar = el('div', { class: 'tl-filter', id: 'tlFilter', role: 'status' });
      $('timeline').before(bar);
    }
    const clear = el('button', { type: 'button', class: 'btn btn-sm', text: O.t('dr.clearFilter') });
    clear.addEventListener('click', () => {
      O.Panel.setTimelineFilter(null);
      if (O.Drawer) O.Drawer.unfollow();
    });
    O.clear(bar).append(O.icon('eye', 14), el('span', { text: O.t('dr.filter', { name: tlFilter.name }) }), clear);
  }
  function renderTimeline(items) {
    if (items) lastItems = items;
    items = lastItems;
    if (tlFilter) items = (items || []).filter((e) => e.agentId === tlFilter.agentId || (tlFilter.alt && e.agentId === tlFilter.alt));
    const sig = (tlFilter ? tlFilter.agentId + ':' : '') + (items || []).map((e) => e.id).join(',');
    if (sig === lastTimelineSig) return;
    lastTimelineSig = sig;
    renderTimelineFilter();
    const box = O.clear($('timeline'));
    for (const e of (items || []).slice(0, 50)) {
      box.append(el('li', { class: 'tl-item', dataset: { kind: e.kind } },
        el('span', { class: 'tl-icon', title: O.KIND_LABEL[e.kind] || e.kind }, O.icon(O.KIND_ICON[e.kind] || 'dot', 14)),
        el('div', { class: 'tl-main' },
          el('div', { class: 'tl-head' },
            el('time', { class: 'time', datetime: e.ts, text: O.fmtTime(e.ts, true) }),
            el('strong', { text: O.roleName(e.role) }),
            e.engine && e.role !== 'user' ? el('span', { class: 'engine-chip sm', dataset: { engine: e.engine }, text: O.engineLabel(e.engine) }) : null,
            el('span', { class: 'tl-kind', text: O.KIND_LABEL[e.kind] || e.kind })),
          el('p', { class: 'tl-summary', text: eventSummary(e) }))));
    }
    $('timelineEmpty').hidden = (items || []).length > 0;
  }

  /* ---------------- handoff preview ---------------- */
  function renderHandoff(h) {
    if (!h) return;
    if (h.updatedAt === lastHandoffAt && $('handoffDoc').childNodes.length) return;
    lastHandoffAt = h.updatedAt;
    $('handoffMeta').textContent = h.updatedAt ? O.t('handoff.updated', { time: O.fmtDateTime(h.updatedAt) }) : '—';
    O.renderMarkdown($('handoffDoc'), h.markdown || O.t('handoff.none'));
  }

  function describeScene(agents) {
    const parts = (agents || []).filter((a) => a.role !== 'user').map((a) =>
      `${O.roleName(a.role)}${a.index > 1 ? ' #' + a.index : ''} (${O.engineLabel(a.engine)}) ${O.STATUS[a.status] || a.status}${a.activity ? ': ' + O.srvText(a.activity, a) : ''}`);
    $('officeDesc').textContent = parts.length ? O.t('scene.now', { list: parts.join('; ') }) : O.t('scene.empty');
  }

  /* ---------------- dialogs ---------------- */
  let opener = null;
  function openDialog(d, from) {
    opener = from || document.activeElement;
    if (typeof d.showModal === 'function') d.showModal();
    else d.setAttribute('open', '');
  }
  function closeDialog(d) {
    if (typeof d.close === 'function') d.close();
    else d.removeAttribute('open');
  }
  function wireDialog(d) {
    d.addEventListener('close', () => {
      if (opener && document.body.contains(opener)) opener.focus();
      opener = null;
    });
    // click on backdrop closes
    d.addEventListener('click', (e) => {
      if (e.target === d) closeDialog(d);
    });
  }
  function setBusy(btn, busy, label) {
    btn.disabled = busy;
    btn.setAttribute('aria-busy', String(busy));
    if (label) btn.textContent = label;
  }
  function showErr(node, msg) {
    node.textContent = msg || '';
    node.hidden = !msg;
  }

  O.Panel = {
    toast,
    /** drawer "Follow": only this agent's events in the timeline (null clears) */
    setTimelineFilter(agentId, name, alt) {
      tlFilter = agentId ? { agentId, name: name || agentId, alt: alt || null } : null;
      lastTimelineSig = '';
      renderTimeline(null);
      if (tlFilter) {
        const tab = $('tab-timeline');
        if (tab && tab.getAttribute('aria-selected') !== 'true') tab.click();
      }
    },
  };

  Object.assign(O.Panel, {
    init(opts) {
      post = opts.post;
      initTabs();
      // brand mark: tiny cat face
      $('brandMark').append(O.icon('cat', 20));
    },
    setMode(m, reason) {
      mode = m;
      const conn = $('conn');
      conn.dataset.state = m;
      const known = ['mock', 'live', 'connecting', 'reconnecting', 'offline'];
      // 'slow' = the first /api/state is taking long — shown as "connecting" (same dot) with its own text
      // (the dictionary key conn.<mode> when it exists, else this fallback)
      const SLOW = { th: 'เซิร์ฟเวอร์ตอบช้า — กำลังเชื่อมต่อ…', en: 'Slow server — still connecting…' };
      const connKey = 'conn.' + m;
      const connText = known.includes(m) || (O.has && O.has(connKey)) ? O.t(connKey) : m === 'slow' ? SLOW[O.getLang && O.getLang() === 'en' ? 'en' : 'th'] : m;
      if (m === 'slow') conn.dataset.state = 'connecting';
      conn.querySelector('.conn-text').textContent = connText;
      conn.title = connText; // the text is visually hidden on phones (dot only)
      $('mockBanner').hidden = m !== 'mock';
      if (reason) modeReason = reason;
      $('mockReason').textContent = O.t(modeReason || 'mock.reason.default');
    },
    /** language switched: drop render caches and redraw everything from the last state */
    relocalize() {
      lastTimelineSig = '';
      lastHandoffAt = '';
      O.Panel.setMode(mode);
      if (!state) return;
      const s = state;
      state = null; // no limit-transition toasts on a re-render
      O.Panel.setState(s);
    },
    refreshTeam() {
      if (state) renderAgents(state.agents, Date.now());
    },
    markHandedOff(role) {
      if (!role) return;
      handedOff.set(role, Date.now());
      if (state) renderAgents(state.agents, Date.now());
    },
    setState(s) {
      const prev = state;
      state = s;
      O.applyRoster(s.roles);
      const nowMs = s.now ? new Date(s.now).getTime() : Date.now();
      $('workspace').textContent = s.workspace || '';
      renderGauges(s.limits, s.gauge || null);
      renderAgents(s.agents, nowMs);
      renderTimeline(s.timeline);
      renderHandoff(s.handoff);
      describeScene(s.agents);
      // limit transitions → toast
      const pl = prev && prev.limits && prev.limits.claude && prev.limits.claude.level;
      const nl = s.limits && s.limits.claude && s.limits.claude.level;
      if (prev && pl !== nl) {
        const codexHit = s.limits && s.limits.codex && s.limits.codex.level === 'hit';
        if (nl === 'warn') toast(O.t('toast.claudeWarn'), 'warn');
        else if (nl === 'hit') toast(O.t(codexHit ? 'toast.claudeHitBoth' : 'toast.claudeHit'), 'error');
        else if (nl === 'ok' && pl) toast(O.t('toast.claudeOk'), 'ok');
      }
    },
    onEvent(e) {
      if (e.kind === 'handoff') {
        const d = e.detail || {};
        if ((d.from || 'claude') === 'claude') handedOff.set(d.role || e.role, Date.parse(e.ts) || Date.now());
        toast(e.summary || O.t('toast.handedOff'), 'ok');
        if (state) renderAgents(state.agents, Date.now());
      }
    },
  });
})();

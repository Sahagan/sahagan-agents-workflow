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
  let lastChatSig = '';
  let lastHandoffAt = '';
  let lastOrder = '';
  let chatUnread = 0;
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
      if (tab.id === 'tab-chat') {
        chatUnread = 0;
        renderCounts();
      }
    };
    tabs.forEach((t, i) => {
      t.addEventListener('click', () => select(t));
      t.addEventListener('keydown', (e) => {
        // r19: tabs hidden by the mode (viewer hides Team / Office chat) are skipped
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
  function activeTab() {
    const t = document.querySelector('[role="tab"][aria-selected="true"]');
    return t ? t.id : '';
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
  /**
   * Handoff CTA, aware of both engines:
   *  claude ok            → quiet (urgency none); if Codex is hit, say handoff is unavailable
   *  claude warn / hit    → prominent; Codex warn adds a caution line
   *  claude warn/hit + Codex hit → "blocked": not prominent, warning with Codex reset time
   * At narrow widths warn / hit / blocked pin the block to the bottom of the viewport (CSS, body[data-cta]).
   */
  function renderCTA(limits) {
    const cl = (limits && limits.claude) || {};
    const cx = (limits && limits.codex) || {};
    const c = cl.level || 'ok';
    const x = cx.level || 'ok';
    const btn = $('handoffBtn');
    let urgency = c === 'hit' ? 'hit' : c === 'warn' ? 'warn' : 'none';
    let label = O.t('cta.label');
    let sub = O.t('cta.sub.' + urgency);
    let caution = '';
    const codexReset = cx.resetAt ? O.fmtTime(cx.resetAt) : '';
    if (x === 'hit') {
      if (urgency !== 'none') {
        urgency = 'blocked';
        label = O.t('cta.blockedLabel');
        sub = codexReset ? O.t('cta.codexHit', { time: codexReset }) : O.t('cta.codexHitNoTime');
      } else sub = O.t('cta.codexHitOnly', { time: codexReset ? O.t('cta.codexResetAt', { time: codexReset }) : '' });
      btn.setAttribute('aria-disabled', 'true');
    } else {
      btn.removeAttribute('aria-disabled');
      if (x === 'warn' && urgency !== 'none') caution = O.t('cta.codexWarn', { pct: typeof cx.usedPercent === 'number' ? ` (${cx.usedPercent}%)` : '' });
    }
    btn.dataset.urgency = urgency;
    btn.dataset.codex = x;
    $('handoffLabel').textContent = label;
    $('handoffSub').textContent = sub;
    const ca = $('handoffCaution');
    ca.textContent = caution;
    ca.hidden = !caution;
    document.body.dataset.cta = urgency;
    $('tokenHint').hidden = mode === 'mock' || !!O.getToken();
  }
  // the pinned bar's height → --cta-bar-h so page content / toasts are never hidden under it
  function watchCtaBar() {
    const block = document.querySelector('.cta-block');
    if (!block || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const pinned = getComputedStyle(block).position === 'fixed';
      document.documentElement.style.setProperty('--cta-bar-h', pinned ? block.offsetHeight + 'px' : '0px');
    };
    new ResizeObserver(update).observe(block);
    window.addEventListener('resize', update);
    new MutationObserver(update).observe(document.body, { attributes: true, attributeFilter: ['data-cta', 'class'] });
    update();
  }

  /* ---------------- Office Bus: workers + budget ---------------- */
  function renderBus(s) {
    const b = (s && s.bridge) || {};
    const w = b.workers || { running: 0, max: 1 };
    const max = Math.max(1, w.max || 1);
    const running = Math.max(0, w.running || 0);
    const slots = O.clear($('busSlots'));
    for (let i = 0; i < max; i++) slots.append(el('span', { class: 'slot', dataset: { on: String(i < running) } }));
    slots.setAttribute('aria-label', O.t('bus.slotsAria', { running, max }));
    $('busWorkers').textContent = `${running}/${max}`;
    const c = (s && s.chats) || null;
    $('busChats').textContent = c ? `${c.running}/${c.max}` : '—';
    $('busChatsRow').hidden = O.isViewer(); // r20 (r19 QA): the viewer has no console chats — no "0/3" stat
    const budget = b.budget || {};
    const lim = budget.limits || {};
    const tasks = (budget.tasks || []).slice(0, 3);
    const ul = O.clear($('busTasks'));
    for (const t of tasks) {
      const low = t.remaining <= 1;
      ul.append(el('li', { class: 'bus-task', dataset: { low: String(low) } },
        el('code', { class: 'bus-task-id', text: O.truncate(t.taskId, 22) }),
        el('span', { class: 'bus-task-left', text: O.t('bus.left', { left: t.remaining, max: t.max }) }),
        el('span', { class: 'bus-task-prem', text: O.t('bus.premium', { left: t.premiumRemaining, max: t.premiumMax }) })));
    }
    if (!tasks.length) ul.append(el('li', { class: 'muted bus-empty', text: O.t('bus.empty') }));
    const meta = [];
    if (lim.maxExecutionsPerTask) meta.push(O.t('bus.cap', { n: lim.maxExecutionsPerTask }));
    if (lim.maxPremiumExecutionsPerTask != null) meta.push(O.t('bus.premiumCap', { n: lim.maxPremiumExecutionsPerTask }));
    if (budget.malformedLedger) meta.push(O.t('bus.ledgerBad'));
    $('busMeta').textContent = meta.join(' · ');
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
      btn: el('button', { type: 'button', class: 'btn btn-sm btn-primary' }),
      bus: el('button', { type: 'button', class: 'btn btn-sm' }),
    };
    // round 9: a teammate card has only Details (direct chat / assign moved to the Advanced menu);
    // อั่งเปา's card keeps Talk (the primary entry point) + Details (its session card)
    refs.btn.addEventListener('click', () => {
      const a = refs.agent;
      // r19 viewer: อั่งเปา's card opens its own session (read-only), never the console
      if (refs.role === 'angpao' && !O.isViewer()) O.Sessions.talk(refs.btn);
      else if (a) O.Drawer.open(a, null, refs.btn);
    });
    refs.bus.addEventListener('click', () => {
      const a = refs.agent;
      const sid = (a && a.sessionId) || O.Sessions.selected();
      if (sid) O.Drawer.openSession(sid, refs.bus, a && !a.resident ? a : null);
    });
    const li = el('li', { class: 'agent-card' },
      el('div', { class: 'avatar-wrap' }, av),
      el('div', { class: 'agent-main' },
        el('div', { class: 'agent-head' }, refs.name, refs.idx, refs.engine),
        refs.job,
        el('div', { class: 'agent-status' }, el('span', { class: 'dot', 'aria-hidden': 'true' }), refs.status, refs.since),
        el('div', { class: 'activity-row' }, refs.activity),
        refs.task),
      el('div', { class: 'card-actions' }, refs.btn, refs.bus));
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
    r.btn.textContent = boss && !O.isViewer() ? O.t('ses.talk') : O.t('card.details');
    r.btn.className = 'btn btn-sm ' + (boss ? 'btn-primary' : '');
    r.bus.textContent = O.t('card.details');
    r.bus.hidden = O.isViewer() || !boss || !((a && a.sessionId) || O.Sessions.selected());
    r.status.textContent = passed ? O.t('card.handedOff') : a.busyElsewhere ? O.t('card.otherSession') : a.resident ? O.t(boss ? 'card.free' : 'card.freeIdle') : O.STATUS[a.status] || a.status;
    r.since.textContent = a.since && !a.resident ? O.t('card.since', { time: O.fmtTime(a.since), ago: O.fmtAgo(a.since, nowMs) }) : '';
    r.activity.textContent = O.srvText(a.activity, a) || '—';
    r.activity.parentElement.hidden = !a.activity;
    r.task.textContent = a.task ? O.t('card.task', { task: a.task }) : '';
    r.task.hidden = !a.task;
    r.btn.setAttribute('aria-label', boss && !O.isViewer() ? O.t('ses.talk') : O.t('card.detailsAria', { name: O.roleName(a.role) }));
    r.bus.setAttribute('aria-label', O.t('card.detailsAria', { name: O.roleName(a.role) }));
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

  /* ---------------- office chat (Office Bus) ---------------- */
  function who(role, engine) {
    return el('span', { class: 'who' }, el('strong', { text: O.roleName(role) }),
      role !== 'user' && engine ? el('span', { class: 'engine-chip sm', dataset: { engine }, text: O.engineLabel(engine) }) : null);
  }
  function renderChat(reqs) {
    const sig = (reqs || []).map((r) => r.reqId + r.status + (r.replySummary || '') + (r.media ? r.media.length : 0)).join('|');
    if (sig === lastChatSig) return;
    lastChatSig = sig;
    const box = O.clear($('chatList'));
    for (const r of reqs || []) {
      const thread = el('li', { class: 'thread', dataset: { status: r.status } },
        el('div', { class: 'msg msg-req' },
          el('div', { class: 'msg-head' },
            who(r.fromRole, r.fromEngine),
            el('span', { class: 'arrow', 'aria-hidden': 'true' }, O.icon('send', 10)),
            el('span', { class: 'sr-only', text: O.t('chat.asks') }),
            who(r.toRole, r.toEngine || null),
            el('time', { class: 'time', datetime: r.createdAt, text: O.fmtTime(r.createdAt) })),
          el('p', { class: 'msg-body', text: r.summary || '—' }),
          el('div', { class: 'msg-meta' },
            r.need ? el('span', { class: 'tag', text: r.need }) : null,
            el('span', { class: 'req-status', dataset: { status: r.status }, text: O.REQ_STATUS[r.status] || r.status }))),
        r.replySummary
          ? el('div', { class: 'msg msg-reply' },
            el('div', { class: 'msg-head' }, O.icon('reply', 12), who(r.toRole, r.toEngine), el('time', { class: 'time', datetime: r.updatedAt, text: O.fmtTime(r.updatedAt) })),
            el('p', { class: 'msg-body', text: r.replySummary }),
            requestMedia(r))
          : null);
      box.append(thread);
    }
    $('chatEmpty').hidden = (reqs || []).length > 0;
  }

  /** images a bridge worker named in its reply (paths only — thumbnails sign their own URL) */
  function requestMedia(r) {
    const list = Array.isArray(r.media) ? r.media.filter((m) => m && m.path).slice(0, 4) : [];
    if (!list.length || !O.Media) return null;
    return el('div', { class: 'msg-media', role: 'group', 'aria-label': O.t('chat.mediaAria') },
      ...list.map((m) => O.Media.thumb({ url: null, path: m.path, bytes: m.bytes, kind: 'produced', name: O.Media.baseName(m.path) })));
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
    return d.via ? what + ' · ' + O.t(d.via === 'bridge' ? 'tl.viaBridge' : 'tl.viaConsole') : what;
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

  function renderCounts() {
    const n = state && state.requests ? state.requests.filter((r) => r.status === 'queued' || r.status === 'running').length : 0;
    const c = $('countChat');
    c.textContent = String(chatUnread || n);
    c.dataset.unread = chatUnread ? 'true' : 'false';
    c.setAttribute('aria-label', chatUnread ? O.t('chat.unread', { n: chatUnread }) : O.t('chat.active', { n }));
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

  function limitText(l) {
    const lim = l || { level: 'ok' };
    return `${O.LEVEL_LABEL[lim.level] || lim.level || '—'}${typeof lim.usedPercent === 'number' ? ' · ' + lim.usedPercent + '%' : ''}${lim.resetAt ? ' · ' + O.t('common.reset', { time: O.fmtTime(lim.resetAt) }) : ''}`;
  }
  function openHandoff() {
    const d = $('handoffDialog');
    const btn = $('handoffBtn');
    if (btn.getAttribute('aria-disabled') === 'true') {
      // Codex is at its limit too: say why instead of opening a handoff nobody can pick up
      toast(btn.dataset.urgency === 'blocked' ? O.t('cta.blockedToast') : $('handoffSub').textContent, 'warn');
      return;
    }
    const lim = (state && state.limits && state.limits.claude) || { level: 'ok' };
    const codexLim = (state && state.limits && state.limits.codex) || { level: 'ok' };
    const claudeAgents = ((state && state.agents) || []).filter((a) => a.engine === 'claude' && a.role !== 'user');
    const sum = O.clear($('hdSummary'));
    sum.append(el('dl', { class: 'kv' },
      el('dt', { text: O.t('hd.claudeState') }),
      el('dd', { text: limitText(lim) }),
      el('dt', { text: O.t('hd.codexState') }),
      el('dd', { text: limitText(codexLim) }),
      el('dt', { text: O.t('hd.claudeAgents') }),
      el('dd', { text: claudeAgents.length ? claudeAgents.map((a) => `${O.roleName(a.role)}${a.index > 1 ? ' #' + a.index : ''} (${O.STATUS[a.status] || a.status})`).join(', ') : O.t('hd.none') }),
      el('dt', { text: O.t('hd.what') }),
      el('dd', { text: O.t('hd.whatText') })));
    const sel = O.clear($('hdRole'));
    sel.append(el('option', { value: '', text: O.t('hd.auto') }));
    const roles = [...new Set(claudeAgents.map((a) => a.role))];
    for (const r of O.ROLE_ORDER) {
      if (!roles.includes(r) || !O.ROLES[r]) continue;
      sel.append(el('option', { value: r, text: `${O.roleName(r)} — ${O.ROLES[r].job}` }));
    }
    const limitedRole = claudeAgents.find((a) => a.status === 'limited');
    sel.value = roles.length === 1 ? roles[0] : '';
    if (limitedRole && roles.length === 1) sel.value = limitedRole.role;
    O.renderMarkdown($('hdPreview'), (state && state.handoff && state.handoff.markdown) || O.t('handoff.none'), { maxLines: 40 });
    showErr($('hdError'), '');
    setBusy($('hdConfirm'), false, O.t('hd.confirm'));
    openDialog(d, $('handoffBtn'));
  }
  async function submitHandoff(e) {
    e.preventDefault();
    const btn = $('hdConfirm');
    const role = $('hdRole').value || null;
    setBusy(btn, true, O.t('hd.sending'));
    showErr($('hdError'), '');
    try {
      const r = await post('/api/handoff', { to: 'codex', role });
      closeDialog($('handoffDialog'));
      O.Panel.markHandedOff((r && r.role) || role);
      if (O.Console && r && r.chatId) O.Console.adopt((r && r.role) || role, r);
      const done = (r && r.role) || role;
      toast(done ? O.t('hd.doneRole', { name: O.roleName(done) }) : O.t('hd.done'), 'ok');
    } catch (err) {
      showErr($('hdError'), O.t('hd.fail', { msg: O.errMsg(err) }));
      setBusy(btn, false, O.t('common.retry'));
    }
  }

  function fillRoleOptions() {
    const s = $('rqRole');
    const v = s.value;
    O.clear(s);
    for (const r of O.ROLE_ORDER) if (O.ROLES[r]) s.append(el('option', { value: r, text: `${O.roleName(r)} — ${O.ROLES[r].job}` }));
    s.value = v;
  }
  function engineHelp() {
    const lim = (state && state.limits) || {};
    const v = (document.querySelector('#rqEngine input:checked') || {}).value || '';
    const help = $('rqEngineHelp');
    if (v === 'claude' && lim.claude && lim.claude.level === 'hit') help.textContent = O.t('rq.claudeHit');
    else if (v === 'codex' && lim.codex && lim.codex.level === 'hit') help.textContent = O.t('rq.codexHit');
    else help.textContent = O.t('rq.engineHelp');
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
    openRequest(role, agent, from) {
      const d = $('requestDialog');
      const r = O.ROLES[role] ? role : 'phayu';
      $('rqRole').value = r;
      $('rqTitle').textContent = O.t('rq.titleRole', { name: O.roleName(r) });
      fillRoleOptions();
      $('rqRole').value = r;
      O.Sprites.drawAvatar($('rqAvatar'), r);
      document.querySelectorAll('#rqEngine input').forEach((i) => (i.checked = i.value === ''));
      $('rqNeed').value = '';
      showErr($('rqError'), '');
      showErr($('rqTaskErr'), '');
      $('rqTask').removeAttribute('aria-invalid');
      setBusy($('rqSubmit'), false, O.t('rq.submit'));
      engineHelp();
      openDialog(d, from || $('office'));
      setTimeout(() => $('rqTask').focus(), 30);
    },
  };

  async function submitRequest(e) {
    e.preventDefault();
    const task = $('rqTask').value.trim();
    if (task.length < 3) {
      showErr($('rqTaskErr'), O.t('rq.tooShort'));
      $('rqTask').setAttribute('aria-invalid', 'true');
      $('rqTask').focus();
      return;
    }
    $('rqTask').removeAttribute('aria-invalid');
    showErr($('rqTaskErr'), '');
    const toEngine = (document.querySelector('#rqEngine input:checked') || {}).value || null;
    const need = $('rqNeed').value.trim() || null;
    const toRole = $('rqRole').value;
    const btn = $('rqSubmit');
    setBusy(btn, true, O.t('rq.sending'));
    try {
      const r = await post('/api/request', { toRole, toEngine, need, task });
      closeDialog($('requestDialog'));
      $('rqTask').value = '';
      $('rqCount').textContent = '0';
      toast(O.t('rq.sent', { name: O.roleName(toRole) }) + (r && r.reqId ? ' · ' + r.reqId : ''), 'ok');
    } catch (err) {
      showErr($('rqError'), O.t('rq.fail', { msg: O.errMsg(err) }));
      setBusy(btn, false, O.t('common.retry'));
    }
  }

  Object.assign(O.Panel, {
    init(opts) {
      post = opts.post;
      initTabs();
      $('handoffBtn').addEventListener('click', openHandoff);
      $('handoffForm').addEventListener('submit', submitHandoff);
      $('hdCancel').addEventListener('click', () => closeDialog($('handoffDialog')));
      $('requestForm').addEventListener('submit', submitRequest);
      $('rqCancel').addEventListener('click', () => closeDialog($('requestDialog')));
      $('rqRole').addEventListener('change', () => {
        const r = $('rqRole').value;
        $('rqTitle').textContent = O.t('rq.titleRole', { name: O.roleName(r) });
        O.Sprites.drawAvatar($('rqAvatar'), r);
      });
      $('rqEngine').addEventListener('change', engineHelp);
      $('rqTask').addEventListener('input', () => {
        $('rqCount').textContent = String($('rqTask').value.length);
      });
      wireDialog($('handoffDialog'));
      wireDialog($('requestDialog'));
      watchCtaBar();
      // brand mark: tiny cat face
      $('brandMark').append(O.icon('cat', 20));
    },
    setMode(m, reason) {
      mode = m;
      const conn = $('conn');
      conn.dataset.state = m;
      const known = ['mock', 'live', 'connecting', 'reconnecting', 'offline'];
      const connText = known.includes(m) ? O.t('conn.' + m) : m;
      conn.querySelector('.conn-text').textContent = connText;
      conn.title = connText; // the text is visually hidden on phones (dot only)
      $('mockBanner').hidden = m !== 'mock';
      if (reason) modeReason = reason;
      $('mockReason').textContent = O.t(modeReason || 'mock.reason.default');
      if (state) renderCTA(state.limits);
    },
    /** language switched: drop render caches and redraw everything from the last state */
    relocalize() {
      lastTimelineSig = '';
      lastChatSig = '';
      lastHandoffAt = '';
      O.Panel.setMode(mode);
      if (!state) return;
      const s = state;
      state = null; // no limit-transition toasts on a re-render
      O.Panel.setState(s);
      if ($('requestDialog').open) {
        fillRoleOptions();
        $('rqTitle').textContent = O.t('rq.titleRole', { name: O.roleName($('rqRole').value) });
        engineHelp();
      }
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
      renderBus(s);
      const nowMs = s.now ? new Date(s.now).getTime() : Date.now();
      $('workspace').textContent = s.workspace || '';
      renderGauges(s.limits, s.gauge || null);
      renderCTA(s.limits);
      renderAgents(s.agents, nowMs);
      renderChat(s.requests);
      renderTimeline(s.timeline);
      renderHandoff(s.handoff);
      renderCounts();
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
      if (e.kind === 'request' || e.kind === 'reply') {
        if (activeTab() !== 'tab-chat') {
          chatUnread++;
          renderCounts();
        }
      }
      if (e.kind === 'handoff') {
        const d = e.detail || {};
        if ((d.from || 'claude') === 'claude') handedOff.set(d.role || e.role, Date.parse(e.ts) || Date.now());
        toast(e.summary || O.t('toast.handedOff'), 'ok');
        if (state) renderAgents(state.agents, Date.now());
      }
    },
  });
})();

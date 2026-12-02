/* Agent Office — อั่งเปา sessions (round 8, contract A/G/H; round 9 owner feedback): empty office + "New session",
 * the session bar (switcher + "+", show-all, Talk), the sleeping-อั่งเปา card (resume) and the read-only history.
 * Round 9: End lives with the session it ends — the switcher's per-session menu and อั่งเปา's drawer — and the
 * confirmation always names the session and its team. Rename = PATCH /api/sessions/:id {title}.
 * The human talks to อั่งเปา; อั่งเปา wakes teammates. Session ops: POST /api/chat (role angpao, first turn
 * /session-start), POST /api/session/:id/resume, POST /api/session/:id/end {policy}. */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});
  const $ = (id) => document.getElementById(id);
  const el = O.el;
  const local = O.safeStorage('localStorage'); // per-viewer conveniences only (selected session, show-all)

  let source = null;
  let state = null;
  let selected = local.get('office.session') || null;
  let showAll = local.get('office.showAll') === '1';
  let starting = false;
  let endFor = null;
  let itemOpen = null; // sessionId whose ⋯ actions are unfolded in the switcher
  let renaming = null; // sessionId being renamed inline
  let lastSig = '';
  let lastRevealed = null;

  const sessions = () => (state && Array.isArray(state.sessions) ? state.sessions : []);
  const openList = () => sessions().filter((s) => s.state === 'active' || s.state === 'paused').sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  const history = () => sessions().filter((s) => s.state === 'ended').sort((a, b) => ((a.endedAt || a.updatedAt) < (b.endedAt || b.updatedAt) ? 1 : -1));
  const current = () => openList().find((s) => s.sessionId === selected) || null;
  /** a session with no topic yet: "Session · Today 17:21" (localized) instead of "session-start" or the
   * server's "Session · YYYY-MM-DD HH:MM" date title (titleSource 'default', round 9) */
  const named = (s) => {
    if (!s || !s.title || s.titleSource === 'default') return '';
    return s.title.replace(/^[/$]?session-(start|end)\b\s*/i, '').trim();
  };
  const title = (s) => named(s) || (s ? O.t('ses.autoTitle', { when: when(s.createdAt || s.updatedAt) }) : O.t('ses.untitled'));
  const canPost = () => !O.isViewer() && source && (source.mode === 'mock' || !!O.getToken());
  // r19 viewer: every session's cats stay in view (no dimming / hiding by the selected session)
  const scope = () => O.Scene.setScope(O.isViewer() ? null : selected, O.isViewer() ? true : showAll);
  // r19: O.sourceLabel / O.sourceBadge (where the session runs) live in util.js — one pixel badge everywhere

  /** "เมื่อวาน 16:20" / "Today 09:05" / a date for older ones */
  function when(iso) {
    const t = Date.parse(iso || '');
    if (!t) return '—';
    const d = new Date(t);
    const day0 = new Date();
    day0.setHours(0, 0, 0, 0);
    const diff = Math.floor((day0.getTime() - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
    if (diff === 0) return O.t('ses.when', { day: O.t('ses.today'), time: O.fmtTime(iso) });
    if (diff === 1) return O.t('ses.when', { day: O.t('ses.yesterday'), time: O.fmtTime(iso) });
    return O.fmtDateTime(iso);
  }
  O.sessionWhen = when;
  O.sessionTitle = title;
  /** "Today 17:25 · Review the payments PR" — an auto title already carries the time */
  O.sessionLabel = (s) => (named(s) ? when(s.createdAt || s.updatedAt) + ' · ' + title(s) : title(s));

  function setSelected(id) {
    selected = id || null;
    if (selected) local.set('office.session', selected);
    scope();
    render(true);
    if (O.Panel && O.Panel.refreshTeam) O.Panel.refreshTeam();
  }
  /** "all sessions" — one switch for the office view and the Team tab */
  function setShowAll(v) {
    showAll = !!v;
    local.set('office.showAll', showAll ? '1' : '0');
    $('sbShowAll').checked = showAll;
    $('teamShowAll').checked = showAll;
    scope();
    if (O.Panel && O.Panel.refreshTeam) O.Panel.refreshTeam();
  }
  /** teammates of a session (everyone but its อั่งเปา): live agents first, then the ones GET /api/sessions
   * still lists after they left the office (round 9: sessions[].team) */
  const teamCache = new Map();
  function teamOf(s) {
    const agents = (state && state.agents) || [];
    const live = agents.filter((a) => a.sessionId === s.sessionId && a.role !== 'angpao' && a.agentId !== s.agentId);
    const extra = (teamCache.get(s.sessionId) || s.team || []).filter((m) => m && m.role !== 'angpao' && !live.some((a) => a.agentId === m.agentId));
    return live.concat(extra);
  }
  let teamLoad = null;
  function loadTeams(then) {
    if (!source || !source.getJSON || teamLoad) return;
    teamLoad = source.getJSON('/api/sessions').then((r) => {
      for (const x of (r && Array.isArray(r.sessions) ? r.sessions : [])) if (Array.isArray(x.team)) teamCache.set(x.sessionId, x.team);
      if (then) then();
    }).catch(() => null).finally(() => { teamLoad = null; });
  }

  /* ---------------- render ---------------- */
  function render(force) {
    const open = openList();
    const hist = history();
    if (!open.some((s) => s.sessionId === selected)) {
      // the selected session ended / vanished → newest open one (active first)
      const next = open.find((s) => s.state === 'active') || open[0] || null;
      selected = next ? next.sessionId : null;
      scope();
      if (O.Panel && O.Panel.refreshTeam) setTimeout(() => O.Panel.refreshTeam(), 0);
    }
    const cur = current();
    const sig = JSON.stringify([O.getLang(), O.isViewer(), selected, showAll, starting, itemOpen, renaming, open.map((s) => [s.sessionId, s.state, s.title, s.source, s.updatedAt, s.teamCount, s.runningCount, s.lastError, s.pendingEnd]), hist.length]);
    if (sig === lastSig && !force) return;
    lastSig = sig;

    // empty office — r19 viewer: no card over the map (nothing starts here); a quiet line under it + the monitor's empty state
    const viewer = O.isViewer();
    const empty = !open.length;
    $('emptyCard').hidden = !empty || viewer;
    $('viewerEmpty').hidden = !empty || !viewer;
    document.body.classList.toggle('office-empty', empty);
    if (empty && !viewer) renderEmpty(hist);
    // session bar (console: the switcher) · r19 viewer: a strip of every open session to jump to
    $('sessionBar').hidden = empty;
    if (!empty) renderBar(cur, open, hist);
    if (!empty && viewer) renderStrip(open);
    // r19 (owner): the "อั่งเปาหลับอยู่ — ปลุก & คุยต่อ" card is gone — a sleeping session shows as its อั่งเปา dozing at
    // its desk and as "asleep" in the monitor; waking a session is a control, and there can be several anyway
    // narrow screens pan the scene: bring the selected session's อั่งเปา into view when it changes
    if (cur && cur.sessionId !== lastRevealed) {
      lastRevealed = cur.sessionId;
      setTimeout(() => O.Scene.reveal('session:' + cur.sessionId), 120);
    }
  }

  function renderEmpty(hist) {
    const sk = (state && state.skills && state.skills.sessionStart) || null;
    const eng = engine();
    const note = $('emptyNote');
    if (O.isViewer()) {
      // r19: nothing starts here — sessions come from VS Code / a terminal / Codex and show up on their own
      note.textContent = O.t('empty.viewer');
      note.hidden = false;
    } else if (!canPost()) {
      note.textContent = O.t('empty.noToken');
      note.hidden = false;
    } else if (sk && sk[eng] === false) {
      note.textContent = O.t('empty.skillMissing', { engine: O.engineLabel(eng) });
      note.hidden = false;
    } else note.hidden = true;
    const limited = ['claude', 'codex'].filter((e) => state && state.limits && state.limits[e] && state.limits[e].level === 'hit');
    for (const e of ['claude', 'codex']) {
      const i = $('newEng-' + e);
      i.disabled = limited.includes(e);
      i.closest('label').dataset.disabled = String(i.disabled);
    }
    if ($('newEng-' + eng).disabled) {
      const other = eng === 'claude' ? 'codex' : 'claude';
      if (!$('newEng-' + other).disabled) $('newEng-' + other).checked = true;
    }
    $('emptyCodexHint').hidden = engine() !== 'codex';
    const btn = $('emptyStart');
    btn.disabled = starting || !canPost();
    btn.setAttribute('aria-busy', String(starting));
    $('emptyStartLabel').textContent = starting ? O.t('empty.starting') : O.t('empty.start');
    const h = $('emptyHistory');
    h.hidden = !hist.length;
    h.textContent = O.t('empty.history', { n: hist.length });
  }
  const engine = () => (document.querySelector('input[name="newEngine"]:checked') || { value: 'claude' }).value;
  const barEngine = () => (document.querySelector('input[name="sbEngine"]:checked') || { value: 'claude' }).value;

  function stateDot(s) {
    return s.lastError ? 'error' : s.state === 'paused' ? 'idle' : s.status === 'running' || (s.runningCount || 0) > 0 ? 'working' : 'thinking';
  }
  function renderBar(cur, open, hist) {
    const s = cur || open[0];
    $('sbDot').dataset.s = stateDot(s);
    $('sbTitle').textContent = title(s);
    $('sbMeta').textContent = [O.sourceLabel(s.source), O.t('ses.state.' + s.state), O.engineLabel(s.engine), when(s.updatedAt), O.t('ses.team', { n: s.teamCount || 0, running: s.runningCount || 0 })].filter(Boolean).join(' · ');
    $('sbPicker').setAttribute('aria-label', O.t('ses.pick') + ': ' + title(s));
    const badge = $('sbBadge');
    if (s.lastError) {
      badge.hidden = false;
      badge.dataset.kind = 'error';
      badge.textContent = O.t('ses.errorBadge');
    } else if (s.pendingEnd) {
      badge.hidden = false;
      badge.dataset.kind = 'wait';
      badge.textContent = O.t('ses.endWaiting');
    } else badge.hidden = true;
    $('sbShowAll').checked = showAll;
    $('teamShowAll').checked = showAll;
    $('sbShowAll').closest('label').hidden = open.length < 2;
    $('sbNew').disabled = !canPost();
    $('sbNewGo').disabled = starting || !canPost();
    $('sbCodexHint').hidden = barEngine() !== 'codex';
    const lim = (e) => !!(state && state.limits && state.limits[e] && state.limits[e].level === 'hit');
    for (const e of ['claude', 'codex']) {
      $('sbEng-' + e).disabled = lim(e);
      $('sbEng-' + e).closest('label').dataset.disabled = String(lim(e));
    }
    // menu
    const list = O.clear($('sbList'));
    for (const x of open) list.append(openItem(x));
    const hl = O.clear($('sbHistory'));
    $('sbHistCount').textContent = String(hist.length);
    if (!hist.length) hl.append(el('li', { class: 'muted sb-empty', text: O.t('ses.historyEmpty') }));
    for (const x of hist.slice(0, 20)) hl.append(sessionItem(x, () => {
      closeMenu();
      openHistory(x);
    }, false));
  }
  /** an open session in the switcher: pick it, or ⋯ → Talk / Rename / End this session */
  function openItem(s) {
    const isCur = s.sessionId === selected;
    const t = title(s);
    const li = el('li', { class: 'sb-row' + (itemOpen === s.sessionId ? ' is-open' : '') });
    if (renaming === s.sessionId) {
      const input = el('input', { type: 'text', class: 'sb-rename-input', maxlength: '60', 'aria-label': O.t('ses.renameLabel'), value: named(s) });
      input.placeholder = t;
      const save = el('button', { type: 'submit', class: 'btn btn-sm btn-primary', text: O.t('ses.renameSave') });
      const cancel = el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: O.t('common.cancel') });
      const form = el('form', { class: 'sb-rename' }, input, save, cancel);
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        rename(s, input.value, save);
      });
      cancel.addEventListener('click', () => {
        renaming = null;
        render(true);
        focusItem(s.sessionId, '.sb-more');
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          cancel.click();
        }
      });
      li.append(form);
      setTimeout(() => input.focus(), 0);
      return li;
    }
    const pick = sessionItem(s, () => {
      closeMenu();
      setSelected(s.sessionId);
      if (O.isViewer()) O.Drawer.openSession(s.sessionId, $('sbPicker'), null, null);
    }, isCur).firstChild;
    li.dataset.sid = s.sessionId;
    // r19 viewer: picking shows that session (its drawer); there are no session actions
    if (O.isViewer()) {
      li.append(el('div', { class: 'sb-row-main' }, pick));
      return li;
    }
    const more = el('button', { type: 'button', class: 'sb-more', 'aria-expanded': String(itemOpen === s.sessionId), 'aria-label': O.t('ses.itemMenu', { title: t }), title: O.t('ses.itemMenu', { title: t }), text: '⋯' });
    more.addEventListener('click', () => {
      itemOpen = itemOpen === s.sessionId ? null : s.sessionId;
      render(true);
      focusItem(s.sessionId, itemOpen ? '.sb-row-actions button' : '.sb-more');
    });
    li.dataset.sid = s.sessionId;
    li.append(el('div', { class: 'sb-row-main' }, pick, more));
    if (itemOpen === s.sessionId) {
      const talkB = el('button', { type: 'button', class: 'btn btn-sm btn-primary' }, el('span', { class: 'btn-icon', 'aria-hidden': 'true' }, O.icon('chat', 12)), el('span', { text: O.t('ses.talkThis') }));
      talkB.addEventListener('click', () => {
        closeMenu();
        setSelected(s.sessionId);
        talk($('sbPicker'));
      });
      const renB = el('button', { type: 'button', class: 'btn btn-sm', text: O.t('ses.rename') });
      renB.disabled = !canPost();
      renB.addEventListener('click', () => {
        renaming = s.sessionId;
        render(true);
      });
      const endB = el('button', { type: 'button', class: 'btn btn-sm btn-danger', 'aria-label': O.t('ses.endThisAria', { title: t }) }, el('span', { class: 'btn-icon', 'aria-hidden': 'true' }, O.icon('door', 12)), el('span', { text: O.t('ses.endThis') }));
      endB.disabled = !canPost() || !!s.pendingEnd;
      endB.addEventListener('click', () => {
        closeMenu();
        askEnd(s, $('sbPicker'));
      });
      // the session-end skill failed → offer ending without it (same confirm flow in the End dialog)
      let forceB = null;
      if (s.lastError === 'session_end_failed') {
        forceB = el('button', { type: 'button', class: 'btn btn-sm btn-danger', 'aria-label': O.t('end.forceAria', { title: t }) }, el('span', { class: 'btn-icon', 'aria-hidden': 'true' }, O.icon('warn', 12)), el('span', { text: O.t('end.force') }));
        forceB.disabled = !canPost();
        forceB.addEventListener('click', () => {
          closeMenu();
          askEnd(s, $('sbPicker'), { force: true });
        });
      }
      li.append(el('div', { class: 'sb-row-actions', role: 'group', 'aria-label': t }, talkB, renB, endB, forceB));
    }
    return li;
  }
  function focusItem(sid, sel) {
    setTimeout(() => {
      const li = document.querySelector('#sbList li[data-sid="' + (window.CSS && CSS.escape ? CSS.escape(sid) : sid) + '"]');
      const b = li && li.querySelector(sel);
      if (b) b.focus();
    }, 0);
  }
  async function rename(s, value, btn) {
    const t = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (t === named(s)) {
      renaming = null;
      render(true);
      return;
    }
    if (btn) btn.disabled = true;
    try {
      const path = '/api/sessions/' + encodeURIComponent(s.sessionId);
      if (!(source && typeof source.patch === 'function')) throw new Error('PATCH not supported');
      // an empty name resets to the automatic title (server: first message, else the date)
      const r = await source.patch(path, { title: t || null });
      // the server redacts + trims: show what it returns until the next state arrives
      if (r && typeof r.title === 'string') Object.assign(s, { title: r.title, titleSource: r.titleSource || 'user' });
      else Object.assign(s, { title: t, titleSource: t ? 'user' : 'default' });
      renaming = null;
      render(true);
      O.Drawer.relocalize();
      if (O.Panel) O.Panel.toast(O.t('ses.renamed'), 'ok');
    } catch (err) {
      if (O.Panel) O.Panel.toast(O.t('ses.renameFail', { msg: O.errMsg(err) }), 'error');
      if (btn) btn.disabled = false;
    }
  }
  function sessionItem(s, onPick, isCurrent) {
    const b = el('button', { type: 'button', class: 'sb-item', 'aria-current': isCurrent ? 'true' : null },
      el('span', { class: 'sb-dot', dataset: { s: s.state === 'ended' ? 'done' : stateDot(s) }, 'aria-hidden': 'true' }),
      el('span', { class: 'sb-item-main' },
        O.sourceBadge(s.source),
        el('span', { class: 'sb-item-when', text: when(s.state === 'ended' ? s.endedAt || s.updatedAt : s.updatedAt) + ' · ' }),
        el('span', { class: 'sb-item-title', text: title(s), title: s.titleFull || title(s) })),
      el('span', { class: 'sb-item-state', text: O.t('ses.state.' + s.state) }));
    b.addEventListener('click', onPick);
    return el('li', null, b);
  }

  /** r19 viewer: every open session as a chip — state dot, where it runs, its title, team size. Click = follow that
   *  session's อั่งเปา on the map + open its transcript (read-only; there is no "new session" here) */
  function renderStrip(open) {
    const ul = O.clear($('sbStrip'));
    for (const s of open) {
      const t = title(s);
      const team = s.teamCount || 0;
      const b = el('button', { type: 'button', class: 'sb-chip', dataset: { sid: s.sessionId, state: s.state }, title: s.titleFull || t,
        'aria-label': O.t('ses.chipAria', { title: t, src: O.sourceLabel(s.source) || '—', state: O.t('ses.state.' + s.state), n: team }) },
      el('span', { class: 'sb-dot', dataset: { s: stateDot(s) }, 'aria-hidden': 'true' }),
      O.sourceBadge(s.source, { compact: true }),
      el('span', { class: 'sb-chip-title', text: O.truncate(t, 32) }),
      team ? el('span', { class: 'count', 'aria-hidden': 'true', text: String(team) }) : null);
      b.addEventListener('click', () => {
        if (O.Scene.select && O.Scene.select('session:' + s.sessionId)) return;
        O.Drawer.openSession(s.sessionId, b, null, null);
      });
      ul.append(el('li', null, b));
    }
    $('sbStripCount').textContent = String(open.length);
  }

  /* ---------------- actions ---------------- */
  async function start(from, eng) {
    if (starting || !canPost()) return;
    closeNew();
    starting = true;
    $('emptyError').hidden = true;
    render(true);
    try {
      const r = await O.Console.startSession(eng || engine(), from);
      if (r && r.chatId) setSelected(r.chatId);
    } catch (err) {
      const msg = O.t('empty.fail', { msg: O.errMsg(err) });
      $('emptyError').textContent = msg;
      $('emptyError').hidden = false;
      if ($('emptyCard').hidden && O.Panel) O.Panel.toast(msg, 'error');
    } finally {
      starting = false;
      render(true);
    }
  }
  async function wake(s, from) {
    setSelected(s.sessionId);
    $('sleepError').hidden = true;
    // best effort: older servers resume on the next turn anyway
    if (source && source.post) source.post('/api/session/' + encodeURIComponent(s.sessionId) + '/resume', {}).catch(() => null);
    O.Scene.eureka('angpao', s.engine, O.t('bubble.eureka'));
    O.Console.openSession(s, from);
  }
  function talk(from) {
    const s = current();
    if (!s) return start(from);
    if (s.state === 'paused') return wake(s, from);
    O.Console.openSession(s, from);
  }

  /* end (contract G + round 9): the dialog always names the session and lists its team;
   * when teammates are still running it also asks how (default = wait) */
  let endReturn = null;
  let forceArmed = false;
  /** a stuck or failed session can be ended without running the session-end skill (POST { force, confirm }) */
  const endStuck = (s) => !!(s && (s.lastError || s.status === 'running' || s.pendingEnd));
  function paintForce(s, show) {
    const b = $('endForce');
    b.hidden = !show;
    b.disabled = !canPost();
    b.textContent = O.t(forceArmed ? 'end.forceYes' : 'end.force');
    b.setAttribute('aria-describedby', forceArmed ? 'endForceWarn' : 'endBody');
    const failed = s && s.lastError === 'session_end_failed';
    // armed → the warning; stuck → a short hint; failed → the body already explains it
    $('endForceWarn').hidden = !show || (!forceArmed && failed);
    $('endForceText').textContent = O.t(forceArmed ? 'end.forceWarn' : 'end.forceHint');
    O.clear($('endForceIco')).append(O.icon('warn', 12));
  }
  /** opts.force: opened from the switcher's "end without the skill" — the force button is shown and focused */
  function askEnd(s, from, opts) {
    s = s || current();
    if (!s) return;
    const force = !!(opts && opts.force);
    endFor = s;
    forceArmed = false;
    endReturn = from || document.activeElement;
    loadTeams(() => {
      if ($('endDialog').open && endFor === s) fillEndTeam(s);
    });
    const team = teamOf(s);
    const running = team.filter((a) => O.isRunningAgent(a)).length || s.runningCount || 0;
    $('endTitle').textContent = O.t('end.titleNamed', { title: title(s) });
    $('endMeta').textContent = [O.engineLabel(s.engine), O.t('ses.started', { when: when(s.createdAt || s.updatedAt) }), O.t('ses.state.' + s.state)].join(' · ');
    fillEndTeam(s);
    const failed = s.lastError === 'session_end_failed';
    $('endBody').textContent = failed ? O.t('end.forceFailed') : running ? O.t('end.running', { n: running }) : O.t('end.sure');
    $('endOpts').hidden = !running;
    $('endConfirm').textContent = O.t(failed ? 'end.retry' : 'ses.endThis');
    document.querySelector('input[name="endPolicy"][value="wait"]').checked = true;
    $('endError').hidden = true;
    paintForce(s, force || endStuck(s));
    const d = $('endDialog');
    if (typeof d.showModal === 'function') d.showModal();
    else d.setAttribute('open', '');
    if (force) $('endForce').focus();
  }
  /** first click arms (the button becomes "Yes, end it now" + a warning line); the second click ends */
  async function forceEnd() {
    const s = endFor;
    if (!s) return;
    if (!forceArmed) {
      forceArmed = true;
      paintForce(s, true);
      $('endForce').focus();
      return;
    }
    $('endForce').disabled = true;
    $('endConfirm').disabled = true;
    $('endError').hidden = true;
    try {
      await source.post('/api/session/' + encodeURIComponent(s.sessionId) + '/end', { force: true, confirm: true });
      Object.assign(s, { state: 'ended', pendingEnd: null, lastError: null, forcedEnd: true });
      $('endDialog').close();
      if (O.Drawer && O.Drawer.isOpen()) O.Drawer.close();
      render(true);
      if (O.Panel) O.Panel.toast(O.t('end.forced'), 'ok');
    } catch (err) {
      $('endError').textContent = O.t('end.fail', { msg: O.errMsg(err) });
      $('endError').hidden = false;
    } finally {
      $('endForce').disabled = !canPost();
      $('endConfirm').disabled = false;
    }
  }
  function fillEndTeam(s) {
    const team = teamOf(s);
    const ul = O.clear($('endTeam'));
    if (!team.length) ul.append(el('li', { class: 'muted', text: O.t('end.teamNone') }));
    for (const a of team) ul.append(memberRow(a));
  }
  /** one teammate line (avatar · name · engine · status) — used by the End dialog and อั่งเปา's drawer */
  function memberRow(a) {
    const av = el('canvas', { width: 24, height: 24, class: 'ses-av', 'aria-hidden': 'true' });
    O.Sprites.drawAvatar(av, a.role);
    const st = a.status || 'idle';
    return el('li', { class: 'ses-member', dataset: { status: st } }, av,
      el('span', { class: 'ses-member-name', text: O.roleName(a.role) + (a.index > 1 ? ' #' + a.index : '') }),
      a.engine ? el('span', { class: 'engine-chip sm', dataset: { engine: a.engine }, text: O.engineLabel(a.engine) }) : null,
      el('span', { class: 'ses-member-st' }, el('span', { class: 'dot', 'aria-hidden': 'true' }), el('span', { text: O.STATUS[st] || st })));
  }
  async function confirmEnd(e) {
    e.preventDefault();
    const s = endFor;
    if (!s) return;
    const policy = $('endOpts').hidden ? null : (document.querySelector('input[name="endPolicy"]:checked') || {}).value || 'wait';
    $('endConfirm').disabled = true;
    try {
      let r = null;
      try {
        r = await source.post('/api/session/' + encodeURIComponent(s.sessionId) + '/end', policy ? { policy } : {});
      } catch (err) {
        if (err && (err.code === 'teammates_running' || err.code === 'ask')) {
          // someone started working since the dialog opened: ask with the policies
          const n = (err.body && Array.isArray(err.body.running) && err.body.running.length) || s.runningCount || 1;
          $('endBody').textContent = O.t('end.running', { n });
          $('endOpts').hidden = false;
          return;
        }
        // a server without the session routes: run the session-end skill as a turn
        if (!(err && (err.status === 404 || /not found|unknown endpoint/i.test(O.errMsg(err))))) throw err;
        await O.Console.sendInSession(s, '/session-end');
      }
      $('endDialog').close();
      if (O.Drawer && O.Drawer.isOpen()) O.Drawer.close();
      if (O.Panel) O.Panel.toast(r && r.deferred ? O.t('ses.endWaiting') : O.t('end.sent'), 'ok');
    } catch (err) {
      $('endError').textContent = O.t('end.fail', { msg: O.errMsg(err) });
      $('endError').hidden = false;
    } finally {
      $('endConfirm').disabled = false;
    }
  }

  async function openHistory(s) {
    if (!Array.isArray(s.team) && source && source.getJSON) {
      // state.sessions carries no team; GET /api/sessions has it for ended sessions
      try {
        const r = await source.getJSON('/api/sessions');
        const full = r && Array.isArray(r.sessions) ? r.sessions.find((x) => x.sessionId === s.sessionId) : null;
        if (full) s = Object.assign({}, s, { team: full.team || [] });
      } catch (e) { /* show what we have */ }
    }
    $('histTitle').textContent = title(s);
    $('histMeta').textContent = [O.engineLabel(s.engine), O.t('hist.ended', { when: when(s.endedAt || s.updatedAt) })].join(' · ');
    const ul = O.clear($('histTeam'));
    const team = Array.isArray(s.team) ? s.team : [];
    if (!team.length) ul.append(el('li', { class: 'muted', text: O.t('hist.noTeam') }));
    for (const m of team) {
      const av = el('canvas', { width: 32, height: 32, class: 'hist-av', 'aria-hidden': 'true' });
      O.Sprites.drawAvatar(av, m.role);
      ul.append(el('li', { class: 'hist-member' }, av,
        el('div', { class: 'hist-main' },
          el('div', { class: 'hist-head' }, el('strong', { text: O.roleName(m.role) }),
            m.engine ? el('span', { class: 'engine-chip sm', dataset: { engine: m.engine }, text: O.engineLabel(m.engine) }) : null,
            el('span', { class: 'req-status', dataset: { status: m.status === 'error' ? 'failed' : 'done' }, text: O.STATUS[m.status] || m.status || '' })),
          el('p', { class: 'hist-line' }, el('span', { class: 'muted', text: O.t('hist.task') + ': ' }), el('span', { text: m.task || '—' })),
          el('p', { class: 'hist-line' }, el('span', { class: 'muted', text: O.t('hist.report') + ': ' }), el('span', { text: m.report || '—' })))));
    }
    const d = $('histDialog');
    if (typeof d.showModal === 'function') d.showModal();
    else d.setAttribute('open', '');
  }

  /* ---------------- menu ---------------- */
  function closeMenu() {
    $('sbMenu').hidden = true;
    $('sbPicker').setAttribute('aria-expanded', 'false');
    if (itemOpen || renaming) {
      itemOpen = null;
      renaming = null;
      render(true);
    }
  }
  function closeNew() {
    $('sbNewMenu').hidden = true;
    $('sbNew').setAttribute('aria-expanded', 'false');
  }

  O.Sessions = {
    init() {
      O.clear(document.querySelector('#emptyStart .btn-icon')).append(O.icon('plus', 14));
      O.clear(document.querySelector('#sbNew .btn-icon')).append(O.icon('plus', 14));
      O.clear(document.querySelector('#sbNewGo .btn-icon')).append(O.icon('start', 12));
      O.clear(document.querySelector('#sbTalk .btn-icon')).append(O.icon('chat', 12));
      $('emptyStart').addEventListener('click', (e) => start(e.currentTarget));
      $('emptyHistory').addEventListener('click', () => {
        const h = history();
        if (h.length) openHistory(h[0]);
      });
      $('sbNew').addEventListener('click', () => {
        const open = $('sbNewMenu').hidden;
        closeMenu();
        $('sbNewMenu').hidden = !open;
        $('sbNew').setAttribute('aria-expanded', String(open));
        if (open) {
          render(true);
          const i = document.querySelector('input[name="sbEngine"]:checked');
          if (i) i.focus();
        }
      });
      $('sbNewGo').addEventListener('click', () => start($('sbPicker'), barEngine()));
      $('sbNewMenu').addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          closeNew();
          $('sbNew').focus();
        }
      });
      document.querySelectorAll('input[name="sbEngine"]').forEach((i) => i.addEventListener('change', () => ($('sbCodexHint').hidden = barEngine() !== 'codex')));
      $('sbTalk').addEventListener('click', (e) => talk(e.currentTarget));
      $('sbShowAll').addEventListener('change', (e) => setShowAll(e.target.checked));
      $('teamShowAll').addEventListener('change', (e) => setShowAll(e.target.checked));
      $('sbPicker').addEventListener('click', () => {
        const open = $('sbMenu').hidden;
        closeNew();
        $('sbMenu').hidden = !open;
        $('sbPicker').setAttribute('aria-expanded', String(open));
        if (open) {
          const first = $('sbMenu').querySelector('[aria-current="true"]') || $('sbMenu').querySelector('button');
          if (first) first.focus();
        }
      });
      $('sbMenu').addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          closeMenu();
          $('sbPicker').focus();
        }
      });
      document.addEventListener('pointerdown', (e) => {
        if (!$('sbMenu').hidden && !$('sbMenu').contains(e.target) && !$('sbPicker').contains(e.target)) closeMenu();
        if (!$('sbNewMenu').hidden && !$('sbNewMenu').contains(e.target) && !$('sbNew').contains(e.target)) closeNew();
      });
      $('endForm').addEventListener('submit', confirmEnd);
      $('endCancel').addEventListener('click', () => $('endDialog').close());
      $('endForce').addEventListener('click', forceEnd);
      $('endDialog').addEventListener('close', () => {
        forceArmed = false;
        if (endReturn && document.body.contains(endReturn) && !endReturn.closest('[hidden]')) endReturn.focus();
        endReturn = null;
      });
      $('histClose').addEventListener('click', () => $('histDialog').close());
      document.querySelectorAll('input[name="newEngine"]').forEach((i) => i.addEventListener('change', () => render(true)));
      scope();
      // tab closed → the session pauses (อั่งเปา sleeps at the desk); the server also pauses after idle time
      window.addEventListener('pagehide', () => {
        const s = current();
        if (!O.isViewer() && s && s.state === 'active' && s.status !== 'running' && source && source.keepalive) source.keepalive('/api/session/' + encodeURIComponent(s.sessionId) + '/pause', {});
      });
    },
    setSource(s) {
      source = s;
      render(true);
    },
    setState(s) {
      state = s;
      render(false);
    },
    relocalize: () => render(true),
    talk,
    start,
    current,
    askEnd,
    rename,
    teamOf,
    loadTeams,
    memberRow,
    setShowAll,
    showAll: () => showAll,
    named,
    byId: (id) => sessions().find((s) => s.sessionId === id) || null,
    canPost: () => canPost(),
    selected: () => selected,
    /** test hook */
    select: (id) => setSelected(id),
    openHistory,
  };
})();

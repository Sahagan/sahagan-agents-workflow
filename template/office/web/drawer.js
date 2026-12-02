/* Agent Office — teammate detail drawer (round 8, contract C): click a cat → who it is, what อั่งเปา asked,
 * a live activity feed, files touched, images produced, the final report; Follow (camera + timeline filter),
 * Stop (where the delegation path allows it) and "Continue" (Advanced console) once it is done.
 * Data: the agent from /api/state (feed tail + counts) and GET /api/agent/:id for the full record.
 * A running headless agent cannot receive messages — the UI says so instead of offering a box.
 * Round 9: the drawer has three kinds — "teammate" (above), "session" (click อั่งเปา → its session card:
 * title, started, team, Talk / Rename / End this session) and "resident" (a teammate nobody called yet:
 * only a pointer to อั่งเปา and the Advanced menu). */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});
  const $ = (id) => document.getElementById(id);
  const el = O.el;

  let source = null;
  let state = null;
  let cur = null; // { agentId, catId, lite, full, fullAt, loadFailed }
  let opener = null;
  let pollTimer = 0;
  let following = false;
  let stopping = false;
  const RETRY_404_MS = 15000;

  const isOpen = () => !$('drawer').hidden;
  const running = (a) => O.isRunningAgent(a);
  const FEED_ICON = { tool: 'tool', spawn: 'start', done: 'check', error: 'error', media: 'image', prompt: 'chat', status: 'dot', report: 'mail' };

  function agentFromState(id) {
    const list = (state && state.agents) || [];
    return list.find((a) => a.agentId === id) || null;
  }
  /** the freshest view: full record (if loaded) with live fields from state on top */
  function view() {
    if (!cur) return null;
    const lite = agentFromState(cur.agentId) || cur.lite;
    if (!lite) return null;
    const full = cur.full || {};
    return Object.assign({}, full, lite, {
      feed: full.feed && full.feed.length >= ((lite.feed || []).length) ? full.feed : lite.feed || [],
      files: full.files || null,
      media: full.media || null,
      report: lite.report || full.report || '',
      task: lite.task || full.task || '',
    });
  }

  async function loadFull() {
    if (!cur || !source || !source.getJSON) return;
    const id = cur.agentId;
    try {
      const r = await source.getJSON('/api/agent/' + encodeURIComponent(id));
      if (!cur || cur.agentId !== id) return;
      cur.full = r && r.agent ? r.agent : r;
      cur.loadFailed = false;
      // a round-10 server answers a brand-new chat agent with a placeholder ({ pending: true }) instead of 404
      cur.pending = !!(cur.full && cur.full.pending);
    } catch (e) {
      if (!cur || cur.agentId !== id) return;
      // r9 QA: right after a chat starts the agent record may not exist yet (404 until its first event) —
      // say "loading" and try again shortly instead of showing an error
      const young = Date.now() - (cur.openedAt || 0) < RETRY_404_MS;
      if (e && e.status === 404 && young) {
        cur.pending = true;
        cur.loadFailed = false;
        render();
        clearTimeout(pollTimer);
        pollTimer = setTimeout(() => loadFull().finally(schedulePoll), 1000);
        return;
      }
      cur.pending = false;
      cur.loadFailed = true;
    }
    render();
  }
  function schedulePoll() {
    clearTimeout(pollTimer);
    if (!isOpen()) return;
    const a = view();
    pollTimer = setTimeout(() => {
      loadFull().finally(schedulePoll);
    }, a && running(a) ? 2000 : 8000);
  }

  /* ---------------- render ---------------- */
  function render() {
    const kind = cur && cur.kind ? cur.kind : 'teammate';
    $('drawer').dataset.kind = kind;
    $('drSession').hidden = kind !== 'session';
    $('drResident').hidden = kind !== 'resident';
    $('drawer').setAttribute('aria-label', kind === 'session' ? O.t('dr.angpaoAria') : O.t('dr.aria'));
    if (kind === 'resident') return renderResident();
    const a = view();
    if (!a) {
      if (kind === 'session') renderSessionCard(null);
      return;
    }
    if (kind === 'session') renderSessionCard(a);
    // r19: orchestrators are told apart by their session title + source badge, not a "#n" (it counted stale cats too)
    const name = O.roleName(a.role) + (a.index > 1 && a.role !== 'angpao' ? ' #' + a.index : '');
    // v1.8.2: a spawned child's header says what it works on ("พายุ #2 · fix checkout totals"); full text on hover
    const h2 = O.clear($('drTitle'));
    h2.append(name);
    if (a.topic && kind !== 'session') h2.append(el('span', { class: 'dr-topic', text: ' · ' + a.topic }));
    if (a.topicFull && kind !== 'session') h2.title = a.topicFull;
    else h2.removeAttribute('title');
    O.Sprites.drawAvatar($('drAvatar'), a.role, { dim: a.status === 'limited', anim: running(a) ? 'type' : a.status === 'done' ? 'celebrate' : 'idle' });
    const eng = $('drEngine');
    eng.textContent = O.engineLabel(a.engine);
    eng.dataset.engine = a.engine || '';
    eng.hidden = !a.engine;
    renderSource(a.source || (kind === 'session' && O.Sessions.byId(cur.sessionId) ? O.Sessions.byId(cur.sessionId).source : null));
    $('drStatus').dataset.state = a.status;
    $('drStatusText').textContent = O.STATUS[a.status] || a.status || '—';
    const via = $('drVia');
    via.hidden = !a.via;
    via.textContent = a.via ? O.t('dr.via.' + a.via) : '';
    renderTaskType(a);
    const since = a.startedAt || a.since;
    $('drSince').textContent = since ? O.t('dr.since', { time: O.fmtTime(since), ago: O.fmtAgo(since, Date.now()) }) : '';

    // who asked + the brief
    const ses = (a.sessionId && state && Array.isArray(state.sessions) ? state.sessions.find((s) => s.sessionId === a.sessionId) : null) || (a.session && a.session.sessionId ? a.session : null);
    $('drBy').textContent = a.sessionId
      ? O.t('dr.orderedBy', { session: ses ? O.sessionLabel(ses) : a.sessionId })
      : O.t('dr.orderedByNone');
    $('drTask').textContent = a.task || O.t('dr.noTask');
    $('drTask').classList.toggle('muted', !a.task);

    // live feed (newest first)
    // r9 QA: server lines in the UI language; a run of identical lines ("codex: exec" ×6) folds into one with a count
    const feed = O.foldFeed((a.feed || []).slice(-40)).reverse();
    const ol = O.clear($('drFeed'));
    if (!feed.length) ol.append(el('li', { class: 'muted dr-feed-empty', text: cur.pending ? O.t('dr.loading') : O.t('dr.feedEmpty') }));
    for (const f of feed) {
      const ok = f.ok === true && f.kind !== 'done' ? 'ok' : f.ok === false ? 'fail' : '';
      const text = O.srvText(f.text || '', f);
      // don't say the tool twice ("exec codex: exec")
      const tool = f.tool && !text.includes(f.tool) ? f.tool + ' ' : '';
      ol.append(el('li', { class: 'dr-feed-item', dataset: { kind: f.kind || 'status', ok } },
        el('span', { class: 'dr-feed-icon', 'aria-hidden': 'true' }, O.icon(f.ok === false ? 'error' : FEED_ICON[f.kind] || 'dot', 12)),
        el('time', { class: 'time', datetime: f.ts, text: O.fmtTime(f.ts, true) }),
        el('span', { class: 'dr-feed-text', text: tool + text }),
        f.count > 1 ? el('span', { class: 'dr-feed-count', text: O.t('dr.feedRepeat', { n: f.count }) }) : null,
        ok ? el('span', { class: 'dr-ok', dataset: { ok }, text: ok === 'ok' ? '✓' : '✕', 'aria-label': ok === 'ok' ? 'ok' : 'failed' }) : null));
    }
    $('drInject').hidden = !running(a);

    // files
    const files = a.files || [];
    const nFiles = a.files ? files.length : a.filesCount || 0;
    $('drFilesTitle').textContent = O.t('dr.files', { n: nFiles });
    const fl = O.clear($('drFiles'));
    if (!files.length) fl.append(el('li', { class: 'muted', text: nFiles ? '…' : O.t('dr.filesEmpty') }));
    for (const f of files.slice(-20).reverse()) {
      fl.append(el('li', { class: 'dr-file', dataset: { op: f.op || 'read' } },
        el('span', { class: 'tag dr-op', text: O.t('dr.op.' + (f.op === 'write' ? 'write' : 'read')) }),
        el('code', { class: 'dr-path', title: f.path, text: f.path })));
    }

    // media
    const media = a.media || [];
    const nMedia = a.media ? media.length : a.mediaCount || 0;
    $('drMediaSec').hidden = !nMedia;
    $('drMediaTitle').textContent = O.t('dr.media', { n: nMedia });
    const ml = O.clear($('drMedia'));
    for (const m of media.slice(-8)) {
      if (!m || !(m.url || m.path)) continue; // media without a file path (an attached upload) has no thumbnail here
      ml.append(el('li', null, O.Media.thumb({ url: m.url, path: m.path, name: O.Media.baseName ? O.Media.baseName(m.path || '') : m.path, bytes: m.bytes, kind: m.kind || 'produced' }, { small: true })));
    }

    // report
    const rep = $('drReport');
    rep.textContent = a.report || (running(a) ? O.t('dr.reportPending') : '—');
    rep.classList.toggle('muted', !a.report);

    // actions
    renderActions(a);
    $('drNote').hidden = !cur.loadFailed;
    $('drNote').textContent = cur.loadFailed ? O.t('dr.loadFail') : '';
  }

  /** r19: the reader's header — where it runs (pixel badge) + whose log this is: the session title, or the teammate's
   *  name and its task, under the session it belongs to */
  function renderReaderHead() {
    const head = $('drReaderHead');
    if (!head || !cur) return;
    O.clear(head);
    let ses = null;
    let who = '';
    let sub = '';
    if (cur.kind === 'session') {
      ses = O.Sessions.byId(cur.sessionId);
      who = ses ? O.sessionTitle(ses) : O.roleName('angpao');
      sub = O.roleName('angpao') + (ses ? ' · ' + O.t('ses.started', { when: O.sessionWhen(ses.createdAt || ses.updatedAt) }) : '');
    } else if (cur.kind === 'teammate') {
      const a = view();
      ses = a && a.sessionId ? O.Sessions.byId(a.sessionId) : null;
      who = a ? O.roleName(a.role) + (a.index > 1 ? ' #' + a.index : '') + (a.task ? ' · ' + O.truncate(O.srvText(a.task, a), 60) : '') : '';
      sub = ses ? O.t('rd.inSession', { title: O.sessionTitle(ses) }) : '';
    }
    const src = (ses && ses.source) || (view() && view().source) || null;
    const badge = src ? O.sourceBadge(src) : null;
    head.append(badge || '', el('span', { class: 'rd-head-main' }, el('strong', { class: 'rd-head-title', title: (ses && ses.titleFull) || who, text: who }), sub ? el('span', { class: 'rd-head-sub', text: sub }) : ''));
    head.hidden = !who;
  }
  function renderSource(src) {
    const b = $('drSource');
    const label = O.sourceLabel ? O.sourceLabel(src) : '';
    b.hidden = !label;
    b.dataset.src = src || '';
    O.clear(b);
    if (label) b.append(O.srcIcon(src, 9), el('span', { class: 'src-badge-text', text: label }));
    b.title = label ? O.t('src.aria', { src: label }) : '';
  }
  /** round 10: the task-type tag ("งาน research") + where it sits for it (task room / living room overflow) */
  function seatOf(agentId) {
    const seats = (state && Array.isArray(state.seats) && state.seats) || (O.Scene && O.Scene.seats ? O.Scene.seats() : []);
    return seats.find((x) => x && x.agentId === agentId) || null;
  }
  function renderTaskType(a) {
    const type = O.TASK_TYPES.includes(a.taskType) ? a.taskType : null;
    const tag = $('drTaskType');
    tag.hidden = !type;
    tag.dataset.type = type || '';
    $('drTaskTypeText').textContent = type ? O.taskTypeLabel(type) : '';
    tag.setAttribute('aria-label', type ? O.t('dr.taskTypeAria', { type: O.taskTypeLabel(type) }) : '');
    O.clear(tag.querySelector('.dr-tasktype-icon')).append(O.icon(O.TASK_ICON[type] || 'dot', 12));
    const seat = type ? seatOf(a.agentId) : null;
    const note = $('drSeatNote');
    const roomKey = (r) => ({ dev: 'room.dev', qa: 'room.qa', design: 'room.design', research: 'room.library' })[r] || 'room.lounge';
    let txt = '';
    if (seat && seat.reason === 'task' && seat.room !== 'living') txt = O.t('dr.seat.task', { room: O.t(roomKey(seat.room)) });
    else if (seat && seat.reason === 'overflow') txt = O.t('dr.seat.overflow', { room: O.t(roomKey(type)) });
    note.hidden = !txt;
    note.textContent = txt;
  }

  function renderResident() {
    const r = cur.role;
    $('drTitle').textContent = O.roleName(r);
    $('drTitle').removeAttribute('title');
    O.Sprites.drawAvatar($('drAvatar'), r, { anim: 'sit_sofa' });
    $('drEngine').hidden = true;
    $('drStatus').dataset.state = 'idle';
    $('drStatusText').textContent = (O.ROLES[r] || {}).job || '';
    $('drVia').hidden = true;
    $('drSince').textContent = '';
    $('drResidentBody').textContent = O.t('dr.residentBody', { name: O.roleName(r) });
  }
  /** อั่งเปา's drawer: the session it belongs to, with the actions that act on exactly that session */
  function renderSessionCard(a) {
    const ses = O.Sessions.byId(cur.sessionId);
    if (!a) {
      // a sleeping / not-yet-arrived อั่งเปา: header from the session alone
      $('drTitle').textContent = O.roleName('angpao');
      $('drTitle').removeAttribute('title');
      O.Sprites.drawAvatar($('drAvatar'), 'angpao', { anim: 'idle' });
      const eng = $('drEngine');
      eng.textContent = ses ? O.engineLabel(ses.engine) : '';
      eng.dataset.engine = ses ? ses.engine : '';
      eng.hidden = !ses;
      renderSource(ses ? ses.source : null);
      $('drStatus').dataset.state = 'idle';
      $('drStatusText').textContent = ses ? O.t('ses.state.' + ses.state) : '—';
      $('drVia').hidden = true;
      $('drSince').textContent = '';
    }
    $('drSession').hidden = !ses;
    if (!ses) return;
    const title = O.sessionTitle(ses);
    $('drSesTitle').textContent = title;
    $('drSesTitle').title = ses.titleFull || title;
    $('drSesMeta').textContent = [O.sourceLabel ? O.sourceLabel(ses.source) : '', O.t('ses.started', { when: O.sessionWhen(ses.createdAt || ses.updatedAt) }), O.t('ses.state.' + ses.state), O.engineLabel(ses.engine)].filter(Boolean).join(' · ');
    const team = O.Sessions.teamOf(ses);
    $('drSesTeamTitle').textContent = O.t('ses.teamTitle', { n: team.length });
    const ul = O.clear($('drSesTeam'));
    if (!team.length) ul.append(el('li', { class: 'muted', text: O.t('ses.teamNone') }));
    for (const m of team) ul.append(O.Sessions.memberRow(m));
    const can = O.Sessions.canPost() && !O.isViewer();
    $('drSesEnd').disabled = !can || ses.state === 'ended' || !!ses.pendingEnd;
    $('drSesEnd').setAttribute('aria-label', O.t('ses.endThisAria', { title }));
    $('drSesRename').disabled = !can || ses.state === 'ended';
    $('drSesTalk').disabled = ses.state === 'ended';
    // r20 (r19 QA): a session that runs in VS Code / a terminal / Codex is driven THERE — the office cannot talk to,
    // rename or end it (the server would answer "unknown session"), so its buttons are hidden, not just refused
    const external = !!ses.external || (!!ses.source && ses.source !== 'office');
    for (const id of ['drSesTalk', 'drSesEnd', 'drSesRename']) $(id).hidden = external;
  }

  function renderActions(a) {
    const run = running(a);
    const st = a.stop || (a.via === 'subagent' ? { supported: false, reason: 'subagent' } : run ? { supported: true } : { supported: false, reason: 'not_running' });
    const stop = $('drStop');
    stop.hidden = !run;
    stop.disabled = !st.supported || stopping;
    stop.setAttribute('aria-disabled', String(stop.disabled));
    $('drStopLabel').textContent = stopping ? O.t('dr.stopping') : O.t('dr.stop');
    const why = $('drStopWhy');
    why.hidden = !run || st.supported;
    why.textContent = !st.supported && st.reason ? O.t('dr.stopNo.' + st.reason) : '';
    stop.title = why.textContent;

    const cont = $('drContinue');
    const c = a.continue || null;
    const resumable = a.resumable != null ? !!a.resumable : c ? c.supported !== false : a.via !== 'subagent';
    const canContinue = !run && !!a.engine && resumable;
    cont.disabled = !canContinue;
    cont.setAttribute('aria-disabled', String(!canContinue));
    // while it runs, the "can't message a running agent" note under the feed already explains it
    $('drContinueWhy').hidden = run;
    // round 9: the server says why (resumeReason); older servers → guess from via
    const reason = a.resumeReason || (a.via === 'subagent' ? 'subagent' : null);
    $('drContinueWhy').textContent = canContinue ? O.t('dr.continueHelp') : reason && O.has('dr.resumeNo.' + reason) ? O.t('dr.resumeNo.' + reason) : O.t('dr.continueNo');
    cont.title = run ? O.t('dr.noInject') : $('drContinueWhy').textContent;

    const f = $('drFollow');
    f.setAttribute('aria-pressed', String(following));
    $('drFollowLabel').textContent = following ? O.t('dr.following') : O.t('dr.follow');
  }

  /* ---------------- actions ---------------- */
  function setFollow(on) {
    const a = view();
    if (!a) return;
    following = !!on && O.Scene.setFollow(cur.catId || a.agentId);
    if (on && !following) following = O.Scene.setFollow(a.agentId);
    O.Panel.setTimelineFilter(on ? a.agentId : null, O.roleName(a.role) + (a.index > 1 && a.role !== 'angpao' ? ' #' + a.index : ''));
    if (!on) O.Scene.setFollow(null);
    following = !!on;
    renderActions(a);
  }
  async function doStop() {
    const a = view();
    if (!a || stopping) return;
    stopping = true;
    renderActions(a);
    try {
      await source.post('/api/agent/' + encodeURIComponent(a.agentId) + '/stop', {});
      O.Panel.toast(O.t('dr.stopped'), 'ok');
    } catch (err) {
      O.Panel.toast(O.t('dr.stopFail', { msg: O.errMsg(err) }), 'error');
    } finally {
      stopping = false;
      const v = view();
      if (v) renderActions(v);
    }
  }
  function doContinue() {
    const a = view();
    if (!a) return;
    const c = a.continue || {};
    const chatId = c.chatId || a.chatId || null;
    close(true);
    O.Console.openDirect(a.role, a.engine, chatId ? { chatId, sessionKey: c.sessionKey || null, mode: 'work', status: 'done' } : null, $('office'));
  }

  function open(agent, info, from) {
    if (!agent) return;
    if (agent.resident) return openResident(agent.role, from);
    if (agent.role === 'angpao' && agent.sessionId) return openSession(agent.sessionId, from, agent, info);
    const same = cur && cur.kind === 'teammate' && cur.agentId === agent.agentId;
    if (!same) {
      if (following) setFollow(false);
      cur = { kind: 'teammate', agentId: agent.agentId, catId: (info && info.id) || agent.agentId, lite: agent, full: null, loadFailed: false, openedAt: Date.now() };
    }
    show(from, true);
  }
  /** click อั่งเปา → its session card (the agent may be absent while it sleeps) */
  function openSession(sessionId, from, agent, info) {
    const ses = O.Sessions.byId(sessionId);
    const agentId = (agent && agent.agentId) || (ses && ses.agentId) || null;
    if (!(cur && cur.kind === 'session' && cur.sessionId === sessionId)) {
      if (following) setFollow(false);
      cur = { kind: 'session', sessionId, agentId, catId: (info && info.id) || 'session:' + sessionId, lite: agent || null, full: null, loadFailed: false, openedAt: Date.now() };
    }
    show(from, !!agentId && !!agentFromState(agentId));
    O.Sessions.loadTeams(() => isOpen() && cur && cur.kind === 'session' && render());
  }
  function openResident(role, from) {
    if (following) setFollow(false);
    cur = { kind: 'resident', role, agentId: null };
    show(from, false);
  }
  function show(from, load) {
    opener = from || document.activeElement;
    $('drawer').hidden = false;
    document.body.classList.add('drawer-open');
    // r19: opened by clicking a cat (viewer) — the map already follows it, so the Follow button says so
    if (cur && cur.catId && O.Scene.followingId && O.Scene.followingId() === cur.catId) following = true;
    render();
    renderReaderHead();
    // r19: the read-only transcript of THIS cat's session (an orchestrator) or of this agent (a teammate)
    if (O.Reader) {
      if (cur && cur.kind === 'session') O.Reader.open({ session: cur.sessionId, role: 'angpao' });
      else if (cur && cur.kind === 'teammate') O.Reader.open({ agent: cur.agentId, role: (view() || {}).role || null });
      else O.Reader.close();
    }
    if (load) {
      loadFull();
      schedulePoll();
    }
    setTimeout(() => $('drClose').focus(), 30);
  }
  function close(keepFollow) {
    if (!isOpen()) return;
    $('drawer').hidden = true;
    document.body.classList.remove('drawer-open');
    clearTimeout(pollTimer);
    if (O.Reader) O.Reader.close();
    if (!keepFollow && following) setFollow(false);
    if (opener && document.body.contains(opener) && opener !== $('office')) opener.focus();
    else $('office').focus({ preventScroll: true });
    opener = null;
  }

  O.Drawer = {
    init() {
      $('drClose').addEventListener('click', () => close());
      $('drawer').addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
        }
      });
      $('drFollow').addEventListener('click', () => setFollow(!following));
      $('drStop').addEventListener('click', doStop);
      $('drContinue').addEventListener('click', doContinue);
      O.clear(document.querySelector('#drFollow .btn-icon')).append(O.icon('eye', 12));
      O.clear(document.querySelector('#drStop .btn-icon')).append(O.icon('stop', 12));
      O.clear(document.querySelector('#drContinue .btn-icon')).append(O.icon('chat', 12));
      O.clear(document.querySelector('#drInject .pdpa-icon')).append(O.icon('shield', 12));
      O.clear(document.querySelector('#drSesTalk .btn-icon')).append(O.icon('chat', 12));
      O.clear(document.querySelector('#drSesEnd .btn-icon')).append(O.icon('door', 12));
      $('drSesTalk').addEventListener('click', () => {
        const id = cur && cur.sessionId;
        if (!id) return;
        if (O.Sessions.selected() !== id) O.Sessions.select(id);
        close(true);
        O.Sessions.talk($('office'));
      });
      $('drSesEnd').addEventListener('click', (e) => {
        const ses = cur && O.Sessions.byId(cur.sessionId);
        if (ses) O.Sessions.askEnd(ses, e.currentTarget);
      });
      $('drSesRename').addEventListener('click', () => {
        const ses = cur && O.Sessions.byId(cur.sessionId);
        if (!ses) return;
        const box = $('drSesTitle');
        if (box.querySelector('input')) return;
        const input = el('input', { type: 'text', class: 'sb-rename-input', maxlength: '60', 'aria-label': O.t('ses.renameLabel'), value: O.Sessions.named(ses) });
        input.placeholder = O.sessionTitle(ses);
        const save = el('button', { type: 'submit', class: 'btn btn-sm btn-primary', text: O.t('ses.renameSave') });
        const form = el('form', { class: 'sb-rename' }, input, save);
        form.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          await O.Sessions.rename(ses, input.value, save);
          render();
          $('drSesRename').focus();
        });
        input.addEventListener('keydown', (ev) => {
          if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            render();
            $('drSesRename').focus();
          }
        });
        O.clear(box).append(form);
        input.focus();
      });
      $('drOpenAdv').addEventListener('click', () => {
        close(true);
        if (O.Advanced) O.Advanced.open($('advBtn'));
      });
    },
    setSource(s) {
      source = s;
      if (isOpen()) close();
      cur = null;
    },
    setState(s) {
      state = s;
      // don't clobber an inline rename in progress
      if (isOpen() && !$('drSesTitle').querySelector('input')) {
        render();
        renderReaderHead();
      }
    },
    relocalize() {
      if (isOpen()) {
        render();
        renderReaderHead();
      }
    },
    open,
    openSession,
    openResident,
    close,
    isOpen,
    unfollow: () => following && setFollow(false),
    current: () => (cur ? cur.agentId : null),
  };
})();

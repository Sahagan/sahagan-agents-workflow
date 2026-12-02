/* Agent Office — Office Console ("talk to the team"): talk to one role on one engine from the browser.
 * Uses POST /api/chat, GET /api/chat/:id/stream (SSE), POST /api/chat/:id/stop, GET /api/chats,
 * GET /api/workspace, POST /api/handoff. Message bodies live in this tab's memory only.
 * v1.7.0: per-chat access (POST /api/chat/:id/access, Full access needs a confirm) and messages sent while a chat works
 * (queued → sending → delivered; POST /api/chat/:id/interrupt, /queue/:msg/cancel, /queue/send). */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});
  const $ = (id) => document.getElementById(id);
  const el = O.el;

  let source = null;
  let state = null;
  let opener = null;
  let workspace = null;
  let chatList = [];
  const transcripts = new Map(); // chatId → [{type, text|tool|summary}]
  const handedOff = new Map(); // chatId → new chatId
  const sel = { role: 'angpao', engine: 'claude', mode: 'work', cwd: '', access: 'standard' }; // the console's main target is อั่งเปา
  let current = null; // {chatId, sessionKey, role, engine, status, access, turnAccess, turnMode}
  let closeStream = null;
  let streamChatId = null; // the chat whose stream is open (it may stay open between turns while messages wait)
  let streamingNode = null;
  let streamingText = '';

  const isOpen = () => !$('console').hidden;
  const limits = () => (state && state.limits) || {};
  const limitHit = (engine) => (limits()[engine] || {}).level === 'hit';

  /* ---------------- open / close ---------------- */
  function open(role, agent, engine, from) {
    opener = from || document.activeElement;
    const r = O.ROLES[role] ? role : sel.role;
    if (current && (current.role !== r || (engine && current.engine !== engine))) setCurrent(null);
    sel.role = r;
    if (engine) sel.engine = engine;
    if (limitHit(sel.engine)) sel.engine = sel.engine === 'claude' ? 'codex' : 'claude';
    const box = $('console');
    const bar = document.querySelector('.topbar');
    box.style.top = window.matchMedia('(min-width: 641px)').matches && bar ? bar.offsetHeight + 'px' : '0px';
    box.hidden = false;
    document.body.classList.add('console-open');
    // talking to another cat directly is "Advanced" (contract A); it stays unfolded while one is picked
    $('csAdv').open = sel.role !== 'angpao';
    // round 9: direct chat is reached only from the Advanced menu; a session console never offers it
    $('csAdv').hidden = sel.role === 'angpao';
    renderPickers();
    renderPermissions();
    renderTranscript();
    renderTray();
    loadWorkspace();
    loadChats();
    if (skillSug) skillSug.load();
    setTimeout(() => $('csInput').focus(), 30);
  }
  function close() {
    $('console').hidden = true;
    document.body.classList.remove('console-open');
    if (opener && document.body.contains(opener)) opener.focus();
    opener = null;
  }

  /* ---------------- pickers ---------------- */
  function renderPickers() {
    const role = sel.role;
    $('csTitle').textContent = O.t('cs.titleRole', { name: O.roleName(role) });
    $('csJob').textContent = (O.ROLES[role] || {}).job || '';
    O.Sprites.drawAvatar($('csAvatar'), role);
    // cats
    const cats = O.clear($('csCats'));
    for (const r of O.ROLE_ORDER) {
      if (!O.ROLES[r] || r === 'angpao') continue; // อั่งเปา = a session (Talk to Angpao), not a direct chat
      const av = el('canvas', { width: 32, height: 32, class: 'cs-cat-av', 'aria-hidden': 'true' });
      O.Sprites.drawAvatar(av, r);
      const id = 'cs-cat-' + r;
      const input = el('input', { type: 'radio', name: 'csCat', value: r, id });
      input.checked = r === role;
      input.addEventListener('change', () => {
        if (current && current.role !== r) setCurrent(null);
        sel.role = r;
        $('csAdv').open = r !== 'angpao' || $('csAdv').open;
        renderPickers();
        renderPermissions();
        renderTranscript();
      });
      cats.append(el('label', { class: 'cs-cat', for: id }, input, el('span', { class: 'cs-cat-face' }, av, el('span', { class: 'cs-cat-name', text: O.roleName(r) }))));
    }
    // engines
    for (const eng of ['claude', 'codex']) {
      const input = $('csEng-' + eng);
      const hit = limitHit(eng);
      input.disabled = hit;
      input.checked = sel.engine === eng;
      const lbl = input.closest('label');
      lbl.dataset.disabled = hit ? 'true' : 'false';
      const l = limits()[eng] || {};
      lbl.title = hit ? (l.resetAt ? O.t('cs.engineHitReset', { engine: O.engineLabel(eng), time: O.fmtTime(l.resetAt) }) : O.t('cs.engineHit', { engine: O.engineLabel(eng) })) : '';
    }
    const hitNote = ['claude', 'codex'].filter(limitHit).map((e) => {
      const l = limits()[e] || {};
      return O.t('cs.engineHitNote', { engine: O.engineLabel(e), reset: l.resetAt ? O.t('cs.resetParen', { time: O.fmtTime(l.resetAt) }) : '' });
    });
    $('csEngineHelp').textContent = hitNote.join(' · ');
    $('csEngineHelp').hidden = !hitNote.length;
    document.querySelectorAll('input[name="csMode"]').forEach((i) => (i.checked = i.value === sel.mode));
    renderRunning();
  }
  function renderRunning() {
    const c = (state && state.chats) || null;
    $('csRunning').textContent = c ? O.t('cs.running', { running: c.running, max: c.max }) : '';
  }

  function permissionsFor(role, mode) {
    const r = O.ROLES[role] || {};
    const p = r.permissions && r.permissions[mode];
    if (p) return p;
    // fallback mirrors lib/engines.mjs permissionsFor
    const ro = mode === 'plan' || role === 'taifoon';
    let tools = ro ? 'Read,Glob,Grep' : 'Read,Glob,Grep,Edit,Write';
    if (role === 'bonus') tools += ',WebSearch,WebFetch';
    return { access: ro ? 'readonly' : 'write', claudeTools: tools, claudePermissionMode: mode === 'plan' ? 'plan' : 'dontAsk', codexSandbox: ro ? 'read-only' : 'workspace-write' };
  }
  const toolLabel = (t) => (O.t('tool.' + t) !== 'tool.' + t ? `${O.t('tool.' + t)} (${t})` : t);
  function renderSetupSummary() {
    const p = permissionsFor(sel.role, sel.mode);
    const folder = $('csFolder').selectedOptions[0];
    $('csSetupText').textContent = [O.roleName(sel.role), O.engineLabel(sel.engine), sel.mode === 'plan' ? O.t('cs.mode.plan') : O.t('cs.mode.work'), folder ? folder.textContent : '', p.access === 'readonly' ? O.t('cs.readonly') : O.t('cs.writable'), chatAccess() === 'full' ? O.t('cs.access.full') : ''].filter(Boolean).join(' · ');
  }
  /** round 14 (QA r12c): one-line residual-risk reminder wherever an agent can write */
  const riskLine = () => el('p', { class: 'risk-line' }, el('span', { class: 'risk-ico', 'aria-hidden': 'true' }, O.icon('warn', 12)), el('span', { text: O.t('risk.line') }));
  function renderPermissions() {
    const p = permissionsFor(sel.role, sel.mode);
    const box = O.clear($('csPerm'));
    const ro = p.access === 'readonly';
    box.dataset.access = p.access;
    box.append(
      el('div', { class: 'cs-perm-head' }, O.icon('shield', 14),
        el('strong', { text: ro ? O.t('cs.perm.ro') : O.t('cs.perm.rw') }),
        el('span', { class: 'muted', text: sel.mode === 'plan' ? O.t('cs.perm.planMode') : '' })),
      sel.engine === 'claude'
        ? el('ul', { class: 'cs-perm-tools', 'aria-label': O.t('cs.perm.toolsAria') },
          ...String(p.claudeTools || '').split(',').filter(Boolean).map((t) => el('li', { class: 'tag', title: t, text: toolLabel(t) })))
        : el('p', { class: 'cs-perm-codex' }, 'Codex sandbox: ', el('code', { text: p.codexSandbox })),
      el('p', { class: 'cs-perm-note', text: O.t(sel.engine === 'codex' ? 'cs.perm.note.codex' : 'cs.perm.note.claude') }),
      chatAccess() === 'full' ? null : el('p', { class: 'cs-perm-note', text: O.t('fa.std.hint') }),
      ro || (chatAccess() === 'full' && sel.mode !== 'plan') ? null : riskLine(),
      chatAccess() === 'full' ? el('p', { class: 'cs-perm-full' }, el('span', { class: 'risk-ico', 'aria-hidden': 'true' }, O.icon('warn', 12)), el('span', { text: O.t(sel.mode === 'plan' ? 'fa.perm.plan' : 'fa.perm') })) : null);
    box.dataset.full = String(chatAccess() === 'full');
    renderSetupSummary();
  }

  /* ---------------- v1.7.0: access mode (Standard | Full access) ---------------- */
  const store = O.safeStorage('sessionStorage');
  const FULL_ACK = 'office.fullAccessAck';
  /** the access the next turn gets: the open chat's setting, or the picker for a new chat */
  const chatAccess = () => (current && current.chatId ? current.access || 'standard' : sel.access);
  /** the risk dialog, once per browser session (sessionStorage; a blocked storage just asks again) */
  function confirmFullOnce() {
    let acked = false;
    try {
      acked = store.get(FULL_ACK) === '1';
    } catch (e) {
      acked = false;
    }
    if (acked) return Promise.resolve(true);
    const d = $('fullDialog');
    const remember = (ok) => {
      if (!ok) return false;
      try {
        store.set(FULL_ACK, '1');
      } catch (e) { /* ignore */ }
      return true;
    };
    if (!d || typeof d.showModal !== 'function') return Promise.resolve(remember(window.confirm(O.t('fa.dlg.title') + '\n\n' + O.t('fa.dlg.lead'))));
    return new Promise((resolve) => {
      d.returnValue = '';
      d.addEventListener('close', () => resolve(remember(d.returnValue === 'ok')), { once: true });
      d.showModal();
      $('faCancel').focus();
    });
  }
  async function pickAccess(value) {
    const want = value === 'full' ? 'full' : 'standard';
    if (want === chatAccess()) return renderAccess();
    if (want === 'full' && !(await confirmFullOnce())) return renderAccess(); // Cancel keeps standard
    if (!current || !current.chatId) {
      sel.access = want; // sent with the first message of the new chat
      renderAccess();
      renderPermissions();
      return;
    }
    const chat = current;
    const s = $('csAccess');
    s.disabled = true;
    showError('');
    try {
      const r = await source.post('/api/chat/' + encodeURIComponent(chat.chatId) + '/access', { access: want, confirm: true });
      chat.access = r.access === 'full' ? 'full' : 'standard';
      const item = { type: 'start', k: chat.access === 'full' ? 'fa.set.full' : 'fa.set.std', v: { when: r.applies === 'next_turn' ? '@fa.when.next' : '@fa.when.now' } };
      log(chat.chatId, item);
      if (current === chat) {
        appendItems(item);
      }
    } catch (err) {
      // 400 confirm_required · 409 state_unsafe → the server's message says why
      showError(O.t('fa.setFail', { msg: O.errMsg(err) }));
    } finally {
      s.disabled = false;
      renderAccess();
      renderPermissions();
    }
  }
  /** the picker + the always-visible header badge (setting vs. what the running / last turn really got) */
  function renderAccess() {
    const a = chatAccess();
    const s = $('csAccess');
    s.value = a;
    s.dataset.access = a;
    // the picker pill: quiet shield for Standard, amber warning for Full (colour is never the only signal)
    const pill = s.closest('.cs-accmode');
    if (pill && pill.dataset.access !== a) {
      pill.dataset.access = a;
      O.clear(pill.querySelector('.cs-accmode-ico')).append(O.icon(a === 'full' ? 'warn' : 'shield', 14));
    }
    const running = !!(current && current.status === 'running');
    const turn = current ? current.turnAccess || null : null;
    const badge = O.clear($('csFullBadge'));
    const show = a === 'full' || (running && turn === 'full');
    badge.hidden = !show;
    if (!show) return;
    let sub = '';
    if (running) {
      if (turn === 'full') sub = a === 'full' ? '' : 'fa.sub.endsAfter';
      else sub = current.turnMode === 'plan' ? 'fa.sub.plan' : 'fa.sub.next';
    } else if (sel.mode === 'plan') sub = 'fa.sub.plan';
    badge.dataset.live = String(running && turn === 'full'); // the turn running right now has no sandbox
    badge.title = O.t('fa.badgeTitle');
    badge.append(el('span', { class: 'cs-full-main' }, el('span', { class: 'risk-ico', 'aria-hidden': 'true' }, O.icon('warn', 12)), el('strong', { text: O.t('fa.badge') })));
    if (sub) badge.append(el('span', { class: 'cs-full-sub', text: O.t(sub) }));
  }

  /* ---------------- workspace folders ---------------- */
  async function loadWorkspace() {
    if (workspace || !source || !source.getJSON) return renderFolders();
    try {
      workspace = await source.getJSON('/api/workspace');
    } catch (e) {
      workspace = null;
    }
    renderFolders();
  }
  function renderFolders() {
    const s = O.clear($('csFolder'));
    const folders = (workspace && workspace.folders) || [];
    if (!folders.length) s.append(el('option', { value: '', text: O.t('cs.folderDefault') }));
    for (const f of folders) s.append(el('option', { value: f.path, text: f.name }));
    if (sel.cwd && folders.some((f) => f.path === sel.cwd)) s.value = sel.cwd;
    else sel.cwd = s.value;
    s.disabled = !!(current && current.chatId); // a chat keeps its folder
    renderSetupSummary();
    $('csFolderHelp').textContent = current && current.chatId ? O.t('cs.folderLocked') : (s.selectedOptions[0] ? s.value : '');
  }

  /* ---------------- conversation list ---------------- */
  async function loadChats() {
    if (!source || !source.getJSON) return;
    try {
      const r = await source.getJSON('/api/chats');
      chatList = Array.isArray(r.chats) ? r.chats : [];
    } catch (e) {
      chatList = [];
    }
    syncCurrent();
    renderChatList();
  }
  /** v1.7.0: the open chat's access, turn access and waiting messages from GET /api/chats (also after a reload) */
  function syncCurrent() {
    if (!current || !current.chatId) return;
    const c = chatList.find((x) => x.chatId === current.chatId);
    if (!c) return;
    if (c.access) current.access = c.access;
    if (c.turnAccess !== undefined) current.turnAccess = c.turnAccess || null;
    if (c.steer !== undefined) current.steer = c.steer || null;
    for (const q of Array.isArray(c.queue) ? c.queue : []) upsertQueued(c.chatId, q);
    // a queued message started a turn while this tab was not listening → follow it
    if (c.status === 'running' && current.status !== 'running' && !(closeStream && streamChatId === current.chatId) && source && source.streamChat) {
      current.status = 'running';
      attach(current.chatId);
    }
    renderAccess();
  }
  const chatStatus = (st) => (O.t('cs.st.' + st) !== 'cs.st.' + st ? O.t('cs.st.' + st) : st);
  function renderChatList() {
    const ul = O.clear($('csHistory'));
    $('csHistoryCount').textContent = String(chatList.length);
    if (!chatList.length) {
      ul.append(el('li', { class: 'muted cs-hist-empty', text: O.t('cs.histEmpty') }));
      return;
    }
    for (const c of chatList.slice(0, 30)) {
      const btn = el('button', { type: 'button', class: 'cs-hist-item', 'aria-current': current && current.chatId === c.chatId ? 'true' : null },
        el('span', { class: 'cs-hist-top' },
          el('strong', { text: O.roleName(c.role) }),
          el('span', { class: 'engine-chip sm', dataset: { engine: c.engine }, text: O.engineLabel(c.engine) }),
          el('span', { class: 'req-status', dataset: { status: c.status === 'error' ? 'failed' : c.status }, text: handedOff.has(c.chatId) ? O.t('cs.handedOff') : chatStatus(c.status) }),
          el('time', { class: 'time', datetime: c.updatedAt, text: O.fmtTime(c.updatedAt) })),
        el('span', { class: 'cs-hist-title', text: c.title || '—' }));
      btn.addEventListener('click', () => resume(c));
      ul.append(el('li', null, btn));
    }
  }
  function resume(c) {
    sel.role = c.role;
    sel.engine = c.engine;
    sel.mode = c.mode || 'work';
    setCurrent({ chatId: c.chatId, sessionKey: c.sessionKey, role: c.role, engine: c.engine, status: c.status, access: c.access || 'standard', turnAccess: c.turnAccess || null, steer: c.steer || null });
    for (const q of Array.isArray(c.queue) ? c.queue : []) upsertQueued(c.chatId, q);
    $('csHistoryBox').open = false;
    renderPickers();
    renderPermissions();
    renderFolders();
    renderTranscript();
    $('csInput').focus();
  }

  /* ---------------- transcript ---------------- */
  function setCurrent(c) {
    const was = current;
    current = c;
    // fold the setup away while a conversation is on screen (the summary line still shows it)
    if (c && !was) $('csSetup').open = false;
    if (!c) {
      $('csSetup').open = true;
      sel.access = 'standard'; // every new chat starts Standard
    }
    renderControls();
  }
  function log(chatId, item) {
    if (!transcripts.has(chatId)) transcripts.set(chatId, []);
    transcripts.get(chatId).push(item);
  }
  /** rebuild the log. Opening / switching a chat jumps to the latest (default); opts.keep (a language switch,
   *  the same chat redrawn) holds the reader's place instead */
  function renderTranscript(opts) {
    const keep = !!(opts && opts.keep);
    const build = () => {
      const box = O.clear($('csLog'));
      streamingNode = null;
      const items = current ? transcripts.get(current.chatId) || [] : [];
      if (!current) {
        box.append(el('div', { class: 'cs-empty' },
          el('p', null, el('strong', { text: O.t('cs.emptyTitle', { name: O.roleName(sel.role) }) })),
          el('p', { class: 'muted', text: O.t('cs.emptyHelp') })));
      } else if (!items.length && current.status !== 'running') {
        box.append(el('p', { class: 'cs-note', text: O.t('cs.noHistory') }));
      }
      for (const it of items) box.append(renderItem(it));
      if (current && handedOff.has(current.chatId)) box.append(el('p', { class: 'cs-note cs-note-handoff', text: O.t('cs.handedOffNote') }));
    };
    if (keep) follow(build);
    else {
      build();
      scrollEnd();
    }
  }
  /** system lines are stored as {k, v}: values starting with '@' are i18n keys, '@role:<id>' a role name;
   *  keys listed in `sep` get a ' · ' in front when they are not empty */
  function sysText(it) {
    if (!it.k) return it.text || '';
    const v = {};
    for (const [key, val] of Object.entries(it.v || {})) {
      const sv = String(val);
      let out = sv.startsWith('@role:') ? O.roleName(sv.slice(6)) : sv.startsWith('@') ? O.t(sv.slice(1)) : sv;
      if (out && Array.isArray(it.sep) && it.sep.includes(key)) out = ' · ' + out;
      v[key] = out;
    }
    return O.t(it.k, v);
  }
  function renderItem(it) {
    if (it.type === 'user') {
      const imgs = it.images && it.images.length ? it.images : null;
      const files = it.files && it.files.length ? it.files : null;
      const n = (imgs ? imgs.length : 0) + (files ? files.length : 0);
      const na = n || it.qatt || 0; // a queued entry from the server only knows how many files it carries
      return el('div', { class: 'cs-msg cs-user' + (n ? ' has-media' : '') + (it.qid ? ' cs-q' : ''), dataset: it.qid ? { qid: it.qid, qstate: it.qstate || 'queued' } : null },
        imgs ? el('div', { class: 'cs-thumbs' }, ...imgs.map((m) => O.Media.thumb(m))) : null,
        files ? el('div', { class: 'fi-chips' }, ...files.map((f) => O.Folders.chip(f))) : null,
        it.text ? el('p', { text: it.text }) : null,
        na ? el('p', { class: 'cs-user-sub', text: na === 1 ? O.t('cs.attached1') : O.t('cs.attachedN', { n: na }) }) : null,
        it.qid ? queueMeta(it) : null);
    }
    if (it.type === 'note') return el('p', { class: 'cs-note cs-note-soft', role: 'status', text: sysText(it) });
    if (it.type === 'media') {
      return el('div', { class: 'cs-media', dataset: { engine: it.engine || '' } },
        el('p', { class: 'cs-media-from' }, O.icon('image', 12), el('span', { text: O.t('cs.mediaFrom', { name: O.roleName(it.role) }) }),
          it.source === 'codex' ? el('span', { class: 'cs-media-by' }, el('span', { 'aria-hidden': 'true', text: '· ' }), el('span', { text: O.t('cs.drawnByCodex') })) : null),
        O.Media.thumb(it.m, { caption: true }),
        it.m.path ? O.Folders.fileActions(it.m) : null);
    }
    if (it.type === 'file') return O.Folders.fileCard(it.f, it.role);
    if (it.type === 'access') {
      return O.Folders.accessCard(it.d, {
        onDecided: (d, decision) => {
          it.d.decision = decision;
        },
        onContinue: () => sendText(O.t('acc.continueMsg')).catch(() => {}),
      });
    }
    if (it.type === 'proposal') {
      return O.Proposals.card(it.d, {
        onDecided: (d, decision) => {
          it.d.decision = decision === 'approve' ? 'approved' : 'denied';
        },
        onContinue: () => sendText(O.t('pp.continueMsg')).catch(() => {}),
        onAskRevise: (text) => sendText(text).catch(() => {}),
        onTalk: (id) => open(id, null, null, document.activeElement),
      }, it.kind);
    }
    if (it.type === 'assistant') {
      const body = el('div', { class: 'md cs-md' });
      O.renderMarkdown(body, it.text);
      return el('div', { class: 'cs-msg cs-bot', dataset: { engine: it.engine || '' } }, body);
    }
    if (it.type === 'tool') {
      // summaries usually start with the tool name ("Read x.md") — don't print it twice
      const sum = String(it.summary || '');
      const rest = it.tool && sum.startsWith(it.tool + ' ') ? sum.slice(it.tool.length + 1) : sum;
      return el('div', { class: 'cs-tool' }, O.icon('tool', 12), el('span', { class: 'cs-tool-name', text: it.tool }), el('span', { class: 'cs-tool-sum', text: rest }));
    }
    if (it.type === 'start') return el('p', { class: 'cs-sys', text: sysText(it) });
    if (it.type === 'risk') return riskLine();
    if (it.type === 'done') return el('p', { class: 'cs-sys', dataset: { ok: String(!!it.ok) }, text: sysText(it) });
    if (it.type === 'error') return el('p', { class: 'cs-err', role: 'alert', text: sysText(it) });
    return el('p', { text: it.text || '' });
  }
  /* ---------------- v1.7.0: messages sent while the chat works ---------------- */
  const runningChat = (chatId) => !!(current && current.chatId === chatId && current.status === 'running');
  function queueStatus(it) {
    const st = it.qstate || 'queued';
    if (st !== 'queued') return O.t('cs.q.' + st) !== 'cs.q.' + st ? O.t('cs.q.' + st) : st;
    if (!runningChat(it.chatId)) return O.t('cs.q.queuedIdle');
    if (it.interrupt || it.delivery === 'after_interrupt') return O.t('cs.q.queuedInt');
    return O.t('cs.q.queuedNext');
  }
  const Q_ICON = { queued: 'clock', sending: 'send', delivered: 'check', cancelled: 'close', uncertain: 'warn' };
  function queueMeta(it) {
    const st = it.qstate || 'queued';
    const btn = (key, fn, cls) => {
      const b = el('button', { type: 'button', class: 'cs-q-btn' + (cls ? ' ' + cls : ''), text: O.t(key) });
      b.addEventListener('click', () => {
        b.disabled = true;
        fn().finally(() => {
          b.disabled = false;
          // the bubble was redrawn (cancelled / sent) → focus would fall to <body>; keep it in the composer
          if (!b.isConnected && (!document.activeElement || document.activeElement === document.body)) $('csInput').focus();
        });
      });
      return b;
    };
    const acts = [];
    if (st === 'queued' && !runningChat(it.chatId)) acts.push(btn('cs.q.sendNow', () => sendQueuedNow(it.chatId, null), 'is-primary'));
    if (st === 'uncertain') acts.push(btn('cs.q.sendAgain', () => sendQueuedNow(it.chatId, it.qid), 'is-primary'));
    if (st === 'queued') acts.push(btn('cs.q.cancel', () => cancelQueued(it.chatId, it.qid)));
    if (st === 'uncertain') acts.push(btn('cs.q.discard', () => cancelQueued(it.chatId, it.qid)));
    return el('div', { class: 'cs-q-meta' },
      it.interrupt ? el('span', { class: 'cs-q-tag', text: O.t('cs.q.interruptTag') }) : null,
      el('span', { class: 'cs-q-state' }, el('span', { class: 'cs-q-ico', 'aria-hidden': 'true' }, O.icon(Q_ICON[st] || 'clock', 10)), el('span', { text: queueStatus(it) })),
      acts.length ? el('span', { class: 'cs-q-acts' }, ...acts) : null);
  }
  /** add or update a queued message bubble (POST reply, SSE 'queue', GET /api/chats) — one bubble per message id */
  function upsertQueued(chatId, q, extra) {
    if (!q || !q.id) return;
    if (!transcripts.has(chatId)) transcripts.set(chatId, []);
    const list = transcripts.get(chatId);
    let it = list.find((x) => x.qid === q.id);
    const isNew = !it;
    if (isNew) {
      if (q.state === 'cancelled' && !extra) return; // never shown here and already gone
      it = { type: 'user', text: q.text || '', images: [], files: [], qid: q.id, chatId };
      list.push(it);
    }
    if (q.state) it.qstate = q.state;
    if (q.interrupt !== undefined) it.interrupt = !!q.interrupt;
    if (typeof q.attachments === 'number') it.qatt = q.attachments;
    if (!it.text && q.text) it.text = q.text;
    if (extra) {
      if (extra.images && extra.images.length) it.images = extra.images;
      if (extra.files && extra.files.length) it.files = extra.files;
      if (extra.delivery) it.delivery = extra.delivery;
      if (it.images.length || it.files.length) it.qatt = 0;
    }
    if (!current || current.chatId !== chatId) return;
    const node = findQNode(q.id);
    // only send() passes extra (the human's own send). The SSE 'queue' event usually drew the bubble before the POST
    // replied — the own send still always jumps to it.
    const plan = CS.queuedPlan({ own: !!extra, drawn: !!node, isNew });
    if (plan === 'force') {
      if (node) node.replaceWith(renderItem(it));
      else {
        streamingNode = null;
        logBox().append(renderItem(it));
      }
      scrollEnd();
    } else if (plan === 'redraw') follow(() => node.replaceWith(renderItem(it))); // in place: hold the reader's place
    else if (plan === 'append') {
      streamingNode = null;
      appendItems(it); // from another tab / after a reload
    }
  }
  function findQNode(id) {
    for (const n of $('csLog').querySelectorAll('[data-qid]')) if (n.dataset.qid === id) return n;
    return null;
  }
  /** redraw the open chat's queued bubbles (running ↔ idle changes their buttons) */
  function refreshQueue() {
    if (!current) return;
    follow(() => {
      for (const it of transcripts.get(current.chatId) || []) {
        if (!it.qid) continue;
        const node = findQNode(it.qid);
        if (node) node.replaceWith(renderItem(it));
      }
    });
  }
  async function cancelQueued(chatId, id) {
    if (!source) return;
    try {
      const r = await source.post('/api/chat/' + encodeURIComponent(chatId) + '/queue/' + encodeURIComponent(id) + '/cancel', {});
      upsertQueued(chatId, r.message || { id, state: 'cancelled' });
    } catch (err) {
      // 409 not_cancellable: it is already on its way
      showError(O.t('cs.q.fail', { msg: O.errMsg(err) }));
      loadChats();
    }
  }
  /** "Send now" (waiting after a restart / a Stop) or "Send again" (an uncertain one: messageId) */
  async function sendQueuedNow(chatId, id) {
    if (!source) return;
    showError('');
    try {
      const r = await source.post('/api/chat/' + encodeURIComponent(chatId) + '/queue/send', id ? { messageId: id } : {});
      if (r.started && current && current.chatId === chatId) {
        current.status = 'running';
        if (!(closeStream && streamChatId === chatId)) attach(chatId);
        else renderControls();
        refreshQueue();
      }
      loadChats();
    } catch (err) {
      showError(O.t('cs.q.fail', { msg: O.errMsg(err) }));
    }
  }
  async function interruptOnly() {
    if (!current || !current.chatId || !source) return;
    const b = $('csInterrupt');
    b.disabled = true;
    try {
      await source.post('/api/chat/' + encodeURIComponent(current.chatId) + '/interrupt', {});
    } catch (err) {
      showError(O.t('cs.interruptFail', { msg: O.errMsg(err) }));
    } finally {
      b.disabled = false;
    }
  }

  /* ---------------- scroll follow (v1.7.1) ----------------
   * The log follows new content only while the reader is at / near the bottom (O.ChatScroll.step).
   * Reading further up keeps the place (an anchor node + its offset survives appends and re-renders)
   * and new content raises the "New messages (N)" pill. Forced jumps: own send, opening / switching a
   * chat, the pill. Programmatic scrolls are remembered so the scroll listener never mistakes them for the reader. */
  const CS = O.ChatScroll;
  let follow$ = { stick: true, unread: 0, pill: false };
  let progTop = null; // the scrollTop we set last; the scroll event that reports it is ours, not the reader's
  let lastTop = 0;
  let smoothing = false; // a smooth jump (pill) is running: its in-between scroll events are ours too
  let smoothTimer = 0;
  let touching = false; // a finger is on the log
  let anchor = null; // the reader's place, kept fresh on every scroll: {node, index, off}
  const logBox = () => $('csLog');
  const metrics = (b) => ({ scrollTop: b.scrollTop, scrollHeight: b.scrollHeight, clientHeight: b.clientHeight });
  function setTop(b, top) {
    b.scrollTop = top;
    progTop = b.scrollTop; // the browser clamps; remember what it really is
    lastTop = b.scrollTop;
  }
  function anchorOf(b) {
    const top = b.scrollTop;
    const kids = b.children;
    for (let i = 0; i < kids.length; i++) {
      const c = kids[i];
      if (c.offsetTop + c.offsetHeight > top) return { node: c, index: i, off: c.offsetTop - top };
    }
    return null;
  }
  function restoreAnchor(b, a) {
    if (!a) return;
    const node = a.node && a.node.isConnected && a.node.parentNode === b ? a.node : b.children[Math.min(a.index, b.children.length - 1)];
    if (!node) return;
    const top = node.offsetTop - a.off;
    if (Math.abs(b.scrollTop - top) >= 1) setTop(b, top);
    anchor = anchorOf(b);
  }
  /** the forced jump to the latest (own send, open / switch chat, the pill) */
  function scrollEnd(smooth) {
    const b = logBox();
    follow$ = CS.step(follow$, { type: 'force' }).state;
    renderPill();
    clearTimeout(smoothTimer);
    if (smooth && !O.prefersReducedMotion() && typeof b.scrollTo === 'function') {
      smoothing = true;
      progTop = null;
      b.scrollTo({ top: b.scrollHeight, behavior: 'smooth' });
      // a safety net: end the smooth phase even if the browser never reports the bottom
      smoothTimer = setTimeout(() => {
        smoothing = false;
        if (follow$.stick) setTop(b, b.scrollHeight);
      }, 900);
      return;
    }
    smoothing = false;
    setTop(b, b.scrollHeight);
    anchor = null;
  }
  /** change the log, then follow it (at the bottom) or hold the reader's place (scrolled up).
   *  items: what was added (counted for the pill); grew: the last message grew (a streaming delta) */
  function follow(fn, items, grew) {
    const b = logBox();
    const a = follow$.stick ? null : anchorOf(b) || anchor;
    if (fn) fn();
    const r = CS.step(follow$, { type: 'content', items: items || [], grew: !!grew });
    follow$ = r.state;
    if (r.action === 'bottom') {
      // a running smooth jump lands at the (new) bottom by itself; a finger on the log owns it until it lifts
      if (!smoothing && !touching) setTop(b, b.scrollHeight);
    } else if (r.action === 'keep') restoreAnchor(b, a);
    renderPill();
  }
  /** append rendered items for the open chat and follow (or hold the place) */
  function appendItems(...items) {
    const list = items.filter(Boolean);
    follow(() => logBox().append(...list.map(renderItem)), list);
  }
  function onLogScroll() {
    const b = logBox();
    if (progTop != null && Math.abs(b.scrollTop - progTop) < 1) {
      progTop = null; // our own scroll
      lastTop = b.scrollTop;
      return;
    }
    progTop = null;
    if (smoothing) {
      if (CS.gap(metrics(b)) >= 2) return; // still gliding down
      smoothing = false;
      clearTimeout(smoothTimer);
    }
    follow$ = CS.step(follow$, { type: 'scroll', prevTop: lastTop, metrics: metrics(b) }).state;
    lastTop = b.scrollTop;
    anchor = follow$.stick ? null : anchorOf(b);
    renderPill();
  }
  /** the reader takes the wheel during a smooth jump → it is theirs again */
  function cancelSmooth() {
    if (!smoothing) return;
    smoothing = false;
    clearTimeout(smoothTimer);
  }
  let pillAnnounced = false;
  function renderPill(force) {
    const p = $('csNewPill');
    if (!p) return;
    const show = !!follow$.pill;
    if (!force && p.hidden === !show && p.dataset.n === String(follow$.unread)) return;
    const hadFocus = document.activeElement === p;
    p.hidden = !show;
    p.dataset.n = String(follow$.unread);
    $('csNewPillText').textContent = follow$.unread ? O.t('cs.newMsgsN', { n: follow$.unread }) : O.t('cs.newMsgs');
    // announce once when it appears — never once per streamed word
    const live = $('csNewLive');
    if (show && !pillAnnounced) live.textContent = O.t('cs.newMsgsLive');
    if (!show) live.textContent = '';
    pillAnnounced = show;
    if (!show && hadFocus) $('csInput').focus(); // the pill vanished under the keyboard focus
  }
  function appendDelta(text) {
    const box = logBox();
    const fresh = !streamingNode; // a new reply bubble counts as one new message; later deltas only grow it
    follow(() => {
      if (!streamingNode) {
        streamingText = '';
        const body = el('div', { class: 'md cs-md' });
        streamingNode = el('div', { class: 'cs-msg cs-bot', dataset: { engine: current.engine } }, body);
        box.append(streamingNode);
      }
      streamingText += (streamingText && !/\s$/.test(streamingText) && !/^\s/.test(text) ? '\n\n' : '') + text;
      O.renderMarkdown(streamingNode.firstChild, streamingText);
    }, fresh ? [{ type: 'assistant' }] : [], true);
  }

  /* ---------------- controls ---------------- */
  function renderControls() {
    const running = !!(current && current.status === 'running');
    // v1.7.0: the composer stays usable while the chat works — Send queues / steers, Interrupt & send stops the turn first
    $('csSend').hidden = false;
    $('csStop').hidden = !running;
    $('csInterrupt').hidden = !running;
    $('csInterruptSend').hidden = !running;
    $('csQueueHint').hidden = !running;
    // r16c: only a standard Claude turn reads messages live (stream-json input); a full-access Claude turn (plain input, so
    // the claude.ai connectors load) and Codex run them as the next turn. The server reports it per turn (steer).
    const liveSteer = !!(current && current.engine === 'claude' && (current.steer ? current.steer === 'live' : current.turnAccess !== 'full'));
    const hint = liveSteer ? 'cs.q.hint.claude' : current && current.engine === 'claude' ? 'cs.q.hint.full' : 'cs.q.hint.codex';
    $('csQueueHintText').textContent = running ? O.t(hint) : '';
    // r16 UX: while a turn runs the box is for steering notes, not a new task
    $('csInput').placeholder = running ? O.t(liveSteer ? 'cs.inputPh.steer' : 'cs.inputPh.queue') : O.t('cs.inputPh');
    $('csInput').dataset.running = String(running);
    $('csSendRow').dataset.running = String(running);
    renderInterruptSend();
    $('csInput').disabled = false;
    const canHandoff = current && current.engine === 'claude' && current.chatId && !running && !handedOff.has(current.chatId);
    $('csHandoff').hidden = !canHandoff;
    $('csHandoff').disabled = limitHit('codex');
    $('csNew').disabled = running;
    $('csState').textContent = running ? O.t('cs.replying', { name: O.roleName(current.role) }) : current ? O.t('cs.chatState', { id: current.chatId.slice(-6), engine: O.engineLabel(current.engine) }) : O.t('cs.new');
    renderFolders();
    renderAccess();
  }
  /** "Interrupt & send" only makes sense with something to send — say so instead of silently doing nothing */
  function renderInterruptSend() {
    const b = $('csInterruptSend');
    const has = !!$('csInput').value.trim() || pending.some((a) => a.status === 'ready');
    b.setAttribute('aria-disabled', String(!has));
    b.title = has ? O.t('cs.interruptSendTitle') : O.t('cs.interruptSendEmpty');
  }
  function showError(msg) {
    const p = $('csError');
    p.textContent = msg || '';
    p.hidden = !msg;
  }

  async function send(opts) {
    const interrupt = !!(opts && opts.interrupt);
    const input = $('csInput');
    const message = input.value.trim();
    if (pending.some((a) => a.status === 'uploading')) {
      showError(O.t('cs.attachWait'));
      return;
    }
    const ready = pending.filter((a) => a.status === 'ready');
    if (!message && !ready.length) {
      input.focus();
      return;
    }
    if (limitHit(sel.engine)) {
      showError(O.t('cs.limitPick', { engine: O.engineLabel(sel.engine) }));
      return;
    }
    if (!source) return;
    showError('');
    if (current && (current.role !== sel.role || current.engine !== sel.engine)) setCurrent(null);
    const body = {
      role: sel.role, engine: sel.engine, message,
      chatId: current ? current.chatId : null,
      sessionKey: current ? current.sessionKey : null,
      cwd: current ? null : sel.cwd || null,
      mode: sel.mode,
    };
    // round 9: an Advanced direct chat is not part of any session — never send sessionId
    if (ready.length) body.attachments = ready.map((a) => a.id);
    // v1.7.0: a new chat carries the picked access (Full only after the confirm); a running chat may be interrupted
    if (!current && sel.access === 'full') Object.assign(body, { access: 'full', confirmFull: true });
    if (interrupt && current && current.status === 'running') body.interrupt = true;
    $('csSend').disabled = true;
    $('csInterruptSend').disabled = true;
    try {
      const r = await source.post('/api/chat', body);
      input.value = '';
      autosize();
      renderSkillNote();
      // the sent images move into the transcript (their local preview URLs stay alive for this tab)
      const images = ready.filter((a) => a.isImg).map((a) => ({ url: a.preview, name: a.name, bytes: a.bytes, w: a.w, h: a.h, uploadId: a.id, kind: 'attached' }));
      const files = ready.filter((a) => !a.isImg).map((a) => ({ name: a.name, bytes: a.bytes, mime: a.mime }));
      for (const a of pending) if (a.status !== 'ready' && a.preview) URL.revokeObjectURL(a.preview);
      pending.length = 0;
      renderTray();
      // v1.7.0: the chat was working → the message waits in its queue (or goes straight into the running Claude turn)
      if (r.queued && r.message && current && current.chatId === r.chatId) {
        upsertQueued(r.chatId, r.message, { images, files, delivery: r.delivery });
        current.status = 'running';
        if (!(closeStream && streamChatId === r.chatId)) attach(r.chatId);
        else renderControls();
        loadChats();
        return r;
      }
      const userItem = { type: 'user', text: message, images, files };
      log(r.chatId, userItem);
      if (!current || current.chatId !== r.chatId) {
        setCurrent({ chatId: r.chatId, sessionKey: r.sessionKey, role: sel.role, engine: sel.engine, status: 'running', access: body.access === 'full' ? 'full' : 'standard', turnAccess: r.access || null });
        renderTranscript();
      } else {
        $('csLog').append(renderItem(userItem));
        scrollEnd(); // the human's own send: always jump to it
      }
      current.status = 'running';
      // a stream kept open between turns already carries this turn
      if (!(closeStream && streamChatId === r.chatId)) attach(r.chatId);
      else renderControls();
      loadChats();
      return r;
    } catch (err) {
      // v1.7.1: a stale token gets its own clear banner (not "send failed: <raw server error>"); the draft is kept
      showError(err && err.code === 'STALE_TOKEN' ? O.errMsg(err) : O.t('cs.sendFail', { msg: O.errMsg(err) }));
      throw err;
    } finally {
      $('csSend').disabled = false;
      $('csInterruptSend').disabled = false;
    }
  }
  /** send text as if typed (session start / end); keeps whatever the user had in the box */
  async function sendText(text) {
    const input = $('csInput');
    const kept = input.value;
    input.value = text;
    try {
      return await send();
    } finally {
      if (kept && !input.value) input.value = kept;
      autosize();
    }
  }
  function openChatRecord(c, from) {
    open(c.role, null, c.engine, from);
    resume({ chatId: c.chatId, sessionKey: c.sessionKey || null, role: c.role, engine: c.engine, mode: c.mode || 'work', status: c.status });
    if (c.status === 'running' && (!closeStream || !streamingNode)) attach(c.chatId);
  }

  /* ---------------- r17b: produced media / files (turn stream or /api/events chat_media) ---------------- */
  // the turn stream and the /api/events chat_media broadcast both carry an image produced while a turn runs: show each emit
  // once — by its server emit id (eid). No eid (older server / the mock, one stream per event): always shown.
  const seenPush = new Set();
  function firstSight(d) {
    const key = d && d.eid;
    if (!key) return true;
    if (seenPush.has(key)) return false;
    seenPush.add(key);
    if (seenPush.size > 400) seenPush.delete(seenPush.values().next().value);
    return true;
  }
  function showMedia(chatId, chat, d) {
    if (!d || d.kind !== 'produced' || !d.url) return;
    if (d.file === true || (d.mime && !/^image\//.test(d.mime))) return showFile(chatId, chat, d);
    if (!firstSight(d)) return;
    const item = { type: 'media', role: chat.role, engine: chat.engine, source: d.source === 'codex' ? 'codex' : null, m: { url: d.url, path: d.path || '', bytes: d.bytes, kind: 'produced', name: O.Media.baseName(d.path) } };
    log(chatId, item);
    if (current && current.chatId === chatId) {
      streamingNode = null;
      appendItems(item); // follow rules: at the bottom → follow; reading above → hold the place + pill
    }
  }
  function showFile(chatId, chat, d) {
    if (!d || !d.path || !firstSight(d)) return;
    const f = { path: d.path, display: d.display, name: d.name || O.Media.baseName(d.path), bytes: d.bytes, mime: d.mime, ext: d.ext, op: d.action || d.op, url: d.downloadUrl || d.url };
    const item = { type: 'file', role: chat.role, f };
    log(chatId, item);
    if (current && current.chatId === chatId) {
      streamingNode = null;
      appendItems(item);
    }
  }
  /** r17c: images pushed while NO turn is open (`aw ask --no-wait`, Codex finishing a picture after the turn ended)
   *  arrive on the tab's one /api/events stream as chat_media {chatId, eid, …}; only the open chat's are shown, through
   *  showMedia (eid de-dupe: the same emit on a turn stream shows once). No extra EventSource per tab. */
  let offChatMedia = null;
  function listenChatMedia() {
    if (offChatMedia) offChatMedia();
    offChatMedia = source && source.onChatMedia ? source.onChatMedia((d) => {
      if (current && d.chatId === current.chatId) showMedia(current.chatId, current, d);
    }) : null;
  }

  function attach(chatId) {
    if (closeStream) closeStream();
    const chat = current;
    streamChatId = chatId;
    renderControls();
    streamingNode = null;
    if (O.Scene) O.Scene.setChatBusy(chat.role, true);
    let gotText = false;
    let inTurn = true; // attach() is called for a running chat; between kept-open turns this is false
    let kept = false;
    let myClose = null;
    myClose = closeStream = source.streamChat(chatId, {
      start(d) {
        const p = d.permissions || {};
        const wasIdle = !inTurn || chat.status !== 'running';
        inTurn = true;
        gotText = false;
        chat.status = 'running';
        chat.turnAccess = d.access === 'full' ? 'full' : d.access ? 'standard' : chat.turnAccess || null;
        chat.turnMode = d.mode || chat.turnMode;
        chat.steer = d.steer === 'live' ? 'live' : 'queue'; // r16c: the server says whether this turn steers live or queues
        if (wasIdle && O.Scene) O.Scene.setChatBusy(chat.role, true);
        // stored as key + vars so the line re-renders in the other language after a switch
        // (a turn that carries queued messages has fromQueue + text: those bubbles are already in the log)
        const item = { type: 'start', k: 'cs.start', v: { engine: O.engineLabel(d.engine || chat.engine), mode: d.mode === 'plan' ? '@cs.modePlan' : '@cs.modeWork', cwd: d.cwd ? ' · ' + d.cwd : '', access: p.access ? (p.access === 'readonly' ? '@cs.readonly' : '@cs.writable') : '', full: d.access === 'full' ? '@fa.startTag' : '' }, sep: ['access', 'full'] };
        log(chatId, item);
        if (current === chat) {
          renderControls();
          refreshQueue();
        }
        // the first writable turn of a chat carries the residual-risk line once
        const list = transcripts.get(chatId) || [];
        // (a Full access turn has no sandbox: its start line carries the FULL ACCESS tag instead of the sandbox reminder)
        const risk = p.access && p.access !== 'readonly' && d.access !== 'full' && !list.some((x) => x.type === 'risk') ? { type: 'risk' } : null;
        if (risk) log(chatId, risk);
        if (current && current.chatId === chatId) {
          appendItems(item, risk);
        }
      },
      delta(d) {
        if (!d.text) return;
        gotText = true;
        const list = transcripts.get(chatId) || [];
        const last = list[list.length - 1];
        if (last && last.type === 'assistant') last.text += (/\s$/.test(last.text) ? '' : '\n\n') + d.text;
        else log(chatId, { type: 'assistant', text: d.text, engine: chat.engine });
        if (current && current.chatId === chatId) appendDelta(d.text);
        if (O.Scene) O.Scene.talk(chat.role, chat.engine, 1400);
        if (O.Sound) O.Sound.play('talk');
      },
      tool(d) {
        log(chatId, { type: 'tool', tool: d.tool, summary: d.summary });
        if (current && current.chatId === chatId) {
          streamingNode = null;
          appendItems({ type: 'tool', tool: d.tool, summary: d.summary });
        }
      },
      /** images: "attached" ones are already in the user's bubble; "produced" ones get their own card.
       *  (The cat's eureka comes from the office event of the same media — office.js.) */
      media(d) {
        showMedia(chatId, chat, d);
      },
      /** round 11: the agent was refused a path outside the allowed folders → ask the owner */
      access(d) {
        if (!d || !(d.path || d.folder)) return;
        const item = { type: 'access', d: Object.assign({ role: chat.role, chatId }, d) };
        log(chatId, item);
        if (current && current.chatId === chatId) {
          streamingNode = null;
          appendItems(item);
        }
        if (O.Sound) O.Sound.play('waiting');
      },
      accessResolved(d) {
        O.ChatLog.change(() => O.Folders.resolved(d));
      },
      /** round 12: a persona draft or a protected-path file proposal → an approval card */
      proposal(d, kind) {
        if (!d || !(d.id || d.proposalId)) return;
        const item = { type: 'proposal', kind: kind || d.kind || '', d: Object.assign({ role: chat.role, chatId }, d) };
        log(chatId, item);
        if (current && current.chatId === chatId) {
          streamingNode = null;
          appendItems(item);
        }
        if (O.Sound) O.Sound.play('waiting');
      },
      proposalResolved(d) {
        O.ChatLog.change(() => O.Proposals.resolved(d));
      },
      /** round 11: a file the agent created/edited inside the allowed folders → ⬇ / Save to… */
      file(d) {
        showFile(chatId, chat, d);
      },
      error(d) {
        // v1.7.0: a queued message could not start yet (e.g. all chat slots busy) — a soft note, it retries by itself
        const item = d.code === 'queue_blocked' ? { type: 'note', k: 'cs.q.blocked' }
          : d.message ? { type: 'error', text: d.message } : { type: 'error', k: 'cs.error' };
        log(chatId, item);
        if (current && current.chatId === chatId) {
          streamingNode = null;
          appendItems(item);
        }
      },
      /** v1.7.0: a message sent while the chat works changed state (queued / sending / delivered / cancelled / uncertain) */
      queue(d) {
        upsertQueued(chatId, d);
      },
      /** v1.7.0: the chat's access was switched (here or in another tab) */
      accessMode(d) {
        chat.access = d.access === 'full' ? 'full' : 'standard';
        if (current === chat) {
          renderAccess();
          renderPermissions();
        }
      },
      /** keep listening after 'done' while messages wait to run as the next turn (a hard Stop keeps them waiting) */
      keepOpen(d) {
        const hardStop = d.status === 'stopped' && !d.interrupted;
        kept = !hardStop && (transcripts.get(chatId) || []).some((x) => x.qid && (x.qstate === 'queued' || x.qstate === 'sending'));
        return kept;
      },
      done(d) {
        if (d.lost || !kept) {
          if (closeStream === myClose) {
            closeStream = null;
            streamChatId = null;
          }
        }
        if (!inTurn) return; // the kept-open stream dropped between turns
        inTurn = false;
        const ok = !!d.ok;
        const status = d.status || (ok ? 'done' : 'error');
        const item = ok ? { type: 'done', ok, k: gotText ? 'cs.doneOk' : 'cs.doneEmpty' }
          : d.interrupted ? { type: 'done', ok, k: 'cs.interrupted' }
            : status === 'stopped' ? { type: 'done', ok, k: 'cs.stopped' }
              : { type: 'done', ok, k: 'cs.failed', v: { code: d.exitCode != null ? ' (exit ' + d.exitCode + ')' : '' } };
        log(chatId, item);
        if (chat) {
          chat.status = status;
          if (d.access) chat.turnAccess = d.access === 'full' ? 'full' : 'standard';
        }
        if (current && current.chatId === chatId) {
          streamingNode = null;
          appendItems(item);
          renderControls();
          refreshQueue();
        }
        if (O.Scene) {
          O.Scene.setChatBusy(chat.role, false);
          if (ok) O.Scene.celebrate(chat.role, chat.engine);
          else if (status !== 'stopped') O.Scene.oops(chat.role, chat.engine);
        }
        if (O.Sound) O.Sound.play(ok ? 'done' : status === 'stopped' ? 'waiting' : 'error');
        loadChats();
      },
    });
  }

  async function stop() {
    if (!current || !source) return;
    $('csStop').disabled = true;
    try {
      await source.post('/api/chat/' + encodeURIComponent(current.chatId) + '/stop', {});
    } catch (err) {
      showError(O.t('cs.stopFail', { msg: O.errMsg(err) }));
    } finally {
      $('csStop').disabled = false;
    }
  }

  async function handoff() {
    if (!current || current.engine !== 'claude' || !source) return;
    const from = current;
    $('csHandoff').disabled = true;
    try {
      const r = await source.post('/api/handoff', { to: 'codex', role: from.role, cwd: null });
      handedOff.set(from.chatId, r.chatId);
      log(from.chatId, { type: 'done', ok: true, k: 'cs.handedOff' });
      sel.engine = 'codex';
      setCurrent({ chatId: r.chatId, sessionKey: r.sessionKey, role: from.role, engine: 'codex', status: 'running' });
      transcripts.set(r.chatId, [{ type: 'start', k: 'cs.takeover', v: { name: '@role:' + from.role } }]);
      renderPickers();
      renderPermissions();
      renderTranscript();
      attach(r.chatId);
      loadChats();
      if (O.Panel) O.Panel.markHandedOff(from.role);
    } catch (err) {
      showError(O.t('cs.handoffFail', { msg: O.errMsg(err) }));
      $('csHandoff').disabled = false;
    }
  }

  /* ---------------- attachments (📎 / drag & drop / paste) ---------------- */
  // Files go only to the local office server (POST /api/uploads) and from there to the local CLI child.
  // Round 11: any file type — images get a preview, other files a type badge (they are passed by path).
  const pending = []; // { key, file, name, bytes, preview (blob: URL), status: uploading|ready|error, id, url, w, h, error }
  let attachSeq = 0;
  const DEF_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  function mediaCfg() {
    const m = (state && state.media) || {};
    return {
      maxBytes: m.maxUploadBytes || 10 * 1024 * 1024,
      max: m.maxAttachments || 4,
      types: Array.isArray(m.types) && m.types.length ? m.types : DEF_TYPES,
      // round 11: any file type unless the server says otherwise (anyFile: false keeps the image-only list)
      anyFile: m.anyFile !== false,
    };
  }
  const attStatus = (t) => {
    $('csAttachStatus').textContent = t;
  };
  function addFiles(list) {
    const files = Array.from(list || []).filter(Boolean);
    if (!files.length || !source) return;
    const cfg = mediaCfg();
    const errors = [];
    for (const f of files) {
      const name = f.name || 'file';
      if (!cfg.anyFile && !cfg.types.includes(f.type)) {
        errors.push(O.t('cs.attachBadType', { name }));
        continue;
      }
      if (f.size > cfg.maxBytes) {
        errors.push(O.t('cs.attachTooBig', { name, size: O.fmtBytes(cfg.maxBytes) }));
        continue;
      }
      if (pending.length >= cfg.max) {
        errors.push(O.t('cs.attachTooMany', { max: cfg.max }));
        break;
      }
      const isImg = O.Folders.isImage(f);
      const a = { key: 'att' + ++attachSeq, file: f, name, bytes: f.size, mime: f.type, isImg, preview: isImg ? URL.createObjectURL(f) : '', status: 'uploading' };
      pending.push(a);
      upload(a);
      attStatus(O.t('cs.attachAdded', { name }));
    }
    showError(errors.join(' · '));
    renderTray();
  }
  async function upload(a) {
    const cfg = mediaCfg();
    try {
      const r = await source.upload(a.file);
      if (!pending.includes(a)) {
        // removed while it was uploading → drop the server copy too
        if (r && r.id && source.deleteUpload) source.deleteUpload(r.id).catch(() => {});
        return;
      }
      Object.assign(a, { status: 'ready', id: r.id, url: r.url, w: r.w, h: r.h, bytes: r.bytes || a.bytes, path: r.path || '' });
      if (r.kind === 'file' || (r.mime && !/^image\//.test(r.mime))) a.isImg = false;
    } catch (err) {
      if (!pending.includes(a)) return;
      a.status = 'error';
      a.error = err.status === 413 ? O.t('cs.attachTooBig', { name: a.name, size: O.fmtBytes(cfg.maxBytes) })
        : err.status === 415 || err.code === 'bad_type' ? O.t('cs.attachBadType', { name: a.name }) : O.errMsg(err);
      showError(O.t('cs.attachUploadFail', { name: a.name, msg: a.error }));
    }
    renderTray();
  }
  function removeAttachment(a) {
    const i = pending.indexOf(a);
    if (i < 0) return;
    pending.splice(i, 1);
    if (a.id && source && source.deleteUpload) source.deleteUpload(a.id).catch(() => {});
    if (a.preview) URL.revokeObjectURL(a.preview);
    attStatus(O.t('cs.attachRemoved', { name: a.name }));
    if (!pending.some((x) => x.status === 'error')) showError('');
    renderTray();
    const btns = $('csAttachList').querySelectorAll('.cs-att-x');
    (btns[Math.min(i, btns.length - 1)] || $('csInput')).focus();
  }
  function clearAttachments() {
    for (const a of pending) {
      if (a.id && source && source.deleteUpload) source.deleteUpload(a.id).catch(() => {});
      if (a.preview) URL.revokeObjectURL(a.preview);
    }
    pending.length = 0;
    renderTray();
  }
  function renderTray() {
    const cfg = mediaCfg();
    $('csAttach').hidden = !pending.length;
    $('csAttachCount').textContent = O.t('cs.attachCount', { n: pending.length, max: cfg.max, size: O.fmtBytes(cfg.maxBytes) });
    $('csAttachCount').dataset.full = String(pending.length >= cfg.max);
    const ul = O.clear($('csAttachList'));
    for (const a of pending) {
      const x = el('button', { type: 'button', class: 'cs-att-x', 'aria-label': O.t('cs.attachRemove', { name: a.name }), title: O.t('cs.attachRemove', { name: a.name }) }, O.icon('close', 12));
      x.addEventListener('click', () => removeAttachment(a));
      const sub = a.status === 'uploading' ? O.t('cs.attachUploading') : a.status === 'error' ? O.t('cs.attachFailed')
        : O.fmtBytes(a.bytes) + (a.w && a.h ? ` · ${a.w}×${a.h}` : '');
      ul.append(el('li', { class: 'cs-att', dataset: { status: a.status, kind: a.isImg ? 'image' : 'file' } },
        el('span', { class: 'cs-att-frame' }, a.isImg ? el('img', { src: a.preview, alt: '', class: 'cs-att-img', draggable: 'false' }) : O.Folders.fileBadge(a.name),
          a.status === 'uploading' ? el('span', { class: 'cs-att-spin', 'aria-hidden': 'true' }) : null),
        el('span', { class: 'cs-att-meta' }, el('span', { class: 'cs-att-name', text: a.name, title: a.name }), el('span', { class: 'cs-att-sub', text: sub })),
        x));
    }
    const cc = $('csClipCount');
    cc.hidden = !pending.length;
    cc.textContent = String(pending.length);
    const uploading = pending.some((a) => a.status === 'uploading');
    $('csSend').setAttribute('aria-disabled', String(uploading));
    $('csSend').title = uploading ? O.t('cs.attachWait') : '';
    renderInterruptSend();
  }
  function pickFiles() {
    if (pending.length >= mediaCfg().max) {
      showError(O.t('cs.attachTooMany', { max: mediaCfg().max }));
      return;
    }
    $('csFile').click();
  }
  function initDrop() {
    const box = $('console');
    let depth = 0;
    const hasFiles = (e) => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));
    const show = (v) => {
      $('csDrop').hidden = !v;
    };
    box.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      show(true);
    });
    box.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    box.addEventListener('dragleave', (e) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) show(false);
    });
    box.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      show(false);
      addFiles(e.dataTransfer.files);
      $('csInput').focus();
    });
  }

  /* ---------------- "/" skills ---------------- */
  let skillSug = null;
  function renderSkillNote() {
    const n = $('csSkillNote');
    const m = skillSug && skillSug.match($('csInput').value);
    if (!m) {
      n.hidden = true;
      n.textContent = '';
      return;
    }
    n.hidden = false;
    n.dataset.ok = String(m.ok);
    n.textContent = m.ok ? O.t('cs.skillOk', { name: m.name, engine: O.engineLabel(sel.engine) }) : O.t('cs.skillPlain', { name: m.name, engine: O.engineLabel(sel.engine) });
  }

  function autosize() {
    const t = $('csInput');
    t.style.height = 'auto';
    t.style.height = Math.min(200, Math.max(48, t.scrollHeight)) + 'px';
  }

  O.Console = {
    init(opts) {
      source = opts.source || null;
      listenChatMedia();
      $('csClose').addEventListener('click', close);
      $('console').addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
        }
      });
      $('csSend').addEventListener('click', () => send().catch(() => {}));
      $('csStop').addEventListener('click', stop);
      $('csInterrupt').addEventListener('click', interruptOnly);
      $('csInterruptSend').addEventListener('click', () => {
        if (!$('csInput').value.trim() && !pending.some((a) => a.status === 'ready')) {
          $('csInput').focus();
          return;
        }
        send({ interrupt: true }).catch(() => {});
      });
      $('csAccess').addEventListener('change', (e) => {
        pickAccess(e.target.value).catch(() => renderAccess());
      });
      O.clear(document.querySelector('#csAccess').closest('label').querySelector('.cs-accmode-ico')).append(O.icon('shield', 14));
      O.clear($('csInterrupt').querySelector('.btn-ico')).append(O.icon('bolt', 12));
      O.clear($('csStop').querySelector('.btn-ico')).append(O.icon('stop', 12));
      O.clear(document.querySelector('#csQueueHint .cs-queue-ico')).append(O.icon('chat', 12));
      O.clear($('faIco')).append(O.icon('warn', 20));
      $('csInput').addEventListener('input', renderInterruptSend);
      $('csHandoff').addEventListener('click', handoff);
      $('csNew').addEventListener('click', () => {
        setCurrent(null);
        renderTranscript();
        $('csInput').focus();
      });
      O.Media.init();
      skillSug = O.SkillSuggest({
        input: $('csInput'),
        list: $('csSkillList'),
        status: $('csSkillStatus'),
        engine: () => sel.engine,
        load: () => (source && source.getJSON ? source.getJSON('/api/skills') : Promise.reject(new Error('no source'))),
      });
      $('csInput').addEventListener('keydown', (e) => {
        if (skillSug && skillSug.onKeyDown(e)) return;
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          send().catch(() => {});
        }
      });
      $('csInput').addEventListener('input', () => {
        autosize();
        renderSkillNote();
      });
      $('csInput').addEventListener('paste', (e) => {
        const files = Array.from((e.clipboardData && e.clipboardData.files) || []);
        if (!files.length) return; // plain text paste stays as it is
        e.preventDefault();
        addFiles(files);
      });
      $('csAttachBtn').addEventListener('click', pickFiles);
      $('csFile').addEventListener('change', (e) => {
        addFiles(e.target.files);
        e.target.value = '';
        $('csInput').focus();
      });
      O.clear($('csAttachBtn').querySelector('.clip-icon')).append(O.icon('clip', 18));
      O.clear(document.querySelector('#csAttachPdpa .pdpa-icon')).append(O.icon('shield', 12));
      O.clear(document.querySelector('#csDrop .drop-icon')).append(O.icon('clip', 32));
      initDrop();
      $('csLog').addEventListener('scroll', onLogScroll, { passive: true });
      // the reader grabs the log during a smooth jump → stop treating its scroll events as ours
      for (const t of ['wheel', 'touchstart', 'pointerdown', 'keydown']) $('csLog').addEventListener(t, cancelSmooth, { passive: true });
      // reading intent lands before its scroll event: a delta in the same frame must not pull the reader back down
      const intentUp = () => {
        if (logBox().scrollTop <= 0) return; // nothing above to read
        follow$ = CS.step(follow$, { type: 'intent', up: true }).state;
      };
      $('csLog').addEventListener('wheel', (e) => {
        if (e.deltaY < 0) intentUp();
      }, { passive: true });
      $('csLog').addEventListener('keydown', (e) => {
        if (['ArrowUp', 'PageUp', 'Home'].includes(e.key) || (e.key === ' ' && e.shiftKey)) intentUp();
      });
      $('csLog').addEventListener('touchstart', () => {
        touching = true;
      }, { passive: true });
      for (const t of ['touchend', 'touchcancel']) $('csLog').addEventListener(t, () => {
        touching = false;
        // content that arrived under the finger did not move the log: still following → catch up to the bottom now
        // (a flick still gliding up reports its own scroll events and unsticks the log first)
        const b = logBox();
        if (follow$.stick && !smoothing && CS.gap(metrics(b)) >= 1) setTop(b, b.scrollHeight);
      }, { passive: true });
      // in-place card / thumbnail changes made outside this file (access + proposal cards decided elsewhere, a broken
      // image swapped for its note) go through follow(): Safari has no CSS scroll anchoring to hold the place for us
      O.ChatLog = {
        change(fn, node) {
          if (node && !(node.isConnected && logBox().contains(node))) return fn();
          follow(fn);
        },
      };
      // a lazy thumbnail finished loading: follow the bottom if the reader is there, else hold their place
      $('csLog').addEventListener('load', (e) => {
        if (!e.target || e.target.tagName !== 'IMG') return;
        const b = logBox();
        if (follow$.stick) {
          if (!smoothing) setTop(b, b.scrollHeight);
        } else restoreAnchor(b, anchor);
      }, true);
      // the log's box changes size (composer grows / shrinks, queue hint, window resize): keep the bottom or the place
      if (typeof ResizeObserver === 'function') {
        new ResizeObserver(() => {
          const b = logBox();
          if (follow$.stick) {
            if (!smoothing && !touching) setTop(b, b.scrollHeight);
          } else restoreAnchor(b, anchor);
        }).observe($('csLog'));
      }
      O.clear($('csNewPill').querySelector('.cs-newpill-ico')).append(O.icon('down', 12));
      $('csNewPill').addEventListener('click', () => {
        scrollEnd(true);
        $('csInput').focus();
      });
      document.querySelectorAll('input[name="csEngine"]').forEach((i) => i.addEventListener('change', () => {
        if (current && current.engine !== i.value) setCurrent(null);
        sel.engine = i.value;
        if (skillSug) skillSug.refresh();
        renderSkillNote();
        renderPermissions();
        renderTranscript();
        renderControls();
      }));
      document.querySelectorAll('input[name="csMode"]').forEach((i) => i.addEventListener('change', () => {
        sel.mode = i.value;
        renderPermissions();
        renderAccess(); // plan always wins: a plan turn stays read-only even with Full access
      }));
      $('csFolder').addEventListener('change', (e) => {
        sel.cwd = e.target.value;
        renderFolders();
      });
      $('csHistoryBox').addEventListener('toggle', () => {
        if ($('csHistoryBox').open) loadChats();
      });
      renderControls();
    },
    setSource(s) {
      if (source && source !== s) clearAttachments(); // uploads belong to the old source
      source = s;
      listenChatMedia();
      workspace = null;
      O.Media.setSource(s);
      if (skillSug) skillSug.reset();
    },
    /** add Files (any type) as attachments (📎 / drop / paste use the same path; also a test hook) */
    attachFiles: (files) => addFiles(files),
    open,
    /** New session (contract A): a console chat with อั่งเปา whose first turn runs the session-start skill */
    async startSession(engine, from) {
      setCurrent(null);
      sel.mode = 'work';
      open('angpao', null, engine, from);
      sel.engine = engine;
      renderPickers();
      renderPermissions();
      let r = null;
      try {
        // the server creates the session and runs session-start itself
        r = await source.post('/api/session', { engine, cwd: sel.cwd || null, mode: 'work' });
        if (r && r.chatId) {
          const user = { type: 'user', text: r.skill ? '/' + r.skill : O.t('cs.sessionStart'), images: [] };
          transcripts.set(r.chatId, [user]);
          setCurrent({ chatId: r.chatId, sessionKey: r.sessionKey || null, role: 'angpao', engine, status: 'running' });
          attach(r.chatId);
          loadChats();
        }
      } catch (err) {
        if (!(err && (err.status === 404 || /unknown endpoint|not found/i.test(O.errMsg(err))))) {
          showError(err && err.code === 'STALE_TOKEN' ? O.errMsg(err) : O.t('cs.sendFail', { msg: O.errMsg(err) }));
          throw err;
        }
        r = await sendText('/session-start'); // a server without POST /api/session: the skill as the first turn
      }
      if (r && r.chatId) {
        if (!transcripts.has(r.chatId)) transcripts.set(r.chatId, []);
        transcripts.get(r.chatId).unshift({ type: 'start', k: 'cs.sessionStart' });
        renderTranscript();
      }
      return r;
    },
    /** open (resume) an อั่งเปา session — the next turn wakes it on the server */
    openSession(ses, from) {
      openChatRecord({ chatId: ses.chatId || ses.sessionId, sessionKey: ses.sessionKey, role: 'angpao', engine: ses.engine, mode: ses.mode, status: ses.status }, from);
    },
    /** a turn inside a session (session-end) */
    async sendInSession(ses, text) {
      openChatRecord({ chatId: ses.chatId || ses.sessionId, sessionKey: ses.sessionKey, role: 'angpao', engine: ses.engine, mode: ses.mode, status: ses.status });
      return sendText(text);
    },
    /** Advanced: talk to a teammate directly; with a chat record it continues that conversation */
    openDirect(role, engine, chat, from) {
      if (chat && chat.chatId) openChatRecord(Object.assign({ role, engine }, chat), from);
      else open(role, null, engine, from);
      $('csAdv').open = role !== 'angpao';
      $('csAdv').hidden = role === 'angpao';
    },
    close,
    isOpen,
    setState(s) {
      state = s;
      if (s && s.folders) O.Folders.fromState(s.folders);
      if (isOpen()) {
        renderRunning();
        // limit changes → engine availability
        for (const eng of ['claude', 'codex']) {
          const input = $('csEng-' + eng);
          if (input.disabled !== limitHit(eng)) {
            renderPickers();
            break;
          }
        }
        if (!current && O.ROLES[sel.role] && O.ROLES[sel.role].permissions) renderPermissions();
      }
    },
    /** language switched: redraw what is on screen (transcript system lines are key-based) */
    relocalize() {
      renderControls();
      renderTray();
      renderSkillNote();
      if (skillSug) skillSug.refresh();
      if (!isOpen()) return;
      renderPickers();
      renderPermissions();
      renderFolders();
      renderChatList();
      renderTranscript({ keep: true }); // same chat, new language: keep the reader's place
      renderPill(true);
    },
    isHandedOff: (chatId) => handedOff.has(chatId),
    /** the console is showing this chat right now (its stream carries its own access cards) */
    showsChat: (chatId) => !!(current && current.chatId === chatId),
    /** follow a chat started elsewhere (panel handoff CTA) so the cat talks and the transcript fills */
    adopt(role, r) {
      if (!r || !r.chatId || !source) return;
      transcripts.set(r.chatId, [{ type: 'start', k: 'cs.takeover', v: { name: '@role:' + role } }]);
      sel.role = role;
      sel.engine = 'codex';
      setCurrent({ chatId: r.chatId, sessionKey: r.sessionKey || null, role, engine: 'codex', status: 'running' });
      attach(r.chatId);
      if (isOpen()) {
        renderPickers();
        renderPermissions();
        renderTranscript();
      }
    },
  };
})();

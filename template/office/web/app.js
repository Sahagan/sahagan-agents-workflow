/* Agent Office — boot: language, font, theme, sound, data source (live → mock fallback), wiring. */
(function () {
  'use strict';
  const O = window.Office;
  const root = document.documentElement;
  const local = O.safeStorage('localStorage'); // theme preference only (no secrets)
  const $ = (id) => document.getElementById(id);

  /* ---------- language (TH/EN) ---------- */
  function renderLangToggle() {
    const cur = O.getLang();
    document.querySelectorAll('#langToggle .lang-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === cur)));
  }
  O.applyI18nDom();
  renderLangToggle();
  document.querySelectorAll('#langToggle .lang-btn').forEach((b) => b.addEventListener('click', () => O.setLang(b.dataset.lang)));

  /* ---------- custom font (ui.font from the server; the file stays local in .office/fonts) ---------- */
  const FONT_FAMILY = 'OfficeCustom'; // fixed alias — the font's own name never reaches CSS
  const FONT_FORMATS = ['truetype', 'opentype', 'woff', 'woff2'];
  let fontSig = '';
  function useFont(on) {
    O.setCustomFontFamily(on ? FONT_FAMILY : null);
    if (O.clearCanvasFontCache) O.clearCanvasFontCache();
  }
  function applyFont(f) {
    const ok = f && typeof f.url === 'string' && /^\/fonts\/[A-Za-z0-9._-]+$/.test(f.url);
    const sig = ok ? f.url + '|' + f.format : '';
    if (sig === fontSig) return;
    fontSig = sig;
    if (!ok || typeof FontFace === 'undefined' || !document.fonts) {
      delete root.dataset.font;
      useFont(false);
      return;
    }
    const src = `url("${f.url}")${FONT_FORMATS.includes(f.format) ? ` format("${f.format}")` : ''}`;
    // the system stack keeps rendering while the file loads (swap); data-font flips only once it is ready
    root.dataset.font = 'loading';
    calibrate(src).then((adjust) => {
      const face = new FontFace(FONT_FAMILY, src, { display: 'swap', sizeAdjust: adjust + '%' });
      return face.load();
    }).then((loaded) => {
      if (fontSig !== sig) return;
      document.fonts.add(loaded);
      root.dataset.font = 'custom';
      useFont(true);
    }).catch((err) => {
      if (fontSig !== sig) return;
      root.dataset.font = 'fallback';
      useFont(false);
      console.warn('[office] custom font failed to load — using the system font', err && err.message);
    });
  }
  /**
   * Fonts differ a lot in how big they draw at the same px (pixel/display fonts often look half-size).
   * Measure the x-height and the Thai consonant height of the custom font against the system stack
   * on a canvas, and return a CSS size-adjust (%) so the custom font reads at the same visual size.
   */
  async function calibrate(src) {
    const probe = new FontFace('OfficeCustomProbe', src);
    await probe.load();
    document.fonts.add(probe);
    try {
      const ctx = document.createElement('canvas').getContext('2d');
      const height = (family, ch) => {
        ctx.font = `100px ${family}`;
        return ctx.measureText(ch).actualBoundingBoxAscent || 0;
      };
      const ratios = [];
      for (const ch of ['x', 'ก', 'H']) {
        const sys = height(O.SYSTEM_FONT, ch);
        const cus = height('"OfficeCustomProbe", ' + O.SYSTEM_FONT, ch);
        if (sys > 0 && cus > 0) ratios.push(sys / cus);
      }
      if (!ratios.length) return 100;
      ratios.sort((a, b) => a - b);
      const r = ratios[Math.floor(ratios.length / 2)]; // median: one odd glyph can't skew it
      return Math.round(Math.max(0.8, Math.min(2.4, r)) * 100);
    } finally {
      document.fonts.delete(probe);
    }
  }

  /* ---------- theme ---------- */
  const mqLight = window.matchMedia('(prefers-color-scheme: light)');
  const mqMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  function effectiveTheme() {
    const t = root.dataset.theme;
    if (t === 'light' || t === 'dark') return t;
    return mqLight.matches ? 'light' : 'dark';
  }
  function applyTheme() {
    const t = effectiveTheme();
    O.Scene.setNight(t === 'dark');
    const btn = $('themeBtn');
    O.clear(btn.querySelector('.theme-icon')).append(O.icon(t === 'dark' ? 'sun' : 'moon', 18));
    btn.setAttribute('aria-label', t === 'dark' ? O.t('theme.toLight') : O.t('theme.toDark'));
    btn.title = btn.getAttribute('aria-label');
  }
  const saved = local.get('office.theme');
  if (saved === 'light' || saved === 'dark') root.dataset.theme = saved;
  const qTheme = new URLSearchParams(window.location.search).get('theme');
  if (qTheme === 'light' || qTheme === 'dark') root.dataset.theme = qTheme;

  /* ---------- sound controls ---------- */
  function renderSound() {
    const st = O.Sound.settings;
    const btn = $('soundBtn');
    O.clear(btn.querySelector('.sound-icon')).append(O.icon(st.on ? 'speaker' : 'mute', 18));
    btn.setAttribute('aria-pressed', String(st.on));
    btn.setAttribute('aria-label', st.on ? O.t('sound.mute') : O.t('sound.unmute'));
    btn.title = btn.getAttribute('aria-label');
    $('soundVol').value = String(Math.round(st.volume * 100));
    $('soundVolOut').textContent = Math.round(st.volume * 100) + '%';
    for (const c of O.Sound.CATEGORIES) {
      const i = $('snd-' + c.id);
      if (i) i.checked = !!st.cats[c.id];
    }
  }
  function renderSoundCats() {
    const box = O.clear($('soundCats'));
    for (const c of O.Sound.CATEGORIES) {
      const input = O.el('input', { type: 'checkbox', id: 'snd-' + c.id });
      input.addEventListener('change', () => {
        O.Sound.setCategory(c.id, input.checked);
        if (input.checked) O.Sound.preview(c.id);
      });
      input.checked = !!O.Sound.settings.cats[c.id];
      const play = O.el('button', { type: 'button', class: 'btn-mini', 'aria-label': O.t('sound.listen', { name: c.label }), title: O.t('sound.preview') }, O.icon('start', 10));
      play.addEventListener('click', () => O.Sound.preview(c.id));
      box.append(O.el('div', { class: 'sound-cat' },
        O.el('label', { for: 'snd-' + c.id }, input, O.el('span', { text: c.label }), O.el('small', { class: 'muted', text: c.hint })), play));
    }
  }
  function initSound() {
    O.clear($('soundMenuBtn').querySelector('.gear-icon')).append(O.icon('gear', 18));
    renderSoundCats();
    $('soundBtn').addEventListener('click', () => {
      O.Sound.unlock();
      O.Sound.setOn(!O.Sound.settings.on);
      if (O.Sound.settings.on) O.Sound.preview('reply');
    });
    $('soundVol').addEventListener('input', (e) => O.Sound.setVolume(Number(e.target.value) / 100));
    $('soundVol').addEventListener('change', () => O.Sound.preview('talk'));
    const menu = $('soundMenu');
    const mbtn = $('soundMenuBtn');
    const setMenu = (open) => {
      menu.hidden = !open;
      mbtn.setAttribute('aria-expanded', String(open));
      if (open) $('soundVol').focus();
    };
    mbtn.addEventListener('click', () => setMenu(menu.hidden));
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        setMenu(false);
        mbtn.focus();
      }
    });
    document.addEventListener('pointerdown', (e) => {
      if (!menu.hidden && !menu.contains(e.target) && !mbtn.contains(e.target)) setMenu(false);
    });
    O.Sound.onChange(renderSound);
    renderSound();
  }

  /* ---------- Advanced (round 9): the one place for direct chat / direct assign — outside every session ---------- */
  function initAdvanced() {
    const menu = $('advMenu');
    const btn = $('advBtn');
    O.clear(btn.querySelector('.btn-icon')).append(O.icon('tool', 12));
    O.clear(menu.querySelector('.pdpa-icon')).append(O.icon('shield', 12));
    O.clear($('advChat').querySelector('.adv-item-icon')).append(O.icon('chat', 14));
    O.clear($('advAssign').querySelector('.adv-item-icon')).append(O.icon('mail', 14));
    let back = null;
    const set = (open, from) => {
      menu.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      if (open) {
        back = from || btn;
        setTimeout(() => $('advChat').focus(), 0);
      }
    };
    O.Advanced = { open: (from) => set(true, from), close: () => set(false) };
    btn.addEventListener('click', () => set(menu.hidden, btn));
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        set(false);
        (back && document.body.contains(back) ? back : btn).focus();
      }
    });
    document.addEventListener('pointerdown', (e) => {
      if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) set(false);
    });
    const firstTeammate = () => O.ROLE_ORDER.find((r) => r !== 'angpao' && O.ROLES[r]) || 'phayu';
    $('advChat').addEventListener('click', () => {
      set(false);
      O.Console.openDirect(firstTeammate(), null, null, btn);
    });
    $('advAssign').addEventListener('click', () => {
      set(false);
      O.Panel.openRequest(firstTeammate(), null, btn);
    });
  }

  /* ---------- scene + panel + console ---------- */
  let source = null;
  const post = (path, body) => (source ? source.post(path, body) : Promise.reject(new Error(O.t('err.notConnected'))));

  O.Panel.init({ post });
  O.Console.init({ source: null });
  O.Folders.init();
  O.Scene.init($('office'), {
    // อั่งเปา → its session (wake a sleeping one); a teammate → the detail drawer (talking to it is Advanced)
    // round 9: อั่งเปา → select its session + open its session card (title, team, Talk / End this session)
    // r19 (owner bug "every อั่งเปา shows the same session"): a cat opens ITS OWN session — never the selected one as a
    // fallback (that showed the office session for the VS Code อั่งเปา). No session → its own agent drawer.
    onCatClick: (role, agent, engine, info) => {
      if (role === 'angpao') {
        const sid = (info && info.sessionId) || (agent && agent.sessionId) || null;
        if (sid && !O.isViewer() && O.Sessions.selected() !== sid) O.Sessions.select(sid);
        if (sid) O.Drawer.openSession(sid, $('office'), agent && !agent.resident ? agent : null, info);
        else if (agent && !agent.resident) O.Drawer.open(agent, info, $('office'));
        else if (!O.isViewer()) O.Sessions.talk($('office'));
      } else O.Drawer.open(agent, info, $('office'));
    },
    onFocusCat: (text) => {
      $('catFocus').textContent = text;
    },
  });
  O.Scene.setReducedMotion(mqMotion.matches);
  O.Sessions.init();
  O.Drawer.init();
  O.Reader.init();
  O.Monitor.init();
  initAdvanced();
  applyTheme();
  initSound();

  $('themeBtn').addEventListener('click', () => {
    const next = effectiveTheme() === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    local.set('office.theme', next);
    applyTheme();
  });
  const onMq = (mq, fn) => (mq.addEventListener ? mq.addEventListener('change', fn) : mq.addListener(fn));
  onMq(mqLight, applyTheme);
  onMq(mqMotion, () => O.Scene.setReducedMotion(mqMotion.matches));

  let lastState = null;
  let modeTabSet = false;
  const handlers = {
    onState(s) {
      if (!s || typeof s !== 'object') return;
      lastState = s;
      // r19: viewer (default) | console — CSS hides every control in viewer mode (style.css [data-mode="viewer"])
      O.setMode(s.mode === 'console' ? 'console' : 'viewer');
      // r19 viewer: the "All cats" monitor is the panel's first view (the Team tab is the console's)
      if (!modeTabSet) {
        modeTabSet = true;
        O.Panel.selectTab(O.isViewer() ? 'tab-monitor' : 'tab-team');
      }
      if (s.ui && typeof s.ui === 'object') {
        if (s.ui.lang) O.setServerLang(s.ui.lang);
        applyFont(s.ui.font || null);
      }
      O.applyRoster(s.roles);
      O.Scene.setRequests(s.requests);
      O.Sessions.setState(s); // picks the session scope before the scene draws it
      O.Scene.setOffice(s);
      O.Panel.setState(s);
      O.Console.setState(s);
      O.Drawer.setState(s);
      O.Monitor.setState(s);
      proposalToasts(s);
    },
    onEvent(e) {
      if (!e || typeof e !== 'object') return;
      O.Scene.onEvent(e);
      O.Panel.onEvent(e);
      O.Monitor.onEvent(e);
      if (e.type === 'access_request') accessToast(e);
      onProposalEvent(e);
    },
    onStatus(m) {
      O.Panel.setMode(m);
    },
  };

  /* ---------- round 11: a worker outside the console was refused a folder → ask in a sticky card ---------- */
  const asked = new Set();
  function accessToast(e) {
    const d = Object.assign({ role: e.role }, e.data || {}, e.access || {});
    if (!d.path || !d.requestId || asked.has(d.requestId)) return;
    if (d.chatId && O.Console.isOpen() && O.Console.showsChat && O.Console.showsChat(d.chatId)) return; // the console shows it
    asked.add(d.requestId);
    const box = O.el('div', { class: 'toast toast-access', dataset: { kind: 'warn' } });
    const x = O.el('button', { type: 'button', class: 'icon-btn toast-x', 'aria-label': O.t('acc.later'), title: O.t('acc.later') }, O.icon('close', 12));
    x.addEventListener('click', () => box.remove());
    box.append(O.Folders.accessCard(d, { onDecided: () => setTimeout(() => box.remove(), 2500) }), x);
    $('toasts').append(box);
  }

  /* ---------- round 12: proposals raised outside the console (bridge workers) + persona lifecycle ----------
   * office events: kind 'proposal', detail { proposalId, type: persona|file|sprite, action: created|edited|applied|denied|failed,
   * op: add|remove|create|modify, target }. Pending proposals come in state.proposals.items (summaries). */
  const proposed = new Set();
  function onProposalEvent(e) {
    const d = e.detail || e.data || {};
    if (e.kind !== 'proposal' && e.type !== 'proposal') return;
    if (d.type === 'persona' && d.action === 'applied' && d.op === 'add' && d.target && O.Scene.welcome) O.Scene.welcome(d.target);
    if (d.type === 'sprite' && d.action === 'applied') O.Proposals.drawn(d.target || d.personaId);
    if (d.proposalId && /^(applied|denied|failed|stale|superseded)$/.test(d.action)) {
      const fn = () => O.Proposals.resolved({ id: d.proposalId, status: d.action === 'failed' ? 'pending' : d.action });
      if (O.ChatLog) O.ChatLog.change(fn);
      else fn();
    }
  }
  function proposalToasts(s) {
    const items = s && s.proposals && Array.isArray(s.proposals.items) ? s.proposals.items : [];
    for (const it of items) {
      if (!it || !it.id || proposed.has(it.id) || (it.status !== 'pending' && it.status !== 'invalid')) continue;
      const chatId = it.by && (it.by.chatId || it.by.sessionId);
      if (chatId && O.Console.isOpen() && O.Console.showsChat(chatId)) continue; // the console shows its chat (the stream brings the card)
      proposed.add(it.id);
      const box = O.el('div', { class: 'toast toast-access toast-proposal', dataset: { kind: 'warn' } });
      const x = O.el('button', { type: 'button', class: 'icon-btn toast-x', 'aria-label': O.t('acc.later'), title: O.t('acc.later') }, O.icon('close', 12));
      x.addEventListener('click', () => box.remove());
      box.append(O.Proposals.card(it, { onDecided: () => setTimeout(() => box.remove(), 4000) }), x);
      $('toasts').append(box);
      if (O.Sound) O.Sound.play('waiting');
    }
  }

  let mockReason = null;
  function startMock(reasonKey) {
    mockReason = reasonKey;
    source = O.createMockSource();
    O.Console.setSource(source);
    O.Folders.setSource(source);
    O.Proposals.setSource(source);
    O.Sessions.setSource(source);
    O.Drawer.setSource(source);
    O.Reader.setSource(source);
    O.Panel.setMode('mock', reasonKey);
    source.start(handlers);
  }

  O.onLang(() => {
    renderLangToggle();
    applyTheme();
    renderSoundCats();
    renderSound();
    if (source && source.mode === 'mock') {
      // synthetic demo text is generated per language: restart the demo in the new language
      source.stop();
      startMock(mockReason);
    }
    O.Panel.relocalize();
    O.Console.relocalize();
    O.Folders.relocalize();
    O.Sessions.relocalize();
    O.Drawer.relocalize();
    O.Monitor.relocalize();
  });

  O.captureToken();
  const params = new URLSearchParams(window.location.search);
  if (params.get('mock') === '1') startMock('mock.reason.param');
  else if (window.location.protocol === 'file:') startMock('mock.reason.file');
  else {
    const live = O.createLiveSource();
    source = live;
    O.Console.setSource(live);
    O.Folders.setSource(live);
    O.Proposals.setSource(live);
    O.Sessions.setSource(live);
    O.Drawer.setSource(live);
    O.Reader.setSource(live);
    live.start(handlers).catch(() => {
      live.stop();
      startMock('mock.reason.fail');
    });
  }
  // test hook for screenshots: ?drawer=<agentId or role> opens a teammate's drawer once it is in the office
  // (&follow=1 also turns Follow on)
  const dRole = params.get('drawer');
  if (dRole) {
    const tryOpen = (n) => {
      const st = lastState;
      const a = st && (st.agents || []).find((x) => x.agentId === dRole || (x.role === dRole && O.isRunningAgent(x)));
      if (a && O.Scene.hasCat(a.agentId)) {
        O.Drawer.open(a, { id: a.agentId }, $('office'));
        if (params.get('follow') === '1') setTimeout(() => $('drFollow').click(), 200);
      } else if (n > 0) setTimeout(() => tryOpen(n - 1), 500);
    };
    setTimeout(() => tryOpen(60), Number(params.get('drawerDelay') || 1500));
  }
  // test hooks for screenshots (round 9): ?angpao=1 opens the selected session's อั่งเปา drawer,
  // &end=1 then opens its End dialog; ?adv=1 opens the Advanced menu; ?sesmenu=1 opens the switcher
  // (&item=1 unfolds the first session's ⋯ actions); ?newmenu=1 opens "+" (&codex=1 picks Codex)
  const hookDelay = Number(params.get('hookDelay') || 2500);
  if (params.get('angpao') === '1') setTimeout(() => {
    const sid = O.Sessions.selected();
    if (!sid) return;
    O.Drawer.openSession(sid, $('office'), (lastState && (lastState.agents || []).find((a) => a.role === 'angpao' && a.sessionId === sid)) || null);
    if (params.get('end') === '1') setTimeout(() => $('drSesEnd').click(), 400);
  }, hookDelay);
  if (params.get('adv') === '1') setTimeout(() => O.Advanced.open(), hookDelay);
  if (params.get('folders') === '1') setTimeout(() => O.Folders.open(), hookDelay);
  if (params.get('sesmenu') === '1') setTimeout(() => {
    $('sbPicker').click();
    if (params.get('item') === '1') setTimeout(() => { const m = document.querySelector('#sbList .sb-more'); if (m) m.click(); }, 200);
  }, hookDelay);
  if (params.get('newmenu') === '1') setTimeout(() => {
    $('sbNew').click();
    if (params.get('codex') === '1') { $('sbEng-codex').checked = true; $('sbEng-codex').dispatchEvent(new Event('change')); }
  }, hookDelay);
  const tSel = params.get('select');
  if (tSel) setTimeout(() => { const s = (lastState && lastState.sessions || []).find((x) => x.engine === tSel); if (s) O.Sessions.select(s.sessionId); }, hookDelay - 800);
  // test hook for screenshots: ?console=<role> opens the console, ?attach=<n> attaches n synthetic
  // canvas images (no external assets), ?say=<text> sends a message once the uploads are ready
  const cRole = params.get('console');
  if (cRole) {
    setTimeout(async () => {
      O.Console.open(cRole, null, params.get('engine') || null);
      const nAtt = Math.min(4, Number(params.get('attach') || 0));
      if (nAtt > 0) O.Console.attachFiles(await Promise.all(Array.from({ length: nAtt }, () => O.Media.synth('attached'))));
      // round 11: ?files=pdf,xlsx,… attaches small synthetic non-image files (no personal data)
      const fx = (params.get('files') || '').split(',').filter(Boolean).slice(0, 4);
      if (fx.length) O.Console.attachFiles(fx.map((ext, i) => new File([`synthetic ${ext} #${i + 1}\n`.repeat(200 * (i + 1))], `${['brief', 'scores-summary', 'notes', 'export'][i]}.${ext}`, { type: ext === 'pdf' ? 'application/pdf' : ext === 'csv' ? 'text/csv' : '' })));
      const say = params.get('say');
      if (say != null) {
        for (let i = 0; i < 50 && $('csSend').getAttribute('aria-disabled') === 'true'; i++) await new Promise((r) => setTimeout(r, 100));
        $('csInput').value = say;
        $('csSend').click();
      }
    }, Number(params.get('consoleDelay') || 1200));
  }
})();

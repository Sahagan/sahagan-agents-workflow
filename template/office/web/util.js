/* Agent Office — shared helpers (no dependencies, no innerHTML). */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});

  O.ROLE_ORDER = ['angpao', 'phayu', 'taifoon', 'timsum', 'bonus'];
  O.ROLES = {
    angpao: { room: 'head', builtin: true },
    phayu: { room: 'dev', builtin: true },
    taifoon: { room: 'qa', builtin: true },
    timsum: { room: 'design', builtin: true },
    bonus: { room: 'library', builtin: true },
    user: { room: 'entrance' },
  };
  // label maps are filled from i18n.js and refilled in place on every language switch,
  // so callers can keep reading O.STATUS[x] etc.
  O.STATUS = {};
  O.LEVEL_LABEL = {};
  O.SOURCE_LABEL = {};
  O.REQ_STATUS = {};
  O.KIND_LABEL = {};
  O.ENGINE_LABEL = { claude: 'Claude', codex: 'Codex' };
  const KEYS = {
    STATUS: ['working', 'thinking', 'waiting', 'idle', 'done', 'error', 'limited'],
    LEVEL_LABEL: ['ok', 'warn', 'hit'],
    SOURCE_LABEL: ['statusline', 'stream', 'transcript', 'manual', 'unknown'],
    REQ_STATUS: ['queued', 'running', 'done', 'failed', 'cancelled'],
    KIND_LABEL: ['session_start', 'prompt', 'tool_start', 'tool_end', 'status', 'subagent_spawn', 'subagent_done', 'stop', 'limit', 'handoff', 'error', 'request', 'reply', 'media',
      'persona', 'persona_proposed', 'persona_created', 'persona_removed', 'persona_drawn', 'proposal', 'proposal_created', 'proposal_applied', 'proposal_denied'],
  };
  const PREFIX = { STATUS: 'status.', LEVEL_LABEL: 'level.', SOURCE_LABEL: 'source.', REQ_STATUS: 'req.', KIND_LABEL: 'kind.' };
  const has = (k) => O.t(k) !== k;
  /** names/jobs per language: dictionary first; a server roster role we don't know uses its own name/en */
  function localizeRole(id) {
    const r = O.ROLES[id];
    if (!r) return;
    const en = O.getLang() === 'en';
    r.name = has('role.' + id + '.name') ? O.t('role.' + id + '.name') : (en ? r.nameEn || r.nameTh : r.nameTh || r.nameEn) || id;
    r.job = has('role.' + id + '.job') ? O.t('role.' + id + '.job') : r.rosterJob || '';
  }
  O.refreshLabels = function () {
    for (const map of Object.keys(KEYS)) for (const k of KEYS[map]) O[map][k] = O.t(PREFIX[map] + k);
    for (const id of Object.keys(O.ROLES)) localizeRole(id);
    rtf = makeRtf();
  };
  /** server roster (state.roles) adds roles / names / permissions; names stay per-language */
  O.applyRoster = function (roles) {
    if (!Array.isArray(roles)) return;
    for (const r of roles) {
      if (!r || !r.id) continue;
      const cur = O.ROLES[r.id] || { room: 'living' };
      const en = r.name_en || r.en;
      O.ROLES[r.id] = Object.assign({}, cur, {
        nameTh: r.name || cur.nameTh, nameEn: en || cur.nameEn, rosterJob: r.job || cur.rosterJob, en, access: r.access, permissions: r.permissions,
        rosterRoom: r.room || cur.rosterRoom || null, sprite: r.sprite || cur.sprite || null, accessory: r.accessory || cur.accessory || 'none',
        builtin: r.builtin != null ? !!r.builtin : cur.builtin, kind: r.kind || cur.kind || null,
      });
      localizeRole(r.id);
      if (O.Sheets && O.Sheets.ensureRole) O.Sheets.ensureRole(r.id, O.ROLES[r.id]);
      if (!O.ROLE_ORDER.includes(r.id)) O.ROLE_ORDER.push(r.id);
    }
  };

  /* ---------- fonts: system stack, or the workspace's own font (ui.font) once loaded ---------- */
  O.SYSTEM_FONT = 'system-ui, -apple-system, "Segoe UI", "Sukhumvit Set", Thonburi, "Noto Sans Thai", "Noto Sans Thai UI", "Leelawadee UI", Tahoma, sans-serif';
  let customFamily = null;
  O.uiFont = () => (customFamily ? `"${customFamily}", ${O.SYSTEM_FONT}` : O.SYSTEM_FONT);
  O.setCustomFontFamily = (f) => {
    customFamily = f || null;
  };

  O.roleName = (role) => (O.ROLES[role] ? O.ROLES[role].name : role === 'unassigned' ? O.t('role.unassigned') : role || '—');
  O.engineLabel = (e) => O.ENGINE_LABEL[e] || e || '—';
  /** message of an Error, or the localized "unknown cause" */
  O.errMsg = (err) => (err && err.message ? err.message : O.t('common.unknownCause'));

  /** Small DOM builder. Text is always set via textContent / text nodes. */
  O.el = function el(tag, attrs) {
    const n = document.createElement(tag);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = String(v);
        else if (k === 'dataset') Object.assign(n.dataset, v);
        else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
        else n.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (let i = 2; i < arguments.length; i++) append(n, arguments[i]);
    return n;
  };
  function append(n, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) return c.forEach((x) => append(n, x));
    n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }

  /** 1536 → "1.5 KB", 10485760 → "10 MB" (locale-neutral digits) */
  O.fmtBytes = function (n) {
    const b = Number(n);
    if (!Number.isFinite(b) || b < 0) return '—';
    if (b < 1024) return b + ' B';
    const kb = b / 1024;
    if (kb < 1024) return (kb < 10 ? kb.toFixed(1) : Math.round(kb)) + ' KB';
    const mb = kb / 1024;
    return (mb < 10 && mb % 1 ? mb.toFixed(1) : Math.round(mb)) + ' MB';
  };

  O.clear = (n) => {
    while (n.firstChild) n.removeChild(n.firstChild);
    return n;
  };

  O.truncate = function (s, n) {
    const arr = Array.from(String(s == null ? '' : s));
    return arr.length > n ? arr.slice(0, n - 1).join('') + '…' : arr.join('');
  };

  /* Server-made status lines (lib/reducer, bin/spawn, lib/codex-watch) are written in the workspace language.
   * Known ones are re-said in the UI language (r9 QA: Thai lines on the EN page); a feed item with
   * { code, args } wins over pattern matching. Anything else (agent's own words) is shown as it is. */
  const SRV = [
    [/^เสร็จแล้ว \(exit (\d+)\)$|^done \(exit (\d+)\)$/i, (m) => O.t('srv.doneExit', { code: m[1] || m[2] })],
    [/^จบด้วย exit (-?\d+)(?: \(([A-Z0-9]+)\))?$/, (m) => O.t('srv.exitCode', { code: m[1] + (m[2] ? ' (' + m[2] + ')' : '') })],
    [/^(codex|claude) เริ่ม turn$|^(codex|claude) turn start(?:ed)?$/i, (m) => O.t('srv.turnStart', { engine: O.engineLabel ? O.engineLabel(m[1] || m[2]) : m[1] || m[2] })],
    [/^(codex|claude) turn complete$/i, (m) => O.t('srv.turnDone', { engine: O.engineLabel ? O.engineLabel(m[1]) : m[1] })],
    [/^เริ่มงาน$/, () => O.t('srv.started')],
    [/^เสร็จแล้ว$/, () => O.t('srv.done')],
  ];
  /** s: the server text · f: { code, exitCode } from feed[] (code/exitCode) or an agent (activityCode) */
  O.srvText = function (s, f) {
    const str = String(s == null ? '' : s);
    const code = f && (f.code || f.activityCode);
    if (code === 'exit') {
      const n = f.exitCode != null ? f.exitCode : (/exit (-?\d+)/.exec(str) || [])[1];
      if (n != null) return Number(n) === 0 ? O.t('srv.doneExit', { code: n }) : O.t('srv.exitCode', { code: n });
    } else if (code && O.has && O.has('srv.code.' + code)) return O.t('srv.code.' + code);
    for (const [re, fn] of SRV) {
      const m = re.exec(str);
      if (m) return fn(m);
    }
    return str;
  };
  /** round 10: the task type a teammate is working on → "งาน research" / "Research task" ('' when none) */
  O.TASK_TYPES = ['research', 'dev', 'design', 'qa'];
  O.TASK_ICON = { research: 'search', dev: 'tool', design: 'image', qa: 'eye' };
  O.taskTypeLabel = (type) => (O.TASK_TYPES.includes(type) ? O.t('task.type.' + type) : '');
  /** feed lines → consecutive repeats folded into one line with a count ("codex: exec ×6") */
  O.foldFeed = function (items) {
    const out = [];
    for (const f of items) {
      const prev = out[out.length - 1];
      if (prev && prev.kind === f.kind && prev.tool === f.tool && prev.text === f.text && prev.ok === f.ok) {
        prev.count = (prev.count || 1) + 1;
        continue;
      }
      out.push(Object.assign({}, f));
    }
    return out;
  };

  O.fmtTime = function (iso, withSec) {
    const d = new Date(iso);
    if (isNaN(d)) return '—';
    const o = { hour: '2-digit', minute: '2-digit' };
    if (withSec) o.second = '2-digit';
    return d.toLocaleTimeString(O.locale(), o);
  };
  /** full date + time in the UI language (th-TH → Buddhist era, en-GB → day month year) */
  O.fmtDateTime = function (iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '—';
    return d.toLocaleString(O.locale(), { dateStyle: 'medium', timeStyle: 'short' });
  };

  function makeRtf() {
    return typeof Intl !== 'undefined' && Intl.RelativeTimeFormat
      ? new Intl.RelativeTimeFormat(O.getLang(), { numeric: 'auto' })
      : null;
  }
  let rtf = null;
  O.fmtAgo = function (iso, nowMs) {
    const t = new Date(iso).getTime();
    if (!t) return '';
    const s = Math.round((t - (nowMs || Date.now())) / 1000);
    const a = Math.abs(s);
    if (!rtf) return '';
    if (a < 45) return O.t('time.justNow');
    if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
    if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
    return rtf.format(Math.round(s / 86400), 'day');
  };

  /* ---------- pixel icons (SVG built from 8x8 grids) ---------- */
  const ICONS = {
    start: ['.#......', '.##.....', '.###....', '.####...', '.###....', '.##.....', '.#......', '........'],
    chat: ['########', '#......#', '#.####.#', '#......#', '########', '.##.....', '.#......', '........'],
    tool: ['......#.', '.....###', '....###.', '...###..', '..###...', '.###....', '.##.....', '#.......'],
    check: ['........', '.......#', '......##', '#....##.', '##..##..', '.####...', '..##....', '........'],
    plus: ['...##...', '...##...', '...##...', '########', '########', '...##...', '...##...', '...##...'],
    stop: ['........', '.######.', '.######.', '.######.', '.######.', '.######.', '.######.', '........'],
    dot: ['........', '..####..', '.######.', '.######.', '.######.', '.######.', '..####..', '........'],
    battery: ['........', '#######.', '#.....##', '#.##..##', '#.##..##', '#.....##', '#######.', '........'],
    swap: ['.....#..', '######..', '.....#..', '........', '..#.....', '..######', '..#.....', '........'],
    error: ['#......#', '##....##', '.##..##.', '..####..', '..####..', '.##..##.', '##....##', '#......#'],
    mail: ['........', '########', '##....##', '#.#..#.#', '#..##..#', '#......#', '########', '........'],
    reply: ['..#.....', '.##.....', '########', '.##....#', '..#....#', '.......#', '..######', '........'],
    sun: ['...#....', '.#...#..', '...##...', '#.####.#', '..####..', '...##...', '.#...#..', '....#...'],
    moon: ['..###...', '.##.....', '##......', '##......', '##......', '.##...#.', '..####..', '........'],
    cat: ['#......#', '##....##', '########', '#.##.#.#', '########', '###..###', '.######.', '........'],
    send: ['#.......', '###.....', '#####...', '#######.', '#####...', '###.....', '#.......', '........'],
    close: ['........', '.#....#.', '..#..#..', '...##...', '...##...', '..#..#..', '.#....#.', '........'],
    speaker: ['....#...', '...##...', '####.#..', '####..#.', '####..#.', '####.#..', '...##...', '....#...'],
    mute: ['....#...', '...##...', '####....', '####.#.#', '####..#.', '####.#.#', '...##...', '....#...'],
    gear: ['...##...', '.#.##.#.', '..####..', '###..###', '###..###', '..####..', '.#.##.#.', '...##...'],
    search: ['.####...', '#....#..', '#....#..', '#....#..', '#....#..', '.####...', '.....##.', '......##'],
    book: ['........', '.##..##.', '#..##..#', '#..##..#', '#..##..#', '#..##..#', '.##..##.', '........'],
    folder: ['........', '###.....', '#..####.', '#......#', '#......#', '#......#', '########', '........'],
    shield: ['.######.', '#......#', '#..##..#', '#.####.#', '#..##..#', '.#....#.', '..#..#..', '...##...'],
    bolt: ['....##..', '...##...', '..##....', '.######.', '....##..', '...##...', '..##....', '.#......'],
    image: ['########', '#......#', '#.##...#', '#.##...#', '#....#.#', '#..####.', '#.######', '########'],
    eye: ['........', '..####..', '.#....#.', '#..##..#', '#..##..#', '.#....#.', '..####..', '........'],
    clock: ['..####..', '.#....#.', '#...#..#', '#...#..#', '#...###.', '#......#', '.#....#.', '..####..'],
    door: ['.######.', '.#....#.', '.#....#.', '.#....#.', '.#..#.#.', '.#....#.', '.#....#.', '########'],
    clip: ['...###..', '..#...#.', '..#.#.#.', '..#.#.#.', '..#.#.#.', '..#.#.#.', '..#...#.', '...###..'],
    minus: ['........', '........', '........', '.######.', '.######.', '........', '........', '........'],
    fit: ['###..###', '#......#', '#......#', '........', '........', '#......#', '#......#', '###..###'],
    copy: ['#####...', '#...#...', '#.#####.', '#.#...#.', '###...#.', '..#...#.', '..#####.', '........'],
    down: ['...##...', '...##...', '...##...', '...##...', '##.##.##', '.######.', '..####..', '...##...'],
    download: ['...##...', '...##...', '...##...', '.######.', '..####..', '...##...', '........', '########'],
    pencil: ['......##', '.....###', '....###.', '...###..', '..###...', '.###....', '##......', '###.....'],
    brush: ['.......#', '......##', '.....##.', '....##..', '..###...', '.####...', '####....', '##......'],
    lock: ['..####..', '.#....#.', '.#....#.', '########', '###..###', '###..###', '########', '........'],
    warn: ['...##...', '...##...', '..#..#..', '..#..#..', '.#.##.#.', '.#....#.', '#..##..#', '########'],
    branch: ['.##..##.', '.##..##.', '..#..#..', '..#.#...', '..##....', '..#.....', '.##.....', '.##.....'],
    external: ['....####', '......##', '.....#.#', '....#...', '#..#....', '#.......', '#.......', '#####...'],
  };
  O.KIND_ICON = {
    session_start: 'start', prompt: 'chat', tool_start: 'tool', tool_end: 'check', status: 'dot',
    subagent_spawn: 'plus', subagent_done: 'check', stop: 'stop', limit: 'battery', handoff: 'swap',
    error: 'error', request: 'mail', reply: 'reply', media: 'image',
    persona: 'cat', persona_proposed: 'cat', persona_created: 'cat', persona_removed: 'cat', persona_drawn: 'brush',
    proposal: 'lock', proposal_created: 'lock', proposal_applied: 'check', proposal_denied: 'close',
  };
  const SVGNS = 'http://www.w3.org/2000/svg';
  O.icon = function (name, size) {
    const grid = ICONS[name] || ICONS.dot;
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('viewBox', '0 0 8 8');
    svg.setAttribute('width', String(size || 16));
    svg.setAttribute('height', String(size || 16));
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.classList.add('px-icon');
    let d = '';
    grid.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) if (row[x] === '#') d += `M${x} ${y}h1v1h-1z`;
    });
    const p = document.createElementNS(SVGNS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', 'currentColor');
    svg.appendChild(p);
    return svg;
  };

  /* ---------- minimal, safe Markdown → DOM ---------- */
  function inline(parent, text) {
    // tokens: `code`, **bold**
    const re = /(`[^`]+`|\*\*[^*]+\*\*)/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) parent.append(document.createTextNode(text.slice(last, m.index)));
      const tok = m[0];
      if (tok[0] === '`') parent.append(O.el('code', { text: tok.slice(1, -1) }));
      else parent.append(O.el('strong', { text: tok.slice(2, -2) }));
      last = m.index + tok.length;
    }
    if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
  }
  O.renderMarkdown = function (container, md, opts) {
    O.clear(container);
    const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
    const max = opts && opts.maxLines ? opts.maxLines : Infinity;
    let list = null;
    let para = null;
    let code = null;
    let count = 0;
    const flush = () => {
      list = null;
      para = null;
    };
    for (const raw of lines) {
      if (count++ >= max) {
        container.append(O.el('p', { class: 'md-more', text: '…' }));
        break;
      }
      if (code) {
        if (/^```/.test(raw)) {
          container.append(code);
          code = null;
        } else code.firstChild.append(document.createTextNode(raw + '\n'));
        continue;
      }
      if (/^```/.test(raw)) {
        flush();
        code = O.el('pre', null, O.el('code'));
        continue;
      }
      const line = raw.trimEnd();
      if (!line.trim()) {
        flush();
        continue;
      }
      let m;
      if ((m = /^(#{1,4})\s+(.*)$/.exec(line))) {
        flush();
        const lvl = Math.min(6, m[1].length + 2); // render inside panel: h3..h6
        const h = O.el('h' + lvl, { class: 'md-h' });
        inline(h, m[2]);
        container.append(h);
        continue;
      }
      if ((m = /^\s*(?:[-*]|(\d+)\.)\s+(.*)$/.exec(line))) {
        const ordered = !!m[1];
        const tag = ordered ? 'OL' : 'UL';
        if (!list || list.tagName !== tag) {
          para = null;
          list = O.el(tag.toLowerCase());
          container.append(list);
        }
        const li = O.el('li');
        const txt = m[2].replace(/^\[( |x)\]\s+/i, (s, c) => (c.toLowerCase() === 'x' ? '☑ ' : '☐ '));
        inline(li, txt);
        list.append(li);
        continue;
      }
      if ((m = /^>\s?(.*)$/.exec(line))) {
        flush();
        const q = O.el('blockquote');
        inline(q, m[1]);
        container.append(q);
        continue;
      }
      list = null;
      if (!para) {
        para = O.el('p');
        container.append(para);
      } else para.append(document.createTextNode(' '));
      inline(para, line.trim());
    }
    if (code) container.append(code);
    return container;
  };

  O.prefersReducedMotion = () =>
    !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  O.safeStorage = function (kind) {
    let s = null;
    try {
      s = window[kind];
      const k = '__office_probe__';
      s.setItem(k, '1');
      s.removeItem(k);
    } catch (e) {
      s = null;
    }
    const mem = new Map();
    return {
      get(k) {
        try {
          return s ? s.getItem(k) : mem.has(k) ? mem.get(k) : null;
        } catch (e) {
          return mem.has(k) ? mem.get(k) : null;
        }
      },
      set(k, v) {
        try {
          if (s) s.setItem(k, v);
          else mem.set(k, v);
        } catch (e) {
          mem.set(k, v);
        }
      },
      remove(k) {
        try {
          if (s) s.removeItem(k);
        } catch (e) { /* ignore */ }
        mem.delete(k);
      },
    };
  };
  /* ---------- r19: where a session runs (Office / VS Code / CLI / Codex) — one pixel badge everywhere ----------
   * The same bitmaps draw the canvas tags over the cats (office.js) and the DOM badges (drawer, session strip, monitor),
   * so a source always looks the same. Colours: --src-* tokens in style.css (white text ≥ 5.3:1 on each). */
  O.SRC_ICON = {
    vscode: ['..#...#.#..', '.#....#..#.', '#....#....#', '.#..#....#.', '..#.#...#..'], // </>  (an editor)
    cli: ['#......', '.#.....', '..#....', '.#.....', '#..###.'], // >_  (a terminal)
    office: ['#.....#', '##...##', '#######', '#.###.#', '#######'], // a cat head (the office itself)
    codex: ['...#...', '..###..', '.#####.', '..###..', '...#...'], // a spark
  };
  const SRC_KEYS = { office: 'src.office', vscode: 'src.vscode', cli: 'src.cli', codex: 'src.codex' };
  O.SRC_KEYS = SRC_KEYS;
  O.sourceLabel = (src) => (SRC_KEYS[src] ? O.t(SRC_KEYS[src]) : '');
  /** the pixel icon as crisp inline SVG (height `px` css px) */
  O.srcIcon = function (src, px) {
    const rows = O.SRC_ICON[src];
    if (!rows) return null;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    const w = rows[0].length;
    svg.setAttribute('viewBox', `0 0 ${w} ${rows.length}`);
    svg.setAttribute('width', String(Math.round(((px || 10) * w) / rows.length)));
    svg.setAttribute('height', String(px || 10));
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    let d = '';
    rows.forEach((r, y) => {
      for (let x = 0; x < r.length; x++) if (r[x] === '#') d += `M${x} ${y}h1v1h-1z`;
    });
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'currentColor');
    svg.append(path);
    return svg;
  };
  /** <span class="src-badge" data-src>icon + label</span> — the label is real text (screen readers read "VS Code") */
  O.sourceBadge = function (src, opts) {
    if (!SRC_KEYS[src]) return null;
    const b = O.el('span', { class: 'src-badge' + (opts && opts.compact ? ' src-badge-sm' : ''), dataset: { src }, title: O.t('src.aria', { src: O.t(SRC_KEYS[src]) }) });
    b.append(O.srcIcon(src, opts && opts.compact ? 8 : 9), O.el('span', { class: 'src-badge-text', text: O.t(SRC_KEYS[src]) }));
    return b;
  };

  O.refreshLabels();
  O.onLang(O.refreshLabels);
})();

/* Agent Office — round 12: changes the owner approves one at a time.
 *   • Persona proposal card: อั่งเปา drafted a new teammate (`aw persona add --dry-run`) → preview of the persona file
 *     (markdown rendered as text nodes only), the sprite it will get, the exact files it will write
 *     → [Create] [Edit] [Cancel]. After "Create" the new cat walks in and waves; [Let Codex redraw] → aw office --draw.
 *   • Protected-path card: an agent was refused a protected path (office/, .claude/, scripts/ …) and proposed the file
 *     instead → the exact diff vs the current file → [Approve this file once] [Don't approve]. A change that touches
 *     settings / hooks gets a red warning and needs an explicit "I read the diff" tick before it can be approved.
 * Everything here talks only to the local office server (POST /api/proposals/:id). */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});
  const el = O.el;

  let source = null;
  const decided = new Map(); // proposalId → { decision, persona?, error? }
  const painters = new Map(); // proposalId → repaint()
  const POOL = ['pool-orange', 'pool-cow', 'pool-tuxedo', 'pool-khaomanee', 'pool-siamese', 'pool-mainecoon'];
  const ROOMS = ['research', 'dev', 'qa', 'design', 'hotdesk'];
  const PERMS = ['research', 'dev', 'qa', 'ux'];
  const ACCESSORIES = ['none', 'glasses', 'bow', 'beret', 'headphones', 'scarf'];
  const ROOM_KEY = { research: 'room.library', dev: 'room.dev', qa: 'room.qa', design: 'room.design', hotdesk: 'room.annex', head: 'room.head' };

  /* ---------------- shapes ---------------- */
  const str = (v, max) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max || 400);
  const hexOk = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
  function normSprite(s, p) {
    const fur = hexOk(p && p.fur) ? p.fur : null;
    let sp = s;
    if (typeof sp === 'string') sp = { kind: POOL.includes(sp) ? 'pool' : sp === 'custom' ? 'custom' : 'pool', id: sp };
    sp = sp && typeof sp === 'object' ? Object.assign({}, sp) : { kind: 'pool', id: POOL[0] };
    if (fur) sp.palette = Object.assign({}, sp.palette || {}, { fur });
    return sp;
  }
  /** server status → card state */
  const STATE = { pending: 'pending', applied: 'approved', approved: 'approved', approve: 'approved', denied: 'denied', deny: 'denied', rejected: 'denied',
    stale: 'stale', superseded: 'superseded', invalid: 'invalid', expired: 'expired', failed: 'failed' };
  const stateOf = (x) => STATE[x.status || x.decision] || (x.status || x.decision ? 'pending' : null);
  const filesOf = (x) => (Array.isArray(x.files) ? x.files : Array.isArray(x.writes) ? x.writes : [])
    .map((f) => (typeof f === 'string' ? { path: f } : Object.assign({}, f, { path: f.rel || f.path })))
    .filter((f) => f && f.path);
  /** persona proposal — server (round 12): { id, type: 'persona', action: 'add'|'remove', status, by: {role, chatId, sessionId},
   *  target, persona: {id, name, nameEn, role, room, permissions, sprite, accessory, fur, description, spriteUrl?},
   *  files: [{rel, op: create|delete, added, removed, after?, before?}], risk, error } (full = GET /api/proposals/:id) */
  function normPersona(x) {
    const p = x.persona || x.draft || x.spec || {};
    const by = x.by || {};
    const files = filesOf(x);
    const pf = files.find((f) => /^persona\//.test(f.path)) || {};
    const md = x.preview || x.markdown || pf.after || pf.content || (x.action === 'remove' ? pf.before : '') || '';
    return {
      id: x.id || x.proposalId, kind: 'persona', action: x.action === 'remove' ? 'remove' : 'add', chatId: x.chatId || by.chatId || by.sessionId || null,
      role: x.role || by.role || x.from || 'angpao',
      persona: {
        id: str(p.id || x.target || x.personaId, 40), name: str(p.name, 60), nameEn: str(p.nameEn || p.name_en || p.en, 60), job: str(p.role || p.job || p.title, 80),
        room: ROOMS.includes(p.room) ? p.room : 'hotdesk', permissions: PERMS.includes(p.permissions) ? p.permissions : 'research',
        accessory: ACCESSORIES.includes(p.accessory) ? p.accessory : 'none', sprite: normSprite(p.sprite, p),
      },
      preview: str(md, 20000), files, warnings: Array.isArray(x.warnings) ? x.warnings.map((w) => str(w, 200)) : [],
      error: x.error && typeof x.error === 'object' ? x.error : null,
      decision: stateOf(x) === 'pending' ? null : stateOf(x), full: !!(pf.after || pf.before || x.preview),
    };
  }
  /** file proposal — server: { id, type: 'file', action: create|modify, status, by: {role, chatId, tool}, target (display path),
   *  risk: { level: normal|high, reasons: [code] }, files: [{rel, op, added, removed, diff?, before?, after?}], error } */
  function normFile(x) {
    const f0 = filesOf(x)[0] || {};
    const by = x.by || {};
    const path = str(f0.path || x.path || x.relpath || x.target || x.file, 400);
    const risk = x.risk && typeof x.risk === 'object' ? x.risk : { level: x.danger ? 'high' : 'normal', reasons: [] };
    const d = {
      id: x.id || x.proposalId, kind: 'file', chatId: x.chatId || by.chatId || by.sessionId || null, role: x.role || by.role || x.from || 'phayu',
      path, display: str(x.display || x.target || path, 400), tool: str(x.tool || by.tool, 40), reason: str(x.reason || x.why, 300),
      op: f0.op || (x.action === 'create' || x.action === 'modify' ? x.action : x.op) || (x.current === null ? 'create' : 'modify'),
      diff: typeof (f0.diff || x.diff) === 'string' ? (f0.diff || x.diff).slice(0, 200000) : '',
      before: typeof f0.before === 'string' ? f0.before : typeof x.current === 'string' ? x.current : null,
      after: typeof f0.after === 'string' ? f0.after : typeof x.proposed === 'string' ? x.proposed : null,
      added: f0.added, removed: f0.removed, bytes: x.bytes || (typeof f0.after === 'string' ? f0.after.length : 0),
      approvable: x.approvable !== false, blockedReason: str(x.blockedReason, 60),
      error: x.error && typeof x.error === 'object' ? x.error : null,
      decision: stateOf(x) === 'pending' ? null : stateOf(x),
    };
    d.full = !!(d.diff || d.after != null);
    d.lines = diffLines(d);
    // the server's risk is the authority; the path check only adds a reason an older server didn't name
    const reasons = new Set(Array.isArray(risk.reasons) ? risk.reasons.map((r) => str(r, 40)) : []);
    if (!reasons.size && /(^|\/)\.claude\/settings(\.local)?\.json$/.test(path)) reasons.add('settings');
    if (/hook/i.test(d.lines.filter((l) => l.t === '+').map((l) => l.s).join('\n')) && /settings|config/.test(path)) reasons.add('hooks');
    d.reasons = [...reasons];
    d.danger = risk.level === 'high' || d.reasons.some((r) => /hook|settings|statusline|permissions|mcp/.test(r));
    return d;
  }
  /** folder proposal (round 14) — "เพิ่ม <path> เข้า workspace": { id, type: 'folder', action: 'add', status, by: {role, chatId},
   *  target (display path), folder: { path, display, name, exists, isDir?, git: { repo, branch, detached? } | null, vscode, mode },
   *  workspaceFile?: { name, display } | string, approvable, blockedReason?, error } — the owner may change name / vscode / mode
   *  before approving: POST /api/proposals/:id { decision: 'approve', changes: { name, vscode, mode } } */
  function normFolder(x) {
    const f = x.folder || x.input || {};
    const by = x.by || {};
    const g = f.git && typeof f.git === 'object' ? f.git : x.git && typeof x.git === 'object' ? x.git : null;
    const path = str(f.path || x.path || x.target, 400);
    const display = str(f.display || x.display || x.target || path, 400);
    const wf = x.workspaceFile || f.workspaceFile;
    // พายุ r14: an invalid card (folder gone / forbidden / already listed) is status "invalid" + error.code → Cancel only
    const invalid = stateOf(x) === 'invalid';
    const errCode = x.error && typeof x.error === 'object' ? str(x.error.code, 60) : '';
    return {
      id: x.id || x.proposalId, kind: 'folder', chatId: x.chatId || by.chatId || by.sessionId || null, role: x.role || by.role || x.from || 'angpao',
      path, display, name: str(f.name || f.suggestedName || x.name || display.split(/[\\/]/).filter(Boolean).pop() || '', 60),
      exists: f.exists !== false && f.ok !== false, isDir: f.isDir !== false,
      git: g ? { repo: g.repo !== false, branch: str(g.branch, 120), detached: !!g.detached, error: !!g.error } : null,
      vscode: f.vscode !== false && x.vscode !== false, mode: (f.mode || x.mode) === 'write' ? 'write' : 'read',
      workspaceFile: str(wf && typeof wf === 'object' ? wf.name || wf.display : wf, 200),
      wsMissing: wf === null, // no sibling .code-workspace → team access only
      approvable: !invalid && x.approvable !== false && f.exists !== false,
      blockedReason: str(x.blockedReason || (invalid && errCode) || (f.exists === false ? 'not_found' : f.error) || errCode, 60),
      blockedTh: x.error && typeof x.error === 'object' ? str(x.error.th, 300) : '',
      error: x.error && typeof x.error === 'object' ? x.error : null,
      decision: stateOf(x) === 'pending' || invalid ? null : stateOf(x), full: true,
    };
  }
  /** handoff proposal — an agent in a Standard session ran `aw handoff continue --to <engine>`; nothing was started:
   *  { id, type: 'handoff', action: 'continue', status, by: {sessionId, chatId, agentId, role, engine}, target: '<role>@<engine>',
   *  handoff: { to: claude|codex, role }, risk, files: [] } → approve opens the continuation chat ({ continued: { chatId, … } }) */
  function normHandoff(x) {
    const by = x.by || {};
    const h = x.handoff && typeof x.handoff === 'object' ? x.handoff : {};
    const tgt = str(x.target, 120).split('@');
    const to = h.to || tgt[1];
    const invalid = stateOf(x) === 'invalid';
    return {
      id: x.id || x.proposalId, kind: 'handoff', chatId: x.chatId || by.chatId || by.sessionId || null, role: x.role || by.role || x.from || 'angpao',
      to: to === 'codex' ? 'codex' : 'claude', toRole: str(h.role || tgt[0] || x.role || by.role || 'angpao', 40),
      approvable: !invalid && x.approvable !== false,
      error: x.error && typeof x.error === 'object' ? x.error : null,
      decision: stateOf(x) === 'pending' || invalid ? null : stateOf(x), full: true,
    };
  }
  function norm(raw, kindHint) {
    const x = raw || {};
    const k = x.type || x.kind || kindHint || '';
    if (/handoff/.test(k) || (x.handoff && typeof x.handoff === 'object')) return normHandoff(x);
    if (/persona/.test(k) || x.persona || x.draft) return normPersona(x);
    if (/folder|workspace/.test(k) || x.folder) return normFolder(x);
    return normFile(x);
  }

  /* ---------------- diff ---------------- */
  /** unified diff text → [{t: '+'|'-'|' '|'@', s, a, b}] (a/b = old/new line numbers) */
  function parseUnified(text) {
    const out = [];
    let a = 0;
    let b = 0;
    for (const raw of String(text).replace(/\r\n?/g, '\n').split('\n')) {
      if (/^(---|\+\+\+) /.test(raw) || /^diff --git|^index [0-9a-f]/.test(raw)) continue;
      const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
      if (h) {
        a = Number(h[1]);
        b = Number(h[2]);
        out.push({ t: '@', s: raw });
        continue;
      }
      if (raw === '\\ No newline at end of file') continue;
      const c = raw[0];
      if (c === '+') out.push({ t: '+', s: raw.slice(1), b: b++ });
      else if (c === '-') out.push({ t: '-', s: raw.slice(1), a: a++ });
      else if (c === ' ' || raw === '') out.push({ t: ' ', s: raw.slice(1), a: a++, b: b++ });
    }
    while (out.length && out[out.length - 1].t === ' ' && out[out.length - 1].s === '') out.pop();
    return out;
  }
  /** small LCS line diff (both sides known, no unified text from the server) */
  function lineDiff(before, after) {
    const A = String(before || '').replace(/\r\n?/g, '\n').split('\n');
    const B = String(after || '').replace(/\r\n?/g, '\n').split('\n');
    if (A[A.length - 1] === '') A.pop();
    if (B[B.length - 1] === '') B.pop();
    if (A.length * B.length > 250000) {
      return [...A.map((s, i) => ({ t: '-', s, a: i + 1 })), ...B.map((s, i) => ({ t: '+', s, b: i + 1 }))];
    }
    const n = A.length;
    const m = B.length;
    const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const out = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) out.push({ t: ' ', s: A[i], a: ++i, b: ++j });
      else if (L[i + 1][j] >= L[i][j + 1]) out.push({ t: '-', s: A[i], a: ++i });
      else out.push({ t: '+', s: B[j], b: ++j });
    }
    while (i < n) out.push({ t: '-', s: A[i], a: ++i });
    while (j < m) out.push({ t: '+', s: B[j], b: ++j });
    // keep 3 lines of context around changes (like a unified diff)
    const keep = new Set();
    out.forEach((l, k) => {
      if (l.t !== ' ') for (let q = Math.max(0, k - 3); q <= Math.min(out.length - 1, k + 3); q++) keep.add(q);
    });
    const res = [];
    let gap = false;
    out.forEach((l, k) => {
      if (keep.has(k)) {
        if (gap) res.push({ t: '@', s: '⋯' });
        gap = false;
        res.push(l);
      } else gap = true;
    });
    return res;
  }
  function diffLines(d) {
    if (d.diff) return parseUnified(d.diff);
    if (d.after != null) return lineDiff(d.before || '', d.after);
    return [];
  }
  const MAX_DIFF_LINES = 400;
  function diffView(d) {
    const lines = d.lines || [];
    const plus = lines.filter((l) => l.t === '+').length;
    const minus = lines.filter((l) => l.t === '-').length;
    const box = el('div', {
      class: 'pp-diff', tabindex: '0', role: 'region',
      'aria-label': O.t('pp.diffAria', { path: d.display, plus, minus }),
    });
    const maxLn = lines.reduce((m, l) => Math.max(m, l.a || 0, l.b || 0), 0);
    box.style.setProperty('--ln', String(maxLn).length + 1 + 'ch');
    if (!lines.length) {
      box.append(el('p', { class: 'pp-diff-empty', text: O.t('pp.diffNone') }));
      return { box, plus, minus };
    }
    for (const l of lines.slice(0, MAX_DIFF_LINES)) {
      if (l.t === '@') {
        box.append(el('div', { class: 'pp-dl', dataset: { t: 'hunk' } }, el('span', { class: 'pp-ln', 'aria-hidden': 'true' }), el('span', { class: 'pp-ln', 'aria-hidden': 'true' }),
          el('span', { class: 'pp-sign', 'aria-hidden': 'true' }), el('code', { class: 'pp-code', text: l.s })));
        continue;
      }
      const t = l.t === '+' ? 'add' : l.t === '-' ? 'del' : 'ctx';
      box.append(el('div', { class: 'pp-dl', dataset: { t } },
        el('span', { class: 'pp-ln', 'aria-hidden': 'true', text: l.a != null && l.t !== '+' ? String(l.a) : '' }),
        el('span', { class: 'pp-ln', 'aria-hidden': 'true', text: l.b != null && l.t !== '-' ? String(l.b) : '' }),
        el('span', { class: 'pp-sign', text: l.t === '+' ? '+' : l.t === '-' ? '−' : ' ' }),
        el('code', { class: 'pp-code', text: l.s || ' ' })));
    }
    if (lines.length > MAX_DIFF_LINES) box.append(el('p', { class: 'pp-diff-empty', text: O.t('pp.diffMore', { n: lines.length - MAX_DIFF_LINES }) }));
    return { box, plus, minus };
  }

  /* ---------------- sprite thumbnail ---------------- */
  let thumbSeq = 0;
  /** draws `spec` (sprite + accessory) into canvas; the sheet is built on demand under a private role key */
  function drawThumb(canvas, spec, anim) {
    const key = canvas.dataset.thumbKey || (canvas.dataset.thumbKey = '__pp' + ++thumbSeq);
    const SH = O.Sheets;
    if (!SH || !O.Sprites) return;
    let tries = 0;
    const paint = () => {
      if (!canvas.isConnected && tries > 0) return;
      if (SH.ensureRole) SH.ensureRole(key, { sprite: spec.sprite, accessory: spec.accessory === 'none' ? null : spec.accessory, builtin: false });
      if (SH.has && SH.has(key)) {
        O.Sprites.drawAvatar(canvas, key, { anim: anim || 'idle' });
        canvas.dataset.ready = 'true';
        return;
      }
      if (tries++ < 40) setTimeout(paint, 150);
    };
    paint();
  }
  const thumb = (spec, size, anim, label) => {
    const c = el('canvas', { class: 'pp-thumb', width: size, height: size, role: label ? 'img' : null, 'aria-label': label || null, 'aria-hidden': label ? null : 'true' });
    drawThumb(c, spec, anim);
    return c;
  };

  /* ---------------- markdown preview (frontmatter split, body rendered as text nodes) ---------------- */
  function splitFrontmatter(md) {
    const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(String(md || '').replace(/\r\n?/g, '\n'));
    return m ? { fm: m[1], body: m[2] } : { fm: '', body: String(md || '') };
  }

  /* ---------------- API ---------------- */
  async function post(id, body) {
    if (!source || !source.post) throw Object.assign(new Error(O.t('err.noTokenShort')), { code: 'NO_TOKEN' });
    return source.post('/api/proposals/' + encodeURIComponent(id), body);
  }
  /** the chat stream carries a summary only; the card loads the full proposal (diff / file content) once */
  async function refresh(d, paint) {
    if (!d.id || !source || !source.getJSON) return;
    try {
      const r = await source.getJSON('/api/proposals/' + encodeURIComponent(d.id));
      const x = r && (r.proposal || r);
      if (!x || !x.id) return;
      const n = norm(x, d.kind);
      for (const k of Object.keys(n)) if (k !== 'onAskRevise') d[k] = n[k];
      if (n.decision && !decided.has(d.id)) decided.set(d.id, { decision: n.decision });
      d.loadError = false;
    } catch (e) {
      d.loadError = !(e && e.status === 404);
      if (e && e.status === 404 && !decided.has(d.id)) decided.set(d.id, { decision: 'expired' });
    }
    d.full = true;
    paint();
  }
  function errText(e) {
    const th = e && e.body && e.body.th;
    if (th && O.getLang && O.getLang() === 'th') return th;
    const code = e && (e.code || (e.body && e.body.code));
    const k = code ? 'pp.err.' + code : '';
    return k && O.t(k) !== k ? O.t(k) : O.errMsg(e);
  }

  const opOf = (f) => ((f.action || f.op) === 'delete' ? 'delete' : (f.action || f.op) === 'modify' ? 'modify' : 'create');

  /* ---------------- persona card ---------------- */
  function personaCard(d, o) {
    const by = O.roleName(d.role || 'angpao');
    const card = el('div', { class: 'pp-card', role: 'group', dataset: { kind: 'persona' } });
    let editing = false;
    const paint = () => {
      O.clear(card);
      const st = decided.get(d.id) || (d.decision ? { decision: d.decision } : { decision: 'pending' });
      const p = Object.assign({}, d.persona, st.persona || {});
      const nm = p.name || p.id || '—';
      const rm = d.action === 'remove';
      card.dataset.state = st.decision;
      card.dataset.action = d.action;
      card.setAttribute('aria-label', O.t('pp.p.aria', { by, name: nm }));
      // head: who proposes + status
      card.append(el('p', { class: 'pp-head' },
        el('span', { class: 'pp-ico', 'aria-hidden': 'true' }, O.icon('cat', 16)),
        el('span', { class: 'pp-title' }, el('strong', { text: O.t(rm ? 'pp.p.titleRemove' : 'pp.p.title', { by }) })),
        el('span', { class: 'pp-status', dataset: { state: st.decision }, text: O.t('pp.state.' + (st.decision === 'approved' ? (rm ? 'removed' : 'created') : st.decision)) })));
      // identity: sprite + name / role + chips
      const label = O.t('pp.p.spriteAlt', { name: nm });
      const who = el('div', { class: 'pp-who' },
        el('div', { class: 'pp-thumb-wrap', dataset: { room: p.room } }, thumb(p, 64, st.decision === 'approved' ? 'raise_paw' : 'idle', label)),
        el('div', { class: 'pp-who-main' },
          el('p', { class: 'pp-name' }, el('strong', { text: nm }), p.nameEn && p.nameEn !== nm ? el('span', { class: 'pp-name-en', text: p.nameEn }) : null),
          el('p', { class: 'pp-job', text: p.job || '—' }),
          el('ul', { class: 'pp-chips', 'aria-label': O.t('pp.p.chips') },
            el('li', { class: 'pp-chip' }, O.icon('door', 12), el('span', { text: O.t(ROOM_KEY[p.room] || 'room.annex') })),
            el('li', { class: 'pp-chip', dataset: { perm: p.permissions } }, O.icon('shield', 12), el('span', { text: O.t('pp.perm.' + p.permissions) })),
            el('li', { class: 'pp-chip mono' }, el('span', { text: '@' + (p.id || '?') })))));
      card.append(who);
      if (editing && (st.decision === 'pending' || st.decision === 'invalid')) {
        card.append(editForm(d, p, () => {
          editing = false;
          paint();
        }));
        return;
      }
      if (st.decision === 'invalid' || (d.error && st.decision === 'pending')) {
        const m = d.error ? (O.getLang() === 'th' && d.error.th) || d.error.message || d.error.code : '';
        card.append(el('p', { class: 'pp-warn-line pp-invalid', role: 'alert' }, O.icon('error', 12), el('span', { text: O.t('pp.p.invalid', { msg: m || '—' }) })));
      }
      if (st.decision === 'pending' || st.decision === 'revising' || st.decision === 'invalid') {
        // exactly what will be written
        if (d.files.length) {
          card.append(el('div', { class: 'pp-files' },
            el('p', { class: 'pp-sub', text: O.t(rm ? 'pp.p.deletes' : 'pp.p.writes', { n: d.files.length }) }),
            el('ul', { class: 'pp-file-list' }, ...d.files.slice(0, 6).map((f) => el('li', null,
              el('span', { class: 'pp-op', dataset: { op: opOf(f) }, text: O.t('pp.op.' + opOf(f)) }),
              el('code', { text: f.path }))))));
        }
        if (d.preview) {
          const { fm, body } = splitFrontmatter(d.preview);
          const md = el('div', { class: 'md pp-md' });
          O.renderMarkdown(md, body, { maxLines: 160 });
          const det = el('details', { class: 'pp-preview' },
            el('summary', null, O.icon('eye', 12), el('span', { text: O.t('pp.p.preview', { file: (d.files.find((f) => /^persona\//.test(f.path)) || {}).path || 'persona/' + (p.id || 'new') + '.md' }) })),
            fm ? el('pre', { class: 'pp-fm', 'aria-label': O.t('pp.p.fm') }, el('code', { text: fm })) : null,
            md);
          if (o.openPreview) det.open = true;
          card.append(det);
        }
        for (const w of d.warnings.slice(0, 3)) card.append(el('p', { class: 'pp-warn-line' }, O.icon('error', 12), el('span', { text: w })));
      }
      if (st.decision === 'pending' || st.decision === 'invalid') {
        const err = el('p', { class: 'form-error pp-err', role: 'alert', hidden: true });
        const create = el('button', { type: 'button', class: 'btn btn-sm ' + (rm ? 'btn-danger' : 'btn-primary'), dataset: { act: 'create' } }, O.icon(rm ? 'close' : 'check', 12), el('span', { text: O.t(rm ? 'pp.p.remove' : 'pp.p.create') }));
        if (st.decision === 'invalid') create.disabled = true;
        const edit = el('button', { type: 'button', class: 'btn btn-sm', dataset: { act: 'edit' } }, O.icon('pencil', 12), el('span', { text: O.t('pp.p.edit') }));
        const cancel = el('button', { type: 'button', class: 'btn btn-sm btn-ghost', dataset: { act: 'cancel' } }, el('span', { text: O.t('pp.p.cancel') }));
        create.addEventListener('click', () => decide(d, 'approve', card, err, paint, o));
        cancel.addEventListener('click', () => decide(d, 'deny', card, err, paint, o));
        edit.addEventListener('click', () => {
          editing = true;
          paint();
          const f = card.querySelector('input,select');
          if (f) f.focus();
        });
        card.append(el('div', { class: 'pp-actions' }, create, rm ? null : edit, cancel), err,
          el('p', { class: 'pp-note' }, el('span', { class: 'pdpa-icon', 'aria-hidden': 'true' }, O.icon('shield', 12)), el('span', { text: O.t('pp.p.note') })));
        return;
      }
      if (st.decision === 'revising') {
        card.append(el('p', { class: 'pp-done', role: 'status' }, O.icon('pencil', 12), el('span', { text: O.t('pp.p.revising', { by }) })));
        return;
      }
      if (st.decision === 'approved' && rm) {
        card.append(el('p', { class: 'pp-done', role: 'status' }, O.icon('check', 12), el('span', { text: O.t('pp.p.removed', { name: nm }) })));
        return;
      }
      if (st.decision === 'approved') {
        card.append(el('p', { class: 'pp-done', role: 'status' }, O.icon('check', 12), el('span', { text: O.t('pp.p.created', { name: nm }) })));
        const err = el('p', { class: 'form-error pp-err', role: 'alert', hidden: !st.drawError, text: st.drawError || '' });
        st.drawError = '';
        const acts = el('div', { class: 'pp-actions' });
        if (st.drawing) acts.append(el('p', { class: 'pp-sub', role: 'status' }, O.icon('clock', 12), ' ', el('span', { text: O.t('pp.p.drawing') })));
        else {
          const redraw = el('button', { type: 'button', class: 'btn btn-sm', dataset: { act: 'redraw' } }, O.icon('brush', 12), el('span', { text: O.t('pp.p.redraw') }));
          redraw.addEventListener('click', () => redrawPersona(d, p, err, paint));
          acts.append(redraw);
        }
        if (o.onTalk && p.id) {
          const talk = el('button', { type: 'button', class: 'btn btn-sm btn-ghost', dataset: { act: 'talk' } }, O.icon('chat', 12), el('span', { text: O.t('pp.p.talk', { name: nm }) }));
          talk.addEventListener('click', () => o.onTalk(p.id));
          acts.append(talk);
        }
        card.append(acts, err);
        if (st.drawn) card.append(el('p', { class: 'pp-sub', text: O.t('pp.p.drawn') }));
        return;
      }
      // denied / expired / failed
      const k = st.decision === 'denied' ? 'pp.p.cancelled' : st.decision === 'expired' ? 'pp.expired' : st.decision === 'superseded' ? 'pp.superseded' : 'pp.failed';
      card.append(el('p', { class: 'pp-done', role: 'status' }, O.icon('close', 12), el('span', { text: O.t(k, { msg: st.error || '' }) })));
    };
    paint();
    if (d.id) painters.set(d.id, paint);
    return card;
  }

  function editForm(d, p, done) {
    const draft = Object.assign({}, p, { sprite: Object.assign({}, p.sprite) });
    const uid = 'ppf' + ++thumbSeq;
    const f = el('form', { class: 'pp-form', novalidate: true, 'aria-label': O.t('pp.f.aria') });
    const field = (key, input, help) => el('div', { class: 'pp-field' }, el('label', { for: input.id, text: O.t('pp.f.' + key) }), input, help || null);
    const text = (key, val, max) => el('input', { id: uid + key, type: 'text', class: 'input', value: val || '', maxlength: String(max), autocomplete: 'off', spellcheck: 'false' });
    const select = (key, opts, val, label) => {
      const s = el('select', { id: uid + key, class: 'input' }, ...opts.map((v) => el('option', { value: v, text: label(v) })));
      s.value = val;
      return s;
    };
    const name = text('name', draft.name, 40);
    const nameEn = text('nameEn', draft.nameEn, 40);
    const job = text('job', draft.job, 60);
    const room = select('room', ROOMS, draft.room, (v) => O.t(ROOM_KEY[v]));
    const perm = select('perm', PERMS, draft.permissions, (v) => O.t('pp.perm.' + v));
    const acc = select('acc', ACCESSORIES, draft.accessory, (v) => O.t('pp.acc.' + v));
    // sprite picker: the six pool cats as a radio group with live thumbnails
    const preview = thumb(draft, 64, 'idle', O.t('pp.p.spriteAlt', { name: draft.name || draft.id }));
    const repaintPreview = () => drawThumb(preview, draft, 'idle');
    const curPool = POOL.includes(draft.sprite.id) ? draft.sprite.id : null;
    const grid = el('div', { class: 'pp-pool', role: 'radiogroup', 'aria-label': O.t('pp.f.sprite') },
      ...POOL.map((id) => {
        const r = el('input', { type: 'radio', name: uid + 'pool', value: id, class: 'sr-only', id: uid + id });
        if (id === curPool) r.checked = true;
        r.addEventListener('change', () => {
          draft.sprite = { kind: 'pool', id };
          repaintPreview();
        });
        return el('label', { class: 'pp-pool-opt', for: uid + id, title: O.t('pp.pool.' + id) }, r, thumb({ sprite: { kind: 'pool', id }, accessory: 'none' }, 40, 'idle'), el('span', { class: 'sr-only', text: O.t('pp.pool.' + id) }));
      }));
    acc.addEventListener('change', () => {
      draft.accessory = acc.value;
      repaintPreview();
    });
    const err = el('p', { class: 'form-error pp-err', role: 'alert', hidden: true });
    const save = el('button', { type: 'submit', class: 'btn btn-sm btn-primary' }, O.icon('check', 12), el('span', { text: O.t('pp.f.save') }));
    const back = el('button', { type: 'button', class: 'btn btn-sm btn-ghost', text: O.t('pp.f.back') });
    back.addEventListener('click', done);
    f.append(
      el('div', { class: 'pp-form-grid' },
        field('name', name), field('nameEn', nameEn), field('job', job), field('room', room), field('perm', perm, el('p', { class: 'field-help', text: O.t('pp.f.permHelp') })), field('acc', acc)),
      el('fieldset', { class: 'pp-sprite-set' }, el('legend', { text: O.t('pp.f.sprite') }), el('div', { class: 'pp-sprite-row' }, el('div', { class: 'pp-thumb-wrap', dataset: { room: draft.room } }, preview), grid)),
      err, el('div', { class: 'pp-actions' }, save, back));
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      draft.name = name.value.trim();
      draft.nameEn = nameEn.value.trim();
      draft.job = job.value.trim();
      draft.room = room.value;
      draft.permissions = perm.value;
      if (!draft.name || !draft.job) {
        err.textContent = O.t('pp.f.required');
        err.hidden = false;
        (draft.name ? job : name).focus();
        return;
      }
      save.disabled = true;
      const changes = { name: draft.name, nameEn: draft.nameEn || undefined, role: draft.job, room: draft.room, permissions: draft.permissions, accessory: draft.accessory, sprite: draft.sprite.id };
      try {
        if (!source || !source.patch) throw Object.assign(new Error('unsupported'), { code: 'unsupported' });
        const r = await source.patch('/api/proposals/' + encodeURIComponent(d.id), { changes });
        const next = r && r.proposal ? normPersona(r.proposal) : null;
        if (next) Object.assign(d, { persona: next.persona, preview: next.preview || d.preview, files: next.files.length ? next.files : d.files, warnings: next.warnings, error: next.error });
        else Object.assign(d.persona, draft);
        done();
      } catch (ex) {
        const unsupported = ex && (ex.status === 404 || ex.status === 405 || ex.code === 'unsupported' || ex.code === 'bad_action');
        if (unsupported && d.onAskRevise) {
          // the server can't patch a draft → ask อั่งเปา to redo it with these values
          decided.set(d.id, { decision: 'revising' });
          d.onAskRevise(O.t('pp.f.reviseMsg', { id: d.persona.id || '?', name: draft.name, nameEn: draft.nameEn || '-', job: draft.job, room: draft.room, perm: draft.permissions, sprite: draft.sprite.id || '-', acc: draft.accessory }));
          done();
          return;
        }
        save.disabled = false;
        err.textContent = O.t('pp.fail', { msg: errText(ex) });
        err.hidden = false;
      }
    });
    return f;
  }

  async function redrawPersona(d, p, err, paint) {
    const st = decided.get(d.id) || { decision: 'approved' };
    st.drawing = true;
    st.drawn = false;
    decided.set(d.id, st);
    paint();
    try {
      const r = await source.post('/api/persona/' + encodeURIComponent(p.id) + '/draw', {});
      if (r && r.started === false && r.reason !== 'already_drawing') throw Object.assign(new Error(r.reason || 'not started'), { code: r.reason });
    } catch (e) {
      st.drawing = false;
      st.drawError = O.t('pp.fail', { msg: errText(e) });
      paint();
    }
  }

  /* ---------------- protected-path file card ---------------- */
  function fileCard(d, o) {
    const by = O.roleName(d.role || 'phayu');
    const card = el('div', { class: 'pp-card', role: 'group', dataset: { kind: 'file', danger: String(!!d.danger) } });
    const paint = () => {
      O.clear(card);
      const st = decided.get(d.id) || (d.decision ? { decision: d.decision } : { decision: 'pending' });
      card.dataset.state = !d.approvable && st.decision === 'pending' ? 'blocked' : st.decision;
      card.setAttribute('aria-label', O.t('pp.f2.aria', { by, path: d.display }));
      card.append(el('p', { class: 'pp-head' },
        el('span', { class: 'pp-ico', 'aria-hidden': 'true' }, O.icon(d.danger ? 'error' : 'lock', 16)),
        el('span', { class: 'pp-title' }, el('strong', { text: O.t(d.op === 'create' ? 'pp.f2.titleNew' : 'pp.f2.title', { by }) }), ' ',
          el('code', { class: 'pp-path', text: d.display, title: d.path })),
        el('span', { class: 'pp-status', dataset: { state: card.dataset.state }, text: O.t('pp.state.' + card.dataset.state) })));
      if (d.reason) card.append(el('p', { class: 'pp-sub' }, el('span', { text: O.t('pp.f2.why') + ' ' }), el('span', { class: 'pp-reason', text: d.reason })));
      if (d.danger && st.decision === 'pending') {
        card.append(el('div', { class: 'pp-danger', role: 'alert' },
          el('p', { class: 'pp-danger-title' }, O.icon('error', 14), el('strong', { text: O.t('pp.f2.dangerTitle') })),
          el('ul', null, ...(d.reasons.length ? d.reasons : ['other']).slice(0, 6).map((r) => el('li', { text: O.t('pp.risk.' + r) !== 'pp.risk.' + r ? O.t('pp.risk.' + r) : O.t('pp.risk.other') }))),
          el('p', { text: O.t('pp.f2.dangerBody') })));
      }
      if (!d.full) {
        card.append(el('p', { class: 'pp-sub', role: 'status' }, O.icon('clock', 12), el('span', { text: O.t('pp.loading') })));
        return;
      }
      if (d.loadError) card.append(el('p', { class: 'pp-warn-line' }, O.icon('error', 12), el('span', { text: O.t('pp.loadFail') })));
      const dv = diffView(d);
      const stats = el('p', { class: 'pp-diff-head' },
        el('span', { class: 'pp-op', dataset: { op: d.op === 'create' ? 'create' : 'modify' }, text: O.t('pp.op.' + (d.op === 'create' ? 'create' : 'modify')) }),
        el('span', { class: 'pp-plus', text: '+' + dv.plus }), el('span', { class: 'pp-minus', text: '−' + dv.minus }),
        d.bytes ? el('span', { class: 'pp-bytes', text: O.fmtBytes(d.bytes) }) : null);
      if (st.decision === 'pending') card.append(stats, dv.box);
      else {
        const det = el('details', { class: 'pp-preview' }, el('summary', null, O.icon('eye', 12), el('span', { text: O.t('pp.f2.showDiff', { plus: dv.plus, minus: dv.minus }) })), dv.box);
        card.append(det);
      }
      if (st.decision === 'pending' && !d.approvable) {
        const rk = 'pp.blocked.' + (d.blockedReason || 'other');
        card.append(el('p', { class: 'pp-sub pp-blocked', text: O.t(rk) !== rk ? O.t(rk) : O.t('pp.blocked.other') }));
        return;
      }
      if (st.decision === 'pending') {
        const err = el('p', { class: 'form-error pp-err', role: 'alert', hidden: true });
        const approve = el('button', { type: 'button', class: 'btn btn-sm ' + (d.danger ? 'btn-danger' : 'btn-primary'), dataset: { act: 'approve' } }, O.icon('check', 12),
          el('span', { text: O.t(d.danger ? 'pp.f2.approveRisky' : 'pp.f2.approve') }));
        const deny = el('button', { type: 'button', class: 'btn btn-sm btn-ghost', dataset: { act: 'deny' } }, el('span', { text: O.t('pp.f2.deny') }));
        approve.addEventListener('click', () => decide(d, 'approve', card, err, paint, o));
        deny.addEventListener('click', () => decide(d, 'deny', card, err, paint, o));
        if (d.danger) {
          const cid = 'ppc' + ++thumbSeq;
          const box = el('input', { type: 'checkbox', id: cid });
          approve.disabled = true;
          approve.setAttribute('aria-describedby', cid + 'l');
          box.addEventListener('change', () => (approve.disabled = !box.checked));
          card.append(el('label', { class: 'pp-confirm', for: cid, id: cid + 'l' }, box, el('span', { text: O.t('pp.f2.confirm') })));
        }
        card.append(el('div', { class: 'pp-actions' }, approve, deny), err,
          el('p', { class: 'pp-note' }, el('span', { class: 'pdpa-icon', 'aria-hidden': 'true' }, O.icon('shield', 12)), el('span', { text: O.t('pp.f2.note') })));
        return;
      }
      const ok = st.decision === 'approved';
      const k = ok ? 'pp.f2.applied' : st.decision === 'denied' ? 'pp.f2.denied' : st.decision === 'expired' ? 'pp.expired' : st.decision === 'stale' ? 'pp.err.stale' : st.decision === 'superseded' ? 'pp.superseded' : 'pp.failed';
      card.append(el('p', { class: 'pp-done', role: 'status' }, O.icon(ok ? 'check' : 'close', 12), el('span', { text: O.t(k, { path: d.display, by, msg: st.error || '' }) })));
      if (ok && o.onContinue && !d.continued) {
        const c = el('button', { type: 'button', class: 'btn btn-sm btn-primary pp-go' }, O.icon('start', 12), el('span', { text: O.t('acc.continue') }));
        c.addEventListener('click', () => {
          d.continued = true;
          paint();
          o.onContinue(d);
        });
        card.append(el('div', { class: 'pp-actions' }, c));
      }
    };
    paint();
    if (d.id) painters.set(d.id, paint);
    return card;
  }

  /* ---------------- folder card (round 14) ---------------- */
  function folderCard(d, o) {
    const by = O.roleName(d.role || 'angpao');
    const card = el('div', { class: 'pp-card', role: 'group', dataset: { kind: 'folder' } });
    // the owner's choices survive a repaint (language switch / proposal_resolved)
    const pick = { name: d.name, vscode: d.vscode, mode: d.mode };
    const uid = 'ppd' + ++thumbSeq;
    const paint = () => {
      O.clear(card);
      const st = decided.get(d.id) || (d.decision ? { decision: d.decision } : { decision: 'pending' });
      const blocked = st.decision === 'pending' && !d.approvable;
      card.dataset.state = blocked ? 'blocked' : st.decision;
      card.setAttribute('aria-label', O.t('pp.d.aria', { by, path: d.display }));
      card.append(el('p', { class: 'pp-head' },
        el('span', { class: 'pp-ico', 'aria-hidden': 'true' }, O.icon('folder', 16)),
        el('span', { class: 'pp-title' }, el('strong', { text: O.t('pp.d.title', { by }) })),
        el('span', { class: 'pp-status', dataset: { state: card.dataset.state }, text: O.t('pp.state.' + (st.decision === 'approved' ? 'added' : card.dataset.state)) })));
      card.append(el('code', { class: 'pp-folder-path', text: d.display, title: d.path || d.display }));
      // facts the server checked (exists / git) — never guessed here
      const facts = el('ul', { class: 'pp-facts', 'aria-label': O.t('pp.d.facts') });
      const fact = (ok, icon, text, sub) => facts.append(el('li', { class: 'pp-fact', dataset: { ok: String(ok) } },
        el('span', { class: 'pp-fact-ico', 'aria-hidden': 'true' }, O.icon(icon, 12)), el('span', { text }), sub ? el('code', { class: 'pp-fact-sub', text: sub }) : null));
      fact(d.exists && d.isDir, d.exists && d.isDir ? 'check' : 'close', O.t(!d.exists ? 'pp.d.missing' : !d.isDir ? 'pp.d.notDir' : 'pp.d.exists'));
      if (d.git && d.git.repo) fact('info', 'branch', O.t(d.git.detached ? 'pp.d.gitDetached' : 'pp.d.git'), d.git.branch || null);
      else if (d.exists) fact('info', 'dot', O.t('pp.d.noGit'));
      card.append(facts);
      if (blocked) {
        const rk = 'fo.err.' + (d.blockedReason || 'other');
        const why = O.t(rk) !== rk ? O.t(rk) : (O.getLang() === 'th' && d.blockedTh) || O.t('pp.d.blockedOther');
        card.append(el('p', { class: 'pp-warn-line pp-invalid', role: 'alert' }, O.icon('error', 12), el('span', { text: O.t('pp.d.blocked', { why }) })));
      }
      if (st.decision === 'pending') {
        const err = el('p', { class: 'form-error pp-err', role: 'alert', hidden: true });
        const add = el('button', { type: 'button', class: 'btn btn-sm btn-primary', dataset: { act: 'approve' } }, O.icon('check', 12), el('span', { text: O.t('pp.d.add') }));
        const cancel = el('button', { type: 'button', class: 'btn btn-sm btn-ghost', dataset: { act: 'deny' } }, el('span', { text: O.t('pp.d.cancel') }));
        if (!blocked) {
          const name = el('input', { id: uid + 'n', type: 'text', class: 'input', value: pick.name, maxlength: '60', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': uid + 'nh' });
          name.addEventListener('input', () => {
            pick.name = name.value;
            name.setAttribute('aria-invalid', 'false');
          });
          const vs = el('input', { type: 'checkbox', id: uid + 'v', 'aria-describedby': uid + 'vh' });
          if (d.wsMissing) pick.vscode = false;
          vs.checked = pick.vscode;
          vs.disabled = d.wsMissing;
          const vsHelp = el('span', { class: 'field-help', id: uid + 'vh' });
          const paintVs = () => (vsHelp.textContent = d.wsMissing ? O.t('fo.noWsFile') : pick.vscode ? O.t('pp.d.vscodeOn', { file: d.workspaceFile || '.code-workspace' }) : O.t('pp.d.vscodeOff'));
          vs.addEventListener('change', () => {
            pick.vscode = vs.checked;
            paintVs();
          });
          paintVs();
          const seg = el('div', { class: 'seg seg-sm', role: 'radiogroup', 'aria-labelledby': uid + 'ml' });
          for (const m of ['read', 'write']) {
            const r = el('input', { type: 'radio', name: uid + 'm', value: m });
            r.checked = pick.mode === m;
            r.addEventListener('change', () => (pick.mode = m));
            seg.append(el('label', null, r, el('span', null, O.icon(m === 'read' ? 'eye' : 'tool', 12), el('span', { text: O.t('fo.mode.' + m) }))));
          }
          card.append(el('div', { class: 'pp-folder-form' },
            el('div', { class: 'pp-field' }, el('label', { for: uid + 'n', text: O.t('pp.d.name') }), name, el('p', { class: 'field-help', id: uid + 'nh', text: O.t('pp.d.nameHelp') })),
            el('div', { class: 'pp-field' }, el('span', { class: 'pp-field-label', id: uid + 'ml', text: O.t('pp.d.access') }), seg),
            el('label', { class: 'pp-check', for: uid + 'v' }, vs, el('span', null, el('span', { text: O.t('pp.d.vscode') }), vsHelp))));
          add.addEventListener('click', () => {
            pick.name = pick.name.trim();
            if (!pick.name) {
              name.setAttribute('aria-invalid', 'true');
              err.textContent = O.t('pp.d.needName');
              err.hidden = false;
              name.focus();
              return;
            }
            d.changes = { name: pick.name, vscode: pick.vscode, mode: pick.mode };
            decide(d, 'approve', card, err, paint, o);
          });
        }
        cancel.addEventListener('click', () => decide(d, 'deny', card, err, paint, o));
        card.append(el('div', { class: 'pp-actions' }, blocked ? null : add, cancel), err,
          el('p', { class: 'pp-note' }, el('span', { class: 'pdpa-icon', 'aria-hidden': 'true' }, O.icon('shield', 12)), el('span', { text: O.t('pp.d.note') })));
        return;
      }
      const ok = st.decision === 'approved';
      const k = ok ? (pick.vscode ? 'pp.d.addedVs' : 'pp.d.added') : st.decision === 'denied' ? 'pp.d.cancelled' : st.decision === 'expired' ? 'pp.expired' : st.decision === 'superseded' ? 'pp.superseded' : 'pp.failed';
      card.append(el('p', { class: 'pp-done', role: 'status' }, O.icon(ok ? 'check' : 'close', 12),
        el('span', { text: O.t(k, { name: pick.name || d.display, mode: O.t('fo.mode.' + pick.mode), msg: st.error || '' }) })));
      if (ok) {
        const acts = el('div', { class: 'pp-actions' });
        if (o.onContinue && !d.continued) {
          const c = el('button', { type: 'button', class: 'btn btn-sm btn-primary pp-go' }, O.icon('start', 12), el('span', { text: O.t('acc.continue') }));
          c.addEventListener('click', () => {
            d.continued = true;
            paint();
            o.onContinue(d);
          });
          acts.append(c);
        }
        if (O.Folders && O.Folders.open) {
          const s = el('button', { type: 'button', class: 'btn btn-sm btn-ghost' }, O.icon('folder', 12), el('span', { text: O.t('pp.d.manage') }));
          s.addEventListener('click', () => O.Folders.open(s));
          acts.append(s);
        }
        card.append(acts);
      }
    };
    paint();
    if (d.id) painters.set(d.id, paint);
    return card;
  }

  /* ---------------- handoff card: "continue as <role> on <engine>?" ---------------- */
  function handoffCard(d, o) {
    const by = O.roleName(d.role || 'angpao');
    const card = el('div', { class: 'pp-card', role: 'group', dataset: { kind: 'handoff' } });
    const paint = () => {
      O.clear(card);
      const st = decided.get(d.id) || (d.decision ? { decision: d.decision } : { decision: 'pending' });
      const blocked = st.decision === 'pending' && !d.approvable;
      const v = { by, role: O.roleName(d.toRole), engine: O.engineLabel(d.to) };
      card.dataset.state = blocked ? 'blocked' : st.decision;
      card.setAttribute('aria-label', O.t('pp.h.title', v));
      card.append(el('p', { class: 'pp-head' },
        el('span', { class: 'pp-ico', 'aria-hidden': 'true' }, O.icon('start', 16)),
        el('span', { class: 'pp-title' }, el('strong', { text: O.t('pp.h.title', v) })),
        el('span', { class: 'pp-status', dataset: { state: card.dataset.state }, text: O.t('pp.state.' + card.dataset.state) })));
      if (blocked) {
        const m = d.error ? (O.getLang() === 'th' && d.error.th) || d.error.message || d.error.code : '';
        card.append(el('p', { class: 'pp-warn-line pp-invalid', role: 'alert' }, O.icon('error', 12), el('span', { text: O.t('pp.h.invalid', { msg: m || '—' }) })));
      }
      if (st.decision === 'pending') {
        card.append(el('p', { class: 'pp-sub', text: O.t('pp.h.body', v) }));
        const err = el('p', { class: 'form-error pp-err', role: 'alert', hidden: true });
        const go = el('button', { type: 'button', class: 'btn btn-sm btn-primary', dataset: { act: 'approve' } }, O.icon('start', 12), el('span', { text: O.t('pp.h.approve') }));
        const deny = el('button', { type: 'button', class: 'btn btn-sm btn-ghost', dataset: { act: 'deny' } }, el('span', { text: O.t('pp.h.deny') }));
        go.addEventListener('click', () => decide(d, 'approve', card, err, paint, o));
        deny.addEventListener('click', () => decide(d, 'deny', card, err, paint, o));
        card.append(el('div', { class: 'pp-actions' }, blocked ? null : go, deny), err,
          el('p', { class: 'pp-note' }, el('span', { class: 'pdpa-icon', 'aria-hidden': 'true' }, O.icon('shield', 12)), el('span', { text: O.t('pp.h.note') })));
        return;
      }
      const ok = st.decision === 'approved';
      const k = ok ? 'pp.h.done' : st.decision === 'denied' ? 'pp.h.denied' : st.decision === 'expired' ? 'pp.expired' : st.decision === 'superseded' ? 'pp.superseded' : 'pp.failed';
      card.append(el('p', { class: 'pp-done', role: 'status' }, O.icon(ok ? 'check' : 'close', 12), el('span', { text: O.t(k, Object.assign({ msg: st.error || '' }, v)) })));
      const c = st.continued;
      if (ok && c && c.chatId && O.Console && O.Console.openDirect) {
        const open = el('button', { type: 'button', class: 'btn btn-sm btn-primary pp-go' }, O.icon('chat', 12), el('span', { text: O.t('pp.h.open', v) }));
        open.addEventListener('click', () => openContinued(d, c, open));
        card.append(el('div', { class: 'pp-actions' }, open));
      }
    };
    paint();
    if (d.id) painters.set(d.id, paint);
    return card;
  }
  /** the continuation chat the server opened → show it in the console */
  function openContinued(d, c, from) {
    if (!(c && c.chatId && O.Console && O.Console.openDirect)) return false;
    O.Console.openDirect(c.role || d.toRole, c.engine || d.to, { chatId: c.chatId, sessionId: c.sessionId || null }, from || document.activeElement);
    return true;
  }

  /* ---------------- decide ---------------- */
  async function decide(d, decision, card, err, paint, o) {
    card.querySelectorAll('button,input').forEach((b) => (b.disabled = true));
    try {
      const body = { decision };
      if (decision === 'approve' && d.danger) body.confirm = 'high-risk'; // the owner ticked "I read the diff"
      if (decision === 'approve' && d.kind === 'folder' && d.changes) body.changes = d.changes;
      const r = await post(d.id, body);
      const sp = r && r.proposal ? r.proposal : null;
      const persona = sp && sp.persona ? normPersona(sp).persona : r && r.persona ? normPersona({ persona: r.persona }).persona : null;
      const st = (sp && stateOf(sp)) || (decision === 'approve' ? 'approved' : 'denied');
      const continued = d.kind === 'handoff' && r && r.continued && typeof r.continued === 'object' ? r.continued : undefined;
      decided.set(d.id, { decision: st === 'pending' ? (decision === 'approve' ? 'approved' : 'denied') : st, persona: persona || undefined, continued });
      if (decision === 'approve' && d.kind === 'folder' && O.Folders && O.Folders.load) O.Folders.load(true);
      if (decision === 'approve' && d.kind === 'handoff') {
        const v = { role: O.roleName((continued && continued.role) || d.toRole), engine: O.engineLabel((continued && continued.engine) || d.to) };
        if (O.Panel) O.Panel.toast(O.t('pp.h.toast', v), 'ok');
      }
      if (decision === 'approve' && d.kind === 'persona' && d.action !== 'remove') {
        const pid = (persona && persona.id) || d.persona.id;
        if (O.Scene && O.Scene.welcome && pid) O.Scene.welcome(pid);
        if (O.Sound) O.Sound.play('door');
      }
    } catch (e) {
      const code = e && (e.code || (e.body && e.body.code));
      if (e && (e.status === 404 || code === 'unknown_proposal' || code === 'expired')) decided.set(d.id, { decision: 'expired' });
      else if (code === 'stale') decided.set(d.id, { decision: 'stale' });
      else if (code === 'resolved') {
        // decided elsewhere meanwhile → show what the server has now
        refresh(d, paint);
        return;
      }
      else {
        card.querySelectorAll('button,input').forEach((b) => (b.disabled = false));
        const c = card.querySelector('.pp-confirm input');
        const a = card.querySelector('[data-act="approve"]');
        if (c && a) a.disabled = !c.checked;
        err.textContent = O.t('pp.fail', { msg: errText(e) });
        err.hidden = false;
        return;
      }
    }
    paint();
    const focusTo = card.querySelector('.pp-go, [data-act="redraw"]') || card;
    if (focusTo === card) card.tabIndex = -1;
    focusTo.focus();
    if (o.onDecided) o.onDecided(d, decision);
    // handoff approved: the server already opened the continuation chat → switch the console to it
    const after = decided.get(d.id);
    if (decision === 'approve' && d.kind === 'handoff' && after && after.decision === 'approved' && after.continued) openContinued(d, after.continued, focusTo);
  }

  /* ---------------- public ---------------- */
  function card(raw, opts, kindHint) {
    const o = opts || {};
    const d = norm(raw, kindHint);
    if (o.onAskRevise) d.onAskRevise = o.onAskRevise;
    const c = d.kind === 'persona' ? personaCard(d, o) : d.kind === 'folder' ? folderCard(d, o) : d.kind === 'handoff' ? handoffCard(d, o) : fileCard(d, o);
    if (d.id) c.dataset.pid = d.id;
    if (!d.full && d.id) refresh(d, painters.get(d.id));
    return c;
  }
  /** proposal_resolved { id, decision: approved|denied|expired|stale, persona? } — another tab / the CLI decided */
  function resolved(r) {
    const id = r && (r.id || r.proposalId);
    const raw = r && (r.status || r.decision);
    if (!id || !raw || raw === 'pending') return;
    const dec = STATE[raw] || raw;
    const prev = decided.get(id);
    if (prev && prev.decision === dec) return;
    decided.set(id, Object.assign({}, prev, { decision: dec }, r.persona ? { persona: normPersona({ persona: r.persona }).persona } : {}, r.error && r.error.message ? { error: r.error.message } : {}));
    const p = painters.get(id);
    if (p) p();
  }
  /** an office event that belongs here → normalized payload (or null) */
  const TYPES = { persona_proposal: 'persona', file_proposal: 'file', protected_request: 'file', folder_proposal: 'folder', workspace_proposal: 'folder', handoff_proposal: 'handoff', proposal: '' };
  function fromEvent(e) {
    if (!e || !Object.prototype.hasOwnProperty.call(TYPES, e.type)) return null;
    const d = Object.assign({ role: e.role }, e.data || {}, e.proposal || {});
    if (!d.id && !d.proposalId) return null;
    return { d, kind: TYPES[e.type] || d.kind || '' };
  }
  /** a drawn sheet arrived (persona_drawn / roster change) → clear the "drawing" line */
  function drawn(personaId) {
    for (const [id, st] of decided) {
      if (!st.drawing) continue;
      const p = painters.get(id);
      st.drawing = false;
      st.drawn = true;
      if (p) p();
    }
  }

  O.Proposals = { setSource: (s) => (source = s), card, resolved, fromEvent, drawn, norm, parseUnified, lineDiff };
})();

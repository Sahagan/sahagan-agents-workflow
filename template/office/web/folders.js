/* Agent Office — round 11: file access is scoped to the workspace + folders the owner allows.
 *   • Settings → "Folders" (round 14: ONE page) — the VS Code workspace folders and the office-only extra folders in one
 *     list (name, path, VS Code ✓/✗, access); add (path + live check, name, access, show in VS Code), change access,
 *     remove (a VS Code folder asks first). Token-protected /api/folders.
 *   • Access-request card: "พายุ wants ~/Downloads — [Allow read] [Allow write] [Don't allow]" (console + toast).
 *   • File card: a file an agent created/edited → ⬇ Download (signed URL, attachment) + Save to… a write folder.
 * Paths stay on this computer; nothing here leaves the local office server. */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});
  const $ = (id) => document.getElementById(id);
  const el = O.el;

  let source = null;
  // Round 14 (พายุ r14) — ONE list for the workspace folders (the sibling <name>.code-workspace "folders", shown in VS Code)
  // and the office-only extra folders (config.json extraFolders). GET /api/folders →
  //   { folders: [{ name, path, display, inVSCode, access, builtin, removable, source, ok, error? }],
  //     workspaceFile: { name, display, ok } | null, workspaceError, max, enforcement }  (+ the round-11 workspace/extra fields)
  // POST /api/folders/check { path } → { check } (live validation, never writes) · POST /api/folders { path, name?, mode, vscode } adds
  // PATCH /api/folders { path, mode } changes team access · DELETE /api/folders { path } removes (from the .code-workspace too).
  let data = null; // { rows: [...], extraFolders: [...], workspaceFile, max, codexReads }
  let loading = null;
  let loadError = '';
  let opener = null;
  let confirming = ''; // row key waiting for "remove from VS Code?" confirmation
  const listeners = new Set();
  const decided = new Map(); // requestId → 'read' | 'write' | 'deny'

  /* ---------------- data ---------------- */
  const keyOf = (p) => String(p || '').replace(/[\\/]+$/, '');
  function rowOf(f, src) {
    const x = typeof f === 'string' ? { path: f } : Object.assign({}, f);
    const vsRaw = x.inVSCode != null ? x.inVSCode : x.vscode != null ? x.vscode : x.inWorkspace;
    const vscode = vsRaw != null ? !!vsRaw : src === 'workspace';
    const primary = !!(x.builtin || x.primary || x.root === true || x.removable === false || x.kind === 'workflow');
    const mode = x.access || x.mode;
    return {
      key: keyOf(x.path || x.display), path: x.path || x.display, display: x.display || x.path, name: x.name || '',
      vscode, primary, mode: primary || mode === 'write' ? 'write' : 'read', source: x.source || (vscode ? 'workspace' : src),
      exists: x.ok !== false && x.exists !== false, error: x.error || '', errorTh: x.errorTh || '',
    };
  }
  const norm = (r) => {
    const raw = (r && r.folders && !Array.isArray(r.folders) ? r.folders : r) || {};
    const enf = raw.enforcement || {};
    let rows;
    if (Array.isArray(raw.folders)) rows = raw.folders.map((f) => rowOf(f, 'extra'));
    else {
      rows = (raw.workspace || raw.roots || []).map((f) => rowOf(f, 'workspace'));
      for (const f of raw.extra || raw.extraFolders || []) rows.push(rowOf(f, 'extra'));
    }
    rows = rows.filter((f) => f.path);
    // an older server names no primary: the workflow root is the first workspace folder and can't be removed here
    if (!rows.some((f) => f.primary)) {
      const first = rows.find((f) => f.source === 'workspace');
      if (first) Object.assign(first, { primary: true, mode: 'write' });
    }
    const seen = new Set();
    rows = rows.filter((f) => (seen.has(f.key) ? false : seen.add(f.key)));
    const wf = raw.workspaceFile;
    return {
      rows,
      // null = no sibling .code-workspace (or unreadable) → "Show in VS Code" is off and explained
      hasWsFile: wf === undefined ? true : !!(wf && wf.ok !== false),
      extraFolders: rows.filter((f) => f.source === 'extra'),
      workspaceFile: (wf && typeof wf === 'object' ? wf.name || wf.display : wf) || '', // the short file name, not the absolute path
      max: raw.max || 0,
      // Codex can't limit reads (only writes) — show the note unless the server says it can
      codexReads: !(enf.codex && enf.codex.read === true),
    };
  };
  /** friendly text for the server's error codes (falls back to its message) */
  function errText(err) {
    const code = err && (err.code || (err.body && err.body.code));
    const k = code ? 'fo.err.' + code : '';
    if (k && O.t(k) !== k) return O.t(k, { max: (data && data.max) || 20 });
    const th = err && ((err.body && (err.body.error_th || err.body.th)) || err.th);
    if (th && O.getLang && O.getLang() === 'th') return th;
    return O.errMsg(err);
  }
  const show = (f) => (f && (f.display || f.path)) || '';
  const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');
  /** the obvious refusals, caught while typing; the server (POST /api/folders/check) stays the authority */
  function precheck(raw) {
    const p = String(raw || '').trim().replace(/[\\/]+$/, '') || (String(raw || '').trim() ? '/' : '');
    if (!p) return 'need_path';
    if (p === '/') return 'forbidden_root';
    const home = /^(~|\/Users\/[^/]+|\/home\/[^/]+)(\/|$)/.exec(p);
    if (home && p === home[1]) return 'forbidden_home';
    if (home && /^\.[^/]/.test(p.slice(home[1].length + 1))) return 'forbidden_hidden';
    if (home && /^Library(\/|$)/.test(p.slice(home[1].length + 1))) return 'forbidden_system';
    // only the exact system roots — anything deeper is the server's call (POST /api/folders/check); never stricter than it
    if (/^\/(etc|bin|sbin|usr|var|System|Library|private|Applications)$/.test(p)) return 'forbidden_system';
    return '';
  }

  async function load(force) {
    if (!source || !source.getJSON) return data;
    if (loading && !force) return loading;
    loading = source.getJSON('/api/folders').then((r) => {
      data = norm(r);
      loadError = '';
      return data;
    }).catch((err) => {
      loadError = O.errMsg(err);
      return data;
    }).finally(() => {
      loading = null;
      render();
      emit();
    });
    render();
    return loading;
  }
  /** POST (add) / DELETE (remove) / PATCH (access) /api/folders — an older server only knows PATCH */
  async function write(method, body) {
    const fn = method === 'post' ? source && source.post : method === 'del' ? source && source.del : null;
    if (!fn) return patch(method === 'del' ? { path: body.path, mode: null } : body);
    let r;
    try {
      r = await fn.call(source, '/api/folders', body);
    } catch (e) {
      if (!(e && (e.status === 404 || e.status === 405))) throw e;
      return patch(method === 'del' ? { path: body.path, mode: null } : body);
    }
    if (r && (r.folders || r.workspace)) data = norm(r);
    else await load(true);
    render();
    emit();
    return r;
  }
  async function patch(body) {
    if (!source || typeof source.patch !== 'function') throw new Error(O.t('err.notConnected'));
    const r = await source.patch('/api/folders', body);
    if (r && (r.extraFolders || r.folders || r.roots || r.workspace)) data = norm(r);
    else await load(true);
    render();
    emit();
    return r;
  }
  function emit() {
    for (const fn of listeners) {
      try {
        fn(data);
      } catch (e) { /* a listener must not break the others */ }
    }
  }
  const writeFolders = () => ((data && data.extraFolders) || []).filter((f) => f.mode === 'write' && f.exists);
  /** state.folders (SSE, light): { extra: [{display, mode, ok}], count, workspace?: n } → refresh when it changed elsewhere */
  function fromState(sf) {
    if (!sf || typeof sf !== 'object') return;
    const n = typeof sf.count === 'number' ? sf.count : Array.isArray(sf.extra) ? sf.extra.length : null;
    if (n == null) return;
    const sig = JSON.stringify([sf.extra || n, sf.list || sf.workspace || null, sf.rev || null]);
    if (sig === stateSig) return;
    const first = !stateSig;
    stateSig = sig;
    if (!first || data) load(true); // something changed elsewhere (CLI / another tab / an approved card) → refresh
  }
  let stateSig = '';

  /* ---------------- dialog ---------------- */
  const dlg = () => $('foldersDialog');
  function open(from) {
    opener = from || document.activeElement;
    setError('');
    confirming = '';
    render();
    if (!dlg().open) dlg().showModal();
    load(true);
    setTimeout(() => $('foPath').focus(), 30);
  }
  function close() {
    if (dlg().open) dlg().close();
  }
  function setError(msg) {
    $('foError').textContent = msg || '';
    $('foError').hidden = !msg;
  }
  function modeSeg(name, mode, onChange, label) {
    const seg = el('div', { class: 'seg seg-sm', role: 'radiogroup', 'aria-label': label });
    for (const m of ['read', 'write']) {
      const input = el('input', { type: 'radio', name, value: m });
      input.checked = mode === m;
      if (onChange) input.addEventListener('change', () => onChange(m));
      seg.append(el('label', null, input, el('span', null, O.icon(m === 'read' ? 'eye' : 'tool', 12), el('span', { text: O.t('fo.mode.' + m) }))));
    }
    return seg;
  }
  const wsFile = () => (data && data.workspaceFile) || O.t('fo.wsFileGeneric');
  function rowView(f, i) {
    const nm = f.name || baseName(f.path);
    const tags = el('span', { class: 'fo-tags' },
      el('span', { class: 'fo-tag', dataset: { on: String(f.vscode) }, title: f.vscode ? O.t('fo.inVscodeTip', { file: wsFile() }) : O.t('fo.notVscodeTip') },
        O.icon(f.vscode ? 'check' : 'minus', 10), el('span', { text: O.t(f.vscode ? 'fo.inVscode' : 'fo.notVscode') })),
      f.primary ? el('span', { class: 'fo-tag', dataset: { on: 'lock' } }, O.icon('lock', 10), el('span', { text: O.t('fo.primary') })) : null,
      !f.exists ? el('span', { class: 'fo-missing', text: !f.error || f.error === 'not_found' || O.t('fo.err.' + f.error) === 'fo.err.' + f.error ? O.t('fo.missing') : O.t('fo.err.' + f.error) }) : null);
    const main = el('span', { class: 'fo-main' },
      el('span', { class: 'fo-name', text: nm, title: nm }),
      el('code', { class: 'fo-path', text: show(f), title: f.path || show(f) }), tags);
    const li = el('li', { class: 'fo-row', dataset: { mode: f.mode, missing: String(!f.exists), primary: String(f.primary), vscode: String(f.vscode) } },
      el('span', { class: 'fo-ico', 'aria-hidden': 'true' }, O.icon('folder', 16)), main);
    if (confirming === f.key) {
      li.dataset.confirm = 'true';
      const yes = el('button', { type: 'button', class: 'btn btn-sm btn-danger fo-rm-yes' }, el('span', { text: O.t('fo.rmYes') }));
      const no = el('button', { type: 'button', class: 'btn btn-sm btn-ghost fo-rm-no' }, el('span', { text: O.t('fo.rmNo') }));
      yes.addEventListener('click', () => remove(f, i));
      no.addEventListener('click', () => {
        confirming = '';
        render();
        const b = $('foList').querySelectorAll('.fo-rm')[i];
        if (b) b.focus();
      });
      li.append(el('div', { class: 'fo-confirm', role: 'group', 'aria-label': O.t('fo.rmAsk', { name: nm, file: wsFile() }) },
        el('p', { class: 'fo-confirm-q', text: O.t('fo.rmAsk', { name: nm, file: wsFile() }) }), el('div', { class: 'fo-confirm-btns' }, yes, no)));
      return li;
    }
    if (f.primary) li.append(el('span', { class: 'fo-mode-tag', dataset: { mode: 'write' }, text: O.t('fo.rootMode') }));
    else if (f.exists) li.append(modeSeg('foMode' + i, f.mode, (m) => setMode(f, m), O.t('fo.modeFor', { path: nm })));
    else li.append(el('span', { class: 'fo-missing-hint', text: O.t('fo.missingHint') }));
    if (!f.primary) {
      const rm = el('button', { type: 'button', class: 'icon-btn fo-rm', 'aria-label': O.t('fo.remove', { path: nm }), title: O.t('fo.remove', { path: nm }) }, O.icon('close', 14));
      rm.addEventListener('click', () => {
        if (f.vscode) {
          confirming = f.key;
          render();
          const y = $('foList').querySelector('.fo-rm-no');
          if (y) y.focus();
        } else remove(f, i);
      });
      li.append(rm);
    } else li.append(el('span', { class: 'fo-rm-spacer', 'aria-hidden': 'true' }));
    return li;
  }
  function render() {
    if (!$('foldersDialog')) return;
    renderBadge();
    const list = O.clear($('foList'));
    const busy = !!loading && !data;
    $('foLoading').hidden = !busy;
    $('foLoadErr').hidden = !loadError || !!data;
    $('foLoadErr').textContent = loadError ? O.t('fo.loadFail', { msg: loadError }) : '';
    const d = data || { rows: [] };
    d.rows.forEach((f, i) => list.append(rowView(f, i)));
    if (!d.rows.length && !busy && loadError) list.append(el('li', { class: 'fo-row fo-muted', text: O.t('fo.rootsUnknown') }));
    $('foCount').textContent = String(d.rows.length);
    $('foEmpty').hidden = busy || d.rows.some((f) => !f.primary) || !d.rows.length;
    $('foLegend').textContent = O.t('fo.legend', { file: wsFile() });
    $('foCodexNote').textContent = O.t('fo.codexNote');
    $('foCodexNote').hidden = data ? !data.codexReads : false;
    const full = !!(data && data.max && d.extraFolders.length >= data.max);
    $('foAddBtn').disabled = full;
    if (!$('foPath').getAttribute('aria-invalid') || $('foPath').getAttribute('aria-invalid') === 'false') {
      $('foPathHelp').textContent = full ? O.t('fo.err.too_many', { max: data.max }) : O.t('fo.addHelp');
    }
    paintVsHelp();
    const ri = $('foRisk') && $('foRisk').querySelector('.risk-ico');
    if (ri && !ri.firstChild) ri.append(O.icon('warn', 12));
  }
  function paintVsHelp() {
    const noFile = !!data && !data.hasWsFile;
    if (noFile) $('foVscode').checked = false;
    $('foVscode').disabled = noFile;
    const on = $('foVscode').checked;
    $('foVscodeHelp').textContent = noFile ? O.t('fo.noWsFile') : on ? O.t('fo.vscodeOn', { file: wsFile() }) : O.t('fo.vscodeOff');
  }
  /** POST /api/folders/check — what the server sees for the typed path (exists · git · already listed), never writes */
  let checkSeq = 0;
  async function liveCheck() {
    const raw = $('foPath').value.trim();
    if (!raw) return;
    const pre = precheck(raw);
    if (pre) return pathInvalid(O.t('fo.err.' + pre));
    if (!source || !source.post) return;
    const seq = ++checkSeq;
    let c = null;
    try {
      const r = await source.post('/api/folders/check', { path: raw });
      c = r && r.check;
    } catch (e) {
      return; // an older server without /check: the add itself still validates
    }
    if (seq !== checkSeq || !c || $('foPath').value.trim() !== raw) return;
    if (c.error && c.error.code) return pathInvalid(errText({ code: c.error.code, body: { error_th: c.error.th }, message: c.error.message }));
    if (c.listed) return pathInvalid(O.t('fo.err.already_listed'));
    pathInvalid('');
    const g = c.git && c.git.repo ? (c.git.branch ? O.t('fo.checkGit', { branch: c.git.branch }) : O.t('fo.checkGitNoBranch')) : O.t('fo.checkNoGit');
    $('foPathHelp').textContent = O.t('fo.checkOk', { git: g });
    $('foPathHelp').dataset.kind = 'ok';
    if (c.suggestedName && !$('foName').value) $('foName').placeholder = c.suggestedName;
  }
  function renderBadge() {
    const b = $('foldersBadge');
    if (!b) return;
    const n = data ? data.rows.filter((f) => !f.primary).length : 0;
    b.hidden = !n;
    b.textContent = String(n);
    const lbl = n ? O.t('fo.btnN', { n }) : O.t('fo.btn');
    $('foldersBtn').setAttribute('aria-label', lbl);
    $('foldersBtn').title = lbl;
  }
  function pathInvalid(msg) {
    const input = $('foPath');
    input.setAttribute('aria-invalid', msg ? 'true' : 'false');
    $('foPathHelp').textContent = msg || O.t('fo.addHelp');
    $('foPathHelp').dataset.kind = msg ? 'error' : '';
    if (!msg) $('foName').placeholder = O.t('fo.namePh');
  }
  async function add(e) {
    if (e) e.preventDefault();
    const input = $('foPath');
    const path = input.value.trim();
    const name = $('foName').value.trim();
    const vscode = $('foVscode').checked;
    const mode = (document.querySelector('input[name="foNewMode"]:checked') || {}).value || 'read';
    const pre = precheck(path);
    if (pre) {
      pathInvalid(pre === 'need_path' ? O.t('fo.needPath') : O.t('fo.err.' + pre));
      input.focus();
      return;
    }
    pathInvalid('');
    setError('');
    $('foAddBtn').disabled = true;
    try {
      const body = { path, mode, vscode };
      if (name) body.name = name;
      const r = await write('post', body);
      const added = (r && r.added) || {};
      input.value = '';
      $('foName').value = '';
      O.Panel && O.Panel.toast(O.t(added.inVSCode === false || !vscode ? 'fo.added' : 'fo.addedVs', { path: name || added.name || added.display || path, mode: O.t('fo.mode.' + mode) }), 'ok');
      input.focus();
    } catch (err) {
      pathInvalid(O.t('fo.addFail', { msg: errText(err) }));
      input.focus();
    } finally {
      $('foAddBtn').disabled = false;
    }
  }
  async function remove(f, i) {
    setError('');
    confirming = '';
    try {
      await write('del', { path: f.path || f.display });
      O.Panel && O.Panel.toast(O.t(f.vscode ? 'fo.removedVs' : 'fo.removed', { path: f.name || show(f) }), 'ok');
      const rows = $('foList').querySelectorAll('.fo-rm');
      (rows[Math.min(i, rows.length - 1)] || $('foPath')).focus();
    } catch (err) {
      render();
      setError(O.t('fo.removeFail', { msg: errText(err) }));
    }
  }
  async function setMode(f, mode) {
    setError('');
    try {
      await patch({ path: f.path || f.display, mode });
      $('foStatus').textContent = O.t('fo.modeSet', { path: f.name || show(f), mode: O.t('fo.mode.' + mode) });
    } catch (err) {
      setError(O.t('fo.modeFail', { msg: errText(err) }));
      render();
    }
  }

  /* ---------------- access-request card ---------------- */
  /** server shape (chat SSE `access_request`): { id, chatId, role, tool, op: 'read'|'write', path, display,
   *  folder: {path, display}, approvable, reason?, current } — older/mock fields (requestId, want, file) still work */
  function normAccess(x) {
    const d = Object.assign({}, x);
    d.requestId = d.requestId || d.id;
    d.want = d.want || d.op || 'read';
    const folder = d.folder || {};
    d.file = d.file || (folder.path ? d.display || d.path : '');
    d.path = folder.path || d.path;
    d.display = folder.display || (folder.path ? folder.path : d.display);
    return d;
  }
  const cards = new Map(); // requestId → repaint() (access_resolved from the stream / another tab)
  function accessCard(raw, opts) {
    const o = opts || {};
    const d = normAccess(raw);
    const name = O.roleName(d.role || 'angpao');
    const where = d.display || d.path || '';
    const card = el('div', { class: 'cs-access', role: 'group', 'aria-label': O.t('acc.aria', { name, path: where }) });
    const paint = () => {
      O.clear(card);
      const state = decided.get(d.requestId) || d.decision || 'pending';
      card.dataset.state = state;
      card.append(el('p', { class: 'cs-access-head' }, el('span', { class: 'cs-access-ico', 'aria-hidden': 'true' }, O.icon('folder', 16)),
        el('span', null, el('strong', { text: O.t('acc.title', { name }) }), ' ', el('code', { class: 'cs-access-path', text: where, title: d.path || where }))));
      if (state === 'pending' && d.approvable === false) {
        const rk = 'acc.reason.' + (d.reason || 'other');
        card.dataset.state = 'blocked';
        card.append(el('p', { class: 'cs-access-why', text: O.t(rk) !== rk ? O.t(rk) : O.t('acc.reason.other') }));
        return;
      }
      if (state === 'pending') {
        const why = d.want === 'write' ? (d.current === 'read' ? O.t('acc.wantUpgrade') : O.t('acc.wantWrite')) : O.t('acc.wantRead');
        card.append(el('p', { class: 'cs-access-why', text: why + (d.file ? ' · ' + baseName(d.file) : '') + (d.tool ? ` (${d.tool})` : '') }));
        const mk = (dec, cls, key) => {
          const b = el('button', { type: 'button', class: 'btn btn-sm ' + cls, dataset: { decision: dec } }, el('span', { text: O.t(key) }));
          b.addEventListener('click', () => decide(d, dec, card, paint, o));
          return b;
        };
        const wantW = d.want === 'write';
        card.append(el('div', { class: 'cs-access-actions' },
          d.current === 'read' ? null : mk('read', wantW ? '' : 'btn-primary', 'acc.allowRead'),
          mk('write', wantW ? 'btn-primary' : '', 'acc.allowWrite'),
          mk('deny', 'btn-ghost', 'acc.deny')));
        card.append(el('p', { class: 'cs-access-note' }, el('span', { class: 'pdpa-icon', 'aria-hidden': 'true' }, O.icon('shield', 12)), el('span', { text: O.t('acc.note') })));
        const err = el('p', { class: 'form-error cs-access-err', role: 'alert', hidden: true });
        card.append(err);
      } else {
        const ok = state !== 'deny';
        card.append(el('p', { class: 'cs-access-done', role: 'status' }, O.icon(ok ? 'check' : 'close', 12),
          el('span', { text: ok ? O.t('acc.done.' + state, { path: where }) : O.t('acc.done.deny', { name }) })));
        if (ok && o.onContinue && !d.continued) {
          const c = el('button', { type: 'button', class: 'btn btn-sm btn-primary cs-access-go' }, O.icon('start', 12), el('span', { text: O.t('acc.continue') }));
          c.addEventListener('click', () => {
            d.continued = true;
            if (raw) raw.continued = true;
            paint();
            o.onContinue(d, state);
          });
          card.append(el('div', { class: 'cs-access-actions' }, c));
        }
      }
    };
    paint();
    if (d.requestId) cards.set(d.requestId, paint);
    return card;
  }
  /** access_resolved { id, decision } — decided in another tab / by the CLI */
  function resolved(r) {
    const id = r && (r.id || r.requestId);
    if (!id || !r.decision) return;
    decided.set(id, r.decision);
    const p = cards.get(id);
    if (p) p();
    load(true);
  }
  async function decide(d, decision, card, paint, o) {
    const btns = card.querySelectorAll('button');
    btns.forEach((b) => (b.disabled = true));
    const err = card.querySelector('.cs-access-err');
    try {
      if (d.requestId && source && source.post) {
        try {
          const r = await source.post('/api/access/' + encodeURIComponent(d.requestId), { decision });
          if (r && r.folders) {
            data = norm(r.folders);
            render();
            emit();
          }
        } catch (e) {
          // expired (server restarted) → approving = adding the folder directly; a deny needs nothing
          const missing = e && (e.status === 404 || e.code === 'unknown_request');
          if (!missing) throw e;
          if (decision !== 'deny') await patch({ path: d.path, mode: decision });
        }
      } else if (decision !== 'deny') await patch({ path: d.path, mode: decision });
      decided.set(d.requestId, decision);
      if (!data) load(true);
      paint();
      const focusTo = card.querySelector('.cs-access-go') || card;
      if (focusTo === card) card.tabIndex = -1;
      focusTo.focus();
      if (o.onDecided) o.onDecided(d, decision);
    } catch (e) {
      btns.forEach((b) => (b.disabled = false));
      if (err) {
        err.textContent = O.t('acc.fail', { msg: errText(e) });
        err.hidden = false;
      }
    }
  }

  /* ---------------- file card (⬇ download + Save to…) ---------------- */
  const EXT_KIND = { pdf: 'doc', doc: 'doc', docx: 'doc', md: 'doc', txt: 'doc', rtf: 'doc', xls: 'sheet', xlsx: 'sheet', csv: 'sheet', tsv: 'sheet', ppt: 'slide', pptx: 'slide', key: 'slide', zip: 'zip', gz: 'zip', tar: 'zip', png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', svg: 'image', js: 'code', mjs: 'code', ts: 'code', py: 'code', json: 'code', html: 'code', css: 'code', sh: 'code' };
  const extOf = (name) => {
    const m = /\.([A-Za-z0-9]{1,6})$/.exec(String(name || ''));
    return m ? m[1].toLowerCase() : '';
  };
  function fileBadge(name, size) {
    const ext = extOf(name);
    return el('span', { class: 'fi-badge' + (size === 'sm' ? ' sm' : ''), dataset: { kind: EXT_KIND[ext] || 'file' }, 'aria-hidden': 'true' },
      el('span', { class: 'fi-ext', text: (ext || 'file').slice(0, 4).toUpperCase() }));
  }
  /** a small read-only chip (user bubble attachments) */
  function chip(f) {
    const name = f.name || baseName(f.path) || 'file';
    return el('span', { class: 'fi-chip', title: name }, fileBadge(name, 'sm'),
      el('span', { class: 'fi-chip-name', text: name }),
      f.bytes != null ? el('span', { class: 'fi-chip-size', text: O.fmtBytes(f.bytes) }) : null);
  }
  async function downloadUrl(f) {
    if (f.downloadUrl || f.url) return f.downloadUrl || f.url;
    if (!source || !source.sign) return null;
    try {
      const r = await source.sign([{ file: f.path }]);
      const it = r && Array.isArray(r.items) ? r.items[0] : null;
      f.signError = it && it.error ? it.code || it.error : null; // round 12: 'too_big' is shown as such
      return it && (it.downloadUrl || it.url) ? (f.downloadUrl = it.downloadUrl || it.url) : null;
    } catch (e) {
      return null;
    }
  }
  /** the ⬇ / Save-to row; f = { path, name?, bytes?, url?|downloadUrl? } — used under file and image cards */
  function fileActions(f) {
    const name = f.name || baseName(f.path) || 'file';
    const row = el('div', { class: 'fi-actions' });
    const status = el('p', { class: 'fi-status', role: 'status' });
    const dl = el('a', { class: 'btn btn-sm fi-dl', href: f.downloadUrl || f.url || '#', download: name, rel: 'noopener', 'aria-label': O.t('fi.downloadAria', { name }) },
      O.icon('download', 14), el('span', { text: O.t('fi.download') }));
    dl.addEventListener('click', async (e) => {
      if (dl.getAttribute('href') !== '#') return;
      e.preventDefault();
      const url = await downloadUrl(f);
      if (!url) {
        status.textContent = O.t(f.signError === 'too_big' ? 'fi.dlTooBig' : 'fi.dlFail');
        status.dataset.kind = 'error';
        return;
      }
      dl.href = url;
      dl.click();
    });
    row.append(dl);
    const saveBox = el('div', { class: 'fi-save' });
    const paintSave = () => {
      O.clear(saveBox);
      const ws = writeFolders();
      if (!ws.length) {
        const add = el('button', { type: 'button', class: 'link-btn fi-add' }, el('span', { text: O.t('fi.noWrite') }));
        add.addEventListener('click', () => open(add));
        saveBox.append(add);
        return;
      }
      const id = 'fiTo' + Math.random().toString(36).slice(2, 8);
      const sel = el('select', { id, class: 'fi-to', 'aria-label': O.t('fi.saveToAria', { name }) },
        ...ws.map((w) => el('option', { value: w.path, text: show(w) })));
      if (f.savedTo && ws.some((w) => w.path === f.savedToDir)) sel.value = f.savedToDir;
      const go = el('button', { type: 'button', class: 'btn btn-sm fi-save-go' }, O.icon('folder', 14), el('span', { text: O.t('fi.save') }));
      go.addEventListener('click', async () => {
        go.disabled = true;
        status.textContent = O.t('fi.saving');
        delete status.dataset.kind;
        try {
          const r = await source.post('/api/files/save', { path: f.path, folder: sel.value });
          const to = r && r.savedTo;
          f.savedToDir = sel.value;
          f.savedTo = (to && typeof to === 'object' ? to.display || to.path : to) || sel.value + '/' + name;
          status.textContent = O.t('fi.saved', { path: f.savedTo });
          status.dataset.kind = 'ok';
        } catch (err) {
          status.textContent = O.t('fi.saveFail', { msg: errText(err) });
          status.dataset.kind = 'error';
        } finally {
          go.disabled = false;
        }
      });
      saveBox.append(el('label', { class: 'fi-to-label', for: id, text: O.t('fi.saveTo') }), sel, go);
    };
    paintSave();
    // follow folder changes while this card is on screen (a re-rendered transcript builds new cards)
    const follow = () => {
      if (!row.isConnected) listeners.delete(follow);
      else paintSave();
    };
    listeners.add(follow);
    row.append(saveBox);
    if (f.savedTo) {
      status.textContent = O.t('fi.saved', { path: f.savedTo });
      status.dataset.kind = 'ok';
    }
    return el('div', { class: 'fi-foot' }, row, status);
  }
  /** a whole file card: f = { path, display?, name?, bytes?, ext?, action?: 'created'|'edited', url? } */
  function fileCard(f, role) {
    const name = f.name || baseName(f.path) || 'file';
    if (!f.op && f.action) f.op = f.action;
    const meta = [f.bytes != null ? O.fmtBytes(f.bytes) : '', f.op === 'edited' ? O.t('fi.edited') : O.t('fi.created')].filter(Boolean).join(' · ');
    return el('div', { class: 'cs-file' },
      el('p', { class: 'cs-media-from' }, O.icon('copy', 12), el('span', { text: O.t('fi.from', { name: O.roleName(role) }) })),
      el('div', { class: 'cs-file-body' }, fileBadge(name),
        el('span', { class: 'cs-file-meta' },
          el('strong', { class: 'cs-file-name', text: name, title: name }),
          el('span', { class: 'cs-file-sub', text: meta }),
          f.path ? el('code', { class: 'cs-file-path', text: f.display || f.path, title: f.path }) : null)),
      fileActions(f));
  }

  O.Folders = {
    init() {
      if (!$('foldersDialog')) return;
      O.clear($('foldersBtn').querySelector('.folder-icon')).append(O.icon('folder', 18));
      O.clear($('foPdpa').querySelector('.pdpa-icon')).append(O.icon('shield', 12));
      $('foldersBtn').addEventListener('click', () => open($('foldersBtn')));
      $('foClose').addEventListener('click', close);
      $('foDone').addEventListener('click', close);
      $('foAdd').addEventListener('submit', add);
      $('foVscode').addEventListener('change', paintVsHelp);
      $('foPath').addEventListener('input', () => {
        if ($('foPath').getAttribute('aria-invalid') === 'true') pathInvalid('');
      });
      $('foPath').addEventListener('blur', () => liveCheck());
      dlg().addEventListener('close', () => {
        if (opener && document.body.contains(opener)) opener.focus();
        opener = null;
      });
      render();
    },
    setSource(s) {
      source = s;
      data = null;
      loadError = '';
      decided.clear();
      load(true);
    },
    load,
    fromState,
    resolved,
    open,
    close,
    relocalize: render,
    onChange: (fn) => listeners.add(fn),
    writeFolders,
    accessCard,
    fileCard,
    fileActions,
    chip,
    fileBadge,
    precheck,
    isImage: (f) => /^image\/(png|jpeg|webp|gif)$/.test((f && (f.mime || f.type)) || '') || ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(extOf(f && (f.name || f.path))),
  };
})();

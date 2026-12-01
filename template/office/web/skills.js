/* Agent Office — "/" skill suggestions in the Office Console input (combobox + listbox, ARIA 1.2 pattern).
 * Opens when the input starts with "/" and the caret is still in the command word. Filter as you type,
 * ↑/↓ move, Tab/Enter insert, Esc closes, mouse click inserts. A skill the selected engine lacks (or
 * one marked user-invocable: false) stays visible but disabled, with the reason as text + tooltip.
 * Data: GET /api/skills → [{ name, description, engines, userInvocable }]. */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});
  const el = O.el;

  O.SkillSuggest = function (opts) {
    const input = opts.input;
    const list = opts.list;
    const status = opts.status;
    let skills = null; // null = not loaded
    let loadState = 'idle'; // idle | loading | ok | fail
    let items = [];
    let active = -1;
    let open = false;
    let dismissed = null; // the input value Esc was pressed on

    const engine = () => opts.engine();
    const query = () => {
      const v = input.value;
      const m = /^\/([A-Za-z0-9._-]*)$/.exec(v.slice(0, input.selectionEnd));
      return m && !/\s/.test(v.slice(0, input.selectionEnd)) && !/^\/\S*\s/.test(v) ? m[1] : null;
    };
    const why = (s) => (!s.userInvocable ? O.t('sk.notInvocable') : !s.engines.includes(engine()) ? O.t('sk.engineMissing', { engine: O.engineLabel(engine()) }) : '');
    const optId = (i) => 'cs-skill-opt-' + i;

    async function load(force) {
      if (loadState === 'loading' || (loadState === 'ok' && !force)) return;
      loadState = 'loading';
      if (open) render();
      try {
        const r = await opts.load();
        skills = (Array.isArray(r) ? r : (r && r.skills) || []).filter((s) => s && typeof s.name === 'string');
        loadState = 'ok';
      } catch (e) {
        skills = [];
        loadState = 'fail';
      }
      if (open || query() != null) update();
    }

    function filter(q) {
      const ql = q.toLowerCase();
      const scored = [];
      for (const s of skills || []) {
        const n = s.name.toLowerCase();
        const d = String(s.description || '').toLowerCase();
        const score = !ql || n.startsWith(ql) ? 0 : n.includes(ql) ? 1 : ql.length > 1 && d.includes(ql) ? 2 : -1;
        if (score >= 0) scored.push({ s, score, off: why(s) ? 1 : 0 });
      }
      scored.sort((a, b) => a.score - b.score || a.off - b.off || (a.s.name < b.s.name ? -1 : 1));
      return scored.map((x) => x.s);
    }

    function setOpen(v) {
      open = v;
      list.hidden = !v;
      input.setAttribute('aria-expanded', String(v));
      if (!v) {
        active = -1;
        input.removeAttribute('aria-activedescendant');
      }
    }

    function render() {
      O.clear(list);
      const q = query() || '';
      list.append(el('li', { class: 'sk-head', role: 'presentation' },
        el('span', { class: 'sk-head-title', text: O.t('sk.head') }), el('span', { class: 'sk-head-keys', 'aria-hidden': 'true', text: O.t('sk.keys') })));
      if (loadState === 'loading' || loadState === 'idle') {
        list.append(el('li', { class: 'sk-msg', role: 'presentation', text: O.t('sk.loading') }));
        return;
      }
      if (loadState === 'fail') {
        list.append(el('li', { class: 'sk-msg sk-msg-err', role: 'presentation', text: O.t('sk.loadFail') }));
        return;
      }
      if (!items.length) {
        list.append(el('li', { class: 'sk-msg', role: 'presentation', text: (skills || []).length ? O.t('sk.none', { q }) : O.t('sk.noneAll') }));
        return;
      }
      items.forEach((s, i) => {
        const reason = why(s);
        const li = el('li', {
          id: optId(i), role: 'option', class: 'sk-opt',
          'aria-selected': String(i === active), 'aria-disabled': reason ? 'true' : null, title: reason || null,
        },
        el('span', { class: 'sk-line' },
          el('span', { class: 'sk-name', text: '/' + s.name }),
          el('span', { class: 'sk-badges' }, ...['claude', 'codex'].filter((e) => s.engines.includes(e)).map((e) => el('span', { class: 'engine-chip sm', dataset: { engine: e }, text: O.engineLabel(e) })))),
        s.description ? el('span', { class: 'sk-desc', text: s.description }) : null,
        reason ? el('span', { class: 'sk-why', text: reason }) : null);
        // pointerdown keeps focus in the textarea (click would blur it first)
        li.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          if (reason) {
            active = i;
            render();
            announce(reason);
            return;
          }
          accept(i);
        });
        li.addEventListener('pointermove', () => {
          if (active !== i) {
            active = i;
            paintActive();
          }
        });
        list.append(li);
      });
      paintActive();
    }
    function paintActive() {
      list.querySelectorAll('[role="option"]').forEach((n, i) => n.setAttribute('aria-selected', String(i === active)));
      if (active >= 0) {
        input.setAttribute('aria-activedescendant', optId(active));
        const n = document.getElementById(optId(active));
        if (n) n.scrollIntoView({ block: 'nearest' });
      } else input.removeAttribute('aria-activedescendant');
    }
    let announceTimer = 0;
    function announce(text) {
      clearTimeout(announceTimer);
      announceTimer = setTimeout(() => {
        status.textContent = text;
      }, 150);
    }

    function update() {
      const q = query();
      if (q == null || input.value === dismissed) {
        if (q == null) dismissed = null;
        setOpen(false);
        return;
      }
      if (loadState === 'idle') load();
      items = loadState === 'ok' ? filter(q).slice(0, 50) : [];
      const prev = active >= 0 && items[active] ? items[active].name : null;
      active = prev ? items.findIndex((s) => s.name === prev) : items.findIndex((s) => !why(s));
      if (active < 0 && items.length) active = 0;
      setOpen(true);
      render();
      if (loadState === 'ok') announce(items.length ? O.t('sk.count', { n: items.length }) : (skills || []).length ? O.t('sk.none', { q }) : O.t('sk.noneAll'));
    }

    function accept(i) {
      const s = items[i];
      if (!s || why(s)) return false;
      input.value = '/' + s.name + ' ';
      input.setSelectionRange(input.value.length, input.value.length);
      setOpen(false);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
      return true;
    }

    function move(d) {
      if (!items.length) return;
      active = (active + d + items.length) % items.length;
      paintActive();
      const s = items[active];
      announce('/' + s.name + (why(s) ? ' — ' + O.t('sk.unavailable') : ''));
    }

    /** returns true when the key was handled here (the console must not also act on it) */
    function onKeyDown(e) {
      if (!open || e.isComposing) return false;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        move(e.key === 'ArrowDown' ? 1 : -1);
        return true;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation(); // Esc closes the popup, not the console
        dismissed = input.value;
        setOpen(false);
        return true;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) {
        if (!items.length || active < 0) return false; // nothing to insert → normal Enter / Tab
        const s = items[active];
        e.preventDefault();
        if (why(s)) announce(why(s));
        else accept(active);
        return true;
      }
      return false;
    }

    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-controls', list.id);
    input.setAttribute('aria-multiline', 'true');
    input.addEventListener('input', update);
    input.addEventListener('click', update);
    input.addEventListener('keyup', (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') update();
    });
    input.addEventListener('blur', () => setTimeout(() => {
      if (document.activeElement !== input) setOpen(false);
    }, 0));
    setOpen(false);

    return {
      onKeyDown,
      isOpen: () => open,
      /** engine switched / language switched: re-evaluate disabled reasons */
      refresh() {
        if (open) update();
      },
      /** new data source (live ↔ mock): reload on next use */
      reset() {
        skills = null;
        loadState = 'idle';
        setOpen(false);
      },
      load,
      /** for the send path: { name, ok } when the message starts with "/known-skill" */
      match(text) {
        const m = /^\/([A-Za-z0-9][A-Za-z0-9._-]*)(?:\s|$)/.exec(String(text || '').trim());
        if (!m || !skills) return null;
        const s = skills.find((x) => x.name === m[1]);
        return s ? { name: s.name, ok: !why(s) } : null;
      },
    };
  };
})();

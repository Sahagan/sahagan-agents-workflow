/* Agent Office — live data source (contract: GET /api/state + SSE /api/events). */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});

  /* ---------- token: ?token= → sessionStorage (never localStorage) ---------- */
  const session = O.safeStorage('sessionStorage');
  const TOKEN_KEY = 'office.token';
  /* ---------- r19: office mode (viewer = read-only, the default; console = legacy control) ---------- */
  const docEl = () => (typeof document !== 'undefined' && document.documentElement) || null;
  let mode = typeof document !== 'undefined' && document.querySelector && document.querySelector('meta[name="office-mode"]') ? 'viewer' : null;
  O.isViewer = () => mode !== 'console';
  O.setMode = function (m) {
    const next = m === 'console' ? 'console' : 'viewer';
    const de = docEl();
    if (next === mode && (!de || de.dataset.mode === next)) return;
    mode = next;
    if (de) de.dataset.mode = next;
  };
  if (mode && docEl()) docEl().dataset.mode = mode;

  O.captureToken = function () {
    try {
      const url = new URL(window.location.href);
      const t = url.searchParams.get('token');
      // fallback: server-injected <meta name="office-token"> (same-origin only)
      const meta = document.querySelector('meta[name="office-token"]');
      // v1.7.1: the meta is always THIS server's current token → it wins over an older one kept in sessionStorage
      // (a reload after `aw office --rotate-token` recovers the tab)
      if (!t && meta && meta.content) session.set(TOKEN_KEY, meta.content);
      if (t) {
        session.set(TOKEN_KEY, t);
        url.searchParams.delete('token'); // keep it out of history / screenshots
        window.history.replaceState(null, '', url.pathname + (url.search ? url.search : '') + url.hash);
      }
    } catch (e) { /* ignore */ }
  };
  O.getToken = () => session.get(TOKEN_KEY);
  /** v1.7.1: a 403 "wrong X-Office-Token" while the tab HAS a token = the office restarted with a new token (rotate).
   *  → an Error with code STALE_TOKEN and a clear TH/EN message (the console shows it as is; the draft stays). */
  O.isStaleToken = (status, msg) => status === 403 && !!O.getToken() && /X-Office-Token/i.test(String(msg || ''));
  O.staleTokenError = (status) => Object.assign(new Error(O.t('err.staleToken')), { status: status || 403, code: 'STALE_TOKEN' });

  O.createLiveSource = function () {
    let h = null;
    let es = null;
    let retryTimer = 0;
    let backoff = 1000;
    let stopped = false;
    // r17c: chat_media listeners (the console's open chat) — idle-chat images ride THIS stream, no extra EventSource
    const mediaFns = new Set();
    // r19: the transcript reader rides THIS stream too (`hello` → this tab's client id; `transcript` → new items)
    const transcriptFns = new Set();
    let clientId = null;
    const helloFns = new Set();

    function parse(data) {
      try {
        return JSON.parse(data);
      } catch (e) {
        return null;
      }
    }
    function onState(ev) {
      const s = parse(ev.data);
      if (s && h) h.onState(s);
    }
    function onEvt(ev) {
      const e = parse(ev.data);
      if (e && h) h.onEvent(e);
    }
    function onChatMedia(ev) {
      const d = parse(ev.data);
      if (d && d.chatId) mediaFns.forEach((fn) => fn(d));
    }
    function onHello(ev) {
      const d = parse(ev.data);
      clientId = d && typeof d.client === 'string' ? d.client : null;
      helloFns.forEach((fn) => fn(clientId));
    }
    function onTranscript(ev) {
      const d = parse(ev.data);
      if (d && d.key) transcriptFns.forEach((fn) => fn(d));
    }
    function onOpen() {
      backoff = 1000;
      if (h) h.onStatus('live');
    }
    function onError() {
      if (!h) return;
      if (es && es.readyState === EventSource.CLOSED) {
        // browser gave up: tear down fully, then reconnect with backoff
        teardown();
        h.onStatus('offline');
        clearTimeout(retryTimer);
        retryTimer = setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, 15000);
      } else h.onStatus('reconnecting');
    }
    function teardown() {
      if (!es) return;
      es.removeEventListener('state', onState);
      es.removeEventListener('evt', onEvt);
      es.removeEventListener('chat_media', onChatMedia);
      es.removeEventListener('hello', onHello);
      es.removeEventListener('transcript', onTranscript);
      clientId = null;
      es.removeEventListener('open', onOpen);
      es.removeEventListener('error', onError);
      es.close();
      es = null;
    }
    function connect() {
      if (stopped) return;
      teardown(); // never keep two EventSources alive
      // the token (when the tab has one) lets the server send chat_media (paths + signed URLs) on this stream too
      const token = O.getToken();
      es = new EventSource('/api/events' + (token ? '?token=' + encodeURIComponent(token) : ''));
      es.addEventListener('state', onState);
      es.addEventListener('evt', onEvt);
      es.addEventListener('chat_media', onChatMedia);
      es.addEventListener('hello', onHello);
      es.addEventListener('transcript', onTranscript);
      es.addEventListener('open', onOpen);
      es.addEventListener('error', onError);
    }

    return {
      mode: 'live',
      async start(handlers) {
        h = handlers;
        const ctl = new AbortController();
        const to = setTimeout(() => ctl.abort(), 4000);
        try {
          const res = await fetch('/api/state', { cache: 'no-store', signal: ctl.signal, headers: { Accept: 'application/json' } });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const ct = res.headers.get('content-type') || '';
          if (!ct.includes('json')) throw new Error('not json');
          h.onState(await res.json());
        } finally {
          clearTimeout(to);
        }
        h.onStatus('connecting');
        connect();
        window.addEventListener('pagehide', () => this.stop(), { once: true });
      },
      stop() {
        stopped = true;
        clearTimeout(retryTimer);
        teardown();
      },
      /** r19: transcript reader — this tab's SSE client id (null until the stream says hello) + listeners */
      clientId: () => clientId,
      onHello(fn) {
        helloFns.add(fn);
        return () => helloFns.delete(fn);
      },
      onTranscript(fn) {
        transcriptFns.add(fn);
        return () => transcriptFns.delete(fn);
      },
      /** r17c: a chat's produced image {chatId, eid, path, url, kind, bytes, source?} from /api/events. Returns off(). */
      onChatMedia(fn) {
        mediaFns.add(fn);
        return () => mediaFns.delete(fn);
      },
      /** PATCH (session rename) — same token + error rules as post */
      patch(path, body) {
        return this.post(path, body, 'PATCH');
      },
      /** DELETE with a JSON body (round 14: remove a folder) — same token + error rules as post */
      del(path, body) {
        return this.post(path, body, 'DELETE');
      },
      async post(path, body, method) {
        const token = O.getToken();
        if (!token) {
          const err = new Error(O.t('err.noToken'));
          err.code = 'NO_TOKEN';
          throw err;
        }
        const res = await fetch(path, {
          method: method || 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Office-Token': token },
          body: JSON.stringify(body),
        });
        let j = null;
        try {
          j = await res.json();
        } catch (e) {
          j = null;
        }
        if (!res.ok || (j && j.ok === false)) {
          const msg = (j && (j.error || j.message)) || (res.status === 401 || res.status === 403 ? O.t('err.badToken') : 'HTTP ' + res.status);
          if (O.isStaleToken(res.status, msg)) throw O.staleTokenError(res.status);
          throw Object.assign(new Error(msg), { status: res.status, code: j && j.code, body: j });
        }
        return j || { ok: true };
      },
      /** fire-and-forget POST that survives the tab closing (session pause) */
      keepalive(path, body) {
        const token = O.getToken();
        if (!token) return;
        try {
          fetch(path, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-Office-Token': token }, body: JSON.stringify(body || {}) }).catch(() => {});
        } catch (e) { /* ignore */ }
      },
      /** private GETs (/api/chats, /api/workspace) — token in the header */
      async getJSON(path) {
        const token = O.getToken();
        if (!token) throw Object.assign(new Error(O.t('err.noTokenShort')), { code: 'NO_TOKEN' });
        const res = await fetch(path, { cache: 'no-store', headers: { Accept: 'application/json', 'X-Office-Token': token } });
        const j = await res.json().catch(() => null);
        if (!res.ok && O.isStaleToken(res.status, j && j.error)) throw O.staleTokenError(res.status);
        if (!res.ok || !j) throw Object.assign(new Error((j && j.error) || 'HTTP ' + res.status), { status: res.status });
        return j;
      },
      /** POST /api/uploads — raw bytes (not multipart), any file type since round 11.
       *  Resolves { id, url?, name, mime, bytes, kind?: 'image'|'file', path?, w?, h? }. */
      async upload(file) {
        const token = O.getToken();
        if (!token) throw Object.assign(new Error(O.t('err.noTokenShort')), { code: 'NO_TOKEN' });
        let res;
        try {
          res = await fetch('/api/uploads', {
            method: 'POST',
            headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Office-Token': token, 'X-File-Name': encodeURIComponent(file.name || 'file') },
            body: file,
          });
        } catch (e) {
          // a 413 may close the connection before the browser sees the status
          throw Object.assign(new Error(O.t('err.streamLost')), { code: 'NETWORK' });
        }
        const j = await res.json().catch(() => null);
        if (!res.ok && O.isStaleToken(res.status, j && j.error)) throw O.staleTokenError(res.status);
        if (!res.ok || !j || j.ok === false) throw Object.assign(new Error((j && j.error) || 'HTTP ' + res.status), { status: res.status, code: j && j.code });
        return j;
      },
      /** DELETE /api/uploads/:id (best effort) */
      async deleteUpload(id) {
        const token = O.getToken();
        if (!token || !id) return { ok: false };
        const res = await fetch('/api/uploads/' + encodeURIComponent(id), { method: 'DELETE', headers: { 'X-Office-Token': token } });
        return res.json().catch(() => ({ ok: false }));
      },
      /** fresh signed media URLs (they expire after 30 min / a server restart): items = [{path} | {uploadId}] */
      sign(items) {
        return this.post('/api/media/sign', { items });
      },
      /** SSE for one console turn (or several, when h.keepOpen(doneData) says so): start / delta / tool / media / access /
       *  access_mode / file / queue / error / done. Returns a close() function. */
      streamChat(chatId, h) {
        const token = O.getToken() || '';
        const es = new EventSource('/api/chat/' + encodeURIComponent(chatId) + '/stream?token=' + encodeURIComponent(token));
        let closed = false;
        const close = () => {
          if (closed) return;
          closed = true;
          es.close();
        };
        const on = (name, fn) => es.addEventListener(name, (ev) => {
          let d = null;
          try {
            d = JSON.parse(ev.data);
          } catch (e) {
            d = {};
          }
          fn(d || {});
        });
        on('start', (d) => h.start && h.start(d));
        on('delta', (d) => h.delta && h.delta(d));
        on('tool', (d) => h.tool && h.tool(d));
        on('media', (d) => h.media && h.media(d));
        // round 11: a refused path outside the allowed folders, and a file the agent created/edited
        on('access', (d) => h.access && h.access(d));
        // v1.7.0: the human switched this chat's access mode { access: standard|full, applies: now|next_turn }
        on('access_mode', (d) => h.accessMode && h.accessMode(d));
        // v1.7.0: a message sent while the chat works { id, state, text, interrupt, attachments, at }
        on('queue', (d) => h.queue && h.queue(d));
        on('access_request', (d) => h.access && h.access(d));
        on('access_resolved', (d) => h.accessResolved && h.accessResolved(d));
        on('file', (d) => h.file && h.file(d));
        // round 12: owner-approved changes — a persona draft (aw persona add --dry-run) and a protected-path file proposal
        on('proposal', (d) => h.proposal && h.proposal(d, d.kind || ''));
        on('persona_proposal', (d) => h.proposal && h.proposal(d, 'persona'));
        on('file_proposal', (d) => h.proposal && h.proposal(d, 'file'));
        on('protected_request', (d) => h.proposal && h.proposal(d, 'file'));
        // round 14: "เพิ่ม <path> เข้า workspace" — อั่งเปา proposes, only the owner approves
        on('folder_proposal', (d) => h.proposal && h.proposal(d, 'folder'));
        // `aw handoff continue --to <engine>` in a Standard session: nothing started, the owner decides
        on('handoff_proposal', (d) => h.proposal && h.proposal(d, 'handoff'));
        on('proposal_resolved', (d) => h.proposalResolved && h.proposalResolved(d));
        on('error', (d) => {
          // a server-sent `event: error` carries data; a transport error does not
          if (!(d && d.message)) return;
          if (d.fatal) {
            // the server ended the stream (unknown chat): close, or EventSource would reconnect every few seconds
            if (closed) return;
            close();
            h.error && h.error(d);
            h.done && h.done({ ok: false, status: 'error', lost: true });
            return;
          }
          h.error && h.error(d);
        });
        on('done', (d) => {
          // v1.7.0: queued messages run as the next turn on the same stream — the caller may keep it open
          if (!(h.keepOpen && h.keepOpen(d))) close();
          h.done && h.done(d);
        });
        es.onerror = () => {
          if (closed) return;
          if (es.readyState === EventSource.CLOSED) {
            closed = true;
            h.error && h.error({ message: O.t('err.streamLost') });
            h.done && h.done({ ok: false, status: 'error', lost: true });
          }
        };
        return close;
      },
    };
  };
})();

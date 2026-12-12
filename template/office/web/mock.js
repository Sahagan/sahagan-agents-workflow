/* Agent Office — mock data source. Mirrors the contract's /api/state + SSE shapes so the UI can be
 * developed/demoed without the server. All data here is synthetic (no personal data). Text comes from
 * i18n.js (mk.*) in the current language; app.js restarts the mock on a language switch.
 *
 * Round 8 story (contract E): the office starts EMPTY → a new session (อั่งเปา walks in, runs session-start)
 * → อั่งเปา delegates → พายุ (Claude subagent, + a fan-out clone), ใต้ฝุ่น (Codex via aw spawn) and ขนม
 * (a user-made persona: generated cat, hot desk → living room) walk in, work, carry their report to อั่งเปา,
 * nap on the sofa, then walk out. The demo auto-starts a session after a few seconds unless you start one.
 *
 * Test hooks (mock only):
 *   ?scene=empty        stay empty (no auto start)
 *   ?scene=sleeping     two paused sessions (อั่งเปา asleep) + one ended session in History
 *   ?scene=delegation   an active session that delegates right away (teammates walking in)
 *   ?scene=working      the team already at work (drawer / follow screenshots)
 *   ?scene=two          two open sessions (Claude with its team at work + a quiet Codex one)
 *   ?scene=new-persona round 12: ขนม is not in the roster yet — ask อั่งเปา "สร้าง persona ใหม่ชื่อ ขนม เป็น Data Analyst"
 *   ?scene=add-folder  round 14: quiet office — ask อั่งเปา "เพิ่ม ~/Projects/report-site เข้า workspace" → folder proposal card
 *                      (a path with "nope"/"missing" → not found; "~/.ssh" etc. → blocked; "site|repo|app" → a Git repo on main)
 *                       (persona card → Create → the cat walks in); "settings"/"hook" or "spawn" → a protected-file card
 *   ?scene=roam         round 10: cats sit in the room of their TASK TYPE — โบนัส ×2 at the Library desks, พายุ ×2
 *                       researching on its visitor seats (พายุ #1 re-seats from its dev desk with a laptop at ~12 s),
 *                       ใต้ฝุ่น reviewing in QA, ติ่มซำ designing, and ขนม (asked last) overflowing to the living room.
 *   ?scene=boss&n=1..6  r19 viewer: n open อั่งเปา sessions from VS Code / CLI / Office / Codex (one paused) in the
 *                       multi-desk boss room (&bossSeats=1..6, default 4 — beyond it they overflow to the living room)
 *   ?scene=crowd        r19 viewer: 3 sessions + 16 cats (Claude + Codex, native + wrapper children, every state) —
 *                       the "All cats" monitor with a long list
 *   ?scene=report       r19 viewer: พายุ finishes at ~3 s and carries its report straight to its อั่งเปา, then naps
 *   ?scene=world        r20 office world QA (use with ?world=s|m|l): every interaction at once — workers at the
 *                       dual desks / easel / reading table / QA bench, idle teammates on beds / bench / cooler / cat
 *                       tree, an orchestrator dozing (&dozeAfter=s, &bedAfter=min → his office bed), พายุ hands in a
 *                       report at &reportAt=ms (default 6000); &n=1..6 sessions, &cats=N extra teammates (perf)
 *   ?mockNap=<ms>       nap time before finished teammates walk out (default 25000)
 *   ?uiLang=th|en       simulate the server's ui.lang (default th)
 *   ?mockFont=1         simulate ui.font → /fonts/custom.ttf (served only by a local test harness)
 *   ?mockLimits=claude:hit,codex:warn   freeze limits at these levels
 * Media (R7): uploads stay in this tab (blob: URLs); a chat that mentions an image / รูป / banner, or any chat
 * with Timsum, "produces" a canvas-drawn PNG (web/media.js synth) — no external assets. */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});

  O.createMockSource = function () {
    const q = new URLSearchParams(window.location.search);
    const SCENE = q.get('scene') || '';
    const UI_LANG = q.get('uiLang') === 'en' ? 'en' : 'th';
    const NAP = Math.max(3000, Number(q.get('mockNap')) || 25000);
    const R19 = ['boss', 'crowd', 'report', 'world'].includes(SCENE);
    const BOSS_SEATS = Math.max(1, Math.min(6, Number(q.get('bossSeats')) || 4));
    const mediaFns = new Set(); // r17c: chat_media listeners (idle-chat images)
    const MOCK_FONT = q.get('mockFont') === '1' ? { family: 'OfficeCustom', name: 'Mock Custom', url: '/fonts/custom.ttf', format: 'truetype' } : null;
    const frozen = (() => {
      const raw = q.get('mockLimits');
      if (!raw) return null;
      const out = {};
      for (const part of raw.split(',')) {
        const [eng, lv] = part.split(':');
        if ((eng === 'claude' || eng === 'codex') && ['ok', 'warn', 'hit'].includes(lv)) out[eng] = lv;
      }
      return out;
    })();
    let h = null;
    let timers = [];
    let stateTimer = 0;
    let seq = 0;
    let stopped = false;
    const st = {
      workspace: O.t('mk.workspace'),
      agents: new Map(),
      sessions: new Map(),
      limits: {},
      timeline: [],
      requests: new Map(),
      notes: O.t('mk.notes'),
      goal: O.t('mk.goal'),
      files: new Set(),
      done: [],
      handoffAt: new Date().toISOString(),
      budget: [],
      chats: new Map(),
    };
    const PERM = (ro, extra) => {
      const tools = (ro ? 'Read,Glob,Grep' : 'Read,Glob,Grep,Edit,Write') + (extra || '');
      return { access: ro ? 'readonly' : 'write', claudeTools: tools, claudePermissionMode: 'dontAsk', codexSandbox: ro ? 'read-only' : 'workspace-write' };
    };
    // roster (contract D): the 5 built-ins + one user-made persona file (persona/data-analyst.md → ขนม)
    const ROLES = [
      ['angpao', 'อั่งเปา', 'Angpao', 'Orchestrator', 'write', 'head'],
      ['phayu', 'พายุ', 'Phayu', 'Dev Lead', 'write', 'dev'],
      ['taifoon', 'ใต้ฝุ่น', 'Taifoon', 'QA Lead', 'readonly', 'qa'],
      ['timsum', 'ติ่มซำ', 'Timsum', 'UX/UI Designer', 'write', 'design'],
      ['bonus', 'โบนัส', 'Bonus', 'Research Specialist', 'write', 'research'],
      ['kanom', 'ขนม', 'Khanom', O.t('mk.job.kanom'), 'readonly', 'hotdesk'],
    ].map(([id, name, en, job, access, room]) => {
      const extra = id === 'bonus' ? ',WebSearch,WebFetch' : id === 'angpao' ? ',Agent,Bash(aw persona:*)' : '';
      const plan = Object.assign(PERM(true, id === 'bonus' ? extra : ''), { claudePermissionMode: 'plan' });
      const builtin = id !== 'kanom';
      return {
        id, name, name_en: en, en, job, access, room, builtin, match: [id, name, en],
        sprite: builtin ? { kind: 'builtin', id } : { kind: 'generated', id: 'pool-orange', palette: { fur: '#e08fb4', accent: '#3a7bd5' } },
        accessory: builtin ? 'none' : 'glasses', source: builtin ? `persona/${id}.md` : 'persona/data-analyst.md',
        permissions: { work: PERM(access === 'readonly', extra), plan },
      };
    });

    // round 12: in the new-persona scene ขนม does not exist until the owner approves the draft
    if (SCENE === 'new-persona') ROLES.splice(ROLES.findIndex((r) => r.id === 'kanom'), 1);
    const iso = (ms) => new Date(Date.now() + (ms || 0)).toISOString();
    const id = () => 'evt_' + (++seq).toString(36) + Math.random().toString(36).slice(2, 6);
    const rid = (p) => p + Math.random().toString(36).slice(2, 10);
    const RUNNING = (a) => ['working', 'thinking', 'waiting', 'limited'].includes(a.status);

    function newAgent(agentId, role, engine, opts) {
      const a = Object.assign({
        agentId, role, engine, status: 'thinking', activity: '', task: '', since: iso(), startedAt: iso(), lastActivityAt: iso(), index: 1,
        sessionId: null, parentAgentId: null, via: null, feed: [], files: [], media: [], report: '', doneAt: null,
      }, opts || {});
      st.agents.set(agentId, a);
      return a;
    }
    const feed = (a, f) => {
      a.feed.push(Object.assign({ ts: iso() }, f));
      if (a.feed.length > 60) a.feed.shift();
    };

    function seed() {
      st.agents.clear();
      st.sessions.clear();
      st.requests.clear();
      st.chats.clear();
      st.timeline.length = 0;
      st.limits = {
        claude: { level: 'ok', usedPercent: 41, resetAt: iso(2 * 3600e3), source: 'stream', windows: { fiveHour: { usedPercent: 41, resetAt: iso(2 * 3600e3) }, sevenDay: { usedPercent: 29, resetAt: iso(4 * 86400e3) } } },
        codex: { level: 'ok', usedPercent: null, resetAt: null, source: 'unknown' },
      };
      if (frozen) {
        const PCT = { ok: 30, warn: 86, hit: 100 };
        for (const eng of ['claude', 'codex']) {
          const lv = frozen[eng] || 'ok';
          st.limits[eng] = { level: lv, usedPercent: PCT[lv], resetAt: lv === 'ok' ? null : iso((eng === 'claude' ? 2 : 4.5) * 3600e3), source: 'manual' };
        }
      }
      st.budget = [{ taskId: 'PROJ-12-review', used: 1, max: 4, remaining: 3, premiumUsed: 0, premiumMax: 1, premiumRemaining: 1 }];
      if (SCENE === 'sleeping') {
        const y = new Date();
        y.setDate(y.getDate() - 1);
        y.setHours(16, 20, 0, 0);
        const t = new Date();
        t.setHours(9, 5, 0, 0);
        const ended = new Date(y.getTime() - 26 * 3600e3);
        const s1 = addSession('claude', O.t('mk.ses.title1'), { state: 'paused', status: 'idle', createdAt: y.toISOString(), updatedAt: y.toISOString() });
        addSession('codex', O.t('mk.ses.title2'), { state: 'paused', status: 'idle', createdAt: t.toISOString(), updatedAt: new Date(Math.min(Date.now() - 60e3, t.getTime())).toISOString() });
        const s3 = addSession('claude', O.t('mk.ses.title3'), { state: 'ended', status: 'done', createdAt: ended.toISOString(), updatedAt: ended.toISOString(), endedAt: new Date(ended.getTime() + 3600e3).toISOString() });
        s3.team = [
          { agentId: 'phayu-old', role: 'phayu', engine: 'claude', via: 'subagent', task: O.t('mk.task.api'), report: O.t('mk.rep.api'), status: 'done' },
          { agentId: 'kanom-old', role: 'kanom', engine: 'claude', via: 'spawn', task: O.t('mk.task.data'), report: O.t('mk.rep.data'), status: 'done' },
        ];
        // the paused session's teammate naps in the living room
        newAgent('taifoon-nap', 'taifoon', 'codex', { status: 'done', sessionId: s1.sessionId, via: 'spawn', task: O.t('mk.task.review'), report: O.t('mk.rep.review'), doneAt: y.toISOString(), startedAt: y.toISOString() });
      }
      if (SCENE === 'two') {
        // two open sessions at once (round 9): a quiet Codex one from this morning + a Claude one whose team is at work
        const t = new Date();
        t.setHours(9, 5, 0, 0);
        const s2 = addSession('codex', O.t('mk.ses.title2'), { status: 'done', createdAt: t.toISOString(), updatedAt: new Date(Date.now() - 120e3).toISOString() });
        newAgent(s2.agentId, 'angpao', 'codex', { sessionId: s2.sessionId, via: 'session', status: 'idle', task: s2.title });
      }
      if (R19) seedR19();
      if (SCENE === 'delegation' || SCENE === 'working' || SCENE === 'two' || SCENE === 'roam') {
        // อั่งเปา is already at the head desk when the page opens
        const s = addSession('claude', O.t('mk.ses.title1'), { status: 'done' });
        newAgent(s.agentId, 'angpao', 'claude', { sessionId: s.sessionId, via: 'session', status: 'idle', task: s.title });
      }
    }
    /** r19 viewer scenes: sessions that run in VS Code / a terminal / the office / Codex, with their teams */
    function seedR19() {
      const SRC = ['vscode', 'cli', 'office', 'codex', 'vscode', 'cli'];
      const titles = O.t('mk.r19.titles').split('|');
      const n = SCENE === 'boss' ? Math.max(1, Math.min(6, Number(q.get('n')) || 4)) : SCENE === 'crowd' ? 3 : SCENE === 'world' ? Math.max(1, Math.min(6, Number(q.get('n')) || 2)) : 1;
      const out = [];
      for (let i = 0; i < n; i++) {
        const src = SRC[i];
        const engine = src === 'codex' ? 'codex' : 'claude';
        const paused = SCENE === 'boss' && i === 2;
        const running = !paused && (SCENE === 'crowd' || (SCENE === 'world' ? i === 0 : i % 2 === 0));
        const s = addSession(engine, titles[i % titles.length], {
          source: src, state: paused ? 'paused' : 'active', status: running ? 'running' : 'idle',
          createdAt: iso(-(i + 1) * 900e3), updatedAt: iso(-i * 60e3), lastActivityAt: iso(-i * 60e3),
        });
        newAgent(s.agentId, 'angpao', engine, {
          sessionId: s.sessionId, via: 'session', source: src, status: running ? 'working' : 'idle', since: iso(-(i + 1) * 70e3),
          activity: running ? (engine === 'codex' ? 'exec npm run lint' : 'Agent dev-lead') : '', task: s.title,
        });
        out.push(s);
      }
      const team = (s, role, engine, status, activity, extra) => newAgent((extra && extra.agentId) || `${role}-${s.sessionId.slice(5, 9)}-${Math.random().toString(36).slice(2, 5)}`, role, engine, Object.assign({
        sessionId: s.sessionId, parentAgentId: s.agentId, via: engine === 'codex' ? 'spawn' : 'subagent', status, activity, task: O.t('mk.task.api'),
        topic: O.truncate(O.t('mk.task.api'), 28), topicFull: O.t('mk.task.api'), // v1.8.2: a child's topic (server: lib/reducer.mjs)
        since: iso(-Math.round(Math.random() * 600e3)), startedAt: iso(-900e3), source: s.source,
      }, extra || {}));
      if (SCENE === 'report') {
        team(out[0], 'phayu', 'claude', 'working', 'Edit src/api/export.ts', { agentId: 'phayu-report' });
      }
      if (SCENE === 'boss' && out[0]) team(out[0], 'phayu', 'claude', 'working', 'Bash npm test');
      if (SCENE === 'world') {
        const [a] = out;
        team(a, 'phayu', 'claude', 'working', 'Edit src/api/export.ts', { agentId: 'phayu-report' });
        team(a, 'phayu', 'codex', 'working', 'apply_patch src/report.ts', { index: 2 });
        team(a, 'timsum', 'claude', 'working', 'Write web/report.css');
        team(a, 'bonus', 'codex', 'working', 'WebSearch csv export streaming');
        team(a, 'taifoon', 'claude', 'working', 'Bash node --test');
        const rest = [['kanom', 'claude'], ['taifoon', 'codex'], ['bonus', 'claude'], ['timsum', 'codex'], ['phayu', 'claude']];
        rest.forEach(([role, eng], k) => team(a, role, eng, 'done', '', { agentId: `rest-${k}`, index: k + 2, doneAt: iso(-60e3) }));
        const extra = Math.max(0, Math.min(40, Number(q.get('cats')) || 0));
        const R = ['phayu', 'taifoon', 'timsum', 'bonus'];
        for (let k = 0; k < extra; k++) team(out[k % out.length], R[k % 4], k % 2 ? 'codex' : 'claude', k % 3 === 2 ? 'done' : 'working', k % 3 === 2 ? '' : 'Edit src/x.ts', { index: 3 + Math.floor(k / 4) });
      }
      if (SCENE === 'crowd') {
        const [a, b, c] = out;
        const p1 = team(a, 'phayu', 'claude', 'working', 'Edit src/api/export.ts');
        team(a, 'phayu', 'claude', 'thinking', '', { index: 2, parentAgentId: p1.agentId, via: 'spawn' });
        team(a, 'taifoon', 'codex', 'waiting', '');
        team(a, 'timsum', 'claude', 'working', 'Write web/report.css');
        team(a, 'bonus', 'codex', 'working', 'WebSearch csv export streaming');
        team(a, 'kanom', 'claude', 'done', '', { doneAt: iso(-20e3) });
        const p2 = team(b, 'phayu', 'claude', 'error', 'exit 1', { index: 3 });
        team(b, 'taifoon', 'claude', 'working', 'Bash node --test', { index: 2, parentAgentId: p2.agentId, via: 'spawn' });
        team(b, 'bonus', 'claude', 'limited', '', { index: 2 });
        team(b, 'timsum', 'codex', 'working', 'exec pnpm build', { index: 2 });
        team(c, 'phayu', 'codex', 'working', 'apply_patch src/report.ts', { index: 4 });
        team(c, 'taifoon', 'codex', 'done', '', { index: 3, doneAt: iso(-5e3) });
        team(c, 'kanom', 'codex', 'thinking', '', { index: 2 });
      }
    }
    function addSession(engine, title, extra) {
      const chatId = rid('chat_');
      const now = iso();
      const s = Object.assign({
        sessionId: chatId, chatId, engine, mode: 'work', title, agentId: 'angpao-' + chatId.slice(5), state: 'active', status: 'running',
        createdAt: now, updatedAt: now, endedAt: null, resumedAt: null, lastError: null, pendingEnd: null,
      }, extra || {});
      st.sessions.set(chatId, s);
      st.chats.set(chatId, { chatId, sessionKey: 'ses-' + chatId.slice(5, 11), role: 'angpao', engine, mode: 'work', title, status: s.status === 'running' ? 'running' : 'done', updatedAt: s.updatedAt, cwd: 'agents-workflow', kind: 'session' });
      return s;
    }

    /* ----- events → agents (mirrors lib/reducer.mjs) ----- */
    function apply(e) {
      const d = e.detail || {};
      const a = st.agents.get(e.agentId);
      if (a) a.lastActivityAt = e.ts;
      switch (e.kind) {
        case 'session_start':
        case 'subagent_spawn': {
          const x = newAgent(e.agentId, e.role, e.engine, { task: e.summary, index: d.index || 1, sessionId: d.sessionId || null, parentAgentId: d.parentAgentId || null, via: d.via || null, ...(e.kind === 'subagent_spawn' && d.parentAgentId ? { topic: O.truncate(e.summary, 28), topicFull: e.summary } : {}) });
          feed(x, { kind: 'spawn', text: e.summary });
          break;
        }
        case 'prompt':
          if (a) {
            Object.assign(a, { status: 'thinking', activity: '' });
            if (!a.task) a.task = e.summary;
            feed(a, { kind: 'prompt', text: e.summary });
          }
          if (e.role === 'angpao') st.goal = e.summary;
          break;
        case 'tool_start':
          if (a) {
            Object.assign(a, { status: 'working', activity: [d.tool, d.file].filter(Boolean).join(' ') || e.summary });
            feed(a, { kind: 'tool', tool: d.tool, text: d.file || e.summary });
            if (d.file && !/^node |^npm |^WebSearch/.test(d.file) && !/^Web(Search|Fetch)$|^exec$/.test(d.tool || '')) {
              const i = a.files.findIndex((f) => f.path === d.file);
              const op = /Edit|Write/.test(d.tool || '') ? 'write' : i >= 0 ? a.files[i].op : 'read';
              if (i >= 0) a.files.splice(i, 1);
              a.files.push({ path: d.file, op, ts: e.ts });
            }
          }
          if (d.file && !/^Web(Search|Fetch)$/.test(d.tool || '')) st.files.add(d.file);
          break;
        case 'tool_end':
          if (a) {
            const open = [...a.feed].reverse().find((f) => f.kind === 'tool' && f.ok === undefined);
            if (open) open.ok = d.ok !== false;
          }
          break;
        case 'status':
          if (a) Object.assign(a, { status: d.status || a.status, activity: d.activity != null ? d.activity : a.activity });
          break;
        case 'error':
          if (a) {
            Object.assign(a, { status: 'error', activity: e.summary, doneAt: e.ts });
            feed(a, { kind: 'error', text: e.summary, ok: false });
          }
          break;
        case 'subagent_done':
        case 'stop':
          if (a) {
            const team = a.role !== 'angpao';
            Object.assign(a, { status: team ? 'done' : 'idle', activity: '', doneAt: team ? e.ts : null });
            if (d.report) a.report = d.report;
            feed(a, { kind: 'done', text: d.report || e.summary, ok: true });
          }
          st.done.unshift(e.summary);
          break;
        case 'media':
          if (a) {
            feed(a, { kind: 'media', text: e.summary });
            if (d.path) a.media.push({ path: d.path, bytes: d.bytes, kind: d.media || 'produced', url: d.url || null });
          }
          break;
        case 'limit':
          st.limits[e.engine] = { level: d.level, usedPercent: d.usedPercent == null ? null : d.usedPercent, resetAt: d.resetAt || null, source: d.source || 'manual' };
          if (d.level === 'hit') {
            for (const x of st.agents.values()) if (x.engine === e.engine && RUNNING(x)) Object.assign(x, { status: 'limited', activity: '' });
          } else if (d.level === 'ok') {
            for (const x of st.agents.values()) if (x.engine === e.engine && x.status === 'limited') Object.assign(x, { status: 'working' });
          }
          break;
        case 'handoff':
          st.handoffAt = e.ts;
          break;
        case 'request':
          st.requests.set(d.reqId, {
            reqId: d.reqId, fromRole: e.role, fromEngine: e.engine, toRole: d.toRole, toEngine: d.toEngine || null, media: [],
            need: d.need || null, summary: e.summary, status: d.status || 'queued', createdAt: e.ts, updatedAt: e.ts, replySummary: null,
          });
          break;
        case 'reply': {
          const r = st.requests.get(d.reqId);
          if (r) Object.assign(r, { status: d.status || 'done', updatedAt: e.ts, replySummary: e.summary });
          break;
        }
        default:
          break;
      }
      if (frozen && a && st.limits[a.engine] && st.limits[a.engine].level === 'hit' && RUNNING(a)) a.status = 'limited';
      st.timeline.unshift(e);
      if (st.timeline.length > 60) st.timeline.length = 60;
    }

    function handoffMarkdown() {
      const active = [...st.agents.values()].filter(RUNNING);
      return [
        '# Living Handoff', '', `_${O.t('mk.updated', { time: O.fmtDateTime(st.handoffAt) })}_`, '',
        '## Goal', `- ${st.goal}`, '',
        '## Current role & engine',
        ...[...st.agents.values()].slice(0, 6).map((a) => `- **${O.roleName(a.role)}** (${a.role}) → \`${a.engine}\` · ${a.status}`), '',
        '## Done so far', ...(st.done.length ? st.done.slice(0, 5).map((s) => `- ${s}`) : ['- ' + O.t('mk.noneYet')]), '',
        '## In progress', ...(active.length ? active.map((a) => `- ${O.roleName(a.role)}${a.index > 1 ? ' #' + a.index : ''}: ${a.activity || a.task}`) : ['- ' + O.t('mk.idle')]), '',
        '## Files touched', ...[...st.files].slice(-8).map((f) => `- \`${f}\``), '',
        '## Open tasks', '- [ ] PROJ-21 report export API', '- [x] PROJ-13 UI mock mode', '- [ ] ' + O.t('mk.open3'), '',
        '## Agent notes', st.notes, '',
        '## How to continue', '```', 'claude -p "/session-start"', "codex exec '$session-start'", '```',
      ].join('\n');
    }

    function sessionView(s) {
      const team = [...st.agents.values()].filter((a) => a.sessionId === s.sessionId && a.agentId !== s.agentId);
      const out = Object.assign({}, s, { teamCount: team.length, runningCount: team.filter(RUNNING).length });
      if (s.state !== 'ended') delete out.team;
      return out;
    }
    function stopInfo(a) {
      if (a.via === 'subagent') return { supported: false, reason: 'subagent' };
      if (!RUNNING(a)) return { supported: false, reason: 'not_running' };
      return { supported: true, how: 'process' };
    }
    let lastSeats = null;
    function snapshot() {
      const now = Date.now();
      // finished teammates whose nap is long over leave the record (the server keeps history; the mock trims)
      for (const a of [...st.agents.values()]) {
        if (a.doneAt && now - Date.parse(a.doneAt) > NAP + 60000 && a.agentId !== 'taifoon-nap') st.agents.delete(a.agentId);
      }
      const agents = [...st.agents.values()].map((a) => Object.assign({}, a, {
        feed: a.feed.slice(-3), filesCount: a.files.length, mediaCount: a.media.length, files: undefined, media: undefined, stop: stopInfo(a),
        continue: { supported: !RUNNING(a) && a.via !== 'subagent' },
      }));
      const sessions = [...st.sessions.values()].map(sessionView).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
      const roles = ROLES.map((r) => ({ id: r.id, room: r.room }));
      const { seats, layout } = O.assignSeats({ agents, sessions, roles, now, napMs: NAP, prev: lastSeats, bossSeats: BOSS_SEATS });
      lastSeats = seats;
      return {
        workspace: st.workspace,
        now: iso(),
        // r19: the demo is the legacy console unless ?mockMode=viewer (screenshots of the read-only office)
        mode: q.get('mockMode') === 'viewer' || (R19 && q.get('mockMode') !== 'console') ? 'viewer' : 'console',
        agents,
        sessions,
        seats,
        layout,
        limits: JSON.parse(JSON.stringify(st.limits)),
        handoff: { updatedAt: st.handoffAt, markdown: handoffMarkdown() },
        timeline: st.timeline.slice(0, 50),
        requests: [...st.requests.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 20).map((r) => Object.assign({}, r, { media: (r.media || []).slice() })),
        roles: ROLES,
        rosterWarnings: [],
        ui: { lang: UI_LANG, font: MOCK_FONT },
        budget: { limits: { maxExecutionsPerTask: 4, maxPremiumExecutionsPerTask: 1 }, tasks: st.budget.slice(0, 20), malformedLedger: false },
        chats: { running: [...st.chats.values()].filter((c) => c.status === 'running').length, max: 3 },
        // v1.7.0: agents whose running console turn has Full access (cat warning marker)
        fullAccess: { agents: [...st.chats.values()].filter((c) => c.status === 'running' && c.access === 'full').map((c) => `${c.role}-${c.engine}-${c.chatId.slice(5)}`) },
        delegation: { claude: true, codex: false },
        skills: { sessionStart: { claude: true, codex: true }, sessionEnd: { claude: true, codex: true } },
        media: { maxUploadBytes: 10 * 1024 * 1024, maxAttachments: 4, types: ['*'], imageTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] },
        proposals: { pending: [...proposals.values()].filter((x) => x.status === 'pending').length, items: [...proposals.values()].filter((x) => x.status === 'pending').map(summary).slice(0, 20) },
        folders: { extra: folders.extra.map((f) => ({ display: tilde(f.path), mode: f.mode, ok: !f.missing })), count: folders.extra.length, workspace: folders.roots.map((r) => r.name + ':' + (r.mode || 'write')).join(',') },
      };
    }

    function emit(role, engine, agentId, kind, summary, detail) {
      const a = agentId && st.agents.get(agentId);
      const e = { v: 1, ts: iso(), id: id(), engine, role, agentId, sessionId: (a && a.sessionId) || (detail && detail.sessionId) || null, kind, summary: O.truncate(summary || '', 140), detail: detail || {} };
      apply(e);
      if (h) h.onEvent(e);
      scheduleState();
      return e;
    }
    function scheduleState() {
      if (stateTimer || stopped) return;
      stateTimer = setTimeout(() => {
        stateTimer = 0;
        if (h) h.onState(snapshot());
      }, 200);
    }
    function at(ms, fn) {
      timers.push(setTimeout(() => {
        if (!stopped) fn();
      }, ms));
    }
    // the nap → walk-out transition is time-based: re-send state now and then so seats update
    function heartbeat() {
      at(3000, () => {
        scheduleState();
        heartbeat();
      });
    }

    /* ----- media (synthetic) ----- */
    const mediaStore = new Map();
    const uploads = new Map();

    /* round 11: allowed folders (synthetic paths under a made-up home) + pending access requests */
    const HOME = '/Users/you';
    const tilde = (p) => (p === HOME ? '~' : p.startsWith(HOME + '/') ? '~' + p.slice(HOME.length) : p);
    const expand = (p) => String(p || '').trim().replace(/^~(?=\/|$)/, HOME).replace(/\/+$/, '');
    const folders = {
      // round 14: the folders of the mock demo-app.code-workspace (shown in VS Code); the first one is the workflow root
      roots: [
        { name: 'agents-workflow', path: '/mock/workspace-demo-app/agents-workflow', mode: 'write', primary: true },
        { name: 'demo-app', path: '/mock/workspace-demo-app/demo-app', mode: 'write' },
      ],
      extra: q.get('mockFolders') === '0' ? [] : [
        { path: HOME + '/Desktop/exports', mode: 'write' },
        { path: HOME + '/Documents/specs', mode: 'read' },
        { path: HOME + '/Desktop/old-exports', mode: 'read', missing: true },
      ],
    };
    const accessReqs = new Map();
    // same body as the server's GET /api/folders (พายุ r11)
    // round 14 (assumed, contract-r14): ONE list — VS Code folders + office-only extra folders
    const WS_FILE = { name: 'demo-app.code-workspace', display: 'demo-app.code-workspace' };
    const disp = (p) => (p.startsWith('/mock/') ? p.replace('/mock/', '') : tilde(p));
    const folderView = () => ({
      ok: true,
      folders: [
        ...folders.roots.map((f) => ({ name: f.name, path: f.path, display: disp(f.path), access: f.primary ? 'write' : f.mode || 'write', inVSCode: true, builtin: !!f.primary, removable: !f.primary, source: 'workspace', ok: true })),
        ...folders.extra.map((f) => Object.assign({ name: f.name || f.path.split('/').pop(), path: f.path, display: tilde(f.path), access: f.mode, inVSCode: false, builtin: false, removable: true, source: 'extra', ok: !f.missing }, f.missing ? { error: 'not_found' } : {})),
      ],
      workspaceFile: q.get('mockWsFile') === '0' ? null : Object.assign({ ok: true }, WS_FILE),
      // round-11 fields (kept by the server too)
      workspace: folders.roots.map((f) => ({ name: f.name, path: f.path, display: disp(f.path), mode: 'write' })),
      extra: folders.extra.map((f) => Object.assign({ path: f.path, display: tilde(f.path), mode: f.mode, ok: !f.missing }, f.missing ? { error: 'not_found' } : {})),
      max: 20,
      enforcement: { claude: { read: true, write: true }, codex: { read: false, write: true, tmpWritable: true } },
    });
    /** the same refusals as the server (contract-r14) → error code or '' */
    function folderRefusal(path) {
      if (!path || !path.startsWith('/')) return 'bad_path';
      if (path === '/') return 'forbidden_root';
      if (path === HOME) return 'forbidden_home';
      if (/\/\./.test(path)) return 'forbidden_hidden';
      if (path.startsWith(HOME + '/Library') || /^\/(etc|bin|usr|System|Library|private)(\/|$)/.test(path)) return 'forbidden_system';
      if (path === '/mock/workspace-demo-app' || path === '/mock') return 'exposes_workspace_file';
      if (/nope|missing/i.test(path)) return 'not_found';
      return '';
    }
    const allowed = (p, mode) => {
      const x = expand(p);
      return folders.roots.some((r) => x === r.path || x.startsWith(r.path + '/')) ||
        folders.extra.some((f) => (x === f.path || x.startsWith(f.path + '/')) && (mode !== 'write' || f.mode === 'write'));
    };
    const wsChanged = () => scheduleState(); // state.folders carries the VS Code folder count → other tabs refresh
    /** PATCH /api/folders { path, mode: 'read'|'write' } adds / changes; { path, mode: null } removes */
    function folderPatch(body) {
      const fail = (code, status) => { throw Object.assign(new Error(code), { status: status || 400, code }); };
      const path = expand(body && body.path);
      const mode = body ? body.mode : undefined;
      if (!path || !path.startsWith('/')) fail('bad_path');
      const root = folders.roots.find((r) => r.path === path);
      if (mode === null) {
        if (root && root.primary) fail('workflow_root', 400);
        if (root) {
          folders.roots = folders.roots.filter((r) => r !== root);
          wsChanged();
          return folderView();
        }
        if (!folders.extra.some((f) => f.path === path)) fail('not_listed', 404);
        folders.extra = folders.extra.filter((f) => f.path !== path);
        return folderView();
      }
      if (mode !== 'read' && mode !== 'write') fail('bad_mode');
      if (root) {
        if (!root.primary) root.mode = mode;
        return folderView();
      }
      const bad = folderRefusal(path);
      if (bad) fail(bad, bad === 'not_found' ? 404 : 400);
      if (folders.roots.some((r) => path.startsWith(r.path + '/'))) fail('inside_workspace', 409);
      const name = body.name != null ? String(body.name).trim().slice(0, 60) : '';
      if (body.name != null && (!name || /[\/\\\u0000-\u001f]/.test(name))) fail('bad_name');
      const cur = folders.extra.find((f) => f.path === path);
      if (body.vscode && q.get('mockWsFile') === '0') fail('no_workspace_file');
      if (body.vscode) {
        if (folders.roots.some((r) => r.name === (name || path.split('/').pop()))) fail('name_taken', 409);
        folders.extra = folders.extra.filter((f) => f.path !== path);
        folders.roots.push({ name: name || path.split('/').pop(), path, mode });
        wsChanged();
        return folderView();
      }
      if (cur) Object.assign(cur, { mode }, name ? { name } : {});
      else if (folders.extra.length >= 20) fail('too_many', 409);
      else folders.extra.push(Object.assign({ path, mode }, name ? { name } : {}));
      return folderView();
    }
    /** a small synthetic file the agent "made" (download = a blob URL in this tab) */
    function produceFile(path, rows) {
      const text = ['term,students,avg_score', ...rows].join('\n') + '\n';
      const blob = new Blob([text], { type: 'text/csv' });
      // the server's chat SSE `file` shape (พายุ r11)
      return { path, display: 'agents-workflow/exports/' + path.split('/').pop(), name: path.split('/').pop(), bytes: blob.size, ext: 'csv', action: 'created', url: URL.createObjectURL(blob) };
    }
    async function produceImage(rel) {
      if (mediaStore.has(rel)) return mediaStore.get(rel);
      const file = O.Media ? await O.Media.synth('produced') : null;
      const m = file ? { url: URL.createObjectURL(file), bytes: file.size } : null;
      if (m) mediaStore.set(rel, m);
      return m;
    }
    function mediaEvent(role, engine, agentId, kind, bytes, via, path) {
      emit(role, engine, agentId, 'media', `🖼️ ${kind} image (.png)`, { media: kind, ext: 'png', bytes, via, path });
    }

    /* ----- the story: อั่งเปา delegates ----- */
    let round = 0;
    function delegate(ses, fast) {
      round++;
      const r = round;
      const boss = ses.agentId;
      const sid = ses.sessionId;
      const k = fast ? 0.5 : 1;
      const T = (ms) => Math.round(ms * k);
      emit('angpao', ses.engine, boss, 'prompt', O.t('mk.ses.delegate'));
      emit('angpao', ses.engine, boss, 'tool_start', 'Agent', { tool: 'Agent', file: 'phayu' });
      const P1 = `phayu-sub-${r}`;
      const P2 = `phayu-sub-${r}b`;
      const TF = `taifoon-spawn-${r}`;
      const KN = `kanom-spawn-${r}`;
      at(T(600), () => emit('phayu', 'claude', P1, 'subagent_spawn', O.t('mk.task.api'), { sessionId: sid, parentAgentId: boss, via: 'subagent', index: 1 }));
      at(T(1400), () => emit('phayu', 'claude', P2, 'subagent_spawn', O.t('mk.task.api2'), { sessionId: sid, parentAgentId: boss, via: 'subagent', index: 2 }));
      at(T(1800), () => {
        const reqId = 'req_' + String(r).padStart(3, '0');
        emit('angpao', ses.engine, boss, 'request', O.t('mk.task.review'), { reqId, toRole: 'taifoon', toEngine: 'codex', need: 'code-review', status: 'queued' });
        at(T(1200), () => {
          emit('taifoon', 'codex', TF, 'subagent_spawn', O.t('mk.task.review'), { sessionId: sid, parentAgentId: boss, via: 'spawn', reqId, index: 1 });
          const q = st.requests.get(reqId);
          if (q) q.status = 'running';
        });
        at(T(26000), () => {
          emit('taifoon', 'codex', TF, 'reply', O.t('mk.rep.review'), { reqId, toRole: 'taifoon', toEngine: 'codex', status: 'done' });
          emit('taifoon', 'codex', TF, 'subagent_done', O.t('mk.rep.review'), { reqId, report: O.t('mk.rep.review') });
        });
      });
      at(T(2600), () => emit('kanom', 'claude', KN, 'subagent_spawn', O.t('mk.task.data'), { sessionId: sid, parentAgentId: boss, via: 'spawn', index: 1 }));
      at(T(3200), () => emit('angpao', ses.engine, boss, 'status', '', { status: 'thinking', activity: '' }));
      // work
      const tools = [
        [3600, P1, 'phayu', 'claude', 'Read', 'office/lib/reducer.mjs'],
        [5200, P1, 'phayu', 'claude', 'Edit', 'office/lib/export.mjs'],
        [4400, P2, 'phayu', 'claude', 'Read', 'office/lib/export.mjs'],
        [6800, P2, 'phayu', 'claude', 'Write', 'office/test/export.test.mjs'],
        [6200, TF, 'taifoon', 'codex', 'Read', 'office/lib/export.mjs'],
        [9800, TF, 'taifoon', 'codex', 'Bash', 'git diff --stat'],
        [5000, KN, 'kanom', 'claude', 'Read', 'reports/weekly-usage.sql'],
        [8600, KN, 'kanom', 'claude', 'Bash', 'node scripts/aggregate.mjs --min-group 5'],
        [9200, P1, 'phayu', 'claude', 'Bash', 'node --test'],
        [12000, KN, 'kanom', 'claude', 'Write', 'reports/weekly-usage.md'],
        [12500, P2, 'phayu', 'claude', 'Bash', 'node --test test/export.test.mjs'],
      ];
      for (const [ms, aid, role, eng, tool, file] of tools) {
        at(T(ms), () => {
          emit(role, eng, aid, 'tool_start', `${tool} ${file}`, { tool, file });
          at(T(1400), () => emit(role, eng, aid, 'tool_end', `${tool} ${file}`, { tool, file, ok: true }));
        });
      }
      at(T(14000), async () => {
        const m = await produceImage('reports/usage-chart.png');
        if (m) mediaEvent('kanom', 'claude', KN, 'produced', m.bytes, 'spawn', 'reports/usage-chart.png');
      });
      at(T(17000), () => emit('phayu', 'claude', P2, 'subagent_done', O.t('mk.rep.api2'), { report: O.t('mk.rep.api2') }));
      at(T(21000), () => emit('phayu', 'claude', P1, 'subagent_done', O.t('mk.rep.api'), { report: O.t('mk.rep.api') }));
      at(T(23000), () => emit('angpao', ses.engine, boss, 'tool_end', 'Agent', { tool: 'Agent', ok: true }));
      at(T(31000), () => emit('kanom', 'claude', KN, 'subagent_done', O.t('mk.rep.data'), { report: O.t('mk.rep.data') }));
      at(T(33000), () => {
        emit('angpao', ses.engine, boss, 'tool_start', 'Edit projects/task-log.jsonl', { tool: 'Edit', file: 'projects/task-log.jsonl' });
        at(1500, () => emit('angpao', ses.engine, boss, 'stop', O.t('mk.ses.thanks')));
      });
      if (!frozen && r === 1) at(T(12000), () => emit('angpao', 'claude', null, 'limit', O.t('mk.claudeWarn'), { level: 'warn', usedPercent: 84, resetAt: iso(2 * 3600e3), source: 'statusline' }));
      // keep the demo alive: another round once everyone has left
      at(T(33000) + NAP + 20000, () => {
        const s = st.sessions.get(sid);
        if (s && s.state === 'active' && !SCENE) delegate(s, false);
      });
    }

    /** a session's own turn (session-start / a message / session-end), streamed to the console */
    /* ----- round 12: persona drafts + protected-path file proposals (synthetic content only) ----- */
    const proposals = new Map();
    function personaMd(p) {
      return ['---', `name: ${p.name}`, `name_en: ${p.name_en}`, `role: ${p.role}`, 'office:', `  room: ${p.room}`, `  permissions: ${p.permissions}`,
        `  sprite: ${p.sprite}`, `  accessory: ${p.accessory}`, '---', '', `# ${p.name} — ${p.role}`, '', O.t('mk.pp.body'), '',
        '## ' + O.t('mk.pp.rulesH'), '- ' + O.t('mk.pp.rule1'), '- ' + O.t('mk.pp.rule2'), '- ' + O.t('mk.pp.rule3'), '',
        '<script>alert(1)</script> ' + O.t('mk.pp.safe')].join('\n');
    }
    // the server's shapes (พายุ r12, lib/proposals.mjs): summary on the chat stream / in state, full from GET /api/proposals/:id
    const personaView = (p) => ({ id: p.id, name: p.name, nameEn: p.name_en, role: p.role, room: p.room, permissions: p.permissions, sprite: p.sprite, accessory: p.accessory, fur: null, description: p.role, agentName: `${p.name} ${p.role}`, spriteUrl: `assets/sprites/pool/${p.sprite}.png` });
    function personaFiles(p) {
      const md = personaMd(p);
      const agent = ['---', `name: ${p.name} ${p.role}`, `description: ${p.role} — ${p.name}`, 'tools: Read, Glob, Grep, WebSearch, WebFetch', '---', '', `Read persona/${p.id}.md and follow it.`].join('\n');
      return [{ rel: `persona/${p.id}.md`, op: 'create', before: null, after: md }, { rel: `.claude/agents/${p.id}.md`, op: 'create', before: null, after: agent }];
    }
    const countLines = (t) => (t ? t.split('\n').filter((x, i, a) => i < a.length - 1 || x).length : 0);
    function summary(pp) {
      return {
        id: pp.id, type: pp.type, action: pp.action, status: pp.status, source: pp.source, createdAt: pp.createdAt, resolvedAt: pp.resolvedAt || null,
        by: pp.by, target: pp.target, risk: pp.risk, error: pp.error || null,
        ...(pp.type === 'persona' ? { persona: personaView(pp.input) } : {}),
        ...(pp.type === 'folder' ? { folder: Object.assign({}, pp.input, { workspaceFile: q.get('mockWsFile') === '0' ? null : WS_FILE.name }) } : {}),
        files: pp.files.map((f) => ({ rel: f.rel, op: f.op, added: f.added != null ? f.added : countLines(f.after), removed: f.removed != null ? f.removed : f.before ? 0 : 0 })),
      };
    }
    function full(pp) {
      return Object.assign(summary(pp), { files: pp.files.map((f) => ({ rel: f.rel, op: f.op, added: f.added || countLines(f.after), removed: f.removed || 0, diff: f.diff || '', before: f.before, after: f.after })) });
    }
    function personaProposal(chatId, p) {
      return { id: rid('pp_'), type: 'persona', action: 'add', status: 'pending', source: 'cli', createdAt: iso(), by: { sessionId: chatId, chatId, role: 'angpao', engine: 'claude' },
        target: p.id, input: p, files: personaFiles(p), risk: { level: 'normal', reasons: [] } };
    }
    const SETTINGS_BEFORE = '{\n  "permissions": {\n    "allow": ["Read", "Glob", "Grep"]\n  },\n  "statusLine": { "type": "command", "command": "node office/hooks/claude-statusline.mjs" }\n}\n';
    const SETTINGS_AFTER = '{\n  "permissions": {\n    "allow": ["Read", "Glob", "Grep"]\n  },\n  "hooks": {\n    "PostToolUse": [\n      { "matcher": "Edit|Write", "hooks": [{ "type": "command", "command": "node scripts/format-on-save.mjs" }] }\n    ]\n  },\n  "statusLine": { "type": "command", "command": "node office/hooks/claude-statusline.mjs" }\n}\n';
    const SPAWN_DIFF = ['--- a/office/bin/spawn.mjs', '+++ b/office/bin/spawn.mjs', '@@ -212,7 +212,8 @@ def run_worker(task, budget):',
      '     started = time.monotonic()', '-    timeout = budget.get("timeoutSeconds", 600)', '+    # a long research task may need more time; keep the hard cap', '+    timeout = min(budget.get("timeoutSeconds", 600), 900)',
      '     proc = subprocess.Popen(cmd, cwd=root, stdout=subprocess.PIPE)', '     try:', '         out, _ = proc.communicate(timeout=timeout)'].join('\n');
    function fileProposal(chatId, which) {
      const by = { sessionId: chatId, chatId, role: 'phayu', engine: 'claude', tool: 'Edit' };
      if (which === 'settings') {
        return { id: rid('pr_'), type: 'file', action: 'modify', status: 'pending', source: 'claude_denied', createdAt: iso(), by, target: '.claude/settings.json',
          files: [{ rel: '.claude/settings.json', op: 'modify', before: SETTINGS_BEFORE, after: SETTINGS_AFTER, added: 5, removed: 0 }], risk: { level: 'high', reasons: ['hooks'] } };
      }
      return { id: rid('pr_'), type: 'file', action: 'modify', status: 'pending', source: 'claude_denied', createdAt: iso(), by, target: 'office/bin/spawn.mjs',
        files: [{ rel: 'office/bin/spawn.mjs', op: 'modify', before: 'x', after: 'y', diff: SPAWN_DIFF, added: 2, removed: 1 }], risk: { level: 'high', reasons: ['executable_code'] } };
    }
    /** round 14: "เพิ่ม <path> เข้า workspace" / "add <path> to the workspace" → อั่งเปา proposes, the owner decides */
    function folderTurn(ses, message, hh) {
      const m = /(?:เพิ่ม|add)\s+(\S+)\s+(?:เข้า|to)\s+(?:the\s+)?workspace/i.exec(message || '');
      if (!m) return null;
      const tl = [];
      const later = (ms, fn) => tl.push(setTimeout(() => !stopped && fn(), ms));
      const chat = st.chats.get(ses.chatId);
      const boss = ses.agentId;
      const path = expand(m[1]);
      const bad = folderRefusal(path);
      const name = path.split('/').filter(Boolean).pop() || path;
      const input = { path, display: tilde(path), name, exists: bad !== 'not_found', isDir: true,
        git: bad || !/site|repo|app/i.test(path) ? null : { repo: true, branch: 'main' }, vscode: true, mode: 'read' };
      const pp = { id: rid('pf_'), type: 'folder', action: 'add', status: bad ? 'invalid' : 'pending', error: bad ? { code: bad, message: bad } : null, source: 'cli', createdAt: iso(), by: { sessionId: ses.chatId, chatId: ses.chatId, role: 'angpao', engine: ses.engine },
        target: tilde(path), input, files: [], risk: { level: 'normal', reasons: [] }, blockedReason: bad && bad !== 'not_found' ? bad : bad === 'not_found' ? 'not_found' : '' };
      ses.status = 'running';
      later(150, () => {
        if (hh) hh.start && hh.start({ chatId: ses.chatId, role: 'angpao', engine: ses.engine, mode: 'work', permissions: ROLES[0].permissions.work, cwd: 'agents-workflow', attachments: 0 });
        emit('angpao', ses.engine, boss, 'prompt', 'console: ' + O.truncate(message, 60));
      });
      later(700, () => hh && hh.tool && hh.tool({ tool: 'Bash', summary: `Bash aw workspace add ${tilde(path)} --propose` }));
      later(1300, () => {
        proposals.set(pp.id, pp);
        emit('angpao', ses.engine, boss, 'proposal', `folder proposal: add ${tilde(path)}`, { proposalId: pp.id, type: 'folder', action: 'created', op: 'add', target: tilde(path), code: 'proposal_created' });
        if (hh && hh.proposal) hh.proposal(summary(pp), 'folder');
      });
      const reply = O.t(pp.blockedReason ? 'mk.fd.blocked' : 'mk.fd.reply', { path: tilde(path) });
      later(1700, () => hh && hh.delta && hh.delta({ text: reply }));
      later(2100, () => {
        ses.status = 'done';
        ses.updatedAt = iso();
        if (chat) Object.assign(chat, { status: 'done', updatedAt: iso() });
        emit('angpao', ses.engine, boss, 'stop', reply);
        if (hh) hh.done && hh.done({ ok: true, status: 'done', exitCode: 0 });
        scheduleState();
      });
      scheduleState();
      return () => tl.forEach(clearTimeout);
    }
    function proposalTurn(ses, message, hh) {
      const folder = folderTurn(ses, message, hh);
      if (folder) return folder;
      const wantsPersona = /persona|เพอร์โซนา/i.test(message || '') && !/^[/$]/.test(message || '');
      const which = /settings|hook/i.test(message || '') ? 'settings' : /spawn|scripts\//i.test(message || '') ? 'spawn' : null;
      if (!wantsPersona && !which) return null;
      const tl = [];
      const later = (ms, fn) => tl.push(setTimeout(() => !stopped && fn(), ms));
      const chat = st.chats.get(ses.chatId);
      const boss = ses.agentId;
      ses.status = 'running';
      later(150, () => {
        if (hh) hh.start && hh.start({ chatId: ses.chatId, role: 'angpao', engine: ses.engine, mode: 'work', permissions: ROLES[0].permissions.work, cwd: 'agents-workflow', attachments: 0 });
        emit('angpao', ses.engine, boss, 'prompt', 'console: ' + O.truncate(message, 60));
      });
      let pp = null;
      if (wantsPersona) {
        const p = { id: 'kanom', name: 'ขนม', name_en: 'Khanom', role: 'Data Analyst', room: 'research', permissions: 'research', sprite: 'pool-cow', accessory: 'glasses' };
        pp = personaProposal(ses.chatId, p);
        later(600, () => hh && hh.tool && hh.tool({ tool: 'Read', summary: 'Read persona/README.office.md' }));
        later(1300, () => hh && hh.tool && hh.tool({ tool: 'Bash', summary: `Bash aw persona add --id ${p.id} --name "${p.name}" --role "${p.role}" --room ${p.room} --permissions ${p.permissions} --sprite ${p.sprite} --accessory ${p.accessory}` }));
        later(2000, () => {
          proposals.set(pp.id, pp);
          emit('angpao', ses.engine, boss, 'proposal', `persona proposal: add ${p.id}`, { proposalId: pp.id, type: 'persona', action: 'created', op: 'add', target: p.id, code: 'proposal_created' });
          if (hh && hh.proposal) hh.proposal(summary(pp), '');
        });
        later(2500, () => hh && hh.delta && hh.delta({ text: O.t('mk.pp.draft') }));
      } else {
        pp = fileProposal(ses.chatId, which);
        later(600, () => hh && hh.tool && hh.tool({ tool: 'Edit', summary: 'Edit ' + pp.target }));
        later(1300, () => {
          proposals.set(pp.id, pp);
          emit('phayu', ses.engine, boss, 'proposal', `file proposal created: ${pp.target}`, { proposalId: pp.id, type: 'file', action: 'created', op: pp.action, target: pp.target, risk: pp.risk.level, byRole: 'phayu', code: 'proposal_created' });
          if (hh && hh.proposal) hh.proposal(summary(pp), '');
        });
        later(1800, () => hh && hh.delta && hh.delta({ text: O.t('mk.pp.refused', { path: pp.target }) }));
      }
      later(wantsPersona ? 2900 : 2200, () => {
        ses.status = 'done';
        ses.updatedAt = iso();
        if (chat) Object.assign(chat, { status: 'done', updatedAt: iso() });
        emit('angpao', ses.engine, boss, 'stop', wantsPersona ? O.t('mk.pp.draft') : O.t('mk.pp.refused', { path: pp.target }));
        if (hh) hh.done && hh.done({ ok: true, status: 'done', exitCode: 0 });
        scheduleState();
      });
      scheduleState();
      return () => tl.forEach(clearTimeout);
    }
    const fail = (status, code) => { throw Object.assign(new Error(code), { status, code, body: { ok: false, code } }); };
    const getProposal = (id) => proposals.get(id) || fail(404, 'unknown_proposal');
    function editProposal(id, changes) {
      const pp = getProposal(id);
      if (pp.status !== 'pending') fail(409, 'resolved');
      if (pp.type !== 'persona' || pp.action !== 'add') fail(400, 'not_editable');
      const x = changes || {};
      if (x.permissions && !['dev', 'qa', 'ux', 'research'].includes(x.permissions)) fail(400, 'bad_permissions');
      Object.assign(pp.input, { name: x.name || pp.input.name, name_en: x.nameEn || pp.input.name_en, role: x.role || pp.input.role, room: x.room || pp.input.room,
        permissions: x.permissions || pp.input.permissions, accessory: x.accessory || pp.input.accessory, sprite: x.sprite || pp.input.sprite });
      pp.files = personaFiles(pp.input);
      emit('user', null, null, 'proposal', `persona proposal edited: ${pp.target}`, { proposalId: id, type: 'persona', action: 'edited', op: 'add', target: pp.target });
      return { ok: true, proposal: full(pp) };
    }
    function decideProposal(id, body) {
      const pp = getProposal(id);
      const dec = body && body.decision;
      if (dec !== 'approve' && dec !== 'deny') fail(400, 'bad_decision');
      if (pp.status !== 'pending' && !(pp.status === 'invalid' && dec === 'deny')) fail(409, 'resolved');
      if (dec === 'approve' && pp.risk.level === 'high' && body.confirm !== 'high-risk') fail(428, 'confirm_high_risk');
      if (pp.type === 'folder' && dec === 'approve') {
        if (pp.blockedReason) fail(400, pp.blockedReason);
        if (q.get('mockWsFile') === '0') c.vscode = false;
        const c = (body && body.changes) || {};
        Object.assign(pp.input, { name: c.name || pp.input.name, vscode: c.vscode !== false, mode: c.mode === 'write' ? 'write' : 'read' });
        folderPatch({ path: pp.input.path, mode: pp.input.mode, name: pp.input.name, vscode: pp.input.vscode }); // throws the same codes as Settings
      }
      pp.status = dec === 'approve' ? 'applied' : 'denied';
      pp.resolvedAt = iso();
      let role = null;
      if (pp.type === 'persona' && dec === 'approve') {
        const p = pp.input;
        role = {
          id: p.id, name: p.name, name_en: p.name_en, en: p.name_en, job: p.role, access: p.permissions === 'qa' ? 'readonly' : 'write', room: p.room, builtin: false, match: [p.id, p.name, p.name_en],
          sprite: { kind: 'pool', id: p.sprite }, accessory: p.accessory, source: `persona/${p.id}.md`, permissions: { work: PERM(p.permissions === 'qa' || p.permissions === 'research'), plan: PERM(true) },
        };
        ROLES.push(role);
      }
      emit('user', null, null, 'proposal', `${pp.type} proposal ${pp.status}: ${pp.target}`, { proposalId: id, type: pp.type, action: pp.status, op: pp.action, target: pp.target, risk: pp.risk.level, code: 'proposal_' + pp.status, ...(role ? { personaId: role.id } : {}) });
      return { ok: true, proposal: summary(pp), applied: dec === 'approve' ? pp.files.map((f) => f.rel) : [], role };
    }
    function redraw(personaId) {
      const r = ROLES.find((x) => x.id === personaId);
      if (!r) fail(404, 'unknown_role');
      if (r.builtin) fail(400, 'builtin');
      at(2600, () => {
        r.sprite = { kind: 'generated', id: 'pool-orange', palette: { fur: '#b07c4f', accent: '#3a7bd5' } };
        emit('codex', 'codex', 'office-draw', 'proposal', `sprite installed: ${r.id}`, { type: 'sprite', action: 'applied', target: r.id, personaId: r.id, code: 'sprite_installed' });
      });
      return { ok: true, started: true, taskId: rid('task_') };
    }

    function sessionTurn(ses, message, hh) {
      const special = proposalTurn(ses, message, hh);
      if (special) return special;
      const tl = [];
      const later = (ms, fn) => tl.push(setTimeout(() => !stopped && fn(), ms));
      const chat = st.chats.get(ses.chatId);
      const boss = ses.agentId;
      const isStart = /^\/session-start\b|^\$session-start\b/.test(message || '');
      const isEnd = /^\/session-end\b|^\$session-end\b/.test(message || '');
      if (!st.agents.has(boss)) newAgent(boss, 'angpao', ses.engine, { sessionId: ses.sessionId, via: 'session', task: ses.title, status: 'thinking' });
      ses.status = 'running';
      ses.updatedAt = iso();
      if (ses.state === 'paused') Object.assign(ses, { state: 'active', resumedAt: iso() });
      if (chat) chat.status = 'running';
      const reply = isStart ? [O.t('mk.ses.start1'), O.t('mk.ses.start2')] : isEnd ? [O.t('mk.ses.endReply')] : [O.t('mk.ses.reply')];
      later(150, () => {
        if (hh) hh.start && hh.start({ chatId: ses.chatId, role: 'angpao', engine: ses.engine, mode: 'work', permissions: ROLES[0].permissions.work, cwd: 'agents-workflow', attachments: 0 });
        emit('angpao', ses.engine, boss, 'prompt', isStart ? 'session-start' : isEnd ? 'session-end' : 'console: ' + O.truncate(message, 60));
      });
      const tools = isStart ? [['Read', 'WORKFLOW.md'], ['Read', '.office/context/handoff.md']] : isEnd ? [['Edit', 'projects/task-log.jsonl'], ['Write', '.office/context/handoff.md']] : [['Read', 'projects/task-log.jsonl']];
      let t = 600;
      for (const [tool, file] of tools) {
        later(t, () => {
          if (hh) hh.tool && hh.tool({ tool, summary: `${tool} ${file}` });
          emit('angpao', ses.engine, boss, 'tool_start', `${tool} ${file}`, { tool, file });
        });
        t += 800;
      }
      for (const txt of reply) {
        later(t, () => hh && hh.delta && hh.delta({ text: txt + '\n' }));
        t += 900;
      }
      later(t, () => {
        ses.status = 'done';
        ses.updatedAt = iso();
        if (chat) Object.assign(chat, { status: 'done', updatedAt: iso() });
        emit('angpao', ses.engine, boss, 'stop', isEnd ? O.t('mk.ses.endReply') : reply[reply.length - 1]);
        if (isEnd) finishEnd(ses);
        if (hh) hh.done && hh.done({ ok: true, status: 'done', exitCode: 0, summary: reply[reply.length - 1] });
        scheduleState();
        if (isStart || (!isEnd && !isStart)) at(isStart ? 1500 : 800, () => {
          const s = st.sessions.get(ses.sessionId);
          if (s && s.state === 'active') delegate(s, SCENE === 'delegation');
        });
      });
      scheduleState();
      return () => tl.forEach(clearTimeout);
    }
    /** r19: a synthetic transcript page for the reader (no personal data; the image is drawn here) */
    function mockTranscript() {
      const img = (() => {
        try {
          const c = document.createElement('canvas');
          c.width = 48;
          c.height = 32;
          const g = c.getContext('2d');
          g.fillStyle = '#1f1c2e';
          g.fillRect(0, 0, 48, 32);
          [['#3ddc84', 4, 20, 6, 8], ['#f4c542', 14, 12, 6, 16], ['#4cc3ff', 24, 6, 6, 22], ['#ff8a4c', 34, 16, 6, 12]].forEach(([f, x, y, w, h]) => {
            g.fillStyle = f;
            g.fillRect(x, y, w, h);
          });
          return c.toDataURL('image/png');
        } catch (e) {
          return null;
        }
      })();
      let k = 0;
      const id = () => 'm' + ++k;
      const items = [
        { kind: 'user', id: id(), text: O.t('mk.rd.prompt') },
        { kind: 'assistant', id: id(), text: O.t('mk.rd.plan') },
        { kind: 'tool', id: id(), ref: 'r1', tool: 'Read', args: 'src/api/export.ts' },
        { kind: 'result', id: id(), ref: 'r1', ok: true },
        { kind: 'tool', id: id(), ref: 'r2', tool: 'Grep', args: 'toCsv src/' },
        { kind: 'result', id: id(), ref: 'r2', ok: true },
        { kind: 'tool', id: id(), ref: 'r3', tool: 'Bash', args: 'npm test -- export' },
        { kind: 'result', id: id(), ref: 'r3', ok: false },
        { kind: 'spawn', id: id(), ref: 'r4', args: O.t('mk.rd.spawn') },
        { kind: 'result', id: id(), ref: 'r4', ok: true },
        { kind: 'assistant', id: id(), text: O.t('mk.rd.reply') },
        { kind: 'image', id: id(), url: img, name: 'chart.png' },
        { kind: 'tool', id: id(), ref: 'r5', tool: 'Edit', args: 'src/api/export.ts' },
        { kind: 'tool', id: id(), ref: 'r6', tool: 'Bash', args: 'npm test' },
        { kind: 'result', id: id(), ref: 'r5', ok: true },
      ];
      return { key: 'mock', start: 0, end: 4096, ino: 1, hasMore: false, items };
    }
    function finishEnd(ses) {
      const team = [...st.agents.values()].filter((a) => a.sessionId === ses.sessionId && a.agentId !== ses.agentId);
      Object.assign(ses, {
        state: 'ended', status: 'done', endedAt: iso(), pendingEnd: null, lastError: null,
        team: team.slice(0, 30).map((a) => ({ agentId: a.agentId, role: a.role, engine: a.engine, via: a.via, task: a.task, report: a.report, status: a.status })),
      });
      st.agents.delete(ses.agentId);
      scheduleState();
    }
    function requestEnd(ses, policy) {
      const running = [...st.agents.values()].filter((a) => a.sessionId === ses.sessionId && a.agentId !== ses.agentId && RUNNING(a));
      if (running.length && !policy) {
        return Promise.reject(Object.assign(new Error('teammates are still running'), { status: 409, code: 'teammates_running',
          body: { code: 'teammates_running', running: running.map((a) => ({ agentId: a.agentId, role: a.role, engine: a.engine, status: a.status, task: a.task })), policies: ['wait', 'stop', 'detach'] } }));
      }
      if (running.length && policy === 'wait') {
        ses.pendingEnd = { policy: 'wait', at: iso() };
        const poll = () => at(1500, () => {
          const still = [...st.agents.values()].some((a) => a.sessionId === ses.sessionId && a.agentId !== ses.agentId && RUNNING(a));
          if (still) return poll();
          sessionTurn(ses, '/session-end', null);
        });
        poll();
        scheduleState();
        return Promise.resolve({ ok: true, deferred: true, running: running.map((a) => a.agentId) });
      }
      if (running.length && policy === 'stop') {
        for (const a of running) {
          if (a.via === 'subagent') continue;
          emit(a.role, a.engine, a.agentId, 'stop', O.t('mk.stopped'), { report: O.t('mk.stopped') });
        }
      }
      if (running.length && policy === 'detach') {
        for (const a of running) a.sessionId = null; // they finish on their own and leave
      }
      sessionTurn(ses, '/session-end', null);
      return Promise.resolve({ ok: true, started: true, chatId: ses.chatId });
    }

    /* ----- Office Bus requests from the user (request dialog) ----- */
    let reqNo = 100;
    function busRequest(toRole, toEngine, need, task, replyText) {
      const reqId = 'req_' + String(++reqNo).padStart(3, '0');
      const engine = toEngine || (st.limits.claude.level === 'hit' ? 'codex' : 'claude');
      const ses = null; // direct work from the Advanced menu is not part of any session (round 9)
      emit('user', 'claude', 'user', 'request', task, { reqId, toRole, toEngine: engine, need, status: 'queued' });
      const helperId = `${toRole}-${engine}-${reqNo}`;
      const sameRole = [...st.agents.values()].filter((a) => a.role === toRole && RUNNING(a)).length;
      at(1600, () => {
        emit(toRole, engine, helperId, 'subagent_spawn', task, { sessionId: ses ? ses.sessionId : null, parentAgentId: ses ? ses.agentId : null, via: 'spawn', index: sameRole + 1, reqId });
        const r = st.requests.get(reqId);
        if (r) r.status = 'running';
      });
      at(3600, () => emit(toRole, engine, helperId, 'tool_start', need === 'image-generation' ? 'Generate image' : O.t('mk.doRequest'),
        { tool: need === 'image-generation' ? 'image_gen' : 'Edit', file: need === 'image-generation' ? 'assets/banner.png' : 'office/README.md' }));
      at(10000, async () => {
        if (need === 'image-generation') {
          const m = await produceImage('assets/banner.png');
          const r = st.requests.get(reqId);
          if (m && r) {
            r.media = [{ path: 'assets/banner.png', bytes: m.bytes, ext: 'png' }];
            mediaEvent(toRole, engine, helperId, 'produced', m.bytes, 'spawn', 'assets/banner.png');
          }
        }
        emit(toRole, engine, helperId, 'reply', replyText, { reqId, toRole, toEngine: engine, need, status: 'done' });
        emit(toRole, engine, helperId, 'subagent_done', O.t('mk.sentBack', { text: replyText }), { reqId, report: replyText });
      });
      return { reqId };
    }
    function doHandoff(role) {
      const r = role || 'phayu';
      const from = [...st.agents.values()].find((a) => a.role === r && a.engine === 'claude' && RUNNING(a));
      const newId = `${r}-codex-h${++reqNo}`;
      at(200, () => {
        emit(r, 'claude', from ? from.agentId : null, 'handoff', O.t('mk.handoff', { name: O.roleName(r) }), { from: 'claude', to: 'codex', role: r });
        if (from) emit(r, 'claude', from.agentId, 'stop', O.t('mk.continueHandoff'));
        emit(r, 'codex', newId, 'session_start', O.t('mk.continueHandoff'), { index: 1, sessionId: from ? from.sessionId : null, via: 'console' });
      });
      at(2200, () => emit(r, 'codex', newId, 'tool_start', 'Read handoff', { tool: 'Read', file: '.office/context/handoff.md' }));
      at(5200, () => emit(r, 'codex', newId, 'tool_start', O.t('mk.keepWorking'), { tool: 'Edit', file: 'office/server.mjs' }));
      return newId;
    }

    /** ?scene=roam (round 10): everyone starts in the home room, then the task types arrive and they move */
    function roam(ses) {
      const sid = ses.sessionId;
      const boss = ses.agentId;
      const team = [
        // [agentId, role, engine, via, index, taskKey, taskType, tool, file]
        ['bonus-r', 'bonus', 'claude', 'subagent', 1, 'mk.task.research2', 'research', 'WebFetch', 'docs.example.com/api'],
        ['bonus-r2', 'bonus', 'claude', 'subagent', 2, 'mk.task.research', 'research', 'WebSearch', 'csv injection'],
        ['phayu-r1', 'phayu', 'claude', 'subagent', 1, 'mk.task.research', 'research', 'WebSearch', 'csv export library'],
        ['phayu-r2', 'phayu', 'claude', 'subagent', 2, 'mk.task.research', 'research', 'WebSearch', 'streaming csv node'],
        ['taifoon-r', 'taifoon', 'codex', 'spawn', 1, 'mk.task.reviewUi', 'qa', 'Read', 'office/web/export.js'],
        ['timsum-r', 'timsum', 'claude', 'subagent', 1, 'mk.task.designExport', 'design', 'Edit', 'office/web/style.css'],
        ['kanom-r', 'kanom', 'claude', 'spawn', 1, 'mk.task.researchData', 'research', 'WebSearch', 'small group suppression'],
      ];
      // the task type comes with the delegation (Agent tool input) → they walk in straight to that room …
      team.forEach(([aid, role, eng, via, index, key, type], i) => {
        // ขนม is asked last, once the Library is full → it works from the living room
        at(aid === 'kanom-r' ? 13500 : 200 + i * 300, () => {
          emit(role, eng, aid, 'subagent_spawn', O.t(key), { sessionId: sid, parentAgentId: boss, via, index });
          const a = st.agents.get(aid);
          if (a) a.taskType = aid === 'phayu-r1' ? 'dev' : type; // … except พายุ #1, whose brief read like dev work
        });
      });
      at(2200, () => emit('angpao', ses.engine, boss, 'status', '', { status: 'thinking', activity: '' }));
      team.forEach(([aid, role, eng, , , , , tool, file], i) => {
        at(aid === 'kanom-r' ? 15000 : 2600 + i * 400, () => emit(role, eng, aid, 'tool_start', `${tool} ${file}`, { tool, file }));
      });
      // … until the live hint (most of its last tool calls are WebSearch/WebFetch) re-seats it: it picks up the
      // laptop at its dev desk and walks to the Library
      [10500, 11200, 11900].forEach((ms, k) => at(ms, () => emit('phayu', 'claude', 'phayu-r1', 'tool_start', `WebSearch csv library ${k + 1}`, { tool: 'WebSearch', file: `csv library ${k + 1}` })));
      at(12200, () => {
        const a = st.agents.get('phayu-r1');
        if (a) a.taskType = 'research';
        scheduleState();
      });
      // a repeated Codex line (r9 QA: shown once with a count in the drawer)
      for (let k = 0; k < 4; k++) at(6000 + k * 300, () => emit('taifoon', 'codex', 'taifoon-r', 'tool_start', 'codex: exec', { tool: 'exec' }));
    }

    function startScene() {
      heartbeat();
      if (SCENE === 'roam') {
        const s = [...st.sessions.values()].find((x) => x.engine === 'claude');
        roam(s);
        return;
      }
      if (SCENE === 'boss' && q.get('away')) {
        // r19: the CLI session goes idle past the timeout → "away": its อั่งเปา walks out (and back in 6 s later)
        const cli = () => [...st.sessions.values()].find((x) => x.source === 'cli');
        at(Number(q.get('away')) || 3000, () => {
          const s = cli();
          if (s) Object.assign(s, { state: 'away' });
          scheduleState();
        });
        at((Number(q.get('away')) || 3000) + 9000, () => {
          const s = cli();
          if (s) Object.assign(s, { state: 'active', updatedAt: iso(), lastActivityAt: iso() });
          scheduleState();
        });
      }
      if (SCENE === 'empty' || SCENE === 'sleeping' || SCENE === 'new-persona' || SCENE === 'add-folder' || SCENE === 'boss' || SCENE === 'crowd') return;
      if (SCENE === 'world') {
        at(Number(q.get('reportAt')) || 6000, () => emit('phayu', 'claude', 'phayu-report', 'subagent_done', O.t('mk.rep.api'), { report: O.t('mk.rep.api') }));
        // &wakeAt=ms: a resting teammate gets work → stretches, then walks to its station
        if (q.get('wakeAt')) {
          at(Number(q.get('wakeAt')), () => {
            for (const a of st.agents.values()) if (/^rest-/.test(a.agentId)) emit(a.role, a.engine, a.agentId, 'tool_start', 'Read src/app.ts', { tool: 'Read', file: 'src/app.ts' });
          });
        }
        return;
      }
      if (SCENE === 'report') {
        // พายุ finishes → celebrates at its dev desk → carries the report straight to its อั่งเปา → naps (r19 fix)
        at(Number(q.get('reportAt')) || 3000, () => emit('phayu', 'claude', 'phayu-report', 'subagent_done', O.t('mk.rep.api'), { report: O.t('mk.rep.api') }));
        return;
      }
      if (SCENE === 'delegation' || SCENE === 'working' || SCENE === 'two') {
        const s = [...st.sessions.values()].find((x) => x.engine === 'claude');
        if (SCENE === 'working' || SCENE === 'two') {
          // jump ahead: run the timeline fast so everyone is already at a desk
          delegate(s, true);
        } else at(1200, () => delegate(s, false));
        return;
      }
      // default story: wait for the visitor; start a session ourselves if nobody does
      at(9000, () => {
        if ([...st.sessions.values()].some((s) => s.state !== 'ended')) return;
        const s = addSession('claude', 'session-start', { status: 'running' });
        sessionTurn(s, '/session-start', null);
      });
    }

    return {
      mode: 'mock',
      start(handlers) {
        h = handlers;
        seed();
        h.onStatus('mock');
        h.onState(snapshot());
        startScene();
        return Promise.resolve();
      },
      stop() {
        stopped = true;
        timers.forEach(clearTimeout);
        timers = [];
        clearTimeout(stateTimer);
        h = null;
      },
      getJSON(path) {
        if (path === '/api/workspace') {
          return Promise.resolve({ name: 'demo-app', root: '/mock/workspace-demo-app/agents-workflow', folders: [
            { name: 'agents-workflow', path: '/mock/workspace-demo-app/agents-workflow' },
            { name: O.t('mk.app'), path: '/mock/workspace-demo-app/demo-app' },
          ] });
        }
        if (path === '/api/tasks' || path.startsWith('/api/tasks?')) {
          // CORE-21c: synthetic task log (?tmNow=… pins the clock, ?tmN=… adds procedural tasks; ?tmState=loading|empty|error)
          const mode = q.get('tmState');
          if (mode === 'error') return Promise.reject(Object.assign(new Error('mock: task log unreadable'), { status: 500 }));
          if (mode === 'loading') return new Promise(() => {});
          if (mode === 'empty') return Promise.resolve({ ok: true, tasks: [], edges: [], malformed: 0, generatedAt: new Date().toISOString(), sig: 'mock-0' });
          const nowArg = q.get('tmNow') ? Date.parse(q.get('tmNow')) : null;
          const payload = O.mockTaskLog({ now: nowArg || undefined, n: Number(q.get('tmN')) || 0, lanes: Number(q.get('tmLanes')) || 0 });
          if (/[?&]since=/.test(path) && decodeURIComponent(path.split('since=')[1] || '') === payload.sig) return Promise.resolve({ ok: true, unchanged: true, sig: payload.sig });
          return Promise.resolve(payload);
        }
        if (path === '/api/skills') {
          const sk = (name, key, engines, userInvocable) => ({ name, description: O.t(key), engines, userInvocable: userInvocable !== false });
          return Promise.resolve([
            sk('codex-review', 'mk.skill.codexReview', ['codex']),
            sk('initproject', 'mk.skill.initproject', ['claude']),
            sk('internal-helper', 'mk.skill.internal', ['claude', 'codex'], false),
            sk('session-end', 'mk.skill.sessionEnd', ['claude', 'codex']),
            sk('session-start', 'mk.skill.sessionStart', ['claude', 'codex']),
            sk('ui-ux-pro-max', 'mk.skill.uiux', ['claude']),
          ]);
        }
        if (path === '/api/chats') {
          const chats = [...st.chats.values()].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
            .map(({ chatId, sessionKey, role, engine, mode, title, status, updatedAt, cwd, kind, access, queue }) => ({ chatId, sessionKey, role, engine, mode, title, status, updatedAt, cwd, kind,
              access: access || 'standard', turnAccess: status === 'running' ? (mode === 'plan' ? 'standard' : access || 'standard') : null, queue: (queue || []).filter((q) => q.state === 'queued').map((q) => Object.assign({}, q)) }));
          return Promise.resolve({ chats, running: chats.filter((c) => c.status === 'running').length, max: 3 });
        }
        if (path === '/api/folders') return new Promise((r) => setTimeout(() => r(folderView()), 250));
        const pm = /^\/api\/proposals\/([^/]+)$/.exec(path);
        if (pm) {
          const pp = proposals.get(decodeURIComponent(pm[1]));
          if (!pp) return Promise.reject(Object.assign(new Error('unknown_proposal'), { status: 404 }));
          return new Promise((r) => setTimeout(() => r({ ok: true, proposal: full(pp) }), 200));
        }
        if (path === '/api/sessions') return Promise.resolve({ sessions: [...st.sessions.values()].map((x) => Object.assign({}, x)) });
        if (path.startsWith('/api/transcript?')) return Promise.resolve(mockTranscript());
        const am = /^\/api\/agent\/([^/]+)$/.exec(path);
        if (am) {
          const a = st.agents.get(decodeURIComponent(am[1]));
          if (!a) return Promise.reject(Object.assign(new Error('unknown agent'), { status: 404 }));
          const media = a.media.map((m) => Object.assign({}, m, { url: mediaStore.has(m.path) ? mediaStore.get(m.path).url : m.url }));
          return Promise.resolve({ agent: Object.assign({}, a, { feed: a.feed.slice(), files: a.files.slice(), media, stop: stopInfo(a), continue: { supported: !RUNNING(a) && a.via !== 'subagent' } }) });
        }
        return Promise.reject(new Error('unknown endpoint'));
      },
      /** simulated stream: start → tool → text chunks → done (synthetic text only) */
      /** r17c: like the live source — idle-chat images arrive as chat_media on the one events stream */
      onChatMedia(fn) {
        mediaFns.add(fn);
        return () => mediaFns.delete(fn);
      },
      streamChat(chatId, hh) {
        const chat = st.chats.get(chatId);
        if (!chat) {
          setTimeout(() => hh.error && hh.error({ message: 'unknown chat' }), 50);
          return () => {};
        }
        const ses = st.sessions.get(chatId);
        if (ses) {
          if (!chat.pending) {
            // nothing queued (re-attach after the turn finished)
            setTimeout(() => hh.done && hh.done({ ok: true, status: chat.status }), 100);
            return () => {};
          }
          const msg = chat.pending;
          chat.pending = null;
          return sessionTurn(ses, msg, hh);
        }
        const agentId = `${chat.role}-${chat.engine}-${chat.chatId.slice(5)}`;
        const tl = [];
        const later = (ms, fn) => tl.push(setTimeout(fn, ms));
        chat.timers = tl;
        if (!st.agents.has(agentId)) newAgent(agentId, chat.role, chat.engine, { via: 'console', task: chat.title, sessionId: chat.sessionId || null });
        chat.onDone = (d) => {
          chat.updatedAt = iso();
          emit(chat.role, chat.engine, agentId, 'subagent_done', 'console: ' + chat.title, { report: d && d.summary });
          hh.done && hh.done(d);
        };
        const pong = /pong/i.test(chat.lastMessage || '');
        // round 11: "read ~/Downloads …" → refused (ask the owner) until the folder is allowed; "export / file" → a file card
        const msg = chat.lastMessage || '';
        // a "continue" after an access card picks the same task up again
        // r11 extra cases: "~/.ssh" → a card that can't be approved (reason hidden); "specs" → asks to upgrade read → write
        const special = /\.ssh/i.test(msg)
          ? { tool: 'Read', op: 'read', path: HOME + '/.ssh/config', folder: { path: HOME + '/.ssh', display: '~/.ssh' }, approvable: false, reason: 'hidden', current: null }
          : /specs/i.test(msg) && !allowed(HOME + '/Documents/specs/x', 'write')
            ? { tool: 'Write', op: 'write', path: HOME + '/Documents/specs/export-spec.md', folder: { path: HOME + '/Documents/specs', display: '~/Documents/specs' }, approvable: true, current: allowed(HOME + '/Documents/specs/x', 'read') ? 'read' : null }
            : null;
        if (special) {
          const perm3 = (ROLES.find((r) => r.id === chat.role) || ROLES[1]).permissions[chat.mode === 'plan' ? 'plan' : 'work'];
          later(150, () => hh.start && hh.start({ chatId, role: chat.role, engine: chat.engine, mode: chat.mode, permissions: perm3, cwd: chat.cwd }));
          later(600, () => hh.tool && hh.tool({ tool: special.tool, summary: special.tool + ' ' + tilde(special.path) }));
          later(1000, () => {
            const id = rid('acc_');
            const d = Object.assign({ id, chatId, agentId, role: chat.role, engine: chat.engine, display: tilde(special.path) }, special);
            if (special.approvable) {
              accessReqs.set(id, d);
              chat.awaitingAccess = true;
            }
            hh.access && hh.access(d);
          });
          later(1500, () => hh.delta && hh.delta({ text: O.t(special.approvable ? 'mk.reply.needAccess' : 'mk.reply.blocked', { path: special.folder.display }) }));
          later(1900, () => {
            chat.status = 'done';
            chat.onDone({ ok: true, status: 'done', exitCode: 0 });
            scheduleState();
          });
          return () => tl.forEach(clearTimeout);
        }
        const wantsDownloads = /downloads|ดาวน์โหลด/i.test(msg) || !!chat.awaitingAccess;
        chat.awaitingAccess = false;
        if (wantsDownloads || /export|file|csv|ไฟล์|สรุป/i.test(msg) || chat.lastFiles) {
          const perm2 = (ROLES.find((r) => r.id === chat.role) || ROLES[1]).permissions[chat.mode === 'plan' ? 'plan' : 'work'];
          const src = HOME + '/Downloads/term-scores.csv';
          later(150, () => {
            hh.start && hh.start({ chatId, role: chat.role, engine: chat.engine, mode: chat.mode, permissions: perm2, cwd: chat.cwd, attachments: chat.lastAttachments || 0 });
            emit(chat.role, chat.engine, agentId, 'prompt', 'console: ' + chat.title, { index: 1 });
          });
          if (wantsDownloads && !allowed(src, 'read')) {
            later(700, () => hh.tool && hh.tool({ tool: 'Read', summary: 'Read ~/Downloads/term-scores.csv' }));
            later(1200, () => {
              // the server's chat SSE `access_request` shape (พายุ r11)
              const id = rid('acc_');
              const d = { id, chatId, agentId, role: chat.role, engine: chat.engine, tool: 'Read', op: 'read', path: src, display: tilde(src),
                folder: { path: HOME + '/Downloads', display: '~/Downloads' }, approvable: true, current: null };
              accessReqs.set(id, d);
              chat.awaitingAccess = true;
              hh.access && hh.access(d);
              emit(chat.role, chat.engine, agentId, 'status', O.t('mk.acc.waiting'), { status: 'waiting' });
            });
            later(1700, () => hh.delta && hh.delta({ text: O.t('mk.reply.needAccess', { path: '~/Downloads' }) }));
            later(2100, () => {
              chat.status = 'done';
              chat.onDone({ ok: true, status: 'done', exitCode: 0, summary: O.t('mk.reply.needAccess', { path: '~/Downloads' }) });
              scheduleState();
            });
            return () => tl.forEach(clearTimeout);
          }
          if (wantsDownloads) later(600, () => hh.tool && hh.tool({ tool: 'Read', summary: 'Read ~/Downloads/term-scores.csv' }));
          later(1100, () => hh.tool && hh.tool({ tool: 'Write', summary: 'Write exports/term-summary.csv' }));
          later(1700, () => {
            const f = produceFile('/mock/workspace-demo-app/agents-workflow/exports/term-summary.csv', ['2569-1,128,71.4', '2569-2,131,73.0']);
            hh.file && hh.file(f);
            emit(chat.role, chat.engine, agentId, 'tool_start', 'Write exports/term-summary.csv', { tool: 'Write', file: 'exports/term-summary.csv' });
          });
          later(2300, () => hh.delta && hh.delta({ text: O.t('mk.reply.file') }));
          later(2800, () => {
            chat.status = 'done';
            chat.onDone({ ok: true, status: 'done', exitCode: 0, summary: O.t('mk.reply.file') });
            scheduleState();
          });
          return () => tl.forEach(clearTimeout);
        }
        const makesImage = !pong && (chat.role === 'timsum' || /image|banner|draw|รูป|แบนเนอร์|วาด/i.test(chat.lastMessage || ''));
        let reply = pong ? ['pong'] : chat.role === 'bonus'
          ? [O.t('mk.reply.bonus.1'), O.t('mk.reply.bonus.2'), O.t('mk.reply.bonus.3')]
          : [O.t('mk.reply.1'), O.t('mk.reply.2'), O.t('mk.reply.3')];
        if (makesImage) reply = [O.t('mk.reply.1'), O.t('mk.reply.image')];
        if (chat.lastAttachments) reply = [O.t('mk.reply.sawImage')].concat(makesImage ? [O.t('mk.reply.image')] : []);
        const perm = (ROLES.find((r) => r.id === chat.role) || ROLES[1]).permissions[chat.mode === 'plan' ? 'plan' : 'work'];
        later(150, () => {
          hh.start && hh.start({ chatId, role: chat.role, engine: chat.engine, mode: chat.mode, permissions: perm, cwd: chat.cwd, attachments: chat.lastAttachments || 0 });
          if (chat.lastAttachments) mediaEvent(chat.role, chat.engine, agentId, 'attached', chat.lastAttachmentBytes || 0, 'console');
          emit(chat.role, chat.engine, agentId, 'prompt', 'console: ' + chat.title, { index: 1 });
        });
        let t = 700;
        if (!pong) {
          later(t, () => {
            const tool = chat.role === 'bonus' ? { tool: 'WebSearch', summary: 'WebSearch SSE vs WebSocket localhost' } : { tool: 'Read', summary: 'Read office/web/style.css' };
            hh.tool && hh.tool(tool);
            emit(chat.role, chat.engine, agentId, 'tool_start', tool.summary, { tool: tool.tool, file: tool.summary.split(' ').slice(1).join(' ') });
          });
          t += 900;
        }
        reply.forEach((txt) => {
          later(t, () => hh.delta && hh.delta({ text: txt }));
          t += 900;
        });
        if (makesImage) {
          later(t - 600, () => {
            hh.tool && hh.tool({ tool: 'Write', summary: 'Write assets/banner-mock.png' });
            emit(chat.role, chat.engine, agentId, 'tool_start', 'Write assets/banner-mock.png', { tool: 'Write', file: 'assets/banner-mock.png' });
          });
          later(t - 200, async () => {
            const m = await produceImage('assets/banner-mock.png');
            if (!m || chat.status !== 'running') return;
            hh.media && hh.media({ path: 'assets/banner-mock.png', url: m.url, kind: 'produced', bytes: m.bytes });
            mediaEvent(chat.role, chat.engine, agentId, 'produced', m.bytes, 'console', 'assets/banner-mock.png');
          });
          t += 400;
        }
        later(t, () => {
          chat.status = 'done';
          chat.onDone({ ok: true, status: 'done', exitCode: 0, summary: reply[reply.length - 1] });
          scheduleState();
        });
        // r17b: "… later / ทีหลัง" → Codex finishes a picture AFTER the turn ended (a Codex session): only chat_media carries it
        if (/\blater\b|ทีหลัง/i.test(msg)) {
          setTimeout(async () => {
            const m = await produceImage('assets/late-mock.png');
            if (!m) return;
            const d = { chatId, eid: 'm_mock' + Date.now().toString(36), path: 'assets/late-mock.png', url: m.url, kind: 'produced', bytes: m.bytes, source: 'codex' };
            mediaFns.forEach((fn) => fn(d));
            mediaEvent(chat.role, chat.engine, agentId, 'produced', m.bytes, 'codex-imagegen', 'assets/late-mock.png');
          }, t + 2500);
        }
        return () => tl.forEach(clearTimeout);
      },
      sign(items) {
        return this.post('/api/media/sign', { items });
      },
      /** DELETE — viewer mode: all folder write routes are blocked server-side (viewer_mode 403). */
      del(path) {
        return Promise.reject(Object.assign(new Error('viewer mode — write not allowed'), { status: 403, code: 'viewer_mode' }));
      },
      patch(path, body) {
        return new Promise((resolve, reject) => {
          setTimeout(() => {
            if (/^\/api\/proposals\/[^/]+$/.test(path)) {
              try {
                return resolve(editProposal(decodeURIComponent(path.split('/')[3]), body && body.changes));
              } catch (e) {
                return reject(e);
              }
            }
            const m = /^\/api\/sessions?\/([^/]+)$/.exec(path);
            const ses = m && st.sessions.get(decodeURIComponent(m[1]));
            if (!ses) return reject(Object.assign(new Error('unknown session'), { status: 404 }));
            const t = String((body && body.title) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
            ses.title = t || 'session-start';
            ses.titleSource = t ? 'user' : 'default';
            ses.updatedAt = iso();
            const chat = st.chats.get(ses.chatId);
            if (chat) chat.title = t;
            scheduleState();
            resolve({ ok: true, sessionId: ses.sessionId, title: ses.title, titleSource: ses.titleSource });
          }, 150);
        });
      },
      post(path, body) {
        return new Promise((resolve, reject) => {
          setTimeout(() => {
            try {
              const sm = /^\/api\/session\/([^/]+)\/(resume|pause|end)$/.exec(path);
              const ag = /^\/api\/agent\/([^/]+)\/stop$/.exec(path);
              if (sm) {
                const ses = st.sessions.get(decodeURIComponent(sm[1]));
                if (!ses) return reject(new Error('unknown session'));
                if (ses.state === 'ended') return reject(Object.assign(new Error('this session has ended'), { status: 409 }));
                if (sm[2] === 'resume') {
                  if (ses.state === 'paused') Object.assign(ses, { state: 'active', resumedAt: iso(), updatedAt: iso() });
                  if (!st.agents.has(ses.agentId)) newAgent(ses.agentId, 'angpao', ses.engine, { sessionId: ses.sessionId, via: 'session', status: 'idle', task: ses.title });
                  scheduleState();
                  return resolve({ ok: true, state: ses.state });
                }
                if (sm[2] === 'pause') {
                  ses.state = 'paused';
                  scheduleState();
                  return resolve({ ok: true, state: 'paused' });
                }
                if (body && body.force) {
                  // force end: no session-end skill — stop the team, อั่งเปา leaves
                  if (body.confirm !== true) return reject(Object.assign(new Error('confirm required'), { status: 400, code: 'confirm_required', body: { code: 'confirm_required' } }));
                  const stopped = [...st.agents.values()].filter((a) => a.sessionId === ses.sessionId && a.agentId !== ses.agentId && RUNNING(a));
                  for (const a of stopped) if (a.via !== 'subagent') emit(a.role, a.engine, a.agentId, 'stop', O.t('mk.stopped'), { report: O.t('mk.stopped') });
                  finishEnd(ses);
                  ses.forcedEnd = true;
                  return resolve({ ok: true, sessionId: ses.sessionId, state: 'ended', forced: true, stopped: stopped.map((a) => a.agentId) });
                }
                return requestEnd(ses, body && body.policy).then(resolve, reject);
              }
              if (ag) {
                const a = st.agents.get(decodeURIComponent(ag[1]));
                if (!a) return reject(new Error('unknown agent'));
                const s = stopInfo(a);
                if (!s.supported) return reject(Object.assign(new Error(s.reason), { status: 409 }));
                emit(a.role, a.engine, a.agentId, 'stop', O.t('mk.stopped'), { report: O.t('mk.stopped') });
                return resolve({ ok: true, stopped: true });
              }
              if (path === '/api/session') {
                // new session (contract A): the server creates the อั่งเปา chat and runs session-start itself
                const engine = (body && body.engine) === 'codex' ? 'codex' : 'claude';
                if (st.limits[engine] && st.limits[engine].level === 'hit') return reject(new Error(engine + ' is at its usage limit'));
                const ses = addSession(engine, 'session-start', { status: 'running' });
                const chat = st.chats.get(ses.chatId);
                chat.pending = '/session-start';
                newAgent(ses.agentId, 'angpao', engine, { sessionId: ses.sessionId, via: 'session', status: 'thinking', task: ses.title });
                scheduleState();
                return resolve({ ok: true, chatId: ses.chatId, sessionId: ses.sessionId, agentId: ses.agentId, skill: 'session-start', sessionKey: chat.sessionKey, kind: 'session' });
              }
              if (path === '/api/handoff') {
                const role = (body && body.role) || 'phayu';
                const agentId = doHandoff(role);
                const chat = { chatId: rid('chat_'), sessionKey: 'thr-' + Math.random().toString(36).slice(2, 8), role, engine: 'codex', mode: 'work', title: O.t('mk.continueHandoff'), status: 'running', updatedAt: iso(), cwd: 'agents-workflow', lastMessage: '(handoff)' };
                st.chats.set(chat.chatId, chat);
                resolve({ ok: true, role, agentId, chatId: chat.chatId, sessionKey: chat.sessionKey });
              } else if (path === '/api/chat') {
                const att = (body && Array.isArray(body.attachments) ? body.attachments : []).filter((x) => uploads.has(x));
                if (body && Array.isArray(body.attachments) && body.attachments.length > 4) return reject(new Error('at most 4 images per message'));
                if (!body || (!body.message && !att.length)) return reject(new Error('message is required'));
                const lim = st.limits[body.engine];
                if (lim && lim.level === 'hit') return reject(new Error(body.engine + ' is at its usage limit'));
                let chat = body.chatId && st.chats.get(body.chatId);
                // v1.7.0: a message to a working chat waits for the next turn (the mock never delivers mid-turn)
                if (chat && chat.status === 'running') {
                  const q = { id: rid('msg_'), state: 'queued', text: body.message || '', interrupt: body.interrupt === true, attachments: att.length, at: iso() };
                  (chat.queue = chat.queue || []).push(q);
                  return resolve({ ok: true, chatId: chat.chatId, sessionKey: chat.sessionKey, queued: true, message: Object.assign({}, q), delivery: body.interrupt === true ? 'after_interrupt' : 'next_turn' });
                }
                if (!chat && body.access === 'full' && body.confirmFull !== true) return reject(Object.assign(new Error('turning on Full access needs confirmFull: true'), { status: 400, code: 'confirm_required' }));
                if (body.role === 'angpao') {
                  // อั่งเปา = a session (new one, or a turn in an existing one)
                  let ses = chat ? st.sessions.get(chat.chatId) : null;
                  if (ses && ses.state === 'ended') return reject(Object.assign(new Error('this session has ended — start a new session'), { status: 409 }));
                  if (!ses) {
                    ses = addSession(body.engine, O.truncate(body.message || 'session', 60), { status: 'running' });
                    chat = st.chats.get(ses.chatId);
                  }
                  chat.pending = body.message || '';
                  // like the server (round 9): the first real message names the session
                  if (/^[/$]?session-start/.test(ses.title || '') && body.message && !/^[/$]/.test(body.message)) ses.title = chat.title = O.truncate(body.message.replace(/\s+/g, ' ').trim(), 60);
                  chat.status = 'running';
                  ses.status = 'running';
                  if (ses.state === 'paused') Object.assign(ses, { state: 'active', resumedAt: iso() });
                  if (!st.agents.has(ses.agentId)) newAgent(ses.agentId, 'angpao', ses.engine, { sessionId: ses.sessionId, via: 'session', status: 'thinking', task: ses.title });
                  else st.agents.get(ses.agentId).status = 'thinking';
                  scheduleState();
                  return resolve({ ok: true, chatId: chat.chatId, sessionKey: chat.sessionKey, agentId: ses.agentId, sessionId: ses.sessionId });
                }
                if (!chat) {
                  const ses = null; // a direct chat (Advanced) is not part of any session (round 9)
                  chat = { chatId: rid('chat_'), sessionKey: 'ses-' + Math.random().toString(36).slice(2, 8), role: body.role, engine: body.engine, mode: body.mode, title: O.truncate(body.message || '🖼️', 60), status: 'running', updatedAt: iso(), cwd: 'agents-workflow', kind: 'direct', sessionId: ses ? ses.sessionId : null, access: body.access === 'full' ? 'full' : 'standard' };
                  st.chats.set(chat.chatId, chat);
                }
                chat.status = 'running';
                chat.lastMessage = body.message || '';
                chat.lastAttachments = att.filter((x) => uploads.get(x).kind !== 'file').length;
                chat.lastFiles = att.filter((x) => uploads.get(x).kind === 'file').length;
                chat.lastAttachmentBytes = att.reduce((n, x) => n + uploads.get(x).bytes, 0);
                chat.updatedAt = iso();
                scheduleState();
                resolve({ ok: true, chatId: chat.chatId, sessionKey: chat.sessionKey, agentId: `${chat.role}-${chat.engine}-${chat.chatId.slice(5)}` });
              } else if (/^\/api\/chat\/[^/]+\/access$/.test(path)) {
                const chat = st.chats.get(decodeURIComponent(path.split('/')[3]));
                if (!chat) return reject(Object.assign(new Error('unknown chat'), { status: 404 }));
                if (body.access === 'full' && body.confirm !== true) return reject(Object.assign(new Error('turning on Full access needs confirm: true'), { status: 400, code: 'confirm_required' }));
                chat.access = body.access === 'full' ? 'full' : 'standard';
                resolve({ ok: true, chatId: chat.chatId, access: chat.access, applies: chat.status === 'running' ? 'next_turn' : 'now' });
              } else if (/^\/api\/chat\/[^/]+\/queue\/[^/]+\/cancel$/.test(path)) {
                const chat = st.chats.get(decodeURIComponent(path.split('/')[3]));
                const q = chat && (chat.queue || []).find((x) => x.id === decodeURIComponent(path.split('/')[5]));
                if (!q) return reject(Object.assign(new Error('unknown message'), { status: 404 }));
                if (q.state !== 'queued' && q.state !== 'uncertain') return reject(Object.assign(new Error('already delivered'), { status: 409, code: 'not_cancellable' }));
                q.state = 'cancelled';
                resolve({ ok: true, message: Object.assign({}, q) });
              } else if (/^\/api\/chat\/[^/]+\/(interrupt|queue\/send)$/.test(path)) {
                // the mock has no real turn to interrupt / resume: an interrupt behaves like a stop, a send-now does nothing
                const chat = st.chats.get(decodeURIComponent(path.split('/')[3]));
                if (/interrupt$/.test(path) && chat && chat.status === 'running') {
                  if (chat.timers) chat.timers.forEach(clearTimeout);
                  chat.status = 'stopped';
                  if (chat.onDone) chat.onDone({ ok: false, status: 'stopped', exitCode: null, interrupted: true });
                }
                resolve({ ok: true, chatId: chat ? chat.chatId : null, interrupted: !!chat, started: false });
              } else if (/^\/api\/chat\/[^/]+\/stop$/.test(path)) {
                const chat = st.chats.get(decodeURIComponent(path.split('/')[3]));
                if (chat && chat.timers) chat.timers.forEach(clearTimeout);
                if (chat && chat.status === 'running') {
                  chat.status = 'stopped';
                  if (chat.onDone) chat.onDone({ ok: false, status: 'stopped', exitCode: null });
                }
                resolve({ ok: true, stopped: true });
              } else if (path === '/api/media/sign') {
                const items = (body && Array.isArray(body.items) ? body.items : []).map((it) => {
                  if (it.path && mediaStore.has(it.path)) return { path: it.path, url: mediaStore.get(it.path).url, bytes: mediaStore.get(it.path).bytes };
                  if (it.uploadId && uploads.has(it.uploadId)) return { uploadId: it.uploadId, url: uploads.get(it.uploadId).url };
                  return Object.assign({}, it, { error: 'not found' });
                });
                resolve({ ok: true, items });
              } else if (path === '/api/folders/check') {
                const p = expand(body && body.path);
                const bad = !p || !/^[/~]/.test(String(body && body.path).trim()) ? 'bad_path' : folderRefusal(p);
                const listed = [...folders.roots, ...folders.extra].find((f) => f.path === p);
                resolve({ ok: true, check: { input: body && body.path, path: p, display: tilde(p), exists: bad !== 'not_found', isDir: true, ok: !bad && !listed,
                  suggestedName: p.split('/').filter(Boolean).pop() || '', git: bad || !/site|repo|app/i.test(p) ? null : { repo: true, branch: 'main' },
                  listed: listed ? { inVSCode: folders.roots.includes(listed), access: listed.mode || 'write', source: folders.roots.includes(listed) ? 'workspace' : 'extra' } : null,
                  error: bad ? { code: bad, message: bad, th: '' } : null } });
              } else if (path === '/api/folders') {
                const p = expand(body && body.path);
                if ([...folders.roots, ...folders.extra].some((f) => f.path === p)) return reject(Object.assign(new Error('already_listed'), { status: 400, code: 'already_listed' }));
                try {
                  resolve(Object.assign(folderPatch({ path: body.path, mode: body.mode || 'read', name: body.name, vscode: body.vscode !== false }), { added: { path: p, display: tilde(p) } }));
                } catch (e) {
                  reject(e);
                }
              } else if (/^\/api\/proposals\/[^/]+$/.test(path)) {
                resolve(decideProposal(decodeURIComponent(path.split('/')[3]), body));
              } else if (/^\/api\/persona\/[^/]+\/draw$/.test(path)) {
                resolve(redraw(decodeURIComponent(path.split('/')[3])));
              } else if (/^\/api\/access\/[^/]+$/.test(path)) {
                const d = accessReqs.get(decodeURIComponent(path.split('/')[3]));
                if (!d) return reject(Object.assign(new Error('unknown_request'), { status: 404, code: 'unknown_request' }));
                accessReqs.delete(d.id);
                const dec = body && body.decision;
                if (dec === 'read' || dec === 'write') folderPatch({ path: d.folder.path, mode: dec });
                resolve({ ok: true, decision: dec, folders: folderView() });
              } else if (path === '/api/files/save') {
                const to = expand(body && body.folder);
                const f = folders.extra.find((x) => x.path === to && x.mode === 'write');
                if (!f) return reject(Object.assign(new Error('bad_folder'), { status: 403, code: 'bad_folder' }));
                const name = String((body && body.path) || '').split('/').pop();
                resolve({ ok: true, savedTo: { path: to + '/' + name, display: tilde(to + '/' + name) } });
              } else if (path === '/api/limit') {
                emit('user', body.engine, null, 'limit', O.t('mk.setLimit', { engine: body.engine, level: body.level }), { level: body.level, usedPercent: null, source: 'manual' });
                resolve({ ok: true });
              } else reject(new Error('unknown endpoint'));
            } catch (err) {
              reject(err);
            }
          }, 350);
        });
      },
    };
  };
})();

/* CORE-21c — synthetic GET /api/tasks payload for the Task map tab (index.html?mock=1&tab=taskmap).
 * ≥ 60 tasks over 4 lanes (CORE- / PILOT-APP- / APP- / no prefix), spans from 2 days to 14 months, Codex → Claude
 * handovers, blocked, failed, legacy "unknown" creators, stale open tasks. Deterministic (seeded) and relative to
 * "now": ?tmNow=2026-12-12T12:00 pins the clock, ?tmN=600 adds procedural tasks (scale test: 500+ over two years).
 * Same shape as the server (lib/tasks.mjs deriveTasks): { ok, tasks, edges, malformed, generatedAt, sig }. */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});
  const DAY = 86400000;

  O.mockTaskLog = function (opts) {
    const o = opts || {};
    const th = O.getLang() !== 'en';
    const NOW = o.now || Date.now();
    const N = Math.max(0, Number(o.n) || 0);
    const NL = Math.min(2000, Math.max(0, Number(o.lanes) || 0)); // tmLanes=250: spread the procedural tasks over that many lanes (a busy real workspace)
    let seed = 20261212;
    const rnd = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const ago = (d, hour) => {
      const t = new Date(NOW - d * DAY);
      if (hour != null) t.setHours(hour, Math.floor(rnd() * 60), 0, 0);
      return Math.min(NOW - 60000, t.getTime());
    };
    const MODEL = { claude: 'claude-sonnet-5-5', codex: 'gpt-5-codex' };
    const ROLES = [['phayu', 'claude'], ['timsum', 'claude'], ['taifoon', 'claude'], ['bonus', 'codex'], ['phayu', 'codex'], ['pool-cow', 'claude']];
    const tasks = new Map();
    const tx = (a, b) => (th ? a : b);
    // lane = the task's explicit lane (PILOT-APP-… spans two id segments); loose work with no prefix is explicit MISC
    const laneFor = (id) => (/^PILOT-APP-/.test(id) ? 'PILOT-APP' : /^(CORE|APP)-/.test(id) ? id.split('-')[0] : 'MISC');
    const prioFor = (s) => (s.st === 'blocked' || s.st === 'failed' ? 'P1' : s.st === 'in_progress' ? (rnd() < 0.25 ? 'P0' : rnd() < 0.5 ? 'P1' : 'P2') : rnd() < 0.5 ? 'P2' : 'P3');

    /** compact task builder. spec: { t:[th,en], st, c: createdDaysAgo, d: doneDaysAgo, by, p, dep, rel, ag:[[role,eng,fromDaysAgo,toDaysAgo]], ho:[[daysAgo, fromRole, fromEng, toRole, toEng, summary]],
     *  ev:[[daysAgo, kind, role, eng, summary]], bl:[text], qa } */
    const mk = (id, s) => {
      const created = ago(s.c, 9 + Math.floor(rnd() * 8));
      const done = s.d != null ? ago(s.d, 14 + Math.floor(rnd() * 4)) : null;
      const tl = [];
      const act = (role, engine) => ({ role, engine, model: MODEL[engine] });
      tl.push({ at: iso(created), event: 'assign', actor: act('angpao', 'claude'), summary: tx('มอบหมายงาน', 'task assigned'), source: 'log' });
      const agents = [];
      for (const [role, engine, f, t2] of s.ag || []) {
        const fa = ago(f, 10);
        const la = ago(t2 == null ? Math.max(0, f - 1) : t2, 16);
        agents.push({ role, engine, firstAt: iso(fa), lastAt: iso(Math.max(fa, la)), events: 2 });
        tl.push({ at: iso(fa), event: 'start', actor: act(role, engine), summary: tx('เริ่มงาน — อ่าน context แล้วลงมือ', 'started — read the context, began work'), source: 'log' });
        // a long stint leaves checkpoints (about one a month); the last one is where this agent stopped
        const span = Math.max(0, f - (t2 == null ? 0 : t2));
        for (let d = f - 30; d > (t2 == null ? 0 : t2) + 1 && span > 45; d -= 30) tl.push({ at: iso(ago(d, 13)), event: 'agent_result', actor: act(role, engine), summary: tx('สรุปความคืบหน้ารายเดือน', 'monthly progress checkpoint'), source: 'log' });
        if (la > fa) tl.push({ at: iso(la), event: 'agent_result', actor: act(role, engine), summary: tx('ส่งผลงานรอบนี้', 'delivered this round'), source: 'log' });
      }
      for (const [d, kind, role, engine, sum, extra] of s.ev || []) tl.push(Object.assign({ at: iso(ago(d, 11)), event: kind, actor: act(role, engine), summary: sum, source: 'log' }, extra || {}));
      for (const [d, fr, fe, tr, te, sum] of s.ho || []) tl.push({ at: iso(ago(d, 15)), event: 'handover', actor: act(fr, fe), summary: sum || tx('Codex ถึง limit — ส่งต่อพร้อมโน้ต', 'Codex usage limit reached — handed over with notes'), from: { role: fr, engine: fe }, to: tr ? { role: tr, engine: te } : null, source: 'log' });
      if (s.qa) tl.push({ at: iso((done || NOW) - 3600000), event: 'qa_verdict', actor: act('taifoon', 'claude'), summary: tx('ผ่าน — มี 2 ข้อสังเกตที่แก้แล้ว', 'approved with 2 notes (applied)'), status: 'completed', source: 'log' });
      if (done) tl.push({ at: iso(done), event: 'completion', actor: act((s.ag && s.ag[s.ag.length - 1] && s.ag[s.ag.length - 1][0]) || 'angpao', (s.ag && s.ag[s.ag.length - 1] && s.ag[s.ag.length - 1][1]) || 'claude'), summary: tx('ปิดงานแล้ว', 'closed'), status: 'completed', source: 'log' });
      if (s.bl && s.bl.length) tl.push({ at: iso(ago(s.bAgo == null ? 2 : s.bAgo, 10)), event: 'blocker', actor: act((s.ag && s.ag[0] && s.ag[0][0]) || 'taifoon', 'claude'), summary: s.bl[0][th ? 0 : 1], status: s.st, source: 'log' });
      tl.sort((a, b) => a.at.localeCompare(b.at));
      const lastAt = tl.length ? tl[tl.length - 1].at : iso(created);
      const lastAgent = agents.length ? agents[agents.length - 1] : null;
      tasks.set(id, {
        id, title: s.t[th ? 0 : 1], status: s.st, tracked: true, createdAt: iso(created), createdBy: s.by || 'angpao',
        completedAt: done ? iso(done) : null, completedBy: done && lastAgent ? { role: lastAgent.role, engine: lastAgent.engine } : null,
        parent: s.p || null, dependsOn: s.dep || [], related: s.rel || [], lastAction: null, blockers: (s.bl || []).map((b) => b[th ? 0 : 1]),
        qaApproved: !!s.qa, verificationGate: null, updatedAt: lastAt, agents, timeline: tl,
        priority: s.pr === undefined ? (s.by === 'unknown' ? null : prioFor(s)) : s.pr,
        lane: s.lane !== undefined ? s.lane : laneFor(id), acceptance: s.by === 'unknown' ? null : tx('งานนี้ถือว่าเสร็จเมื่อผ่าน QA และเจ้าของตรวจรับแล้ว', 'Done when QA passes and the owner has accepted it'),
      });
    };

    /* ---- CORE: the Task map itself (days) + long-running platform work (a year+) ---- */
    mk('CORE-21', { t: ['Virtual Office: แท็บแผนที่งาน', 'Virtual Office: Task map tab'], st: 'in_progress', c: 3, by: 'owner', pr: 'P0', rel: ['CORE-18'], ag: [['phayu', 'claude', 3, 0], ['timsum', 'claude', 2, 0]] });
    mk('CORE-21a', { t: ['ตัวอ่าน task-log + โมเดลกราฟ', 'Task-log parser + graph model'], st: 'completed', c: 3, d: 2, p: 'CORE-21', qa: true, ag: [['phayu', 'claude', 3, 2], ['pool-cow', 'claude', 3, 3]] });
    mk('CORE-21b', { t: ['mock ดีไซน์แผนที่งาน', 'Task map design mock'], st: 'completed', c: 3, d: 2, p: 'CORE-21', ag: [['timsum', 'claude', 3, 2]] });
    mk('CORE-21c', { pr: 'P1', t: ['เรนเดอร์แท็บแผนที่งานใน office', 'Render the Task map tab in the office UI'], st: 'in_progress', c: 2, p: 'CORE-21', dep: ['CORE-21a', 'CORE-21b'], ag: [['bonus', 'codex', 2, 1], ['timsum', 'claude', 1, 0]], ho: [[1, 'bonus', 'codex', 'timsum', 'claude']] });
    mk('CORE-21d', { t: ['QA ตรวจแผนที่งาน', 'QA review of the Task map'], st: 'pending', c: 2, p: 'CORE-21', dep: ['CORE-21c'] });
    mk('CORE-18', { t: ['พอร์ตเทรตแมวในรายการ roster', 'Roster portraits for the cats'], st: 'completed', c: 4, d: 3, by: 'owner', rel: ['CORE-21'], qa: true, ag: [['timsum', 'claude', 4, 3]] });
    mk('CORE-15', { t: ['Audit log v2 — schema + writer + dashboard', 'Audit log v2 — schema + writer + dashboard'], st: 'in_progress', c: 7, by: 'owner', ag: [['bonus', 'codex', 7, 5], ['phayu', 'claude', 5, 0], ['timsum', 'claude', 6, 4]] });
    mk('CORE-15a', { t: ['ร่าง taxonomy ของ audit event', 'Draft event taxonomy'], st: 'completed', c: 7, d: 6, p: 'CORE-15', ag: [['bonus', 'codex', 7, 6]] });
    mk('CORE-15b', { t: ['writer service (batch insert)', 'Audit writer service (batch insert)'], st: 'in_progress', c: 6, p: 'CORE-15', dep: ['CORE-15a'], ag: [['bonus', 'codex', 6, 5], ['phayu', 'claude', 5, 0]], ho: [[5, 'bonus', 'codex', 'phayu', 'claude']] });
    mk('CORE-15c', { t: ['QA gate บน staging', 'QA gate on staging'], st: 'blocked', c: 5, p: 'CORE-15', dep: ['CORE-15b'], ag: [['taifoon', 'claude', 3, 3]], bl: [['ยังไม่ได้สิทธิ์เข้า staging DB — ต้องให้เจ้าของขอจาก infra', 'No access to the staging DB yet — the owner must request it from infra']], bAgo: 3 });
    mk('CORE-15d', { t: ['mock ดีไซน์แดชบอร์ด audit', 'Audit dashboard design mock'], st: 'completed', c: 6, d: 4, p: 'CORE-15', qa: true, ag: [['timsum', 'claude', 6, 4]] });
    mk('CORE-12', { t: ['แก้ sprite loader race ตอน paint ครั้งแรก', 'Fix sprite loader race on first paint'], st: 'failed', c: 20, by: 'unknown', ag: [['phayu', 'codex', 20, 19]], bl: [['เทสต์บน CI ไม่ผ่าน 2 ครั้ง — ต้องตัดสินใจว่าจะลองแนวทางอื่น', 'CI tests failed twice — needs a decision to try another approach']], bAgo: 19 });
    mk('CORE-09', { t: ['เอกสาร release notes template v1.10.2', 'Release notes for template v1.10.2'], st: 'completed', c: 26, d: 25, by: 'unknown', ag: [['angpao', 'claude', 26, 25]] });
    mk('CORE-05', { t: ['ย้าย data model ของแพลตฟอร์ม (ระยะยาว)', 'Platform data-model migration (long-running)'], st: 'in_progress', c: 425, by: 'owner', ag: [['angpao', 'claude', 425, 0]] });
    mk('CORE-05a', { t: ['สำรวจ schema เดิมทั้งหมด', 'Inventory of the current schemas'], st: 'completed', c: 420, d: 380, p: 'CORE-05', qa: true, ag: [['bonus', 'codex', 420, 380]] });
    mk('CORE-05b', { t: ['ออกแบบ schema ใหม่ + migration plan', 'New schema design + migration plan'], st: 'completed', c: 378, d: 300, p: 'CORE-05', dep: ['CORE-05a'], qa: true, ag: [['phayu', 'claude', 378, 300], ['bonus', 'codex', 360, 330]], ho: [[330, 'bonus', 'codex', 'phayu', 'claude']] });
    mk('CORE-05c', { t: ['migrate ตารางหลักทีละกลุ่ม', 'Migrate the core tables in batches'], st: 'in_progress', c: 298, p: 'CORE-05', dep: ['CORE-05b'], ag: [['phayu', 'claude', 298, 4], ['phayu', 'codex', 250, 200]], ho: [[200, 'phayu', 'codex', 'phayu', 'claude']] });
    mk('CORE-05d', { t: ['ย้ายรายงานเก่าที่พึ่ง view เดิม', 'Port legacy reports that depend on the old views'], st: 'blocked', c: 190, p: 'CORE-05', dep: ['CORE-05c'], ag: [['taifoon', 'claude', 190, 120]], bl: [['รอทีมรายงานยืนยันว่า report ไหนยังใช้อยู่', 'Waiting for the reporting team to confirm which reports are still used']], bAgo: 120 });
    mk('CORE-05e', { t: ['ถอด schema เก่า (หลัง cutover)', 'Decommission the old schema (after cutover)'], st: 'pending', c: 190, p: 'CORE-05', dep: ['CORE-05c', 'CORE-05d'] });
    mk('CORE-03', { t: ['ทบทวนสิทธิ์การเข้าถึงรายไตรมาส', 'Quarterly access review'], st: 'completed', c: 270, d: 262, by: 'owner', qa: true, ag: [['taifoon', 'claude', 270, 262]] });
    mk('CORE-02', { t: ['วางโครง template v1 ของทีม', 'Team template v1 scaffolding'], st: 'completed', c: 410, d: 395, by: 'unknown', ag: [['phayu', 'claude', 410, 395]] });

    /* ---- PILOT-APP: a demo that took months, a failed attempt, a stale branch ---- */
    mk('PILOT-APP-1', { t: ['POC APP — เดโม Mini App บน LINE', 'APP POC — Mini App demo on LINE'], st: 'completed', c: 150, d: 92, by: 'owner', qa: true, ag: [['angpao', 'claude', 150, 92]] });
    mk('PILOT-APP-1a', { t: ['เชื่อม LINE Login + consent', 'LINE Login + consent flow'], st: 'completed', c: 148, d: 110, p: 'PILOT-APP-1', qa: true, ag: [['phayu', 'claude', 148, 110]] });
    mk('PILOT-APP-1b', { t: ['สไลด์เดโม + ตารางต้นทุน', 'Demo deck + cost table'], st: 'completed', c: 130, d: 93, p: 'PILOT-APP-1', ag: [['timsum', 'claude', 130, 93]] });
    mk('PILOT-APP-2', { t: ['ต่อยอด POC → pilot ที่โรงเรียนพาร์ทเนอร์', 'Take the POC to a partner-school pilot'], st: 'in_progress', c: 88, by: 'owner', ag: [['angpao', 'claude', 88, 0]] });
    mk('PILOT-APP-2a', { t: ['ออกแบบ flow แจ้งผู้ปกครอง', 'Parent notification flow design'], st: 'completed', c: 84, d: 40, p: 'PILOT-APP-2', ag: [['timsum', 'claude', 84, 40]] });
    mk('PILOT-APP-2b', { t: ['ส่งข้อความแบบ consent-filtered', 'Consent-filtered outreach sender'], st: 'in_progress', c: 60, p: 'PILOT-APP-2', dep: ['PILOT-APP-2a'], ag: [['bonus', 'codex', 60, 33], ['phayu', 'claude', 33, 1]], ho: [[33, 'bonus', 'codex', 'phayu', 'claude']] });
    mk('PILOT-APP-2c', { t: ['ทดลองส่งผ่าน provider ตัวที่สอง', 'Trial the second messaging provider'], st: 'failed', c: 50, p: 'PILOT-APP-2', ag: [['phayu', 'claude', 50, 44]], bl: [['provider ตอบ rate limit ต่ำเกินใช้งานจริง', 'The provider rate limit is too low for real use']], bAgo: 44 });
    mk('PILOT-APP-2d', { t: ['รอผลสำรวจความพร้อมของโรงเรียน', 'Wait for the school readiness survey'], st: 'pending', c: 75, p: 'PILOT-APP-2', ag: [] });
    mk('PILOT-APP-3', { t: ['ประเมินค่าใช้จ่ายรายเดือนของ pilot', 'Estimate the pilot monthly run cost'], st: 'in_progress', c: 22, by: 'owner', ag: [['bonus', 'codex', 22, 20]] });

    /* ---- APP: the pilot itself (8 months) + a quick fix ---- */
    mk('APP-10', { t: ['Pilot APP ที่โรงเรียนพาร์ทเนอร์ (8 เดือน)', 'APP pilot at partner schools (8 months)'], st: 'in_progress', c: 245, by: 'owner', ag: [['angpao', 'claude', 245, 0]] });
    mk('APP-10a', { t: ['เตรียมข้อมูลชั้นเรียนแบบ aggregate', 'Prepare aggregate class data'], st: 'completed', c: 240, d: 200, p: 'APP-10', qa: true, ag: [['phayu', 'claude', 240, 200]] });
    mk('APP-10b', { t: ['dashboard ครูผู้สอน (กลุ่ม < 5 ซ่อน)', 'Teacher dashboard (groups < 5 hidden)'], st: 'completed', c: 205, d: 120, p: 'APP-10', dep: ['APP-10a'], qa: true, ag: [['timsum', 'claude', 205, 120], ['bonus', 'codex', 150, 130]], ho: [[130, 'bonus', 'codex', 'timsum', 'claude']] });
    mk('APP-10c', { t: ['รายงานผลรายเดือนให้โรงเรียน', 'Monthly report for schools'], st: 'in_progress', c: 118, p: 'APP-10', dep: ['APP-10b'], ag: [['timsum', 'claude', 118, 2]] });
    mk('APP-10d', { t: ['รอ consent ฉบับใหม่จากฝ่ายกฎหมาย', 'New consent wording from legal'], st: 'blocked', c: 70, p: 'APP-10', ag: [['angpao', 'claude', 70, 52]], bl: [['รอฝ่ายกฎหมายตอบ — ติดมา 7 สัปดาห์', 'Waiting on legal — stuck for 7 weeks']], bAgo: 52 });
    mk('APP-11', { t: ['แก้ไขข้อความแจ้งเตือนที่ตัดคำผิด', 'Fix a truncated notification text'], st: 'completed', c: 6, d: 5, by: 'owner', ag: [['phayu', 'claude', 6, 5]], qa: true });
    mk('APP-12', { t: ['ปรับ copy หน้า consent (รอบสอง)', 'Consent page copy — second pass'], st: 'in_progress', c: 2, by: 'owner', ag: [['timsum', 'claude', 2, 0]] });

    /* ---- no prefix: loose, older work ---- */
    mk('tidy-backlog', { t: ['จัด backlog เก่าให้เป็นระเบียบ', 'Tidy the old backlog'], st: 'in_progress', c: 95, by: 'unknown', ag: [['angpao', 'claude', 95, 60]] });
    mk('docs-refresh', { t: ['อัปเดตเอกสารวิธีใช้ office', 'Refresh the office how-to docs'], st: 'completed', c: 130, d: 126, by: 'unknown', ag: [['bonus', 'claude', 130, 126]] });
    mk('hotfix-timezone', { t: ['hotfix: เวลาแสดงผิดโซน', 'Hotfix: wrong timezone in a label'], st: 'completed', c: 1, d: 0.2, by: 'owner', ag: [['phayu', 'claude', 1, 0]] });

    /* ---- procedural fill: scale test (tmN) + enough variety by default ---- */
    const target = Math.max(N, 0);
    const lanePrefix = ['CORE', 'PILOT-APP', 'APP', ''];
    // many lanes: a few big ones (like a real workspace: OFFICE, WORKFLOW-UPGRADE, …) and a long tail of one-task lanes, "" = Other
    const BIGLANES = ['OFFICE', 'WORKFLOW-UPGRADE', 'LIFT', 'UI', 'DAYBLIGHT', 'PO-ONB-B-WREN'];
    const manyLanes = [];
    for (let i = 0; i < NL; i++) manyLanes.push(i < BIGLANES.length ? BIGLANES[i] : i === BIGLANES.length ? '' : 'LN-' + String(i).padStart(3, '0'));
    let tail = 0;
    const pickLane = () => {
      const r = rnd();
      if (r < 0.45) return manyLanes[Math.floor(rnd() * Math.min(manyLanes.length, 6))]; // the big ones
      if (r < 0.6) return ''; // Other
      return manyLanes[(tail++ % (manyLanes.length - BIGLANES.length - 1)) + BIGLANES.length + 1]; // the long tail, every lane hit in turn
    };
    const titleTh = ['รวมข้อมูลรายสัปดาห์', 'ตรวจสอบสิทธิ์ผู้ใช้', 'ปรับหน้ารายงาน', 'แก้ bug เรื่องเวลา', 'เขียนเทสต์เพิ่ม', 'ย้าย config', 'ทบทวน copy', 'เตรียมข้อมูลตัวอย่าง', 'ตรวจ log ผิดปกติ', 'อัปเดต dependency'];
    const titleEn = ['Weekly data roll-up', 'User access check', 'Report page tweaks', 'Timezone bug fix', 'More tests', 'Move config', 'Copy review', 'Prepare sample data', 'Odd-log check', 'Dependency update'];
    let counter = 100;
    while (tasks.size < Math.max(70, target)) {
      const lane = NL ? pickLane() : pick(lanePrefix);
      const n = counter++;
      const alpha = (x) => { let r = ''; do { r = String.fromCharCode(97 + (x % 26)) + r; x = Math.floor(x / 26); } while (x > 0); return r; };
      const rc = Math.floor(rnd() * (target > 120 ? 730 : 420)) + 1;
      const long = rnd() < 0.18;
      const rdone = rnd() < 0.7 ? Math.max(0, rc - (long ? 20 + Math.floor(rnd() * 200) : 1 + Math.floor(rnd() * 14))) : null;
      const st = rdone != null ? 'completed' : pick(['in_progress', 'in_progress', 'pending', 'blocked']);
      const ti = Math.floor(rnd() * titleTh.length);
      const [role, eng] = pick(ROLES);
      const root = lane ? `${lane}-${n}` : `chore-${alpha(n)}`;
      const laneName = NL ? lane : undefined; // '' = no lane (shown as Other)
      mk(root, { t: [titleTh[ti] + ' #' + n, titleEn[ti] + ' #' + n], st, c: rc, d: rdone, by: pick(['owner', 'angpao', 'angpao', 'unknown']), lane: laneName, ag: [[role, eng, rc, rdone == null ? Math.max(0, rc - (long ? 90 : 5)) : rdone]], qa: rdone != null && rnd() < 0.6, bl: st === 'blocked' ? [['รอข้อมูลจากทีมอื่น', 'Waiting on another team']] : null, bAgo: Math.max(0, rc - 3) });
      const kids = rnd() < 0.55 ? 1 + Math.floor(rnd() * 3) : 0;
      for (let k = 0; k < kids; k++) {
        const kc = Math.max(0, rc - 1 - Math.floor(rnd() * 6));
        const kdone = rdone != null ? Math.max(rdone, kc - 1 - Math.floor(rnd() * 5)) : rnd() < 0.5 ? Math.max(0, kc - 1) : null;
        const [kr, ke] = pick(ROLES);
        mk(lane ? `${root}${String.fromCharCode(97 + k)}` : `${root}-${String.fromCharCode(97 + k)}`, { t: [titleTh[(ti + k + 1) % 10] + ' (ย่อย)', titleEn[(ti + k + 1) % 10] + ' (sub)'], st: kdone != null ? 'completed' : pick(['in_progress', 'pending']), c: kc, d: kdone, p: root, ag: [[kr, ke, kc, kdone == null ? 0 : kdone]], dep: k > 0 ? [lane ? `${root}${String.fromCharCode(96 + k)}` : `${root}-${String.fromCharCode(96 + k)}`] : [] });
      }
    }

    const list = [...tasks.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const exists = new Set(list.map((t) => t.id));
    const edges = [];
    for (const t of list) {
      if (t.parent && exists.has(t.parent)) edges.push({ from: t.parent, to: t.id, kind: 'parent' });
      for (const d of t.dependsOn) if (exists.has(d)) edges.push({ from: t.id, to: d, kind: 'depends' });
      for (const r of t.related) if (exists.has(r) && !edges.some((e) => e.kind === 'related' && ((e.from === r && e.to === t.id) || (e.from === t.id && e.to === r)))) edges.push({ from: t.id, to: r, kind: 'related' });
    }
    return { ok: true, tasks: list, edges, malformed: 0, generatedAt: iso(NOW), sig: 'mock-' + list.length };
  };
})();

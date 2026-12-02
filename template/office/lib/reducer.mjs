// events (oldest → newest) → { agents, limits, timeline }. Pure: no I/O, `now` injected.
//
// Round 8: every agent also carries what the teammate drawer shows (contract C) and who it belongs to (H):
//   sessionId      the อั่งเปา session that summoned it: event.officeSessionId (sticky) → spawn registry →
//                  console chat map → inherited from its parent (nested delegation) → null
//   parentAgentId  who woke it (SubagentStart parent / spawn --parent / bridge requestedBy.agentId)
//   via            subagent | spawn | bridge | console | session (the orchestrator's own chat) | null
//   feed[]         last FEED_MAX activities { ts, kind, text, tool?, ok? } — redacted summaries only
//   files[]        files touched { path, op: read|write, ts } (≤ FILES_MAX, newest last)
//   media[]        images it produced { path?, ext, ts } (paths only when a tool named the file)
//   activityCode   language-neutral id when `activity` is a server placeholder (thinking|starting|done|exit|waiting|
//                  needs_input|session_end|subagent_start|subagent_done|codex_turn_start|codex_turn_complete|compact|
//                  stop_error|limit_log|error|process_gone) — null when activity is a tool / free text. feed[].code likewise.
//   report         final message summary (SubagentStop / Stop / bridge reply), task = the brief
// Round 10 (task rooms):
//   taskType       research | dev | design | qa | null — from the delegated brief (subagent / bridge / spawn:
//                  subagent_spawn detail.brief, bridge detail.workMode "review" → qa) or the live hint (≥ 60% of the
//                  last 8 tools are web tools → research). Changes at most once per RESEAT_MS (lib/tasktype.mjs).
//   taskSource     'task' (the brief) | 'live' (the web-tool hint) | null
// v1.8.2 (child topic):
//   topic          what a spawned child works on, ≤ TOPIC_LEN graphemes (cat label · Monitor row · drawer header);
//   topicFull      the same, ≤120 chars (tooltips). Both '' for an agent nobody spawned (an orchestrator session cat).
//                  Strongest source wins, the first one of a rank stays (TOPIC_RANK): explicit brief (wrapper --task,
//                  bridge goal, the parent's Agent description / spawn_agent message joined by the exact child id) →
//                  a guessed brief (Claude SubagentStart's oldest-brief-of-its-type claim) → the child's first prompt.
export const ACTIVE_WINDOW_MS = 90 * 1000;
const FORGET_AFTER_MS = 60 * 60 * 1000; // hide finished/idle agents after 1h of silence (unless their session is open)
export const FEED_MAX = 30;
export const FILES_MAX = 50;
// r20: every value an agent's `via` can take (the drawer shows O.t('dr.via.' + via); test/r20-carry.test.mjs keeps
// this list, the emitters and both i18n dictionaries in step)
export const AGENT_VIA = Object.freeze(['subagent', 'spawn', 'bridge', 'console', 'session', 'external']);
const MEDIA_MAX = 20;
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const IMAGE_RE = /\.(png|jpe?g|webp|gif)$/i;
const ORCHESTRATOR = 'angpao';
import { promptTitle, isInternalPrompt, briefTopic, promptTopic, cutGraphemes } from './title.mjs';
import { classifyTask, newTaskState, retype, LIVE_WINDOW } from './tasktype.mjs';
const STOP_PLACEHOLDERS = new Set(['session end', 'หยุดรอคำสั่ง', 'codex turn complete']);

// detail.topicSource → rank; 'task' = wrapper --task / bridge goal, 'join' = the parent's brief matched by exact id
export const TOPIC_RANK = Object.freeze({ prompt: 1, guess: 2, task: 3, join: 3 });

const defaultLimit = () => ({ level: 'ok', usedPercent: null, resetAt: null, source: 'unknown' });

const activityOf = (ev) => {
  const d = ev.detail || {};
  if (d.command) return ev.summary || d.command;
  if (d.tool) return d.file ? `${d.tool} ${d.file}` : d.tool;
  return ev.summary || '';
};

// options:
//   registry   .office/agents.json (+ bridge running entries): { [agentId]: { task, parentAgentId, sessionId, via, … } }
//   chats      { [agentId]: { chatId, sessionId, kind } } — console chat agents (lib/chat.mjs)
//   keepSessions  Set of session ids that are not ended: their agents are never forgotten (paused team naps)
export const reduce = (events, { now = Date.now(), registry = {}, timelineSize = 50, chats = {}, keepSessions = new Set() } = {}) => {
  const agents = new Map();
  const limits = { claude: defaultLimit(), codex: defaultLimit() };

  const touch = (ev, role = ev.role, engine = ev.engine, agentId = ev.agentId) => {
    let a = agents.get(agentId);
    if (!a) {
      a = {
        agentId,
        role,
        engine,
        status: 'idle',
        activity: '',
        activityCode: null,
        task: '',
        since: ev.ts,
        lastTs: ev.ts,
        firstTs: ev.ts,
        parentAgentId: null,
        sessionId: null,
        via: null,
        feed: [],
        files: [],
        media: [],
        report: '',
        doneAt: null,
        tt: newTaskState(),
        source: null,
        threadId: null,
        firstPrompt: '',
        liveTitle: '',
        ended: false,
        topic: '',
        topicRank: 0,
      };
      agents.set(agentId, a);
      if (pendingTopic.has(agentId)) {
        setTopic(a, pendingTopic.get(agentId), TOPIC_RANK.join);
        pendingTopic.delete(agentId);
      }
    }
    if (role && role !== 'user' && role !== 'unassigned' && (a.role === 'unassigned' || a.role === ORCHESTRATOR)) a.role = role;
    if (!a.sessionId && ev.officeSessionId) a.sessionId = ev.officeSessionId;
    // r19: where it runs (office wins: a resumed office thread stays office) + its own engine thread when top-level
    if (ev.source && (!a.source || ev.source === 'office')) a.source = ev.source;
    if (!a.threadId && ev.sessionId && (ev.sessionId === agentId || agentId === `codex-${ev.sessionId}`)) a.threadId = ev.sessionId;
    a.lastTs = ev.ts;
    return a;
  };

  const setStatus = (a, status, ts) => {
    if (a.status !== status) {
      a.status = status;
      a.since = ts;
    }
    if (status === 'done' || status === 'error') a.doneAt = ts;
    else if (status === 'working' || status === 'thinking') a.doneAt = null;
  };
  // r9 QA: a feed line the server wrote in the workspace language also carries `code` (+ exitCode) so the UI can
  // show it in the viewer's language; `text` stays as the fallback
  const feed = (a, entry) => {
    if (code && entry.kind !== 'tool') {
      entry.code = code;
      if (exitCode !== undefined) entry.exitCode = exitCode;
    }
    a.feed.push(entry);
    if (a.feed.length > FEED_MAX) a.feed.splice(0, a.feed.length - FEED_MAX);
  };
  const file = (a, ev) => {
    const d = ev.detail || {};
    if (!d.file || typeof d.file !== 'string') return;
    const op = WRITE_TOOLS.has(d.tool) ? 'write' : 'read';
    const prev = a.files.findIndex((f) => f.path === d.file);
    const entry = { path: d.file, op: prev >= 0 && a.files[prev].op === 'write' ? 'write' : op, ts: ev.ts };
    if (prev >= 0) a.files.splice(prev, 1);
    a.files.push(entry);
    if (a.files.length > FILES_MAX) a.files.splice(0, a.files.length - FILES_MAX);
    if (op === 'write' && IMAGE_RE.test(d.file) && !a.media.some((m) => m.path === d.file)) {
      a.media.push({ path: d.file, ext: d.file.split('.').pop().toLowerCase(), ts: ev.ts });
      if (a.media.length > MEDIA_MAX) a.media.shift();
    }
  };

  // v1.8.2: a topic only replaces a weaker one; the first of a rank stays (a later wrapper prompt never beats --task)
  const setTopic = (a, text, rank, { prompt = false } = {}) => {
    if (!a || !text || rank <= a.topicRank) return;
    const t = prompt ? promptTopic(text) : briefTopic(text);
    if (!t) return;
    a.topic = t;
    a.topicRank = rank;
  };
  // the exact join (the parent's Agent call result names the child) arrived before the child's first event
  const pendingTopic = new Map();

  let code = null; // detail.code of the event being reduced (language-neutral id of a server placeholder text)
  let exitCode;
  // r19 dedupe: one Claude/Codex session id = at most one orchestrator cat. An office session's thread resumed from VS Code
  // or a terminal (hook events keyed by the bare session id) joins the office cat that owns that thread.
  const ownerOfThread = new Map();
  // v1.8.1: Claude Code runs some built-in tools (WebFetch …) in an internal subagent (agent_type empty or a built-in
  // helper such as "web-fetch"). Its events carry the PARENT's session id. Such a helper (role "unassigned") is folded into
  // the agent that launched it: the agent of that session with the newest OPEN Agent / Task / WebFetch call (a roster
  // subagent's own call is newer than the top-level Agent call that spawned it), else the top-level session cat or a
  // wrapper child (bin/spawn.mjs), else a roster cat of that session. Its tool events become that agent's activity and it
  // never gets a cat of its own. A real Agent-tool type with no roster match (Explore, general-purpose, Plan …) keeps its
  // own generic helper cat (v1.8.0). Legacy events with no agent_type anywhere are treated as internal.
  const nativeSubagents = new Set(); // agent ids that got a SubagentStart (via "subagent")
  const topOwner = new Map(); // claude session id → agent id of the top-level / wrapper agent running it
  const anyOwner = new Map(); // claude session id → the latest known non-helper agent with that session id
  const NATIVE_ID = /^a[0-9a-f]{16,}$/;
  const OWNER_KINDS = new Set(['session_start', 'prompt', 'turn_start', 'tool_start', 'tool_end', 'stop', 'subagent_spawn']);
  const INTERNAL_HELPER_TYPES = new Set(['', 'web-fetch']);
  const typeOf = new Map(); // agent id → agent_type seen on any of its events (detail.agentType)
  const internalHelper = (id) => !typeOf.has(id) || INTERNAL_HELPER_TYPES.has(typeOf.get(id));
  const DELEGATING_TOOLS = new Set(['Agent', 'Task', 'WebFetch']);
  const OPEN_CALL_MS = 15 * 60 * 1000; // an open call older than this (lost tool_end) no longer claims helpers
  const openCalls = new Map(); // claude session id → Map(agent id → { n, ts }) of open delegating calls
  const launcherOf = (sid, self, ts) => {
    let best = null;
    const t = Date.parse(ts) || 0;
    for (const [id, c] of openCalls.get(sid) || []) {
      if (id === self || c.n <= 0 || !agents.has(id) || t - c.at > OPEN_CALL_MS) continue;
      if (!best || c.at >= best.at) best = { id, at: c.at };
    }
    return best ? best.id : null;
  };
  for (const raw of events) {
    if (!raw || !raw.kind) continue;
    let ev = raw;
    if (ev.role === ORCHESTRATOR && ev.officeSessionId && ev.sessionId && ev.agentId !== ev.sessionId && !ownerOfThread.has(ev.sessionId) && ['session_start', 'prompt', 'turn_start', 'tool_start', 'stop'].includes(ev.kind)) {
      ownerOfThread.set(ev.sessionId, ev.agentId);
    }
    if (ev.sessionId && ev.agentId === ev.sessionId && ownerOfThread.has(ev.sessionId)) ev = { ...ev, agentId: ownerOfThread.get(ev.sessionId), officeSessionId: ev.officeSessionId || null };
    let folded = false;
    if (ev.engine !== 'codex' && ev.sessionId && ev.agentId && ev.agentId !== ev.sessionId) {
      const ty = (ev.detail || {}).agentType;
      if (typeof ty === 'string' && !(typeOf.has(ev.agentId) && !ty.trim())) typeOf.set(ev.agentId, ty.trim().toLowerCase());
      if (ev.role === 'unassigned' && internalHelper(ev.agentId)) {
        const owner = launcherOf(ev.sessionId, ev.agentId, ev.ts) || topOwner.get(ev.sessionId) || anyOwner.get(ev.sessionId);
        if (owner && owner !== ev.agentId && agents.has(owner)) {
          // only its tool activity is the owner's; its own start / stop / done would wrongly start or finish the owner
          if (ev.kind !== 'tool_start' && ev.kind !== 'tool_end') continue;
          ev = { ...ev, agentId: owner, role: agents.get(owner).role, detail: { ...(ev.detail || {}), helper: ev.agentId } };
          folded = true;
        }
      } else if (ev.role && ev.role !== 'user' && ev.role !== 'unassigned' && OWNER_KINDS.has(ev.kind)) {
        if (ev.kind === 'subagent_spawn' && (ev.detail || {}).via === 'subagent') nativeSubagents.add(ev.agentId);
        if (!nativeSubagents.has(ev.agentId) && !NATIVE_ID.test(ev.agentId)) {
          if (!topOwner.has(ev.sessionId)) topOwner.set(ev.sessionId, ev.agentId);
        } else anyOwner.set(ev.sessionId, ev.agentId);
      }
    }
    if (ev.sessionId && ev.agentId === ev.sessionId && ev.role !== 'unassigned' && !topOwner.has(ev.sessionId) && OWNER_KINDS.has(ev.kind)) topOwner.set(ev.sessionId, ev.agentId);
    const d = ev.detail || {};
    // open Agent / Task / WebFetch calls per session — who launched the next internal helper (not a helper's own calls)
    if (!folded && ev.engine !== 'codex' && ev.sessionId && ev.agentId && !(ev.role === 'unassigned' && internalHelper(ev.agentId))) {
      const calls = openCalls.get(ev.sessionId) || openCalls.set(ev.sessionId, new Map()).get(ev.sessionId);
      if ((ev.kind === 'tool_start' || ev.kind === 'tool_end') && DELEGATING_TOOLS.has(d.tool)) {
        const c = calls.get(ev.agentId) || { n: 0, at: 0 };
        if (ev.kind === 'tool_start') calls.set(ev.agentId, { n: c.n + 1, at: Date.parse(ev.ts) || 0 });
        else if (c.n > 1) calls.set(ev.agentId, { ...c, n: c.n - 1 });
        else calls.delete(ev.agentId);
      } else if (['stop', 'subagent_done', 'session_end', 'error'].includes(ev.kind)) calls.delete(ev.agentId);
    }
    // v1.8.2: the parent's Agent result names its child (PostToolUse tool_response.agentId) → that child's topic is the
    // description of that very call — fixes two same-type children whose SubagentStart claimed each other's brief
    if (ev.kind === 'tool_end' && typeof d.childAgentId === 'string' && d.childAgentId && d.topic && d.childAgentId !== ev.agentId) {
      if (agents.has(d.childAgentId)) setTopic(agents.get(d.childAgentId), d.topic, TOPIC_RANK.join);
      else if (!pendingTopic.has(d.childAgentId)) pendingTopic.set(d.childAgentId, d.topic);
    }
    code = typeof d.code === 'string' ? d.code : null;
    exitCode = typeof d.exitCode === 'number' ? d.exitCode : undefined;
    switch (ev.kind) {
      case 'session_start': {
        const a = touch(ev);
        a.ended = false;
        a.stoppedAt = null;
        if (!a.consoleTurn) setStatus(a, 'idle', ev.ts);
        break;
      }
      case 'turn_start':
      case 'turn_end': {
        const a = touch(ev);
        a.consoleTurn = ev.kind === 'turn_start';
        a.activity = ev.summary || '';
        a.activityCode = code;
        const failed = !a.consoleTurn && d.ok === false && !d.stopped;
        feed(a, { ts: ev.ts, kind: failed ? 'error' : 'status', text: a.activity, ...(failed ? { ok: false } : {}) });
        setStatus(a, a.consoleTurn ? 'working' : failed ? 'error' : 'idle', ev.ts);
        break;
      }
      case 'prompt': {
        const a = touch(ev);
        a.ended = false;
        a.stoppedAt = null;
        // r22c: a <task-notification> / system reminder Claude Code injects is not the user's task
        const internal = d.internal === true || isInternalPrompt(ev.summary);
        if (!a.firstPrompt && ev.summary && !internal) a.firstPrompt = ev.summary;
        // v1.8.1: the session title follows the latest MEANINGFUL prompt (a slash command / skill body / "ok" keeps it).
        // r22c: the hook's title comes from the full prompt (the summary is cut at 140 chars); older events fall back
        const live = typeof d.title === 'string' ? d.title || null : ev.summary ? promptTitle(ev.summary) : null;
        if (live && !internal) a.liveTitle = live;
        // the latest prompt is the task — except for a delegated teammate, whose task is the brief it got
        // v1.8.2: a wrapper child (spawn --task) keeps its brief too — its first prompt is persona + task text
        if (ev.summary && !internal && !(a.task && ['subagent', 'bridge', 'spawn'].includes(a.via))) a.task = ev.summary;
        if (!internal) setTopic(a, typeof d.title === 'string' && d.title ? d.title : ev.summary, TOPIC_RANK.prompt, { prompt: true });
        a.activity = 'กำลังคิด…';
        a.activityCode = 'thinking';
        feed(a, { ts: ev.ts, kind: 'prompt', text: ev.summary || '' });
        setStatus(a, 'thinking', ev.ts);
        break;
      }
      case 'tool_start':
      case 'tool_end': {
        // a folded helper's late event never wakes a finished owner
        if (folded && ['done', 'error'].includes(agents.get(ev.agentId).status)) break;
        const a = touch(ev);
        if (a.status === 'done' && ev.kind === 'tool_end') break;
        a.activity = activityOf(ev);
        a.activityCode = null;
        if (ev.kind === 'tool_start') {
          feed(a, { ts: ev.ts, kind: 'tool', tool: d.tool || null, text: ev.summary || activityOf(ev), ...(d.callId ? { callId: d.callId } : {}) });
          file(a, ev);
          if (d.tool) {
            a.tt.tools.push(String(d.tool));
            if (a.tt.tools.length > LIVE_WINDOW) a.tt.tools.shift();
            retype(a.tt, ev.ts);
          }
        } else {
          // mark the matching open entry ✅ / ❌ (or add one when the start was missed)
          const open = [...a.feed].reverse().find((f) => f.kind === 'tool' && f.ok === undefined && (d.callId ? f.callId === d.callId : f.tool === (d.tool || null)));
          if (open) open.ok = d.ok !== false;
          else {
            feed(a, { ts: ev.ts, kind: 'tool', tool: d.tool || null, text: ev.summary || activityOf(ev), ok: d.ok !== false });
            file(a, ev);
          }
        }
        setStatus(a, 'working', ev.ts);
        break;
      }
      case 'status': {
        // r19: SessionEnd of a VS Code / terminal session (hooks/claude-hook.mjs) → that cat leaves now
        if (code === 'session_end' && d.ended) {
          if (agents.has(ev.agentId)) {
            const e = agents.get(ev.agentId);
            e.ended = true;
            e.endedAt = ev.ts;
            e.lastTs = ev.ts;
            if (!['done', 'error'].includes(e.status)) setStatus(e, 'idle', ev.ts);
          }
          break;
        }
        // v1.8.2: a late topic (Codex spawn_agent result joined to an already running child) — lifecycle untouched.
        // r23b: no touch() — a topic-only event must not create, wake or extend (lastTs) a child that already finished
        if (d.topic && !ev.summary && !code && !d.state) {
          if (agents.has(ev.agentId)) setTopic(agents.get(ev.agentId), d.topic, TOPIC_RANK[d.topicSource] || TOPIC_RANK.guess);
          else if (!pendingTopic.has(ev.agentId)) pendingTopic.set(ev.agentId, d.topic);
          break;
        }
        const a = touch(ev);
        if (code === 'codex_turn_start') {
          a.turnId = d.turnId;
          setStatus(a, 'thinking', ev.ts);
        }
        if (d.state === 'waiting') {
          a.activity = ev.summary || 'รอ input';
          a.activityCode = ev.summary ? code : 'waiting';
          setStatus(a, 'waiting', ev.ts);
        } else if (ev.summary) {
          a.activity = ev.summary;
          a.activityCode = code;
        }
        if (ev.summary) feed(a, { ts: ev.ts, kind: 'status', text: ev.summary });
        break;
      }
      case 'subagent_spawn': {
        const a = touch(ev);
        a.parentAgentId = d.parentAgentId || a.parentAgentId;
        if (d.via && !a.via) a.via = d.via;
        if (d.brief || ev.summary) a.task = d.brief || ev.summary;
        // v1.8.2: the emitter's topic (+ source); an older event: a wrapper / bridge brief is explicit, a native one a guess
        if (d.topic) setTopic(a, d.topic, TOPIC_RANK[d.topicSource] || TOPIC_RANK.guess);
        else if (d.brief) setTopic(a, d.brief, ['spawn', 'bridge'].includes(d.via) ? TOPIC_RANK.task : TOPIC_RANK.guess);
        // only a real brief is classified — the "<agent_type> เริ่มงาน" placeholder would match its own role name
        if (d.brief || d.workMode) {
          a.tt.base = classifyTask(d.brief || '', { workMode: d.workMode });
          a.tt.tools = [];
          retype(a.tt, ev.ts);
        }
        a.activity = 'เริ่มงาน';
        a.activityCode = 'starting';
        a.report = '';
        feed(a, { ts: ev.ts, kind: 'spawn', text: ev.summary || '' });
        setStatus(a, 'thinking', ev.ts);
        break;
      }
      case 'subagent_done': {
        // r19 (owner field report "อั่งเปาเต็มออฟฟิศ"): a completion with no spawn and no known agent never creates a cat —
        // Claude Code's internal helpers fire a bare SubagentStop (empty agent_type) that used to become a new อั่งเปา
        if (!agents.has(ev.agentId) && (d.via === 'subagent' || !registry[ev.agentId])) break;
        const a = touch(ev);
        const failed = typeof d.exitCode === 'number' && d.exitCode !== 0;
        a.activity = ev.summary || (failed ? `exit ${d.exitCode}` : 'เสร็จแล้ว');
        a.activityCode = ev.summary ? code : failed ? 'exit' : 'done';
        // spawn.mjs says "done (exit 0)"; keep the agent's own last message (Stop) as the report then
        if (d.report || (ev.summary && (d.via === 'subagent' || d.via === 'bridge' || !a.report))) a.report = d.report || ev.summary;
        feed(a, { ts: ev.ts, kind: 'done', text: ev.summary || '', ok: !failed });
        setStatus(a, failed ? 'error' : 'done', ev.ts);
        break;
      }
      case 'stop': {
        const a = touch(ev);
        if (a.turnId && d.turnId && a.turnId !== d.turnId) break;
        a.activity = ev.summary || '';
        a.activityCode = code;
        // the agent's last message; "session end" / "waiting" placeholders never replace a real report
        if (d.report) a.report = d.report;
        else if (ev.summary && !a.report && !STOP_PLACEHOLDERS.has(ev.summary)) a.report = ev.summary;
        if (!a.consoleTurn && a.status !== 'done' && a.status !== 'error') setStatus(a, 'idle', ev.ts);
        a.stoppedAt = a.consoleTurn ? null : ev.ts; // v1.8.1: a wrapper child's turn ended → its helpers settle
        break;
      }
      case 'error': {
        const a = touch(ev);
        a.activity = ev.summary || 'error';
        a.activityCode = ev.summary ? code : 'error';
        feed(a, { ts: ev.ts, kind: 'error', text: ev.summary || 'error', ok: false });
        setStatus(a, 'error', ev.ts);
        break;
      }
      case 'media': {
        if (!agents.has(ev.agentId)) break;
        const a = agents.get(ev.agentId);
        a.lastTs = ev.ts;
        if (d.media === 'produced') {
          a.media.push({ path: null, ext: d.ext || '', ts: ev.ts });
          if (a.media.length > MEDIA_MAX) a.media.shift();
        }
        feed(a, { ts: ev.ts, kind: 'media', text: ev.summary || '🖼️' });
        break;
      }
      case 'limit': {
        const engine = ev.engine === 'codex' ? 'codex' : 'claude';
        limits[engine] = {
          level: ['ok', 'warn', 'hit'].includes(d.level) ? d.level : 'ok',
          usedPercent: typeof d.usedPercent === 'number' ? d.usedPercent : null,
          resetAt: d.resetAt || null,
          source: d.source || 'unknown',
          updatedAt: ev.ts,
          ...(d.windows && typeof d.windows === 'object' ? { windows: d.windows } : {}),
        };
        if (d.level === 'hit' && agents.has(ev.agentId)) setStatus(agents.get(ev.agentId), 'limited', ev.ts);
        break;
      }
      default:
        // handoff / request / reply: timeline only, but they prove the agent is alive.
        if (agents.has(ev.agentId)) agents.get(ev.agentId).lastTs = ev.ts;
    }
  }

  // A window whose reset time has passed is no longer limited.
  for (const engine of Object.keys(limits)) {
    const l = limits[engine];
    if (l.resetAt && Date.parse(l.resetAt) <= now && l.level !== 'ok' && l.source !== 'manual') {
      limits[engine] = { ...l, level: 'ok', usedPercent: null };
    }
  }

  // Merge spawn registry / console chats; resolve sessions (nested delegation inherits the parent's).
  for (const a of agents.values()) {
    const reg = registry[a.agentId];
    if (reg) {
      if (!a.task && reg.task) a.task = reg.task;
      // a wrapper / bridge run's registry task is its explicit brief (the spawn event may have rolled out of the window);
      // a bridge entry carries its own `topic` ('' when the packet had no goal — never the bare taskId)
      const regTopic = typeof reg.topic === 'string' ? reg.topic : reg.task;
      if (regTopic && !chats[a.agentId] && (reg.via === 'bridge' || a.via === 'spawn' || a.via === 'bridge')) setTopic(a, regTopic, TOPIC_RANK.task);
      if (reg.parentAgentId && !a.parentAgentId) a.parentAgentId = reg.parentAgentId;
      if (reg.sessionId && !a.sessionId) a.sessionId = reg.sessionId;
      if (reg.via && !a.via) a.via = reg.via;
    }
    const chat = chats[a.agentId];
    if (chat) {
      a.via = chat.kind === 'session' ? 'session' : 'console';
      if (!a.sessionId) a.sessionId = chat.sessionId || null;
      if (chat.title) a.task = chat.title; // the first prompt carries the persona context — show the chat title
    }
    if (!a.via && a.agentId.startsWith('bridge-')) a.via = 'bridge';
  }
  // r19: a child whose parent was given as a bare engine session id (spawn --parent-session / CLAUDE_CODE_SESSION_ID) that
  // an office cat owns → that cat
  for (const a of agents.values()) if (a.parentAgentId && !agents.has(a.parentAgentId) && ownerOfThread.has(a.parentAgentId)) a.parentAgentId = ownerOfThread.get(a.parentAgentId);
  const sessionOf = (a, seen = new Set()) => {
    if (a.sessionId || !a.parentAgentId || seen.has(a.agentId)) return a.sessionId;
    seen.add(a.agentId);
    const parent = agents.get(a.parentAgentId);
    const regParent = registry[a.parentAgentId];
    const chatParent = chats[a.parentAgentId];
    a.sessionId = (parent && sessionOf(parent, seen)) || regParent?.sessionId || chatParent?.sessionId || null;
    return a.sessionId;
  };
  for (const a of agents.values()) sessionOf(a);
  // r20b (QA r20): a session that ENDED takes its delegation tree with it — a child (nested too) still marked running
  // whose last event is not newer than the end never got its SubagentStop (e.g. an empty agent_type): it is settled
  // instead of "thinking" forever and pinning the office size. A live registered process is kept.
  // v1.8.1: "ended" also covers a wrapper child (bin/spawn.mjs) whose process exited (subagent_done → done / error) or
  // whose session stopped (Stop / SessionEnd — `claude -p` ends there), and the settled child is DONE at the parent's end
  // EVENT time (not now): on a replay at boot an old child is long past its nap and is not drawn again.
  const wrapper = (p) => p.via === 'spawn' || Boolean(registry[p.agentId]);
  const endOf = (p) => {
    if (p.ended && p.endedAt) return { at: p.endedAt, code: 'session_end' };
    if (['done', 'error'].includes(p.status) && p.doneAt && (wrapper(p) || p.via === 'subagent')) return { at: p.doneAt, code: 'done' };
    if (p.stoppedAt && p.status === 'idle' && wrapper(p)) return { at: p.stoppedAt, code: 'session_end' };
    return null;
  };
  const endedAncestor = (a) => {
    const seen = new Set([a.agentId]);
    for (let p = agents.get(a.parentAgentId); p && !seen.has(p.agentId); p = agents.get(p.parentAgentId)) {
      seen.add(p.agentId);
      const end = endOf(p);
      if (end) return end;
    }
    return null;
  };
  for (const a of agents.values()) {
    if (!['working', 'thinking', 'waiting'].includes(a.status) || !a.parentAgentId) continue;
    const reg = registry[a.agentId];
    if (reg && reg.status === 'running' && reg.alive !== false) continue;
    const end = endedAncestor(a);
    if (!end || Date.parse(a.lastTs) > Date.parse(end.at)) continue;
    setStatus(a, 'done', end.at);
    a.ended = true;
    a.activityCode = end.code;
    a.activity = end.code === 'done' ? 'เสร็จแล้ว' : 'session end';
  }
  const nowIso = new Date(now).toISOString();
  for (const a of agents.values()) retype(a.tt, nowIso); // a switch held back by the hysteresis lands once it is due

  const list = [];
  for (const a of agents.values()) {
    const reg = registry[a.agentId];
    const age = now - Date.parse(a.lastTs);
    if ((a.status === 'working' || a.status === 'thinking') && age > ACTIVE_WINDOW_MS) {
      // a registered child process that is still alive is "thinking", not idle
      if (!(reg && reg.status === 'running' && reg.alive !== false)) {
        a.status = 'idle';
        a.since = new Date(Date.parse(a.lastTs) + ACTIVE_WINDOW_MS).toISOString();
      }
    }
    if (reg && reg.status === 'running' && reg.alive === false && !['done', 'error'].includes(a.status)) {
      a.status = 'error';
      a.activity = 'process หายไป (ไม่มี exit event)';
      a.activityCode = 'process_gone';
      a.doneAt = a.lastTs;
    }
    if (a.status === 'limited' && limits[a.engine].level !== 'hit') a.status = 'idle';
    const keep = ['working', 'thinking', 'waiting', 'limited'].includes(a.status) || age < FORGET_AFTER_MS || (a.sessionId && keepSessions.has(a.sessionId));
    if (keep) list.push(a);
  }

  const childTopic = (a) => Boolean(a.topic) && a.role !== ORCHESTRATOR && (Boolean(a.parentAgentId) || ['subagent', 'spawn', 'bridge'].includes(a.via));
  // Stable per-role index (1..n) in order of first appearance.
  list.sort((x, y) => Date.parse(x.firstTs) - Date.parse(y.firstTs));
  const counters = {};
  const out = list.map((a) => {
    counters[a.role] = (counters[a.role] || 0) + 1;
    return {
      agentId: a.agentId,
      role: a.role,
      engine: a.engine,
      status: a.status,
      activity: a.activity,
      activityCode: a.activityCode,
      task: a.task,
      since: a.since,
      startedAt: a.firstTs,
      lastActivityAt: a.lastTs,
      doneAt: ['done', 'error'].includes(a.status) ? a.doneAt || a.lastTs : null,
      parentAgentId: a.parentAgentId,
      sessionId: a.sessionId || null,
      via: a.via,
      source: a.source || (a.engine === 'codex' && !a.via ? 'codex' : null),
      threadId: a.threadId || null,
      firstPrompt: a.firstPrompt || '',
      liveTitle: a.liveTitle || '',
      // v1.8.2: only a spawned child has a topic (an orchestrator's label is its session title)
      ...(childTopic(a) ? { topic: cutGraphemes(a.topic), topicFull: a.topic } : { topic: '', topicFull: '' }),
      ended: a.ended || false,
      taskType: a.role === ORCHESTRATOR ? null : a.tt.type,
      taskSource: a.role === ORCHESTRATOR || !a.tt.type ? null : a.tt.source,
      index: counters[a.role],
      report: a.report,
      feed: a.feed,
      files: a.files,
      media: a.media,
    };
  });

  const timeline = events.slice(-timelineSize).reverse();
  return { agents: out, limits, timeline };
};

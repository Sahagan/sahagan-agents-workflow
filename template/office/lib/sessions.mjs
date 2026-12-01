// อั่งเปา sessions (round 8, contract G/H). A session = one orchestrator console chat (.office/chats.json,
// kind "session"); its id is the chat id. Pure functions — no I/O, `now` injected — so every transition is
// unit-tested (test/sessions.test.mjs).
//
//   active  — a turn is running, or the last turn ended < PAUSE_AFTER_MS ago and nobody paused it
//   paused  — no activity / tab closed (POST /api/session/:id/pause) / server restarted; resumable
//   ended   — the session-end skill turn finished successfully; read-only history from then on
//
// A failed session-end turn leaves the session active with lastError "session_end_failed" (error badge).
// v1.7.0: force_end (the human's "End without running the skill") ends it anyway — no skill turn runs.
export const PAUSE_AFTER_MS = 15 * 60 * 1000;
export const STATES = ['active', 'paused', 'ended'];
export const START_SKILL = 'session-start';
export const END_SKILL = 'session-end';
export const END_POLICIES = ['wait', 'stop', 'detach']; // รอให้เสร็จ / หยุดทั้งหมด / จบ session แต่ปล่อยให้ทำต่อ
export const NAP_MS = 2 * 60 * 1000; // a finished teammate naps on the sofa this long, then walks out

export class SessionError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

const iso = (now) => new Date(now).toISOString();

// What the UI shows for a chat record (null for a non-session chat).
export const effectiveState = (chat, now = Date.now()) => {
  if (!chat || chat.kind !== 'session') return null;
  if (chat.state === 'ended') return 'ended';
  if (chat.status === 'running' || chat.status === 'stopping') return 'active';
  if (chat.state === 'paused') return 'paused';
  const last = Date.parse(chat.updatedAt || '') || 0;
  return now - last > PAUSE_AFTER_MS ? 'paused' : 'active';
};

// Pure transition: returns the fields to merge into the chat record. Throws SessionError when not allowed.
//   turn_start {skill}      a console turn begins (resume when it was paused)
//   turn_end   {ok, skill}  a console turn finished
//   pause | resume          explicit (UI tab closed / session picked)
//   boot                    the server started: no turn can still be running
//   force_end               the human ended it without the session-end skill (stuck / session_end_failed)
export const transition = (chat, event, now = Date.now(), data = {}) => {
  const cur = effectiveState(chat, now);
  if (cur === null) return {};
  switch (event) {
    case 'turn_start':
      if (cur === 'ended') throw new SessionError(409, 'session_ended', 'this session has ended — start a new session (it reads the handoff)');
      return { state: 'active', ...(cur === 'paused' ? { resumedAt: iso(now) } : {}), ...(data.skill === END_SKILL ? { lastError: null } : {}) };
    case 'turn_end':
      if (cur === 'ended') return {}; // force-ended while the turn was still closing: it stays ended
      if (data.skill === END_SKILL) {
        return data.ok ? { state: 'ended', endedAt: iso(now), lastError: null, pendingEnd: null } : { state: 'active', lastError: 'session_end_failed', pendingEnd: null };
      }
      return { state: 'active' };
    case 'pause':
      if (cur === 'ended') throw new SessionError(409, 'session_ended', 'this session has ended');
      return { state: 'paused' };
    case 'resume':
      if (cur === 'ended') throw new SessionError(409, 'session_ended', 'this session has ended — start a new session');
      return cur === 'paused' ? { state: 'active', resumedAt: iso(now), updatedAt: iso(now) } : { state: 'active' };
    case 'force_end':
      if (cur === 'ended') throw new SessionError(409, 'session_ended', 'this session has already ended');
      return { state: 'ended', endedAt: iso(now), lastError: null, pendingEnd: null, forcedEnd: true };
    case 'boot':
      return cur === 'ended' ? {} : { state: 'paused' };
    default:
      throw new SessionError(400, 'bad_transition', `unknown session transition ${event}`);
  }
};

const RUNNING = new Set(['working', 'thinking', 'waiting', 'limited']);
export const isRunning = (agent) => !!agent && RUNNING.has(agent.status);

// Teammates of a session = agents carrying its sessionId, minus the session's own orchestrator agent.
export const teamOf = (agents, session) =>
  agents.filter((a) => a.sessionId === session.chatId && a.agentId !== session.agentId);

// Session-end request → what to do. teammates = teamOf(...).
//   { action: 'ask', running }       teammates still running and no policy → the UI asks (409)
//   { action: 'end', stop: [] }      run the session-end turn now (stop = agentIds to stop first)
//   { action: 'defer' }              policy "wait": end automatically once the team is done
export const planEnd = (teammates, policy) => {
  const running = teammates.filter(isRunning);
  if (policy !== undefined && policy !== null && !END_POLICIES.includes(policy)) throw new SessionError(400, 'bad_policy', `policy must be one of ${END_POLICIES.join(', ')}`);
  if (!running.length) return { action: 'end', stop: [], running: [] };
  if (!policy) return { action: 'ask', running };
  if (policy === 'wait') return { action: 'defer', running };
  if (policy === 'stop') return { action: 'end', stop: running.map((a) => a.agentId), running };
  return { action: 'end', stop: [], running }; // detach: they keep working and leave on their own
};

// Session title until the user's first real message (round 9): "Session · 2026-12-01 14:05" (server local time).
export const defaultTitle = (createdAt) => {
  const d = new Date(Date.parse(createdAt || '') || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  return `Session · ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

// Can "คุยต่อ / continue" reopen this agent's engine session? (GET /api/agent/:id, round 9)
//   agent  — reducer agent; chat — the console chat that owns it (or null); running — isRunning(agent)
// → { resumable, resumeReason } where resumeReason (null when resumable) is one of
//   running | subagent | bridge | session (open the session console instead) | session_ended | no_chat | no_session_key
export const resumeInfo = (agent, chat, running) => {
  const no = (resumeReason) => ({ resumable: false, resumeReason });
  if (agent.via === 'subagent') return no('subagent'); // Claude Agent-tool subagent: lives inside its parent's turn
  if (agent.via === 'bridge') return no('bridge'); // bridge workers are one-shot packets
  if (!chat) return no('no_chat'); // spawn.mjs run without a console chat (e.g. `aw handoff`): no engine session id recorded
  if (chat.kind === 'session') return no(effectiveState(chat) === 'ended' ? 'session_ended' : 'session');
  if (running) return no('running');
  if (!chat.sessionKey) return no('no_session_key');
  return { resumable: true, resumeReason: null };
};

// Snapshot kept in chats.json when the session ends (history view): redacted summaries only.
export const teamSnapshot = (teammates) =>
  teammates.slice(0, 30).map((a) => ({ agentId: a.agentId, role: a.role, engine: a.engine, via: a.via || null, task: a.task || '', report: a.report || '', status: a.status, startedAt: a.startedAt || null, doneAt: a.doneAt || null }));

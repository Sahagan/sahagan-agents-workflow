// Task log v2 — the Node half of scripts/task_log.py (same field rules; parity-tested in test/tasklog-v2.test.mjs).
//
// Task-level fields (inherited from snapshot to snapshot): taskId agent task title status createdAt createdBy
//   parentTaskId dependsOn relatedTaskIds startedAt updatedAt completedAt completedBy{role,engine} files blockers
//   lastAction verificationGate qaApproved
// Event-level fields (one row only, never inherited): event actor{role,engine,model?,effort?,runId?} summary at from
//   to result{exitCode,durationMs,status?} category auto
//
// appendTaskEvent() writes an AUTOMATIC event row (assign / agent_result / handover) for a task Angpao already created.
// The row has no status: an automatic event can never change a task's status (that stays Angpao's decision). It is one
// O_APPEND write of whole lines; Python's flock is not available to Node, which is safe here because an event row
// carries no state that a concurrent snapshot could overwrite. Callers that can afford it (bin/spawn.mjs) go through
// `python3 scripts/task_log.py event -` first, which holds the same lock as `append`.
import fs from 'node:fs';
import path from 'node:path';

export const OPEN_STATUSES = ['pending', 'in_progress', 'blocked'];
export const STATUSES = [...OPEN_STATUSES, 'completed', 'failed'];
export const EVENTS = ['start', 'dispatch_result', 'qa_verdict', 'blocker', 'completion', 'session_end', 'assign', 'handover', 'agent_result', 'migrate'];
export const AUTO_EVENTS = ['assign', 'handover', 'agent_result'];
export const ENGINES = ['claude', 'codex'];
export const CREATORS = ['owner', 'angpao'];
// "unknown": the owner's decision for a LEGACY task whose creator is not known. Valid only when updating an existing task.
export const UNKNOWN_CREATOR = 'unknown';
// Intake priority: required on the first row of a NEW task (legacy tasks exempt), P0 = most urgent.
export const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
export const EVENT_FIELDS = ['event', 'actor', 'summary', 'at', 'from', 'to', 'result', 'category', 'auto', 'migratedFrom', 'batch'];
// Lane rule shared with task_log.derived_lane and web/taskmap-core.js laneKey (vectors: tests/fixtures/lane-vectors.json):
// the leading letter segments up to (not including) the first segment that starts with a digit, else a leading
// all-caps segment, else '' (Other); upper-cased. CORE-3QA → CORE · PILOT-APP-12 → PILOT-APP · APP-deck → APP · T-103 → T
const LANE_RE = /^([A-Za-z][A-Za-z0-9]*(?:[-_.][A-Za-z]+)*)[-_.]\d/;
const LANE_CAPS_RE = /^([A-Z]{2,})[-_.]/;
export const derivedLane = (taskId) => {
  const id = String(taskId ?? '');
  const m = LANE_RE.exec(id) || LANE_CAPS_RE.exec(id);
  return m ? m[1].toUpperCase() : '';
};
// The task's lane / project: its own explicit `lane`, else derivedLane(taskId) — same as task_log.task_lane
export const taskLane = (record) => (typeof record?.lane === 'string' && record.lane.trim() ? record.lane.trim() : derivedLane(record?.taskId));
// `[TASK-ID] …` at the start of an Agent description / prompt, or a `Task: [TASK-ID] …` / `Task-Id: X` line
export const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PREFIX_RE = /^\s*\[([A-Za-z0-9][A-Za-z0-9._-]{0,127})\]/;

export const nowUtc = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

const text = (v) => typeof v === 'string' && v.trim() !== '';

export const taskIdPrefix = (value) => {
  if (typeof value !== 'string') return null;
  const m = PREFIX_RE.exec(value);
  return m ? m[1] : null;
};
// Agent tool input → the task id it names: description first, else the prompt's first line (or a `Task:` line)
export const taskIdOfAgentCall = (input = {}) => {
  const fromDesc = taskIdPrefix(input.description);
  if (fromDesc) return fromDesc;
  const lines = String(input.prompt || '').slice(0, 2000).split('\n').filter((l) => l.trim());
  if (!lines.length) return null;
  const first = taskIdPrefix(lines[0]);
  if (first) return first;
  const taskLine = lines.slice(0, 5).find((l) => /^\s*Task(?:-Id)?\s*:/i.test(l));
  if (!taskLine) return null;
  const rest = taskLine.replace(/^\s*Task(?:-Id)?\s*:\s*/i, '');
  return taskIdPrefix(rest) || (/^\s*Task-Id\s*:/i.test(taskLine) && TASK_ID_RE.test(rest.trim()) ? rest.trim() : null);
};
export const stripTaskPrefix = (value) => (typeof value === 'string' ? value.replace(PREFIX_RE, '').trim() : '');

export const detectEngine = (env = process.env) => {
  const e = String(env.OFFICE_ENGINE || '').trim().toLowerCase();
  if (ENGINES.includes(e)) return e;
  if (env.CODEX_THREAD_ID) return 'codex';
  if (env.CLAUDE_CODE_SESSION_ID) return 'claude';
  return null;
};

export const defaultActor = (role, env = process.env) => {
  const actor = {};
  const r = String(env.OFFICE_ROLE || '').trim() || role;
  if (text(r)) actor.role = r.trim().slice(0, 64);
  const engine = detectEngine(env);
  if (engine) actor.engine = engine;
  return actor;
};

export const refOf = (actor) => {
  const out = {};
  if (actor && typeof actor === 'object') for (const k of ['role', 'engine']) if (k in actor) out[k] = actor[k];
  return out;
};

export const checkAgentRef = (value, key) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${key} must be an object like {"role":"phayu","engine":"claude"}`);
  if (!text(value.role)) throw new Error(`${key}.role must be a non-empty string`);
  if ('engine' in value && !ENGINES.includes(value.engine)) throw new Error(`${key}.engine must be one of ${ENGINES.join(', ')}`);
  for (const f of ['model', 'effort', 'runId']) {
    if (f in value && value[f] != null && !text(value[f])) throw new Error(`${key}.${f} must be a non-empty string`);
  }
};

const checkIdList = (record, key) => {
  if (key in record && (!Array.isArray(record[key]) || record[key].some((v) => !text(v)))) throw new Error(`${key} must be an array of taskIds`);
};

export const validateTaskFields = (record, { existingTask = false } = {}) => {
  for (const key of ['title', 'parentTaskId', 'lane', 'acceptance']) if (key in record && record[key] != null && !text(record[key])) throw new Error(`${key} must be a non-empty string`);
  const allowed = existingTask ? [...CREATORS, UNKNOWN_CREATOR] : CREATORS;
  if ('createdBy' in record && !allowed.includes(record.createdBy)) throw new Error(`createdBy must be one of ${allowed.join(', ')} (owner = the user asked for it)`);
  if (record.priority != null && !PRIORITIES.includes(record.priority)) throw new Error(`priority must be one of ${PRIORITIES.join(', ')} (P0 = most urgent)`);
  if (record.parentTaskId != null && record.parentTaskId === record.taskId) throw new Error('parentTaskId must name another task');
  for (const key of ['dependsOn', 'relatedTaskIds']) checkIdList(record, key);
  if (record.completedBy != null) checkAgentRef(record.completedBy, 'completedBy');
};

export const validateEventFields = (record) => {
  if ('event' in record) {
    if (!text(record.event)) throw new Error('event must be a non-empty string');
    if (!EVENTS.includes(record.event)) throw new Error(`event must be one of ${EVENTS.join(', ')}`);
  }
  for (const key of ['summary', 'category']) if (key in record && !text(record[key])) throw new Error(`${key} must be a non-empty string`);
  if ('auto' in record && typeof record.auto !== 'boolean') throw new Error('auto must be a boolean');
  if ('actor' in record) checkAgentRef(record.actor, 'actor');
  for (const key of ['from', 'to']) if (key in record) checkAgentRef(record[key], key);
  if (record.event === 'handover' && !('from' in record && 'to' in record)) throw new Error('a handover needs from and to ({role, engine})');
  if ('result' in record) {
    const r = record.result;
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error('result must be an object like {"exitCode":0,"durationMs":1200}');
    if (r.exitCode != null && !Number.isInteger(r.exitCode)) throw new Error('result.exitCode must be an integer or null');
    if (r.durationMs != null && !(Number.isInteger(r.durationMs) && r.durationMs >= 0)) throw new Error('result.durationMs must be a non-negative integer');
    if ('status' in r && !text(r.status)) throw new Error('result.status must be a non-empty string');
  }
};

export const relationWarnings = (record, known) => {
  const names = [];
  if (typeof record.parentTaskId === 'string') names.push(['parentTaskId', record.parentTaskId]);
  for (const key of ['dependsOn', 'relatedTaskIds']) for (const v of record[key] || []) names.push([key, v]);
  return names.filter(([, v]) => !(v in known) && v !== record.taskId).map(([k, v]) => `${k} ${v} is not in the task log yet`);
};

export const lastWorker = (rows, taskId) => {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.taskId === taskId && (r.event === 'assign' || r.event === 'agent_result') && r.actor && typeof r.actor === 'object') {
      const ref = refOf(r.actor);
      return ref.role ? ref : null;
    }
  }
  return null;
};

// Tolerant row reader (the office only displays): malformed lines are skipped and counted.
export const parseRows = (content) => {
  const rows = [];
  let malformed = 0;
  for (const raw of String(content || '').split('\n')) {
    if (!raw.trim()) continue;
    try {
      const r = JSON.parse(raw);
      // a taskId that is not a task id (e.g. "__proto__") is malformed: it never reaches an object key
      if (r && typeof r === 'object' && !Array.isArray(r) && text(r.taskId) && TASK_ID_RE.test(r.taskId)) rows.push(r);
      else malformed++;
    } catch {
      malformed++;
    }
  }
  return { rows, malformed };
};

// null-prototype maps: a taskId such as "constructor" can never reach Object.prototype
export const mergeLatest = (rows) => {
  const latest = Object.create(null);
  for (const r of rows) latest[r.taskId] = Object.assign(latest[r.taskId] || Object.create(null), r);
  return latest;
};

export const taskLogPath = (root) => path.join(root, 'projects', 'task-log.jsonl');

// One automatic event (assign / agent_result / handover) → the task log. Throws on invalid input / unknown task.
// Returns the written lines. `assign` on an unfinished task whose previous assign was another role/engine → a handover
// row first, in the same write.
// oncePerRun (parity with task_log.append_event): nothing is written when the same event of the same actor.runId is
// already logged. at: the time the event happened (a transcript replay), else now.
export const appendTaskEvent = (logPath, event, { env = process.env, detectHandover = true, oncePerRun = false, at = null } = {}) => {
  const changes = { ...event };
  if (!text(changes.taskId) || !TASK_ID_RE.test(changes.taskId)) throw new Error('taskId must be a task id');
  if ('status' in changes) throw new Error("an automatic event never carries status (status is Angpao's decision)");
  if (!AUTO_EVENTS.includes(changes.event)) throw new Error(`event must be one of ${AUTO_EVENTS.join(', ')}`);
  for (const [k, v] of Object.entries(changes)) if (v === undefined) delete changes[k];
  validateEventFields(changes);
  const dir = path.dirname(logPath);
  for (const p of [dir, logPath]) {
    let st = null;
    try {
      st = fs.lstatSync(p);
    } catch {
      st = null;
    }
    if (st && st.isSymbolicLink()) throw new Error('the projects directory and task log must not be symbolic links');
  }
  let content;
  try {
    content = fs.readFileSync(logPath, 'utf8');
  } catch {
    const err = new Error(`unknown taskId ${changes.taskId}: the task log does not exist yet`);
    err.code = 'UNKNOWN_TASK';
    throw err;
  }
  const { rows } = parseRows(content);
  const task = mergeLatest(rows)[changes.taskId];
  if (!task) {
    const err = new Error(`unknown taskId ${changes.taskId}: Angpao creates the task with append first`);
    err.code = 'UNKNOWN_TASK';
    throw err;
  }
  const runId = changes.actor && typeof changes.actor === 'object' ? changes.actor.runId : null;
  if (oncePerRun && runId && rows.some((r) => r.taskId === changes.taskId && r.event === changes.event && r.actor && r.actor.runId === runId)) return [];
  const now = at && !Number.isNaN(Date.parse(at)) && /T/.test(at) ? new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z') : nowUtc();
  let actor = { ...(changes.actor || {}) };
  if (!text(actor.role) || !('engine' in actor)) actor = { ...defaultActor(text(task.agent) ? task.agent : 'legacy', env), ...actor };
  for (const [k, v] of Object.entries(actor)) if (v == null) delete actor[k];
  const row = { taskId: changes.taskId, ...changes, actor, at: now, auto: true };
  validateEventFields(row);
  const lines = [];
  if (detectHandover && row.event === 'assign' && task.status !== 'completed') {
    const prev = [...rows].reverse().find((r) => r.taskId === row.taskId && r.event === 'assign');
    const before = prev ? refOf(prev.actor) : {};
    const after = refOf(actor);
    if (before.role && after.role && (before.role !== after.role || before.engine !== after.engine)) {
      lines.push(JSON.stringify({ taskId: row.taskId, event: 'handover', from: before, to: after, actor, summary: row.summary || 'handover', at: now, auto: true }));
    }
  }
  lines.push(JSON.stringify(row));
  const sep = content.length && !content.endsWith('\n') ? '\n' : '';
  const fd = fs.openSync(logPath, 'a');
  try {
    fs.writeSync(fd, sep + lines.map((l) => `${l}\n`).join(''));
  } finally {
    fs.closeSync(fd);
  }
  return lines;
};

// Best-effort wrapper for hooks / wrappers: never throws; reports to stderr (unknown tasks only when verbose; nothing
// when quiet — the Claude hook must print nothing).
export const tryTaskEvent = (root, event, opts = {}) => {
  try {
    return { ok: true, lines: appendTaskEvent(taskLogPath(root), event, opts) };
  } catch (err) {
    if (!opts.quiet && (err.code !== 'UNKNOWN_TASK' || opts.verbose)) {
      try {
        process.stderr.write(`task-log: ${event?.event || 'event'} for ${event?.taskId || '?'} not recorded: ${err.message}\n`);
      } catch {
        /* stderr gone */
      }
    }
    return { ok: false, error: err.message, code: err.code || null };
  }
};

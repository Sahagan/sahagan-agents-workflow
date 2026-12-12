// Task map derivation (GET /api/tasks): projects/task-log.jsonl (v1 snapshots + v2 events) + the bridge/spawn ledger
// → { tasks, edges, generatedAt }. Read-only and tolerant: a malformed line is skipped and counted, never thrown.
//
// task: { id, title, status, tracked, createdAt, createdBy, priority, lane, acceptance, completedAt, completedBy, parent,
//         dependsOn, related, lastAction, blockers, qaApproved, verificationGate, updatedAt, agents[], timeline[] }
//   priority     'P0'..'P3' | null (legacy) · lane: the task's lane, else the taskId prefix · acceptance: what done means
//   migrate rows (`task_log.py migrate`, written by aw upgrade for pre-v2 tasks) are merged like any snapshot (createdAt,
//   title, lane, completedBy) but are not a timeline event; their actor engine fills in a legacy row's unknown engine.
//   status       the latest status Angpao wrote (automatic events never change it); null for a ledger-only task
//   tracked      false = the task appears only in the ledger (a run with --task-id / a bridge packet, never logged)
//   createdBy    'owner' | 'angpao' | 'unknown' (legacy rows before task log v2)
//   agents[]     { role, engine, firstAt, lastAt, events } — everyone who touched the task (Angpao included)
//   timeline[]   { at, event, actor: {role, engine, model?}, summary, status?, from?, to?, result?, source }
//                source: 'log' (the task log) | 'ledger' (a run the task log has no assign for)
// edges: { from, to, kind: 'parent' | 'depends' | 'related' } — parent → child, task → what it depends on, related
//        once per pair; only between tasks that exist.
// Legacy rows: actor = the row's agent; engine from engine / runtime / modelActual when present, else 'unknown';
// createdAt = the first row's createdAt / startedAt / updatedAt. Text goes through scrubPaths: no absolute path.
import fs from 'node:fs';
import os from 'node:os';
import { officePaths } from './paths.mjs';
import { pathRoots } from './events.mjs';
import { scrubPaths } from './redact.mjs';
import { parseRows, taskLogPath, taskLane, EVENT_FIELDS, ENGINES, PRIORITIES } from './tasklog.mjs';

const MAX_TIMELINE = 200;
const MAX_LEDGER_LINES = 5000;

const iso = (v) => {
  if (typeof v === 'number' && Number.isFinite(v)) return new Date(v < 1e12 ? v * 1000 : v).toISOString().replace(/\.\d{3}Z$/, 'Z');
  if (typeof v === 'string' && !Number.isNaN(Date.parse(v))) return v;
  return null;
};

export const engineOf = (row) => {
  for (const k of ['engine', 'runtime', 'provider']) {
    const v = String(row?.[k] || '').toLowerCase();
    if (ENGINES.includes(v)) return v;
  }
  const model = String(row?.modelActual || row?.model || '').toLowerCase();
  if (/claude|opus|sonnet|haiku|fable/.test(model)) return 'claude';
  if (/gpt|codex|^o\d/.test(model)) return 'codex';
  return 'unknown';
};

const readLedgerRows = (root) => {
  let text = '';
  try {
    text = fs.readFileSync(officePaths(root).ledger, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split('\n').slice(-MAX_LEDGER_LINES)) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line);
      if (v && typeof v === 'object' && typeof v.taskId === 'string' && v.event) out.push(v);
    } catch {
      /* the office only displays */
    }
  }
  return out;
};

// started / finished / voided → runs (spawn: engine + exitCode; bridge: provider + returncode/status)
const ledgerRuns = (rows) => {
  const runs = [];
  const byId = new Map();
  for (const e of rows) {
    if (e.event === 'started') {
      const run = { taskId: e.taskId, runId: e.runId || null, role: e.role || null, engine: engineOf(e), model: e.model || null, category: e.category || null, startedAt: iso(e.at), finished: null, voided: false };
      runs.push(run);
      if (e.runId) byId.set(e.runId, run);
    } else if (e.event === 'finished' || e.event === 'voided') {
      const run = (e.runId && byId.get(e.runId)) || [...runs].reverse().find((r) => r.taskId === e.taskId && !r.finished && !r.voided);
      if (!run) continue;
      if (e.event === 'voided') run.voided = true;
      else run.finished = { at: iso(e.at), exitCode: Number.isInteger(e.exitCode) ? e.exitCode : Number.isInteger(e.returncode) ? e.returncode : null, status: typeof e.status === 'string' ? e.status : null };
    }
  }
  return runs;
};

export const deriveTasks = (root, { home = os.homedir(), now = new Date() } = {}) => {
  const opts = { roots: pathRoots(root), home };
  const clean = (v, max = 300) => (typeof v === 'string' && v.trim() ? scrubPaths(v, opts).slice(0, max) : null);
  const ids = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.slice(0, 128)) : []);
  const ref = (a) => (a && typeof a === 'object' && typeof a.role === 'string' ? { role: a.role.slice(0, 64), engine: ENGINES.includes(a.engine) ? a.engine : 'unknown' } : null);

  let content = '';
  try {
    content = fs.readFileSync(taskLogPath(root), 'utf8');
  } catch {
    content = '';
  }
  const { rows, malformed } = parseRows(content);
  const tasks = new Map();
  const merged = new Map(); // the Office merge (every field, last wins) per task — for legacy actor inference
  const get = (id) => {
    if (!tasks.has(id)) {
      tasks.set(id, { id: id.slice(0, 128), title: null, status: null, tracked: true, createdAt: null, createdBy: 'unknown', priority: null, lane: taskLane({ taskId: id }), acceptance: null, completedAt: null, completedBy: null, parent: null, dependsOn: [], related: [], lastAction: null, blockers: [], qaApproved: false, verificationGate: null, updatedAt: null, agents: [], timeline: [] });
    }
    return tasks.get(id);
  };
  const logRunIds = new Set();
  // backfill (migrate) rows: the engine they inferred for a legacy task, by taskId
  const migratedEngine = new Map();
  for (const row of rows) {
    if (row.event === 'migrate' && row.actor && ENGINES.includes(row.actor.engine)) migratedEngine.set(row.taskId, row.actor.engine);
  }

  for (const row of rows) {
    const t = get(row.taskId);
    const m = Object.assign(merged.get(row.taskId) || Object.create(null), Object.fromEntries(Object.entries(row).filter(([k]) => !EVENT_FIELDS.includes(k))));
    merged.set(row.taskId, m);
    const first = t.timeline.length === 0;
    // title: the latest explicit `title`, else the latest `task` text
    if (typeof row.title === 'string' && row.title.trim()) {
      t.title = clean(row.title, 200);
      t.titled = true;
    } else if (typeof row.task === 'string' && !t.titled) t.title = clean(row.task, 200);
    if ('status' in row) t.status = row.status;
    if (typeof row.createdBy === 'string' && ['owner', 'angpao'].includes(row.createdBy)) t.createdBy = row.createdBy;
    if ('priority' in row) t.priority = PRIORITIES.includes(row.priority) ? row.priority : null;
    if (typeof row.lane === 'string' && row.lane.trim()) t.lane = clean(row.lane, 64);
    if ('acceptance' in row) t.acceptance = clean(row.acceptance, 300);
    // createdAt: the first explicit createdAt (v2), else the first row's startedAt / updatedAt (legacy)
    if (iso(row.createdAt) && !t.createdAtSet) {
      t.createdAt = iso(row.createdAt);
      t.createdAtSet = true;
    } else if (first && !t.createdAt) t.createdAt = iso(row.startedAt) || iso(row.updatedAt) || iso(row.at);
    if ('parentTaskId' in row) t.parent = typeof row.parentTaskId === 'string' ? row.parentTaskId.slice(0, 128) : null;
    if ('dependsOn' in row) t.dependsOn = ids(row.dependsOn);
    if ('relatedTaskIds' in row) t.related = ids(row.relatedTaskIds);
    if ('completedAt' in row) t.completedAt = iso(row.completedAt);
    if ('completedBy' in row) t.completedBy = ref(row.completedBy);
    if ('lastAction' in row) t.lastAction = clean(row.lastAction);
    if ('blockers' in row) t.blockers = Array.isArray(row.blockers) ? row.blockers.filter((b) => typeof b === 'string').map((b) => clean(b, 200)) : [];
    if ('qaApproved' in row) t.qaApproved = row.qaApproved === true;
    if ('verificationGate' in row) t.verificationGate = clean(row.verificationGate, 80);
    const at = iso(row.at) || iso(row.updatedAt) || iso(row.startedAt) || null;
    if (row.event === 'migrate') continue; // merged above; a backfill is not something that happened to the task
    if (at && (!t.updatedAt || at > t.updatedAt)) t.updatedAt = at;

    // timeline entry: every row is an event (legacy snapshots too)
    const actor = row.actor && typeof row.actor === 'object' && typeof row.actor.role === 'string'
      ? { role: row.actor.role.slice(0, 64), engine: ENGINES.includes(row.actor.engine) ? row.actor.engine : 'unknown', ...(typeof row.actor.model === 'string' ? { model: row.actor.model.slice(0, 80) } : {}) }
      : { role: typeof m.agent === 'string' ? m.agent.slice(0, 64) : 'unknown', engine: engineOf(row) !== 'unknown' ? engineOf(row) : engineOf(m) !== 'unknown' ? engineOf(m) : migratedEngine.get(row.taskId) || 'unknown' };
    if (row.actor && typeof row.actor.runId === 'string') logRunIds.add(row.actor.runId);
    const entry = {
      at,
      event: typeof row.event === 'string' ? row.event.slice(0, 40) : 'status' in row ? 'update' : 'note',
      actor,
      summary: clean(row.summary) || clean(row.lastAction) || null,
      ...('status' in row ? { status: row.status } : {}),
      ...(row.event === 'handover' ? { from: ref(row.from), to: ref(row.to) } : {}),
      ...(row.result && typeof row.result === 'object' ? { result: { exitCode: Number.isInteger(row.result.exitCode) ? row.result.exitCode : null, durationMs: Number.isInteger(row.result.durationMs) ? row.result.durationMs : null, status: clean(row.result.status, 40) } } : {}),
      ...(typeof row.category === 'string' ? { category: row.category.slice(0, 40) } : {}),
      source: 'log',
    };
    t.timeline.push(entry);
  }

  // ledger runs the task log has no assign for (no --task-id event, an older wrapper, an unlogged ASK-… packet)
  for (const run of ledgerRuns(readLedgerRows(root))) {
    if (run.voided || (run.runId && logRunIds.has(run.runId))) continue;
    const known = tasks.has(run.taskId);
    const t = get(run.taskId);
    if (!known) {
      t.tracked = false;
      t.createdAt = run.startedAt;
    }
    const actor = { role: run.role ? String(run.role).slice(0, 64) : 'unknown', engine: run.engine, ...(run.model ? { model: String(run.model).slice(0, 80) } : {}) };
    t.timeline.push({ at: run.startedAt, event: 'assign', actor, summary: null, ...(run.category ? { category: run.category } : {}), source: 'ledger' });
    if (run.finished) t.timeline.push({ at: run.finished.at, event: 'agent_result', actor, summary: run.finished.status, result: { exitCode: run.finished.exitCode, durationMs: null, status: run.finished.status }, source: 'ledger' });
    for (const at of [run.startedAt, run.finished?.at]) if (at && (!t.updatedAt || at > t.updatedAt)) t.updatedAt = at;
  }

  const list = [];
  for (const t of tasks.values()) {
    delete t.titled;
    delete t.createdAtSet;
    t.timeline.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
    if (t.timeline.length > MAX_TIMELINE) t.timeline = t.timeline.slice(-MAX_TIMELINE);
    const agents = new Map();
    for (const e of t.timeline) {
      const key = `${e.actor.role}|${e.actor.engine}`;
      const a = agents.get(key) || { role: e.actor.role, engine: e.actor.engine, firstAt: e.at, lastAt: e.at, events: 0 };
      a.events++;
      if (e.at && (!a.firstAt || e.at < a.firstAt)) a.firstAt = e.at;
      if (e.at && (!a.lastAt || e.at > a.lastAt)) a.lastAt = e.at;
      agents.set(key, a);
    }
    t.agents = [...agents.values()];
    list.push(t);
  }
  list.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || a.id.localeCompare(b.id));

  const exists = new Set(list.map((t) => t.id));
  const edges = [];
  const seen = new Set();
  const add = (from, to, kind) => {
    if (!exists.has(from) || !exists.has(to) || from === to) return;
    const key = kind === 'related' ? `${kind}|${[from, to].sort().join('|')}` : `${kind}|${from}|${to}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ from, to, kind });
  };
  for (const t of list) {
    if (t.parent) add(t.parent, t.id, 'parent');
    for (const d of t.dependsOn) add(t.id, d, 'depends');
    for (const r of t.related) add(t.id, r, 'related');
  }
  return { tasks: list, edges, malformed, generatedAt: (now instanceof Date ? now : new Date(now)).toISOString() };
};

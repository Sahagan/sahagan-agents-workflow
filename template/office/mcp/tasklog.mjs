// Node.js task-log — same semantics as scripts/task_log.py.
// Zero npm dependencies. Parity-tested against the Python implementation.
import fs from 'node:fs'
import path from 'node:path'
import { OPEN_STATUSES, STATUSES, EVENT_FIELDS, CREATORS, UNKNOWN_CREATOR, PRIORITIES, ENGINES, validateTaskFields, validateEventFields, defaultActor, detectEngine, refOf, lastWorker, parseRows } from '../lib/tasklog.mjs'

export { OPEN_STATUSES, STATUSES }

// Advisory lock using an exclusive-create lock file (task_log.py uses OS fcntl/msvcrt).
// Not byte-compatible with Python's flock, but sufficient when the two processes don't
// run concurrently on the same file (desktop apps run separately from Claude Code).
export async function acquireLock(logPath, timeoutMs = 5000) {
  const lockPath = logPath + '.mcp.lock'
  const deadline = Date.now() + timeoutMs
  while (true) {
    try {
      const fd = fs.openSync(lockPath, 'wx')
      fs.writeSync(fd, String(process.pid))
      fs.closeSync(fd)
      return lockPath
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      // Stale lock (process gone): remove and retry
      try {
        const age = Date.now() - fs.statSync(lockPath).mtimeMs
        if (age > 10000) fs.unlinkSync(lockPath)
      } catch {}
      if (Date.now() > deadline) throw new Error('task-log: lock timeout')
      await new Promise(r => setTimeout(r, 10))
    }
  }
}

export function releaseLock(lockPath) {
  try { fs.unlinkSync(lockPath) } catch {}
}

function requireText(record, key) {
  const v = record[key]
  if (typeof v !== 'string' || !v.trim()) throw new Error(`${key} must be a non-empty string`)
}

// Convert ISO-8601 string to UTC ISO string with second precision, matching Python's output.
// Python: datetime.fromisoformat(…).astimezone(UTC).isoformat().replace("+00:00","Z")
export function utcTimestamp(value, key) {
  if (typeof value === 'string' && value.includes('T')) {
    const norm = value.endsWith('Z') ? value.slice(0, -1) + '+00:00' : value
    try {
      const d = new Date(norm)
      if (!isNaN(d.getTime())) {
        // Drop milliseconds to match Python's isoformat() with second precision for clean times
        return d.toISOString().replace(/\.000Z$/, 'Z')
      }
    } catch {}
  }
  throw new Error(`${key} must be an ISO-8601 timestamp with a timezone`)
}

// Now in UTC with second precision (matching Python: isoformat(timespec="seconds"))
function nowUtc() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
}

// Reject NaN/Infinity constants (not valid JSON but some parsers allow them).
export function parseRecord(raw) {
  if (/:\s*(NaN|Infinity|-Infinity)\b/.test(raw)) {
    const m = raw.match(/NaN|Infinity|-Infinity/)
    throw new Error(`${m[0]} is not valid JSON`)
  }
  let record
  try { record = JSON.parse(raw) } catch (e) { throw new Error(e.message) }
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('expected a JSON object')
  requireText(record, 'taskId')
  if ('status' in record && !STATUSES.includes(record.status)) throw new Error(`status must be one of ${STATUSES.join(', ')}`)
  return record
}

// Read all JSONL lines, merge fields per taskId (later lines override earlier ones — same as Python).
export function readLatest(content) {
  const latest = Object.create(null) // null prototype: a taskId like "constructor" can never reach Object.prototype
  let count = 0
  const lines = content.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (!raw.trim()) continue
    let record
    try { record = parseRecord(raw) } catch (e) { throw new Error(`line ${i + 1}: ${e.message}`) }
    const taskId = record.taskId
    if (!latest[taskId]) latest[taskId] = Object.create(null)
    Object.assign(latest[taskId], record)
    count++
  }
  return { latest, count }
}

const LEGACY_AGENT = 'legacy'
const isText = v => typeof v === 'string' && v.trim() !== ''
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

function blockerText(v) {
  if (typeof v === 'string') return v
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const parts = [v.type, v.description].filter(x => (typeof x === 'string' || typeof x === 'number') && String(x).trim()).map(x => String(x).trim())
    if (parts.length) return parts.join(': ')
    return JSON.stringify(Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))))
  }
  return String(v)
}

function legacyTime(v) {
  if (typeof v === 'string' && DATE_ONLY.test(v.trim())) v = v.trim() + 'T00:00:00Z'
  try { return utcTimestamp(v, 'time') } catch { return null }
}

// Same as task_log.normalize_inherited: legacy values inherited from an old row are made v2-valid, never rejected.
export function normalizeInherited(previous) {
  const out = Object.fromEntries(Object.entries(previous).filter(([k]) => !EVENT_FIELDS.includes(k)))
  if (!isText(out.agent)) out.agent = isText(out.owner) ? out.owner.trim() : LEGACY_AGENT
  if (!isText(out.task)) {
    const t = ['title', 'task', 'goal', 'lastAction'].map(k => out[k]).find(isText)
    out.task = t ? t.split(/\s+/).filter(Boolean).join(' ') : String(previous.taskId ?? '')
  }
  for (const key of ['files', 'blockers']) {
    if (key in out) {
      if (Array.isArray(out[key])) out[key] = out[key].map(v => (key === 'blockers' ? blockerText(v) : typeof v === 'string' ? v : JSON.stringify(v)))
      else delete out[key]
    }
  }
  for (const key of ['startedAt', 'completedAt', 'createdAt', 'updatedAt']) {
    if (out[key] != null) out[key] = legacyTime(out[key])
  }
  for (const key of ['lastAction', 'verificationGate']) if (key in out && !isText(out[key])) delete out[key]
  if ('qaApproved' in out && typeof out.qaApproved !== 'boolean') delete out.qaApproved
  if (!PRIORITIES.includes(out.priority)) delete out.priority
  if (![...CREATORS, UNKNOWN_CREATOR].includes(out.createdBy)) delete out.createdBy
  for (const key of ['title', 'parentTaskId', 'lane', 'acceptance']) if (key in out && !isText(out[key])) delete out[key]
  for (const key of ['dependsOn', 'relatedTaskIds']) {
    if (key in out && (!Array.isArray(out[key]) || out[key].some(v => !isText(v)))) delete out[key]
  }
  if (out.parentTaskId != null && out.parentTaskId === out.taskId) delete out.parentTaskId
  if (out.completedBy != null) {
    const c = out.completedBy
    const ok = c && typeof c === 'object' && !Array.isArray(c) && isText(c.role) && (!('engine' in c) || ENGINES.includes(c.engine))
    if (!ok) out.completedBy = null
  }
  return out
}

// Build a merged snapshot with auto-computed timestamps (same semantics as Python build_snapshot, task log v2).
// Inherited legacy values are normalised; only the fields of the NEW row are validated.
export function buildSnapshot(previous, changes, { env = process.env, worker = null } = {}) {
  const isNew = Object.keys(previous).length === 0
  const record = { ...(isNew ? {} : normalizeInherited(previous)), ...changes }
  for (const key of ['agent', 'task']) if (key in changes || isNew) requireText(record, key)
  for (const key of ['files', 'blockers']) {
    if (key in changes && (!Array.isArray(changes[key]) || changes[key].some(v => typeof v !== 'string')))
      throw new Error(`${key} must be an array of strings`)
  }
  for (const key of ['lastAction', 'verificationGate']) {
    if (key in changes) requireText(changes, key)
  }
  if ('qaApproved' in changes && typeof changes.qaApproved !== 'boolean') throw new Error('qaApproved must be a boolean')
  validateTaskFields(changes, { existingTask: !isNew })
  validateEventFields(changes)
  if ('files' in record) record.files = record.files.map(f => f.replace(/\\/g, '/'))

  const status = record.status
  const now = nowUtc()
  record.updatedAt = now
  record.at = now
  if (isNew) {
    if (!('createdBy' in changes)) throw new Error('createdBy is required for a new task: owner (the user asked for it) or angpao')
    if (changes.priority == null) throw new Error('priority is required for a new task: P0, P1, P2 or P3 (ask the owner when it is unclear)')
    record.createdAt = changes.createdAt || now
  } else {
    for (const key of ['createdAt', 'createdBy']) {
      if (previous[key] != null) record[key] = key === 'createdAt' ? legacyTime(previous[key]) : previous[key]
      if (record[key] === null) delete record[key]
    }
    // "unknown" is a placeholder: the owner may still name the real creator later
    if (previous.createdBy === UNKNOWN_CREATOR && CREATORS.includes(changes.createdBy)) record.createdBy = changes.createdBy
  }
  if (!('actor' in changes)) {
    const actor = defaultActor(record.agent, env)
    if (Object.keys(actor).length) record.actor = actor
  } else if (!('engine' in changes.actor)) {
    const engine = detectEngine(env)
    if (engine) record.actor = { ...changes.actor, engine }
  }

  const prevStatus = previous.status
  if (['completed', 'failed'].includes(prevStatus) && OPEN_STATUSES.includes(status)) {
    record.verificationGate = changes.verificationGate ?? 'pending'
    record.qaApproved = changes.qaApproved ?? false
  }
  if (!record.startedAt && status !== 'pending') record.startedAt = now
  if (status === 'completed') {
    record.completedAt = record.completedAt || now
    if (!('completedBy' in changes) && (prevStatus !== 'completed' || !record.completedBy)) {
      const by = worker || refOf(record.actor)
      if (by && by.role) record.completedBy = by
    }
  } else {
    record.completedAt = null
    record.completedBy = null
  }

  for (const key of ['startedAt', 'completedAt', 'createdAt']) {
    if (record[key] != null) record[key] = utcTimestamp(record[key], key)
  }
  return record
}

export function jsonLine(record) {
  return JSON.stringify(record, (_, v) => v === undefined ? undefined : v)
}

// Append one validated record to the log file (with advisory lock).
// Returns the stored row string, same as Python's append().
export async function appendRecord(logPath, rawOrObject) {
  const raw = typeof rawOrObject === 'string' ? rawOrObject : JSON.stringify(rawOrObject)
  const changes = parseRecord(raw)
  if (!('status' in changes)) throw new Error('status is required')
  for (const key of ['startedAt', 'completedAt', 'createdAt']) {
    if (changes[key] != null) utcTimestamp(changes[key], key)
  }

  const logDir = path.dirname(logPath)
  if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true })

  // Check for symlinks (same as Python)
  if (fs.existsSync(logDir) && fs.lstatSync(logDir).isSymbolicLink()) throw new Error('the projects directory and task log must not be symbolic links')
  if (fs.existsSync(logPath) && fs.lstatSync(logPath).isSymbolicLink()) throw new Error('the projects directory and task log must not be symbolic links')

  const lockPath = await acquireLock(logPath)
  try {
    const content = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : ''
    const { latest } = readLatest(content)
    const previous = latest[changes.taskId] || {}
    const snapshot = buildSnapshot(previous, changes, { worker: lastWorker(parseRows(content).rows, changes.taskId) })
    const row = jsonLine(snapshot)

    // Append with trailing newline, prepend separator if file doesn't end with one
    let separator = ''
    if (content.length && !content.endsWith('\n')) separator = '\n'
    fs.appendFileSync(logPath, separator + row + '\n', 'utf8')
    return row
  } finally {
    releaseLock(lockPath)
  }
}

// Validate all rows without modifying (same as Python's check command).
export function checkLog(logPath) {
  const content = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : ''
  const { latest, count } = readLatest(content)
  return { ok: true, count, tasks: Object.keys(latest).length }
}

// Return filtered tasks (same as Python's latest [--open] command output).
export function latestTasks(logPath, { open = false } = {}) {
  const content = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : ''
  const { latest } = readLatest(content)
  return Object.values(latest)
    .filter(r => !open || OPEN_STATUSES.includes(r.status))
    .map(r => jsonLine(r))
}

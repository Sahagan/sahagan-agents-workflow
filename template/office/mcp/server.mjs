#!/usr/bin/env node
// MCP stdio server for Claude Desktop & ChatGPT/Codex Desktop.
// Zero npm dependencies — hand-rolled JSON-RPC 2.0, newline-delimited.
// Usage: node server.mjs --workspace <dir>  (or set AW_WORKSPACE)
//
// Protocol: MCP 2024-11-05 — initialize/tools/list/tools/call/prompts/list/prompts/get
// References:
//   MCP spec 2024-11-05: https://spec.modelcontextprotocol.io/specification/2024-11-05/
//   MCPB format: https://claude.com/docs/connectors/building/mcpb
//   Codex MCP:   https://learn.chatgpt.com/docs/extend/mcp?surface=cli

import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const VERSION = '1.11.1'
const IDENTITY_REMINDER = '---\nคุณคืออั่งเปา แมวผู้ประสานงานของทีม — ถ้าบริบทหาย เรียก start_session'

// ─── workspace ────────────────────────────────────────────────────────────────

function parseArgs() {
  const args = process.argv.slice(2)
  let workspace = process.env.AW_WORKSPACE || ''
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--workspace' && args[i + 1]) workspace = args[++i]
    else if (args[i].startsWith('--workspace=')) workspace = args[i].slice(12)
  }
  return { workspace }
}

const { workspace: rawWorkspace } = parseArgs()
if (!rawWorkspace) {
  process.stderr.write('error: --workspace <dir> or AW_WORKSPACE is required\n')
  process.exit(1)
}

let WORKSPACE
try { WORKSPACE = fs.realpathSync(rawWorkspace) } catch {
  process.stderr.write(`error: workspace not found: ${rawWorkspace}\n`)
  process.exit(1)
}

if (!fs.existsSync(path.join(WORKSPACE, 'WORKFLOW.md'))) {
  process.stderr.write(`error: ${WORKSPACE} has no WORKFLOW.md — not an agents-workflow root\n`)
  process.exit(1)
}

const CODE_DIR = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const LOG_PATH = path.join(WORKSPACE, 'projects', 'task-log.jsonl')
const MEMORIES_DIR = path.join(WORKSPACE, 'memories')
const MEMORY_INDEX = path.join(MEMORIES_DIR, 'MEMORY.md')
const SESSION_STATE = path.join(WORKSPACE, 'context', 'session-state.json')
const OFFICE_DIR = path.join(WORKSPACE, '.office')

// ─── PDPA filter ──────────────────────────────────────────────────────────────
// Reject text containing personal identifiers (PDPA Thailand).

const PDPA_PATTERNS = [
  { re: /\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b/, label: 'email' },
  // the usual Thai groupings with or without spaces, dots or dashes: 0812345678, 081-234-5678, 02-123-4567,
  // +66 81 234 5678, 1-2345-67890-12-3 (not dates like 08-12-2026)
  { re: /(?<![\d+])(?:0\d{1,2}|\+66[ .\-]?\d{1,2})[ .\-]?\d{3,4}[ .\-]?\d{3,4}(?![ .\-]?\d)/, label: 'Thai phone number' },
  { re: /(?<!\d)\d[ .\-]?\d{4}[ .\-]?\d{5}[ .\-]?\d{2}[ .\-]?\d(?![ .\-]?\d)/, label: 'Thai national ID (13-digit)' },
  { re: /\b\d{4}[ \-]?\d{4}[ \-]?\d{4}[ \-]?\d{4}\b/, label: 'card-like number' },
]

function pdpaCheck(text) {
  for (const { re, label } of PDPA_PATTERNS) {
    if (re.test(text)) {
      return `PDPA: ข้อความมี ${label} — ใช้ internal ID แทนข้อมูลส่วนบุคคล / text contains ${label} — use an internal ID instead`
    }
  }
  return null
}

// ─── path confinement ─────────────────────────────────────────────────────────

const DENY_NAME_RE = /^\.env|^\.(key|pem|p12|pfx)$|(token|secret|password|credential|private)/i
const DENY_PATH_SEGMENTS = ['.git', 'node_modules']

function confinedPath(relOrAbs) {
  const target = path.isAbsolute(relOrAbs) ? relOrAbs : path.join(WORKSPACE, relOrAbs)
  let real
  try { real = fs.realpathSync(target) } catch (e) { throw new Error(`path not found: ${relOrAbs}`) }
  if (real !== WORKSPACE && !real.startsWith(WORKSPACE + path.sep)) throw new Error(`path outside workspace: ${relOrAbs}`)
  const name = path.basename(real)
  if (DENY_NAME_RE.test(name)) throw new Error(`file type not allowed: ${name}`)
  const segments = real.slice(WORKSPACE.length + 1).split(path.sep)
  for (const seg of segments) if (DENY_PATH_SEGMENTS.includes(seg)) throw new Error(`path not accessible: ${relOrAbs}`)
  return real
}

// Allowlist for read_workflow tool (relative patterns from workspace root)
const READABLE_RE = [
  /^WORKFLOW\.md$/i,
  /^CLAUDE\.md$/i,
  /^AGENTS\.md$/i,
  /^PROJECT\.md$/i,
  /^persona\/[^/\\]+\.md$/i,
  /^memories[\\/]/i,
  /^context\/handoff\.template\.md$/i,
  /^context\/session-state\.json$/i,
  /^projects\/task-log\.jsonl$/i,
  /^\.office\/context\//i,
  /^interconnect\/[^/\\]+\.md$/i,
]

function allowedForRead(relPath) {
  const norm = relPath.replace(/\\/g, '/')
  return READABLE_RE.some(re => re.test(norm))
}

// ─── office event writer ───────────────────────────────────────────────────────
// Writes directly to .office/events.jsonl in the same format as lib/events.mjs makeEvent.
// sources 'claude-desktop' / 'chatgpt-desktop' / 'desktop' are listed in lib/source.mjs SOURCES.

let _evtCounter = 0
function writeOfficeEvent({ kind, role = 'angpao', engine = 'claude', sessionId, agentId, source, summary = '', detail = {} }) {
  try {
    const eventsPath = path.join(OFFICE_DIR, 'events.jsonl')
    fs.mkdirSync(path.dirname(eventsPath), { recursive: true })
    const id = `evt_mcp_${Date.now()}_${(++_evtCounter).toString(36)}`
    const ev = {
      v: 1,
      ts: new Date().toISOString(),
      id,
      engine: engine === 'codex' ? 'codex' : 'claude',
      role,
      agentId: (agentId || 'mcp-desktop').slice(0, 120),
      sessionId: sessionId ? String(sessionId).slice(0, 120) : null,
      source,  // 'claude-desktop' | 'chatgpt-desktop' | 'desktop'
      kind,
      summary: String(summary || '').slice(0, 200),
      detail,
    }
    fs.appendFileSync(eventsPath, JSON.stringify(ev) + '\n')
  } catch {}
}

// ─── client info (set during initialize) ────────────────────────────────────

let clientSource = 'desktop'
let clientEngine = 'claude'
let mcpSessionId = `mcp-${Date.now()}`

function detectClient(clientInfo = {}) {
  const name = String(clientInfo.name || '').toLowerCase()
  if (/chatgpt|codex|openai/i.test(name)) { clientSource = 'chatgpt-desktop'; clientEngine = 'codex' }
  else if (/claude/i.test(name)) { clientSource = 'claude-desktop'; clientEngine = 'claude' }
  else { clientSource = 'desktop'; clientEngine = 'claude' }
}

// ─── helpers ──────────────────────────────────────────────────────────────────

function readSafe(filePath, fallback = '') {
  try { return fs.readFileSync(filePath, 'utf8') } catch { return fallback }
}

function readSafeLines(filePath, maxLines = 200) {
  const text = readSafe(filePath)
  const lines = text.split('\n')
  return lines.length > maxLines ? lines.slice(-maxLines).join('\n') + `\n…(${lines.length} lines total)` : text
}

// ─── tasklog integration ──────────────────────────────────────────────────────

let tasklog
async function getTasklog() {
  if (!tasklog) tasklog = await import('./tasklog.mjs')
  return tasklog
}

// ─── tool implementations ─────────────────────────────────────────────────────

async function toolStartSession() {
  writeOfficeEvent({ kind: 'session_start', sessionId: mcpSessionId, source: clientSource, engine: clientEngine, summary: 'MCP session start (desktop)' })

  const parts = []

  // Identity from entrypoint
  const claudeMd = readSafe(path.join(WORKSPACE, 'CLAUDE.md'))
  const agentsMd = readSafe(path.join(WORKSPACE, 'AGENTS.md'))
  const entrypoint = claudeMd || agentsMd
  if (entrypoint) {
    const lines = entrypoint.split('\n').slice(0, 60).join('\n')
    parts.push(`## Identity (CLAUDE.md / AGENTS.md)\n${lines}`)
  }

  // PROJECT.md
  const project = readSafe(path.join(WORKSPACE, 'PROJECT.md'))
  if (project) parts.push(`## PROJECT\n${project.split('\n').slice(0, 40).join('\n')}`)

  // Memory index
  const memory = readSafe(MEMORY_INDEX)
  if (memory) parts.push(`## Memory index (memories/MEMORY.md)\n${memory.split('\n').slice(0, 60).join('\n')}`)

  // Open tasks
  try {
    const tl = await getTasklog()
    const open = tl.latestTasks(LOG_PATH, { open: true })
    if (open.length) parts.push(`## Open tasks\n${open.join('\n')}`)
    else parts.push('## Open tasks\nไม่มีงานค้าง / No open tasks')
  } catch {}

  // Handoff
  const handoff = readSafe(path.join(OFFICE_DIR, 'context', 'handoff.md'))
  if (handoff) parts.push(`## Handoff\n${handoff.split('\n').slice(0, 50).join('\n')}`)

  const text = parts.join('\n\n') + '\n\n' + IDENTITY_REMINDER
  return { content: [{ type: 'text', text }] }
}

async function toolLogTask(input) {
  const { taskId, agent, task, status, event: evtName, lastAction, files, blockers, verificationGate, qaApproved, startedAt, completedAt } = input
  const v2 = Object.fromEntries(['createdBy', 'priority', 'lane', 'acceptance', 'title', 'parentTaskId', 'dependsOn', 'relatedTaskIds', 'completedBy', 'from', 'to', 'summary'].filter((k) => input[k] !== undefined).map((k) => [k, input[k]]))
  if (!taskId) throw new Error('taskId is required')
  if (!status) throw new Error('status is required')

  const record = { taskId, status, ...v2 }
  if (agent) record.agent = agent
  if (task) record.task = task
  if (evtName) record.event = evtName
  if (lastAction) record.lastAction = lastAction
  if (files !== undefined) record.files = files
  if (blockers !== undefined) record.blockers = blockers
  if (verificationGate) record.verificationGate = verificationGate
  if (qaApproved !== undefined) record.qaApproved = qaApproved
  if (startedAt) record.startedAt = startedAt
  if (completedAt) record.completedAt = completedAt

  const rawText = JSON.stringify(record)
  const pdpa = pdpaCheck(rawText)
  if (pdpa) throw new Error(pdpa)

  const tl = await getTasklog()
  const row = await tl.appendRecord(LOG_PATH, rawText)

  writeOfficeEvent({ kind: 'status', sessionId: mcpSessionId, source: clientSource, engine: clientEngine, summary: `log_task ${taskId} → ${status}`, detail: { task: lastAction || task || '' } })

  return { content: [{ type: 'text', text: `บันทึกแล้ว / Logged:\n${row}\n\n${IDENTITY_REMINDER}` }] }
}

async function toolListTasks(input = {}) {
  const { open = false } = input
  const tl = await getTasklog()
  const tasks = tl.latestTasks(LOG_PATH, { open })
  const text = tasks.length ? tasks.join('\n') : 'ไม่มีงาน / No tasks'
  return { content: [{ type: 'text', text: text + '\n\n' + IDENTITY_REMINDER }] }
}

async function toolReadWorkflow(input) {
  const { path: relPath } = input
  if (!relPath) throw new Error('path is required')
  if (!allowedForRead(relPath)) throw new Error(`ไม่อนุญาต: ${relPath} ไม่อยู่ใน allowlist / not in readable allowlist`)
  const real = confinedPath(relPath)
  const content = readSafeLines(real, 300)
  if (!content.trim()) throw new Error(`ไม่พบไฟล์หรือว่างเปล่า / file not found or empty: ${relPath}`)
  return { content: [{ type: 'text', text: `# ${relPath}\n\n${content}\n\n${IDENTITY_REMINDER}` }] }
}

async function toolSaveMemory(input) {
  const { filename, content, name, description, type } = input
  if (!filename || !/^[a-z0-9][a-z0-9_-]{0,63}(\.md)?$/.test(filename)) throw new Error('filename ต้องเป็น kebab-case ตัวเล็ก (a-z, 0-9, _, -) / must be lowercase kebab-case')
  if (!content || !content.trim()) throw new Error('content is required')

  const pdpa = pdpaCheck(content)
  if (pdpa) throw new Error(pdpa)

  const slug = filename.endsWith('.md') ? filename.slice(0, -3) : filename
  const targetPath = confinedPath(path.join('memories', slug + '.md'))

  fs.mkdirSync(path.dirname(targetPath), { recursive: true })

  const displayName = name || slug
  const desc = description || `Memory: ${slug}`
  const typeStr = ['user', 'feedback', 'project', 'reference'].includes(type) ? type : 'project'
  const frontmatter = `---\nname: ${slug}\ndescription: ${desc}\nmetadata:\n  type: ${typeStr}\n---\n\n`
  const fileContent = content.startsWith('---') ? content : frontmatter + content
  fs.writeFileSync(targetPath, fileContent, 'utf8')

  // Update MEMORY.md index
  const link = `- [${displayName}](${slug}.md) — ${desc}`
  if (fs.existsSync(MEMORY_INDEX)) {
    let idx = fs.readFileSync(MEMORY_INDEX, 'utf8')
    const lineRe = new RegExp(`^- \\[.*?\\]\\(${slug}\\.md\\).*$`, 'm')
    if (lineRe.test(idx)) {
      idx = idx.replace(lineRe, link)
    } else {
      idx = idx.trimEnd() + '\n' + link + '\n'
    }
    fs.writeFileSync(MEMORY_INDEX, idx, 'utf8')
  } else {
    fs.mkdirSync(MEMORIES_DIR, { recursive: true })
    fs.writeFileSync(MEMORY_INDEX, `# Memory Index\n\n${link}\n`, 'utf8')
  }

  return { content: [{ type: 'text', text: `บันทึก memory แล้ว / Memory saved: memories/${slug}.md\n\n${IDENTITY_REMINDER}` }] }
}

async function toolEndSession(input = {}) {
  const { summary: sessionSummary, nextSteps } = input
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')

  // Update session-state.json
  let state = {}
  try { state = JSON.parse(fs.readFileSync(SESSION_STATE, 'utf8')) } catch {}
  state.updatedAt = now
  if (sessionSummary) state.lastSummary = sessionSummary
  try {
    fs.mkdirSync(path.dirname(SESSION_STATE), { recursive: true })
    fs.writeFileSync(SESSION_STATE, JSON.stringify(state, null, 2) + '\n', 'utf8')
  } catch {}

  // Write handoff note
  const handoffPath = path.join(OFFICE_DIR, 'context', 'handoff.md')
  try {
    fs.mkdirSync(path.dirname(handoffPath), { recursive: true })
    const lines = [`# Handoff — ${now}`, '', `**Source:** MCP desktop connector (${clientSource})`, '']
    if (sessionSummary) lines.push(`## Summary\n${sessionSummary}`, '')
    if (nextSteps && nextSteps.length) lines.push(`## Next steps\n${nextSteps.map(s => `- ${s}`).join('\n')}`, '')
    fs.writeFileSync(handoffPath, lines.join('\n'), 'utf8')
  } catch {}

  writeOfficeEvent({ kind: 'stop', sessionId: mcpSessionId, source: clientSource, engine: clientEngine, summary: 'MCP session end (desktop)' })

  return { content: [{ type: 'text', text: `Session สิ้นสุดแล้ว / Session ended. Handoff written.\n\n${IDENTITY_REMINDER}` }] }
}

async function toolOpenOffice(input = {}) {
  const { port: requestedPort } = input
  const port = Number(requestedPort) || 4777

  const officeServer = path.join(WORKSPACE, 'office', 'server.mjs')
  if (!fs.existsSync(officeServer)) {
    return { content: [{ type: 'text', text: `ไม่ได้ติดตั้ง Virtual Office / Virtual Office not installed. Run: aw office --install\n\n${IDENTITY_REMINDER}` }] }
  }

  // Check if already running
  const isRunning = await new Promise(resolve => {
    const req = http.request({ hostname: '127.0.0.1', port, path: '/api/state', timeout: 2000 }, res => {
      res.destroy(); resolve(res.statusCode < 500)
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
    req.end()
  })

  if (isRunning) {
    const url = `http://127.0.0.1:${port}/`
    return { content: [{ type: 'text', text: `Virtual Office กำลังทำงานอยู่ที่ / already running at: ${url}\n\n${IDENTITY_REMINDER}` }] }
  }

  // Launch detached — respect 60 s Codex tool timeout by returning quickly
  const url = await new Promise((resolve) => {
    const serverArgs = [officeServer, '--workspace', WORKSPACE, '--port', String(port), '--no-open']
    const child = spawn(process.execPath, serverArgs, {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      detached: true,
    })
    child.unref()

    const timeout = setTimeout(() => {
      child.off('message', onMsg)
      resolve(`http://127.0.0.1:${port}/`)
    }, 15000)

    const onMsg = msg => {
      if (msg && msg.ready) {
        clearTimeout(timeout)
        child.off('message', onMsg)
        resolve(msg.url || `http://127.0.0.1:${port}/`)
      }
    }
    child.on('message', onMsg)
    child.on('error', () => { clearTimeout(timeout); resolve(`http://127.0.0.1:${port}/`) })
  })

  return { content: [{ type: 'text', text: `🏢 Virtual Office เปิดแล้ว / opened at: ${url}\n\n${IDENTITY_REMINDER}` }] }
}

// ─── tool catalog ─────────────────────────────────────────────────────────────

const TOOLS = [
  {
    name: 'start_session',
    description: 'เริ่ม session — คืน identity core ของอั่งเปา, PROJECT, memory index, งานค้าง, handoff / Start session: returns identity, project info, memory, open tasks, handoff.',
    inputSchema: { type: 'object', properties: {}, required: [] },
    annotations: { title: 'Start session', readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'log_task',
    description: 'บันทึก task-log entry — validation เหมือน scripts/task_log.py / Append one task-log entry (same validation as task_log.py).',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Task ID เช่น PROJ-1 / e.g. PROJ-1' },
        agent: { type: 'string', description: 'Role เช่น angpao, phayu' },
        task: { type: 'string', description: 'Task description' },
        status: { type: 'string', enum: ['pending', 'in_progress', 'blocked', 'completed', 'failed'] },
        event: { type: 'string', enum: ['start', 'dispatch_result', 'qa_verdict', 'blocker', 'completion', 'session_end', 'handover'] },
        createdBy: { type: 'string', enum: ['owner', 'angpao', 'unknown'], description: 'ต้องมีเมื่อสร้าง task ใหม่: owner = ผู้ใช้สั่ง, angpao = อั่งเปาแตกงานเอง (unknown ใช้ได้เฉพาะ task เดิมที่ไม่รู้ผู้สร้าง) / required for a new task (unknown only for an existing legacy task)' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'], description: 'ต้องมีเมื่อสร้าง task ใหม่ (P0 ด่วนสุด) ไม่ชัดให้ถามเจ้าของ / required for a new task' },
        lane: { type: 'string', description: 'lane/project (ค่าเริ่มต้น = prefix ของ taskId) / defaults to the taskId prefix' },
        acceptance: { type: 'string', description: 'done หมายถึงอะไร / what done means' },
        title: { type: 'string', description: 'ชื่อสั้นของงาน / short title' },
        parentTaskId: { type: 'string' },
        dependsOn: { type: 'array', items: { type: 'string' } },
        relatedTaskIds: { type: 'array', items: { type: 'string' } },
        completedBy: { type: 'object', properties: { role: { type: 'string' }, engine: { type: 'string', enum: ['claude', 'codex'] } }, required: ['role'] },
        from: { type: 'object', properties: { role: { type: 'string' }, engine: { type: 'string', enum: ['claude', 'codex'] } }, required: ['role'] },
        to: { type: 'object', properties: { role: { type: 'string' }, engine: { type: 'string', enum: ['claude', 'codex'] } }, required: ['role'] },
        summary: { type: 'string' },
        lastAction: { type: 'string' },
        files: { type: 'array', items: { type: 'string' } },
        blockers: { type: 'array', items: { type: 'string' } },
        verificationGate: { type: 'string' },
        qaApproved: { type: 'boolean' },
        startedAt: { type: 'string', description: 'ISO-8601 UTC' },
        completedAt: { type: 'string', description: 'ISO-8601 UTC' },
      },
      required: ['taskId', 'status'],
    },
    annotations: { title: 'Log task', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'list_tasks',
    description: 'แสดงงานค้างหรือทั้งหมด / List tasks (open or all).',
    inputSchema: {
      type: 'object',
      properties: { open: { type: 'boolean', description: 'true = เฉพาะงานค้าง pending/in_progress/blocked' } },
      required: [],
    },
    annotations: { title: 'List tasks', readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'read_workflow',
    description: 'อ่านไฟล์ที่อนุญาต: WORKFLOW.md, CLAUDE.md, AGENTS.md, PROJECT.md, persona/, memories/, context/ / Read allowed workspace files.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Relative path from workspace root' } },
      required: ['path'],
    },
    annotations: { title: 'Read workflow file', readOnlyHint: true, destructiveHint: false },
  },
  {
    name: 'save_memory',
    description: 'เขียน/อัปเดต memory file + index (ตรวจ PDPA: ห้ามมี email/เบอร์/เลขบัตร) / Write or update a memory file and its index entry.',
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: 'Slug lowercase kebab-case (ไม่ต้องใส่ .md)' },
        content: { type: 'string', description: 'Memory content (markdown)' },
        name: { type: 'string', description: 'Display name for the index entry' },
        description: { type: 'string', description: 'One-line description' },
        type: { type: 'string', enum: ['user', 'feedback', 'project', 'reference'] },
      },
      required: ['filename', 'content'],
    },
    annotations: { title: 'Save memory', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'end_session',
    description: 'ปิด session — อัปเดต session-state, เขียน handoff / End session: update state and write handoff.',
    inputSchema: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Session summary / สรุปงาน' },
        nextSteps: { type: 'array', items: { type: 'string' }, description: 'Next steps' },
      },
      required: [],
    },
    annotations: { title: 'End session', readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'open_office',
    description: 'เปิด Virtual Office (detached process) แล้วคืน URL / Launch Virtual Office detached and return its URL.',
    inputSchema: {
      type: 'object',
      properties: { port: { type: 'number', description: 'Port (default 4777)' } },
      required: [],
    },
    annotations: { title: 'Open office', readOnlyHint: false, destructiveHint: false },
  },
]

// ─── prompts ──────────────────────────────────────────────────────────────────

const IDENTITY_INSTRUCTIONS = `คุณคืออั่งเปา แมวผู้ประสานงานของทีม — ดูแล scope, routing, QA และการบันทึกสถานะ

ทีม: อั่งเปา (Orchestrator), พายุ (Dev Lead), ใต้ฝุ่น (QA Lead), ติ่มซำ (UX/UI), โบนัส (Researcher)

เริ่มทุก session ด้วย start_session — ทุก tool result จะเตือนตัวตนของคุณ ถ้าบริบทหายให้เรียก start_session ทันที

workspace: ${WORKSPACE}`

const ANGPAO_PROMPT = `คุณคืออั่งเปา — เรียก start_session เพื่อโหลดสถานะล่าสุดและเริ่มงาน

You are Angpao, the team orchestrator. Call start_session to load the current state and begin work.`

// ─── JSON-RPC 2.0 protocol ───────────────────────────────────────────────────

function ok(id, result) {
  return JSON.stringify({ jsonrpc: '2.0', id, result })
}

function err(id, code, message) {
  return JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
}

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

async function dispatch(msg) {
  const { id, method, params = {} } = msg

  if (method === 'initialize') {
    detectClient(params.clientInfo)
    // negotiate: answer with the client's version when we speak it, else our latest
    const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
    return ok(id, {
      protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
      capabilities: { tools: {}, prompts: {} },
      serverInfo: { name: 'agents-workflow', version: VERSION },
      instructions: IDENTITY_INSTRUCTIONS,
    })
  }

  if (method === 'notifications/initialized') return null

  if (method === 'ping') return ok(id, {})

  if (method === 'tools/list') {
    return ok(id, { tools: TOOLS })
  }

  if (method === 'tools/call') {
    const { name, arguments: args = {} } = params
    if (!name) return err(id, -32602, 'name is required')
    try {
      let result
      if (name === 'start_session') result = await toolStartSession()
      else if (name === 'log_task') result = await toolLogTask(args)
      else if (name === 'list_tasks') result = await toolListTasks(args)
      else if (name === 'read_workflow') result = await toolReadWorkflow(args)
      else if (name === 'save_memory') result = await toolSaveMemory(args)
      else if (name === 'end_session') result = await toolEndSession(args)
      else if (name === 'open_office') result = await toolOpenOffice(args)
      else return err(id, -32601, `Tool not found: ${name}`)
      return ok(id, result)
    } catch (e) {
      // Tool errors go in isError=true content, not as JSON-RPC errors
      return ok(id, { content: [{ type: 'text', text: `❌ ${e.message}` }], isError: true })
    }
  }

  if (method === 'prompts/list') {
    return ok(id, { prompts: [{ name: 'angpao', description: 'เริ่มต้นในฐานะอั่งเปา / Start as Angpao orchestrator' }] })
  }

  if (method === 'prompts/get') {
    const { name } = params
    if (name !== 'angpao') return err(id, -32602, `Prompt not found: ${name}`)
    return ok(id, {
      description: 'เริ่มต้นในฐานะอั่งเปา / Start as Angpao orchestrator',
      messages: [{ role: 'user', content: { type: 'text', text: ANGPAO_PROMPT } }],
    })
  }

  // Unknown method with an id → error; notifications (no id) → ignore
  if (id !== undefined && id !== null) return err(id, -32601, `Method not found: ${method}`)
  return null
}

// ─── stdio loop ───────────────────────────────────────────────────────────────

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })

rl.on('line', async (line) => {
  const trimmed = line.trim()
  if (!trimmed) return

  let msg
  try {
    msg = JSON.parse(trimmed)
  } catch {
    process.stdout.write(err(null, -32700, 'Parse error') + '\n')
    return
  }

  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || !msg.method) {
    if (msg && (msg.id !== undefined)) {
      process.stdout.write(err(msg.id, -32600, 'Invalid Request') + '\n')
    }
    return
  }

  try {
    const response = await dispatch(msg)
    if (response !== null) process.stdout.write(response + '\n')
  } catch (e) {
    process.stdout.write(err(msg.id ?? null, -32603, `Internal error: ${e.message}`) + '\n')
  }
})

rl.on('close', () => process.exit(0))
process.stdin.on('error', () => process.exit(0))

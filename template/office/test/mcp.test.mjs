// Tests for template/office/mcp/server.mjs and tasklog.mjs
// Run: node --test template/office/test/mcp.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { readLatest, buildSnapshot, latestTasks, parseRecord, utcTimestamp } from '../mcp/tasklog.mjs'

const MCP_DIR = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..', 'mcp')
const TEMPLATE_DIR = path.resolve(MCP_DIR, '..', '..')

function tmpWorkspace() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-test-')))
  fs.writeFileSync(path.join(dir, 'WORKFLOW.md'), '# test\n')
  fs.mkdirSync(path.join(dir, 'projects'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'memories'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'context'), { recursive: true })
  fs.mkdirSync(path.join(dir, '.office'), { recursive: true })
  return dir
}

function rm(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
}

function spawnServer(workspace) {
  const child = spawn(process.execPath, [path.join(MCP_DIR, 'server.mjs'), '--workspace', workspace], {
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const pending = {}
  const rawLines = []
  let seq = 1

  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
  rl.on('line', line => {
    if (!line.trim()) return
    let msg
    try { msg = JSON.parse(line) } catch { rawLines.push(line); return }
    if (msg.id !== undefined && pending[msg.id]) {
      const { resolve } = pending[msg.id]
      delete pending[msg.id]
      resolve(msg)
    } else {
      rawLines.push(line)
    }
  })

  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = seq++
      pending[id] = { resolve, reject }
      const timer = setTimeout(() => {
        if (pending[id]) { delete pending[id]; reject(new Error(`timeout: ${method}`)) }
      }, 6000)
      pending[id] = { resolve: r => { clearTimeout(timer); resolve(r) }, reject }
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }

  function close() { try { child.kill() } catch {} }
  return { send, close, child, rawLines }
}

// ─── tasklog unit tests ────────────────────────────────────────────────────────

test('readLatest merges fields per taskId (last-write-wins)', () => {
  const content = [
    '{"taskId":"T-1","agent":"phayu","task":"build","status":"pending"}',
    '{"taskId":"T-1","status":"in_progress","lastAction":"coding"}',
    '{"taskId":"T-2","agent":"angpao","task":"review","status":"pending"}',
  ].join('\n')
  const { latest, count } = readLatest(content)
  assert.equal(count, 3)
  assert.equal(latest['T-1'].status, 'in_progress')
  assert.equal(latest['T-1'].lastAction, 'coding')
  assert.equal(latest['T-1'].agent, 'phayu')
  assert.equal(latest['T-2'].status, 'pending')
})

test('readLatest rejects invalid JSON on a line', () => {
  assert.throws(() => readLatest('{"taskId":"T-1","status":"pending"}\n{truncated\n'), /line 2/)
})

test('readLatest skips blank lines', () => {
  const { count } = readLatest('\n{"taskId":"T-1","agent":"a","task":"t","status":"pending"}\n\n')
  assert.equal(count, 1)
})

test('buildSnapshot normalises Windows paths in files array', () => {
  const prev = { taskId: 'T-1', agent: 'phayu', task: 'build', status: 'pending' }
  const snap = buildSnapshot(prev, { status: 'in_progress', files: ['src\\index.js', 'src/app.ts'] })
  assert.deepEqual(snap.files, ['src/index.js', 'src/app.ts'])
})

test('buildSnapshot sets startedAt when moving from pending', () => {
  const prev = { taskId: 'T-1', agent: 'phayu', task: 'build', status: 'pending' }
  const snap = buildSnapshot(prev, { status: 'in_progress' })
  assert.ok(snap.startedAt, 'should set startedAt')
  assert.ok(snap.startedAt.endsWith('Z'), 'startedAt should be UTC')
})

test('buildSnapshot sets completedAt when status is completed', () => {
  const prev = { taskId: 'T-1', agent: 'phayu', task: 'build', status: 'in_progress', startedAt: '2026-06-13T10:00:00Z' }
  const snap = buildSnapshot(prev, { status: 'completed' })
  assert.ok(snap.completedAt, 'should set completedAt')
  assert.ok(snap.completedAt.endsWith('Z'))
  assert.equal(snap.completedAt, snap.updatedAt)
})

test('buildSnapshot clears completedAt and qa fields when re-opening completed task', () => {
  const prev = {
    taskId: 'T-1', agent: 'phayu', task: 'build', status: 'completed',
    completedAt: '2026-06-13T10:00:00Z', verificationGate: 'passed', qaApproved: true,
  }
  const snap = buildSnapshot(prev, { status: 'in_progress' })
  assert.equal(snap.completedAt, null)
  assert.equal(snap.verificationGate, 'pending')
  assert.equal(snap.qaApproved, false)
})

test('buildSnapshot rejects non-string elements in files', () => {
  const prev = { taskId: 'T-1', agent: 'phayu', task: 'build', status: 'pending' }
  assert.throws(() => buildSnapshot(prev, { status: 'in_progress', files: ['ok', 42] }), /array of strings/)
})

test('buildSnapshot rejects non-boolean qaApproved', () => {
  const prev = { taskId: 'T-1', agent: 'phayu', task: 'build', status: 'pending' }
  assert.throws(() => buildSnapshot(prev, { status: 'in_progress', qaApproved: 'true' }), /boolean/)
})

test('parseRecord rejects NaN pseudo-JSON', () => {
  assert.throws(() => parseRecord('{"taskId":"T-1","status":"pending","extra":NaN}'), /valid JSON/)
})

test('parseRecord rejects array input', () => {
  assert.throws(() => parseRecord('[]'), /expected a JSON object/)
})

test('parseRecord rejects invalid status', () => {
  assert.throws(() => parseRecord('{"taskId":"T-1","status":"done"}'), /status must be one of/)
})

test('utcTimestamp normalises +07:00 to Z', () => {
  const result = utcTimestamp('2026-06-13T17:00:00+07:00', 'startedAt')
  assert.equal(result, '2026-06-13T10:00:00Z')
})

test('utcTimestamp rejects non-ISO string', () => {
  assert.throws(() => utcTimestamp('2026-06-13', 'startedAt'), /ISO-8601/)
})

// ─── MCP protocol tests ───────────────────────────────────────────────────────

test('initialize handshake returns protocolVersion, tools capability, instructions', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    const res = await send('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'Claude', version: '1.0' }, capabilities: {} })
    assert.ok(!res.error, `unexpected error: ${JSON.stringify(res.error)}`)
    assert.equal(res.result.protocolVersion, '2024-11-05')
    assert.ok(res.result.capabilities.tools, 'missing tools capability')
    assert.ok(typeof res.result.instructions === 'string' && res.result.instructions.length > 10, 'missing instructions')
  } finally { close(); rm(ws) }
})

test('tools/list returns all 7 tools with readOnlyHint, destructiveHint, title', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('tools/list')
    assert.ok(!res.error)
    const tools = res.result.tools
    assert.equal(tools.length, 7)
    const names = new Set(tools.map(t => t.name))
    for (const n of ['start_session', 'log_task', 'list_tasks', 'read_workflow', 'save_memory', 'end_session', 'open_office']) {
      assert.ok(names.has(n), `missing tool: ${n}`)
    }
    for (const t of tools) {
      assert.ok('readOnlyHint' in t.annotations, `${t.name} missing readOnlyHint`)
      assert.ok('destructiveHint' in t.annotations, `${t.name} missing destructiveHint`)
      assert.ok(t.annotations.title, `${t.name} missing title`)
    }
  } finally { close(); rm(ws) }
})

test('prompts/list returns at least angpao prompt', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('prompts/list')
    assert.ok(!res.error)
    assert.ok(res.result.prompts.some(p => p.name === 'angpao'))
  } finally { close(); rm(ws) }
})

test('prompts/get angpao returns a user-role message', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('prompts/get', { name: 'angpao' })
    assert.ok(!res.error)
    assert.ok(res.result.messages.length > 0)
    assert.equal(res.result.messages[0].role, 'user')
  } finally { close(); rm(ws) }
})

test('unknown method returns -32601 error', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('whatever/unknown')
    assert.ok(res.error)
    assert.equal(res.error.code, -32601)
  } finally { close(); rm(ws) }
})

test('malformed JSON input returns -32700 parse error', async () => {
  const ws = tmpWorkspace()
  const { close, child, rawLines } = spawnServer(ws)
  try {
    child.stdin.write('{not valid json\n')
    await new Promise(r => setTimeout(r, 600))
    assert.ok(rawLines.length > 0, 'server should respond to malformed JSON')
    const res = JSON.parse(rawLines[0])
    assert.equal(res.error.code, -32700)
  } finally { close(); rm(ws) }
})

test('ping returns empty result', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('ping')
    assert.ok(!res.error)
  } finally { close(); rm(ws) }
})

test('start_session returns identity text with identity reminder suffix', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('tools/call', { name: 'start_session', arguments: {} })
    assert.ok(!res.error)
    assert.ok(!res.result.isError)
    const text = res.result.content[0].text
    assert.ok(text.includes('อั่งเปา'), 'should contain identity reminder')
  } finally { close(); rm(ws) }
})

test('list_tasks returns empty message when no log exists', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('tools/call', { name: 'list_tasks', arguments: {} })
    assert.ok(!res.error)
    const text = res.result.content[0].text
    assert.ok(text.length > 0)
  } finally { close(); rm(ws) }
})

test('log_task appends a valid record and returns it with identity reminder', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('tools/call', { name: 'log_task', arguments: {
      taskId: 'T-1', agent: 'phayu', task: 'build feature', status: 'in_progress', createdBy: 'owner', priority: 'P2',
    }})
    assert.ok(!res.error)
    assert.ok(!res.result.isError)
    const text = res.result.content[0].text
    assert.ok(text.includes('T-1'), 'should contain taskId')
    assert.ok(text.includes('อั่งเปา'), 'should contain identity reminder')
    const logPath = path.join(ws, 'projects', 'task-log.jsonl')
    assert.ok(fs.existsSync(logPath), 'task-log.jsonl should be created')
  } finally { close(); rm(ws) }
})

// ─── path escape tests ────────────────────────────────────────────────────────

test('read_workflow blocks path traversal outside workspace (../../etc/passwd)', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('tools/call', { name: 'read_workflow', arguments: { path: '../../etc/passwd' } })
    assert.ok(res.result.isError, 'expected isError for path traversal')
  } finally { close(); rm(ws) }
})

test('read_workflow blocks .env file by name', async () => {
  const ws = tmpWorkspace()
  fs.writeFileSync(path.join(ws, '.env'), 'SECRET=1\n')
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('tools/call', { name: 'read_workflow', arguments: { path: '.env' } })
    assert.ok(res.result.isError)
  } finally { close(); rm(ws) }
})

test('read_workflow blocks path not in allowlist even inside workspace', async () => {
  const ws = tmpWorkspace()
  // scripts/ is not in the allowlist
  const res = await (async () => {
    const { send, close } = spawnServer(ws)
    try {
      await send('initialize', {})
      return await send('tools/call', { name: 'read_workflow', arguments: { path: 'scripts/task_log.py' } })
    } finally { close() }
  })()
  assert.ok(res.result.isError)
  rm(ws)
})

test('read_workflow allows WORKFLOW.md', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('tools/call', { name: 'read_workflow', arguments: { path: 'WORKFLOW.md' } })
    assert.ok(!res.result.isError)
    assert.ok(res.result.content[0].text.includes('WORKFLOW.md'))
  } finally { close(); rm(ws) }
})

// ─── PDPA filter tests ────────────────────────────────────────────────────────

test('log_task rejects lastAction with email address (PDPA)', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('tools/call', { name: 'log_task', arguments: {
      taskId: 'T-1', status: 'in_progress', lastAction: 'contact user@example.com for details',
    }})
    assert.ok(res.result.isError)
    assert.ok(res.result.content[0].text.includes('PDPA'))
  } finally { close(); rm(ws) }
})

test('log_task rejects Thai mobile number (PDPA)', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('tools/call', { name: 'log_task', arguments: {
      taskId: 'T-1', status: 'in_progress', lastAction: 'called 0812345678 to confirm',
    }})
    assert.ok(res.result.isError)
    assert.ok(res.result.content[0].text.includes('PDPA'))
  } finally { close(); rm(ws) }
})

test('log_task rejects 13-digit national ID (PDPA)', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('tools/call', { name: 'log_task', arguments: {
      taskId: 'T-1', status: 'in_progress', lastAction: 'processed ID 1234567890123',
    }})
    assert.ok(res.result.isError)
    assert.ok(res.result.content[0].text.includes('PDPA'))
  } finally { close(); rm(ws) }
})

test('save_memory rejects card-like number (PDPA)', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('tools/call', { name: 'save_memory', arguments: {
      filename: 'test-mem',
      content: 'payment card 4111 1111 1111 1111 used for purchase',
    }})
    assert.ok(res.result.isError)
    assert.ok(res.result.content[0].text.includes('PDPA'))
  } finally { close(); rm(ws) }
})

test('save_memory rejects non-kebab-case filename', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('tools/call', { name: 'save_memory', arguments: {
      filename: 'My Memory File!',
      content: 'some content here',
    }})
    assert.ok(res.result.isError)
  } finally { close(); rm(ws) }
})

test('log_task allows internal task IDs without PII', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const res = await send('tools/call', { name: 'log_task', arguments: {
      taskId: 'PROJ-42', agent: 'phayu', task: 'implement API', status: 'in_progress', createdBy: 'owner', priority: 'P2',
      lastAction: 'ทดสอบ endpoint GET /api/users (ไม่มีข้อมูลส่วนบุคคล)',
    }})
    assert.ok(!res.result.isError)
  } finally { close(); rm(ws) }
})

// ─── parity test: Node tasklog vs Python task_log.py ─────────────────────────

test('parity: latestTasks(fixture) matches python task_log.py latest output', async () => {
  const { execSync } = await import('node:child_process')

  let python
  for (const p of ['python3', 'python']) {
    try { execSync(`${p} --version`, { stdio: 'pipe' }); python = p; break } catch {}
  }
  if (!python) {
    console.log('  skip: Python not available')
    return
  }

  const ws = tmpWorkspace()
  try {
    fs.mkdirSync(path.join(ws, 'scripts'))
    fs.copyFileSync(path.join(TEMPLATE_DIR, 'scripts', 'task_log.py'), path.join(ws, 'scripts', 'task_log.py'))

    // Static fixture — no auto-timestamp fields so both sides agree exactly
    const fixture = [
      { taskId: 'PROJ-1', agent: 'phayu', task: 'implement', status: 'in_progress', startedAt: '2026-06-13T10:00:00Z', updatedAt: '2026-06-13T10:00:00Z', completedAt: null },
      { taskId: 'PROJ-2', agent: 'angpao', task: 'coordinate', status: 'pending', updatedAt: '2026-06-13T09:00:00Z', completedAt: null },
      { taskId: 'PROJ-1', lastAction: 'wrote tests', files: ['src/index.js'] },
    ]
    const logPath = path.join(ws, 'projects', 'task-log.jsonl')
    fs.writeFileSync(logPath, fixture.map(r => JSON.stringify(r)).join('\n') + '\n')

    // Node output
    const nodeTasks = latestTasks(logPath)
    const nodeByTaskId = {}
    for (const row of nodeTasks) { const r = JSON.parse(row); nodeByTaskId[r.taskId] = r }

    // Python output (task_log.py's LOG_PATH is relative to script's parent[1])
    const pyOut = execSync(`${python} ${path.join(ws, 'scripts', 'task_log.py')} latest`, {
      cwd: ws, encoding: 'utf8', timeout: 10000,
    })
    const pyByTaskId = {}
    for (const line of pyOut.trim().split('\n').filter(Boolean)) { const r = JSON.parse(line); pyByTaskId[r.taskId] = r }

    // Compare deterministic fields
    const fields = ['taskId', 'agent', 'task', 'status', 'lastAction', 'startedAt', 'completedAt']
    for (const taskId of ['PROJ-1', 'PROJ-2']) {
      assert.ok(nodeByTaskId[taskId], `Node missing ${taskId}`)
      assert.ok(pyByTaskId[taskId], `Python missing ${taskId}`)
      for (const f of fields) {
        const nv = nodeByTaskId[taskId][f]
        const pv = pyByTaskId[taskId][f]
        if (nv === undefined && pv === undefined) continue
        assert.deepEqual(nv, pv, `${taskId}.${f}: Node=${JSON.stringify(nv)} vs Python=${JSON.stringify(pv)}`)
      }
    }
    assert.deepEqual(nodeByTaskId['PROJ-1'].files, ['src/index.js'])
    assert.deepEqual(pyByTaskId['PROJ-1'].files, ['src/index.js'])
  } finally { rm(ws) }
})

test('server refuses to start without WORKFLOW.md', async () => {
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-nowf-')))
  try {
    const child = spawn(process.execPath, [path.join(MCP_DIR, 'server.mjs'), '--workspace', ws], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const stderr = await new Promise(resolve => {
      let buf = ''
      child.stderr.on('data', d => { buf += String(d) })
      child.on('exit', () => resolve(buf))
      setTimeout(() => { child.kill(); resolve(buf) }, 3000)
    })
    assert.ok(stderr.includes('WORKFLOW.md'), `expected WORKFLOW.md error, got: ${stderr}`)
  } finally { rm(ws) }
})

// v1.9.0 QA: the filter must catch the usual Thai groupings, and must not reject ordinary task text (dates, ids, counts)
test('PDPA filter: grouped Thai phone / national ID are rejected; dates and task ids pass', async () => {
  const ws = tmpWorkspace()
  const { send, close } = spawnServer(ws)
  try {
    await send('initialize', {})
    const call = (lastAction) => send('tools/call', { name: 'log_task', arguments: { taskId: 'T-1', agent: 'angpao', task: 'qa', status: 'in_progress', createdBy: 'owner', priority: 'P2', lastAction } })
    for (const bad of ['call 081-234-5678', 'call 081 234 5678', 'office 02-123-4567', 'call +66 81 234 5678', 'ID 1-2345-67890-12-3', 'ID 1 2345 67890 12 3']) {
      const res = await call(bad)
      assert.ok(res.result.isError, `should reject: ${bad}`)
      assert.ok(res.result.content[0].text.includes('PDPA'))
    }
    for (const ok of ['due 08-12-2026', 'shipped 2026-12-08T10:00:00Z', 'PROJ-12 step 3 on port 4801', 'r26 59/59, office 451/451', 'build 20261208']) {
      const res = await call(ok)
      assert.ok(!res.result.isError, `should accept: ${ok} → ${JSON.stringify(res.result)}`)
    }
  } finally { close(); rm(ws) }
})

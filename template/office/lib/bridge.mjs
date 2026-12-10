// The office's view of scripts/agent_bridge.py — the ONE dispatch system of agents-workflow.
//
// Read side (no writes): context/agent-bridge-ledger.jsonl, agent-bridge.lock[.N], agent-bridge-runs/
//   → requests/replies, running workers and remaining budget for /api/state and the timeline.
// Write side: buildPacket() + dispatch() — what `aw ask` and POST /api/request use. They only write a
//   task packet under context/agent-bridge-packets/ and run the bridge with --execute; the bridge
//   validates the packet, enforces lock/concurrency/budget and records the ledger.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import { officePaths, readJson, ensureDir, ensureGitignore, writeJson, ENGINES, isInside } from './paths.mjs';
import { roleIds, isRole, matchRoleId, accessOf, kindOf, personaOf, packetRoleOf } from './team.mjs';
import { SESSION_ID_RE } from './events.mjs';
import { summarize, redact } from './redact.mjs';
import { briefTopic } from './title.mjs';
import { scrubApiEnv, checkSubscriptionLoginAsync } from './engines.mjs';
import { workspaceInfo } from './paths.mjs';
import { gitSafe } from './gitguard.mjs';
import { validateImageFile, copyBridgeAttachments, imagePathsInText, resolveProduced, allowedRoots, MediaError, MEDIA_DEFAULTS } from './media.mjs';
import { collectGenerated, threadIdFromStderr, codexHomeDir } from './codex-images.mjs';
import { mergePolicy } from './models.mjs';

export class AskError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const MAX_LEDGER_LINES = 2000;
const MAX_SLOTS = 8;
const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const WORK_MODES = ['write', 'revise', 'expand', 'deterministic', 'review'];

// ---- policy ------------------------------------------------------------------------------------
// Same merge rule as agent_bridge.load_policy() / scripts/model_table.py: shared policy + optional local override (deep).
export const loadPolicy = (root) => {
  const p = officePaths(root);
  return mergePolicy(readJson(p.policy, {}), readJson(p.policyLocal, {}));
};
export const policyLimits = (root) => {
  const l = loadPolicy(root).limits || {};
  const conc = Number.isInteger(l.maxConcurrentCliWorkflows) && l.maxConcurrentCliWorkflows >= 1 ? l.maxConcurrentCliWorkflows : 1;
  return {
    maxExecutionsPerTask: Number(l.maxExecutionsPerTask) || 4,
    maxPremiumExecutionsPerTask: Number(l.maxPremiumExecutionsPerTask ?? 1),
    maxConcurrent: Math.min(conc, MAX_SLOTS),
    timeoutSeconds: Number(l.timeoutSeconds) || 1800,
  };
};

// ---- ledger --------------------------------------------------------------------------------------
// Tolerant reader: the office only displays. (The bridge itself refuses a malformed ledger.)
export const readLedger = (root) => {
  let text = '';
  try {
    text = fs.readFileSync(officePaths(root).ledger, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  const lines = text.split('\n');
  for (const line of lines.slice(-MAX_LEDGER_LINES)) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line);
      if (v && typeof v === 'object' && v.event) out.push(v);
    } catch {
      out.push({ event: 'malformed' });
    }
  }
  return out;
};

export const pidAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};

export const lockSlots = (root) => {
  const base = officePaths(root).lock;
  const slots = [];
  for (let i = 0; i < MAX_SLOTS; i++) {
    const file = i === 0 ? base : `${base}.${i}`;
    if (!fs.existsSync(file)) continue;
    const info = readJson(file, {});
    slots.push({ slot: i, taskId: info.taskId || null, runId: info.runId || null, pid: info.pid || null, alive: pidAlive(info.pid), startedAt: info.startedAt || null });
  }
  return slots;
};

// started/voided/finished → one record per dispatch. Ledgers from 1.5.0 have no runId: those runs
// were single-flight, so a finished/voided belongs to the newest open run of the same task.
export const pairRuns = (ledger) => {
  const runs = [];
  const byId = new Map();
  const openFor = (taskId) => [...runs].reverse().find((r) => r.taskId === taskId && !r.finished);
  for (const e of ledger) {
    if (e.event === 'started') {
      const run = { runId: e.runId || `legacy-${runs.length}`, taskId: e.taskId, provider: e.provider, profile: e.profile, model: e.model, category: e.category || null, reasoningEffort: e.reasoningEffort || null, modelSource: e.modelSource || null, role: e.role || null, packet: e.packet || null, pid: e.pid || null, sessionId: e.sessionId || null, startedAt: e.at || null, finished: null, voided: false };
      runs.push(run);
      if (e.runId) byId.set(e.runId, run);
    } else if (e.event === 'voided' || e.event === 'finished') {
      const run = (e.runId && byId.get(e.runId)) || openFor(e.taskId);
      if (!run) continue;
      if (e.event === 'voided') run.voided = true;
      else run.finished = e;
    }
  }
  return runs;
};

export const budgetFor = (ledger, limits) => {
  const per = new Map();
  for (const e of ledger) {
    if (!e.taskId || !['started', 'voided'].includes(e.event)) continue;
    const b = per.get(e.taskId) || { taskId: e.taskId, used: 0, premiumUsed: 0 };
    const d = e.event === 'started' ? 1 : -1;
    b.used += d;
    if (e.profile === 'premium') b.premiumUsed += d;
    per.set(e.taskId, b);
  }
  return [...per.values()].map((b) => {
    const used = Math.max(b.used, 0);
    const premiumUsed = Math.max(b.premiumUsed, 0);
    return {
      taskId: b.taskId,
      used,
      max: limits.maxExecutionsPerTask,
      remaining: Math.max(limits.maxExecutionsPerTask - used, 0),
      premiumUsed,
      premiumMax: limits.maxPremiumExecutionsPerTask,
      premiumRemaining: Math.max(limits.maxPremiumExecutionsPerTask - premiumUsed, 0),
    };
  });
};

const readPacket = (root, file) => {
  if (!file || !isInside(file, path.join(root, 'context'))) return null; // only packets inside this workspace
  return readJson(file, null);
};

// First meaningful line of the worker's stdout artifact (Claude: JSON .result; Codex: last message text).
export const replyText = (root, finished) => {
  const file = finished?.artifacts?.stdout;
  let text = finished?.stdoutInline || '';
  if (!text && file && isInside(file, officePaths(root).runs)) {
    try {
      text = fs.readFileSync(file, 'utf8').slice(0, 200000);
    } catch {
      text = '';
    }
  }
  try {
    const j = JSON.parse(text);
    if (j && typeof j.result === 'string') text = j.result;
  } catch {
    /* plain text (codex) */
  }
  return text;
};
const firstLine = (s) => String(s || '').split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) || '';

const toOfficeRole = (root, packetRole) => matchRoleId(root, packetRole) || 'angpao';

// requestedBy.{sessionId,parentAgentId} — who asked (the office session + the caller's agent id)
const SAFE_AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const sessionOf = (by) => (typeof by.sessionId === 'string' && SESSION_ID_RE.test(by.sessionId) ? by.sessionId : null);
const parentOf = (by) => (typeof by.agentId === 'string' && SAFE_AGENT_ID.test(by.agentId) ? by.agentId : null);

const statusOf = (run, slots) => {
  if (run.finished) return run.finished.processStatus === 'process_succeeded' && run.finished.status === 'process_succeeded' ? 'done' : 'failed';
  if (run.voided) return 'failed';
  const live = slots.find((s) => s.alive && ((run.runId && s.runId === run.runId) || (!s.runId && s.taskId === run.taskId)));
  if (live || pidAlive(run.pid)) return 'running';
  return 'failed'; // started, no finish record, no live owner → lost
};

const iso = (sec) => (typeof sec === 'number' ? new Date(sec * 1000).toISOString() : null);

// Images a bridge worker names in its reply that exist inside the workspace folders (paths relative to the
// workspace folder — sign them with POST /api/media/sign). Bridge run artifacts are text; images the
// worker writes show up here when the reply names them (the worker contract asks for changed files).
const replyMedia = (root, reply, projectRoot) => {
  const cands = imagePathsInText(reply);
  if (!cands.length) return [];
  let folders = [{ path: root }];
  try {
    folders = workspaceInfo(root).folders;
  } catch {
    /* root only */
  }
  const bases = [projectRoot, root, path.dirname(root)].filter((b) => typeof b === 'string' && b);
  return resolveProduced(root, cands, bases, allowedRoots(folders)).map((m) => ({ path: m.rel, bytes: m.bytes, ext: m.ext }));
};

// v1.7.0: images a Codex bridge worker generated with its built-in image tool. The thread id comes from the run's own
// stderr artifact (plain `codex exec` header: "session id: <uuid>"), read only from this workspace's runs folder; only
// that thread's generated_images folder is listed, only files made after the run started; copies go to
// .office/generated/ (lib/codex-images.mjs). A finished run's result never changes → memoised per root + run.
const generatedMemo = new Map();
export const runStderrHead = (root, finished) => {
  if (typeof finished?.stderrInline === 'string') return finished.stderrInline.slice(0, 4096);
  const file = finished?.artifacts?.stderr;
  if (typeof file !== 'string' || !isInside(file, officePaths(root).runs)) return '';
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const buf = Buffer.alloc(4096);
      return buf.subarray(0, fs.readSync(fd, buf, 0, 4096, 0)).toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
};
export const generatedMedia = (root, run, { codexHome = codexHomeDir(), maxBytes = MEDIA_DEFAULTS.maxServeBytes } = {}) => {
  if (run?.provider !== 'codex' || !run.finished || typeof run.startedAt !== 'number') return [];
  const key = `${root}\n${run.runId}\n${codexHome}`;
  if (generatedMemo.has(key)) return generatedMemo.get(key);
  const threadId = threadIdFromStderr(runStderrHead(root, run.finished));
  const out = threadId ? collectGenerated(root, threadId, { codexHome, sinceMs: run.startedAt * 1000 - 2000, maxBytes }).map((m) => ({ path: m.rel, bytes: m.bytes, ext: m.ext, generated: true })) : [];
  if (generatedMemo.size > 500) generatedMemo.delete(generatedMemo.keys().next().value);
  generatedMemo.set(key, out);
  return out;
};

// Everything the UI needs about bridge dispatches.
export const bridgeView = (root, { limit = 20, codexHome = codexHomeDir() } = {}) => {
  const ledger = readLedger(root);
  const limits = policyLimits(root);
  const slots = lockSlots(root);
  const runs = pairRuns(ledger);
  const budget = budgetFor(ledger, limits);
  const budgetById = new Map(budget.map((b) => [b.taskId, b]));
  const requests = runs.slice(-limit).reverse().map((run) => {
    const packet = readPacket(root, run.packet);
    const by = packet && packet.requestedBy && typeof packet.requestedBy === 'object' ? packet.requestedBy : {};
    const sessionId = (typeof run.sessionId === 'string' && SESSION_ID_RE.test(run.sessionId) ? run.sessionId : null) || sessionOf(by);
    const status = statusOf(run, slots);
    const reply = run.finished ? replyText(root, run.finished) : '';
    return {
      reqId: run.runId,
      taskId: run.taskId,
      fromRole: isRole(root, by.role) || by.role === 'user' ? by.role : 'angpao',
      fromEngine: ENGINES.includes(by.engine) ? by.engine : null,
      fromAgentId: parentOf(by),
      sessionId,
      pid: run.pid || null,
      toRole: toOfficeRole(root, run.role || packet?.role),
      toEngine: run.provider,
      profile: run.profile,
      category: run.category || null,
      model: run.model || null,
      reasoningEffort: run.reasoningEffort || null,
      need: null,
      summary: summarize(packet?.goal || run.taskId),
      // v1.8.2: the worker cat's topic — from the packet's title / goal only (a bare taskId fallback is no topic)
      topic: (packet && briefTopic(typeof packet.title === 'string' && packet.title.trim() ? packet.title : packet.goal)) || '',
      workMode: typeof packet?.workMode === 'string' ? packet.workMode : null, // round 10: review → qa room
      status,
      createdAt: iso(run.startedAt),
      updatedAt: iso(run.finished?.at) || iso(run.startedAt),
      processStatus: run.finished?.processStatus || (run.voided ? 'voided' : null),
      replySummary: reply ? summarize(firstLine(reply)) : status === 'failed' && run.finished ? summarize(`${run.finished.processStatus} (exit ${run.finished.returncode ?? '-'})`) : null,
      media: (() => {
        const named = reply ? replyMedia(root, reply, packet?.projectRoot) : [];
        const gen = generatedMedia(root, run, { codexHome }).filter((g) => !named.some((m) => m.path === g.path));
        return [...gen, ...named];
      })(),
      budget: budgetById.get(run.taskId) || null,
    };
  });
  const running = requests.filter((r) => r.status === 'running');
  return {
    requests,
    workers: { running: running.length, max: limits.maxConcurrent, slots },
    budget: { limits, tasks: budget.slice(-20).reverse(), malformedLedger: ledger.some((e) => e.event === 'malformed') },
    runs,
  };
};

// Ledger → office events (request / subagent_spawn / subagent_done / reply), so bridge workers show
// up as cats and in the timeline without any hook. Not persisted: re-derived from the ledger.
export const ledgerEvents = (root, view = bridgeView(root, { limit: 200 })) => {
  const out = [];
  for (const r of view.requests) {
    const agentId = `bridge-${r.reqId}`;
    const base = { v: 1, engine: r.toEngine === 'codex' ? 'codex' : 'claude', role: r.toRole, agentId, sessionId: null, officeSessionId: r.sessionId || null };
    if (r.createdAt) {
      out.push({ ...base, id: `led_${r.reqId}_q`, ts: r.createdAt, role: r.fromRole, engine: r.fromEngine || base.engine, agentId: r.fromRole === 'user' ? 'user' : `bridge-from-${r.reqId}`, kind: 'request', summary: summarize(`${r.taskId} → ${r.toRole}@${r.toEngine}: ${r.summary}`), detail: { reqId: r.reqId, taskId: r.taskId, toRole: r.toRole, toEngine: r.toEngine, status: 'queued' } });
      out.push({ ...base, id: `led_${r.reqId}_s`, ts: r.createdAt, kind: 'subagent_spawn', summary: r.summary, detail: { reqId: r.reqId, taskId: r.taskId, via: 'bridge', parentAgentId: r.fromAgentId || undefined, brief: r.summary, workMode: r.workMode || undefined, topic: r.topic || undefined, topicSource: r.topic ? 'task' : undefined } });
    }
    if (r.status === 'done' || r.status === 'failed') {
      const ts = r.updatedAt || r.createdAt;
      out.push({ ...base, id: `led_${r.reqId}_d`, ts, kind: 'subagent_done', summary: r.replySummary || r.status, detail: { reqId: r.reqId, exitCode: r.status === 'done' ? 0 : 1, via: 'bridge', report: r.replySummary || undefined } });
      out.push({ ...base, id: `led_${r.reqId}_r`, ts, kind: 'reply', summary: r.replySummary || r.status, detail: { reqId: r.reqId, taskId: r.taskId, status: r.status } });
      (r.media || []).forEach((m, i) => out.push({ ...base, id: `led_${r.reqId}_m${i}`, ts, kind: 'media', summary: `🖼️ produced image (.${m.ext})`, detail: { reqId: r.reqId, media: 'produced', ext: m.ext, bytes: m.bytes, via: 'bridge' } }));
    }
  }
  return out;
};

// Registry entries so the reducer keeps running bridge workers "thinking" past the 90s idle window.
export const ledgerRegistry = (view) => {
  const reg = {};
  for (const r of view.requests) if (r.status === 'running') reg[`bridge-${r.reqId}`] = { status: 'running', alive: true, task: r.summary, topic: r.topic || '', via: 'bridge', bridgePid: r.pid, parentAgentId: r.fromAgentId || null, sessionId: r.sessionId || null };
  return reg;
};

// ---- write side: packet + dispatch -------------------------------------------------------------
const gitVersion = (dir) => {
  // round 14: hardened — the project may hold a git dir an agent planted (lib/gitguard.mjs gitSafe)
  const r = gitSafe(dir, ['rev-parse', '--short', 'HEAD']);
  return r.ok && r.stdout.trim() ? `git:${r.stdout.trim()}` : null;
};

export const newTaskId = (now = new Date()) => `ASK-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 7)}`;

const KIND_BRIEF = {
  orchestrator: 'Orchestrator work only: coordination, state or deterministic edits inside ownedFiles. Return a concise report.',
  dev: 'Implement only inside ownedFiles, keep existing patterns, run the checks you can, report evidence and blockers.',
  qa: 'Independent read-only review. Return findings with file:line evidence. Do not modify any file.',
  ux: 'UI and design work only inside ownedFiles; keep accessibility in mind; report what changed.',
  research: 'Research and codebase archaeology; write only the report files listed in ownedFiles; cite sources.',
};
const ROLE_BRIEF = {
  angpao: 'Orchestrator work only: coordination, state or deterministic edits inside ownedFiles. Return a concise report.',
  phayu: 'Dev Lead: implement only inside ownedFiles, keep existing patterns, run the checks you can, report evidence and blockers.',
  taifoon: 'QA Lead: independent read-only review. Return findings with file:line evidence. Do not modify any file.',
  timsum: 'UX/UI Designer: UI and design work only inside ownedFiles; keep accessibility in mind; report what changed.',
  bonus: 'Research Specialist: research and codebase archaeology; write only the report files listed in ownedFiles; cite sources.',
};

// Build a packet the bridge accepts (agent_bridge.validate_packet is the authority; this pre-checks
// the same rules so the user gets the error before anything spawns).
// attachments = image files (absolute or cwd-relative). They are validated here (magic bytes, size, count);
// writePacket() copies them next to the packet and the bridge hands them to the worker (codex --image,
// claude --add-dir + Read).
// confine (round 10, r9 QA): realpaths --project and every --source must resolve inside. bin/ask.mjs passes the
// workspace folders when it runs inside an office session (OFFICE_SESSION_ID), so an orchestrator turn cannot point
// a worker at a folder outside the workspace. null = no confinement (a person at their own terminal).
// confine: null | [roots] (legacy: read + write) | { read: [...], write: [...] } (round 11: lib/folders.accessRoots)
const confineRoots = (confine) => {
  if (!confine) return null;
  if (Array.isArray(confine)) return { read: confine, write: confine };
  return { read: Array.isArray(confine.read) ? confine.read : [], write: Array.isArray(confine.write) ? confine.write : [] };
};
// TH + EN, with how to allow it (the office's own words: Settings → Allowed folders, or aw office --allow)
export const outsideMessage = (what, abs, need) => {
  const flag = need === 'write' ? '--write' : '--read';
  let folder = abs;
  try {
    if (!fs.statSync(abs).isDirectory()) folder = path.dirname(abs);
  } catch {
    folder = path.dirname(abs);
  }
  const opt = what === 'project' ? '--project' : '--source';
  const en = `${opt} is outside the allowed folders (${need} access needed): ${abs} — allow the folder with \`aw office --allow "${folder}" ${flag}\` or in the office: Settings → Allowed folders`;
  const th = `${opt} อยู่นอกโฟลเดอร์ที่อนุญาต (ต้องมีสิทธิ์${need === 'write' ? 'เขียน' : 'อ่าน'}): ${abs} — อนุญาตด้วย \`aw office --allow "${folder}" ${flag}\` หรือในออฟฟิศ: ตั้งค่า → โฟลเดอร์ที่อนุญาต`;
  return `${en}\n${th}`;
};
const insideAny = (p, roots) => {
  let real;
  try {
    real = fs.realpathSync(p);
  } catch {
    return false;
  }
  return roots.some((r) => isInside(real, r));
};

export const buildPacket = (root, { toRole, task, projectRoot, workMode, accessMode, own = [], sources = [], accept = [], constraints = [], taskId, premiumReason, from = {}, attachments = [], maxAttachments = MEDIA_DEFAULTS.maxAttachments, confine = null } = {}) => {
  if (!isRole(root, toRole)) throw new AskError('bad_role', `unknown role "${toRole}" (use ${roleIds(root).join(', ')})`);
  const goal = String(task || '').trim();
  if (!goal) throw new AskError('no_task', '--task is required');
  if (goal.length > 4000) throw new AskError('task_too_long', 'task is longer than 4000 characters — put details in a file and pass it with --source');
  const id = taskId || newTaskId();
  if (!TASK_ID_RE.test(id)) throw new AskError('bad_task_id', 'taskId must contain only letters, numbers, dot, underscore, or dash');
  const projRoot = path.resolve(projectRoot || root);
  if (!fs.existsSync(projRoot) || !fs.statSync(projRoot).isDirectory()) throw new AskError('bad_project', `project root is not a directory: ${projRoot}`);
  const access = accessOf(root, toRole) === 'readonly' ? 'readonly' : accessMode || 'write';
  const box = confineRoots(confine);
  // a write task needs a writable project root; a read-only (review) task may also run in a read-mode extra folder
  if (box && !insideAny(projRoot, access === 'readonly' ? box.read : box.write)) throw new AskError('outside_roots', outsideMessage('project', projRoot, access === 'readonly' ? 'read' : 'write'));
  const mode = workMode || (access === 'readonly' ? 'review' : 'write');
  if (!WORK_MODES.includes(mode)) throw new AskError('bad_mode', `mode must be one of ${WORK_MODES.join(', ')}`);
  if (mode === 'review' && access !== 'readonly') throw new AskError('bad_mode', 'review work must be readonly');
  if (['write', 'revise', 'expand'].includes(mode) && access !== 'write') throw new AskError('bad_mode', `${toRole} is read-only (QA); use --mode review`);
  for (const f of own) {
    if (!f || path.isAbsolute(f) || f.split(/[\\/]/).includes('..')) throw new AskError('bad_owned', `owned file must be a safe relative path: ${f}`);
  }
  const srcs = sources.map((s) => {
    const abs = path.resolve(s);
    if (!fs.existsSync(abs)) throw new AskError('bad_source', `source does not exist: ${abs}`);
    if (box && !insideAny(abs, box.read)) throw new AskError('outside_roots', outsideMessage('source', abs, 'read'));
    return { path: abs, version: gitVersion(abs) || `mtime:${fs.statSync(abs).mtime.toISOString()}` };
  });
  if (attachments.length > maxAttachments) throw new AskError('too_many_attachments', `at most ${maxAttachments} images per request`);
  const atts = attachments.map((a) => {
    try {
      return validateImageFile(path.resolve(String(a)));
    } catch (err) {
      if (err instanceof MediaError) throw new AskError('bad_attachment', err.message);
      throw err;
    }
  });
  const personaRel = personaOf(root, toRole);
  const persona = path.join(root, personaRel);
  return {
    taskId: id,
    projectRoot: projRoot,
    role: packetRoleOf(root, toRole),
    roleBrief: `${ROLE_BRIEF[toRole] || KIND_BRIEF[kindOf(root, toRole)] || KIND_BRIEF.dev} Persona: ${fs.existsSync(persona) ? persona : personaRel}`,
    workMode: mode,
    accessMode: access,
    goal,
    ownedFiles: own,
    sources: srcs,
    constraints: [
      'Do not modify files outside ownedFiles.',
      'No personal data (names, emails, phone numbers, national IDs) in files or in the report — summaries only.',
      ...constraints,
    ],
    acceptanceCriteria: accept.length ? accept : ['Report what was done, files changed and the evidence (checks run).'],
    ...(premiumReason ? { premiumReason } : {}),
    ...(atts.length ? { attachments: atts.map((a) => ({ path: a.file, mime: a.mime, bytes: a.bytes })) } : {}),
    billingBasis: 'subscription',
    // round 11: inside an office session the bridge scopes the worker's Claude Read rules to these roots
    ...(box ? { allowedRoots: { read: box.read, write: box.write } } : {}),
    requestedBy: {
      role: isRole(root, from.role) || from.role === 'user' ? from.role : 'angpao',
      engine: ENGINES.includes(from.engine) ? from.engine : null,
      via: from.via || 'aw ask',
      // office session + the caller's agent: the bridge worker shows up as that session's teammate
      ...(typeof from.sessionId === 'string' && SESSION_ID_RE.test(from.sessionId) ? { sessionId: from.sessionId } : {}),
      ...(typeof from.agentId === 'string' && SAFE_AGENT_ID.test(from.agentId) ? { agentId: from.agentId } : {}),
    },
  };
};

// Packets hold the raw task text: keep them (and the bridge's runs/ledger/locks) out of git first.
// Attachments are copied to context/agent-bridge-packets/attachments/<taskId>-<t>/ (0600) first, so the
// worker reads a private copy that `aw office --clean-uploads` / retention can remove later.
export const writePacket = (root, packet) => {
  ensureGitignore(root);
  const dir = ensureDir(officePaths(root).packets);
  if (Array.isArray(packet.attachments) && packet.attachments.length) {
    const copies = copyBridgeAttachments(root, packet.taskId, packet.attachments.map((a) => ({ file: a.path, mime: a.mime, bytes: a.bytes, ext: path.extname(a.path).slice(1).toLowerCase().replace('jpeg', 'jpg') })));
    packet = { ...packet, attachments: copies };
  }
  const file = path.join(dir, `${packet.taskId}-${Date.now().toString(36)}.json`);
  writeJson(file, packet);
  return file;
};

// Dry runs write nothing into the workspace: the packet goes to the OS temp dir and the caller removes it.
export const writeTempPacket = (packet) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-dry-'));
  const file = path.join(dir, `${packet.taskId}.json`);
  fs.writeFileSync(file, `${JSON.stringify(packet, null, 2)}\n`, { mode: 0o600 });
  return { file, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
};

export const findPython = () => {
  for (const bin of ['python3', 'python']) {
    const r = spawnSync(bin, ['-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], { encoding: 'utf8', timeout: 5000 });
    if (r.status !== 0) continue;
    const [maj, min] = r.stdout.trim().split('.').map(Number);
    if (maj > 3 || (maj === 3 && min >= 9)) return bin;
  }
  return null;
};

// Cross-engine default: the engine that is NOT the caller, unless office/config.json pins one.
export const pickEngine = ({ toRole, toEngine, config, callerEngine, limits }) => {
  let engine = toEngine || null;
  const pinned = config?.roles?.[toRole]?.defaultEngine;
  if (!engine && ENGINES.includes(pinned)) engine = pinned;
  if (!engine) engine = callerEngine === 'codex' ? 'claude' : 'codex';
  if (!ENGINES.includes(engine)) throw new AskError('bad_engine', `unknown engine "${engine}" (use claude or codex)`);
  if (limits?.[engine]?.level === 'hit') {
    throw new AskError('limited', `${engine} is at its usage limit — choose the other engine explicitly (no silent fallback, per model-budget-policy)`);
  }
  return engine;
};

// Run the bridge. wait=true → resolves with { code, report, reply }; wait=false → detached, resolves at once.
// Cost rule: API-key env vars are stripped AND (unless dryRun) the CLI must be logged in with a subscription —
// a CLI logged in with a Console API key would bill the paid API. The check is async (never blocks a server).
// fullGrant (v1.7.0): a one-shot nonce minted by bin/ask.mjs for a call made from inside a running full console turn
// (lib/fullaccess.mjs). The bridge itself checks it against the server-private state folder; without it → standard.
// selection (1.10.0): category / model / effort / modelReason go to the bridge, which resolves them through the model
// table (scripts/model_table.py). profile is only the legacy alias: null = let the table decide.
export const dispatch = async ({ root, packetFile, provider, profile = null, category = null, model = null, effort = null, modelReason = null, wait = true, dryRun = false, env = process.env, python = findPython(), loginCheck = checkSubscriptionLoginAsync, fullGrant = null }) => {
  const p = officePaths(root);
  if (!python) throw new AskError('no_python', 'Python 3.9+ not found — the bridge (scripts/agent_bridge.py) needs it');
  if (!fs.existsSync(p.bridge)) throw new AskError('no_bridge', `bridge not found: ${p.bridge}`);
  const { env: clean, removed } = scrubApiEnv(env);
  if (!dryRun) {
    const login = await loginCheck(provider, root, clean);
    if (!login?.ok) throw new AskError('not_logged_in', login?.message || `${provider} is not logged in with a subscription`);
  }
  return runBridge({ root, p, packetFile, provider, selection: { profile, category, model, effort, modelReason }, wait, dryRun, clean, removed, python, fullGrant });
};

export const selectionArgs = ({ profile = null, category = null, model = null, effort = null, modelReason = null } = {}) => [
  ...(profile ? ['--profile', profile] : []),
  ...(category ? ['--category', category] : []),
  ...(model ? ['--model', model] : []),
  ...(effort ? ['--effort', effort] : []),
  ...(modelReason ? ['--model-reason', modelReason] : []),
];

const runBridge = ({ root, p, packetFile, provider, selection = {}, wait, dryRun, clean, removed, python, fullGrant = null }) =>
  new Promise((resolve, reject) => {
    const args = [p.bridge, '--provider', provider, ...selectionArgs(selection), '--packet', packetFile, ...(dryRun ? [] : ['--execute']), ...(fullGrant && !dryRun ? ['--full-grant', fullGrant] : [])];
    if (!wait) {
      const child = spawn(python, args, { cwd: root, env: clean, detached: true, stdio: 'ignore' });
      child.on('error', reject);
      child.unref();
      return resolve({ code: null, detached: true, pid: child.pid, removed });
    }
    const child = spawn(python, args, { cwd: root, env: clean, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    child.on('error', reject);
    child.on('close', (code) => {
      let report = null;
      for (const text of [out, err]) {
        const line = text.trim().split('\n').pop();
        try {
          report = JSON.parse(line);
          break;
        } catch {
          /* next */
        }
      }
      const reply = report && report.artifacts ? replyText(root, { artifacts: report.artifacts, stdoutInline: report.stdoutInline }) : '';
      resolve({ code, report, reply, stderr: redact(err).slice(-2000), removed });
    });
  });

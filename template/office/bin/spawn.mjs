#!/usr/bin/env node
// Spawn wrapper — makes every sub-agent visible to the office.
//
//   node office/bin/spawn.mjs --role phayu --engine claude|codex --task "…" [--parent <agentId>] [--parent-session <id>]
//        [--agent-id <id>] [--session <id>] [--depth N] [--cwd <dir>] [--workspace <root>] [--tee] [--stdin]
//        [--task-id <taskId>] [--over-budget "<reason>"] [--skip-login-check] [--no-office-hooks] -- <command…>
//   (`aw spawn …` is the same command)
//
// r19 — usable from a VS Code / terminal อั่งเปา (viewer mode needs no approval):
// - parent = --parent <agentId> → --parent-session <Claude session / Codex thread id> → OFFICE_AGENT_ID (nested run) →
//   the calling session detected from env: CLAUDE_CODE_SESSION_ID (Claude Code 2.1.333 exports it to Bash; verified =
//   the hook's session_id) or CODEX_THREAD_ID → the child cat sits in that session's team
// - the child's cwd may be ANOTHER repo: its events still go to this workspace (OFFICE_WORKSPACE), and a `claude` child
//   whose cwd is outside the workflow root gets the office hooks through `--settings` (its own repo has none), so its
//   activity and transcript reach the office. --no-office-hooks turns that off.
// - `codex exec --json` children register their thread (codex-thread-owners + the thread index, with the parent) from the
//   captured stdout, with or without --tee — the rollout then gives the transcript and turns; the wrapper owns the process
//   lifecycle (spawn / done), so a late rollout scan can never reopen a finished run
// - stdin stays closed unless --stdin (works under run_in_background)
//
// Native subagents and bridge workers have their own lifecycle events.
//
// - sets OFFICE_ROLE / OFFICE_AGENT_ID / OFFICE_ENGINE / OFFICE_PARENT_AGENT_ID / OFFICE_DEPTH / OFFICE_SESSION_ID
//   for the child. OFFICE_SESSION_ID (the อั่งเปา session that summoned this agent) is inherited by everything
//   the child starts: nested spawns, `aw ask` → bridge packet → bridge worker, Claude hooks.
// - removes paid-API env vars (cost rule) and checks the CLI is logged in with a subscription
// - stdin closed (same as `< /dev/null`) unless --stdin pipes ours through (prompts never go in argv)
// - stdout+stderr → .office/logs/<agentId>.log (raw, local only, gitignored)
// - registers in .office/agents.json; records started/finished in the bridge ledger
// - exits with the child's exit code (non-zero when the task-id cap is reached and no --over-budget)
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { spawn } from 'node:child_process';
import { officePaths, ensureGitignore, readJson, writeJson, randomId, parseArgs, normalizeRole, normalizeEngine, workspaceRoot, CODE_DIR, isInside } from '../lib/paths.mjs';
import { registerThread } from '../lib/threads.mjs';
import { appendEvent, SESSION_ID_RE, validCodexId } from '../lib/events.mjs';
import { scrubApiEnv, checkSubscriptionLogin, resolveArgv } from '../lib/engines.mjs';
import { scanLogForLimit, claudeLimitFromLog, recordLimit } from '../lib/limits.mjs';
import { codexOwnersDir } from '../lib/codex-ingest.mjs';
import { killTree } from '../lib/killtree.mjs';
import { briefTopic } from '../lib/title.mjs';

const args = parseArgs(process.argv.slice(2), { booleans: ['tee', 'stdin', 'skip-login-check', 'no-office-hooks'] });
const cmd = args.rest;
if (!args.role || !cmd.length) {
  console.error('usage: spawn.mjs --role <angpao|phayu|taifoon|timsum|bonus> --engine <claude|codex> --task "…" -- <command…>');
  process.exit(2);
}

const root = workspaceRoot(args.workspace);
const p = officePaths(root);

// ---- budget ledger (same file + format as scripts/agent_bridge.py) --------------------------------
const taskId = typeof args['task-id'] === 'string' ? args['task-id'].trim() : null;
const overBudget = typeof args['over-budget'] === 'string' ? args['over-budget'].trim() : null;

const loadPolicy = () => {
  const base = path.join(root, 'interconnect', 'model-budget-policy.json');
  const local = path.join(root, 'interconnect', 'model-budget-policy.local.json');
  let policy = {};
  try { policy = JSON.parse(fs.readFileSync(base, 'utf8')); } catch { /* no policy = no cap */ }
  try { const loc = JSON.parse(fs.readFileSync(local, 'utf8')); policy = { ...policy, ...loc, limits: { ...(policy.limits || {}), ...(loc.limits || {}) } }; } catch { /* optional */ }
  return policy;
};

const countLedger = (tId) => {
  if (!tId) return 0;
  let total = 0;
  try {
    const lines = fs.readFileSync(p.ledger, 'utf8').split('\n');
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (e.taskId !== tId) continue;
        if (e.event === 'started') total++;
        else if (e.event === 'voided') total--;
      } catch { /* skip malformed */ }
    }
  } catch { /* ledger missing = zero */ }
  return Math.max(0, total);
};

const appendLedger = (entry) => {
  try {
    fs.mkdirSync(path.dirname(p.ledger), { recursive: true });
    fs.appendFileSync(p.ledger, JSON.stringify(entry) + '\n', { flag: 'a' });
  } catch { /* best-effort */ }
};

const role = normalizeRole(args.role);
const engine = normalizeEngine(args.engine || (path.basename(cmd[0]) === 'codex' ? 'codex' : 'claude'));
const agentId = args['agent-id'] || randomId(`${role}-${engine}-`);
const ID_OK = /^[A-Za-z0-9_-]{1,120}$/;
// the calling session (r19): a Codex thread's cat is "codex-<thread>", a Claude session's cat is its session id
const callerSession = () => {
  const ps = args['parent-session'];
  if (typeof ps === 'string' && ID_OK.test(ps)) return /^codex-/.test(ps) ? ps : process.env.CODEX_THREAD_ID === ps ? `codex-${ps}` : ps;
  if (process.env.OFFICE_AGENT_ID) return process.env.OFFICE_AGENT_ID;
  if (ID_OK.test(process.env.CLAUDE_CODE_SESSION_ID || '')) return process.env.CLAUDE_CODE_SESSION_ID;
  if (ID_OK.test(process.env.CODEX_THREAD_ID || '')) return `codex-${process.env.CODEX_THREAD_ID}`;
  return null;
};
const parentAgentId = args.parent || callerSession();
const depth = Number(args.depth ?? process.env.OFFICE_DEPTH ?? 0) || 0;
const task = args.task || '';
// v1.8.2: the child's topic (cat label · Monitor · drawer header) — cleaned + redacted, never a path
const topic = (task && briefTopic(task)) || '';
const sessionArg = args.session || process.env.OFFICE_SESSION_ID || '';
const officeSessionId = SESSION_ID_RE.test(sessionArg) ? sessionArg : null;
ensureGitignore(root);
// Raw output is personal-data-bearing: owner-only permissions (no effect on Windows ACLs).
fs.mkdirSync(p.logs, { recursive: true, mode: 0o700 });
try {
  fs.chmodSync(p.logs, 0o700);
} catch {
  /* not ours / not supported */
}
const logFile = path.join(p.logs, `${agentId}.log`);

const updateRegistry = (patch) => {
  try {
    const reg = readJson(p.agents, {});
    reg[agentId] = { ...(reg[agentId] || {}), ...patch };
    // prune finished entries older than 24h
    const cutoff = Date.now() - 24 * 3600 * 1000;
    for (const [id, a] of Object.entries(reg)) {
      if (a.status !== 'running' && Date.parse(a.endedAt || a.startedAt || 0) < cutoff) delete reg[id];
    }
    writeJson(p.agents, reg);
  } catch {
    /* registry is best-effort */
  }
};

const wrapSource = 'cli';
const base = { engine, role, agentId, sessionId: null, officeSessionId, source: wrapSource };

// ---- cost rule ----------------------------------------------------------------------------
const { env: cleanEnv, removed } = scrubApiEnv(process.env);
if (removed.length) {
  appendEvent({ ...base, kind: 'status', summary: `removed ${removed.join(', ')} from the child env — subscription login only` }, root);
  console.error(`⚠️  office: removed ${removed.join(', ')} from child env (subscription CLI only)`);
}
const bin = path.basename(cmd[0]);
if ((bin === 'claude' || bin === 'codex') && !args['skip-login-check']) {
  const login = checkSubscriptionLogin(bin, root, cleanEnv);
  if (!login.ok) {
    appendEvent({ ...base, kind: 'error', summary: login.message }, root);
    console.error(`❌ ${login.message}`);
    process.exit(3);
  }
}

// ---- budget cap check (same ledger as scripts/agent_bridge.py) --------------------------------
if (taskId) {
  const policy = loadPolicy();
  const max = parseInt(policy?.limits?.maxExecutionsPerTask, 10);
  if (Number.isFinite(max) && max > 0) {
    const count = countLedger(taskId);
    if (count >= max) {
      if (overBudget) {
        appendLedger({ event: 'over_budget', taskId, runId: agentId, reason: overBudget, via: 'spawn', at: Math.floor(Date.now() / 1000) });
        console.error(`⚠️  spawn: task ${taskId} at cap (${count}/${max}) — continuing with --over-budget: ${overBudget}`);
      } else {
        appendEvent({ ...base, kind: 'error', summary: `task ${taskId} reached dispatch cap (${count}/${max})` }, root);
        console.error(`❌ spawn: task ${taskId} has reached the dispatch cap (${count}/${max}). Pass --over-budget "<reason>" to continue anyway.`);
        process.exit(5);
      }
    }
  }
}

// ---- spawn ----------------------------------------------------------------------------------
// r19: a `claude` child outside the workflow root has no office hooks (its own .claude/settings.json) → inject them
const childCwd = args.cwd || root;
const realOr = (d) => {
  try {
    return fs.realpathSync(d);
  } catch {
    return path.resolve(d);
  }
};
const outsideRoot = !isInside(realOr(childCwd), realOr(root)) && realOr(childCwd) !== realOr(root);
const injectHooks = bin === 'claude' && outsideRoot && !args['no-office-hooks'] && !cmd.includes('--settings');
if (injectHooks) {
  const hook = `node "${path.join(CODE_DIR, 'hooks', 'claude-hook.mjs')}"`;
  const tpl = readJson(path.join(CODE_DIR, 'claude-settings.office.json'), {}) || {};
  const hooks = {};
  for (const [event, groups] of Object.entries(tpl.hooks || {})) {
    hooks[event] = (Array.isArray(groups) ? groups : []).map((g) => ({ ...(g.matcher ? { matcher: g.matcher } : {}), hooks: [{ type: 'command', command: hook, timeout: 5 }] }));
  }
  if (Object.keys(hooks).length) cmd.splice(1, 0, '--settings', JSON.stringify({ hooks }));
}
const childEnv = {
  ...cleanEnv,
  OFFICE_WORKSPACE: root,
  OFFICE_ROLE: role,
  OFFICE_ENGINE: engine,
  OFFICE_AGENT_ID: agentId,
  OFFICE_DEPTH: String(depth),
  ...(parentAgentId ? { OFFICE_PARENT_AGENT_ID: parentAgentId } : {}),
  ...(args.req ? { OFFICE_REQ_ID: args.req } : {}),
  ...(officeSessionId ? { OFFICE_SESSION_ID: officeSessionId } : {}),
};
if (!officeSessionId) delete childEnv.OFFICE_SESSION_ID;
delete childEnv.OFFICE_BRIDGE_ROLE; // only a bridge worker is a bridge worker
delete childEnv.OFFICE_SOURCE; // source badge decided by the hook (process ancestry)

const log = fs.openSync(logFile, 'a', 0o600);
const stdinMode = args.stdin ? 'pipe' : 'ignore';
// r19: `codex exec --json` → read stdout (thread registration) even without --tee; it is still copied to the log
const codexJson = engine === 'codex' && cmd.includes('--json');
const stdio = args.tee ? [stdinMode, 'pipe', 'pipe'] : [stdinMode, codexJson ? 'pipe' : log, log];
let child;
try {
  // No shell, ever. On Windows the claude/codex .cmd shim is resolved to its real entrypoint first.
  const [file, argv] = resolveArgv(cmd);
  child = spawn(file, argv, { cwd: childCwd, env: childEnv, stdio, windowsHide: true });
  if (codexJson && !args.tee) child.stdout.on('data', (chunk) => fs.writeSync(log, chunk));
  if (args.stdin) {
    child.stdin.on('error', () => {});
    process.stdin.pipe(child.stdin);
  }
} catch (err) {
  appendEvent({ ...base, kind: 'error', summary: `spawn failed: ${err.code || err.message}` }, root);
  process.exit(127);
}
if (args.tee) {
  // r16 QA ⚠️6: when whoever reads us is gone (the office server crashed → EPIPE), the CLI must not keep running
  // unattended (it was re-parented and ran on). Stop its tree and leave; the log keeps what was written.
  let orphaned = false;
  const parentGone = () => {
    if (orphaned) return;
    orphaned = true;
    killTree(child.pid, { signal: 'SIGTERM', group: false });
    setTimeout(() => killTree(child.pid, { signal: 'SIGKILL', group: false }), 3000).unref();
  };
  process.stdout.on('error', parentGone);
  process.stderr.on('error', parentGone);
  // r16c ⚠️2: a quiet turn writes nothing for minutes, so EPIPE alone noticed a dead server only at the next write. Poll
  // the parent too: re-parented (ppid changed — POSIX) or the pid no longer exists (Windows keeps the old ppid).
  const parentPid = process.ppid;
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return err.code === 'EPERM';
    }
  };
  const PARENT_POLL_MS = Number(process.env.OFFICE_PARENT_POLL_MS) > 0 ? Number(process.env.OFFICE_PARENT_POLL_MS) : 2000;
  setInterval(() => {
    if (process.ppid !== parentPid || !alive(parentPid)) parentGone();
  }, PARENT_POLL_MS).unref();
  for (const [stream, out] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
    stream.on('data', (chunk) => {
      fs.writeSync(log, chunk);
      if (!orphaned) out.write(chunk);
    });
  }
}

if ((args.tee || codexJson) && engine === 'codex') {
  // Publish only the wrapper's top-level Codex thread.
  let pending = '';
  const decoder = new StringDecoder('utf8');
  const register = (chunk) => {
    pending += decoder.write(chunk);
    const lines = pending.split('\n');
    pending = lines.pop().slice(-4096);
    for (const line of lines) {
      try {
        const event = JSON.parse(line);
        if (event.type !== 'thread.started' || !validCodexId(event.thread_id)) continue;
        writeJson(path.join(codexOwnersDir(root), `${event.thread_id}.json`), { agentId, role, officeSessionId, ...(parentAgentId ? { parentAgentId } : {}) });
        registerThread(root, { engine: 'codex', threadId: event.thread_id, agentId, parentAgentId, officeSessionId, role, runId: agentId, title: task, source: wrapSource });
        child.stdout.off('data', register);
        break;
      } catch {
        // Best effort, and CLI warnings can share stdout.
      }
    }
  };
  child.stdout.on('data', register);
}

const startedAt = new Date().toISOString();
updateRegistry({ agentId, role, engine, pid: child.pid, task: task.slice(0, 140), topic, parentAgentId, sessionId: officeSessionId, depth, reqId: args.req || null, startedAt, status: 'running', log: path.relative(root, logFile) });
appendEvent({ ...base, kind: 'subagent_spawn', summary: task || `${role} (${engine})`, detail: { parentAgentId, pid: child.pid, reqId: args.req, depth, via: 'spawn', brief: task ? task.slice(0, 400) : undefined, topic: topic || undefined, topicSource: topic ? 'task' : undefined } }, root);
// write ledger started entry (single-path with agent_bridge.py's ledger)
if (taskId) appendLedger({ event: 'started', taskId, runId: agentId, role, engine, profile: 'economy', via: 'spawn', pid: child.pid, at: Math.floor(Date.now() / 1000) });
if (!args.tee) console.log(`office: ${agentId} pid=${child.pid} log=${path.relative(process.cwd(), logFile)}`);

const forward = (sig) => () => {
  // win32: a "signal" ends only that one process → end the CLI's whole tree instead
  if (process.platform === 'win32') return void killTree(child.pid);
  try {
    child.kill(sig);
  } catch {
    /* already gone */
  }
};
process.on('SIGINT', forward('SIGINT'));
process.on('SIGTERM', forward('SIGTERM'));

let finished = false;
const finish = (code, signal, errMsg) => {
  if (finished) return;
  finished = true;
  const exitCode = typeof code === 'number' ? code : signal ? 128 : 1;
  try {
    fs.closeSync(log);
  } catch {
    /* ignore */
  }
  // final2 ❌2: the usage gauge from the run's own stream
  if (engine === 'claude') {
    try {
      recordLimit(claudeLimitFromLog(logFile), { role, agentId, sessionId: officeSessionId || undefined }, root);
    } catch {
      /* the gauge is best-effort */
    }
  }
  if (scanLogForLimit(logFile)) {
    appendEvent({ ...base, kind: 'limit', summary: `${engine} usage limit (พบข้อความใน log)`, detail: { level: 'hit', source: 'transcript', code: 'limit_log' } }, root);
  }
  updateRegistry({ status: exitCode === 0 ? 'done' : 'failed', exitCode, endedAt: new Date().toISOString() });
  appendEvent(
    { ...base, kind: 'subagent_done', summary: errMsg || (exitCode === 0 ? 'เสร็จแล้ว (exit 0)' : `จบด้วย exit ${exitCode}${signal ? ` (${signal})` : ''}`), detail: { exitCode, parentAgentId, reqId: args.req, code: errMsg ? undefined : 'exit' } },
    root,
  );
  // write ledger finished entry
  if (taskId) appendLedger({ event: 'finished', taskId, runId: agentId, exitCode, via: 'spawn', at: Math.floor(Date.now() / 1000) });
  process.exit(exitCode);
};
child.on('error', (err) => finish(127, null, `เริ่ม ${bin} ไม่ได้: ${err.code || 'error'}`));
child.on('close', (code, signal) => finish(code, signal));

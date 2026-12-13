#!/usr/bin/env node
// Spawn wrapper — makes every sub-agent visible to the office.
//
//   node office/bin/spawn.mjs --role phayu --engine claude|codex --task "…" [--parent <agentId>] [--parent-session <id>]
//        [--agent-id <id>] [--session <id>] [--depth N] [--cwd <dir>] [--workspace <root>] [--tee] [--stdin]
//        [--task-id <taskId>] [--over-budget "<reason>"] [--skip-login-check] [--no-office-hooks]
//        [--category <taskModels category>] [--model-override "<reason>"] [--premium-reason "<reason>"] -- <command…>
//   (`aw spawn …` is the same command)
//
// 1.10.0 — model table (interconnect/model-budget-policy.json taskModels, lib/models.mjs = scripts/model_table.py):
// - category = --category, else roleDefaults[--role], else defaultCategory → { model, effort, budgetProfile }
// - a `claude` / `codex` child (also `env … claude`, `npx … codex`, .cmd/.exe) without a model or effort gets them
//   injected (claude: --model X --effort Y; codex: -m X -c model_reasoning_effort="Y", after `exec`); every flag form is
//   parsed (-mX, -cK=V, --config=K=V, --model=X …). A different model/effort, claude's --fallback-model or a codex
//   profile is refused (exit 6) unless --model-override "<reason>" (recorded; an unlisted model or a higher effort
//   counts as premium); a model/effort given twice is always refused; after injection exactly one of each must remain
// - fails closed (exit 6) when the policy exists but is unreadable or has no table; a pre-1.10 profiles-only policy warns
// - CLAUDE_CODE_SUBAGENT_MODEL is removed from the child env (it would beat the table)
// - premium (architecture, or a premium override) needs --premium-reason (or the override reason) and counts against
//   limits.maxPremiumExecutionsPerTask for --task-id (exit 5 at the cap unless --over-budget)
// - any other command (a launcher script) cannot be checked: it gets OFFICE_MODEL / OFFICE_EFFORT / OFFICE_TASK_CATEGORY
//   (+ ANTHROPIC_MODEL / CLAUDE_CODE_EFFORT_LEVEL for the claude engine) and a warning
// - category / model / effort / modelSource are recorded in the ledger (with --task-id), the registry and the spawn event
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
// Native subagents have their own lifecycle events.
//
// task log v2 (--task-id): an `assign` event {actor: role/engine/model/effort/runId, category, summary = topic} when the
// child starts and an `agent_result` {exitCode, durationMs} when it ends go to projects/task-log.jsonl — through
// `python3 scripts/task_log.py event -` (same lock as `append`; it adds a `handover` when another role/engine held the
// unfinished task), else lib/tasklog.mjs. Best-effort: never stops the spawn. Never changes the task's status (Angpao's
// decision); a taskId that is not in the log yet is only warned about (the ledger still has the run).
//
// 2.0.2 — a foreground Codex parent can read the result without guessing: the run ends with one summary line
//   `office: done <agentId> exit=<code> log=<path>[ last=<path>]` (stdout, or stderr with --tee) and a `codex exec` child
//   gets `-o .office/logs/<agentId>.last.txt` (its final message) unless the command already has -o/--output-last-message.
//   The ledger `started` entry and .office/agents.json record the calling session (`parentSession`) and the --task-id, which
//   scripts/codex_stopguard.py (the Codex Stop hook) uses to tell a running / unread child from one that was read.
// - sets OFFICE_ROLE / OFFICE_AGENT_ID / OFFICE_ENGINE / OFFICE_PARENT_AGENT_ID / OFFICE_DEPTH / OFFICE_SESSION_ID
//   for the child. OFFICE_SESSION_ID (the อั่งเปา session that summoned this agent) is inherited by everything
//   the child starts: nested spawns, Claude hooks.
// - removes paid-API env vars (cost rule) and checks the CLI is logged in with a subscription
// - stdin closed (same as `< /dev/null`) unless --stdin pipes ours through (prompts never go in argv)
// - stdout+stderr → .office/logs/<agentId>.log (raw, local only, gitignored)
// - registers in .office/agents.json; records started/finished in the budget ledger (context/agent-bridge-ledger.jsonl — the 1.x file name is kept)
// - exits with the child's exit code (non-zero when the task-id cap is reached and no --over-budget)
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { spawn, spawnSync } from 'node:child_process';
import { officePaths, ensureGitignore, readJson, writeJson, randomId, parseArgs, normalizeRole, normalizeEngine, workspaceRoot, CODE_DIR, isInside } from '../lib/paths.mjs';
import { registerThread } from '../lib/threads.mjs';
import { appendEvent, SESSION_ID_RE, validCodexId } from '../lib/events.mjs';
import { scrubApiEnv, checkSubscriptionLogin, resolveArgv } from '../lib/engines.mjs';
import { scanLogForLimit, claudeLimitFromLog, recordLimit } from '../lib/limits.mjs';
import { codexOwnersDir } from '../lib/codex-ingest.mjs';
import { killTree } from '../lib/killtree.mjs';
import { briefTopic } from '../lib/title.mjs';
import { tryTaskEvent, TASK_ID_RE } from '../lib/tasklog.mjs';
import { loadPolicy as loadModelPolicy, policyPaths, hasTable, resolve as resolveModel, commandModel, injectModel, findCli, ModelTableError } from '../lib/models.mjs';

const args = parseArgs(process.argv.slice(2), { booleans: ['tee', 'stdin', 'skip-login-check', 'no-office-hooks'] });
const cmd = args.rest;
if (!args.role || !cmd.length) {
  console.error('usage: spawn.mjs --role <angpao|phayu|taifoon|timsum|bonus> --engine <claude|codex> --task "…" -- <command…>');
  process.exit(2);
}

const root = workspaceRoot(args.workspace);
const p = officePaths(root);

// ---- budget ledger (context/agent-bridge-ledger.jsonl — the 1.x file name, kept so counts survive the 2.0 upgrade) --------------------------------
let taskId = typeof args['task-id'] === 'string' ? args['task-id'].trim() : null;
// 2.0.2: `--task "[ID] …"` without --task-id counts against ID (same [taskId] prefix the hooks use), so the dispatch cap cannot be skipped by forgetting the flag
if (!taskId && typeof args.task === 'string') {
  // only a task-id-shaped token (letters, then a numeric segment: CORE-12, PILOT-APP-3a) — never a tag like [draft] / [WIP] / [1]
  const named = /^\s*\[([A-Za-z][A-Za-z0-9]*(?:[-_.][A-Za-z0-9]+)*[-_.]\d+[A-Za-z]?)\]/.exec(args.task);
  if (named) {
    taskId = named[1];
    console.error(`office: no --task-id given; using [${taskId}] from --task so the dispatch cap and ledger apply`);
  }
}
const overBudget = typeof args['over-budget'] === 'string' ? args['over-budget'].trim() : null;

// Deep merge (1.10.0: was shallow). Fails CLOSED: a shared policy that exists but cannot be read, or a
// merged policy with neither taskModels nor profiles, stops the spawn (exit 6) instead of silently dropping the table.
let policyWarnings = [];
const loadPolicy = () => {
  const shared = fs.existsSync(policyPaths(root).base);
  try {
    const { policy, warnings } = loadModelPolicy(root); // a missing shared file = {} (+ the local file's limits, if any)
    policyWarnings = warnings;
    if (!shared) {
      if (!hasTable(policy)) policyWarnings.push('no interconnect/model-budget-policy.json in this workspace — the model table is not enforced');
      return { policy, error: null };
    }
    if (hasTable(policy)) return { policy, error: null };
    if (policy && typeof policy.profiles === 'object' && policy.profiles) {
      policyWarnings.push('legacy policy (profiles, no taskModels): the model table is not enforced — run aw upgrade');
      return { policy, error: null };
    }
    return { policy, error: 'the model budget policy has neither taskModels nor profiles (check model-budget-policy.local.json)' };
  } catch (err) {
    return { policy: {}, error: err.message };
  }
};

const countLedger = (tId, premiumOnly = false) => {
  if (!tId) return 0;
  let total = 0;
  try {
    const lines = fs.readFileSync(p.ledger, 'utf8').split('\n');
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (e.taskId !== tId) continue;
        if (premiumOnly && e.profile !== 'premium') continue;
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
// the calling session as a bare id (a Codex thread id carries no `codex-` prefix here) — for the ledger and the Stop-hook guard
const parentSession = (() => {
  const ps = args['parent-session'];
  if (typeof ps === 'string' && ID_OK.test(ps)) return ps.replace(/^codex-/, '');
  for (const v of [process.env.CODEX_THREAD_ID, process.env.CLAUDE_CODE_SESSION_ID]) if (ID_OK.test(v || '')) return v;
  return null;
})();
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
// Inside the Codex sandbox (Codex sets CODEX_SANDBOX for every sandboxed shell command) a child CLI can reach neither
// its login (keychain / auth store) nor the network, so the login probe would wrongly say "not logged in". Say what
// is really wrong and how to fix it instead.
if ((bin === 'claude' || bin === 'codex') && process.env.CODEX_SANDBOX) {
  const message = `spawn: running inside the Codex sandbox (CODEX_SANDBOX=${process.env.CODEX_SANDBOX}) — a ${bin} child cannot reach its login or the network here. Re-run this exact command outside the sandbox: Codex exec_command with sandbox_permissions "require_escalated" and a justification (the owner approves it). Do not re-spawn in the sandbox.`;
  appendEvent({ ...base, kind: 'error', summary: message }, root);
  console.error(`❌ ${message}`);
  process.exit(3);
}
if ((bin === 'claude' || bin === 'codex') && !args['skip-login-check']) {
  const login = checkSubscriptionLogin(bin, root, cleanEnv);
  if (!login.ok) {
    appendEvent({ ...base, kind: 'error', summary: login.message }, root);
    console.error(`❌ ${login.message}`);
    process.exit(3);
  }
}

// ---- model table (lib/models.mjs) -------------------------------------------------------------
const refuseModel = (message) => {
  appendEvent({ ...base, kind: 'error', summary: message }, root);
  console.error(`❌ spawn: ${message}`);
  process.exit(6);
};
const loaded = loadPolicy();
if (loaded.error) refuseModel(`model table not enforceable: ${loaded.error}`);
const policy = loaded.policy;
for (const w of policyWarnings) console.error(`⚠️  spawn: ${w}`);
// the real CLI in the command (direct, .cmd/.exe, `env … claude`, `npx … codex`); anything else = a launcher (warn only)
const cli = findCli(cmd);
const modelEngine = cli ? cli.bin : engine;
const overrideReason = typeof args['model-override'] === 'string' ? args['model-override'].trim() : null;
const premiumReasonArg = typeof args['premium-reason'] === 'string' ? args['premium-reason'].trim() : null;
let selection = null;
if (hasTable(policy)) {
  const tail = cli ? cmd.slice(cli.index) : [];
  const present = commandModel(modelEngine, tail);
  if (present.fallbacks.length && !overrideReason) refuseModel(`--fallback-model ${present.fallback} is a silent fallback (model-budget-policy); remove it or pass --model-override "<reason>"`);
  if (present.profiles.length && !overrideReason) refuseModel(`codex profile "${present.profile}" can set its own model; remove -p/--profile/-c profile=… or pass --model-override "<reason>"`);
  if (present.models.length > 1 || present.efforts.length > 1) refuseModel('the command sets the model or effort more than once; give each at most once');
  try {
    selection = resolveModel(policy, { engine: modelEngine, role, category: typeof args.category === 'string' ? args.category : null, model: present.model, effort: present.effort, overrideReason });
  } catch (err) {
    if (!(err instanceof ModelTableError)) throw err;
    refuseModel(`${err.message} with --model-override "<reason>" (before --)`);
  }
  if (selection.categorySource === 'default') console.error(`⚠️  spawn: role "${role}" has no roleDefaults entry — using defaultCategory ${selection.category} (pass --category to choose)`);
  const premiumReason = premiumReasonArg || selection.overrideReason || null;
  if (selection.budgetProfile === 'premium' && !premiumReason) refuseModel(`${selection.category} → ${selection.model}/${selection.reasoningEffort} is premium: pass --premium-reason "<reason>"`);
  selection.premiumReason = selection.budgetProfile === 'premium' ? premiumReason : undefined;
  if (cli) {
    const injected = injectModel(modelEngine, tail, selection, { needModel: !present.models.length, needEffort: !present.efforts.length });
    // post-injection check: exactly one model and one effort, and the effective (last) values are the resolved ones
    const after = commandModel(modelEngine, injected);
    if (after.models.length !== 1 || after.efforts.length !== 1 || after.model !== selection.model || after.effort !== selection.reasoningEffort) {
      refuseModel(`could not pin ${selection.model}/${selection.reasoningEffort} on the command (found models ${JSON.stringify(after.models)}, efforts ${JSON.stringify(after.efforts)})`);
    }
    cmd.splice(cli.index, cmd.length - cli.index, ...injected);
  } else {
    console.error(`⚠️  spawn: "${bin}" is not claude/codex, so its model cannot be checked — exported OFFICE_MODEL=${selection.model} OFFICE_EFFORT=${selection.reasoningEffort}; the launcher must pass them on`);
  }
}

// ---- codex exec: keep the child's final message in a file the parent can read (2.0.2) ---------------------------------
// `-o <file>` (--output-last-message) unless the command already has one; skipped for exec subcommands (resume/fork/review).
let lastMessageFile = null;
{
  const codexCli = findCli(cmd);
  if (codexCli && codexCli.bin === 'codex') {
    const execAt = cmd.findIndex((a, i) => i > codexCli.index && (a === 'exec' || a === 'e'));
    const next = execAt > 0 ? String(cmd[execAt + 1] ?? '') : '';
    const hasOutput = cmd.some((a, i) => i > codexCli.index && /^(-o.*|--output-last-message(=.*)?)$/.test(String(a)));
    if (execAt > 0 && !hasOutput && !['resume', 'fork', 'review', 'help'].includes(next)) {
      lastMessageFile = path.join(p.logs, `${agentId}.last.txt`);
      cmd.splice(execAt + 1, 0, '-o', lastMessageFile);
    }
  }
}

// ---- budget cap check (the ledger above) --------------------------------
if (taskId) {
  const max = parseInt(policy?.limits?.maxExecutionsPerTask, 10);
  if (Number.isFinite(max) && max > 0) {
    const count = countLedger(taskId);
    if (count >= max) {
      if (overBudget) {
        appendLedger({ event: 'over_budget', taskId, runId: agentId, reason: overBudget, via: 'spawn', at: Math.floor(Date.now() / 1000) });
        console.error(`⚠️  spawn: task ${taskId} at cap (${count}/${max}) — continuing with --over-budget: ${overBudget}`);
      } else {
        appendEvent({ ...base, kind: 'error', summary: `task ${taskId} reached dispatch cap (${count}/${max})` }, root);
        console.error(`❌ spawn: task ${taskId} has reached the dispatch cap (${count}/${max}). Stop here: record the item as blocked with a question for the owner (batch record --outcome blocked --question "…"). Going over the cap is the owner's decision — use --over-budget "<reason>" only when the owner has said so.`);
        process.exit(5);
      }
    }
  }
  const maxPremium = parseInt(policy?.limits?.maxPremiumExecutionsPerTask, 10);
  if (selection?.budgetProfile === 'premium' && Number.isFinite(maxPremium) && maxPremium >= 0) {
    const used = countLedger(taskId, true);
    if (used >= maxPremium) {
      if (overBudget) {
        appendLedger({ event: 'over_budget', taskId, runId: agentId, reason: overBudget, scope: 'premium', via: 'spawn', at: Math.floor(Date.now() / 1000) });
        console.error(`⚠️  spawn: task ${taskId} at its premium cap (${used}/${maxPremium}) — continuing with --over-budget: ${overBudget}`);
      } else {
        appendEvent({ ...base, kind: 'error', summary: `task ${taskId} reached the premium cap (${used}/${maxPremium})` }, root);
        console.error(`❌ spawn: task ${taskId} has reached the premium cap (${used}/${maxPremium}). Stop here: record the item as blocked with a question for the owner (batch record --outcome blocked --question "…"). Going over the cap is the owner's decision — use --over-budget "<reason>" only when the owner has said so.`);
        process.exit(5);
      }
    }
  }
}
// what the ledger / registry / event record about the model
const modelRecord = selection
  ? Object.fromEntries(Object.entries({ category: selection.category, model: selection.model, reasoningEffort: selection.reasoningEffort, modelSource: selection.modelSource, overrideReason: selection.overrideReason, premiumReason: selection.premiumReason }).filter(([, v]) => v != null))
  : {};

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
  ...(selection ? { OFFICE_MODEL: selection.model, OFFICE_EFFORT: selection.reasoningEffort, ...(selection.category ? { OFFICE_TASK_CATEGORY: selection.category } : {}) } : {}),
  ...(selection && !cli && modelEngine === 'claude' ? { ANTHROPIC_MODEL: selection.model, CLAUDE_CODE_EFFORT_LEVEL: selection.reasoningEffort } : {}),
};
if (!officeSessionId) delete childEnv.OFFICE_SESSION_ID;
// 1.11.0: a teammate is a leaf — the workflow re-anchor hook (scripts/workflow_hook.py) stays silent for it
if (role !== 'angpao') childEnv.AW_WORKFLOW_HOOK = 'off';
delete childEnv.OFFICE_SOURCE; // source badge decided by the hook (process ancestry)
// Claude Code lets CLAUDE_CODE_SUBAGENT_MODEL beat agent frontmatter AND the Agent tool `model` → it would switch the table off
if (childEnv.CLAUDE_CODE_SUBAGENT_MODEL !== undefined) {
  delete childEnv.CLAUDE_CODE_SUBAGENT_MODEL;
  console.error('⚠️  spawn: removed CLAUDE_CODE_SUBAGENT_MODEL from the child env (it overrides the model table)');
}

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

// ---- task log v2 events (best-effort) ---------------------------------------------------------
const taskLogEvent = (event) => {
  if (!taskId || !TASK_ID_RE.test(taskId)) return;
  const record = { taskId, ...event };
  const env = { ...process.env, OFFICE_ROLE: role, OFFICE_ENGINE: engine };
  const script = path.join(root, 'scripts', 'task_log.py');
  const warn = (msg) => console.error(`⚠️  spawn: task-log ${event.event} for ${taskId} not recorded: ${msg}`);
  if (fs.existsSync(script) && process.env.OFFICE_TASKLOG_NODE !== '1') {
    for (const bin of ['python3', 'python']) {
      const r = spawnSync(bin, [script, 'event', '-'], { input: JSON.stringify(record), encoding: 'utf8', timeout: 10000, windowsHide: true, env });
      if (r.error) continue; // not installed → next / Node
      if (r.status === 0) return;
      if (r.status === 3) {
        if (event.event === 'assign') console.error(`⚠️  spawn: task ${taskId} is not in projects/task-log.jsonl — create it with task_log.py append (createdBy) so the run shows on the task map; the ledger still records it`);
        return;
      }
      if (r.status === 1) return void warn(String(r.stderr || '').trim().replace(/^task_log:\s*/, '').slice(0, 300));
      // anything else (a Python 2 / store stub) → the Node writer
    }
  }
  const res = tryTaskEvent(root, record, { env, quiet: true });
  if (!res.ok && res.code === 'UNKNOWN_TASK' && event.event === 'assign') console.error(`⚠️  spawn: task ${taskId} is not in projects/task-log.jsonl — create it with task_log.py append (createdBy) so the run shows on the task map; the ledger still records it`);
  else if (!res.ok && res.code !== 'UNKNOWN_TASK') warn(res.error);
};
const startMs = Date.now();

const startedAt = new Date().toISOString();
updateRegistry({ agentId, role, engine, ...modelRecord, pid: child.pid, task: task.slice(0, 140), topic, parentAgentId, sessionId: officeSessionId, depth, reqId: args.req || null, startedAt, status: 'running', log: path.relative(root, logFile), ...(taskId ? { taskId } : {}), ...(parentSession ? { parentSession } : {}), ...(lastMessageFile ? { lastMessage: path.relative(root, lastMessageFile) } : {}) });
appendEvent({ ...base, kind: 'subagent_spawn', summary: task || `${role} (${engine})`, detail: { parentAgentId, pid: child.pid, reqId: args.req, depth, via: 'spawn', ...(selection ? { category: selection.category, model: selection.model, reasoningEffort: selection.reasoningEffort, modelSource: selection.modelSource } : {}), brief: task ? task.slice(0, 400) : undefined, topic: topic || undefined, topicSource: topic ? 'task' : undefined } }, root);
// write ledger started entry
if (taskId) appendLedger({ event: 'started', taskId, runId: agentId, role, engine, profile: selection?.budgetProfile || 'economy', ...modelRecord, via: 'spawn', pid: child.pid, ...(parentSession ? { parentSession } : {}), at: Math.floor(Date.now() / 1000) });
taskLogEvent({
  event: 'assign',
  actor: { role, engine, runId: agentId, ...(selection ? { model: selection.model, effort: selection.reasoningEffort } : {}) },
  ...(selection?.category ? { category: selection.category } : {}),
  ...(topic ? { summary: topic } : {}),
});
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
  taskLogEvent({
    event: 'agent_result',
    actor: { role, engine, runId: agentId },
    summary: errMsg ? 'spawn_error' : exitCode === 0 ? 'exit 0' : `exit ${exitCode}${signal ? ` (${signal})` : ''}`,
    result: { exitCode, durationMs: Math.max(0, Date.now() - startMs), status: errMsg ? 'spawn_error' : exitCode === 0 ? 'succeeded' : 'failed' },
  });
  // 2.0.2: one line a foreground parent reads without opening the log first
  const rel = (f) => path.relative(process.cwd(), f);
  const lastNote = lastMessageFile && fs.existsSync(lastMessageFile) ? ` last=${rel(lastMessageFile)}` : '';
  const stream = args.tee ? process.stderr : process.stdout;
  stream.on('error', () => {});
  const leave = () => process.exit(exitCode);
  setTimeout(leave, 2000); // a stuck pipe must not hold the exit
  try {
    stream.write(`office: done ${agentId} exit=${exitCode} log=${rel(logFile)}${lastNote}\n`, leave); // flushed before the exit
  } catch {
    leave();
  }
};
child.on('error', (err) => finish(127, null, `เริ่ม ${bin} ไม่ได้: ${err.code || 'error'}`));
child.on('close', (code, signal) => finish(code, signal));

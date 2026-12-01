#!/usr/bin/env node
// `aw ask` — thin front-end to scripts/agent_bridge.py (the ONE dispatch system).
// Builds a valid task packet, writes it under context/agent-bridge-packets/, runs the bridge with
// --execute, and prints the worker's reply. The bridge owns validation, lock/concurrency, budget
// (ledger) and the sandbox mapping (accessMode write → codex workspace-write; never full access).
//
//   aw ask --to <role>[@claude|@codex] --task "…" [--own <relpath>]… [--source <path>]… [--accept "…"]…
//          [--mode write|revise|expand|deterministic|review] [--task-id <ID>] [--project <dir>]
//          [--profile economy|premium --premium-reason "…"] [--attach <image>]… [--no-wait] [--dry-run] [--json]
//   aw ask --check <taskId|runId>      status + reply of a dispatch
//   aw ask --list                      recent dispatches + remaining budget
//
// Works with or without the office installed. Runs inside a bridge worker are refused by the bridge
// (AGENT_BRIDGE_DELEGATION_DEPTH) — workers are leaves.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireWorkspace, parseArgs, loadConfig } from '../lib/paths.mjs';
import { roleIds } from '../lib/team.mjs';
import { buildPacket, writePacket, writeTempPacket, dispatch, pickEngine, bridgeView, replyText, readLedger, pairRuns, AskError } from '../lib/bridge.mjs';
import { readEvents } from '../lib/events.mjs';
import { reduce } from '../lib/reducer.mjs';
import { mediaConfig } from '../lib/media.mjs';
import { accessRoots } from '../lib/folders.mjs';

const usage = (root) => `usage:
  aw ask --to <role>[@claude|@codex] --task "…" [--own <relpath>]… [--source <path>]… [--accept "…"]…
         [--mode write|revise|expand|deterministic|review] [--task-id <ID>] [--project <dir>]
         [--profile economy|premium --premium-reason "…"] [--attach <image>]… [--no-wait] [--dry-run] [--json]
  aw ask --check <taskId|runId>
  aw ask --list
--attach: png/jpeg/webp/gif ≤ 10 MB, up to 4 — Codex gets them with --image, Claude reads a private copy (Read tool).
roles: ${root ? roleIds(root).join(', ') : 'angpao, phayu, taifoon, timsum, bonus (+ persona files)'}  ·  engine default: the CLI that is not you (office/config.json can pin one)
Claude's Bash tool times out after 2 minutes by default — for long work use --no-wait, then --check.`;

// Verified 2026-12-01: Claude Code's Bash tool sets CLAUDECODE=1; a Codex shell has CODEX_THREAD_ID / CODEX_SANDBOX.
const callerEngine = (env) => env.OFFICE_ENGINE || (env.CODEX_THREAD_ID || env.CODEX_SANDBOX || env.CODEX_MANAGED_BY_NPM ? 'codex' : env.CLAUDECODE ? 'claude' : null);

const printRequest = (r) => {
  const b = r.budget ? ` · budget ${r.budget.used}/${r.budget.max} (left ${r.budget.remaining})` : '';
  console.log(`${r.taskId}  ${r.toRole}@${r.toEngine}  [${r.status}]  ${r.createdAt || ''}${b}\n   ${r.summary}${r.replySummary ? `\n   ↳ ${r.replySummary}` : ''}`);
};

export const main = async (argv = process.argv.slice(2), env = process.env) => {
  const args = parseArgs(argv, { booleans: ['no-wait', 'dry-run', 'json', 'list', 'help'], arrays: ['own', 'source', 'accept', 'constraint', 'attach'] });
  const root = requireWorkspace(args.workspace, env);
  if (args.help || (!args.to && !args.check && !args.list)) {
    console.log(usage(root));
    return args.help ? 0 : 2;
  }

  if (args.list || args.check) {
    const view = bridgeView(root, { limit: 50 });
    if (args.list) {
      if (args.json) console.log(JSON.stringify({ requests: view.requests, workers: view.workers, budget: view.budget }, null, 2));
      else if (!view.requests.length) console.log('no bridge dispatches yet');
      else view.requests.forEach(printRequest);
      return 0;
    }
    const r = view.requests.find((x) => x.taskId === args.check || x.reqId === args.check);
    if (!r) {
      console.error(`❌ no dispatch found for ${args.check}`);
      return 1;
    }
    printRequest(r);
    const run = pairRuns(readLedger(root)).reverse().find((x) => x.runId === r.reqId);
    const reply = run?.finished ? replyText(root, run.finished) : '';
    if (reply) console.log(`\n${reply}`);
    return r.status === 'failed' ? 1 : 0;
  }

  const [toRole, toEngineRaw] = String(args.to).split('@');
  const config = loadConfig(root);
  const limits = reduce(readEvents(root, { limit: 2000 }), { now: Date.now() }).limits;
  const provider = pickEngine({ toRole, toEngine: toEngineRaw || null, config, callerEngine: callerEngine(env), limits });
  const profile = args.profile || 'economy';
  if (!['economy', 'premium'].includes(profile)) throw new AskError('bad_profile', '--profile must be economy or premium');
  const packet = buildPacket(root, {
    toRole,
    task: args.task,
    projectRoot: args.project,
    workMode: args.mode,
    own: args.own || [],
    sources: args.source || [],
    accept: args.accept || [],
    constraints: args.constraint || [],
    taskId: args['task-id'],
    premiumReason: args['premium-reason'],
    attachments: args.attach || [],
    maxAttachments: mediaConfig(config).maxAttachments,
    // inside an office session (OFFICE_SESSION_ID, or any office-launched agent: OFFICE_AGENT_ID) --project must be a
    // writable allowed root (read-only roles: readable) and every --source readable (r9 QA, round 11 extra folders)
    confine: env.OFFICE_SESSION_ID || env.OFFICE_AGENT_ID ? accessRoots(root) : null,
    // office session + caller agent (set by bin/spawn.mjs for console turns; inherited by nested runs)
    from: { role: env.OFFICE_ROLE || 'angpao', engine: callerEngine(env), via: 'aw ask', sessionId: env.OFFICE_SESSION_ID, agentId: env.OFFICE_AGENT_ID },
  });
  const dryRun = Boolean(args['dry-run']);
  // A dry run writes nothing into the workspace: its packet lives in the OS temp dir and is removed after.
  const temp = dryRun ? writeTempPacket(packet) : null;
  const file = temp ? temp.file : writePacket(root, packet); // writePacket also gitignores packets/runs/ledger/locks
  const rel = temp ? '(temp)' : path.relative(process.cwd(), file);
  const wait = dryRun || !args['no-wait']; // a dry-run is instant and must print its report
  if (!args.json) console.error(`🐱 ${packet.taskId} → ${toRole}@${provider} (${profile}) · packet ${rel}${dryRun ? ' · dry-run' : ''}`);
  let res;
  try {
    res = await dispatch({ root, packetFile: file, provider, profile, wait, dryRun, env });
  } catch (err) {
    if (!temp) fs.rmSync(file, { force: true }); // nothing was dispatched: drop the raw task text
    throw err;
  } finally {
    temp?.cleanup();
  }
  if (res.removed?.length && !args.json) console.error(`⚠️  removed ${res.removed.join(', ')} from the bridge env (subscription CLIs only)`);
  if (res.detached) {
    if (args.json) console.log(JSON.stringify({ taskId: packet.taskId, provider, packet: file, detached: true }));
    else console.log(`started in background — check with: aw ask --check ${packet.taskId}`);
    return 0;
  }
  if (args.json) {
    console.log(JSON.stringify({ taskId: packet.taskId, provider, packet: file, exitCode: res.code, report: res.report, reply: res.reply }, null, 2));
    return res.code ?? 1;
  }
  const rep = res.report || {};
  if (rep.status === 'dry_run') {
    console.log(`dry-run OK — ${rep.model} · ${rep.promptCharacters} prompt chars · run again without --dry-run to execute`);
    return 0;
  }
  if (rep.status === 'rejected') {
    console.error(`❌ bridge rejected: ${rep.error}`);
    return res.code ?? 2;
  }
  const after = bridgeView(root, { limit: 50 }).budget.tasks.find((b) => b.taskId === packet.taskId);
  console.error(`bridge: ${rep.status || `exit ${res.code}`} · taskStatus ${rep.taskStatus || 'unverified'} (not QA)${after ? ` · budget ${after.used}/${after.max}, left ${after.remaining}` : ''}`);
  if (res.reply) console.log(res.reply);
  else if (res.stderr) console.error(res.stderr);
  return res.code ?? 1;
};

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(`❌ aw ask: ${err.message}`);
      process.exit(err instanceof AskError ? 2 : 1);
    });
}

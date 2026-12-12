// The dispatch budget, read side: interconnect/model-budget-policy.json limits + context/agent-bridge-ledger.jsonl.
// `office/bin/spawn.mjs` writes the ledger (started / finished / over_budget, one `started` per run of a --task-id) and
// enforces the per-task caps; the office only displays them (/api/state budget, the handoff). The ledger file keeps its
// 1.x name so existing workspaces keep their counts (2.0.0 removed the cross-CLI bridge that used to share it).
import fs from 'node:fs';
import { officePaths, readJson } from './paths.mjs';
import { mergePolicy } from './models.mjs';

const MAX_LEDGER_LINES = 2000;

// ---- policy ------------------------------------------------------------------------------------
// Same merge rule as scripts/model_table.py: shared policy + optional local override (deep).
export const loadPolicy = (root) => {
  const p = officePaths(root);
  return mergePolicy(readJson(p.policy, {}), readJson(p.policyLocal, {}));
};
export const policyLimits = (root) => {
  const l = loadPolicy(root).limits || {};
  return {
    maxExecutionsPerTask: Number(l.maxExecutionsPerTask) || 4,
    maxPremiumExecutionsPerTask: Number(l.maxPremiumExecutionsPerTask ?? 1),
  };
};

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


// What /api/state and the handoff show: the per-task budget (no worker slots any more — spawn.mjs has no lock files).
export const ledgerView = (root) => {
  const ledger = readLedger(root);
  const limits = policyLimits(root);
  const budget = budgetFor(ledger, limits);
  return { budget: { limits, tasks: budget.slice(-20).reverse(), malformedLedger: ledger.some((e) => e.event === 'malformed') } };
};

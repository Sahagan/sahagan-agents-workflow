#!/usr/bin/env node
// Round 14 — called by scripts/agent_bridge.py after a WRITE worker ends (the console chat does the same in-process).
//   node office/bin/git-guard.mjs --workspace <workflow root> --root <project root> --gitdir <abs>… [--role r]
//        [--engine codex|claude] [--session chat_…] [--agent-id id]
// The bridge passes the git dirs that were NOT there before the worker started (its own signature walk). Each one that
// is a git dir inside --root and carries exec-capable config or hooks is quarantined, logged as a red warning and
// turned into a restore card (lib/proposals.mjs type "git"). Prints JSON: { quarantined: [...], skipped: [...] }.
// Round 15 (final2 ❌1, v9 via the bridge): the COMMON dir of every accepted gitdir (its `commondir`, objects/ + refs/,
// no HEAD needed — lib/gitguard.mjs withCommon) is inspected too, wherever it points: git reads config + hooks from
// there, so a common dir outside --root (e.g. /tmp) is exactly the escape and must not be skipped.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from '../lib/paths.mjs';
import { isGitDir, inspectGitDir, quarantineGitDir, withCommon } from '../lib/gitguard.mjs';
import { writeGitProposal } from '../lib/proposals.mjs';

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};
const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

const main = () => {
  const args = parseArgs(process.argv.slice(2), { arrays: ['gitdir'] });
  const root = real(String(args.workspace || ''));
  const project = real(String(args.root || ''));
  const list = [].concat(args.gitdir || []).map(String);
  if (!root || !project || !fs.existsSync(path.join(root, 'office'))) {
    process.stdout.write(`${JSON.stringify({ error: 'usage: --workspace <workflow root> --root <project root> --gitdir <abs>…' })}\n`);
    return 2;
  }
  const by = { role: args.role ? String(args.role).slice(0, 64) : null, engine: args.engine === 'claude' ? 'claude' : 'codex', sessionId: args.session ? String(args.session).slice(0, 64) : null, agentId: args['agent-id'] ? String(args['agent-id']).slice(0, 120) : 'bridge-worker' };
  const out = { quarantined: [], skipped: [] };
  // pass 1: the gitdirs in root; pass 2: each one + its common dir (wherever it points)
  const accepted = [];
  for (const raw of list.slice(0, 50)) {
    const gd = real(raw);
    if (gd && inside(gd, project) && isGitDir(gd)) accepted.push(gd);
  }
  const targets = [];
  for (const gd of accepted) for (const d of withCommon(gd).map(real)) if (d && !targets.includes(d)) targets.push(d);
  for (const raw of list.slice(0, 50)) {
    const gd = real(raw);
    if (!gd || !targets.includes(gd)) out.skipped.push({ gitdir: raw, reason: 'not_a_git_dir_in_root' });
  }
  for (const gd of targets) {
    const finding = inspectGitDir(gd);
    if (!finding.dangerous) {
      out.skipped.push({ gitdir: gd, reason: 'clean' });
      continue;
    }
    const display = inside(gd, path.dirname(project)) ? path.relative(path.dirname(project), gd).split(path.sep).join('/') : gd.split(path.sep).join('/');
    try {
      const q = quarantineGitDir(gd, finding);
      const proposalId = writeGitProposal(root, { gitdir: gd, stamp: q.stamp, finding, by, display });
      out.quarantined.push({ gitdir: display, stamp: q.stamp, moved: q.moved.map((m) => m.rel), keys: [...finding.config, ...finding.worktreeConfig], hooks: finding.hooks, proposalId });
    } catch (err) {
      out.skipped.push({ gitdir: display, reason: `quarantine_failed:${String(err.code || err.message).slice(0, 60)}`, keys: [...finding.config, ...finding.worktreeConfig], hooks: finding.hooks });
    }
  }
  process.stdout.write(`${JSON.stringify(out)}\n`);
  return 0;
};

process.exitCode = main();

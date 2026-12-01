#!/usr/bin/env node
// `aw handoff` — regenerate the living handoff (.office/context/handoff.md, handoff.template.md layout)
// and optionally continue the same role on the other engine from the terminal.
//
//   aw handoff                       regenerate + print the path
//   aw handoff --print               regenerate + print the markdown
//   aw handoff --to codex [--role phayu] [--dry-run]    continue on Codex (workspace-write sandbox)
//   aw handoff --to claude [--role X]                    continue on Claude (Read/Glob/Grep/Edit/Write)
// Works without the office server (and without office/ installed: `aw` runs the bundled copy).
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireWorkspace, parseArgs, CODE_DIR, ensureGitignore, normalizeRole } from '../lib/paths.mjs';
import { writeHandoff, ensureNotes, pickContinueRole } from '../lib/handoff.mjs';
import { readEvents } from '../lib/events.mjs';
import { reduce } from '../lib/reducer.mjs';
import { appendEvent } from '../lib/events.mjs';
import { buildPrompt, chatCommand } from '../lib/engines.mjs';
import { CONTINUE_INSTRUCTION } from '../lib/continue.mjs';

export const startContinuation = (root, { to = 'codex', role, dryRun = false } = {}) => {
  const from = to === 'codex' ? 'claude' : 'codex';
  if (dryRun) {
    // preview only: nothing is written (no handoff.md, no event)
    const r = normalizeRole(role || pickContinueRole(reduce(readEvents(root, { limit: 3000 }), { now: Date.now() }).agents));
    return { argv: chatCommand({ engine: to, role: r, mode: 'work', root, cwd: root }), role: r };
  }
  const { role: picked } = writeHandoff(root, { role, engine: to });
  const r = normalizeRole(role || picked);
  const argv = chatCommand({ engine: to, role: r, mode: 'work', root, cwd: root });
  const agentId = `handoff-${r}-${to}-${Date.now().toString(36)}`;
  appendEvent({ engine: to, role: r, agentId, kind: 'handoff', summary: `handoff ${from} → ${to} (${r})`, detail: { from, to } }, root);
  const prompt = buildPrompt(root, r, CONTINUE_INSTRUCTION(from, to));
  const child = spawn(process.execPath, [path.join(CODE_DIR, 'bin', 'spawn.mjs'), '--tee', '--stdin', '--workspace', root, '--role', r, '--engine', to, '--agent-id', agentId, '--task', `handoff ${from}→${to}`, '--', ...argv], {
    cwd: root,
    env: { ...process.env, OFFICE_WORKSPACE: root },
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  child.stdin.on('error', () => {});
  child.stdin.end(prompt);
  return { argv, role: r, agentId, child };
};

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseArgs(process.argv.slice(2), { booleans: ['print', 'quiet', 'dry-run'] });
  try {
    const root = requireWorkspace(args.workspace);
    if (!args['dry-run']) {
      ensureGitignore(root);
      ensureNotes(root);
    }
    if (args.to) {
      if (!['codex', 'claude'].includes(args.to)) throw new Error('--to must be codex or claude');
      const res = startContinuation(root, { to: args.to, role: args.role, dryRun: args['dry-run'] });
      if (args['dry-run']) {
        console.log(`[dry-run] ${res.argv.join(' ')}   (prompt = persona + handoff + notes, via stdin)`);
        process.exit(0);
      }
      console.error(`🐱 handoff → ${args.to} (${res.role}) agent=${res.agentId}`);
      res.child.on('close', (code) => process.exit(code ?? 1));
    } else {
      const res = writeHandoff(root, { role: args.role });
      if (args.print) console.log(res.markdown);
      else if (!args.quiet) console.log(`✅ handoff updated (${res.updatedAt}) → ${path.join(root, '.office', 'context', 'handoff.md')}`);
    }
  } catch (err) {
    if (!args.quiet) console.error(`❌ handoff: ${err.message}`);
    process.exit(args.quiet ? 0 : 1);
  }
}

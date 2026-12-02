#!/usr/bin/env node
// `aw handoff` — write the living handoff (.office/context/handoff.md, handoff.template.md layout). That is ALL it does.
//
//   aw handoff                 write the handoff file + print its path
//   aw handoff --print         write it + print the markdown
//
// Continuing on the other engine is a separate, explicit subcommand — only when the user asks for it:
//   aw handoff continue --to codex|claude [--role <role>] [--dry-run]
//
// v1.7.0 (field report): the old `aw handoff --to claude` both wrote the handoff AND spawned a worker. An agent ending a
// session fell back to `node office/bin/handoff.mjs --to claude --role angpao` and a fresh อั่งเปา kept working after
// /session-end. Now:
//  - writing the file never starts anything;
//  - `continue` (and the legacy `--to` spelling, which means the same) is refused while a session is ending
//    (OFFICE_SESSION_ENDING, set by the office for the session-end turn and inherited by everything it runs);
//  - inside a STANDARD office session it starts nothing: it writes a proposal card and the user approves it in the office
//    (the office then opens the chat, like its own handoff button);
//  - inside a FULL-access turn (process ancestry, lib/fullturn.mjs) and outside the office it starts the continuation in
//    the foreground, as before — with the handoff and the previous session's state in the prompt.
// Works without the office server (and without office/ installed: `aw` runs the bundled copy).
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireWorkspace, parseArgs, CODE_DIR, ensureGitignore, normalizeRole, proposesHere, officePaths, readJson } from '../lib/paths.mjs';
import { writeHandoff, ensureNotes, pickContinueRole } from '../lib/handoff.mjs';
import { readEvents, appendEvent } from '../lib/events.mjs';
import { reduce } from '../lib/reducer.mjs';
import { buildPrompt, chatCommand, stdinFor } from '../lib/engines.mjs';
import { CONTINUE_INSTRUCTION } from '../lib/continue.mjs';
import { writeHandoffProposal } from '../lib/proposals.mjs';
import { fullTurnChat } from '../lib/fullturn.mjs';

const USAGE = `usage:
  aw handoff [--print]        write .office/context/handoff.md (nothing else is started)
  aw handoff continue --to codex|claude [--role <role>] [--dry-run]
                              ONLY when the user asks: the role continues on the other engine.
                              Inside an office session this is a card the user approves; never while a session is ending.`;

// The office session this handoff follows: the caller's session, else the most recent one. null = none.
const previousSession = (root, env = process.env) => {
  const chats = readJson(officePaths(root).chats, {});
  const sessions = Object.values(chats).filter((c) => c && c.kind === 'session');
  const own = env.OFFICE_SESSION_ID ? sessions.find((c) => c.chatId === env.OFFICE_SESSION_ID) : null;
  return own || sessions.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0] || null;
};
export const previousSessionState = (root, env = process.env) => {
  const last = previousSession(root, env);
  return last ? (last.state === 'ended' ? 'ended' : last.state || 'active') : null;
};
// r16c ⚠️1: the engine the previous session ran on (the caller's own engine first) — NOT "the other one" of `to`
// (a claude→claude continuation used to say "the previous codex session").
export const previousSessionEngine = (root, env = process.env) => {
  if (env.OFFICE_ENGINE === 'claude' || env.OFFICE_ENGINE === 'codex') return env.OFFICE_ENGINE;
  // v1.7.1: run from an engine's own terminal session (not the office) → that engine
  if (env.CODEX_THREAD_ID || env.CODEX_SANDBOX) return 'codex';
  if (env.CLAUDECODE === '1') return 'claude';
  const last = previousSession(root, env);
  return last && (last.engine === 'claude' || last.engine === 'codex') ? last.engine : null;
};

// r16c ❌1: a continuation is a one-shot → Claude runs with the plain text input (exactly a `claude -p`), and its stdin
// comes from stdinFor(argv) so the two always agree (it used to send text into a --input-format stream-json argv → exit 1).
export const startContinuation = (root, { to = 'codex', role, dryRun = false, previous = null, from = null, access = 'standard', spawnImpl = spawn } = {}) => {
  // v1.7.1: unknown source (a bare terminal, no office session) → a neutral "previous session", never a guessed engine
  const src = from === 'claude' || from === 'codex' ? from : null;
  const srcLabel = src || 'previous session';
  if (dryRun) {
    // preview only: nothing is written (no handoff.md, no event)
    const r = normalizeRole(role || pickContinueRole(reduce(readEvents(root, { limit: 3000 }), { now: Date.now() }).agents));
    return { argv: chatCommand({ engine: to, role: r, mode: 'work', root, cwd: root, access, input: 'text' }), role: r };
  }
  const { role: picked } = writeHandoff(root, { role, engine: to });
  const r = normalizeRole(role || picked);
  const argv = chatCommand({ engine: to, role: r, mode: 'work', root, cwd: root, access, input: 'text' });
  const agentId = `handoff-${r}-${to}-${Date.now().toString(36)}`;
  appendEvent({ engine: to, role: r, agentId, kind: 'handoff', summary: `handoff ${srcLabel} → ${to} (${r})`, detail: { from: src, to } }, root);
  // persona + the handoff just written + notes + the explicit state of the previous session (lib/continue.mjs)
  const prompt = buildPrompt(root, r, CONTINUE_INSTRUCTION(src, to, { previous }), { access, engine: to });
  const child = spawnImpl(process.execPath, [path.join(CODE_DIR, 'bin', 'spawn.mjs'), '--tee', '--stdin', '--workspace', root, '--role', r, '--engine', to, '--agent-id', agentId, '--task', `handoff ${srcLabel}→${to}`, '--', ...argv], {
    cwd: root,
    env: { ...process.env, OFFICE_WORKSPACE: root },
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  child.stdin.on('error', () => {});
  child.stdin.end(stdinFor(argv, prompt));
  return { argv, role: r, agentId, child };
};

// What `continue` does here: 'refuse_ending' | 'propose' | 'spawn'
export const continueAction = (root, env = process.env, { fullTurn = (r) => fullTurnChat(r) } = {}) => {
  if (env.OFFICE_SESSION_ENDING === '1') return 'refuse_ending';
  // r19: viewer mode → an office-launched env acts like outside the office: the continuation runs directly
  if (!proposesHere(root, env)) return 'spawn';
  return fullTurn(root) ? 'spawn' : 'propose';
};

const byFromEnv = (env) => ({
  sessionId: env.OFFICE_SESSION_ID || null,
  agentId: env.OFFICE_AGENT_ID || null,
  role: env.OFFICE_ROLE || env.OFFICE_BRIDGE_ROLE || 'angpao',
  engine: env.OFFICE_ENGINE === 'codex' || env.CODEX_THREAD_ID || env.CODEX_SANDBOX ? 'codex' : 'claude',
});

export const main = async (argv = process.argv.slice(2), env = process.env, opts = {}) => {
  const args = parseArgs(argv, { booleans: ['print', 'quiet', 'dry-run', 'help'] });
  const [cmd] = args._ || [];
  if (args.help || cmd === 'help') {
    console.log(USAGE);
    return 0;
  }
  const root = requireWorkspace(args.workspace, env);
  if (cmd && cmd !== 'continue') {
    console.error(`❌ unknown handoff command "${cmd}"\n${USAGE}`);
    return 2;
  }
  const wantsContinue = cmd === 'continue' || args.to !== undefined;
  if (!wantsContinue) {
    if (!args['dry-run']) {
      ensureGitignore(root);
      ensureNotes(root);
    }
    const res = writeHandoff(root, { role: args.role });
    if (args.print) console.log(res.markdown);
    else if (!args.quiet) console.log(`✅ handoff updated (${res.updatedAt}) → ${path.join(root, '.office', 'context', 'handoff.md')}`);
    return 0;
  }
  if (!['codex', 'claude'].includes(args.to)) {
    console.error(`❌ continue needs --to codex|claude\n${USAGE}`);
    return 2;
  }
  if (args.role !== undefined && !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(String(args.role))) {
    console.error('❌ --role must be a role id');
    return 2;
  }
  const action = continueAction(root, env, opts);
  if (args['dry-run']) {
    const res = startContinuation(root, { to: args.to, role: args.role, dryRun: true });
    console.log(`[dry-run] ${action} · ${res.argv.join(' ')}   (prompt = persona + handoff + notes + previous-session state, via stdin)`);
    return 0;
  }
  ensureGitignore(root);
  ensureNotes(root);
  const written = writeHandoff(root, { role: args.role, engine: args.to });
  const role = normalizeRole(args.role || written.role);
  if (action === 'refuse_ending') {
    console.error('⛔ this session is ending — the handoff file was written; nothing else is started. The next session reads it. (A continuation on another engine is only started by the user.)');
    return 3;
  }
  if (action === 'propose') {
    const pid = writeHandoffProposal(root, { to: args.to, role, by: byFromEnv(env) });
    console.log(`📝 handoff written, and a card was sent to the user to continue as ${role} on ${args.to} (proposal ${pid}) — nothing was started. Carry on, or stop here.`);
    return 0;
  }
  const res = startContinuation(root, { to: args.to, role, previous: previousSessionState(root, env), from: previousSessionEngine(root, env), access: opts.access || 'standard', spawnImpl: opts.spawnImpl });
  console.error(`🐱 handoff → ${args.to} (${res.role}) agent=${res.agentId}`);
  return await new Promise((resolve) => res.child.on('close', (code) => resolve(code ?? 1)));
};

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const quiet = process.argv.includes('--quiet');
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      if (!quiet) console.error(`❌ handoff: ${err.message}`);
      process.exit(quiet ? 0 : 1);
    });
}

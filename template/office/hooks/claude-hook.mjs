#!/usr/bin/env node
// Claude Code hook → redacted office event. Wired by `aw office --install` (merges
// office/claude-settings.office.json into .claude/settings.json). The command is guarded with a
// `node -e` file-existence check (cross-platform: sh/bash/cmd/PowerShell), so a session whose project dir has no office/ (e.g. a bridge worker in a project repo)
// runs nothing instead of failing.
//
// Payload fields verified against Claude Code 2.1.333 (hook input schemas in the installed binary + real runs):
//   common: session_id, transcript_path, cwd, prompt_id?, permission_mode?, agent_id?, agent_type?
//   SessionStart{source} · UserPromptSubmit{prompt} · PreToolUse{tool_name, tool_input, tool_use_id}
//   PostToolUse{…, tool_response, duration_ms?} · PostToolUseFailure{…, error} · Notification{message, notification_type}
//   Stop{last_assistant_message?} · StopFailure{error, last_assistant_message?} · SubagentStart{agent_id, agent_type}
//   SubagentStop{agent_id, agent_type, last_assistant_message?} · PreCompact{trigger} · SessionEnd
// Round 8 (real `claude -p` run, 2026-12-01): SubagentStart carries NO prompt/description. The parent's
// PreToolUse(Agent) does: tool_input { description, prompt, subagent_type }. So that PreToolUse parks a
// redacted brief in .office/cache/agent-briefs/ and SubagentStart claims the oldest one of the same
// session + subagent_type (rename = atomic claim, so parallel Agent calls never share a brief).
//
// Who is who:
//   subagent (payload agent_id)       → role = roster match of agent_type; parent = OFFICE_AGENT_ID or the parent session
//                                       final2 ⚠️: a generic agent_type (general-purpose, Explore …) has no roster match →
//                                       the role comes from the parked brief's description (then the prompt head), is
//                                       remembered per agent_id in .office/cache/subagent-roles/ for its later events
//   Stop + SessionEnd                 → one `stop` per turn: `claude -p` fires both, SessionEnd only adds one when no
//                                       Stop came since the last prompt (marker in .office/cache/stopped/)
//   bridge worker (OFFICE_BRIDGE_ROLE) → role = roster match of the packet role; agentId = bridge-<runId> (set by the bridge)
//   console / spawn child             → OFFICE_ROLE / OFFICE_AGENT_ID from bin/spawn.mjs
//   office session (all of the above) → OFFICE_SESSION_ID, inherited through every delegation path
//
// r19 (viewer):
//   source        office | vscode | cli on every event (lib/source.mjs: CLAUDE_CODE_ENTRYPOINT "claude-vscode" → vscode,
//                 "sdk-cli"/"cli" → cli, OFFICE_SOURCE/OFFICE_SESSION_ID → office; the parent process name as a fallback)
//   thread index  SessionStart / UserPromptSubmit / SubagentStart register the session (or native subagent) in
//                 .office/cache/threads/ with its transcript_path (a hint the server re-validates) + the first prompt as
//                 its title — never in events.jsonl
//   flood fix     a subagent with an EMPTY agent_type is not an Agent-tool subagent (Claude Code's internal helpers fire a
//                 bare SubagentStop, 8× in the owner's evidence) → no event at all. An unknown non-empty type → the
//                 generic helper ("unassigned"), never a new อั่งเปา. v1.8.1: the reducer folds an "unassigned" helper
//                 into the agent that owns its session id (WebFetch runs in such a helper) — no cat of its own.
//   SessionEnd    of a VS Code / interactive terminal session → a `status` (code session_end, ended) so the cat leaves at
//                 once. `claude -p` fires SessionEnd (reason "other") after every run: there it ends a turn, not the
//                 session (it may be resumed), so the cat walks out by the idle rule instead.
// task log v2 (lib/tasklog.mjs): an Agent call whose description (or prompt first line / `Task:` line) starts with
//   `[TASK-ID]` → PreToolUse appends `assign` {actor: role of subagent_type, engine claude, runId = tool_use_id} to
//   projects/task-log.jsonl (+ `handover` when another role/engine held the unfinished task) and parks the run in
//   .office/cache/task-runs/tool-<id>.json; SubagentStart moves it to agent-<agent_id>.json (via the claimed brief's
//   tool_use_id; PostToolUse's exact child id corrects it); SubagentStop appends `agent_result` {durationMs}. Only for a
//   taskId Angpao already created; never changes the status; quiet best-effort like everything else here.
// Fail-safe: never blocks Claude — prints nothing, always exits 0, hard-stops after 180ms.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';

const HARD_STOP = setTimeout(() => process.exit(0), 180);
HARD_STOP.unref?.();

const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'NotebookRead']);
const AGENT_TOOLS = new Set(['Agent', 'Task']);
const run = async () => {
  const { appendEvent, parkBrief, claimBrief } = await import('../lib/events.mjs');
  const { workspaceRoot, normalizeRole, officePaths, CODE_DIR } = await import('../lib/paths.mjs');
  const { matchRoleId } = await import('../lib/team.mjs');
  const { recordLimit } = await import('../lib/limits.mjs');
  const { summarize } = await import('../lib/redact.mjs');
  const { claudeSource } = await import('../lib/source.mjs');
  const { registerThread } = await import('../lib/threads.mjs');
  const { promptTitle, isInternalPrompt, briefTopic } = await import('../lib/title.mjs');
  const { tryTaskEvent, taskIdOfAgentCall, stripTaskPrefix } = await import('../lib/tasklog.mjs');

  let raw = '';
  for await (const chunk of process.stdin) {
    raw += chunk;
    if (raw.length > 2_000_000) break;
  }
  let p;
  try {
    p = JSON.parse(raw);
  } catch {
    return;
  }
  if (!p || typeof p !== 'object') return;

  const root = workspaceRoot();
  const env = process.env;
  const name = p.hook_event_name || process.argv[2];
  const inSubagent = Boolean(p.agent_id);
  const bridgeRole = env.OFFICE_BRIDGE_ROLE ? matchRoleId(root, env.OFFICE_BRIDGE_ROLE) : null;
  const agentId = p.agent_id || env.OFFICE_AGENT_ID || p.session_id || 'claude-main';
  const cacheDir = officePaths(root).cache;
  const safeName = (x) => (typeof x === 'string' && /^[A-Za-z0-9._:-]{1,120}$/.test(x) ? x.replace(/:/g, '_') : null);
  const roleFile = safeName(p.agent_id) ? path.join(cacheDir, 'subagent-roles', `${safeName(p.agent_id)}.json`) : null;
  const rememberedRole = () => {
    try {
      const r = roleFile ? JSON.parse(fs.readFileSync(roleFile, 'utf8')).role : null;
      return typeof r === 'string' && normalizeRole(r, '') ? r : null;
    } catch {
      return null;
    }
  };
  const typedRole = inSubagent ? matchRoleId(root, p.agent_type) : null;
  const remembered = inSubagent ? rememberedRole() : null;
  // r19: empty agent_type = not an Agent-tool subagent (internal helper) → invisible, unless a brief named it earlier
  if (inSubagent && !String(p.agent_type || '').trim() && !remembered) return;
  let role = inSubagent ? typedRole || remembered || 'unassigned' : bridgeRole || normalizeRole(env.OFFICE_ROLE);
  const spawned = Boolean(env.OFFICE_AGENT_ID) || inSubagent;
  const officeSessionId = env.OFFICE_SESSION_ID || null;
  // r19: source — cached per session in the thread index (computed once: one `ps` walk at SessionStart / first prompt)
  const { getThread } = await import('../lib/threads.mjs');
  const { findClaudeExe } = await import('../lib/source.mjs');
  const known = getThread(root, 'claude', p.session_id);
  const source = known && known.source && !(env.OFFICE_SOURCE === 'office' || env.OFFICE_SESSION_ID)
    ? known.source
    : claudeSource(env, {
      claudeExe: () => (process.platform === 'win32' ? null : findClaudeExe(process.ppid, { ps: (pid) => execFileSync('ps', ['-o', 'ppid=,comm=', '-p', String(pid)], { encoding: 'utf8', timeout: 80 }) })),
    });
  const base = { engine: 'claude', role, agentId, sessionId: p.session_id, officeSessionId, source };
  const indexThread = (patch) => {
    try {
      registerThread(root, patch);
    } catch {
      /* the reader is a nicety */
    }
  };
  const topLevel = !inSubagent;
  const briefs = path.join(officePaths(root).cache, 'agent-briefs');

  const relFile = (f) => {
    if (!f || typeof f !== 'string') return undefined;
    const rel = path.relative(root, f);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
    // r20 (r19 QA): never an absolute path in the feed — under home → "~/…", anywhere else → "…/<name>"
    const home = os.homedir();
    if (home && path.isAbsolute(f)) {
      const h = path.relative(home, f);
      if (h && !h.startsWith('..') && !path.isAbsolute(h)) return `~/${h.split(path.sep).join('/')}`;
    }
    return path.isAbsolute(f) ? `…/${path.basename(f)}` : f;
  };
  const toolDetail = () => {
    const input = p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {};
    const file = FILE_TOOLS.has(p.tool_name) ? relFile(input.file_path || input.notebook_path) : undefined;
    // v1.8.1: a subagent's tool events carry its agent_type, so the reducer folds only internal helpers (empty / web-fetch)
    return { tool: p.tool_name, file, agentType: inSubagent ? String(p.agent_type || '').slice(0, 80) : undefined };
  };
  // Only safe, short descriptors — never raw commands / contents.
  const toolSummary = () => {
    const d = toolDetail();
    const input = p.tool_input || {};
    if (AGENT_TOOLS.has(p.tool_name)) return `spawn ${input.subagent_type || 'subagent'}: ${input.description || ''}`;
    if (p.tool_name === 'Bash') return `Bash: ${input.description || 'command'}`;
    return d.file ? `${d.tool} ${d.file}` : d.tool;
  };
  // one `stop` per turn (see the header): marker per (session, agent)
  const stopMark = safeName(p.session_id) ? path.join(cacheDir, 'stopped', `${safeName(p.session_id)}${safeName(agentId) && agentId !== p.session_id ? `-${safeName(agentId)}` : ''}`) : null;
  const markStopped = () => {
    try {
      if (stopMark) {
        fs.mkdirSync(path.dirname(stopMark), { recursive: true });
        fs.writeFileSync(stopMark, '');
      }
    } catch {
      /* worst case: one extra stop line */
    }
  };
  const stoppedAlready = () => Boolean(stopMark) && fs.existsSync(stopMark);
  const clearStopped = () => {
    try {
      if (stopMark) fs.rmSync(stopMark, { force: true });
    } catch {
      /* ignore */
    }
  };
  // v1.7.1: OFFICE_HOOK_HANDOFF=0 turns the detached handoff refresh off. The test helpers set it: the detached child kept
  // writing .office/context/ after the hook exited, racing the temp-workspace cleanup (flaky ENOTEMPTY). Turning it off
  // only skips refreshing handoff.md, which `aw handoff` also writes.
  const regenHandoff = () => {
    if (env.OFFICE_HOOK_HANDOFF === '0') return;
    try {
      const child = spawn(process.execPath, [path.join(CODE_DIR, 'bin', 'handoff.mjs'), '--quiet'], {
        cwd: root, env: { ...env, OFFICE_WORKSPACE: root }, detached: true, stdio: 'ignore',
      });
      child.unref();
    } catch {
      /* best effort */
    }
  };

  // ---- task log v2: Agent calls that name a task ([TASK-ID] prefix) --------------------------------------------
  const runKey = (s) => String(s || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  const runsDir = path.join(cacheDir, 'task-runs');
  const runFile = (kind, id) => (runKey(id) ? path.join(runsDir, `${kind}-${runKey(id)}.json`) : null);
  const readRun = (file) => {
    try {
      return file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    } catch {
      return null;
    }
  };
  const moveRun = (from, to) => {
    try {
      if (from && to && fs.existsSync(from)) fs.renameSync(from, to);
    } catch {
      /* a lost mapping only loses the agent_result row */
    }
  };
  const taskAssign = (input) => {
    const taskId = taskIdOfAgentCall(input);
    if (!taskId) return;
    const desc = stripTaskPrefix(String(input.description || '')) || String(input.description || '');
    const agentRole = matchRoleId(root, input.subagent_type) || matchRoleId(root, desc) || runKey(input.subagent_type).toLowerCase() || 'unassigned';
    const runId = runKey(p.tool_use_id) || undefined;
    const model = typeof input.model === 'string' && /^[A-Za-z0-9._:\[\]-]{1,80}$/.test(input.model) ? input.model : undefined;
    const summary = briefTopic(desc) || undefined;
    const res = tryTaskEvent(root, { taskId, event: 'assign', actor: { role: agentRole, engine: 'claude', ...(model ? { model } : {}), ...(runId ? { runId } : {}) }, ...(summary ? { summary } : {}) }, { quiet: true, env });
    const file = runFile('tool', p.tool_use_id);
    if (res.ok && file) {
      try {
        fs.mkdirSync(runsDir, { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ taskId, role: agentRole, runId: runId || null, startedAt: Date.now() }));
      } catch {
        /* no agent_result for this run */
      }
    }
  };

  switch (name) {
    case 'SessionStart':
      if (topLevel) indexThread({ engine: 'claude', threadId: p.session_id, agentId, transcriptPath: p.transcript_path, cwd: p.cwd, source, officeSessionId, role });
      appendEvent({ ...base, kind: 'session_start', summary: `session ${p.source || 'startup'}${p.model ? ` · ${p.model}` : ''}` }, root);
      break;
    case 'UserPromptSubmit':
      clearStopped();
      if (topLevel) indexThread({ engine: 'claude', threadId: p.session_id, agentId, transcriptPath: p.transcript_path, cwd: p.cwd, source, officeSessionId, role, title: p.prompt, latestTitle: p.prompt });
      // r22c: the title is computed here from the FULL prompt — the event summary is cut at 140 chars, which once cut the
      // closing </task-notification> off and leaked its ids / output-file path into the title ('' = keeps the previous one)
      appendEvent({ ...base, kind: 'prompt', summary: p.prompt, detail: { spawned: spawned || undefined, source: p.source, title: promptTitle(p.prompt) || '', internal: isInternalPrompt(p.prompt) || undefined } }, root);
      break;
    case 'PreToolUse':
      if (AGENT_TOOLS.has(p.tool_name) && p.tool_input && typeof p.tool_input === 'object') {
        try {
          parkBrief(briefs, { sessionId: p.session_id, toolUseId: p.tool_use_id, subagentType: p.tool_input.subagent_type, description: p.tool_input.description, prompt: p.tool_input.prompt });
        } catch {
          /* the brief is a nicety */
        }
        taskAssign(p.tool_input);
      }
      appendEvent({ ...base, kind: 'tool_start', summary: toolSummary(), detail: toolDetail() }, root);
      break;
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      // v1.8.2: the exact topic join — the Agent call's result names the child it started (tool_response.agentId, for a
      // foreground run when it finishes and for a background launch at once) → that child's topic is THIS call's description
      let join = {};
      if (name === 'PostToolUse' && AGENT_TOOLS.has(p.tool_name)) {
        let res = p.tool_response;
        if (typeof res === 'string') {
          try {
            res = JSON.parse(res);
          } catch {
            res = null;
          }
        }
        const child = res && typeof res === 'object' ? res.agentId ?? res.agent_id : null;
        const input = p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {};
        const topic = briefTopic(input.description) || briefTopic(String(input.prompt || '').slice(0, 400));
        if (typeof child === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(child) && topic) join = { childAgentId: child, topic, topicSource: 'join' };
        // task log v2: the exact child id → its task run (SubagentStart did not claim it, e.g. it fired first elsewhere)
        if (typeof child === 'string') moveRun(runFile('tool', p.tool_use_id), runFile('agent', child));
      }
      appendEvent(
        { ...base, kind: 'tool_end', summary: toolSummary(), detail: { ...toolDetail(), ok: name === 'PostToolUse', durationMs: p.duration_ms, ...join } },
        root,
      );
      break;
    }
    case 'Notification':
      appendEvent({ ...base, kind: 'status', summary: p.message || 'ต้องการ input', detail: { state: 'waiting', type: p.notification_type, code: p.message ? undefined : 'needs_input' } }, root);
      break;
    case 'Stop':
    case 'SessionEnd':
      // r19: a VS Code / interactive terminal session ended → its cat leaves now (see the header for `claude -p`)
      // CLAUDE_CODE_ENTRYPOINT is inherited (a `claude -p` under a VS Code session says claude-vscode), so the payload's
      // `reason` decides: `claude -p` ends every run with "other" (verified 2.1.333) → the idle rule; an interactive exit
      // (prompt_input_exit / logout / clear) or the real extension (process-detected source vscode) → leave now
      if (name === 'SessionEnd' && topLevel && !spawned && (source === 'vscode' || ['prompt_input_exit', 'logout', 'clear'].includes(p.reason))) {
        appendEvent({ ...base, kind: 'status', summary: '', detail: { code: 'session_end', ended: true, reason: typeof p.reason === 'string' ? p.reason.slice(0, 40) : undefined } }, root);
        indexThread({ engine: 'claude', threadId: p.session_id, ended: true });
      }
      if (name === 'SessionEnd' && stoppedAlready()) {
        clearStopped();
        if (!spawned) regenHandoff();
        break;
      }
      if (name === 'Stop') markStopped();
      else clearStopped();
      appendEvent({ ...base, kind: 'stop', summary: p.last_assistant_message || (name === 'SessionEnd' ? 'session end' : 'หยุดรอคำสั่ง'), detail: { report: p.last_assistant_message ? summarize(p.last_assistant_message, 400) : undefined, code: p.last_assistant_message ? undefined : name === 'SessionEnd' ? 'session_end' : 'waiting' } }, root);
      if (!spawned) regenHandoff();
      break;
    case 'StopFailure':
      appendEvent({ ...base, kind: 'error', summary: `หยุดเพราะ error: ${p.error || 'unknown'}`, detail: { error: p.error, code: 'stop_error' } }, root);
      if (/rate_limit/i.test(String(p.error))) {
        recordLimit({ engine: 'claude', level: 'hit', usedPercent: null, resetAt: null, source: 'transcript' }, base, root);
      }
      if (!spawned) regenHandoff();
      break;
    case 'SubagentStart': {
      let brief = null;
      try {
        brief = claimBrief(briefs, { sessionId: p.session_id, agentType: p.agent_type });
      } catch {
        brief = null;
      }
      const task = brief ? [brief.description, brief.prompt].filter(Boolean).join(' — ') : '';
      if (brief && brief.toolUseId && p.agent_id) moveRun(runFile('tool', brief.toolUseId), runFile('agent', p.agent_id));
      // v1.8.2: a GUESS — the oldest brief of this type may belong to a sibling started out of order; the parent's
      // PostToolUse(Agent) result (exact agent id) corrects it
      const topic = brief ? briefTopic(brief.description) || briefTopic(brief.prompt) : null;
      // r19: the native subagent's own transcript (<project>/<session>/subagents/agent-<id>.jsonl) for the reader
      if (p.agent_id && p.session_id) {
        const tp = typeof p.agent_transcript_path === 'string' ? p.agent_transcript_path : typeof p.transcript_path === 'string' ? path.join(path.dirname(p.transcript_path), String(p.session_id), 'subagents', `agent-${p.agent_id}.jsonl`) : undefined;
        indexThread({ engine: 'claude', threadId: p.agent_id, parentThreadId: p.session_id, agentId: p.agent_id, parentAgentId: env.OFFICE_AGENT_ID || p.session_id, transcriptPath: tp, source, officeSessionId, role, title: brief ? brief.description : p.agent_type });
      }
      // generic subagent type → the teammate named in the brief (description first: it is what the caller titled it)
      if (inSubagent && !typedRole && brief) {
        const byText = matchRoleId(root, brief.description) || matchRoleId(root, String(brief.prompt || '').slice(0, 200));
        if (byText) {
          role = byText;
          base.role = byText;
          try {
            fs.mkdirSync(path.dirname(roleFile), { recursive: true });
            fs.writeFileSync(roleFile, JSON.stringify({ role: byText, agentType: p.agent_type || null }));
          } catch {
            /* later events of this subagent fall back to angpao */
          }
        }
      }
      // r20b (QA r20): remember EVERY visible subagent, so its SubagentStop is not dropped by the flood fix when
      // Claude Code sends it with an empty agent_type (the cat would stay "thinking" and pin the office size)
      if (inSubagent && roleFile && role !== 'angpao') {
        try {
          if (!fs.existsSync(roleFile)) {
            fs.mkdirSync(path.dirname(roleFile), { recursive: true });
            fs.writeFileSync(roleFile, JSON.stringify({ role, agentType: p.agent_type || null }));
          }
        } catch {
          /* the reducer still settles it when its session ends */
        }
      }
      appendEvent(
        {
          ...base,
          kind: 'subagent_spawn',
          summary: task || `${p.agent_type || 'subagent'} เริ่มงาน`,
          detail: { parentAgentId: env.OFFICE_AGENT_ID || p.session_id, agentType: p.agent_type, via: 'subagent', brief: task || undefined, topic: topic || undefined, topicSource: topic ? 'guess' : undefined, code: task ? undefined : 'subagent_start' },
        },
        root,
      );
      break;
    }
    case 'SubagentStop': {
      try {
        if (roleFile) fs.rmSync(roleFile, { force: true });
      } catch {
        /* stale role files are tiny */
      }
      const runPath = runFile('agent', p.agent_id);
      const taskRun = readRun(runPath);
      if (taskRun && typeof taskRun.taskId === 'string') {
        try {
          fs.rmSync(runPath, { force: true });
        } catch {
          /* ignore */
        }
        const durationMs = Number.isFinite(taskRun.startedAt) ? Math.max(0, Date.now() - taskRun.startedAt) : undefined;
        tryTaskEvent(root, { taskId: taskRun.taskId, event: 'agent_result', actor: { role: taskRun.role || role, engine: 'claude', ...(taskRun.runId ? { runId: taskRun.runId } : {}) }, summary: 'subagent stopped', result: { exitCode: null, ...(durationMs !== undefined ? { durationMs } : {}), status: 'stopped' } }, { quiet: true, env });
      }
      appendEvent({ ...base, kind: 'subagent_done', summary: p.last_assistant_message || `${p.agent_type || 'subagent'} เสร็จ`, detail: { agentType: p.agent_type, via: 'subagent', report: p.last_assistant_message ? summarize(p.last_assistant_message, 400) : undefined, code: p.last_assistant_message ? undefined : 'subagent_done' } }, root);
      break;
    }
    case 'PreCompact':
      appendEvent({ ...base, kind: 'status', summary: `compact context (${p.trigger || 'auto'})`, detail: { code: 'compact', trigger: p.trigger || 'auto' } }, root);
      if (!spawned) regenHandoff();
      break;
    default:
      break;
  }
};

run()
  .catch(() => {})
  .finally(() => process.exit(0));

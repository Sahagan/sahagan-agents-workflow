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
// Fail-safe: never blocks Claude — prints nothing, always exits 0, hard-stops after 180ms.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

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
  let role = inSubagent ? typedRole || rememberedRole() || 'angpao' : bridgeRole || normalizeRole(env.OFFICE_ROLE);
  const spawned = Boolean(env.OFFICE_AGENT_ID) || inSubagent;
  const officeSessionId = env.OFFICE_SESSION_ID || null;
  const base = { engine: 'claude', role, agentId, sessionId: p.session_id, officeSessionId };
  const briefs = path.join(officePaths(root).cache, 'agent-briefs');

  const relFile = (f) => {
    if (!f || typeof f !== 'string') return undefined;
    const rel = path.relative(root, f);
    return rel && !rel.startsWith('..') ? rel : f;
  };
  const toolDetail = () => {
    const input = p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {};
    const file = FILE_TOOLS.has(p.tool_name) ? relFile(input.file_path || input.notebook_path) : undefined;
    return { tool: p.tool_name, file };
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
  const regenHandoff = () => {
    try {
      const child = spawn(process.execPath, [path.join(CODE_DIR, 'bin', 'handoff.mjs'), '--quiet'], {
        cwd: root, env: { ...env, OFFICE_WORKSPACE: root }, detached: true, stdio: 'ignore',
      });
      child.unref();
    } catch {
      /* best effort */
    }
  };

  switch (name) {
    case 'SessionStart':
      appendEvent({ ...base, kind: 'session_start', summary: `session ${p.source || 'startup'}${p.model ? ` · ${p.model}` : ''}` }, root);
      break;
    case 'UserPromptSubmit':
      clearStopped();
      appendEvent({ ...base, kind: 'prompt', summary: p.prompt, detail: { spawned: spawned || undefined, source: p.source } }, root);
      break;
    case 'PreToolUse':
      if (AGENT_TOOLS.has(p.tool_name) && p.tool_input && typeof p.tool_input === 'object') {
        try {
          parkBrief(briefs, { sessionId: p.session_id, toolUseId: p.tool_use_id, subagentType: p.tool_input.subagent_type, description: p.tool_input.description, prompt: p.tool_input.prompt });
        } catch {
          /* the brief is a nicety */
        }
      }
      appendEvent({ ...base, kind: 'tool_start', summary: toolSummary(), detail: toolDetail() }, root);
      break;
    case 'PostToolUse':
    case 'PostToolUseFailure':
      appendEvent(
        { ...base, kind: 'tool_end', summary: toolSummary(), detail: { ...toolDetail(), ok: name === 'PostToolUse', durationMs: p.duration_ms } },
        root,
      );
      break;
    case 'Notification':
      appendEvent({ ...base, kind: 'status', summary: p.message || 'ต้องการ input', detail: { state: 'waiting', type: p.notification_type, code: p.message ? undefined : 'needs_input' } }, root);
      break;
    case 'Stop':
    case 'SessionEnd':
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
      appendEvent(
        {
          ...base,
          kind: 'subagent_spawn',
          summary: task || `${p.agent_type || 'subagent'} เริ่มงาน`,
          detail: { parentAgentId: env.OFFICE_AGENT_ID || p.session_id, agentType: p.agent_type, via: 'subagent', brief: task || undefined, code: task ? undefined : 'subagent_start' },
        },
        root,
      );
      break;
    }
    case 'SubagentStop':
      try {
        if (roleFile) fs.rmSync(roleFile, { force: true });
      } catch {
        /* stale role files are tiny */
      }
      appendEvent({ ...base, kind: 'subagent_done', summary: p.last_assistant_message || `${p.agent_type || 'subagent'} เสร็จ`, detail: { agentType: p.agent_type, via: 'subagent', report: p.last_assistant_message ? summarize(p.last_assistant_message, 400) : undefined, code: p.last_assistant_message ? undefined : 'subagent_done' } }, root);
      break;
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

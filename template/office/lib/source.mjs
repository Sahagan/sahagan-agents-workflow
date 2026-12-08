// r19 — where a session runs: office | vscode | cli | codex. Shown as a badge on the cat, its chip and the session list.
//
// Claude Code (verified on 2.1.333 with a hook that dumped env NAMES + the entrypoint value only):
//   CLAUDE_CODE_ENTRYPOINT = "claude-vscode" (the VS Code extension) · "sdk-cli" (`claude -p`) · "cli" (terminal UI)
//   BUT it is INHERITED: a `claude -p` started from a VS Code session's Bash (a persona launcher) also says
//   "claude-vscode" (verified), and CLAUDE_CODE_CHILD_SESSION / _SESSION_ATTENDED / CLAUDECODE are the same either way.
//   VSCODE_* variables leak the same way. So the PROCESS is the signal: the nearest `claude` ancestor of the hook is the
//   session's own CLI; the VS Code extension runs its bundled binary from <home>/.vscode/extensions/anthropic.claude-code-…/
//   (also .cursor / .windsurf …), a terminal or a nested launcher runs `claude` from PATH → cli.
//   No process info (Windows, ps failed) → the entrypoint map below.
// The office console launches its turns through bin/spawn.mjs --console-turn, which sets OFFICE_SOURCE=office; an
// OFFICE_SESSION_ID (an office session's delegation tree) is office too.
// Codex: session_meta.originator "codex_vscode" or source "vscode" → vscode; exec / cli → cli; unknown → codex.
export const SOURCES = ['office', 'vscode', 'cli', 'codex', 'claude-desktop', 'chatgpt-desktop', 'desktop'];
export const ENTRYPOINT_SOURCE = { 'claude-vscode': 'vscode', cli: 'cli', 'sdk-cli': 'cli', 'sdk-ts': 'cli', 'sdk-py': 'cli' };
export const EDITOR_EXTENSION_RE = /[\\/]\.(vscode|vscode-insiders|vscode-server|cursor|windsurf|vscodium)[^\\/]*[\\/]extensions[\\/]/i;

// claudeExe: () => the executable path of the nearest `claude` ancestor process, or null (injected for tests)
export const claudeSource = (env = process.env, { claudeExe = () => null } = {}) => {
  if (env.OFFICE_SOURCE === 'office' || env.OFFICE_SESSION_ID) return 'office';
  let exe = null;
  try {
    exe = claudeExe();
  } catch {
    exe = null;
  }
  if (typeof exe === 'string' && exe) return EDITOR_EXTENSION_RE.test(exe) ? 'vscode' : 'cli';
  const ep = String(env.CLAUDE_CODE_ENTRYPOINT || '');
  if (ep) return ENTRYPOINT_SOURCE[ep] || (/vscode/i.test(ep) ? 'vscode' : 'cli');
  return 'cli';
};

// POSIX: walk up from `pid` (≤ 6 levels) to the first process whose executable is named claude → its path
export const findClaudeExe = (pid, { ps }) => {
  let cur = pid;
  for (let i = 0; i < 6 && cur > 1; i++) {
    const out = String(ps(cur) || '').trim();
    const m = /^(\d+)\s+(.+)$/.exec(out);
    if (!m) return null;
    const exe = m[2].trim();
    if (/(^|[\\/])claude(\.exe)?$/i.test(exe)) return exe;
    cur = Number(m[1]);
  }
  return null;
};

export const codexSource = (meta = {}) => {
  const originator = String(meta.originator || '');
  const src = typeof meta.source === 'string' ? meta.source : '';
  if (originator === 'codex_vscode' || src === 'vscode') return 'vscode';
  if (src === 'exec' || src === 'cli' || originator === 'codex_exec' || originator === 'codex_cli_rs') return 'cli';
  return 'codex';
};

export const normalizeSource = (s) => (SOURCES.includes(s) ? s : null);

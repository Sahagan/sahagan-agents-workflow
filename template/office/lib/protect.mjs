// Round 12 (r11 QA ❌1) — paths an office-launched agent may never modify, even inside a writable root.
//
// Why: the office and the bridge EXECUTE code and config that live inside the workspace. An agent allowed to
// Edit/Write the whole workspace could change office/hooks/claude-hook.mjs (run by every later Claude tool call),
// office/bin/ask.mjs or scripts/agent_bridge.py (run through the allowed `aw ask` Bash rule), .claude/settings.json
// (hooks), office/config.json (extraFolders = its own folder grants), .git/hooks, .vscode/tasks.json … and so
// run code outside its permissions without any Bash tool. Reading them stays allowed.
//
// Enforcement (verified 2026-12-01 on the installed CLIs, see office/README.md "Protected paths"):
//   Claude Code 2.1.333: --disallowedTools Edit(//<abs>) Edit(//<abs>/**) Write(//<abs>) Write(//<abs>/**) — a deny rule
//     beats the Edit/Write(//<root>/**) allow rule; applies to the console chat, its Agent-tool subagents and
//     bridge workers (scripts/agent_bridge.py mirrors this list).
//   codex-cli 0.172.0: a permissions profile (-c permissions.office.filesystem={…} -c default_permissions="office")
//     with "<root>"="write" and "<root>/office"="read" — the more specific entry wins; shell writes, renames and
//     apply_patch into a read entry fail ("Operation not permitted" / "patch rejected"). The CLI flag --sandbox
//     OVERRIDES a profile, so write turns pass no --sandbox (only -c sandbox_mode as a fallback for older CLIs,
//     which the profile beats on 0.172.0).
//
// Round 13 (r12 QA ❌ nested .claude): the config names below are protected at EVERY depth of every writable root, not
// only at its top — `projects/app/.claude/settings.json` planted by one engine would otherwise run as hooks in the next
// Claude worker on that project. Verified 2026-12-01:
//   Claude Code 2.1.333: `Write(//<root>/**/.claude/**)` in --disallowedTools refused Writes to <root>/.claude/x,
//     <root>/projects/app/.claude/settings.json, <root>/a/b/c/.claude/x and `Write(//<root>/**/.mcp.json)` a nested
//     .mcp.json, while a plain file next to them was written (`**/` also matches zero folders).
//   codex-cli 0.172.0 (`codex sandbox -c permissions…`): a glob entry only supports "deny" (no read, no write) and a
//     glob deny beats an exact "read" entry under it. `<root>/*/**/<name>` (+ `/**`) matches nested entries only, so the
//     root-level ones keep their exact "read" entry. Without the `/**` twin, files inside an EXISTING nested folder
//     stayed writable. Nested `.git` is the exception: denying it (or .git/config) breaks every git command, so only
//     `.git/hooks` is glob-denied and every git dir found at launch gets an exact "read" entry for the whole folder
//     (round 14, nestedGitReadOnly — found by signature, not by name). A git dir created during the turn is caught
//     after it (lib/gitguard.mjs checkAfterTurn: quarantined + red warning + restore card).
// Defense in depth: office-launched Claude processes no longer load project/local settings outside the workflow root
// (lib/engines.mjs claudeIsolationArgs), so a planted settings file is not executed even if it gets written somehow.
// Round 15: `*.code-workspace` files at every depth of every writable root, plus the ones next to the workflow root. The
// office reads the sibling .code-workspace to decide which folders are WRITABLE (lib/paths.mjs workspaceInfo), and the
// user opens these files in VS Code — an agent that could write one could widen its own allowed roots (or add folder
// tasks/settings). Claude: `Edit/Write(//<root>/**/*.code-workspace)` deny rules. Codex: a glob deny (a glob may only
// deny — Codex then cannot read them either, which it never needs; the office reads them itself).
import fs from 'node:fs';
import path from 'node:path';
import { findGitDirs } from './gitguard.mjs';
import { stateBaseDir } from './fullaccess.mjs';

// Inside the agents-workflow root only (the code and config the office / bridge run). `persona/` (round 13, r12 ⚠️):
// a persona body becomes the system prompt of that teammate, so a direct write becomes a proposal card (aw persona add
// still works — it never writes there itself; the server applies the approved proposal).
export const PROTECTED_IN_WORKFLOW = ['office', 'scripts', 'interconnect', 'persona', 'package.json', 'node_modules'];
// Inside EVERY writable root, at every depth (agent/editor/VCS config that runs code: hooks, MCP servers, tasks, git hooks).
export const PROTECTED_IN_EVERY_ROOT = ['.claude', '.codex', '.agents', '.git', '.vscode', '.mcp.json'];
const NESTED_NAMES = new Set(PROTECTED_IN_EVERY_ROOT);
// Name patterns protected at every depth of every writable root (a glob in the rules, a suffix test in isProtectedPath).
export const PROTECTED_SUFFIXES = ['.code-workspace'];
export const PROTECTED_GLOBS = PROTECTED_SUFFIXES.map((s) => `*${s}`);
const protectedName = (seg) => NESTED_NAMES.has(seg) || PROTECTED_SUFFIXES.some((s) => seg.toLowerCase().endsWith(s));

const siblingWorkspaceFiles = (root) => {
  try {
    const parent = path.dirname(root);
    return fs.readdirSync(parent).filter((f) => PROTECTED_SUFFIXES.some((s) => f.toLowerCase().endsWith(s))).map((f) => path.join(parent, f));
  } catch {
    return [];
  }
};

const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

// Is `abs` a protected path? The exact list (protectedPaths) OR a protected config name at any depth of a writable root.
export const isProtectedPath = (abs, list = [], writeRoots = []) => {
  if (list.some((p) => inside(abs, p))) return true;
  for (const r of writeRoots) {
    if (!r || !inside(abs, r) || abs === r) continue;
    if (path.relative(r, abs).split(path.sep).some(protectedName)) return true;
  }
  return false;
};

// Absolute protected paths for this workflow root and these writable roots (deduped, stable order).
export const protectedPaths = (root, writeRoots = []) => {
  const out = [];
  const add = (p) => {
    if (!out.includes(p)) out.push(p);
  };
  if (root) for (const n of PROTECTED_IN_WORKFLOW) add(path.join(root, n));
  for (const r of [root, ...writeRoots].filter(Boolean)) for (const n of PROTECTED_IN_EVERY_ROOT) add(path.join(r, n));
  // round 15: the existing .code-workspace files next to the workflow root (the one that defines the writable folders)
  if (root) for (const f of siblingWorkspaceFiles(root)) add(f);
  // v1.7.0: the server-private state (full-access records, the human's queued messages, bridge grants — lib/fullaccess.mjs).
  // Normally outside every writable root anyway; this keeps it unwritable if the user ever allows a folder above it.
  if (root) add(stateBaseDir());
  return out;
};

// A path as written in a Claude permission rule: `//abs` (Windows drives → `//c/…`). null when it cannot be
// written safely in the comma-separated list — never happens for children of a root that itself got an allow
// rule (the names above are fixed), so the deny list always covers what the allow list opens.
export const rulePath = (abs) => {
  let p = String(abs).replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^[A-Za-z]:\//.test(p)) p = `/${p[0].toLowerCase()}${p.slice(2)}`;
  if (!p.startsWith('/') || /[,()]/.test(p)) return null;
  return `/${p}`;
};

// Claude --disallowedTools rules: the entry itself (a file) and everything below it (a folder). nestedRoots: also every
// protected config name at any depth below each of these roots (`<root>/**/.claude`, `<root>/**/.claude/**`, …).
export const claudeDenyRules = (paths, nestedRoots = []) => {
  const out = [];
  const add = (p) => {
    for (const tool of ['Edit', 'Write']) for (const r of [`${tool}(${p})`, `${tool}(${p}/**)`]) if (!out.includes(r)) out.push(r);
  };
  for (const abs of paths) {
    const p = rulePath(abs);
    if (p) add(p);
  }
  for (const root of nestedRoots) {
    const p = rulePath(root);
    if (p) for (const n of [...PROTECTED_IN_EVERY_ROOT, ...GIT_CREATE_DENY, ...PROTECTED_GLOBS]) add(`${p}/**/${n}`);
  }
  // round 14: every git dir found now (any name) — Edit/Write anywhere inside it is denied
  for (const gd of nestedRoots.length ? nestedGitReadOnly(nestedRoots) : []) {
    const p = rulePath(gd);
    if (p) add(p);
  }
  return out;
};

// Codex glob entries (always "deny" — the only access a glob may have): protected config names nested below each
// writable root. `.git` → only its hooks folder (see the header); since round 14 every git dir found at launch is
// read-only as a whole (nestedGitReadOnly). Creating a NEW git dir cannot be blocked for Codex: a glob deny also hides
// reads, and denying `**/HEAD` would break git everywhere — that case is caught after the turn (lib/gitguard.mjs).
export const codexNestedDeny = (writeRoots = []) => {
  const out = [];
  for (const r of writeRoots) {
    if (!r) continue;
    for (const n of PROTECTED_IN_EVERY_ROOT) {
      const base = path.join(r, '*', '**', n === '.git' ? path.join('.git', 'hooks') : n);
      out.push([base, 'deny'], [`${base}/**`, 'deny']);
    }
    // round 15: *.code-workspace at the root level AND nested (no exact "read" entry can cover files not created yet)
    for (const g of PROTECTED_GLOBS) out.push([path.join(r, g), 'deny'], [path.join(r, '**', g), 'deny']);
  }
  return out;
};

// Round 14 (r12b QA ❌ gitdir escape): EVERY git dir reachable in the writable roots — found by signature (HEAD + objects
// + refs, or HEAD + commondir), any name, `.git` pointer files and symlinks followed (lib/gitguard.mjs findGitDirs) —
// is read-only as a WHOLE: config, hooks, info/, objects, refs. Agents can still run read-only git there (status, log,
// diff); commits in those repos are the user's job. Rescanned at every launch (the profile is built per turn).
// (Name kept from round 13: it used to return only the config files of nested `.git` folders.)
export const nestedGitReadOnly = (writeRoots = [], opts = {}) => findGitDirs(writeRoots.filter(Boolean), opts);
// Claude has no shell: denying Write/Edit of any file named HEAD means it cannot create a git dir at all (git needs it).
export const GIT_CREATE_DENY = ['HEAD'];

// TOML basic string (a JSON string is one for everything we produce: quotes, backslashes, control chars escaped).
const tomlKey = (s) => JSON.stringify(String(s));

// Codex permissions profile (one -c value): read everywhere (Codex reads were never sandboxed — unchanged),
// write only in writeRoots, protected paths read-only, temp folders per tmpWritable.
// Round 13: + nested config names denied (glob). Round 14: + every git dir found now read-only as a whole (exact).
export const codexProfile = ({ writeRoots, protect, tmpWritable, nested = true }) => {
  const entries = [['/', 'read'], ...writeRoots.map((r) => [r, 'write']), ...protect.map((p) => [p, 'read'])];
  if (nested) entries.push(...nestedGitReadOnly(writeRoots).map((p) => [p, 'read']), ...codexNestedDeny(writeRoots));
  const tmp = tmpWritable ? 'write' : 'read'; // 'none' would also hide them from reads
  entries.push([':slash_tmp', tmp], [':tmpdir', tmp]);
  // r16 QA ⚠️2: the server-private state (full-access records, the human's queued messages, bridge grant nonces) is not
  // even readable by a standard Codex turn (was "read" via the protected list)
  entries.push([stateBaseDir(), 'none']);
  const seen = new Map();
  for (const [k, v] of entries) seen.set(k, v); // later (more specific) entries win on duplicates
  return `{${[...seen].map(([k, v]) => `${tomlKey(k)}=${tomlKey(v)}`).join(',')}}`;
};
export const CODEX_PROFILE = 'office';

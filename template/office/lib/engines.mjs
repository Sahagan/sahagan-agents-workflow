// CLI argv for the Office Console and handoff continuations. Subscription CLIs only — never a model API.
//
// Verified on the installed CLIs (2026-12-01, `--help`):
//  Claude Code 2.1.333: -p/--print, --output-format stream-json (needs --verbose), -r/--resume <id>,
//    --session-id <uuid>, --tools, --allowedTools, --permission-mode (acceptEdits|auto|bypassPermissions|
//    manual|dontAsk|plan), --strict-mcp-config, --mcp-config. Prompt is read from stdin when -p has no
//    positional prompt (same as scripts/agent_bridge.py).
//  codex-cli 0.172.0: global -a/--ask-for-approval goes BEFORE `exec`; `exec` has --json, -s/--sandbox
//    (read-only|workspace-write|danger-full-access), -C/--cd, --skip-git-repo-check, -c key=value, and `-`
//    = prompt from stdin. `exec resume [SESSION_ID] [PROMPT]` has --json and -c but NO --sandbox and NO -C,
//    so a resumed turn sets the sandbox with `-c sandbox_mode="…"` and runs with cwd set by the spawner.
//    Images: `exec -i/--image <FILE>...` (variadic) and `exec resume -i/--image <FILE>` both exist. We pass
//    `--image <abs>` once per file and always follow them with another flag (`--json`), so the variadic
//    never swallows the session id or the `-` stdin marker.
//  Claude Code 2.1.333 images: `-p --input-format stream-json` reads SDK user messages from stdin, whose
//    content may hold base64 `image` blocks (verified with a real round trip, see office/README.md). Images
//    over CLAUDE_INLINE_MAX go by path instead: the prompt names the file and `--add-dir <its folder>` lets
//    the Read tool (in every role's tool set) open it.
//
// Permission sets follow the bridge's accessMode mapping (runtime-adapters.md): write roles get
// Read,Glob,Grep,Edit,Write / codex workspace-write; QA (taifoon) and plan mode are read-only.
// The role → kind (orchestrator|dev|qa|ux|research) comes from the roster (lib/team.mjs).
// Never danger-full-access.
//
// Delegation (round 8) — the orchestrator (อั่งเปา) ONLY, work mode ONLY. Verified on Claude Code 2.1.333
// with real `claude -p` runs (office/README.md "Delegation"):
//  - the subagent tool is named `Agent` (input { description, prompt, subagent_type }); it has to be in
//    BOTH --tools and --allowedTools. Subagents come from .claude/agents/*.md.
//  - `Bash(<prefix>:*)` in --allowedTools with --permission-mode dontAsk allows only commands that start with
//    that prefix; `a && b`, `a; b` and `$(…)` were all denied. So the orchestrator gets Bash for the bridge
//    front-end (`aw ask …` / `node office/bin/ask.mjs …`) and nothing else.
// Codex has no tool allowlist: the orchestrator on Codex runs in the workspace-write sandbox and may call
// `aw ask` from its shell (the bridge then runs inside that sandbox — see office/README.md for limits).
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { officePaths, readJson, writeJson, ROLE_INFO, isInside, loadConfig } from './paths.mjs';
import { kindOf, personaOf, ACCESS_BY_KIND } from './team.mjs';
import { accessRoots } from './folders.mjs';
import { protectedPaths, claudeDenyRules, codexProfile, CODEX_PROFILE } from './protect.mjs';

const MAX_CONTEXT = 30000;
const READ_TOOLS = 'Read,Glob,Grep';
const WRITE_TOOLS = 'Read,Glob,Grep,Edit,Write';
const BUILTIN_KIND = { angpao: 'orchestrator', phayu: 'dev', taifoon: 'qa', timsum: 'ux', bonus: 'research' };

// Allowed Bash prefixes for the orchestrator (aw = the npm CLI; ask.mjs = the office copy in the workspace).
// Round 12: + `aw persona …` / `node office/bin/persona.mjs …` — inside an office session that command only ever writes
// a proposal (the user approves it in the office), never persona or agent files. Verified on Claude Code 2.1.333
// (dontAsk): `… && x`, `…; x`, newline, `| tee`, `> f`, `>> f`, `2> f`, `$(…)`, backticks, `VAR= …`, `env …` and
// `NODE_OPTIONS=… …` were all denied; only the bare command ran (office/README.md "Personas").
export const delegationBashRules = (root) => {
  // round 14: + `aw workspace …` — inside an office session `add` only writes a folder proposal, `remove` is refused
  const rules = ['Bash(aw ask:*)', 'Bash(node office/bin/ask.mjs:*)', 'Bash(aw persona:*)', 'Bash(node office/bin/persona.mjs:*)', 'Bash(aw workspace:*)', 'Bash(node office/bin/workspace.mjs:*)'];
  if (root) rules.push(`Bash(node ${path.join(root, 'office', 'bin', 'ask.mjs')}:*)`, `Bash(node ${path.join(root, 'office', 'bin', 'persona.mjs')}:*)`, `Bash(node ${path.join(root, 'office', 'bin', 'workspace.mjs')}:*)`);
  return rules;
};

// Round 10 (r9 QA): Edit / Write are allowed ONLY under the workspace folders (workflow root + the sibling
// .code-workspace folders, realpaths). Verified on Claude Code 2.1.333 with --permission-mode dontAsk:
// `Edit(//<abs>/**)` + `Write(//<abs>/**)` allowed a Write and an Edit inside, and denied two Writes outside
// (absolute and ../ relative). `//` = an absolute filesystem path in a permission rule. Windows drives become
// `//c/…`. A folder whose path has characters that break the comma-separated list ( , ( ) ) gets no write rule
// (fails closed: writes there are denied, reads still work).
export const pathRule = (tool, dir) => {
  let p = String(dir).replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^[A-Za-z]:\//.test(p)) p = `/${p[0].toLowerCase()}${p.slice(2)}`;
  if (!p.startsWith('/') || /[,()]/.test(p)) return null;
  return `${tool}(/${p}/**)`;
};
// Round 11: roots = lib/folders.mjs accessRoots() — workspace folders + office/config.json extraFolders.
// read = every readable root (workspace + read + write extras), write = workspace + write-mode extras.
export const rootsFor = (root) => {
  if (!root) return { workspace: [], read: [], write: [], extra: [] };
  try {
    return accessRoots(root);
  } catch {
    return { workspace: [root], read: [root], write: [root], extra: [] };
  }
};
export const writeRoots = (root) => rootsFor(root).write;
// Round 12: what a write turn may never modify (lib/protect.mjs) — office/scripts/interconnect/… of the workflow root
// and the agent/editor/VCS config folders of every writable root.
export const protectedFor = (root) => (root ? protectedPaths(root, rootsFor(root).write) : []);

// Round 11, verified on Claude Code 2.1.333 (--permission-mode dontAsk, no bare Read/Glob/Grep in --allowedTools):
// Read(//<root>/**) allows Read inside and also scopes Glob and Grep (Glob/Grep inside a Read root ran, Glob/Grep/Read
// outside every root — absolute and ../ relative — were denied); Edit/Write(//<root>/**) on a write-mode extra
// folder allowed a Write there; a read-mode extra folder (Read rule only) allowed Read and denied Write.
export const scopedRules = (root, access) => {
  const r = rootsFor(root);
  const read = r.read.map((d) => pathRule('Read', d));
  const write = access === 'write' ? r.write.flatMap((d) => [pathRule('Edit', d), pathRule('Write', d)]) : [];
  return [...read, ...write].filter(Boolean);
};

export const accessFor = (role, mode = 'work', kind = BUILTIN_KIND[role] || 'dev') => (mode === 'plan' || ACCESS_BY_KIND[kind] === 'readonly' ? 'readonly' : 'write');

// kind: from the roster (team.kindOf(root, role)); defaults to the built-in mapping. root: absolute ask.mjs rule.
export const permissionsFor = (role, mode = 'work', kind = BUILTIN_KIND[role] || 'dev', root = null) => {
  const access = accessFor(role, mode, kind);
  let tools = access === 'readonly' ? READ_TOOLS : WRITE_TOOLS;
  // researcher: read the web, write reports only. Plan mode gets WebSearch only — WebFetch can carry data
  // out in a URL, so it is reserved for work mode.
  const web = kind === 'research' ? (mode === 'plan' ? ['WebSearch'] : ['WebSearch', 'WebFetch']) : [];
  if (web.length) tools += `,${web.join(',')}`;
  const delegate = kind === 'orchestrator' && mode === 'work';
  const claudeTools = delegate ? `${tools},Agent,Bash` : tools; // --tools: which tools exist at all
  // --allowedTools: with a workspace root, Read/Glob/Grep/Edit/Write become path rules (see scopedRules); without one
  // (unit tests, old callers) the bare tool names stay
  const allowed = root ? [...scopedRules(root, access), ...web].join(',') : tools;
  const claudeAllowed = delegate ? [allowed, 'Agent', ...delegationBashRules(root)].join(',') : allowed;
  // --disallowedTools: deny beats allow, so Edit/Write never reach the protected paths (round 12). Read-only turns
  // have no Edit/Write tool at all.
  // Round 13: + every protected config name at any depth of every writable root (`//<root>/**/.claude/**` …).
  const claudeDisallowed = root && access === 'write' ? claudeDenyRules(protectedFor(root), rootsFor(root).write).join(',') : '';
  return {
    access,
    kind,
    delegate,
    claudeTools,
    claudeAllowed,
    claudeDisallowed,
    claudePermissionMode: mode === 'plan' ? 'plan' : 'dontAsk',
    codexSandbox: access === 'readonly' ? 'read-only' : 'workspace-write',
  };
};

export const readPersona = (root, role) => {
  try {
    return fs.readFileSync(path.join(root, personaOf(root, role)), 'utf8');
  } catch {
    return `You are ${role} in the agents-workflow team.`;
  }
};

// Claude subagent types = the frontmatter `name:` of .claude/agents/*.md — NOT the file name (verified on
// 2.1.333: subagent_type "dev-lead" → "Agent type 'dev-lead' not found. Available agents: … พายุ Dev Lead …").
export const claudeAgentNames = (root) => {
  const dir = path.join(root, '.claude', 'agents');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort().slice(0, 50);
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    try {
      const head = fs.readFileSync(path.join(dir, f), 'utf8').slice(0, 4096);
      const m = /^---\r?\n[\s\S]*?^name:\s*["']?([^\r\n"']{1,80})["']?\s*$/m.exec(head);
      out.push(m ? m[1].trim() : f.slice(0, -3));
    } catch {
      /* unreadable → skip */
    }
  }
  return out;
};

// Told to the orchestrator on its first console turn (work mode): how to wake teammates from the office.
export const delegationNote = (root) => {
  const names = root ? claudeAgentNames(root) : [];
  return [
    '---',
    '# Delegation from the Virtual Office / การสั่งงานจาก office',
    `- Claude: use the Agent tool; subagent_type must be one of these exact names: ${names.length ? names.map((n) => `"${n}"`).join(', ') : '(none in .claude/agents/ — use aw ask)'}.`,
    '- Claude bridge: `node office/bin/ask.mjs --to <role>[@claude|@codex] --task "…" [--own <relpath>]…` (or `aw ask …`).',
    '  Long bridge work: add --no-wait, then `node office/bin/ask.mjs --check <taskId>`.',
    '- Codex Angpao: delegate with native `spawn_agent` and `wait_agent`. Set `task_name` to the roster role ID and include the role brief, ownership, and permissions in the message. Follow the workflow model and concurrency budget.',
    '  The CLI bridge is unsupported from inside the Codex sandbox.',
    '- Teammates are leaves: they report back to you and never delegate again.',
    '',
    '# New teammate (persona) / เพิ่มสมาชิกใหม่',
    '- When the user asks for a new persona, pick id (a–z, 0–9, -), name, English name, role, room, permissions and a short',
    '  personality, write the body to `.office/proposals/drafts/<id>.md` (markdown only), then run ONE command:',
    '  `node office/bin/persona.mjs add --id <id> --name "<ชื่อ>" --name-en "<Name>" --role "<Role>" --room research|dev|qa|design|hotdesk --permissions dev|qa|ux|research [--accessory glasses] --from-file .office/proposals/drafts/<id>.md --dry-run`',
    '  It shows the files and sends a proposal card; the user presses สร้าง/Create — you never write persona or agent files yourself.',
    '  permissions: dev = read+write files, qa = read-only, ux = read+write, research = + web (avoid for personal data). Never orchestrator.',
    '',
    '# Add a folder to the workspace / เพิ่มโฟลเดอร์เข้า workspace',
    '- When the user asks "เพิ่ม <path> เข้า workspace" / "add <path> to the workspace", run ONE command:',
    '  `node office/bin/workspace.mjs add <absolute path or ~/…> [--name "<name>"] [--read|--write] [--no-vscode]`',
    '  (--read unless the user asked the team to edit there). It sends a folder card; the user presses เพิ่ม/Add.',
    '  You never edit the .code-workspace file or office/config.json yourself (they are protected).',
    '',
    PROTECTED_NOTE,
  ].join('\n');
};

// Round 12: how an agent asks for a change to a protected path (office/, scripts/, .claude/ …) — told to every write turn.
export const PROTECTED_NOTE = [
  '# Protected files / ไฟล์ที่ต้องขออนุมัติ',
  '- office/, scripts/, interconnect/, package.json, .claude/, .codex/, .agents/, .vscode/, .mcp.json cannot be written by you.',
  '- Claude: just try the Edit/Write — when it is refused the office shows the user an approval card with the diff.',
  '- Codex / anything else: write the full intended file to `.office/proposals/staged/<relpath>` and print one line',
  '  `PROPOSE_FILE: <relpath>` (relpath from the workspace root). The user approves it once; never work around the refusal.',
].join('\n');
export const DELEGATION_NOTE_HEADING = '# Delegation from the Virtual Office';

const readCapped = (file) => {
  try {
    const s = fs.readFileSync(file, 'utf8');
    return s.length > MAX_CONTEXT ? `${s.slice(0, MAX_CONTEXT)}\n…(truncated to ${MAX_CONTEXT} characters)` : s;
  } catch {
    return '';
  }
};

// First turn: persona + living handoff + notes + the user's message. Later turns: the message only.
// buildContext = everything before the instruction (also used alone as Claude's system-prompt file
// when the first turn is a "/skill" — see lib/skills.mjs).
export const buildContext = (root, role, mode = 'work') => {
  const p = officePaths(root);
  const parts = [readPersona(root, role)];
  const perm = permissionsFor(role, mode, kindOf(root, role), root);
  if (perm.delegate) parts.push(delegationNote(root));
  else if (perm.access === 'write' && mode === 'work') parts.push(`---\n${PROTECTED_NOTE}`);
  const handoff = readCapped(p.handoff);
  if (handoff) parts.push(`---\n# Shared context: .office/context/handoff.md\n${handoff}`);
  const notes = readCapped(p.notes);
  if (notes && !handoff.includes(notes.trim().slice(0, 200))) parts.push(`---\n# .office/context/notes.md\n${notes}`);
  parts.push(`---\nWorkflow root: ${root}`);
  return parts.join('\n\n');
};
export const buildPrompt = (root, role, instruction) => `${buildContext(root, role)}\n${instruction}`;

// Codex ignores an untrusted project's .codex/config.toml (observed on 0.172.0), so office-launched
// codex commands pass notify explicitly — only when the office is installed in this workspace.
export const codexNotifyArgs = (root) => {
  const hook = path.join(root, 'office', 'hooks', 'codex-notify.mjs');
  return fs.existsSync(hook) ? ['-c', `notify=${JSON.stringify(['node', hook])}`] : [];
};

// Claude API limit is 5 MB per base64 image → inline only up to 3.75 MB raw; larger ones go by path.
export const CLAUDE_INLINE_MAX = Math.floor((5 * 1024 * 1024 * 3) / 4);

// Round 11: attachments may be any file type. Images (png/jpeg/webp/gif) keep the image paths; other files are
// always passed by path (the prompt names them; Claude opens them with Read — .office/uploads is inside the
// workspace, so the scoped Read rule covers it; Codex reads them from its shell).
export const isImageAttachment = (a) => Boolean(a) && (a.kind ? a.kind === 'image' : /^image\/(png|jpeg|webp|gif)$/.test(String(a.mime || '')));

// Split attachments for Claude: inline base64 blocks vs. files read with the Read tool.
export const claudeAttachmentPlan = (attachments = []) => ({
  inline: attachments.filter((a) => isImageAttachment(a) && a.bytes <= CLAUDE_INLINE_MAX),
  byPath: attachments.filter((a) => !isImageAttachment(a) || a.bytes > CLAUDE_INLINE_MAX),
});

// Text appended to the prompt for attachments the engine cannot see inline.
export const attachmentNote = (files) =>
  files.length ? `\n\n[Attached file${files.length > 1 ? 's' : ''} — open with the Read tool / เปิดไฟล์ที่แนบด้วย Read: ${files.map((f) => f).join(', ')}]` : '';

// Codex: images go through --image; other files are named in the prompt (read from the shell).
export const codexPrompt = (prompt, attachments = []) => {
  const files = attachments.filter((a) => !isImageAttachment(a)).map((a) => a.file);
  return files.length ? `${prompt}\n\n[Attached file${files.length > 1 ? 's' : ''} / ไฟล์ที่แนบ: ${files.join(', ')}]` : prompt;
};

// stdin for one Claude turn. Without inline images: the plain prompt (text input format). With inline
// images: one stream-json user message { content: [text, image…] } (needs --input-format stream-json).
export const claudeStdin = (prompt, attachments = [], readFile = fs.readFileSync) => {
  const { inline, byPath } = claudeAttachmentPlan(attachments);
  const text = prompt + attachmentNote(byPath.map((a) => a.file));
  if (!inline.length) return text;
  const content = [{ type: 'text', text }];
  for (const a of inline) content.push({ type: 'image', source: { type: 'base64', media_type: a.mime, data: readFile(a.file).toString('base64') } });
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`;
};

// Codex sees every image through --image; the prompt is unchanged.
export const codexImageArgs = (attachments = []) => attachments.flatMap((a) => ['--image', a.file]);

// Codex write turns (workspace-write role). Verified on codex-cli 0.172.0 (office/README.md "Protected paths"):
//  - a permissions profile `-c permissions.office.filesystem={"/"="read","<root>"="write","<root>/office"="read",…}`
//    + `-c default_permissions="office"` enforces writes per path on `exec` AND `exec resume`: the more specific
//    entry wins, so shell writes / renames / apply_patch into a protected path fail while the rest of the root stays
//    writable. The CLI flag `--sandbox` OVERRIDES the profile (a write into office/ then succeeded), so write turns
//    pass NO --sandbox; `-c sandbox_mode="workspace-write"` stays as the fallback for CLIs without profiles, and the
//    profile beats it on 0.172.0 (even `-c sandbox_mode="danger-full-access"` lost to the profile).
//  - writable roots = every write root (workspace folders + write-mode extra folders) + the cwd; reads stay
//    unrestricted ("/"="read" — Codex reads were never sandboxed, unchanged).
//  - temp: office/config.json "codexTmpWritable" — default FALSE since round 12 (/tmp and $TMPDIR read-only;
//    verified by ใต้ฝุ่น r11 + here: a write under /tmp fails, work in the workspace runs). A test runner that needs a
//    temp folder: point TMPDIR into the workspace, or set "codexTmpWritable": true.
//  - legacy keys (sandbox_workspace_write.writable_roots / exclude_*) are passed too, so an older CLI that ignores
//    the profile still gets the round-11 behaviour (without the protected paths — see README).
//  - Windows: profiles are not verified there → legacy keys only (protected paths are NOT enforced for Codex).
export const codexWriteArgs = (root, cwd, { config = null, platform = process.platform } = {}) => {
  if (!root) return [];
  const here = cwd || root;
  const roots = rootsFor(root).write;
  // round 14: a cwd inside a READ-only root (a workspace folder the user gave read access only, a read-mode extra
  // folder) is not made writable — before, the cwd was always added (it used to be a writable workspace folder)
  const readOnly = rootsFor(root).read.filter((d) => !roots.includes(d));
  const addHere = !roots.some((d) => isInside(here, d)) && !readOnly.some((d) => isInside(here, d));
  const writable = [...new Set([...roots, ...(addHere ? [here] : [])])];
  const extra = writable.filter((d) => d !== here && !isInside(here, d));
  const cfg = config || loadConfig(root);
  const tmpWritable = cfg.codexTmpWritable === true;
  const legacy = ['-c', 'sandbox_mode="workspace-write"'];
  if (!tmpWritable) legacy.push('-c', 'sandbox_workspace_write.exclude_slash_tmp=true', '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true');
  if (extra.length) legacy.push('-c', `sandbox_workspace_write.writable_roots=${JSON.stringify(extra)}`);
  if (platform === 'win32') return legacy;
  const profile = codexProfile({ writeRoots: writable, protect: protectedPaths(root, writable), tmpWritable });
  return [...legacy, '-c', `permissions.${CODEX_PROFILE}.filesystem=${profile}`, '-c', `default_permissions="${CODEX_PROFILE}"`];
};

// ---- round 13: Claude config isolation (r12 QA ❌ nested .claude) ---------------------------------------------------
// Verified on Claude Code 2.1.333 with real `claude -p` runs (office/README.md "Protected paths"):
//  - cwd = a project with .claude/settings.json hooks: by default its SessionStart + PreToolUse hooks ran. With
//    `--setting-sources user --settings <json>` they did NOT run, and the hooks given in --settings did (events still
//    reach the office).
//  - the same flags also drop project skills (`/hello` was not expanded) and project subagents (.claude/agents);
//    `--agents <json>` brings subagents back (a Thai `name` key worked).
// So: cwd = the workflow root → its own .claude settings load as before (they are protected paths: only the user, via
// the office's approval card, can change them; they carry the office hooks, skills and subagents). Any other cwd
// (a project folder, an extra folder) → user settings only + the office hooks + (orchestrator) the root's subagents.
const realOr = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const SHELL_UNSAFE = /["$`%!\r\n\\]/;
// The office hook config as a --settings JSON string, with an absolute hook path (CLAUDE_PROJECT_DIR is the project,
// not the workflow root, in an isolated turn). {} when the office hooks are missing or the path cannot be quoted safely.
export const officeHookSettings = (root) => {
  const hook = path.join(root, 'office', 'hooks', 'claude-hook.mjs');
  let events = [];
  try {
    events = Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'office', 'claude-settings.office.json'), 'utf8')).hooks || {});
  } catch {
    events = [];
  }
  const posix = hook.replace(/\\/g, '/');
  if (!events.length || !fs.existsSync(hook) || SHELL_UNSAFE.test(posix)) return '{}';
  const entry = (ev) => [{ ...(/^(Pre|Post)ToolUse/.test(ev) ? { matcher: '*' } : {}), hooks: [{ type: 'command', command: `node "${posix}"`, timeout: 5 }] }];
  return JSON.stringify({ hooks: Object.fromEntries(events.map((ev) => [ev, entry(ev)])) });
};
// The root's .claude/agents/*.md as an --agents JSON string (name → { description, prompt, tools?, model? }). Frontmatter
// hooks / mcpServers / permissionMode are NOT carried over. null when there is nothing to pass or it would be too big.
const MAX_AGENTS_JSON = 24 * 1024;
export const claudeAgentsJson = (root) => {
  const dir = path.join(root, '.claude', 'agents');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort().slice(0, 50);
  } catch {
    return null;
  }
  const out = {};
  for (const f of files) {
    let text;
    try {
      text = fs.readFileSync(path.join(dir, f), 'utf8').replace(/^﻿/, '');
    } catch {
      continue;
    }
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
    const fm = {};
    if (m) for (const line of m[1].split(/\r?\n/)) {
      const kv = /^([A-Za-z]+):\s*(.*)$/.exec(line);
      if (kv) fm[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
    }
    const name = (fm.name || f.slice(0, -3)).slice(0, 80);
    const def = { description: (fm.description || name).slice(0, 500), prompt: (m ? m[2] : text).trim() || name };
    if (fm.tools) def.tools = fm.tools.split(',').map((t) => t.trim()).filter(Boolean);
    if (fm.model) def.model = fm.model;
    out[name] = def;
  }
  if (!Object.keys(out).length) return null;
  const json = JSON.stringify(out);
  return json.length > MAX_AGENTS_JSON ? null : json;
};
// Extra claude argv for a turn in `cwd`: [] at the workflow root, else the isolation flags.
export const claudeIsolationArgs = (root, cwd, { delegate = false } = {}) => {
  if (!root || realOr(cwd || root) === realOr(root)) return [];
  const args = ['--setting-sources', 'user', '--settings', officeHookSettings(root)];
  const agents = delegate ? claudeAgentsJson(root) : null;
  if (agents) args.push('--agents', agents);
  return args;
};

// argv for one console turn. The prompt always goes through stdin. attachments = [{ file, mime, bytes }].
// systemPromptFile (Claude only): a 0600 file with the persona/context, used when the first turn is a
// "/skill" (the slash command must be the first text of the prompt — lib/skills.mjs).
export const chatCommand = ({ engine, role, mode = 'work', root, cwd, sessionKey = null, newSessionId = null, attachments = [], systemPromptFile = null }) => {
  const perm = permissionsFor(role, mode, kindOf(root, role), root);
  if (engine === 'codex') {
    // --image is variadic: always followed by --json so it never eats the session id / "-".
    const images = codexImageArgs(attachments.filter((a) => isImageAttachment(a)));
    // Round 13: no Codex config-isolation flag is added. --ignore-rules would also drop the user's own `forbidden` rules,
    // --ignore-user-config the user's config; project .codex/config.toml + .rules load only for TRUSTED projects and hooks
    // need persisted trust (never --dangerously-bypass-hook-trust). Verified on 0.172.0: a nested project's .codex
    // notify command and allow rule did not run. Nested .codex is also unwritable for both engines now (lib/protect.mjs).
    const common = [...images, '--json', '--skip-git-repo-check', ...codexNotifyArgs(root)];
    // write: the permissions profile (no --sandbox flag — it would override the profile); read-only: the sandbox
    const sandbox = perm.codexSandbox === 'workspace-write' ? codexWriteArgs(root, cwd) : sessionKey ? ['-c', 'sandbox_mode="read-only"'] : ['--sandbox', 'read-only'];
    if (sessionKey) return ['codex', '-a', 'never', 'exec', 'resume', ...common, ...sandbox, sessionKey, '-'];
    return ['codex', '-a', 'never', 'exec', ...common, ...sandbox, '-C', cwd || root, '-'];
  }
  const cmd = ['claude', '-p', '--output-format', 'stream-json', '--verbose', '--tools', perm.claudeTools, '--allowedTools', perm.claudeAllowed, '--permission-mode', perm.claudePermissionMode];
  if (perm.claudeDisallowed) cmd.push('--disallowedTools', perm.claudeDisallowed);
  cmd.push(...claudeIsolationArgs(root, cwd, { delegate: perm.delegate }));
  const { inline, byPath } = claudeAttachmentPlan(attachments);
  if (inline.length) cmd.push('--input-format', 'stream-json');
  for (const dir of [...new Set(byPath.map((a) => path.dirname(a.file)))]) cmd.push('--add-dir', dir);
  const noMcp = path.join(root, 'interconnect', 'no-mcp.json');
  if (fs.existsSync(noMcp)) cmd.push('--strict-mcp-config', '--mcp-config', noMcp);
  if (systemPromptFile) cmd.push('--append-system-prompt-file', systemPromptFile);
  if (sessionKey) cmd.push('--resume', sessionKey);
  else if (newSessionId) cmd.push('--session-id', newSessionId);
  return cmd;
};

// ---- cost rule: strip paid-API env vars + subscription login check (cached 10 min) ---------------
export const API_ENV_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'OPENAI_API_KEY', 'CODEX_API_KEY'];
const LOGIN_TTL_MS = 10 * 60 * 1000;

export const scrubApiEnv = (env) => {
  const out = { ...env };
  const removed = [];
  for (const k of API_ENV_VARS) {
    if (k in out) {
      removed.push(k);
      delete out[k];
    }
  }
  return { env: out, removed };
};

// ---- Windows: npm installs `claude` / `codex` as .cmd shims, which Node (>= 18.20.2 / 20.12.2) refuses to
// spawn without a shell (CVE-2024-27980). We never use a shell, so resolve the shim (via `where`) to the real
// entrypoint behind it, the same way scripts/agent_bridge.py cli_entrypoint() does:
//   codex  → <shim dir>/node_modules/@openai/codex/bin/codex.js (run with this Node)
//   claude → <shim dir>/node_modules/@anthropic-ai/claude-code/bin/claude.exe (native) or cli.js (run with this Node)
// Not verified on a real Windows machine yet; when the layout is unknown we fail with a clear message.
export const resolveCommand = (bin, { platform = process.platform, where = whereAll, exists = fs.existsSync } = {}) => {
  if (platform !== 'win32' || !['claude', 'codex'].includes(bin)) return { file: bin, args: [] };
  const hits = where(bin);
  const exe = hits.find((h) => /\.exe$/i.test(h));
  if (exe) return { file: exe, args: [] };
  for (const shim of hits.filter((h) => /\.(cmd|bat|ps1)$/i.test(h))) {
    const base = path.dirname(shim);
    const candidates = bin === 'codex'
      ? [[process.execPath, path.join(base, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')]]
      : [[path.join(base, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')], [process.execPath, path.join(base, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')]];
    for (const c of candidates) {
      if (exists(c[c.length - 1])) return { file: c[0], args: c.slice(1) };
    }
  }
  throw Object.assign(new Error(`cannot resolve a native entrypoint for ${bin} on Windows (found: ${hits.join(', ') || 'nothing'}) — install the CLI with npm, or run the office under WSL`), { code: 'ENOENT_WIN' });
};

const whereAll = (bin) => {
  const r = spawnSync('where', [bin], { encoding: 'utf8', timeout: 5000, windowsHide: true });
  return r.status === 0 ? r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
};

// argv → [file, args] ready for spawn(..., { shell: false }).
export const resolveArgv = (argv, opts) => {
  const { file, args } = resolveCommand(argv[0], opts);
  return [file, [...args, ...argv.slice(1)]];
};

// Classify `claude auth status` / `codex login status` output. Never keeps account identifiers.
const LOGIN_PROBE = { claude: ['claude', 'auth', 'status'], codex: ['codex', 'login', 'status'] };
const classifyLogin = (engine, { status, stdout = '', stderr = '' }) => {
  if (engine === 'claude') {
    let j = {};
    try {
      j = JSON.parse(stdout);
    } catch {
      j = {};
    }
    const method = String(j.authMethod || '');
    const ok = status === 0 && j.loggedIn === true && !/api.?key|console/i.test(method) && (!j.apiProvider || j.apiProvider === 'firstParty');
    return ok
      ? { ok: true, message: `claude login: ${method || 'subscription'}` }
      : { ok: false, message: `Claude CLI is not logged in with a subscription (authMethod=${method || 'none'}) — run \`claude auth login\` with a claude.ai account (the office never uses API keys)` };
  }
  // codex-cli 0.172.0 prints "Logged in using ChatGPT" on STDERR — read both streams.
  const out = `${stdout}\n${stderr}`;
  const ok = status === 0 && /chatgpt/i.test(out) && !/api key/i.test(out);
  return ok
    ? { ok: true, message: 'codex login: ChatGPT' }
    : { ok: false, message: 'Codex CLI is not logged in with ChatGPT — run `codex login` (Sign in with ChatGPT) first (the office never uses API keys)' };
};

const loginCacheFile = (root) => path.join(officePaths(root).cache, 'login.json');
const cachedLogin = (engine, root) => {
  const hit = readJson(loginCacheFile(root), {})[engine];
  return hit && Date.now() - hit.at < LOGIN_TTL_MS ? { ok: hit.ok, message: hit.message } : null;
};
const remember = (engine, root, result) => {
  if (!result.ok) return result; // cache successes only, so a fresh login is picked up at once
  try {
    const file = loginCacheFile(root);
    writeJson(file, { ...readJson(file, {}), [engine]: { ...result, at: Date.now() } });
  } catch {
    /* best effort */
  }
  return result;
};
const probeError = (engine, err) => ({ ok: false, message: `could not check ${engine} login (${err.code || 'error'}) — install and log in to the ${engine} CLI first` });

// Synchronous check — for one-shot CLI processes (bin/spawn.mjs). { ok, message }.
export const checkSubscriptionLogin = (engine, root, env = process.env) => {
  if (!LOGIN_PROBE[engine]) return { ok: false, message: `unknown engine ${engine}` };
  const hit = cachedLogin(engine, root);
  if (hit) return hit;
  try {
    const [file, args] = resolveArgv(LOGIN_PROBE[engine]);
    const r = spawnSync(file, args, { env, timeout: 15000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    if (r.error) throw r.error;
    return remember(engine, root, classifyLogin(engine, r));
  } catch (err) {
    return probeError(engine, err);
  }
};

// Async check — for the HTTP server and the bridge dispatch, so a slow CLI never freezes the event loop.
export const checkSubscriptionLoginAsync = async (engine, root, env = process.env) => {
  if (!LOGIN_PROBE[engine]) return { ok: false, message: `unknown engine ${engine}` };
  const hit = cachedLogin(engine, root);
  if (hit) return hit;
  try {
    const [file, args] = resolveArgv(LOGIN_PROBE[engine]);
    const r = await new Promise((resolve, reject) => {
      const child = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
      }, 15000);
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (status) => {
        clearTimeout(timer);
        resolve({ status, stdout, stderr });
      });
    });
    return remember(engine, root, classifyLogin(engine, r));
  } catch (err) {
    return probeError(engine, err);
  }
};

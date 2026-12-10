// Shared paths and the team roster for the Virtual Office.
// CODE_DIR = the office/ folder (scripts). ROOT = the agents-workflow root it observes.
// OFFICE_WORKSPACE (or --workspace) overrides ROOT — `aw` uses it to run the bundled office
// against a workspace, and tests use it for temp dirs.
// Node >= 18: no APIs newer than Node 18 in this folder.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJsonc } from './jsonc.mjs';

export const CODE_DIR = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
export const DEFAULT_ROOT = path.resolve(CODE_DIR, '..');

// The five roles of WORKFLOW.md. `packetRole` is the persona file stem, which is what the bridge
// task packet carries in `role`; `access` mirrors coordination.md (QA never writes).
export const ROLE_INFO = {
  angpao: { name: 'อั่งเปา', en: 'Angpao', job: 'Orchestrator', persona: 'persona/orchestrator.md', packetRole: 'orchestrator', access: 'write' },
  phayu: { name: 'พายุ', en: 'Phayu', job: 'Dev Lead', persona: 'persona/dev-lead.md', packetRole: 'dev-lead', access: 'write' },
  taifoon: { name: 'ใต้ฝุ่น', en: 'Taifoon', job: 'QA Lead', persona: 'persona/qa-lead.md', packetRole: 'qa-lead', access: 'readonly' },
  timsum: { name: 'ติ่มซำ', en: 'Timsum', job: 'UX/UI Designer', persona: 'persona/uxui-designer.md', packetRole: 'uxui-designer', access: 'write' },
  bonus: { name: 'โบนัส', en: 'Bonus', job: 'Research Specialist', persona: 'persona/researcher.md', packetRole: 'researcher', access: 'write' },
};
export const ROLES = Object.keys(ROLE_INFO);
export const ENGINES = ['claude', 'codex'];
export const PERSONA_FILES = Object.fromEntries(ROLES.map((r) => [r, ROLE_INFO[r].persona]));

export const workspaceRoot = (override) => path.resolve(override || process.env.OFFICE_WORKSPACE || DEFAULT_ROOT);

export const officePaths = (root = workspaceRoot()) => {
  const dir = path.join(root, '.office');
  return {
    root,
    dir,
    events: path.join(dir, 'events.jsonl'),
    agents: path.join(dir, 'agents.json'),
    chats: path.join(dir, 'chats.json'),
    context: path.join(dir, 'context'),
    handoff: path.join(dir, 'context', 'handoff.md'),
    notes: path.join(dir, 'context', 'notes.md'),
    logs: path.join(dir, 'logs'),
    cache: path.join(dir, 'cache'),
    // agents-workflow files the office reads (never writes, except packets written by `aw ask`)
    ledger: path.join(root, 'context', 'agent-bridge-ledger.jsonl'),
    lock: path.join(root, 'context', 'agent-bridge.lock'),
    runs: path.join(root, 'context', 'agent-bridge-runs'),
    packets: path.join(root, 'context', 'agent-bridge-packets'),
    sessionState: path.join(root, 'context', 'session-state.json'),
    taskLog: path.join(root, 'projects', 'task-log.jsonl'),
    policy: path.join(root, 'interconnect', 'model-budget-policy.json'),
    policyLocal: path.join(root, 'interconnect', 'model-budget-policy.local.json'),
    bridge: path.join(root, 'scripts', 'agent_bridge.py'),
    config: path.join(root, 'office', 'config.json'),
  };
};

// Local-only runtime data that must never be committed:
//  .office/                          office events, raw agent logs, chats, login cache
//  context/agent-bridge-packets/     task packets — the RAW task text as typed (aw ask / office "assign")
//  context/agent-bridge-runs/        raw worker stdout/stderr
//  context/agent-bridge-ledger.jsonl* and context/agent-bridge.lock*   bridge accounting + slot locks
export const LOCAL_ONLY_PATTERNS = [
  '.office/',
  'context/agent-bridge-packets/',
  'context/agent-bridge-runs/',
  'context/agent-bridge-ledger.jsonl*',
  'context/agent-bridge.lock*',
];
export const GITIGNORE_HEADER = '# agents-workflow runtime data (local only: raw prompts, worker output, ledger, locks)';
const norm = (l) => l.trim().replace(/^\//, '').replace(/\/$/, '');

// Missing patterns for this .gitignore text (a pattern counts as present with or without leading/trailing "/").
export const missingGitignore = (text) => {
  const have = new Set(String(text || '').split(/\r?\n/).map(norm));
  return LOCAL_ONLY_PATTERNS.filter((pat) => !have.has(norm(pat)));
};

// Append the missing local-only patterns to <root>/.gitignore. Returns the patterns added ([] = nothing written).
export const ensureGitignore = (root) => {
  try {
    const file = path.join(root, '.gitignore');
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const missing = missingGitignore(text);
    if (!missing.length) return [];
    const header = text.includes(GITIGNORE_HEADER) ? '' : `${GITIGNORE_HEADER}\n`;
    fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${header}${missing.join('\n')}\n`);
    return missing;
  } catch {
    return [];
  }
};

// A real agents-workflow workspace (created by `aw init`) has <name>.code-workspace next to agents-workflow/.
// Without --workspace / OFFICE_WORKSPACE the root defaults to the folder above office/; refuse when that is
// not such a workspace (e.g. running straight from the package's template/), so nothing is written there.
export const hasCodeWorkspace = (root) => {
  try {
    return fs.readdirSync(path.dirname(root)).some((f) => f.endsWith('.code-workspace'));
  } catch {
    return false;
  }
};
// Round 12 (r11 QA ❌2) — inside an office context (an office-launched agent: OFFICE_SESSION_ID or OFFICE_AGENT_ID)
// the workspace is pinned. Otherwise `aw ask --workspace <ws>/fake/inner` (a folder the agent wrote, with a
// .code-workspace listing outside folders and its own scripts/agent_bridge.py) widened the --project/--source
// confinement and ran agent-written bridge code. The pinned root:
//   - the office copy this code runs from (<root>/office/…, an installed workspace) → that root; an
//     OFFICE_WORKSPACE that is not the same folder (realpath) is refused
//   - the package's bundled copy (`aw ask` without office/ installed) → OFFICE_WORKSPACE, set by bin/spawn.mjs
//     for every office-launched agent (a Claude agent cannot change its env: Bash is limited to `aw ask …`; a Codex
//     shell can, but runs inside its write sandbox, which every child inherits)
// --workspace whose realpath differs from the pinned root is refused.
export const isOfficeContext = (env = process.env) => Boolean(env.OFFICE_SESSION_ID || env.OFFICE_AGENT_ID);
const realOrResolve = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const isWorkflowDir = (d) => fs.existsSync(path.join(d, 'WORKFLOW.md')) && fs.existsSync(path.join(d, 'persona'));
export const nestedWorkflowRoot = (root) => {
  for (let d = path.dirname(root), i = 0; i < 64; i++) {
    if (isWorkflowDir(d)) return d;
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
  return null;
};
export const officeInstalledAt = (root) => fs.existsSync(path.join(root, 'office', 'server.mjs')) && hasCodeWorkspace(root);
export const pinnedOfficeRoot = (override, env = process.env, codeRoot = DEFAULT_ROOT) => {
  const fromEnv = env.OFFICE_WORKSPACE ? realOrResolve(env.OFFICE_WORKSPACE) : null;
  let root = fromEnv;
  if (officeInstalledAt(codeRoot)) {
    const own = realOrResolve(codeRoot);
    if (fromEnv && fromEnv !== own) {
      throw Object.assign(new Error(`OFFICE_WORKSPACE (${env.OFFICE_WORKSPACE}) is not this office's workspace (${own}) — refused inside an office session / ไม่ใช่ workspace ของ office นี้ จึงไม่อนุญาต`), { code: 'WORKSPACE_PINNED' });
    }
    root = own;
  }
  if (!root) throw Object.assign(new Error('office session without OFFICE_WORKSPACE — refused / ไม่พบ workspace ของ office'), { code: 'WORKSPACE_PINNED' });
  // a folder inside another agents-workflow root is never an office workspace (ใต้ฝุ่น's <root>/fake/inner repro)
  if (nestedWorkflowRoot(root)) throw Object.assign(new Error(`${root} is inside another agents-workflow root — refused / อยู่ใน agents-workflow อื่น จึงไม่อนุญาต`), { code: 'WORKSPACE_PINNED' });
  if (override && realOrResolve(override) !== root) {
    throw Object.assign(new Error(`--workspace ${override} is not the office workspace (${root}) — inside an office session the workspace cannot be changed / ภายใน session ของ office เปลี่ยน workspace ไม่ได้`), { code: 'WORKSPACE_PINNED' });
  }
  return root;
};

export const requireWorkspace = (override, env = process.env) => {
  if (isOfficeContext(env)) return pinnedOfficeRoot(override, env);
  const explicit = override || env.OFFICE_WORKSPACE;
  const root = workspaceRoot(explicit);
  if (!explicit && !hasCodeWorkspace(root)) {
    throw Object.assign(new Error(`no workspace given and ${root} is not an agents-workflow workspace (no .code-workspace next to it) — pass --workspace <path> or run \`aw office\` inside a workspace`), { code: 'NO_WORKSPACE' });
  }
  return root;
};

export const ensureDir = (dir) => {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

export const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};

// temp file + rename, so readers never see half a file.
export const writeJson = (file, data) => {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, file);
};

export const randomId = (prefix = '') => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// Claude agent_type / packet role / free text → office role id.
export const roleFromText = (text) => {
  const t = String(text || '').toLowerCase();
  if (!t) return null;
  if (/โบนัส|bonus|research/.test(t)) return 'bonus';
  if (/พายุ|phayu|\bdev\b|dev[- ]lead/.test(t)) return 'phayu';
  if (/ใต้ฝุ่น|taifoon|\bqa\b|qa[- ]lead/.test(t)) return 'taifoon';
  if (/ติ่มซำ|timsum|\bux\b|\bui\b|uxui|designer/.test(t)) return 'timsum';
  if (/อั่งเปา|angpao|orchestr/.test(t)) return 'angpao';
  return null;
};

// Any safe role id passes (the roster — lib/team.mjs — decides what a role id means); junk → fallback.
export const normalizeRole = (role, fallback = 'angpao') => (typeof role === 'string' && (role === 'user' || /^[a-z0-9][a-z0-9_-]{0,63}$/.test(role)) ? role : fallback);
export const normalizeEngine = (engine, fallback = 'claude') => (ENGINES.includes(engine) ? engine : fallback);

// Office config (office/config.json) merged over defaults. User-editable; `aw upgrade` preserves it.
export const DEFAULT_CONFIG = {
  port: 4777,
  maxConcurrentChats: 3,
  roomByTask: true, // round 10: teammates move to the room that matches their task type
  roles: Object.fromEntries(ROLES.map((r) => [r, { defaultEngine: 'auto' }])), // auto = the engine that is not the caller
  // r19: "viewer" (default) = the office only shows what each cat does (command in VS Code / a terminal, watch here);
  // "console" = the legacy chat / control console (frozen)
  mode: 'viewer',
  externalIdleMinutes: 20, // r19: a VS Code / terminal session with no event for this long walks out (never ended)
  bossSeats: 4, // r19: orchestrator desks in the boss room (1–6); more open sessions overflow to the living room
};
export const OFFICE_MODES = ['viewer', 'console'];
export const loadConfig = (root) => {
  const user = readJson(officePaths(root).config, null) || readJson(path.join(CODE_DIR, 'config.json'), {}) || {};
  const roles = { ...DEFAULT_CONFIG.roles };
  // built-ins + any persona id the user pinned (roster personas default to "auto" when absent)
  const userRoles = user.roles && typeof user.roles === 'object' ? user.roles : {};
  for (const r of new Set([...ROLES, ...Object.keys(userRoles).filter((k) => /^[a-z0-9][a-z0-9_-]{0,63}$/.test(k))])) roles[r] = { defaultEngine: 'auto', ...roles[r], ...(userRoles[r] || {}) };
  const n = Number(user.maxConcurrentChats);
  return {
    ...DEFAULT_CONFIG,
    ...user,
    roles,
    maxConcurrentChats: Number.isInteger(n) && n >= 1 && n <= 8 ? n : DEFAULT_CONFIG.maxConcurrentChats,
    roomByTask: user.roomByTask !== false,
    mode: OFFICE_MODES.includes(user.mode) ? user.mode : DEFAULT_CONFIG.mode,
    externalIdleMinutes: Number(user.externalIdleMinutes) > 0 ? Math.min(24 * 60, Number(user.externalIdleMinutes)) : DEFAULT_CONFIG.externalIdleMinutes,
    bossSeats: Number.isInteger(Number(user.bossSeats)) && Number(user.bossSeats) >= 1 ? Math.min(6, Number(user.bossSeats)) : DEFAULT_CONFIG.bossSeats,
  };
};
// r19: the office mode of a workspace (office/config.json "mode"); anything unreadable → the default (viewer)
export const officeMode = (root) => {
  try {
    return loadConfig(root).mode;
  } catch {
    return DEFAULT_CONFIG.mode;
  }
};
export const isViewer = (root) => officeMode(root) === 'viewer';
// r19: does `aw persona` / `aw workspace` / `aw handoff continue` turn into a proposal card here? Only for an agent the
// office CONSOLE launched (or a bridge worker) — in viewer mode an office-launched env is just the user's own session
// tree (nobody could approve a card), so it acts exactly like outside the office. Bridge workers always propose.
export const proposesHere = (root, env = process.env) => {
  const bridge = Boolean(env.OFFICE_BRIDGE_ROLE) || Number(env.AGENT_BRIDGE_DELEGATION_DEPTH || 0) > 0;
  if (bridge) return true;
  return isOfficeContext(env) && !isViewer(root);
};

// Workspace language (th|en) — the language chosen at `aw init` / `aw upgrade`.
//  1. office/config.json "lang" (written by aw init/upgrade/office --install since 1.6)
//  2. older workspaces: English init prepends the "Response Language: English" directive to WORKFLOW.md;
//     a WORKFLOW.md without it is a Thai workspace
//  3. no WORKFLOW.md at all → en
export const LANG_DIRECTIVE = '> **Response Language: English**';
export const workspaceLang = (root, config = null) => {
  const fromCfg = (config || readJson(officePaths(root).config, {}) || {}).lang;
  if (fromCfg === 'th' || fromCfg === 'en') return fromCfg;
  try {
    return fs.readFileSync(path.join(root, 'WORKFLOW.md'), 'utf8').startsWith(LANG_DIRECTIVE) ? 'en' : 'th';
  } catch {
    return 'en';
  }
};

// Parse `--flag value`, `--flag=value`, `--bool`, repeated flags → arrays; stops at `--`.
export const parseArgs = (argv, { booleans = [], arrays = [] } = {}) => {
  const out = { _: [], rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      out.rest = argv.slice(i + 1);
      break;
    }
    if (!a.startsWith('--')) {
      out._.push(a);
      continue;
    }
    let [key, val] = a.slice(2).split(/=(.*)/s, 2);
    if (val === undefined) {
      if (booleans.includes(key)) val = true;
      else val = argv[++i];
    }
    if (arrays.includes(key)) (out[key] = out[key] || []).push(val);
    else out[key] = val;
  }
  return out;
};

// Is `child` the same as or inside `parent` (after resolving)?
export const isInside = (child, parent) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// The sibling <name>.code-workspace (first by name when there are several), or null. Round 14: one helper for the
// reader below and the writer (lib/workspace.mjs).
export const workspaceFile = (root) => {
  try {
    const parent = path.dirname(root);
    const f = fs.readdirSync(parent).filter((n) => n.endsWith('.code-workspace')).sort()[0];
    return f ? path.join(parent, f) : null;
  } catch {
    return null;
  }
};

// Folders a chat may run in: the workflow root plus the folders of the sibling .code-workspace file.
// Round 14: the file is read as JSONC (VS Code allows comments and trailing commas — a strict JSON.parse used to drop
// every folder of such a file silently).
export const workspaceInfo = (root) => {
  const folders = [{ name: path.basename(root), path: root }];
  let name = path.basename(root);
  const file = workspaceFile(root);
  try {
    if (file) {
      name = path.basename(file).replace(/\.code-workspace$/, '');
      const ws = parseJsonc(fs.readFileSync(file, 'utf8'));
      const parent = path.dirname(file);
      for (const f of ws && Array.isArray(ws.folders) ? ws.folders : []) {
        if (!f || typeof f.path !== 'string') continue;
        const abs = path.resolve(parent, f.path);
        if (fs.existsSync(abs) && !folders.some((x) => x.path === abs)) folders.push({ name: String(f.name || path.basename(abs)).slice(0, 80), path: abs });
      }
    }
  } catch {
    /* unreadable workspace file — the workflow root alone */
  }
  return { name, root, folders, file };
};

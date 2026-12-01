// Round 12 — proposals: changes an office agent may NOT make itself, shown to the user as a card and applied by the
// server only after the user approves (one time, per proposal).
//
//  type "persona"  `aw persona add|remove` run inside an office session (the CLI never writes there): the CLI saves
//                  { action, input } to .office/proposals/<id>/proposal.json and logs a `proposal` event; the server
//                  re-validates the INPUT (lib/persona.mjs) and renders the files itself — whatever else sits in that
//                  folder (.office/ is writable by agents) is ignored.
//  type "file"     an Edit/Write a protected path refused (lib/protect.mjs: office/, scripts/, interconnect/,
//                  package.json, .claude/, .codex/, .agents/, .vscode/, .mcp.json). Claude: taken from the refused tool
//                  call itself (Write content / Edit old→new applied to the current file). Any engine: the agent writes
//                  the intended file to .office/proposals/staged/<relpath> and prints `PROPOSE_FILE: <relpath>`.
//
// Safety:
//  - the content is SNAPSHOTTED in memory when the proposal is made; the card shows that snapshot (diff against the
//    current file) and approve writes exactly that snapshot — later edits to .office/ change nothing (no TOCTOU)
//  - apply refuses if the target changed since the diff was made (base hash), any folder on the way is a symlink, or
//    the target is not a regular file; writes go to a temp file in the same folder + rename
//  type "git"      round 14 (r12b QA ❌): a git dir that appeared during an agent turn with exec-capable config or hooks
//                  was QUARANTINED at once (lib/gitguard.mjs); the card shows what approving would restore. The proposal
//                  file only names { gitdir, stamp } — the files are re-read from disk, checked to be a git dir inside a
//                  writable root, fingerprinted, and approve restores exactly those (stale if they changed).
//  type "folder"   round 14 (owner request): "เพิ่ม <path> เข้า workspace" → `aw workspace add <path>` inside an office session
//                  saves { input: { path, name, mode, vscode } } like a persona proposal; the server re-validates the
//                  folder (lib/workspace.mjs: exists, not /, home, system, hidden, never the folder holding the
//                  .code-workspace …), reads its git branch with the hardened git and shows the card (name, "show in
//                  VS Code", team access read | read+write are editable). Approve = lib/workspace.mjs addWorkspaceFolder
//                  (JSONC-preserving atomic edit of the .code-workspace and/or office/config.json) — only the human, via
//                  the token-protected endpoint; agents can never write either file (protected paths).
//  - .git/ and node_modules/ are never proposable; settings / hooks / MCP / scripts / executable code are "high" risk:
//    approving needs { confirm: "high-risk" } and the UI shows a red warning
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { officePaths } from './paths.mjs';
import { appendEvent } from './events.mjs';
import { protectedPaths, isProtectedPath } from './protect.mjs';
import { validateSpec, renderPersona, writePersona, planRemove, removePersona, personaFiles, PersonaError } from './persona.mjs';
import { isGitDir, quarantinedFiles, quarantineFingerprint, restoreGitDir, STAMP_RE } from './gitguard.mjs';
import { checkFolder, planAdd, addWorkspaceFolder, errorView as folderErrorView, cleanName } from './workspace.mjs';
import { FolderError, homeDir } from './folders.mjs';
import { isRole } from './team.mjs';

export const PROPOSAL_ID_RE = /^prop_[a-f0-9]{16}$/;
export const MAX_FILE_BYTES = 256 * 1024;
const MAX_ITEMS = 100;
const MAX_JSON = 64 * 1024;
const DIFF_MAX_CELLS = 4_000_000;

export class ProposalError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const fail = (status, code, message) => {
  throw new ProposalError(status, code, message);
};

export const newProposalId = () => `prop_${crypto.randomBytes(8).toString('hex')}`;
export const proposalsDir = (root) => path.join(officePaths(root).dir, 'proposals');
export const stagedDir = (root) => path.join(proposalsDir(root), 'staged');
const sha = (s) => (s === null || s === undefined ? null : crypto.createHash('sha256').update(s).digest('hex'));

// ---- CLI side: write a persona proposal (inside an office session) ----------------------------------------------------
export const writePersonaProposal = (root, { action, input = null, id = null, by = {} }) => {
  const pid = newProposalId();
  const dir = path.join(proposalsDir(root), pid);
  fs.mkdirSync(proposalsDir(root), { recursive: true, mode: 0o700 });
  fs.mkdirSync(dir, { mode: 0o700 });
  const doc = { v: 1, id: pid, type: 'persona', action, ...(action === 'add' ? { input } : { personaId: id }), by, createdAt: new Date().toISOString() };
  fs.writeFileSync(path.join(dir, 'proposal.json'), `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  appendEvent({
    engine: by.engine, role: by.role || 'angpao', agentId: by.agentId || 'aw-persona', officeSessionId: by.sessionId,
    kind: 'proposal', summary: `persona proposal: ${action} ${action === 'add' ? input?.id : id}`,
    detail: { proposalId: pid, type: 'persona', action: 'created', op: action, target: action === 'add' ? input?.id : id, code: 'proposal_created' },
  }, root);
  return pid;
};

// ---- CLI side: a folder proposal (`aw workspace add` inside an office session) ---------------------------------------
export const sanitizeFolderInput = (input) => {
  const i = input && typeof input === 'object' ? input : {};
  return {
    path: typeof i.path === 'string' ? i.path.slice(0, 1024) : '',
    name: typeof i.name === 'string' ? i.name.slice(0, 200) : null,
    mode: i.mode === 'write' ? 'write' : 'read',
    vscode: i.vscode !== false,
  };
};
export const writeFolderProposal = (root, { input, by = {} }) => {
  const pid = newProposalId();
  const dir = path.join(proposalsDir(root), pid);
  fs.mkdirSync(proposalsDir(root), { recursive: true, mode: 0o700 });
  fs.mkdirSync(dir, { mode: 0o700 });
  const clean = sanitizeFolderInput(input);
  const doc = { v: 1, id: pid, type: 'folder', action: 'add', input: clean, by, createdAt: new Date().toISOString() };
  fs.writeFileSync(path.join(dir, 'proposal.json'), `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  appendEvent({
    engine: by.engine, role: by.role || 'angpao', agentId: by.agentId || 'aw-workspace', officeSessionId: by.sessionId,
    kind: 'proposal', summary: `folder proposal: add ${clean.path}`,
    detail: { proposalId: pid, type: 'folder', action: 'created', op: 'add', target: clean.path, code: 'proposal_created' },
  }, root);
  return pid;
};

// ---- v1.7.0: a handoff continuation (`aw handoff continue --to …` inside a STANDARD office session) ------------------
// Nothing is spawned by the agent: the user approves the card and the office starts the chat (like its own handoff
// button). Full-access turns never write one (the command acts directly there); an ending session never writes one.
export const HANDOFF_ENGINES = ['claude', 'codex'];
export const writeHandoffProposal = (root, { to, role, by = {} }) => {
  const pid = newProposalId();
  const dir = path.join(proposalsDir(root), pid);
  fs.mkdirSync(proposalsDir(root), { recursive: true, mode: 0o700 });
  fs.mkdirSync(dir, { mode: 0o700 });
  const input = { to: HANDOFF_ENGINES.includes(to) ? to : 'codex', role: typeof role === 'string' ? role.slice(0, 64) : 'angpao' };
  const doc = { v: 1, id: pid, type: 'handoff', action: 'continue', input, by, createdAt: new Date().toISOString() };
  fs.writeFileSync(path.join(dir, 'proposal.json'), `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  appendEvent({
    engine: by.engine, role: by.role || 'angpao', agentId: by.agentId || 'aw-handoff', officeSessionId: by.sessionId,
    kind: 'proposal', summary: `handoff proposal: ${input.role} → ${input.to}`,
    detail: { proposalId: pid, type: 'handoff', action: 'created', op: 'continue', target: `${input.role}@${input.to}`, code: 'proposal_created' },
  }, root);
  return pid;
};

// ---- git quarantine (server after a console turn, or office/bin/git-guard.mjs after a bridge worker) -----------------
// One proposal per quarantined git dir + a red warning ('error' event) in the timeline.
export const writeGitProposal = (root, { gitdir, stamp, finding = {}, by = {}, display = null }) => {
  const pid = newProposalId();
  const dir = path.join(proposalsDir(root), pid);
  fs.mkdirSync(proposalsDir(root), { recursive: true, mode: 0o700 });
  fs.mkdirSync(dir, { mode: 0o700 });
  const keys = [...(finding.config || []), ...(finding.worktreeConfig || [])].slice(0, 20);
  const hooks = (finding.hooks || []).slice(0, 20);
  const doc = { v: 1, id: pid, type: 'git', gitdir, stamp, keys, hooks, by, createdAt: new Date().toISOString() };
  fs.writeFileSync(path.join(dir, 'proposal.json'), `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  const shown = display || path.basename(gitdir);
  const base = { engine: by.engine, role: by.role || 'angpao', agentId: by.agentId || 'office-git-guard', officeSessionId: by.sessionId };
  appendEvent({
    ...base, kind: 'error',
    summary: `⚠ git dir quarantined: ${shown} — ${[...keys, ...hooks.map((h) => `hooks/${h}`)].slice(0, 4).join(', ')}`,
    detail: { code: 'git_quarantined', severity: 'red', proposalId: pid, gitdir: shown, keys, hooks },
  }, root);
  appendEvent({
    ...base, kind: 'proposal', summary: `git proposal created: ${shown}`,
    detail: { proposalId: pid, type: 'git', action: 'created', op: 'restore', target: shown, code: 'proposal_created', risk: 'high' },
  }, root);
  return pid;
};

// ---- diff -----------------------------------------------------------------------------------------------------------
// Unified diff of two texts (line LCS; a huge pair falls back to "replace everything"). → { text, added, removed }
export const unifiedDiff = (before, after, { context = 3, aName = 'current', bName = 'proposed' } = {}) => {
  const a = before === null || before === undefined ? [] : String(before).split('\n');
  const b = after === null || after === undefined ? [] : String(after).split('\n');
  if (a.length && a[a.length - 1] === '') a.pop();
  if (b.length && b[b.length - 1] === '') b.pop();
  let ops = [];
  if ((a.length + 1) * (b.length + 1) > DIFF_MAX_CELLS) {
    ops = [...a.map((t) => ['-', t]), ...b.map((t) => ['+', t])];
  } else {
    const n = a.length;
    const m = b.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        ops.push([' ', a[i]]);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) ops.push(['-', a[i++]]);
      else ops.push(['+', b[j++]]);
    }
    while (i < n) ops.push(['-', a[i++]]);
    while (j < m) ops.push(['+', b[j++]]);
  }
  const added = ops.filter((o) => o[0] === '+').length;
  const removed = ops.filter((o) => o[0] === '-').length;
  // hunks
  const out = [`--- ${before === null ? '/dev/null' : `a/${aName}`}`, `+++ ${after === null ? '/dev/null' : `b/${bName}`}`];
  const changed = ops.map((o, k) => (o[0] !== ' ' ? k : -1)).filter((k) => k >= 0);
  let k = 0;
  while (k < changed.length) {
    let start = Math.max(0, changed[k] - context);
    let end = Math.min(ops.length, changed[k] + context + 1);
    while (k + 1 < changed.length && changed[k + 1] - context <= end) {
      k++;
      end = Math.min(ops.length, changed[k] + context + 1);
    }
    let aStart = 1;
    let bStart = 1;
    for (let x = 0; x < start; x++) {
      if (ops[x][0] !== '+') aStart++;
      if (ops[x][0] !== '-') bStart++;
    }
    const slice = ops.slice(start, end);
    const aLen = slice.filter((o) => o[0] !== '+').length;
    const bLen = slice.filter((o) => o[0] !== '-').length;
    out.push(`@@ -${aLen ? aStart : aStart - 1},${aLen} +${bLen ? bStart : bStart - 1},${bLen} @@`);
    for (const [op, t] of slice) out.push(`${op}${t}`);
    k++;
    start = end;
  }
  return { text: `${out.join('\n')}\n`, added, removed };
};

// ---- risk -----------------------------------------------------------------------------------------------------------
const SETTINGS_RISKY = ['hooks', 'statusLine', 'permissions', 'env', 'apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'otelHeadersHelper', 'mcpServers', 'enabledMcpjsonServers', 'enableAllProjectMcpServers', 'disableAllHooks', 'forceLoginMethod', 'model'];
const parseJson = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
};
// rel = path relative to its write root, "/"-separated. → { level: "normal" | "high", reasons: [code] }
export const assessRisk = (rel, before, after) => {
  const reasons = [];
  const full = rel.toLowerCase();
  // round 13: a config name nested in a project (projects/app/.claude/settings.json) is judged like a top-level one
  const r = full.replace(/^(?:.*\/)?(?=(?:\.claude|\.codex|\.agents|\.vscode)\/|\.mcp\.json$)/, '');
  if (/^\.claude\/settings(\.local)?\.json$/.test(r)) {
    const o = parseJson(before ?? '{}');
    const n = parseJson(after ?? '{}');
    if (!n || typeof n !== 'object') reasons.push('settings_unreadable');
    else {
      for (const key of SETTINGS_RISKY) if (JSON.stringify(o?.[key]) !== JSON.stringify(n[key])) reasons.push(key === 'hooks' || key === 'disableAllHooks' ? 'hooks' : key === 'statusLine' ? 'statusline' : key === 'permissions' ? 'permissions' : /mcp/i.test(key) ? 'mcp' : 'settings');
    }
    if (!reasons.length) reasons.push('settings'); // any settings change is high risk; specific keys name the reason
  }
  if (r === '.mcp.json' || /^\.codex\//.test(r)) reasons.push('mcp_or_codex_config');
  // round 13: a persona body is that teammate's system prompt (stored prompt) — the user reads it before approving
  if (/^persona\//.test(full)) reasons.push('persona_prompt');
  if (/^\.vscode\/(tasks|launch|settings)\.json$/.test(r)) reasons.push('editor_tasks');
  if (/^office\/(hooks|bin|lib)\//.test(full) || full === 'office/server.mjs' || /^scripts\//.test(full)) reasons.push('executable_code');
  if (full === 'office/config.json') {
    const o = parseJson(before ?? '{}') || {};
    const n = parseJson(after ?? '{}');
    if (!n || JSON.stringify(o.extraFolders) !== JSON.stringify(n.extraFolders) || o.codexTmpWritable !== n.codexTmpWritable) reasons.push('folder_grants');
  }
  if (full === 'package.json') {
    const o = parseJson(before ?? '{}') || {};
    const n = parseJson(after ?? '{}');
    if (!n || JSON.stringify(o.scripts) !== JSON.stringify(n.scripts) || JSON.stringify(o.bin) !== JSON.stringify(n.bin)) reasons.push('package_scripts');
  }
  if (/^\.(claude|agents)\/agents\/[^/]+\.md$/.test(r) && /^(hooks|mcpServers|permissionMode)\s*:/m.test(after || '')) reasons.push('agent_hooks');
  if (/^\.(claude|agents)\/skills\//.test(r) && (/^allowed-tools\s*:/m.test(after || '') || /\.(sh|py|js|mjs|cjs|ts|rb|pl|ps1|bat|cmd)$/.test(r))) reasons.push('skill_tools');
  if (/\.(sh|bash|zsh|py|js|mjs|cjs|ps1|bat|cmd)$/.test(full) && !reasons.includes('executable_code')) reasons.push('executable_code');
  return { level: reasons.length ? 'high' : 'normal', reasons: [...new Set(reasons)] };
};

// ---- target checks ----------------------------------------------------------------------------------------------------
const lstat = (p) => {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
};
const realOr = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
// realpath of the deepest existing ancestor + the missing rest (macOS /tmp → /private/tmp, new files)
const realParent = (abs) => {
  const rest = [];
  let cur = abs;
  for (let i = 0; i < 128; i++) {
    if (lstat(cur)) {
      const st = lstat(cur);
      // a symlink AT the target is kept as is (checkChain refuses it); folders above are resolved
      const real = st.isSymbolicLink() && !rest.length ? path.join(realOr(path.dirname(cur)), path.basename(cur)) : realOr(cur);
      return path.join(real, ...rest.reverse());
    }
    rest.push(path.basename(cur));
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return abs;
};
const inside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// Every existing folder between base and the file must be a plain folder; the file itself regular or missing.
const checkChain = (base, abs) => {
  const rel = path.relative(base, abs);
  const parts = rel.split(path.sep);
  let cur = base;
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i]);
    const st = lstat(cur);
    if (!st) return; // the rest will be created
    if (st.isSymbolicLink()) fail(400, 'unsafe_path', `${path.relative(base, cur)} is a symlink — not proposable`);
    if (i < parts.length - 1 && !st.isDirectory()) fail(400, 'unsafe_path', `${path.relative(base, cur)} is not a folder`);
    if (i === parts.length - 1 && !st.isFile()) fail(400, 'unsafe_path', `${rel} is not a regular file`);
  }
};

const readText = (abs) => {
  const st = lstat(abs);
  if (!st) return null;
  if (!st.isFile()) fail(400, 'unsafe_path', 'target is not a regular file');
  if (st.size > MAX_FILE_BYTES) fail(413, 'too_big', `the current file is larger than ${MAX_FILE_BYTES / 1024} KB`);
  const fd = fs.openSync(abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
};

const checkContent = (content) => {
  if (typeof content !== 'string') fail(400, 'bad_content', 'proposed content must be text');
  if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) fail(413, 'too_big', `proposed content is larger than ${MAX_FILE_BYTES / 1024} KB`);
  if (content.includes('\u0000')) fail(400, 'bad_content', 'proposed content is binary');
  return content;
};

// Claude's refused Edit / MultiEdit / Write → the full intended content (null when it cannot be reconstructed).
export const intendedContent = (tool, input = {}, before) => {
  if (tool === 'Write') return typeof input.content === 'string' ? input.content : null;
  const edits = tool === 'Edit' ? [input] : tool === 'MultiEdit' && Array.isArray(input.edits) ? input.edits : null;
  if (!edits || before === null) return null;
  let text = before;
  for (const e of edits) {
    if (!e || typeof e.old_string !== 'string' || typeof e.new_string !== 'string' || !e.old_string) return null;
    if (!text.includes(e.old_string)) return null;
    text = e.replace_all ? text.split(e.old_string).join(e.new_string) : text.replace(e.old_string, () => e.new_string);
  }
  return text;
};

// ---- the store (server) -----------------------------------------------------------------------------------------------
// writeRoots() → current writable roots (workspace folders + write-mode extras). onChange(p, what) after every change.
export const createProposalStore = ({ root: rootIn, writeRoots: rootsIn = null, onChange = () => {}, log = true, home = homeDir() } = {}) => {
  const items = new Map();
  const root = realOr(rootIn);
  const writeRoots = () => (rootsIn ? rootsIn() : [root]).map(realOr);

  const protectedList = () => protectedPaths(root, writeRoots());
  const rootOf = (abs) => [root, ...writeRoots()].filter((r) => inside(abs, r)).sort((x, y) => y.length - x.length)[0] || null;
  const displayRel = (abs) => {
    if (inside(abs, root)) return path.relative(root, abs).split(path.sep).join('/');
    const r = rootOf(abs);
    return r ? `${path.basename(r)}/${path.relative(r, abs).split(path.sep).join('/')}` : abs;
  };

  const event = (p, action, extra = {}) => {
    if (!log) return;
    try {
      appendEvent({
        engine: p.by.engine, role: 'user', agentId: 'office-proposals', officeSessionId: p.by.sessionId,
        kind: 'proposal', summary: `${p.type} proposal ${action}: ${p.target}`,
        detail: { proposalId: p.id, type: p.type, action, op: p.action, target: p.target, risk: p.risk.level, byRole: p.by.role || null, code: `proposal_${action}`, ...extra },
      }, root);
    } catch {
      /* timeline is best-effort */
    }
  };

  const trim = () => {
    if (items.size <= MAX_ITEMS) return;
    for (const [id, p] of items) {
      if (items.size <= MAX_ITEMS) break;
      if (p.status !== 'pending') items.delete(id);
    }
    while (items.size > MAX_ITEMS) items.delete(items.keys().next().value);
  };
  const add = (p) => {
    items.set(p.id, p);
    trim();
    onChange(p, 'created');
    return p;
  };

  // persona: (re)build the snapshot from the validated input
  const buildPersona = (p) => {
    if (p.action === 'add') {
      const spec = validateSpec(root, p.input);
      p.spec = spec;
      p.target = spec.id;
      p.files = renderPersona(spec).map((f) => ({ rel: f.rel, op: 'create', before: null, after: f.content, baseHash: null }));
    } else {
      const plan = planRemove(root, p.personaId);
      p.target = plan.id;
      p.files = plan.files.map((f) => ({ rel: f.rel, op: 'delete', before: f.content, after: null, baseHash: sha(f.content) }));
    }
    p.risk = { level: 'normal', reasons: [] };
  };

  const fromPersonaDisk = (pid) => {
    if (!PROPOSAL_ID_RE.test(pid) || items.has(pid)) return items.get(pid) || null;
    const dir = path.join(proposalsDir(root), pid);
    const file = path.join(dir, 'proposal.json');
    const st = lstat(file);
    const dst = lstat(dir);
    if (!st || !st.isFile() || !dst || !dst.isDirectory() || st.size > MAX_JSON) return null;
    let doc;
    try {
      doc = JSON.parse(readText(file));
    } catch {
      return null;
    }
    const by = doc && doc.by && typeof doc.by === 'object' ? doc.by : {};
    if (doc && doc.type === 'git') return add(gitFromDoc(pid, doc, by));
    if (doc && doc.type === 'folder') return add(folderFromDoc(pid, doc, by));
    if (doc && doc.type === 'handoff') return add(handoffFromDoc(pid, doc, by));
    if (!doc || doc.type !== 'persona' || !['add', 'remove'].includes(doc.action)) return null;
    const p = {
      id: pid, type: 'persona', action: doc.action, status: 'pending', source: 'cli',
      createdAt: typeof doc.createdAt === 'string' ? doc.createdAt.slice(0, 40) : new Date().toISOString(), resolvedAt: null,
      by: { sessionId: typeof by.sessionId === 'string' ? by.sessionId.slice(0, 64) : null, agentId: typeof by.agentId === 'string' ? by.agentId.slice(0, 120) : null, role: typeof by.role === 'string' ? by.role.slice(0, 64) : null, engine: by.engine === 'codex' ? 'codex' : 'claude' },
      input: doc.action === 'add' ? sanitizeInput(doc.input) : null, personaId: doc.action === 'remove' ? String(doc.personaId || '') : null,
      target: doc.action === 'add' ? String(doc.input?.id || '') : String(doc.personaId || ''), files: [], risk: { level: 'normal', reasons: [] }, error: null,
    };
    try {
      buildPersona(p);
    } catch (err) {
      p.status = 'invalid';
      p.error = errorInfo(err);
    }
    return add(p);
  };

  // git quarantine: everything re-derived from disk (the doc is agent-writable: it only NAMES a git dir + stamp)
  const buildGit = (p) => {
    const gd = realOr(String(p.gitdir || ''));
    if (!STAMP_RE.test(String(p.stamp || ''))) fail(400, 'bad_stamp', 'bad quarantine stamp');
    if (!writeRoots().some((r) => inside(gd, r))) fail(400, 'outside', 'the git dir is outside the writable folders');
    if (!isGitDir(gd)) fail(400, 'not_git', 'not a git dir');
    const files = quarantinedFiles(gd, p.stamp);
    if (!files.length) fail(409, 'stale', 'nothing is quarantined under this stamp any more');
    p.gitdir = gd;
    p.fingerprint = quarantineFingerprint(files);
    p.target = displayRel(gd);
    let current = '';
    try {
      current = fs.readFileSync(path.join(gd, 'config'), 'utf8').slice(0, MAX_FILE_BYTES);
    } catch {
      current = '';
    }
    const before = files.map((f) => `### ${f.rel}\n${f.rel === 'config' ? current : '(quarantined — not active)'}`).join('\n');
    const after = files.map((f) => `### ${f.rel}\n${f.text}`).join('\n');
    p.files = [{ rel: p.target, op: 'modify', before, after, baseHash: sha(p.fingerprint) }];
    const reasons = [];
    if (files.some((f) => /^config/.test(f.rel))) reasons.push('git_exec_config');
    if (files.some((f) => /^hooks/.test(f.rel))) reasons.push('git_hooks');
    p.risk = { level: 'high', reasons };
    p.reason = 'a git folder appeared during an agent turn with settings or hooks that run commands — it was quarantined; approve ONLY if you made it yourself';
  };
  const gitFromDoc = (pid, doc, by) => {
    const p = {
      id: pid, type: 'git', action: 'restore', status: 'pending', source: 'cli',
      createdAt: typeof doc.createdAt === 'string' ? doc.createdAt.slice(0, 40) : new Date().toISOString(), resolvedAt: null,
      by: { sessionId: typeof by.sessionId === 'string' ? by.sessionId.slice(0, 64) : null, chatId: typeof by.chatId === 'string' ? by.chatId.slice(0, 64) : null, agentId: typeof by.agentId === 'string' ? by.agentId.slice(0, 120) : null, role: typeof by.role === 'string' ? by.role.slice(0, 64) : null, engine: by.engine === 'codex' ? 'codex' : 'claude' },
      gitdir: String(doc.gitdir || ''), stamp: String(doc.stamp || ''), target: path.basename(String(doc.gitdir || '')), files: [], risk: { level: 'high', reasons: ['git_exec_config'] }, error: null,
    };
    try {
      buildGit(p);
    } catch (err) {
      p.status = 'invalid';
      p.error = errorInfo(err);
    }
    return p;
  };

  // folder: everything re-derived from the (sanitized) input — the doc in .office/ is agent-writable
  const buildFolder = (p) => {
    const i = p.input;
    if (!i.path || !(i.path.startsWith('~') || path.isAbsolute(i.path))) fail(400, 'bad_path', 'the folder path must be absolute or start with ~/');
    const c = checkFolder(root, i.path, { home, base: path.sep });
    p.target = c.display || i.path;
    const name = (() => {
      try {
        return cleanName(i.name, c.suggestedName);
      } catch {
        return c.suggestedName;
      }
    })();
    p.folder = { path: c.path, display: c.display, exists: c.exists, isDir: c.isDir, git: c.git, suggestedName: c.suggestedName, name, vscode: i.vscode, mode: i.mode, listed: c.listed, workspaceFile: null };
    p.risk = { level: 'normal', reasons: i.mode === 'write' ? ['folder_write'] : [] };
    p.files = [];
    if (!c.ok) {
      const e = new ProposalError(400, c.error.code, c.error.message);
      e.th = c.error.th;
      throw e;
    }
    if (i.vscode) {
      let plan;
      try {
        plan = planAdd(root, { path: c.path, name: i.name, vscode: true }, { home, base: path.sep });
      } catch (err) {
        const e = new ProposalError(err.status || 400, err.code || 'invalid', err.message);
        e.th = err.th;
        throw e;
      }
      p.folder.workspaceFile = path.basename(plan.file);
      p.folder.storedPath = plan.entry.path;
      p.files = [{ rel: path.basename(plan.file), op: 'modify', before: plan.before, after: plan.after, baseHash: sha(plan.before) }];
    }
  };
  const folderFromDoc = (pid, doc, by) => {
    const p = {
      id: pid, type: 'folder', action: 'add', status: 'pending', source: 'cli',
      createdAt: typeof doc.createdAt === 'string' ? doc.createdAt.slice(0, 40) : new Date().toISOString(), resolvedAt: null,
      by: { sessionId: typeof by.sessionId === 'string' ? by.sessionId.slice(0, 64) : null, chatId: typeof by.chatId === 'string' ? by.chatId.slice(0, 64) : null, agentId: typeof by.agentId === 'string' ? by.agentId.slice(0, 120) : null, role: typeof by.role === 'string' ? by.role.slice(0, 64) : null, engine: by.engine === 'codex' ? 'codex' : 'claude' },
      input: sanitizeFolderInput(doc.input), target: '', files: [], risk: { level: 'normal', reasons: [] }, error: null,
    };
    try {
      buildFolder(p);
    } catch (err) {
      p.status = 'invalid';
      p.error = errorInfo(err);
    }
    return p;
  };

  // handoff: re-validated from the (agent-writable) doc — only an engine name and a known role ever leave it
  const handoffFromDoc = (pid, doc, by) => {
    const i = doc.input && typeof doc.input === 'object' ? doc.input : {};
    const p = {
      id: pid, type: 'handoff', action: 'continue', status: 'pending', source: 'cli',
      createdAt: typeof doc.createdAt === 'string' ? doc.createdAt.slice(0, 40) : new Date().toISOString(), resolvedAt: null,
      by: { sessionId: typeof by.sessionId === 'string' ? by.sessionId.slice(0, 64) : null, chatId: typeof by.chatId === 'string' ? by.chatId.slice(0, 64) : null, agentId: typeof by.agentId === 'string' ? by.agentId.slice(0, 120) : null, role: typeof by.role === 'string' ? by.role.slice(0, 64) : null, engine: by.engine === 'codex' ? 'codex' : 'claude' },
      handoff: { to: String(i.to || ''), role: String(i.role || '') }, target: '', files: [], risk: { level: 'normal', reasons: [] }, error: null,
    };
    p.target = `${p.handoff.role}@${p.handoff.to}`;
    if (!HANDOFF_ENGINES.includes(p.handoff.to) || !isRole(root, p.handoff.role)) {
      p.status = 'invalid';
      p.error = { code: 'bad_handoff', message: 'unknown engine or role' };
    }
    return p;
  };

  // pending persona proposals left on disk (server restart)
  const scan = () => {
    let names = [];
    try {
      names = fs.readdirSync(proposalsDir(root)).filter((n) => PROPOSAL_ID_RE.test(n)).sort();
    } catch {
      return;
    }
    for (const n of names.slice(-50)) fromPersonaDisk(n);
  };

  // a protected-path write → file proposal (content snapshotted now)
  const fromWrite = ({ abs, content = null, tool = 'Write', input = null, by = {}, source = 'claude_denied' }) => {
    const target = realParent(path.resolve(String(abs || '')));
    const base = rootOf(target);
    if (!base) fail(400, 'outside', 'the file is outside the writable folders');
    const prot = protectedList();
    if (!isProtectedPath(target, prot, writeRoots())) fail(400, 'not_protected', 'not a protected path — the agent can write it directly');
    const rel = path.relative(base, target).split(path.sep).join('/');
    if (/(^|\/)\.git(\/|$)|^node_modules(\/|$)/.test(rel)) fail(400, 'not_proposable', `${rel}: .git/ and node_modules/ cannot be changed through the office`);
    checkChain(base, target);
    const before = readText(target);
    const after = checkContent(content !== null ? content : intendedContent(tool, input || {}, before));
    if (after === null) fail(400, 'no_content', 'could not work out the intended content');
    if (before === after) fail(400, 'no_change', 'the proposed content equals the current file');
    // one pending proposal per file: a newer one replaces the older
    for (const p of items.values()) if (p.status === 'pending' && p.type === 'file' && p.abs === target) {
      p.status = 'superseded';
      p.resolvedAt = new Date().toISOString();
      onChange(p, 'superseded');
    }
    const p = {
      id: newProposalId(), type: 'file', action: before === null ? 'create' : 'modify', status: 'pending', source,
      createdAt: new Date().toISOString(), resolvedAt: null,
      by: { sessionId: by.sessionId || null, chatId: by.chatId || null, agentId: by.agentId || null, role: by.role || null, engine: by.engine === 'codex' ? 'codex' : 'claude', tool },
      abs: target, base, target: displayRel(target),
      files: [{ rel: displayRel(target), op: before === null ? 'create' : 'modify', before, after, baseHash: sha(before) }],
      risk: assessRisk(rel, before, after), error: null,
    };
    add(p);
    event(p, 'created');
    return p;
  };

  // PROPOSE_FILE: <relpath> — the agent wrote the intended file under .office/proposals/staged/<relpath>
  const fromStaged = (relRaw, by = {}) => {
    const rel = String(relRaw || '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (!rel || rel.startsWith('/') || rel.split('/').some((s) => s === '..' || s === '') || rel.length > 400) fail(400, 'bad_path', 'PROPOSE_FILE needs a relative path inside the workspace');
    const sdir = stagedDir(root);
    const staged = path.join(sdir, ...rel.split('/'));
    checkChain(path.dirname(sdir), staged); // proposals/staged/... has no symlinks
    const st = lstat(staged);
    if (!st || !st.isFile()) fail(404, 'no_staged', `write the intended file to .office/proposals/staged/${rel} first`);
    const content = readText(staged);
    const p = fromWrite({ abs: path.join(root, ...rel.split('/')), content, tool: 'staged', by, source: 'staged' });
    fs.rmSync(staged, { force: true });
    return p;
  };

  // file entries are replaced (never mutated) when a proposal changes, so the diff is cached per entry
  const diffs = new WeakMap();
  const diffOf = (f) => {
    if (!diffs.has(f)) diffs.set(f, unifiedDiff(f.before, f.after, { aName: f.rel, bName: f.rel }));
    return diffs.get(f);
  };
  const summary = (p) => ({
    id: p.id, type: p.type, action: p.action, status: p.status, source: p.source, createdAt: p.createdAt, resolvedAt: p.resolvedAt,
    by: p.by, target: p.target, risk: p.risk, error: p.error, ...(p.reason ? { reason: p.reason } : {}),
    ...(p.type === 'persona' && p.spec ? { persona: personaView(p.spec) } : {}),
    ...(p.type === 'folder' && p.folder ? { folder: p.folder } : {}),
    ...(p.type === 'handoff' ? { handoff: p.handoff } : {}),
    files: p.files.map((f) => {
      const d = diffOf(f);
      return { rel: f.rel, op: f.op, added: d.added, removed: d.removed };
    }),
  });
  const full = (p) => ({
    ...summary(p),
    files: p.files.map((f) => {
      const d = diffOf(f);
      return { rel: f.rel, op: f.op, added: d.added, removed: d.removed, diff: d.text, before: f.before, after: f.after };
    }),
  });

  const get = (id) => {
    const p = items.get(id);
    if (!p) fail(404, 'unknown_proposal', 'unknown or expired proposal');
    return p;
  };
  const finish = (p, status, extra = {}) => {
    p.status = status;
    p.resolvedAt = new Date().toISOString();
    Object.assign(p, extra);
    if ((p.type === 'persona' || p.type === 'git' || p.type === 'folder' || p.type === 'handoff') && p.source === 'cli') fs.rmSync(path.join(proposalsDir(root), p.id), { recursive: true, force: true });
    onChange(p, status);
  };

  // PATCH: "แก้ไข" on a persona card — merge new fields into the input and rebuild the preview
  const edit = (id, changes) => {
    const p = get(id);
    if (p.status !== 'pending' && p.status !== 'invalid') fail(409, 'resolved', `this proposal is already ${p.status}`);
    if (p.type === 'folder') return editFolder(p, changes);
    if (p.type !== 'persona' || p.action !== 'add') fail(400, 'not_editable', 'only a new-persona or folder proposal can be edited');
    const next = { ...p.input, ...sanitizeInput(changes || {}) };
    next.id = p.input.id && changes?.id === undefined ? p.input.id : next.id;
    const prev = { input: p.input, spec: p.spec, files: p.files, target: p.target };
    p.input = next;
    try {
      buildPersona(p);
      p.status = 'pending';
      p.error = null;
    } catch (err) {
      Object.assign(p, prev);
      throw err;
    }
    event(p, 'edited');
    onChange(p, 'edited');
    return p;
  };

  // "name", "แสดงใน VS Code" and team access on a folder card. The path itself is not editable (ask the agent again).
  const editFolder = (p, changes = {}) => {
    const c = changes && typeof changes === 'object' ? changes : {};
    const prev = { input: p.input, folder: p.folder, files: p.files, risk: p.risk, target: p.target };
    const next = { ...p.input };
    if ('name' in c) next.name = typeof c.name === 'string' ? c.name.slice(0, 200) : null;
    if ('vscode' in c) next.vscode = c.vscode !== false;
    if ('mode' in c) {
      if (c.mode !== 'read' && c.mode !== 'write') fail(400, 'bad_mode', 'mode must be read or write');
      next.mode = c.mode;
    }
    if (typeof next.name === 'string' && next.name.trim()) {
      try {
        cleanName(next.name, '');
      } catch (err) {
        const e = new ProposalError(400, err.code, err.message);
        e.th = err.th;
        throw e;
      }
    }
    p.input = next;
    try {
      buildFolder(p);
      p.status = 'pending';
      p.error = null;
    } catch (err) {
      if (p.status === 'invalid') {
        p.error = errorInfo(err); // still invalid (e.g. the folder is gone) — keep the edit, show why
      } else {
        Object.assign(p, prev);
        throw err;
      }
    }
    event(p, 'edited');
    onChange(p, 'edited');
    return p;
  };

  const applyFile = (p) => {
    const f = p.files[0];
    checkChain(p.base, p.abs);
    const now = readText(p.abs);
    if (sha(now) !== f.baseHash) {
      finish(p, 'stale', { error: { code: 'stale', message: 'the file changed after this proposal was made — ask the agent again' } });
      fail(409, 'stale', 'the file changed after this proposal was made — ask the agent again');
    }
    const dir = path.dirname(p.abs);
    // create missing folders one by one (no symlinks on the way — checked above)
    fs.mkdirSync(dir, { recursive: true });
    if (fs.realpathSync(dir) !== dir || !inside(dir, p.base)) fail(400, 'unsafe_path', 'a folder on the way is a symlink');
    const mode = lstat(p.abs)?.mode & 0o777 || 0o644;
    const tmp = path.join(dir, `.${path.basename(p.abs)}.office-${crypto.randomBytes(4).toString('hex')}.tmp`);
    fs.writeFileSync(tmp, f.after, { flag: 'wx', mode });
    fs.renameSync(tmp, p.abs);
    return [f.rel];
  };

  // decision: approve | deny. confirm: "high-risk" is required for a high-risk proposal. changes: persona edits.
  const resolve = (id, { decision, confirm = null, changes = null } = {}) => {
    const p = get(id);
    if (!['approve', 'deny'].includes(decision)) fail(400, 'bad_decision', 'decision must be approve or deny');
    if (p.status !== 'pending' && !(p.status === 'invalid' && (decision === 'deny' || changes))) fail(409, 'resolved', `this proposal is already ${p.status}`);
    if (decision === 'deny') {
      finish(p, 'denied');
      event(p, 'denied');
      return { proposal: summary(p), applied: [] };
    }
    if (changes && Object.keys(changes).length) edit(id, changes);
    if (p.status !== 'pending') fail(400, 'invalid', p.error?.message || 'the proposal is not valid');
    if (p.risk.level === 'high' && confirm !== 'high-risk') fail(428, 'confirm_high_risk', `high-risk change (${p.risk.reasons.join(', ')}) — approve again with confirm: "high-risk"`);
    let applied = [];
    try {
      if (p.type === 'persona') {
        buildPersona(p); // re-validate right before writing (ids / names may have been taken meanwhile)
        applied = p.action === 'add' ? writePersona(root, p.files.map((f) => ({ rel: f.rel, content: f.after })), p.spec.id) : removePersona(root, { id: p.target, files: p.files });
      } else if (p.type === 'git') {
        try {
          applied = restoreGitDir(p.gitdir, p.stamp, p.fingerprint).map((r) => `${p.target}/${r.split(path.sep).join('/')}`);
        } catch (err) {
          if (err.code !== 'stale') throw err;
          finish(p, 'stale', { error: { code: 'stale', message: err.message } });
          fail(409, 'stale', err.message);
        }
      } else if (p.type === 'folder') {
        // final2 ⚠️: the diff on the card was made from the .code-workspace as it was then — if the file changed since,
        // the card no longer shows what would be written: stale (ask again / edit the card to rebuild the diff)
        const shownHash = (p.files || []).find((f) => f.op === 'modify')?.baseHash || null;
        buildFolder(p); // re-validate right before writing (the folder or the .code-workspace may have changed)
        const nowHash = (p.files || []).find((f) => f.op === 'modify')?.baseHash || null;
        if (shownHash && nowHash !== shownHash) {
          finish(p, 'stale', { error: { code: 'stale', message: 'the .code-workspace file changed after this card was made — ask the agent again', th: 'ไฟล์ .code-workspace ถูกแก้หลังสร้างการ์ดนี้ — ให้แมวขอใหม่อีกครั้ง' } });
          fail(409, 'stale', 'the .code-workspace file changed after this card was made — ask the agent again');
        }
        try {
          const r = addWorkspaceFolder(root, { path: p.folder.path, name: p.folder.name, mode: p.input.mode, vscode: p.input.vscode }, { home, base: path.sep });
          applied = [...(p.input.vscode ? [p.folder.workspaceFile] : []), ...(p.input.mode === 'read' && p.input.vscode ? ['office/config.json (workspaceReadOnly)'] : []), ...(!p.input.vscode ? ['office/config.json (extraFolders)'] : [])];
          p.folder = { ...p.folder, applied: r.added };
        } catch (err) {
          if (err instanceof FolderError && err.code === 'stale') {
            finish(p, 'stale', { error: folderErrorView(err) });
            fail(409, 'stale', err.message);
          }
          if (err instanceof FolderError) {
            const e = new ProposalError(err.status || 400, err.code, err.message);
            e.th = err.th;
            throw e;
          }
          throw err;
        }
      } else if (p.type === 'handoff') {
        applied = []; // the server starts the chat after the approval (POST /api/proposals/:id)
      } else applied = applyFile(p);
    } catch (err) {
      if (err instanceof ProposalError && err.code === 'stale') throw err;
      const info = errorInfo(err);
      if (p.status === 'pending') {
        p.error = info;
        onChange(p, 'error');
      }
      event(p, 'failed', { error: info.code });
      throw err instanceof ProposalError || err instanceof PersonaError ? err : new ProposalError(500, 'apply_failed', info.message);
    }
    finish(p, 'applied', { applied });
    event(p, 'applied', p.type === 'persona' ? { personaId: p.target } : {});
    return { proposal: summary(p), applied };
  };

  const list = ({ all = false } = {}) => [...items.values()].filter((p) => all || p.status === 'pending' || p.status === 'invalid').sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).map(summary);

  return { fromPersonaDisk, fromWrite, fromStaged, scan, edit, resolve, list, get: (id) => full(get(id)), summary: (id) => summary(get(id)), pending: () => [...items.values()].filter((p) => p.status === 'pending').length };
};

const INPUT_KEYS = ['id', 'name', 'nameEn', 'role', 'room', 'permissions', 'sprite', 'accessory', 'fur', 'description', 'body'];
// keep only known keys with string values (everything is re-validated by validateSpec)
export const sanitizeInput = (input) => {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const k of INPUT_KEYS) {
    const v = input[k] ?? (k === 'nameEn' ? input.name_en : undefined);
    if (typeof v === 'string') out[k] = v.slice(0, k === 'body' ? 20000 : 400);
  }
  return out;
};

export const personaView = (s) => ({ id: s.id, name: s.name, nameEn: s.nameEn, role: s.role, room: s.room, permissions: s.permissions, sprite: s.sprite, accessory: s.accessory, fur: s.fur, description: s.description, agentName: s.agentName, files: personaFiles(s.id) });

const errorInfo = (err) => ({ code: err?.code || 'error', message: String(err?.message || err).slice(0, 300), ...(err?.th ? { th: err.th } : {}) });

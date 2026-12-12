// Round 11 — file access for agents the office launches (console chats, spawn):
// they may READ and WRITE only inside the allowed roots:
//   - the workspace folders (workflow root + the folders of the sibling .code-workspace file), read + write
//   - office/config.json "extraFolders": [{ "path": "~/Downloads", "mode": "read" | "write" }]
//     added by the user (aw office --allow <path> [--read|--write], the console Settings panel, or by
//     approving an access-request card). ~ is expanded, the path is realpath'd, it must exist and be a folder,
//     and it is never "/", the home folder itself, an ancestor of home, a hidden folder in home (~/.ssh,
//     ~/.aws, …) or a system folder.
// Enforcement (verified on the installed CLIs, see office/README.md "Allowed folders"):
//   Claude: Read(//<root>/**) for every readable root (Glob/Grep follow the Read rules), Edit/Write(//<root>/**)
//           for every writable root, --permission-mode dontAsk → everything else is denied.
//   Codex:  a permissions profile (lib/protect.mjs): write only in the writable roots, protected paths read-only.
//           Codex can still READ anywhere on disk — reads are not enforced there.
//   Both:   round 12 — office/, scripts/, interconnect/, .claude/, .codex/, .agents/, .git/, .vscode/ … are never
//           writable for an agent, even inside a writable root (lib/protect.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { officePaths, readJson, writeJson, workspaceInfo, workspaceFile, isInside, loadConfig } from './paths.mjs';

export const FOLDER_MODES = ['read', 'write'];
export const MAX_EXTRA_FOLDERS = 20;

export class FolderError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const realOr = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

export const homeDir = (env = process.env) => realOr(env.HOME || env.USERPROFILE || os.homedir()) || os.homedir();

// "~/x" → "<home>/x"; relative paths resolve against `base` (cwd for the CLI).
export const expandPath = (input, { home = homeDir(), base = process.cwd() } = {}) => {
  const s = String(input || '').trim();
  if (s === '~') return home;
  if (s.startsWith('~/') || s.startsWith('~\\')) return path.join(home, s.slice(2));
  return path.resolve(base, s);
};

// "<home>/Downloads" → "~/Downloads" (display only).
export const displayPath = (abs, home = homeDir()) => {
  if (!abs) return '';
  if (abs === home) return '~';
  return isInside(abs, home) ? `~/${path.relative(home, abs).split(path.sep).join('/')}` : abs.split(path.sep).join('/');
};

// System folders: the folder itself and everything below it is refused.
const SYSTEM_TREES = ['/etc', '/bin', '/sbin', '/usr', '/System', '/Library', '/dev', '/proc', '/sys', '/boot', '/private/etc', '/Applications', '/cores'];
// Refused as exact folders only (their children are normal places: /tmp/x, /Volumes/disk, /opt/data…)
const SYSTEM_EXACT = ['/', '/tmp', '/private', '/private/tmp', '/private/var', '/var', '/Volumes', '/Users', '/home', '/opt', '/root', '/mnt', '/media', '/srv'];
const WIN_TREES = [/^[a-z]:\\windows(\\|$)/i, /^[a-z]:\\program files( \(x86\))?(\\|$)/i, /^[a-z]:\\programdata(\\|$)/i];
const WIN_ROOT = /^[a-z]:\\?$/i; // a drive root (C:\) is the Windows "/"
const WIN_EXACT = /^[a-z]:\\users\\?$/i;

// Why a folder may never be allowed (null = fine). `abs` must already be a realpath.
export const forbiddenReason = (abs, { home = homeDir() } = {}) => {
  const p = path.resolve(abs);
  if (process.platform === 'win32' || /^[a-z]:\\/i.test(p)) {
    if (WIN_ROOT.test(p)) return 'root';
    if (WIN_EXACT.test(p) || WIN_TREES.some((re) => re.test(p))) return 'system';
  } else {
    if (SYSTEM_EXACT.includes(p)) return p === '/' ? 'root' : 'system';
    if (SYSTEM_TREES.some((t) => isInside(p, t))) return 'system';
  }
  if (p === home) return 'home';
  if (isInside(home, p)) return 'home'; // an ancestor of home (/Users, C:\Users) — too broad
  if (isInside(p, home)) {
    const first = path.relative(home, p).split(path.sep)[0];
    if (first.startsWith('.')) return 'hidden'; // ~/.ssh, ~/.aws, ~/.config, ~/.claude …
    if (process.platform === 'darwin' && first === 'Library') return 'system';
  }
  return null;
};

const REASON_TEXT = {
  root: 'the filesystem root ("/", or a whole drive such as C:\\) can never be allowed',
  system: 'system folders can never be allowed',
  home: 'your whole home folder (or a folder above it) can never be allowed — pick a sub-folder such as ~/Downloads',
  hidden: 'hidden folders in your home (~/.ssh, ~/.aws, ~/.config…) hold credentials and can never be allowed',
};

// Validate one user-given folder → { path (realpath), mode }. Throws FolderError.
export const validateFolder = (input, mode = 'read', { home = homeDir(), base = process.cwd() } = {}) => {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0') || input.length > 1024) throw new FolderError(400, 'bad_path', 'give a folder path');
  if (!FOLDER_MODES.includes(mode)) throw new FolderError(400, 'bad_mode', 'mode must be read or write');
  const abs = expandPath(input, { home, base });
  const real = realOr(abs);
  if (!real) throw new FolderError(400, 'not_found', `folder does not exist: ${displayPath(abs, home)}`);
  let st;
  try {
    st = fs.statSync(real);
  } catch {
    throw new FolderError(400, 'not_found', `folder does not exist: ${displayPath(abs, home)}`);
  }
  if (!st.isDirectory()) throw new FolderError(400, 'not_dir', `not a folder: ${displayPath(real, home)}`);
  const why = forbiddenReason(real, { home });
  if (why) throw new FolderError(400, `forbidden_${why}`, REASON_TEXT[why]);
  return { path: real, mode };
};

// The raw config file (never the merged defaults) — so writes keep exactly what the user has.
const configFile = (root) => officePaths(root).config;
const readRawConfig = (root) => {
  const cfg = readJson(configFile(root), null);
  return cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? cfg : {};
};

// office/config.json extraFolders → [{ path, mode, display, ok, error? }] (entries that are no longer valid stay
// listed with ok:false so the user can remove them; they are never used for access).
export const extraFolders = (root, config = null, { home = homeDir() } = {}) => {
  const raw = (config || readRawConfig(root)).extraFolders;
  const list = Array.isArray(raw) ? raw.slice(0, MAX_EXTRA_FOLDERS) : [];
  const out = [];
  for (const e of list) {
    const input = e && typeof e === 'object' ? e.path : typeof e === 'string' ? e : null;
    const mode = e && typeof e === 'object' && e.mode === 'write' ? 'write' : 'read';
    if (typeof input !== 'string') continue;
    try {
      const v = validateFolder(input, mode, { home, base: path.dirname(root) });
      if (out.some((x) => x.ok && x.path === v.path)) continue;
      out.push({ path: v.path, mode, display: displayPath(v.path, home), ok: true });
    } catch (err) {
      out.push({ path: input, mode, display: input, ok: false, error: err.code || 'invalid' });
    }
  }
  return out;
};

// Round 14: office/config.json "workspaceReadOnly": ["~/projects/docs"] — .code-workspace folders the team may only
// READ (set from the folder card / Settings / `aw workspace add --read`). → Set of realpaths. The workflow root is
// never read-only.
export const workspaceReadOnlySet = (root, { home = homeDir() } = {}) => {
  const list = readRawConfig(root).workspaceReadOnly;
  return new Set((Array.isArray(list) ? list : []).filter((s) => typeof s === 'string').map((s) => {
    const abs = expandPath(s, { home, base: path.dirname(root) });
    return realOr(abs) || abs;
  }));
};

// Round 14: a .code-workspace folder is used for access only when it is not forbidden (/, home, system, hidden — the
// same rules as extra folders) and does not contain the .code-workspace file itself or the workflow root (a
// hand-edited `"path": ".."` would otherwise hand agents their own folder list). The workflow root always counts.
const workspaceRoots = (root, { home = homeDir() } = {}) => {
  const rroot = realOr(root) || root;
  const file = workspaceFile(root);
  const wsFile = file ? realOr(file) || file : null;
  return [...new Set(workspaceInfo(root).folders.map((f) => realOr(f.path) || f.path))].filter((r) => r === rroot || (!forbiddenReason(r, { home }) && !(wsFile && isInside(wsFile, r)) && !isInside(rroot, r)));
};

// { workspace: [...], read: [all readable roots], write: [all writable roots], extra: [...] } — realpaths.
export const accessRoots = (root, config = null, opts = {}) => {
  const home = opts.home || homeDir();
  const rroot = realOr(root) || root;
  const ws = workspaceRoots(root, { home });
  const ro = workspaceReadOnlySet(root, { home });
  const wsWrite = ws.filter((r) => r === rroot || !ro.has(r));
  const extra = extraFolders(root, config, opts).filter((f) => f.ok);
  const write = [...wsWrite, ...extra.filter((f) => f.mode === 'write').map((f) => f.path)];
  const read = [...write, ...ws, ...extra.filter((f) => f.mode === 'read').map((f) => f.path)];
  return { workspace: ws, read: [...new Set(read)], write: [...new Set(write)], extra, workspaceReadOnly: ws.filter((r) => !wsWrite.includes(r)) };
};

export const canRead = (roots, abs) => roots.read.some((r) => isInside(abs, r));
export const canWrite = (roots, abs) => roots.write.some((r) => isInside(abs, r));

// Add / change / remove one extra folder in office/config.json (other keys untouched).
// mode = 'read' | 'write' adds or changes; mode = null removes. Returns the new extraFolders() list.
export const setFolder = (root, input, mode, { home = homeDir(), base = process.cwd() } = {}) => {
  const cfg = readRawConfig(root);
  const list = Array.isArray(cfg.extraFolders) ? cfg.extraFolders.filter((e) => e && (typeof e === 'string' || typeof e.path === 'string')) : [];
  const keyOf = (e) => {
    const p = typeof e === 'string' ? e : e.path;
    const abs = expandPath(p, { home, base: path.dirname(root) });
    return realOr(abs) || abs;
  };
  if (mode === null || mode === undefined || mode === 'none') {
    const target = realOr(expandPath(input, { home, base })) || expandPath(input, { home, base });
    const next = list.filter((e) => keyOf(e) !== target && (typeof e === 'string' ? e : e.path) !== input);
    if (next.length === list.length) throw new FolderError(404, 'not_listed', `not in the allowed folders: ${displayPath(target, home)}`);
    writeJson(configFile(root), { ...cfg, extraFolders: next });
    return extraFolders(root, null, { home });
  }
  const v = validateFolder(input, mode, { home, base });
  if (workspaceRoots(root, { home }).some((w) => isInside(v.path, w))) throw new FolderError(400, 'inside_workspace', 'this folder is already inside the workspace (always allowed)');
  // stored with ~ when it is under home (portable between machines with the same layout)
  const stored = { path: displayPath(v.path, home), mode };
  const idx = list.findIndex((e) => keyOf(e) === v.path);
  if (idx >= 0) list[idx] = stored;
  else {
    if (list.length >= MAX_EXTRA_FOLDERS) throw new FolderError(400, 'too_many', `at most ${MAX_EXTRA_FOLDERS} extra folders`);
    list.push(stored);
  }
  writeJson(configFile(root), { ...cfg, extraFolders: list });
  return extraFolders(root, null, { home });
};

// GET /api/folders body. codex: what Codex can actually enforce (reads are not limited there).
export const foldersView = (root, { home = homeDir(), config = null } = {}) => {
  const cfg = config || loadConfig(root);
  return {
    workspace: (() => {
      const r = accessRoots(root, null, { home });
      return workspaceInfo(root).folders.map((f) => realOr(f.path) || f.path).filter((p) => r.workspace.includes(p)).map((p, i) => ({ name: workspaceInfo(root).folders.find((f) => (realOr(f.path) || f.path) === p)?.name || path.basename(p), path: p, display: displayPath(p, home), mode: r.write.includes(p) ? 'write' : 'read' }));
    })(),
    extra: extraFolders(root, null, { home }),
    max: MAX_EXTRA_FOLDERS,
    enforcement: {
      claude: { read: true, write: true },
      codex: { read: false, write: true, tmpWritable: cfg.codexTmpWritable === true },
    },
  };
};

// The folder to propose in an access-request card for a refused path: the file's folder (or the path itself
// when it is a folder), walking up to the first folder that exists. null when nothing sensible exists.
export const suggestFolder = (abs, { home = homeDir() } = {}) => {
  let p = path.resolve(abs);
  try {
    if (!fs.statSync(p).isDirectory()) p = path.dirname(p);
  } catch {
    p = path.dirname(p);
  }
  for (let i = 0; i < 40; i++) {
    const real = realOr(p);
    if (real) {
      try {
        if (fs.statSync(real).isDirectory()) return { path: real, display: displayPath(real, home), forbidden: forbiddenReason(real, { home }) };
      } catch {
        /* keep walking */
      }
    }
    const up = path.dirname(p);
    if (up === p) break;
    p = up;
  }
  return null;
};

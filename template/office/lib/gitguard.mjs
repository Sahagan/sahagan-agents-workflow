// Round 14 (r12b QA ❌ git separate-git-dir / gitdir-pointer → host code-exec).
//
// The attack: an office agent with a shell (Codex) runs `git init --separate-git-dir ../x.git ../wt`, plants
// core.fsmonitor / a hook into x.git (not named `.git`, created during the turn) — and the next `git status` anyone runs
// in ../wt (the user, an IDE, the office itself) executes it on the host. Name-based rules (`.git`) and a launch-time
// walk for `.git` folders missed both.
//
// Four layers (office/README.md "Protected paths" + "Residual risk"):
//  1. findGitDirs — git dirs are found by SIGNATURE (HEAD file + objects/ + refs/, or HEAD + commondir for a worktree
//     gitdir), whatever their name: `.git`, bare repos, --separate-git-dir targets; `.git` FILES (gitdir: pointers) and
//     `.git` symlinks are followed. Every one found at launch becomes read-only as a WHOLE (lib/protect.mjs) for both
//     engines. Claude additionally cannot create a git dir at all (Write/Edit of any file named HEAD is denied).
//  2. gitSafe — every git command the office itself runs: explicit --git-dir/--work-tree (no discovery), fsmonitor /
//     hooks / pager / external diff off, no system config, no prompts, no optional locks — and it refuses to run on a
//     repo whose own config names a command git could run (filters, textconv, include, …).
//  3. checkAfterTurn — after every write turn: git dirs that were not there at launch and carry ANY config key outside a
//     small allowlist (round 15, r12c ❌1 — a denylist always misses one: gpg.ssh.defaultKeyCommand, tar.*.command…)
//     or a hook are QUARANTINED at once (config → a minimal safe config, hooks renamed) and reported as a red
//     warning; a high-risk proposal card lets the user restore them (lib/proposals.mjs type "git").
//  4. README residual-risk section: a shell can always create files the user's own tools may run later.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const SKIP_DIRS = new Set(['node_modules', '.venv', 'venv', '__pycache__', '.next', '.cache', 'dist', 'build', 'target']);
// protected agent config folders: never descended into (no git dir lives there legitimately; they are denied anyway)
const NO_DESCEND = new Set(['.claude', '.codex', '.agents', '.vscode']);
export const WALK_LIMITS = { maxDepth: 8, maxDirs: 6000 };

const lst = (p) => {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
};
const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};
const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

// git's own test (setup.c is_git_directory): HEAD + objects/ + refs/ — or a linked worktree's gitdir (HEAD + commondir).
// (git checks objects/ + refs/ in the COMMON dir and never needs a HEAD there — see withCommon.)
export const isGitDir = (dir) => isFile(path.join(dir, 'HEAD')) && ((isDir(path.join(dir, 'objects')) && isDir(path.join(dir, 'refs'))) || isFile(path.join(dir, 'commondir')));

const readSmall = (file, max = 4096) => {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > max) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

// `.git` file → its gitdir (absolute) or null.
export const gitPointer = (file) => {
  const t = readSmall(file);
  const m = t && /^gitdir:\s*(.+?)\s*$/m.exec(t);
  return m ? path.resolve(path.dirname(file), m[1]) : null;
};

// A gitdir + its common dir (linked worktree) → the absolute dirs to protect.
// Round 15 (r12c ❌2, v9): git reads config/hooks/objects from `commondir` and only needs objects/ + refs/ there — NO
// HEAD. Requiring HEAD let a HEAD-less common dir with core.fsmonitor slip past every check. Followed wherever it
// points (also outside the walked roots, e.g. a writable /tmp), and also when the common dir is a symlink.
export const commonDirOf = (gd) => {
  const c = readSmall(path.join(gd, 'commondir'));
  if (!c || !c.trim()) return null;
  const common = path.resolve(gd, c.split('\n')[0].trim());
  return isDir(path.join(common, 'objects')) && isDir(path.join(common, 'refs')) ? common : null;
};
export const withCommon = (gd) => {
  const common = commonDirOf(gd);
  return common && common !== gd ? [gd, common] : [gd];
};

// Every git dir reachable in the roots (bounded walk, symlinked folders not descended). → absolute paths, deduped.
export const findGitDirs = (roots = [], { maxDepth = WALK_LIMITS.maxDepth, maxDirs = WALK_LIMITS.maxDirs } = {}) => {
  const out = new Set();
  const add = (gd) => {
    for (const d of withCommon(gd)) out.add(d);
  };
  for (const r of roots) {
    if (!r) continue;
    if (isGitDir(r)) {
      add(r);
      continue;
    }
    let seen = 0;
    const queue = [[r, 0]];
    while (queue.length) {
      const [dir, depth] = queue.shift();
      if (depth > maxDepth) continue;
      let ents;
      try {
        ents = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of ents) {
        const full = path.join(dir, e.name);
        if (e.name === '.git' && (e.isFile() || e.isSymbolicLink())) {
          // a pointer file (worktree / submodule / --separate-git-dir) or a symlink: protect what git would use
          const target = e.isFile() ? gitPointer(full) : (() => {
            try {
              return fs.realpathSync(full);
            } catch {
              return null;
            }
          })();
          if (target && isGitDir(target)) add(target);
          continue;
        }
        if (!e.isDirectory()) continue;
        if (isGitDir(full)) {
          add(full); // its modules/ and worktrees/ are inside it — covered as a whole
          continue;
        }
        if (SKIP_DIRS.has(e.name) || NO_DESCEND.has(e.name) || e.name === '.git') continue;
        if (++seen > maxDirs) break;
        queue.push([full, depth + 1]);
      }
      if (seen > maxDirs) break;
    }
  }
  return [...out];
};

// ---- git config: a small parser (enough to find exec-capable keys; anything it cannot read counts as dangerous) ----
// → { entries: [{ name: 'section.sub.key' (section/key lower-cased, sub as written), key, section, sub, value }], bad }
export const parseGitConfig = (text) => {
  const entries = [];
  let bad = 0;
  let section = null;
  let sub = null;
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    // continuation lines (a value ending in an unescaped backslash)
    while (/(^|[^\\])(\\\\)*\\$/.test(line) && i + 1 < lines.length) line = line.slice(0, -1) + lines[++i];
    let rest = line.trim();
    if (!rest || rest[0] === '#' || rest[0] === ';') continue;
    if (rest[0] === '[') {
      const m = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(rest);
      if (!m) {
        bad += 1;
        section = null;
        continue;
      }
      const parts = m[1].split('.');
      section = parts[0].toLowerCase();
      sub = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : parts.length > 1 ? parts.slice(1).join('.') : null;
      rest = rest.slice(m[0].length).trim(); // `[core] fsmonitor = x` on one line is valid git
      if (!rest || rest[0] === '#' || rest[0] === ';') continue;
    }
    const k = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/.exec(rest);
    if (!k || !section) {
      bad += 1;
      continue;
    }
    const key = k[1].toLowerCase();
    entries.push({ section, sub, key, name: sub === null ? `${section}.${key}` : `${section}.${sub}.${key}`, value: k[2] === undefined ? 'true' : k[2] });
  }
  return { entries, bad };
};

// Keys whose value git (or a tool reading the repo config) may RUN, or that pull in more config. Section + key,
// lower-case; `*` = any subsection. alias.* only when it is a shell alias (`!…`).
const DANGEROUS = [
  'core.fsmonitor', 'core.hookspath', 'core.sshcommand', 'core.pager', 'core.editor', 'core.askpass', 'core.gitproxy',
  'core.alternaterefscommand', 'core.worktree', 'sequence.editor', 'diff.external', 'diff.*.textconv', 'diff.*.command',
  'difftool.*.cmd', 'difftool.*.path', 'mergetool.*.cmd', 'mergetool.*.path', 'merge.*.driver', 'filter.*.clean',
  'filter.*.smudge', 'filter.*.process', 'gpg.program', 'gpg.*.program', 'credential.helper', 'credential.*.helper',
  'pager.*', 'include.path', 'includeif.*.path', 'uploadpack.packobjectshook', 'remote.*.uploadpack', 'remote.*.receivepack',
  'remote.*.proxy', 'url.*.insteadof', 'url.*.pushinsteadof', 'protocol.allow', 'protocol.*.allow', 'submodule.*.update',
  'web.browser', 'browser.*.cmd', 'browser.*.path', 'man.viewer', 'man.*.cmd', 'man.*.path', 'sendemail.sendmailcmd',
  'sendemail.smtpserver', 'instaweb.httpd',
  // round 15 (r12c ❌1): v11 / v12 + the ones ใต้ฝุ่น listed + newer git command hooks
  'gpg.ssh.defaultkeycommand', 'gpg.*.defaultkeycommand', 'tar.*.command', 'interactive.difffilter', 'sendemail.tocmd',
  'sendemail.cccmd', 'sendemail.headercmd', 'sendemail.*.tocmd', 'sendemail.*.cccmd', 'sendemail.*.headercmd',
  'sendemail.*.sendmailcmd', 'sendemail.*.smtpserver', 'guitool.*.cmd', 'gc.recentobjectshook', 'hook.*.command',
  'core.alternaterefsprefixes',
];
const isDangerous = (e) => {
  if (e.section === 'alias') return /^\s*"?!/.test(e.value);
  if (e.section === 'pager') return true;
  return DANGEROUS.some((d) => {
    const [s, a, b] = d.split('.');
    if (s !== e.section) return false;
    if (b === undefined) return e.sub === null && a === e.key;
    return e.sub !== null && (a === '*' || a === e.sub.toLowerCase()) && b === e.key;
  });
};
// Round 15 (r12c ❌1): the ALLOWLIST — the only keys a git dir created during a turn may carry (what `git init` /
// `clone` / `worktree add` write, plus the commit identity). Anything else — known exec key or not — is quarantined:
// a repo the agent just made has no reason to carry it, and a denylist always misses one. A kept key whose value could
// still be run (`!cmd`, a `transport::` URL) or a subsection with odd characters does not count as allowed either.
const KEEP = new Set([
  'core.repositoryformatversion', 'core.filemode', 'core.bare', 'core.logallrefupdates', 'core.ignorecase', 'core.precomposeunicode',
  'core.symlinks', 'extensions.objectformat', 'extensions.refstorage', 'extensions.worktreeconfig', 'user.name', 'user.email',
]);
const KEEP_SUB = /^(remote\.[^.]+\.(url|fetch)|branch\.[^.]+\.(remote|merge))$/;
export const isAllowedEntry = (e) => {
  const keep = e.sub === null ? KEEP.has(e.name) : KEEP_SUB.test(`${e.section}.${e.sub.replace(/\./g, '_')}.${e.key}`);
  return keep && !/[\r\n"\\]/.test(e.sub || '') && !/^\s*"?\s*(!|[A-Za-z][A-Za-z0-9+.-]*::)/.test(e.value);
};

// → the offending key names in a config text (`<unparsed>` when a line could not be read).
//   mode 'denylist' (default): keys git may RUN — for the user's own repos (gitSafe), whose configs vary widely.
//   mode 'allowlist': every key outside KEEP / KEEP_SUB — for git dirs created during a turn (checkAfterTurn).
export const dangerousKeys = (text, { mode = 'denylist' } = {}) => {
  const { entries, bad } = parseGitConfig(text);
  const hit = mode === 'allowlist' ? (e) => !isAllowedEntry(e) : isDangerous;
  const out = [...new Set(entries.filter(hit).map((e) => e.name))];
  if (bad) out.push('<unparsed>');
  return out;
};

// A minimal config that keeps a repo usable: only allowlisted keys survive a quarantine.
export const safeConfig = (text) => {
  const { entries } = parseGitConfig(text);
  const groups = new Map();
  for (const e of entries) {
    if (!isAllowedEntry(e)) continue;
    const head = e.sub === null ? `[${e.section}]` : `[${e.section} "${e.sub}"]`;
    if (!groups.has(head)) groups.set(head, []);
    groups.get(head).push(`\t${e.key} = ${e.value}`);
  }
  if (!groups.has('[core]')) groups.set('[core]', ['\trepositoryformatversion = 0']);
  return `# quarantined by the office (round 14): exec-capable keys removed — see the original next to this file\n${[...groups].map(([h, l]) => `${h}\n${l.join('\n')}`).join('\n')}\n`;
};

// What makes a git dir dangerous: config keys (see dangerousKeys modes — default 'allowlist', the strict one), hooks
// (any non-sample file in hooks/), unreadable config.
export const inspectGitDir = (gd, { mode = 'allowlist' } = {}) => {
  const out = { gitdir: gd, config: [], worktreeConfig: [], hooks: [], configLink: false };
  for (const [name, field] of [['config', 'config'], ['config.worktree', 'worktreeConfig']]) {
    const f = path.join(gd, name);
    const st = lst(f);
    if (!st) continue;
    if (!st.isFile()) {
      out[field] = ['<not-a-regular-file>'];
      if (name === 'config') out.configLink = true;
      continue;
    }
    const text = st.size > 256 * 1024 ? null : fs.readFileSync(f, 'utf8');
    out[field] = text === null ? ['<too-large>'] : dangerousKeys(text, { mode });
  }
  const hd = path.join(gd, 'hooks');
  const hst = lst(hd);
  if (hst && !hst.isDirectory()) out.hooks = ['hooks'];
  else if (hst) {
    try {
      for (const n of fs.readdirSync(hd)) if (!n.endsWith('.sample') && !QUAR_RE.test(n)) out.hooks.push(n);
    } catch {
      /* unreadable hooks folder */
    }
  }
  out.dangerous = out.config.length > 0 || out.worktreeConfig.length > 0 || out.hooks.length > 0;
  return out;
};

// ---- quarantine / restore -------------------------------------------------------------------------------------------
export const STAMP_RE = /^[0-9]{8}T[0-9]{6}-[a-f0-9]{6}$/;
const QUAR_RE = /\.office-quarantine-[0-9]{8}T[0-9]{6}-[a-f0-9]{6}$/;
export const newStamp = (now = new Date()) => `${now.toISOString().replace(/[-:]/g, '').slice(0, 15)}-${crypto.randomBytes(3).toString('hex')}`;
const qName = (name, stamp) => `${name}.office-quarantine-${stamp}`;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Neutralise a dangerous git dir in place. Renames never follow symlinks; the new config is written with 'wx'.
// → { stamp, moved: [{ rel, quarantined }] } (rel relative to the gitdir)
export const quarantineGitDir = (gd, finding = inspectGitDir(gd), stamp = newStamp()) => {
  const moved = [];
  const mv = (rel) => {
    const from = path.join(gd, rel);
    const to = path.join(gd, qName(rel, stamp));
    fs.renameSync(from, to);
    moved.push({ rel, quarantined: qName(rel, stamp) });
  };
  if (finding.config.length) {
    const cfg = path.join(gd, 'config');
    const st = lst(cfg);
    const text = st && st.isFile() && st.size <= 256 * 1024 ? fs.readFileSync(cfg, 'utf8') : '';
    mv('config');
    fs.writeFileSync(cfg, safeConfig(text), { flag: 'wx', mode: 0o644 });
  }
  if (finding.worktreeConfig.length) mv('config.worktree');
  if (finding.hooks.length) {
    const hd = path.join(gd, 'hooks');
    if (!lst(hd)?.isDirectory()) mv('hooks');
    else for (const n of finding.hooks) mv(path.join('hooks', n));
  }
  return { stamp, moved };
};

// The quarantined files of one stamp in a git dir (re-derived from disk — never trusted from a proposal file).
export const quarantinedFiles = (gd, stamp) => {
  if (!STAMP_RE.test(stamp)) return [];
  const out = [];
  const suffix = `.office-quarantine-${stamp}`;
  const look = (relDir) => {
    let names = [];
    try {
      names = fs.readdirSync(path.join(gd, relDir));
    } catch {
      return;
    }
    for (const n of names) if (n.endsWith(suffix)) out.push({ rel: path.join(relDir, n.slice(0, -suffix.length)), quarantined: path.join(relDir, n) });
  };
  look('');
  look('hooks');
  return out.map((m) => {
    const st = lst(path.join(gd, m.quarantined));
    const text = st && st.isFile() && st.size <= 256 * 1024 ? fs.readFileSync(path.join(gd, m.quarantined), 'utf8') : st && st.isFile() ? '<too large to show>' : `<${st?.isSymbolicLink() ? 'symlink' : 'folder'}>`;
    return { ...m, text, hash: sha(text) };
  });
};

// Undo a quarantine (the user approved). The safe config we wrote is replaced only if it is still ours.
export const restoreGitDir = (gd, stamp, expected = null) => {
  const files = quarantinedFiles(gd, stamp);
  if (!files.length) throw Object.assign(new Error('nothing quarantined under this stamp'), { code: 'stale' });
  if (expected && expected !== files.map((f) => `${f.rel}:${f.hash}`).sort().join('|')) throw Object.assign(new Error('the quarantined files changed after the card was made'), { code: 'stale' });
  const restored = [];
  for (const f of files) {
    const orig = path.join(gd, f.rel);
    const cur = lst(orig);
    if (cur) {
      const ours = f.rel === 'config' && cur.isFile() && /^# quarantined by the office/.test(readSmall(orig, 64 * 1024) || '');
      if (!ours) throw Object.assign(new Error(`${f.rel} exists again — not overwritten`), { code: 'stale' });
      fs.rmSync(orig);
    }
    fs.renameSync(path.join(gd, f.quarantined), orig);
    restored.push(f.rel);
  }
  return restored;
};
export const quarantineFingerprint = (files) => files.map((f) => `${f.rel}:${f.hash}`).sort().join('|');

// ---- after a turn -----------------------------------------------------------------------------------------------------
// baseline = findGitDirs(roots) taken before the turn started. Git dirs that are new now and dangerous are quarantined.
// → [{ gitdir, finding, stamp, moved }]  (errors per git dir are reported, never thrown)
export const checkAfterTurn = (roots, baseline = [], opts = {}) => {
  const before = new Set(baseline);
  const out = [];
  for (const gd of findGitDirs(roots, opts)) {
    if (before.has(gd)) continue;
    const finding = inspectGitDir(gd);
    if (!finding.dangerous) continue;
    try {
      const q = quarantineGitDir(gd, finding);
      out.push({ gitdir: gd, finding, ...q });
    } catch (err) {
      out.push({ gitdir: gd, finding, stamp: null, moved: [], error: String(err.code || err.message).slice(0, 80) });
    }
  }
  return out;
};

// ---- hardened git for the office's own commands ---------------------------------------------------------------------
export const GIT_SAFE_CONFIG = [
  '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=cat', '-c', 'core.editor=false',
  '-c', 'core.askPass=', '-c', 'core.sshCommand=false', '-c', 'diff.external=', '-c', 'protocol.allow=never',
  '-c', 'safe.bareRepository=explicit', '-c', 'core.untrackedCache=false', '-c', 'credential.helper=',
];
export const gitSafeEnv = (base = process.env) => {
  const env = { ...base };
  for (const k of Object.keys(env)) if (/^GIT_/.test(k) && !/^GIT_(CONFIG_GLOBAL|AUTHOR_|COMMITTER_)/.test(k)) delete env[k];
  return { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', GIT_ASKPASS: 'false', SSH_ASKPASS: 'false', GIT_NO_LAZY_FETCH: '1' };
};

// The repo that contains `dir` (walking up): { top, gitdir } or null. `.git` folder, pointer file or symlink.
export const findRepo = (dir) => {
  let cur = path.resolve(dir);
  for (;;) {
    const dotgit = path.join(cur, '.git');
    const st = lst(dotgit);
    if (st) {
      const gd = st.isFile() ? gitPointer(dotgit) : (() => {
        try {
          return fs.realpathSync(dotgit);
        } catch {
          return null;
        }
      })();
      return gd && isGitDir(gd) ? { top: cur, gitdir: gd } : null;
    }
    const up = path.dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
};

// The repo config names a command git may run → the office does not run git there. (Global config is the user's own.)
export const repoConfigUnsafe = (gd) => {
  const dirs = withCommon(gd);
  for (const d of dirs) {
    const f = inspectGitDir(d, { mode: 'denylist' });
    const keys = [...f.config, ...f.worktreeConfig].filter((k) => !/^core\.(fsmonitor|hookspath|pager|editor|askpass|sshcommand|worktree)$/.test(k) && k !== 'diff.external' && k !== 'credential.helper');
    if (keys.length) return keys;
  }
  return null;
};

// Run git for the office: explicit git dir + work tree (no discovery), hardened flags/env, no shell.
// → { ok, stdout, refused? }
export const gitSafe = (dir, args, { timeout = 3000 } = {}) => {
  let repo;
  try {
    repo = findRepo(fs.statSync(dir).isDirectory() ? dir : path.dirname(dir));
  } catch {
    repo = null;
  }
  if (!repo) return { ok: false, stdout: '', refused: 'no_repo' };
  const unsafe = repoConfigUnsafe(repo.gitdir);
  if (unsafe) return { ok: false, stdout: '', refused: `unsafe_config:${unsafe.slice(0, 3).join(',')}` };
  const r = spawnSync('git', [...GIT_SAFE_CONFIG, `--git-dir=${repo.gitdir}`, `--work-tree=${repo.top}`, ...args], {
    cwd: repo.top, env: { ...gitSafeEnv(), GIT_CEILING_DIRECTORIES: path.dirname(repo.top) }, encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'], shell: false, windowsHide: true,
  });
  return { ok: r.status === 0, stdout: r.status === 0 ? String(r.stdout || '') : '' };
};

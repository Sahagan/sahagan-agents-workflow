// v1.7.0 — "Full access" mode + the server-private state it needs: the per-chat access mode (bound to the chat), the
// durable mid-turn message queue, the running full turns, and one-shot bridge grants.
//
// Security invariant: only the human can turn a chat to full (token + Origin + Host checked API → lib/chat.mjs
// setAccess). A standard-mode agent must not be able to escalate itself or a sibling. So the authoritative state never
// lives where an agent can write:
//  - NOT in .office/ (chats.json etc. are inside the workflow root → writable by every workspace-write agent; chat.mjs
//    reloads chats.json at boot, so it is treated as untrusted for anything that grants authority),
//  - NOT in env vars (a Codex shell can prefix `VAR=… cmd`), NOT in argv flags of `aw` commands, NOT in packets or proposals.
// It lives in a per-workspace folder under the account's home: ~/.agents-workflow/office-state/<sha256(root)[:16]>/
// (0700, files 0600). The home comes from the user database, not $HOME. Hidden home folders can never be an allowed
// folder (lib/folders.mjs), and ~/.agents-workflow is also a protected path for every write turn (lib/protect.mjs:
// Claude deny rules + a read entry in the Codex profile), so no standard agent can write it. stateDirUnsafe() re-checks
// at runtime and fails closed (no full access while the state folder sits inside a writable root).
// The location is NOT configurable from env or argv (a forged location would be a forged grant) — only the server's own
// options (tests) can move it.
//
// Binding: a full record names the chat's engine, role, cwd and engine session (thread) id. lib/chat.mjs only honours it
// when all of them still match the chat it is about to run, so editing .office/chats.json (another cwd, another thread)
// drops the chat back to standard instead of carrying the grant somewhere else.
//
// Children inherit the parent chat's mode:
//  - Claude `Agent` subagents and Codex native spawn_agent run inside the parent CLI process → its permission mode
//    (Codex: source-verified on 0.172.0 — children carry the parent's approval policy and permission profile).
//  - `aw ask` (office/bin/ask.mjs → scripts/agent_bridge.py): ask.mjs looks for a RUNNING FULL TURN among its own process
//    ancestors (pid + start time, recorded here by the server when the full turn starts). A standard agent's process tree
//    never contains a full turn's process, and it cannot forge pid ancestry. Inside a standard Codex sandbox `ps` is
//    "operation not permitted" (→ no ancestry → standard, fail closed). When the check passes, ask.mjs writes a one-shot
//    grant (nonce, bound to the packet's sha256, 10 min) here and hands the nonce to the bridge; agent_bridge.py accepts
//    full access only for a matching, unexpired grant and deletes it. Packet `accessMode`, env and OFFICE_* values are
//    never read for this.
//  - Windows (v1.7.0): one CIM process snapshot (pid, parent, creation time) from the system PowerShell at a FIXED path
//    (never PATH / SystemRoot — both are agent-controlled env). No snapshot → standard (fail closed). Not verified on a
//    real Windows machine yet; unit-tested with a mocked table.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const ACCESS_MODES = ['standard', 'full'];
export const normalizeAccess = (a) => (a === 'full' ? 'full' : 'standard');
const GRANT_TTL_MS = 10 * 60 * 1000;
const MAX_ANCESTORS = 24;
export const MAX_QUEUE = 20; // per chat
const DONE_KEEP = 50; // delivered / cancelled ids kept per chat (exactly-once bookkeeping)
export const QUEUE_STATES = ['queued', 'sending', 'delivered', 'cancelled', 'uncertain'];

const realOr = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
export const stateKey = (root) => crypto.createHash('sha256').update(realOr(root)).digest('hex').slice(0, 16);
// The account's home from the user database — NOT $HOME (os.homedir() reads $HOME, which a shell can forge:
// `HOME=<workspace>/x aw ask …` would otherwise point the grant files into a writable folder).
export const passwdHome = () => {
  try {
    return os.userInfo().homedir || os.homedir();
  } catch {
    return os.homedir();
  }
};
export const stateBaseDir = (home = passwdHome()) => path.join(home, '.agents-workflow');
// Same formula in scripts/agent_bridge.py office_state_dir().
export const stateDirFor = (root, home = passwdHome()) => path.join(stateBaseDir(home), 'office-state', stateKey(root));

const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
// true when an agent could write the state dir (it sits inside a writable root) → full access is refused.
export const stateDirUnsafe = (dir, writeRoots = []) => {
  const d = realOr(dir);
  return writeRoots.filter(Boolean).some((r) => inside(d, realOr(r)));
};

const ensureDir = (dir) => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    /* not ours / not supported */
  }
};
const readJsonFile = (file, fallback) => {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : fallback;
  } catch {
    return fallback;
  }
};
// atomic write (tmp + rename), owner-only
const writeJsonFile = (file, data) => {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
};

// ---- process ancestry (POSIX `ps`; win32: a CIM snapshot) ---------------------------------------------------------
export const WIN_POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const WIN_PS_SCRIPT = 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.ToFileTimeUtc())" }';
// "pid ppid filetime" lines → Map(pid → { ppid, start })
export const parseWinTable = (text) => {
  const map = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
    if (m) map.set(Number(m[1]), { ppid: Number(m[2]), start: m[3] });
  }
  return map;
};
let winCache = null;
export const winProcessTable = ({ run = spawnSync, exists = fs.existsSync, now = Date.now() } = {}) => {
  if (winCache && now - winCache.at < 2000) return winCache.map;
  let map = new Map();
  try {
    if (exists(WIN_POWERSHELL)) {
      const r = run(WIN_POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', WIN_PS_SCRIPT], { encoding: 'utf8', timeout: 15000, windowsHide: true });
      if (r.status === 0) map = parseWinTable(r.stdout);
    }
  } catch {
    map = new Map();
  }
  winCache = { at: now, map };
  return map;
};
// { ppid, start } of a pid, or null. start = `ps -o lstart=` / the win32 creation filetime (guards against pid reuse).
export const psInfo = (pid, { platform = process.platform, table = winProcessTable } = {}) => {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  if (platform === 'win32') return table().get(pid) || null;
  try {
    const r = spawnSync('ps', ['-o', 'ppid=,lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 3000, env: { PATH: '/bin:/usr/bin', LC_ALL: 'C', LANG: 'C' } });
    if (r.status !== 0) return null;
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(String(r.stdout).trim());
    return m ? { ppid: Number(m[1]), start: m[2] } : null;
  } catch {
    return null;
  }
};
export const ancestors = (pid = process.pid, info = psInfo) => {
  const out = [];
  let cur = pid;
  for (let i = 0; i < MAX_ANCESTORS && cur > 1; i += 1) {
    const it = info(cur);
    if (!it) break;
    out.push({ pid: cur, start: it.start });
    cur = it.ppid;
  }
  return out;
};

const newMessageId = () => `msg_${crypto.randomBytes(8).toString('hex')}`;
export const MESSAGE_ID_RE = /^msg_[0-9a-f]{16}$/;

// ---- the store ---------------------------------------------------------------------------------------------------
export const createStateStore = (dir, { info = psInfo } = {}) => {
  const f = { access: path.join(dir, 'access.json'), queue: path.join(dir, 'queue.json'), turns: path.join(dir, 'turns.json'), grants: path.join(dir, 'grants') };
  const readQueue = () => readJsonFile(f.queue, {});
  const writeQueue = (q) => writeJsonFile(f.queue, q);
  const mutateChatQueue = (chatId, fn) => {
    const q = readQueue();
    const list = Array.isArray(q[chatId]) ? q[chatId] : [];
    const out = fn(list);
    // keep every open entry + the last DONE_KEEP finished ones (ids stay known → no double send)
    const open = list.filter((e) => e.state === 'queued' || e.state === 'sending' || e.state === 'uncertain');
    const done = list.filter((e) => !open.includes(e)).slice(-DONE_KEEP);
    const kept = list.filter((e) => open.includes(e) || done.includes(e));
    if (kept.length) q[chatId] = kept;
    else delete q[chatId];
    writeQueue(q);
    return out;
  };
  return {
    dir,
    files: f,
    // ---- per-chat access mode (authoritative) + its binding
    accessRecord: (chatId) => {
      const r = readJsonFile(f.access, {})[chatId];
      return r && typeof r === 'object' && r.access === 'full' ? r : null;
    },
    setAccess: (chatId, access, binding = {}) => {
      const all = readJsonFile(f.access, {});
      if (normalizeAccess(access) === 'full') all[chatId] = { access: 'full', engine: binding.engine || null, role: binding.role || null, cwd: binding.cwd || null, sessionKey: binding.sessionKey || null, setAt: new Date().toISOString() };
      else delete all[chatId];
      writeJsonFile(f.access, all);
    },
    // the server learned the chat's engine session id from the stdout of the CLI process IT spawned for a full turn of
    // this chat (trusted: never from chats.json, events or notify records) → (re)bind the record to it
    bindSession: (chatId, sessionKey) => {
      const all = readJsonFile(f.access, {});
      const r = all[chatId];
      if (!r || r.access !== 'full' || r.sessionKey === sessionKey || typeof sessionKey !== 'string') return;
      r.sessionKey = sessionKey;
      writeJsonFile(f.access, all);
    },
    // ---- durable queue of human messages sent while a chat works
    queue: (chatId) => {
      const list = readQueue()[chatId];
      return Array.isArray(list) ? list : [];
    },
    allQueues: readQueue,
    enqueue: (chatId, { text, attachments = [], interrupt = false, mode = 'work' }) =>
      mutateChatQueue(chatId, (list) => {
        if (list.filter((e) => e.state === 'queued' || e.state === 'sending').length >= MAX_QUEUE) return null;
        const e = { id: newMessageId(), text, attachments, interrupt: Boolean(interrupt), mode: mode === 'plan' ? 'plan' : 'work', state: 'queued', at: new Date().toISOString() };
        list.push(e);
        return e;
      }),
    // transition one entry. Allowed: queued → sending|cancelled · sending → delivered|uncertain|queued (spawn failed)
    // · uncertain → queued (the human resends) | cancelled (discard). Anything else is refused (null).
    transition: (chatId, id, to, patch = {}) =>
      mutateChatQueue(chatId, (list) => {
        const e = list.find((x) => x.id === id);
        const ok = { queued: ['sending', 'cancelled'], sending: ['delivered', 'uncertain', 'queued'], uncertain: ['queued', 'cancelled'] };
        if (!e || !(ok[e.state] || []).includes(to)) return null;
        Object.assign(e, patch, { state: to, [`${to}At`]: new Date().toISOString() });
        if (to === 'delivered' || to === 'cancelled') {
          e.text = ''; // the body is not kept once it can never be sent again
          e.attachments = [];
        }
        return { ...e };
      }),
    // ---- running full turns (pid of the spawn wrapper + its start time) — what ask.mjs matches its ancestors against
    addTurn: (pid, chatId) => {
      const it = info(pid);
      if (!it) return false;
      const all = readJsonFile(f.turns, {});
      all[String(pid)] = { chatId, start: it.start, at: new Date().toISOString() };
      writeJsonFile(f.turns, all);
      return true;
    },
    removeTurn: (pid) => {
      const all = readJsonFile(f.turns, {});
      if (!(String(pid) in all)) return;
      delete all[String(pid)];
      writeJsonFile(f.turns, all);
    },
    // (no write when there is nothing to clear — a test root never creates a state folder just by booting)
    clearTurns: () => {
      if (Object.keys(readJsonFile(f.turns, {})).length) writeJsonFile(f.turns, {});
    },
    turns: () => readJsonFile(f.turns, {}),
  };
};

// The running full turn this process descends from → its chatId, else null (= standard). Never reads env.
export const fullTurnOfProcess = (dir, { pid = process.pid, info = psInfo } = {}) => {
  const turns = readJsonFile(path.join(dir, 'turns.json'), {});
  if (!Object.keys(turns).length) return null;
  for (const a of ancestors(pid, info)) {
    const t = turns[String(a.pid)];
    if (t && t.start === a.start && typeof t.chatId === 'string') return t.chatId;
  }
  return null;
};

const sha256File = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// ask.mjs (after fullTurnOfProcess) → a one-shot grant for exactly this packet file's content.
export const mintBridgeGrant = (dir, packetFile, chatId, now = Date.now()) => {
  const nonce = crypto.randomBytes(24).toString('hex');
  writeJsonFile(path.join(dir, 'grants', `${nonce}.json`), { sha256: sha256File(packetFile), chatId, expiresAt: now + GRANT_TTL_MS });
  return nonce;
};
// JS mirror of agent_bridge.py consume_full_grant (tests + documentation of the format).
export const consumeBridgeGrant = (dir, nonce, packetFile, now = Date.now()) => {
  if (typeof nonce !== 'string' || !/^[0-9a-f]{48}$/.test(nonce)) return false;
  const file = path.join(dir, 'grants', `${nonce}.json`);
  const g = readJsonFile(file, null);
  fs.rmSync(file, { force: true });
  return Boolean(g && g.expiresAt > now && g.sha256 === sha256File(packetFile));
};

// ---- v1.7.1: the office UI token survives restarts -------------------------------------------------------------
// One token per workspace in <state dir>/token.json (0600, dir 0700) — the same server-private folder as above, which
// standard agents can neither read nor write. A browser tab that holds the token keeps working after `aw office` is
// restarted; `aw office --rotate-token` mints a new one (old tabs then get a "token changed" banner, web/data.js).
// Never put in env, argv, logs or any file under the workspace; the only place it is printed is the UI link line.
// writeRoots: when the state dir sits inside an agent-writable root (stateDirUnsafe) the token is NOT persisted —
// a fresh in-memory token per start, exactly like before v1.7.1 (fail closed).
export const TOKEN_RE = /^[0-9a-f]{48}$/;
// r19 (QA r18 ⚠️): `defer: true` + rotate → the new token is NOT written yet: the caller writes it with commit() only
// after the server is listening (a rotate against a busy port used to change the file under the running office).
export const officeToken = (dir, { rotate = false, writeRoots = [], defer = false } = {}) => {
  const fresh = () => crypto.randomBytes(24).toString('hex');
  if (stateDirUnsafe(dir, writeRoots)) return { token: fresh(), persisted: false, rotated: false };
  const file = path.join(dir, 'token.json');
  if (!rotate) {
    const t = readJsonFile(file, {}).token;
    if (typeof t === 'string' && TOKEN_RE.test(t)) {
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        /* best effort */
      }
      return { token: t, persisted: true, rotated: false };
    }
  }
  const token = fresh();
  if (rotate && defer) {
    return {
      token, persisted: false, rotated: false, pending: true,
      commit: () => {
        try {
          writeJsonFile(file, { token, createdAt: new Date().toISOString() });
          return true;
        } catch {
          return false;
        }
      },
    };
  }
  try {
    writeJsonFile(file, { token, createdAt: new Date().toISOString() });
    return { token, persisted: true, rotated: rotate };
  } catch {
    return { token, persisted: false, rotated: false }; // unwritable home → per-start token
  }
};

// ---- exactly-once after a restart: was a "sending" message accepted by the engine? ------------------------------
// Trusted evidence = the engine's own transcript of that session (Claude: ~/.claude/projects/*/<session>.jsonl;
// Codex: $CODEX_HOME/sessions/**/rollout-*-<thread>.jsonl), never office events or notify records (agent-writable).
// → 'delivered' when the exact text is in it, 'uncertain' otherwise (the human decides; never resent blindly).
const jsonFragment = (text) => JSON.stringify(String(text)).slice(1, -1);
export const transcriptFile = (engine, sessionKey, { home = passwdHome(), env = process.env, maxDays = 14 } = {}) => {
  if (typeof sessionKey !== 'string' || !/^[0-9a-f-]{16,64}$/i.test(sessionKey)) return null;
  try {
    if (engine === 'claude') {
      const base = path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects');
      for (const d of fs.readdirSync(base)) {
        const file = path.join(base, d, `${sessionKey}.jsonl`);
        if (fs.existsSync(file)) return file;
      }
      return null;
    }
    const base = path.join(env.CODEX_HOME || path.join(home, '.codex'), 'sessions');
    const now = Date.now();
    for (let i = 0; i < maxDays; i += 1) {
      const d = new Date(now - i * 86400000);
      const dir = path.join(base, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
      let names = [];
      try {
        names = fs.readdirSync(dir);
      } catch {
        continue;
      }
      const hit = names.find((n) => n.endsWith(`-${sessionKey}.jsonl`));
      if (hit) return path.join(dir, hit);
    }
  } catch {
    /* no transcript folder */
  }
  return null;
};
// r16 QA ⚠️5: only a USER line of that transcript written at/after the entry went "sending" (since, ISO; 5 s clock slack)
// counts — a short text typed earlier in the chat ("ok", "ทำต่อ") is no longer taken as proof of delivery.
const isUserLine = (engine, o) =>
  engine === 'claude' ? o.type === 'user' : (o.type === 'response_item' && o.payload?.role === 'user') || (o.type === 'event_msg' && o.payload?.type === 'user_message');
export const reconcileDelivery = (engine, sessionKey, text, opts = {}) => {
  const file = transcriptFile(engine, sessionKey, opts);
  if (!file || !text) return 'uncertain';
  const frag = jsonFragment(text);
  const t0 = opts.since ? Date.parse(opts.since) - 5000 : null;
  try {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.includes(frag)) continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      if (!o || !isUserLine(engine, o)) continue;
      if (t0 !== null && !(Date.parse(o.timestamp || '') >= t0)) continue;
      return 'delivered';
    }
    return 'uncertain';
  } catch {
    return 'uncertain';
  }
};

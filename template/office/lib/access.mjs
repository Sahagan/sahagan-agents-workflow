// Round 11 — turn an agent's refused file access into a structured "access_request" for the console, and
// collect the files an agent created / edited (for the ⬇ download chips).
//
// Claude Code 2.1.333 (verified, --permission-mode dontAsk): a refused tool comes back as a tool_result with
//   is_error: true and content "Permission to use <Tool> has been denied because Claude Code is running in don't
//   ask mode…"; the tool_use (same id) carries file_path (Read/Edit/Write), notebook_path or path (Glob/Grep).
//   The final result event also lists permission_denials [{ tool_name, tool_use_id, tool_input }].
// Codex 0.172.0 (verified): a write outside the writable roots fails with "Operation not permitted"; in --json
//   mode the refused command did NOT always appear as a command_execution item, only in the agent's message —
//   so we scan both (command output + agent text) for the marker and the absolute paths next to it. Best effort.
import path from 'node:path';
import crypto from 'node:crypto';
import { canRead, canWrite, suggestFolder, homeDir } from './folders.mjs';
import { isProtectedPath } from './protect.mjs';

export const CLAUDE_DENIED_RE = /Permission to use (\w+) has been denied|denied by your permission settings/;
// round 12: `PROPOSE_FILE: <relpath>` — an agent asks to change a protected file it staged under .office/proposals/staged/
export const PROPOSE_MARK_RE = /PROPOSE_FILE:\s*`?([^\s`'"]+)/g;
export const OS_DENIED_RE = /Operation not permitted|Permission denied|Read-only file system|EACCES|EPERM/i;
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS']);
export const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

// Codex 0.172.0 (verified): a command refused by the sandbox did not appear in --json at all and the final answer
// named the file relatively — nothing structured to parse. So Codex is asked (ACCESS_NOTE, first-turn context) to
// print one marker line per refused path; that line is what we read.
export const ACCESS_MARK_RE = /ACCESS_DENIED:\s*`?((?:~\/|\/)[^\s`]+)/g;
export const ACCESS_NOTE = [
  '---',
  '# File access / การเข้าถึงไฟล์',
  '- You may write only inside the workspace folders and the folders the user allowed (office Settings → Allowed folders).',
  '- If writing a file is refused (Operation not permitted / outside the sandbox), do NOT work around it: print one line',
  '  per refused path exactly like `ACCESS_DENIED: /absolute/path/to/file` so the office can ask the user, then continue.',
].join('\n');

// Absolute (or ~/) paths in free text / a shell command.
const PATH_RE = /(?:^|[\s'"`(<=>\[|,:])((?:~\/|\/)[^\s'"`<>|;&()*?\]\[,]+)/g;
export const absPathsIn = (text, { home = homeDir(), max = 10 } = {}) => {
  const out = [];
  for (const m of String(text || '').slice(0, 50000).matchAll(PATH_RE)) {
    let p = m[1].replace(/[.:]+$/, '');
    if (p.startsWith('~/')) p = path.join(home, p.slice(2));
    if (p.length < 2 || out.includes(p)) continue;
    out.push(p);
    if (out.length >= max) break;
  }
  return out;
};

const toolPath = (input = {}) => input.file_path || input.notebook_path || input.path || null;

// One tracker per turn. roots = folders.accessRoots(root) at turn start (what the CLI was launched with).
// emit(event, data) sends to the chat stream. onRequest(req) registers the request (server-side map).
// round 12: protect = absolute protected paths (lib/protect.mjs); onProtected({ tool, abs, input }) gets a refused
// write into one of them (with the tool input, so the office can turn it into a file proposal); onPropose(relpath) gets
// a PROPOSE_FILE marker. Both return a value to emit as a `proposal` event, or null.
export const createAccessTracker = ({ engine, cwd, roots, home = homeDir(), info = {}, onRequest = () => {}, protect = [], protectRoots = [], onProtected = () => null, onPropose = () => null }) => {
  const proposed = new Set(); // tool_use ids / relpaths already turned into a proposal this turn
  // round 13: + protected config names at any depth of the writable roots (lib/protect.mjs isProtectedPath)
  const protectedHit = (abs) => (protect.length || protectRoots.length ? isProtectedPath(abs, protect, protectRoots) : false);
  const protectedWrite = (tool, rawPath, input, key) => {
    if (!WRITE_TOOLS.has(tool) || typeof rawPath !== 'string' || !rawPath) return null;
    const abs = path.resolve(cwd, rawPath);
    if (!protectedHit(abs) || proposed.has(key || abs)) return null;
    proposed.add(key || abs);
    try {
      return onProtected({ tool, abs, input }) || null;
    } catch {
      return null;
    }
  };
  const markers = (text) => {
    const out = [];
    for (const m of String(text || '').slice(0, 100000).matchAll(PROPOSE_MARK_RE)) {
      const rel = m[1].replace(/[.,;:)]+$/, '');
      if (proposed.has(`mark:${rel}`)) continue;
      proposed.add(`mark:${rel}`);
      try {
        const r = onPropose(rel);
        if (r) out.push(r);
      } catch {
        /* a bad marker is ignored */
      }
    }
    return out;
  };
  const toolUses = new Map(); // claude tool_use id → { tool, path }
  const asked = new Set(); // folder|op already asked this turn
  const files = new Map(); // abs → action

  const request = (tool, op, rawPath) => {
    if (!rawPath || typeof rawPath !== 'string') return null;
    const abs = path.resolve(cwd, rawPath.startsWith('~/') ? path.join(home, rawPath.slice(2)) : rawPath);
    if (op === 'read' ? canRead(roots, abs) : canWrite(roots, abs)) return null; // refused for another reason
    const folder = suggestFolder(abs, { home });
    if (!folder) return null;
    const key = `${folder.path}|${op}`;
    if (asked.has(key)) return null;
    asked.add(key);
    const current = roots.extra.find((f) => f.path === folder.path)?.mode || (canRead(roots, folder.path) ? 'read' : null);
    const req = {
      id: `acc_${crypto.randomBytes(8).toString('hex')}`,
      ...info,
      engine,
      tool,
      op,
      path: abs,
      display: folder.display === '~' ? abs : `${folder.display}/${path.relative(folder.path, abs)}`.replace(/\/$/, ''),
      folder: { path: folder.path, display: folder.display },
      approvable: !folder.forbidden,
      ...(folder.forbidden ? { reason: folder.forbidden } : {}),
      current,
      at: new Date().toISOString(),
    };
    onRequest(req);
    return req;
  };

  const fileTouched = (rawPath, action) => {
    if (typeof rawPath !== 'string' || !rawPath) return;
    const abs = path.resolve(cwd, rawPath);
    if (!files.has(abs) || action === 'created') files.set(abs, action);
  };

  // Claude stream-json line (already parsed) → access requests [] (and files recorded).
  const claude = (o) => {
    const out = [];
    if (o.type === 'assistant' && Array.isArray(o.message?.content)) {
      for (const c of o.message.content) {
        if (c.type === 'tool_use' && c.id) toolUses.set(c.id, { tool: c.name, path: toolPath(c.input), input: c.input || {} });
        if (c.type === 'text' && c.text) proposals.push(...markers(c.text));
      }
    }
    if (o.type === 'user' && Array.isArray(o.message?.content)) {
      for (const c of o.message.content) {
        if (c.type !== 'tool_result') continue;
        const use = toolUses.get(c.tool_use_id);
        if (!use) continue;
        const text = typeof c.content === 'string' ? c.content : Array.isArray(c.content) ? c.content.map((x) => x?.text || '').join(' ') : '';
        if (c.is_error && CLAUDE_DENIED_RE.test(text)) {
          const pr = protectedWrite(use.tool, use.path, use.input, c.tool_use_id);
          if (pr) proposals.push(pr);
          const r = pr ? null : request(use.tool, READ_TOOLS.has(use.tool) ? 'read' : 'write', use.path);
          if (r) out.push(r);
        } else if (!c.is_error && WRITE_TOOLS.has(use.tool)) fileTouched(use.path, use.tool === 'Write' ? 'created' : 'edited');
      }
    }
    if (o.type === 'result' && Array.isArray(o.permission_denials)) {
      for (const d of o.permission_denials) {
        const pr = protectedWrite(d.tool_name, toolPath(d.tool_input || {}), d.tool_input || {}, d.tool_use_id);
        if (pr) proposals.push(pr);
        const r = pr || proposed.has(d.tool_use_id) ? null : request(d.tool_name, READ_TOOLS.has(d.tool_name) ? 'read' : 'write', toolPath(d.tool_input || {}));
        if (r) out.push(r);
      }
    }
    return out;
  };

  // Codex --json line → access requests [] (writes only: Codex reads are not sandboxed).
  const fromText = (tool, text) => (OS_DENIED_RE.test(text) ? absPathsIn(text, { home }).map((p) => request(tool, 'write', p)).filter(Boolean) : []);
  const codex = (o) => {
    const item = o.item || {};
    if (o.type !== 'item.completed') return [];
    if (item.type === 'file_change' && Array.isArray(item.changes)) {
      for (const ch of item.changes) if (ch && ch.kind !== 'delete') fileTouched(ch.path, ch.kind === 'add' ? 'created' : 'edited');
      return [];
    }
    if (item.type === 'command_execution' && item.exit_code !== 0) return fromText('shell', `${item.aggregated_output || ''}\n${OS_DENIED_RE.test(item.aggregated_output || '') ? item.command || '' : ''}`);
    if (item.type === 'agent_message') {
      const text = item.text || '';
      proposals.push(...markers(text));
      const marked = [...text.matchAll(ACCESS_MARK_RE)].map((m) => request('shell', 'write', m[1].replace(/[`'".,;:)]+$/, ''))).filter(Boolean);
      return [...marked, ...fromText('shell', text)];
    }
    return [];
  };

  // proposals made while reading lines; drained by takeProposals()
  const proposals = [];
  const takeProposals = () => proposals.splice(0, proposals.length);

  const line = (raw) => {
    let o;
    try {
      o = JSON.parse(raw);
    } catch {
      return [];
    }
    if (!o || typeof o !== 'object') return [];
    return engine === 'claude' ? claude(o) : codex(o);
  };

  return { line, takeProposals, files: () => [...files.entries()].map(([abs, action]) => ({ abs, action })) };
};

// Round 14 — folders of the VS Code workspace, managed from the office (Settings → "โฟลเดอร์ / Folders", the folder
// proposal card, and `aw workspace add|list|remove`).
//
// One merged list: every folder an office agent may use =
//   - the workflow root (always read + write, never removable)
//   - the folders of the sibling <name>.code-workspace ("in VS Code"); read + write unless listed in
//     office/config.json "workspaceReadOnly" (then read only for the team)
//   - office/config.json "extraFolders" (round 11: allowed for the team but not shown in VS Code)
//
// Writing the .code-workspace file:
//   - the file is JSONC (comments, trailing commas). lib/jsonc.mjs records where each value sits and ONE entry of
//     "folders" is spliced in / out of the text — every other byte (comments, key order, settings, formatting) stays.
//     The result is parsed again and must equal the old document with exactly that one change, or nothing is written.
//   - atomic: temp file in the same folder + rename (mode kept); refused when the file is a symlink / not a regular
//     file, or when it changed between read and write (stale).
//   - path: relative to the .code-workspace folder when the folder is inside it ("./projects/app"), else absolute.
//   - VS Code watches the file and shows the new folder at once; the office computes allowed roots on every turn
//     (lib/folders.mjs accessRoots), so the next agent turn already sees it.
//
// Only the human applies: the server endpoints need the office token, the CLI writes only outside an office session
// (inside one, `aw workspace add` becomes a folder proposal card), and *.code-workspace + office/config.json are
// protected paths no agent can write (lib/protect.mjs).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseTree, parseJsonc } from './jsonc.mjs';
import { officePaths, readJson, writeJson, workspaceFile, isInside } from './paths.mjs';
import { FolderError, validateFolder, forbiddenReason, expandPath, displayPath, homeDir, extraFolders, setFolder, workspaceReadOnlySet, FOLDER_MODES } from './folders.mjs';
import { gitSafe, findRepo } from './gitguard.mjs';

export const MAX_WORKSPACE_FOLDERS = 40;
export const MAX_NAME = 80;
const MAX_FILE = 512 * 1024;

// TH / EN text for every error code (the UI shows `th` or `message`; the CLI picks by workspace language).
export const FOLDER_MESSAGES = {
  bad_path: { en: 'give a folder path', th: 'ระบุ path ของโฟลเดอร์' },
  bad_mode: { en: 'access must be read or write', th: 'สิทธิ์ต้องเป็น read หรือ write' },
  not_found: { en: 'the folder does not exist', th: 'ไม่พบโฟลเดอร์นี้' },
  not_dir: { en: 'not a folder', th: 'ไม่ใช่โฟลเดอร์' },
  forbidden_root: { en: 'the filesystem root "/" can never be added', th: 'เพิ่ม "/" (root ของเครื่อง) ไม่ได้' },
  forbidden_system: { en: 'system folders can never be added', th: 'เพิ่มโฟลเดอร์ระบบไม่ได้' },
  forbidden_home: { en: 'your whole home folder (or a folder above it) can never be added — pick a sub-folder', th: 'เพิ่มทั้ง home (หรือโฟลเดอร์ที่อยู่เหนือ home) ไม่ได้ — เลือกโฟลเดอร์ย่อยแทน' },
  forbidden_hidden: { en: 'hidden folders (~/.ssh, ~/.aws, .git …) hold credentials or config and can never be added', th: 'เพิ่มโฟลเดอร์ซ่อน (~/.ssh, ~/.aws, .git …) ไม่ได้ เพราะมีรหัสผ่าน/การตั้งค่า' },
  exposes_workspace_file: { en: 'this folder contains the .code-workspace file — adding it would let agents edit their own folder list', th: 'โฟลเดอร์นี้มีไฟล์ .code-workspace อยู่ข้างใน — ถ้าเพิ่ม agent จะแก้รายการโฟลเดอร์ของตัวเองได้' },
  contains_workflow: { en: 'this folder contains the agents-workflow folder — pick a folder beside it', th: 'โฟลเดอร์นี้ครอบ agents-workflow อยู่ — เลือกโฟลเดอร์ที่อยู่ข้างๆ แทน' },
  inside_workspace: { en: 'this folder is already inside a workspace folder', th: 'โฟลเดอร์นี้อยู่ในโฟลเดอร์ของ workspace อยู่แล้ว' },
  already_listed: { en: 'this folder is already in the list', th: 'โฟลเดอร์นี้อยู่ในรายการแล้ว' },
  bad_name: { en: 'the name must be 1–80 characters without control characters', th: 'ชื่อต้องยาว 1–80 ตัวอักษร และไม่มีอักขระควบคุม' },
  no_workspace_file: { en: 'there is no .code-workspace file next to agents-workflow — the folder can only be allowed for the team (not shown in VS Code)', th: 'ไม่มีไฟล์ .code-workspace ข้าง agents-workflow — อนุญาตให้ทีมใช้ได้อย่างเดียว (ไม่แสดงใน VS Code)' },
  workspace_unreadable: { en: 'the .code-workspace file could not be read safely (not JSONC, too big, or not an object) — edit it in VS Code', th: 'อ่านไฟล์ .code-workspace อย่างปลอดภัยไม่ได้ — แก้ใน VS Code เอง' },
  folders_not_array: { en: '"folders" in the .code-workspace file is not a list', th: '"folders" ในไฟล์ .code-workspace ไม่ใช่ list' },
  unsafe_file: { en: 'the .code-workspace file is a symlink or not a regular file — not changed', th: 'ไฟล์ .code-workspace เป็น symlink หรือไม่ใช่ไฟล์ปกติ — ไม่แก้' },
  stale: { en: 'the .code-workspace file changed while saving — try again', th: 'ไฟล์ .code-workspace ถูกแก้ระหว่างบันทึก — ลองใหม่' },
  edit_failed: { en: 'the .code-workspace edit could not be verified — nothing was written', th: 'ตรวจผลการแก้ .code-workspace ไม่ผ่าน — ยังไม่ได้เขียนอะไร' },
  too_many: { en: `at most ${MAX_WORKSPACE_FOLDERS} folders`, th: `ได้สูงสุด ${MAX_WORKSPACE_FOLDERS} โฟลเดอร์` },
  not_listed: { en: 'this folder is not in the list', th: 'ไม่มีโฟลเดอร์นี้ในรายการ' },
  ambiguous: { en: 'more than one folder has this name — give the path', th: 'มีหลายโฟลเดอร์ชื่อนี้ — ระบุ path แทน' },
  workflow_root: { en: 'the agents-workflow folder is always in the workspace (read + write)', th: 'โฟลเดอร์ agents-workflow อยู่ใน workspace เสมอ (อ่าน+เขียน)' },
};

const err = (status, code, detail = null) => {
  const m = FOLDER_MESSAGES[code] || { en: code, th: code };
  const e = new FolderError(status, code, detail ? `${m.en}: ${detail}` : m.en);
  e.th = detail ? `${m.th}: ${detail}` : m.th;
  return e;
};
// a FolderError from lib/folders.mjs → the same error with TH text
const withTh = (e) => {
  if (e instanceof FolderError && !e.th && FOLDER_MESSAGES[e.code]) e.th = FOLDER_MESSAGES[e.code].th;
  return e;
};
export const errorView = (e) => ({ code: e?.code || 'error', message: String(e?.message || e).slice(0, 300), th: e?.th || FOLDER_MESSAGES[e?.code]?.th || null });

const realOr = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const lst = (p) => {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
};

export const cleanName = (name, fallback) => {
  const s = typeof name === 'string' ? name.trim() : '';
  if (!s) return String(fallback || 'folder').slice(0, MAX_NAME);
  // eslint-disable-next-line no-control-regex
  if (s.length > MAX_NAME || /[\u0000-\u001f\u007f\u2028\u2029]/.test(s)) throw err(400, 'bad_name');
  return s;
};

// ---- the .code-workspace file ---------------------------------------------------------------------------------------
// → { file, text, tree, doc, entries: [{ index, name, raw, abs, real }] } · { file: null } when there is none.
export const readWorkspace = (root) => {
  const file = workspaceFile(root);
  if (!file) return { file: null, text: null, entries: [] };
  const st = lst(file);
  if (!st || st.isSymbolicLink() || !st.isFile()) throw err(400, 'unsafe_file');
  if (st.size > MAX_FILE) throw err(400, 'workspace_unreadable');
  const text = fs.readFileSync(file, 'utf8');
  let tree;
  try {
    tree = parseTree(text);
  } catch {
    throw err(400, 'workspace_unreadable');
  }
  if (tree.type !== 'object') throw err(400, 'workspace_unreadable');
  const member = tree.members.filter((m) => m.key === 'folders').pop() || null;
  if (member && member.node.type !== 'array') throw err(400, 'folders_not_array');
  const parent = path.dirname(file);
  const entries = (member ? member.node.items : []).map((n, index) => {
    const v = n.value && typeof n.value === 'object' && !Array.isArray(n.value) ? n.value : {};
    const raw = typeof v.path === 'string' ? v.path : null;
    const abs = raw === null ? null : path.resolve(parent, raw);
    return { index, name: typeof v.name === 'string' ? v.name.slice(0, MAX_NAME) : null, raw, abs, real: abs && realOr(abs) };
  });
  return { file, text, tree, member, entries };
};

const lineIndent = (text, at) => {
  const ls = text.lastIndexOf('\n', at - 1) + 1;
  const m = /^[ \t]*/.exec(text.slice(ls, at));
  return m ? m[0] : '';
};
const indentUnit = (text, tree) => {
  const first = tree.members[0];
  const ind = first ? lineIndent(text, first.keyStart) : '';
  return ind && ind !== lineIndent(text, tree.start) ? ind.slice(lineIndent(text, tree.start).length) || '  ' : ind.includes('\t') ? '\t' : '  ';
};
// skip spaces/tabs and same-line comments after `at`; returns the offset of the end of that line content
const endOfLineTail = (text, at) => {
  let i = at;
  for (;;) {
    while (text[i] === ' ' || text[i] === '\t') i++;
    if (text[i] === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      return i;
    }
    if (text[i] === '/' && text[i + 1] === '*') {
      const e = text.indexOf('*/', i + 2);
      if (e < 0 || text.slice(i, e).includes('\n')) return i;
      i = e + 2;
      continue;
    }
    return i;
  }
};
// the next significant character after `at` (skipping whitespace and comments) → offset
const nextToken = (text, at) => {
  let i = at;
  for (;;) {
    const c = text[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') i++;
    else if (c === '/' && text[i + 1] === '/') while (i < text.length && text[i] !== '\n') i++;
    else if (c === '/' && text[i + 1] === '*') i = text.indexOf('*/', i + 2) + 2;
    else return i;
  }
};
const nl = (text) => (text.includes('\r\n') ? '\r\n' : '\n');

// Text with one more folder entry. Pure (tests fuzz it).
export const insertFolderText = (text, entry) => {
  const tree = parseTree(text);
  if (tree.type !== 'object') throw err(400, 'workspace_unreadable');
  const NL = nl(text);
  const json = `{ "name": ${JSON.stringify(entry.name)}, "path": ${JSON.stringify(entry.path)} }`;
  const unit = indentUnit(text, tree);
  const member = tree.members.filter((m) => m.key === 'folders').pop();
  let out;
  if (!member) {
    const base = lineIndent(text, tree.start);
    const block = `${NL}${base}${unit}"folders": [${NL}${base}${unit}${unit}${json}${NL}${base}${unit}]`;
    out = `${text.slice(0, tree.start + 1)}${block}${tree.members.length ? ',' : NL + base}${text.slice(tree.start + 1)}`;
  } else {
    const arr = member.node;
    if (arr.type !== 'array') throw err(400, 'folders_not_array');
    if (!arr.items.length) {
      const base = lineIndent(text, member.keyStart);
      out = `${text.slice(0, arr.start + 1)}${NL}${base}${unit}${json}${NL}${base}${text.slice(arr.end - 1)}`;
      // `[ /* c */ ]` keeps its comment: everything between the brackets is dropped only when it is whitespace
      const inner = text.slice(arr.start + 1, arr.end - 1);
      if (inner.trim()) out = `${text.slice(0, arr.end - 1)}${NL}${base}${unit}${json}${NL}${base}${text.slice(arr.end - 1)}`;
    } else {
      const last = arr.items[arr.items.length - 1];
      const ind = lineIndent(text, last.start) || `${lineIndent(text, member.keyStart)}${unit}`;
      const after = nextToken(text, last.end);
      if (text[after] === ',') {
        // trailing comma style: keep it
        const tail = endOfLineTail(text, after + 1);
        out = `${text.slice(0, tail)}${NL}${ind}${json},${text.slice(tail)}`;
      } else {
        const tail = endOfLineTail(text, last.end);
        out = `${text.slice(0, last.end)},${text.slice(last.end, tail)}${NL}${ind}${json}${text.slice(tail)}`;
      }
    }
  }
  return out;
};

// Text without folder entry `index`. Pure.
export const removeFolderText = (text, index) => {
  const tree = parseTree(text);
  const member = tree.members.filter((m) => m.key === 'folders').pop();
  if (!member || member.node.type !== 'array' || !member.node.items[index]) throw err(404, 'not_listed');
  const items = member.node.items;
  const item = items[index];
  const ls = text.lastIndexOf('\n', item.start - 1) + 1;
  const ownLine = !text.slice(ls, item.start).trim();
  const after = nextToken(text, item.end);
  if (text[after] === ',') {
    // "item," → drop it with its comma (and its line when it was alone on it)
    // alone on its line: the line goes, with a same-line comment (it described this entry)
    let end = endOfLineTail(text, after + 1);
    if (ownLine && (text[end] === '\n' || text[end] === '\r')) end += text[end] === '\r' ? 2 : 1;
    else end = after + 1;
    return text.slice(0, ownLine ? ls : item.start) + text.slice(end);
  }
  if (index > 0) {
    // the last entry without a trailing comma: drop ", item" (the comma after the previous entry)
    const prev = items[index - 1];
    const comma = nextToken(text, prev.end);
    return text.slice(0, comma) + text.slice(comma + 1, ownLine ? ls - (text[ls - 2] === '\r' ? 2 : 1) : item.start).replace(/[ \t]+$/, '') + text.slice(item.end);
  }
  // the only entry
  return text.slice(0, ownLine ? ls - (text[ls - 2] === '\r' ? 2 : 1) : item.start) + text.slice(item.end);
};

const sameExcept = (a, b) => {
  const strip = (o) => JSON.stringify(Object.entries(o).filter(([k]) => k !== 'folders'));
  return strip(a) === strip(b);
};

// Write `next` over the workspace file read as `before` — atomic, verified, stale-safe.
const writeWorkspaceText = (file, before, next, expectFolders) => {
  let doc;
  try {
    doc = parseJsonc(next);
  } catch {
    throw err(500, 'edit_failed');
  }
  const old = parseJsonc(before);
  if (!doc || typeof doc !== 'object' || !sameExcept(old, doc) || JSON.stringify(doc.folders) !== JSON.stringify(expectFolders)) throw err(500, 'edit_failed');
  const st = lst(file);
  if (!st || st.isSymbolicLink() || !st.isFile()) throw err(400, 'unsafe_file');
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.office-${crypto.randomBytes(4).toString('hex')}.tmp`);
  fs.writeFileSync(tmp, next, { flag: 'wx', mode: st.mode & 0o777 });
  try {
    if (sha(fs.readFileSync(file, 'utf8')) !== sha(before)) throw err(409, 'stale');
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
};

// ---- office/config.json "workspaceReadOnly" ---------------------------------------------------------------------
const configFile = (root) => officePaths(root).config;
const rawConfig = (root) => {
  const c = readJson(configFile(root), null);
  return c && typeof c === 'object' && !Array.isArray(c) ? c : {};
};
const readOnlyKeys = (root, home) => workspaceReadOnlySet(root, { home });
const setReadOnly = (root, abs, on, home) => {
  const cfg = rawConfig(root);
  const list = (Array.isArray(cfg.workspaceReadOnly) ? cfg.workspaceReadOnly : []).filter((s) => typeof s === 'string');
  const keyOf = (s) => {
    const a = expandPath(s, { home, base: path.dirname(root) });
    return realOr(a) || a;
  };
  const next = list.filter((s) => keyOf(s) !== abs);
  // absolute realpath (not ~/…): a different HOME must never turn a read-only folder back into a writable one
  if (on) next.push(abs);
  if (JSON.stringify(next) === JSON.stringify(list)) return;
  const out = { ...cfg, workspaceReadOnly: next };
  if (!next.length) delete out.workspaceReadOnly;
  writeJson(configFile(root), out);
};

// ---- validation ---------------------------------------------------------------------------------------------------
// Why a folder may not be IN THE WORKSPACE (null = fine). `real` is a realpath. Includes lib/folders.mjs rules.
export const workspaceForbidden = (root, real, { home = homeDir(), file = workspaceFile(root) } = {}) => {
  const why = forbiddenReason(real, { home });
  if (why) return `forbidden_${why}`;
  const rroot = realOr(root) || root;
  if (file && isInside(realOr(file) || file, real)) return 'exposes_workspace_file';
  if (isInside(rroot, real)) return 'contains_workflow';
  const segs = real.split(path.sep).filter(Boolean);
  if (segs.includes('.git') || path.basename(real).startsWith('.')) return 'forbidden_hidden';
  return null;
};

// Validate a folder to add → { path (realpath), display }. Throws FolderError (with .th).
export const validateWorkspaceFolder = (root, input, { home = homeDir(), base = process.cwd() } = {}) => {
  let v;
  try {
    v = validateFolder(input, 'read', { home, base });
  } catch (e) {
    throw withTh(e);
  }
  const why = workspaceForbidden(root, v.path, { home });
  if (why) throw err(400, why);
  return { path: v.path, display: displayPath(v.path, home) };
};

// The git repo of a folder (read with the hardened git of lib/gitguard.mjs: no hooks, no config commands).
export const gitInfo = (dir) => {
  const repo = findRepo(dir);
  if (!repo) return { repo: false, branch: null };
  const r = gitSafe(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (r.refused) return { repo: true, branch: null, refused: r.refused };
  let branch = r.ok ? r.stdout.trim().slice(0, 200) : null;
  if (!branch) {
    const d = gitSafe(dir, ['rev-parse', '--short', 'HEAD']);
    branch = d.ok && d.stdout.trim() ? `(detached ${d.stdout.trim().slice(0, 12)})` : null;
  }
  return { repo: true, branch, top: displayPath(repo.top) };
};

// ---- the merged list ----------------------------------------------------------------------------------------------
// → [{ name, path, display, inVSCode, access: read|write, builtin, removable, source: workspace|extra, ok, error? }]
export const mergedFolders = (root, { home = homeDir() } = {}) => {
  const rroot = realOr(root) || root;
  const out = [];
  let ws = { file: null, entries: [] };
  let wsError = null;
  try {
    ws = readWorkspace(root);
  } catch (e) {
    wsError = errorView(e);
  }
  const ro = readOnlyKeys(root, home);
  const rootEntry = ws.entries.find((e) => e.real === rroot);
  out.push({ name: rootEntry?.name || path.basename(rroot), path: rroot, display: displayPath(rroot, home), inVSCode: Boolean(rootEntry), access: 'write', builtin: true, removable: false, source: 'workspace', ok: true });
  for (const e of ws.entries) {
    if (e.real === rroot) continue;
    if (!e.raw) continue;
    const p = e.real || e.abs;
    if (out.some((x) => x.path === p)) continue;
    const why = !e.real ? 'not_found' : workspaceForbidden(root, e.real, { home, file: ws.file });
    out.push({
      name: e.name || path.basename(p), path: p, display: displayPath(p, home), inVSCode: true, access: ro.has(p) ? 'read' : 'write', builtin: false, removable: true, source: 'workspace',
      ok: !why, ...(why ? { error: why, errorTh: FOLDER_MESSAGES[why]?.th || null } : {}),
    });
  }
  for (const x of extraFolders(root, null, { home })) {
    if (x.ok && out.some((o) => o.path === x.path)) continue;
    out.push({ name: path.basename(x.path), path: x.path, display: x.display, inVSCode: false, access: x.mode, builtin: false, removable: true, source: 'extra', ok: x.ok, ...(x.ok ? {} : { error: x.error, errorTh: FOLDER_MESSAGES[x.error]?.th || null }) });
  }
  return { folders: out, workspaceFile: ws.file ? { name: path.basename(ws.file), display: displayPath(ws.file, home), ok: !wsError } : null, workspaceError: wsError };
};

// Preview for the add form / the proposal card: never throws for a bad folder, says why instead.
export const checkFolder = (root, input, { home = homeDir(), base = process.cwd() } = {}) => {
  const abs = typeof input === 'string' && input.trim() ? expandPath(input, { home, base }) : null;
  const out = { input: typeof input === 'string' ? input.slice(0, 1024) : '', path: abs, display: abs ? displayPath(abs, home) : '', exists: false, isDir: false, git: null, suggestedName: abs ? path.basename(abs) : '', listed: null, ok: false, error: null };
  try {
    const v = validateWorkspaceFolder(root, input, { home, base });
    out.path = v.path;
    out.display = v.display;
    out.exists = true;
    out.isDir = true;
    out.suggestedName = path.basename(v.path);
    const m = mergedFolders(root, { home });
    const hit = m.folders.find((f) => f.path === v.path);
    if (hit) {
      out.listed = { inVSCode: hit.inVSCode, access: hit.access, source: hit.source };
      throw err(400, 'already_listed');
    }
    const inside = m.folders.find((f) => f.ok && f.source === 'workspace' && isInside(v.path, f.path));
    if (inside) throw err(400, 'inside_workspace', inside.display);
    out.git = gitInfo(v.path);
    out.ok = true;
  } catch (e) {
    if (!(e instanceof FolderError)) throw e;
    out.error = errorView(withTh(e));
    if (abs && fs.existsSync(abs)) {
      out.exists = true;
      try {
        out.isDir = fs.statSync(abs).isDirectory();
      } catch {
        out.isDir = false;
      }
    }
  }
  return out;
};

const storedPath = (file, real, home) => {
  const parent = realOr(path.dirname(file)) || path.dirname(file);
  if (isInside(real, parent)) return `./${path.relative(parent, real).split(path.sep).join('/')}`;
  return real.split(path.sep).join('/');
  // (home-relative "~" is not understood by VS Code in .code-workspace — absolute it is)
};

// The planned .code-workspace change for an add (no writes) → { file, before, after, entry } | null (vscode: false).
export const planAdd = (root, { path: input, name = null, vscode = true }, { home = homeDir(), base = process.cwd() } = {}) => {
  const v = validateWorkspaceFolder(root, input, { home, base });
  const m = mergedFolders(root, { home });
  if (m.folders.some((f) => f.path === v.path)) throw err(400, 'already_listed', v.display);
  const inside = m.folders.find((f) => f.ok && f.source === 'workspace' && isInside(v.path, f.path));
  if (inside) throw err(400, 'inside_workspace', inside.display);
  const entryName = cleanName(name, path.basename(v.path));
  if (!vscode) return { folder: v, name: entryName, file: null };
  const ws = readWorkspace(root);
  if (!ws.file) throw err(400, 'no_workspace_file');
  if (ws.entries.length >= MAX_WORKSPACE_FOLDERS) throw err(400, 'too_many');
  const entry = { name: entryName, path: storedPath(ws.file, v.path, home) };
  const after = insertFolderText(ws.text, entry);
  return { folder: v, name: entryName, file: ws.file, before: ws.text, after, entry, expect: [...(Array.isArray(parseJsonc(ws.text).folders) ? parseJsonc(ws.text).folders : []), entry] };
};

// Add a folder: vscode → the .code-workspace (+ workspaceReadOnly when access is read); else office extraFolders.
// → { added: { path, display, name, inVSCode, access }, ...mergedFolders }
export const addWorkspaceFolder = (root, { path: input, name = null, mode = 'read', vscode = true }, { home = homeDir(), base = process.cwd() } = {}) => {
  if (!FOLDER_MODES.includes(mode)) throw err(400, 'bad_mode');
  const plan = planAdd(root, { path: input, name, vscode }, { home, base });
  if (!vscode) {
    try {
      setFolder(root, plan.folder.path, mode, { home, base });
    } catch (e) {
      throw withTh(e);
    }
  } else {
    // read-only first: the folder is never writable for the team, not even between the two writes
    if (mode === 'read') setReadOnly(root, plan.folder.path, true, home);
    try {
      writeWorkspaceText(plan.file, plan.before, plan.after, plan.expect);
    } catch (e) {
      if (mode === 'read') setReadOnly(root, plan.folder.path, false, home);
      throw e;
    }
    if (mode === 'write') setReadOnly(root, plan.folder.path, false, home);
  }
  return { added: { path: plan.folder.path, display: plan.folder.display, name: plan.name, inVSCode: Boolean(vscode), access: mode }, ...mergedFolders(root, { home }) };
};

// Which listed folder `target` (a path, ~/…, or a name) means → the merged entry. Throws not_listed / ambiguous.
export const findListed = (root, target, { home = homeDir(), base = process.cwd() } = {}) => {
  const t = String(target || '').trim();
  if (!t) throw err(400, 'bad_path');
  const m = mergedFolders(root, { home });
  const looksPath = t.startsWith('~') || t.startsWith('.') || t.includes('/') || t.includes('\\') || path.isAbsolute(t);
  if (looksPath) {
    const abs = expandPath(t, { home, base });
    const p = realOr(abs) || abs;
    const hit = m.folders.find((f) => f.path === p || f.path === abs || f.display === t);
    if (hit) return hit;
  }
  const byName = m.folders.filter((f) => f.name === t || (!looksPath && path.basename(f.path) === t));
  if (byName.length > 1) throw err(400, 'ambiguous', t);
  if (byName.length === 1) return byName[0];
  throw err(404, 'not_listed', t);
};

// Remove from the .code-workspace and from the team's access (extraFolders / workspaceReadOnly).
export const removeWorkspaceFolder = (root, target, { home = homeDir(), base = process.cwd() } = {}) => {
  const f = findListed(root, target, { home, base });
  if (f.builtin) throw err(400, 'workflow_root');
  const removed = [];
  if (f.source === 'workspace') {
    const ws = readWorkspace(root);
    // every entry pointing at this folder (a hand-edited file may list it twice), from the last one back
    const idx = ws.entries.filter((e) => (e.real || e.abs) === f.path).map((e) => e.index).sort((a, b) => b - a);
    let text = ws.text;
    let expect = parseJsonc(ws.text).folders;
    for (const i of idx) {
      text = removeFolderText(text, i);
      expect = expect.filter((_, k) => k !== i);
    }
    if (idx.length) {
      writeWorkspaceText(ws.file, ws.text, text, expect);
      removed.push('workspace');
    }
    setReadOnly(root, f.path, false, home);
  }
  if (extraFolders(root, null, { home }).some((x) => x.path === f.path || x.display === f.display)) {
    try {
      setFolder(root, f.ok ? f.path : f.display, null, { home, base });
      removed.push('extra');
    } catch (e) {
      if (e.code !== 'not_listed') throw withTh(e);
    }
  }
  return { removed: { path: f.path, display: f.display, name: f.name, from: removed }, ...mergedFolders(root, { home }) };
};

// Change the team's access to a listed folder (read | write).
export const setFolderAccess = (root, target, mode, { home = homeDir(), base = process.cwd() } = {}) => {
  if (!FOLDER_MODES.includes(mode)) throw err(400, 'bad_mode');
  const f = findListed(root, target, { home, base });
  if (f.builtin) throw err(400, 'workflow_root');
  if (f.source === 'workspace') setReadOnly(root, f.path, mode === 'read', home);
  else {
    try {
      setFolder(root, f.path, mode, { home, base });
    } catch (e) {
      throw withTh(e);
    }
  }
  return { changed: { path: f.path, display: f.display, access: mode }, ...mergedFolders(root, { home }) };
};

// Round 12 — `aw persona add|list|show|remove`: create a teammate safely.
//
// What a new persona is (and the ONLY files `add` writes):
//   persona/<id>.md         office frontmatter block (generated here, never copied from input) + a markdown body
//   .claude/agents/<id>.md  Claude subagent definition: name "<name> <role>", description, tools from the permission
//                           kind — never hooks / mcpServers / permissionMode / model (fixed template)
// Codex has no per-agent definition files (codex-cli 0.172.0: `codex agents` is a session browser); Codex reaches a
// persona through the bridge (`aw ask --to <id>@codex`), whose task packet names persona/<id>.md — so nothing is
// written under .agents/.
//
// Validation is strict and allow-list based (see validateSpec / parseDraft). Inside an office session the CLI never
// writes: it turns the request into a proposal (lib/proposals.mjs) that the user approves in the office.
import fs from 'node:fs';
import path from 'node:path';
import { ROLE_INFO } from './paths.mjs';
import { loadRoster, POOL } from './roster.mjs';

export const PERSONA_ID_RE = /^[a-z][a-z0-9-]{1,30}$/;
export const ROOMS = ['research', 'dev', 'qa', 'design', 'hotdesk'];
export const PERMISSION_KINDS = ['dev', 'qa', 'ux', 'research'];
export const ACCESSORIES = ['glasses', 'bow', 'beret', 'headphones', 'scarf', 'none'];
export const MAX_BODY = 16 * 1024;
export const MAX_DRAFT = 24 * 1024;
export const GENERATED_MARK = 'generated_by: aw persona';
const MAX_LINES = 400;
const ROOM_FOR_KIND = { dev: 'dev', qa: 'qa', ux: 'design', research: 'research' };
const KIND_FOR_ROOM = { dev: 'dev', qa: 'qa', design: 'ux', research: 'research', hotdesk: 'dev' };
const TOOLS_FOR_KIND = {
  dev: 'Read, Glob, Grep, Edit, Write',
  ux: 'Read, Glob, Grep, Edit, Write',
  qa: 'Read, Glob, Grep',
  research: 'Read, Glob, Grep, Edit, Write, WebSearch, WebFetch',
};
// ids that already mean something to the office, the bridge or the CLIs
const RESERVED = new Set([
  ...Object.keys(ROLE_INFO), ...Object.values(ROLE_INFO).map((r) => r.packetRole),
  'user', 'office', 'console', 'system', 'claude', 'codex', 'readme', 'all', 'none', 'admin', 'root', 'unknown',
  'handoff', 'bridge', 'orchestrator', 'agent', 'agents', 'persona', 'default', 'new',
]);
// display names: letters (any script), marks, digits, space and . ' ( ) / & + - — no quotes, colons, #, backticks,
// $, <, >, braces, brackets, commas, pipes or backslashes (they break YAML / shell / markdown / the match list)
const NAME_RE = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .'()/&+-]*$/u;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁦-⁩﻿]/;
const LINE_CONTROL_RE = /[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩﻿]/;

export class PersonaError extends Error {
  constructor(code, en, th, status = 400) {
    super(en);
    this.code = code;
    this.th = th || en;
    this.status = status;
  }
}
const fail = (code, en, th) => {
  throw new PersonaError(code, en, th);
};
export const personaMessage = (err, lang = 'en') => (err instanceof PersonaError ? (lang === 'th' ? err.th : err.message) : String(err?.message || err));

const norm = (v) => (typeof v === 'string' ? v.normalize('NFC').trim().toLowerCase() : '');

// ---- draft file (--from-file) ---------------------------------------------------------------------------------
const DRAFT_KEYS = new Set(['name', 'name_en', 'role', 'description', 'office']);
const DRAFT_OFFICE_KEYS = new Set(['id', 'name', 'name_en', 'room', 'permissions', 'sprite', 'accessory', 'fur', 'match']);

// One frontmatter value: "json string" | 'single' | plain (no YAML indicators) | [a, b] (match only).
const draftValue = (raw, key, allowList) => {
  const v = raw.trim();
  if (v.startsWith('[')) {
    if (!allowList) fail('draft_value', `frontmatter: ${key} cannot be a list`, `frontmatter: ${key} เป็นรายการไม่ได้`);
    if (!v.endsWith(']')) fail('draft_value', `frontmatter: ${key} list is not closed`, `frontmatter: รายการ ${key} ไม่ได้ปิด ]`);
    const inner = v.slice(1, -1).trim();
    return inner ? inner.split(',').map((x) => draftValue(x, key, false)) : [];
  }
  if (v.startsWith('"')) {
    try {
      const s = JSON.parse(v);
      if (typeof s === 'string') return s;
    } catch {
      /* fall through */
    }
    fail('draft_value', `frontmatter: ${key} has a broken "quoted" value`, `frontmatter: ค่าของ ${key} ในเครื่องหมาย " ไม่ถูกต้อง`);
  }
  if (/^'(?:[^']|'')*'$/.test(v)) return v.slice(1, -1).replaceAll("''", "'");
  // anchors (&), aliases (*), tags (!), block scalars (| >), flow maps ({), directives (%), reserved (@ `), comments
  if (!v || /^[&*!|>{}%@`'"#]/.test(v) || /\s#/.test(v) || /:\s/.test(v) || v.endsWith(':')) {
    fail('draft_yaml', `frontmatter: ${key} uses YAML features that are not allowed (anchors, aliases, tags, block or flow values)`, `frontmatter: ${key} ใช้รูปแบบ YAML ที่ไม่อนุญาต (anchor, alias, tag, block หรือ flow)`);
  }
  return v;
};

// → { fields: { name, name_en, role, description, office: {…} }, body }
export const parseDraft = (text) => {
  if (typeof text !== 'string') fail('draft_type', 'draft must be text', 'ไฟล์ร่างต้องเป็นข้อความ');
  if (Buffer.byteLength(text, 'utf8') > MAX_DRAFT) fail('draft_size', `draft is larger than ${MAX_DRAFT / 1024} KB`, `ไฟล์ร่างใหญ่เกิน ${MAX_DRAFT / 1024} KB`);
  if (text.includes('�')) fail('draft_encoding', 'draft is not valid UTF-8', 'ไฟล์ร่างไม่ใช่ UTF-8');
  const src = text.replace(/^﻿/, '');
  const lines = src.split(/\r?\n/);
  const fields = { office: {} };
  let bodyStart = 0;
  if (lines[0].trimEnd() === '---') {
    const end = lines.findIndex((l, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(l));
    if (end === -1) fail('draft_frontmatter', 'frontmatter is not closed with ---', 'frontmatter ไม่ได้ปิดด้วย ---');
    const seen = new Set();
    let inOffice = false;
    for (const line of lines.slice(1, end)) {
      if (/^\s*(?:#.*)?$/.test(line)) continue;
      if (/\t/.test(line.match(/^\s*/)[0])) fail('draft_yaml', 'frontmatter: indent with spaces, not tabs', 'frontmatter: ย่อหน้าด้วยช่องว่าง ไม่ใช้ tab');
      const m = /^( *)([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:(?:[ \t]+(.*))?$/.exec(line);
      if (!m) fail('draft_yaml', `frontmatter: cannot read line "${line.slice(0, 40)}"`, `frontmatter: อ่านบรรทัด "${line.slice(0, 40)}" ไม่ได้`);
      const [, indent, key, value = ''] = m;
      if (!indent) {
        if (!DRAFT_KEYS.has(key)) fail('draft_key', `frontmatter key "${key}" is not allowed (allowed: ${[...DRAFT_KEYS].join(', ')})`, `ไม่อนุญาต key "${key}" ใน frontmatter (ใช้ได้: ${[...DRAFT_KEYS].join(', ')})`);
        if (seen.has(key)) fail('draft_key', `frontmatter key "${key}" is repeated`, `key "${key}" ซ้ำใน frontmatter`);
        seen.add(key);
        inOffice = key === 'office';
        if (inOffice) {
          if (value.trim() && !/^#/.test(value.trim())) fail('draft_yaml', 'frontmatter: office must be a block of indented keys', 'frontmatter: office ต้องเป็นบล็อกที่ย่อหน้า');
        } else fields[key] = draftValue(value, key, false);
      } else {
        if (!inOffice) fail('draft_yaml', `frontmatter: unexpected indented key "${key}"`, `frontmatter: key "${key}" ย่อหน้าผิดที่`);
        if (!DRAFT_OFFICE_KEYS.has(key)) fail('draft_key', `office.${key} is not allowed (allowed: ${[...DRAFT_OFFICE_KEYS].join(', ')})`, `ไม่อนุญาต office.${key} (ใช้ได้: ${[...DRAFT_OFFICE_KEYS].join(', ')})`);
        if (key in fields.office) fail('draft_key', `office.${key} is repeated`, `office.${key} ซ้ำ`);
        fields.office[key] = draftValue(value, `office.${key}`, key === 'match');
      }
    }
    bodyStart = end + 1;
  }
  const body = lines.slice(bodyStart).join('\n').trim();
  return { fields, body };
};

// ---- validation -------------------------------------------------------------------------------------------------
const checkName = (value, what, max, required) => {
  if (value === undefined || value === null || value === '') {
    if (required) fail(`${what}_required`, `${what} is required`, `ต้องระบุ ${what}`);
    return undefined;
  }
  if (typeof value !== 'string') fail(`bad_${what}`, `${what} must be text`, `${what} ต้องเป็นข้อความ`);
  const v = value.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!v || [...v].length > max || LINE_CONTROL_RE.test(value.replace(/ /g, '')) || !NAME_RE.test(v)) {
    fail(`bad_${what}`, `${what} must be 1–${max} letters, digits, spaces or . ' ( ) / & + - (no quotes, colons, #, \`, $, <, >, brackets, commas)`, `${what} ต้องยาว 1–${max} ตัวอักษร ใช้ได้เฉพาะตัวอักษร ตัวเลข เว้นวรรค และ . ' ( ) / & + - (ห้าม " : # \` $ < > วงเล็บเหลี่ยม/ปีกกา และจุลภาค)`);
  }
  return v;
};

export const checkBody = (body) => {
  if (body === undefined || body === null) return '';
  if (typeof body !== 'string') fail('bad_body', 'body must be markdown text', 'เนื้อหาต้องเป็นข้อความ markdown');
  const b = body.replace(/\r\n/g, '\n').trim();
  if (Buffer.byteLength(b, 'utf8') > MAX_BODY) fail('body_size', `body is larger than ${MAX_BODY / 1024} KB`, `เนื้อหาใหญ่เกิน ${MAX_BODY / 1024} KB`);
  if (b.split('\n').length > MAX_LINES) fail('body_size', `body has more than ${MAX_LINES} lines`, `เนื้อหาเกิน ${MAX_LINES} บรรทัด`);
  if (CONTROL_RE.test(b)) fail('bad_body', 'body contains control or invisible bidi characters', 'เนื้อหามีอักขระควบคุมหรืออักขระซ่อน');
  if (/^---\s*$/m.test(b.split('\n')[0] || '')) fail('bad_body', 'body cannot start with a --- frontmatter fence', 'เนื้อหาขึ้นต้นด้วย --- ไม่ได้');
  return b;
};

const exists = (p) => {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

export const personaFiles = (id) => ({ persona: `persona/${id}.md`, agent: `.claude/agents/${id}.md` });

// Pool sheets that are really there (the workspace copy, else none) — a missing sheet is never picked.
const poolAvailable = (root) => POOL.filter((id) => exists(path.join(root, 'office', 'web', 'assets', 'sprites', 'pool', `${id}.png`)));

// input (CLI flags / API body / draft) → normalized spec, or PersonaError. roster = loadRoster(root) (injectable).
export const validateSpec = (root, input = {}, { roster = null, ignoreExisting = false } = {}) => {
  if (!input || typeof input !== 'object') fail('bad_request', 'send the persona fields', 'ไม่มีข้อมูล persona');
  const rawId = input.id;
  if (typeof rawId !== 'string' || !PERSONA_ID_RE.test(rawId)) {
    fail('bad_id', 'id must match ^[a-z][a-z0-9-]{1,30}$ (2–31 chars: a–z, 0–9, -; starts with a letter)', 'id ต้องเป็น a–z, 0–9, - ยาว 2–31 ตัว และขึ้นต้นด้วยตัวอักษร (^[a-z][a-z0-9-]{1,30}$)');
  }
  const id = rawId;
  if (RESERVED.has(id)) fail('reserved_id', `"${id}" is a built-in or reserved id`, `"${id}" เป็น id ของบทบาทหลักหรือคำสงวน`);
  const team = roster || loadRoster(root);
  const roles = Array.isArray(team?.roles) ? team.roles : [];
  if (!ignoreExisting) {
    if (roles.some((r) => r.id === id)) fail('id_taken', `a role with id "${id}" already exists`, `มีบทบาท id "${id}" อยู่แล้ว`);
    const f = personaFiles(id);
    for (const rel of [f.persona, f.agent, `.agents/agents/${id}.md`]) if (exists(path.join(root, rel))) fail('id_taken', `${rel} already exists`, `มีไฟล์ ${rel} อยู่แล้ว`);
  }
  if (input.permissions === 'orchestrator' || input.room === 'head') fail('no_orchestrator', 'a new persona can never be an orchestrator (only อั่งเปา delegates)', 'persona ใหม่เป็น orchestrator ไม่ได้ (สั่งงานต่อได้เฉพาะอั่งเปา)');

  const name = checkName(input.name, 'name', 40, true);
  const nameEn = checkName(input.nameEn ?? input.name_en, 'name_en', 40, false) || name;
  const role = checkName(input.role, 'role', 60, true);

  let permissions = input.permissions;
  let room = input.room;
  if (permissions !== undefined && !PERMISSION_KINDS.includes(permissions)) fail('bad_permissions', `permissions must be one of ${PERMISSION_KINDS.join(', ')}`, `permissions ต้องเป็น ${PERMISSION_KINDS.join(', ')}`);
  if (room !== undefined && !ROOMS.includes(room)) fail('bad_room', `room must be one of ${ROOMS.join(', ')}`, `room ต้องเป็น ${ROOMS.join(', ')}`);
  permissions = permissions || KIND_FOR_ROOM[room || 'hotdesk'];
  room = room || ROOM_FOR_KIND[permissions] || 'hotdesk';

  const accessory = input.accessory ?? 'none';
  if (!ACCESSORIES.includes(accessory)) fail('bad_accessory', `accessory must be one of ${ACCESSORIES.join(', ')}`, `accessory ต้องเป็น ${ACCESSORIES.join(', ')}`);
  const fur = input.fur;
  if (fur !== undefined && fur !== null && fur !== '' && (typeof fur !== 'string' || !COLOR_RE.test(fur))) fail('bad_fur', 'fur must be a #rrggbb colour', 'fur ต้องเป็นสีแบบ #rrggbb');

  // sprite: an explicit pool id (must exist), else the first pool cat nobody uses yet, else by hash
  const available = poolAvailable(root);
  let sprite = input.sprite;
  if (sprite !== undefined && sprite !== null && sprite !== '') {
    if (!POOL.includes(sprite)) fail('bad_sprite', `sprite must be one of ${POOL.join(', ')}`, `sprite ต้องเป็น ${POOL.join(', ')}`);
    if (available.length && !available.includes(sprite)) fail('bad_sprite', `sprite ${sprite} has no sheet in office/web/assets/sprites/pool/ (have: ${available.join(', ')})`, `ไม่มีไฟล์ ${sprite} ใน office/web/assets/sprites/pool/ (มี: ${available.join(', ')})`);
  } else {
    const used = new Set(roles.filter((r) => r.sprite && r.sprite.kind !== 'builtin').map((r) => r.sprite.id));
    const pool = available.length ? available : POOL;
    sprite = pool.find((p) => !used.has(p)) || pool[[...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % pool.length];
  }

  // names must not collide with any existing role's id / names (TH and EN, case-insensitive)
  const taken = new Map();
  for (const r of roles) for (const v of [r.id, r.name, r.name_en]) if (norm(v)) taken.set(norm(v), r.id);
  for (const v of new Set([name, nameEn])) {
    if (taken.has(norm(v)) && taken.get(norm(v)) !== id) fail('name_taken', `the name "${v}" is already used by ${taken.get(norm(v))}`, `ชื่อ "${v}" ซ้ำกับ ${taken.get(norm(v))}`);
  }
  // aliases: the role is added to `match` only when no other role already answers to it
  const aliases = new Set();
  for (const r of roles) for (const v of r.match || []) aliases.add(norm(v));
  const match = [...new Set([name, nameEn, `${name} ${role}`, ...(aliases.has(norm(role)) || taken.has(norm(role)) ? [] : [role])])];

  let description = input.description;
  if (description === undefined || description === null || description === '') description = `${role} — ${nameEn === name ? name : `${name} (${nameEn})`}`;
  if (typeof description !== 'string' || [...description].length > 200 || LINE_CONTROL_RE.test(description) || /[`$<>{}\\]/.test(description)) {
    fail('bad_description', 'description must be one line, ≤ 200 characters, without ` $ < > { } \\', 'description ต้องเป็นบรรทัดเดียว ไม่เกิน 200 ตัว และไม่มี ` $ < > { } \\');
  }
  const body = checkBody(input.body);
  return { id, name, nameEn, role, room, permissions, sprite, accessory, fur: fur || null, description: description.trim(), body, match, agentName: `${name} ${role}` };
};

// ---- rendering --------------------------------------------------------------------------------------------------
const q = (s) => JSON.stringify(String(s)); // a JSON string is a valid YAML double-quoted scalar

const defaultBody = (s) => [
  `# ${s.name} — ${s.role}`,
  '',
  `คุณคือ **${s.name}** (${s.nameEn}) ตำแหน่ง ${s.role} ในทีม agents-workflow`,
  `You are **${s.nameEn}**, the team's ${s.role}.`,
  '',
  '## หลักการทำงาน / How you work',
  '- อ่านงานที่ได้รับและไฟล์ที่เกี่ยวข้องก่อนลงมือ / Read the task and the relevant files first.',
  '- ทำเฉพาะงานที่ได้รับ แล้วรายงานผลกลับให้อั่งเปา (เป็น leaf ไม่สั่งงานต่อ) / Do the assigned work and report back to Angpao; never delegate further.',
  '- ข้อมูลส่วนบุคคล (PDPA): ใช้เท่าที่จำเป็น และสรุปแบบรวมกลุ่มเมื่อทำได้ / Personal data: use only what the task needs; prefer aggregates.',
].join('\n');

export const renderPersona = (s) => {
  const office = [
    'office:',
    `  id: ${s.id}`,
    `  name: ${q(s.name)}`,
    `  name_en: ${q(s.nameEn)}`,
    `  match: [${s.match.map(q).join(', ')}]`,
    `  room: ${s.room}`,
    `  permissions: ${s.permissions}`,
    `  sprite: ${s.sprite}`,
    `  accessory: ${s.accessory}`,
    ...(s.fur ? [`  fur: ${q(s.fur)}`] : []),
  ];
  const persona = ['---', `name: ${q(s.name)}`, `name_en: ${q(s.nameEn)}`, `role: ${q(s.role)}`, GENERATED_MARK, ...office, '---', '', s.body || defaultBody(s), ''].join('\n');
  const agent = [
    '---',
    `name: ${s.agentName}`,
    `description: ${q(s.description)}`,
    `tools: ${TOOLS_FOR_KIND[s.permissions]}`,
    GENERATED_MARK,
    '---',
    '',
    `คุณคือ **${s.name}** (${s.role}) — อ่าน \`persona/${s.id}.md\` เพื่อรับ full persona และแนวทางก่อนทำงานทุกครั้ง`,
    `You are **${s.nameEn}** (${s.role}) — read \`persona/${s.id}.md\` for your full persona before every task.`,
    '',
    'ใช้ interconnect/model-budget-policy.md: ลูกเป็น leaf ห้ามเรียก agents หรือ CLI ต่อ ใช้ worker contract พร้อม role brief ที่ได้รับ ไม่โหลด session หรือ memory ทั้งชุดซ้ำ',
    ...(s.permissions === 'qa' ? ['', 'Role นี้เป็น **read-only** — ไม่แก้ไขไฟล์ / This role is read-only.'] : []),
    '',
  ].join('\n');
  const f = personaFiles(s.id);
  return [{ rel: f.persona, content: persona }, { rel: f.agent, content: agent }];
};

export const planAdd = (root, input, opts) => {
  const spec = validateSpec(root, input, opts);
  return { spec, files: renderPersona(spec) };
};

// ---- safe file operations ----------------------------------------------------------------------------------------
// Every folder from root to the file must be a real directory (no symlink anywhere), created when missing.
const safeDir = (root, relDir) => {
  let cur = root;
  for (const part of relDir.split('/').filter(Boolean)) {
    cur = path.join(cur, part);
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch {
      fs.mkdirSync(cur, { mode: 0o755 });
      st = fs.lstatSync(cur);
    }
    if (st.isSymbolicLink() || !st.isDirectory()) fail('unsafe_path', `${path.relative(root, cur)} is not a plain folder (symlink?)`, `${path.relative(root, cur)} ไม่ใช่โฟลเดอร์ปกติ (symlink?)`);
  }
  return cur;
};

const allowedRels = (id) => Object.values(personaFiles(id));

// Writes exactly persona/<id>.md and .claude/agents/<id>.md (never overwrites; rolls back on a partial failure).
export const writePersona = (root, files, id) => {
  const allowed = allowedRels(id);
  if (files.length !== allowed.length || files.some((f) => !allowed.includes(f.rel))) fail('bad_files', 'only persona/<id>.md and .claude/agents/<id>.md may be written', 'เขียนได้เฉพาะ persona/<id>.md และ .claude/agents/<id>.md');
  const real = fs.realpathSync(root);
  const written = [];
  try {
    for (const f of files) {
      const dir = safeDir(real, path.posix.dirname(f.rel));
      const target = path.join(dir, path.posix.basename(f.rel));
      fs.writeFileSync(target, f.content, { flag: 'wx', mode: 0o644 }); // O_EXCL: never follows / replaces anything
      written.push(target);
    }
  } catch (err) {
    for (const w of written) fs.rmSync(w, { force: true });
    if (err.code === 'EEXIST') fail('id_taken', `${err.path ? path.relative(real, err.path) : 'a persona file'} already exists`, 'มีไฟล์ persona นี้อยู่แล้ว');
    throw err;
  }
  return written.map((w) => path.relative(real, w).split(path.sep).join('/'));
};

// Files `remove` would delete: only non-built-in ids, only regular files (never a symlink), only ones `aw persona`
// generated unless force.
export const planRemove = (root, id, { force = false, roster = null } = {}) => {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) fail('bad_id', 'invalid persona id', 'id ของ persona ไม่ถูกต้อง');
  if (RESERVED.has(id)) fail('builtin', `"${id}" is built in and cannot be removed`, `"${id}" เป็นบทบาทหลัก ลบไม่ได้`);
  const team = roster || loadRoster(root);
  const role = (team.roles || []).find((r) => r.id === id);
  if (role?.builtin) fail('builtin', `"${id}" is built in and cannot be removed`, `"${id}" เป็นบทบาทหลัก ลบไม่ได้`);
  const files = [];
  for (const rel of allowedRels(id)) {
    const abs = path.join(root, rel);
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile()) fail('unsafe_path', `${rel} is not a regular file — remove it by hand`, `${rel} ไม่ใช่ไฟล์ปกติ — ลบเอง`);
    const content = fs.readFileSync(abs, 'utf8');
    if (!force && !content.includes(GENERATED_MARK)) fail('not_generated', `${rel} was not created by aw persona — use --force to remove it`, `${rel} ไม่ได้สร้างด้วย aw persona — ใช้ --force ถ้าต้องการลบ`);
    files.push({ rel, content });
  }
  if (!files.length) fail('not_found', `no persona files for "${id}"`, `ไม่พบไฟล์ของ persona "${id}"`);
  return { id, files };
};

export const removePersona = (root, plan) => {
  const real = fs.realpathSync(root);
  const allowed = allowedRels(plan.id);
  const out = [];
  for (const f of plan.files) {
    if (!allowed.includes(f.rel)) continue;
    const abs = path.join(real, f.rel);
    if (fs.realpathSync(path.dirname(abs)) !== path.join(real, path.posix.dirname(f.rel))) fail('unsafe_path', `${f.rel}: folder is a symlink`, `${f.rel}: โฟลเดอร์เป็น symlink`);
    const st = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (!st) continue;
    if (!st.isFile()) fail('unsafe_path', `${f.rel} is not a regular file`, `${f.rel} ไม่ใช่ไฟล์ปกติ`);
    fs.unlinkSync(abs);
    out.push(f.rel);
  }
  return out;
};

// ---- list / show ---------------------------------------------------------------------------------------------------
export const listPersonas = (root) => {
  const team = loadRoster(root);
  return {
    roles: team.roles.map((r) => ({ id: r.id, name: r.name, name_en: r.name_en, room: r.room, permissions: r.permissions, sprite: r.sprite, builtin: r.builtin, source: r.source })),
    warnings: team.warnings,
  };
};

export const showPersona = (root, id) => {
  const team = loadRoster(root);
  const role = team.roles.find((r) => r.id === id);
  if (!role) fail('not_found', `no role "${id}"`, `ไม่พบบทบาท "${id}"`);
  const files = [];
  for (const rel of [...new Set([role.source, ...(role.builtin ? [] : allowedRels(id))].filter(Boolean))]) {
    const abs = path.join(root, rel);
    try {
      const st = fs.lstatSync(abs);
      if (st.isFile() && st.size <= 64 * 1024) files.push({ rel, content: fs.readFileSync(abs, 'utf8') });
    } catch {
      /* missing */
    }
  }
  return { role, files };
};

// Read a --from-file draft: inside the workspace (realpath), regular file, ≤ MAX_DRAFT.
export const readDraftFile = (root, file, cwd = process.cwd()) => {
  const real = fs.realpathSync(root);
  let abs;
  try {
    abs = fs.realpathSync(path.resolve(cwd, file));
  } catch {
    fail('draft_missing', `cannot open ${file}`, `เปิด ${file} ไม่ได้`);
  }
  const rel = path.relative(real, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) fail('draft_outside', 'the draft file must be inside the workspace', 'ไฟล์ร่างต้องอยู่ใน workspace');
  const st = fs.statSync(abs);
  if (!st.isFile()) fail('draft_missing', `${file} is not a file`, `${file} ไม่ใช่ไฟล์`);
  if (st.size > MAX_DRAFT) fail('draft_size', `draft is larger than ${MAX_DRAFT / 1024} KB`, `ไฟล์ร่างใหญ่เกิน ${MAX_DRAFT / 1024} KB`);
  return fs.readFileSync(abs, 'utf8');
};

// CLI flags + optional draft → validateSpec input (flags win over the draft's frontmatter).
export const specInput = (flags, draft = null) => {
  const d = draft ? parseDraft(draft) : { fields: { office: {} }, body: '' };
  const o = d.fields.office || {};
  const pick = (...vals) => vals.find((v) => v !== undefined && v !== true);
  return {
    id: pick(flags.id, o.id),
    name: pick(flags.name, o.name, d.fields.name),
    nameEn: pick(flags['name-en'], o.name_en, d.fields.name_en),
    role: pick(flags.role, d.fields.role),
    room: pick(flags.room, o.room),
    permissions: pick(flags.permissions, o.permissions),
    sprite: pick(flags.sprite, o.sprite),
    accessory: pick(flags.accessory, o.accessory),
    fur: pick(flags.fur, o.fur),
    description: pick(flags.description, d.fields.description),
    body: d.body || undefined,
  };
};

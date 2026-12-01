import fs from 'node:fs';
import path from 'node:path';
import { ROLE_INFO } from './paths.mjs';

export const POOL = Object.freeze(['pool-cow', 'pool-orange', 'pool-tuxedo', 'pool-khaomanee', 'pool-siamese', 'pool-mainecoon']);

const MAX_BYTES = 64 * 1024;
const MAX_ROLES = 50;
const SOURCES = ['persona', '.claude/agents', '.agents/agents'];
const BUILTINS = [
  ['angpao', 'head', 'orchestrator', ['orchestr']],
  ['phayu', 'dev', 'dev', ['dev']],
  ['taifoon', 'qa', 'qa', ['qa']],
  ['timsum', 'design', 'ux', ['ux', 'ui', 'uxui', 'designer']],
  ['bonus', 'research', 'research', ['research']],
];
const ROOM_PERMISSIONS = new Map([
  ['head', 'dev'], ['dev', 'dev'], ['qa', 'qa'], ['design', 'ux'], ['research', 'research'], ['hotdesk', 'dev'],
]);
const ACCESSORIES = new Set(['glasses', 'bow', 'beret', 'headphones', 'scarf', 'none']);
const OFFICE_FIELDS = new Set(['id', 'name', 'name_en', 'match', 'room', 'permissions', 'sprite', 'fur', 'accent', 'accessory', 'roam']);
// round 12: office.permissions picks the permission kind independently of the room (never orchestrator)
const KINDS = new Set(['dev', 'qa', 'ux', 'research']);
const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const COLOR = /^#[a-f0-9]{6}$/i;
const WORD = /[\p{L}\p{M}\p{N}]/u;
const THAI = /^\p{Script=Thai}+$/u;

const normalize = (value) => typeof value === 'string' ? value.normalize('NFC').trim().toLowerCase() : '';
const label = (value) => typeof value === 'string' && /^[^\p{Cc}]{1,256}$/u.test(value) ? value : undefined;
const names = (values) => [...new Set(values.map(label).filter(Boolean))];
const idOf = (value) => {
  const id = normalize(value);
  return ID.test(id) ? id : undefined;
};

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const statKey = (s) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
let cachedRoot;
let cachedFiles = new Map();

function inside(root, file) {
  const rel = path.relative(root, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function workspacePath(root, source, warnings, missingOk = false) {
  try {
    const real = fs.realpathSync(path.join(root, source));
    if (inside(root, real)) return real;
    warnings.push(`${source}: symlink escapes the workspace`);
  } catch (err) {
    if (!missingOk || err.code !== 'ENOENT') warnings.push(`${source}: cannot resolve path (${err.code || 'error'})`);
  }
  return null;
}

// Quoted tokens carry their own commas and hashes. Recognize only scalar values and inline lists.
function scalar(token) {
  const text = token.trim();
  if (text.startsWith('"')) {
    try {
      const value = JSON.parse(text);
      return typeof value === 'string' ? value.trim() : undefined;
    } catch {
      return undefined;
    }
  }
  if (/^'(?:[^']|'')*'$/.test(text)) return text.slice(1, -1).replaceAll("''", "'").trim();
  if (!text || /^[!&*|>{\[\]}'"@%`]/.test(text) || /:\s/.test(text)) return undefined;
  return text;
}

function fieldValue(raw) {
  // Strip whitespace-prefixed YAML comments outside quotes. An unquoted hex color is also accepted.
  const tokens = raw.match(/"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^"'#]+|#|["']/g) || [];
  let value = '';
  for (const token of tokens) {
    if (token === '#' && (!value || /\s$/.test(value))) {
      if (!value && /^#[a-f0-9]{6}(?:\s|$)/i.test(raw)) return raw.slice(0, 7);
      break;
    }
    value += token;
  }
  value = value.trim();
  if (!value.startsWith('[')) return scalar(value);
  if (!value.endsWith(']')) return undefined;
  const list = value.slice(1, -1);
  const items = list.match(/(?:\s*(?:"(?:\\.|[^"\\])*"|'(?:''|[^'])*')\s*|[^,]+)(?=,|$)/g) || [];
  return items.map(scalar).filter(Boolean);
}

function parseFrontmatter(text) {
  const data = Object.create(null);
  const office = Object.create(null);
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0].trimEnd() !== '---') return { data, office };
  const end = lines.findIndex((line, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(line));
  if (end === -1) return null;
  let inOffice = false;
  let officeIndent = null;
  for (const line of lines.slice(1, end)) {
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    const entry = /^( *)([a-z_]+):[ \t]*(.*)$/.exec(line);
    if (!line.startsWith(' ')) {
      inOffice = entry?.[2] === 'office' && /^(?:#.*)?$/.test(entry[3]);
      officeIndent = null;
      if (entry && ['name', 'name_en'].includes(entry[2])) data[entry[2]] = fieldValue(entry[3]);
    } else if (inOffice) {
      officeIndent ??= /^ */.exec(line)[0].length;
      if (entry && entry[1].length === officeIndent && OFFICE_FIELDS.has(entry[2])) {
        office[entry[2]] = fieldValue(entry[3]);
      }
    }
  }
  return { data, office };
}

function readPersona(root, source, warnings, nextCache) {
  const file = workspacePath(root, source, warnings);
  if (!file) return null;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error('not a regular file');
    if (stat.size > MAX_BYTES) throw new Error('exceeds 64 KB');
    const key = statKey(stat);
    let cached = cachedFiles.get(file);
    if (cached?.key !== key) {
      const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
      try {
        const opened = fs.fstatSync(fd);
        if (!opened.isFile() || statKey(opened) !== key || fs.realpathSync(file) !== file) {
          throw new Error('file changed while opening');
        }
        const buffer = Buffer.alloc(MAX_BYTES + 1);
        let length = 0;
        while (length < buffer.length) {
          const count = fs.readSync(fd, buffer, length, buffer.length - length, null);
          if (count === 0) break;
          length += count;
        }
        if (length > MAX_BYTES) throw new Error('exceeds 64 KB');
        cached = { key, frontmatter: parseFrontmatter(buffer.toString('utf8', 0, length)) };
      } finally {
        fs.closeSync(fd);
      }
    }
    nextCache.set(file, cached);
    if (!cached.frontmatter) warnings.push(`${source}: unterminated frontmatter`);
    return cached.frontmatter;
  } catch (err) {
    warnings.push(`${source}: ${err.code || err.message || 'cannot read persona'}`);
    return null;
  }
}

function hash(id) {
  let result = 2166136261;
  for (const char of id) result = Math.imul(result ^ char.charCodeAt(0), 16777619);
  return result >>> 0;
}

function spriteFor(root, id, office, used, warnings) {
  const source = `office/web/assets/sprites/custom/${id}.png`;
  const custom = workspacePath(root, source, warnings, true);
  if (custom) {
    try {
      if (fs.statSync(custom).isFile()) return { kind: 'custom', id };
    } catch (err) {
      warnings.push(`${source}: cannot inspect custom sprite (${err.code || 'error'})`);
    }
  }
  const pool = POOL.includes(office.sprite) ? office.sprite : POOL[hash(id) % POOL.length];
  const fur = typeof office.fur === 'string' && COLOR.test(office.fur) ? office.fur : undefined;
  const accent = typeof office.accent === 'string' && COLOR.test(office.accent) ? office.accent : undefined;
  const collision = used.has(pool);
  used.add(pool);
  const color = (seed) => '#' + (hash(seed) & 0xffffff).toString(16).padStart(6, '0');
  const sprite = { kind: collision ? 'generated' : 'pool', id: pool };
  if (collision || fur || accent) sprite.palette = { fur: fur || color(id), accent: accent || color(`${id}:accent`) };
  return sprite;
}

// office.roam: false pins a persona to its home room (round 10). Anything else (absent, true, junk) = roams.
const roamOf = (value) => !(value === 'false' || value === 'no' || value === 'off');

function builtinRoles(overrides) {
  return BUILTINS.map(([id, room, permissions, aliases]) => {
    const info = ROLE_INFO[id];
    const override = overrides.get(id) || {};
    return {
      id, name: override.name || info.name, name_en: override.name_en || info.en,
      match: names([id, info.name, info.en, override.name, override.name_en, info.packetRole, info.job,
        info.job.replaceAll(' ', '-'), ...aliases, ...(override.match || [])]),
      room, permissions, sprite: { kind: 'builtin', id }, accessory: 'none', builtin: true,
      roam: override.roam !== false, source: override.source || info.persona,
    };
  });
}

export function loadRoster(workspaceRoot) {
  const warnings = [];
  const overrides = new Map();
  const personas = new Map();
  const nextCache = new Map();
  let root;
  try {
    root = fs.realpathSync(workspaceRoot);
    if (!fs.statSync(root).isDirectory()) throw new Error('workspace root is not a directory');
    if (cachedRoot !== root) cachedFiles = new Map();
    cachedRoot = root;
    const builtinIds = new Map(BUILTINS.flatMap(([id]) => [[id, id], [ROLE_INFO[id].packetRole, id]]));

    for (const dir of SOURCES) {
      const folder = workspacePath(root, dir, warnings, true);
      if (!folder) continue;
      let files;
      try {
        files = fs.readdirSync(folder).sort(compare);
      } catch (err) {
        warnings.push(`${dir}: cannot list personas (${err.code || 'error'})`);
        continue;
      }
      for (const file of files) {
        if (!/\.md$/i.test(file) || /^readme(?:\.|$)/i.test(file)) continue;
        const source = `${dir}/${file}`;
        const frontmatter = readPersona(root, source, warnings, nextCache);
        if (!frontmatter) continue;
        const { data, office } = frontmatter;
        const stem = file.slice(0, -3);
        const explicit = idOf(office.id);
        if (office.id !== undefined && !explicit) warnings.push(`${source}: invalid office.id`);
        const id = explicit || idOf(stem);
        const builtin = builtinIds.get(normalize(stem)) || builtinIds.get(id);
        const match = Array.isArray(office.match) ? names(office.match) : [];
        if (builtin) {
          const previous = overrides.get(builtin);
          const name = label(office.name);
          const nameEn = label(office.name_en);
          const roam = office.roam === undefined ? undefined : roamOf(office.roam);
          if (!name && !nameEn && !match.length && roam === undefined) continue;
          overrides.set(builtin, {
            name: previous?.name || name, name_en: previous?.name_en || nameEn, roam: previous?.roam ?? roam,
            match: names([...(previous?.match || []), ...match]), source: previous?.source || source,
          });
        } else if (!id) {
          warnings.push(`${source}: filename needs a valid office.id`);
        } else if (!personas.has(id)) {
          personas.set(id, { stem, source, data, office, match });
        }
      }
    }
  } catch (err) {
    warnings.push(`workspace: ${err.code || err.message || 'cannot load roster'}`);
  }
  cachedFiles = nextCache;

  const roles = builtinRoles(overrides);
  const available = MAX_ROLES - roles.length;
  if (personas.size > available) warnings.push(`roster: limited to ${MAX_ROLES} roles including built-ins`);
  const used = new Set();
  for (const id of [...personas.keys()].sort(compare).slice(0, available)) {
    const { stem, source, data, office, match } = personas.get(id);
    const name = label(office.name) || label(data.name) || id;
    const name_en = label(office.name_en) || label(data.name_en) || name;
    const room = ROOM_PERMISSIONS.has(office.room) ? office.room : 'hotdesk';
    roles.push({
      id, name, name_en, match: names([id, stem, name, name_en, ...match]),
      room, permissions: KINDS.has(office.permissions) ? office.permissions : ROOM_PERMISSIONS.get(room), sprite: spriteFor(root, id, office, used, warnings),
      accessory: ACCESSORIES.has(office.accessory) ? office.accessory : 'none', builtin: false, source,
      roam: roamOf(office.roam),
    });
  }
  return { roles, warnings };
}

export function matchRole(roster, text) {
  try {
    const query = normalize(text);
    if (!query || !Array.isArray(roster?.roles)) return null;
    let best = null;
    let length = 0;
    for (const role of roster.roles) {
      if (typeof role?.id !== 'string') continue;
      if (normalize(role.id) === query) return role.id;
      const aliases = Array.isArray(role.match) ? role.match : [];
      for (const value of [role.id, role.name, role.name_en, ...aliases]) {
        const alias = normalize(value);
        if (!alias || alias.length <= length) continue;
        for (let i = query.indexOf(alias); i !== -1; i = query.indexOf(alias, i + 1)) {
          if (!THAI.test(alias) && (WORD.test(query[i - 1] || '') || WORD.test(query[i + alias.length] || ''))) continue;
          best = role.id;
          length = alias.length;
          break;
        }
      }
    }
    return best;
  } catch {
    return null;
  }
}

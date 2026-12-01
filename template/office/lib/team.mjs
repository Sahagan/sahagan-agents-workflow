// The office's view of the team: a thin adapter over lib/roster.mjs (persona/*.md + .claude/agents/*.md
// + .agents/agents/*.md, cached by mtime). Everything that used to read the hardcoded 5-role list goes
// through here, so a new persona file shows up in the reducer, the console, the bridge and the hooks.
// Never throws: a broken roster falls back to the 5 built-in roles.
import { loadRoster, matchRole } from './roster.mjs';
import { ROLE_INFO, roleFromText } from './paths.mjs';

export const ROLE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const ORCHESTRATOR = 'angpao';

// permissions kind (roster) → what a console / bridge run of that role may do
export const ACCESS_BY_KIND = { orchestrator: 'write', dev: 'write', qa: 'readonly', ux: 'write', research: 'write' };
const BUILTIN_KIND = { angpao: 'orchestrator', phayu: 'dev', taifoon: 'qa', timsum: 'ux', bonus: 'research' };
const BUILTIN_ROOM = { angpao: 'head', phayu: 'dev', taifoon: 'qa', timsum: 'design', bonus: 'research' };

const fallbackRoster = () => ({
  roles: Object.keys(ROLE_INFO).map((id) => ({
    id, name: ROLE_INFO[id].name, name_en: ROLE_INFO[id].en, match: [id, ROLE_INFO[id].name, ROLE_INFO[id].en, ROLE_INFO[id].packetRole],
    room: BUILTIN_ROOM[id], permissions: BUILTIN_KIND[id], sprite: { kind: 'builtin', id }, accessory: 'none', builtin: true, roam: true, source: ROLE_INFO[id].persona,
  })),
  warnings: ['roster: fell back to the built-in roles'],
});

export const roster = (root) => {
  try {
    const r = root ? loadRoster(root) : null;
    if (r && Array.isArray(r.roles) && r.roles.some((x) => x && x.id === ORCHESTRATOR)) return r;
  } catch {
    /* fall through */
  }
  return fallbackRoster();
};

export const roleIds = (root) => roster(root).roles.map((r) => r.id);
export const getRole = (root, id) => roster(root).roles.find((r) => r.id === id) || null;
export const isRole = (root, id) => typeof id === 'string' && !!getRole(root, id);

// agent_type / packet role / spawn role / persona name (TH or EN) → role id | null
export const matchRoleId = (root, text) => {
  if (!text) return null;
  const r = roster(root);
  if (r.roles.some((x) => x.id === text)) return text;
  return matchRole(r, String(text)) || roleFromText(text);
};

export const kindOf = (root, id) => getRole(root, id)?.permissions || BUILTIN_KIND[id] || 'dev';
export const accessOf = (root, id) => ACCESS_BY_KIND[kindOf(root, id)] || 'write';

// Persona file (relative to the workspace) for prompts: the roster source when it is a persona file.
export const personaOf = (root, id) => getRole(root, id)?.source || ROLE_INFO[id]?.persona || ROLE_INFO.angpao.persona;

// What the bridge packet carries in `role` (the persona stem for the built-ins, the id otherwise).
export const packetRoleOf = (root, id) => ROLE_INFO[id]?.packetRole || id;

export const displayName = (root, id, lang = 'th') => {
  const r = getRole(root, id);
  if (!r) return id;
  return lang === 'en' ? r.name_en || r.name : r.name;
};

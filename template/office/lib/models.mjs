// The default model table (interconnect/model-budget-policy.json `taskModels` + `roleDefaults`, with
// model-budget-policy.local.json deep-merged over it). Same rules as scripts/model_table.py, which the bridge uses:
//   category = explicit → legacy profile "premium" alias → roleDefaults[role] → defaultCategory
//   row      = taskModels[category][engine] → { model, reasoningEffort }, plus budgetProfile (economy | premium)
//   override = a model/effort that differs from the row: needs a reason, is recorded, and counts as premium unless the
//              model is listed in an economy row for that engine. No silent fallback or escalation anywhere.
// Used by bin/spawn.mjs (inject / refuse), bin/ask.mjs (→ bridge flags) and `aw models` (print / --sync native files).
import fs from 'node:fs';
import path from 'node:path';

export const ENGINES = ['claude', 'codex'];
export const BUDGET_PROFILES = ['economy', 'premium'];
export const EFFORTS = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
};
// packet role (persona file stem) → role id
export const ROLE_ALIASES = { orchestrator: 'angpao', 'dev-lead': 'phayu', 'qa-lead': 'taifoon', 'uxui-designer': 'timsum', researcher: 'bonus' };
const LEGACY_PROFILE_CATEGORIES = { economy: 'implementation', premium: 'architecture' };

export class ModelTableError extends Error {
  constructor(message) {
    super(message);
    this.code = 'model_table';
  }
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
export const mergePolicy = (base, over) => {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    if (k.startsWith('_')) continue;
    out[k] = isObj(v) && isObj(out[k]) ? mergePolicy(out[k], v) : v;
  }
  return out;
};

export const policyPaths = (root) => {
  const base = path.join(root, 'interconnect', 'model-budget-policy.json');
  return { base, local: path.join(root, 'interconnect', 'model-budget-policy.local.json') };
};

const readObject = (file) => {
  let value;
  try {
    value = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch (err) {
    throw new ModelTableError(`invalid JSON: ${file}: ${err.message}`);
  }
  if (!isObj(value)) throw new ModelTableError(`JSON object required: ${file}`);
  return value;
};

export const hasTable = (policy) => isObj(policy?.taskModels) && Object.keys(policy.taskModels).length > 0;

export const legacyWarnings = (base, local) =>
  local && isObj(local.profiles) && hasTable(mergePolicy(base, local))
    ? ['model-budget-policy.local.json sets `profiles`, which is no longer read (1.10.0): move the model to `taskModels.<category>.<engine>`']
    : [];

// { policy, warnings }. A missing shared policy = {} (no table → nothing to enforce); a broken file throws.
export const loadPolicy = (root) => {
  const { base: basePath, local: localPath } = policyPaths(root);
  const base = fs.existsSync(basePath) ? readObject(basePath) : {};
  const local = fs.existsSync(localPath) ? readObject(localPath) : null;
  return { policy: local ? mergePolicy(base, local) : base, warnings: legacyWarnings(base, local) };
};

export const roleId = (role) => {
  const text = String(role ?? '').trim().toLowerCase();
  return ROLE_ALIASES[text] || text || null;
};

const pair = (value, where, engine) => {
  if (!isObj(value)) throw new ModelTableError(`${where} must be an object with model and reasoningEffort`);
  const { model, reasoningEffort } = value;
  if (typeof model !== 'string' || !model.trim()) throw new ModelTableError(`${where}.model must be a non-empty string`);
  if (!EFFORTS[engine].includes(reasoningEffort)) throw new ModelTableError(`${where}.reasoningEffort must be one of ${EFFORTS[engine].join(', ')}; got ${JSON.stringify(reasoningEffort)}`);
  return { model: model.trim(), reasoningEffort };
};

export const tableRow = (policy, category, engine) => {
  const rows = policy.taskModels || {};
  const row = rows[category];
  if (!isObj(row)) throw new ModelTableError(`unknown category "${category}"; known: ${Object.keys(rows).join(', ')}`);
  if (!BUDGET_PROFILES.includes(row.budgetProfile)) throw new ModelTableError(`taskModels.${category}.budgetProfile must be economy or premium; got ${JSON.stringify(row.budgetProfile)}`);
  return { ...pair(row[engine], `taskModels.${category}.${engine}`, engine), budgetProfile: row.budgetProfile };
};

export const categoryFor = (policy, { role = null, category = null, profile = null } = {}) => {
  if (category) {
    if (!isObj(policy.taskModels?.[category])) throw new ModelTableError(`unknown category "${category}"; known: ${Object.keys(policy.taskModels || {}).join(', ')}`);
    return { category, source: 'explicit' };
  }
  if (profile === 'premium') return { category: (policy.profileCategories || LEGACY_PROFILE_CATEGORIES).premium || 'architecture', source: 'profile' };
  const rid = roleId(role);
  const defaults = policy.roleDefaults || {};
  if (rid && typeof defaults[rid] === 'string') return { category: defaults[rid], source: 'role' };
  if (typeof policy.defaultCategory === 'string') return { category: policy.defaultCategory, source: 'default' };
  throw new ModelTableError(`no category for role "${rid}": pass a category or set roleDefaults.${rid} / defaultCategory`);
};

// one scale for both engines: an effort above the row's counts as premium
export const EFFORT_RANK = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export const effortAbove = (effort, rowEffort) => EFFORT_RANK.indexOf(effort) > EFFORT_RANK.indexOf(rowEffort);

export const budgetForModel = (policy, engine, model) =>
  Object.values(policy.taskModels || {}).some((r) => isObj(r) && r.budgetProfile === 'economy' && r[engine]?.model === model) ? 'economy' : 'premium';

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

export const resolve = (policy, { engine, role = null, category = null, profile = null, model = null, effort = null, overrideReason = null } = {}) => {
  if (!ENGINES.includes(engine)) throw new ModelTableError(`engine must be claude or codex; got ${JSON.stringify(engine)}`);
  if (profile != null && !BUDGET_PROFILES.includes(profile)) throw new ModelTableError(`profile must be economy or premium; got ${JSON.stringify(profile)}`);
  model = clean(model);
  effort = clean(effort);
  const reason = clean(overrideReason);
  let row;
  let budget;
  let picked;
  if (hasTable(policy)) {
    const c = categoryFor(policy, { role, category, profile });
    row = tableRow(policy, c.category, engine);
    budget = row.budgetProfile;
    if (profile && profile !== budget) throw new ModelTableError(`profile ${profile} does not match category ${c.category} (${budget}); pass the category instead of --profile`);
    picked = { category: c.category, categorySource: c.source };
  } else {
    if (category) throw new ModelTableError('this policy has no taskModels table; categories need interconnect/model-budget-policy.json from 1.10.0 or later');
    budget = profile || 'economy';
    const p = policy?.profiles?.[engine]?.[budget];
    if (!p) throw new ModelTableError(`policy has neither taskModels nor profiles.${engine}.${budget}`);
    row = { ...pair(p, `profiles.${engine}.${budget}`, engine), budgetProfile: budget };
    picked = { category: null, categorySource: 'legacy-profiles' };
  }
  const result = { engine, role: roleId(role), ...picked, budgetProfile: budget, model: row.model, reasoningEffort: row.reasoningEffort, modelSource: picked.category ? 'table' : 'legacy-profiles' };
  const changedModel = model != null && model !== row.model;
  const changedEffort = effort != null && effort !== row.reasoningEffort;
  if (changedModel || changedEffort) {
    if (!reason) {
      const asked = [changedModel ? `model ${model}` : null, changedEffort ? `effort ${effort}` : null].filter(Boolean).join(', ');
      const wouldModel = model || row.model, wouldEffort = effort || row.reasoningEffort;
      const premium = (changedModel && budgetForModel(policy, engine, model) === 'premium') || (changedEffort && effortAbove(effort, row.reasoningEffort));
      throw new ModelTableError(`${engine}: the command asks for ${asked}, which differs from the model table (${picked.category || budget}: ${row.model}, effort ${row.reasoningEffort}). Remove it to use the table, or give an override reason to run ${wouldModel} at effort ${wouldEffort}${premium ? ' (counts as premium)' : ''}`);
    }
    if (effort != null && !EFFORTS[engine].includes(effort)) throw new ModelTableError(`${engine} effort must be one of ${EFFORTS[engine].join(', ')}; got ${JSON.stringify(effort)}`);
    if (changedModel && budgetForModel(policy, engine, model) === 'premium') budget = 'premium';
    if (changedEffort && effortAbove(effort, row.reasoningEffort)) budget = 'premium';
    Object.assign(result, { model: model || row.model, reasoningEffort: effort || row.reasoningEffort, budgetProfile: budget, modelSource: 'override', overrideReason: reason, tableModel: row.model, tableReasoningEffort: row.reasoningEffort });
  }
  return result;
};

export const resolvedTable = (policy) => {
  const taskModels = {};
  for (const cat of Object.keys(policy.taskModels || {})) {
    const c = tableRow(policy, cat, 'claude');
    const x = tableRow(policy, cat, 'codex');
    taskModels[cat] = {
      budgetProfile: c.budgetProfile,
      description: policy.taskModels[cat].description || '',
      claude: { model: c.model, reasoningEffort: c.reasoningEffort },
      codex: { model: x.model, reasoningEffort: x.reasoningEffort },
    };
  }
  return { taskModels, roleDefaults: { ...(policy.roleDefaults || {}) }, defaultCategory: policy.defaultCategory ?? null };
};

// ---- the model / effort a child command line already carries -------------------------------------------------------
const unquote = (v) => String(v).trim().replace(/^(['"])(.*)\1$/, '$2');
// Every form each CLI accepts, every occurrence (the CLIs take the LAST one, so all of them matter):
// claude: --model X | --model=X, --effort X | --effort=X, --fallback-model X | --fallback-model=X
// codex:  -m X | -mX | --model X | --model=X, -c K=V | -cK=V | --config K=V | --config=K=V (K = model,
//         model_reasoning_effort, profile), -p X | -pX | --profile X | --profile=X (a config profile can set a model)
// Scanning stops at a literal `--`.
export const commandModel = (engine, argv) => {
  const out = { models: [], efforts: [], fallbacks: [], profiles: [] };
  const config = (kv) => {
    const m = /^\s*(model|model_reasoning_effort|profile)\s*=\s*(.*)$/.exec(kv);
    if (m) out[{ model: 'models', model_reasoning_effort: 'efforts', profile: 'profiles' }[m[1]]].push(unquote(m[2]));
  };
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]);
    if (a === '--') break;
    const has = i + 1 < argv.length;
    const long = (name, list) => {
      if (a === name && has) return out[list].push(String(argv[++i])), true;
      if (a.startsWith(`${name}=`)) return out[list].push(a.slice(name.length + 1)), true;
      return false;
    };
    if (engine === 'claude') {
      long('--model', 'models') || long('--effort', 'efforts') || long('--fallback-model', 'fallbacks');
      continue;
    }
    if (long('--model', 'models') || long('--profile', 'profiles')) continue;
    if (a === '--config' && has) config(String(argv[++i]));
    else if (a.startsWith('--config=')) config(a.slice('--config='.length));
    else if (a === '-c' && has) config(String(argv[++i]));
    else if (/^-c./.test(a)) config(a.slice(2));
    else if (a === '-m' && has) out.models.push(String(argv[++i]));
    else if (/^-m./.test(a)) out.models.push(a.slice(2));
    else if (a === '-p' && has) out.profiles.push(String(argv[++i]));
    else if (/^-p./.test(a)) out.profiles.push(a.slice(2));
  }
  return { ...out, model: out.models.at(-1) ?? null, effort: out.efforts.at(-1) ?? null, fallback: out.fallbacks.at(-1) ?? null, profile: out.profiles.at(-1) ?? null };
};

// Where the real CLI sits in a command line: `claude …`, `codex.cmd …`, `env [K=V|-flag]… codex …`,
// `npx [-y|--yes]… codex|@openai/codex|claude|@anthropic-ai/claude-code …` → { index, bin } | null
const baseName = (a) => String(a).split(/[\\/]/).pop(); // either separator, on any OS
const cliName = (a) => {
  const base = baseName(a).replace(/\.(cmd|exe|bat|ps1)$/i, '').toLowerCase();
  if (base === 'claude' || base === 'claude-code') return 'claude';
  if (base === 'codex') return 'codex';
  return null;
};
export const findCli = (argv) => {
  if (!argv.length) return null;
  const direct = cliName(argv[0]);
  if (direct) return { index: 0, bin: direct };
  const lead = baseName(argv[0]).replace(/\.(cmd|exe|bat)$/i, '').toLowerCase();
  if (lead !== 'env' && lead !== 'npx') return null;
  for (let i = 1; i < argv.length; i++) {
    const a = String(argv[i]);
    if (lead === 'env' && ['-u', '-C', '--unset', '--chdir'].includes(a)) {
      i++; // an env option with a value
      continue;
    }
    if (lead === 'env' && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(a) || a.startsWith('-'))) continue;
    if (lead === 'npx' && (a === '-y' || a === '--yes' || a === '--quiet' || a === '-q')) continue;
    const pkg = a.startsWith('@') ? a.replace(/^(@[^/]+\/[^@]+)@.*$/, '$1') : a.replace(/@.*$/, ''); // drop a @version
    const name = pkg === '@openai/codex' ? 'codex' : pkg === '@anthropic-ai/claude-code' ? 'claude' : cliName(pkg);
    return name ? { index: i, bin: name } : null;
  }
  return null;
};

// Insert the table's flags. claude: after the binary. codex: after `exec`/`e` when present (exec's own -m), else after
// the binary.
export const injectModel = (engine, argv, { model, reasoningEffort }, { needModel = true, needEffort = true } = {}) => {
  const add = [];
  if (engine === 'claude') {
    if (needModel) add.push('--model', model);
    if (needEffort) add.push('--effort', reasoningEffort);
    return [argv[0], ...add, ...argv.slice(1)];
  }
  if (needModel) add.push('-m', model);
  if (needEffort) add.push('-c', `model_reasoning_effort="${reasoningEffort}"`);
  const at = argv.findIndex((a, i) => i > 0 && (a === 'exec' || a === 'e'));
  const pos = at > 0 ? at + 1 : 1;
  return [...argv.slice(0, pos), ...add, ...argv.slice(pos)];
};

// ---- native files follow the table (`aw models --sync`, aw upgrade) -------------------------------------------------
// .claude/agents/<file>.md frontmatter `model:` / `effort:` (Claude Code reads both; verified 2.1.170), .codex/agents/<role>.toml
// `model` / `model_reasoning_effort` (codex-cli 0.172.0 discovers project agent roles there and locks their model), and
// .codex/config.toml top-level model (angpao's category) + [agents].default_subagent_* (defaultCategory).
export const AGENT_FILE_ROLES = { 'dev-lead.md': 'phayu', 'qa-lead.md': 'taifoon', 'uxui-designer.md': 'timsum', 'researcher.md': 'bonus', 'orchestrator.md': 'angpao' };

export const setFrontmatter = (text, values) => {
  const m = /^(﻿?---\r?\n)([\s\S]*?)(\r?\n---\r?\n?)/.exec(text);
  if (!m) return text;
  const eol = text.includes('\r\n') ? '\r\n' : '\n'; // a Windows checkout keeps its CRLF
  let body = m[2];
  for (const [key, value] of Object.entries(values)) {
    const re = new RegExp(`^${key}:[^\\r\\n]*`, 'm');
    body = re.test(body) ? body.replace(re, `${key}: ${value}`) : `${body}${eol}${key}: ${value}`;
  }
  return m[1] + body + m[3] + text.slice(m[0].length);
};

// set `key = "value"` in a TOML text: inside [section] when given (null = before the first table header). A trailing
// `# comment` on the line is kept; lines inside a multi-line string (""" or ''') are never read as keys or headers.
export const setTomlKey = (text, key, value, section = null) => {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'; // a Windows checkout keeps its CRLF
  const lines = text.split(/\r?\n/);
  const keyRe = new RegExp(`^(\\s*)${key}\\s*=\\s*("(?:[^"\\\\]|\\\\.)*"|'[^']*'|[^#\\s]*)\\s*(#.*)?$`);
  let current = null;
  let lastInSection = -1;
  let fence = null; // the open multi-line string delimiter
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      if (line.split(fence).length % 2 === 0) fence = null; // odd count of the delimiter closes it
      if (current === section) lastInSection = i;
      continue;
    }
    const header = /^\s*\[([^\]]+)\]\s*(#.*)?$/.exec(line);
    if (header) {
      current = header[1].trim();
      continue;
    }
    if (current === section) {
      const m = keyRe.exec(line);
      if (m) {
        lines[i] = `${m[1]}${key} = "${value}"${m[3] ? ` ${m[3]}` : ''}`;
        return lines.join(eol);
      }
      if (line.trim() && !line.trim().startsWith('#')) lastInSection = i;
    }
    for (const d of ['"""', "'''"]) {
      if (line.split(d).length % 2 === 0) {
        fence = d;
        break;
      }
    }
  }
  if (lastInSection >= 0) lines.splice(lastInSection + 1, 0, `${key} = "${value}"`);
  else if (section === null) lines.unshift(`${key} = "${value}"`);
  else lines.push('', `[${section}]`, `${key} = "${value}"`);
  return lines.join(eol);
};

// writeFile(file, text): how a change is written (default fs.writeFileSync); `aw upgrade` passes its journal so the
// sync is backed up and rolled back with the rest of the upgrade.
export const syncNative = (root, { dryRun = false, writeFile = null } = {}) => {
  const { policy } = loadPolicy(root);
  if (!hasTable(policy)) return { changed: [], skipped: 'no taskModels table in the policy' };
  const changed = [];
  const write = (file, before, after) => {
    if (before === after) return;
    if (!dryRun) (writeFile || fs.writeFileSync)(file, after);
    changed.push(path.relative(root, file).split(path.sep).join('/'));
  };
  const rowFor = (role, engine) => {
    const c = categoryFor(policy, { role });
    return tableRow(policy, c.category, engine);
  };
  const claudeDir = path.join(root, '.claude', 'agents');
  let files = [];
  try {
    files = fs.readdirSync(claudeDir).filter((f) => f.endsWith('.md'));
  } catch {
    /* no Claude agents */
  }
  for (const f of files) {
    const role = AGENT_FILE_ROLES[f] || f.slice(0, -3);
    if (!AGENT_FILE_ROLES[f] && typeof policy.roleDefaults?.[roleId(role)] !== 'string') continue; // a custom agent with no row: left alone
    const file = path.join(claudeDir, f);
    const text = fs.readFileSync(file, 'utf8');
    const r = rowFor(role, 'claude');
    write(file, text, setFrontmatter(text, { model: r.model, effort: r.reasoningEffort }));
  }
  const codexAgents = path.join(root, '.codex', 'agents');
  let tomls = [];
  try {
    tomls = fs.readdirSync(codexAgents).filter((f) => f.endsWith('.toml'));
  } catch {
    /* no Codex agent roles */
  }
  for (const f of tomls) {
    const role = f.slice(0, -5);
    if (typeof policy.roleDefaults?.[roleId(role)] !== 'string') continue;
    const file = path.join(codexAgents, f);
    const text = fs.readFileSync(file, 'utf8');
    const r = rowFor(role, 'codex');
    write(file, text, setTomlKey(setTomlKey(text, 'model', r.model), 'model_reasoning_effort', r.reasoningEffort));
  }
  const config = path.join(root, '.codex', 'config.toml');
  if (fs.existsSync(config)) {
    const text = fs.readFileSync(config, 'utf8');
    const main = rowFor('angpao', 'codex');
    const sub = tableRow(policy, policy.defaultCategory || 'implementation', 'codex');
    let next = setTomlKey(setTomlKey(text, 'model', main.model), 'model_reasoning_effort', main.reasoningEffort);
    if (/^\s*\[agents\]\s*$/m.test(next)) {
      next = setTomlKey(setTomlKey(next, 'default_subagent_model', sub.model, 'agents'), 'default_subagent_reasoning_effort', sub.reasoningEffort, 'agents');
    }
    write(config, text, next);
  }
  return { changed };
};

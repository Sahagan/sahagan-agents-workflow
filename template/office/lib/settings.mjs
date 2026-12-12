// Merge / remove settings blocks in a project's .claude/settings.json.
// Used for (1) the office hook block (`aw init --office`, `aw office --install`, `aw upgrade`) and
// (2) the template's own .claude/settings.json on `aw upgrade`, so user additions survive an upgrade.
// Rules:
//  - keep every existing key the user has (permissions, other hooks, env, statusLine…); never delete one
//  - permissions.allow / deny / ask: union (user's order first, then new template entries)
//  - hooks: add a block entry to an event only when an identical entry is not already there (idempotent);
//    an older office entry (same office script, different command — e.g. the pre-1.6 POSIX `[ -f ]` guard)
//    is upgraded in place to the block's command; the same holds for the workflow re-anchor hook
//    (scripts/workflow_hook.py, from the template's own settings.json), so a changed guard never adds a duplicate
//  - statusLine: added when missing; ours is upgraded; a statusLine the user set themselves is never replaced
//  - other top-level keys: added when missing, never overwritten; keys starting with "_" are ignored
const MARK = 'claude-hook.mjs'; // matches both the old `[ -f …/office/hooks/claude-hook.mjs ]` and the node -e guard
const STATUS_MARK = 'claude-statusline.mjs';
const WORKFLOW_MARK = 'workflow_hook.py'; // the office-independent re-anchor hook (template .claude/settings.json)
const UPGRADE_MARKS = [MARK, WORKFLOW_MARK];
const PERMISSION_LISTS = ['allow', 'deny', 'ask'];

const clone = (v) => JSON.parse(JSON.stringify(v));
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const entryHas = (entry, mark) => Array.isArray(entry?.hooks) && entry.hooks.some((h) => String(h?.command || '').includes(mark));
const hasOurs = (entries) => Array.isArray(entries) && entries.some((e) => entryHas(e, MARK));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const mergeHooks = (current, incoming) => {
  let out = Array.isArray(current) ? [...current] : [];
  for (const mark of UPGRADE_MARKS) {
    const ours = incoming.find((e) => entryHas(e, mark));
    if (!ours) continue;
    // upgrade an older entry of ours in place (first one), drop duplicates of it
    let replaced = false;
    out = out.flatMap((e) => {
      if (!entryHas(e, mark)) return [e];
      if (replaced) return [];
      replaced = true;
      return [clone(ours)];
    });
  }
  for (const e of incoming) if (!out.some((x) => same(x, e))) out.push(clone(e));
  return out;
};

export const mergeClaudeSettings = (existing, block) => {
  const out = isObj(existing) ? clone(existing) : {};
  const notes = [];

  if (block.statusLine) {
    const mine = out.statusLine;
    if (!mine) {
      out.statusLine = clone(block.statusLine);
      notes.push('statusLine added');
    } else if (String(mine.command || '').includes(STATUS_MARK)) {
      out.statusLine = clone(block.statusLine);
    } else if (String(block.statusLine.command || '').includes(STATUS_MARK)) {
      notes.push('statusLine kept (yours) — usage-limit data from the status line is not recorded');
    }
  }

  if (isObj(block.permissions)) {
    out.permissions = isObj(out.permissions) ? out.permissions : {};
    for (const [k, v] of Object.entries(block.permissions)) {
      if (PERMISSION_LISTS.includes(k) && Array.isArray(v)) {
        const mine = Array.isArray(out.permissions[k]) ? out.permissions[k] : [];
        out.permissions[k] = [...mine, ...v.filter((x) => !mine.includes(x))];
      } else if (!(k in out.permissions)) out.permissions[k] = clone(v);
    }
  }

  if (isObj(block.hooks)) {
    out.hooks = isObj(out.hooks) ? out.hooks : {};
    let wired = 0;
    for (const [event, entries] of Object.entries(block.hooks)) {
      if (!Array.isArray(entries)) continue;
      const before = out.hooks[event];
      if (entries.some((e) => entryHas(e, MARK)) && !hasOurs(before)) wired += 1;
      out.hooks[event] = mergeHooks(before, entries);
    }
    if (Object.values(block.hooks).some(hasOurs)) notes.push(wired ? `${wired} hook event(s) wired` : 'hooks already wired');
  }

  for (const [k, v] of Object.entries(block)) {
    if (k.startsWith('_') || ['statusLine', 'permissions', 'hooks'].includes(k)) continue;
    if (!(k in out)) out[k] = clone(v);
  }
  return { settings: out, changed: !same(out, isObj(existing) ? existing : {}), notes };
};

export const removeOfficeHooks = (existing) => {
  const out = clone(existing || {});
  if (out.statusLine && String(out.statusLine.command || '').includes(STATUS_MARK)) delete out.statusLine;
  for (const [event, entries] of Object.entries(out.hooks || {})) {
    if (!Array.isArray(entries)) continue;
    out.hooks[event] = entries.filter((e) => !entryHas(e, MARK));
  }
  return out;
};

export const officeHooksWired = (settings) => Object.values(settings?.hooks || {}).some((entries) => hasOurs(entries));

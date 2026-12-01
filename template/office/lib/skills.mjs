// Skills for the Office Console "/" suggestions (read-only) + how a console turn invokes one.
//
// Discovery: <root>/.claude/skills/<name>/SKILL.md → engine "claude"; <root>/.agents/skills/<name>/SKILL.md
// → engine "codex". Frontmatter is parsed with a tiny `key: value` reader (no YAML lib). Capped in
// count and bytes; a SKILL.md whose real path leaves the workspace (symlink escape) is ignored.
//
// Headless invocation, verified on the installed CLIs (2026-12-01, office/README.md "Skills"):
// - Claude Code 2.1.333: `claude -p` expands a slash command ONLY when it is the first text of the
//   prompt (stdin text or a stream-json user message). Text before it → the model merely sees "/x"
//   (it may hunt for the file with Glob/Read — not a real invocation). So a first turn sends
//   "/<name> <args>" as the prompt and moves the persona/context to --append-system-prompt-file
//   (a 0600 file — prompts never go in argv).
// - Codex 0.172.0: `codex exec` lists workspace skills (.agents/skills) in its context and opens the
//   SKILL.md itself; an explicit "$<name>" mention anywhere in the prompt selects it (the persona can
//   stay in front). "/<name>" also worked in the test, "$<name>" is Codex's documented mention form.
import fs from 'node:fs';
import path from 'node:path';
import { isInside } from './paths.mjs';

export const SKILL_DIRS = { claude: path.join('.claude', 'skills'), codex: path.join('.agents', 'skills') };
export const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const MAX_SKILLS = 200;
export const MAX_SKILL_BYTES = 64 * 1024;
export const MAX_DESCRIPTION = 160;

const clean = (s) => String(s || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const unquote = (v) => {
  const s = v.trim();
  if (s.length >= 2 && ((s[0] === '"' && s.at(-1) === '"') || (s[0] === "'" && s.at(-1) === "'"))) return s.slice(1, -1);
  return s;
};
export const clip = (s, n = MAX_DESCRIPTION) => {
  const t = clean(s);
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
};

/** Frontmatter between a leading `---` line and the next `---` line → { key: string }. Block scalars
 *  (`key: >` / `key: |`) and indented continuation lines are folded into one line. Never throws. */
export const parseFrontmatter = (text) => {
  const out = {};
  const src = String(text || '').replace(/^﻿/, '');
  if (!/^---\r?\n/.test(src)) return out;
  const lines = src.split(/\r?\n/);
  let key = null;
  for (let i = 1; i < lines.length && i < 400; i++) {
    const line = lines[i];
    if (/^---\s*$/.test(line)) break;
    const m = /^([A-Za-z][A-Za-z0-9_-]{0,63})\s*:\s?(.*)$/.exec(line);
    if (m && !/^\s/.test(line)) {
      key = m[1];
      if (Object.prototype.hasOwnProperty.call(out, key)) continue; // first one wins
      const v = m[2].trim();
      out[key] = /^[>|][+-]?$/.test(v) ? '' : unquote(v);
    } else if (key && /^\s+\S/.test(line) && Object.prototype.hasOwnProperty.call(out, key)) {
      out[key] = (out[key] ? out[key] + ' ' : '') + unquote(line.trim());
    }
  }
  return out;
};

const isFalse = (v) => /^(false|no|off|0)$/i.test(String(v || '').trim());

/** One engine's skills: name → { description, userInvocable }. */
export const scanSkills = (root, engine, { maxSkills = MAX_SKILLS, maxBytes = MAX_SKILL_BYTES } = {}) => {
  const found = new Map();
  let realRoot;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    return found;
  }
  const base = path.join(root, SKILL_DIRS[engine]);
  let entries = [];
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return found;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const ent of entries) {
    if (found.size >= maxSkills) break;
    if (!SKILL_NAME_RE.test(ent.name)) continue;
    const file = path.join(base, ent.name, 'SKILL.md');
    let real;
    try {
      real = fs.realpathSync(file); // follows symlinks (the dir or the file) …
    } catch {
      continue;
    }
    if (!isInside(real, realRoot)) continue; // … and refuses anything that lands outside the workspace
    let fd;
    try {
      fd = fs.openSync(real, 'r');
      const st = fs.fstatSync(fd);
      if (!st.isFile()) continue;
      const buf = Buffer.alloc(Math.min(st.size, maxBytes));
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const fm = parseFrontmatter(buf.subarray(0, n).toString('utf8'));
      found.set(ent.name, {
        description: clip(fm.description || ''),
        userInvocable: !isFalse(fm['user-invocable'] ?? fm.user_invocable ?? fm.userInvocable),
      });
    } catch {
      /* unreadable → skip */
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  return found;
};

/** GET /api/skills → [{ name, description, engines: ["claude","codex"], userInvocable }] sorted by name. */
export const listSkills = (root, opts = {}) => {
  const byEngine = { claude: scanSkills(root, 'claude', opts), codex: scanSkills(root, 'codex', opts) };
  const names = [...new Set([...byEngine.claude.keys(), ...byEngine.codex.keys()])].sort();
  const out = [];
  for (const name of names.slice(0, opts.maxSkills || MAX_SKILLS)) {
    const c = byEngine.claude.get(name);
    const x = byEngine.codex.get(name);
    out.push({
      name,
      description: (c && c.description) || (x && x.description) || '',
      engines: ['claude', 'codex'].filter((e) => byEngine[e].has(name)),
      userInvocable: (c ? c.userInvocable : true) && (x ? x.userInvocable : true),
    });
  }
  return out;
};

/** "/name rest" at the very start of the message → { name, args } (else null). */
export const parseSkillCommand = (text) => {
  const m = /^\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})(?:\s+([\s\S]*))?$/.exec(String(text || '').trim());
  return m ? { name: m[1], args: (m[2] || '').trim() } : null;
};

/** Is `name` a user-invocable skill for `engine` in this workspace? */
export const hasSkill = (root, engine, name) => {
  if (!SKILL_DIRS[engine] || !SKILL_NAME_RE.test(name || '')) return false;
  const s = scanSkills(root, engine).get(name);
  return !!(s && s.userInvocable);
};

/**
 * The text and system-prompt context for one console turn.
 *   text      the user's message (already trimmed)
 *   context   persona + shared context (first turn only; null when resuming)
 *   skill     { name, args } when the message is "/name …" and the engine has that skill, else null
 *   inline    Claude standard turns: the SKILL.md body (skillBody) — the office expands the skill itself
 * → { prompt, systemPrompt, skill }   (systemPrompt: Claude first turn with a skill → --append-system-prompt-file)
 */
/** SKILL.md of a workspace skill without its frontmatter (same symlink / size checks as scanSkills), or null. */
export const skillBody = (root, engine, name, { maxBytes = MAX_SKILL_BYTES } = {}) => {
  if (!SKILL_DIRS[engine] || !SKILL_NAME_RE.test(name || '')) return null;
  try {
    const real = fs.realpathSync(path.join(root, SKILL_DIRS[engine], name, 'SKILL.md'));
    if (!isInside(real, fs.realpathSync(root))) return null;
    const st = fs.statSync(real);
    if (!st.isFile() || st.size > maxBytes) return null;
    return fs.readFileSync(real, 'utf8').replace(/^\uFEFF/, '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
  } catch {
    return null;
  }
};

// v1.7.0: a STANDARD Claude turn runs with `--setting-sources ""` (no user/project/local settings — their permission
// allows must never widen the office sandbox), and project skills only load with the project source (verified on Claude
// Code 2.1.333: `/hello` was "not available" with "" / user / --restricted, and expanded with project). So the office
// expands a "/skill" itself: the SKILL.md body becomes the prompt (inline = true). Full-access turns load every setting
// source like the extension, so the CLI expands the slash command itself.
export const inlineSkillPrompt = (name, args, body) => {
  const has = /\$ARGUMENTS\b/.test(body);
  const text = has ? body.replace(/\$ARGUMENTS\b/g, args || '') : body;
  return [`# Skill /${name}`, '_(expanded by the Virtual Office: follow these steps now, as if the user ran the slash command)_', '', text, ...(args && !has ? ['', `Arguments: ${args}`] : [])].join('\n');
};

export const turnPrompt = ({ engine, text, context = null, skill = null, inline = null }) => {
  const join = (ctx, msg) => (ctx ? `${ctx}\n${msg}` : msg);
  if (!skill) return { prompt: join(context, text), systemPrompt: null, skill: null };
  const call = skill.args ? ` ${skill.args}` : '';
  if (engine === 'claude' && typeof inline === 'string') return { prompt: join(context, inlineSkillPrompt(skill.name, skill.args, inline)), systemPrompt: null, skill };
  if (engine === 'claude') return { prompt: `/${skill.name}${call}`, systemPrompt: context || null, skill };
  return { prompt: join(context, `$${skill.name}${call}`), systemPrompt: null, skill };
};

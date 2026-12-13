// Living handoff — deterministic, no LLM. Written to .office/context/handoff.md in the SAME section
// layout as context/handoff.template.md (the workflow's handoff format), filled from:
//   context/session-state.json (taskId, goal, paths, agents, shared_context, validation, nextAction, budget)
//   projects/task-log.jsonl (latest record per taskId), git status (names only), office events,
//   the dispatch ledger (remaining budget) and .office/context/notes.md.
// Everything free-text passes the redactor; file contents are never copied in.
import fs from 'node:fs';
import path from 'node:path';
import { gitSafe } from './gitguard.mjs';
import { officePaths, ensureDir, readJson, ROLE_INFO } from './paths.mjs';
import { getRole } from './team.mjs';
import { readEvents } from './events.mjs';
import { reduce } from './reducer.mjs';
import { redact, summarize } from './redact.mjs';
import { ledgerView } from './ledger.mjs';

const MAX_NOTES = 12000;
const ACTIVE = ['working', 'thinking', 'waiting', 'limited'];

// Round 14: hardened (lib/gitguard.mjs gitSafe) — explicit git dir, fsmonitor/hooks/pager off, no system config, and no
// git at all in a repo whose own config names a command (filters, textconv, include …): the office never runs planted config.
// trimEnd only: porcelain lines start with a status column that may be a space (` M file`) — trim() ate it and slice(3) then cut the path's first char
const git = (root, args) => gitSafe(root, args).stdout.trimEnd();
export const gitChangedFiles = (root) =>
  git(root, ['status', '--porcelain'])
    .split('\n')
    .filter(Boolean)
    .map((l) => l.slice(3).replace(/^"|"$/g, '').split(' -> ').pop())
    .filter((f) => !f.startsWith('.office/'));

// Latest record per taskId (task-log is append-only).
export const latestTasks = (root) => {
  let text = '';
  try {
    text = fs.readFileSync(officePaths(root).taskLog, 'utf8');
  } catch {
    return [];
  }
  const latest = new Map();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const t = JSON.parse(line);
      if (t && t.taskId) latest.set(t.taskId, { ...(latest.get(t.taskId) || {}), ...t });
    } catch {
      /* skip */
    }
  }
  return [...latest.values()];
};
export const openTasks = (root) => latestTasks(root).filter((t) => ['in_progress', 'pending', 'blocked'].includes(t.status));

export const readNotes = (root) => {
  try {
    return redact(fs.readFileSync(officePaths(root).notes, 'utf8')).slice(0, MAX_NOTES);
  } catch {
    return '';
  }
};

export const pickContinueRole = (agents) => {
  const active = [...agents]
    .filter((a) => a.role !== 'user' && a.role !== 'unassigned' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(a.role || ''))
    .sort((x, y) => Date.parse(y.lastActivityAt || y.since) - Date.parse(x.lastActivityAt || x.since));
  const live = active.find((a) => ACTIVE.includes(a.status));
  return (live || active[0])?.role || 'angpao';
};

// v1.7.0: the explicit subcommand (plain `aw handoff` only writes this file)
export const continueCommands = (role) => ({
  codex: `aw handoff continue --to codex --role ${role}`,
  claude: `aw handoff continue --to claude --role ${role}`,
});

const list = (items, empty = '-') => (items.length ? items.map((x) => `- ${x}`) : [`- ${empty}`]);
const s = (v, n = 140) => summarize(typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v), n);

export const buildHandoff = ({ events = [], state, gitFiles = [], tasks = [], notes = '', sessionState = {}, budget = { tasks: [] }, role, engine, now = new Date(), root = '', baseline = '', batches = [] }) => {
  const st = state || reduce(events, { now: now.getTime() });
  const ss = sessionState && typeof sessionState === 'object' ? sessionState : {};
  const continueRole = role || pickContinueRole(st.agents);
  const curEngine = engine || st.agents.find((a) => a.role === continueRole)?.engine || 'claude';
  const open = tasks.filter((t) => ['in_progress', 'pending', 'blocked'].includes(t.status));
  const taskId = ss.taskId || open[0]?.taskId || '(none)';
  const goalEv = [...events].reverse().find((e) => e.kind === 'prompt' && e.summary && !e.detail?.spawned);
  const task = tasks.find((t) => t.taskId === taskId);
  const goal = ss.goal || task?.task || goalEv?.summary || '';
  const statusText = s(task?.status || (ss.taskId && ss.status) || 'idle', 30);
  const shared = ss.shared_context || {};
  const lim = (e) => {
    const l = st.limits[e];
    return `${e}: ${l.level}${typeof l.usedPercent === 'number' ? ` ${l.usedPercent}%` : ''}${l.resetAt ? ` (reset ${l.resetAt})` : ''}`;
  };

  // Ownership: who is on what right now (office agents + session-state agents).
  const owners = [];
  for (const a of st.agents.filter((x) => ACTIVE.includes(x.status))) owners.push(`${a.role}#${a.index}@${a.engine} — ${a.status}${a.activity ? `: ${s(a.activity, 80)}` : ''}${a.task ? ` · ${s(a.task, 80)}` : ''}`);
  for (const [r, a] of Object.entries(ss.agents || {})) {
    if (a && a.status && a.status !== 'idle' && a.task) owners.push(`${r} (session-state): ${s(a.status, 20)} — ${s(a.task, 100)}${Array.isArray(a.files) && a.files.length ? ` · files: ${a.files.slice(0, 5).map((f) => s(f, 80)).join(', ')}` : ''}`);
  }

  const toolFiles = [];
  for (const e of [...events].reverse()) {
    const f = e.detail?.file;
    if (f && (e.kind === 'tool_start' || e.kind === 'tool_end') && /Edit|Write|apply_patch|Notebook/i.test(e.detail?.tool || '')) {
      if (!toolFiles.includes(f)) toolFiles.push(f);
      if (toolFiles.length >= 30) break;
    }
  }
  const dirty = [...new Set([...gitFiles, ...toolFiles])].slice(0, 60);

  const done = [
    ...tasks.filter((t) => t.status === 'completed').slice(-5).map((t) => `${s(t.taskId, 40)} [completed] ${s(t.task || t.summary || '', 120)}`),
    ...[...events].reverse().filter((e) => ['stop', 'subagent_done', 'reply'].includes(e.kind) && e.summary).slice(0, 10).map((e) => `[${String(e.ts).slice(0, 16).replace('T', ' ')}] ${e.role}@${e.engine}: ${e.summary}`),
  ];
  const notDone = [
    ...open.slice(0, 20).map((t) => `${s(t.taskId, 40)} [${t.status}] (${s(t.agent || '-', 20)}) ${s(t.task || t.lastAction || '', 120)}${t.blockers ? ` · blockers: ${s(t.blockers, 80)}` : ''}`),
    ...(Array.isArray(shared.blockers) ? shared.blockers.map((b) => `blocker: ${s(b)}`) : []),
  ];
  const checks = Array.isArray(ss.validation?.checks) ? ss.validation.checks.map((c) => s(c)) : [];
  const budgets = (budget?.tasks || []).slice(0, 5).map((b) => `${b.taskId}: ${b.used}/${b.max} dispatches (เหลือ ${b.remaining}), premium ${b.premiumUsed}/${b.premiumMax}`);
  const cmds = continueCommands(continueRole);

  return [
    `# Handoff — ${s(taskId, 60)}`,
    '',
    `_Living handoff สร้างอัตโนมัติโดย Virtual Office เมื่อ ${now.toISOString()} ตามรูปแบบ context/handoff.template.md — ห้ามแก้ไฟล์นี้ด้วยมือ ให้เขียนลง .office/context/notes.md (สรุปเท่านั้น ไม่มีข้อมูลส่วนบุคคล)_`,
    '',
    '## เป้าหมายและสถานะ',
    '',
    `- Goal: ${goal ? s(goal) : '(ยังไม่ระบุ — ดู notes.md / task log)'}`,
    `- สถานะปัจจุบัน (in_progress / blocked / completed): ${statusText}${ss.validation?.independentQa ? ` · independent QA: ${s(ss.validation.independentQa, 30)}` : ''}`,
    `- คำตัดสินและคำอนุญาตของผู้ใช้ที่มีผลต่อเนื่อง: ${[...(shared.decisions || []), ...(shared.authorization || [])].map((d) => s(d, 100)).join(' · ') || '-'}`,
    `- Role ที่ควรทำต่อ: ${continueRole} — ${(root && getRole(root, continueRole)?.name) || ROLE_INFO[continueRole]?.name || continueRole} (${ROLE_INFO[continueRole]?.job || (root && getRole(root, continueRole)?.room) || ''}) · engine ล่าสุด: ${curEngine}`,
    `- Usage limits: ${lim('claude')} · ${lim('codex')}`,
    '',
    '## แหล่งข้อมูล',
    '',
    `- Workflow root: ${root}`,
    `- Project root: ${ss.paths?.projectRoot || '(ไม่ได้ระบุใน session-state.json)'}`,
    `- Baseline commit หรือ version: ${baseline || '(ไม่ใช่ git repo)'}`,
    '- ไฟล์ที่แก้แล้วแต่ยังไม่ commit:',
    ...list(dirty.map((f) => s(f, 200)), '(ไม่มี)').map((l) => `  ${l}`),
    `- เอกสารหรือกฎเฉพาะโครงการที่ต้องอ่านก่อนทำต่อ: WORKFLOW.md, .office/context/notes.md${(ss.shared_context?.sourceVersions || []).length ? `, ${ss.shared_context.sourceVersions.map((v) => s(v, 80)).join(', ')}` : ''}`,
    '',
    '## Ownership',
    '',
    '- ใครถือไฟล์ไหนอยู่:',
    ...list(owners, '(ไม่มี agent ที่กำลังทำงาน)').map((l) => `  ${l}`),
    '- ไฟล์ที่ห้ามแตะ: ไฟล์ใน ownership ของ agent อื่นด้านบน และ .office/ (runtime)',
    `- agent หรือผู้ใช้คนอื่นที่กำลังแก้ repo เดียวกัน: ${owners.length ? `${owners.length} รายการด้านบน` : 'ไม่พบ'}`,
    '',
    '## สิ่งที่ทำแล้ว',
    '',
    ...list(done, '(ยังไม่มี)'),
    '',
    '## สิ่งที่ยังไม่ได้ทำ',
    '',
    ...list(notDone, '(ไม่มีงานค้างใน task log)'),
    '',
    '## ผลตรวจ',
    '',
    `- Checks ที่รันแล้วพร้อมผลจริง: ${checks.join(' · ') || '-'}`,
    `- Independent QA: ${s(ss.validation?.independentQa || 'pending', 40)}`,
    '- ข้อจำกัดที่ยังยืนยันไม่ได้: worker ที่ exit 0 ไม่ใช่ QA ผ่าน (ใต้ฝุ่นเป็นคนตัดสิน)',
    '- งบที่เหลือต่อ work package (model-budget-policy):',
    ...list(budgets, '(ยังไม่มี dispatch)').map((l) => `  ${l}`),
    '',
    '## คำสั่งถัดไป',
    '',
    `- ${ss.nextAction ? s(ss.nextAction) : 'อ่าน notes.md และ git status แล้วทำต่อจาก "สิ่งที่ยังไม่ได้ทำ" — อย่าเริ่มใหม่จากศูนย์'}`,
    ...batches.map((b) => `- batch ที่ยังเปิดอยู่: ${b} — runtime ใหม่รัน \`python3 scripts/task_log.py batch status\` แล้ว \`batch adopt --batch <id>\` (ตรวจ wave ที่จองแต่ยังไม่บันทึก ห้ามส่ง child ซ้ำ) แล้ววน \`batch next\` → \`batch record\``),
    `- ส่งต่ออีก engine **เฉพาะเมื่อผู้ใช้สั่ง** (ห้ามรันเองและห้ามรันตอนปิด session): Codex \`${cmds.codex}\` · Claude \`${cmds.claude}\` (หรือผู้ใช้กดปุ่มใน office)`,
    '- ขอให้ role อื่นช่วย: Agent tool (Claude) / spawn_agent (Codex) หรือ `aw spawn --role <role> --engine <e> --task-id <id> -- <command>` (นับงบเดียวกัน)',
    '',
    '### Agent notes (.office/context/notes.md)',
    '',
    notes.trim() || '_(ยังไม่มี notes — บันทึก decisions / next steps ที่ milestone)_',
    '',
  ].join('\n');
};

// Open batches (task_log.py batch) of this workspace, one short line each (id, owner runtime, status, size) — never task text.
export const openBatches = (root) => {
  const dir = path.join(root, '.aw', 'state', 'batches');
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const name of names.slice(0, 20)) {
    try {
      const b = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (b && (b.status === 'active' || b.paused) && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(String(b.id))) {
        out.push(`${b.id} (${b.status}${b.paused ? `/${b.paused}` : ''}, ${Array.isArray(b.items) ? b.items.length : '?'} item(s), owner ${b.runtime === 'codex' ? 'codex' : b.runtime === 'claude' ? 'claude' : '?'})`);
      }
    } catch { /* skip an unreadable file */ }
  }
  return out;
};

// Read everything from disk and write .office/context/handoff.md. Returns { markdown, updatedAt, role }.
export const writeHandoff = (root, { role, engine, events, registry } = {}) => {
  const p = officePaths(root);
  const evsOwn = events || readEvents(root, { limit: 3000 });
  const view = ledgerView(root);
  const evs = [...evsOwn].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  const reg = registry || readJson(p.agents, {});
  const now = new Date();
  const state = reduce(evs, { now: now.getTime(), registry: reg });
  const sha = git(root, ['rev-parse', '--short', 'HEAD']);
  const markdown = buildHandoff({
    events: evs,
    state,
    gitFiles: gitChangedFiles(root),
    tasks: latestTasks(root),
    notes: readNotes(root),
    sessionState: readJson(p.sessionState, {}),
    budget: view.budget,
    role,
    engine,
    now,
    root,
    baseline: sha ? `git ${sha}` : '',
    batches: openBatches(root),
  });
  ensureDir(p.context);
  const tmp = `${p.handoff}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, markdown);
  fs.renameSync(tmp, p.handoff);
  return { markdown, updatedAt: now.toISOString(), role: role || pickContinueRole(state.agents) };
};

export const ensureNotes = (root) => {
  const p = officePaths(root);
  if (fs.existsSync(p.notes)) return;
  ensureDir(p.context);
  fs.writeFileSync(
    p.notes,
    ['# Agent Notes (shared Claude ⇄ Codex)', '', '> สรุปเท่านั้น — ห้ามใส่ข้อมูลส่วนบุคคล (ชื่อ/อีเมล/เบอร์/เลขบัตร), secret หรือ raw data', '', '## Decisions', '', '## Next steps', '', '## Key files', ''].join('\n'),
  );
};

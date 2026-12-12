// Synthetic HEAVY workspace for perf tests: ~1300 tasks / ~20k task-log rows, a big ledger, thousands of
// office events across many sessions / agents. Synthetic data only. Deterministic (seeded) so runs are comparable.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerThread } from '../lib/threads.mjs';

const rng = (seed) => () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

export const buildHeavyWorkspace = ({ tasks = 1300, rowsPerTask = 15, events = 12000, sessions = 60, ledgerRuns = 4000, transcripts = 40, transcriptKb = 1500, folders = 45, treeDirs = 150 } = {}) => {
  // a real-looking layout: <parent>/<workflow root> + a sibling .code-workspace with many project folders (viewer mode)
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-heavy-')));
  const root = path.join(parent, 'workflow');
  for (const d of ['persona', 'projects', 'context', 'office', '.office']) fs.mkdirSync(path.join(root, d), { recursive: true });
  for (const f of ['orchestrator', 'dev-lead', 'qa-lead', 'uxui-designer', 'researcher']) fs.writeFileSync(path.join(root, 'persona', `${f}.md`), `synthetic persona ${f}`);
  fs.writeFileSync(path.join(root, 'office', 'config.json'), JSON.stringify({ mode: 'viewer' }));
  const wsFolders = [{ path: 'workflow' }];
  for (let i = 0; i < folders; i++) {
    const pdir = path.join(parent, `proj-${i}`);
    fs.mkdirSync(path.join(pdir, '.git', 'objects'), { recursive: true });
    fs.mkdirSync(path.join(pdir, '.git', 'refs'), { recursive: true });
    fs.writeFileSync(path.join(pdir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    // a source tree for the git-dir walk (a few levels, a few files) — what a real project folder looks like to lib/gitguard.mjs
    for (let d = 0; d < treeDirs; d++) {
      const dd = path.join(pdir, 'src', `m${d % 10}`, `p${d % 7}`, `d${d}`);
      fs.mkdirSync(dd, { recursive: true });
      fs.writeFileSync(path.join(dd, 'a.js'), 'x');
    }
    wsFolders.push({ path: `proj-${i}` });
  }
  fs.writeFileSync(path.join(parent, 'heavy.code-workspace'), JSON.stringify({ folders: wsFolders }));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'office-heavy-home-'));
  const r = rng(7);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const roles = ['orchestrator', 'dev-lead', 'qa-lead', 'uxui-designer', 'researcher'];
  const base = Date.parse('2026-06-01T00:00:00Z');
  const t0 = (i) => new Date(base + i * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');

  const rows = [];
  for (let i = 0; i < tasks; i++) {
    const id = `LANE${i % 12}-${i}`;
    for (let k = 0; k < rowsPerTask; k++) {
      const at = t0(i * 8 + k);
      if (k === 0) rows.push({ taskId: id, agent: 'angpao', task: `synthetic task ${i} ${'x'.repeat(60)}`, title: `Synthetic task ${i}`, status: 'pending', createdAt: at, createdBy: 'owner', priority: 'P2', updatedAt: at, lastAction: 'created', files: [`src/f${i}.js`], blockers: [] });
      else if (k === rowsPerTask - 1) rows.push({ taskId: id, agent: 'angpao', status: 'completed', completedAt: at, updatedAt: at, lastAction: 'done', qaApproved: true });
      else if (k % 3 === 0) rows.push({ taskId: id, event: 'assign', actor: { role: pick(roles), engine: 'claude', model: 'm', runId: `run${i}-${k}` }, summary: `dispatch ${k} ${'y'.repeat(80)}`, at, category: 'implementation' });
      else rows.push({ taskId: id, event: 'agent_result', actor: { role: pick(roles), engine: 'codex' }, summary: `result ${k} ${'z'.repeat(80)}`, at, result: { exitCode: 0, durationMs: 1000 } });
    }
  }
  fs.writeFileSync(path.join(root, 'projects', 'task-log.jsonl'), `${rows.map((x) => JSON.stringify(x)).join('\n')}\n`);

  const led = [];
  for (let i = 0; i < ledgerRuns; i++) {
    const taskId = `LANE${i % 12}-${i % tasks}`;
    led.push({ event: 'started', taskId, runId: `L${i}`, provider: 'claude', profile: i % 9 ? 'standard' : 'premium', model: 'm', role: pick(roles), at: t0(i), category: 'implementation' });
    if (i % 5) led.push({ event: 'finished', taskId, runId: `L${i}`, at: t0(i + 1), exitCode: 0, status: 'ok' });
  }
  fs.writeFileSync(path.join(root, 'context', 'agent-bridge-ledger.jsonl'), `${led.map((x) => JSON.stringify(x)).join('\n')}\n`);

  const evs = [];
  const recent = Date.now() - 3600 * 1000;
  for (let i = 0; i < events; i++) {
    const s = i % sessions;
    const role = roles[s % roles.length];
    const kind = i % 20 === 0 ? 'session_start' : i % 20 === 1 ? 'prompt' : i % 20 === 19 ? 'turn_end' : i % 2 ? 'tool_start' : 'tool_end';
    evs.push({ v: 1, ts: new Date(recent + i * 250).toISOString(), id: `evt_${i}`, engine: s % 3 ? 'claude' : 'codex', role, agentId: `${role}-${s}`, sessionId: `sess-${s}`, officeSessionId: null, kind, summary: `synthetic ${kind} ${i} ${'w'.repeat(60)}`, detail: kind === 'tool_start' || kind === 'tool_end' ? { tool: 'Read', file: `src/a${i % 300}.js` } : {} });
  }
  fs.mkdirSync(path.join(root, '.office'), { recursive: true });
  fs.writeFileSync(path.join(root, '.office', 'events.jsonl'), `${evs.map((x) => JSON.stringify(x)).join('\n')}\n`);
  // external (VS Code / CLI) sessions: orchestrator events + a thread record + a long transcript each (peekTitles reads the tail)
  const tdir = path.join(home, '.claude', 'projects', '-synthetic-workflow');
  fs.mkdirSync(tdir, { recursive: true });
  const filler = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'q'.repeat(900) }] } });
  const chunk = `${filler}\n`.repeat(200);
  const xev = [];
  for (let i = 0; i < transcripts; i++) {
    const sid = `ext${String(i).padStart(4, '0')}abcd`;
    const file = path.join(tdir, `${sid}.jsonl`);
    const fd = fs.openSync(file, 'w');
    for (let b = 0; b < Math.ceil(transcriptKb / (chunk.length / 1024)); b++) fs.writeSync(fd, chunk);
    fs.writeSync(fd, `${JSON.stringify({ type: 'ai-title', aiTitle: `synthetic session ${i}` })}\n`);
    fs.closeSync(fd);
    registerThread(root, { engine: 'claude', threadId: sid, agentId: sid, transcriptPath: file, source: 'vscode', title: `synthetic prompt number ${i}` });
    for (let k = 0; k < 3; k++) xev.push({ v: 1, ts: new Date(recent + 3000000 + i * 1000 + k).toISOString(), id: `evx_${i}_${k}`, engine: 'claude', role: 'angpao', agentId: sid, sessionId: sid, officeSessionId: null, source: 'vscode', kind: k ? 'tool_start' : 'prompt', summary: `external ${i} ${k}`, detail: {} });
  }
  fs.appendFileSync(path.join(root, '.office', 'events.jsonl'), `${xev.map((x) => JSON.stringify(x)).join('\n')}\n`);
  return { root, parent, home, counts: { taskRows: rows.length, ledger: led.length, events: evs.length } };
};

// r21 (QA r21): /api/state never carries an ABSOLUTE path in agents[].task / agents[].report. Paths are made relative
// at ingestion (appendEvent → workflow root ".", a project root → its folder name, home → "~", anything else
// "…/<name>") — the rule of the transcript reader — and once more in the server snapshot for text that does not come
// through appendEvent (spawn registry, dispatch ledger, chat titles, older logs). Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { startServer } from '../server.mjs';
import { scrubPaths } from '../lib/redact.mjs';
import { appendEvent, pathRoots } from '../lib/events.mjs';
import { scrubText } from '../lib/transcript.mjs';
import { tmpWorkspace, readJsonl, rm } from './helpers.mjs';

const get = (port, p) =>
  new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers: { host: `127.0.0.1:${port}` } }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve(JSON.parse(d)));
    }).on('error', reject);
  });

// workspace-demo/{agents-workflow, demo-app} + demo.code-workspace (both folders)
const layout = () => {
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-r21-')));
  const root = path.join(ws, 'agents-workflow');
  fs.renameSync(tmpWorkspace(), root);
  const app = path.join(ws, 'demo-app');
  fs.mkdirSync(path.join(app, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'demo.code-workspace'), JSON.stringify({ folders: [{ path: 'agents-workflow' }, { path: 'demo-app' }] }));
  return { ws, root, app };
};

test('scrubPaths: root → ".", project → its name, home → "~", other absolute → …/<name>; boundaries respected', () => {
  const opts = { roots: [['/w/agents-workflow', '.'], ['/w/demo-app', 'demo-app']], home: '/home/u' };
  assert.equal(scrubPaths('edit /w/agents-workflow/office/x.mjs now', opts), 'edit ./office/x.mjs now');
  assert.equal(scrubPaths('see /w/demo-app/src/a.ts:12', opts), 'see demo-app/src/a.ts:12');
  assert.equal(scrubPaths('in /home/u/notes/todo.md', opts), 'in ~/notes/todo.md');
  assert.equal(scrubPaths('log at /var/log/sys/out.log', opts), 'log at …/out.log');
  // a sibling folder sharing a prefix is NOT the root
  assert.equal(scrubPaths('/w/demo-app2/src/b.ts', opts), '…/b.ts');
  // relative paths, ~ paths and URLs are untouched
  for (const s of ['src/a.ts', './x/y', '~/a/b', 'https://example.com/a/b']) assert.equal(scrubPaths(s, opts), s);
  // the transcript reader uses the same rule
  assert.equal(scrubText('open /w/agents-workflow/a/b.md', { root: '/w/agents-workflow', home: '/home/u' }), 'open ./a/b.md');
});

test('appendEvent: summary / brief / report are stored without absolute paths', () => {
  const { ws, root, app } = layout();
  try {
    assert.deepEqual(pathRoots(root).map((r) => r[1]).sort(), ['.', 'demo-app']);
    appendEvent({ engine: 'claude', role: 'phayu', agentId: 'phayu-t1', kind: 'subagent_spawn', summary: `fix ${app}/src/a.ts`, detail: { via: 'spawn', brief: `fix ${app}/src/a.ts and ${root}/office/b.mjs` } }, root);
    appendEvent({ engine: 'claude', role: 'phayu', agentId: 'phayu-t1', kind: 'subagent_done', summary: `done ${os.homedir()}/notes/x.md`, detail: { via: 'spawn', report: `wrote ${app}/src/a.ts, /opt/other/thing/c.txt` } }, root);
    const text = fs.readFileSync(path.join(root, '.office', 'events.jsonl'), 'utf8');
    for (const abs of [ws, root, app, os.homedir()]) assert.ok(!text.includes(abs), `no ${abs} in events.jsonl`);
    const [spawn, done] = readJsonl(path.join(root, '.office', 'events.jsonl'));
    assert.equal(spawn.detail.brief, 'fix demo-app/src/a.ts and ./office/b.mjs');
    assert.equal(done.summary, 'done ~/notes/x.md');
    assert.equal(done.detail.report, 'wrote demo-app/src/a.ts, …/c.txt');
  } finally {
    rm(ws);
  }
});

test('/api/state: agents[].task / report have no absolute path, also from the registry and pre-r21 logs', async () => {
  const { ws, root, app } = layout();
  const office = path.join(root, '.office');
  fs.mkdirSync(office, { recursive: true });
  const ts = new Date().toISOString();
  // an older log line written before ingestion scrubbing (raw absolute paths)
  const legacy = { v: 1, ts, id: 'evt_legacy1', engine: 'claude', role: 'taifoon', agentId: 'taifoon-t1', sessionId: null, officeSessionId: null, kind: 'subagent_done', summary: `checked ${root}/README.md`, detail: { via: 'spawn', report: `QA of ${app}/src/a.ts and ${os.homedir()}/x/y.md` } };
  const legacySpawn = { ...legacy, id: 'evt_legacy0', kind: 'subagent_spawn', summary: `review ${root}/README.md`, detail: { via: 'spawn', brief: `review ${root}/README.md` } };
  fs.writeFileSync(path.join(office, 'events.jsonl'), `${JSON.stringify(legacySpawn)}\n${JSON.stringify(legacy)}\n`);
  // a spawn registry task (not an event)
  fs.writeFileSync(path.join(office, 'agents.json'), JSON.stringify({ 'phayu-t2': { agentId: 'phayu-t2', role: 'phayu', engine: 'claude', task: `refactor ${app}/src/a.ts`, status: 'done', startedAt: ts } }));
  appendEvent({ engine: 'claude', role: 'phayu', agentId: 'phayu-t2', kind: 'status', summary: '', detail: { via: 'spawn' } }, root);
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
  try {
    const st = await get(srv.port, '/api/state');
    const json = JSON.stringify({ agents: st.agents, timeline: st.timeline, sessions: st.sessions });
    for (const abs of [ws, root, app, os.homedir()]) assert.ok(!json.includes(abs), `no ${abs} in /api/state: ${json.match(new RegExp(`.{0,60}${abs}.{0,40}`))?.[0]}`);
    const t1 = st.agents.find((a) => a.agentId === 'taifoon-t1');
    const t2 = st.agents.find((a) => a.agentId === 'phayu-t2');
    assert.equal(t1.task, 'review ./README.md');
    assert.equal(t1.report,'QA of demo-app/src/a.ts and ~/x/y.md');
    assert.equal(t2.task, 'refactor demo-app/src/a.ts');
  } finally {
    await srv.close();
    rm(ws);
  }
});

// r21 (QA r21): `aw init --lang en` writes English subagent names ("Phayu Dev Lead" …); th keeps the Thai ones.
// SubagentStart agent_type → roster role must work with both name sets.
test('subagent agent_type → role: Thai and English frontmatter names both map to the roster role', async () => {
  const { matchRoleId } = await import('../lib/team.mjs');
  const { spawnSync } = await import('node:child_process');
  const { OFFICE_DIR } = await import('./helpers.mjs');
  const root = tmpWorkspace();
  try {
    const names = {
      phayu: ['พายุ Dev Lead', 'Phayu Dev Lead'],
      taifoon: ['ใต้ฝุ่น QA Lead', 'Taifoon QA Lead'],
      timsum: ['ติ่มซำ UX/UI Designer', 'Timsum UX/UI Designer'],
      bonus: ['โบนัส Researcher', 'Bonus Researcher'],
    };
    for (const [role, list] of Object.entries(names)) for (const n of list) assert.equal(matchRoleId(root, n), role, n);
    // through the real hook: SubagentStart with the English name → a taifoon cat
    const env = { ...process.env, OFFICE_WORKSPACE: root };
    delete env.OFFICE_AGENT_ID;
    delete env.OFFICE_ROLE;
    const hook = path.join(OFFICE_DIR, 'hooks', 'claude-hook.mjs');
    for (const [id, type] of [['sub-en-1', 'Taifoon QA Lead'], ['sub-en-2', 'Phayu Dev Lead']]) {
      const r = spawnSync(process.execPath, [hook], { input: JSON.stringify({ session_id: 'sess-en', transcript_path: '/tmp/x.jsonl', cwd: root, hook_event_name: 'SubagentStart', agent_id: id, agent_type: type }), env, encoding: 'utf8', timeout: 5000 });
      assert.equal(r.status, 0, r.stderr);
    }
    const spawns = readJsonl(path.join(root, '.office', 'events.jsonl')).filter((e) => e.kind === 'subagent_spawn');
    assert.deepEqual(spawns.map((e) => e.role), ['taifoon', 'phayu']);
  } finally {
    rm(root);
  }
});

// ---- Windows paths (v2.0.0): pure string work, so it is tested on every OS --------------------------------------------
test('scrubPaths: Windows drive paths (backslashes, mixed separators, drive case, 8.3 names) are scrubbed like POSIX ones', () => {
  const roots = [['C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\office-test-x', '.'], ['D:\\work\\app', 'app']];
  const opts = { roots, home: 'C:\\Users\\runneradmin' };
  assert.equal(scrubPaths('fix C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\office-test-x\\src\\a.ts now', opts), 'fix ./src/a.ts now');
  assert.equal(scrubPaths('แก้ C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\office-test-x/src/a.ts', opts), 'แก้ ./src/a.ts', 'mixed separators');
  assert.equal(scrubPaths('c:/users/runner~1/appdata/local/temp/office-test-x/src/a.ts', opts), './src/a.ts', 'drive + folder case');
  assert.equal(scrubPaths('see D:\\work\\app\\lib\\b.ts', opts), 'see app/lib/b.ts');
  assert.equal(scrubPaths('open C:\\Users\\runneradmin\\notes.md', opts), 'open ~/notes.md');
  assert.equal(scrubPaths('read E:\\other\\deep\\secret.txt please', opts), 'read …/secret.txt please', 'unknown drive path → basename only');
  assert.doesNotMatch(scrubPaths('x C:\\a\\b\\c', opts), /C:|\\/);
  assert.equal(scrubPaths('no path here, 3 \\ 4', opts), 'no path here, 3 \\ 4');
});

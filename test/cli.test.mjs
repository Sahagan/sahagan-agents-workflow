// CLI tests (package-level, not shipped): aw init / aw upgrade keep runtime data out of git and keep the
// user's .claude/settings.json. Synthetic workspaces in the OS temp dir only. No network: --no-skills,
// --no-self-update.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// v1.8.1 (r22 QA): the suite must not inherit an office session's OFFICE_* env (`--font`, `persona` failed inside one)
for (const k of Object.keys(process.env)) if (k.startsWith('OFFICE_') || k === 'CLAUDE_CODE_SESSION_ID') delete process.env[k];

const CLI = path.resolve(fileURLToPath(new URL('../scripts/cli.js', import.meta.url)));
const HAVE_GIT = spawnSync('git', ['--version']).status === 0;
// r19 (QA r18 ❌ flaky ENOTEMPTY in .git): no detached auto-maintenance / gc from the test's own git calls either
const GIT_ENV = { GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid', GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_0: 'maintenance.auto', GIT_CONFIG_VALUE_0: 'false', GIT_CONFIG_KEY_1: 'gc.auto', GIT_CONFIG_VALUE_1: '0', GIT_CONFIG_KEY_2: 'core.autocrlf', GIT_CONFIG_VALUE_2: 'false' }; // autocrlf off: Windows git would check fixtures out with CRLF
const aw = (args, cwd) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', timeout: 120000, env: { ...process.env, ...GIT_ENV } });
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-cli-')));
const RUNTIME = ['context/agent-bridge-ledger.jsonl', 'context/agent-bridge-ledger.jsonl.mutex', '.office/events.jsonl'];
const writeRuntime = (wf) => {
  for (const f of RUNTIME) {
    fs.mkdirSync(path.dirname(path.join(wf, f)), { recursive: true });
    fs.writeFileSync(path.join(wf, f), '{"goal":"synthetic task text"}\n');
  }
};
const gitStatus = (wf) => spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: wf, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } }).stdout.trim();

test('aw init (with office): runtime paths gitignored before the first commit; no sprite dev tool copied', { skip: !HAVE_GIT && 'git missing' }, () => {
  const parent = tmp();
  try {
    const r = aw(['init', 'demo', parent, '--yes', '--lang', 'en', '--tool', 'both', '--office', '--no-skills'], parent);
    assert.equal(r.status, 0, r.stderr);
    const wf = path.join(parent, 'workspace-demo', 'agents-workflow');
    const gi = fs.readFileSync(path.join(wf, '.gitignore'), 'utf8');
    for (const p of ['.office/', 'context/agent-bridge-ledger.jsonl*']) assert.ok(gi.includes(p), p);
    assert.ok(fs.existsSync(path.join(wf, 'office', 'server.mjs')));
    assert.ok(!fs.existsSync(path.join(wf, 'office', 'tools')), 'office/tools/sprites is a package dev tool');
    writeRuntime(wf);
    assert.equal(gitStatus(wf), '', 'a dispatch leaves git status clean');
  } finally {
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('aw upgrade: merges .claude/settings.json (user permission + statusLine kept, backup written) and gitignores runtime paths', { skip: !HAVE_GIT && 'git missing' }, () => {
  const parent = tmp();
  try {
    assert.equal(aw(['init', 'demo', parent, '--yes', '--lang', 'en', '--tool', 'both', '--no-office', '--no-skills'], parent).status, 0);
    const wf = path.join(parent, 'workspace-demo', 'agents-workflow');
    // simulate a 1.5.0 workspace: no runtime patterns in .gitignore, user-customised settings
    fs.writeFileSync(path.join(wf, '.gitignore'), 'node_modules/\n');
    const file = path.join(wf, '.claude', 'settings.json');
    const mine = JSON.parse(fs.readFileSync(file, 'utf8'));
    mine.permissions.allow = mine.permissions.allow.filter((a) => a !== 'Bash(tsc:*)').concat('Bash(npm test:*)');
    mine.statusLine = { type: 'command', command: 'my-status-line' };
    fs.writeFileSync(file, JSON.stringify(mine, null, 2));

    const r = aw(['upgrade', wf, '--yes', '--lang', 'en', '--tool', 'both', '--no-office', '--no-skills', '--no-self-update'], parent);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /\.claude\/settings\.json: merged/);
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(after.permissions.allow.includes('Bash(npm test:*)'), 'user permission kept');
    assert.ok(after.permissions.allow.includes('Bash(tsc:*)'), 'template permission restored');
    assert.equal(after.statusLine.command, 'my-status-line', 'custom statusLine kept');
    const backup = fs.readdirSync(wf).find((d) => d.startsWith('.upgrade-backup-'));
    assert.ok(backup, 'backup dir');
    assert.equal(JSON.parse(fs.readFileSync(path.join(wf, backup, '.claude', 'settings.json'), 'utf8')).statusLine.command, 'my-status-line');

    writeRuntime(wf);
    assert.equal(gitStatus(wf), '', 'runtime data ignored after upgrade');
  } finally {
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('aw upgrade installs the shared session protocol and preserves existing workflow data', { skip: !HAVE_GIT && 'git missing' }, () => {
  const parent = tmp();
  try {
    const init = aw(['init', 'session', parent, '--yes', '--lang', 'en', '--tool', 'both', '--no-office', '--no-skills'], parent);
    assert.equal(init.status, 0, init.stderr);
    const wf = path.join(parent, 'workspace-session', 'agents-workflow');
    const read = (file) => fs.readFileSync(path.join(wf, file), 'utf8');
    const managed = {
      'AGENTS.md': '# Previous Codex entrypoint\n',
      'CLAUDE.md': '# Previous Claude Code entrypoint\n',
      '.codex/config.toml': 'model_reasoning_effort = "low"\n',
    };
    const userData = {
      'projects/task-log.jsonl': '{"taskId":"TEST-1","status":"in_progress"}\n',
      'projects/README.md': '# User task log notes\n',
      'context/session-state.json': '{"taskId":"TEST-1"}\n',
      'memories/MEMORY.md': '# User memory\n',
    };
    for (const [file, content] of Object.entries({ ...managed, ...userData })) {
      fs.writeFileSync(path.join(wf, file), content);
    }
    fs.unlinkSync(path.join(wf, 'scripts/task_log.py'));
    // 1.10.1: a workspace from before the baseline — the previous package files are what aw committed last
    fs.rmSync(path.join(wf, '.aw'), { recursive: true, force: true });
    const git = (...a) => spawnSync('git', a, { cwd: wf, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
    git('add', '-A');
    assert.equal(git('commit', '-q', '-m', 'upgrade: agents-workflow updated to bundled template v1.4.0').status, 0);
    const up = aw(['upgrade', wf, '--yes', '--lang', 'en', '--tool', 'both', '--no-office', '--no-skills', '--no-self-update'], parent);
    assert.equal(up.status, 0, up.stderr);
    assert.ok(fs.existsSync(path.join(wf, 'scripts/task_log.py')));
    assert.match(read('.codex/config.toml'), /^developer_instructions = """/m);
    const core = (file) => read(file).split('## แกนกลางของทีม\n')[1]?.split('\n## เครื่องมือ ')[0];
    assert.match(core('AGENTS.md'), /task_log\.py append/);
    assert.equal(core('AGENTS.md'), core('CLAUDE.md'));
    for (const skill of ['session-start', 'session-end']) {
      const file = `skills/${skill}/SKILL.md`;
      const codex = read(`.agents/${file}`);
      assert.equal(codex, read(`.claude/${file}`));
      assert.match(codex, /^---\nname: .+\n[\s\S]+?\n---\n\n> \*\*Response Language: English\*\*/);
      assert.match(codex, /task_log\.py/);
    }
    const backup = fs.readdirSync(wf).find((dir) => dir.startsWith('.upgrade-backup-'));
    assert.ok(backup, 'managed-file backup');
    for (const [file, content] of Object.entries(managed)) assert.equal(read(path.join(backup, file)), content);
    for (const [file, content] of Object.entries(userData)) {
      if (file !== 'projects/task-log.jsonl') { assert.equal(read(file), content); continue }
      // 1.11.0: the legacy task gets one derived backfill row; the team's bytes stay a prefix
      const log = read(file);
      assert.ok(log.startsWith(content), 'old task-log bytes kept');
      if (log === content && ['python3', 'python'].every((py) => spawnSync(py, ['--version']).status !== 0)) continue; // no Python: skipped
      const added = log.slice(content.length).trim().split('\n').map((l) => JSON.parse(l));
      assert.deepEqual(added.map((r) => [r.taskId, r.event, r.migratedFrom]), [['TEST-1', 'migrate', 'v1']]);
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// ─── Round 6: workspace language + bring-your-own font ───────────────────────────────────────────
import { spawn } from 'node:child_process';
import http from 'node:http';
import { syntheticFont } from '../template/office/test/font-fixture.mjs';

const readCfg = (wf) => JSON.parse(fs.readFileSync(path.join(wf, 'office', 'config.json'), 'utf8'));
const httpGet = (port, p) =>
  new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers: { host: `127.0.0.1:${port}` } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
// Start `aw office …` until the server prints its URL; returns { port, out, stop }.
const startOffice = (args, cwd) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, 'office', ...args], { cwd, env: { ...process.env, ...GIT_ENV } });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error(`office did not start:\n${out}`)); }, 30000);
    const onData = (c) => {
      out += c;
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)\//);
      if (m && out.includes('Ctrl+C')) {
        clearTimeout(timer);
        resolve({ port: Number(m[1]), out: () => out, stop: () => new Promise((r) => { child.once('close', r); child.kill('SIGTERM'); }) });
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('close', (code) => { clearTimeout(timer); reject(new Error(`office exited ${code}:\n${out}`)); });
  });

test('aw init records the chosen language in office/config.json; upgrade of an older workspace records it too', () => {
  const parent = tmp();
  try {
    for (const lang of ['th', 'en']) {
      const r = aw(['init', `demo-${lang}`, parent, '--yes', '--lang', lang, '--tool', 'both', '--office', '--no-skills'], parent);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(readCfg(path.join(parent, `workspace-demo-${lang}`, 'agents-workflow')).lang, lang);
    }
    // older (1.6.0-) workspace: config.json without "lang", other user keys must survive
    const wf = path.join(parent, 'workspace-demo-th', 'agents-workflow');
    const cfg = readCfg(wf);
    delete cfg.lang;
    cfg.maxConcurrentChats = 5;
    fs.writeFileSync(path.join(wf, 'office', 'config.json'), JSON.stringify(cfg, null, 2));
    const up = aw(['upgrade', wf, '--yes', '--lang', 'th', '--tool', 'both', '--no-skills', '--no-self-update'], parent);
    assert.equal(up.status, 0, up.stderr);
    assert.equal(readCfg(wf).lang, 'th');
    assert.equal(readCfg(wf).maxConcurrentChats, 5, 'user setting kept');
  } finally {
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('aw office --font: rejects bad files (localized), installs a font, serves it at /fonts, --font none removes it', async () => {
  const parent = tmp();
  let office = null;
  try {
    assert.equal(aw(['init', 'demo', parent, '--yes', '--lang', 'th', '--tool', 'both', '--office', '--no-skills'], parent).status, 0);
    const wf = path.join(parent, 'workspace-demo', 'agents-workflow');
    const bad = path.join(parent, 'fake.ttf');
    fs.writeFileSync(bad, 'definitely not a font');
    const r = aw(['office', '--font', bad, '--no-open', '--port', '0'], wf);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /ใช้ฟอนต์นี้ไม่ได้/, 'Thai workspace → Thai message');
    assert.ok(!fs.existsSync(path.join(wf, '.office', 'fonts', 'custom.ttf')));
    assert.equal(aw(['office', '--font', path.join(parent, 'x.exe'), '--no-open'], wf).status, 1);
    assert.equal(aw(['office', '--font'], wf).status, 1, 'missing value');

    const good = path.join(parent, 'My Font.otf');
    fs.writeFileSync(good, syntheticFont({ family: 'Synthetic Sans', magic: 0x4f54544f }));
    office = await startOffice(['--font', good, '--no-open', '--port', '0'], wf);
    assert.match(office.out(), /Synthetic Sans/);
    assert.match(office.out(), /เฉพาะเครื่องนี้/, 'server lines follow the workspace language');
    const st = JSON.parse((await httpGet(office.port, '/api/state')).buf.toString('utf8'));
    assert.equal(st.ui.lang, 'th');
    assert.deepEqual(st.ui.font, { family: 'OfficeCustom', name: 'Synthetic Sans', url: '/fonts/custom.otf', format: 'opentype' });
    const f = await httpGet(office.port, st.ui.font.url);
    assert.equal(f.status, 200);
    assert.equal(f.headers['content-type'], 'font/otf');
    assert.ok(f.buf.equals(fs.readFileSync(good)));
    assert.deepEqual(readCfg(wf).font, { file: 'custom.otf', family: 'Synthetic Sans' });
    await office.stop();
    office = null;
    if (HAVE_GIT) assert.equal(gitStatus(wf).split('\n').filter((l) => /fonts|\.otf/.test(l)).length, 0, 'font never shows up in git');

    office = await startOffice(['--font', 'none', '--no-open', '--port', '0'], wf);
    const st2 = JSON.parse((await httpGet(office.port, '/api/state')).buf.toString('utf8'));
    assert.equal(st2.ui.font, null);
    assert.equal((await httpGet(office.port, '/fonts/custom.otf')).status, 404);
    assert.equal(readCfg(wf).font, undefined);
  } finally {
    if (office) await office.stop();
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('npm pack ships no font binaries (and package.json excludes them)', () => {
  const ROOT = path.dirname(path.dirname(CLI));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  for (const ext of ['ttf', 'otf', 'woff', 'woff2']) assert.ok(pkg.files.includes(`!**/*.${ext}`), ext);
  const r = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: ROOT, encoding: 'utf8', timeout: 120000, shell: process.platform === 'win32' });
  assert.equal(r.status, 0, r.stderr);
  const files = JSON.parse(r.stdout)[0].files.map((f) => f.path);
  assert.ok(files.length > 50);
  assert.deepEqual(files.filter((f) => /\.(ttf|otf|ttc|woff2?)$/i.test(f)), []);
  // images: only the shipped sprites / tiles / pool cats + the baked high-rise world layers
  // (web/assets/world/highrise/{S,M,L}-{day,night}-{base,over}.png, baked from the approved art by
  // tools/world/bake-highrise.py; v1.9.2 adds the {S,M,L}-{day,night}-sky still strips, the entrance door sheets
  // door-{day,night}.png, the approved city animation sheets city/city_{day,night}_{sky,overlays}.png and the
  // sprites/angpao-boss-type.png strip) — never uploads, produced media, per-workspace custom sprites
  // (aw office --draw) or test images
  assert.deepEqual(files.filter((f) => /\.(png|jpe?g|gif|webp|svg|ico)$/i.test(f) && !/^template\/office\/web\/assets\/((sprites|tiles)\/[a-z]+|sprites\/angpao-boss-type|sprites\/pool\/pool-[a-z]+|sprites\/extras\/(angpao|phayu|taifoon|timsum|bonus|pool-[a-z]+)|world\/highrise\/[SML]-(day|night)-(base|over|sky)|world\/highrise\/door-(day|night)|world\/highrise\/city\/city_(day|night)_(sky|overlays))\.png$/.test(f)), []);
  assert.ok(!files.some((f) => f.includes('/sprites/custom/')), 'custom sprites are per workspace');
  assert.ok(!files.some((f) => /(^|\/)(\.office|uploads)\//.test(f)));
});

test('aw office --clean-uploads [--older-than]: removes old uploads, localized, never starts the server', () => {
  const parent = tmp();
  try {
    assert.equal(aw(['init', 'demo', parent, '--yes', '--lang', 'en', '--tool', 'both', '--office', '--no-skills'], parent).status, 0);
    const wf = path.join(parent, 'workspace-demo', 'agents-workflow');
    const up = path.join(wf, '.office', 'uploads');
    fs.mkdirSync(up, { recursive: true });
    const old = Date.now() / 1000 - 9 * 86400;
    for (const [dir, name, aged] of [[up, `${'a'.repeat(24)}.png`, true], [up, `${'b'.repeat(24)}.png`, false]]) {
      fs.writeFileSync(path.join(dir, name), 'x');
      if (aged) fs.utimesSync(path.join(dir, name), old, old);
    }
    assert.equal(aw(['office', '--clean-uploads', '--older-than', 'soon'], wf).status, 1);
    const r = aw(['office', '--clean-uploads', '--older-than', '7d'], wf);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Removed 1 Office Console image upload\(s\) older than 7d/);
    assert.deepEqual(fs.readdirSync(up), [`${'b'.repeat(24)}.png`]);
    const all = aw(['office', '--clean-uploads'], wf);
    assert.match(all.stdout, /Removed 1 .*\(all\)/);
    assert.deepEqual(fs.readdirSync(up), []);
    if (HAVE_GIT) assert.equal(gitStatus(wf), '', 'uploads never show up in git');
  } finally {
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('aw office --allow / --folders / --disallow: extra folders in office/config.json, refusals localized, kept by aw upgrade', () => {
  const parent = tmp();
  const extra = tmp();
  try {
    assert.equal(aw(['init', 'demo', parent, '--yes', '--lang', 'en', '--tool', 'both', '--office', '--no-skills'], parent).status, 0);
    const wf = path.join(parent, 'workspace-demo', 'agents-workflow');
    const cfgFile = path.join(wf, 'office', 'config.json');
    let r = aw(['office', '--allow', extra, '--write'], wf);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Allowed .* \(read \+ write\) — applies to the agents' next turn/);
    assert.match(r.stdout, /PDPA/);
    assert.deepEqual(JSON.parse(fs.readFileSync(cfgFile, 'utf8')).extraFolders, [{ path: extra.split(path.sep).join('/'), mode: 'write' }] /* stored "/"-separated on every OS */);
    assert.equal(aw(['office', '--allow', extra, '--read', '--write'], wf).status, 1, 'pick one mode');
    r = aw(['office', '--allow', '/'], wf);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Cannot allow this folder: the filesystem root/);
    // round 12 (r11 QA): a Thai workspace gets the reason in Thai too, not Thai + English
    const enCfg = fs.readFileSync(cfgFile, 'utf8');
    fs.writeFileSync(cfgFile, JSON.stringify({ ...JSON.parse(enCfg), lang: 'th' }));
    r = aw(['office', '--allow', '/'], wf);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /อนุญาตโฟลเดอร์นี้ไม่ได้: อนุญาต "\/" ไม่ได้เด็ดขาด/);
    assert.doesNotMatch(r.stderr, /filesystem root/);
    fs.writeFileSync(cfgFile, enCfg);
    assert.equal(aw(['office', '--allow'], wf).status, 1);
    r = aw(['office', '--folders'], wf);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /workspace \(read \+ write, always\)/);
    assert.ok(r.stdout.includes(`${extra.split(path.sep).join('/')}  [read + write]`), r.stdout);
    assert.match(r.stdout, /Codex reads are not limited/);
    assert.match(r.stdout, /Never writable, even inside the workspace: office\//, 'round 12: protected paths listed');
    // aw upgrade keeps office/config.json (user-editable) — extraFolders survive
    const up = aw(['upgrade', wf, '--yes', '--no-skills', '--no-self-update', '--office'], wf);
    assert.equal(up.status, 0, up.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(cfgFile, 'utf8')).extraFolders, [{ path: extra.split(path.sep).join('/'), mode: 'write' }] /* stored "/"-separated on every OS */);
    r = aw(['office', '--disallow', extra], wf);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(cfgFile, 'utf8')).extraFolders, []);
    assert.equal(aw(['office', '--disallow', extra], wf).status, 1, 'not listed');
  } finally {
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    fs.rmSync(extra, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('aw persona: add (dry-run / --yes) → list / show / remove through the workspace; office session only proposes', () => {
  const parent = tmp();
  try {
    assert.equal(aw(['init', 'demo', parent, '--yes', '--lang', 'en', '--tool', 'both', '--office', '--no-skills'], parent).status, 0);
    const wf = path.join(parent, 'workspace-demo', 'agents-workflow');
    const add = ['persona', 'add', '--id', 'kanom', '--name', 'Khanom', '--role', 'Data Analyst', '--room', 'research', '--permissions', 'dev'];
    let r = aw([...add, '--dry-run'], wf);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Would write:/);
    assert.equal(fs.existsSync(path.join(wf, 'persona', 'kanom.md')), false);
    const env = { ...process.env, OFFICE_SESSION_ID: 'chat_abcd1234', OFFICE_AGENT_ID: 'angpao-claude-x', OFFICE_WORKSPACE: wf };
    // v1.9.0: config.json no longer has a 'mode' key; default = viewer, so office env acts like outside the office.
    const cfgFile = path.join(wf, 'office', 'config.json');
    assert.ok(!('mode' in JSON.parse(fs.readFileSync(cfgFile, 'utf8'))), 'mode key absent (v1.9.0 — viewer is the implicit default)');
    r = spawnSync(process.execPath, [CLI, ...add, '--dry-run'], { cwd: wf, encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Would write:/);
    assert.doesNotMatch(r.stdout, /proposal prop_/);
    // the legacy console: inside an office session a proposal, never the files (even with --yes)
    fs.writeFileSync(cfgFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfgFile, 'utf8')), mode: 'console' }, null, 2));
    r = spawnSync(process.execPath, [CLI, ...add, '--yes'], { cwd: wf, encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /proposal prop_/);
    assert.equal(fs.existsSync(path.join(wf, 'persona', 'kanom.md')), false);
    r = aw([...add, '--yes'], wf);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(path.join(wf, '.claude', 'agents', 'kanom.md')));
    assert.match(aw(['persona', 'list'], wf).stdout, /kanom/);
    assert.match(aw(['persona', 'show', 'kanom'], wf).stdout, /Data Analyst/);
    assert.equal(aw(['persona', 'remove', 'angpao', '--yes'], wf).status, 1);
    assert.equal(aw(['persona', 'remove', 'kanom', '--yes'], wf).status, 0);
    assert.equal(fs.existsSync(path.join(wf, 'persona', 'kanom.md')), false);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// r21 (QA r21): --lang en writes English subagent names + descriptions (Claude Code's subagent_type IS the frontmatter
// name) and English subagent_type examples in CLAUDE.md; --lang th keeps the Thai ones. aw upgrade keeps them, with no churn.
test('aw init / upgrade: .claude/agents names and CLAUDE.md examples follow --lang', () => {
  const parent = tmp();
  const THAI = /[฀-๿]/;
  const front = (wf, f) => /^---\n([\s\S]*?)\n---/.exec(fs.readFileSync(path.join(wf, '.claude', 'agents', f), 'utf8'))[1];
  const nameOf = (wf, f) => /^name: (.+)$/m.exec(front(wf, f))[1];
  try {
    for (const lang of ['th', 'en']) assert.equal(aw(['init', `n-${lang}`, parent, '--yes', '--lang', lang, '--tool', 'both', '--no-office', '--no-skills'], parent).status, 0);
    const en = path.join(parent, 'workspace-n-en', 'agents-workflow');
    const th = path.join(parent, 'workspace-n-th', 'agents-workflow');
    const EN = { 'dev-lead.md': 'Phayu Dev Lead', 'qa-lead.md': 'Taifoon QA Lead', 'uxui-designer.md': 'Timsum UX/UI Designer', 'researcher.md': 'Bonus Researcher' };
    const TH = { 'dev-lead.md': 'พายุ Dev Lead', 'qa-lead.md': 'ใต้ฝุ่น QA Lead', 'uxui-designer.md': 'ติ่มซำ UX/UI Designer', 'researcher.md': 'โบนัส Researcher' };
    for (const [f, n] of Object.entries(EN)) {
      assert.equal(nameOf(en, f), n);
      assert.ok(!THAI.test(fs.readFileSync(path.join(en, '.claude', 'agents', f), 'utf8')), `${f}: no Thai in an English workspace`);
      assert.equal(nameOf(th, f), TH[f]);
    }
    assert.match(front(en, 'researcher.md'), /^tools: Read, Glob, Grep, WebSearch, WebFetch$/m, 'tool limits kept');
    const enClaude = fs.readFileSync(path.join(en, 'CLAUDE.md'), 'utf8');
    for (const n of Object.values(EN)) assert.ok(enClaude.includes(`"${n}"`), `CLAUDE.md example ${n}`);
    for (const n of Object.values(TH)) assert.ok(!enClaude.includes(n));
    for (const n of Object.values(TH)) assert.ok(fs.readFileSync(path.join(th, 'CLAUDE.md'), 'utf8').includes(`"${n}"`));
    // upgrade (en): names stay English and the agent files are not reported as changed
    const up = aw(['upgrade', en, '--yes', '--lang', 'en', '--tool', 'both', '--no-office', '--no-skills', '--no-self-update'], parent);
    assert.equal(up.status, 0, up.stderr);
    assert.ok(!/\.claude\/agents\//.test(up.stdout), `no agent-file churn:\n${up.stdout}`);
    for (const [f, n] of Object.entries(EN)) assert.equal(nameOf(en, f), n);
    // upgrade switches language → names follow
    assert.equal(aw(['upgrade', th, '--yes', '--lang', 'en', '--tool', 'both', '--no-office', '--no-skills', '--no-self-update'], parent).status, 0);
    for (const [f, n] of Object.entries(EN)) assert.equal(nameOf(th, f), n);
    assert.equal(aw(['upgrade', th, '--yes', '--lang', 'th', '--tool', 'both', '--no-office', '--no-skills', '--no-self-update'], parent).status, 0);
    for (const [f, n] of Object.entries(TH)) assert.equal(nameOf(th, f), n);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('aw upgrade removes obsolete v1.9.0 console files and migrates office/config.json', { skip: !HAVE_GIT && 'git missing' }, () => {
  const parent = tmp();
  try {
    assert.equal(aw(['init', 'demo', parent, '--yes', '--lang', 'en', '--tool', 'both', '--office', '--no-skills'], parent).status, 0);
    const wf = path.join(parent, 'workspace-demo', 'agents-workflow');
    // plant stale console files from v1.8.x
    const stale = ['office/web/console.js', 'office/web/proposals.js', 'office/web/chatscroll.js', 'office/lib/chat.mjs'];
    for (const f of stale) {
      fs.mkdirSync(path.dirname(path.join(wf, f)), { recursive: true });
      fs.writeFileSync(path.join(wf, f), '// stale v1.8.x console file');
    }
    // add legacy mode key to config.json
    const cfgFile = path.join(wf, 'office', 'config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, mode: 'viewer' }, null, 2));
    assert.ok('mode' in JSON.parse(fs.readFileSync(cfgFile, 'utf8')));
    const up = aw(['upgrade', wf, '--yes', '--lang', 'en', '--tool', 'both', '--office', '--no-skills', '--no-self-update'], parent);
    assert.equal(up.status, 0, up.stderr);
    for (const f of stale) assert.ok(!fs.existsSync(path.join(wf, f)), `${f} should be deleted`);
    assert.ok(!('mode' in JSON.parse(fs.readFileSync(cfgFile, 'utf8'))), 'mode key removed from office/config.json');
  } finally {
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('aw upgrade removes the 1.x cross-CLI bridge files and keeps its data; `aw ask` explains the removal', { skip: !HAVE_GIT && 'git missing' }, () => {
  const parent = tmp();
  try {
    assert.equal(aw(['init', 'demo', parent, '--yes', '--lang', 'en', '--tool', 'both', '--office', '--no-skills'], parent).status, 0);
    const wf = path.join(parent, 'workspace-demo', 'agents-workflow');
    const removed = ['scripts/agent_bridge.py', 'context/agent-task.template.json', 'office/lib/bridge.mjs', 'office/bin/ask.mjs', 'office/bin/git-guard.mjs'];
    const data = ['context/agent-bridge-ledger.jsonl', 'context/agent-bridge-runs/T-1.stdout.txt', 'context/agent-bridge-packets/T-1.json', 'context/agent-bridge.lock'];
    for (const f of [...removed, ...data]) {
      fs.mkdirSync(path.dirname(path.join(wf, f)), { recursive: true });
      fs.writeFileSync(path.join(wf, f), '{"synthetic":true}\n');
    }
    const up = aw(['upgrade', wf, '--yes', '--lang', 'en', '--tool', 'both', '--office', '--no-skills', '--no-self-update'], parent);
    assert.equal(up.status, 0, up.stderr);
    for (const f of removed) assert.ok(!fs.existsSync(path.join(wf, f)), `${f} should be deleted`);
    for (const f of data) assert.ok(fs.existsSync(path.join(wf, f)), `${f} is user data and stays`);
    const ask = aw(['ask', '--to', 'phayu', '--task', 'x'], wf);
    assert.equal(ask.status, 2);
    assert.match(ask.stderr, /removed in 2\.0\.0/);
    assert.match(ask.stderr, /aw spawn/);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('aw models: prints the resolved table, --sync applies a local override, aw upgrade keeps it applied', { skip: !HAVE_GIT && 'git missing' }, () => {
  const parent = tmp();
  try {
    assert.equal(aw(['init', 'mt', parent, '--yes', '--lang', 'en', '--tool', 'both', '--no-office', '--no-skills'], parent).status, 0);
    const wf = path.join(parent, 'workspace-mt', 'agents-workflow');
    const agent = (f) => fs.readFileSync(path.join(wf, '.claude', 'agents', f), 'utf8');
    assert.match(agent('researcher.md'), /\r?\nmodel: sonnet\r?\neffort: low\r?\n---/, 'English agent files carry the table too');
    assert.match(agent('dev-lead.md'), /\r?\nmodel: sonnet\r?\neffort: medium\r?\n---/);
    assert.ok(fs.existsSync(path.join(wf, '.codex', 'agents', 'phayu.toml')));
    let r = aw(['models', '--json'], wf);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).taskModels.architecture.codex.model, 'gpt-6.2-astra');
    fs.writeFileSync(path.join(wf, 'interconnect', 'model-budget-policy.local.json'), JSON.stringify({ taskModels: { research: { claude: { model: 'haiku' } } } }));
    r = aw(['models', '--sync'], wf);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /haiku \/ low/);
    assert.match(r.stdout, /synced: \.claude\/agents\/researcher\.md/);
    assert.match(agent('researcher.md'), /\r?\nmodel: haiku\r?\neffort: low\r?\n/);
    fs.writeFileSync(path.join(wf, 'interconnect', 'model-budget-policy.local.json'), JSON.stringify({ taskModels: { research: { claude: { model: 'haiku' } } }, profiles: { codex: { economy: { model: 'old' } } } }));
    const up = aw(['upgrade', wf, '--yes', '--lang', 'en', '--tool', 'both', '--no-office', '--no-skills', '--no-self-update'], parent);
    assert.equal(up.status, 0, up.stderr);
    assert.match(agent('researcher.md'), /\r?\nmodel: haiku\r?\neffort: low\r?\n/, 'the local override survives the template copy');
    assert.match(up.stdout, /sets `profiles`, which is no longer read/, 'aw upgrade warns about a legacy local profiles block');
    assert.match(fs.readFileSync(path.join(wf, '.codex', 'config.toml'), 'utf8'), /\r?\nmodel = "gpt-6.2-sol"\r?\nmodel_reasoning_effort = "medium"/, 'Angpao session = orchestration row');
  } finally {
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// Round 11 — file access scoped to the workspace + user-approved extra folders: folder validation and config,
// per-engine enforcement argv, refusal → access_request detection, aw ask confinement, folders / access /
// download / save-to HTTP API. Synthetic folders and files only (a fake HOME under the OS temp dir).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { validateFolder, setFolder, extraFolders, accessRoots, forbiddenReason, displayPath, expandPath, foldersView, suggestFolder, FolderError } from '../lib/folders.mjs';
import { permissionsFor, codexWriteArgs, chatCommand, claudeStdin, codexPrompt } from '../lib/engines.mjs';
import { createAccessTracker, absPathsIn, ACCESS_NOTE } from '../lib/access.mjs';
import { buildPacket, outsideMessage } from '../lib/bridge.mjs';
import { saveUpload, attachmentDisposition, copyInto, resolveDownload } from '../lib/media.mjs';
import { startServer } from '../server.mjs';
import { fakeBin, withPath, rm, waitFor, POSIX_ONLY } from './helpers.mjs';

const OK_LOGIN = () => ({ ok: true, message: 'test' });

// <tmp>/home (fake HOME) with Downloads, exports and outside; <tmp>/ws/agents-workflow + ws.code-workspace
const fixture = () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-r11-')));
  const home = path.join(base, 'home');
  for (const d of ['Downloads', 'exports', 'outside', '.ssh', 'Library']) fs.mkdirSync(path.join(home, d), { recursive: true });
  const parent = path.join(base, 'ws');
  const root = path.join(parent, 'agents-workflow');
  for (const d of ['persona', 'context', 'office']) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.mkdirSync(path.join(parent, 'app'), { recursive: true });
  fs.writeFileSync(path.join(parent, 'ws.code-workspace'), JSON.stringify({ folders: [{ path: './agents-workflow' }, { path: './app' }] }));
  fs.writeFileSync(path.join(root, 'office', 'config.json'), JSON.stringify({ mode: 'console', port: 4777, lang: 'th', roles: { phayu: { defaultEngine: 'codex' } } }, null, 2));
  return { base, home, parent, root, app: path.join(parent, 'app') };
};

test('folders: validation refuses /, home, ancestors of home, hidden home folders, system folders, files and missing paths', () => {
  const f = fixture();
  try {
    const v = validateFolder('~/Downloads', 'read', { home: f.home });
    assert.deepEqual(v, { path: path.join(f.home, 'Downloads'), mode: 'read' });
    const code = (input, mode = 'read') => {
      try {
        validateFolder(input, mode, { home: f.home });
        return 'ok';
      } catch (err) {
        assert.ok(err instanceof FolderError);
        return err.code;
      }
    };
    assert.equal(code('/'), 'forbidden_root');
    assert.equal(code('~'), 'forbidden_home');
    assert.equal(code(f.base), 'forbidden_home', 'an ancestor of home is too broad');
    assert.equal(code('~/.ssh'), 'forbidden_hidden');
    assert.equal(code('/etc'), 'forbidden_system');
    assert.equal(code('/usr/local'), 'forbidden_system');
    assert.equal(code('/tmp'), 'forbidden_system');
    assert.equal(code('~/nope'), 'not_found');
    fs.writeFileSync(path.join(f.home, 'Downloads', 'a.txt'), 'x');
    assert.equal(code('~/Downloads/a.txt'), 'not_dir');
    assert.equal(code('~/Downloads', 'admin'), 'bad_mode');
    assert.equal(code(''), 'bad_path');
    if (process.platform === 'darwin') assert.equal(forbiddenReason(path.join(f.home, 'Library'), { home: f.home }), 'system');
    // a symlink is resolved first: a link to a hidden folder is still refused
    fs.symlinkSync(path.join(f.home, '.ssh'), path.join(f.home, 'Downloads', 'keys'));
    assert.equal(code('~/Downloads/keys'), 'forbidden_hidden');
    assert.equal(displayPath(path.join(f.home, 'Downloads'), f.home), '~/Downloads');
    assert.equal(expandPath('~/x', { home: f.home }), path.join(f.home, 'x'));
  } finally {
    rm(f.base);
  }
});

test('folders: setFolder adds / changes / removes in office/config.json, keeps every other key, stale entries stay listed', () => {
  const f = fixture();
  try {
    setFolder(f.root, '~/Downloads', 'read', { home: f.home });
    let list = setFolder(f.root, path.join(f.home, 'exports'), 'write', { home: f.home });
    assert.deepEqual(list.map((x) => [x.display, x.mode, x.ok]), [['~/Downloads', 'read', true], ['~/exports', 'write', true]]);
    const cfg = JSON.parse(fs.readFileSync(path.join(f.root, 'office', 'config.json'), 'utf8'));
    assert.deepEqual(cfg.extraFolders, [{ path: '~/Downloads', mode: 'read' }, { path: '~/exports', mode: 'write' }], 'stored with ~');
    assert.equal(cfg.lang, 'th');
    assert.deepEqual(cfg.roles, { phayu: { defaultEngine: 'codex' } }, 'other keys untouched');
    list = setFolder(f.root, '~/Downloads', 'write', { home: f.home }); // change mode, no duplicate
    assert.deepEqual(list.map((x) => x.mode), ['write', 'write']);
    assert.throws(() => setFolder(f.root, f.app, 'write', { home: f.home }), (e) => e.code === 'inside_workspace');
    assert.throws(() => setFolder(f.root, '~/Downloads', 'read', { home: f.home }) && setFolder(f.root, '~/.ssh', 'read', { home: f.home }), (e) => e.code === 'forbidden_hidden');
    // a folder that disappeared stays listed (ok:false) and gives no access
    fs.rmSync(path.join(f.home, 'exports'), { recursive: true });
    list = extraFolders(f.root, null, { home: f.home });
    assert.deepEqual(list.map((x) => x.ok), [true, false]);
    const roots = accessRoots(f.root, null, { home: f.home });
    assert.ok(!roots.write.some((r) => r.endsWith('exports')));
    assert.deepEqual(roots.workspace, [f.root, f.app]);
    list = setFolder(f.root, '~/exports', null, { home: f.home });
    assert.deepEqual(list.map((x) => x.display), ['~/Downloads']);
    assert.throws(() => setFolder(f.root, '~/exports', null, { home: f.home }), (e) => e.code === 'not_listed');
    const view = foldersView(f.root, { home: f.home });
    assert.deepEqual(view.workspace.map((w) => w.mode), ['write', 'write']);
    assert.deepEqual(view.enforcement.codex, { read: false, write: true, tmpWritable: false }, 'round 12: /tmp not writable for Codex by default');
  } finally {
    rm(f.base);
  }
});

test('enforcement argv: Claude Read rules for every readable root, Edit/Write only for writable ones; Codex writable roots', () => {
  const f = fixture();
  const oldHome = process.env.HOME;
  process.env.HOME = f.home; // accessRoots() inside permissionsFor uses the real HOME → point it at the fixture
  try {
    setFolder(f.root, '~/Downloads', 'read', { home: f.home });
    setFolder(f.root, '~/exports', 'write', { home: f.home });
    const dl = path.join(f.home, 'Downloads');
    const ex = path.join(f.home, 'exports');
    const w = permissionsFor('phayu', 'work', 'dev', f.root).claudeAllowed.split(',');
    for (const d of [f.root, f.app, ex, dl]) assert.ok(w.includes(`Read(/${d}/**)`), d);
    for (const d of [f.root, f.app, ex]) assert.ok(w.includes(`Edit(/${d}/**)`) && w.includes(`Write(/${d}/**)`), d);
    assert.ok(!w.includes(`Edit(/${dl}/**)`) && !w.includes(`Write(/${dl}/**)`), 'read-mode folder: no write rule');
    assert.ok(!w.some((r) => ['Read', 'Glob', 'Grep', 'Edit', 'Write'].includes(r)), 'no bare file tools');
    const qa = permissionsFor('taifoon', 'work', 'qa', f.root).claudeAllowed.split(',');
    assert.ok(qa.every((r) => r.startsWith('Read(')), 'QA: reads only');

    // round 12: one permissions profile for exec and resume (no --sandbox / --add-dir: --sandbox overrides profiles)
    for (const sessionKey of [null, 'th-1']) {
      const x = chatCommand({ engine: 'codex', role: 'phayu', root: f.root, cwd: f.root, sessionKey });
      assert.ok(!x.includes('--sandbox') && !x.includes('--add-dir'));
      assert.ok(x.includes(`sandbox_workspace_write.writable_roots=${JSON.stringify([f.app, ex])}`), 'legacy fallback for CLIs without profiles');
      const prof = x.find((a) => a.startsWith('permissions.office.filesystem='));
      for (const d of [f.root, f.app, ex]) assert.ok(prof.includes(`${JSON.stringify(d)}="write"`), d);
      assert.ok(!prof.includes(`${JSON.stringify(dl)}="write"`), 'read-mode folder is not writable');
      for (const d of [path.join(f.root, 'office'), path.join(f.root, 'scripts'), path.join(f.app, '.git'), path.join(ex, '.claude')]) assert.ok(prof.includes(`${JSON.stringify(d)}="read"`), d);
      if (sessionKey) assert.deepEqual(x.slice(-2), ['th-1', '-']);
    }
    const ro = chatCommand({ engine: 'codex', role: 'taifoon', root: f.root, cwd: f.root });
    assert.equal(ro[ro.indexOf('--sandbox') + 1], 'read-only');
    assert.ok(!ro.some((a) => a.startsWith('permissions.')), 'read-only sandbox: no profile');
    const tmpOff = codexWriteArgs(f.root, f.app, { config: {} });
    assert.ok(tmpOff.includes('sandbox_workspace_write.exclude_slash_tmp=true') && tmpOff.find((a) => a.startsWith('permissions.')).includes('":slash_tmp"="read"'), 'default: /tmp read-only');
    const tmpOn = codexWriteArgs(f.root, f.app, { config: { codexTmpWritable: true } });
    assert.ok(!tmpOn.includes('sandbox_workspace_write.exclude_slash_tmp=true') && tmpOn.find((a) => a.startsWith('permissions.')).includes('":tmpdir"="write"'));
    assert.ok(tmpOff.includes(`sandbox_workspace_write.writable_roots=${JSON.stringify([f.root, ex])}`), 'the cwd itself is never repeated as an extra root');
    const win = codexWriteArgs(f.root, f.root, { config: {}, platform: 'win32' });
    assert.ok(!win.some((a) => a.startsWith('permissions.')), 'Windows: legacy keys only (documented)');
  } finally {
    process.env.HOME = oldHome;
    rm(f.base);
  }
});

test('attachments of any type: Claude reads files by path, Codex gets images via --image and files named in the prompt', () => {
  const img = { file: '/w/.office/uploads/a.png', mime: 'image/png', kind: 'image', bytes: 10 };
  const doc = { file: '/w/.office/uploads/b.pdf', mime: 'application/pdf', kind: 'file', bytes: 10 };
  const s = JSON.parse(claudeStdin('read it', [img, doc], () => Buffer.from('x')));
  assert.equal(s.message.content[1].type, 'image');
  assert.match(s.message.content[0].text, /\[Attached file — open with the Read tool .*b\.pdf\]$/);
  assert.match(codexPrompt('read it', [img, doc]), /read it\n\n\[Attached file \/ ไฟล์ที่แนบ: \/w\/\.office\/uploads\/b\.pdf\]$/);
  assert.equal(codexPrompt('x', [img]), 'x');
  const f = fixture();
  try {
    const argv = chatCommand({ engine: 'codex', role: 'phayu', root: f.root, cwd: f.root, attachments: [img, doc] });
    assert.deepEqual(argv.filter((a, i) => argv[i - 1] === '--image'), [img.file], 'only images go through --image');
  } finally {
    rm(f.base);
  }
});

test('access tracker: Claude refusals → access_request (read / write, current mode, forbidden folders not approvable); files recorded', () => {
  const f = fixture();
  try {
    setFolder(f.root, '~/Downloads', 'read', { home: f.home });
    const roots = accessRoots(f.root, null, { home: f.home });
    const got = [];
    const t = createAccessTracker({ engine: 'claude', cwd: f.root, roots, home: f.home, info: { chatId: 'chat_x', role: 'phayu' }, onRequest: (r) => got.push(r) });
    const use = (id, name, input) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
    const res = (id, isError, text) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: text }] } });
    const DENY = (tool) => `Permission to use ${tool} has been denied because Claude Code is running in don't ask mode.`;
    t.line(use('t1', 'Write', { file_path: path.join(f.home, 'outside', 'new', 'a.txt') }));
    const r1 = t.line(res('t1', true, DENY('Write')));
    assert.equal(r1.length, 1);
    assert.deepEqual([r1[0].op, r1[0].tool, r1[0].folder.display, r1[0].current, r1[0].approvable], ['write', 'Write', '~/outside', null, true], 'missing sub-folder → nearest existing folder');
    assert.match(r1[0].id, /^acc_[a-f0-9]{16}$/);
    t.line(use('t2', 'Write', { file_path: path.join(f.home, 'Downloads', 'b.txt') }));
    assert.deepEqual(t.line(res('t2', true, DENY('Write')))[0].current, 'read', 'read-only folder asking for write');
    t.line(use('t3', 'Grep', { pattern: 'x', path: path.join(f.home, 'outside') }));
    assert.equal(t.line(res('t3', true, DENY('Grep')))[0].op, 'read');
    t.line(use('t4', 'Read', { file_path: path.join(f.home, 'Downloads', 'c.txt') }));
    assert.deepEqual(t.line(res('t4', true, DENY('Read'))), [], 'readable already → refused for another reason, no card');
    t.line(use('t5', 'Write', { file_path: path.join(f.home, 'outside', 'd.txt') }));
    assert.deepEqual(t.line(res('t5', true, DENY('Write'))), [], 'same folder + op asked once per turn');
    t.line(use('t6', 'Read', { file_path: path.join(f.home, '.ssh', 'id_x') }));
    const hidden = t.line(res('t6', true, DENY('Read')))[0];
    assert.deepEqual([hidden.approvable, hidden.reason], [false, 'hidden']);
    // the final result lists the same denials → no duplicates
    assert.deepEqual(t.line(JSON.stringify({ type: 'result', permission_denials: [{ tool_name: 'Write', tool_use_id: 't1', tool_input: { file_path: path.join(f.home, 'outside', 'new', 'a.txt') } }] })), []);
    // successful writes / edits → files (relative paths resolve against the cwd)
    t.line(use('t7', 'Write', { file_path: 'report.md' }));
    t.line(res('t7', false, 'File created'));
    t.line(use('t8', 'Edit', { file_path: path.join(f.app, 'x.ts') }));
    t.line(res('t8', false, 'ok'));
    t.line(use('t9', 'Read', { file_path: path.join(f.app, 'y.ts') }));
    t.line(res('t9', false, 'ok'));
    assert.deepEqual(t.files(), [{ abs: path.join(f.root, 'report.md'), action: 'created' }, { abs: path.join(f.app, 'x.ts'), action: 'edited' }]);
    assert.equal(got.length, 4);
    assert.ok(t.line('not json') && true);
  } finally {
    rm(f.base);
  }
});

test('access tracker: Codex — ACCESS_DENIED marker and "Operation not permitted" output → write requests; file_change → files', () => {
  const f = fixture();
  try {
    const roots = accessRoots(f.root, null, { home: f.home });
    const t = createAccessTracker({ engine: 'codex', cwd: f.root, roots, home: f.home });
    const msg = (text) => JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } });
    const out = t.line(msg(`Step 1 failed.\nACCESS_DENIED: ${path.join(f.home, 'Downloads', 'x.csv')}\nACCESS_DENIED: \`~/exports/y.csv\`.`));
    assert.deepEqual(out.map((r) => [r.op, r.tool, r.folder.display]), [['write', 'shell', '~/Downloads'], ['write', 'shell', '~/exports']]);
    const cmd = t.line(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: `bash -lc 'echo a > ${path.join(f.home, 'outside', 'o.txt')}'`, exit_code: 1, aggregated_output: 'bash: Operation not permitted' } }));
    assert.equal(cmd[0].folder.display, '~/outside');
    assert.deepEqual(t.line(msg('All done, nothing was denied.')), []);
    assert.deepEqual(t.line(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: `cat ${path.join(f.home, 'outside', 'o.txt')}`, exit_code: 1, aggregated_output: 'No such file' } })), [], 'other failures are not refusals');
    t.line(JSON.stringify({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: path.join(f.root, 'a.md'), kind: 'add' }, { path: path.join(f.root, 'b.md'), kind: 'update' }, { path: path.join(f.root, 'c.md'), kind: 'delete' }] } }));
    assert.deepEqual(t.files().map((x) => [path.basename(x.abs), x.action]), [['a.md', 'created'], ['b.md', 'edited']]);
    assert.deepEqual(absPathsIn("cp '/a/b c' ~/d.txt", { home: '/h' }), ['/a/b', '/h/d.txt']);
    assert.match(ACCESS_NOTE, /ACCESS_DENIED: \/absolute\/path/);
    assert.ok(suggestFolder(path.join(f.home, 'outside', 'deep', 'x', 'y.txt'), { home: f.home }).path.endsWith('outside'));
  } finally {
    rm(f.base);
  }
});

test('aw ask confinement (buildPacket): read folders for --source, write folders for --project, TH/EN message with the fix', () => {
  const f = fixture();
  try {
    setFolder(f.root, '~/Downloads', 'read', { home: f.home });
    setFolder(f.root, '~/exports', 'write', { home: f.home });
    fs.writeFileSync(path.join(f.home, 'Downloads', 'brief.md'), 'synthetic');
    fs.writeFileSync(path.join(f.home, 'outside', 'o.md'), 'synthetic');
    const confine = accessRoots(f.root, null, { home: f.home });
    const base = { toRole: 'phayu', task: 'implement x', own: ['x.txt'], confine };
    const p = buildPacket(f.root, { ...base, sources: [path.join(f.home, 'Downloads', 'brief.md')], projectRoot: path.join(f.home, 'exports') });
    assert.deepEqual(p.allowedRoots, { read: confine.read, write: confine.write }, 'the bridge scopes worker reads with these');
    const err = (fn) => {
      try {
        fn();
        return null;
      } catch (e) {
        return e;
      }
    };
    const e1 = err(() => buildPacket(f.root, { ...base, projectRoot: path.join(f.home, 'Downloads') }));
    assert.equal(e1.code, 'outside_roots', 'a read-only folder is not a project root for write work');
    assert.match(e1.message, /aw office --allow ".*Downloads" --write/);
    assert.match(e1.message, /อยู่นอกโฟลเดอร์ที่อนุญาต/);
    const review = buildPacket(f.root, { toRole: 'taifoon', task: 'review', confine, projectRoot: path.join(f.home, 'Downloads') });
    assert.equal(review.accessMode, 'readonly', 'read-only roles may review a read folder');
    const e2 = err(() => buildPacket(f.root, { ...base, sources: [path.join(f.home, 'outside', 'o.md')] }));
    assert.match(e2.message, /--source is outside the allowed folders \(read access needed\)/);
    assert.match(e2.message, new RegExp(`--allow "${path.join(f.home, 'outside').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" --read`), 'suggests the file\'s folder');
    assert.equal(buildPacket(f.root, { toRole: 'phayu', task: 't', projectRoot: path.join(f.home, 'outside') }).allowedRoots, undefined, 'no office session → no confinement');
    assert.match(outsideMessage('project', '/x/y', 'write'), /ต้องมีสิทธิ์เขียน/);
  } finally {
    rm(f.base);
  }
});

test('media helpers: attachment Content-Disposition, copyInto never overwrites, resolveDownload guards', () => {
  assert.equal(attachmentDisposition('รายงาน "q".pdf'), `attachment; filename="______ _q_.pdf"; filename*=UTF-8''${encodeURIComponent('รายงาน _q_.pdf')}`);
  assert.ok(!attachmentDisposition('a\r\nSet-Cookie: x').includes('\n'));
  const f = fixture();
  try {
    const src = path.join(f.root, 'r.csv');
    fs.writeFileSync(src, 'a,b');
    const dst = path.join(f.home, 'exports');
    assert.equal(path.basename(copyInto(src, dst)), 'r.csv');
    assert.equal(path.basename(copyInto(src, dst)), 'r (1).csv');
    assert.equal(fs.readFileSync(path.join(dst, 'r (1).csv'), 'utf8'), 'a,b');
    const roots = [f.root];
    assert.equal(resolveDownload(src, roots).name, 'r.csv');
    fs.symlinkSync(path.join(f.home, 'outside'), path.join(f.root, 'out'));
    fs.writeFileSync(path.join(f.home, 'outside', 's.txt'), 'x');
    assert.throws(() => resolveDownload(path.join(f.root, 'out', 's.txt'), roots), (e) => e.code === 'outside', 'symlink out of the roots');
    assert.throws(() => resolveDownload('r.csv', roots), (e) => e.code === 'bad_path');
    assert.throws(() => resolveDownload(src, roots, { maxBytes: 1 }), (e) => e.status === 413);
    assert.throws(() => resolveDownload(f.root, roots), (e) => e.code === 'not_found', 'folders are not downloads');
  } finally {
    rm(f.base);
  }
});

// ---- HTTP ------------------------------------------------------------------------------------------------
const req = (port, method, p, { headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { host: `127.0.0.1:${port}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let j = null;
        try {
          j = JSON.parse(buf.toString('utf8'));
        } catch {
          /* binary */
        }
        resolve({ status: res.statusCode, body: j, buf, headers: res.headers });
      });
    });
    r.on('error', reject);
    if (body !== undefined) r.write(JSON.stringify(body));
    r.end();
  });

// SSE chat stream → collected { event, data } items
const stream = (port, token, chatId) => {
  const items = [];
  const r = http.request({ host: '127.0.0.1', port, method: 'GET', path: `/api/chat/${chatId}/stream`, headers: { host: `127.0.0.1:${port}`, 'x-office-token': token } }, (res) => {
    let buf = '';
    res.on('data', (c) => {
      buf += c.toString('utf8');
      const parts = buf.split('\n\n');
      buf = parts.pop();
      for (const p of parts) {
        const ev = /^event: (.+)$/m.exec(p);
        const data = /^data: (.+)$/m.exec(p);
        if (ev && data) items.push({ event: ev[1], data: JSON.parse(data[1]) });
      }
    });
  });
  r.on('error', () => {});
  r.end();
  return { items, close: () => r.destroy() };
};

test('server: /api/folders (token, add/remove, codes), access_request → POST /api/access/:id, ⬇ file chips, download, save-to', { skip: POSIX_ONLY }, async () => {
  const f = fixture();
  const outFile = path.join(f.home, 'outside', 'x.txt');
  const made = path.join(f.app, 'made.csv');
  const bin = fakeBin({
    claude: `const fs=require('fs');const sid=process.argv[process.argv.indexOf('--session-id')+1]||'r';
      fs.writeFileSync(${JSON.stringify(made)}, 'a,b\\n1,2\\n');
      const deny='Permission to use Write has been denied because Claude Code is running in don\\'t ask mode.';
      [{type:'system',subtype:'init',session_id:sid},
       {type:'assistant',message:{content:[{type:'tool_use',id:'t1',name:'Write',input:{file_path:${JSON.stringify(outFile)},content:'x'}}]}},
       {type:'user',message:{content:[{type:'tool_result',tool_use_id:'t1',is_error:true,content:deny}]}},
       {type:'assistant',message:{content:[{type:'tool_use',id:'t2',name:'Write',input:{file_path:${JSON.stringify(made)},content:'a'}}]}},
       {type:'user',message:{content:[{type:'tool_result',tool_use_id:'t2',content:'File created'}]}},
       {type:'result',subtype:'success',is_error:false,result:'ok',session_id:sid,permission_denials:[{tool_name:'Write',tool_use_id:'t1',tool_input:{file_path:${JSON.stringify(outFile)}}}]}].forEach(o=>console.log(JSON.stringify(o)));`,
  });
  const restore = withPath(bin);
  const srv = await startServer({ workspace: f.root, port: 0, watchCodex: false, quiet: true, chatOptions: { loginCheck: OK_LOGIN, home: f.home } });
  const T = { 'x-office-token': srv.token };
  try {
    assert.equal((await req(srv.port, 'GET', '/api/folders')).status, 403, 'token required');
    assert.equal((await req(srv.port, 'PATCH', '/api/folders', { body: { path: '~/exports', mode: 'write' } })).status, 403);
    let r = await req(srv.port, 'PATCH', '/api/folders', { headers: T, body: { path: '~/exports', mode: 'write' } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.extra.map((x) => [x.display, x.mode, x.ok]), [['~/exports', 'write', true]]);
    assert.equal(r.body.enforcement.codex.read, false);
    for (const [body, code] of [[{ path: '~/.ssh', mode: 'read' }, 'forbidden_hidden'], [{ path: '/', mode: 'read' }, 'forbidden_root'], [{ path: 'rel/dir', mode: 'read' }, 'bad_path'], [{ path: '~/nope', mode: 'read' }, 'not_found'], [{ path: '~/exports', mode: 'admin' }, 'bad_mode'], [{ mode: 'read' }, 'bad_request']]) {
      const x = await req(srv.port, 'PATCH', '/api/folders', { headers: T, body });
      assert.deepEqual([x.status, x.body.code], [400, code], JSON.stringify(body));
    }
    const st = await req(srv.port, 'GET', '/api/state');
    assert.deepEqual({ extra: st.body.folders.extra, count: st.body.folders.count }, { extra: [{ display: '~/exports', mode: 'write', ok: true }], count: 1 });
    // round 14: + the merged list (display only — no absolute paths beyond what `extra` already showed)
    assert.ok(st.body.folders.list.some((f) => f.builtin && f.access === 'write'));
    assert.ok(st.body.folders.list.some((f) => f.display === '~/exports' && !f.inVSCode && f.access === 'write'));

    // a chat turn: one refused write outside, one file written in the workspace
    const chat = await req(srv.port, 'POST', '/api/chat', { headers: T, body: { role: 'phayu', engine: 'claude', message: 'export it' } });
    assert.equal(chat.status, 200, JSON.stringify(chat.body));
    const s = stream(srv.port, srv.token, chat.body.chatId);
    await waitFor(() => s.items.find((i) => i.event === 'done'));
    const accessReqs = s.items.filter((i) => i.event === 'access_request').map((i) => i.data);
    assert.equal(accessReqs.length, 1, 'tool_result + permission_denials → one card');
    const a = accessReqs[0];
    assert.deepEqual([a.op, a.tool, a.display, a.folder.display, a.approvable, a.current, a.role, a.engine, a.chatId], ['write', 'Write', '~/outside/x.txt', '~/outside', true, null, 'phayu', 'claude', chat.body.chatId]);
    const fileEv = s.items.filter((i) => i.event === 'file').map((i) => i.data);
    assert.deepEqual(fileEv.map((x) => [x.display, x.name, x.action, x.ext]), [['app/made.csv', 'made.csv', 'created', 'csv']]);
    assert.match(fileEv[0].url, /^\/download\/file\?ref=[A-Za-z0-9_-]+&exp=\d+&sig=[A-Za-z0-9_-]+$/);
    assert.equal((await req(srv.port, 'GET', '/api/state')).body.access.pending, 1);

    // download: signed URL works without headers, attachment + octet-stream; tampered → 403
    const dl = await req(srv.port, 'GET', fileEv[0].url);
    assert.deepEqual([dl.status, dl.buf.toString('utf8'), dl.headers['content-type']], [200, 'a,b\n1,2\n', 'application/octet-stream']);
    assert.match(dl.headers['content-disposition'], /^attachment; filename="made\.csv"/);
    assert.equal((await req(srv.port, 'GET', fileEv[0].url.replace(/sig=.{4}/, 'sig=AAAA'))).status, 403);
    const forged = `/download/file?ref=${Buffer.from(outFile).toString('base64url')}`;
    assert.equal((await req(srv.port, 'GET', forged, { headers: T })).status, 404, 'outside the roots → not found, even with the token');
    // fresh URL via /api/media/sign
    const signed = await req(srv.port, 'POST', '/api/media/sign', { headers: T, body: { items: [{ file: made }, { file: outFile }] } });
    assert.ok(signed.body.items[0].url.startsWith('/download/file?ref='));
    assert.equal(signed.body.items[1].error, 'not found');

    // save to a write-mode extra folder; anything else refused
    const saved = await req(srv.port, 'POST', '/api/files/save', { headers: T, body: { path: made, folder: path.join(f.home, 'exports') } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual([saved.status, saved.body.savedTo.display], [200, '~/exports/made.csv']);
    assert.equal(fs.readFileSync(path.join(f.home, 'exports', 'made.csv'), 'utf8'), 'a,b\n1,2\n');
    assert.equal((await req(srv.port, 'POST', '/api/files/save', { headers: T, body: { path: made, folder: path.join(f.home, 'outside') } })).body.code, 'bad_folder');
    assert.equal((await req(srv.port, 'POST', '/api/files/save', { headers: T, body: { path: made, folder: f.app } })).body.code, 'bad_folder', 'workspace folders are not save-to targets');
    assert.equal((await req(srv.port, 'POST', '/api/files/save', { headers: T, body: { path: outFile, folder: path.join(f.home, 'exports') } })).status, 404);

    // approve: write → config + access_resolved on the chat stream; the next turn's argv has the rule
    assert.equal((await req(srv.port, 'POST', `/api/access/${a.id}`, { headers: T, body: { decision: 'sudo' } })).body.code, 'bad_decision');
    const ok = await req(srv.port, 'POST', `/api/access/${a.id}`, { headers: T, body: { decision: 'write' } });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.folders.extra.map((x) => [x.display, x.mode]), [['~/exports', 'write'], ['~/outside', 'write']]);
    await waitFor(() => s.items.find((i) => i.event === 'access_resolved'));
    assert.deepEqual(s.items.find((i) => i.event === 'access_resolved').data.decision, 'write');
    const again = await req(srv.port, 'POST', `/api/access/${a.id}`, { headers: T, body: { decision: 'write' } });
    assert.deepEqual([again.status, again.body.code], [404, 'unknown_request']);
    const cfg = JSON.parse(fs.readFileSync(path.join(f.root, 'office', 'config.json'), 'utf8'));
    assert.deepEqual(cfg.extraFolders.map((x) => x.path), ['~/exports', '~/outside']);
    assert.equal(cfg.lang, 'th', 'config keys kept');
    s.close();
  } finally {
    await srv.close();
    restore();
    rm(f.base);
    rm(bin);
  }
});

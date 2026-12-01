// Round 6: workspace language (ui.lang) + bring-your-own font (validation, /fonts route, ui.font).
// Synthetic fonts generated in memory only (font-fixture.mjs) — no font binaries in the repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { startServer } from '../server.mjs';
import { workspaceLang, LANG_DIRECTIVE } from '../lib/paths.mjs';
import { validateFontFile, installFont, removeFont, readFamilyName, configuredFont, FontError, FONT_MAX_BYTES } from '../lib/fonts.mjs';
import { tmpWorkspace, rm, POSIX_ONLY } from './helpers.mjs';
import { syntheticFont, syntheticWoff2, OTTO } from './font-fixture.mjs';

const get = (port, p, headers = {}) =>
  new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method: 'GET', path: p, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    r.end();
  });

const writeConfig = (root, cfg) => {
  fs.mkdirSync(path.join(root, 'office'), { recursive: true });
  fs.writeFileSync(path.join(root, 'office', 'config.json'), JSON.stringify(cfg));
};
const srcFont = (dir, name, buf) => {
  const f = path.join(dir, name);
  fs.writeFileSync(f, buf);
  return f;
};

test('workspaceLang: config.lang wins; older workspaces fall back to the WORKFLOW.md directive', () => {
  const root = tmpWorkspace();
  try {
    assert.equal(workspaceLang(root), 'en', 'no WORKFLOW.md, no config → en');
    fs.writeFileSync(path.join(root, 'WORKFLOW.md'), '# WORKFLOW\nกติกา\n');
    assert.equal(workspaceLang(root), 'th', 'older Thai workspace: no English directive');
    fs.writeFileSync(path.join(root, 'WORKFLOW.md'), `${LANG_DIRECTIVE} — Always respond in English\n\n# WORKFLOW\n`);
    assert.equal(workspaceLang(root), 'en', 'older English workspace: directive present');
    writeConfig(root, { lang: 'th' });
    assert.equal(workspaceLang(root), 'th', 'config.lang wins over the directive');
    writeConfig(root, { lang: 'xx' });
    assert.equal(workspaceLang(root), 'en', 'invalid config.lang ignored');
  } finally {
    rm(root);
  }
});

test('/api/state ui.lang follows the workspace; ui.font null without a font', async () => {
  const root = tmpWorkspace();
  fs.writeFileSync(path.join(root, 'WORKFLOW.md'), '# WORKFLOW\n');
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
  try {
    const st = JSON.parse((await get(srv.port, '/api/state')).buf.toString('utf8'));
    assert.deepEqual(st.ui, { lang: 'th', font: null });
  } finally {
    await srv.close();
    rm(root);
  }
  const root2 = tmpWorkspace();
  writeConfig(root2, { lang: 'en' });
  const srv2 = await startServer({ workspace: root2, port: 0, watchCodex: false, quiet: true });
  try {
    assert.equal(srv2.buildState().ui.lang, 'en');
  } finally {
    await srv2.close();
    rm(root2);
  }
});

test('validateFontFile: good ttf/otf/woff2 accepted; bad ext, bad magic, oversize, too small, dir, missing rejected', () => {
  const dir = tmpWorkspace();
  try {
    const ttf = validateFontFile(srcFont(dir, 'a.ttf', syntheticFont({ family: 'Synthetic Sans' })));
    assert.equal(ttf.format, 'truetype');
    assert.equal(ttf.family, 'Synthetic Sans');
    assert.equal(validateFontFile(srcFont(dir, 'b.otf', syntheticFont({ magic: OTTO }))).format, 'opentype');
    const w2 = validateFontFile(srcFont(dir, 'c.WOFF2', syntheticWoff2()));
    assert.equal(w2.format, 'woff2');
    assert.equal(w2.family, 'OfficeCustom', 'compressed formats → alias');

    const code = (fn) => {
      try {
        fn();
      } catch (err) {
        assert.ok(err instanceof FontError);
        return err.code;
      }
      return 'accepted';
    };
    assert.equal(code(() => validateFontFile(srcFont(dir, 'x.svg', syntheticFont()))), 'bad_ext');
    assert.equal(code(() => validateFontFile(srcFont(dir, 'noext', syntheticFont()))), 'bad_ext');
    assert.equal(code(() => validateFontFile(srcFont(dir, 'fake.ttf', Buffer.from('<html><script>alert(1)</script></html>')))), 'bad_magic');
    assert.equal(code(() => validateFontFile(srcFont(dir, 'mismatch.woff', syntheticFont()))), 'bad_magic', 'ttf bytes named .woff');
    assert.equal(code(() => validateFontFile(srcFont(dir, 'tiny.ttf', Buffer.from([0, 1, 0, 0])))), 'too_small');
    const big = srcFont(dir, 'big.ttf', syntheticFont());
    fs.truncateSync(big, FONT_MAX_BYTES + 1); // sparse: no real 20 MB written
    assert.equal(code(() => validateFontFile(big)), 'too_big');
    fs.mkdirSync(path.join(dir, 'folder.ttf'));
    assert.equal(code(() => validateFontFile(path.join(dir, 'folder.ttf'))), 'not_file');
    assert.equal(code(() => validateFontFile(path.join(dir, 'nope.ttf'))), 'missing');
  } finally {
    rm(dir);
  }
});

test('readFamilyName: sanitizes and survives truncated / hostile name tables', () => {
  assert.equal(readFamilyName(syntheticFont({ family: 'Sarabun ไทย 2' })), 'Sarabun ไทย 2');
  assert.equal(readFamilyName(syntheticFont({ family: 'x"; } body{background:url(evil)' })), 'x bodybackgroundurlevil');
  const full = syntheticFont({ family: 'Cut' });
  for (let n = 0; n < full.length; n += 3) assert.doesNotThrow(() => readFamilyName(full.subarray(0, n)));
  assert.equal(readFamilyName(Buffer.alloc(64)), null);
});

test('installFont / removeFont: copies to .office/fonts/custom.<ext>, records config (other keys kept), one font at a time', () => {
  const root = tmpWorkspace();
  try {
    writeConfig(root, { port: 4999, lang: 'th' });
    const r = installFont(root, srcFont(root, 'Mine.ttf', syntheticFont({ family: 'Mine' })));
    assert.deepEqual([r.file, r.family], ['custom.ttf', 'Mine']);
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'office', 'config.json'), 'utf8'));
    assert.deepEqual(cfg, { port: 4999, lang: 'th', font: { file: 'custom.ttf', family: 'Mine' } });
    installFont(root, srcFont(root, 'Other.woff2', syntheticWoff2()));
    assert.deepEqual(fs.readdirSync(path.join(root, '.office', 'fonts')), ['custom.woff2'], 'previous font removed');
    assert.equal(removeFont(root), true);
    assert.deepEqual(fs.readdirSync(path.join(root, '.office', 'fonts')), []);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'office', 'config.json'), 'utf8')).font, undefined);
    assert.equal(removeFont(root), false);
  } finally {
    rm(root);
  }
});

test('GET /fonts/custom.<ext>: right Content-Type + cache headers + ETag/304; ui.font set; nothing else under /fonts is served', async () => {
  const root = tmpWorkspace();
  writeConfig(root, { lang: 'en' });
  const bytes = syntheticFont({ family: 'Synthetic Sans' });
  installFont(root, srcFont(root, 'src.ttf', bytes));
  fs.writeFileSync(path.join(root, '.office', 'fonts', 'secret.txt'), 'not for the browser');
  const srv = await startServer({ workspace: root, port: 0, watchCodex: false, quiet: true });
  try {
    const st = JSON.parse((await get(srv.port, '/api/state')).buf.toString('utf8'));
    assert.deepEqual(st.ui, { lang: 'en', font: { family: 'OfficeCustom', name: 'Synthetic Sans', url: '/fonts/custom.ttf', format: 'truetype' } });

    const r = await get(srv.port, '/fonts/custom.ttf');
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'font/ttf');
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.match(r.headers['cache-control'], /no-cache/);
    assert.ok(r.buf.equals(bytes));
    assert.equal((await get(srv.port, '/fonts/custom.ttf', { 'if-none-match': r.headers.etag })).status, 304);

    for (const p of [
      '/fonts',
      '/fonts/',
      '/fonts/custom.otf',
      '/fonts/custom.woff2',
      '/fonts/secret.txt',
      '/fonts/custom.ttf/',
      '/fonts/custom.ttf%00',
      '/fonts/CUSTOM.TTF',
      '/fonts/../office/config.json',
      '/fonts/%2e%2e/office/config.json',
      '/fonts/..%2f..%2foffice%2fconfig.json',
      '/fonts/%2e%2e%2f.office%2fevents.jsonl',
    ]) {
      const res = await get(srv.port, p);
      assert.notEqual(res.status, 200, p);
      assert.ok(!res.buf.toString('utf8').includes('"lang"'), `${p} leaked config`);
    }
    assert.equal((await get(srv.port, '/fonts/custom.ttf', { host: 'evil.example:80' })).status, 403, 'Host guard applies');
  } finally {
    await srv.close();
    rm(root);
  }
});

test('configuredFont: refuses a swapped-in symlink, bad magic or a config pointing elsewhere', { skip: POSIX_ONLY }, () => {
  const root = tmpWorkspace();
  try {
    writeConfig(root, {});
    installFont(root, srcFont(root, 'src.ttf', syntheticFont()));
    const cfg = () => JSON.parse(fs.readFileSync(path.join(root, 'office', 'config.json'), 'utf8'));
    assert.ok(configuredFont(root, cfg()));
    assert.equal(configuredFont(root, { font: { file: '../../office/config.json' } }), null);
    assert.equal(configuredFont(root, { font: { file: 'custom.ttf/../../x' } }), null);
    const f = path.join(root, '.office', 'fonts', 'custom.ttf');
    fs.writeFileSync(f, 'plain text, not a font at all');
    assert.equal(configuredFont(root, cfg()), null, 'bad magic on disk');
    fs.rmSync(f);
    fs.writeFileSync(path.join(root, 'outside.ttf'), syntheticFont());
    fs.symlinkSync(path.join(root, 'outside.ttf'), f);
    assert.equal(configuredFont(root, cfg()), null, 'symlink refused');
  } finally {
    rm(root);
  }
});

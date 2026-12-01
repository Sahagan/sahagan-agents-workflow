// i18n key parity: office/web/i18n.js must define the same keys for th and en, with the same {placeholders}.
// Written by QA (round 6); moved into office/test/ in round 7 so CI catches key drift.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Node 18: no import.meta.dirname
const WEB = process.env.OFFICE_WEB || fileURLToPath(new URL('../web', import.meta.url));
const require = createRequire(import.meta.url);
const { DICT, parity } = require(path.join(WEB, 'i18n.js'));
test('th and en have identical keys', () => {
  const p = parity();
  assert.deepEqual(p, { missingInEn: [], missingInTh: [] });
});
test('placeholders match per key', () => {
  const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  const bad = Object.keys(DICT.th).filter((k) => ph(DICT.th[k]) !== ph(DICT.en[k]));
  assert.deepEqual(bad, []);
});
test('every key used in web/*.js and index.html exists', () => {
  const used = new Set();
  for (const f of fs.readdirSync(WEB).filter((f) => /\.(js|html)$/.test(f) && f !== 'i18n.js')) {
    const src = fs.readFileSync(path.join(WEB, f), 'utf8');
    for (const m of src.matchAll(/O\.t\('([\w.]+)'\s*[,)]/g)) used.add(m[1]);
    for (const m of src.matchAll(/data-i18n="([\w.]+)"/g)) used.add(m[1]);
    for (const m of src.matchAll(/data-i18n-attr="([^"]+)"/g)) for (const pair of m[1].split(';')) used.add(pair.split(':')[1]);
  }
  const missing = [...used].filter((k) => !(k in DICT.th));
  assert.deepEqual(missing, []);
});

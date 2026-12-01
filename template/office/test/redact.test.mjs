import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact, summarize } from '../lib/redact.mjs';

test('masks emails', () => {
  assert.equal(redact('ติดต่อ test.user+x@example.com ด่วน'), 'ติดต่อ [email] ด่วน');
  assert.ok(!redact('a@b.co.th และ someone@example.ac.th').includes('@'));
});

test('masks Thai phone numbers in common formats', () => {
  for (const s of ['0812345678', '081-234-5678', '081 234 5678', '+66812345678', '+66 81 234 5678', '0066812345678', '02-123-4567']) {
    const out = redact(`โทร ${s} นะ`);
    assert.ok(!/\d{3}/.test(out), `${s} → ${out}`);
    assert.match(out, /\[phone\]/, s);
  }
});

test('masks 13-digit national IDs (plain and dashed)', () => {
  assert.equal(redact('id 1234567890123'), 'id [id]');
  assert.equal(redact('id 1-2345-67890-12-3'), 'id [id]');
});

test('masks card-like numbers', () => {
  assert.match(redact('card 4111 1111 1111 1111'), /\[card\]/);
  assert.match(redact('card 4111-1111-1111-1111'), /\[card\]/);
});

test('masks tokens and keys', () => {
  const samples = [
    'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345',
    'sk-proj-abcdefghijklmnopqrstuvwxyz123456',
    'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    'AKIAABCDEFGHIJKLMNOP',
    'Authorization: Bearer abc.def.ghi-123',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    'password=hunter2hunter2',
    'API_KEY: "abc123def456"',
    'deadbeefdeadbeefdeadbeefdeadbeef00',
  ];
  for (const s of samples) {
    const out = redact(s);
    assert.match(out, /\[secret\]/, `${s} → ${out}`);
  }
  assert.ok(!redact('Bearer abc.def.ghi-123').includes('abc.def'));
});

test('keeps file paths, tool names and ordinary text', () => {
  const s = 'Edit src/components/very/long/path/to/some-component-file-name.tsx line 42';
  assert.equal(redact(s), s);
  assert.equal(redact('npm run office:test ผ่าน 12 tests'), 'npm run office:test ผ่าน 12 tests');
});

test('summarize: one line, ≤140 chars, redacted', () => {
  const long = `${'ก'.repeat(200)}\nmail test@example.com`;
  const s = summarize(long);
  assert.ok(s.length <= 140);
  assert.ok(!s.includes('\n'));
  assert.equal(summarize('a\n\n b   c test@example.com'), 'a b c [email]');
  assert.equal(summarize(null), '');
});

test('masks Authorization / Basic credentials and LINE IDs (QA r3)', () => {
  assert.equal(redact('Authorization: Basic dXNlcjpwYXNz'), 'Authorization: [secret]');
  assert.equal(redact('-H "authorization: Token abc123def"'), '-H "authorization: [secret]"');
  assert.equal(redact('Basic dXNlcjpwYXNz'), 'Basic [secret]');
  for (const s of ['LINE id @somchai99', 'LINE ID: somchai99', 'line: @abc_1', 'line@somchai', 'ติดต่อไลน์ @somchai', 'ไอดีไลน์ somchai99']) {
    assert.ok(!/somchai|abc_1/.test(redact(s)), `${s} → ${redact(s)}`);
    assert.match(redact(s), /\[line-id\]/);
  }
  // ordinary text survives
  for (const s of ['Basic information about line 42', 'see line 120 and line breaks', 'online identity check', 'LINE identity']) assert.equal(redact(s), s);
});

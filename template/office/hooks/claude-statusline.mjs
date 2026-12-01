#!/usr/bin/env node
// Claude Code statusLine: prints one short line AND records usage-limit data for the office.
//
// stdin fields used (verified from Claude Code 2.1.333 statusLine docs embedded in the binary):
//   model.display_name, context_window.used_percentage,
//   rate_limits.five_hour.{used_percentage,resets_at}, rate_limits.seven_day.{…}
//   (rate_limits: claude.ai subscribers only, after the first API response)
// Fail-safe: any error → prints a minimal line, exits 0.
const ROLE_LABEL = { angpao: 'อั่งเปา', phayu: 'พายุ', taifoon: 'ใต้ฝุ่น', timsum: 'ติ่มซำ', bonus: 'โบนัส' };

const run = async () => {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  let input = {};
  try {
    input = JSON.parse(raw);
  } catch {
    /* keep {} */
  }

  const parts = [`🐱 ${ROLE_LABEL[process.env.OFFICE_ROLE] || 'อั่งเปา'}`];
  if (input.model?.display_name) parts.push(input.model.display_name);
  const ctx = input.context_window?.used_percentage;
  if (typeof ctx === 'number') parts.push(`ctx ${Math.round(ctx)}%`);
  const rl = input.rate_limits || {};
  const fmt = (w, label) => {
    if (typeof w?.used_percentage !== 'number') return;
    const pct = Math.round(w.used_percentage);
    parts.push(`${pct >= 100 ? '⛔' : pct >= 80 ? '⚠️' : ''}${label} ${pct}%`);
  };
  fmt(rl.five_hour, '5h');
  fmt(rl.seven_day, '7d');

  try {
    const { fromClaudeStatusline, recordLimit } = await import('../lib/limits.mjs');
    const limit = fromClaudeStatusline(input);
    if (limit) {
      recordLimit(limit, { role: process.env.OFFICE_ROLE || 'angpao', agentId: process.env.OFFICE_AGENT_ID || input.session_id, sessionId: input.session_id });
      if (limit.level === 'hit') parts.push('→ aw handoff --to codex');
    }
  } catch {
    /* never break the status line */
  }
  process.stdout.write(parts.join(' · '));
};

const timer = setTimeout(() => {
  process.stdout.write('🐱 office');
  process.exit(0);
}, 900);
timer.unref?.();
run()
  .catch(() => process.stdout.write('🐱 office'))
  .finally(() => process.exit(0));

// Usage-limit detection. Priority (contract): structured data → transcript text → manual.
//
// Verified sources (see office/README.md "Verified facts"):
//  - Claude Code 2.1.333 statusLine stdin: rate_limits.{five_hour,seven_day}.{used_percentage, resets_at(epoch s)}
//    (only for claude.ai subscribers, after the first API response).
//  - Claude Code StopFailure hook: `error` enum includes "rate_limit".
//  - codex-cli 0.172.0 rollout (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl):
//    {type:"event_msg", payload:{type:"token_count", rate_limits:{primary,secondary:{used_percent,
//    window_minutes, resets_at(epoch s)}, rate_limit_reached_type}}}
//  - Claude Code 2.1.333 stream-json (console chat, spawn, bridge): {type:"rate_limit_event", rate_limit_info:{status,
//    resetsAt, rateLimitType, unifiedWindows:{five_hour:{utilization 0..1, resetsAt(epoch s), status}, seven_day:{…}},
//    overageStatus, isUsingOverage}} — sent on every turn, also when the statusline is not installed (final2 ❌2).
// Every source fills `windows: { fiveHour, sevenDay }` ({ usedPercent, resetAt ISO }) when it has them; the newest
// value wins whatever its source, and the last one is persisted in .office/cache/limits.json (survives a restart).
import fs from 'node:fs';
import path from 'node:path';
import { officePaths, readJson, writeJson } from './paths.mjs';
import { appendEvent } from './events.mjs';

export const WARN_AT = 80;

export const levelFor = (pct) => {
  if (typeof pct !== 'number' || Number.isNaN(pct)) return 'ok';
  if (pct >= 100) return 'hit';
  if (pct >= WARN_AT) return 'warn';
  return 'ok';
};

const epochToIso = (s) => (typeof s === 'number' && s > 0 ? new Date(s * 1000).toISOString() : null);

// Pick the fullest window; resetAt is that window's reset.
const fullest = (windows) => {
  let best = null;
  for (const w of windows) {
    if (!w || typeof w.pct !== 'number') continue;
    if (!best || w.pct > best.pct) best = w;
  }
  return best;
};

const windowOf = (pct, reset) => (typeof pct === 'number' && Number.isFinite(pct) ? { usedPercent: Math.round(pct), resetAt: epochToIso(reset) } : null);

// Claude stream-json rate_limit_event → limit. usedPercent/resetAt = the 5-hour window (what the user hits first);
// level: hit when the event's status is not allowed (allowed_warning = warn), else warn when either window is ≥ 80%.
export const fromClaudeRateLimitEvent = (o) => {
  const info = o && o.type === 'rate_limit_event' && o.rate_limit_info;
  if (!info || typeof info !== 'object') return null;
  const uw = info.unifiedWindows && typeof info.unifiedWindows === 'object' ? info.unifiedWindows : {};
  const pct = (w) => (w && typeof w.utilization === 'number' && Number.isFinite(w.utilization) ? w.utilization * 100 : null);
  const fiveHour = windowOf(pct(uw.five_hour), uw.five_hour?.resetsAt);
  const sevenDay = windowOf(pct(uw.seven_day), uw.seven_day?.resetsAt);
  const statuses = [info.status, uw.five_hour?.status, uw.seven_day?.status].filter((x) => typeof x === 'string');
  if (!fiveHour && !sevenDay && !statuses.length) return null;
  const worst = Math.max(fiveHour?.usedPercent ?? -1, sevenDay?.usedPercent ?? -1);
  let level = levelFor(worst < 0 ? null : worst);
  if (statuses.some((x) => x === 'allowed_warning') && level === 'ok') level = 'warn';
  if (statuses.some((x) => x !== 'allowed' && x !== 'allowed_warning')) level = 'hit';
  const head = fiveHour || sevenDay;
  return {
    engine: 'claude',
    level,
    usedPercent: head ? head.usedPercent : null,
    resetAt: head ? head.resetAt : epochToIso(info.resetsAt),
    window: fiveHour ? 'five_hour' : sevenDay ? 'seven_day' : null,
    windows: { fiveHour, sevenDay },
    source: 'stream',
  };
};

export const fromClaudeStatusline = (input) => {
  const rl = input && input.rate_limits;
  if (!rl || typeof rl !== 'object') return null;
  const best = fullest(
    ['five_hour', 'seven_day', 'spend_limit'].map((k) =>
      rl[k] ? { name: k, pct: rl[k].used_percentage, reset: rl[k].resets_at } : null,
    ),
  );
  if (!best) return null;
  return {
    engine: 'claude',
    level: levelFor(best.pct),
    usedPercent: Math.round(best.pct),
    resetAt: epochToIso(best.reset),
    window: best.name,
    windows: {
      fiveHour: rl.five_hour ? windowOf(rl.five_hour.used_percentage, rl.five_hour.resets_at) : null,
      sevenDay: rl.seven_day ? windowOf(rl.seven_day.used_percentage, rl.seven_day.resets_at) : null,
    },
    source: 'statusline',
  };
};

export const fromCodexRateLimits = (rl) => {
  if (!rl || typeof rl !== 'object') return null;
  const best = fullest(
    ['primary', 'secondary'].map((k) =>
      rl[k] ? { name: k, pct: rl[k].used_percent, reset: rl[k].resets_at, minutes: rl[k].window_minutes } : null,
    ),
  );
  if (!best && !rl.rate_limit_reached_type) return null;
  const level = rl.rate_limit_reached_type ? 'hit' : levelFor(best?.pct);
  return {
    engine: 'codex',
    level,
    usedPercent: best ? Math.round(best.pct) : null,
    resetAt: best ? epochToIso(best.reset) : null,
    window: best?.minutes ? `${best.minutes}m` : best?.name || null,
    source: 'transcript',
  };
};

const LIMIT_TEXT = [
  /usage limit (?:reached|exceeded)/i,
  /you(?:'|’)ve hit your (?:usage |session |weekly )?limit/i,
  /rate[ _-]?limit(?:ed| reached| exceeded)/i,
  /\b429\b.*(?:too many requests|rate)/i,
  /too many requests/i,
];

export const textLooksLimited = (text) => LIMIT_TEXT.some((re) => re.test(String(text || '')));

// Only write a limit event when something meaningful changed (statusline fires very often).
// Change = level differs, or usedPercent moved ≥ 5 points, or last write > 30 min ago.
export const recordLimit = (limit, ctx = {}, root) => {
  if (!limit) return null;
  const p = officePaths(root);
  const cacheFile = path.join(p.cache, 'limits.json');
  const cache = readJson(cacheFile, {});
  const prev = cache[limit.engine];
  const now = Date.now();
  const changed =
    !prev ||
    prev.level !== limit.level ||
    (typeof limit.usedPercent === 'number' &&
      typeof prev.usedPercent === 'number' &&
      Math.abs(limit.usedPercent - prev.usedPercent) >= 5) ||
    (prev.usedPercent === null) !== (limit.usedPercent === null) ||
    now - (prev.at || 0) > 30 * 60 * 1000;
  // the last value is always kept (newest wins, any source) — even when no event is written
  cache.last = { ...(cache.last && typeof cache.last === 'object' ? cache.last : {}), [limit.engine]: { level: limit.level, usedPercent: limit.usedPercent ?? null, resetAt: limit.resetAt ?? null, windows: limit.windows ?? null, source: limit.source, updatedAt: new Date(now).toISOString() } };
  if (!changed) {
    try {
      writeJson(cacheFile, cache);
    } catch {
      /* cache is best-effort */
    }
    return null;
  }
  cache[limit.engine] = { level: limit.level, usedPercent: limit.usedPercent ?? null, at: now };
  try {
    writeJson(cacheFile, cache);
  } catch {
    /* cache is best-effort */
  }
  const pct = typeof limit.usedPercent === 'number' ? ` ${limit.usedPercent}%` : '';
  return appendEvent(
    {
      engine: limit.engine,
      role: ctx.role,
      agentId: ctx.agentId || `${limit.engine}-limits`,
      sessionId: ctx.sessionId,
      kind: 'limit',
      summary: `${limit.engine} usage ${limit.level}${pct}${limit.window ? ` (${limit.window})` : ''}`,
      detail: {
        level: limit.level,
        usedPercent: limit.usedPercent ?? null,
        resetAt: limit.resetAt ?? null,
        windows: limit.windows ?? null,
        source: limit.source,
      },
    },
    root,
  );
};

// The persisted last value per engine (.office/cache/limits.json `last`) merged into the reducer's limits: the newer
// one wins (events can be compacted away or arrive deduped). A window whose reset has passed shows as ok again.
export const mergePersistedLimits = (limits, root, now = Date.now()) => {
  const last = readJson(path.join(officePaths(root).cache, 'limits.json'), {})?.last;
  if (!last || typeof last !== 'object') return limits;
  const out = { ...limits };
  for (const engine of ['claude', 'codex']) {
    const l = last[engine];
    if (!l || typeof l !== 'object' || !['ok', 'warn', 'hit'].includes(l.level)) continue;
    const cur = out[engine] || {};
    if (cur.updatedAt && Date.parse(cur.updatedAt) > Date.parse(l.updatedAt || 0)) continue;
    let next = { level: l.level, usedPercent: typeof l.usedPercent === 'number' ? l.usedPercent : null, resetAt: l.resetAt || null, source: l.source || 'unknown', updatedAt: l.updatedAt || null, ...(l.windows ? { windows: l.windows } : {}) };
    if (next.resetAt && Date.parse(next.resetAt) <= now) next = { ...next, level: 'ok', usedPercent: null };
    out[engine] = next;
  }
  return out;
};

// spawn.mjs (a Claude run with --output-format stream-json writing to its log): the LAST rate_limit_event in the log
// tail → limit (null when the run did not stream, e.g. --output-format json).
export const claudeLimitFromLog = (file, bytes = 256 * 1024) => {
  try {
    const fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(bytes, size);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"rate_limit_event"')) continue;
      try {
        const limit = fromClaudeRateLimitEvent(JSON.parse(lines[i]));
        if (limit) return limit;
      } catch {
        /* a cut first line / a non-JSON line */
      }
    }
  } catch {
    /* no log */
  }
  return null;
};

// Convenience for spawn.mjs: scan the tail of a log for limit text.
export const scanLogForLimit = (file, bytes = 4096) => {
  try {
    const fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(bytes, size);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    return textLooksLimited(buf.toString('utf8'));
  } catch {
    return false;
  }
};

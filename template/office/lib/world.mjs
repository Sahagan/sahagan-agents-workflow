// r20 — which office WORLD the UI draws: the engine (classic r19 map | v2 S/M/L worlds) and, for v2, the size.
// The size is chosen here (server side, once for every viewer) from the demand — visible orchestrator sessions, visible
// cats, working cats — with hysteresis (web/worldkit.js chooseSize) and persisted in .office/cache/world.json, so a
// reload or a restart never flaps. office/config.json:
//   "world": { "engine": "v2" | "classic", "size": "auto" | "s" | "m" | "l", "shrinkAfterMinutes": 10, "shrinkMargin": 2,
//              "bedAfterMinutes": 3, "dozeAfterSeconds": 15, "capacity": { "s": { "bosses": 2, "cats": 7, "working": 6 }, … } }
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { officePaths } from './paths.mjs';
import { assignSeats } from './seats.mjs';

const require = createRequire(import.meta.url);
const WEB = fileURLToPath(new URL('../web', import.meta.url));
export const Kit = require(path.join(WEB, 'worldkit.js'));
export const LAYOUTS = Object.freeze(Object.fromEntries(Kit.SIZES.map((s) => [s, require(path.join(WEB, 'layouts', `${s}.js`))])));
// v1.9.0: highrise world (mezzanine office building). Engine='highrise', sizes s/m/l by cat count.
export const HIGHRISE_LAYOUTS = Object.freeze(Object.fromEntries(Kit.SIZES.map((s) => [s, require(path.join(WEB, 'layouts', `highrise-${s}.js`))])));
// Cat-count thresholds for highrise size selection (S fits ≤20, M ≤33, L unlimited).
const HIGHRISE_THRESHOLDS = { s: 20, m: 33, l: Infinity };
const highriseSizeFor = (catCount) => Kit.SIZES.find((s) => catCount <= HIGHRISE_THRESHOLDS[s]) || 'l';
// The highrise layout names its rooms office/hotdesk/qa/art/library; assignSeats (and WorldKit) speak head/dev/qa/
// design/research. Map the station capacities across (lounge/atrium hold overflow + rest, so they stay out of CAP).
const highriseSeatCaps = (L) => ({ head: L.caps.office, dev: L.caps.hotdesk, qa: L.caps.qa, design: L.caps.art, research: L.caps.library });
// The engine the UI uses when config.json says nothing: the v1.9.0 highrise world (mezzanine office building, baked
// art, S/M/L by cat count). config.json files kept by `aw upgrade` follow it unless they set world.engine
// ('v2' = the v1.8.0 flat-colour world · 'classic' = the r19 map).
export const DEFAULT_ENGINE = 'highrise';

export const worldFile = (root) => path.join(officePaths(root).cache, 'world.json');
export const engineOf = (config) => {
  const e = config && config.world && config.world.engine;
  return e === 'v2' || e === 'classic' || e === 'highrise' ? e : DEFAULT_ENGINE;
};
const readSaved = (root) => {
  try {
    const j = JSON.parse(fs.readFileSync(worldFile(root), 'utf8'));
    return j && Kit.SIZES.includes(j.size) ? { size: j.size, lowSince: Number.isFinite(j.lowSince) ? j.lowSince : null } : null;
  } catch {
    return null;
  }
};
const save = (root, st) => {
  try {
    const f = worldFile(root);
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ size: st.size, lowSince: st.lowSince, updatedAt: new Date().toISOString() }), { mode: 0o600 });
    fs.renameSync(tmp, f);
  } catch {
    /* read-only workspace: the in-memory state still holds */
  }
};

/**
 * A world selector for one server: seats(args) → { seats, layout } like assignSeats, plus layout.world.
 *   v2: the demand is measured on the L world (nothing overflows there), the size is chosen, and the seats are assigned
 *   with that size's capacities. classic: assignSeats as in r19 (bossSeats).
 */
export const createWorld = (root, config = {}, { clock = () => Date.now() } = {}) => {
  let state = readSaved(root);
  const engine = engineOf(config);
  const cfg = Kit.worldConfig(config.world);
  return {
    engine,
    config: cfg,
    current: () => (state ? state.size : null),
    seats(args) {
      if (engine === 'highrise') {
        // size by cat count using highrise slot capacity
        const probe = assignSeats({ ...args, caps: highriseSeatCaps(HIGHRISE_LAYOUTS.l) });
        const catCount = (probe.seats || []).filter(s => s && !s.welcome).length;
        const size = (cfg.size && cfg.size !== 'auto') ? cfg.size : highriseSizeFor(catCount);
        const L = HIGHRISE_LAYOUTS[size] || HIGHRISE_LAYOUTS.l;
        const r = assignSeats({ ...args, caps: highriseSeatCaps(L) });
        return {
          ...r,
          layout: { ...r.layout, world: { engine: 'highrise', size, catCount, layout: L } },
        };
      }
      if (engine !== 'v2') {
        const r = assignSeats(args);
        return { ...r, layout: { ...r.layout, world: { engine: 'classic' } } };
      }
      const probe = assignSeats({ ...args, caps: Kit.seatCaps(LAYOUTS.l) });
      const demand = Kit.demandOf(probe.seats);
      const next = Kit.chooseSize(state, demand, Number.isFinite(args.now) ? args.now : clock(), cfg);
      if (!state || next.size !== state.size || next.lowSince !== state.lowSince) {
        const persist = !state || next.size !== state.size || (next.lowSince === null) !== (state.lowSince === null);
        state = { size: next.size, lowSince: next.lowSince };
        if (persist) save(root, state);
      }
      const L = LAYOUTS[state.size];
      const r = state.size === 'l' ? probe : assignSeats({ ...args, caps: Kit.seatCaps(L) });
      return {
        ...r,
        layout: {
          ...r.layout,
          world: {
            engine: 'v2', size: state.size, reason: next.reason, demand,
            shrinkAt: state.lowSince !== null ? new Date(state.lowSince + cfg.shrinkAfterMinutes * 60000).toISOString() : null,
            bedAfterMinutes: cfg.bedAfterMinutes, dozeAfterSeconds: cfg.dozeAfterSeconds,
          },
        },
      };
    },
  };
};

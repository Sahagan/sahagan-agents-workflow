/* r20 — the office world ENGINE (pure; no DOM). Browser: window.Office.WorldKit · Node: require('web/worldkit.js')
 * (the server picks the world size with it; tests drive all of it).
 *
 *   grid      buildGrid(L)            walkable tiles of a layout (web/layouts/{s,m,l}.js): walls block except doors,
 *                                     furniture footprints block, everything else (floors, the courtyard, the garden) walks
 *   paths     findPath(L, from, to)   A* over the 4-connected grid, then string-pulled to straight segments (no corner
 *                                     cutting through a blocked tile); cached per layout (LRU)
 *   check     validateLayout(L)       every seat / rest / deliver approach reachable from the front door, no overlapping
 *                                     footprints, no furniture in a wall, every door open
 *   size      chooseSize(...)         S / M / L from the demand, grow at once, shrink only after a quiet spell (hysteresis)
 *   behave    planCat(...)            agent state → { place, activity } (the interaction state machine)
 *             wakeAnim(prev, next)    a sleeping cat that gets up stretches first
 *   slots     SlotBook                reserve / release furniture slots (never two cats on one bed), stable picks
 *   deliver   deliverTarget(...)      a finished teammate hands its report to ITS OWN orchestrator's desk
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    const O = (root.Office = root.Office || {});
    O.WorldKit = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  /* ---------------- grid ---------------- */
  const inRect = (r, x, y) => x >= r[0] && x < r[0] + r[2] && y >= r[1] && y < r[1] + r[3];
  const gridCache = typeof WeakMap === 'function' ? new WeakMap() : null;

  function buildGrid(L) {
    if (gridCache && gridCache.has(L)) return gridCache.get(L);
    const cols = L.cols;
    const rows = L.rows;
    const walk = new Uint8Array(cols * rows).fill(1);
    const wallAt = new Uint8Array(cols * rows);
    const fill = (r, v, arr) => {
      for (let y = Math.max(0, r[1]); y < Math.min(rows, r[1] + r[3]); y++) for (let x = Math.max(0, r[0]); x < Math.min(cols, r[0] + r[2]); x++) arr[y * cols + x] = v;
    };
    for (const w of L.walls) {
      fill(w.rect, 0, walk);
      fill(w.rect, 1, wallAt);
    }
    for (const d of L.doors) fill(d.rect, 1, walk);
    for (const f of L.furniture) for (const b of f.block || []) fill(b, 0, walk);
    const g = { cols, rows, walk, wallAt, tile: L.tile, paths: new Map() };
    if (gridCache) gridCache.set(L, g);
    return g;
  }
  const walkable = (g, x, y) => x >= 0 && y >= 0 && x < g.cols && y < g.rows && g.walk[y * g.cols + x] === 1;
  const tileOf = (L, p) => [Math.floor(p.x / L.tile), Math.floor(p.y / L.tile)];
  const center = (L, t) => ({ x: t[0] * L.tile + L.tile / 2, y: t[1] * L.tile + L.tile / 2 });

  /** nearest walkable tile (BFS) — a cat sitting on a bed / behind a desk starts its walk from there */
  function nearestWalkable(g, t) {
    if (walkable(g, t[0], t[1])) return t;
    const seen = new Set([t[1] * g.cols + t[0]]);
    const q = [t];
    while (q.length) {
      const [x, y] = q.shift();
      for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= g.cols || ny >= g.rows) continue;
        const k = ny * g.cols + nx;
        if (seen.has(k)) continue;
        seen.add(k);
        if (walkable(g, nx, ny)) return [nx, ny];
        q.push([nx, ny]);
      }
    }
    return null;
  }

  /** A* (4-neighbour, Manhattan) → tile list from a to b inclusive, or null */
  function astar(g, a, b) {
    if (!walkable(g, a[0], a[1]) || !walkable(g, b[0], b[1])) return null;
    const N = g.cols * g.rows;
    const start = a[1] * g.cols + a[0];
    const goal = b[1] * g.cols + b[0];
    if (start === goal) return [a];
    const gs = new Float64Array(N).fill(Infinity);
    const from = new Int32Array(N).fill(-1);
    const closed = new Uint8Array(N);
    const h = (k) => Math.abs((k % g.cols) - b[0]) + Math.abs(Math.floor(k / g.cols) - b[1]);
    // binary heap of [f, k]
    const heap = [];
    const push = (f, k) => {
      heap.push([f, k]);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p][0] <= heap[i][0]) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1;
          const r = l + 1;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top;
    };
    gs[start] = 0;
    push(h(start), start);
    while (heap.length) {
      const [, k] = pop();
      if (closed[k]) continue;
      if (k === goal) break;
      closed[k] = 1;
      const x = k % g.cols;
      const y = (k - x) / g.cols;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (!walkable(g, nx, ny)) continue;
        const n = ny * g.cols + nx;
        if (closed[n]) continue;
        const cost = gs[k] + 1;
        if (cost < gs[n]) {
          gs[n] = cost;
          from[n] = k;
          push(cost + h(n), n);
        }
      }
    }
    if (from[goal] < 0) return null;
    const out = [];
    for (let k = goal; k !== -1; k = from[k]) out.push([k % g.cols, Math.floor(k / g.cols)]);
    return out.reverse();
  }

  /** every tile the segment a→b (tile centres) touches is walkable (supercover walk) */
  function clearLine(g, a, b) {
    let x = a[0];
    let y = a[1];
    const dx = Math.abs(b[0] - x);
    const dy = Math.abs(b[1] - y);
    const sx = b[0] > x ? 1 : -1;
    const sy = b[1] > y ? 1 : -1;
    let n = dx + dy;
    let err = dx - dy;
    while (n-- > 0) {
      const e2 = 2 * err;
      if (e2 > -dy && e2 < dx) {
        // passing exactly through a corner: both side tiles must be free (never squeeze diagonally between blocks)
        if (!walkable(g, x + sx, y) || !walkable(g, x, y + sy)) return false;
      }
      if (e2 > -dy) {
        err -= dy;
        x += sx;
      } else {
        err += dx;
        y += sy;
      }
      if (!walkable(g, x, y)) return false;
    }
    return true;
  }
  /** string pulling: drop the waypoints a straight walk can skip */
  function smooth(g, tiles) {
    if (tiles.length <= 2) return tiles.slice();
    const out = [tiles[0]];
    let i = 0;
    while (i < tiles.length - 1) {
      let j = tiles.length - 1;
      while (j > i + 1 && !clearLine(g, tiles[i], tiles[j])) j--;
      out.push(tiles[j]);
      i = j;
    }
    return out;
  }

  /** v1.8.1 — a point exactly on a tile corner touches all 4 tiles around it (floor() alone sees only one: a walk from
   *  the hall to an office door grazed the wall tile beside it) */
  function cornerClear(L, g, x, y) {
    const T = L.tile;
    const cx = Math.round(x / T);
    const cy = Math.round(y / T);
    if (Math.abs(x - cx * T) > 1e-6 || Math.abs(y - cy * T) > 1e-6) return true;
    return walkable(g, cx - 1, cy - 1) && walkable(g, cx, cy - 1) && walkable(g, cx - 1, cy) && walkable(g, cx, cy);
  }
  /** r20b — the REAL segment p→q (world points, not tile centres) only touches walkable tiles: sampled every ¼ unit,
   *  and a diagonal step between two samples (an exact corner) needs both side tiles free (no squeezing past a block);
   *  v1.8.1: a sample exactly on a tile corner needs all 4 tiles free */
  function segClear(L, g, p, q) {
    const n = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) * 4));
    let prev = tileOf(L, p);
    if (!walkable(g, prev[0], prev[1]) || !cornerClear(L, g, p.x, p.y)) return false;
    for (let i = 1; i <= n; i++) {
      const x = p.x + ((q.x - p.x) * i) / n;
      const y = p.y + ((q.y - p.y) * i) / n;
      if (!cornerClear(L, g, x, y)) return false;
      const t = tileOf(L, { x, y });
      if (t[0] === prev[0] && t[1] === prev[1]) continue;
      if (!walkable(g, t[0], t[1])) return false;
      if (t[0] !== prev[0] && t[1] !== prev[1] && (!walkable(g, t[0], prev[1]) || !walkable(g, prev[0], t[1]))) return false;
      prev = t;
    }
    return true;
  }
  const tileOk = (g, t) => !!t && walkable(g, t[0], t[1]);

  const PATH_CACHE_MAX = 600;
  /** world points from `from` to `to` (both {x, y}), ending exactly at `to` (a cat steps the last few units into its
   *  bed / behind its desk). `toApproach` = the tile to walk to last before the seat; `fromApproach` (r20b) = the
   *  tile a seated cat steps out to first (a boss leaves BEHIND his desk, the way he came — never through it).
   *  The first leg runs from the cat's REAL position: a waypoint is skipped only when that straight line is clear. */
  function findPath(L, from, to, toApproach, fromApproach) {
    const g = buildGrid(L);
    const a = tileOk(g, fromApproach) ? fromApproach : nearestWalkable(g, tileOf(L, from));
    const b = tileOk(g, toApproach) ? toApproach : nearestWalkable(g, tileOf(L, to));
    if (!a || !b) return [{ x: to.x, y: to.y }];
    const key = `${a[0]},${a[1]}>${b[0]},${b[1]}`;
    let tiles = g.paths.get(key);
    if (tiles === undefined) {
      const raw = astar(g, a, b);
      tiles = raw ? smooth(g, raw) : null;
      if (g.paths.size >= PATH_CACHE_MAX) g.paths.delete(g.paths.keys().next().value);
      g.paths.set(key, tiles);
    } else {
      g.paths.delete(key); // LRU: refresh
      g.paths.set(key, tiles);
    }
    if (!tiles) return [{ x: to.x, y: to.y }]; // unreachable (validateLayout prevents it): no walking through walls — snap
    let pts = tiles.map((t) => center(L, t));
    // the start: a cat standing on a free tile (the door, the hall) walks straight to the FARTHEST waypoint its real
    // position can see — never past a wall or a desk. A seated cat (on its own furniture) steps out to pts[0] first.
    if (!tileOk(g, fromApproach) && walkable(g, ...tileOf(L, from))) {
      let j = 0;
      for (let i = pts.length - 1; i > 0; i--) {
        if (segClear(L, g, from, pts[i])) {
          j = i;
          break;
        }
      }
      if (j > 0 || segClear(L, g, from, pts[0])) pts = pts.slice(j);
    }
    // the end, symmetric: a free target with no approach tile skips the last tile centre only when the line is clear
    if (!tileOk(g, toApproach) && pts.length > 1 && walkable(g, ...tileOf(L, to)) && segClear(L, g, pts[pts.length - 2], to)) pts.pop();
    const last = pts[pts.length - 1];
    if (!last || Math.abs(last.x - to.x) > 0.01 || Math.abs(last.y - to.y) > 0.01) pts.push({ x: to.x, y: to.y });
    if (pts.length > 1 && Math.abs(pts[0].x - from.x) < 0.01 && Math.abs(pts[0].y - from.y) < 0.01) pts.shift(); // no zero-length leg
    return pts;
  }
  /** tile-exact reachability (validation, tests) */
  function reachable(L, a, b) {
    return !!astar(buildGrid(L), a, b);
  }

  /* ---------------- validation ---------------- */
  function validateLayout(L) {
    const problems = [];
    const g = buildGrid(L);
    const doorTile = nearestWalkable(g, tileOf(L, L.door));
    if (!doorTile) problems.push('no walkable tile at the front door spot');
    const slotById = new Map(L.slots.map((s) => [s.id, s]));
    const furnById = new Map(L.furniture.map((f) => [f.id, f]));
    // footprints: inside the map, not on a wall, not on another footprint
    const owner = new Map();
    for (const f of L.furniture) {
      for (const b of f.block || []) {
        for (let y = b[1]; y < b[1] + b[3]; y++) {
          for (let x = b[0]; x < b[0] + b[2]; x++) {
            if (x < 0 || y < 0 || x >= L.cols || y >= L.rows) problems.push(`${f.id}: footprint outside the map`);
            else if (g.wallAt[y * L.cols + x]) problems.push(`${f.id}: footprint on a wall at ${x},${y}`);
            const k = `${x},${y}`;
            if (owner.has(k)) problems.push(`${f.id} overlaps ${owner.get(k)} at ${k}`);
            else owner.set(k, f.id);
          }
        }
      }
      if (f.x < 0 || f.y < 0 || f.x > L.W || f.y > L.H) problems.push(`${f.id}: anchor outside the world`);
    }
    // doors open a wall and connect two walkable sides
    for (const d of L.doors) {
      let onWall = false;
      for (let y = d.rect[1]; y < d.rect[1] + d.rect[3]; y++) for (let x = d.rect[0]; x < d.rect[0] + d.rect[2]; x++) if (g.wallAt[y * L.cols + x]) onWall = true;
      if (!onWall) problems.push(`door ${d.between.join('/')} is not in a wall`);
      if (doorTile && !reachable(L, doorTile, [d.rect[0], d.rect[1]])) problems.push(`door ${d.between.join('/')} unreachable`);
    }
    // slots: furniture exists, approach walkable + reachable from the front door, the cat is drawn inside the world
    const check = (id, what) => {
      const s = slotById.get(id);
      if (!s) return problems.push(`${what}: unknown slot ${id}`);
      if (!furnById.has(s.furniture)) problems.push(`${id}: unknown furniture ${s.furniture}`);
      if (!s.approach || !walkable(g, s.approach[0], s.approach[1])) problems.push(`${id}: approach tile ${s.approach} is blocked`);
      else if (doorTile && !reachable(L, doorTile, s.approach)) problems.push(`${id}: unreachable from the door`);
      if (s.x < 16 || s.y < 32 || s.x > L.W - 16 || s.y > L.H) problems.push(`${id}: cat drawn outside the world`);
      // the last step (approach → seat) stays short: no sliding through a wall
      if (s.approach && !s.climb) {
        const c = center(L, s.approach);
        if (Math.hypot(c.x - s.x, c.y - s.y) > L.tile * 1.6) problems.push(`${id}: seat ${Math.round(Math.hypot(c.x - s.x, c.y - s.y))} units from its approach tile`);
      }
    };
    L.seats.head.forEach((h, i) => {
      check(h.desk, `head${i}.desk`);
      check(h.bed, `head${i}.bed`);
      check(h.deliver, `head${i}.deliver`);
    });
    for (const room of ['dev', 'qa', 'design', 'research']) for (const id of L.seats[room]) check(id, room);
    for (const id of L.rest) check(id, 'rest');
    // two slots never share a cat position
    const pos = new Map();
    for (const s of L.slots) {
      const k = `${Math.round(s.x)},${Math.round(s.y)}`;
      if (pos.has(k)) problems.push(`${s.id} and ${pos.get(k)} share a position`);
      pos.set(k, s.id);
    }
    // every room has a walkable tile reachable from the door
    for (const r of Object.values(L.rooms)) {
      let ok = false;
      for (let y = r.rect[1]; y < r.rect[1] + r.rect[3] && !ok; y++) for (let x = r.rect[0]; x < r.rect[0] + r.rect[2] && !ok; x++) if (walkable(g, x, y) && doorTile && reachable(L, doorTile, [x, y])) ok = true;
      if (!ok) problems.push(`room ${r.id} unreachable`);
    }
    return problems;
  }

  /** the room a world point is in (most specific: an office before the boss suite); 'garden' outside */
  function roomAt(L, x, y) {
    const t = [Math.floor(x / L.tile), Math.floor(y / L.tile)];
    let best = null;
    for (const r of Object.values(L.rooms)) {
      if (r.kind === 'exterior' || !inRect(r.rect, t[0], t[1])) continue;
      if (!best || r.rect[2] * r.rect[3] < best.rect[2] * best.rect[3]) best = r;
    }
    return best ? best.id : 'garden';
  }
  /** S → M → L: the same room, the same relative spot (snapped to a free tile) — cats keep walking, no teleport */
  function mapPoint(Lfrom, Lto, p) {
    const rid = roomAt(Lfrom, p.x, p.y);
    const a = Lfrom.rooms[rid];
    const b = Lto.rooms[rid] || (/^office/.test(rid) ? Lto.rooms.hall : null) || (rid === 'library' ? Lto.rooms.qa : null);
    let q;
    if (a && b) {
      const fx = (p.x / Lfrom.tile - a.rect[0]) / a.rect[2];
      const fy = (p.y / Lfrom.tile - a.rect[1]) / a.rect[3];
      q = { x: (b.rect[0] + fx * b.rect[2]) * Lto.tile, y: (b.rect[1] + fy * b.rect[3]) * Lto.tile };
    } else q = { x: Lto.door.x, y: Lto.door.y }; // the garden / unknown: around the front door
    const t = nearestWalkable(buildGrid(Lto), tileOf(Lto, q));
    return t ? center(Lto, t) : { x: Lto.door.x, y: Lto.door.y };
  }

  /* ---------------- size: S / M / L with hysteresis ---------------- */
  const SIZES = ['s', 'm', 'l'];
  // what a size holds before the office grows: visible bosses (orchestrator sessions), visible cats, working cats.
  // Defaults follow the rooms (S 2 offices · M 4 · L 6); office/config.json world.capacity overrides.
  const DEFAULT_CAPACITY = {
    s: { bosses: 2, cats: 7, working: 6 },
    m: { bosses: 4, cats: 14, working: 12 },
    l: { bosses: 6, cats: Infinity, working: Infinity },
  };
  const DEFAULT_WORLD = { size: 'auto', shrinkAfterMinutes: 10, shrinkMargin: 2, bedAfterMinutes: 3, dozeAfterSeconds: 15 };
  const rank = (s) => SIZES.indexOf(s);
  const capOf = (cfg, s) => Object.assign({}, DEFAULT_CAPACITY[s], cfg && cfg.capacity && cfg.capacity[s]);
  const fits = (cap, d, margin) =>
    d.bosses <= cap.bosses && d.cats <= cap.cats - (margin || 0) && d.working <= cap.working - (margin || 0);
  /** world config (office/config.json "world") with defaults; bad values fall back */
  function worldConfig(raw) {
    const c = Object.assign({}, DEFAULT_WORLD, raw && typeof raw === 'object' ? raw : {});
    if (!['auto', 's', 'm', 'l'].includes(c.size)) c.size = 'auto';
    for (const k of ['shrinkAfterMinutes', 'shrinkMargin', 'bedAfterMinutes', 'dozeAfterSeconds']) {
      const n = Number(c[k]);
      c[k] = Number.isFinite(n) && n >= 0 ? n : DEFAULT_WORLD[k];
    }
    return c;
  }
  /** demand: { bosses, cats, working } from the server's seats (one per visible cat) */
  function demandOf(seats) {
    const d = { bosses: 0, cats: 0, working: 0 };
    for (const s of seats || []) {
      if (!s || s.welcome) continue;
      d.cats += 1;
      if (s.role === 'angpao' && String(s.key || '').startsWith('session:')) d.bosses += 1;
      else if (s.pose === 'work' || s.pose === 'laptop') d.working += 1;
    }
    return d;
  }
  /**
   * prev = { size, lowSince } (persisted, so a reload never flaps) · demand · now (ms) · cfg = worldConfig(...)
   * → { size, lowSince, changed, reason }
   *   override: cfg.size s|m|l wins.
   *   grow:     the smallest size that fits the demand is bigger → switch NOW.
   *   shrink:   a smaller size fits WITH the margin (shrinkMargin cats/workers to spare) continuously for
   *             shrinkAfterMinutes → step down to the largest such size; any spike in between resets the timer.
   */
  function chooseSize(prev, demand, now, cfg) {
    const c = cfg || worldConfig();
    const cur = prev && SIZES.includes(prev.size) ? prev.size : null;
    if (c.size !== 'auto') return { size: c.size, lowSince: null, changed: cur !== c.size, reason: 'config' };
    const need = SIZES.find((s) => fits(capOf(c, s), demand, 0)) || 'l';
    if (!cur) return { size: need, lowSince: null, changed: true, reason: 'initial' };
    if (rank(need) > rank(cur)) return { size: need, lowSince: null, changed: true, reason: 'grow' };
    // largest smaller size that fits with the margin
    let lower = null;
    for (let i = rank(cur) - 1; i >= 0 && !lower; i--) if (fits(capOf(c, SIZES[i]), demand, c.shrinkMargin)) lower = SIZES[i];
    if (!lower) return { size: cur, lowSince: null, changed: false, reason: 'hold' };
    const since = prev.lowSince != null && Number.isFinite(Number(prev.lowSince)) ? Number(prev.lowSince) : now;
    if (now - since >= c.shrinkAfterMinutes * 60000) return { size: lower, lowSince: null, changed: true, reason: 'shrink' };
    return { size: cur, lowSince: since, changed: false, reason: 'shrink-pending' };
  }
  /** a layout's room capacities for lib/seats.mjs (caps from the layout data) */
  const seatCaps = (L) => ({ head: L.caps.head, dev: L.caps.dev, qa: L.caps.qa, design: L.caps.design, research: L.caps.research });

  /* ---------------- interaction state machine ---------------- */
  const WORK_ACTIVITY = { dev: 'type', design: 'paint', research: 'read', library: 'read', qa: 'lab' };
  const SLEEPY = new Set(['sleep_bed', 'doze_desk', 'perch', 'sleep']);
  const RUNNING = new Set(['working', 'thinking', 'waiting']);
  /**
   * One cat → where it should be and what it does there.
   *   a = { role, status, pose, room (server seat room), boss (orchestrator?), idleMs (since it stopped), working kind }
   *   cfg = worldConfig(...)
   * → { place: 'desk' | 'bed' | 'station' | 'rest', activity }
   *   orchestrator: working → desk 'type' · thinking 'think' · idle → desk 'idle' → after dozeAfterSeconds 'doze_desk'
   *                 → after bedAfterMinutes its OWN office bed 'sleep_bed'; a paused session dozes at once
   *   teammate working: its station; the activity follows the room's furniture (dev type · design paint · research
   *                 read · qa lab); overflow (living room) → a rest spot with a laptop ('type')
   *   teammate idle / off duty / napping: a rest slot (bed, cat tree, bench, cooler, sofa) — slot.activity
   */
  function planCat(a, cfg) {
    const c = cfg || worldConfig();
    const idle = Math.max(0, Number(a.idleMs) || 0);
    if (a.boss) {
      if (RUNNING.has(a.status) && a.pose !== 'sleep-desk') return { place: 'desk', activity: a.status === 'working' ? 'type' : a.status === 'thinking' ? 'think' : 'idle' };
      if (idle >= c.bedAfterMinutes * 60000) return { place: 'bed', activity: 'sleep_bed' };
      if (a.pose === 'sleep-desk' || idle >= c.dozeAfterSeconds * 1000) return { place: 'desk', activity: 'doze_desk' };
      return { place: 'desk', activity: 'idle' };
    }
    const working = a.pose === 'work' || a.pose === 'laptop' || RUNNING.has(a.status);
    if (working && a.room && a.room !== 'living') return { place: 'station', activity: WORK_ACTIVITY[a.room] || 'type' };
    if (working) return { place: 'rest', activity: 'type' };
    return { place: 'rest', activity: null }; // the slot decides (sleep_bed / perch / bench_sit / drink / sit_sofa)
  }
  /** the one-shot to play when an activity changes: getting up from a sleep → 'stretch' */
  const wakeAnim = (prev, next) => (prev && SLEEPY.has(prev) && !SLEEPY.has(next) ? 'stretch' : null);

  /* ---------------- slot reservation ---------------- */
  // FNV-1a — stable across reloads and browsers
  const hash = (s) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  };
  class SlotBook {
    constructor() {
      this.bySlot = new Map(); // slot id → cat id
      this.byCat = new Map(); // cat id → slot id
    }
    ownerOf(slotId) {
      return this.bySlot.get(slotId) || null;
    }
    slotOf(catId) {
      return this.byCat.get(catId) || null;
    }
    /** true when the cat now holds the slot (it releases its previous one); false when another cat has it */
    reserve(catId, slotId) {
      const o = this.bySlot.get(slotId);
      if (o && o !== catId) return false;
      this.release(catId);
      this.bySlot.set(slotId, catId);
      this.byCat.set(catId, slotId);
      return true;
    }
    release(catId) {
      const s = this.byCat.get(catId);
      if (s !== undefined) {
        this.byCat.delete(catId);
        if (this.bySlot.get(s) === catId) this.bySlot.delete(s);
      }
    }
    /** forget cats that are gone */
    retain(catIds) {
      const keep = new Set(catIds);
      for (const id of [...this.byCat.keys()]) if (!keep.has(id)) this.release(id);
    }
    clear() {
      this.bySlot.clear();
      this.byCat.clear();
    }
    /** keep the cat's slot if it is still a candidate; else the free candidate ranked first for this cat
     *  (rendezvous hashing: random-looking, the same every time, spreads cats) — `prefer` ranks groups first */
    pick(catId, candidates, prefer) {
      const mine = this.byCat.get(catId);
      if (mine && candidates.includes(mine)) return mine;
      const order = candidates
        .map((id, i) => ({ id, w: prefer ? prefer(id) : 0, h: hash(`${catId}|${id}`), i }))
        .sort((a, b) => a.w - b.w || a.h - b.h || a.i - b.i);
      for (const o of order) if (this.reserve(catId, o.id)) return o.id;
      return null;
    }
  }

  /* ---------------- tags (v1.8.1) ---------------- */
  const rectsOverlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  /** QA r20b: engine tags collided while cats walked — over a boss desk nameplate, two subagents entering together.
   *  items: [{ id, rect: {x, y, w, h}, walking }] in draw order. Nameplates and the tags of cats standing still are
   *  fixed; a WALKING cat's head tag steps up (≤ 2 rows) off the head tags placed before it, and fades while it still
   *  overlaps anything (it is passing by, so the fade is brief). → Map id → { dy, fade } for the walkers only. */
  function layoutTags(items) {
    const fixed = [];
    const walkers = [];
    for (const it of items || []) {
      if (!it || !it.rect) continue;
      if (it.walking) walkers.push(it);
      else fixed.push(it.rect);
    }
    const heads = [];
    const out = new Map();
    for (const it of walkers) {
      let r = it.rect;
      for (let step = 0; step < 2 && heads.some((h) => rectsOverlap(r, h)); step++) r = Object.assign({}, r, { y: r.y - r.h - 1 });
      const fade = fixed.some((f) => rectsOverlap(r, f)) || heads.some((h) => rectsOverlap(r, h));
      heads.push(r);
      out.set(it.id, { dy: r.y - it.rect.y, fade });
    }
    return out;
  }

  /* ---------------- overflow work (r20b) ---------------- */
  // QA r20: a working cat with no station "typed" in a bed / at the water cooler. A rest slot never plays a work loop.
  const OVERFLOW_SEAT = new Set(['bench_sit', 'sit_sofa']); // a seat where a cat can sit and think it over
  /** a WORKING cat with no free station of its own → the candidates, best first:
   *  1. a spare desk-like station nobody is seated at (`claimed` = station slot ids taken by seated cats): a coding
   *     desk (it types there on a laptop) or a library table (it reads there); the cat's own kind first (`want`)
   *  2. else a bench / sofa where it thinks (`think`) — never a bed, the cat tree or the water cooler
   *  → [{ id, activity }] (empty: stand in the hall and think) */
  function overflowCandidates(L, claimed, want) {
    const byId = new Map(L.slots.map((x) => [x.id, x]));
    const taken = claimed instanceof Set ? claimed : new Set(claimed || []);
    const desks = want === 'read' ? [...L.seats.research, ...L.seats.dev] : [...L.seats.dev, ...L.seats.research];
    const out = [];
    for (const id of desks) {
      const s = byId.get(id);
      if (s && !taken.has(id) && (s.activity === 'type' || s.activity === 'read')) out.push({ id, activity: s.activity });
    }
    for (const id of L.rest) {
      const s = byId.get(id);
      if (s && !taken.has(id) && OVERFLOW_SEAT.has(s.activity)) out.push({ id, activity: 'think' });
    }
    return out;
  }
  /** true when a slot is a rest slot (bed, cat tree, bench, cooler, sofa) — no work loop is ever played there */
  const isRestSlot = (L, id) => L.rest.includes(id);

  /* ---------------- deliver ---------------- */
  /** bosses: [{ id, sessionId, seatIndex }] · cat: { sessionId } → the boss of the cat's OWN session and the deliver
   *  slot in front of that boss's desk; another session's boss only when the cat's own one is not in the office */
  function deliverTarget(L, cat, bosses) {
    const list = (bosses || []).filter((b) => b && Number.isInteger(b.seatIndex) && L.seats.head[b.seatIndex]);
    const own = cat && cat.sessionId ? list.find((b) => b.sessionId === cat.sessionId) : null;
    const boss = own || list[0] || null;
    if (!boss) return null;
    return { boss: boss.id, own: !!own, slot: L.seats.head[boss.seatIndex].deliver };
  }

  return {
    SIZES, DEFAULT_CAPACITY, DEFAULT_WORLD, WORK_ACTIVITY, SLEEPY,
    buildGrid, walkable, tileOf, center, nearestWalkable, astar, clearLine, segClear, findPath, layoutTags, rectsOverlap, reachable, validateLayout, roomAt, mapPoint,
    worldConfig, demandOf, chooseSize, capOf, fits, seatCaps,
    planCat, wakeAnim, hash, SlotBook, deliverTarget, overflowCandidates, isRestSlot,
  };
});

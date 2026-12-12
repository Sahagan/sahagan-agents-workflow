/* v1.9.0 — highrise walk-graph router + validators (shared by the browser renderer and the r26/r27 tests).

   OWNER DECISION (2026-12-08): routes are LANES — axis-aligned corridors with right angles, shared trunk
   lines then short perpendicular spurs into each seat; NEVER free diagonal shortcuts. And every wall is a
   COLLIDER the cats must never cross (the old grid let cats cut corners / a resize teleported them through
   a wall). So the graph is a 4-CONNECTED floor grid (horizontal + vertical steps only — no [1,1] diagonals)
   and routing is Dijkstra with a TURN PENALTY, so a cat rides a straight trunk as far as it can and only
   turns where it must. The lanes a route can use are the straight runs of this grid; `extractLanes()` dumps
   them (+ the per-seat spurs) as explicit polylines into the layout data so the render + tests can inspect
   them. No walked step is ever diagonal; the 2-px sampler proves every lane/spur stays off every collider.

   The grid is built on demand from the layout's `walkable` rectangles minus every `blocker` (furniture, the
   gold statue + plinth + planters, the stair base, the glass-elevator core, the atrium back wall, the front
   and mezzanine railings, the side-glass façade, the interior room dividers). Blockers are inflated by a
   cat-clearance margin while routing, so cats keep off furniture edges and walk the aisle centres.

   Level changes go ONLY through a 'stair' or 'elevator' transition edge. The final 'use' step onto a
   desk/bed/bench is exempt from the blocker check (that is the destination, not a walked aisle). */
(function (root) {
  'use strict';

  const GRID = 4;      // floor-grid resolution (px)
  const CLEAR = 5;     // blocker inflation while routing (≈ cat half-footprint) → aisle-centred paths
  const SAMPLE = 2;    // validator sampling step (px)
  const TURN = GRID * 5; // Dijkstra turn penalty → straight trunks preferred, right-angle spurs into seats

  // --- point tests -----------------------------------------------------------
  const levelMatch = (rl, lv) => rl === 'both' || rl === lv;

  function inAnyWalk(x, y, lv, walk) {
    for (const r of walk) {
      if (!levelMatch(r.level, lv)) continue;
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return true;
    }
    return false;
  }
  function inBlocker(x, y, lv, blockers, pad) {
    for (const b of blockers) {
      if (!levelMatch(b.level, lv)) continue;
      if (x > b.x - pad && x < b.x + b.w + pad && y > b.y - pad && y < b.y + b.h + pad) return true;
    }
    return false;
  }
  const openCell = (x, y, lv, walk, blockers, pad) =>
    inAnyWalk(x, y, lv, walk) && !inBlocker(x, y, lv, blockers, pad);

  // --- sample a straight segment: every SAMPLE px must be walkable + blocker-free (pad=0 for the test,
  //     pad=CLEAR while routing). Returns true if the whole segment is clear.
  function segClear(ax, ay, bx, by, lv, walk, blockers, pad) {
    const len = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(1, Math.ceil(len / SAMPLE));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
      if (!inAnyWalk(x, y, lv, walk)) return false;
      if (inBlocker(x, y, lv, blockers, pad)) return false;
    }
    return true;
  }

  // --- build (and cache) the walk graph for a layout -------------------------
  const _cache = new Map();
  function graphFor(layout) {
    if (_cache.has(layout.id)) return _cache.get(layout.id);
    const g = buildGraph(layout);
    _cache.set(layout.id, g);
    return g;
  }

  function buildGraph(layout) {
    const walk = layout.walkable || [];
    const blockers = layout.blockers || [];
    const nodes = {};                 // id -> {x,y,level}
    const edges = [];                 // {a,b,kind}
    const add = (id, x, y, level) => { if (!nodes[id]) nodes[id] = { x, y, level }; return id; };
    const link = (a, b, kind) => { edges.push({ a, b, kind }); };
    const gid = (lv, gx, gy) => `g${lv}:${gx}:${gy}`;

    // ---- per-level floor grid
    const gridIndex = { 0: new Set(), 1: new Set() };
    for (const lv of [0, 1]) {
      let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
      for (const r of walk) {
        if (!levelMatch(r.level, lv)) continue;
        minx = Math.min(minx, r.x); miny = Math.min(miny, r.y);
        maxx = Math.max(maxx, r.x + r.w); maxy = Math.max(maxy, r.y + r.h);
      }
      if (!isFinite(minx)) continue;
      const gx0 = Math.floor(minx / GRID), gx1 = Math.ceil(maxx / GRID);
      const gy0 = Math.floor(miny / GRID), gy1 = Math.ceil(maxy / GRID);
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gy = gy0; gy <= gy1; gy++) {
          const x = gx * GRID, y = gy * GRID;
          if (openCell(x, y, lv, walk, blockers, CLEAR)) {
            add(gid(lv, gx, gy), x, y, lv);
            gridIndex[lv].add(`${gx}:${gy}`);
          }
        }
      }
      // 4-neighbour edges ONLY (horizontal + vertical) — no diagonals, so every walked step is axis-aligned
      // and the lanes read as right-angle corridors. Each edge is validated clear (with clearance).
      const NB = [[1, 0], [0, 1]];
      for (const key of gridIndex[lv]) {
        const [gx, gy] = key.split(':').map(Number);
        for (const [dx, dy] of NB) {
          if (!gridIndex[lv].has(`${gx + dx}:${gy + dy}`)) continue;
          const a = nodes[gid(lv, gx, gy)], b = nodes[gid(lv, gx + dx, gy + dy)];
          if (segClear(a.x, a.y, b.x, b.y, lv, walk, blockers, CLEAR)) link(gid(lv, gx, gy), gid(lv, gx + dx, gy + dy), 'aisle');
        }
      }
    }

    // nearest open grid node to a world point (optionally biased 'below', optionally restricted to
    // a set of allowed node ids — used to attach seats only to aisles reachable from the entrance).
    function nearest(lv, px, py, order, allowed) {
      let best = null, bestD = Infinity;
      for (const key of gridIndex[lv]) {
        const id = gid(lv, key.split(':')[0], key.split(':')[1]);
        if (allowed && !allowed.has(id)) continue;
        const n = nodes[id];
        let d = (n.x - px) ** 2 + (n.y - py) ** 2;
        if (order === 'below' && n.y < py) d += 1e6;      // prefer the aisle in front (larger y)
        if (d < bestD) { bestD = d; best = id; }
      }
      return best;
    }

    // ---- entrance (level 0): portal feet → nearest plaza node
    const ef = layout.entrance.feet;
    add('entrance', ef[0], ef[1], 0);
    const eNode = nearest(0, ef[0], ef[1] - GRID);
    if (eNode) link('entrance', eNode, 'board');   // the cat alights the entrance elevator onto the plaza

    // ---- stair + glass-elevator transitions (the only level 0 ↔ 1 links)
    const mez = layout.mezzanine;
    if (mez) {
      const wp = mez.stair.waypoints;
      const stLo = wp[wp.length - 1], stUp = wp[0];
      const stLoNode = nearest(0, stLo[0], stLo[1] + 2 * GRID, 'below');   // approach below the stair mouth
      const stUpNode = nearest(1, stUp[0], stUp[1] + GRID);
      if (stLoNode && stUpNode) {
        add('stair_lo', nodes[stLoNode].x, nodes[stLoNode].y, 0);
        add('stair_up', nodes[stUpNode].x, nodes[stUpNode].y, 1);
        link(stLoNode, 'stair_lo', 'approach'); link('stair_lo', 'stair_up', 'stair'); link('stair_up', stUpNode, 'approach');
      }
      const el = mez.elevator;
      const board = el.boardFeet || [layout.shaft_x + 3, el.lowerFeet[1] + 2 * GRID];
      const elLoNode = nearest(0, board[0], board[1]);
      const elUpNode = nearest(1, el.upperFeet[0], el.upperFeet[1] + GRID);
      if (elLoNode && elUpNode) {
        add('elev_lo', nodes[elLoNode].x, nodes[elLoNode].y, 0);
        add('elev_up', nodes[elUpNode].x, nodes[elUpNode].y, 1);
        link(elLoNode, 'elev_lo', 'approach'); link('elev_lo', 'elev_up', 'elevator'); link('elev_up', elUpNode, 'approach');
      }
    }

    // ---- component reachable from the entrance over aisle + transition edges so far. Seats attach
    // only to a node in this component → a seat can never hang off an aisle pocket sealed by furniture.
    const adj0 = {};
    for (const id of Object.keys(nodes)) adj0[id] = [];
    for (const e of edges) { adj0[e.a].push(e.b); adj0[e.b].push(e.a); }
    const reachable = new Set(['entrance']);
    const q0 = ['entrance'];
    for (let h = 0; h < q0.length; h++) for (const nb of adj0[q0[h]] || []) if (!reachable.has(nb)) { reachable.add(nb); q0.push(nb); }

    // ---- seats: connect each to the nearest REACHABLE aisle node (the lane in front of the furniture),
    // then a final `use` spur onto the desk/bed/bench (exempt from the blocker check). The spur is the
    // short perpendicular step off the trunk the owner drew; a cat leaves its seat back along it.
    for (const s of layout.slots || []) {
      const seatId = `st:${s.id}`;
      add(seatId, s.x, s.y, s.level);
      const apNode = nearest(s.level, s.x, s.y + GRID, 'below', reachable)
        || nearest(s.level, s.x, s.y, null, reachable);
      if (apNode) link(apNode, seatId, 'use');
    }

    // adjacency
    const adj = {};
    for (const id of Object.keys(nodes)) adj[id] = [];
    for (const e of edges) { adj[e.a].push({ to: e.b, edge: e }); adj[e.b].push({ to: e.a, edge: e }); }
    return { nodes, edges, adj, walk, blockers, gridIndex };
  }

  // --- the direction class of an edge: 'H' / 'V' for a walked aisle step, 'T' for a transition / spur
  //     (the turn penalty only applies between two aisle steps, so trunks stay straight).
  function edgeDir(g, e) {
    if (!e || (e.kind !== 'aisle')) return 'T';
    const a = g.nodes[e.a], b = g.nodes[e.b];
    return Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? 'H' : 'V';
  }

  // --- a tiny binary min-heap (keeps route() O(E log V) on the big L grid; infrequent retargets stay smooth)
  function Heap() { this.a = []; }
  Heap.prototype.push = function (item) {
    const a = this.a; a.push(item); let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  };
  Heap.prototype.pop = function () {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) { a[0] = last; let i = 0; const n = a.length;
      for (;;) { let s = i, l = 2 * i + 1, r = l + 1;
        if (l < n && a[l][0] < a[s][0]) s = l; if (r < n && a[r][0] < a[s][0]) s = r;
        if (s === i) break; [a[s], a[i]] = [a[i], a[s]]; i = s; } }
    return top;
  };

  // --- Dijkstra with a turn penalty over states (node, incoming-dir). Straight trunk lines are cheap;
  //     a right-angle turn costs TURN, so a cat rides a lane as far as it can then spurs into its seat.
  function route(layout, fromId, toId) {
    const g = graphFor(layout);
    if (!g.nodes[fromId] || !g.nodes[toId]) return null;
    const start = fromId + '|S';
    const dist = { [start]: 0 }, prev = { [start]: null }, prevEdge = {}, done = new Set();
    const pq = new Heap();
    pq.push([0, start, fromId, 'S']);
    let endKey = null;
    while (pq.a.length) {
      const [cd, key, node, dir] = pq.pop();
      if (done.has(key)) continue;
      done.add(key);
      if (node === toId) { endKey = key; break; }
      for (const { to, edge } of g.adj[node] || []) {
        const a = g.nodes[node], b = g.nodes[to];
        const edir = edgeDir(g, edge);
        let w = edir === 'T' ? GRID : Math.hypot(b.x - a.x, b.y - a.y) || GRID;
        let nd = cd + w;
        if ((dir === 'H' || dir === 'V') && (edir === 'H' || edir === 'V') && edir !== dir) nd += TURN;
        const nk = to + '|' + edir;
        if (!(nk in dist) || nd < dist[nk]) {
          dist[nk] = nd; prev[nk] = key; prevEdge[nk] = edge;
          pq.push([nd, nk, to, edir]);
        }
      }
    }
    if (!endKey) return null;
    const path = []; let k = endKey;
    while (k) { path.unshift({ id: k.split('|')[0], via: prevEdge[k] || null }); k = prev[k]; }
    return path;
  }

  // --- the trunk lanes the ROUTES actually use (maximal straight runs of the aisle edges that appear on an
  //     entrance→seat→boss path) + per-seat spurs, as explicit polylines. This is "the owner's lanes": a
  //     sparse trunk-and-spur network, not every walkable cell. Dumped into the layout data by gen-highrise.
  function extractLanes(layout) {
    const g = graphFor(layout);
    // which aisle edges are actually walked by some route? (route both ways for every seat)
    const used = new Set();
    const boss = layout.bossDeskSlot ? `st:${layout.bossDeskSlot}` : 'entrance';
    const mark = (p) => { if (!p) return; for (let i = 1; i < p.length; i++) { const e = p[i].via; if (e && e.kind === 'aisle') used.add(e.a < e.b ? e.a + '~' + e.b : e.b + '~' + e.a); } };
    for (const s of layout.slots || []) { mark(route(layout, 'entrance', `st:${s.id}`)); mark(route(layout, `st:${s.id}`, boss)); }
    const hByRow = {}, vByCol = {};
    for (const e of g.edges) {
      if (e.kind !== 'aisle') continue;
      const key = e.a < e.b ? e.a + '~' + e.b : e.b + '~' + e.a;
      if (!used.has(key)) continue;
      const a = g.nodes[e.a], b = g.nodes[e.b];
      if (a.y === b.y) { const k = `${a.level}:${a.y}`; (hByRow[k] = hByRow[k] || []).push([Math.min(a.x, b.x), Math.max(a.x, b.x), a.y, a.level]); }
      else { const k = `${a.level}:${a.x}`; (vByCol[k] = vByCol[k] || []).push([Math.min(a.y, b.y), Math.max(a.y, b.y), a.x, a.level]); }
    }
    const merge = (segs, horiz) => {
      // merge contiguous unit edges along one row/col into maximal runs
      const out = [];
      for (const list of Object.values(segs)) {
        list.sort((p, q) => p[0] - q[0]);
        let cur = null;
        for (const s of list) {
          if (cur && s[0] <= cur[1] + GRID + 0.1) cur[1] = Math.max(cur[1], s[1]);
          else { if (cur) out.push(cur); cur = s.slice(); }
        }
        if (cur) out.push(cur);
      }
      return out.map((s) => (horiz ? [s[0], s[2], s[1], s[2], s[3]] : [s[2], s[0], s[2], s[1], s[3]]));
    };
    const lanes = [...merge(hByRow, true), ...merge(vByCol, false)]
      .filter((l) => Math.hypot(l[2] - l[0], l[3] - l[1]) >= GRID * 3); // keep real corridors, drop stubs
    const spurs = [];
    for (const e of g.edges) {
      if (e.kind !== 'use') continue;
      const a = g.nodes[e.a], b = g.nodes[e.b];
      spurs.push({ id: e.b.replace(/^st:/, ''), seg: [a.x, a.y, b.x, b.y, a.level || 0] });
    }
    return { lanes, spurs };
  }

  // --- runtime collision: snap a point that landed inside a collider (or off the floor) back onto the
  //     nearest open lane node. Used at every teleport (a resize mapPoint, an instant placement) so a cat
  //     can never be dropped inside a wall. Returns {x,y} unchanged when the point is already clear.
  function clampToCollider(layout, x, y, level) {
    const g = graphFor(layout);
    const lv = level == null ? 0 : level;
    if (inAnyWalk(x, y, lv, g.walk) && !inBlocker(x, y, lv, g.blockers, 0)) return { x, y };
    let best = null, bd = Infinity;
    for (const id in g.nodes) {
      if (id[0] !== 'g') continue;
      const n = g.nodes[id];
      if (n.level !== lv) continue;
      const d = (n.x - x) ** 2 + (n.y - y) ** 2;
      if (d < bd) { bd = d; best = n; }
    }
    return best ? { x: best.x, y: best.y } : { x, y };
  }
  // is (x,y) inside any collider / off the floor for `level`? (runtime assertion helper)
  function inCollider(layout, x, y, level) {
    const g = graphFor(layout);
    const lv = level == null ? 0 : level;
    return !inAnyWalk(x, y, lv, g.walk) || inBlocker(x, y, lv, g.blockers, 0);
  }

  // --- BFS shortest path kept for callers that want fewest-edges (unused by route now) ---------------
  function bfs(layout, fromId, toId) {
    const g = graphFor(layout);
    if (!g.nodes[fromId] || !g.nodes[toId]) return null;
    const prev = { [fromId]: null }, via = {}, q = [fromId];
    for (let h = 0; h < q.length; h++) {
      const cur = q[h];
      if (cur === toId) break;
      for (const { to, edge } of g.adj[cur] || []) if (!(to in prev)) { prev[to] = cur; via[to] = edge; q.push(to); }
    }
    if (!(toId in prev)) return null;
    const path = []; let cur = toId;
    while (cur !== null) { path.unshift({ id: cur, via: via[cur] || null }); cur = prev[cur]; }
    return path;
  }

  // --- walk row (sprite row) for a step -------------------------------------
  function walkRow(a, b, carry) {
    const dx = b.x - a.x, dy = b.y - a.y, p = carry ? 'carry_report_' : 'walk_';
    if (Math.abs(dx) >= Math.abs(dy)) return dx < 0 ? p + 'left' : p + 'side';
    return dy < 0 ? p + 'up' : p + 'down';
  }
  const WALK_ROWS = ['walk_up', 'walk_down', 'walk_left', 'walk_side'];
  const CARRY_ROWS = ['carry_report_up', 'carry_report_down', 'carry_report_left', 'carry_report_side'];

  const isTransition = (k) => k === 'use' || k === 'board' || k === 'stair' || k === 'elevator';

  function levelChangeEdges(path) {
    const out = [];
    for (let i = 1; i < path.length; i++) {
      const e = path[i].via; if (e && (e.kind === 'stair' || e.kind === 'elevator')) out.push(e.kind);
    }
    return out;
  }

  // --- every WALKED (non-transition) edge of a path, sampled every 2 px, must stay inside the
  //     walkable area and outside every ACTUAL blocker (pad 0). Returns a list of offending samples.
  function pathViolations(layout, path) {
    const g = graphFor(layout), bad = [];
    for (let i = 1; i < path.length; i++) {
      const e = path[i].via; if (!e || isTransition(e.kind)) continue;
      const a = g.nodes[path[i - 1].id], b = g.nodes[path[i].id];
      if (!segClear(a.x, a.y, b.x, b.y, a.level, g.walk, g.blockers, 0)) {
        bad.push({ seg: [path[i - 1].id, path[i].id], level: a.level });
      }
    }
    return bad;
  }

  // --- any WALKED (non-transition) edge that is NOT axis-aligned (a forbidden diagonal). Returns offenders.
  function diagonalSteps(layout, path) {
    const g = graphFor(layout), bad = [];
    for (let i = 1; i < path.length; i++) {
      const e = path[i].via; if (!e || isTransition(e.kind)) continue;
      const a = g.nodes[path[i - 1].id], b = g.nodes[path[i].id];
      if (Math.abs(b.x - a.x) > 0.01 && Math.abs(b.y - a.y) > 0.01) bad.push({ seg: [path[i - 1].id, path[i].id] });
    }
    return bad;
  }

  function validateStation(layout, slot, carry) {
    const to = `st:${slot.id}`;
    const out = route(layout, 'entrance', to);
    const backTo = layout.bossDeskSlot ? `st:${layout.bossDeskSlot}` : 'entrance';
    const back = route(layout, to, backTo);
    const g = graphFor(layout);
    const res = { id: slot.id, reachable: !!out, backReachable: !!back, crossings: [], transports: [], dirs: [], diagonals: [] };
    if (out) {
      res.transports = levelChangeEdges(out);
      res.crossings = pathViolations(layout, out);
      res.diagonals = diagonalSteps(layout, out);
      for (let i = 1; i < out.length; i++) {
        const e = out[i].via; if (!e || isTransition(e.kind)) continue;
        res.dirs.push(walkRow(g.nodes[out[i - 1].id], g.nodes[out[i].id], false));
      }
    }
    if (back && carry) {
      for (let i = 1; i < back.length; i++) {
        const e = back[i].via; if (!e || isTransition(e.kind)) continue;
        res.dirs.push(walkRow(g.nodes[back[i - 1].id], g.nodes[back[i].id], true));
      }
    }
    return res;
  }

  const API = {
    route, bfs, graphFor, buildGraph, walkRow, levelChangeEdges, pathViolations, diagonalSteps, validateStation,
    segClear, inAnyWalk, inBlocker, inCollider, clampToCollider, extractLanes,
    WALK_ROWS, CARRY_ROWS, GRID, CLEAR, TURN,
    _clearCache: () => _cache.clear(),
  };
  if (typeof module === 'object' && module.exports) module.exports = API;
  else (root.Office = root.Office || {}).HighriseNav = API;
})(typeof window !== 'undefined' ? window : globalThis);

/* r20 — the v2 office WORLD (S / M / L) behind the same API as web/world.js (O.World), built from the layout DATA
 * (web/layouts/{s,m,l}.js) and the engine (web/worldkit.js). office.js swaps O.World for O.World2.get(size) when the
 * server says layout.world.engine === 'v2'.
 *
 * Units: 1 world unit = 1 native sprite pixel (cats and furniture 1:1; office.js renders 2 low-res px per unit).
 *
 * ART HOOKS: web/worldart.js draws everything from the furniture atlas; what is drawn here is the flat-colour
 *   BLOCKOUT used until (or if never) the atlas loads.
 *   O.World2.art = { ground(g, L), floor(g, room, L), wall(g, wall, L), door(g, door, L), furniture(g, f, env),
 *   foreground(g, f, crop, env), emissive(g, env, L) } — each returns true when drawn and the blockout is skipped. Furniture z-order: every piece
 *   is sorted with the cats by `z` (default its anchor y): a cat whose feet are above a desk's anchor is drawn behind
 *   it. A piece with foreground-crop slots (beds, reading table, cat tree, bench) is drawn BEHIND its sitter and its
 *   crop rect (cats.json foregroundCrop, sprite-local px) again in FRONT (item.fg). r20b: east–west walls and glass
 *   railings join the sort too (OCCLUDERS, keyed by their base line), so a cat north of one is hidden behind it.
 */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});
  const K = O.WorldKit;
  const cache = new Map();

  // blockout colours (stand-ins for the sheet tiles named in the layout)
  const FLOOR = {
    warm_wood_floor: '#6e4a32', corporate_carpet: '#2a3a6a', art_wood_floor: '#7a5636', courtyard_stone: '#4a4d63',
    lounge_brick_wall: '#5e3e34',
  };
  const WALL = { wall: '#2b2440', face: '#3a2a26', partition: '#3b3350', railing: '#8a6a3a', front: '#4a2c22' };
  const GROUP_COLOR = (sprite) =>
    /bed|basket/.test(sprite) ? '#5a78c8' : /desk|table|bench|easel|qa_/.test(sprite) ? '#8a5a2e' : /shelf|ladder|globe/.test(sprite) ? '#6b3f2a'
      : /tree|shrub|flower|plant/.test(sprite) ? '#2f6b3a' : /lamp|window|glow/.test(sprite) ? '#ffcc66' : /sofa|rug/.test(sprite) ? '#3a3f8a' : '#7d7590';

  /** the sprite's rect in world units: its sheets.json anchor (ax, ay) sits at the piece's (x, y) */
  function spriteBox(f) {
    return { x: f.x - f.ax, y: f.y - f.ay, w: f.w, h: f.h };
  }

  function build(L) {
    const T = L.tile;
    const R = (r) => ({ x: r[0] * T, y: r[1] * T, w: r[2] * T, h: r[3] * T });
    const slotById = new Map(L.slots.map((s) => [s.id, s]));
    const furnById = new Map(L.furniture.map((f) => [f.id, f]));
    const KIND = { sleep_bed: 'bed', perch: 'perch', bench_sit: 'bench', drink: 'stand', sit_sofa: 'sofa', boss_desk: 'desk', type: 'desk', paint: 'easel', read: 'desk', lab: 'desk', deliver: 'stand' };
    const spots = new Map();
    const slotSpot = (id) => {
      if (spots.has(id)) return spots.get(id);
      const s = slotById.get(id);
      if (!s) return null;
      const sp = {
        key: s.id, room: s.room, pos: { x: s.x, y: s.y }, approach: s.approach, via: [], kind: KIND[s.activity] || 'stand',
        activity: s.activity, facing: s.facing, fg: s.fg || null, climb: !!s.climb, furniture: s.furniture, group: s.group,
      };
      spots.set(id, sp);
      return sp;
    };
    // boss seats: desk + the hand-in spot in front of it (errandSpot reads .front) + the office bed
    const head = L.seats.head.map((h, i) => Object.assign(slotSpot(h.desk), { front: { x: slotById.get(h.deliver).x, y: slotById.get(h.deliver).y }, deliver: slotSpot(h.deliver), bed: slotSpot(h.bed), office: i }));
    const SEATS = { head, dev: L.seats.dev.map(slotSpot), qa: L.seats.qa.map(slotSpot), design: L.seats.design.map(slotSpot), research: L.seats.research.map(slotSpot) };
    SEATS.library = SEATS.research;
    const REST = L.rest.map(slotSpot);
    const pt = (x, y, key, room) => ({ key, room, pos: { x, y }, via: [], kind: 'stand' });
    const DOOR = pt(L.door.x, L.door.y, 'door', 'garden');
    // standing spots in the hall (welcome visitors, overflow) — free tiles along the suite hallway
    const hall = L.rooms.hall.rect;
    const HALL = [];
    for (let x = hall[0] + 2; x < hall[0] + hall[2] - 1; x += 3) HALL.push(pt(x * T + 8, (hall[1] + 1) * T + 8, `hall${HALL.length}`, 'hall'));

    // rooms in world units (office.js reads ROOMS[k].labelKey; roomAt / labels use them)
    const ROOMS = {};
    for (const r of Object.values(L.rooms)) ROOMS[r.id] = Object.assign({ labelKey: r.labelKey }, R(r.rect));
    ROOMS.living = ROOMS.lounge;
    ROOMS.meeting = ROOMS.hall;
    ROOMS.research = ROOMS.library || ROOMS.qa;
    // room labels (r20, r19 QA: inside the rooms they covered desks, benches and cats at large sizes): ON the wall
    // band above each room — the boss suite's on the north outer wall; the open courtyard / entrance keep a corner
    const LABELS = [];
    const hasWallAbove = (r) => L.walls.some((w) => w.rect[1] + w.rect[3] === r.rect[1] && w.rect[0] <= r.rect[0] && w.rect[0] + w.rect[2] > r.rect[0]);
    for (const id of ['dev', 'courtyard', 'design', 'library', 'qa', 'lounge', 'entrance']) {
      const r = L.rooms[id];
      if (!r) continue;
      const onWall = hasWallAbove(r);
      LABELS.push([id, r.rect[0] * T + 3, (onWall ? r.rect[1] - 1 : r.rect[1]) * T + (onWall ? 2 : 3)]);
    }
    LABELS.push(['boss', L.rooms.boss.rect[0] * T + 3, L.building[1] * T + 2]);

    /* ---- drawing (blockout + art hooks) ---- */
    const art = () => O.World2.art || {};
    function paintBackground(g) {
      lightSig = ''; // repainted (atlas loaded, size changed): the lightmap follows
      const d = L.doors.find((x) => x.between.includes('garden'));
      if (!(art().ground && art().ground(g, L))) {
        g.fillStyle = '#16261d';
        g.fillRect(0, 0, L.W, L.H);
        // garden path to the door
        if (d) {
          g.fillStyle = '#3e3d4a';
          g.fillRect(d.rect[0] * T, (d.rect[1] + 1) * T, d.rect[2] * T, L.H - (d.rect[1] + 1) * T);
        }
      }
      for (const r of Object.values(L.rooms)) {
        if (r.kind === 'exterior' || r.kind === 'boss') continue;
        if (art().floor && art().floor(g, r, L)) continue;
        const b = R(r.rect);
        g.fillStyle = FLOOR[r.floor] || '#5a4a3a';
        g.fillRect(b.x, b.y, b.w, b.h);
        g.fillStyle = 'rgba(0,0,0,0.08)';
        for (let x = b.x; x < b.x + b.w; x += T) g.fillRect(x, b.y, 1, b.h); // tile seams
      }
      for (const w of L.walls) {
        if (art().wall && art().wall(g, w, L)) continue;
        const b = R(w.rect);
        g.fillStyle = WALL[w.kind] || WALL.wall;
        g.fillRect(b.x, b.y, b.w, b.h);
        g.fillStyle = 'rgba(255,255,255,0.08)';
        g.fillRect(b.x, b.y, b.w, 2);
      }
      for (const d2 of L.doors) {
        if (art().door && art().door(g, d2, L)) continue;
        const b = R(d2.rect);
        g.fillStyle = d2.between.includes('garden') ? '#6a3a22' : '#5a4636';
        g.fillRect(b.x, b.y, b.w, b.h);
      }
      for (const f of L.furniture) if (f.layer === 'floor' || f.layer === 'wall' || f.layer === 'sky') drawPiece(g, f, null);
    }
    function drawPiece(g, f, env) {
      if (art().furniture && art().furniture(g, f, env)) return;
      const b = spriteBox(f);
      if (f.layer === 'floor') {
        g.fillStyle = 'rgba(80,90,170,0.35)';
        g.fillRect(b.x, b.y, b.w, b.h);
        return;
      }
      g.fillStyle = GROUP_COLOR(f.sprite);
      // low pieces (desks, tables, beds, benches, sofas) are a 14-unit-high block so a cat behind them stays visible;
      // tall ones (shelves, easels, the tree, the cat tree, lamps, the cooler) use their whole sprite box
      const low = /desk|table|bench|bed|basket|sofa|stool|chair/.test(f.sprite);
      const top = f.layer === 'wall' || f.layer === 'sky' ? b.y : Math.max(b.y, f.y - (low ? 14 : b.h));
      g.fillRect(b.x + 1, top, b.w - 2, f.y - top + 2);
      g.fillStyle = 'rgba(0,0,0,0.25)';
      g.fillRect(b.x + 1, f.y, b.w - 2, 2);
    }
    // the z-sorted list office.js merges with the cats: { y (sort key), draw(g, env) }
    const fgBySlot = new Map();
    const FURNITURE = [];
    for (const f of L.furniture) {
      if (f.layer === 'floor' || f.layer === 'wall' || f.layer === 'sky' || f.layer === 'emissive') continue;
      const sitters = L.slots.filter((s) => s.furniture === f.id && s.fg);
      const z = f.z !== undefined ? f.z : sitters.length ? Math.min(...sitters.map((s) => s.y)) - 1 : f.y;
      FURNITURE.push({ y: z, id: f.id, piece: f, draw: (g, env) => drawPiece(g, f, env) });
      for (const s of sitters) {
        // the foreground crop: drawn in front of the sitter (sprite-local rect → world)
        const b = spriteBox(f);
        const crop = s.fg;
        const item = {
          y: s.y + 0.5, id: `${f.id}#fg`, piece: f, fg: crop,
          draw(g, env) {
            if (art().foreground && art().foreground(g, f, crop, env)) return;
            g.fillStyle = GROUP_COLOR(f.sprite);
            g.fillRect(b.x + crop.left, b.y + crop.top, crop.right - crop.left, crop.bottom - crop.top);
          },
        };
        FURNITURE.push(item);
        fgBySlot.set(s.id, item);
      }
    }

    /* r20b: walls and glass railings OCCLUDE. Every east–west wall (railing, wall, face, front) is painted again in
     * the z-sorted pass with its base line as the sort key, copied from the painted background (so the wall art,
     * the windows and pictures on it stay exactly as painted). A cat whose feet are north of a wall is drawn first
     * and the wall hides its lower body; a cat south of it walks in front. Door gaps are cut out, so a cat in a
     * doorway is always visible. Glass railings let 25% of the cat show through. North–south walls stay
     * background (a cat beside one never stands behind it in this 3/4 view). */
    const WALL_EXTENT = { front: [5, 6], face: [0, 0], railing: [0, 0], wall: [0, 0] }; // art drawn above / below the rect (worldart wall())
    const OCCLUDERS = [];
    for (const w of L.walls) {
      if (!(w.rect[3] === 1 && w.rect[2] > 1)) continue;
      const [up, down] = WALL_EXTENT[w.kind] || [0, 0];
      const b = R(w.rect);
      const y0 = b.y - up;
      const y1 = b.y + b.h + down;
      // the wall's pieces between the door gaps (in world units)
      const gaps = L.doors.filter((d) => d.rect[1] === w.rect[1] && d.rect[0] + d.rect[2] > w.rect[0] && d.rect[0] < w.rect[0] + w.rect[2]).map((d) => [d.rect[0] * T, (d.rect[0] + d.rect[2]) * T]).sort((a, c) => a[0] - c[0]);
      const pieces = [];
      let x = b.x;
      for (const [g0, g1] of gaps) {
        if (g0 > x) pieces.push([x, g0]);
        x = Math.max(x, g1);
      }
      if (x < b.x + b.w) pieces.push([x, b.x + b.w]);
      const item = {
        y: y1, id: `wall:${w.rect.join(',')}`, wall: w, pieces, y0, y1,
        draw(g, env) {
          const bg = env && env.bg;
          const px = (env && env.px) || 1;
          g.save();
          if (w.kind === 'railing') g.globalAlpha *= 0.75;
          for (const [a, c] of pieces) {
            if (bg) g.drawImage(bg, a * px, y0 * px, (c - a) * px, (y1 - y0) * px, a, y0, c - a, y1 - y0);
            else {
              g.fillStyle = WALL[w.kind] || WALL.wall;
              g.fillRect(a, b.y, c - a, b.h);
            }
          }
          g.restore();
        },
      };
      OCCLUDERS.push(item);
      FURNITURE.push(item);
    }

    /** r20: the cat's draw-order key at a slot. The approved interaction art (cats.json preview) draws the furniture
     *  FIRST and the cat over it (doze over the desk, the tester over the bench, the painter over the easel's edge),
     *  then the foreground crop / the in-front piece. A boss that is awake at his desk (idle / talk / type) stays
     *  BEHIND it (cats.json deliver.recipient: behind_furniture); walking cats sort by their feet. */
    const OVER = new Set(['doze_desk', 'lab', 'paint', 'read', 'sleep_bed', 'perch', 'bench_sit', 'drink', 'sit_sofa', 'stretch']);
    function catZ(spot, anim, y) {
      if (!spot || !spot.furniture || !OVER.has(anim)) return y;
      const f = furnById.get(spot.furniture);
      const item = f && FURNITURE.find((x) => x.id === f.id);
      return item ? Math.max(y, item.y + 0.5) : y;
    }

    /* ---- night light ---- */
    const TONE = { warm: '255,196,120', cool: '120,210,255', white: '205,225,255' };
    let lightSig = '';
    function applyLightmap(g, lg, env) {
      const sig = `${L.id}|${env && env.reduced ? 1 : 0}`;
      const c = lg.ctx || lg.canvas.getContext('2d');
      if (sig !== lightSig) {
        lightSig = sig;
        c.globalCompositeOperation = 'source-over';
        c.clearRect(0, 0, L.W, L.H);
        // night: a cool moonlit blue outside, a softer dusk inside the building (its lamps carve warm pools)
        c.fillStyle = 'rgba(6,16,52,0.52)';
        c.fillRect(0, 0, L.W, L.H);
        const [bx, by, bw, bh] = L.building;
        c.clearRect(bx * T, by * T, bw * T, bh * T);
        c.fillStyle = 'rgba(22,12,40,0.34)';
        c.fillRect(bx * T, by * T, bw * T, bh * T);
        c.globalCompositeOperation = 'destination-out';
        for (const l of L.lights) {
          const gr = c.createRadialGradient(l.x, l.y, 0, l.x, l.y, l.r);
          gr.addColorStop(0, 'rgba(0,0,0,0.9)');
          gr.addColorStop(0.55, 'rgba(0,0,0,0.45)');
          gr.addColorStop(1, 'rgba(0,0,0,0)');
          c.fillStyle = gr;
          c.fillRect(l.x - l.r, l.y - l.r, l.r * 2, l.r * 2);
        }
        c.globalCompositeOperation = 'source-over';
      }
      g.drawImage(lg.canvas, 0, 0);
    }
    // r20b: the front (garden) door of THIS layout — office.js env.doorOpen is true while a cat stands in it
    const fd = L.doors.find((x) => x.between.includes('garden'));
    const FRONT_DOOR = fd ? R(fd.rect) : null;
    const atFrontDoor = (x, y) => !!FRONT_DOOR && x >= FRONT_DOOR.x - 4 && x <= FRONT_DOOR.x + FRONT_DOOR.w + 4 && y >= FRONT_DOOR.y - T && y <= FRONT_DOOR.y + FRONT_DOOR.h + T;
    /** the door is open: warm hall light spills out over the threshold onto the garden path (night only) */
    function drawDoorSpill(g, env) {
      if (!FRONT_DOOR || !env || !env.doorOpen || !env.night) return;
      const cx = FRONT_DOOR.x + FRONT_DOOR.w / 2;
      const cy = FRONT_DOOR.y + FRONT_DOOR.h;
      const r = FRONT_DOOR.w + T;
      g.save();
      g.globalCompositeOperation = 'lighter';
      const gr = g.createRadialGradient(cx, cy, 0, cx, cy, r);
      gr.addColorStop(0, `rgba(${TONE.warm},0.35)`);
      gr.addColorStop(1, `rgba(${TONE.warm},0)`);
      g.fillStyle = gr;
      g.fillRect(cx - r, cy - r, r * 2, r * 2);
      g.restore();
    }
    function drawEmissive(g, env) {
      drawEmissiveBase(g, env);
      drawDoorSpill(g, env);
    }
    function drawEmissiveBase(g, env) {
      if (art().emissive && art().emissive(g, env, L)) return;
      if (!env || !env.night) return;
      const t = (env && env.t) || 0;
      g.save();
      g.globalCompositeOperation = 'lighter';
      for (const l of L.lights) {
        const pulse = env.reduced ? 1 : 0.85 + 0.15 * Math.sin(t / 700 + l.x);
        const gr = g.createRadialGradient(l.x, l.y, 0, l.x, l.y, l.r * 0.6);
        gr.addColorStop(0, `rgba(${TONE[l.tone] || TONE.warm},${0.22 * pulse})`);
        gr.addColorStop(1, `rgba(${TONE[l.tone] || TONE.warm},0)`);
        g.fillStyle = gr;
        g.fillRect(l.x - l.r, l.y - l.r, l.r * 2, l.r * 2);
      }
      if (!env.reduced) {
        g.fillStyle = 'rgba(220,255,140,0.8)';
        for (const [i, ff] of L.fireflies.entries()) g.fillRect(Math.round(ff.x + 6 * Math.sin(t / 900 + i)), Math.round(ff.y + 4 * Math.cos(t / 1100 + i * 2)), 1, 1);
      }
      g.restore();
    }

    /* ---- the World API office.js uses ---- */
    const spotFor = (room, index, kind) => {
      const i = Math.max(0, Number(index) || 0);
      if (room === 'head') return head[i] || HALL[(i - head.length) % HALL.length]; // more bosses than offices (the size grows next)
      if (room === 'meeting') return HALL[i % HALL.length];
      if (room === 'living') return REST[i % REST.length];
      const list = SEATS[room === 'library' ? 'research' : room];
      if (list && list[i]) return list[i];
      return REST[(i + (kind ? kind.length : 0)) % REST.length]; // beyond the stations (L overflow): a rest spot
    };
    return {
      v2: true, id: L.id, L, W: L.W, H: L.H, BASE_H: L.H, LANE: 0,
      ROOMS, SEATS, REST, HALL, DOOR, MAILBOX: L.mailbox, LABELS, FURNITURE, OCCLUDERS, FIXTURES: [], SPOT_BY_KEY: Object.fromEntries([...spots]),
      slotSpot, spotFor, fgBySlot, catZ, furniture: (id) => furnById.get(id) || null,
      pathBetween(from, to) {
        const a = from && from.pos ? from.pos : DOOR.pos;
        // r20b: a seated cat steps out to ITS approach tile first (the boss leaves behind his desk), and every walk
        // ends at the target's approach tile — the same tile both ways
        const fromApproach = from && from.pos && from.approach ? from.approach : null;
        if (to.climb) return K.findPath(L, a, center(to.approach), to.approach, fromApproach).concat([{ x: to.pos.x, y: to.pos.y }]);
        return K.findPath(L, a, to.pos, to.approach || null, fromApproach);
      },
      roomAt: (x, y) => K.roomAt(L, x, y),
      FRONT_DOOR, atFrontDoor, paintBackground, drawEmissive, applyLightmap, drawSunbeams() {}, setRows: () => false, setBossSeats: () => false, bossSeats: () => head.length,
      extraRows: () => 0, invalidateLights: () => (lightSig = ''), lights: () => L.lights,
    };
    function center(t) {
      return { x: t[0] * T + T / 2, y: t[1] * T + T / 2 };
    }
  }

  O.World2 = {
    art: null,
    /** the world for a size id ('s' | 'm' | 'l'), built once */
    get(size) {
      const L = O.Layouts && O.Layouts[size];
      if (!L || !K) return null;
      if (!cache.has(size)) cache.set(size, build(L));
      return cache.get(size);
    },
    spriteBox,
  };
})();

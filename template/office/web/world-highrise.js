/* v1.9.0 part 2k — the HIGH-RISE office WORLD behind the SAME API as web/world.js (O.World) and web/world2.js
 * (O.World2). office.js swaps `Wd` for O.WorldHighrise.get(size) when the server says layout.world.engine ===
 * 'highrise'. office.js keeps owning the cats, sessions, errands, HUD and camera — this adapter only provides the
 * world GEOMETRY (rooms / seats / rest / meeting / the front door), the baked ART and the walk routes:
 *
 *   geometry  built from web/layouts/highrise-{s,m,l}.js. The highrise layout names its rooms office / bed / library /
 *             hotdesk / qa / art / lounge / atrium; office.js + WorldKit.planCat speak head / dev / qa / design /
 *             research / living / meeting — ROOM_MAP wires the two together. อั่งเปา's offices (head) sit on the
 *             mezzanine (level 1); the team works on the ground floor (level 0).
 *   art       the owner-approved baked layers (assets/world/highrise/{S,M,L}-{day,night}-{base,over}.png): the `base`
 *             (city, floors, furniture, statue, stairs, static elevator) is painted UNDER the cats (scene.bg); the
 *             `over` layer (near rail, balustrades, flower boxes, the open portal, side glass) is a single z-sorted
 *             item drawn ABOVE every cat. Day / night pick the matching baked pair — no runtime lightmap (the night
 *             darkness is baked in), so applyLightmap() is a no-op.
 *   v1.9.2    the BASE window glass is see-through: drawBackdrop() paints the approved animated city (city.json +
 *             city/*.png; the baked {size}-{theme}-sky.png still until they load) UNDER scene.bg; the entrance
 *             elevator door is its own 4-frame item (door-{day,night}.png) driven by `entranceDoor`, a request-based
 *             FSM office.js gates arrivals / exits on.
 *   routes    pathBetween() routes on the validated walk-graph (web/layouts/highrise-nav.js): level 0 ↔ 1 only through
 *             the stair (expanded to its curved waypoints) or the glass elevator; the entrance portal is the DOOR.
 *
 * Fallback: O.WorldHighrise.get(size) returns null when the layout / nav / kit is missing → applyWorld keeps the v2
 * world. If the baked PNGs fail to load the world still runs (paintBackground paints a flat stand-in until they do).
 */
(function (root) {
  'use strict';
  const O = (root.Office = root.Office || {});
  const K = O.WorldKit;
  const Nav = O.HighriseNav;
  const cache = new Map();

  const ASSETS = 'assets/world/highrise/';
  const SIZE_FILE = { s: 'S', m: 'M', l: 'L' };
  // highrise room (layout `group`) → the abstract room office.js / WorldKit.planCat use
  const ROOM_MAP = { office: 'head', hotdesk: 'dev', qa: 'qa', art: 'design', library: 'research', lounge: 'living', atrium: 'meeting', bed: 'bed' };
  // a slot's activity → the WorldKit spot `kind` (same mapping as world2)
  const KIND = { sleep_bed: 'bed', perch: 'perch', bench_sit: 'bench', drink: 'stand', sit_sofa: 'sofa', boss_desk: 'desk', type: 'desk', paint: 'easel', read: 'desk', lab: 'desk', deliver: 'stand' };

  /* ---- v1.9.2: the entrance elevator door — a tiny time-driven FSM (pure; the tests drive it with a fake clock).
   * Cats REQUEST the door every tick they need it (an arriving cat waiting in the cab, a cat stepping out, a leaving
   * cat on its last steps); a request lapses after `ttl` ms, so a cat that vanished never holds the door. Wanted →
   * the 4 frames play open (0 → 3 at 8 fps, LAYERS.md); nobody wants it for `holdMs` → they play closed (3 → 0). */
  function makeDoor(opts) {
    const o = opts || {};
    const frames = o.frames || 4;
    const frameMs = o.frameMs || 125;
    const holdMs = o.holdMs == null ? 300 : o.holdMs;
    const ttl = o.ttl == null ? 250 : o.ttl;
    const req = new Map();
    let pos = 0; // 0 = closed … frames-1 = open (fractional while it moves)
    let dir = 0; // +1 opening · -1 closing · 0 still
    let lastT = null;
    let lastWant = -Infinity;
    const top = frames - 1;
    const door = {
      frames, frameMs,
      request(id, t) {
        req.set(id, t);
      },
      wanted(t) {
        for (const [id, at] of req) if (t - at > ttl) req.delete(id);
        return req.size > 0;
      },
      update(t) {
        // at most one frame per update: an idle-paced tick (250 ms) must not skip the half-open frames
        const dt = lastT == null ? 0 : Math.max(0, Math.min(frameMs, t - lastT));
        lastT = t;
        if (door.wanted(t)) {
          lastWant = t;
          dir = pos < top ? 1 : 0;
          pos = Math.min(top, pos + dt / frameMs);
        } else if (t - lastWant > holdMs && pos > 0) {
          dir = -1;
          pos = Math.max(0, pos - dt / frameMs);
        } else dir = 0;
        if (pos <= 0 || pos >= top) dir = 0;
        return door.frame();
      },
      /** the frame to draw: opening shows the frame it has reached, closing the one it is leaving */
      frame() {
        const f = dir < 0 ? Math.ceil(pos - 1e-9) : Math.floor(pos + 1e-9);
        return Math.max(0, Math.min(top, f));
      },
      isOpen: () => pos >= top,
      isClosed: () => pos <= 0,
      animating: () => dir !== 0 || req.size > 0,
      state: () => (pos >= top ? 'open' : pos <= 0 ? 'closed' : dir < 0 ? 'closing' : 'opening'),
    };
    return door;
  }

  /* ---- v1.9.2: the animated city seen THROUGH the window glass. The owner-approved city sheets
   * (assets/world/highrise/city/*.png, described by city.json — CITY-ANIM.md: frames / fps / frame grid / cloud
   * scroll / reduced-motion frame) are composited in table order across the W × 88 strip, tiled every 576 px;
   * the baked BASE draws over it with its glass panes translucent, so mullions / transoms / frames stay in front. */
  /** frame index + scroll offset of one city layer at time t (ms) — reduced motion: the still frame, no scroll */
  function cityLayerAt(layer, t, reduced) {
    const n = Math.max(1, layer.frames || 1);
    const frame = reduced ? Math.min(n - 1, layer.still || 0) : n > 1 && layer.fps ? Math.floor((t / 1000) * layer.fps) % n : 0;
    const w = layer.w || 576;
    const off = reduced || !layer.scroll ? 0 : ((((t / 1000) * layer.scroll) % w) + w) % w;
    const cols = Math.max(1, layer.cols || n);
    return { frame, sx: layer.x + (frame % cols) * w, sy: layer.y + Math.floor(frame / cols) * (layer.h || 88), off };
  }
  /** draw one theme's city stack into g (world units) over x ∈ [0, W), y ∈ [0, h); returns the number of blits */
  function drawCityStack(g, layers, imgs, W, t, reduced) {
    let n = 0;
    for (const L of layers) {
      const img = imgs[L.sheet];
      if (!img) continue;
      const w = L.w || 576, h = L.h || 88;
      const { sx, sy, off } = cityLayerAt(L, t, reduced);
      // a positive scroll moves the tile right: start one tile left of the strip and wrap at the tile width
      for (let x = Math.round(off) - w; x < W; x += w) {
        if (x + w <= 0) continue;
        g.drawImage(img, sx, sy, w, h, x, 0, w, h);
        n++;
      }
    }
    return n;
  }

  const loadImage = (src) => new Promise((res) => {
    if (typeof Image === 'undefined') return res(null);
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => res(null); // a missing baked layer degrades to the flat stand-in, never a crash
    im.src = src;
  });

  /** the UI theme decides day / night (app.js: dark = night); read it straight from the DOM so the first paint is
   *  already correct, and sync again from env.night on every frame for a runtime theme toggle */
  function themeNight() {
    try {
      const t = document.documentElement.dataset.theme;
      if (t === 'light') return false;
      if (t === 'dark') return true;
      return !window.matchMedia('(prefers-color-scheme: light)').matches;
    } catch {
      return false;
    }
  }

  function build(size) {
    const L0 = O.Layouts && O.Layouts['highrise-' + size];
    if (!L0 || !Nav || !K) return null;
    const graph = Nav.graphFor(L0);
    const stairWp = (L0.mezzanine && L0.mezzanine.stair && L0.mezzanine.stair.waypoints) || [];
    const elev = (L0.mezzanine && L0.mezzanine.elevator) || null;
    const W = L0.W, H = L0.H;
    // the mezzanine (level 1) walk band — the aisle a report is handed in along, in front of อั่งเปา's desks
    const mezzBand = (L0.walkable || []).find((r) => r.level === 1) || { y: 134, h: 20 };
    const mezzAisleY = mezzBand.y + mezzBand.h / 2;

    /* ---- slots → spots (grouped by the layout `group`) ---- */
    const slotById = new Map(L0.slots.map((s) => [s.id, s]));
    const byGroup = {};
    for (const s of L0.slots) (byGroup[s.group] = byGroup[s.group] || []).push(s);
    const spots = new Map();
    function slotSpot(id) {
      if (spots.has(id)) return spots.get(id);
      const s = slotById.get(id);
      if (!s) return null;
      const sp = {
        key: s.id, room: ROOM_MAP[s.group] || s.room, pos: { x: s.x, y: s.y }, approach: s.approach, via: [],
        kind: KIND[s.activity] || 'stand', activity: s.activity, facing: s.facing, fg: s.fg || null,
        climb: !!s.climb, furniture: s.furniture, group: s.group, level: s.level || 0,
      };
      spots.set(id, sp);
      return sp;
    }
    const ids = (g) => (byGroup[g] || []).map((s) => s.id);

    // head: an office desk + its hand-in spot (the mezzanine aisle in front of the desk) + its paired office bed
    const officeIds = ids('office');
    const bedIds = ids('bed');
    const head = officeIds.map((deskId, i) => {
      const desk = slotSpot(deskId);
      const front = { x: desk.pos.x, y: mezzAisleY };
      const deliver = { key: deskId + '-deliver', room: 'head', pos: front, approach: null, via: [], kind: 'stand', level: 1 };
      return Object.assign(desk, { front, deliver, bed: bedIds[i] ? slotSpot(bedIds[i]) : null, office: i });
    });
    const SEATS = {
      head,
      dev: ids('hotdesk').map(slotSpot),
      qa: ids('qa').map(slotSpot),
      design: ids('art').map(slotSpot),
      research: ids('library').map(slotSpot),
    };
    SEATS.library = SEATS.research;
    const REST = ids('lounge').map(slotSpot); // nap furniture (sofas + beds) for resting teammates
    const HALL = ids('atrium').map(slotSpot); // the atrium benches = the meeting / welcome spots
    const restIds = ids('lounge');

    // the front door = the entrance portal the cats arrive through
    const feet = (L0.entrance && L0.entrance.feet) || [L0.door.x, L0.door.y];
    const DOOR = { key: 'door', room: 'entrance', pos: { x: feet[0], y: feet[1] }, approach: null, via: [], kind: 'stand', level: 0 };
    const portal = (L0.entrance && L0.entrance.portal) || feet;
    const psize = (L0.entrance && L0.entrance.size) || [48, 48];
    const FRONT_DOOR = { x: portal[0], y: portal[1], w: psize[0], h: psize[1] };
    const atFrontDoor = (x, y) => Math.abs(x - feet[0]) < 28 && Math.abs(y - feet[1]) < 48;
    const MAILBOX = { x: feet[0], y: feet[1] - 20 };

    /* ---- the augmented layout WorldKit's data-driven helpers read (isRestSlot / overflowCandidates /
     *      mapPoint / debugWorld). It keeps the raw highrise fields and adds the abstract-room buckets. ---- */
    const L = Object.assign({}, L0, {
      // only rooms with a tile rect — WorldKit.roomAt / mapPoint (a size change) index r.rect; the entrance has none
      rooms: Object.fromEntries(Object.entries(L0.rooms).filter(([, r]) => r && r.rect)),
      seats: {
        head: officeIds.map((deskId, i) => ({ desk: deskId, bed: bedIds[i] || deskId, deliver: deskId })),
        dev: ids('hotdesk'), qa: ids('qa'), design: ids('art'), research: ids('library'),
      },
      rest: restIds,
    });

    /* ---- baked art ---- */
    let dayBase = null, nightBase = null, dayOver = null, nightOver = null, imagesReady = false;
    let shownNight = null; // which theme scene.bg currently holds (null: not painted yet)
    const baseFor = (night) => (night ? nightBase : dayBase);
    const overFor = (night) => (night ? nightOver : dayOver);
    loadParts();
    function loadParts() {
      const f = SIZE_FILE[size];
      Promise.all([
        loadImage(ASSETS + f + '-day-base.png'), loadImage(ASSETS + f + '-night-base.png'),
        loadImage(ASSETS + f + '-day-over.png'), loadImage(ASSETS + f + '-night-over.png'),
      ]).then(([db, nb, dov, nov]) => {
        dayBase = db; nightBase = nb; dayOver = dov; nightOver = nov;
        imagesReady = !!(db && nb && dov && nov);
        shownNight = null; // force a repaint on the next frame now the real art is in
      });
    }
    /** paint the base layer for `night` into the (PX-scaled) bg context `g`; a flat stand-in until the art loads */
    function paintBase(g, night) {
      const img = baseFor(night);
      if (img) {
        // v1.9.2: the BASE is RGBA (see-through window glass) — clear first so a theme switch never shows through
        g.clearRect(0, 0, W, H);
        g.drawImage(img, 0, 0, W, H);
      } else {
        g.fillStyle = night ? '#0b1022' : '#cfe3f2'; // sky / stand-in until the baked PNG arrives
        g.fillRect(0, 0, W, H);
        g.fillStyle = night ? '#141a2e' : '#8aa0b4';
        g.fillRect(0, Math.round(H * 0.38), W, H);
      }
      shownNight = night;
    }
    function paintBackground(g) {
      paintBase(g, themeNight());
    }
    /** keep scene.bg (env.bg) in step with the current theme + the arrival of the baked art, between rebuilds */
    function syncTheme(env) {
      const night = env ? !!env.night : themeNight();
      if (night === shownNight && (imagesReady ? baseFor(night) : true)) return;
      if (env && env.bg) {
        const bc = env.bg.getContext('2d');
        bc.imageSmoothingEnabled = false;
        bc.setTransform(env.px || 2, 0, 0, env.px || 2, 0, 0);
        paintBase(bc, night);
      } else {
        shownNight = night;
      }
    }

    // the `over` layer: one z-sorted item at the very top of the sort → it draws above every cat (rails, balustrades,
    // flower boxes, the open portal, side glass). Drawn in PX space (it is a full-scene PNG), like the OCCLUDERS.
    const overItem = {
      y: 1e9, id: 'highrise:over', piece: null,
      draw(g, env) {
        const night = env ? !!env.night : shownNight;
        const img = overFor(night);
        if (!img) return;
        const px = (env && env.px) || 2;
        g.save();
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.imageSmoothingEnabled = false;
        g.drawImage(img, 0, 0, W * px, H * px);
        g.restore();
      },
    };
    /* ---- v1.9.2: the entrance elevator door (between BASE and the cats; the OVER layer still draws above) ---- */
    const doorSpec = (L0.entrance && L0.entrance.door) || { frames: 4, fps: 8, w: 85, h: 70 }; // bake: the approved portal size
    const entranceDoor = makeDoor({ frames: doorSpec.frames || 4, frameMs: 1000 / (doorSpec.fps || 8) });
    let doorDay = null, doorNight = null;
    if (typeof Image !== 'undefined') {
      loadImage(ASSETS + 'door-day.png').then((im) => (doorDay = im));
      loadImage(ASSETS + 'door-night.png').then((im) => (doorNight = im));
    }
    const doorItem = {
      y: -1e9, id: 'highrise:door', piece: null,
      draw(g, env) {
        const img = (env ? !!env.night : shownNight) ? doorNight : doorDay;
        if (!img) return;
        const fw = doorSpec.w || 85, fh = doorSpec.h || 70;
        g.drawImage(img, entranceDoor.frame() * fw, 0, fw, fh, portal[0], portal[1], fw, fh);
      },
    };
    const FURNITURE = [doorItem, overItem];

    /* ---- v1.9.2: the animated city behind the window glass ---- */
    const SKY_H = (L0.sky && L0.sky.h) || 88;
    let skyDay = null, skyNight = null, cityMeta = null;
    const cityImgs = { day: null, night: null }; // per theme: { 'city/<sheet>.png': Image } once all have loaded
    const cityLoading = { day: false, night: false };
    const cityRetryAt = { day: 0, night: 0 }; // a failed load (404 / broken sheet) backs off instead of refetching every frame
    if (typeof Image !== 'undefined') {
      const f = SIZE_FILE[size];
      loadImage(ASSETS + f + '-day-sky.png').then((im) => (skyDay = im));
      loadImage(ASSETS + f + '-night-sky.png').then((im) => (skyNight = im));
    }
    function ensureCity(theme) {
      if (cityImgs[theme] || cityLoading[theme] || typeof fetch === 'undefined' || typeof Image === 'undefined') return;
      if (Date.now() < cityRetryAt[theme]) return;
      cityLoading[theme] = true;
      const meta = cityMeta ? Promise.resolve(cityMeta) : fetch(ASSETS + 'city.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
      meta.then((m) => {
        cityMeta = m;
        const layers = (m && m.themes && m.themes[theme]) || [];
        const sheets = [...new Set(layers.map((l) => l.sheet))];
        return Promise.all(sheets.map((s) => loadImage(ASSETS + s))).then((ims) => {
          if (!sheets.length || ims.some((im) => !im)) return; // a missing sheet: the static skyline stays
          cityImgs[theme] = Object.fromEntries(sheets.map((s, i) => [s, ims[i]]));
        });
      }).finally(() => {
        cityLoading[theme] = false;
        if (!cityImgs[theme]) cityRetryAt[theme] = Date.now() + 60000;
      });
    }
    /** paint the sky strip (world units) under the BASE: the animated city once its sheets are in, the baked still
     *  skyline before that. Reduced motion draws the CITY-ANIM still frames. Returns what it drew (tests / QA). */
    function drawBackdrop(g, env, t) {
      const night = env ? !!env.night : themeNight();
      const theme = night ? 'night' : 'day';
      const reduced = !!(env && env.reduced);
      ensureCity(theme);
      g.save();
      g.beginPath();
      g.rect(0, 0, W, SKY_H);
      g.clip();
      let mode = 'none';
      const imgs = cityImgs[theme];
      if (imgs && cityMeta) {
        drawCityStack(g, cityMeta.themes[theme], imgs, W, t || 0, reduced);
        mode = reduced ? 'still' : 'animated';
      } else {
        const still = night ? skyNight : skyDay;
        if (still) {
          g.drawImage(still, 0, 0, W, SKY_H);
          mode = 'baked';
        } else {
          g.fillStyle = night ? '#0b1022' : '#cfe3f2';
          g.fillRect(0, 0, W, SKY_H);
          mode = 'flat';
        }
      }
      g.restore();
      return mode;
    }

    /* ---- routing on the highrise walk-graph ---- */
    const gridNear = (x, y, level) => {
      let best = null, bd = Infinity;
      for (const id in graph.nodes) {
        if (id[0] !== 'g') continue; // only aisle grid nodes (never snap onto a seat / transition anchor)
        const n = graph.nodes[id];
        if (n.level !== level) continue;
        const d = (n.x - x) ** 2 + (n.y - y) ** 2;
        if (d < bd) { bd = d; best = id; }
      }
      return best;
    };
    function nodeFor(spot) {
      if (!spot || !spot.pos) return 'entrance';
      if (spot.key && graph.nodes['st:' + spot.key]) return 'st:' + spot.key;
      if (spot.room === 'entrance' || spot.key === 'door') return 'entrance';
      return gridNear(spot.pos.x, spot.pos.y, spot.level == null ? 0 : spot.level) || 'entrance';
    }
    /** collapse STRAIGHT runs only — keep every corner, transition boundary and level change. The owner's
     *  lanes are right angles, so we never merge across a corner into a diagonal (that is what the old grid
     *  did and the owner rejected); the cat rides a trunk, turns once, and spurs into its seat. */
    function simplify(pts) {
      if (pts.length <= 2) return pts;
      const out = [pts[0]];
      for (let i = 1; i < pts.length - 1; i++) {
        const a = out[out.length - 1], b = pts[i], c = pts[i + 1];
        const corner = Math.sign(b.x - a.x) !== Math.sign(c.x - b.x) || Math.sign(b.y - a.y) !== Math.sign(c.y - b.y);
        if (b.trans || c.trans || a.level !== b.level || b.level !== c.level || corner) out.push(b);
      }
      out.push(pts[pts.length - 1]);
      return out;
    }
    function pathBetween(from, to) {
      const fromNode = nodeFor(from);
      const toNode = nodeFor(to);
      const route = Nav.route(L0, fromNode, toNode);
      if (!route) return [{ x: to.pos.x, y: to.pos.y }];
      const pts = [];
      for (let i = 0; i < route.length; i++) {
        const n = graph.nodes[route[i].id];
        const via = route[i].via;
        if (via && via.kind === 'stair' && stairWp.length) {
          // the cat follows the curved stair, bottom→top going up, top→bottom coming down
          const up = n.level === 1;
          const wps = up ? stairWp.slice().reverse() : stairWp.slice();
          for (const w of wps) pts.push({ x: w[0], y: w[1], level: n.level, trans: true });
          continue;
        }
        if (via && via.kind === 'elevator' && elev) {
          // the glass-elevator ride: straight up / down the shaft to the landing
          pts.push({ x: n.x, y: n.y, level: n.level, trans: true });
          continue;
        }
        pts.push({ x: n.x, y: n.y, level: n.level });
      }
      let out = simplify(pts).map((p) => ({ x: p.x, y: p.y }));
      // end exactly on the seat / target, drop a leading step that is already where the cat stands
      const last = out[out.length - 1];
      if (!last || Math.abs(last.x - to.pos.x) > 0.01 || Math.abs(last.y - to.pos.y) > 0.01) out.push({ x: to.pos.x, y: to.pos.y });
      if (out.length > 1 && from.pos && Math.abs(out[0].x - from.pos.x) < 0.5 && Math.abs(out[0].y - from.pos.y) < 0.5) out.shift();
      return out;
    }

    /* ---- the spotFor the planners call (head / meeting / living / the stations), same contract as world2 ---- */
    const spotFor = (room, index, kind) => {
      const i = Math.max(0, Number(index) || 0);
      if (room === 'head') return head[i] || HALL[(i - head.length) % Math.max(1, HALL.length)] || DOOR;
      if (room === 'meeting') return HALL.length ? HALL[i % HALL.length] : DOOR;
      if (room === 'living') return REST.length ? REST[i % REST.length] : DOOR;
      const list = SEATS[room === 'library' ? 'research' : room];
      if (list && list[i]) return list[i];
      return REST.length ? REST[(i + (kind ? kind.length : 0)) % REST.length] : DOOR;
    };

    // a seated cat sits ON the baked furniture (furniture is in the base, under the cats), so no per-piece z-bias is
    // needed; the global y-sort already draws the mezzanine (small y) behind the ground floor (large y).
    const catZ = (spot, anim, y) => y;
    const roomAt = (x, y) => {
      const t = [Math.floor(x / L0.tile), Math.floor(y / L0.tile)];
      let best = null;
      for (const r of Object.values(L0.rooms)) {
        if (r.kind === 'exterior' || !r.rect) continue;
        if (t[0] < r.rect[0] || t[0] >= r.rect[0] + r.rect[2] || t[1] < r.rect[1] || t[1] >= r.rect[1] + r.rect[3]) continue;
        if (!best || r.rect[2] * r.rect[3] < best.rect[2] * best.rect[3]) best = r;
      }
      return best ? ROOM_MAP[best.id] || best.id : 'atrium';
    };

    return {
      v2: true, id: L0.id, L, W, H, BASE_H: H, LANE: 0,
      ROOMS: {}, SEATS, REST, HALL, DOOR, MAILBOX, LABELS: [], FURNITURE, OCCLUDERS: [], FIXTURES: [],
      SPOT_BY_KEY: Object.fromEntries([...spots]),
      slotSpot, spotFor, catZ, roomAt, pathBetween, fgBySlot: new Map(),
      furniture: (id) => L0.furniture.find((f) => f.id === id) || null,
      // runtime collision guard: a teleport (a resize mapPoint, an instant placement) must never drop a cat
      // inside a wall. mapPoint snaps to a `walkable` tile, but walkable rects overlap the interior dividers,
      // so the snapped tile can land inside a divider — clampPoint pushes it back onto the nearest lane node.
      clampPoint(x, y) {
        let lv = 0;
        for (const r of (L0.walkable || [])) if (r.level === 1 && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) { lv = 1; break; }
        return Nav.clampToCollider(L0, x, y, lv);
      },
      inCollider: (x, y, level) => Nav.inCollider(L0, x, y, level),
      FRONT_DOOR, atFrontDoor, paintBackground,
      // v1.9.2: the animated entrance elevator door (office.js gates arrivals / exits on it) + the city backdrop
      entranceDoor, drawBackdrop,
      // night darkness is baked into the *-night-*.png → no lightmap; drawEmissive keeps scene.bg in step with the theme
      applyLightmap() {},
      drawEmissive(g, env) { syncTheme(env); },
      drawSunbeams() {},
      setRows: () => false, setBossSeats: () => false, bossSeats: () => head.length, extraRows: () => 0,
      invalidateLights: () => { shownNight = null; }, lights: () => L0.lights || [],
      _imagesReady: () => imagesReady,
    };
  }

  O.HighriseDoor = { create: makeDoor };
  O.HighriseCity = { layerAt: cityLayerAt, drawStack: drawCityStack };
  O.WorldHighrise = {
    /** the highrise world for a size id ('s' | 'm' | 'l'), built once; null when the layout / nav / kit is missing */
    get(size) {
      const key = String(size || '').toLowerCase();
      if (!cache.has(key)) {
        const w = build(key);
        if (!w) return null;
        cache.set(key, w);
      }
      return cache.get(key);
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);

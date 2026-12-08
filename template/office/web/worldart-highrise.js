// v1.9.0 — highrise world art hooks: occupancy-driven room lights, elevator door FSM,
// animated city background (clouds, cars, birds, boats, blinking windows, neon pulse).
// Day/night variants are selected by O.night. Reduced motion + hidden-tab throttle apply.
// All sprite names reference highrise.json atlas entries (returned as null if not in atlas →
// the renderer falls back to coloured blockouts, so the layout loads even before Pillow is run).
(function () {
  'use strict';
  const O = (typeof window !== 'undefined' ? window : globalThis).Office;
  if (!O) return;

  // ---- Shared utilities ----
  const now = () => performance.now();
  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // ---- Room light state machine ----
  // A light can be: off (0), warming-up (0→1 over 400 ms), on (1), cooling-down (1→0 over 400 ms).
  const FADE_MS = 400;
  const makeLightState = () => ({ alpha: 0, dir: 0, startedAt: 0 });

  const updateLight = (ls, occupied, t) => {
    const want = occupied ? 1 : 0;
    if (want !== Math.round(ls.alpha) && ls.dir === 0) {
      ls.dir = want > ls.alpha ? 1 : -1;
      ls.startedAt = t;
    }
    if (ls.dir !== 0) {
      const progress = clamp((t - ls.startedAt) / FADE_MS, 0, 1);
      ls.alpha = ls.dir > 0 ? progress : 1 - progress;
      if (progress >= 1) ls.dir = 0;
    }
  };

  // ---- Elevator door FSM ----
  // States: 'open' | 'closing' | 'closed' | 'opening'
  // 4 frames at 8 fps → each frame = 125 ms
  const DOOR_FRAME_MS = 125;
  const DOOR_FRAMES = 4;
  const makeDoorState = (level) => ({ level, state: 'open', frame: 0, stateAt: 0, occupied: false });

  const updateDoor = (ds, occupied, t) => {
    const dt = t - ds.stateAt;
    switch (ds.state) {
      case 'open':
        ds.frame = DOOR_FRAMES - 1;
        // If a cat has boarded and the door is fully open, start closing
        if (occupied !== ds.occupied) {
          ds.occupied = occupied;
          if (occupied) { ds.state = 'closing'; ds.stateAt = t; }
        }
        break;
      case 'closing': {
        const f = Math.floor(dt / DOOR_FRAME_MS);
        ds.frame = clamp(DOOR_FRAMES - 1 - f, 0, DOOR_FRAMES - 1);
        if (f >= DOOR_FRAMES) { ds.state = 'closed'; ds.frame = 0; ds.stateAt = t; }
        break;
      }
      case 'closed':
        ds.frame = 0;
        if (!occupied) { ds.state = 'opening'; ds.stateAt = t; }
        break;
      case 'opening': {
        const f = Math.floor(dt / DOOR_FRAME_MS);
        ds.frame = clamp(f, 0, DOOR_FRAMES - 1);
        if (f >= DOOR_FRAMES) { ds.state = 'open'; ds.frame = DOOR_FRAMES - 1; ds.stateAt = t; }
        break;
      }
    }
    return ds.frame;
  };

  // ---- City animated background (UPDATE 6) ----
  // Animated layers: skyline (static art), clouds, cars/trails, birds, boats, blinking windows, neon pulse.
  const CLOUD_SPEED = 0.012; // px/ms
  const CAR_SPEED  = 0.08;   // px/ms
  const BIRD_SPEED = 0.04;   // px/ms
  const BOAT_SPEED = 0.015;  // px/ms
  const NEON_CYCLE = 2800;   // ms
  const WIN_CYCLE  = 3200;   // ms (random window blink period)

  const makeCityState = (W) => ({
    clouds: Array.from({ length: 4 }, (_, i) => ({ x: i * (W / 4) + Math.random() * 60 - 30, y: 20 + i % 2 * 12, w: 60 + i * 15 })),
    cars: Array.from({ length: 3 }, (_, i) => ({ x: i * (W / 3), lane: i % 2, speed: CAR_SPEED * (0.7 + i * 0.2) })),
    birds: Array.from({ length: 5 }, (_, i) => ({ x: i * (W / 5), y: 30 + i * 6, t0: i * 500 })),
    boats: Array.from({ length: 2 }, (_, i) => ({ x: i * (W * 0.6) + W * 0.1, y: 0 })),
    neonPhase: 0,
    winPhase: Array.from({ length: 12 }, (_, i) => i * (WIN_CYCLE / 12)),
    lastT: 0,
    W,
  });

  const updateCity = (cs, t, reduced) => {
    if (reduced) return;
    const dt = Math.min(t - cs.lastT, 100);
    cs.lastT = t;
    for (const c of cs.clouds) { c.x = (c.x + CLOUD_SPEED * dt) % (cs.W + c.w * 2) - c.w; }
    for (const c of cs.cars)   { c.x = (c.x + c.speed * dt) % (cs.W + 60); }
    for (const b of cs.birds)  { b.x = (b.x + BIRD_SPEED * dt) % (cs.W + 40) - 20; }
    for (const b of cs.boats)  { b.x = (b.x + BOAT_SPEED * dt) % (cs.W + 80) - 40; }
    cs.neonPhase = (t % NEON_CYCLE) / NEON_CYCLE;
  };

  const drawCloud = (g, c, night) => {
    g.globalAlpha = night ? 0.3 : 0.5;
    g.fillStyle = night ? '#c8d8f0' : '#f0f4ff';
    g.beginPath();
    g.ellipse(c.x + c.w * 0.5, c.y, c.w * 0.5, 10, 0, 0, Math.PI * 2);
    g.ellipse(c.x + c.w * 0.3, c.y + 4, c.w * 0.3, 7, 0, 0, Math.PI * 2);
    g.ellipse(c.x + c.w * 0.7, c.y + 3, c.w * 0.3, 6, 0, 0, Math.PI * 2);
    g.fill();
    g.globalAlpha = 1;
  };

  const drawCar = (g, c, sceneY, night) => {
    const y = sceneY + (c.lane ? 4 : -2);
    // Car body
    g.fillStyle = night ? '#3a4a6a' : '#5a6a8a';
    g.fillRect(c.x, y - 4, 20, 6);
    // Headlights / taillights
    if (night) {
      g.fillStyle = '#fffde7';
      g.fillRect(c.x + 18, y - 3, 2, 2);
      g.fillStyle = '#ff5252';
      g.fillRect(c.x, y - 3, 2, 2);
    }
  };

  const drawBird = (g, b, t) => {
    const flap = Math.sin((t - b.t0) / 220) > 0;
    g.fillStyle = '#445566';
    g.fillRect(b.x, b.y, 4, flap ? 1 : 2);
    g.fillRect(b.x + 5, b.y + (flap ? 1 : 0), 4, flap ? 1 : 2);
  };

  // Blinking office windows
  const drawWindows = (g, cs, night, t) => {
    if (!night) return;
    for (let i = 0; i < cs.winPhase.length; i++) {
      const on = Math.sin((t - cs.winPhase[i]) / (WIN_CYCLE / (Math.PI * 2))) > 0.3;
      if (!on) continue;
      const col = i % 4;
      const row = Math.floor(i / 4);
      g.fillStyle = i % 3 === 0 ? '#fff9e0' : '#d0e8ff';
      g.globalAlpha = 0.6 + 0.3 * Math.sin(t / 800 + i);
      g.fillRect(60 + col * 18, 20 + row * 16, 8, 6);
      g.globalAlpha = 1;
    }
  };

  // Neon pulse (signs on skyline buildings)
  const drawNeon = (g, cs, night, x, y) => {
    if (!night) return;
    const alpha = 0.5 + 0.5 * Math.abs(Math.sin(cs.neonPhase * Math.PI * 2));
    g.globalAlpha = alpha;
    g.fillStyle = '#ff00aa';
    g.fillRect(x, y, 20, 3);
    g.fillStyle = '#00ffee';
    g.fillRect(x + 24, y, 16, 3);
    g.globalAlpha = 1;
  };

  // ---- Highrise art module ----
  const HA = {
    // Per-layout state keyed by layout id
    _lights: new Map(), // lid → Map<room_id, lightState>
    _doors: new Map(),  // lid → { lower: doorState, upper: doorState }
    _city: new Map(),   // lid → cityState

    _getLights(lid, rooms) {
      if (!this._lights.has(lid)) this._lights.set(lid, new Map(Object.keys(rooms).map((r) => [r, makeLightState()])));
      return this._lights.get(lid);
    },
    _getDoors(lid) {
      if (!this._doors.has(lid)) this._doors.set(lid, { lower: makeDoorState(0), upper: makeDoorState(1) });
      return this._doors.get(lid);
    },
    _getCity(lid, W) {
      if (!this._city.has(lid)) this._city.set(lid, makeCityState(W));
      return this._city.get(lid);
    },

    /** Call each render frame with the current occupation set (slot ids in use). */
    tick(layout, occupiedSlots, t, reduced) {
      if (!layout || !layout.mezzanine) return;
      const lid = layout.id;
      const lights = this._getLights(lid, layout.rooms || {});
      // Which rooms have cats?
      const occupiedRooms = new Set(
        (layout.slots || []).filter(s => occupiedSlots.has(s.id)).map(s => s.room)
      );
      for (const [rid, ls] of lights) updateLight(ls, occupiedRooms.has(rid), t);

      // Elevator door: occupied when any cat has 'elevator' as current target
      const doors = this._getDoors(lid);
      updateDoor(doors.lower, occupiedSlots.has('_elev_lower'), t);
      updateDoor(doors.upper, occupiedSlots.has('_elev_upper'), t);

      if (!reduced) updateCity(this._getCity(lid, layout.W || 912), t, reduced);
    },

    /** Draw city background. Call before scene floor art, PX scale applied by caller. */
    drawBackground(g, layout, t, night, reduced) {
      if (!layout) return;
      const lid = layout.id;
      const W = layout.W || 912;
      const cs = this._getCity(lid, W);
      // Simple gradient sky
      const sky = g.createLinearGradient(0, 0, 0, 100);
      sky.addColorStop(0, night ? '#0a0e1a' : '#a8c4e8');
      sky.addColorStop(1, night ? '#1a2440' : '#d4e8f8');
      g.fillStyle = sky;
      g.fillRect(0, 0, W, 100);
      // Clouds
      for (const c of cs.clouds) drawCloud(g, c, night);
      // Windows
      drawWindows(g, cs, night, t);
      // Neon
      drawNeon(g, cs, night, W * 0.3, 48);
      // Birds
      if (!reduced) for (const b of cs.birds) drawBird(g, b, t);
      // Cars (road horizon approx y=85 in scene space)
      if (!reduced) for (const c of cs.cars) drawCar(g, c, 85, night);
    },

    /** Draw lights for a room. Call at the room layer. */
    drawRoomLight(g, layout, roomId, t) {
      if (!layout || !layout.rooms) return;
      const ls = this._getLights(layout.id, layout.rooms).get(roomId);
      if (!ls || ls.alpha < 0.01) return;
      g.globalAlpha = ls.alpha * 0.18;
      g.fillStyle = '#fff8e0';
      const rm = layout.rooms[roomId];
      if (rm && rm.rect) {
        const [rx, ry, rw, rh] = rm.rect.map(v => v * (layout.tile || 16));
        g.fillRect(rx, ry, rw, rh);
      }
      g.globalAlpha = 1;
    },

    /** Door frame index for the named door (0 = closed, 3 = open). */
    doorFrame(layout, which) {
      if (!layout) return 3;
      const doors = this._getDoors(layout.id);
      return doors[which] ? doors[which].frame : 3;
    },

    /** Light alpha for a room (0–1). Used by render to pick on/off sprite. */
    lightAlpha(layout, roomId) {
      if (!layout || !layout.rooms) return 0;
      const ls = this._getLights(layout.id, layout.rooms).get(roomId);
      return ls ? ls.alpha : 0;
    },
  };

  // Export
  const off = (typeof window !== 'undefined' ? window : globalThis);
  (off.Office = off.Office || {}).HighriseArt = HA;
})();

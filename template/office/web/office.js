/* Agent Office — canvas scene: cats, movement, animation state machine, errands, fx, bubbles.
 * World units are 384×208; the low-res canvas is 2 px per unit so the 32×32 Codex sheets render 1:1. */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});
  let Wd = O.World; // r20: swapped for O.World2.get(size) when the server runs the v2 world (applyWorld)
  const WK = O.WorldKit;
  const S = O.Sprites;
  const SH = O.Sheets;
  const Cam = O.Camera; // r18: zoom / pan / follow math (web/camera.js)
  const PX = 2; // sheet pixels per world unit
  const FRAME_MS = 1000 / 14; // scene tick (~14 fps); sprite frames follow each anim's own fps
  // v1.8.2 (owner: load): nothing walks / works / talks / flies and nobody touched the map for QUIET_AFTER_MS → the world
  // ticks at ~4 fps (the reduced-motion rate); a hidden tab stops the loop entirely and resumes on visibilitychange
  const IDLE_FRAME_MS = 250;
  const QUIET_AFTER_MS = 2000;
  const SPEED = 42; // world units per second (time-based, so dropped frames never slow a walk)
  // canvas text follows the page font (custom ui.font when loaded, else the system stack) — see O.uiFont()
  const CAT_K = 2; // cats are the heroes: sheet cats render at 2× (1 sheet px = 1 world unit), crisp nearest-neighbour
  const CAT_H = { angpao: 13, phayu: 13, taifoon: 12, timsum: 11, bonus: 12 }; // visible height in units at 1× (sheet)
  const MIN_CSS_PER_UNIT = 1.6; // mobile floor: 26-unit cat × 1.6 ≈ 42 css px
  const SLEEP_AFTER_MS = 20000; // sofa sitters doze off after this long idle
  const DOZE_AFTER_MS = 15000; // r19 (owner: KEEP) an idle อั่งเปา dozes at its boss desk — any boss seat, not only the main one
  const CELEBRATE_MS = 2600;
  const WELCOME_STAY_MS = 5500; // round 12: a new persona walks in, waves at อั่งเปา, stays this long, then heads out until it has work
  const WELCOME_CAP_MS = 30000; // never longer than this (path blocked / tab hidden)

  const scene = {
    canvas: null, ctx: null, low: null, g: null, light: null, bg: null,
    ents: new Map(), flights: [], floaters: [], pendingAcks: [], pendingHandoffs: [],
    retired: new Set(), requests: [], chatBusy: new Map(), welcomes: new Map(),
    scope: { sessionId: null, showAll: false }, sessions: [], lastState: null, follow: null, sheetVer: 0,
    hoverId: null, focusId: null, tick: 0, last: 0, night: true, reduced: false, initialized: false,
    s: 1, dpr: 1, mailFlagUntil: 0, onCatClick: null, onFocusCat: null, raf: 0,
    // r18 camera: cam {S, cx, cy} · view {w, h} device px · lim {min, max} · goal / goalS = eased targets
    cam: null, view: { w: 0, h: 0 }, lim: { min: 1, max: 4 }, goal: null, goalS: null, camTouched: false, camDirty: false,
    vis: { x0: 0, y0: 0, x1: 0, y1: 0 }, wide: true, drag: null, pinch: null, ui: {},
  };
  // r20 — v2 world: the interaction plan per cat (WorldKit.planCat), slot reservations (never two cats on one bed)
  const v2 = () => !!(Wd && Wd.v2);
  const slots = WK ? new WK.SlotBook() : null;
  // r20: which way a sheet row is drawn (side rows face right, the painter faces its easel on the left); a seated /
  // walking cat facing the other way is mirrored. Rows not listed are front / back views (never mirrored).
  const NATIVE_FACING = { walk_side: 1, carry_side: 1, deliver: 1, paint: -1 };
  const WORK_SLOT = new Set(['type', 'paint', 'read', 'lab']);
  const SHEET_FALLBACK = { sleep_bed: 'sleep', doze_desk: 'sleep', perch: 'sleep', paint: 'type', read: 'type', lab: 'type', drink: 'idle', bench_sit: 'sit_sofa', stretch: 'raise_paw', deliver: 'talk', boss_desk: 'idle', boss_type: 'type' };
  const now = () => performance.now();
  // v1.9.2 entrance elevator: a leaving cat calls the door this close (units), waits this close until it is open;
  // an arriving cat holds it open until it is this far out
  const DOOR_CALL = 70;
  const DOOR_WAIT = 18;
  const DOOR_CLEAR = 46;
  const snd = (name) => O.Sound && O.Sound.play(name);
  const useSheet = (role) => SH && SH.has(role);

  /* ---------------- Cat entity ---------------- */
  class Cat {
    constructor(agent, opts) {
      this.id = agent.agentId;
      this.role = agent.role;
      this.sprite = S.cats[agent.role] || S.cats.phayu;
      this.sheetKey = agent.role === 'unassigned' ? (agent.agentId || agent.role) : agent.role;
      if (agent.role === 'unassigned' && agent.agentId && SH && SH.ensureHelper) SH.ensureHelper(agent.agentId);
      this.agent = null;
      this.x = Wd.DOOR.pos.x;
      this.y = Wd.DOOR.pos.y;
      this.loc = null;
      this.heading = null;
      this.target = null;
      this.home = null; // where assignTargets wants the cat once an errand ends
      this.queued = null;
      this.path = [];
      this.facing = 1;
      this.dir = 'side';
      this.createdAt = now();
      this.hidden = false;
      this.hideOnArrive = false;
      this.removeOnArrive = false;
      this.waitUntil = 0;
      this.bubble = null;
      this.flip = null;
      this.engineOverride = null;
      this.blinkAt = now() + 1500 + Math.random() * 3000;
      this.statusAt = now();
      this.activityAt = now();
      this.idleAt = now();
      this.oneShot = null; // {name, t0, until}
      this.talkUntil = 0;
      this.errand = null;
      this.animName = '';
      this.animT0 = now();
      this.seat = null; // server seat { room, index, kind, pose, sessionId }
      this.pose = null; // work | idle | sleep-desk | laptop | nap
      this.dimmed = false; // another session's cat (show-all view)
      this.pendingReport = false;
      this.activity = null; // r20 v2: what it does at its spot (type / paint / read / lab / sleep_bed / perch / …)
      this.quiet = !!(opts && opts.quiet);
      this.update(agent);
      this.quiet = false;
    }
    update(a) {
      const prev = this.agent;
      this.agent = a;
      this.role = a.role;
      this.sheetKey = a.role === 'unassigned' ? (this.id || a.role) : a.role;
      if (a.role === 'unassigned' && this.id && SH && SH.ensureHelper) SH.ensureHelper(this.id);
      if (!prev || prev.status !== a.status) {
        this.statusAt = now();
        if (a.status === 'idle') this.idleAt = now();
        // a teammate just finished: it carries its report (envelope) to อั่งเปา, then naps in the living room
        if (prev && !this.quiet && O.isRunningAgent(prev) && !O.isRunningAgent(a) && a.role !== 'angpao' && a.status !== 'error') this.pendingReport = true;
        if (prev && !this.quiet && !a.resident) {
          if (a.status === 'done') {
            this.say(O.t('bubble.done'), 'done', 2600);
            this.play('celebrate', CELEBRATE_MS);
            snd('done');
          } else if (a.status === 'waiting') snd('waiting');
          else if (a.status === 'error') snd('error');
          else if (a.status === 'limited') snd('limit');
        }
        if (a.status === 'error') this._scheduleExit();
      }
      if (!prev || prev.activity !== a.activity) {
        this.activityAt = now();
        if (prev && !this.quiet && /notes\.md|task-log|handoff\.md|milestone/i.test(a.activity || '')) this.eureka(O.t('bubble.noted'));
      }
    }
    _scheduleExit() {
      const start = now();
      const check = () => {
        if (this.status() !== 'error') return;
        if (now() - start < 8000) { setTimeout(check, 500); return; }
        if (!this.removeOnArrive) {
          this.removeOnArrive = true;
          this.target = null;
          this.setTarget(Wd.DOOR, {}, false);
        }
      };
      setTimeout(check, 8000);
    }
    engine() {
      if (this.engineOverride && now() < this.engineOverride.until) return this.engineOverride.engine;
      return this.agent.engine;
    }
    status() {
      const a = this.agent;
      const b = scene.chatBusy.get(this.role);
      if (b && now() < b.until && !O.isRunningAgent(a) && a.status !== 'error') return 'thinking';
      return a.status;
    }
    say(text, type, ms) {
      this.bubble = { text, type, until: now() + (ms || 2500) };
    }
    play(name, ms) {
      const a = useSheet(this.sheetKey) ? SH.anim(this.sheetKey, name) : null;
      const dur = ms || (a ? Math.max(900, SH.duration(a) + 500) : 1200);
      this.oneShot = { name, t0: now(), until: now() + dur };
    }
    eureka(text) {
      this.play('eureka', 1800);
      this.say(text || O.t('bubble.eureka'), 'eureka', 2200);
      snd('eureka');
    }
    talk(ms) {
      this.talkUntil = Math.max(this.talkUntil, now() + (ms || 1200));
    }
    /** assignTargets entry point: during an errand only remember the seat. */
    assign(spot, opts, instant) {
      this.home = { spot, opts };
      if (this.errand) return;
      this.setTarget(spot, opts, instant);
    }
    setTarget(spot, opts, instant) {
      this.hideOnArrive = !!(opts && opts.hideOnArrive);
      if (this.target && this.target.key === spot.key && (!this.hidden || this.gated)) return; // v1.9.2: still in the cab
      if (this.target && this.target.key === spot.key && this.hidden && this.hideOnArrive) return;
      this.target = spot;
      if (instant || scene.reduced || !this.loc) {
        if (!instant && !scene.reduced && !this.loc) {
          // newcomer: walk in from the door
          this.loc = Wd.DOOR;
          this.x = Wd.DOOR.pos.x;
          this.y = Wd.DOOR.pos.y;
        } else {
          this.x = spot.pos.x;
          this.y = spot.pos.y;
          this.loc = spot;
          this.heading = null;
          this.path = [];
          this.queued = null;
          this.hidden = this.hideOnArrive;
          if (this.removeOnArrive) scene.ents.delete(this.id);
          else this.onArrive();
          return;
        }
      }
      if (!this.gated) this.hidden = false; // v1.9.2: a cat waiting in the entrance cab stays unseen until the doors open
      if (this.path.length) {
        this.queued = spot;
        return;
      }
      this.waitUntil = this.agent.status === 'done' && !this.errand ? now() + CELEBRATE_MS : 0;
      this.heading = spot;
      this.path = Wd.pathBetween(this.loc, spot);
      if (!this.path.length) this.arrive();
    }
    arrive() {
      if (this.heading) this.loc = this.heading;
      this.heading = null;
      if (this.queued && (!this.loc || this.queued.key !== this.loc.key)) {
        const q = this.queued;
        this.queued = null;
        this.heading = q;
        this.path = Wd.pathBetween(this.loc, q);
        return;
      }
      this.queued = null;
      if (this.removeOnArrive) {
        scene.ents.delete(this.id);
        return;
      }
      if (this.hideOnArrive) this.hidden = true;
      this.onArrive();
    }
    onArrive() {
      // r20: a v2 slot says which way the cat faces there (paint faces the easel on its left, deliver faces the desk)
      if (this.loc && this.loc.facing === 'left') this.facing = -1;
      else if (this.loc && this.loc.facing === 'right') this.facing = 1;
      if (this.seat && this.seat.welcome && !this.waved && !this.removeOnArrive) {
        this.waved = true;
        this.play('raise_paw', 2600);
        this.say(O.t('bubble.hello', { name: O.roleName(this.role) }), 'done', 4200);
        snd('eureka');
        const boss = bossOf(this);
        if (boss) setTimeout(() => boss.say(O.t('bubble.welcome', { name: O.roleName(this.role) }), 'activity', 3000), 900);
        endWelcomeIn(this.role, WELCOME_STAY_MS); // the stay starts when it has arrived
        return;
      }
      if (this.errand && this.errand.stage === 'go' && this.loc && this.loc.key === this.errand.spot.key) errandArrived(this);
      else if (this.errand && this.errand.stage === 'back') {
        this.errand = null;
        assignTargets(false);
      }
    }
    step(dt) {
      if (!this.path.length) return;
      if (this.doorGate() || now() < this.waitUntil) return;
      let budget = (SPEED * dt) / 1000;
      while (budget > 0 && this.path.length) budget = this.stepBy(budget);
    }
    stepBy(dist) {
      const p = this.path[0];
      const dx = p.x - this.x;
      const dy = p.y - this.y;
      const d = Math.hypot(dx, dy);
      if (Math.abs(dx) > 0.5) this.facing = dx < 0 ? -1 : 1;
      this.dir = Math.abs(dx) >= Math.abs(dy) * 0.8 ? 'side' : dy > 0 ? 'down' : 'up';
      if (d <= dist) {
        this.x = p.x;
        this.y = p.y;
        this.path.shift();
        if (!this.path.length) this.arrive();
        return dist - d;
      }
      this.x += (dx / d) * dist;
      this.y += (dy / d) * dist;
      return 0;
    }
    walking(t) {
      return this.path.length > 0 && t >= this.waitUntil && !this.gated;
    }
    /** v1.9.2: the highrise entrance is an elevator (Wd.entranceDoor). An arriving cat waits unseen in the cab until
     *  the doors are fully open, then steps out (holding them open until it is clear); a leaving cat calls the door
     *  on its last steps and only walks in once it is open; the doors close behind it. → true: hold still this tick */
    doorGate() {
      const door = Wd && Wd.entranceDoor;
      if (!door || scene.reduced) {
        if (this.gated) this.hidden = false; // reduced motion switched on while waiting in the cab
        this.gated = false;
        return false;
      }
      const t = now();
      const feet = Wd.DOOR.pos;
      const d = Math.hypot(this.x - feet.x, this.y - feet.y);
      // leaving only on the leg that actually ends at the door (a queued door exit behind a lobby walk must not
      // open the doors for a cat just walking past)
      const last = this.path.length ? this.path[this.path.length - 1] : null;
      const leaving = this.heading === Wd.DOOR ||
        (this.target === Wd.DOOR && (!last || Math.hypot(last.x - feet.x, last.y - feet.y) < 1));
      if (this.gated && leaving && this.removeOnArrive) {
        scene.ents.delete(this.id); // it never stepped out of the cab: it just rides away
        return true;
      }
      if (!leaving && d < 1 && this.loc === Wd.DOOR) {
        // in the cab: call the door, stay hidden until it is open
        door.request(this.id, t);
        if (!door.isOpen()) {
          this.gated = true;
          this.hidden = true;
          return true;
        }
        if (this.gated) {
          this.gated = false;
          this.hidden = false;
        }
        return false;
      }
      if (this.gated) {
        this.gated = false;
        this.hidden = false;
      }
      if (!leaving && d < DOOR_CLEAR) door.request(this.id, t); // still stepping out: keep the doors open
      if (leaving && d < DOOR_CALL) {
        door.request(this.id, t);
        const next = this.path[0];
        // wait at the threshold for the doors (never walk through a closed door)
        if (!door.isOpen() && next && d < DOOR_WAIT + 0.5 && Math.hypot(next.x - feet.x, next.y - feet.y) < 1) return true;
      }
      return false;
    }
    /** r19: an orchestrator with nothing running dozes at its boss desk (paused sessions get pose sleep-desk anyway).
     *  VS Code / terminal sessions doze first and only walk out after the long idle timeout (server: "away"). */
    dozing(t) {
      if (this.role !== 'angpao' || !this.atDesk() || this.loc.room !== 'head') return false;
      const st = this.status();
      return (st === 'idle' || st === 'done') && t - this.statusAt > DOZE_AFTER_MS;
    }
    seated() {
      return !this.path.length && this.loc && this.target && this.loc.key === this.target.key;
    }
    atDesk() {
      return this.seated() && this.loc.kind === 'desk';
    }
    height() {
      return useSheet(this.sheetKey) ? (CAT_H[this.sheetKey] || CAT_H[this.role] || 12) * CAT_K : this.sprite.bh;
    }
    top() {
      return this.y - this.height();
    }
    /** v1.9.2: at a boss desk the working cat TYPES facing the room (the v1.8 front typing loop, its own strip) —
     *  the sheet's 'type' row is the hot-desk back view, which read as "something unclear" behind the boss desk */
    animFor(t) {
      const name = this.animForBase(t);
      if (name === 'type' && this.atBossDesk() && useSheet(this.sheetKey) && SH.hasAnim && SH.hasAnim(this.sheetKey, 'boss_type')) return 'boss_type';
      return name;
    }
    atBossDesk() {
      return !this.errand && this.atDesk() && this.loc.room === 'head';
    }
    /** Which sheet animation to show right now (see README table in the final report). */
    animForBase(t) {
      if (this.walking(t)) {
        if (this.errand && this.errand.carry && this.dir === 'side') return 'carry_side';
        return this.dir === 'side' ? 'walk_side' : this.dir === 'down' ? 'walk_down' : 'walk_up';
      }
      if (this.oneShot && t < this.oneShot.until) return this.sheetAnim(this.oneShot.name);
      this.oneShot = null;
      const st = this.status();
      // r20 v2: seated at its own spot → the furniture activity (status poses — waiting / error / limited — still win)
      if (v2() && this.seated() && !this.errand && this.activity && !['waiting', 'error', 'limited'].includes(st)) {
        if (!(st === 'done' && t - this.statusAt < CELEBRATE_MS) && t >= this.talkUntil) return this.sheetAnim(this.activity);
      }
      // seat poses from the server (contract F/G): asleep at the desk, napping, working on a laptop — only at its OWN
      // seat (r19: a cat handing in its report stands awake at the boss's desk, it naps after)
      if (this.seated() && !this.errand) {
        if (this.pose === 'sleep-desk') return 'sleep';
        if (this.pose === 'nap') return t - this.statusAt < 2500 && this.loc.kind !== 'cushion' ? 'sit_sofa' : 'sleep';
        if (this.pose === 'laptop' && (st === 'working' || st === 'thinking')) return st === 'working' ? 'type' : 'think';
      }
      if (st === 'done' && t - this.statusAt < CELEBRATE_MS) return 'celebrate';
      if (t < this.talkUntil) return 'talk';
      if (this.dozing(t)) return 'sleep';
      switch (st) {
        case 'working':
          return this.atDesk() ? 'type' : 'talk';
        case 'thinking':
          return 'think';
        case 'waiting':
          return 'raise_paw';
        case 'error':
          return 'error';
        case 'limited':
          return 'exhausted';
        default: {
          const kind = this.loc && this.seated() ? this.loc.kind : 'stand';
          if (kind === 'bean') return 'sleep';
          if (kind === 'sofa') return t - this.idleAt > SLEEP_AFTER_MS ? 'sleep' : 'sit_sofa';
          return 'idle';
        }
      }
    }
    /** r20: the new interaction rows (sleep_bed, paint, …) fall back to the closest classic row on an older sheet */
    sheetAnim(name) {
      if (!useSheet(this.sheetKey) || SH.anim(this.sheetKey, name)) return name;
      return SHEET_FALLBACK[name] || 'idle';
    }
    statusBubble() {
      const a = this.agent;
      const narrow = scene.s < 2.4;
      const st = this.status();
      switch (st) {
        case 'working':
          return { text: O.truncate(O.srvText(a.activity, a) || O.t('bubble.working'), narrow ? 16 : 24), type: 'activity' };
        case 'limited':
          return { text: O.t('bubble.limit'), type: 'limit' };
        case 'waiting':
          return useSheet(this.sheetKey) ? { text: O.truncate(O.srvText(a.activity, a) || O.t('bubble.waiting'), narrow ? 14 : 20), type: 'wait' } : { text: '!', type: 'wait', bounce: true };
        case 'thinking':
          if (useSheet(this.sheetKey)) return null; // fx thinking dots instead
          return { text: '•'.repeat(scene.reduced ? 3 : 1 + (Math.floor(scene.tick / 4) % 3)), type: 'think', minW: 30 };
        case 'error':
          return useSheet(this.sheetKey) ? null : { text: '✕', type: 'error' };
        default:
          return null;
      }
    }
  }

  /* ---------------- seats → entities (round 8: the server decides who sits where) ---------------- */
  const ROLE_RANK = (r) => {
    const i = O.ROLE_ORDER.indexOf(r);
    return i < 0 ? 99 : i;
  };
  const drawable = (role) => role === 'unassigned' || !!(O.ROLES[role] && role !== 'user');
  const inScope = (sessionId) => !sessionId || !scene.scope.sessionId || sessionId === scene.scope.sessionId;

  function rekey(c, id) {
    scene.ents.delete(c.id);
    c.id = id;
    scene.ents.set(c.id, c);
  }
  function rebuildBuffers() {
    scene.low.width = Wd.W * PX;
    scene.low.height = Wd.H * PX;
    scene.light.canvas.width = Wd.W;
    scene.light.canvas.height = Wd.H;
    if (Wd.invalidateLights) Wd.invalidateLights(); // a resized canvas is blank → repaint the cached lightmap
    scene.bg.width = Wd.W * PX;
    scene.bg.height = Wd.H * PX;
    const bg = scene.bg.getContext('2d');
    bg.imageSmoothingEnabled = false;
    bg.setTransform(PX, 0, 0, PX, 0, 0);
    Wd.paintBackground(bg);
    resize();
  }

  /** state → cats. Uses state.seats (server) or the browser port of lib/seats.mjs for an older server. */
  function setOffice(st) {
    if (!st) return;
    scene.lastState = st;
    // v1.7.0: agents whose running console turn has Full access → a warning marker on that cat
    scene.fullAgents = new Set(st.fullAccess && Array.isArray(st.fullAccess.agents) ? st.fullAccess.agents : []);
    const agents = Array.isArray(st.agents) ? st.agents : [];
    const sessions = Array.isArray(st.sessions) ? st.sessions : [];
    scene.sessions = sessions;
    let seats = st.seats;
    let layout = st.layout;
    if (!Array.isArray(seats)) {
      const roles = O.ROLE_ORDER.map((id) => ({ id, room: (O.ROLES[id] || {}).rosterRoom || ROOM_OF[id] || 'hotdesk', roam: (O.ROLES[id] || {}).roam }));
      const r = O.assignSeats({ agents, sessions, roles, now: Date.parse(st.now || '') || Date.now(), prev: scene.portSeats });
      scene.portSeats = r.seats;
      seats = r.seats;
      layout = r.layout;
    }
    seats = seats.concat(welcomeSeats(seats));
    applyWorld(layout && layout.world);
    if (scene.low && Wd.setRows((layout && layout.livingRows) || 1)) rebuildBuffers();
    // r19: as many boss desks as the boss room has seats (office/config.json bossSeats → layout.rooms.head)
    if (Wd.setBossSeats) Wd.setBossSeats((layout && layout.rooms && layout.rooms.head) || 1);
    const instant = !scene.initialized;
    scene.initialized = true;
    const byId = new Map(agents.map((a) => [a.agentId, a]));
    const sesById = new Map(sessions.map((x) => [x.sessionId, x]));
    const all = new Set();
    const seen = new Set();
    for (const seat of seats) {
      if (!seat || !drawable(seat.role)) continue;
      all.add(seat.key);
      const dimmed = !inScope(seat.sessionId);
      // every session's อั่งเปา stays in the office (dimmed + its session tag) so it is clear which one is which;
      // another session's teammates only show with "all sessions"
      if (dimmed && !scene.scope.showAll && seat.role !== 'angpao') continue;
      let a = seat.agentId ? byId.get(seat.agentId) : null;
      if (!a) {
        const ses = seat.sessionId ? sesById.get(seat.sessionId) : null;
        a = {
          agentId: seat.agentId || seat.key, role: seat.role, engine: (ses && ses.engine) || null, status: seat.pose === 'work' ? 'working' : 'idle',
          activity: '', task: ses ? ses.title : '', index: 1, sessionId: seat.sessionId || null, since: ses ? ses.createdAt : null,
        };
      } else if (seat.pose === 'work' && seat.role === 'angpao' && !O.isRunningAgent(a)) a = Object.assign({}, a, { status: 'thinking' });
      let c = scene.ents.get(seat.key);
      if (!c && seat.agentId) {
        // the same agent under another key (e.g. a direct chat that later got its session seat)
        for (const x of scene.ents.values()) if (x.agent.agentId === seat.agentId && !x.removeOnArrive) c = x;
        if (c) rekey(c, seat.key);
      }
      if (!c) {
        c = new Cat(Object.assign({}, a, { agentId: seat.key }), { quiet: instant });
        scene.ents.set(seat.key, c);
        if (!instant && !scene.reduced) snd('door');
      }
      c.removeOnArrive = false;
      // round 10: re-seated into the room that matches its task → a line on the way ("off to the Library")
      if (!instant && c.seat && c.seat.room !== seat.room && seat.reason && seat.reason !== 'home' && !scene.reduced) {
        const room = seat.reason === 'overflow' ? 'living' : seat.room;
        c.say(O.t('bubble.roam', { room: O.t(ROOM_LABEL[room] || 'room.lounge') }), 'activity', 4000);
      }
      c.seat = seat;
      c.pose = seat.pose;
      c.dimmed = dimmed && a.status !== 'error';
      c.update(a);
      seen.add(seat.key);
    }
    for (const [id, c] of [...scene.ents]) {
      if (seen.has(id)) continue;
      // filtered out by the session scope → vanish; really gone → walk out of the door
      if (all.has(id) || c.hidden || scene.reduced) {
        scene.ents.delete(id);
        if (scene.follow === id) scene.follow = null;
        continue;
      }
      if (c.removeOnArrive) continue;
      if (c.seat && c.seat.welcome) c.say(O.t('bubble.seeYou'), 'activity', 2600);
      const ses = c.seat && c.seat.sessionId ? sesById.get(c.seat.sessionId) : null;
      c.removeOnArrive = true;
      c.target = null;
      c.errand = null;
      c.pendingReport = false;
      c.setTarget(Wd.DOOR, {}, false);
      if (c.role === 'angpao' && ses && ses.state === 'ended') {
        // session ended: pack up, wave, walk out
        c.play('celebrate', 1600);
        c.say(O.t('bubble.bye'), 'done', 2600);
        c.waitUntil = now() + 1700;
      } else if (c.role === 'angpao' && ses && ses.state === 'away') {
        // r19: a VS Code / terminal session idle past externalIdleMinutes — it stretches and strolls out through the
        // corridor and the front door (the same path every cat uses); it walks back in on its next event
        c.play('raise_paw', 1200);
        c.say(O.t('bubble.away'), 'activity', 2600);
        c.waitUntil = now() + 1300;
      }
    }
    // r19 (owner bug "a finished cat wanders the living room before it reports"): the report errand starts BEFORE the
    // new seats are assigned. assignTargets() used to send the cat toward its nap seat first (desk → lounge), and the
    // errand only queued behind that walk (lounge → boss room). Now the errand owns the cat: desk → its own อั่งเปา's desk
    // (shortest corridor route), hand in the report, THEN the nap seat (assign() only records it as `home`).
    for (const c of scene.ents.values()) {
      if (!c.pendingReport) continue;
      c.pendingReport = false;
      if (instant) continue;
      const boss = bossOf(c);
      if (boss) startErrand(c, 'angpao', null, { kind: 'reply', target: boss, line: O.t('bubble.report'), report: true, onDeliver: (d) => d.eureka(O.t('bubble.gotIt')) });
    }
    assignTargets(instant);
  }
  function endWelcomeIn(role, ms) {
    const w = scene.welcomes.get(role);
    if (!w) return;
    w.until = now() + ms;
    clearTimeout(w.timer);
    w.timer = setTimeout(() => {
      scene.welcomes.delete(role);
      if (scene.welcomeCam === 'welcome:' + role) scene.welcomeCam = null;
      if (scene.lastState) setOffice(scene.lastState);
    }, ms);
  }
  /** round 12: a just-created persona gets a temporary seat in the meeting area (next to อั่งเปา) until it has waved (WELCOME_STAY_MS after arriving) */
  function welcomeSeats(seats) {
    const out = [];
    const t = now();
    const usedMeeting = new Set(seats.filter((x) => x && x.room === 'meeting').map((x) => x.index));
    for (const [role, w] of [...scene.welcomes]) {
      if (!drawable(role)) {
        if (t - w.added > 15000) scene.welcomes.delete(role); // the roster never got it
        continue;
      }
      if (seats.some((x) => x && x.role === role)) {
        scene.welcomes.delete(role); // already at work: its own seat does the walking in
        continue;
      }
      if (!w.until) endWelcomeIn(role, WELCOME_CAP_MS);
      if (t > w.until) continue;
      const index = [1, 2, 3, 0].find((i) => !usedMeeting.has(i));
      if (index === undefined) continue;
      usedMeeting.add(index);
      if (!scene.welcomeCam) scene.welcomeCam = 'welcome:' + role;
      out.push({ key: 'welcome:' + role, agentId: null, sessionId: null, role, room: 'meeting', seatId: 'meeting-' + (index + 1), index, kind: 'meeting', pose: 'idle', reason: 'welcome', welcome: true });
    }
    return out;
  }
  const ROOM_OF = { angpao: 'head', phayu: 'dev', taifoon: 'qa', timsum: 'design', bonus: 'research' };
  const ROOM_LABEL = { head: 'room.head', meeting: 'room.head', dev: 'room.dev', qa: 'room.qa', design: 'room.design', research: 'room.library', living: 'room.lounge' };
  /** the อั่งเปา of this cat's session (or any visible one) */
  function bossOf(c) {
    let any = null;
    for (const x of scene.ents.values()) {
      if (x.role !== 'angpao' || x.removeOnArrive || x.hidden || x === c) continue;
      if (c.seat && x.seat && x.seat.sessionId && x.seat.sessionId === c.seat.sessionId) return x;
      if (!any) any = x;
    }
    return any;
  }

  function assignTargets(instant) {
    if (v2()) return assignTargetsV2(instant);
    for (const c of scene.ents.values()) {
      if (c.removeOnArrive || !c.seat) continue;
      c.assign(Wd.spotFor(c.seat.room, c.seat.index, c.seat.kind), {}, instant);
    }
  }

  /* ---------------- r20: the v2 world (S / M / L) ---------------- */
  const worldCfg = () => (scene.world && scene.world.cfg) || (WK ? WK.worldConfig() : {});
  /** layout.world from the server → the matching world; a size change keeps every cat where it was (same room, same
   *  relative spot in the new map), re-fits the camera, and lets the cats walk to their new seats — no teleport */
  // ?world=s|m|l (preview / QA / art work, also with ?mock=1) forces the v2 world of that size; ?world=classic the r19 map
  const FORCED_WORLD = (() => {
    try {
      const q = new URLSearchParams(window.location.search).get('world');
      const qp = new URLSearchParams(window.location.search);
      // ?world=hs|hm|hl forces the v1.9.0 highrise world of that size (preview / QA / the headless proof)
      const hr = /^h([sml])$/.exec(q);
      const w = q === 'classic' ? { engine: 'classic' } : hr ? { engine: 'highrise', size: hr[1] } : ['s', 'm', 'l'].includes(q) ? { engine: 'v2', size: q } : null;
      // QA: &dozeAfter=<s> / &bedAfter=<min> shorten the orchestrator's desk doze → office bed timers
      if (w && w.engine === 'v2' && qp.get('dozeAfter')) w.dozeAfterSeconds = Number(qp.get('dozeAfter'));
      if (w && w.engine === 'v2' && qp.get('bedAfter')) w.bedAfterMinutes = Number(qp.get('bedAfter'));
      return w;
    } catch {
      return null;
    }
  })();
  function applyWorld(w0) {
    if (!O.World2 || !WK) return;
    const w = FORCED_WORLD ? Object.assign({}, w0 || {}, FORCED_WORLD) : w0;
    // highrise (v1.9.0 default): the baked mezzanine world; it falls back to the v2 world only if its layout / assets
    // are missing (O.WorldHighrise.get returns null). ?world=v2 sizes keep the flat-colour S/M/L world.
    const want =
      w && w.engine === 'highrise' ? (O.WorldHighrise && O.WorldHighrise.get(w.size)) || O.World2.get(w.size) :
      w && w.engine === 'v2' ? O.World2.get(w.size) : null;
    scene.world = w && (w.engine === 'v2' || w.engine === 'highrise') ? { size: w.size, cfg: WK.worldConfig({ bedAfterMinutes: w.bedAfterMinutes, dozeAfterSeconds: w.dozeAfterSeconds }) } : null;
    const next = want || O.World;
    if (next === Wd) return;
    const prev = Wd;
    Wd = next;
    if (slots) slots.clear();
    for (const c of scene.ents.values()) {
      const p = prev && prev.v2 && next.v2 ? WK.mapPoint(prev.L, next.L, { x: c.x, y: c.y }) : { x: next.DOOR.pos.x, y: next.DOOR.pos.y };
      if (!scene.initialized) Object.assign(p, { x: next.DOOR.pos.x, y: next.DOOR.pos.y });
      // collision guard: mapPoint snaps to a walkable tile that may overlap an interior wall — never leave a
      // cat standing inside a collider after a resize teleport (highrise world only; v2 has no colliders).
      if (next.clampPoint) { const q = next.clampPoint(p.x, p.y); p.x = q.x; p.y = q.y; }
      c.x = p.x;
      c.y = p.y;
      c.loc = { key: 'here', room: Wd.roomAt ? Wd.roomAt(p.x, p.y) : 'corridor', pos: { x: p.x, y: p.y }, via: [], kind: 'stand' };
      c.path = [];
      c.heading = null;
      c.queued = null;
      c.target = null;
      if (c.errand) c.errand = null; // the hand-in spot belonged to the old map; the report bubble already showed
    }
    if (scene.low) rebuildBuffers();
    // camera: keep following a cat (it is still on screen); otherwise show the whole new office
    if (scene.cam && !scene.follow) zoomFit();
  }
  /** what a cat should do now (WorldKit.planCat) — a boss sleeps in ITS OWN office bed, a resting teammate takes a
   *  reserved rest slot (bed, cat tree, bench, cooler, sofa), a worker its station */
  function planSpot(c) {
    const seat = c.seat;
    const st = c.status();
    const boss = seat.role === 'angpao' && seat.room === 'head';
    const idleMs = O.isRunningAgent(c.agent) ? 0 : now() - c.statusAt;
    const plan = WK.planCat({ boss, status: st, pose: seat.pose, room: seat.room, idleMs }, worldCfg());
    if (boss) {
      const desk = Wd.spotFor('head', seat.index);
      if (slots) slots.release(c.id);
      return { spot: plan.place === 'bed' && desk.bed ? desk.bed : desk, activity: plan.activity };
    }
    if (plan.place === 'station' && seat.room !== 'meeting') {
      const own = stationOf(c);
      if (own) {
        if (slots) slots.release(c.id);
        // v1.9.2: the station's own furniture decides the work loop (drafting table / library = read, easel = paint,
        // QA bench = lab, hot desk = type); a slot without a work activity keeps the room's
        return { spot: own, activity: WORK_SLOT.has(own.activity) ? own.activity : plan.activity };
      }
      return overflowSpot(c, plan.activity); // r20b: more workers than stations — never a work loop in a bed
    }
    if (seat.room === 'meeting' || seat.welcome) {
      if (slots) slots.release(c.id);
      return { spot: Wd.spotFor('meeting', seat.index), activity: 'idle' };
    }
    if (plan.activity) return overflowSpot(c, plan.activity); // working, but seated in the lounge (no station)
    // rest: random but stable among the free rest slots (beds / cat tree / bench / cooler equally; the sofa last)
    const ids = Wd.REST.map((x) => x.key);
    const id = slots ? slots.pick(c.id, ids, (k) => (Wd.slotSpot(k).activity === 'sit_sofa' ? 1 : 0)) : null;
    const spot = id ? Wd.slotSpot(id) : Wd.spotFor('living', seat.index);
    return { spot, activity: spot.activity }; // resting: the slot decides (sleep_bed / perch / bench_sit / drink / sit_sofa)
  }
  /** r20b: the station slot a worker's seat names (null: none, or a seat index beyond the stations → a rest slot) */
  function stationOf(c) {
    const seat = c.seat;
    if (!seat || seat.welcome || ['head', 'meeting', 'living'].includes(seat.room)) return null;
    const sp = Wd.spotFor(seat.room, seat.index, seat.kind);
    return sp && sp.key && !WK.isRestSlot(Wd.L, sp.key) ? sp : null;
  }
  /** r20b (QA r20: a cat "typed" in its bed / at the water cooler): a working cat with no station of its own takes a
   *  spare desk or library table nobody is seated at (works there), else a bench / sofa (thinks), else the hall */
  let claimedStations = new Set();
  function overflowSpot(c, want) {
    const cands = WK.overflowCandidates(Wd.L, claimedStations, want);
    const act = new Map(cands.map((x) => [x.id, x.activity]));
    const id = slots ? slots.pick(c.id, cands.map((x) => x.id), (k) => (act.get(k) === 'think' ? 1 : 0)) : cands.length ? cands[0].id : null;
    if (id) return { spot: Wd.slotSpot(id), activity: act.get(id) };
    // v1.8.1: the hall spots are booked too (beyond L capacity / a forced size, two cats never stand on one spot)
    const hall = slots ? slots.pick(c.id, Wd.HALL.map((x) => x.key)) : null;
    const spot = hall ? Wd.HALL.find((x) => x.key === hall) : null;
    if (spot) return { spot, activity: 'think' };
    if (slots) slots.release(c.id);
    return { spot: Wd.HALL[WK.hash(String(c.id)) % Wd.HALL.length], activity: 'think' }; // more cats than hall spots
  }
  function assignTargetsV2(instant) {
    if (slots) slots.retain([...scene.ents.values()].filter((c) => !c.removeOnArrive && c.seat).map((c) => c.id));
    // stations owned by a seated worker stay free for it (an overflow cat never takes a desk its owner comes back to)
    claimedStations = new Set();
    for (const c of scene.ents.values()) {
      if (c.removeOnArrive || !c.seat) continue;
      const own = stationOf(c);
      if (own) claimedStations.add(own.key);
    }
    for (const c of scene.ents.values()) {
      if (c.removeOnArrive || !c.seat) continue;
      const p = planSpot(c);
      const prevAct = c.activity;
      const moving = !c.target || c.target.key !== p.spot.key;
      // getting up from a sleep: stretch first, then walk (the walk waits for the stretch)
      const wake = !instant && WK.wakeAnim(prevAct, p.activity);
      const wasSeated = c.seated();
      c.activity = p.activity;
      c.assign(p.spot, {}, instant);
      // after assign (it resets the walk delay): the stretch plays where it slept, then the walk starts
      if (wake && wasSeated && !scene.reduced) {
        c.play('stretch', 1100);
        if (moving) c.waitUntil = Math.max(c.waitUntil, now() + 1100);
      }
    }
  }

  /* ---------------- events → animations ---------------- */
  function findCat(role, engine, agentId) {
    if (agentId) {
      for (const c of scene.ents.values()) if ((c.id === agentId || c.agent.agentId === agentId) && !c.hidden && !c.removeOnArrive) return c;
    }
    let best = null;
    const score = (c) => (c.dimmed ? 50 : 0) + (engine && c.agent.engine !== engine ? 10 : 0) + (c.agent.index || 1);
    for (const c of scene.ents.values()) {
      if (c.role !== role || c.hidden || c.removeOnArrive) continue;
      if (!best || score(c) < score(best)) best = c;
    }
    return best;
  }
  function anchorOf(c) {
    return { x: c.x, y: c.top() + 3 };
  }
  function roleHome(role) {
    const room = O.ROLES[role] && O.ROLES[role].room;
    const s = (Wd.SEATS[room] || [])[0];
    return s ? { x: s.pos.x, y: s.pos.y - 14 } : { x: Wd.MAILBOX.x, y: Wd.MAILBOX.y - 8 };
  }
  /** standing spot in front of a cat's desk (or next to it when it is not at a desk) */
  let errandSeq = 0;
  function errandSpot(target, role) {
    // r20 v2: a report goes to the deliver slot in front of the boss's OWN office desk (asleep on the bed or not)
    if (v2() && target && target.role === 'angpao' && target.seat && target.seat.room === 'head') {
      const desk = Wd.spotFor('head', target.seat.index);
      if (desk && desk.deliver) return Object.assign({}, desk.deliver, { key: 'errand' + ++errandSeq });
    }
    let pos;
    let room;
    if (target && target.loc) {
      room = target.loc.room;
      // r19: a boss desk names its own hand-in spot (world.js BOSS_DESKS[].front) — in front of THAT desk, never in a wall
      pos = target.atDesk() ? (target.loc.front ? { x: target.loc.front.x, y: target.loc.front.y } : { x: target.loc.pos.x + 2, y: target.loc.pos.y + 15 }) : { x: target.x + 12, y: target.y + 2 };
    } else {
      const s = (Wd.SEATS[(O.ROLES[role] || {}).room] || [])[0];
      if (!s) return null;
      room = s.room;
      pos = { x: s.pos.x + 2, y: s.pos.y + 15 };
    }
    return { key: 'errand' + ++errandSeq, room, pos, via: [], kind: 'stand' };
  }
  function fly(from, to, kind, onDone) {
    if (scene.reduced) {
      if (onDone) onDone();
      return;
    }
    scene.flights.push({ x0: from.x, y0: from.y, x1: to.x, y1: to.y, t0: now(), dur: 1600, kind, onDone });
  }
  function floater(x, y, text, type, ms) {
    scene.floaters.push({ x, y, text, type, until: now() + (ms || 3500) });
  }

  /** A cat walks over carrying an envelope, both cats talk, then it walks back. */
  function startErrand(from, toRole, toEngine, opts) {
    if (!from || scene.reduced || from.errand || from.removeOnArrive) return false;
    const target = (opts && opts.target) || findCat(toRole, toEngine);
    if (target === from) return false;
    const spot = errandSpot(target, toRole);
    if (!spot) return false;
    if (!from.home && from.target) from.home = { spot: from.target, opts: {} };
    from.errand = Object.assign({ stage: 'go', carry: true, spot, toRole, toEngine, t0: now() }, opts || {});
    from.target = null;
    // r19: never queue the errand behind a walk already under way (that was the lounge detour) — re-route from here
    if (from.path.length) {
      const here = { key: 'here', room: Wd.roomAt ? Wd.roomAt(from.x, from.y) : from.loc ? from.loc.room : 'corridor', pos: { x: from.x, y: from.y }, via: [], kind: 'stand' };
      from.path = [];
      from.queued = null;
      from.heading = null;
      from.loc = here;
    }
    from.setTarget(spot, {}, false);
    // a finished teammate celebrates at its desk first, then carries the report over
    if (opts && opts.report && from.agent && from.agent.status === 'done') from.waitUntil = now() + CELEBRATE_MS;
    return true;
  }
  function errandArrived(c) {
    const e = c.errand;
    e.stage = 'talk';
    const target = e.target && scene.ents.get(e.target.id) === e.target ? e.target : findCat(e.toRole, e.toEngine);
    if (target) c.facing = target.x < c.x ? -1 : 1;
    if (v2() && e.report) {
      if (e.spot && e.spot.facing === 'right') c.facing = 1;
      c.play('deliver', 1900);
    }
    c.talk(1900);
    c.say(e.line || O.t('bubble.ask'), e.kind === 'reply' ? 'done' : 'request', 2000);
    snd('talk');
    setTimeout(() => {
      const t2 = e.target && scene.ents.get(e.target.id) === e.target ? e.target : findCat(e.toRole, e.toEngine);
      if (t2 && t2 !== c) {
        t2.talk(1300);
        if (e.onDeliver) e.onDeliver(t2);
        else t2.say(O.t('bubble.ack'), 'ack', 2000);
      }
      if (e.kind === 'reply') snd('reply');
    }, 900);
    setTimeout(() => {
      if (c.errand !== e) return;
      e.stage = 'back';
      e.carry = false;
      const home = c.home ? c.home.spot : null;
      c.target = null;
      if (home && !c.removeOnArrive) c.setTarget(home, c.home.opts, false);
      else {
        c.errand = null;
        assignTargets(false);
      }
    }, 2000);
  }

  function onEvent(e) {
    if (!e || !e.kind) return;
    const d = e.detail || {};
    if (e.kind === 'request') {
      snd('request');
      const fromUser = e.role === 'user';
      const fromCat = fromUser ? null : findCat(e.role, e.engine, e.agentId);
      const toRole = d.toRole;
      const toEngine = d.toEngine || null;
      const summary = O.truncate(e.summary || O.t('bubble.help'), 26);
      if (fromCat && startErrand(fromCat, toRole, toEngine, { kind: 'request', line: summary })) return;
      let from;
      if (fromCat) {
        fromCat.say(summary, 'request', 4200);
        fromCat.talk(1500);
        from = anchorOf(fromCat);
      } else {
        from = { x: Wd.MAILBOX.x, y: Wd.MAILBOX.y - 8 };
        floater(Wd.MAILBOX.x - 10, Wd.MAILBOX.y - 14, O.t('bubble.fromYou', { text: summary }), 'user', 4200);
        scene.mailFlagUntil = now() + 6000;
      }
      const tc = toRole ? findCat(toRole, toEngine) : null;
      const to = tc ? anchorOf(tc) : roleHome(toRole);
      fly(from, to, 'request', () => {
        const t2 = toRole ? findCat(toRole, toEngine) : null;
        if (t2) {
          t2.say(O.t('bubble.ack'), 'ack', 2600);
          t2.talk(1200);
        } else scene.pendingAcks.push({ role: toRole, engine: toEngine, until: now() + 15000 });
      });
    } else if (e.kind === 'reply') {
      const req = scene.requests.find((r) => r.reqId === d.reqId) || {};
      const fromRole = req.toRole || d.toRole || e.role;
      const fromEngine = req.toEngine || d.toEngine || e.engine;
      const toRole = req.fromRole || (e.role !== fromRole ? e.role : null);
      const toEngine = req.fromEngine || null;
      const failed = d.status === 'failed';
      const src = findCat(fromRole, fromEngine, e.agentId);
      const deliver = (dst) => {
        if (failed) {
          dst.say(O.t('bubble.failed'), 'error', 3000);
          dst.play('error', 1600);
        } else dst.eureka(O.t('bubble.gotIt'));
      };
      if (!toRole || toRole === 'user') {
        snd('reply');
        const from = src ? anchorOf(src) : roleHome(fromRole);
        fly(from, { x: Wd.MAILBOX.x, y: Wd.MAILBOX.y - 8 }, 'reply', () => {
          floater(Wd.MAILBOX.x - 10, Wd.MAILBOX.y - 14, failed ? O.t('bubble.failed') : O.t('bubble.received'), failed ? 'error' : 'done', 3000);
          scene.mailFlagUntil = now() + 4000;
        });
        return;
      }
      if (src && startErrand(src, toRole, toEngine, { kind: 'reply', line: failed ? O.t('bubble.sorry') : O.t('bubble.finished'), onDeliver: deliver })) return;
      snd('reply');
      const from = src ? anchorOf(src) : roleHome(fromRole);
      const dst = findCat(toRole, toEngine);
      fly(from, dst ? anchorOf(dst) : roleHome(toRole), 'reply', () => {
        const d2 = findCat(toRole, toEngine);
        if (d2) deliver(d2);
      });
    } else if (e.kind === 'handoff') {
      snd('handoff');
      doHandoff(d.role || (e.role !== 'user' ? e.role : null) || null, d.from || 'claude', d.to || 'codex');
    } else if (e.kind === 'limit' && (d.level === 'hit' || d.level === 'warn')) {
      snd('limit');
    } else if (e.kind === 'media' && (d.media || 'produced') === 'produced') {
      // an agent delivered an image (console or bridge): lightbulb + "Image ready!"
      const c = findCat(e.role, e.engine, e.agentId);
      if (c) c.eureka(O.t('bubble.media'));
    } else if ((e.kind === 'tool_start' || e.kind === 'tool_end') && d.file && /notes\.md|task-log/i.test(d.file)) {
      const c = findCat(e.role, e.engine, e.agentId);
      if (c && e.kind === 'tool_end') c.eureka(O.t('bubble.noted'));
    }
  }

  function doHandoff(role, from, to) {
    const t = now();
    const cands = [...scene.ents.values()].filter(
      (c) => !c.removeOnArrive && !c.hidden && (!role || c.role === role) && c.agent.engine === from,
    );
    const pick = {};
    for (const c of cands) {
      const cur = pick[c.role];
      const score = (x) => (x.agent.status === 'limited' ? 0 : 10) + (x.agent.index || 1);
      if (!cur || score(c) < score(cur)) pick[c.role] = c;
    }
    let targets = Object.values(pick);
    if (!role) {
      const lim = targets.filter((c) => c.agent.status === 'limited');
      if (lim.length) targets = lim;
    }
    for (const c of targets) {
      c.flip = { from, to, t0: t };
      c.engineOverride = { engine: to, until: t + 30000 };
      c.say(to === 'codex' ? O.t('bubble.toCodex') : O.t('bubble.toClaude'), 'handoff', 3000);
      c.play('eureka', 1400);
      const fresh = [...scene.ents.values()].find(
        (n) => n !== c && n.role === c.role && n.agent.engine === to && t - n.createdAt < 20000,
      );
      if (fresh) {
        // the new engine's agent takes over this cat (no second cat walking in)
        const fid = fresh.id;
        scene.ents.delete(fid);
        c.seat = fresh.seat;
        c.pose = fresh.pose;
        rekey(c, fid);
        c.agent = fresh.agent;
        assignTargets(false);
      }
    }
  }

  /* ---------------- rendering ---------------- */
  function buildEnv(t) {
    const seats = new Map();
    const roleStatus = {};
    const busy = new Set(); // r20 v2: furniture with a cat working at it (its screens / canvas animate)
    let doorOpen = false;
    let anyError = false;
    for (const c of scene.ents.values()) {
      if (c.hidden) continue;
      const st = c.status();
      if (c.loc && c.loc.furniture && c.seated() && (st === 'working' || st === 'thinking')) busy.add(c.loc.furniture);
      if (!roleStatus[c.role] || st === 'working') roleStatus[c.role] = st;
      if (st === 'error') anyError = true;
      if (c.atDesk()) seats.set(c.loc.key, { cat: c, status: t < c.talkUntil && st !== 'working' ? 'thinking' : st, engine: c.engine() });
      // r20b: the v2 layouts name their own front door (world2 atFrontDoor); 280/178 is the classic map's door
      if (Wd.v2 ? Wd.atFrontDoor(c.x, c.y) : Math.abs(c.x - 280) < 16 && c.y > 178) doorOpen = true;
    }
    const tsWorking = roleStatus.timsum === 'working';
    return {
      seats, roleStatus, busy, doorOpen, tick: scene.tick, reduced: scene.reduced, night: scene.night, now: Date.now(),
      qaFail: anyError, mailFlag: t < scene.mailFlagUntil, sheets: !!(SH && SH.ready),
      artProgress: tsWorking ? (scene.tick % 70) / 70 : 0.99,
      bg: scene.bg, px: PX, // r20b: the wall occluders (world2 OCCLUDERS) copy their art back from the painted background
    };
  }

  const toPx = (g) => g.setTransform(1, 0, 0, 1, 0, 0);
  const toUnits = (g) => g.setTransform(PX, 0, 0, PX, 0, 0);
  /** a world-unit coordinate on the low-res buffer's pixel grid (1 / PX units) */
  const snapPx = (v) => Math.round(v * PX) / PX;

  function drawCat(g, c, t) {
    if (c.dimmed) g.globalAlpha = 0.35;
    try {
      drawCatInner(g, c, t);
    } finally {
      g.globalAlpha = 1;
    }
  }
  function drawCatInner(g, c, t) {
    if (!SH.ready && !SH.failed) return;
    const st = c.status();
    const walking = c.walking(t);
    // a floor shadow — not for a cat sitting IN furniture (bed, bench, cat-tree perch, sofa: the piece carries it)
    if (!c.atDesk() && !(v2() && c.seated() && c.loc && c.loc.activity && c.loc.activity !== 'deliver' && c.loc.activity !== 'drink')) {
      toPx(g);
      g.fillStyle = 'rgba(0,0,0,0.22)';
      const w = (c.role === 'timsum' ? 14 : 18) * (useSheet(c.sheetKey) ? CAT_K : 1);
      g.fillRect(Math.round(c.x * PX - w / 2), Math.round(c.y * PX - 1), w, 3);
      g.fillRect(Math.round(c.x * PX - w / 2 + 2), Math.round(c.y * PX - 2), w - 4, 5);
    }
    if (useSheet(c.sheetKey)) {
      const name = c.animFor(t);
      if (name !== c.animName) {
        c.animName = name;
        c.animT0 = t;
      }
      // r20 v2: a coder sits in front of its dual desk seen from behind (the back-view row, slow: head bob while it
      // types; its chair back covers the legs)
      const backView = v2() && name === 'type' && c.seated() && c.loc && c.loc.facing === 'up';
      const row = backView ? 'walk_up' : name;
      const a = SH.anim(c.sheetKey, row);
      let fr = backView ? (scene.reduced ? 0 : Math.floor((t - c.animT0) / 380) % 2) * 2 : SH.frameAt(a, c.animT0, t, scene.reduced && !walking);
      if (name === 'error' && !scene.reduced) fr = Math.floor((t - c.animT0) / 400) % 2; // keep the alarm readable
      const native = NATIVE_FACING[name];
      const flip = !!native && c.facing !== native;
      toPx(g);
      if (c.flip && t - c.flip.t0 < 240 && !scene.reduced) {
        const ga = g.globalAlpha;
        g.globalAlpha = ga * 0.5;
        SH.drawCat(g, c.sheetKey, row, fr, c.x * PX, c.y * PX - 2 * CAT_K, flip, st === 'limited', CAT_K);
        g.globalAlpha = ga;
      }
      SH.drawCat(g, c.sheetKey, row, fr, c.x * PX, c.y * PX, flip, st === 'limited', CAT_K);
      return;
    }
    // fallback matrix sprite
    toUnits(g);
    const sp = c.sprite;
    const dim = st === 'limited' ? 'D' : '';
    let key;
    let bob = 0;
    if (walking) {
      const f = scene.reduced ? 0 : (scene.tick >> 1) & 1;
      key = 'walk' + f + (c.facing < 0 ? 'F' : '') + dim;
      bob = f ? -1 : 0;
    } else {
      const sleeping = st === 'idle' && c.seated() && c.loc.room === 'lounge';
      let blink = false;
      if (!scene.reduced && t > c.blinkAt) {
        blink = true;
        if (t > c.blinkAt + 160) c.blinkAt = t + 2200 + Math.random() * 3500;
      }
      key = (sleeping || blink || st === 'limited' ? 'blink' : 'sit') + dim;
    }
    const fr = sp.frames[key] || sp.frames.sit;
    g.drawImage(fr.c, Math.round(c.x - sp.bw / 2 - fr.ox), Math.round(c.y - sp.bh - fr.oy + bob));
  }

  function fxFrame(name, t0, t) {
    return SH.frameAt(SH.fxAnim(name), t0 || 0, t, scene.reduced);
  }

  /** v1.7.0: Full access warning — a 9×8 black-outlined amber triangle with a dark "!" left of the cat's head
   *  (r16 UX: outlined so it reads on every floor, day and night; static — no blink). Unit scale, cheap. */
  const FULL_ROWS = [[4, 4], [3, 5], [3, 5], [2, 6], [2, 6], [1, 7], [1, 7], [0, 8]];
  function drawFullMarker(g, x, y) {
    FULL_ROWS.forEach(([a, b], r) => {
      g.fillStyle = '#000000';
      g.fillRect(x + a, y + r, b - a + 1, 1);
      if (r > 0 && r < 7 && b - a > 1) {
        g.fillStyle = '#f6c445';
        g.fillRect(x + a + 1, y + r, b - a - 1, 1);
      }
    });
    g.fillStyle = '#241a00';
    g.fillRect(x + 4, y + 2, 1, 3);
    g.fillRect(x + 4, y + 6, 1, 1);
  }
  const isFullCat = (c) => !!(scene.fullAgents && scene.fullAgents.size && (scene.fullAgents.has(c.id) || scene.fullAgents.has(c.agent.agentId)));

  /** where a cat's engine tag goes this frame: a desk nameplate (atDesk) or a half-size tag above its head */
  function tagGeom(c) {
    const top = Math.round(c.top());
    const cx = Math.round(c.x);
    const engine = c.engine();
    // r19: no "#n" on อั่งเปา — each one carries its session title + source tag instead (the old index counted stale cats)
    const ib = c.role !== 'angpao' && !c.agent.resident && ((c.agent.index && c.agent.index > 1) || (c.agent.index === 1 && roleCount(c.role) > 1)) ? S.index[Math.min(9, c.agent.index || 1)] : null;
    // r20 v2: a coder seen from behind (in front of its monitors) wears the head tag, not a desk nameplate
    const atDesk = c.atDesk() && c.loc.facing !== 'up';
    if (!engine) return { top, cx, engine, ib, atDesk, rect: null };
    // at a desk the engine badge is the desk nameplate (unit scale); elsewhere a half-size tag above the head
    const badge = S.badges[engine] || S.badges.claude;
    // r19: the front-row boss desks are only 20 units apart — their nameplates are half size so they never touch
    // r20 v2: every boss has a whole private office — full-size nameplates, set right of centre so the report
    // handed in from the left (cats.json deliver) stays in view
    const k = atDesk && (v2() || !(c.loc.room === 'head' && c.loc.key !== 'head0')) ? 1 : 0.5;
    const bw = badge.width * k;
    const iw = ib ? ib.width * k : 0;
    const gw = atDesk ? bw : bw + (ib ? iw + 1 : 0);
    // r20b: snapped to the buffer's pixel grid — a half-size tag at a quarter-unit x lost font columns ("CLA DE")
    const bx = snapPx(cx - gw / 2 + (v2() && atDesk && c.loc.room && /^office/.test(c.loc.room) ? 12 : 0));
    const by = atDesk ? Math.round(c.y) + 1 : top - 5;
    return { top, cx, engine, ib, atDesk, badge, k, bw, iw, gw, bx, by, rect: { x: bx, y: by, w: gw, h: badge.height * k } };
  }
  /** v1.8.1 (QA r20b: tags collided while walking — over a boss desk nameplate, two subagents entering together):
   *  WorldKit.layoutTags places nameplates and still cats' tags first; a walking cat's tag steps up or fades */
  function layoutTags(t) {
    const items = [];
    for (const c of scene.ents.values()) {
      if (c.hidden) continue;
      const gm = tagGeom(c);
      if (gm.rect) items.push({ id: c.id, rect: gm.rect, walking: !gm.atDesk && c.walking(t) });
    }
    return WK ? WK.layoutTags(items) : new Map();
  }

  function drawOverlays(g, t) {
    const tagFix = layoutTags(t);
    for (const c of scene.ents.values()) {
      if (c.hidden) continue;
      const baseAlpha = c.dimmed ? 0.35 : 1;
      g.globalAlpha = baseAlpha; // another session's cat: badges / fx fade with it
      const st = c.status();
      const sheet = useSheet(c.sheetKey);
      toUnits(g);
      // engine badge (+ instance index); residents have no engine yet
      const gm = tagGeom(c);
      const { top, cx, engine, ib, atDesk } = gm;
      let by = top - 6;
      let tagLeft = cx - 4; // left edge of the head tag (the Full access marker sits clear of it)
      let tagRight = cx + 4; // right edge of the head tag (the carried envelope sits clear of it)
      if (engine) {
        const { badge, k, bw, iw, gw, bx } = gm;
        const fix = tagFix.get(c.id);
        by = gm.by + (fix ? fix.dy : 0);
        if (fix && fix.fade) g.globalAlpha = baseAlpha * 0.3;
        if (!atDesk) tagLeft = bx;
        tagRight = bx + gw;
        let drawn = false;
        if (c.flip && !scene.reduced) {
          const p = (t - c.flip.t0) / 800;
          if (p < 1) {
            const bb = p < 0.5 ? S.badges[c.flip.from] : S.badges[c.flip.to];
            const sx = p < 0.5 ? 1 - p * 2 : p * 2 - 1;
            const w = Math.max(1, bb.width * k * sx);
            g.drawImage(bb, cx - w / 2, by, w, bb.height * k);
            drawn = true;
          }
          if (p >= 2) c.flip = null;
        }
        if (!drawn) g.drawImage(badge, bx, by, bw, badge.height * k);
        if (ib) {
          if (atDesk) g.drawImage(ib, snapPx(cx - (ib.width * 0.5) / 2), top - 5, ib.width * 0.5, ib.height * 0.5);
          else if (!drawn) g.drawImage(ib, bx + bw + 0.5, by, iw, ib.height * k);
        }
        g.globalAlpha = baseAlpha;
      }
      if (isFullCat(c)) drawFullMarker(g, Math.floor(Math.min(cx - 13, tagLeft - 10)), top - 5);
      // hover / keyboard focus marker
      if (scene.follow === c.id) {
        // followed / selected cat: a soft pulsing floor ring (r18: also while it walks — the camera is on it)
        const r = scene.reduced ? 0 : scene.tick % 14 < 7 ? 1 : 0;
        g.fillStyle = 'rgba(246,201,69,0.55)';
        g.fillRect(cx - 9 - r, Math.round(c.y) + 1, 18 + 2 * r, 1);
        g.fillRect(cx - 7 - r, Math.round(c.y) + 2, 14 + 2 * r, 1);
      }
      if (scene.hoverId === c.id || scene.focusId === c.id || scene.follow === c.id) {
        g.fillStyle = scene.focusId === c.id ? '#ffd166' : '#f6c945';
        const my = (atDesk || !engine ? top - (ib ? 5 : 0) : by) - 5 + (scene.reduced ? 0 : scene.tick % 6 < 3 ? 0 : 1);
        g.fillRect(cx - 2, my, 5, 1);
        g.fillRect(cx - 1, my + 1, 3, 1);
        g.fillRect(cx, my + 2, 1, 1);
        if (scene.focusId === c.id) {
          g.fillStyle = 'rgba(255,209,102,0.35)';
          g.fillRect(cx - 8, Math.round(c.y), 16, 2);
        }
      }
      // fx (sheet pixels, native 16×16)
      const fxX = (cx + 4 + 3 * CAT_K) * PX;
      const fxY = (top - 1) * PX;
      if (sheet && SH.fx) {
        toPx(g);
        if (c.flip && !scene.reduced && t - c.flip.t0 < 1200) SH.drawFx(g, 'handoff_swap', fxFrame('handoff_swap', c.flip.t0, t), cx * PX, (top - 4) * PX);
        else if (c.animName === 'eureka' && c.oneShot) SH.drawFx(g, 'lightbulb', fxFrame('lightbulb', c.oneShot.t0, t), cx * PX, (top - 5) * PX);
        else if (c.animName === 'celebrate') SH.drawFx(g, 'checkmark', fxFrame('checkmark', c.animT0, t), fxX, fxY);
        else if (st === 'limited') SH.drawFx(g, 'low_battery', fxFrame('low_battery', 0, t), fxX, fxY);
        else if (st === 'error') SH.drawFx(g, 'error', fxFrame('error', 0, t), fxX, fxY);
        else if (st === 'waiting') SH.drawFx(g, 'alert', fxFrame('alert', 0, t), fxX, fxY - (scene.reduced || scene.tick % 8 < 4 ? 0 : 2));
        else if (st === 'thinking' && !c.walking(t) && t >= c.talkUntil) SH.drawFx(g, 'thinking_dots', fxFrame('thinking_dots', 0, t), fxX + 2, fxY - 2);
        else if (c.animName === 'sleep' || c.animName === 'sleep_bed') SH.drawFx(g, 'zz', fxFrame('zz', 0, t), fxX, fxY + (c.animName === 'sleep_bed' ? 8 : 4)); // doze_desk has its z's in the row
        // r20b: the carried report rides right of the head tag (centred on it covered the engine name: "CLA✉")
        if (c.errand && c.errand.carry && c.walking(t) && c.dir !== 'side') {
          const ex = engine && !atDesk ? tagRight + 5 : cx;
          const ey = engine && !atDesk ? by + 3 : top - 3;
          SH.drawFx(g, 'envelope', fxFrame('envelope', 0, t), ex * PX, ey * PX);
        }
        continue;
      }
      // fallback props
      if (st === 'limited' && (scene.reduced || scene.tick % 10 < 7)) g.drawImage(S.props.battery, cx + Math.round(c.sprite.bw / 2) - 2, top + 2);
      if (st === 'idle' && c.seated() && c.loc.room === 'lounge') {
        const rise = scene.reduced ? 0 : Math.floor(scene.tick / 3) % 6;
        g.drawImage(S.props.z, cx + Math.round(c.sprite.bw / 2) - 1, top - 2 - rise);
        if (rise > 2 || scene.reduced) g.drawImage(S.props.zs, cx + Math.round(c.sprite.bw / 2) + 4, top - 7 - rise);
      }
    }
    g.globalAlpha = 1;
    // flying envelopes / paper planes
    for (const f of scene.flights) {
      const p = Math.min(1, (t - f.t0) / f.dur);
      const e = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
      const x = f.x0 + (f.x1 - f.x0) * e;
      const y = f.y0 + (f.y1 - f.y0) * e - Math.sin(Math.PI * p) * 26;
      toUnits(g);
      g.fillStyle = f.kind === 'reply' ? 'rgba(61,220,132,0.7)' : 'rgba(255,216,74,0.7)';
      for (let i = 1; i <= 3; i++) {
        const pp = Math.max(0, p - i * 0.05);
        const ee = pp < 0.5 ? 2 * pp * pp : 1 - Math.pow(-2 * pp + 2, 2) / 2;
        g.fillRect(Math.round(f.x0 + (f.x1 - f.x0) * ee), Math.round(f.y0 + (f.y1 - f.y0) * ee - Math.sin(Math.PI * pp) * 26), 1, 1);
      }
      if (SH && SH.ready && SH.fx) {
        toPx(g);
        const name = f.kind === 'reply' ? 'envelope' : 'paper_plane';
        const a = SH.fxAnim(name);
        const fr = name === 'paper_plane' ? Math.min(a.frames - 1, Math.floor(p * a.frames)) : fxFrame(name, f.t0, t);
        const flipX = f.x1 < f.x0 && name === 'paper_plane';
        if (flipX) {
          g.save();
          g.translate(x * PX * 2, 0);
          g.scale(-1, 1);
        }
        SH.drawFx(g, name, fr, x * PX, y * PX);
        if (flipX) g.restore();
      } else {
        g.drawImage(f.kind === 'reply' ? S.props.envelopeReply : S.props.envelope, Math.round(x - 3), Math.round(y - 2));
      }
    }
    toUnits(g);
  }
  function headroom(c) {
    const hasIdx = c.role !== 'angpao' && !c.agent.resident && ((c.agent.index || 1) > 1 || (c.agent.index === 1 && roleCount(c.role) > 1));
    if (c.agent.resident) return 3;
    return c.atDesk() && !hasIdx ? 2 : 7;
  }
  function roleCount(role) {
    let n = 0;
    for (const c of scene.ents.values()) if (c.role === role && !c.hidden && !c.removeOnArrive && !c.agent.resident) n++;
    return n;
  }

  const BUBBLE = {
    activity: ['#fffdf6', '#1d1a26', '#1d1a26'],
    think: ['#f1ecff', '#3b2a7a', '#3b2a7a'],
    wait: ['#ffd84a', '#2a2000', '#7a5a00'],
    error: ['#d93a40', '#ffffff', '#5a0a10'],
    limit: ['#241e2e', '#ffc2b0', '#ff6b5b'],
    done: ['#2fbf71', '#04210f', '#0e5a32'],
    request: ['#fff1c9', '#3a2a00', '#b07a00'],
    ack: ['#d9f6ff', '#05303d', '#1f7fa0'],
    handoff: ['#0b120e', '#ffffff', '#3ddc84'],
    user: ['#efe8ff', '#2a1f4a', '#6a52c0'],
    tip: ['#1d1a26', '#f6f1ff', '#f6c945'],
    eureka: ['#fff4b0', '#3a2a00', '#d4a20a'],
    talk: ['#ffffff', '#1d1a26', '#6a52c0'],
  };

  /** ascent/descent of the current ctx.font, measured on a probe with stacked Thai marks + Latin
   * descenders, so bubbles never clip tone marks — whatever font (system or custom) is active */
  const metricCache = new Map();
  function textBox(ctx, px) {
    const key = ctx.font;
    let m = metricCache.get(key);
    if (!m) {
      const t = ctx.measureText('ปิ่ญู้ฎฐÁgjy');
      const asc = t.actualBoundingBoxAscent || px * 0.95;
      const desc = t.actualBoundingBoxDescent || px * 0.3;
      m = { asc: Math.max(asc, px * 0.8), desc: Math.max(desc, px * 0.22) };
      metricCache.set(key, m);
    }
    return m;
  }
  O.clearCanvasFontCache = () => metricCache.clear();

  function drawBubble(ctx, b, fontPx, unit) {
    const [bg, fg, border] = BUBBLE[b.type] || BUBBLE.activity;
    const pad = Math.round(fontPx * 0.5);
    const m = textBox(ctx, fontPx);
    const w = Math.round(b.w);
    const h = Math.round(m.asc + m.desc + pad * 0.9);
    const x = Math.round(b.rx);
    const y = Math.round(b.ry);
    const u = Math.max(1, Math.round(unit / 1.5));
    ctx.fillStyle = border;
    ctx.fillRect(x + u, y, w - 2 * u, h);
    ctx.fillRect(x, y + u, w, h - 2 * u);
    ctx.fillStyle = bg;
    ctx.fillRect(x + u, y + u, w - 2 * u, h - 2 * u);
    if (b.tail) {
      const tx = Math.round(Math.min(x + w - 4 * u, Math.max(x + 3 * u, b.ax)));
      ctx.fillStyle = border;
      ctx.fillRect(tx - 2 * u, y + h - u, 4 * u, u * 2);
      ctx.fillRect(tx - u, y + h + u, 2 * u, u * 2);
      ctx.fillStyle = bg;
      ctx.fillRect(tx - u, y + h - u, 2 * u, u * 2);
    }
    ctx.fillStyle = fg;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'center';
    ctx.fillText(b.text, x + w / 2, Math.round(y + (h - m.asc - m.desc) / 2 + m.asc));
    return { w, h };
  }

  const LABELS = [['head', 24, 23], ['dev', 154, 23], ['qa', 220, 23], ['design', 3, 128], ['lounge', 140, 128], ['entrance', 245, 128], ['library', 326, 42]];

  function drawHUD(ctx, t) {
    const s = scene.s;
    const css = s / scene.dpr;
    const fontCss = Math.max(10, Math.min(13, css * 3.8));
    const fontPx = Math.round(fontCss * scene.dpr);
    const lf = Math.round(Math.max(9, Math.min(12, css * 3.3)) * scene.dpr);
    ctx.font = `600 ${lf}px ${O.uiFont()}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const lm = textBox(ctx, lf);
    const placed = [];
    const labels = Wd.LABELS ? Wd.LABELS : Wd.extraRows() ? LABELS.concat([['annex', 4, Wd.BASE_H + 3]]) : LABELS;
    // r20 (r19 QA: labels hid behind session tags and the "Following" chip at large sizes): the session tags first,
    // then each room label slides along its wall until it clears every tag and the chip (hidden if it cannot)
    drawSessionTags(ctx, s, css, []);
    const blocks = (scene.tagLayout || []).map((tg) => ({ x: tg.x, y: tg.y, w: tg.w, h: tg.h + 2 }));
    const chip = scene.ui && scene.ui.chip && !scene.ui.chip.hidden ? scene.ui.chip.getBoundingClientRect() : null;
    if (chip && scene.vis) {
      const r = scene.canvas.getBoundingClientRect();
      const k = scene.view.w / r.width;
      blocks.push({ x: (chip.left - r.left) * k + scene.vis.x0, y: (chip.top - r.top) * k + scene.vis.y0, w: chip.width * k, h: chip.height * k });
    }
    const hit = (a) => blocks.some((b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y);
    ctx.font = `600 ${lf}px ${O.uiFont()}`;
    for (const [k, lx, ly] of labels) {
      const txt = O.t(Wd.ROOMS[k].labelKey);
      const w = ctx.measureText(txt).width + lf * 0.8;
      const h = Math.round(lm.asc + lm.desc + lf * 0.45);
      const room = Wd.ROOMS[k];
      const maxX = room ? (room.x + room.w) * s - w : lx * s;
      const box = { x: lx * s, y: ly * s, w, h };
      while (hit(box) && box.x + lf <= maxX) box.x += lf;
      if (hit(box)) continue;
      placed.push(box);
      ctx.fillStyle = 'rgba(18,16,30,0.78)';
      ctx.fillRect(Math.round(box.x), Math.round(box.y), Math.round(w), Math.round(h));
      ctx.fillStyle = '#f6f1ff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(txt, Math.round(box.x + lf * 0.4), Math.round(box.y + (h - lm.asc - lm.desc) / 2 + lm.asc));
    }
    for (const b of blocks) placed.push(b);

    ctx.font = `600 ${fontPx}px ${O.uiFont()}`;
    const list = [];
    for (const c of scene.ents.values()) {
      if (c.hidden) continue;
      if (scene.hoverId === c.id || scene.focusId === c.id || c.dimmed) continue;
      let b = c.bubble && t < c.bubble.until ? c.bubble : null;
      if (!b) {
        c.bubble = null;
        if (c.seated() || c.status() === 'limited' || c.status() === 'error') b = c.statusBubble();
      }
      if (!b) continue;
      list.push(Object.assign({}, b, { ax: c.x * s, ay: (c.top() - headroom(c)) * s, cat: c, own: b === c.bubble }));
    }
    // round 10: on a narrow screen a crowded room (e.g. the Library full of researchers) would be all bubbles —
    // keep one status line per room (the followed cat, else the latest activity); one-off lines always show
    if (scene.s < 2.4) {
      const best = new Map();
      for (const it of list) {
        if (it.own || !it.cat || !it.cat.loc || it.type !== 'activity') continue;
        const room = it.cat.loc.room;
        const cur = best.get(room);
        const score = (x) => (scene.follow === x.cat.id ? Infinity : x.cat.activityAt || 0);
        if (!cur || score(it) > score(cur)) best.set(room, it);
      }
      for (let i = list.length - 1; i >= 0; i--) {
        const it = list[i];
        if (!it.own && it.cat && it.cat.loc && it.type === 'activity' && best.get(it.cat.loc.room) !== it) list.splice(i, 1);
      }
    }
    for (const f of scene.floaters) if (t < f.until) list.push({ text: f.text, type: f.type, ax: f.x * s, ay: f.y * s });
    scene.floaters = scene.floaters.filter((f) => t < f.until);
    // hover / focus tooltip
    const tipId = scene.focusId || scene.hoverId;
    if (tipId && scene.ents.has(tipId)) {
      const c = scene.ents.get(tipId);
      const a = c.agent;
      const txt = a.resident
        ? O.t('scene.tip.resident', { name: O.roleName(a.role), job: (O.ROLES[a.role] || {}).job || '', state: c.status() === 'thinking' ? O.t('scene.tip.talking') : O.t('scene.tip.free') })
        : c.role === 'angpao' && sessionOfCat(c)
          ? `${O.roleName('angpao')} · ${sessionOfCat(c).titleFull || (O.sessionTitle ? O.sessionTitle(sessionOfCat(c)) : sessionOfCat(c).title || '')}${O.sourceLabel && O.sourceLabel(sessionOfCat(c).source) ? ' · ' + O.sourceLabel(sessionOfCat(c).source) : ''} · ${poseText(c) || O.STATUS[a.status] || a.status}`
          : `${O.roleName(a.role)}${a.index > 1 ? ' #' + a.index : ''}${a.topicFull ? ' · ' + a.topicFull : ''} · ${O.engineLabel(c.engine())}${a.taskType && O.taskTypeLabel(a.taskType) ? ' · ' + O.taskTypeLabel(a.taskType) : ''} · ${poseText(c) || O.STATUS[a.status] || a.status}${a.activity && !poseText(c) ? ' — ' + O.truncate(O.srvText(a.activity, a), 28) : ''}`;
      list.push({ text: txt, type: 'tip', ax: c.x * s, ay: (c.top() - headroom(c) - 5) * s, prio: 1 });
    }
    list.sort((a, b) => (b.prio || 0) - (a.prio || 0) || a.ay - b.ay);
    const pad = Math.round(fontPx * 0.5);
    const bm = textBox(ctx, fontPx);
    const H = Math.round(bm.asc + bm.desc + pad * 0.9);
    const vis = scene.vis; // r18: the on-screen rect in HUD coords (camera) — bubbles stay inside the view
    for (const b of list) {
      // a cat (or floater) off screen: no bubble pinned to the view edge pointing at nothing
      if (b.ax < vis.x0 || b.ax > vis.x1 || b.ay < vis.y0 - H || b.ay > vis.y1 + H * 3) continue;
      const w = Math.max(b.minW ? (b.minW * fontPx) / 12 : 0, ctx.measureText(b.text).width + pad * 2);
      const x = Math.max(vis.x0 + 2, Math.min(vis.x1 - w - 2, b.ax - w / 2));
      let y = b.ay - H - (b.bounce && !scene.reduced && scene.tick % 8 < 4 ? Math.round(2 * scene.dpr) : 0);
      for (let guard = 0; guard < 8; guard++) {
        const hit = placed.find((p) => x < p.x + p.w + 2 && x + w + 2 > p.x && y < p.y + p.h + 2 && y + H + 2 > p.y);
        if (!hit) break;
        y = hit.y - H - 3;
      }
      y = Math.max(vis.y0 + 2, y);
      b.rx = x;
      b.ry = y;
      b.w = w;
      b.tail = Math.abs(y - (b.ay - H)) < H * 1.5;
      const r = drawBubble(ctx, b, fontPx, Math.min(css, 3) * scene.dpr); // borders stay thin when zoomed in
      placed.push({ x, y, w: r.w, h: r.h });
    }
  }

  /** round 9: a small session-title tag above every อั่งเปา — the selected session's bright, the others dimmed */
  const tagColors = { at: 0, v: null };
  function tagPalette() {
    const t = now();
    if (tagColors.v && t - tagColors.at < 1000) return tagColors.v;
    const cs = getComputedStyle(document.documentElement);
    const v = (n, d) => (cs.getPropertyValue(n) || '').trim() || d;
    tagColors.at = t;
    tagColors.v = {
      onBg: v('--tag-on-bg', '#f4c542'), onFg: v('--tag-on-fg', '#1a1424'), offBg: v('--tag-off-bg', 'rgba(18,16,30,0.82)'), offFg: v('--tag-off-fg', '#c2bad8'), edge: v('--tag-edge', '#0b0a12'),
      // r19: source badge colours (style.css --src-*)
      src: { office: v('--src-office', '#6a48f0'), vscode: v('--src-vscode', '#1a5fd6'), cli: v('--src-cli', '#3a3f4b'), codex: v('--src-codex', '#0b7a53') },
      srcFg: v('--src-fg', '#ffffff'),
      kidFg: v('--tag-kid-fg', '#f4f0fb'), // v1.8.2: a child's topic tag (on --tag-off-bg)
    };
    return tagColors.v;
  }
  /** r19: the session record an orchestrator cat sits for (state.sessions, incl. VS Code / terminal / Codex ones) */
  function sessionOfCat(c) {
    const sid = (c.seat && c.seat.sessionId) || (c.agent && c.agent.sessionId);
    return sid ? (scene.sessions || []).find((x) => x.sessionId === sid) || null : null;
  }
  const SRC_SHORT = { office: 'src.short.office', vscode: 'src.short.vscode', cli: 'src.short.cli', codex: 'src.short.codex' };
  /** a pixel icon (util.js O.SRC_ICON) at device px (x, y), `u` device px per icon pixel */
  function drawSrcIcon(ctx, src, x, y, u) {
    const rows = O.SRC_ICON && O.SRC_ICON[src];
    if (!rows) return 0;
    rows.forEach((r, j) => {
      for (let i = 0; i < r.length; i++) if (r[i] === '#') ctx.fillRect(x + i * u, y + j * u, u, u);
    });
    return rows[0].length * u;
  }
  /**
   * r19 — the tag over every อั่งเปา: [source badge: pixel icon + "VS Code"] "อั่งเปา · <session title ≤ 28>".
   * Several orchestrators share the boss room, so tags must not pile up (owner: readable, not cluttered):
   *   · the followed cat always gets its full tag (drawn first, others move out of its way); hovering / Tab-focusing a cat
 *     shows its full title in the tooltip;
   *   · zoomed in (≥ 3.4 css px per unit) or a lone อั่งเปา → full tags wherever they fit;
   *   · otherwise a tag that would collide collapses to just its source badge, and a badge that still collides is
   *     staggered upward — the title is one hover / Tab / zoom away (and always in the monitor list + reader header).
   */
  function drawSessionTags(ctx, s, css, placed) {
    const byId = new Map((scene.sessions || []).map((x) => [x.sessionId, x]));
    const pal = tagPalette();
    const f = Math.round(Math.max(11, Math.min(13, css * 3.4)) * scene.dpr);
    const u = Math.max(1, Math.round(scene.dpr));
    const iu = Math.max(1, Math.round((f * 0.72) / 5)); // icon pixel (5 rows ≈ 0.72 × the font size)
    ctx.font = `700 ${f}px ${O.uiFont()}`;
    const m = textBox(ctx, f);
    const pad = Math.round(f * 0.45);
    const H = Math.round(m.asc + m.desc + f * 0.5);
    const vis = scene.vis;
    const layout = [];
    const rank = (c) => (scene.follow === c.id ? 3 : scene.hoverId === c.id || scene.focusId === c.id ? 2 : 0) + (c.dimmed ? -1 : 0);
    const cats = [...scene.ents.values()].filter((c) => !c.hidden && c.role === 'angpao' && !c.removeOnArrive && c.seat && c.seat.sessionId && byId.get(c.seat.sessionId) && byId.get(c.seat.sessionId).state !== 'ended');
    const roomy = css >= 3.4 || cats.length <= 1;
    // v1.8.2: every spawned child with a topic gets a plain tag "พายุ #2 · <topic ≤ 28>" too. Session tags go first; a child
    // tag that would cover another tag or a face is left out (its topic is in the tooltip, the Monitor row and the drawer)
    // unless it is the followed cat or the map is zoomed in.
    const kids = [...scene.ents.values()].filter((c) => !c.hidden && c.role !== 'angpao' && !c.removeOnArrive && c.agent && !c.agent.resident && c.agent.topic);
    const kidSet = new Set(kids);
    cats.push(...kids);
    cats.sort((a, b) => rank(b) - rank(a) || (kidSet.has(a) ? 1 : 0) - (kidSet.has(b) ? 1 : 0) || a.y - b.y);
    // obstacles: tags already placed + the bodies of the other cats in view (a tag never covers a face)
    const bodies = [...scene.ents.values()].filter((x) => !x.hidden && !x.removeOnArrive).map((x) => ({ c: x, x: (x.x - 8) * s, y: (x.top() - 1) * s, w: 16 * s, h: (x.y - x.top() + 1) * s }));
    let self = null;
    const over = (x, y, w, p) => x < p.x + p.w + 2 && x + w + 2 > p.x && y < p.y + p.h + 2 && y + H + 2 > p.y;
    const hits = (x, y, w) => placed.find((p) => over(x, y, w, p)) || bodies.find((b) => b.c !== self && over(x, y, w, b));
    // when every spot is taken: the least overlap (covering another tag costs more than grazing a cat)
    const area = (x, y, w, p) => Math.max(0, Math.min(x + w, p.x + p.w) - Math.max(x, p.x)) * Math.max(0, Math.min(y + H, p.y + p.h) - Math.max(y, p.y));
    const cost = (x, y, w) => placed.reduce((n, p) => n + 3 * area(x, y, w, p), 0) + bodies.reduce((n, b) => n + (b.c !== self ? area(x, y, w, b) : 0), 0);
    for (const c of cats) {
      self = c;
      const kid = kidSet.has(c);
      const ses = kid ? { source: null, sessionId: null } : byId.get(c.seat.sessionId);
      const ax = c.x * s;
      if (ax < vis.x0 || ax > vis.x1 || c.y * s < vis.y0 || c.top() * s > vis.y1) continue; // off screen (camera)
      const on = !c.dimmed;
      const srcTxt = SRC_SHORT[ses.source] ? O.t(SRC_SHORT[ses.source]) : '';
      const title = kid ? c.agent.topic : O.truncate(O.sessionTitle ? O.sessionTitle(ses) : ses.title || '', 28);
      const txt = kid ? `${O.roleName(c.agent.role)}${c.agent.index > 1 ? ' #' + c.agent.index : ''} · ${title}` : O.roleName('angpao') + (title ? ' · ' + title : '');
      const iconW = srcTxt ? (O.SRC_ICON[ses.source] || [''])[0].length * iu : 0;
      const bw = srcTxt ? Math.round(pad * 0.8 + iconW + pad * 0.5 + ctx.measureText(srcTxt).width + pad * 0.8) : 0;
      const fullW = Math.round(ctx.measureText(txt).width + pad * 2 + bw);
      const ay = (c.top() - headroom(c)) * s;
      // inside the office AND the view (a tag never hangs in the letterbox)
      const left = Math.max(vis.x0, 0) + 2;
      const right = Math.min(vis.x1, Wd.W * s) - 2;
      const place = (w) => Math.round(Math.max(left, Math.min(right - w, ax - w / 2)));
      const yAbove = Math.round(ay - H - 2 * scene.dpr);
      const yBelow = Math.round((c.y + (c.atDesk() ? 11 : 3)) * s); // under the desk front / the feet
      // the followed cat always shows its title; a hovered / focused one gets it in the tooltip right above (drawHUD)
      const forced = rank(c) >= 3 || (kid ? css >= 3.4 : roomy);
      const iconOnly = Math.round(pad * 1.2 + iconW);
      // first fit: full above → full below → badge above / below → icon above / below (forced cats: full only)
      // a phone-size map (not zoomed in) starts at the badge: full titles there would cover the rooms
      const narrow = !scene.wide && css < 3.4;
      const tries = narrow && !forced && bw ? [] : [['full', fullW, yAbove], ['full', fullW, yBelow]];
      if (!forced && bw) tries.push(['badge', bw, yAbove], ['badge', bw, yBelow], ['icon', iconOnly, yAbove], ['icon', iconOnly, yBelow]);
      // stacked: stepped up over the tags in the way (a leader line points down to the cat)
      const stackY = (tw) => {
        let ty = yAbove;
        for (let g = 0; g < 4; g++) {
          const hit = placed.find((p) => over(place(tw), ty, tw, p));
          if (!hit) break;
          ty = hit.y - H - 4;
        }
        return ty;
      };
      if (!forced && bw) tries.push(['badge', bw, stackY(bw)], ['icon', iconOnly, stackY(iconOnly)]);
      else tries.push(['full', fullW, stackY(fullW)]);
      let pick = tries.find(([, tw, ty]) => !hits(place(tw), ty, tw) && ty >= Math.max(vis.y0, 0) + 2);
      if (!pick && kid && !forced) continue; // a crowded child tag stays out of the way
      if (!pick) pick = tries.slice(forced || narrow ? 0 : 4).reduce((best, t) => (cost(place(t[1]), t[2], t[1]) < cost(place(best[1]), best[2], best[1]) ? t : best));
      let mode = pick[0];
      let w = pick[1];
      let x = place(w);
      let y = pick[2];
      for (let guard = 0; guard < 4; guard++) {
        const hit = placed.find((p) => over(x, y, w, p)); // stagger only off other tags (bodies were weighed above)
        if (!hit) break;
        const y2 = y >= ay ? hit.y + hit.h + 4 : hit.y - H - 4;
        if (cost(x, y2, w) > cost(x, y, w)) break; // stepping would cover more than it uncovers
        y = y2;
      }
      y = Math.max(Math.max(vis.y0, 0) + 2, Math.min(vis.y1 - H - 2, y));
      ctx.globalAlpha = on ? 1 : 0.8;
      ctx.fillStyle = pal.edge;
      ctx.fillRect(x - u, y - u, w + 2 * u, H + 2 * u);
      // a tiny pointer to the cat: down to the head (tag above) or up to the desk (tag below); a thin leader when staggered
      if (y >= ay) {
        if (y - yBelow < H) ctx.fillRect(Math.round(ax - 2 * u), y - 2 * u, 4 * u, 2 * u);
      } else if (Math.abs(y + H - ay) < H) ctx.fillRect(Math.round(ax - 2 * u), y + H, 4 * u, 2 * u);
      else ctx.fillRect(Math.round(ax - u / 2), y + H, u, Math.max(0, Math.round(ay - y - H)));
      // a child tag is the quiet dark one, bright only while it is followed
      const bright = on && (!kid || rank(c) >= 3);
      if (mode === 'full') {
        ctx.fillStyle = bright ? pal.onBg : pal.offBg;
        ctx.fillRect(x + bw, y, w - bw, H);
      }
      const baseY = Math.round(y + (H - m.asc - m.desc) / 2 + m.asc);
      if (bw) {
        ctx.fillStyle = pal.src[ses.source] || pal.edge;
        ctx.fillRect(x, y, mode === 'icon' ? w : bw, H);
        ctx.fillStyle = pal.srcFg;
        const ix = mode === 'icon' ? Math.round(x + (w - iconW) / 2) : Math.round(x + pad * 0.8);
        drawSrcIcon(ctx, ses.source, ix, Math.round(y + (H - 5 * iu) / 2), iu);
        if (mode !== 'icon') {
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
          ctx.fillText(srcTxt, ix + iconW + Math.round(pad * 0.5), baseY);
        }
      }
      if (mode === 'full') {
        ctx.fillStyle = bright ? pal.onFg : kid ? pal.kidFg : pal.offFg;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(txt, x + bw + (w - bw) / 2, baseY);
      }
      ctx.globalAlpha = 1;
      placed.push({ x, y, w, h: H + 2 * u });
      layout.push({ sessionId: ses.sessionId, catId: c.id, kind: kid ? 'child' : 'session', mode, x, y, w, h: H });
    }
    scene.tagLayout = layout;
    ctx.textAlign = 'left';
  }

  /** r18: draw the world into the low-res buffer (scene ticks, ~14 fps), then compose it through the camera */
  function render(t) {
    renderWorld(t);
    composite(t);
  }
  function renderWorld(t) {
    const g = scene.g;
    const env = buildEnv(t);
    g.imageSmoothingEnabled = false;
    if (Wd.drawBackdrop) {
      // v1.9.2 highrise: the animated city goes UNDER the background — its window glass is see-through
      toUnits(g);
      Wd.drawBackdrop(g, env, t);
    }
    toPx(g);
    g.drawImage(scene.bg, 0, 0);
    toUnits(g);
    if (!scene.night) Wd.drawSunbeams(g);
    const items = [];
    for (const f of Wd.FURNITURE) items.push({ y: f.y, f });
    for (const c of scene.ents.values()) if (!c.hidden) items.push({ y: Wd.catZ && c.seated() ? Wd.catZ(c.loc, c.animName, c.y) : c.y, c });
    items.sort((a, b) => a.y - b.y || (a.c ? -1 : 1));
    for (const it of items) {
      if (it.f) {
        toUnits(g);
        it.f.draw(g, env);
      } else drawCat(g, it.c, t);
    }
    toUnits(g);
    if (scene.night) Wd.applyLightmap(g, scene.light, env);
    Wd.drawEmissive(g, env);
    drawOverlays(g, t);
    toPx(g);
    scene.flights = scene.flights.filter((f) => {
      if (t - f.t0 >= f.dur) {
        if (f.onDone) f.onDone();
        return false;
      }
      return true;
    });
  }

  /** stage colours from the design tokens (cached; the theme can change at runtime) */
  const frameColors = { at: 0, v: null };
  function framePalette() {
    const t = now();
    if (frameColors.v && t - frameColors.at < 1000) return frameColors.v;
    const cs = getComputedStyle(document.documentElement);
    const v = (n, d) => (cs.getPropertyValue(n) || '').trim() || d;
    frameColors.at = t;
    frameColors.v = { bg: v('--stage-bg', '#0b0a12'), ring: v('--border-strong', '#5c5480') };
    return frameColors.v;
  }

  /** The one place the camera is applied: blit the world buffer at camera scale + whole-pixel offset, then the
   *  HUD (labels, bubbles, tooltips, session tags) in the same translated space. Cheap enough for every frame. */
  function composite(t) {
    const ctx = scene.ctx;
    const cam = scene.cam;
    const view = scene.view;
    if (!cam || !view.w) return;
    const o = Cam.offset(cam, view);
    const ww = Math.round(Wd.W * cam.S);
    const wh = Math.round(Wd.H * cam.S);
    const pal = framePalette();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    // letterbox (whole office smaller than the view): stage background + the pixel frame around the office
    if (o.x > 0 || o.y > 0 || o.x + ww < view.w || o.y + wh < view.h) {
      ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, view.w, view.h);
      const u = Math.max(1, Math.round(3 * scene.dpr));
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillRect(o.x, o.y, ww + 4 * u, wh + 4 * u); // hard pixel drop shadow (bottom-right)
      ctx.fillStyle = pal.ring;
      ctx.fillRect(o.x - 2 * u, o.y - 2 * u, ww + 4 * u, wh + 4 * u);
      ctx.fillStyle = '#000';
      ctx.fillRect(o.x - u, o.y - u, ww + 2 * u, wh + 2 * u);
    }
    ctx.drawImage(scene.low, 0, 0, scene.low.width, scene.low.height, o.x, o.y, ww, wh);
    scene.s = cam.S;
    scene.vis = { x0: -o.x, y0: -o.y, x1: view.w - o.x, y1: view.h - o.y };
    ctx.setTransform(1, 0, 0, 1, o.x, o.y);
    drawHUD(ctx, t);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    scene.camDirty = false;
  }

  function update(t) {
    const dt = Math.min(250, Math.max(0, t - (scene.lastUpdate || t)));
    scene.lastUpdate = t;
    for (const c of [...scene.ents.values()]) c.step(dt);
    if (Wd.entranceDoor) Wd.entranceDoor.update(t); // v1.9.2: the entrance elevator door plays open / closed
    scene.pendingAcks = scene.pendingAcks.filter((p) => {
      if (t > p.until) return false;
      const c = findCat(p.role, p.engine);
      if (c && c.seated() && (!p.engine || c.agent.engine === p.engine)) {
        c.say(O.t('bubble.ack'), 'ack', 2600);
        return false;
      }
      return true;
    });
    // chat-busy residents expire → back to the sofa
    let changed = false;
    for (const [role, b] of scene.chatBusy) {
      if (t > b.until) {
        scene.chatBusy.delete(role);
        changed = true;
      }
    }
    if (changed) assignTargets(false);
    // r20 v2: idle time moves cats (desk doze → office bed); re-plan once a second (assign() is a no-op when unchanged)
    if (v2() && t - (scene.replanAt || 0) > 1000) {
      scene.replanAt = t;
      assignTargets(false);
    }
  }

  /** v1.8.2: does anything on the map move right now (or did the user just touch it)? */
  function lively(t) {
    if (scene.flights.length || scene.floaters.length || scene.drag || scene.pinch || scene.goal || scene.camDirty) return true;
    if (t - (scene.pokeAt || 0) < QUIET_AFTER_MS) return true;
    if (Wd.entranceDoor && Wd.entranceDoor.animating()) return true; // v1.9.2: the doors are moving / held open
    for (const c of scene.ents.values()) {
      if (c.hidden) continue;
      if (c.path.length || (c.bubble && now() < c.bubble.until)) return true;
      const st = c.status();
      if (st === 'working' || st === 'thinking' || st === 'waiting' || st === 'error') return true;
    }
    return false;
  }
  function loop(ts) {
    const shot = /[?&]shot=1/.test(window.location.search); // screenshot mode keeps its fixed setInterval pace
    if (!shot) scene.raf = document.hidden ? 0 : requestAnimationFrame(loop);
    if (document.hidden && !shot) return; // resumed by visibilitychange
    const quiet = !shot && !scene.reduced && !lively(ts);
    scene.quiet = quiet;
    const fm = scene.reduced || quiet ? IDLE_FRAME_MS : FRAME_MS;
    const due = ts - scene.last >= fm * 0.85;
    if (due) {
      scene.last = ts;
      scene.tick++;
      update(ts);
      renderWorld(ts);
      keepWelcomeInView();
      if (scene.follow) renderChip();
    }
    // the camera eases on every display frame (60 fps); the world itself still ticks at ~14 fps
    const moved = stepCamera(ts);
    if (due || moved || scene.camDirty) composite(ts);
  }

  /* ---------------- camera (r18): zoom · pan · follow a cat ----------------
   * Gestures: click a cat = select + follow (zooms to ~2× when wider) · double-click a cat (or Enter, or the
   * chip's Chat button) = open its chat / drawer as before · wheel / pinch = zoom toward the pointer ·
   * drag = pan (releases the follow) · + / − / 0 = zoom in / out / whole office · arrows / WASD = pan when
   * zoomed in · [ / ] = previous / next cat · F = follow the focused cat · Esc = stop following. */
  const world = () => ({ W: Wd.W, H: Wd.H });
  const followPoint = (c) => ({ cx: c.x, cy: c.y - 10 });
  const isWide = () => window.matchMedia('(min-width: 1024px)').matches;

  function setCam(next, touched) {
    if (touched) scene.camTouched = true;
    const c = Cam.clampCenter({ S: Cam.clampScale(next.S, scene.lim), cx: next.cx, cy: next.cy }, scene.view, world(), scene.pad);
    if (Cam.same(c, scene.cam)) return false;
    scene.cam = c;
    scene.camDirty = true;
    camChanged();
    return true;
  }
  /** one display frame: ease toward the followed cat, or toward a pending zoom / reveal goal */
  function stepCamera(ts) {
    const dt = Math.min(100, Math.max(0, ts - (scene.camT || ts)));
    scene.camT = ts;
    if (!scene.cam) return false;
    let target = null;
    if (scene.follow) {
      const c = scene.ents.get(scene.follow);
      if (!c || c.hidden || c.removeOnArrive) {
        release(true);
        return false;
      }
      const p = followPoint(c);
      target = Cam.clampCenter({ S: Cam.clampScale(scene.goalS || scene.cam.S, scene.lim), cx: p.cx, cy: p.cy }, scene.view, world(), scene.pad);
    } else if (scene.goal) target = Cam.clampCenter({ S: Cam.clampScale(scene.goal.S, scene.lim), cx: scene.goal.cx, cy: scene.goal.cy }, scene.view, world(), scene.pad);
    if (!target) return false;
    const next = Cam.followStep(scene.cam, target, dt, scene.reduced);
    if (Cam.same(next, target)) {
      scene.goal = null;
      if (scene.goalS && next.S === target.S) scene.goalS = null;
    }
    return setCam(next);
  }
  /** is the cat on screen (with a margin as a fraction of the view)? */
  function inView(c, margin) {
    const v = Cam.visibleWorld(scene.cam, scene.view);
    const mx = (v.x1 - v.x0) * (margin || 0);
    const my = (v.y1 - v.y0) * (margin || 0);
    return c.x >= v.x0 + mx && c.x <= v.x1 - mx && c.top() >= v.y0 + my && c.y <= v.y1 - my;
  }
  function revealCat(c) {
    if (!c || !scene.cam || inView(c, 0.08)) return;
    const p = followPoint(c);
    scene.goal = { S: scene.cam.S, cx: p.cx, cy: p.cy };
  }
  /** round 12: a welcomed newcomer stays in view while it walks in and waves (zoomed-in / narrow views) */
  function keepWelcomeInView() {
    const id = scene.welcomeCam;
    if (!id || scene.follow || scene.goal || scene.drag || scene.pinch) return;
    const c = scene.ents.get(id);
    if (!c) {
      scene.welcomeCam = null;
      return;
    }
    revealCat(c);
  }

  /** zoom UI, pan hint, touch-action and cursor follow the camera — DOM writes only when something changed */
  function camChanged() {
    const cam = scene.cam;
    const lim = scene.lim;
    const pan = Cam.canPan(cam, scene.view, world());
    const zoomed = Cam.isZoomed(cam, lim);
    const atMax = cam.S >= lim.max * 0.999;
    const key = `${pan.x}|${pan.y}|${zoomed}|${atMax}`;
    if (key === scene.camUi) return;
    scene.camUi = key;
    const frame = scene.canvas.parentElement;
    frame.dataset.pan = String(pan.x || pan.y);
    frame.dataset.zoomed = String(zoomed);
    // touch: a sideways-only pan leaves vertical swipes to the page; once the map pans both ways it owns the gesture
    scene.canvas.style.touchAction = pan.y ? 'none' : 'pan-y';
    const ui = scene.ui;
    if (ui.zin) ui.zin.setAttribute('aria-disabled', String(atMax));
    if (ui.zout) ui.zout.setAttribute('aria-disabled', String(!zoomed));
    if (ui.fit) ui.fit.setAttribute('aria-disabled', String(!zoomed && !pan.x && !pan.y));
  }

  function zoomTo(S2, anchor) {
    scene.camTouched = true;
    const S = Cam.clampScale(S2, scene.lim);
    if (scene.follow) {
      scene.goalS = S;
      return;
    }
    const a = anchor || { x: scene.view.w / 2, y: scene.view.h / 2 };
    scene.goal = Cam.zoomAt(scene.cam, S, a.x, a.y, scene.view, world(), scene.lim, scene.pad);
  }
  /** + / − buttons and keys: crisp whole-sheet-pixel steps (animated; reduced motion snaps) */
  function zoomStep(dir, anchor) {
    const from = (scene.follow && scene.goalS) || (scene.goal && scene.goal.S) || scene.cam.S;
    zoomTo(Cam.stepScale(from, dir, PX, scene.lim), anchor);
  }
  /** "Fit": the whole office */
  function zoomFit() {
    release(true);
    scene.goal = { S: scene.lim.min, cx: Wd.W / 2, cy: Wd.H / 2 };
    scene.camTouched = !scene.wide; // wide screens: fit is the default view, so a resize keeps fitting
  }
  function follow(id, zoom) {
    const c = id && scene.ents.get(id);
    if (!c) return false;
    scene.follow = c.id;
    scene.goal = null;
    scene.camTouched = true;
    if (zoom !== false && scene.cam) scene.goalS = Cam.followScale(scene.cam, PX, scene.lim);
    renderChip();
    return true;
  }
  /** stop following; `notify` = the release came from the map (drag, Esc, ×), so the drawer's Follow resets too */
  function release(notify) {
    if (!scene.follow) return;
    scene.follow = null;
    scene.goalS = null;
    renderChip();
    if (notify && O.Drawer && O.Drawer.unfollow) O.Drawer.unfollow();
  }
  function openCat(c) {
    if (O.Sound) O.Sound.unlock();
    if (c && scene.onCatClick) scene.onCatClick(c.role, c.agent, c.engine(), catInfo(c));
  }
  /** "Following: <cat> · role" chip with Chat and × (only DOM writes when the text changes) */
  function renderChip() {
    const ui = scene.ui;
    if (!ui.chip) return;
    const c = scene.follow && scene.ents.get(scene.follow);
    if (!c) {
      if (!ui.chip.hidden) {
        ui.chip.hidden = true;
        scene.pad = safePad(scene.dpr);
      }
      ui.chipKey = '';
      return;
    }
    const a = c.agent;
    const ses = c.role === 'angpao' ? sessionOfCat(c) : null;
    const name = O.roleName(a.role) + (a.index > 1 && c.role !== 'angpao' ? ' #' + a.index : '') + (ses ? ' · ' + O.truncate(O.sessionTitle ? O.sessionTitle(ses) : ses.title || '', 28) : a.topic && !a.resident ? ' · ' + a.topic : '');
    const job = (O.ROLES[a.role] || {}).job || '';
    const src = O.sourceLabel ? O.sourceLabel((ses && ses.source) || a.source) : '';
    const role = a.resident ? job : [src, job, O.engineLabel(c.engine())].filter(Boolean).join(' · ');
    const key = `${O.getLang ? O.getLang() : ''}|${O.isViewer && O.isViewer() ? 'v' : 'c'}|${name}|${role}|${c.status()}`;
    if (key !== ui.chipKey) {
      ui.chipKey = key;
      ui.chipName.textContent = name;
      ui.chipRole.textContent = role;
      ui.chipRole.hidden = !role;
      ui.chipDot.dataset.s = c.status();
      // r19 viewer: the chip's button reopens the cat's read-only transcript (console: its chat)
      const viewer = O.isViewer && O.isViewer();
      if (ui.chipChatText) ui.chipChatText.textContent = O.t(viewer ? 'map.read' : 'map.chat');
      ui.chipChat.setAttribute('aria-label', O.t(viewer ? 'map.readWith' : 'map.chatWith', { name }));
    }
    if (ui.chip.hidden) {
      ui.chip.hidden = false;
      scene.pad = safePad(scene.dpr);
    }
  }

  /* ---------------- sizing & input ---------------- */
  function resize() {
    const frame = scene.canvas.parentElement;
    const wide = isWide();
    const dpr = window.devicePixelRatio || 1;
    const cssW = Math.max(160, frame.clientWidth);
    // wide: the canvas is the whole stage frame (laid out by CSS, never by the canvas → no overlap with the dock);
    // narrow: full width, tall enough that a cat is still ≥ ~40 css px at the default zoom (swipe to pan)
    const cssH = wide ? Math.max(120, frame.clientHeight) : Math.round(Wd.H * Math.max(cssW / Wd.W, MIN_CSS_PER_UNIT));
    const view = { w: Math.max(1, Math.floor(cssW * dpr)), h: Math.max(1, Math.floor(cssH * dpr)) };
    const contain = Cam.containScale(view, world());
    // the whole office at the largest whole-sheet-pixel scale that fits (crisp); fractional only when that
    // would waste > 14% of the space (nearest-neighbour + image-rendering: pixelated keep it sharp either way)
    const k = contain / PX;
    const ki = Math.floor(k);
    const fit = ki >= 1 && ki / k >= 0.86 ? ki * PX : contain;
    // r18 QA: the top zoom is exactly MAX_ZOOM × the fit (it was × contain → 3.97×); a crisp fit gives a crisp max.
    // Below ~2 device px per world unit (1 per sheet pixel) the fit has to drop sheet pixels: that happens only for a
    // map narrower than 768 device px (e.g. 1440 css wide at dpr 1 with the side panel) — zoom in for 1:1 there.
    const lim = { min: fit, max: fit * Cam.MAX_ZOOM };
    const prev = scene.cam;
    const prevLim = scene.lim;
    scene.view = view;
    scene.lim = lim;
    scene.pad = safePad(dpr);
    scene.wide = wide;
    scene.dpr = dpr;
    scene.canvas.width = view.w;
    scene.canvas.height = view.h;
    scene.canvas.style.width = view.w / dpr + 'px';
    scene.canvas.style.height = view.h / dpr + 'px';
    if (!prev || !scene.camTouched) {
      // default view: wide = the whole office; narrow = fill the height, start on the busy middle (Dev / QA)
      const S = wide ? fit : Cam.clampScale(Cam.coverHeightScale(view, world()), lim);
      const half = view.w / 2 / S;
      const cx = Wd.W * S > view.w ? half + (Wd.W - 2 * half) * 0.45 : Wd.W / 2;
      scene.cam = Cam.clampCenter({ S, cx, cy: Wd.H / 2 }, view, world());
    } else {
      // keep the zoom factor (relative to fit) and the centre across resizes / the chat drawer opening
      scene.cam = Cam.clampCenter({ S: Cam.clampScale((prev.S / prevLim.min) * lim.min, lim), cx: prev.cx, cy: prev.cy }, view, world());
    }
    scene.goal = null;
    scene.camUi = null;
    camChanged();
    render(performance.now());
  }

  /** r19 (r18 QA): the zoom controls cover the map's bottom-right corner and the follow chip its bottom-left — the camera
   *  may scroll this far past the office edge so a followed cat is never hidden under them (device px) */
  function safePad(dpr) {
    const ctl = scene.ui && scene.ui.ctl;
    const chip = scene.ui && scene.ui.chip;
    const r = ctl ? ctl.getBoundingClientRect().width + 12 : 56;
    const b = chip && !chip.hidden ? chip.getBoundingClientRect().height + 12 : 0;
    return { l: 0, t: 0, r: Math.round(r * dpr), b: Math.round(b * dpr) };
  }
  /** pointer → device px inside the canvas */
  function toDevice(ev) {
    const r = scene.canvas.getBoundingClientRect();
    return { x: ((ev.clientX - r.left) / r.width) * scene.view.w, y: ((ev.clientY - r.top) / r.height) * scene.view.h, k: scene.view.w / r.width };
  }
  /** pointer → world units, through the camera (hit-testing, hover) */
  function toLogical(ev) {
    const p = toDevice(ev);
    return Cam.screenToWorld(scene.cam, scene.view, p.x, p.y);
  }
  function hitTest(p) {
    const list = [...scene.ents.values()].filter((c) => !c.hidden).sort((a, b) => b.y - a.y);
    for (const c of list) {
      const hw = useSheet(c.sheetKey) ? 8 * CAT_K : c.sprite.bw / 2 + 2;
      if (p.x >= c.x - hw && p.x <= c.x + hw && p.y >= c.top() - 10 && p.y <= c.y + 1) return c;
    }
    return null;
  }
  function focusOrder() {
    return [...scene.ents.values()]
      .filter((c) => !c.hidden && !c.removeOnArrive)
      .sort((a, b) => ROLE_RANK(a.role) - ROLE_RANK(b.role) || (a.agent.index || 1) - (b.agent.index || 1));
  }
  function poseText(c) {
    // r20 (r19 QA): only a PAUSED session is "asleep (session paused)"; an idle VS Code / CLI orchestrator just dozes
    if (c.pose === 'sleep-desk') return O.t('scene.pose.sleepDesk');
    if (c.dozing(now()) || (v2() && c.seated() && (c.activity === 'doze_desk' || (c.role === 'angpao' && c.activity === 'sleep_bed')))) return O.t('scene.pose.doze');
    if (c.pose === 'nap') return O.t('scene.pose.nap');
    return '';
  }
  function describeCat(c) {
    const a = c.agent;
    if (poseText(c)) return O.t('scene.focus.agent', { who: O.roleName(a.role) + (a.index > 1 ? ' #' + a.index : ''), engine: O.engineLabel(c.engine()), status: poseText(c), activity: '' });
    if (a.resident) return O.t('scene.focus.resident', { name: O.roleName(a.role), job: (O.ROLES[a.role] || {}).job || '' });
    const text = O.t('scene.focus.agent', { who: O.roleName(a.role) + (a.index > 1 ? ' #' + a.index : ''), engine: O.engineLabel(c.engine()), status: O.STATUS[a.status] || a.status, activity: a.activity ? ' — ' + a.activity : '' });
    // the canvas marker is visual only — screen-reader users hear the same warning
    return isFullCat(c) ? text + ' · ' + O.t('fa.badge') : text;
  }
  function catInfo(c) {
    return { id: c.id, agentId: c.agent.agentId, sessionId: (c.seat && c.seat.sessionId) || c.agent.sessionId || null, pose: c.pose, seat: c.seat };
  }
  function setFocus(c) {
    scene.focusId = c ? c.id : null;
    if (scene.onFocusCat) scene.onFocusCat(c ? describeCat(c) : '');
  }

  /** the pixel zoom controls + "Following" chip that sit on the map (index.html #mapCtl / #mapFollow) */
  function initMapControls(frame) {
    const $ = (id) => document.getElementById(id);
    const ui = (scene.ui = {
      ctl: $('mapCtl'), zin: $('mapZoomIn'), zout: $('mapZoomOut'), fit: $('mapFit'),
      chip: $('mapFollow'), chipName: $('mapFollowName'), chipRole: $('mapFollowRole'), chipDot: $('mapFollowDot'),
      chipChat: $('mapFollowChat'), chipChatText: $('mapFollowChatText'), chipStop: $('mapFollowStop'), chipKey: '',
    });
    const on = (el, fn) => el && el.addEventListener('click', () => {
      if (el.getAttribute('aria-disabled') === 'true') return;
      fn();
    });
    on(ui.zin, () => zoomStep(1));
    on(ui.zout, () => zoomStep(-1));
    on(ui.fit, zoomFit);
    on(ui.chipChat, () => openCat(scene.follow && scene.ents.get(scene.follow)));
    on(ui.chipStop, () => {
      release(true);
      scene.canvas.focus({ preventScroll: true });
    });
    // Esc anywhere on the map (canvas, controls, chip) stops following
    frame.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape' || !scene.follow) return;
      ev.preventDefault();
      ev.stopPropagation();
      release(true);
    });
  }

  O.Scene = {
    init(canvas, opts) {
      scene.canvas = canvas;
      scene.ctx = canvas.getContext('2d');
      scene.low = document.createElement('canvas');
      scene.low.width = Wd.W * PX;
      scene.low.height = Wd.H * PX;
      scene.g = scene.low.getContext('2d');
      const lc = document.createElement('canvas');
      lc.width = Wd.W;
      lc.height = Wd.H;
      scene.light = lc.getContext('2d');
      scene.bg = document.createElement('canvas');
      scene.bg.width = Wd.W * PX;
      scene.bg.height = Wd.H * PX;
      const bg = scene.bg.getContext('2d');
      bg.imageSmoothingEnabled = false;
      bg.setTransform(PX, 0, 0, PX, 0, 0);
      Wd.paintBackground(bg);
      scene.onCatClick = opts && opts.onCatClick;
      scene.onFocusCat = opts && opts.onFocusCat;
      scene.reduced = O.prefersReducedMotion();
      const ro = new ResizeObserver(() => resize());
      ro.observe(canvas.parentElement);
      initMapControls(canvas.parentElement);
      const ptrs = new Map();
      const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      const setCursor = (c) => {
        const pan = scene.cam && Cam.canPan(scene.cam, scene.view, world());
        canvas.style.cursor = scene.drag && scene.drag.moved ? 'grabbing' : c ? 'pointer' : pan && (pan.x || pan.y) ? 'grab' : 'default';
      };
      canvas.addEventListener('pointerdown', (ev) => {
        if (ev.pointerType === 'mouse' && ev.button !== 0) return;
        scene.ptrFocus = true; // focus from a click: don't auto-pick the first cat (its tooltip may be off screen)
        if (!ptrs.size) {
          scene.dragged = false;
          scene.pinched = false;
        }
        ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
        if (ptrs.size === 1) scene.drag = { id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, moved: false };
        else if (ptrs.size === 2) {
          const [a, b] = [...ptrs.values()];
          scene.pinch = { d0: dist(a, b), S0: scene.cam.S, mid: mid(a, b) };
          scene.drag = null;
          scene.pinched = true;
          scene.goal = null;
        }
        try {
          canvas.setPointerCapture(ev.pointerId);
        } catch {
          /* synthetic pointer */
        }
      });
      canvas.addEventListener('pointermove', (ev) => {
        if (ptrs.has(ev.pointerId)) {
          const prev = ptrs.get(ev.pointerId);
          ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
          const k = toDevice(ev).k;
          if (scene.pinch && ptrs.size >= 2) {
            // two fingers: zoom about their midpoint and pan with it
            const [a, b] = [...ptrs.values()];
            const m = mid(a, b);
            const r = canvas.getBoundingClientRect();
            const S2 = Cam.clampScale((scene.pinch.S0 * dist(a, b)) / scene.pinch.d0, scene.lim);
            if (scene.follow) setCam({ S: S2, cx: scene.cam.cx, cy: scene.cam.cy }, true);
            else {
              const z = Cam.zoomAt(scene.cam, S2, (m.x - r.left) * k, (m.y - r.top) * k, scene.view, world(), scene.lim, scene.pad);
              setCam(Cam.panBy(z, (m.x - scene.pinch.mid.x) * k, (m.y - scene.pinch.mid.y) * k, scene.view, world(), scene.pad), true);
            }
            scene.pinch.mid = m;
            return;
          }
          const d = scene.drag;
          if (d && d.id === ev.pointerId) {
            if (!d.moved && Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) > 4) {
              d.moved = true; // a drag releases the follow
              release(true);
              scene.goal = null;
              setCursor(null);
            }
            if (d.moved) setCam(Cam.panBy(scene.cam, (ev.clientX - prev.x) * k, (ev.clientY - prev.y) * k, scene.view, world(), scene.pad), true);
            if (d.moved || ev.pointerType === 'touch') return;
          }
        }
        if (ev.pointerType === 'touch') return;
        const c = hitTest(toLogical(ev));
        scene.hoverId = c ? c.id : null;
        setCursor(c);
      });
      const endPtr = (ev) => {
        if (!ptrs.delete(ev.pointerId)) return;
        if (scene.drag && scene.drag.id === ev.pointerId) {
          scene.dragged = scene.drag.moved;
          scene.drag = null;
          setCursor(null);
        }
        if (ptrs.size < 2 && scene.pinch) {
          scene.pinch = null;
          const s3 = Cam.snapScale(scene.cam.S, PX, scene.lim, 0.1); // settle on a crisp scale
          if (s3 !== scene.cam.S) zoomTo(s3);
        }
      };
      canvas.addEventListener('pointerup', endPtr);
      canvas.addEventListener('pointercancel', endPtr);
      canvas.addEventListener('pointerleave', () => {
        scene.hoverId = null;
      });
      canvas.addEventListener(
        'wheel',
        (ev) => {
          const p = toDevice(ev);
          const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 400 : 1;
          const dx = ev.deltaX * unit;
          const dy = ev.deltaY * unit;
          // a trackpad's sideways two-finger scroll pans; wheel / pinch (ctrlKey) zooms toward the pointer
          if (!ev.ctrlKey && Math.abs(dx) > Math.abs(dy)) {
            const pan = Cam.canPan(scene.cam, scene.view, world());
            if (!pan.x) return;
            ev.preventDefault();
            release(true);
            scene.goal = null;
            setCam(Cam.panBy(scene.cam, -dx * p.k, 0, scene.view, world(), scene.pad), true);
            return;
          }
          // zooming out at the whole-office fit: let the page scroll instead
          if (dy > 0 && !Cam.isZoomed(scene.cam, scene.lim)) return;
          ev.preventDefault();
          const f = Math.exp(-dy * (ev.ctrlKey ? 0.01 : 0.0022));
          scene.goal = null;
          const S2 = Cam.clampScale(scene.cam.S * f, scene.lim);
          if (scene.follow) {
            scene.goalS = null;
            setCam({ S: S2, cx: scene.cam.cx, cy: scene.cam.cy }, true);
          } else setCam(Cam.zoomAt(scene.cam, S2, p.x, p.y, scene.view, world(), scene.lim, scene.pad), true);
          clearTimeout(scene.wheelT);
          scene.wheelT = setTimeout(() => {
            const s3 = Cam.snapScale(scene.cam.S, PX, scene.lim, 0.1);
            if (s3 !== scene.cam.S) zoomTo(s3, p);
          }, 180);
        },
        { passive: false }
      );
      // r19 gestures. VIEWER (default): one click on a cat = follow it + open its transcript reader (nothing to "chat").
      // CONSOLE (legacy): click = follow, double-click (or Enter / the chip's Chat) = open its chat or drawer.
      // Either way the first click's cat is remembered (web/gesture.js): the follow-zoom moves the camera before the
      // second click lands, so the 2nd click and the dblclick reuse it instead of hit-testing again (r18 QA blocker).
      const taps = O.Gesture.createTapMemory();
      canvas.addEventListener('click', (ev) => {
        scene.ptrFocus = false;
        if (O.Sound) O.Sound.unlock();
        if (scene.dragged || scene.pinched) {
          scene.dragged = false;
          scene.pinched = false;
          taps.reset();
          return;
        }
        const t = performance.now();
        const hit = ev.detail >= 2 ? null : hitTest(toLogical(ev));
        const id = taps.click(t, hit ? hit.id : null, ev.detail);
        const c = id && scene.ents.get(id);
        if (!c) return;
        if (ev.detail >= 2) return; // the 2nd click of a double: already following (and, in the viewer, already open)
        follow(c.id, true);
        if (O.isViewer && O.isViewer()) openCat(c);
      });
      canvas.addEventListener('dblclick', (ev) => {
        const id = taps.dbl(performance.now());
        const c = id && scene.ents.get(id);
        if (c) {
          if (!(O.isViewer && O.isViewer())) openCat(c);
          return;
        }
        if (id) return; // the cat left meanwhile — never turn a double-click on a cat into a zoom
        zoomStep(1, toDevice(ev));
      });
      // keyboard (canvas focused): + − 0 zoom · arrows / WASD pan when zoomed (else ←/→ pick a cat) ·
      // [ ] pick a cat · F follow it · Enter / Space open its chat · Esc stop following (frame handler)
      canvas.addEventListener('focus', () => {
        if (!scene.focusId && !scene.ptrFocus) setFocus(focusOrder()[0]);
        scene.ptrFocus = false;
      });
      canvas.addEventListener('blur', () => setFocus(null));
      const PAN_KEYS = { arrowleft: [-1, 0], a: [-1, 0], arrowright: [1, 0], d: [1, 0], arrowup: [0, -1], w: [0, -1], arrowdown: [0, 1], s: [0, 1] };
      canvas.addEventListener('keydown', (ev) => {
        if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
        const key = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key.toLowerCase();
        const list = focusOrder();
        let i = list.findIndex((c) => c.id === scene.focusId);
        const pick = (j) => {
          if (!list.length) return;
          const c = list[(j + list.length) % list.length];
          setFocus(c);
          if (Cam.isZoomed(scene.cam, scene.lim)) revealCat(c);
        };
        if (key === '+' || key === '=') zoomStep(1);
        else if (key === '-' || key === '_') zoomStep(-1);
        else if (key === '0') zoomFit();
        else if (PAN_KEYS[key]) {
          const [dx, dy] = PAN_KEYS[key];
          const pan = Cam.canPan(scene.cam, scene.view, world());
          if ((dx && pan.x) || (dy && pan.y)) {
            release(true);
            scene.goal = null;
            setCam(Cam.panBy(scene.cam, -dx * scene.view.w * 0.12, -dy * scene.view.h * 0.12, scene.view, world(), scene.pad), true);
          } else if (key.startsWith('arrow')) pick(i + (dx + dy > 0 ? 1 : -1));
          else return;
        } else if (key === ']') pick(i + 1);
        else if (key === '[') pick(i - 1);
        else if (key === 'home') pick(0);
        else if (key === 'end') pick(list.length - 1);
        else if (key === 'f') {
          const c = list[Math.max(0, i)];
          if (c) follow(c.id, true);
        } else if (key === 'enter' || key === ' ') openCat(list[Math.max(0, i)]);
        else return;
        ev.preventDefault();
      });
      resize();
      // r20: the furniture atlas arrives with the sheets → repaint the cached background (it was the blockout)
      SH.load().then(() => (scene.low ? rebuildBuffers() : resize()));
      if (/[?&]shot=1/.test(window.location.search)) setInterval(() => loop(performance.now()), FRAME_MS);
      else scene.raf = requestAnimationFrame(loop);
      // v1.8.2: a hidden tab draws nothing (the loop stops); back in view → one fresh frame at once, then the normal pace
      const poke = () => {
        scene.pokeAt = performance.now();
      };
      for (const evName of ['pointermove', 'pointerdown', 'wheel', 'keydown']) canvas.addEventListener(evName, poke, { passive: true });
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          if (scene.raf) cancelAnimationFrame(scene.raf);
          scene.raf = 0;
          return;
        }
        scene.last = 0;
        scene.camT = 0;
        scene.lastUpdate = 0;
        poke();
        if (!scene.raf && !/[?&]shot=1/.test(window.location.search)) scene.raf = requestAnimationFrame(loop);
      });
    },
    setOffice,
    /** which session's team is on screen (null = all, newest session first is picked by the session bar) */
    setScope(sessionId, showAll) {
      scene.scope = { sessionId: sessionId || null, showAll: !!showAll };
      if (scene.lastState) setOffice(scene.lastState);
    },
    /** drawer "Follow": select + camera follow (zooms to ~2× when wider; null to stop). False when the cat is not on screen. */
    setFollow(id) {
      if (!id) {
        release(false);
        return false;
      }
      return follow(id, true);
    },
    hasCat: (id) => scene.ents.has(id),
    /** r19: select a cat from outside the map (monitor row, session strip): follow it + open it (viewer: its reader) */
    select(id) {
      const c = id && scene.ents.get(id);
      if (!c || c.hidden || c.removeOnArrive) return false;
      follow(c.id, true);
      openCat(c);
      return true;
    },
    followingId: () => scene.follow,
    /** move the camera so this cat is in view — once, not a follow (no-op when it already is) */
    reveal(id) {
      revealCat(scene.ents.get(id));
    },
    /** test / QA hook: the camera { S, cx, cy, zoom (× fit), follow, view, lim } */
    debugCamera() {
      const c = scene.cam;
      return c && { S: c.S, cx: c.cx, cy: c.cy, zoom: c.S / scene.lim.min, follow: scene.follow, view: Object.assign({}, scene.view), lim: Object.assign({}, scene.lim), dpr: scene.dpr };
    },
    /** screen position (css px, page) of a cat through the camera — for QA scripts */
    debugCatScreen(id) {
      const c = scene.ents.get(id);
      if (!c || !scene.cam) return null;
      const r = scene.canvas.getBoundingClientRect();
      const p = Cam.worldToScreen(scene.cam, scene.view, c.x, c.y - 8);
      return { x: r.left + p.x / (scene.view.w / r.width), y: r.top + p.y / (scene.view.h / r.height) };
    },
    /** test / QA hook (v1.9.2): the entrance elevator door { state, frame } (null: this world has none) */
    debugDoor: () => (Wd && Wd.entranceDoor ? { state: Wd.entranceDoor.state(), frame: Wd.entranceDoor.frame() } : null),
    /** test hook: where the cats are { id: {room, index, pose, x, y, walking} } */
    debugCats() {
      const out = {};
      for (const c of scene.ents.values()) out[c.id] = { role: c.role, room: c.seat && c.seat.room, index: c.seat && c.seat.index, pose: c.pose, x: Math.round(c.x), y: Math.round(c.y), walking: c.path.length > 0, dimmed: c.dimmed, errand: c.errand ? c.errand.stage : null, anim: c.animFor(now()), loc: c.loc && c.loc.key };
      return out;
    },
    /** test hook (r19): advance the walk / errand simulation by one scene update at time t (ms, performance.now clock) */
    debugTick(t) {
      update(t);
    },
    /** test hook (r19): the session-tag layout of the last frame [{ sessionId, mode: 'full'|'badge', x, y, w, h }] */
    debugTags: () => (scene.tagLayout || []).map((x) => Object.assign({}, x)),
    /** test hook (v1.8.2): is the world ticking at the idle rate / is the loop parked for a hidden tab? */
    debugPace: () => ({ quiet: !!scene.quiet, parked: !scene.raf }),
    /** test hook (r20): a crisp PNG of a world rect (units) straight from the world buffer, k× nearest-neighbour */
    debugSnapshot(x, y, w, h, k) {
      const s = Math.max(1, k || 2);
      const c = document.createElement('canvas');
      c.width = Math.round(w * PX * s);
      c.height = Math.round(h * PX * s);
      const g = c.getContext('2d');
      g.imageSmoothingEnabled = false;
      g.drawImage(scene.low, x * PX, y * PX, w * PX, h * PX, 0, 0, c.width, c.height);
      return c.toDataURL('image/png');
    },
    /** test hook (r20): the v2 world's slots / furniture (QA close-ups) */
    debugWorld: () => (Wd && Wd.v2 ? { id: Wd.id, W: Wd.W, H: Wd.H, slots: Wd.L.slots, furniture: Wd.L.furniture.map((f) => ({ id: f.id, sprite: f.sprite, x: f.x, y: f.y })) } : null),
    setRequests(list) {
      scene.requests = Array.isArray(list) ? list : [];
    },
    onEvent,
    /** round 12: a persona was just created → it walks in through the door and waves (once per role) */
    welcome(role) {
      if (!role || scene.welcomes.has(role)) return;
      scene.welcomes.set(role, { added: now(), until: 0 });
      if (scene.lastState) setOffice(scene.lastState);
    },
    setNight(v) {
      scene.night = !!v;
    },
    setReducedMotion(v) {
      scene.reduced = !!v;
    },
    /** Console: the role is busy in a chat (resident walks to its desk and thinks). */
    setChatBusy(role, busy, ms) {
      if (busy) scene.chatBusy.set(role, { until: now() + (ms || 10 * 60 * 1000) });
      else scene.chatBusy.delete(role);
      assignTargets(false);
    },
    /** Console stream: the cat talks while text arrives. */
    talk(role, engine, ms) {
      const c = findCat(role, engine);
      if (c) c.talk(ms || 1100);
    },
    celebrate(role, engine) {
      const c = findCat(role, engine);
      if (c) {
        c.play('celebrate', CELEBRATE_MS);
        c.say(O.t('bubble.done'), 'done', 2400);
      }
    },
    eureka(role, engine, text) {
      const c = findCat(role, engine);
      if (c) c.eureka(text);
    },
    oops(role, engine) {
      const c = findCat(role, engine);
      if (c) {
        c.play('error', 1800);
        c.say(O.t('bubble.oops'), 'error', 2400);
      }
    },
  };
})();

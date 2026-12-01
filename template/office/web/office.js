/* Agent Office — canvas scene: cats, movement, animation state machine, errands, fx, bubbles.
 * World units are 384×208; the low-res canvas is 2 px per unit so the 32×32 Codex sheets render 1:1. */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});
  const Wd = O.World;
  const S = O.Sprites;
  const SH = O.Sheets;
  const PX = 2; // sheet pixels per world unit
  const FRAME_MS = 1000 / 14; // scene tick (~14 fps); sprite frames follow each anim's own fps
  const SPEED = 42; // world units per second (time-based, so dropped frames never slow a walk)
  // canvas text follows the page font (custom ui.font when loaded, else the system stack) — see O.uiFont()
  const CAT_K = 2; // cats are the heroes: sheet cats render at 2× (1 sheet px = 1 world unit), crisp nearest-neighbour
  const CAT_H = { angpao: 13, phayu: 13, taifoon: 12, timsum: 11, bonus: 12 }; // visible height in units at 1× (sheet)
  const MIN_CSS_PER_UNIT = 1.6; // mobile floor: 26-unit cat × 1.6 ≈ 42 css px
  const SLEEP_AFTER_MS = 20000; // sofa sitters doze off after this long idle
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
  };
  const now = () => performance.now();
  const snd = (name) => O.Sound && O.Sound.play(name);
  const useSheet = (role) => SH && SH.has(role);

  /* ---------------- Cat entity ---------------- */
  class Cat {
    constructor(agent, opts) {
      this.id = agent.agentId;
      this.role = agent.role;
      this.sprite = S.cats[agent.role] || S.cats.phayu;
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
      this.quiet = !!(opts && opts.quiet);
      this.update(agent);
      this.quiet = false;
    }
    update(a) {
      const prev = this.agent;
      this.agent = a;
      this.role = a.role;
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
      }
      if (!prev || prev.activity !== a.activity) {
        this.activityAt = now();
        if (prev && !this.quiet && /notes\.md|task-log|handoff\.md|milestone/i.test(a.activity || '')) this.eureka(O.t('bubble.noted'));
      }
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
      const a = useSheet(this.role) ? SH.anim(this.role, name) : null;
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
      if (this.target && this.target.key === spot.key && !this.hidden) return;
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
      this.hidden = false;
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
      if (!this.path.length || now() < this.waitUntil) return;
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
      return this.path.length > 0 && t >= this.waitUntil;
    }
    seated() {
      return !this.path.length && this.loc && this.target && this.loc.key === this.target.key;
    }
    atDesk() {
      return this.seated() && this.loc.kind === 'desk';
    }
    height() {
      return useSheet(this.role) ? (CAT_H[this.role] || 12) * CAT_K : this.sprite.bh;
    }
    top() {
      return this.y - this.height();
    }
    /** Which sheet animation to show right now (see README table in the final report). */
    animFor(t) {
      if (this.walking(t)) {
        if (this.errand && this.errand.carry && this.dir === 'side') return 'carry_side';
        return this.dir === 'side' ? 'walk_side' : this.dir === 'down' ? 'walk_down' : 'walk_up';
      }
      if (this.oneShot && t < this.oneShot.until) return this.oneShot.name;
      this.oneShot = null;
      const st = this.status();
      // seat poses from the server (contract F/G): asleep at the desk, napping, working on a laptop
      if (this.seated()) {
        if (this.pose === 'sleep-desk') return 'sleep';
        if (this.pose === 'nap') return t - this.statusAt < 2500 && this.loc.kind !== 'cushion' ? 'sit_sofa' : 'sleep';
        if (this.pose === 'laptop' && (st === 'working' || st === 'thinking')) return st === 'working' ? 'type' : 'think';
      }
      if (st === 'done' && t - this.statusAt < CELEBRATE_MS) return 'celebrate';
      if (t < this.talkUntil) return 'talk';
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
          return useSheet(this.role) ? { text: O.truncate(O.srvText(a.activity, a) || O.t('bubble.waiting'), narrow ? 14 : 20), type: 'wait' } : { text: '!', type: 'wait', bounce: true };
        case 'thinking':
          if (useSheet(this.role)) return null; // fx thinking dots instead
          return { text: '•'.repeat(scene.reduced ? 3 : 1 + (Math.floor(scene.tick / 4) % 3)), type: 'think', minW: 30 };
        case 'error':
          return useSheet(this.role) ? null : { text: '✕', type: 'error' };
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
    if (scene.low && Wd.setRows((layout && layout.livingRows) || 1)) rebuildBuffers();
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
      c.dimmed = dimmed;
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
      }
    }
    assignTargets(instant);
    for (const c of scene.ents.values()) {
      if (!c.pendingReport) continue;
      c.pendingReport = false;
      const boss = bossOf(c);
      if (boss && !instant) startErrand(c, 'angpao', null, { kind: 'reply', target: boss, line: O.t('bubble.report'), onDeliver: (d) => d.eureka(O.t('bubble.gotIt')) });
    }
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
    for (const c of scene.ents.values()) {
      if (c.removeOnArrive || !c.seat) continue;
      c.assign(Wd.spotFor(c.seat.room, c.seat.index, c.seat.kind), {}, instant);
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
    let pos;
    let room;
    if (target && target.loc) {
      room = target.loc.room;
      pos = target.atDesk() ? { x: target.loc.pos.x + 2, y: target.loc.pos.y + 15 } : { x: target.x + 12, y: target.y + 2 };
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
    from.setTarget(spot, {}, false);
    return true;
  }
  function errandArrived(c) {
    const e = c.errand;
    e.stage = 'talk';
    const target = e.target && scene.ents.get(e.target.id) === e.target ? e.target : findCat(e.toRole, e.toEngine);
    if (target) c.facing = target.x < c.x ? -1 : 1;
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
    let doorOpen = false;
    let anyError = false;
    for (const c of scene.ents.values()) {
      if (c.hidden) continue;
      const st = c.status();
      if (!roleStatus[c.role] || st === 'working') roleStatus[c.role] = st;
      if (st === 'error') anyError = true;
      if (c.atDesk()) seats.set(c.loc.key, { cat: c, status: t < c.talkUntil && st !== 'working' ? 'thinking' : st, engine: c.engine() });
      if (Math.abs(c.x - 280) < 16 && c.y > 178) doorOpen = true;
    }
    const tsWorking = roleStatus.timsum === 'working';
    return {
      seats, roleStatus, doorOpen, tick: scene.tick, reduced: scene.reduced, night: scene.night, now: Date.now(),
      qaFail: anyError, mailFlag: t < scene.mailFlagUntil, sheets: !!(SH && SH.ready),
      artProgress: tsWorking ? (scene.tick % 70) / 70 : 0.99,
    };
  }

  const toPx = (g) => g.setTransform(1, 0, 0, 1, 0, 0);
  const toUnits = (g) => g.setTransform(PX, 0, 0, PX, 0, 0);

  function drawCat(g, c, t) {
    if (c.dimmed) g.globalAlpha = 0.35;
    try {
      drawCatInner(g, c, t);
    } finally {
      g.globalAlpha = 1;
    }
  }
  function drawCatInner(g, c, t) {
    const st = c.status();
    const walking = c.walking(t);
    if (!c.atDesk()) {
      toPx(g);
      g.fillStyle = 'rgba(0,0,0,0.22)';
      const w = (c.role === 'timsum' ? 14 : 18) * (useSheet(c.role) ? CAT_K : 1);
      g.fillRect(Math.round(c.x * PX - w / 2), Math.round(c.y * PX - 1), w, 3);
      g.fillRect(Math.round(c.x * PX - w / 2 + 2), Math.round(c.y * PX - 2), w - 4, 5);
    }
    if (c.pose === 'laptop' && c.seated() && c.loc && (c.loc.kind === 'stand' || c.loc.kind === 'cushion') && c.loc.room !== 'lounge' && c.loc.room !== 'annex') {
      // round 10: a visitor seat in a task room — a floor cushion under the cat
      toUnits(g);
      g.fillStyle = '#3a2340';
      g.fillRect(Math.round(c.x - 9), Math.round(c.y - 3), 18, 6);
      g.fillStyle = '#b8456e';
      g.fillRect(Math.round(c.x - 8), Math.round(c.y - 3), 16, 5);
      g.fillStyle = '#e06a92';
      g.fillRect(Math.round(c.x - 8), Math.round(c.y - 3), 16, 1);
    }
    if (useSheet(c.role)) {
      const name = c.animFor(t);
      if (name !== c.animName) {
        c.animName = name;
        c.animT0 = t;
      }
      const a = SH.anim(c.role, name);
      let fr = SH.frameAt(a, c.animT0, t, scene.reduced && !walking);
      if (name === 'error' && !scene.reduced) fr = Math.floor((t - c.animT0) / 400) % 2; // keep the alarm readable
      const flip = (walking || name === 'talk' || name === 'carry_side') && c.facing < 0 && (name === 'walk_side' || name === 'carry_side');
      toPx(g);
      if (c.flip && t - c.flip.t0 < 240 && !scene.reduced) {
        const ga = g.globalAlpha;
        g.globalAlpha = ga * 0.5;
        SH.drawCat(g, c.role, name, fr, c.x * PX, c.y * PX - 2 * CAT_K, flip, st === 'limited', CAT_K);
        g.globalAlpha = ga;
      }
      SH.drawCat(g, c.role, name, fr, c.x * PX, c.y * PX, flip, st === 'limited', CAT_K, c.dimmed ? 0.35 : 1);
      if (c.pose === 'laptop' && walking) {
        // round 10: on the way to the task room (or the living room) with a closed laptop held under an arm
        toUnits(g);
        const side = c.dir === 'side';
        const w = side ? 11 : 12;
        const lx = Math.round(side ? c.x + (c.facing < 0 ? -12 : 1) : c.x - 6);
        const ly = Math.round(c.y - (side ? 11 : 9));
        if (c.dir === 'up') {
          // seen from behind: only the edge sticks out by the side
          g.fillStyle = '#14161d';
          g.fillRect(Math.round(c.x + 5), ly - 1, 3, 7);
          g.fillStyle = '#8a93a8';
          g.fillRect(Math.round(c.x + 6), ly, 1, 5);
        } else {
          g.fillStyle = '#14161d';
          g.fillRect(lx - 1, ly - 1, w + 2, 6);
          g.fillStyle = '#6c7489';
          g.fillRect(lx, ly, w, 4);
          g.fillStyle = '#b9c2d6';
          g.fillRect(lx, ly, w, 1);
          g.fillStyle = '#9fe8ff';
          g.fillRect(lx + Math.floor(w / 2) - 1, ly + 2, 2, 1);
        }
      }
      if (c.pose === 'laptop' && c.seated()) {
        // working on a laptop: in the living room (room full) or at a visitor seat in the task's room
        toUnits(g);
        g.fillStyle = '#2a2e3a';
        g.fillRect(Math.round(c.x - 6), Math.round(c.y - 7), 12, 1);
        g.fillRect(Math.round(c.x - 5), Math.round(c.y - 14), 10, 7);
        g.fillStyle = st === 'working' && !scene.reduced && scene.tick % 4 < 2 ? '#9fe8ff' : '#6cc6ea';
        g.fillRect(Math.round(c.x - 4), Math.round(c.y - 13), 8, 5);
        g.fillStyle = '#5d6478';
        g.fillRect(Math.round(c.x - 7), Math.round(c.y - 6), 14, 2);
      }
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

  function drawOverlays(g, t) {
    for (const c of scene.ents.values()) {
      if (c.hidden) continue;
      g.globalAlpha = c.dimmed ? 0.35 : 1; // another session's cat: badges / fx fade with it
      const top = Math.round(c.top());
      const cx = Math.round(c.x);
      const st = c.status();
      const sheet = useSheet(c.role);
      toUnits(g);
      // engine badge (+ instance index); residents have no engine yet
      const engine = c.engine();
      const ib = !c.agent.resident && ((c.agent.index && c.agent.index > 1) || (c.agent.index === 1 && roleCount(c.role) > 1)) ? S.index[Math.min(9, c.agent.index || 1)] : null;
      const atDesk = c.atDesk();
      let by = top - 6;
      let tagLeft = cx - 4; // left edge of the head tag (the Full access marker sits clear of it)
      if (engine) {
        // at a desk the engine badge is the desk nameplate (unit scale); elsewhere a half-size tag above the head
        const badge = S.badges[engine] || S.badges.claude;
        const k = atDesk ? 1 : 0.5;
        const bw = badge.width * k;
        const iw = ib ? ib.width * k : 0;
        const gw = atDesk ? bw : bw + (ib ? iw + 1 : 0);
        const bx = cx - gw / 2;
        by = atDesk ? Math.round(c.y) + 1 : top - 5;
        if (!atDesk) tagLeft = bx;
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
          if (atDesk) g.drawImage(ib, cx - (ib.width * 0.5) / 2, top - 5, ib.width * 0.5, ib.height * 0.5);
          else if (!drawn) g.drawImage(ib, bx + bw + 0.5, by, iw, ib.height * k);
        }
      }
      if (isFullCat(c)) drawFullMarker(g, Math.floor(Math.min(cx - 13, tagLeft - 10)), top - 5);
      // hover / keyboard focus marker
      if (scene.follow === c.id && !c.walking(t)) {
        // followed cat: a soft pulsing floor ring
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
        else if (c.animName === 'sleep') SH.drawFx(g, 'zz', fxFrame('zz', 0, t), fxX, fxY + 4);
        if (c.errand && c.errand.carry && c.walking(t) && c.dir !== 'side') SH.drawFx(g, 'envelope', fxFrame('envelope', 0, t), cx * PX, (top - 3) * PX);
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
    const hasIdx = !c.agent.resident && ((c.agent.index || 1) > 1 || (c.agent.index === 1 && roleCount(c.role) > 1));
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
    const labels = Wd.extraRows() ? LABELS.concat([['annex', 4, Wd.BASE_H + 3]]) : LABELS;
    for (const [k, lx, ly] of labels) {
      const txt = O.t(Wd.ROOMS[k].labelKey);
      const w = ctx.measureText(txt).width + lf * 0.8;
      const h = Math.round(lm.asc + lm.desc + lf * 0.45);
      placed.push({ x: lx * s, y: ly * s, w, h });
      ctx.fillStyle = 'rgba(18,16,30,0.78)';
      ctx.fillRect(Math.round(lx * s), Math.round(ly * s), Math.round(w), Math.round(h));
      ctx.fillStyle = '#f6f1ff';
      ctx.fillText(txt, Math.round(lx * s + lf * 0.4), Math.round(ly * s + (h - lm.asc - lm.desc) / 2 + lm.asc));
    }

    drawSessionTags(ctx, s, css, placed);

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
        : `${O.roleName(a.role)}${a.index > 1 ? ' #' + a.index : ''} · ${O.engineLabel(c.engine())}${a.taskType && O.taskTypeLabel(a.taskType) ? ' · ' + O.taskTypeLabel(a.taskType) : ''} · ${poseText(c) || O.STATUS[a.status] || a.status}${a.activity && !poseText(c) ? ' — ' + O.truncate(O.srvText(a.activity, a), 28) : ''}`;
      list.push({ text: txt, type: 'tip', ax: c.x * s, ay: (c.top() - headroom(c) - 5) * s, prio: 1 });
    }
    list.sort((a, b) => (b.prio || 0) - (a.prio || 0) || a.ay - b.ay);
    const pad = Math.round(fontPx * 0.5);
    const bm = textBox(ctx, fontPx);
    const H = Math.round(bm.asc + bm.desc + pad * 0.9);
    const cw = scene.canvas.width;
    for (const b of list) {
      const w = Math.max(b.minW ? (b.minW * fontPx) / 12 : 0, ctx.measureText(b.text).width + pad * 2);
      const x = Math.max(2, Math.min(cw - w - 2, b.ax - w / 2));
      let y = b.ay - H - (b.bounce && !scene.reduced && scene.tick % 8 < 4 ? Math.round(2 * scene.dpr) : 0);
      for (let guard = 0; guard < 8; guard++) {
        const hit = placed.find((p) => x < p.x + p.w + 2 && x + w + 2 > p.x && y < p.y + p.h + 2 && y + H + 2 > p.y);
        if (!hit) break;
        y = hit.y - H - 3;
      }
      y = Math.max(2, y);
      b.rx = x;
      b.ry = y;
      b.w = w;
      b.tail = Math.abs(y - (b.ay - H)) < H * 1.5;
      const r = drawBubble(ctx, b, fontPx, css * scene.dpr);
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
    tagColors.v = { onBg: v('--tag-on-bg', '#f4c542'), onFg: v('--tag-on-fg', '#1a1424'), offBg: v('--tag-off-bg', 'rgba(18,16,30,0.82)'), offFg: v('--tag-off-fg', '#c2bad8'), edge: v('--tag-edge', '#0b0a12') };
    return tagColors.v;
  }
  function drawSessionTags(ctx, s, css, placed) {
    const byId = new Map((scene.sessions || []).map((x) => [x.sessionId, x]));
    const pal = tagPalette();
    const f = Math.round(Math.max(11, Math.min(13, css * 3.4)) * scene.dpr);
    ctx.font = `700 ${f}px ${O.uiFont()}`;
    const m = textBox(ctx, f);
    const pad = Math.round(f * 0.45);
    const H = Math.round(m.asc + m.desc + f * 0.5);
    const cw = scene.canvas.width;
    // the selected session's tag first so the others move out of its way
    const cats = [...scene.ents.values()].sort((a, b) => (a.dimmed ? 1 : 0) - (b.dimmed ? 1 : 0));
    for (const c of cats) {
      if (c.hidden || c.role !== 'angpao' || c.removeOnArrive || !c.seat || !c.seat.sessionId) continue;
      const ses = byId.get(c.seat.sessionId);
      if (!ses || ses.state === 'ended') continue;
      const on = !c.dimmed;
      const txt = O.truncate(O.sessionTitle ? O.sessionTitle(ses) : ses.title || '', 22);
      const w = Math.round(ctx.measureText(txt).width + pad * 2 + (on ? 0 : 0));
      const ax = c.x * s;
      // a dimmed อั่งเปา (another session, usually at the meeting table right next to the head desk) gets its tag
      // under its feet so it never covers the selected อั่งเปา or its engine chip (r9 QA)
      const ay = on ? (c.top() - headroom(c)) * s : (c.y + 2) * s;
      const x = Math.round(Math.max(2, Math.min(cw - w - 2, ax - w / 2)));
      let y = on ? Math.round(ay - H - 2 * scene.dpr) : Math.round(ay);
      for (let guard = 0; guard < 6; guard++) {
        const hit = placed.find((p) => x < p.x + p.w + 2 && x + w + 2 > p.x && y < p.y + p.h + 2 && y + H + 2 > p.y);
        if (!hit) break;
        y = on ? hit.y - H - 4 : hit.y + hit.h + 4; // others slide below the selected tag
      }
      y = Math.max(2, Math.min(scene.canvas.height - H - 2, y));
      const u = Math.max(1, Math.round(scene.dpr));
      ctx.globalAlpha = on ? 1 : 0.8;
      ctx.fillStyle = pal.edge;
      ctx.fillRect(x - u, y - u, w + 2 * u, H + 2 * u);
      ctx.fillStyle = on ? pal.onBg : pal.offBg;
      ctx.fillRect(x, y, w, H);
      // a tiny pointer down to the head (only when the tag sits right above it)
      if (on && Math.abs(y + H - ay) < H) ctx.fillRect(Math.round(ax - 2 * u), y + H, 4 * u, 2 * u);
      else if (!on && Math.abs(y - ay) < H) ctx.fillRect(Math.round(ax - 2 * u), y - 2 * u, 4 * u, 2 * u);
      ctx.fillStyle = on ? pal.onFg : pal.offFg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(txt, x + w / 2, Math.round(y + (H - m.asc - m.desc) / 2 + m.asc));
      ctx.globalAlpha = 1;
      placed.push({ x, y, w, h: H + 2 * u });
    }
    ctx.textAlign = 'left';
  }

  function render(t) {
    const g = scene.g;
    const env = buildEnv(t);
    g.imageSmoothingEnabled = false;
    toPx(g);
    g.drawImage(scene.bg, 0, 0);
    toUnits(g);
    if (!scene.night) Wd.drawSunbeams(g);
    const items = [];
    for (const f of Wd.FURNITURE) items.push({ y: f.y, f });
    for (const c of scene.ents.values()) if (!c.hidden) items.push({ y: c.y, c });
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

    const ctx = scene.ctx;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(scene.low, 0, 0, scene.canvas.width, scene.canvas.height);
    drawHUD(ctx, t);
  }

  function update(t) {
    const dt = Math.min(250, Math.max(0, t - (scene.lastUpdate || t)));
    scene.lastUpdate = t;
    for (const c of [...scene.ents.values()]) c.step(dt);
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
  }

  function loop(ts) {
    if (!/[?&]shot=1/.test(window.location.search)) scene.raf = requestAnimationFrame(loop);
    const fm = scene.reduced ? 250 : FRAME_MS;
    if (ts - scene.last < fm * 0.85) return;
    scene.last = ts;
    scene.tick++;
    update(ts);
    render(ts);
    followCamera();
  }
  /** "Follow" (drawer): keep the followed cat in view when the stage pans (narrow screens) */
  function followCamera() {
    // round 12: a welcomed newcomer is kept in view on a narrow (panning) stage while it walks in and waves
    const id = scene.follow || scene.welcomeCam;
    if (!id) return;
    const c = scene.ents.get(id);
    if (!c) {
      if (id === scene.follow) scene.follow = null;
      else scene.welcomeCam = null;
      return;
    }
    const frame = scene.canvas.parentElement;
    if (frame.dataset.pan !== 'true') return;
    const x = (c.x / Wd.W) * scene.canvas.clientWidth;
    const want = Math.max(0, x - frame.clientWidth / 2);
    if (Math.abs(frame.scrollLeft - want) > 4) frame.scrollLeft += (want - frame.scrollLeft) * (scene.reduced ? 1 : 0.25);
  }

  /* ---------------- sizing & input ---------------- */
  function resize() {
    const frame = scene.canvas.parentElement;
    const wide = window.matchMedia('(min-width: 1024px)').matches;
    const fcs = getComputedStyle(frame);
    const padX = (parseFloat(fcs.paddingLeft) || 0) + (parseFloat(fcs.paddingRight) || 0) + 12; // + canvas border/ring
    const availW = Math.max(160, frame.clientWidth - padX);
    const availH = wide ? Math.max(120, frame.clientHeight - 12) : Infinity;
    // narrow screens keep a minimum zoom so a cat is still ≥ ~40 css px tall; the frame pans horizontally
    const minW = wide ? 0 : Math.ceil(Wd.W * MIN_CSS_PER_UNIT);
    const cssW = Math.max(minW, Math.min(availW, availH * (Wd.W / Wd.H)));
    const pan = cssW > availW + 1;
    const wasPan = frame.dataset.pan === 'true';
    frame.dataset.pan = String(pan);
    const dpr = window.devicePixelRatio || 1;
    let s = (cssW * dpr) / Wd.W;
    // snap to whole sheet pixels when close, so cats stay crisp
    const k = s / PX;
    const ki = Math.floor(k);
    if (ki >= 1 && ki / k >= 0.86) s = ki * PX;
    scene.canvas.width = Math.round(Wd.W * s);
    scene.canvas.height = Math.round(Wd.H * s);
    scene.canvas.style.width = scene.canvas.width / dpr + 'px';
    scene.canvas.style.height = scene.canvas.height / dpr + 'px';
    scene.s = s;
    scene.dpr = dpr;
    // first time the scene overflows: start centred on the busy middle (Dev / QA rooms)
    if (pan && !wasPan) frame.scrollLeft = Math.max(0, (frame.scrollWidth - frame.clientWidth) * 0.45);
    render(performance.now());
  }

  function toLogical(ev) {
    const r = scene.canvas.getBoundingClientRect();
    return { x: ((ev.clientX - r.left) / r.width) * Wd.W, y: ((ev.clientY - r.top) / r.height) * Wd.H };
  }
  function hitTest(p) {
    const list = [...scene.ents.values()].filter((c) => !c.hidden).sort((a, b) => b.y - a.y);
    for (const c of list) {
      const hw = useSheet(c.role) ? 8 * CAT_K : c.sprite.bw / 2 + 2;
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
    if (c.pose === 'sleep-desk') return O.t('scene.pose.sleepDesk');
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
      canvas.addEventListener('pointermove', (ev) => {
        const c = hitTest(toLogical(ev));
        scene.hoverId = c ? c.id : null;
        canvas.style.cursor = c ? 'pointer' : 'default';
      });
      canvas.addEventListener('pointerleave', () => {
        scene.hoverId = null;
      });
      canvas.addEventListener('click', (ev) => {
        if (O.Sound) O.Sound.unlock();
        const c = hitTest(toLogical(ev));
        if (c && scene.onCatClick) scene.onCatClick(c.role, c.agent, c.engine(), catInfo(c));
      });
      // keyboard: ←/→ (or ↑/↓) move between cats, Enter/Space opens the console for that cat
      canvas.addEventListener('focus', () => {
        if (!scene.focusId) setFocus(focusOrder()[0]);
      });
      canvas.addEventListener('blur', () => setFocus(null));
      canvas.addEventListener('keydown', (ev) => {
        const list = focusOrder();
        if (!list.length) return;
        let i = list.findIndex((c) => c.id === scene.focusId);
        if (['ArrowRight', 'ArrowDown'].includes(ev.key)) i = (i + 1) % list.length;
        else if (['ArrowLeft', 'ArrowUp'].includes(ev.key)) i = (i - 1 + list.length) % list.length;
        else if (ev.key === 'Home') i = 0;
        else if (ev.key === 'End') i = list.length - 1;
        else if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          const c = list[Math.max(0, i)];
          if (O.Sound) O.Sound.unlock();
          if (c && scene.onCatClick) scene.onCatClick(c.role, c.agent, c.engine(), catInfo(c));
          return;
        } else return;
        ev.preventDefault();
        setFocus(list[i]);
      });
      resize();
      SH.load().then(() => resize());
      if (/[?&]shot=1/.test(window.location.search)) setInterval(() => loop(performance.now()), FRAME_MS);
      else scene.raf = requestAnimationFrame(loop);
    },
    setOffice,
    /** which session's team is on screen (null = all, newest session first is picked by the session bar) */
    setScope(sessionId, showAll) {
      scene.scope = { sessionId: sessionId || null, showAll: !!showAll };
      if (scene.lastState) setOffice(scene.lastState);
    },
    /** drawer "Follow": highlight + keep in view (null to stop). Returns false when the cat is not on screen. */
    setFollow(id) {
      scene.follow = id && scene.ents.has(id) ? id : null;
      return !!scene.follow;
    },
    hasCat: (id) => scene.ents.has(id),
    /** pan a narrow (scrolling) stage so this cat is in view — once, not a follow */
    reveal(id) {
      const c = scene.ents.get(id);
      const frame = scene.canvas && scene.canvas.parentElement;
      if (!c || !frame || frame.dataset.pan !== 'true') return;
      const x = (c.x / Wd.W) * scene.canvas.clientWidth;
      frame.scrollLeft = Math.max(0, x - frame.clientWidth / 3);
    },
    /** test hook: where the cats are { id: {room, index, pose, x, y, walking} } */
    debugCats() {
      const out = {};
      for (const c of scene.ents.values()) out[c.id] = { role: c.role, room: c.seat && c.seat.room, index: c.seat && c.seat.index, pose: c.pose, x: Math.round(c.x), y: Math.round(c.y), walking: c.path.length > 0, dimmed: c.dimmed };
      return out;
    },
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

// v1.9.2 — the owner's three live-office fixes on the high-rise world:
//   1. อั่งเปา TYPES at his boss desk (the v1.8 front typing loop), every other station keeps its own work loop;
//   2. the city through the windows is animated (approved city sheets under a see-through BASE), still under
//      reduced motion, nothing drawn while the tab is hidden;
//   3. the entrance elevator doors open before a cat appears and close after it is gone (arrivals and exits).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { OFFICE_DIR } from './helpers.mjs';

const require = createRequire(import.meta.url);
const WEB = path.join(OFFICE_DIR, 'web');
const HR = path.join(WEB, 'assets', 'world', 'highrise');
const officeSrc = fs.readFileSync(path.join(WEB, 'office.js'), 'utf8');

const pngSize = (file) => {
  const b = fs.readFileSync(file);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), colorType: b[25] };
};

function bootAdapter() {
  const O = (globalThis.Office = {});
  O.WorldKit = require(path.join(WEB, 'worldkit.js'));
  O.HighriseNav = require(path.join(WEB, 'layouts', 'highrise-nav.js'));
  O.Layouts = {};
  for (const s of ['s', 'm', 'l']) O.Layouts['highrise-' + s] = require(path.join(WEB, 'layouts', `highrise-${s}.js`));
  delete require.cache[require.resolve(path.join(WEB, 'world-highrise.js'))];
  require(path.join(WEB, 'world-highrise.js'));
  return O;
}

/* ------------------------------------------------------------------ 1. boss desk = typing */

test('boss desk slots are typing stations; every other station keeps its furniture work loop', () => {
  const want = { office: 'type', hotdesk: 'type', qa: 'lab', library: 'read', bed: 'sleep_bed', atrium: 'bench_sit' };
  for (const s of ['s', 'm', 'l']) {
    const L = require(path.join(WEB, 'layouts', `highrise-${s}.js`));
    for (const slot of L.slots) {
      if (want[slot.group]) assert.equal(slot.activity, want[slot.group], `${s}:${slot.id} (${slot.group})`);
      const f = L.furniture.find((x) => x.id === slot.furniture);
      if (slot.group === 'art') assert.equal(slot.activity, /easel/.test(f.sprite) ? 'paint' : 'read', `${s}:${slot.id} easel = paint, drafting = read`);
      if (slot.group === 'lounge') assert.equal(slot.activity, /sofa/.test(f.sprite) ? 'sit_sofa' : 'sleep_bed', `${s}:${slot.id}`);
    }
  }
  const O = bootAdapter();
  const W = O.WorldHighrise.get('m');
  for (const d of W.SEATS.head) {
    assert.equal(d.activity, 'type', `${d.key}: the boss desk is a typing station`);
    assert.equal(d.kind, 'desk');
    assert.equal(d.facing, 'front', 'the boss faces the room');
  }
});

test('a working boss at his desk plays the front-facing boss_type loop (the approved v1.8 row), not the back view', () => {
  const man = JSON.parse(fs.readFileSync(path.join(WEB, 'assets', 'sprites', 'manifest.json'), 'utf8'));
  const bt = man.characters.angpao.extras && man.characters.angpao.extras.boss_type;
  assert.ok(bt, 'angpao.extras.boss_type');
  assert.equal(bt.frames, 4);
  assert.ok(bt.fps > 0 && bt.loop);
  const { w, h } = pngSize(path.join(WEB, 'assets', bt.sheet));
  assert.deepEqual([w, h], [bt.frames * man.frame.w, man.frame.h], 'its own 4-frame strip');
  assert.ok(!('boss_type' in man.characters.angpao.anims), 'the approved sheet rows are untouched');
  // office.js: 'type' at a head desk → 'boss_type' (when the strip is loaded); dozing / asleep keep their own rows
  assert.match(officeSrc, /name === 'type' && this\.atBossDesk\(\) && useSheet\(this\.sheetKey\) && SH\.hasAnim && SH\.hasAnim\(this\.sheetKey, 'boss_type'\)\) return 'boss_type'/);
  assert.match(officeSrc, /atBossDesk\(\) \{\s*return !this\.errand && this\.atDesk\(\) && this\.loc\.room === 'head';/);
  assert.match(officeSrc, /boss_type: 'type'/, 'an older sheet falls back to its type row');
  // planSpot: a station's own furniture decides the loop (drafting table = read even in the design room)
  assert.match(officeSrc, /activity: WORK_SLOT\.has\(own\.activity\) \? own\.activity : plan\.activity/);
  const sprites = fs.readFileSync(path.join(WEB, 'sprites.js'), 'utf8');
  assert.match(sprites, /chars\[id\]\.extras/, 'sprites.js loads the extra strips');
  assert.match(sprites, /SH\.hasAnim = function/);
});

/* ------------------------------------------------------------------ 2. the animated city */

test('bake: BASE has a see-through window glass area + a sky strip; the city sheets + layers are shipped', () => {
  for (const S of ['S', 'M', 'L']) {
    const J = JSON.parse(fs.readFileSync(path.join(HR, `${S}.json`), 'utf8'));
    for (const theme of ['day', 'night']) {
      assert.equal(pngSize(path.join(HR, `${S}-${theme}-base.png`)).colorType, 6, `${S}-${theme}-base is RGBA`);
      const sky = pngSize(path.join(HR, `${S}-${theme}-sky.png`));
      assert.deepEqual([sky.w, sky.h], [J.W, J.sky.h]);
    }
    assert.deepEqual(J.entrance.door, { frames: 4, fps: 8, w: 85, h: 70 });
  }
  for (const theme of ['day', 'night']) assert.deepEqual(Object.values(pngSize(path.join(HR, `door-${theme}.png`))).slice(0, 2), [340, 70]);
  const city = JSON.parse(fs.readFileSync(path.join(HR, 'city.json'), 'utf8'));
  // CITY-ANIM.md tables: fps / frames / scroll / reduced-motion frame
  const spec = {
    city_clouds_day: [1, 0, 1.25, 0], city_birds_day: [8, 1, 0, 3], city_cars_day: [24, 6, 0, 7], city_ferry_day: [24, 3, 0, 12],
    city_train_day: [8, 2, 0, 3], city_glints_day: [8, 2, 0, 0], city_clouds_night: [1, 0, 0.75, 0], city_stars_night: [16, 2, 0, 0],
    city_aircraft_night: [32, 4, 0, 16], city_windows_night: [8, 1, 0, 0], city_neon_night: [8, 2, 0, 0], city_beacons_night: [8, 4, 0, 6],
    city_trails_night: [24, 6, 0, 7], city_reflections_night: [16, 4, 0, 0],
  };
  const all = [...city.themes.day, ...city.themes.night];
  for (const [n, [frames, fps, scroll, still]] of Object.entries(spec)) {
    const l = all.find((x) => x.name === n);
    assert.ok(l, n);
    assert.deepEqual([l.frames, l.fps, l.scroll, l.still], [frames, fps, scroll, still], n);
    assert.ok(fs.existsSync(path.join(HR, l.sheet)), l.sheet);
  }
  assert.equal(city.themes.day[0].name, 'city_sky_day', 'the sky first, in table order');
});

test('city layers: frames advance with time, clouds scroll; reduced motion = the still frame, no scroll', () => {
  const O = bootAdapter();
  const C = O.HighriseCity;
  const cars = { x: 1, y: 1, w: 576, h: 88, frames: 24, fps: 6, cols: 3, still: 7 };
  assert.equal(C.layerAt(cars, 0, false).frame, 0);
  assert.equal(C.layerAt(cars, 1000, false).frame, 6);
  assert.deepEqual([C.layerAt(cars, 1000, false).sx, C.layerAt(cars, 1000, false).sy], [1, 1 + 2 * 88], 'row-major 3-column grid');
  assert.equal(C.layerAt(cars, 1000, true).frame, 7);
  assert.equal(C.layerAt(cars, 99999, true).frame, 7);
  const clouds = { x: 1, y: 91, w: 576, h: 88, frames: 1, fps: 0, scroll: 1.25, still: 0 };
  assert.equal(C.layerAt(clouds, 4000, false).off, 5);
  assert.equal(C.layerAt(clouds, 4000, true).off, 0);
  // drawStack: every layer tiled across the strip; two moments differ, two reduced moments are identical
  const calls = (t, reduced) => {
    const log = [];
    const g = { drawImage: (...a) => log.push(a.slice(1).join(',')) };
    const n = C.drawStack(g, [Object.assign({ sheet: 'a' }, clouds), Object.assign({ sheet: 'a' }, cars)], { a: {} }, 912, t, reduced);
    return { n, log: log.join('|') };
  };
  const a = calls(1000, false), b = calls(2600, false);
  assert.ok(a.n >= 4, 'tiled: ≥ 2 blits per layer over a 912-wide strip');
  assert.notEqual(a.log, b.log, 'the city moves');
  assert.equal(calls(1000, true).log, calls(2600, true).log, 'reduced motion: a still frame');
});

test('renderWorld draws the city backdrop under the BASE every frame; a hidden tab draws nothing', () => {
  const fn = officeSrc.slice(officeSrc.indexOf('function renderWorld(t)'), officeSrc.indexOf('function framePalette'));
  const back = fn.indexOf('Wd.drawBackdrop(g, env, t)');
  const bg = fn.indexOf('g.drawImage(scene.bg, 0, 0)');
  assert.ok(back > 0 && bg > back, 'the city first, then the background over it');
  const loop = officeSrc.slice(officeSrc.indexOf('function loop(ts)'), officeSrc.indexOf('/* ---------------- camera'));
  assert.ok(loop.indexOf('if (document.hidden && !shot) return;') < loop.indexOf('renderWorld(ts)'), 'hidden: the loop stops before drawing');
  // the adapter: drawBackdrop exists, paints the baked still until the city sheets load, and the BASE is cleared first
  const O = bootAdapter();
  const W = O.WorldHighrise.get('m');
  const ops = [];
  const g = new Proxy({}, { get: (_, k) => (k === 'fillStyle' ? '' : (...a) => ops.push(k)), set: () => true });
  assert.equal(W.drawBackdrop(g, { night: false, reduced: false }, 1000), 'flat', 'no art in node: a flat stand-in');
  assert.ok(ops.includes('clip'), 'clipped to the window strip');
  const src = fs.readFileSync(path.join(WEB, 'world-highrise.js'), 'utf8');
  assert.match(src, /g\.clearRect\(0, 0, W, H\);\s*g\.drawImage\(img, 0, 0, W, H\);/);
});

/* ------------------------------------------------------------------ 3. the entrance elevator door */

test('door FSM: opens 0→3 at 8 fps only while requested, holds, then closes 3→0; requests lapse', () => {
  const O = bootAdapter();
  const d = O.HighriseDoor.create({ frames: 4, frameMs: 125, holdMs: 300, ttl: 250 });
  let t = 1000;
  d.update(t);
  assert.equal(d.state(), 'closed');
  const frames = [];
  while (!d.isOpen() && t < 3000) {
    d.request('cat', t);
    frames.push(d.update((t += 50)));
  }
  assert.deepEqual([...new Set(frames)], [0, 1, 2, 3], 'every frame plays in order');
  assert.ok(t - 1000 >= 375, `fully open after 3 frame steps (${t - 1000} ms)`);
  // an idle-paced tick (250 ms) must not skip the half-open frames
  const d2 = O.HighriseDoor.create({ frames: 4, frameMs: 125 });
  d2.update(0);
  d2.request('x', 250);
  assert.equal(d2.update(250), 1);
  // nobody wants it: hold, then close through every frame
  const open = t;
  const back = [];
  while (!d.isClosed() && t < open + 3000) back.push(d.update((t += 50)));
  assert.ok(back.slice(0, 5).every((f) => f === 3), 'held open briefly after the last request');
  assert.deepEqual([...new Set(back)], [3, 2, 1, 0]);
  assert.ok(!d.animating());
});

test('door gate in office.js: an arrival stays unseen until the doors are open; an exit waits for them and they close after', () => {
  const gate = officeSrc.slice(officeSrc.indexOf('    doorGate() {'), officeSrc.indexOf('    /** r19: an orchestrator with nothing running dozes'));
  assert.ok(gate.length > 200, 'doorGate()');
  // arrival: in the cab (at the door feet, loc = DOOR) → request + hidden while not open
  assert.match(gate, /if \(!leaving && d < 1 && this\.loc === Wd\.DOOR\) \{\s*\/\/[^\n]*\n\s*door\.request\(this\.id, t\);\s*if \(!door\.isOpen\(\)\) \{\s*this\.gated = true;\s*this\.hidden = true;\s*return true;/);
  // exit: calls the door on its last steps and waits at the threshold until it is open
  assert.match(gate, /if \(leaving && d < DOOR_CALL\) \{\s*door\.request\(this\.id, t\);/);
  assert.match(gate, /if \(!door\.isOpen\(\) && next && d < DOOR_WAIT \+ 0\.5/);
  // step(): the gate runs before any move; the door ticks every update; a moving door keeps the loop lively
  assert.match(officeSrc, /if \(this\.doorGate\(\) \|\| now\(\) < this\.waitUntil\) return;/);
  assert.match(officeSrc, /if \(Wd\.entranceDoor\) Wd\.entranceDoor\.update\(t\);/);
  assert.match(officeSrc, /if \(Wd\.entranceDoor && Wd\.entranceDoor\.animating\(\)\) return true;/);
  assert.match(officeSrc, /if \(!this\.gated\) this\.hidden = false;/, 'a re-plan never reveals a cat still in the cab');

  // simulate the contract with the real FSM: a cat in the cab is hidden until open, then walks out; the doors close
  const O = bootAdapter();
  const W = O.WorldHighrise.get('m');
  const door = W.entranceDoor;
  assert.ok(door && typeof door.request === 'function', 'the adapter exposes the entrance door');
  assert.equal(W.FURNITURE[0].id, 'highrise:door', 'drawn first: between BASE and the cats');
  const feet = W.DOOR.pos;
  const cat = { x: feet.x, y: feet.y, hidden: true };
  const log = [];
  let t = 0;
  for (let i = 0; i < 200; i++, t += 70) {
    const d = Math.hypot(cat.x - feet.x, cat.y - feet.y);
    if (d < 46) door.request('c', t);
    if (cat.hidden && door.isOpen()) cat.hidden = false;
    if (!cat.hidden) cat.y -= 3; // walking out (≈ 43 units/s)
    door.update(t);
    log.push({ state: door.state(), hidden: cat.hidden, y: cat.y });
  }
  const firstSeen = log.findIndex((s) => !s.hidden);
  assert.ok(firstSeen > 0 && log.slice(0, firstSeen).every((s) => s.hidden), 'unseen while the doors open');
  assert.ok(log.slice(0, firstSeen).some((s) => s.state === 'opening'), 'the doors opened first');
  assert.equal(log[log.length - 1].state, 'closed', 'and closed after it left');
  const closingAt = log.findIndex((s) => s.state === 'closing');
  assert.ok(feet.y - log[closingAt].y >= 46, 'only once the cat is clear of the doorway');
});

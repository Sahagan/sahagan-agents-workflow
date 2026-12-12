// v1.9.0 part 2k — the highrise World-API adapter (web/world-highrise.js) + its server selection.
//
// The adapter is the ONLY thing office.js talks to for the world (it reads `Wd.<member>`), so the gate is:
//   1. it exposes every `Wd.<member>` office.js reads (grep office.js ⊆ adapter keys),
//   2. applyWorld picks it for engine 'highrise' and falls back to the v2 world when it is unavailable,
//   3. every station + rest + meeting seat (and อั่งเปา's hand-in spot upstairs) is reachable via pathBetween,
//   4. lib/world.mjs defaults to the highrise engine and maps the highrise room caps to head/dev/qa/design/research.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { OFFICE_DIR } from './helpers.mjs';
import { createWorld, engineOf, HIGHRISE_LAYOUTS } from '../lib/world.mjs';

const require = createRequire(import.meta.url);
const WEB = path.join(OFFICE_DIR, 'web');

// ---- boot the browser adapter in a Node shim (no DOM: loadImage/paint degrade, build() stays pure) --------------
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

// the world members office.js reads off `Wd` — extracted straight from the source so the list can never drift
function wdMembersFromOffice() {
  const src = fs.readFileSync(path.join(WEB, 'office.js'), 'utf8');
  const set = new Set();
  for (const m of src.matchAll(/\bWd\.([A-Za-z_][A-Za-z0-9_]*)/g)) set.add(m[1]);
  return [...set];
}

test('adapter exposes every Wd.<member> office.js reads', () => {
  const O = bootAdapter();
  const W = O.WorldHighrise.get('m');
  assert.ok(W, 'get(m) builds');
  const members = wdMembersFromOffice();
  assert.ok(members.length >= 20, `found ${members.length} Wd members in office.js`);
  const missing = members.filter((k) => !(k in W));
  assert.deepEqual(missing, [], `adapter is missing: ${missing.join(', ')}`);
});

test('get() returns the three sizes, null for a missing size (the applyWorld fallback trigger)', () => {
  const O = bootAdapter();
  for (const s of ['s', 'm', 'l']) assert.ok(O.WorldHighrise.get(s), `get(${s})`);
  assert.equal(O.WorldHighrise.get('zzz'), null, 'unknown size → null');
  // the exact expression office.js applyWorld uses: null adapter → the v2 world
  const World2 = { get: () => ({ v2: true, tag: 'v2' }) };
  const pick = (size) => (O.WorldHighrise && O.WorldHighrise.get(size)) || World2.get(size);
  assert.equal(pick('m').id, 'highrise-m', 'highrise present → highrise');
  assert.equal(pick('zzz').tag, 'v2', 'highrise missing → v2 fallback');
});

test('every station / rest / meeting seat is reachable from the entrance via pathBetween', () => {
  const O = bootAdapter();
  for (const size of ['s', 'm', 'l']) {
    const W = O.WorldHighrise.get(size);
    const L0 = O.Layouts['highrise-' + size];
    for (const s of L0.slots) {
      const spot = W.slotSpot(s.id);
      assert.ok(spot, `${size}:${s.id} has a spot`);
      const p = W.pathBetween(W.DOOR, spot);
      assert.ok(p.length >= 1, `${size}:${s.id} path non-empty`);
      const end = p[p.length - 1];
      assert.ok(Math.abs(end.x - spot.pos.x) < 0.01 && Math.abs(end.y - spot.pos.y) < 0.01, `${size}:${s.id} path ends on the seat`);
    }
  }
});

test('a ground-floor teammate can climb to อั่งเปา’s hand-in spot and back (the carry_report route)', () => {
  const O = bootAdapter();
  const W = O.WorldHighrise.get('m');
  const dev = W.SEATS.dev[0];           // level 0
  const boss = W.SEATS.head[0];          // level 1 (the mezzanine office)
  assert.equal(dev.level, 0);
  assert.equal(boss.deliver.level, 1, 'the hand-in spot is upstairs');
  const up = W.pathBetween(dev, boss.deliver);
  assert.ok(up.length > 2, 'the climb has waypoints (stair / elevator)');
  const top = up[up.length - 1];
  assert.ok(Math.abs(top.x - boss.deliver.pos.x) < 0.01 && Math.abs(top.y - boss.deliver.pos.y) < 0.01, 'ends at the hand-in spot');
  const down = W.pathBetween(boss.deliver, dev);
  const back = down[down.length - 1];
  assert.ok(Math.abs(back.x - dev.pos.x) < 0.01 && Math.abs(back.y - dev.pos.y) < 0.01, 'walks back to its desk');
});

test('spotFor maps the abstract rooms to highrise slots; mapPoint survives a size change (no rect-less room)', () => {
  const O = bootAdapter();
  const W = O.WorldHighrise.get('m');
  assert.equal(W.spotFor('head', 0).group, 'office', 'head → an office desk');
  assert.equal(W.spotFor('dev', 0).group, 'hotdesk', 'dev → a hot desk');
  assert.equal(W.spotFor('qa', 0).group, 'qa');
  assert.equal(W.spotFor('design', 0).group, 'art', 'design → the art room');
  assert.equal(W.spotFor('research', 0).group, 'library');
  assert.equal(W.spotFor('meeting', 0).group, 'atrium', 'meeting → an atrium bench');
  assert.equal(W.spotFor('living', 0).group, 'lounge', 'living → the lounge');
  // a size change keeps cats in place (office.js: WK.mapPoint(prev.L, next.L, …)) — the entrance has no tile rect, so
  // the augmented L must drop it or WorldKit.roomAt throws
  const K = O.WorldKit;
  const S = O.WorldHighrise.get('s');
  const q = K.mapPoint(W.L, S.L, { x: W.SEATS.dev[0].pos.x, y: W.SEATS.dev[0].pos.y });
  assert.ok(Number.isFinite(q.x) && Number.isFinite(q.y), 'mapPoint returns a point, no throw');
});

// ---- server-side selection (lib/world.mjs) ---------------------------------------------------------------------
test('lib/world.mjs defaults to the highrise engine and maps the highrise caps to the station rooms', () => {
  assert.equal(engineOf({}), 'highrise', 'default engine');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'office-r27-'));
  try {
    const roles = [
      { id: 'angpao', room: 'head' }, { id: 'phayu', room: 'dev' }, { id: 'taifoon', room: 'qa' },
      { id: 'timsum', room: 'design' }, { id: 'bonus', room: 'research' },
    ];
    const sessions = [{ sessionId: 's1', agentId: 'b1', state: 'active', status: 'running', lastActivityAt: new Date().toISOString() }];
    const agents = [
      { agentId: 'b1', role: 'angpao', status: 'working', sessionId: 's1' },
      { agentId: 'd1', role: 'phayu', status: 'working', sessionId: 's1' },
      { agentId: 'q1', role: 'taifoon', status: 'working', sessionId: 's1' },
      { agentId: 'a1', role: 'timsum', status: 'working', sessionId: 's1' },
      { agentId: 'r1', role: 'bonus', status: 'working', sessionId: 's1' },
    ];
    const w = createWorld(root, {}); // no world config → highrise
    const r = w.seats({ agents, sessions, roles, now: Date.now() });
    assert.equal(r.layout.world.engine, 'highrise');
    assert.ok(['s', 'm', 'l'].includes(r.layout.world.size), 'a size is chosen by cat count');
    const rooms = new Set(r.seats.map((s) => s.room));
    assert.ok(rooms.has('head'), 'orchestrator → head');
    for (const room of ['dev', 'qa', 'design', 'research']) assert.ok(rooms.has(room), `a teammate seated in ${room}`);
    // the highrise L caps carry the five station rooms assignSeats needs
    assert.equal(HIGHRISE_LAYOUTS.l.caps.office, 6, 'L has 6 offices (head caps source)');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

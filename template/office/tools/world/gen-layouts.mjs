#!/usr/bin/env node
// r20 — generates web/layouts/{s,m,l}.js (the S/M/L office worlds as DATA) from one parametric plan that follows the
// approved concepts (scratchpad office-S/M/L.png, sheets/preview-scene.png = S at native pixels), drawn STRAIGHT
// ORTHOGRAPHIC: every wall is a row or a column of 16-px tiles, no slanted walls.
//
// Dev tool only: excluded from the npm package (package.json "files"). Edit the PLANS table or the helpers, run
//   node office/tools/world/gen-layouts.mjs
// and commit the regenerated web/layouts/*.js. Tests (test/r20-world.test.mjs) validate the output: every seat
// reachable, nothing overlapping, doors open, anchors from sheets.json, offsets from cats.json.
//
// Units: 1 world unit = 1 native sprite pixel (cats 32×32, tiles 16×16). Tiles are [x, y] / rects [x, y, w, h] in
// tile units; anchors and cat positions (x, y) are world units. A furniture anchor is the sheets.json anchor point of
// its sprite (bottom-centre for standing things); a cat position is the cats.json anchor (16, 30) of its frame.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(fileURLToPath(new URL('../../web/layouts', import.meta.url)));
const T = 16;

// sprite sizes + anchors (copied from the approved sheets.json; test/r20-world.test.mjs keeps them in step with
// web/assets when ติ่มซำ lands the sheets)
const SPR = {
  courtyard_tree: [128, 128, 64, 124], courtyard_tree_small: [96, 96, 48, 93],
  bed_blue: [32, 32, 16, 30], bed_red: [32, 32, 16, 30], bed_green: [32, 32, 16, 30], bed_purple: [32, 32, 16, 30],
  basket_low: [32, 32, 16, 30], basket_padded: [32, 32, 16, 30], cat_tree: [48, 64, 24, 62],
  boss_desk: [64, 32, 32, 30], boss_chair: [26, 32, 13, 30], boss_bookshelf: [34, 48, 17, 46], boss_plant: [24, 30, 12, 28],
  boss_cat_picture: [24, 22, 12, 20], desk_lamp_glow: [40, 32, 20, 14],
  dual_desk_code: [32, 32, 16, 30], dual_desk_review: [32, 32, 16, 30], office_chair_north: [24, 28, 12, 26],
  whiteboard_diagram: [50, 27, 25, 25], server_rack: [24, 42, 12, 40], water_cooler: [20, 38, 10, 36], ceiling_pendant: [26, 28, 13, 26],
  easel_painting: [36, 48, 18, 46], easel_blank: [36, 48, 18, 46], drafting_table: [46, 40, 23, 38], brush_palette_table: [38, 38, 19, 36],
  wall_swatch_chart: [42, 32, 21, 30], leaning_canvases: [35, 36, 17, 34], studio_stool: [24, 24, 12, 22],
  qa_bench: [80, 42, 40, 40], microscope: [23, 27, 11, 25], test_tubes: [24, 22, 12, 20],
  library_ladder: [19, 45, 9, 43], library_bookshelf: [54, 50, 27, 48], reading_table: [64, 38, 32, 36], library_globe: [26, 31, 13, 29],
  indigo_sofa: [72, 40, 36, 38], indigo_rug: [72, 54, 36, 52], coffee_table: [38, 25, 19, 23], floor_lamp: [23, 43, 11, 41],
  lounge_wall_art: [25, 22, 12, 20], lounge_plant_large: [28, 34, 14, 32], lounge_plant_small: [21, 24, 10, 22],
  flower_hydrangea: [34, 30, 17, 28], flower_daisies: [34, 30, 17, 28], flower_rose: [34, 30, 17, 28], night_tree: [76, 84, 38, 82],
  night_shrub: [40, 28, 20, 26], jade_shrub: [32, 37, 16, 35], street_lamp: [20, 46, 10, 44], entrance_door_mat: [64, 56, 32, 54],
  amber_window: [64, 28, 32, 26], courtyard_bench: [40, 20, 20, 19], moon: [36, 36, 18, 18],
};
// cats.json interaction offsets (cat anchor = furniture anchor + offset). "type" has no cats.json row: the coder sits
// behind its dual desk like doze_desk / read (flagged for ติ่มซำ to fine-tune).
const IX = {
  sleep_bed: { dx: 0, dy: -8, facing: 'front', fg: { left: 4, top: 23, right: 28, bottom: 32 } },
  doze_desk: { dx: 0, dy: -13, facing: 'front' },
  paint: { dx: 18, dy: -8, facing: 'left' },
  read: { dx: 8, dy: -15, facing: 'front', fg: { left: 4, top: 20, right: 60, bottom: 38 } },
  lab: { dx: 26, dy: -17, facing: 'front' },
  drink: { dx: 16, dy: 1, facing: 'front' },
  perch: { dx: 5, dy: -49, facing: 'front', fg: { left: 12, top: 12, right: 38, bottom: 15 } },
  bench_sit: { dx: 0, dy: -4, facing: 'front', fg: { left: 1, top: 14, right: 39, bottom: 17 } },
  deliver: { dx: -21, dy: 2, facing: 'right' },
  // r20 art: the coder sits IN FRONT of its dual desk (the monitors face the viewer), seen from behind in an
  // office_chair_north that is drawn in front of it — the concept's corporate office
  type: { dx: 0, dy: 10, facing: 'up' },
  sit_sofa: { dx: 0, dy: -10, facing: 'front' },
};

// S / M / L — rooms, counts and band heights (tiles). officeW × offices + partitions = interior width = Lw+Cw+Rw+2.
const PLANS = {
  s: { offices: 2, officeW: 20, Lw: 15, Cw: 10, Rw: 14, artW: 14, libW: 0, mid: 5, low: 5, codeCols: 4, codeRows: 1, deskTop: 1, easels: 2, benches: 1, tables: 1, beds: 4, catTree: false },
  m: { offices: 4, officeW: 12, Lw: 17, Cw: 11, Rw: 21, artW: 10, libW: 10, mid: 6, low: 5, codeCols: 4, codeRows: 2, deskTop: 1, easels: 2, benches: 2, tables: 1, beds: 8, catTree: false },
  l: { offices: 6, officeW: 10, Lw: 19, Cw: 13, Rw: 31, artW: 15, libW: 15, mid: 8, low: 6, codeCols: 6, codeRows: 2, deskTop: 2, easels: 3, benches: 2, tables: 2, beds: 12, catTree: true },
};
const BEDS = ['bed_blue', 'bed_red', 'bed_green', 'bed_purple', 'basket_padded', 'basket_low'];

const build = (id) => {
  const p = PLANS[id];
  const I = p.offices * p.officeW + (p.offices - 1);
  if (p.Lw + p.Cw + p.Rw + 2 !== I) throw new Error(`${id}: band widths ${p.Lw}+${p.Cw}+${p.Rw}+2 ≠ ${I}`);
  if (p.libW && p.artW + p.libW + 1 !== p.Rw) throw new Error(`${id}: art + library ≠ right column`);
  const EXT_X = 2;
  const EXT_TOP = 2;
  const EXT_BOTTOM = 3;
  const bx0 = EXT_X; // west outer wall column
  const ix0 = bx0 + 1; // first interior column
  const ix1 = ix0 + I - 1; // last interior column
  const bx1 = ix1 + 1; // east outer wall column
  const y0 = EXT_TOP; // north outer wall row
  const face = y0 + 1; // office back-wall face (blocked; shelves / windows / art are painted on it)
  const of0 = face + 1; // office floor rows of0..of0+2
  const rail = of0 + 3;
  const hall0 = rail + 1; // suite hallway rows hall0..hall0+1
  const div = hall0 + 2; // wall between the boss suite and the middle band
  const m0 = div + 1; // middle band rows m0..m0+mid-1
  const mw = m0 + p.mid; // wall between the middle and the lower band (left / right columns only)
  const l0 = mw + 1; // lower band rows l0..l0+low-1
  const front = l0 + p.low; // front wall (windows + the double door)
  const cols = bx1 + 1 + EXT_X;
  const rows = front + 1 + EXT_BOTTOM;
  const xa = ix0 + p.Lw; // wall column: left column | courtyard
  const xb = xa + 1 + p.Cw; // wall column: courtyard | right column
  const xs = p.libW ? xb + 1 + p.artW : null; // wall column: art | library (M / L)
  const cx0 = xa + 1;
  const cx1 = xb - 1;
  const rx0 = xb + 1;

  const rooms = {};
  const walls = [];
  const doors = [];
  const furniture = [];
  const slots = [];
  const lights = [];
  const room = (rid, kind, rect, extra = {}) => (rooms[rid] = { id: rid, kind, rect, ...extra });
  const wall = (rect, kind = 'wall') => walls.push({ rect, kind });
  const door = (rect, a, b) => doors.push({ rect, between: [a, b] });
  let fid = 0;
  // furniture whose sprite stands with its bottom on the footprint's bottom edge, centred on it
  const put = (sprite, rid, fp, { layer = 'object', block = true, ax = null, id = null } = {}) => {
    const [w, h, axs, ays] = SPR[sprite];
    const x = ax !== null ? ax : fp[0] * T + (fp[2] * T) / 2;
    const y = (fp[1] + fp[3]) * T - (h - ays);
    const f = { id: id || `${sprite}_${++fid}`, sprite, room: rid, x: Math.round(x), y: Math.round(y), w, h, ax: axs, ay: ays, layer, block: block ? [fp] : [] };
    furniture.push(f);
    return f;
  };
  // a decoration stuck at a wall point (no footprint)
  const deco = (sprite, rid, x, y, layer = 'wall') => {
    const [w, h, ax, ay] = SPR[sprite];
    const f = { id: `${sprite}_${++fid}`, sprite, room: rid, x: Math.round(x), y: Math.round(y), w, h, ax, ay, layer, block: [] };
    furniture.push(f);
    return f;
  };
  const tileOf = (x, y) => [Math.floor(x / T), Math.floor(y / T)];
  // a slot: where a cat is drawn while using a furniture piece; it walks to `approach` (a free tile) first
  const slot = (sid, f, activity, group, approach, extra = {}) => {
    const ix = IX[activity];
    const dx = extra.dx !== undefined ? extra.dx : ix.dx;
    const s = { id: sid, furniture: f.id, room: f.room, activity, group, x: f.x + dx, y: f.y + ix.dy, facing: extra.facing || ix.facing, approach };
    if (ix.fg) s.fg = ix.fg;
    if (extra.flag) s.note = extra.flag;
    for (const k of ['owner', 'secondary']) if (extra[k] !== undefined) s[k] = extra[k];
    slots.push(s);
    return s;
  };

  /* ---- building shell ---- */
  room('garden', 'exterior', [0, 0, cols, rows], { labelKey: 'room.garden' });
  wall([bx0, y0, I + 2, 1]); // north
  wall([bx0, y0, 1, front - y0 + 1]); // west
  wall([bx1, y0, 1, front - y0 + 1]); // east
  wall([bx0, front, I + 2, 1], 'front'); // south (windows)
  const doorX = cx0 + Math.floor((p.Cw - 2) / 2);
  door([doorX, front, 2, 1], 'entrance', 'garden');

  /* ---- boss suite: private offices + hallway ---- */
  room('boss', 'boss', [ix0, face, I, hall0 + 2 - face], { labelKey: 'room.head', floor: 'warm_wood_floor' });
  wall([ix0, face, I, 1], 'face');
  const head = [];
  for (let i = 0; i < p.offices; i++) {
    const ox = ix0 + i * (p.officeW + 1);
    const w = p.officeW;
    room(`office${i}`, 'office', [ox, of0, w, 3], { parent: 'boss', index: i, labelKey: 'room.office', floor: 'warm_wood_floor' });
    if (i < p.offices - 1) wall([ox + w, face, 1, rail - face + 1], 'partition');
    // railing with a 2-tile door in the middle
    const dx = ox + Math.floor(w / 2) - 1;
    wall([ox, rail, w, 1], 'railing');
    door([dx, rail, 2, 1], `office${i}`, 'hall'); // the door carves the railing
    // shelf (left) · desk · bed — S offices are wider: more air between them
    const big = w >= 16;
    const shelfX = ox + (big ? 1 : 0);
    const deskX = ox + (big ? 6 : 3);
    const bedX = deskX + (big ? 6 : 5);
    put('boss_bookshelf', `office${i}`, [shelfX, of0, 2, 1]);
    const desk = put('boss_desk', `office${i}`, [deskX, of0 + 1, 4, 1], { id: `boss_desk_${i}` });
    const chair = put('boss_chair', `office${i}`, [deskX + 1, of0, 2, 1], { block: false, ax: desk.x });
    chair.y = desk.y - 14; // stands behind the desk; the boss sits in front of it (z just behind the cat)
    chair.z = desk.y + IX.doze_desk.dy - 1;
    deco('desk_lamp_glow', `office${i}`, desk.x - 22, desk.y - 14, 'emissive');
    const bed = put(BEDS[i % 4], `office${i}`, [bedX, of0 + 1, 2, 1], { id: `boss_bed_${i}` });
    if (big) put('boss_plant', `office${i}`, [ox + w - 2, of0, 1, 1]);
    deco('boss_cat_picture', `office${i}`, desk.x + (big ? 44 : 36), face * T + 14);
    const work = slot(`head${i}`, desk, 'doze_desk', 'boss', [deskX + 2, of0], { owner: i });
    work.activity = 'boss_desk'; // the boss's seat: work / idle / doze_desk (web/worldkit.js decides which)
    const sleep = slot(`head${i}_bed`, bed, 'sleep_bed', 'boss_bed', [bedX, of0 + 2], { owner: i });
    const dv = slot(`head${i}_deliver`, desk, 'deliver', 'deliver', null, { owner: i });
    dv.approach = tileOf(dv.x, dv.y);
    head.push({ office: `office${i}`, desk: work.id, bed: sleep.id, deliver: dv.id });
    lights.push({ x: desk.x - 22, y: desk.y - 22, r: 46, tone: 'warm', kind: 'desk_lamp' });
  }
  room('hall', 'hall', [ix0, hall0, I, 2], { parent: 'boss', labelKey: 'room.hall', floor: 'warm_wood_floor' });

  /* ---- the wall under the suite; the courtyard column stays open (steps) ---- */
  wall([ix0, div, cx0 - ix0, 1]);
  wall([xb, div, ix1 - xb + 1, 1]);
  wall([xa, div, 1, front - div]); // left column | courtyard
  wall([xb, div, 1, front - div]); // courtyard | right column
  wall([ix0, mw, xa - ix0, 1]);
  wall([rx0, mw, ix1 - rx0 + 1, 1]);
  if (xs) wall([xs, m0, 1, p.mid]);

  /* ---- coding (corporate office) ---- */
  room('dev', 'dev', [ix0, m0, p.Lw, p.mid], { labelKey: 'room.dev', floor: 'corporate_carpet' });
  door([xa, m0 + 1, 1, 2], 'dev', 'courtyard');
  door([xa - 3, div, 2, 1], 'dev', 'hall');
  const dev = [];
  for (let r = 0; r < p.codeRows; r++) {
    for (let c = 0; c < p.codeCols; c++) {
      const x = ix0 + 1 + c * 3;
      // desk rows 3 tiles apart: the desk sprite (2 tiles high) + the seat row below it (walkable: the coder walks in
      // along it and sits facing its monitors)
      const y = m0 + p.deskTop + r * 3;
      const f = put(r % 2 ? 'dual_desk_review' : 'dual_desk_code', 'dev', [x, y, 2, 1]);
      const s = slot(`dev${dev.length}`, f, 'type', 'work', [x, y + 1]);
      const ch = put('office_chair_north', 'dev', [x, y + 1, 2, 1], { block: false, ax: f.x });
      ch.y = s.y + 13; // the chair back hides the coder's lower body (head + shoulders show above it)
      ch.z = s.y + 1; // in front of the coder
      s.secondary = ch.id;
      dev.push(s.id);
    }
    lights.push({ x: (ix0 + 1 + p.codeCols * 1.5) * T, y: (m0 + p.deskTop + r * 3) * T, r: 70 + p.codeCols * 4, tone: 'white', kind: 'pendant' });
  }
  for (let c = 0; c < p.codeCols; c += 2) deco('ceiling_pendant', 'dev', (ix0 + 2.5 + c * 3) * T, m0 * T + 10, 'wall');
  const coolerX = ix0 + p.Lw - 3;
  const cooler = put('water_cooler', 'dev', [coolerX, m0, 1, 1]);
  // the rack stands left of the cooler, unless the desk row reaches it (S): then in the corner right of the cooler
  const lastDesk = ix0 + 1 + (p.codeCols - 1) * 3 + 1;
  put('server_rack', 'dev', [p.deskTop === 1 && lastDesk >= coolerX - 2 ? coolerX + 2 : coolerX - 2, m0, 1, 1]);
  deco('whiteboard_diagram', 'dev', (ix0 + 4) * T, m0 * T - 2);
  const rest = [];
  rest.push(slot('cooler', cooler, 'drink', 'rest', [coolerX + 1, m0]).id);

  /* ---- courtyard + tree, entrance ---- */
  room('courtyard', 'courtyard', [cx0, div, p.Cw, mw - div + 1], { labelKey: 'room.courtyard', floor: 'courtyard_stone' });
  room('entrance', 'entrance', [cx0, l0, p.Cw, p.low], { labelKey: 'room.entrance', floor: 'courtyard_stone' });
  const pw = 4;
  const ph = p.mid >= 6 ? 3 : 2;
  const px = cx0 + Math.floor((p.Cw - pw) / 2);
  const py = m0 + 1;
  const big = p.Cw >= 12;
  const tree = put(big ? 'courtyard_tree' : 'courtyard_tree_small', 'courtyard', [px, py, pw, ph], { id: 'tree' });
  tree.anim = { frames: 6, fps: 5, loop: true, reducedFrame: 0 };
  lights.push({ x: tree.x - 18, y: tree.y - 46, r: 30, tone: 'warm', kind: 'lantern' }, { x: tree.x + 18, y: tree.y - 40, r: 30, tone: 'warm', kind: 'lantern' });
  for (const [lx, ly] of [[cx0, m0], [cx1, m0], [cx0, front - 1], [cx1, front - 1]]) { // flank the planter top + the entrance
    put('street_lamp', 'courtyard', [lx, ly, 1, 1]); // a courtyard lamp post on that tile
    lights.push({ x: lx * T + 8, y: ly * T + 16 - 2 - 44 + 12, r: 40, tone: 'warm', kind: 'lamp_post', anim: 'street_lamp_glow' });
  }
  const benchY = py + ph; // the row under the planter
  const b1 = put('courtyard_bench', 'courtyard', [px - 2, benchY, 3, 1]);
  const b2 = put('courtyard_bench', 'courtyard', [px + pw - 1, benchY, 3, 1]);
  rest.push(slot('bench0', b1, 'bench_sit', 'rest', [px - 1, benchY + 1]).id);
  rest.push(slot('bench1', b2, 'bench_sit', 'rest', [px + pw, benchY + 1]).id);
  // the double door sits IN the front wall (its mat outside on the path)
  deco('entrance_door_mat', 'front', (doorX + 1) * T, (front + 1) * T + 6, 'wall');
  const mailbox = { x: (doorX + 3) * T + 8, y: (front - 1) * T + 8 };

  /* ---- right column: art studio (+ library in M / L) ---- */
  room('design', 'design', [rx0, m0, p.artW, p.mid], { labelKey: 'room.design', floor: 'art_wood_floor' });
  door([xb, m0 + 1, 1, 2], 'design', 'courtyard');
  door([rx0 + 1, div, 2, 1], 'design', 'hall');
  const design = [];
  for (let k = 0; k < p.easels; k++) {
    const ex = rx0 + 2 + k * 4;
    const f = put('easel_painting', 'design', [ex, m0 + 2, 2, 1]);
    const st = put('studio_stool', 'design', [ex + 2, m0 + 2, 1, 1], { block: false });
    st.x = f.x + 20; // cats.json paint.secondaryFurniture: the stool at (+20, +10), drawn BEHIND the cat
    st.y = f.y + 10;
    st.z = f.y + IX.paint.dy - 1; // z = the sort key (default y): just behind the painter
    design.push(slot(`des${k}`, f, 'paint', 'work', [ex + 2, m0 + 2], { secondary: st.id }).id);
  }
  put('drafting_table', 'design', [rx0 + p.artW - 4, m0 + 3, 3, 1]);
  put('leaning_canvases', 'design', [rx0 + p.artW - 2, m0 + p.mid - 1, 2, 1]);
  put('brush_palette_table', 'design', [rx0 + p.artW - 3, m0 + 1, 2, 1]);
  deco('wall_swatch_chart', 'design', (rx0 + p.artW - 4) * T, m0 * T - 2);
  lights.push({ x: (rx0 + p.artW / 2) * T, y: (m0 + 1) * T, r: 70, tone: 'warm', kind: 'pendant' });

  const research = [];
  const table = (rid, tx, ty) => {
    const f = put('reading_table', rid, [tx, ty, 4, 1]);
    research.push(slot(`lib${research.length}`, f, 'read', 'work', [tx + 2, ty - 1]).id);
    research.push(slot(`lib${research.length}`, f, 'read', 'work', [tx + 1, ty - 1], { dx: -22, flag: 'second reader: 30 units left of the first, so the two full-size desk nameplates (CLAUDE 27 units) never touch (r20b)' }).id);
    lights.push({ x: f.x, y: f.y - 30, r: 46, tone: 'warm', kind: 'reading_lamp' });
  };
  if (p.libW) {
    room('library', 'library', [xs + 1, m0, p.libW, p.mid], { labelKey: 'room.library', floor: 'warm_wood_floor' });
    door([xs + 1 + Math.floor(p.libW / 2), div, 2, 1], 'library', 'hall');
    put('library_bookshelf', 'library', [xs + 1, m0, 3, 1]);
    put('library_bookshelf', 'library', [xs + p.libW - 3, m0, 3, 1]);
    put('library_globe', 'library', [xs + p.libW - 1, m0 + p.mid - 1, 1, 1]);
    for (let k = 0; k < p.tables; k++) table('library', xs + 2 + k * 6, m0 + 3);
  }

  /* ---- lower left: QA lab (S: + library corner) ---- */
  room('qa', 'qa', [ix0, l0, p.Lw, p.low], { labelKey: p.libW ? 'room.qa' : 'room.qalib', floor: 'corporate_carpet' });
  door([xa, l0 + 1, 1, 2], 'qa', 'entrance');
  const qa = [];
  for (let k = 0; k < p.benches; k++) {
    const x = ix0 + 1 + k * 6;
    const f = put('qa_bench', 'qa', [x, l0 + 2, 5, 1]);
    const mic = deco('microscope', 'qa', f.x + 17, f.y - 16, 'object'); // cats.json lab.secondaryFurniture
    mic.z = f.y + 1; // in front of the tester, who is drawn over the bench (cats.json: furniture → cat → microscope)
    qa.push(slot(`qa${qa.length}`, f, 'lab', 'work', [x + 4, l0 + 1], { secondary: mic.id }).id);
    qa.push(slot(`qa${qa.length}`, f, 'lab', 'work', [x + 1, l0 + 1], { dx: -14, flag: 'second tester: own offset, tune' }).id);
  }
  lights.push({ x: (ix0 + p.Lw / 2) * T, y: (l0 + 1) * T, r: 70, tone: 'cool', kind: 'pendant' });
  if (!p.libW) {
    rooms.qa.alsoLibrary = true;
    put('library_bookshelf', 'qa', [ix0 + p.Lw - 4, l0, 3, 1]);
    put('library_ladder', 'qa', [ix0 + p.Lw - 1, l0, 1, 1]);
    table('qa', ix0 + p.Lw - 6, l0 + 3);
  }

  /* ---- lower right: the lounge (many beds, a cat tree in L) ---- */
  room('lounge', 'lounge', [rx0, l0, ix1 - rx0 + 1, p.low], { labelKey: 'room.lounge', floor: 'lounge_brick_wall' });
  door([xb, l0 + 1, 1, 2], 'lounge', 'entrance');
  const lw = ix1 - rx0 + 1;
  const sofa = put('indigo_sofa', 'lounge', [rx0 + lw - 6, l0, 5, 1]);
  rest.push(slot('sofa0', sofa, 'sit_sofa', 'rest', [rx0 + lw - 5, l0 + 1], { dx: -14 }).id);
  rest.push(slot('sofa1', sofa, 'sit_sofa', 'rest', [rx0 + lw - 3, l0 + 1], { dx: 14 }).id);
  put('indigo_rug', 'lounge', [rx0 + lw - 6, l0 + 2, 5, 2], { layer: 'floor', block: false });
  put('floor_lamp', 'lounge', [rx0 + lw - 7, l0, 1, 1]);
  put('coffee_table', 'lounge', [rx0 + lw - 5, l0 + 3, 3, 1]);
  deco('lounge_wall_art', 'lounge', (rx0 + lw - 1) * T, l0 * T - 1);
  put('lounge_plant_large', 'lounge', [ix1, l0 + p.low - 1, 1, 1]);
  lights.push({ x: sofa.x, y: sofa.y - 20, r: 60, tone: 'warm', kind: 'floor_lamp' });
  const perRow = p.beds / 2;
  for (let k = 0; k < p.beds; k++) {
    const r = Math.floor(k / perRow);
    const c = k % perRow;
    const x = rx0 + 1 + c * 3;
    const y = l0 + 1 + r * 2;
    const f = put(BEDS[k % BEDS.length], 'lounge', [x, y, 2, 1]);
    rest.unshift(slot(`bed${k}`, f, 'sleep_bed', 'rest', [x, y + 1]).id); // beds first: the preferred rest
  }
  if (p.catTree) {
    const tx = rx0 + 1 + perRow * 3;
    const f = put('cat_tree', 'lounge', [tx, l0 + 1, 3, 2]);
    const perch = slot('perch', f, 'perch', 'rest', [tx + 1, l0 + 3]);
    perch.climb = true; // the cat jumps up from the approach tile (the renderer eases the hop, no path)
    rest.push(perch.id);
  }

  /* ---- outside: path, lamps, garden ---- */
  const extY = front + 1;
  for (const x of [doorX - 2, doorX + 3]) {
    put('street_lamp', 'garden', [x, extY, 1, 1]);
    lights.push({ x: x * T + 8, y: (extY + 1) * T - 2 - 44 + 12, r: 56, tone: 'warm', kind: 'street_lamp', anim: 'street_lamp_glow' });
  }
  for (let x = bx0 + 2; x < bx1 - 2; x += 6) if (Math.abs(x - doorX) > 3) deco('amber_window', 'front', x * T + 32, front * T + 22, 'wall');
  for (let x = bx0 + 2; x < bx1 - 2; x += 6) if (Math.abs(x - doorX) > 3) lights.push({ x: x * T + 32, y: (front + 1) * T + 10, r: 40, tone: 'warm', kind: 'window_spill' });
  const shrubs = ['flower_hydrangea', 'night_shrub', 'flower_daisies', 'jade_shrub', 'flower_rose'];
  let n = 0;
  for (let x = bx0; x < bx1 - 1; x += 4) if (x + 2 < doorX - 2 || x > doorX + 4) put(shrubs[n++ % shrubs.length], 'garden', [x, extY + 1, 2, 1]);
  put('night_tree', 'garden', [0, y0 + 2, 2, 1]);
  put('night_tree', 'garden', [cols - 2, y0 + 2, 2, 1]);
  put('night_tree', 'garden', [0, front - 2, 2, 1]);
  put('night_tree', 'garden', [cols - 2, front - 2, 2, 1]);
  deco('moon', 'garden', 30, 20, 'sky');
  const fireflies = [];
  for (let i = 0; i < 8; i++) fireflies.push({ x: ((i * 97) % (cols * T - 40)) + 20, y: i % 2 ? (front + 2) * T + (i * 7) % 30 : 20 + (i * 13) % 40 });

  const doorSpot = { x: (doorX + 1) * T, y: (rows - 1) * T + 8 };
  const caps = { head: p.offices, dev: dev.length, qa: qa.length, design: design.length, research: research.length, rest: rest.length };
  return {
    v: 1, id, tile: T, cols, rows, W: cols * T, H: rows * T,
    building: [bx0, y0, I + 2, front - y0 + 1],
    rooms, walls, doors, furniture, slots, lights, fireflies,
    seats: { head, dev, qa, design, research }, rest,
    door: doorSpot, mailbox, caps,
  };
};

fs.mkdirSync(OUT, { recursive: true });
for (const id of Object.keys(PLANS)) {
  const L = build(id);
  const body = JSON.stringify(L);
  const src = `/* GENERATED by office/tools/world/gen-layouts.mjs — the ${id.toUpperCase()} office world (r20). Edit the generator, not this file. */
(function (root, data) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = data;
  else {
    const O = (root.Office = root.Office || {});
    (O.Layouts = O.Layouts || {})[data.id] = data;
  }
})(typeof window !== 'undefined' ? window : globalThis, ${body});
`;
  fs.writeFileSync(path.join(OUT, `${id}.js`), src);
  console.log(`${id}: ${L.cols}×${L.rows} tiles (${L.W}×${L.H}) · furniture ${L.furniture.length} · slots ${L.slots.length} · caps ${JSON.stringify(L.caps)} · ${Buffer.byteLength(src)} B`);
}

/* Agent Office — world layout, furniture, lighting (logical 384×208 units; rendered at 2 px/unit so the
 * 32×32 Codex cat sheets sit at native resolution). */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});

  const W = 384;
  const BASE_H = 208;
  let H = BASE_H; // grows when the living room needs more rows (hot-desk annex below the lounge)
  const ANNEX_ROW = 36;
  let extraRows = 0;
  const LANE = 110;
  const R = (g, x, y, w, h, c) => {
    g.fillStyle = c;
    g.fillRect(x, y, w, h);
  };
  const P = (x, y) => ({ x, y });

  /* ---------- rooms & seats ---------- */
  const ROOMS = {
    head: { x: 0, y: 22, w: 102, h: 70, door: P(50, LANE), hub: P(50, 86), labelKey: 'room.head' },
    dev: { x: 106, y: 22, w: 108, h: 70, door: P(160, LANE), hub: P(160, 86), labelKey: 'room.dev' },
    qa: { x: 218, y: 22, w: 102, h: 70, door: P(268, LANE), hub: P(268, 86), labelKey: 'room.qa' },
    design: { x: 0, y: 126, w: 118, h: 72, door: P(60, LANE), hub: P(60, 136), labelKey: 'room.design' },
    lounge: { x: 122, y: 126, w: 116, h: 72, door: P(180, LANE), hub: P(180, 136), labelKey: 'room.lounge' },
    entrance: { x: 242, y: 126, w: 78, h: 72, door: P(280, LANE), hub: P(280, 136), labelKey: 'room.entrance' },
    library: { x: 324, y: 22, w: 60, h: 176, door: P(310, LANE), hub: P(342, LANE), labelKey: 'room.library' },
    corridor: { x: 0, y: 98, w: 324, h: 24, door: null, hub: null, label: '' },
    // hot-desk annex below the lounge (only drawn when the living room needs a 2nd row); entered by the
    // steps at the lounge's bottom-right (x 214..234)
    annex: { x: 0, y: BASE_H, w: 240, h: 0, door: P(180, LANE), hub: P(224, 142), labelKey: 'room.annex' },
  };

  const spot = (key, room, pos, via, kind) => ({ key, room, pos, via: via || [], kind: kind || 'stand' });
  /* r19 — BOSS ROOM (ห้องหัวหน้า): one desk per open อั่งเปา session (lib/seats.mjs, office/config.json "bossSeats",
   * 1–6; index 0 = the main desk). THIS TABLE IS THE ONE PLACE TO EDIT — the seats, the furniture and the hand-in spots
   * are all derived from it (the next concept-art round moves these numbers, nothing else):
   *   seat  = where the cat sits (its feet), behind the desk · desk = the furniture box (top-left x, y, width)
   *   via   = walking waypoints from the room hub (50,86) — up the centre aisle (x 40..60, under the door), then along
   *           the lane y 68 between the main desk and the front row · front = where a teammate stands to hand in its report
   * Layout: the big main desk in the middle; the front row has 2 desks each side of the aisle; a 6th desk sits right of
   * the main desk. Only the first `bossSeats` desks are drawn (setBossSeats), so 1 seat = the classic room. */
  const BOSS_DESKS = [
    { seat: P(52, 54), desk: { x: 24, y: 50, w: 54 }, via: [P(50, 68), P(20, 68), P(20, 44), P(52, 44)], front: P(54, 68) },
    { seat: P(30, 78), desk: { x: 20, y: 74, w: 20 }, via: [P(50, 68), P(30, 68)], front: P(33, 89) },
    { seat: P(70, 78), desk: { x: 60, y: 74, w: 20 }, via: [P(50, 68), P(70, 68)], front: P(67, 89) },
    { seat: P(10, 78), desk: { x: 1, y: 74, w: 18 }, via: [P(50, 68), P(10, 68)], front: P(13, 89) },
    { seat: P(90, 78), desk: { x: 81, y: 74, w: 19 }, via: [P(50, 68), P(90, 68)], front: P(87, 89) },
    { seat: P(91, 54), desk: { x: 82, y: 50, w: 18 }, via: [P(50, 68), P(80, 68), P(80, 44), P(91, 44)], front: P(91, 68) },
  ];
  let bossCap = 1; // desks drawn (state.layout.rooms.head)
  const SEATS = {
    head: BOSS_DESKS.map((d, i) => Object.assign(spot('head' + i, 'head', d.seat, d.via, 'desk'), { front: d.front })),
    dev: [
      spot('dev0', 'dev', P(126, 54), [P(141, 86), P(141, 44), P(126, 44)], 'desk'),
      spot('dev1', 'dev', P(162, 54), [P(141, 86), P(141, 44), P(162, 44)], 'desk'),
      spot('dev2', 'dev', P(198, 54), [P(177, 86), P(177, 44), P(198, 44)], 'desk'),
      spot('dev3', 'dev', P(162, 76), [P(141, 86), P(141, 68), P(162, 68)], 'desk'),
    ],
    qa: [
      spot('qa0', 'qa', P(240, 54), [P(268, 44), P(240, 44)], 'desk'),
      spot('qa1', 'qa', P(298, 54), [P(268, 44), P(298, 44)], 'desk'),
    ],
    design: [
      spot('des0', 'design', P(30, 162), [P(60, 148), P(30, 148)], 'desk'),
      spot('des1', 'design', P(90, 162), [P(60, 148), P(90, 148)], 'desk'),
    ],
    library: [
      spot('lib0', 'library', P(355, 76), [P(342, 96), P(329, 96), P(329, 64), P(355, 64)], 'desk'),
      spot('lib1', 'library', P(350, 152), [P(342, 136), P(350, 140)], 'desk'),
    ],
  };
  const OVERFLOW = {
    head: [spot('headX0', 'head', P(91, 66), [P(76, 86), P(76, 62), P(91, 62)]), spot('headX1', 'head', P(30, 80))],
    dev: [spot('devX0', 'dev', P(124, 80)), spot('devX1', 'dev', P(196, 80)), spot('devX2', 'dev', P(150, 80))],
    qa: [spot('qaX0', 'qa', P(240, 80)), spot('qaX1', 'qa', P(298, 80))],
    design: [spot('desX0', 'design', P(36, 188)), spot('desX1', 'design', P(96, 188))],
    library: [spot('libX0', 'library', P(370, 186), [P(342, 134), P(360, 176)], 'sofa'), spot('libX1', 'library', P(334, 116)), spot('libX2', 'library', P(374, 92), [P(342, 92), P(374, 92)])],
  };
  // round 10 (contract r10): visitor seats — a teammate working in this room for a task of this type, on a laptop.
  // Server seats { room, kind: 'visitor', index } with index 0..layout.visitors[room]-1 (separate from desk indexes).
  const VISITOR = {
    dev: [spot('devV0', 'dev', P(124, 80), [P(141, 86)], 'cushion'), spot('devV1', 'dev', P(198, 80), [P(177, 86)], 'cushion')],
    qa: [spot('qaV0', 'qa', P(240, 80), [P(254, 86)], 'cushion'), spot('qaV1', 'qa', P(298, 80), [P(284, 86)], 'cushion')],
    design: [spot('desV0', 'design', P(36, 188), [P(60, 180)], 'cushion'), spot('desV1', 'design', P(96, 188), [P(60, 180)], 'cushion')],
    // the reading rug (clear of both desks), then the armchair at the back
    library: [spot('libV0', 'library', P(364, 119), [P(364, LANE)], 'cushion'), spot('libV1', 'library', P(370, 186), [P(342, 134), P(360, 176)], 'sofa')],
  };
  const LOUNGE = [
    spot('sofa0', 'lounge', P(154, 172), [P(212, 140), P(212, 186), P(154, 186)], 'sofa'),
    spot('sofa1', 'lounge', P(170, 172), [P(212, 140), P(212, 186), P(170, 186)], 'sofa'),
    spot('sofa2', 'lounge', P(186, 172), [P(212, 140), P(212, 186), P(186, 186)], 'sofa'),
    spot('bean0', 'lounge', P(222, 190), [P(212, 140), P(212, 186)], 'bean'),
    spot('bean1', 'lounge', P(132, 190), [P(130, 142)], 'bean'),
    spot('loungeX0', 'lounge', P(200, 194), [P(212, 140), P(212, 186)]),
    spot('loungeX1', 'lounge', P(146, 194), [P(130, 142)]),
    spot('corX0', 'corridor', P(116, LANE)),
    spot('corX1', 'corridor', P(212, LANE)),
    spot('corX2', 'corridor', P(236, LANE)),
  ];
  // round 8 (contract F): head 1 + meeting table 4 · dev 4 · qa 2 · design 2 · research 2 · living rows of 8
  // r19: the meeting spots (a welcomed newcomer stands here) moved to the aisle / lane — the front row has desks now
  const MEETING = [
    spot('meet0', 'head', P(60, 67), [P(50, 68)], 'meeting'),
    spot('meet1', 'head', P(44, 89), [], 'meeting'),
    spot('meet2', 'head', P(57, 89), [], 'meeting'),
    spot('meet3', 'head', P(40, 67), [P(50, 68)], 'meeting'),
  ];
  // living room row 0 = the lounge: sofa ×3, bean bags ×2, floor cushions ×3 (same order as lib/seats.mjs LIVING_ROW)
  const LIVING0 = [
    LOUNGE[0], LOUNGE[1], LOUNGE[2], LOUNGE[3], LOUNGE[4],
    spot('cush0', 'lounge', P(150, 194), [P(130, 142), P(130, 186)], 'cushion'),
    spot('cush1', 'lounge', P(172, 196), [P(212, 140), P(212, 186), P(172, 190)], 'cushion'),
    spot('cush2', 'lounge', P(194, 196), [P(212, 140), P(212, 186), P(194, 190)], 'cushion'),
  ];
  const DOOR = spot('door', 'entrance', P(280, 216), [P(280, 186)]);
  const MAILBOX = P(306, 146);

  function pathBetween(from, to) {
    if (from && to && from.key === to.key) return [];
    const pts = [];
    if (from) for (let i = from.via.length - 1; i >= 0; i--) pts.push(from.via[i]);
    const fr = from ? ROOMS[from.room] : null;
    const tr = ROOMS[to.room];
    if (!fr || fr !== tr) {
      if (fr && fr.hub) pts.push(fr.hub, fr.door);
      if (tr.hub) pts.push(tr.door, tr.hub);
    } else if (fr.hub) pts.push(fr.hub);
    for (const v of to.via) pts.push(v);
    pts.push(to.pos);
    return pts.map((p) => ({ x: p.x, y: p.y }));
  }

  /* ---------- background (static, cached) ---------- */
  function floorParquet(g, x, y, w, h) {
    R(g, x, y, w, h, '#c78b55');
    for (let yy = y; yy < y + h; yy += 4) {
      R(g, x, yy, w, 1, '#ad733f');
      const off = ((yy - y) / 4) % 2 ? 8 : 0;
      for (let xx = x + off; xx < x + w; xx += 16) R(g, xx, yy, 1, 4, '#ad733f');
    }
  }
  function floorChecker(g, x, y, w, h, a, b, size, grout) {
    for (let yy = 0; yy < h; yy += size) {
      for (let xx = 0; xx < w; xx += size) {
        R(g, x + xx, y + yy, Math.min(size, w - xx), Math.min(size, h - yy), ((xx + yy) / size) % 2 ? a : b);
      }
    }
    if (grout) {
      for (let yy = 0; yy < h; yy += size) R(g, x, y + yy, w, 1, grout);
      for (let xx = 0; xx < w; xx += size) R(g, x + xx, y, 1, h, grout);
    }
  }
  function floorPlanks(g, x, y, w, h, base, line, step) {
    R(g, x, y, w, h, base);
    for (let yy = y; yy < y + h; yy += step) {
      R(g, x, yy, w, 1, line);
      const off = ((yy - y) / step) % 3 * 11;
      for (let xx = x + off; xx < x + w; xx += 33) R(g, xx, yy, 1, step, line);
    }
  }
  function lowWall(g, x, y, w, gaps) {
    // horizontal half-height partition seen in 3/4 view (top 2px, face 4px)
    let cx = x;
    const segs = [];
    for (const [a, b] of gaps) {
      segs.push([cx, a]);
      cx = b;
    }
    segs.push([cx, x + w]);
    for (const [a, b] of segs) {
      if (b <= a) continue;
      R(g, a, y, b - a, 2, '#f3ead8');
      R(g, a, y + 2, b - a, 4, '#c9b597');
      R(g, a, y + 5, b - a, 1, '#8e7c62');
      R(g, a, y, 1, 6, '#8e7c62');
      R(g, b - 1, y, 1, 6, '#8e7c62');
    }
  }
  function vWall(g, x, y0, y1) {
    R(g, x, y0, 4, y1 - y0, '#f3ead8');
    R(g, x, y0, 1, y1 - y0, '#8e7c62');
    R(g, x + 3, y0, 1, y1 - y0, '#8e7c62');
  }

  function paintBackground(g) {
    paintAnnex(g);
    // corridor first (full width)
    floorChecker(g, 0, 96, 324, 30, '#bdb5a7', '#b5ad9f', 12, '#a8a092');
    // library: warm herringbone-ish planks + big rug
    floorPlanks(g, 324, 22, 60, 176, '#8a5a3a', '#74482c', 6);
    R(g, 330, 104, 48, 22, '#5a2f3a');
    R(g, 332, 106, 44, 18, '#7a3a48');
    for (let x = 336; x < 374; x += 7) R(g, x, 114, 3, 2, '#e8b84a');
    R(g, 332, 106, 44, 1, '#9a5a64');
    // top rooms
    floorParquet(g, 0, 22, 102, 74);
    floorChecker(g, 106, 22, 108, 74, '#46557a', '#4c5c83', 8);
    floorChecker(g, 218, 22, 102, 74, '#d5ebe6', '#cfe6e1', 8, '#bcd8d2');
    // bottom rooms
    floorPlanks(g, 0, 126, 118, 72, '#e8cba0', '#d6b688', 5);
    floorPlanks(g, 122, 126, 116, 72, '#b98152', '#9e6a40', 6);
    floorChecker(g, 242, 126, 78, 72, '#a7a194', '#9a9487', 8);

    // rugs & floor decals
    R(g, 20, 66, 64, 22, '#e8b84a');
    R(g, 22, 68, 60, 18, '#b8323a');
    for (let x = 26; x < 80; x += 8) R(g, x, 76, 4, 2, '#e8b84a');
    R(g, 134, 178, 76, 18, '#2f6f6a');
    R(g, 136, 180, 72, 14, '#3f8f88');
    for (let x = 140; x < 206; x += 10) R(g, x, 186, 5, 2, '#9fd8cf');
    R(g, 266, 186, 28, 10, '#7a4b2a');
    R(g, 268, 188, 24, 6, '#93603a');
    // paint splats in the studio
    [[8, 140, '#3bb3a5'], [100, 180, '#c8406d'], [52, 190, '#ffd166'], [64, 172, '#6c8cff']].forEach(([x, y, c]) => {
      R(g, x, y, 3, 2, c);
      R(g, x + 1, y - 1, 1, 1, c);
      R(g, x + 3, y + 1, 1, 1, c);
    });

    // back wall
    R(g, 0, 0, W, 22, '#e9dcc5');
    R(g, 0, 0, 102, 16, '#efd9b4');
    for (let x = 3; x < 102; x += 6) R(g, x, 2, 1, 14, '#e3c99d');
    R(g, 106, 0, 108, 16, '#d8deec');
    for (let x = 108; x < 214; x += 8) R(g, x, 2, 1, 14, '#ccd3e4');
    R(g, 218, 0, 102, 16, '#dceeea');
    R(g, 324, 0, 60, 16, '#e3d3bb');
    for (let x = 326; x < 384; x += 5) R(g, x, 2, 1, 14, '#d6c3a5');
    R(g, 0, 16, W, 6, '#b98d5f');
    R(g, 0, 16, W, 1, '#8d6440');
    R(g, 0, 21, W, 1, '#6b4b33');
    R(g, 0, 0, W, 2, '#6b4b33');

    // partitions
    vWall(g, 102, 0, 96);
    vWall(g, 214, 0, 96);
    lowWall(g, 0, 92, 324, [[40, 60], [150, 170], [258, 278]]);
    vWall(g, 118, 122, 198);
    vWall(g, 238, 122, 198);
    lowWall(g, 0, 122, 324, [[50, 70], [170, 190], [270, 290]]);
    vWall(g, 320, 0, 96);
    vWall(g, 320, 122, 198);
    for (const x of SCONCES) sconce(g, x);

    // whiteboard (dev)
    R(g, 112, 3, 40, 15, '#8e96a8');
    R(g, 113, 4, 38, 13, '#fbfcff');
    R(g, 116, 6, 14, 1, '#3d6bd6');
    R(g, 116, 9, 20, 1, '#3d6bd6');
    R(g, 120, 12, 9, 1, '#d6453d');
    R(g, 138, 6, 9, 6, '#ffe58a');
    R(g, 140, 8, 5, 1, '#c79a2a');
    R(g, 132, 13, 14, 1, '#2f9e6a');
    R(g, 112, 18, 40, 1, '#5d6478');
    // ang pao frame (head)
    R(g, 82, 4, 13, 13, '#7a5233');
    R(g, 83, 5, 11, 11, '#d62a35');
    R(g, 85, 7, 7, 1, '#f6c945');
    R(g, 87, 9, 3, 3, '#f6c945');
    R(g, 88, 10, 1, 1, '#d62a35');
    R(g, 85, 13, 7, 1, '#f6c945');
  }

  /* ---------- per-frame furniture (z-sorted with cats) ---------- */
  function plant(g, x, y) {
    R(g, x + 1, y - 6, 8, 6, '#b4643c');
    R(g, x + 1, y - 6, 8, 1, '#d0804f');
    R(g, x, y - 14, 10, 8, '#3f9b4f');
    R(g, x + 2, y - 17, 6, 4, '#2e7d3d');
    R(g, x + 1, y - 12, 2, 2, '#5cc06c');
    R(g, x + 6, y - 15, 2, 2, '#5cc06c');
  }
  function bookshelf(g, x, y, w, h) {
    R(g, x, y - h, w, h, '#7a5233');
    R(g, x + 1, y - h + 1, w - 2, h - 2, '#5a3a22');
    const colors = ['#d62a35', '#3d6bd6', '#f6c945', '#2f9e6a', '#c8406d', '#e8e2d6'];
    for (let sy = y - h + 2, row = 0; sy < y - 4; sy += 8, row++) {
      R(g, x + 1, sy + 6, w - 2, 1, '#a8784c');
      let bx = x + 2;
      let i = row;
      while (bx < x + w - 3) {
        const bw = 2 + (i % 2);
        R(g, bx, sy + 1 + (i % 3 === 0 ? 1 : 0), bw, 5 - (i % 3 === 0 ? 1 : 0), colors[i % colors.length]);
        bx += bw + 1;
        i++;
      }
    }
  }
  function monitorFrame(g, x, y) {
    R(g, x, y, 11, 9, '#2a2e3a');
    R(g, x + 4, y + 9, 3, 2, '#2a2e3a');
    R(g, x + 2, y + 10, 7, 1, '#3a3f4f');
  }
  function paws(g, d, env, sx, y) {
    const s = env.seats.get(d.seat);
    if (!s) return;
    const l = s.cat.sprite.pal.l;
    const o = s.cat.sprite.pal.o;
    let a = 0;
    let b = 0;
    if (s.status === 'working' && !env.reduced) {
      a = env.tick % 2 ? -1 : 0;
      b = env.tick % 2 ? 0 : -1;
    }
    R(g, sx - 5, y + 2 + a, 3, 2, o);
    R(g, sx - 5, y + 2 + a, 3, 1, l);
    R(g, sx + 2, y + 2 + b, 3, 2, o);
    R(g, sx + 2, y + 2 + b, 3, 1, l);
  }
  function deskBase(g, x, y, w, top, topHi, front) {
    R(g, x + 1, y + 12, 2, 4, '#4a3222');
    R(g, x + w - 3, y + 12, 2, 4, '#4a3222');
    R(g, x, y, w, 8, top);
    R(g, x, y, w, 1, topHi);
    R(g, x, y + 8, w, 5, front);
    R(g, x, y + 12, w, 1, 'rgba(0,0,0,0.35)');
  }

  function devDesk(x, seat, sx, yy) {
    const y = yy || 50;
    return {
      y: y + 13,
      seat,
      screen: { x: x + 2, y: y - 8, w: 9, h: 7, style: 'code', seat },
      draw(g, env) {
        deskBase(g, x, y, 30, '#d9a46a', '#ecc08b', '#a8713f');
        R(g, x + 22, y + 10, 4, 1, '#e8c58f');
        monitorFrame(g, x + 1, y - 9);
        R(g, sx - 5, y + 3, 11, 3, '#3a3f4f');
        R(g, sx - 4, y + 4, 9, 1, '#5d6478');
        R(g, x + 26, y + 1, 3, 3, '#e8e2d6');
        R(g, x + 27, y + 2, 1, 1, '#6b4b33');
        paws(g, this, env, sx, y);
      },
    };
  }
  function qaBench(x, seat, sx, extra) {
    const y = 50;
    return {
      y: y + 13,
      seat,
      screen: { x: x + 2, y: y - 8, w: 9, h: 7, style: 'qa', seat },
      draw(g, env) {
        deskBase(g, x, y, 36, '#eef3f4', '#ffffff', '#9fb3b8');
        monitorFrame(g, x + 1, y - 9);
        R(g, sx - 5, y + 3, 11, 3, '#3a3f4f');
        R(g, sx - 4, y + 4, 9, 1, '#5d6478');
        // test tube rack
        R(g, x + 27, y - 1, 8, 3, '#8b5a2b');
        [['#3ddc84', 0], ['#ff7aa8', 2], ['#6cb8ff', 4], ['#ffd84a', 6]].forEach(([c, o]) => {
          R(g, x + 28 + o, y - 6, 1, 5, '#e6f4f6');
          R(g, x + 28 + o, y - 3, 1, 2, c);
        });
        if (extra === 'magnifier') {
          R(g, x + 12 + 13, y + 3, 4, 1, '#7a5233');
          R(g, x + 21, y + 1, 4, 4, '#9aa6a8');
          R(g, x + 22, y + 2, 2, 2, '#cfeff5');
        } else {
          R(g, x + 22, y - 2, 5, 6, '#bfe3e8');
          R(g, x + 22, y - 3, 5, 1, '#7a8a8e');
          R(g, x + 24, y + 1, 1, 1, '#2a2e3a');
          R(g, x + 23, y, 3, 1, '#3ddc84');
        }
        paws(g, this, env, sx, y);
      },
    };
  }
  function designDesk(x, seat, sx) {
    const y = 158;
    return {
      y: y + 13,
      seat,
      screen: { x: x + 2, y: y - 8, w: 9, h: 7, style: 'art', seat },
      draw(g, env) {
        deskBase(g, x, y, 30, '#f0d9b5', '#fbe9cc', '#c79a68');
        monitorFrame(g, x + 1, y - 9);
        // drawing tablet + pen
        R(g, sx - 6, y + 2, 12, 5, '#4a4f5e');
        R(g, sx - 5, y + 3, 10, 3, '#6b7184');
        R(g, sx + 4, y + 1, 1, 4, '#c8406d');
        // brush cup
        R(g, x + 25, y - 1, 4, 4, '#3bb3a5');
        R(g, x + 25, y - 4, 1, 3, '#a8743e');
        R(g, x + 27, y - 5, 1, 4, '#a8743e');
        R(g, x + 27, y - 6, 1, 1, '#c8406d');
        R(g, x + 25, y - 5, 1, 1, '#ffd166');
        paws(g, this, env, sx, y);
      },
    };
  }
  const headDesk = {
    y: 63,
    seat: 'head0',
    screen: { x: 67, y: 42, w: 9, h: 7, style: 'code', seat: 'head0' },
    lamp: { x: 30, y: 44 },
    draw(g, env) {
      const { x, y, w } = BOSS_DESKS[0].desk;
      deskBase(g, x, y, w, '#8a4a2a', '#a8603a', '#6a351c');
      R(g, x + 2, y + 9, w - 4, 1, '#f6c945');
      // gold name plate
      R(g, 44, y + 9, 16, 3, '#f6c945');
      R(g, 45, y + 10, 14, 1, '#b0801c');
      monitorFrame(g, 66, 41);
      // lamp
      R(g, 30, y - 2, 4, 2, '#3a2a1a');
      R(g, 31, y - 8, 2, 6, '#3a2a1a');
      R(g, 27, y - 11, 9, 4, '#d62a35');
      R(g, 28, y - 12, 7, 1, '#f6c945');
      // ang pao envelopes stack
      R(g, 36, y + 1, 6, 4, '#d62a35');
      R(g, 37, y, 6, 4, '#e8434d');
      R(g, 39, y + 1, 2, 2, '#f6c945');
      R(g, 41, y + 3, 11, 3, '#3a3f4f');
      paws(g, this, env, 52, y);
    },
  };
  /** r19: a secondary boss desk (BOSS_DESKS[i], drawn while i < bossSeats) — same dark wood + gold trim as the main
   *  desk, a little red lamp, a closed laptop (its lid faces us) and the paws on it; the doze animation works at any seat */
  function bossDesk(i) {
    const d = BOSS_DESKS[i];
    const { x, y, w } = d.desk;
    const sx = d.seat.x;
    const lampX = sx < 50 ? x + 1 : x + w - 5; // the lamp on the wall side, clear of the aisle
    return {
      y: y + 13,
      seat: 'head' + i,
      boss: i,
      draw(g, env) {
        if (i >= bossCap) return;
        deskBase(g, x, y, w, '#8a4a2a', '#a8603a', '#6a351c');
        R(g, x + 2, y + 9, w - 4, 1, '#f6c945');
        R(g, sx - 3, y + 9, 6, 3, '#f6c945'); // name plate
        R(g, sx - 2, y + 10, 4, 1, '#b0801c');
        // red desk lamp
        R(g, lampX, y - 1, 4, 2, '#3a2a1a');
        R(g, lampX + 1, y - 5, 1, 4, '#3a2a1a');
        R(g, lampX - 1, y - 8, 6, 3, '#d62a35');
        R(g, lampX, y - 9, 4, 1, '#f6c945');
        // laptop lid (back side) with a gold dot
        R(g, sx - 5, y - 3, 11, 5, '#2a2e3a');
        R(g, sx - 5, y - 3, 11, 1, '#3a3f4f');
        R(g, sx, y - 1, 1, 1, '#f6c945');
        R(g, sx - 6, y + 2, 13, 1, '#5d6478');
        paws(g, this, env, sx, y);
      },
    };
  }
  const meetingTable = {
    y: 80,
    draw(g) {
      if (bossCap >= 5) return; // the 5th desk takes its corner
      R(g, 82, 70, 18, 6, '#a8713f');
      R(g, 83, 69, 16, 1, '#c78b55');
      R(g, 82, 76, 18, 2, '#6e4628');
      R(g, 90, 78, 2, 3, '#4a3222');
      R(g, 86, 71, 4, 3, '#fffaf0');
      R(g, 93, 72, 3, 2, '#e8e2d6');
    },
  };
  const sofaBack = {
    y: 160,
    draw(g) {
      R(g, 140, 148, 60, 14, '#2a4d80');
      R(g, 141, 149, 58, 11, '#3f6fb0');
      R(g, 141, 149, 58, 2, '#5b8bd0');
      R(g, 160, 151, 1, 9, '#2f5a94');
      R(g, 179, 151, 1, 9, '#2f5a94');
    },
  };
  const sofaFront = {
    y: 178,
    draw(g) {
      R(g, 140, 166, 60, 12, '#2a4d80');
      R(g, 141, 166, 58, 6, '#4a7cc0');
      R(g, 141, 166, 58, 1, '#6a9ae0');
      R(g, 161, 166, 1, 6, '#2f5a94');
      R(g, 179, 166, 1, 6, '#2f5a94');
      R(g, 141, 172, 58, 5, '#335f9c');
      // arms
      R(g, 136, 152, 6, 26, '#2a4d80');
      R(g, 137, 153, 4, 22, '#3f6fb0');
      R(g, 137, 153, 4, 1, '#6a9ae0');
      R(g, 198, 152, 6, 26, '#2a4d80');
      R(g, 199, 153, 4, 22, '#3f6fb0');
      R(g, 199, 153, 4, 1, '#6a9ae0');
      R(g, 140, 177, 2, 2, '#1c2f50');
      R(g, 198, 177, 2, 2, '#1c2f50');
    },
  };
  const beanbag = (x, y, c, hi) => ({
    y: y - 1,
    draw(g) {
      R(g, x - 9, y - 6, 18, 8, c);
      R(g, x - 8, y - 8, 16, 2, c);
      R(g, x - 7, y - 7, 6, 1, hi);
      R(g, x - 9, y + 1, 18, 1, 'rgba(0,0,0,0.3)');
    },
  });
  const floorLamp = {
    y: 160,
    light: { x: 131, y: 140 },
    draw(g) {
      R(g, 127, 158, 8, 2, '#3a3a44');
      R(g, 130, 138, 2, 20, '#4a4a55');
      R(g, 126, 132, 10, 6, '#f2e3b3');
      R(g, 127, 131, 8, 1, '#fff4d0');
      R(g, 126, 137, 10, 1, '#c9b37a');
    },
  };
  const coffee = {
    y: 150,
    draw(g, env) {
      R(g, 214, 138, 22, 12, '#8a6a4a');
      R(g, 214, 137, 22, 2, '#a8845e');
      R(g, 218, 126, 10, 11, '#2b2b33');
      R(g, 219, 127, 8, 3, '#45454f');
      R(g, 221, 132, 4, 3, '#1a1a20');
      R(g, 222, 134, 2, 2, '#f2efe8');
      R(g, 230, 134, 3, 3, '#e8e2d6');
      R(g, 231, 135, 1, 1, '#6b4b33');
      R(g, 225, 128, 1, 1, env.tick % 10 < 5 || env.reduced ? '#ff5050' : '#7a2020');
    },
  };
  const easel = {
    y: 196,
    draw(g, env) {
      R(g, 12, 178, 2, 18, '#8a5a2b');
      R(g, 26, 178, 2, 18, '#8a5a2b');
      R(g, 19, 176, 2, 20, '#6e4628');
      R(g, 10, 172, 20, 14, '#fffaf0');
      R(g, 10, 172, 20, 1, '#d7c7ae');
      const prog = env.artProgress || 0;
      const blocks = [['#3bb3a5', 12, 174, 6, 4], ['#c8406d', 18, 176, 5, 5], ['#ffd166', 23, 174, 4, 3], ['#6c8cff', 13, 179, 7, 4], ['#ff9f6e', 21, 181, 6, 3]];
      blocks.slice(0, 1 + Math.floor(prog * blocks.length)).forEach(([c, x, y, w, h]) => R(g, x, y, w, h, c));
      R(g, 9, 186, 22, 2, '#8a5a2b');
    },
  };
  const swatchBoard = {
    y: 150,
    draw(g) {
      R(g, 100, 132, 14, 16, '#7a5233');
      R(g, 101, 133, 12, 14, '#fffaf0');
      ['#c8406d', '#3bb3a5', '#ffd166', '#6c8cff', '#ff9f6e', '#2a2433'].forEach((c, i) => R(g, 102 + (i % 3) * 4, 134 + Math.floor(i / 3) * 4, 3, 3, c));
      R(g, 102, 143, 10, 1, '#d7c7ae');
      R(g, 102, 145, 7, 1, '#d7c7ae');
      R(g, 103, 148, 2, 2, '#4a3222');
      R(g, 109, 148, 2, 2, '#4a3222');
    },
  };
  const coatRack = {
    y: 170,
    draw(g) {
      R(g, 251, 168, 8, 2, '#4a3222');
      R(g, 254, 140, 2, 28, '#6e4628');
      R(g, 251, 142, 8, 1, '#6e4628');
      R(g, 250, 143, 3, 9, '#d62a35');
      R(g, 251, 151, 1, 3, '#f6c945');
      R(g, 257, 143, 3, 7, '#3f6fb0');
    },
  };
  const mailbox = {
    y: 158,
    draw(g, env) {
      R(g, 305, 150, 2, 8, '#4a3222');
      R(g, 300, 140, 12, 10, '#b51f2a');
      R(g, 300, 140, 12, 2, '#d62a35');
      R(g, 302, 144, 8, 1, '#2a0e10');
      R(g, 311, 141, 1, 5, '#f6c945');
      if (env.mailFlag) {
        R(g, 312, 136, 1, 6, '#3a3a44');
        R(g, 313, 136, 3, 2, '#f6c945');
        R(g, 302, 143, 6, 2, '#fffaf0');
      }
    },
  };
  const frontDoor = {
    y: 206,
    light: { x: 280, y: 190 },
    draw(g, env) {
      // door gap in the bottom wall x 268..292
      R(g, 266, 196, 2, 12, '#5a3d26');
      R(g, 292, 196, 2, 12, '#5a3d26');
      R(g, 266, 195, 28, 2, '#5a3d26');
      if (env.doorOpen) {
        R(g, 268, 197, 24, 11, '#1a1410');
        R(g, 268, 197, 4, 11, '#8a5a34');
        R(g, 269, 198, 2, 9, '#a8703f');
      } else {
        R(g, 268, 197, 24, 11, '#8a5a34');
        R(g, 270, 199, 9, 8, '#a8703f');
        R(g, 281, 199, 9, 8, '#a8703f');
        R(g, 287, 202, 2, 2, '#f6c945');
      }
    },
  };
  const frontWall = {
    y: 205,
    draw(g) {
      const segs = extraRows ? [[0, 118], [122, 214], [234, 238], [242, 266], [294, 320], [324, 384]] : [[0, 118], [122, 238], [242, 266], [294, 320], [324, 384]];
      if (extraRows) {
        // steps down to the hot-desk annex
        for (let i = 0; i < 4; i++) R(g, 214, 197 + i * 3, 20, 2, i % 2 ? '#a8784e' : '#c79a68');
      }
      segs.forEach(([a, b]) => {
        R(g, a, 197, b - a, 2, '#f3ead8');
        R(g, a, 199, b - a, 9, '#7d6650');
        R(g, a, 199, b - a, 1, '#5a4636');
      });
      R(g, 118, 197, 4, 11, '#7d6650');
      R(g, 238, 197, 4, 11, '#7d6650');
      R(g, 320, 197, 4, 11, '#7d6650');
    },
  };

  /* ---------- library (โบนัส) ---------- */
  const globe = {
    y: 140,
    draw(g, env) {
      R(g, 372, 138, 10, 2, '#4a3222');
      R(g, 376, 128, 2, 10, '#8a6a3a');
      R(g, 371, 116, 12, 12, '#c9a24a');
      R(g, 372, 117, 10, 10, '#2f6fb0');
      const k = env.reduced ? 0 : Math.floor(env.tick / 6) % 10;
      // drifting continents
      [[1, 2, 3, 2], [5, 5, 3, 3], [2, 7, 2, 1], [7, 1, 2, 2]].forEach(([dx, dy, w, h]) => {
        const xx = 372 + ((dx + k) % 10);
        R(g, xx, 117 + dy, Math.min(w, 382 - xx), h, '#4caf6a');
      });
      R(g, 373, 118, 2, 1, 'rgba(255,255,255,0.5)');
    },
  };
  const researchDesk = {
    y: 72 + 13,
    seat: 'lib0',
    screen: { x: 365, y: 66, w: 9, h: 6, style: 'research', seat: 'lib0' },
    lamp: { x: 340, y: 66 },
    draw(g, env) {
      const x = 334;
      const y = 72;
      deskBase(g, x, y, 42, '#6e3e22', '#8a5230', '#4e2a16');
      R(g, x + 2, y + 9, 38, 1, '#c9a24a');
      // green banker's lamp
      R(g, 337, y - 1, 6, 2, '#3a2a1a');
      R(g, 339, y - 6, 1, 5, '#c9a24a');
      R(g, 335, y - 9, 10, 4, '#1f7a4a');
      R(g, 336, y - 10, 8, 1, '#3aa86a');
      // open book
      R(g, 343, y + 1, 7, 4, '#fffaf0');
      R(g, 346, y + 1, 1, 4, '#c9b597');
      R(g, 344, y + 2, 2, 1, '#9a8a70');
      R(g, 348, y + 3, 1, 1, '#9a8a70');
      // laptop
      R(g, 364, y - 7, 11, 8, '#2a2e3a');
      R(g, 362, y + 1, 14, 2, '#5d6478');
      paws(g, this, env, 355, y);
    },
  };
  const readingTable = {
    y: 148 + 13,
    seat: 'lib1',
    screen: { x: 330, y: 141, w: 8, h: 6, style: 'research', seat: 'lib1' },
    draw(g, env) {
      const x = 330;
      const y = 148;
      deskBase(g, x, y, 40, '#7a4a2a', '#94603a', '#5a321a');
      R(g, 329, y - 7, 10, 8, '#2a2e3a');
      // book pile
      R(g, 356, y - 2, 9, 2, '#d62a35');
      R(g, 357, y - 4, 8, 2, '#3d6bd6');
      R(g, 356, y - 6, 9, 2, '#2f9e6a');
      R(g, 360, y + 2, 6, 3, '#fffaf0');
      // brass desk lamp (r16: the reading table gets its own light)
      R(g, 366, y - 1, 5, 2, '#3a2a1a');
      R(g, 368, y - 6, 1, 5, '#c9a24a');
      R(g, 365, y - 9, 7, 3, '#d9a46a');
      R(g, 366, y - 10, 5, 1, '#f2c98a');
      paws(g, this, env, 350, y);
    },
  };
  const armchair = {
    y: 190,
    draw(g) {
      R(g, 361, 174, 18, 10, '#6a2f3a');
      R(g, 362, 175, 16, 6, '#8a3f4c');
      R(g, 359, 180, 4, 12, '#6a2f3a');
      R(g, 377, 180, 4, 12, '#6a2f3a');
      R(g, 362, 186, 16, 5, '#7a3744');
      R(g, 361, 191, 2, 2, '#3a1a20');
      R(g, 377, 191, 2, 2, '#3a1a20');
    },
  };
  /* ---------- light fixtures (r16 "lights in every room") ----------
   * Drawn with y: -1 so they paint under every cat and desk (a lamp never hides a cat or a seat); each one has a
   * matching pool in buildLights(). Placed in aisles / corners clear of seats, monitors and walking lanes. */
  const LAMP = { cord: '#3a3a44', shade: '#f2e3b3', shadeHi: '#fff4d0', rim: '#c9b37a', bulb: '#fff6d0', metal: '#4a4a55', base: '#3a3a44' };
  /** ceiling pendant: a cord dropping from above, a 7×3 shade, a 3px bulb below (x = centre) */
  function pendant(x, y0, len, shade) {
    const sh = shade || LAMP;
    return {
      y: -1,
      fixture: { kind: 'pendant', box: [x - 3, y0, x + 3, y0 + len + 3] },
      draw(g) {
        R(g, x, y0, 1, len, LAMP.cord);
        R(g, x - 3, y0 + len, 7, 3, sh.shade);
        R(g, x - 2, y0 + len, 5, 1, sh.shadeHi);
        R(g, x - 3, y0 + len + 2, 7, 1, sh.rim);
        R(g, x - 1, y0 + len + 3, 3, 1, LAMP.bulb);
      },
    };
  }
  /** small standing lamp: base on the floor at yBase, shade 6 above a pole (x = centre) */
  function standLamp(x, yBase, h) {
    return {
      y: -1,
      fixture: { kind: 'floor', box: [x - 4, yBase - h - 6, x + 3, yBase - 1] },
      draw(g) {
        R(g, x - 3, yBase - 2, 6, 2, LAMP.base);
        R(g, x - 1, yBase - h, 2, h - 2, LAMP.metal);
        R(g, x - 4, yBase - h - 5, 8, 5, LAMP.shade);
        R(g, x - 3, yBase - h - 6, 6, 1, LAMP.shadeHi);
        R(g, x - 4, yBase - h - 1, 8, 1, LAMP.rim);
      },
    };
  }
  /** library side table with a reading lamp (next to the armchair) */
  const sideTable = {
    y: -1,
    fixture: { kind: 'desk', box: [339, 177, 349, 194] },
    draw(g) {
      R(g, 339, 186, 11, 3, '#6e3e22');
      R(g, 339, 186, 11, 1, '#8a5230');
      R(g, 340, 189, 2, 6, '#4e2a16');
      R(g, 347, 189, 2, 6, '#4e2a16');
      R(g, 343, 182, 2, 4, '#c9a24a');
      R(g, 340, 178, 8, 4, '#d9a46a');
      R(g, 341, 177, 6, 1, '#f2c98a');
    },
  };
  const FIXTURES = [
    pendant(40, 24, 6), // head: by the bookshelf (r19: the front row of boss desks took the corner lamp's place)
    pendant(141, 22, 9), // dev: over the left aisle
    pendant(177, 22, 9), // dev: over the right aisle
    pendant(268, 22, 9), // qa lab: over the centre aisle
    pendant(60, 128, 9), // design studio: over the aisle
    standLamp(111, 196, 20), // design studio: corner floor lamp
    pendant(172, 128, 9), // lounge: over the rug
    pendant(296, 126, 7), // entrance: beside the mailbox
    sideTable, // library: reading lamp by the armchair
  ];
  // corridor wall sconces on the low partition's face (static → painted into the background)
  const SCONCES = [20, 128, 188, 246, 300];
  function sconce(g, x) {
    R(g, x, 93, 3, 1, '#5a3d26');
    R(g, x, 94, 3, 3, '#fff1c0');
    R(g, x + 1, 94, 1, 1, '#ffffff');
    R(g, x, 97, 3, 1, '#5a3d26');
  }

  const ladder = {
    y: 41,
    draw(g) {
      R(g, 352, 8, 1, 33, '#a8743e');
      R(g, 357, 8, 1, 33, '#a8743e');
      for (let yy = 12; yy < 40; yy += 6) R(g, 352, yy, 6, 1, '#c78b55');
    },
  };

  const FURNITURE = [
    { y: 40, draw: (g) => bookshelf(g, 325, 40, 26, 32) },
    { y: 40, draw: (g) => bookshelf(g, 358, 40, 25, 32) },
    ladder,
    researchDesk,
    globe,
    readingTable,
    armchair,
    { y: 196, draw: (g) => plant(g, 326, 196) },
    { y: 132, draw: (g) => bookshelf(g, 324, 132, 8, 22) },
    { y: 40, draw: (g) => bookshelf(g, 3, 40, 18, 28) },
    { y: 44, draw: (g) => plant(g, 88, 44) },
    headDesk,
    ...BOSS_DESKS.slice(1).map((d, i) => bossDesk(i + 1)),
    meetingTable,
    devDesk(108, 'dev0', 126),
    devDesk(144, 'dev1', 162),
    devDesk(180, 'dev2', 198),
    devDesk(144, 'dev3', 162, 72),
    { y: 88, draw: (g) => plant(g, 203, 88) },
    qaBench(222, 'qa0', 240, 'magnifier'),
    qaBench(280, 'qa1', 298, 'jar'),
    designDesk(12, 'des0', 30),
    designDesk(72, 'des1', 90),
    easel,
    swatchBoard,
    sofaBack,
    sofaFront,
    beanbag(222, 190, '#e0567a', '#f58aa6'),
    beanbag(132, 190, '#4aa3d8', '#8fd0f5'),
    ...[[150, 194], [172, 196], [194, 196]].map(([x, y]) => ({
      y: y - 2,
      draw(g) {
        R(g, x - 7, y - 3, 14, 5, '#c58b3a');
        R(g, x - 6, y - 3, 12, 1, '#e8b45a');
        R(g, x - 7, y + 2, 14, 1, 'rgba(0,0,0,0.3)');
      },
    })),
    floorLamp,
    coffee,
    { y: 196, draw: (g) => plant(g, 226, 196) },
    { y: 160, draw: (g) => bookshelf(g, 124, 160, 10, 26) },
    coatRack,
    mailbox,
    { y: 196, draw: (g) => plant(g, 306, 196) },
    frontWall,
    frontDoor,
    ...FIXTURES,
  ];
  const SCREENS = FURNITURE.filter((f) => f.screen).map((f) => f.screen);

  /* ---------- emissive things: windows, screens, dashboard ---------- */
  const WINDOWS = [{ x: 30, y: 3, w: 26, moon: true }, { x: 160, y: 3, w: 40 }, { x: 288, y: 3, w: 26 }];
  const STARS = [[3, 2], [9, 7], [15, 3], [21, 9], [6, 11], [27, 5], [33, 2], [36, 10], [18, 12], [12, 4]];

  function drawWindows(g, night, tick, reduced) {
    for (const w of WINDOWS) {
      R(g, w.x - 1, w.y - 1, w.w + 2, 16, '#7a5a3c');
      if (night) {
        R(g, w.x, w.y, w.w, 14, '#18204a');
        R(g, w.x, w.y + 9, w.w, 5, '#212c5e');
        STARS.forEach(([sx, sy], i) => {
          if (sx >= w.w - 1 || sy >= 13) return;
          const on = reduced || (tick + i * 3) % 23 > 2;
          if (on) R(g, w.x + sx, w.y + sy, 1, 1, '#fff6c8');
        });
        if (w.moon) {
          R(g, w.x + 17, w.y + 2, 5, 5, '#fff1b8');
          R(g, w.x + 19, w.y + 2, 3, 3, '#18204a');
        }
      } else {
        R(g, w.x, w.y, w.w, 14, '#9fd8f7');
        R(g, w.x, w.y + 9, w.w, 5, '#bfe6fb');
        const cx = w.x + ((reduced ? 12 : Math.floor(tick / 6)) + w.x) % (w.w + 10) - 8;
        g.save();
        g.beginPath();
        g.rect(w.x, w.y, w.w, 14);
        g.clip();
        R(g, cx, w.y + 4, 9, 3, '#ffffff');
        R(g, cx + 2, w.y + 3, 5, 1, '#ffffff');
        g.restore();
      }
      R(g, w.x + Math.floor(w.w / 2), w.y, 1, 14, '#7a5a3c');
      R(g, w.x, w.y + 7, w.w, 1, '#7a5a3c');
      R(g, w.x - 2, w.y + 14, w.w + 4, 2, '#a8845e');
    }
  }

  function drawClock(g, now) {
    const cx = 70;
    const cy = 9;
    R(g, cx - 4, cy - 5, 9, 11, '#5a3d26');
    R(g, cx - 3, cy - 4, 7, 9, '#fff8e8');
    const d = new Date(now);
    const hA = ((d.getHours() % 12) / 12) * Math.PI * 2;
    const mA = (d.getMinutes() / 60) * Math.PI * 2;
    g.fillStyle = '#2a1608';
    for (let i = 1; i <= 3; i++) g.fillRect(Math.round(cx + Math.sin(mA) * i), Math.round(cy - Math.cos(mA) * i), 1, 1);
    g.fillStyle = '#d62a35';
    for (let i = 1; i <= 2; i++) g.fillRect(Math.round(cx + Math.sin(hA) * i), Math.round(cy - Math.cos(hA) * i), 1, 1);
    R(g, cx, cy, 1, 1, '#2a1608');
  }

  function drawDashboard(g, env) {
    const x = 226;
    const y = 2;
    R(g, x - 1, y - 1, 56, 17, '#2a2e3a');
    R(g, x, y, 54, 15, '#0b1d1a');
    const qa = env.roleStatus.taifoon;
    const active = qa === 'working' || qa === 'thinking';
    for (let i = 0; i < 8; i++) {
      const base = [6, 9, 5, 11, 8, 10, 7, 12][i];
      const hgt = active && !env.reduced ? Math.max(2, base - ((env.tick + i * 2) % 5)) : base;
      const fail = i === 3 && env.qaFail;
      R(g, x + 3 + i * 4, y + 13 - hgt, 3, hgt, fail ? '#ff5d5d' : '#3ddc84');
    }
    R(g, x + 37, y + 3, 14, 9, '#123a30');
    const ok = !env.qaFail;
    g.fillStyle = ok ? '#3ddc84' : '#ff5d5d';
    if (ok) {
      [[40, 8], [41, 9], [42, 10], [43, 9], [44, 8], [45, 7], [46, 6], [47, 5]].forEach(([px, py]) => g.fillRect(x + px, y + py - 1, 1, 2));
    } else {
      for (let i = 0; i < 5; i++) {
        g.fillRect(x + 41 + i, y + 5 + i, 1, 1);
        g.fillRect(x + 45 - i, y + 5 + i, 1, 1);
      }
    }
  }

  const SCREEN_COLORS = ['#7fd8ff', '#3ddc84', '#ff9fd0', '#ffd84a', '#c9b8ff'];
  function drawScreen(g, s, env) {
    const occ = env.seats.get(s.seat);
    const st = occ ? occ.status : null;
    const { x, y, w, h } = s;
    if (!occ || st === 'idle' || st === 'done') {
      R(g, x, y, w, h, env.night ? '#141a28' : '#28303f');
      const p = env.reduced ? 2 : Math.floor(env.tick / 4) % (w - 1);
      R(g, x + p, y + 3, 1, 1, '#3d4a66');
      return;
    }
    if (st === 'limited') {
      R(g, x, y, w, h, '#06070a');
      if (env.tick % 8 < 4 || env.reduced) R(g, x + w - 2, y + h - 2, 1, 1, '#ff4d4d');
      return;
    }
    const engineCol = occ.engine === 'codex' ? '#3ddc84' : '#e07a4a';
    if (st === 'error') {
      R(g, x, y, w, h, '#4a0e12');
      for (let i = 0; i < 5; i++) {
        R(g, x + 2 + i, y + 1 + i, 1, 1, '#ff6b6b');
        R(g, x + 6 - i, y + 1 + i, 1, 1, '#ff6b6b');
      }
      return;
    }
    if (st === 'waiting') {
      R(g, x, y, w, h, '#2e2600');
      if (env.tick % 6 < 4 || env.reduced) {
        R(g, x + 4, y + 1, 1, 3, '#ffd84a');
        R(g, x + 4, y + 5, 1, 1, '#ffd84a');
      }
      return;
    }
    R(g, x, y, w, h, '#0f1b2e');
    R(g, x, y, w, 1, engineCol);
    if (s.style === 'research' && st === 'working') {
      // scrolling search results: title bar + lines + a highlighted hit
      const k = env.reduced ? 0 : Math.floor(env.tick / 3);
      for (let line = 0; line < 3; line++) R(g, x + 1, y + 1 + line * 2, ((line * 3 + k) % (w - 3)) + 2, 1, line === k % 3 ? '#ffd84a' : '#9fd8ff');
      return;
    }
    if (s.style === 'art' && st === 'working') {
      const k = env.reduced ? 3 : Math.floor(env.tick / 3);
      for (let i = 0; i < 6; i++) R(g, x + 1 + ((i * 3 + k) % (w - 2)), y + 2 + (i % 4), 2, 1, SCREEN_COLORS[(i + k) % 5]);
      return;
    }
    if (st === 'working') {
      const k = env.reduced ? 0 : env.tick + s.x;
      for (let line = 0; line < 4; line++) {
        const len = 2 + ((line * 5 + Math.floor(k / 2)) % (w - 3));
        R(g, x + 1 + (line % 2), y + 2 + line + (line > 1 ? 0 : 0), len, 1, SCREEN_COLORS[(line + Math.floor(k / 6)) % 5]);
      }
      if (env.tick % 4 < 2) R(g, x + w - 2, y + h - 2, 1, 1, '#ffffff');
      return;
    }
    // thinking: blinking cursor + dots
    const dots = env.reduced ? 3 : (Math.floor(env.tick / 3) % 4);
    for (let i = 0; i < dots; i++) R(g, x + 2 + i * 2, y + 4, 1, 1, '#c9b8ff');
  }

  function drawEmissive(g, env) {
    drawWindows(g, env.night, env.tick, env.reduced);
    drawClock(g, env.now);
    drawDashboard(g, env);
    for (const s of SCREENS) drawScreen(g, s, env);
    if (env.night) {
      // bulbs
      R(g, 128, 137, 6, 1, '#fff6d0');
      R(g, 28, 39, 7, 1, '#fff1c0');
      R(g, 336, 63, 8, 1, '#d8ffe0');
    }
  }

  /* ---------- night lightmap ---------- */
  const WARM = 'rgba(255,196,120,';
  const COOL = 'rgba(120,210,255,';
  const WHITE = 'rgba(205,225,255,'; // cool-white ceiling light (dev / QA)
  /** fixed room lights (every room has at least one — see test/r16-lights.test.mjs); each `room` names ROOMS */
  const ROOM_LIGHTS = [
    // head office: the main desk lamp (always on at night), the pendant by the bookshelf, a warm ceiling wash over the
    // front row and the right corner (each occupied boss desk adds its own desk-lamp pool — buildLights)
    { room: 'head', x: 31, y: 44, r: 22, c: WARM, a: 0.5 },
    { room: 'head', x: 40, y: 40, r: 26, c: WARM, a: 0.45 },
    { room: 'head', x: 40, y: 33, r: 5, c: WARM, a: 0.7 },
    { room: 'head', x: 50, y: 80, r: 34, c: WARM, a: 0.38 },
    { room: 'head', x: 90, y: 66, r: 24, c: WARM, a: 0.36 },
    // dev: two aisle pendants
    { room: 'dev', x: 141, y: 50, r: 30, c: WHITE, a: 0.42 },
    { room: 'dev', x: 177, y: 50, r: 30, c: WHITE, a: 0.42 },
    { room: 'dev', x: 141, y: 34, r: 5, c: WHITE, a: 0.7 },
    { room: 'dev', x: 177, y: 34, r: 5, c: WHITE, a: 0.7 },
    // QA lab: dashboard glow + centre pendant
    { room: 'qa', x: 253, y: 14, r: 24, c: 'rgba(90,240,170,', a: 0.35 },
    { room: 'qa', x: 268, y: 58, r: 40, c: WHITE, a: 0.45 },
    { room: 'qa', x: 268, y: 34, r: 5, c: WHITE, a: 0.7 },
    // design studio: aisle pendant + corner floor lamp
    { room: 'design', x: 60, y: 162, r: 40, c: WARM, a: 0.48 },
    { room: 'design', x: 60, y: 140, r: 5, c: WARM, a: 0.7 },
    { room: 'design', x: 111, y: 182, r: 22, c: WARM, a: 0.45 },
    { room: 'design', x: 111, y: 174, r: 5, c: WARM, a: 0.7 },
    // lounge: the floor lamp + a pendant over the rug
    { room: 'lounge', x: 131, y: 146, r: 40, c: WARM, a: 0.6 },
    { room: 'lounge', x: 172, y: 172, r: 32, c: WARM, a: 0.45 },
    { room: 'lounge', x: 172, y: 140, r: 5, c: WARM, a: 0.7 },
    // entrance: door lantern + pendant by the mailbox
    { room: 'entrance', x: 280, y: 188, r: 22, c: WARM, a: 0.4 },
    { room: 'entrance', x: 288, y: 158, r: 30, c: WARM, a: 0.45 },
    { room: 'entrance', x: 296, y: 136, r: 5, c: WARM, a: 0.7 },
    // library: banker's lamp, globe, reading-table lamp, armchair side lamp
    { room: 'library', x: 340, y: 64, r: 26, c: 'rgba(170,255,190,', a: 0.45 },
    { room: 'library', x: 377, y: 122, r: 14, c: COOL, a: 0.3 },
    { room: 'library', x: 366, y: 148, r: 28, c: WARM, a: 0.5 },
    { room: 'library', x: 344, y: 184, r: 28, c: WARM, a: 0.48 },
    // corridor: wall sconces
    ...SCONCES.map((x) => ({ room: 'corridor', x: x + 1, y: 104, r: 22, c: WARM, a: 0.34 })),
  ];
  function buildLights(env) {
    const L = ROOM_LIGHTS.slice();
    for (const [key, occ] of env.seats) {
      const s = SPOT_BY_KEY[key];
      if (!s || s.kind !== 'desk') continue;
      L.push({ x: s.pos.x, y: s.pos.y - 4, r: 26, c: WARM, a: 0.55 });
      if (occ.status === 'working') L.push({ x: s.pos.x - 12, y: s.pos.y - 12, r: 12, c: COOL, a: 0.45 });
    }
    // hot-desk annex rows: a string of fairy lights per row (painted in paintAnnex)
    for (let r = 0; r < extraRows; r++) {
      const y = BASE_H + 18 + r * ANNEX_ROW;
      for (const x of [40, 120, 200]) L.push({ room: 'annex', x, y, r: 30, c: WARM, a: 0.42 });
    }
    return L;
  }
  /** the light pools only change when the map size or the occupied / working desks change → redraw the
   *  lightmap then, not every frame (r16) */
  let lightSig = '';
  function lightSignature(env, lg) {
    let s = lg.canvas.width + 'x' + lg.canvas.height + ':' + extraRows;
    for (const [key, occ] of env.seats) if (SPOT_BY_KEY[key] && SPOT_BY_KEY[key].kind === 'desk') s += '|' + key + (occ.status === 'working' ? '*' : '');
    return s;
  }
  function applyLightmap(g, lg, env) {
    const sig = lightSignature(env, lg);
    if (sig !== lightSig) {
      lightSig = sig;
      lg.globalCompositeOperation = 'source-over';
      lg.fillStyle = '#4b5186';
      lg.fillRect(0, 0, W, H);
      lg.globalCompositeOperation = 'lighter';
      for (const l of buildLights(env)) {
        // stepped discs → pixel-art light pools
        for (let i = 3; i >= 1; i--) {
          lg.fillStyle = l.c + (l.a / 3).toFixed(3) + ')';
          lg.beginPath();
          lg.arc(l.x, l.y, (l.r * i) / 3, 0, Math.PI * 2);
          lg.fill();
        }
      }
      lg.globalCompositeOperation = 'source-over';
    }
    g.globalCompositeOperation = 'multiply';
    g.drawImage(lg.canvas, 0, 0);
    g.globalCompositeOperation = 'source-over';
  }

  function drawSunbeams(g) {
    g.fillStyle = 'rgba(255,240,190,0.18)';
    for (const w of WINDOWS) {
      g.beginPath();
      g.moveTo(w.x, 22);
      g.lineTo(w.x + w.w, 22);
      g.lineTo(w.x + w.w + 18, 60);
      g.lineTo(w.x + 18, 60);
      g.closePath();
      g.fill();
    }
  }

  const SPOT_BY_KEY = {};
  let ANNEX = [];
  function indexSpots() {
    for (const k of Object.keys(SPOT_BY_KEY)) delete SPOT_BY_KEY[k];
    [].concat(...Object.values(SEATS), ...Object.values(OVERFLOW), ...Object.values(VISITOR), LOUNGE, LIVING0, MEETING, ANNEX, [DOOR]).forEach((s) => (SPOT_BY_KEY[s.key] = s));
  }
  indexSpots();
  /** living rows from the server (state.layout.livingRows): row 0 is the lounge, rows 1+ grow the map */
  function setRows(rows) {
    const extra = Math.max(0, Math.min(6, (Number(rows) || 1) - 1));
    if (extra === extraRows) return false;
    extraRows = extra;
    H = BASE_H + extra * ANNEX_ROW;
    api.H = H;
    ROOMS.annex.h = extra * ANNEX_ROW;
    ANNEX = [];
    for (let r = 0; r < extra; r++) {
      const y = BASE_H + 26 + r * ANNEX_ROW;
      for (let i = 0; i < 8; i++) {
        const x = 22 + i * 26;
        ANNEX.push(spot(`annex${r}_${i}`, 'annex', P(x, y), [P(224, 214), P(224, y + 4), P(x, y + 4)], 'cushion'));
      }
    }
    indexSpots();
    return true;
  }
  /** server seat (room, index) → a tile spot. Rooms: head | meeting | dev | qa | design | research | living */
  function spotFor(room, index, kind) {
    const i = Math.max(0, Number(index) || 0);
    if (kind === 'visitor') {
      const v = VISITOR[room === 'research' ? 'library' : room];
      if (v) return v[i % v.length];
    }
    if (room === 'head') return SEATS.head[i] || SEATS.head[0];
    if (room === 'meeting') return MEETING[i % MEETING.length];
    if (room === 'research') return SEATS.library[i] || OVERFLOW.library[(i - SEATS.library.length) % OVERFLOW.library.length];
    if (room === 'living') {
      if (i < LIVING0.length) return LIVING0[i];
      const a = ANNEX[i - LIVING0.length];
      if (a) return a;
      return LOUNGE[7 + (i % 3)]; // beyond the drawn rows (layout not applied yet): corridor spots
    }
    const list = SEATS[room];
    if (list && list[i]) return list[i];
    const over = OVERFLOW[room];
    return (over && over[(i - (list ? list.length : 0)) % over.length]) || LOUNGE[7];
  }
  function paintAnnex(g) {
    if (!extraRows) return;
    const y0 = BASE_H;
    const h = extraRows * ANNEX_ROW;
    R(g, 0, y0, W, h, '#15121f'); // outside (beyond the front wall)
    floorPlanks(g, 0, y0, 240, h, '#a8784e', '#8e6240', 6);
    R(g, 0, y0 + h - 2, 240, 2, '#6b4b33');
    R(g, 238, y0, 2, h, '#7d6650');
    for (const s of ANNEX) {
      // floor cushion + a low laptop table
      R(g, s.pos.x - 8, s.pos.y - 3, 16, 6, '#c8406d');
      R(g, s.pos.x - 7, s.pos.y - 3, 14, 1, '#e86a90');
      R(g, s.pos.x - 6, s.pos.y + 4, 12, 2, '#6e4628');
    }
    // r16: a string of fairy lights across the top of each row (lit by the row's pools at night)
    const bulbs = ['#ffd166', '#ff9fb2', '#9fe8ff', '#b8f5a0'];
    for (let r = 0; r < extraRows; r++) {
      const y = y0 + 4 + r * ANNEX_ROW;
      for (let x = 4; x < 234; x += 2) R(g, x, y + (Math.abs(((x - 4) % 26) - 13) < 6 ? 1 : 0), 2, 1, '#4a3a2e');
      for (let x = 10, i = 0; x < 230; x += 13, i++) R(g, x, y + 2, 2, 2, bulbs[i % bulbs.length]);
    }
  }

  const api = (O.World = {
    W, H, BASE_H, LANE, ROOMS, SEATS, OVERFLOW, VISITOR, LOUNGE, LIVING0, MEETING, DOOR, MAILBOX, SPOT_BY_KEY, FURNITURE,
    pathBetween, paintBackground, drawEmissive, applyLightmap, drawSunbeams, setRows, spotFor,
    extraRows: () => extraRows,
    /** r19: boss desks (BOSS_DESKS — edit seats there) and how many are drawn (state.layout.rooms.head, 1–6) */
    BOSS_DESKS,
    setBossSeats(n) {
      const v = Math.max(1, Math.min(BOSS_DESKS.length, Number(n) || 1));
      if (v === bossCap) return false;
      bossCap = v;
      return true;
    },
    bossSeats: () => bossCap,
    /** r19: which room a world point is in (a cat re-routed mid-walk starts from there) */
    roomAt(x, y) {
      for (const k of ['head', 'dev', 'qa', 'design', 'lounge', 'entrance', 'library', 'corridor', 'annex']) {
        const r = ROOMS[k];
        if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) return k;
      }
      return 'corridor';
    },
    /** r16: the night light pools for an env (tests) and a cache reset for a resized lightmap canvas */
    lights: (env) => buildLights(env),
    FIXTURES,
    invalidateLights: () => {
      lightSig = '';
    },
  });
})();

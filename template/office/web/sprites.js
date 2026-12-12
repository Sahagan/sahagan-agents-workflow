/* Agent Office — original pixel sprites, all drawn from in-code matrices.
 * Legend (base templates): . transparent · o outline · b fur · s fur shade/stripe
 *   l light fur (muzzle/belly) · p pink · e eye · w eye shine. Accessory chars are per-cat.
 * Templates are written as LEFT HALVES and mirrored to guarantee symmetry. */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});

  const mirror = (halves) => halves.map((h) => h + Array.from(h).reverse().join(''));

  const TPL = {
    // อั่งเปา — big, wide-cheeked boss (20×20)
    big: mirror([
      '..o.......',
      '..oo......',
      '..opo.....',
      '..oppo....',
      '..obbbo...',
      '.obbbbbooo',
      '.obbbbbbbb',
      'obbbbbbbbb',
      'obbbwebbbb',
      'obbbeebbbb',
      'obbbbbbllp',
      '.obbbbllol',
      '..oobbllll',
      '..obbbbbbb',
      '.obbbbbbbb',
      'obbbbbblll',
      'obbbbbblll',
      'obbbbbblll',
      'obbbllolll',
      '.ooooooooo',
    ]),
    // พายุ — medium (16×16)
    med: mirror([
      '..o.....',
      '..oo....',
      '..opo...',
      '..obbooo',
      '.obbbbbb',
      '.obbbbbb',
      '.obwebbb',
      '.obeebbb',
      '.obbbllp',
      '..obllol',
      '...oobbb',
      '..obbbll',
      '.obbblll',
      '.obbblll',
      '.obbllol',
      '..oooooo',
    ]),
    // ใต้ฝุ่น — slim & tall, tall pointy ears (14×18)
    slim: mirror([
      '.o.....',
      '.oo....',
      '.opo...',
      '.oppo..',
      '.obbooo',
      'obbbbbb',
      'obbbbbb',
      'obwebbb',
      'obeebbb',
      'obbbllp',
      '.obllol',
      '..oobbb',
      '..obbll',
      '..obbll',
      '.obbbll',
      '.obbbll',
      '.obllol',
      '..ooooo',
    ]),
    // ติ่มซำ — small & round (12×14)
    small: mirror([
      '.o....',
      '.oo...',
      '.opo..',
      '.obboo',
      'obbbbb',
      'obwebb',
      'obeebb',
      'obbllp',
      '.oblol',
      '..oobb',
      '.obbll',
      '.obbll',
      '.oblol',
      '..oooo',
    ]),
  };

  const CATS = {
    angpao: {
      tpl: 'big',
      pal: {
        o: '#2a2a33', b: '#9a9aa6', s: '#76768a', l: '#d6d6de', p: '#f2a0a0', e: '#f6c945', w: '#fffbe8',
        r: '#d62a35', R: '#8f1520', g: '#f6c945', G: '#b0801c',
      },
      overlays: [
        // big fluffy striped tail (behind body)
        { x: 18, y: 8, behind: true, rows: ['...oo', '..obo', '..oso', '..obo', '.oso.', '.obo.', 'osbo.', 'obo..', 'oo...'] },
        // tabby forehead marks + cheek/side stripes
        { x: 7, y: 6, rows: ['s.ss.s', '..ss..'] },
        { x: 1, y: 8, rows: ['s'] }, { x: 18, y: 8, rows: ['s'] },
        { x: 1, y: 10, rows: ['ss'] }, { x: 17, y: 10, rows: ['ss'] },
        { x: 1, y: 15, rows: ['ss', '', 'ss'] }, { x: 17, y: 15, rows: ['ss', '', 'ss'] },
        // red-gold ang pao scarf with a gold coin pendant
        { x: 2, y: 13, rows: ['RgrrgrrgrrgrrgrR', '.RRRRRRggRRRRRR.'] },
        { x: 4, y: 15, rows: ['rr', 'rg', 'RR'] },
        { x: 9, y: 15, rows: ['gg', 'GG'] },
      ],
    },
    phayu: {
      tpl: 'med',
      pal: {
        o: '#5a2a0e', b: '#f0913e', s: '#c46a22', l: '#ffe2c0', p: '#f2a7b6', e: '#2a1608', w: '#ffffff',
        h: '#1c2333', H: '#4fd0f5', y: '#ffd84a',
      },
      overlays: [
        // zig-zag storm tail with a yellow spark
        { x: 14, y: 7, behind: true, rows: ['...o', '..oy', '.oyo', 'obbo', '.obo', 'obo.', 'oo..'] },
        // headphones: band + cups
        { x: 1, y: 3, rows: ['hhhhhhhhhhhhhh'] },
        { x: 7, y: 3, rows: ['HH'] },
        { x: 0, y: 4, rows: ['.h', 'hh', 'Hh', 'Hh', 'hh'] },
        { x: 14, y: 4, rows: ['h.', 'hh', 'hH', 'hH', 'hh'] },
        // lightning bolt on forehead + one on the body
        { x: 7, y: 4, rows: ['.y', 'yy', 'y.'] },
        { x: 3, y: 11, rows: ['.y', 'yy', 'y.'] },
      ],
    },
    taifoon: {
      tpl: 'slim',
      pal: {
        o: '#22222a', b: '#8a8a96', s: '#6a6a7a', l: '#ffffff', p: '#9a6274', e: '#ffc94a', w: '#fff7d1',
        k: '#d8ecef', c: '#8b5a2b', C: '#f6f2e6', n: '#9aa6a8', q: '#c3cdd0', t: '#3fd1c2',
      },
      overlays: [
        // long thin S tail (behind)
        { x: 12, y: 6, behind: true, rows: ['...oo', '..obo', '..obo', '.obo.', '.obo.', 'obo..', 'obo..', 'oo...'] },
        // round glasses
        { x: 1, y: 6, rows: ['kkkk....kkkk', 'k..kkkkkk..k', 'k..k....k..k', 'kkkk....kkkk'] },
        // teal collar + tag
        { x: 4, y: 11, rows: ['tttttt'] },
        { x: 6, y: 12, rows: ['qq'] },
        // clipboard held in front
        { x: 0, y: 12, rows: ['.qq.', 'cCCc', 'cnnc', 'cCCc', 'cnnc', 'cccc'] },
      ],
    },
    timsum: {
      tpl: 'small',
      pal: {
        o: '#3a3a46', b: '#a8a8b4', s: '#8a8a98', l: '#e8e8ee', p: '#f59ab0', e: '#f6c945', w: '#ffffff',
        m: '#f58ab0', M: '#c8507d', n: '#a8743e', t: '#3bb3a5', T: '#ffd166',
      },
      overlays: [
        { x: 10, y: 9, behind: true, rows: ['..oo', '.obo', 'obo.', 'oo..'] },
        // tilted beret with stem
        { x: 0, y: -1, rows: ['.......M....', '...mmmmmm...', '..mmmmmmmmm.', '...MMMMMMMMm'] },
        // blush
        { x: 1, y: 7, rows: ['p'] }, { x: 10, y: 7, rows: ['p'] },
        // paintbrush in paw
        { x: 9, y: 7, rows: ['...T', '..t.', '.n..', 'n...'] },
      ],
    },
    bonus: {
      tpl: 'med',
      pal: {
        o: '#5a2a0e', b: '#f29a4a', s: '#d67a2e', l: '#ffe6c8', p: '#f2a7b6', e: '#2fbf71', w: '#ffffff',
        k: '#1d1a26', K: '#d62a35',
      },
      overlays: [
        { x: 14, y: 8, behind: true, rows: ['..oo', '.obo', '.obo', 'obo.', 'oo..'] },
        // bow tie
        { x: 5, y: 11, rows: ['KK.KK', 'KKkKK', 'KK.KK'] },
      ],
    },
  };

  /* ---------- helpers ---------- */
  function hexToRgb(h) {
    const n = parseInt(h.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgbToHex(r, g, b) {
    return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  }
  function dimColor(h) {
    const [r, g, b] = hexToRgb(h);
    const grey = 0.3 * r + 0.59 * g + 0.11 * b;
    const t = 0.65; // desaturate
    const k = 0.42; // darken
    return rgbToHex((r + (grey - r) * t) * k + 10, (g + (grey - g) * t) * k + 10, (b + (grey - b) * t) * k + 22);
  }
  function dimPalette(p) {
    const o = {};
    for (const k in p) o[k] = dimColor(p[k]);
    return o;
  }

  function closeEyes(rows) {
    return rows.map((r) => (r.includes('w') ? r.replace(/[we]/g, 'b') : r.replace(/e/g, 'o')));
  }
  function walkRows(rows, frame) {
    const out = rows.slice();
    const W = rows[0].length;
    const a = Math.max(1, Math.round(W * 0.22));
    const legs = Array(W).fill('.');
    const L = frame === 0 ? [a, a + 1] : [W - a - 2, W - a - 1];
    L.forEach((i) => (legs[i] = 'o'));
    out[out.length - 1] = legs.join('');
    return out;
  }

  function build(base, overlays) {
    const bh = base.length;
    const bw = base[0].length;
    let minX = 0, minY = 0, maxX = bw, maxY = bh;
    for (const ov of overlays) {
      minX = Math.min(minX, ov.x);
      minY = Math.min(minY, ov.y);
      maxX = Math.max(maxX, ov.x + Math.max.apply(null, ov.rows.map((r) => r.length)));
      maxY = Math.max(maxY, ov.y + ov.rows.length);
    }
    const W = maxX - minX;
    const H = maxY - minY;
    const grid = Array.from({ length: H }, () => Array(W).fill('.'));
    base.forEach((r, y) => {
      for (let x = 0; x < r.length; x++) if (r[x] !== '.') grid[y - minY][x - minX] = r[x];
    });
    for (const ov of overlays) {
      ov.rows.forEach((r, y) => {
        for (let x = 0; x < r.length; x++) {
          if (r[x] === '.') continue;
          const gy = ov.y + y - minY;
          const gx = ov.x + x - minX;
          if (ov.behind && grid[gy][gx] !== '.') continue;
          grid[gy][gx] = r[x];
        }
      });
    }
    return { grid, ox: -minX, oy: -minY, bw, bh, W, H };
  }

  function matrixCanvas(grid, pal, flip) {
    const H = grid.length;
    const W = grid[0].length;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const ch = grid[y][x];
        if (ch === '.' || !pal[ch]) continue;
        g.fillStyle = pal[ch];
        g.fillRect(flip ? W - 1 - x : x, y, 1, 1);
      }
    }
    return c;
  }
  const rowsToGrid = (rows) => {
    const W = Math.max.apply(null, rows.map((r) => r.length));
    return rows.map((r) => Array.from(r.padEnd(W, '.')));
  };

  function compileCat(def) {
    const base = TPL[def.tpl];
    const variants = {
      sit: base,
      blink: closeEyes(base),
      walk0: walkRows(base, 0),
      walk1: walkRows(base, 1),
    };
    const dimPal = dimPalette(def.pal);
    const out = { bw: base[0].length, bh: base.length, pal: def.pal, frames: {} };
    for (const k of Object.keys(variants)) {
      const m = build(variants[k], def.overlays);
      const mk = (pal, flip) => ({ c: matrixCanvas(m.grid, pal, flip), ox: flip ? m.W - m.ox - m.bw : m.ox, oy: m.oy });
      out.frames[k] = mk(def.pal, false);
      out.frames[k + 'F'] = mk(def.pal, true);
      out.frames[k + 'D'] = mk(dimPal, false);
      out.frames[k + 'FD'] = mk(dimPal, true);
    }
    return out;
  }

  /* ---------- 3×5 pixel font (only glyphs we need) ---------- */
  const FONT = {
    A: ['.#.', '#.#', '###', '#.#', '#.#'], C: ['.##', '#..', '#..', '#..', '.##'], D: ['##.', '#.#', '#.#', '#.#', '##.'],
    E: ['###', '#..', '##.', '#..', '###'], L: ['#..', '#..', '#..', '#..', '###'], O: ['.#.', '#.#', '#.#', '#.#', '.#.'],
    U: ['#.#', '#.#', '#.#', '#.#', '###'], X: ['#.#', '#.#', '.#.', '#.#', '#.#'], Z: ['###', '..#', '.#.', '#..', '###'],
    Q: ['.#.', '#.#', '#.#', '#.#', '.##'], V: ['#.#', '#.#', '#.#', '#.#', '.#.'], '#': ['#.#', '###', '#.#', '###', '#.#'],
    '!': ['.#.', '.#.', '.#.', '...', '.#.'], '+': ['...', '.#.', '###', '.#.', '...'],
    0: ['###', '#.#', '#.#', '#.#', '###'], 1: ['.#.', '##.', '.#.', '.#.', '###'], 2: ['###', '..#', '###', '#..', '###'],
    3: ['###', '..#', '.##', '..#', '###'], 4: ['#.#', '#.#', '###', '..#', '..#'], 5: ['###', '#..', '###', '..#', '###'],
    6: ['###', '#..', '###', '#.#', '###'], 7: ['###', '..#', '.#.', '.#.', '.#.'], 8: ['###', '#.#', '###', '#.#', '###'],
    9: ['###', '#.#', '###', '..#', '###'],
  };
  function drawText(g, str, x, y, color) {
    g.fillStyle = color;
    let cx = x;
    for (const ch of String(str).toUpperCase()) {
      const gl = FONT[ch];
      if (gl) {
        for (let ry = 0; ry < 5; ry++) {
          for (let rx = 0; rx < 3; rx++) if (gl[ry][rx] === '#') g.fillRect(cx + rx, y + ry, 1, 1);
        }
      }
      cx += 4;
    }
  }
  const textWidth = (s) => String(s).length * 4 - 1;

  function makeBadge(text, bg, fg, shade, accent) {
    const pad = accent ? 4 : 2;
    const w = textWidth(text) + pad + 2;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = 8;
    const g = c.getContext('2d');
    g.fillStyle = bg;
    g.fillRect(1, 0, w - 2, 7);
    g.fillRect(0, 1, w, 5);
    g.fillStyle = shade;
    g.fillRect(1, 7, w - 2, 1);
    if (accent) {
      g.fillStyle = accent;
      g.fillRect(2, 2, 2, 3);
    }
    drawText(g, text, pad, 1, fg);
    return c;
  }

  /* ---------- small props ---------- */
  const PROPS = {
    envelope: {
      rows: ['ooooooo', 'owCCCwo', 'oCwCwCo', 'oCCrCCo', 'ooooooo'],
      pal: { o: '#5b4a3a', C: '#fffaf0', w: '#d7c7ae', r: '#d62a35' },
    },
    envelopeReply: {
      rows: ['ooooooo', 'owCCCwo', 'oCwCwCo', 'oCCgCCo', 'ooooooo'],
      pal: { o: '#24543a', C: '#f3fff7', w: '#bfe3cc', g: '#2fbf71' },
    },
    battery: {
      rows: ['oooooooo.', 'ordddddoo', 'ordddddoo', 'oooooooo.'],
      pal: { o: '#f2f2f2', r: '#ff4d4d', d: '#2a2a33' },
    },
    sparkle: { rows: ['.g.', 'gwg', '.g.'], pal: { g: '#f6c945', w: '#fffbe8' } },
    z: { rows: ['zzz', '..z', '.z.', 'z..', 'zzz'], pal: { z: '#cfe3ff' } },
    zs: { rows: ['zz', '.z', 'zz'], pal: { z: '#cfe3ff' } },
  };

  const S = (O.Sprites = { cats: {}, props: {}, badges: {} });
  for (const role of Object.keys(CATS)) S.cats[role] = compileCat(CATS[role]);
  for (const k of Object.keys(PROPS)) S.props[k] = matrixCanvas(rowsToGrid(PROPS[k].rows), PROPS[k].pal, false);
  S.badges.claude = makeBadge('CLAUDE', '#c4572c', '#fff3e8', '#6e2a12');
  S.badges.codex = makeBadge('CODEX', '#0b120e', '#ffffff', '#3ddc84', '#3ddc84');
  S.index = {};
  for (let i = 1; i <= 9; i++) S.index[i] = makeBadge('#' + i, '#f4c542', '#3a2600', '#8a6512');
  S.drawText = drawText;
  S.textWidth = textWidth;

  /* ---------- Codex sprite sheets (assets/sprites/manifest.json) ----------
   * 32×32 frames, feet at y≈30, side views face right (mirror for left).
   * The in-code matrix cats above stay as the fallback if the sheets fail to load. */
  const SH = (O.Sheets = { ready: false, failed: false, manifest: null, img: {}, dim: {}, fx: null, base: {}, chars: {}, specs: {}, top: {} });
  const ANCHOR_X = 16;
  const ANCHOR_Y = 30;
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('image ' + src));
      im.src = src;
    });
  }
  function makeDim(im) {
    try {
      const c = document.createElement('canvas');
      c.width = im.width;
      c.height = im.height;
      const g = c.getContext('2d');
      g.drawImage(im, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height);
      const p = d.data;
      for (let i = 0; i < p.length; i += 4) {
        if (!p[i + 3]) continue;
        const grey = 0.3 * p[i] + 0.59 * p[i + 1] + 0.11 * p[i + 2];
        p[i] = (p[i] + (grey - p[i]) * 0.6) * 0.55 + 8;
        p[i + 1] = (p[i + 1] + (grey - p[i + 1]) * 0.6) * 0.55 + 8;
        p[i + 2] = (p[i + 2] + (grey - p[i + 2]) * 0.6) * 0.55 + 22;
      }
      g.putImageData(d, 0, 0);
      return c;
    } catch (e) {
      return null; // tainted (file://) — caller falls back to alpha
    }
  }
  SH.load = function () {
    if (SH._p) return SH._p;
    SH._p = fetch('assets/sprites/manifest.json', { cache: 'no-store' })
      .then((r) => {
        if (!r.ok) throw new Error('manifest ' + r.status);
        return r.json();
      })
      .then((m) => {
        SH.manifest = m;
        const chars = m.characters || {};
        const retrySheet = (id, url) =>
          setTimeout(() => loadImage(url).then((im) => { SH.img[id] = im; SH.dim[id] = makeDim(im); }).catch(() => {}), 10000);
        const jobs = Object.keys(chars).map((id) => {
          const url = 'assets/' + chars[id].sheet;
          return loadImage(url).then((im) => { SH.img[id] = im; SH.dim[id] = makeDim(im); })
            .catch(() => { if (window.console) console.warn('[office] character sheet unavailable, retrying:', id); retrySheet(id, url); });
        });
        // v1.9.2: extra animations on their own small strips (characters.<id>.extras.<name>.sheet) — e.g. อั่งเปา's
        // front-facing boss-desk typing loop (the approved v1.8 row), added without touching the approved sheet rows
        for (const id of Object.keys(chars)) {
          for (const [name, a] of Object.entries(chars[id].extras || {})) {
            if (!a || !a.sheet) continue;
            const key = id + '/' + name;
            jobs.push(loadImage('assets/' + a.sheet).then((im) => { SH.animImg[key] = im; SH.animDim[key] = makeDim(im); }).catch(() => null));
          }
        }
        if (m.fx) {
          const fxUrl = 'assets/' + m.fx.sheet;
          jobs.push(loadImage(fxUrl).then((im) => (SH.fx = im))
            .catch(() => setTimeout(() => loadImage(fxUrl).then((im) => (SH.fx = im)).catch(() => {}), 10000)));
        }
        // r20: the office-world furniture atlas (web/worldart.js draws from it; optional — the v2 world falls back
        // to its flat blockout when it is missing)
        if (m.world) jobs.push(loadImage('assets/' + m.world.sheet).then((im) => (SH.world = im)).catch(() => null));
        // v1.10.2: "cool pose" portraits for the roster lists (assets/sprites/extras/extras.json; optional)
        jobs.push(fetch('assets/sprites/extras/extras.json', { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .then((x) => {
            if (!x) return null;
            const all = Object.assign({}, x.characters || {}, x.pool || {});
            return Promise.all(Object.entries(all).map(([id, e]) => {
              const a = e && e.portrait;
              if (!a || !a.sheet) return null;
              return loadImage('assets/' + a.sheet).then((im) => { SH.portrait[id] = { img: im, a }; }).catch(() => null);
            }));
          })
          .catch(() => null));
        // pool cats for user-made personas (contract I): optional — a missing sheet only narrows the pool
        for (const id of Object.keys(m.pool || {})) {
          jobs.push(loadImage('assets/' + m.pool[id].sheet).then((im) => (SH.base[id] = im)).catch(() => null));
        }
        return Promise.all(jobs);
      })
      .then(() => {
        SH.ready = true;
        for (const role of Object.keys(SH.specs)) buildRole(role);
        return true;
      })
      .catch((err) => {
        SH.failed = true;
        SH.ready = false;
        if (window.console) console.warn('[office] sprite sheets unavailable, using fallback sprites:', err.message);
        return false;
      });
    return SH._p;
  };
  SH.has = (role) => SH.ready && !!SH.img[role];
  SH.portrait = SH.portrait || {};
  const portraitRole = {}; // role → recoloured portrait canvas (generated / palette helpers), cached per spec
  /** v1.10.2: the cat's cool-pose portrait { img, a } — built-ins and plain pool cats use their own strip; recoloured
   *  helpers recolour the orange pool cat's portrait the same way their sheet is recoloured; custom sheets: none */
  SH.portraitFor = function (role) {
    if (SH.portrait[role] && SH.manifest && SH.manifest.characters[role]) return SH.portrait[role];
    const spec = SH.specs[role];
    if (!spec) return null;
    const sprite = spec.sprite || {};
    if (sprite.kind === 'custom') return null;
    const pal = sprite.palette && hexOk(sprite.palette.fur) ? sprite.palette : null;
    if (sprite.kind !== 'generated' && !pal && sprite.id && SH.portrait[sprite.id]) return SH.portrait[sprite.id];
    const base = SH.portrait['pool-orange'];
    if (!base) return null;
    const fur = (pal && pal.fur) || SH.paletteFor(role).fur;
    const hit = portraitRole[role];
    if (hit && hit.fur === fur) return hit.p;
    const cv = document.createElement('canvas');
    cv.width = base.img.width;
    cv.height = base.img.height;
    cv.getContext('2d').drawImage(base.img, 0, 0);
    try { recolor(cv, fur); } catch (e) { /* tainted canvas (file://): plain portrait */ }
    const p = { img: cv, a: base.a };
    portraitRole[role] = { fur, p };
    return p;
  };
  SH.animImg = SH.animImg || {};
  SH.animDim = SH.animDim || {};
  /** v1.9.2: does this cat's sheet carry `name` itself (no idle fallback), with its own strip loaded when it has one? */
  SH.hasAnim = function (role, name) {
    const c = SH.manifest && (SH.manifest.characters[role] || SH.chars[role]);
    const a = c && ((c.anims && c.anims[name]) || (c.extras && c.extras[name]));
    return !!a && (!a.sheet || !!SH.animImg[role + '/' + name]);
  };
  SH.anim = function (role, name) {
    const c = SH.manifest && (SH.manifest.characters[role] || SH.chars[role]);
    return (c && (c.anims[name] || (c.extras && c.extras[name]) || c.anims.idle)) || null;
  };
  SH.fxAnim = (name) => (SH.manifest && SH.manifest.fx && SH.manifest.fx.anims[name]) || null;
  /** frame index for an animation started at t0 (ms). Non-looping anims hold their last frame. */
  SH.frameAt = function (a, t0, t, reduced) {
    if (!a) return 0;
    if (reduced) return a.loop ? 0 : a.frames - 1;
    const n = Math.floor(((t - t0) / 1000) * a.fps);
    return a.loop ? ((n % a.frames) + a.frames) % a.frames : Math.min(a.frames - 1, Math.max(0, n));
  };
  SH.duration = (a) => (a ? (a.frames / a.fps) * 1000 : 0);
  /** Draw a cat frame with its feet at (x, y) in sheet pixels. */
  SH.drawCat = function (g, role, name, frame, x, y, flip, dim, scale, opacity) {
    const a = SH.anim(role, name);
    if (!a) return false;
    const fw = SH.manifest.frame.w;
    const fh = SH.manifest.frame.h;
    const own = a.sheet ? role + '/' + name : null; // v1.9.2: an animation on its own strip
    let src = own ? SH.animImg[own] : SH.img[role];
    if (!src) return false;
    let alpha = 1;
    if (dim) {
      const d = own ? SH.animDim[own] : SH.dim[role];
      if (d) src = d;
      else alpha = 0.55;
    }
    const sx = (frame % a.frames) * fw;
    const sy = a.row * fh;
    const k = scale || 1; // integer upscale (nearest-neighbour) so cats stay crisp
    const dx = Math.round(x) - ANCHOR_X * k;
    const dy = Math.round(y) - ANCHOR_Y * k;
    g.globalAlpha = alpha * (opacity == null ? 1 : opacity);
    if (flip) {
      g.save();
      g.translate(Math.round(x) * 2, 0);
      g.scale(-1, 1);
      g.drawImage(src, sx, sy, fw, fh, dx, dy, fw * k, fh * k);
      g.restore();
    } else g.drawImage(src, sx, sy, fw, fh, dx, dy, fw * k, fh * k);
    g.globalAlpha = 1;
    return true;
  };
  /** Draw an fx frame centred on (x, y). */
  SH.drawFx = function (g, name, frame, x, y, scale) {
    const a = SH.fxAnim(name);
    if (!a || !SH.fx) return false;
    const f = SH.manifest.fx.frame;
    const k = scale || 1;
    g.drawImage(SH.fx, (frame % a.frames) * f.w, a.row * f.h, f.w, f.h, Math.round(x - (f.w * k) / 2), Math.round(y - (f.h * k) / 2), f.w * k, f.h * k);
    return true;
  };

  /* ---------- roster personas (contract D/I): pool sheet, palette swap, accessory overlay, custom sheet ----------
   * Built-in roles keep their own Codex sheets. Every other role gets its OWN canvas copy, derived at
   * runtime (no build step): pool sheet → optional recolour → accessory baked into every frame. */
  const POOL_IDS = ['pool-cow', 'pool-orange', 'pool-tuxedo', 'pool-khaomanee', 'pool-siamese', 'pool-mainecoon'];
  const ACCESSORIES = ['glasses', 'bow', 'beret', 'headphones', 'scarf'];
  const SIDE_ROWS = new Set(['walk_side', 'carry_side']);
  const BACK_ROWS = new Set(['walk_up']);
  function hash(str) {
    let h = 2166136261;
    for (const ch of String(str)) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
    return h;
  }
  const hexOk = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
  function rgb2hsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const l = (mx + mn) / 2;
    if (mx === mn) return [0, 0, l];
    const d = mx - mn;
    const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h * 60, s, l];
  }
  function hsl2rgb(h, s, l) {
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))));
    return [f(0), f(8), f(4)];
  }
  /** deterministic palette from an id (used when the roster gives none) */
  SH.paletteFor = function (id) {
    const h = hash(id);
    const fur = hsl2rgb(h % 360, 0.45 + ((h >> 9) % 30) / 100, 0.5 + ((h >> 15) % 16) / 100);
    const acc = hsl2rgb((h % 360 + 150) % 360, 0.7, 0.5);
    const hex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
    return { fur: hex(fur), accent: hex(acc) };
  };
  /** recolour the fur of a (well-shaded, orange) base sheet: hue/sat from the target, lightness keeps the shading */
  function recolor(cv, fur, skip) {
    const g = cv.getContext('2d');
    const d = g.getImageData(0, 0, cv.width, cv.height);
    const p = d.data;
    const t = rgb2hsl(...[1, 3, 5].map((i) => parseInt(fur.slice(i, i + 2), 16)));
    const furPx = [];
    for (let i = 0; i < p.length; i += 4) {
      if (p[i + 3] < 128) continue;
      if (skip && skip((i / 4) % cv.width, Math.floor(i / 4 / cv.width))) continue;
      const [h, s, l] = rgb2hsl(p[i], p[i + 1], p[i + 2]);
      if (s > 0.28 && l > 0.18 && l < 0.92 && (h < 55 || h > 345)) furPx.push(i, l);
    }
    if (!furPx.length) return;
    let sum = 0;
    for (let k = 1; k < furPx.length; k += 2) sum += furPx[k];
    const ref = sum / (furPx.length / 2);
    for (let k = 0; k < furPx.length; k += 2) {
      const i = furPx[k];
      const l = Math.max(0.12, Math.min(0.94, t[2] * (furPx[k + 1] / ref)));
      const [r, gg, b] = hsl2rgb(t[0], Math.min(0.85, t[1]), l);
      p[i] = r; p[i + 1] = gg; p[i + 2] = b;
    }
    g.putImageData(d, 0, 0);
  }
  /** per frame: topmost opaque row + the ears' horizontal span (the head anchor for accessories) */
  function headOf(data, W, fx, fy, fw, fh) {
    let ty = -1;
    for (let y = 0; y < fh && ty < 0; y++) for (let x = 0; x < fw; x++) if (data[((fy + y) * W + fx + x) * 4 + 3] > 127) { ty = y; break; }
    if (ty < 0) return null;
    let x0 = fw;
    let x1 = -1;
    for (let y = ty; y < Math.min(fh, ty + 5); y++) {
      for (let x = 0; x < fw; x++) {
        if (data[((fy + y) * W + fx + x) * 4 + 3] > 127) {
          x0 = Math.min(x0, x);
          x1 = Math.max(x1, x);
        }
      }
    }
    const span = (y) => {
      let a = fw;
      let b = -1;
      for (let x = 0; x < fw; x++) if (data[((fy + y) * W + fx + x) * 4 + 3] > 127) { a = Math.min(a, x); b = Math.max(b, x); }
      return b < 0 ? null : [a, b];
    };
    return { ty, x0, x1, cx: Math.round((x0 + x1) / 2), span };
  }
  function drawAccessory(g, kind, hd, fx, fy, accent, view) {
    const px = (x, y, w, h, c) => {
      g.fillStyle = c;
      g.fillRect(fx + x, fy + y, w, h);
    };
    const ol = '#1d1a26';
    const { ty, x0, x1, cx } = hd;
    if (kind === 'beret') {
      px(cx - 6, ty + 1, 13, 3, ol);
      px(cx - 5, ty, 11, 3, accent);
      px(cx - 5, ty, 11, 1, 'rgba(255,255,255,0.35)');
      px(cx, ty - 1, 1, 1, ol);
    } else if (kind === 'bow') {
      const bx = view === 'side' ? x0 + 1 : x1 - 2;
      px(bx - 2, ty + 2, 5, 3, ol);
      px(bx - 2, ty + 2, 2, 3, accent);
      px(bx + 1, ty + 2, 2, 3, accent);
      px(bx, ty + 3, 1, 1, '#ffffff');
    } else if (kind === 'headphones') {
      px(x0 + 1, ty + 2, x1 - x0 - 1, 1, ol);
      px(x0 - 1, ty + 7, 3, 5, ol);
      px(x0, ty + 8, 1, 3, accent);
      if (view !== 'side') {
        px(x1 - 1, ty + 7, 3, 5, ol);
        px(x1, ty + 8, 1, 3, accent);
      }
    } else if (kind === 'glasses') {
      if (view === 'back') return;
      const ey = ty + 8;
      // hollow rims (the eyes stay visible) + one glint per lens
      const rim = (x) => {
        px(x, ey, 5, 1, accent);
        px(x, ey + 3, 5, 1, accent);
        px(x, ey + 1, 1, 2, accent);
        px(x + 4, ey + 1, 1, 2, accent);
        px(x + 1, ey + 1, 1, 1, '#e6f6ff');
      };
      if (view === 'side') rim(x1 - 6);
      else {
        rim(cx - 6);
        rim(cx + 1);
        px(cx - 1, ey + 1, 2, 1, accent);
      }
    } else if (kind === 'scarf') {
      const y = ty + 15;
      const s = hd.span(Math.min(31, y));
      if (!s) return;
      px(s[0] + 1, y, s[1] - s[0] - 1, 2, accent);
      px(s[0] + 1, y + 1, s[1] - s[0] - 1, 1, 'rgba(0,0,0,0.25)');
      if (view !== 'back') px(cx + 2, y + 2, 2, 3, accent);
    }
  }
  function bakeAccessory(cv, anims, kind, accent) {
    const g = cv.getContext('2d');
    const data = g.getImageData(0, 0, cv.width, cv.height).data;
    const fw = SH.manifest.frame.w;
    const fh = SH.manifest.frame.h;
    for (const name of Object.keys(anims)) {
      const a = anims[name];
      const view = SIDE_ROWS.has(name) ? 'side' : BACK_ROWS.has(name) ? 'back' : 'front';
      for (let f = 0; f < a.frames; f++) {
        const hd = headOf(data, cv.width, f * fw, a.row * fh, fw, fh);
        if (hd) drawAccessory(g, kind, hd, f * fw, a.row * fh, accent, view);
      }
    }
  }
  function baseAnims() {
    const m = SH.manifest;
    const firstPool = m.pool && Object.values(m.pool)[0];
    return (firstPool && firstPool.anims) || (m.characters.phayu || Object.values(m.characters)[0]).anims;
  }
  function install(role, cv, anims) {
    SH.img[role] = cv;
    SH.dim[role] = makeDim(cv);
    SH.chars[role] = { anims };
    SH.version = (SH.version || 0) + 1;
  }
  function buildRole(role) {
    const spec = SH.specs[role];
    if (!spec || !SH.manifest || (SH.manifest.characters[role] && spec.kind === 'builtin')) return;
    const sprite = spec.sprite || {};
    const accessory = ACCESSORIES.includes(spec.accessory) ? spec.accessory : null;
    const pal = sprite.palette && hexOk(sprite.palette.fur) ? sprite.palette : null;
    const accent = (pal && hexOk(pal.accent) && pal.accent) || SH.paletteFor(role).accent;
    const finish = (img, recolourTo, rowsHave) => {
      const cv = document.createElement('canvas');
      cv.width = img.width;
      cv.height = img.height;
      cv.getContext('2d').drawImage(img, 0, 0);
      const all = baseAnims();
      const anims = rowsHave ? Object.fromEntries(Object.entries(all).filter(([, a]) => a.row < rowsHave)) : all;
      try {
        // the typing row carries its own wooden desk: keep that band out of the fur recolour
        const typeRow = anims.type ? anims.type.row : -1;
        const fh = SH.manifest.frame.h;
        if (recolourTo) recolor(cv, recolourTo, (x, y) => Math.floor(y / fh) === typeRow && y % fh >= 22);
        if (accessory) bakeAccessory(cv, anims, accessory, accent);
      } catch (e) {
        /* tainted canvas (file://): plain sheet */
      }
      install(role, cv, anims);
    };
    if (sprite.kind === 'custom') {
      // a sheet drawn for this persona (aw office --draw): must match the manifest frame layout
      loadImage('assets/sprites/custom/' + encodeURIComponent(sprite.id || role) + '.png').then((im) => {
        // r20: a sheet drawn before the interaction rows (15 rows) still works — only the rows it has are used,
        // the rest fall back to the classic rows (office.js SHEET_FALLBACK)
        const fh = SH.manifest.frame.h;
        const classic = (SH.manifest.characters.angpao && SH.manifest.characters.angpao.anims.sit_sofa) || { row: 14 };
        if (im.height < (classic.row + 1) * fh) throw new Error('layout');
        finish(im, null, Math.floor(im.height / fh));
      }).catch(() => {
        SH.specs[role] = Object.assign({}, spec, { sprite: { kind: 'generated', id: POOL_IDS[hash(role) % POOL_IDS.length] } });
        buildRole(role);
      });
      return;
    }
    const poolId = sprite.id && SH.base[sprite.id] ? sprite.id : POOL_IDS.find((id) => SH.base[id]);
    if (sprite.kind === 'generated' || pal || !poolId) {
      // recolour a well-shaded base (orange pool cat, else a built-in) so no two visible cats look alike
      const base = SH.base['pool-orange'] || (poolId && SH.base[poolId]) || SH.img.phayu;
      if (!base) return;
      finish(base, (pal && pal.fur) || SH.paletteFor(role).fur);
      return;
    }
    finish(SH.base[poolId], null);
  }
  /** roster role → its sheet (call on every state; cheap when nothing changed) */
  SH.ensureRole = function (role, spec) {
    if (!role || !spec) return;
    const sig = JSON.stringify([spec.sprite || null, spec.accessory || null, !!spec.builtin]);
    if (SH.specs[role] && SH.specs[role].sig === sig) return;
    SH.specs[role] = { sig, sprite: spec.sprite || null, accessory: spec.accessory || null, kind: spec.builtin ? 'builtin' : 'persona' };
    if (spec.builtin && SH.manifest && SH.manifest.characters[role]) return;
    if (SH.ready) buildRole(role);
  };

  /** unassigned helpers keyed by agentId — stable pool cat via FNV hash (same id → same cat across renders) */
  SH.ensureHelper = function (agentId) {
    if (!agentId) return;
    SH.ensureRole(agentId, { sprite: { kind: 'generated', id: POOL_IDS[hash(agentId) % POOL_IDS.length] } });
  };

  /** Draw a cat avatar into a canvas (used by panel cards). */
  S.drawAvatar = function (canvas, role, opts) {
    const g = canvas.getContext('2d');
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.imageSmoothingEnabled = false;
    if (!SH.ready && !SH.failed) return;
    let anim = (opts && opts.anim) || (opts && opts.dim ? 'exhausted' : 'idle');
    if (anim === 'portrait') {
      const p = SH.ready && SH.portraitFor(role);
      if (p) {
        const { a } = p;
        const w = a.w || 32;
        const h = a.h || 32;
        const k = Math.max(1, Math.floor(Math.min(canvas.width / w, canvas.height / h)));
        const f = (opts && opts.frame) != null ? opts.frame % a.frames : 0;
        g.save();
        if (opts && opts.dim) g.globalAlpha = 0.55;
        g.drawImage(p.img, f * w, a.row * h, w, h, Math.floor((canvas.width - w * k) / 2), canvas.height - h * k, w * k, h * k);
        g.restore();
        return;
      }
      anim = 'idle';
    }
    if (SH.has(role)) {
      const a = SH.anim(role, anim);
      const k = Math.max(1, Math.floor(Math.min(canvas.width, canvas.height) / 32));
      g.save();
      g.scale(k, k);
      SH.drawCat(g, role, anim, a && !a.loop ? a.frames - 1 : 0, canvas.width / k / 2, canvas.height / k - 1, false, opts && opts.dim);
      g.restore();
      return;
    }
    const sp = S.cats[role];
    if (!sp) return;
    const f = sp.frames[opts && opts.dim ? 'sitD' : 'sit'];
    const scale = Math.max(1, Math.floor(Math.min(canvas.width / f.c.width, canvas.height / f.c.height)));
    const w = f.c.width * scale;
    const h = f.c.height * scale;
    g.drawImage(f.c, Math.floor((canvas.width - w) / 2), canvas.height - h, w, h);
  };
})();

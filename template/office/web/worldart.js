/* r20 — the office-world ART: draws the v2 world (web/world2.js) from the approved furniture atlas
 * (assets/sprites/world.png + manifest.world) through the World2 art hooks. Until the atlas has loaded (or if it
 * fails) every hook returns false and world2.js keeps its flat blockout, so the office never shows a blank map.
 *
 * Units: 1 world unit = 1 sprite pixel; office.js draws the world at 2 low-res px per unit (nearest-neighbour).
 * Layers:  ground (grass, sky strip, garden path) → floors → walls / railings / partitions → floor + wall pieces
 *          (rugs, windows, the door, pictures) — all cached in the background buffer once per size —
 *          then per tick: furniture z-sorted with the cats (+ foreground crops) → lightmap → emissive (glows,
 *          lamp halos, window spill, fireflies).
 * Motion:  the courtyard tree sways (6 frames), desk monitors / QA screens / the easel animate only while a cat
 *          works there, lamps pulse, fireflies drift. prefers-reduced-motion (env.reduced): first frames, no pulse,
 *          fireflies hold still.
 */
(function () {
  'use strict';
  const O = (window.Office = window.Office || {});
  const SH = () => O.Sheets;

  const atlas = () => {
    const s = SH();
    return s && s.world && s.manifest && s.manifest.world ? s : null;
  };
  const spr = (name) => {
    const s = atlas();
    return s ? s.manifest.world.sprites[name] || null : null;
  };
  /** one sprite frame with its top-left at (x, y); `crop` = a sprite-local rect (cats.json foregroundCrop) */
  function blit(g, s, frame, x, y, crop) {
    const img = SH().world;
    const n = s.frames || 1;
    const sx = s.x + (((frame % n) + n) % n) * s.w;
    if (crop) {
      const w = Math.min(crop.right, s.w) - crop.left;
      const h = Math.min(crop.bottom, s.h) - crop.top;
      if (w > 0 && h > 0) g.drawImage(img, sx + crop.left, s.y + crop.top, w, h, Math.round(x) + crop.left, Math.round(y) + crop.top, w, h);
      return;
    }
    g.drawImage(img, sx, s.y, s.w, s.h, Math.round(x), Math.round(y), s.w, s.h);
  }
  /** anchor-placed sprite */
  function put(g, name, x, y, frame) {
    const s = spr(name);
    if (!s) return false;
    blit(g, s, frame || 0, x - s.ax, y - s.ay);
    return true;
  }
  /** a tile repeated over a rect (world units), clipped */
  function tile(g, name, x, y, w, h) {
    const s = spr(name);
    if (!s || w <= 0 || h <= 0) return false;
    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    for (let ty = y; ty < y + h; ty += s.h) for (let tx = x; tx < x + w; tx += s.w) blit(g, s, 0, tx, ty);
    g.restore();
    return true;
  }
  const hash = (str) => {
    let h = 7;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
    return Math.abs(h);
  };
  const clock = (env) => (env && env.now) || Date.now();
  function frameFor(f, s, env) {
    const n = s.frames || 1;
    if (n < 2 || !env) return 0;
    if (env.reduced) return (f.anim && f.anim.reducedFrame) || 0;
    // work furniture only comes alive with a cat at it (screens, the canvas); the tree and the racks always move
    if (/^(dual_desk|qa_bench|easel_painting)/.test(f.sprite) && !(env.busy && env.busy.has(f.id))) return 0;
    const fps = (f.anim && f.anim.fps) || s.fps || 4;
    return Math.floor((clock(env) / 1000) * fps + (hash(f.id) % n));
  }

  /* ---------------- the background (cached per size) ---------------- */
  function ground(g, L) {
    if (!atlas()) return false;
    const T = L.tile;
    tile(g, 'night_grass', 0, 0, L.W, L.H);
    // darker grass edge + a strip of night sky behind the building
    g.fillStyle = 'rgba(4,10,26,0.35)';
    g.fillRect(0, 0, L.W, L.building[1] * T);
    g.fillStyle = '#0b1c36';
    g.fillRect(0, 0, L.W, 14);
    g.fillStyle = '#9ca5ce';
    for (let i = 0; i < Math.floor(L.W / 48); i++) g.fillRect((i * 61 + 23) % L.W, 3 + ((i * 7) % 9), 1, 1);
    // the garden path from the double door to the street (4 tiles: under the lamps)
    const d = L.doors.find((x) => x.between.includes('garden'));
    if (d) {
      const fy = (d.rect[1] + 1) * T;
      tile(g, 'garden_path', (d.rect[0] - 1) * T, fy, (d.rect[2] + 2) * T, L.H - fy);
    }
    // the building's soft drop shadow on the lawn
    const [bx, by, bw, bh] = L.building;
    g.fillStyle = 'rgba(0,0,0,0.28)';
    g.fillRect(bx * T + 4, (by + bh) * T, bw * T, 5);
    g.fillRect((bx + bw) * T, by * T + 6, 4, bh * T);
    return true;
  }
  function floor(g, r, L) {
    if (!atlas() || !r.floor) return false;
    const T = L.tile;
    tile(g, r.floor, r.rect[0] * T, r.rect[1] * T, r.rect[2] * T, r.rect[3] * T);
    if (r.kind === 'courtyard') planter(g, L);
    return true;
  }
  /** the courtyard planter under the lantern tree: an octagon of stone with a soil bed and a few flowers */
  function planter(g, L) {
    const tree = L.furniture.find((f) => f.id === 'tree');
    if (!tree || !tree.block[0]) return;
    const T = L.tile;
    const [bx, by, bw, bh] = tree.block[0];
    const x0 = bx * T - 10;
    const y0 = by * T - 12;
    const x1 = (bx + bw) * T + 10;
    const y1 = (by + bh) * T + 4;
    const c = 8;
    const oct = (i) => {
      g.beginPath();
      g.moveTo(x0 + c + i, y0 + i);
      g.lineTo(x1 - c - i, y0 + i);
      g.lineTo(x1 - i, y0 + c + i);
      g.lineTo(x1 - i, y1 - c - i);
      g.lineTo(x1 - c - i, y1 - i);
      g.lineTo(x0 + c + i, y1 - i);
      g.lineTo(x0 + i, y1 - c - i);
      g.lineTo(x0 + i, y0 + c + i);
      g.closePath();
    };
    g.fillStyle = '#321f35';
    g.save();
    g.translate(0, 3);
    oct(0);
    g.fill();
    g.restore();
    g.fillStyle = '#965c46';
    oct(0);
    g.fill();
    g.fillStyle = '#24172c';
    oct(2);
    g.fill();
    g.fillStyle = '#153c33';
    oct(3);
    g.fill();
    // flowers + leaves (deterministic speckle)
    const cols = ['#f3e6a6', '#e7a2c9', '#a9c8ff', '#2c6a46', '#3f8a52'];
    for (let i = 0; i < 70; i++) {
      const fx = x0 + 6 + ((i * 37) % (x1 - x0 - 12));
      const fy = y0 + 6 + ((i * 53) % (y1 - y0 - 10));
      g.fillStyle = cols[i % cols.length];
      g.fillRect(fx, fy, i % 3 ? 1 : 2, 1);
    }
  }
  function wall(g, w, L) {
    if (!atlas()) return false;
    const T = L.tile;
    const [x, y, ww, wh] = w.rect.map((v) => v * T);
    switch (w.kind) {
      case 'face':
        tile(g, 'lounge_brick_wall', x, y, ww, wh);
        g.fillStyle = 'rgba(0,0,0,0.35)';
        g.fillRect(x, y + wh - 2, ww, 2); // the skirting shadow on the floor line
        return true;
      case 'partition':
        return tile(g, 'partition_vertical', x, y, ww, wh);
      case 'railing': {
        tile(g, 'partition_horizontal', x, y, ww, wh);
        // the glass door where a door carves the railing
        for (const d of L.doors) {
          if (d.rect[1] !== w.rect[1] || d.rect[0] < w.rect[0] || d.rect[0] >= w.rect[0] + w.rect[2]) continue;
          const s = spr('partition_door');
          blit(g, s, 0, d.rect[0] * T, d.rect[1] * T);
        }
        return true;
      }
      case 'front':
        tile(g, 'lounge_brick_wall', x, y - 4, ww, wh + 10);
        g.fillStyle = '#1a1424';
        g.fillRect(x, y - 5, ww, 2);
        return true;
      default:
        if (wh <= T && ww > T) return tile(g, 'interior_wall_top', x, y, ww, wh);
        if (ww <= T && wh > T) return tile(g, 'interior_wall_side', x, y, ww, wh);
        return tile(g, 'interior_wall_corner', x, y, ww, wh);
    }
  }
  /** a door gap: the floor of the room it opens into (railing doors are painted by the railing) */
  function door(g, d, L) {
    if (!atlas()) return false;
    const T = L.tile;
    if (d.between.includes('garden')) {
      tile(g, 'courtyard_stone', d.rect[0] * T, d.rect[1] * T, d.rect[2] * T, d.rect[3] * T);
      return true;
    }
    if (L.walls.some((w) => w.kind === 'railing' && w.rect[1] === d.rect[1])) return true;
    const r = L.rooms[d.between[0]];
    const fl = (r && r.floor) || 'warm_wood_floor';
    tile(g, fl, d.rect[0] * T, d.rect[1] * T, d.rect[2] * T, d.rect[3] * T);
    return true;
  }

  /* ---------------- per tick: furniture + foreground crops ---------------- */
  function furniture(g, f, env) {
    const s = spr(f.sprite);
    if (!s) return false;
    if (f.layer === 'emissive') return true; // lamp glows are drawn after the lightmap (emissive)
    blit(g, s, f.layer === 'object' ? frameFor(f, s, env) : 0, f.x - f.ax, f.y - f.ay);
    return true;
  }
  function foreground(g, f, crop, env) {
    const s = spr(f.sprite);
    if (!s) return false;
    blit(g, s, frameFor(f, s, env), f.x - f.ax, f.y - f.ay, crop);
    return true;
  }

  /* ---------------- night light: glows over the lightmap ---------------- */
  const TONE = { warm: [255, 178, 92], cool: [110, 170, 255], white: [200, 222, 255] };
  const glowCache = new Map();
  function glowCanvas(tone, r) {
    const k = `${tone}|${r}`;
    if (glowCache.has(k)) return glowCache.get(k);
    const c = document.createElement('canvas');
    c.width = c.height = r * 2;
    const x = c.getContext('2d');
    const [R, G, B] = TONE[tone] || TONE.warm;
    const gr = x.createRadialGradient(r, r, 0, r, r, r);
    gr.addColorStop(0, `rgba(${R},${G},${B},0.42)`);
    gr.addColorStop(0.35, `rgba(${R},${G},${B},0.2)`);
    gr.addColorStop(1, `rgba(${R},${G},${B},0)`);
    x.fillStyle = gr;
    x.fillRect(0, 0, r * 2, r * 2);
    glowCache.set(k, c);
    return c;
  }
  const PULSE = new Set(['street_lamp', 'lamp_post', 'lantern']);
  function emissive(g, env, L) {
    if (!atlas()) return false;
    if (!env || !env.night) return true;
    const t = clock(env);
    g.save();
    // 1) soft pools of light (additive): warm interiors, cool QA screens, lamp posts pulsing gently
    g.globalCompositeOperation = 'lighter';
    for (const l of L.lights) {
      const pulse = env.reduced || !PULSE.has(l.kind) ? 1 : 0.86 + 0.14 * Math.sin(t / 650 + l.x * 0.07);
      const r = Math.round(l.r * (l.kind === 'window_spill' ? 0.8 : 0.75));
      g.globalAlpha = (l.kind === 'pendant' ? 0.55 : 0.8) * pulse;
      g.drawImage(glowCanvas(l.tone, r), l.x - r, l.y - r);
    }
    // the moon's halo
    const moon = L.furniture.find((f) => f.sprite === 'moon');
    if (moon) {
      g.globalAlpha = 0.5;
      g.drawImage(glowCanvas('white', 30), moon.x - 30, moon.y - 30);
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    // 2) window light spilling onto the lawn under every lit window
    for (const l of L.lights) if (l.kind === 'window_spill') put(g, 'window_light_spill', l.x, l.y);
    // 3) lamp heads: the 4-frame glow sprite (pulses; held on frame 0 for reduced motion)
    const gs = spr('street_lamp_glow');
    for (const l of L.lights) {
      if (l.anim !== 'street_lamp_glow' || !gs) continue;
      const fr = env.reduced ? 0 : Math.floor((t / 1000) * gs.fps + (hash(`${l.x},${l.y}`) % gs.frames));
      blit(g, gs, fr, l.x - gs.ax, l.y - gs.ay);
    }
    // 4) desk lamps (emissive furniture pieces, 2 frames)
    for (const f of L.furniture) {
      if (f.layer !== 'emissive') continue;
      const s = spr(f.sprite);
      if (s) blit(g, s, env.reduced ? 0 : Math.floor((t / 1000) * (s.fps || 3) + (hash(f.id) % (s.frames || 1))), f.x - f.ax, f.y - f.ay);
    }
    // 5) fireflies drifting over the garden (still for reduced motion)
    const ff = spr('fireflies');
    if (ff) {
      for (const [i, p] of L.fireflies.entries()) {
        const dx = env.reduced ? 0 : 10 * Math.sin(t / 1900 + i * 1.7) + 4 * Math.sin(t / 700 + i);
        const dy = env.reduced ? 0 : 6 * Math.cos(t / 2300 + i * 2.3);
        const fr = env.reduced ? 0 : Math.floor(t / 200 + i) % ff.frames;
        blit(g, ff, fr, p.x + dx - ff.ax, p.y + dy - ff.ay);
      }
    }
    g.restore();
    return true;
  }

  O.WorldArt = { ready: () => !!atlas(), spr, put, blit, frameFor };
  if (O.World2) O.World2.art = { ground, floor, wall, door, furniture, foreground, emissive };
})();

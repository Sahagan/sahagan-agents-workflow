/* Agent Office — map camera math (pure, DOM-less: shared by office.js and test/camera.test.mjs).
 *
 * A camera is { S, cx, cy }: S = device px per world unit, (cx, cy) = the world point at the view centre.
 * A view is { w, h } in device px; a world is { W, H } in world units.
 * Screen (device px, relative to the canvas) = world × S + offset, where the offset is rounded to whole
 * device pixels so the nearest-neighbour blit of the office never lands between pixels (crisp sprites).
 */
(function (root) {
  'use strict';
  const MAX_ZOOM = 4; // × the "whole office" fit
  const FOLLOW_ZOOM = 2; // × fit when a cat is selected from a wider view
  const FOLLOW_TAU = 160; // ms: follow lerp time constant (~95% in 0.5 s)

  /** scale that shows the whole world inside the view (letterboxed) */
  const containScale = (view, world) => Math.max(1e-6, Math.min(view.w / world.W, view.h / world.H));
  /** scale that fills the view's height (narrow screens pan sideways at this scale) */
  const coverHeightScale = (view, world) => Math.max(1e-6, view.h / world.H);

  /** zoom limits: from "whole office" to MAX_ZOOM × that (never below the fit, never above 4×) */
  function limits(view, world, maxZoom) {
    const min = containScale(view, world);
    return { min, max: min * (maxZoom || MAX_ZOOM) };
  }
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const clampScale = (S, lim) => clamp(S, lim.min, lim.max);

  /** keep the view inside the office: a world axis smaller than the view is centred, a larger one is clamped.
   *  r19 `pad` { l, t, r, b } (device px, optional): a safe margin the view may scroll past the office edge — the map
   *  controls sit over the bottom-right corner, so a cat there can still be brought out from under them. */
  function clampCenter(cam, view, world, pad) {
    const half = (len) => len / 2 / cam.S;
    const p = pad || {};
    const axis = (c, viewLen, worldLen, lo, hi) => {
      const h = half(viewLen);
      if (worldLen * cam.S <= viewLen + 0.5) return worldLen / 2;
      return clamp(c, h - (lo || 0) / cam.S, worldLen - h + (hi || 0) / cam.S);
    };
    return { S: cam.S, cx: axis(cam.cx, view.w, world.W, p.l, p.r), cy: axis(cam.cy, view.h, world.H, p.t, p.b) };
  }

  /** whole-device-pixel translation for this camera (screen = world × S + offset) */
  function offset(cam, view) {
    return { x: Math.round(view.w / 2 - cam.cx * cam.S), y: Math.round(view.h / 2 - cam.cy * cam.S) };
  }
  function worldToScreen(cam, view, wx, wy) {
    const o = offset(cam, view);
    return { x: wx * cam.S + o.x, y: wy * cam.S + o.y };
  }
  function screenToWorld(cam, view, sx, sy) {
    const o = offset(cam, view);
    return { x: (sx - o.x) / cam.S, y: (sy - o.y) / cam.S };
  }
  /** the world rect currently on screen */
  function visibleWorld(cam, view) {
    const a = screenToWorld(cam, view, 0, 0);
    const b = screenToWorld(cam, view, view.w, view.h);
    return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
  }

  /** zoom to scale S2 keeping the world point under screen point (px, py) fixed, then clamp */
  function zoomAt(cam, S2, px, py, view, world, lim, pad) {
    const S = lim ? clampScale(S2, lim) : S2;
    const wx = cam.cx + (px - view.w / 2) / cam.S;
    const wy = cam.cy + (py - view.h / 2) / cam.S;
    const next = { S, cx: wx - (px - view.w / 2) / S, cy: wy - (py - view.h / 2) / S };
    return world ? clampCenter(next, view, world, pad) : next;
  }

  /** pan by a screen delta (device px; dragging right moves the view left) */
  function panBy(cam, dx, dy, view, world, pad) {
    return clampCenter({ S: cam.S, cx: cam.cx - dx / cam.S, cy: cam.cy - dy / cam.S }, view, world, pad);
  }

  /** the next crisp zoom step: whole sheet pixels per world unit (S a multiple of `unit`), within the limits.
   *  dir > 0 zooms in, dir < 0 zooms out; a limit that is itself fractional is still reachable. */
  function stepScale(S, dir, unit, lim) {
    const k = S / unit;
    const eps = 1e-3;
    let k2 = dir > 0 ? Math.floor(k + eps) + 1 : Math.ceil(k - eps) - 1;
    if (k2 < 1) k2 = dir > 0 ? 1 : 0;
    const S2 = k2 * unit;
    if (dir > 0) return S2 > lim.max ? lim.max : Math.max(S2, lim.min);
    return S2 < lim.min || k2 < 1 ? lim.min : Math.min(S2, lim.max);
  }
  /** snap to the nearest whole sheet-pixel scale when it is within `tol` (relative), inside the limits */
  function snapScale(S, unit, lim, tol) {
    const k = Math.round(S / unit);
    const S2 = k * unit;
    if (k >= 1 && Math.abs(S2 - S) / S <= (tol == null ? 0.12 : tol) && S2 >= lim.min - 1e-6 && S2 <= lim.max + 1e-6) return S2;
    return S;
  }
  const isZoomed = (cam, lim) => cam.S > lim.min * 1.001;
  /** can the view move along each axis at this scale? */
  const canPan = (cam, view, world) => ({ x: world.W * cam.S > view.w + 0.5, y: world.H * cam.S > view.h + 0.5 });

  /** the scale to use when a cat gets selected: at least ~2× fit (crisp), never zooming out */
  function followScale(cam, unit, lim) {
    const want = snapScale(lim.min * FOLLOW_ZOOM, unit, lim, 0.25);
    return Math.max(cam.S, clampScale(want, lim));
  }

  /** one follow frame: ease the camera toward target {S, cx, cy} (dt ms). Reduced motion snaps. */
  function followStep(cam, target, dt, reduced, tau) {
    if (reduced) return { S: target.S, cx: target.cx, cy: target.cy };
    const a = 1 - Math.exp(-Math.max(0, dt) / (tau || FOLLOW_TAU));
    const lerp = (p, q) => p + (q - p) * a;
    // scale eases in log space so zooming feels even at every level
    const S = Math.exp(lerp(Math.log(cam.S), Math.log(target.S)));
    const done = (p, q, e) => Math.abs(p - q) < e;
    const out = { S, cx: lerp(cam.cx, target.cx), cy: lerp(cam.cy, target.cy) };
    if (done(out.S, target.S, target.S * 0.002)) out.S = target.S;
    if (done(out.cx, target.cx, 0.05)) out.cx = target.cx;
    if (done(out.cy, target.cy, 0.05)) out.cy = target.cy;
    return out;
  }
  const same = (a, b) => !!a && !!b && a.S === b.S && a.cx === b.cx && a.cy === b.cy;

  const api = {
    MAX_ZOOM, FOLLOW_ZOOM, FOLLOW_TAU,
    containScale, coverHeightScale, limits, clampScale, clampCenter, offset, worldToScreen, screenToWorld, visibleWorld,
    zoomAt, panBy, stepScale, snapScale, isZoomed, canPan, followScale, followStep, same,
  };
  if (root) (root.Office = root.Office || {}).Camera = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);

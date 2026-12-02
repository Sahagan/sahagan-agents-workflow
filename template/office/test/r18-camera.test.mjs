// r18: the office map camera (zoom / pan / follow a cat). web/camera.js is pure math shared with office.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = process.env.OFFICE_WEB || fileURLToPath(new URL('../web', import.meta.url));
const require = createRequire(import.meta.url);
const C = require(path.join(WEB, 'camera.js'));

const world = { W: 384, H: 208 };
const view = { w: 1536, h: 900 }; // device px (768×450 css at dpr 2)
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} ≈ ${b}`);

test('fit: the whole office fits the view; limits run from fit to 4× fit', () => {
  const s = C.containScale(view, world);
  near(s, 4); // width-bound: 1536 / 384
  assert.ok(world.H * s <= view.h);
  const lim = C.limits(view, world);
  near(lim.min, 4);
  near(lim.max, 16);
  near(C.clampScale(1, lim), 4);
  near(C.clampScale(99, lim), 16);
  // a tall narrow view is height-bound by the width; cover-height fills it
  const phone = { w: 702, h: 666 };
  near(C.containScale(phone, world), 702 / 384);
  near(C.coverHeightScale(phone, world), 666 / 208);
});

test('clamp: the view never leaves the office; a smaller-than-view axis is centred', () => {
  const lim = C.limits(view, world);
  // at fit the office is narrower in height than the view → centred on both axes
  const fit = C.clampCenter({ S: lim.min, cx: 10, cy: 999 }, view, world);
  near(fit.cx, 192);
  near(fit.cy, 104);
  // zoomed 2×: half view = 1536/2/8 = 96 units wide, 900/2/8 = 56.25 tall
  const z = C.clampCenter({ S: 8, cx: -50, cy: 500 }, view, world);
  near(z.cx, 96);
  near(z.cy, 208 - 56.25);
  const mid = C.clampCenter({ S: 8, cx: 200, cy: 100 }, view, world);
  near(mid.cx, 200);
  near(mid.cy, 100);
  assert.deepEqual(C.canPan(mid, view, world), { x: true, y: true });
  assert.deepEqual(C.canPan(fit, view, world), { x: false, y: false });
});

test('world ↔ screen round-trips, with a whole-device-pixel offset (crisp blit)', () => {
  const cam = { S: 8, cx: 123.37, cy: 77.1 };
  const o = C.offset(cam, view);
  assert.equal(o.x, Math.round(o.x));
  assert.equal(o.y, Math.round(o.y));
  for (const [x, y] of [[0, 0], [123.37, 77.1], [384, 208], [10.5, 200.25]]) {
    const s = C.worldToScreen(cam, view, x, y);
    const w = C.screenToWorld(cam, view, s.x, s.y);
    near(w.x, x, 1e-9);
    near(w.y, y, 1e-9);
  }
  // the camera centre lands within half a device pixel of the view centre
  const c = C.worldToScreen(cam, view, cam.cx, cam.cy);
  assert.ok(Math.abs(c.x - view.w / 2) <= 0.5 && Math.abs(c.y - view.h / 2) <= 0.5);
  const v = C.visibleWorld(cam, view);
  near(v.x1 - v.x0, view.w / 8);
  near(v.y1 - v.y0, view.h / 8);
});

test('zoom to point: the world point under the cursor stays under the cursor', () => {
  const lim = C.limits(view, world);
  const cam = { S: 8, cx: 200, cy: 100 };
  const px = 1200;
  const py = 300;
  const before = C.screenToWorld(cam, view, px, py);
  const z = C.zoomAt(cam, 12, px, py, view, null, lim); // unclamped centre
  const after = C.screenToWorld(z, view, px, py);
  near(after.x, before.x, 0.2); // ≤ one rounded device pixel / S
  near(after.y, before.y, 0.2);
  near(z.S, 12);
  // the scale is clamped to the limits, and the centre to the office
  const big = C.zoomAt(cam, 999, 0, 0, view, world, lim);
  near(big.S, 16);
  assert.ok(big.cx >= view.w / 2 / 16 - 1e-9);
  const out = C.zoomAt(cam, 0.1, px, py, view, world, lim);
  near(out.S, 4);
  near(out.cx, 192);
});

test('pan: dragging right moves the view left, clamped at the office edge', () => {
  const cam = { S: 8, cx: 200, cy: 100 };
  const p = C.panBy(cam, 80, -40, view, world);
  near(p.cx, 190);
  near(p.cy, 105);
  const edge = C.panBy(cam, 1e6, 0, view, world);
  near(edge.cx, 96);
});

test('crisp zoom steps: whole sheet pixels per unit (multiples of 2), clamped to the limits', () => {
  const lim = { min: 3.6, max: 14.4 }; // a fractional fit
  assert.equal(C.stepScale(3.6, 1, 2, lim), 4);
  assert.equal(C.stepScale(4, 1, 2, lim), 6);
  assert.equal(C.stepScale(12, 1, 2, lim), 14);
  near(C.stepScale(14, 1, 2, lim), 14.4); // the max itself is reachable
  assert.equal(C.stepScale(14.4, -1, 2, lim), 14);
  assert.equal(C.stepScale(6, -1, 2, lim), 4);
  near(C.stepScale(4, -1, 2, lim), 3.6); // back to fit
  // snapping settles a wheel / pinch on a crisp scale only when close
  assert.equal(C.snapScale(7.7, 2, lim), 8);
  assert.equal(C.snapScale(7, 2, lim, 0.05), 7);
  assert.equal(C.isZoomed({ S: 3.6 }, lim), false);
  assert.equal(C.isZoomed({ S: 4 }, lim), true);
});

test('follow: selecting zooms to ~2× fit (never out); the lerp eases and converges; reduced motion snaps', () => {
  const lim = { min: 4, max: 16 };
  assert.equal(C.followScale({ S: 4 }, 2, lim), 8);
  assert.equal(C.followScale({ S: 12 }, 2, lim), 12); // already closer: keep it
  const target = { S: 8, cx: 300, cy: 150 };
  let cam = { S: 4, cx: 192, cy: 104 };
  const d0 = Math.abs(target.cx - cam.cx);
  const one = C.followStep(cam, target, 16, false);
  assert.ok(one.cx > cam.cx && one.cx < target.cx, 'moves part of the way');
  assert.ok(one.S > 4 && one.S < 8);
  // frame-rate independent: two 8 ms steps ≈ one 16 ms step
  const two = C.followStep(C.followStep(cam, target, 8, false), target, 8, false);
  near(two.cx, one.cx, 1e-9);
  for (let i = 0; i < 120; i++) cam = C.followStep(cam, target, 16, false); // ~2 s
  assert.ok(C.same(cam, target), 'converges exactly (snaps when within epsilon)');
  assert.ok(Math.abs(C.followStep({ S: 4, cx: 192, cy: 104 }, target, 500, false).cx - target.cx) < d0 * 0.1, '~95% in half a second');
  assert.deepEqual(C.followStep({ S: 4, cx: 0, cy: 0 }, target, 1, true), target);
});

test('wiring: camera.js loads before office.js; the map controls carry TH/EN labels', () => {
  const html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
  assert.match(html, /<script src="camera\.js"><\/script>[\s\S]*<script src="office\.js"><\/script>/);
  for (const id of ['mapZoomIn', 'mapZoomOut', 'mapFit', 'mapFollowStop']) {
    assert.match(html, new RegExp(`id="${id}"[^>]*aria-label="[^"]+"`), `${id} has an aria-label`);
  }
  const office = fs.readFileSync(path.join(WEB, 'office.js'), 'utf8');
  assert.match(office, /function composite\(t\)/, 'the camera is applied in one place');
  assert.doesNotMatch(office, /scrollLeft/, 'no more frame scrolling: the camera pans');
  const i18n = fs.readFileSync(path.join(WEB, 'i18n.js'), 'utf8');
  for (const k of ['map.zoomIn', 'map.zoomOut', 'map.fit', 'map.following', 'map.chat', 'map.unfollow']) {
    assert.equal(i18n.split(`'${k}':`).length - 1, 2, `${k} in TH and EN`);
  }
});

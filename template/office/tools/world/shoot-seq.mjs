/* v1.9.2 — frame-sequence proofs of the REAL office page (index.html?mock=1 over HTTP, headless Chrome via CDP).
 *
 *   node tools/world/shoot-seq.mjs <outDir> [angpao,city,door]
 *
 * Writes (crisp crops straight from the world buffer, O.Scene.debugSnapshot):
 *   ANGPAO-TYPING-{0..4}.png   อั่งเปา at his boss desk over ~1 s (the v1.8 front typing loop)
 *   CITY-DAY-{0..3}.png / CITY-NIGHT-{0..3}.png   the city through the windows, ~1.4 s apart
 *   DOOR-{0..n}.png            the entrance elevator: closed → opening → open + cat stepping out → closing → closed
 *   *-STRIP.png                each sequence side by side (one image to review)
 * Prints the pixel change between consecutive frames so motion is measurable, not just visible. */
import path from 'node:path';
import fs from 'node:fs';
import { openPage, saveDataUrl, sleep } from './cdp-page.mjs';

const outDir = path.resolve(process.argv[2] || 'tools/sprites/world/v19/review9');
const which = new Set((process.argv[3] || 'angpao,city,door').split(','));
fs.mkdirSync(outDir, { recursive: true });

const snap = (p, r, k) => p.evaluate(`Office.Scene.debugSnapshot(${r.join(',')}, ${k})`);

/** count the pixels that differ between two PNG data URLs (in the page: decode both, compare) */
const diffExpr = (a, b) => `(async () => {
  const load = (u) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = u; });
  const [x, y] = await Promise.all([load(${JSON.stringify(a)}), load(${JSON.stringify(b)})]);
  const c = document.createElement('canvas'); c.width = x.width; c.height = x.height;
  const g = c.getContext('2d'); g.drawImage(x, 0, 0); const A = g.getImageData(0, 0, c.width, c.height).data;
  g.clearRect(0, 0, c.width, c.height); g.drawImage(y, 0, 0); const B = g.getImageData(0, 0, c.width, c.height).data;
  let n = 0; for (let i = 0; i < A.length; i += 4) if (A[i] !== B[i] || A[i + 1] !== B[i + 1] || A[i + 2] !== B[i + 2]) n++;
  return n;
})()`;

/** stitch frames side by side (in the page) and save as one review strip */
async function strip(p, urls, file) {
  const url = await p.evaluate(`(async () => {
    const us = ${JSON.stringify(urls)};
    const ims = await Promise.all(us.map((u) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.src = u; })));
    const gap = 8, w = ims.reduce((s, i) => s + i.width + gap, -gap), h = Math.max(...ims.map((i) => i.height));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); g.fillStyle = '#151d2b'; g.fillRect(0, 0, w, h); g.imageSmoothingEnabled = false;
    let x = 0; for (const i of ims) { g.drawImage(i, x, 0); x += i.width + gap; }
    return c.toDataURL('image/png');
  })()`);
  saveDataUrl(url, path.join(outDir, file));
}

async function waitFor(p, expr, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      if (await p.evaluate(expr)) return true;
    } catch {
      /* the page is still loading */
    }
    await sleep(100);
  }
  return false;
}

if (which.has('angpao')) {
  const p = await openPage('?mock=1&scene=crowd&world=hm&theme=light&lang=en');
  await waitFor(p, `Object.values(Office.Scene.debugCats()).some((c) => c.loc === 'of01' && !c.walking)`);
  await sleep(1500);
  const cat = await p.evaluate(`Object.values(Office.Scene.debugCats()).find((c) => c.loc === 'of01')`);
  console.log('angpao at of01:', JSON.stringify(cat));
  const urls = [];
  for (let i = 0; i < 5; i++) {
    const u = await snap(p, [112, 64, 72, 58], 4);
    urls.push(u);
    saveDataUrl(u, path.join(outDir, `ANGPAO-TYPING-${i}.png`));
    await sleep(220);
  }
  for (let i = 1; i < urls.length; i++) console.log(`  ANGPAO-TYPING ${i - 1}→${i}: ${await p.evaluate(diffExpr(urls[i - 1], urls[i]))} px changed`);
  await strip(p, urls, 'ANGPAO-TYPING-STRIP.png');
  await p.close();
}

if (which.has('city')) {
  for (const [theme, tag] of [['light', 'DAY'], ['dark', 'NIGHT']]) {
    const p = await openPage(`?mock=1&scene=crowd&world=hm&theme=${theme}&lang=en`);
    await waitFor(p, 'window.Office && Office.Scene && Office.Scene.debugCamera()');
    await sleep(5000);
    const urls = [];
    for (let i = 0; i < 4; i++) {
      const u = await snap(p, [76, 0, 760, 92], 1);
      urls.push(u);
      saveDataUrl(u, path.join(outDir, `CITY-${tag}-${i}.png`));
      await sleep(1400);
    }
    for (let i = 1; i < urls.length; i++) console.log(`  CITY-${tag} ${i - 1}→${i}: ${await p.evaluate(diffExpr(urls[i - 1], urls[i]))} px changed`);
    // reduced motion: the still frame — two snapshots apart in time must be identical
    await p.evaluate('Office.Scene.setReducedMotion(true)');
    await sleep(600);
    const r0 = await snap(p, [76, 0, 760, 92], 1);
    await sleep(1500);
    const r1 = await snap(p, [76, 0, 760, 92], 1);
    console.log(`  CITY-${tag} reduced-motion still: ${await p.evaluate(diffExpr(r0, r1))} px changed`);
    await p.close();
  }
}

if (which.has('door')) {
  // the default mock story: an empty office → อั่งเปา and the team walk in through the entrance elevator
  const p = await openPage('?mock=1&world=hm&theme=light&lang=en&mockNap=3000');
  await waitFor(p, 'window.Office && Office.Scene && Office.Scene.debugDoor()');
  await sleep(2500); // the baked layers + door sheets are in: the first recorded frame is the closed door
  const rect = [388, 340, 120, 92];
  const seen = [];
  let last = '';
  const t0 = Date.now();
  // record until a departure has gone through the doors (a cat count drop) and they closed again
  const exitDone = () => {
    const i = seen.findIndex((s, k) => k > 0 && s.n < seen[k - 1].n);
    return i > 0 && seen.slice(i).some((s) => s.door.state === 'closed');
  };
  while (Date.now() - t0 < 100000 && !exitDone()) {
    // one evaluate = one consistent moment: the door state, the cats by the door and the world buffer together
    const r = await p.evaluate(`(() => {
      const d = Office.Scene.debugDoor();
      const near = Object.values(Office.Scene.debugCats()).filter((c) => Math.abs(c.x - 448) < 30 && c.y > 330)
        .map((c) => c.role + '@' + c.y).join(' ');
      const n = Object.keys(Office.Scene.debugCats()).length;
      return { d, near, n, url: Office.Scene.debugSnapshot(${rect.join(',')}, 4) };
    })()`);
    const key = JSON.stringify(r.d) + '|' + r.near;
    if (key !== last) {
      last = key;
      seen.push({ t: Date.now() - t0, door: r.d, near: r.near, n: r.n, url: r.url });
    }
    await sleep(25);
  }
  console.log('door timeline (door state · cats near the door · cats in the office):');
  for (const s of seen) console.log(`  +${String(s.t).padStart(6)} ms  ${s.door.state.padEnd(8)} f${s.door.frame}  n=${s.n}  ${s.near}`);
  // the first arrival cycle: closed → … → open → (cat out) → … → closed
  const start = Math.max(0, seen.findIndex((s) => s.door.state === 'opening') - 1);
  let end = seen.findIndex((s, i) => i > start + 1 && s.door.state === 'closed');
  if (end < 0) end = seen.length - 1;
  // keep every door frame change, and every 5th step of the cat walking out while the doors are held open
  let k = 0;
  const cyc = seen.slice(start, end + 1).filter((s, i, arr) => {
    if (s.door.state !== 'open' || !arr[i - 1] || arr[i - 1].door.state !== 'open') return true;
    return ++k % 5 === 0;
  });
  cyc.forEach((s, i) => saveDataUrl(s.url, path.join(outDir, `DOOR-${i}.png`)));
  await strip(p, cyc.map((s) => s.url), 'DOOR-STRIP.png');
  console.log(`  saved DOOR-0..${cyc.length - 1}`);
  // the first departure: closed → opening (the leaving cat on its last steps) → open → it walks in → closing → closed
  const gone = seen.findIndex((s, k) => k > 0 && s.n < seen[k - 1].n);
  if (gone > 0) {
    let a = gone;
    while (a > 0 && seen[a].door.state !== 'closed') a--;
    let b = seen.findIndex((s, k) => k > gone && s.door.state === 'closed');
    if (b < 0) b = seen.length - 1;
    let j = 0;
    const ex = seen.slice(a, b + 1).filter((s, i, arr) => {
      if (s.door.state !== 'open' || !arr[i - 1] || arr[i - 1].door.state !== 'open') return true;
      return ++j % 4 === 0 || (arr[i + 1] && arr[i + 1].n < s.n);
    });
    ex.forEach((s, i) => saveDataUrl(s.url, path.join(outDir, `DOOR-EXIT-${i}.png`)));
    await strip(p, ex.map((s) => s.url), 'DOOR-EXIT-STRIP.png');
    console.log(`  saved DOOR-EXIT-0..${ex.length - 1}`);
  } else console.log('  no departure within the window');
  await p.close();
}
process.exit(0);

/* CORE-21c — proofs of the Task map tab on the REAL office page (index.html?mock=1 over HTTP, headless Chrome via CDP).
 *
 *   node tools/world/shoot-taskmap.mjs <outDir> [shotName,shotName,…|all]
 *   node tools/world/shoot-taskmap.mjs <outDir> perf        # render timing at 600 tasks (map / list / timeline / scroll)
 *   node tools/world/shoot-taskmap.mjs <outDir> layout      # 1300 tasks / 250 lanes at 1440x900 + 1280x720, TH + EN: the map area must be >= 50% of the window, lanes in one row
 *
 * Every shot opens ?mock=1&tab=taskmap&tmNow=2026-12-12T12:00 (a pinned clock → the same picture every time), sets up
 * the view with the page's own test hooks (tmFull=1 opens the full-screen view, sel=<id> selects a task, tm* params) and saves a PNG of the whole window. Page errors are
 * collected (Runtime.exceptionThrown) and printed — a shot with a console error is a failed shot. */
import path from 'node:path';
import fs from 'node:fs';
import { openPage, saveDataUrl, sleep } from './cdp-page.mjs';

const outDir = path.resolve(process.argv[2] || 'tools/sprites/world/v19/review12');
const which = (process.argv[3] || 'all').split(',');
fs.mkdirSync(outDir, { recursive: true });
const NOW = 'tmNow=2026-12-12T12:00';
const base = (lang, theme, extra) => `?mock=1&scene=crowd&world=hm&tab=taskmap&${NOW}&lang=${lang}&theme=${theme}${extra ? '&' + extra : ''}`;

const FW = 1840;
const FH = 920;
const SHOTS = {
  // the MINIMAL tab in the right panel (counts · top open · lanes · Expand)
  'compact-minimal-th-dark': { q: base('th', 'dark'), w: 1440, h: 900 },
  'compact-minimal-en-light': { q: base('en', 'light'), w: 1440, h: 900 },
  'compact-minimal-states-en-dark': { q: base('en', 'dark', 'tmState=empty'), w: 1440, h: 700 },
  'compact-minimal-loading-th-dark': { q: base('th', 'dark', 'tmState=loading'), w: 1440, h: 700 },
  'compact-minimal-error-en-light': { q: base('en', 'light', 'tmState=error'), w: 1440, h: 700 },
  // the ONE full-screen view (whole window)
  'full-map-en-dark': { q: base('en', 'dark', 'tmFull=1&sel=CORE-15b'), w: FW, h: FH },
  'full-map-en-light': { q: base('en', 'light', 'tmFull=1&sel=CORE-05c'), w: FW, h: FH },
  'full-map-th-dark': { q: base('th', 'dark', 'tmFull=1&sel=CORE-15b'), w: FW, h: FH },
  'full-map-zoom60-en-dark': { q: base('en', 'dark', 'tmFull=1&tmz=0.6'), w: FW, h: FH },
  'full-timeline-year-en-dark': { q: base('en', 'dark', 'tmFull=1&tmview=timeline&tmzoom=year&sel=CORE-05c'), w: FW, h: FH },
  'full-timeline-month-th-dark': { q: base('th', 'dark', 'tmFull=1&tmview=timeline&tmzoom=month&sel=CORE-15b&tmlane=CORE'), w: FW, h: FH },
  'full-list-th-light': { q: base('th', 'light', 'tmFull=1&tmview=list&sel=APP-10c'), w: FW, h: FH },
  'full-calendar-en-dark': { q: base('en', 'dark', 'tmFull=1&tmrange=2026-09-01..2026-11-30&tmcal=1'), w: FW, h: FH },
  'full-calendar-th-light': { q: base('th', 'light', 'tmFull=1&tmcal=1'), w: FW, h: FH, after: `document.querySelector('.cal-title').click()` },
  'full-detail-handover-th-dark': { q: base('th', 'dark', 'tmFull=1&sel=CORE-21c'), w: FW, h: FH },
  'full-detail-longrunning-en-light': { q: base('en', 'light', 'tmFull=1&sel=CORE-05c'), w: FW, h: FH },
  'full-priority-filter-en-dark': { q: base('en', 'dark', 'tmFull=1&tmprio=P0,P1&sel=CORE-21'), w: FW, h: FH },
  'full-filtered-range-th-dark': { q: base('th', 'dark', 'tmFull=1&tmrange=2026-01-01..2026-03-31'), w: FW, h: FH },
  'full-tablet-th-light': { q: base('th', 'light', 'tmFull=1&sel=CORE-21c'), w: 768, h: 1100 },
  'full-phone-th-dark': { q: base('th', 'dark', 'tmFull=1&tmview=timeline&tmzoom=quarter'), w: 390, h: 844 },
  // v2.0.1: 1300 tasks over 250 lanes (a real busy workspace) — one lane row, today by default, the lane picker
  'full-biglanes-th-dark': { q: base('th', 'dark', 'tmFull=1&tmN=1300&tmLanes=250'), w: 1440, h: 900 },
  'full-biglanes-en-dark': { q: base('en', 'dark', 'tmFull=1&tmN=1300&tmLanes=250'), w: 1280, h: 720 },
  'full-biglanes-anytime-th-dark': { q: base('th', 'dark', 'tmFull=1&tmN=1300&tmLanes=250&tmrange=any'), w: 1440, h: 900 },
  'full-lanepicker-th-dark': { q: base('th', 'dark', 'tmFull=1&tmN=1300&tmLanes=250&tmlanes=1'), w: 1440, h: 900 },
  'full-lanepicker-en-light': { q: base('en', 'light', 'tmFull=1&tmN=1300&tmLanes=250&tmlanes=1&tmlane=OFFICE,UI'), w: 1280, h: 720 },
  'full-today-default-en-dark': { q: base('en', 'dark', 'tmFull=1'), w: FW, h: FH },
  'full-today-empty-th-dark': { q: base('th', 'dark', 'tmFull=1&tmq=zzz-no-such-task'), w: 1440, h: 900 },
  'compact-minimal-biglanes-th-dark': { q: base('th', 'dark', 'tmN=1300&tmLanes=250'), w: 1440, h: 900 },
  'phone-minimal-th-dark': { q: base('th', 'dark'), w: 390, h: 900, after: `document.getElementById('panel-taskmap').scrollIntoView()` },
};

async function errorsOf(p) {
  return p.evaluate('JSON.stringify(window.__tmErr || [])');
}
async function open(q, w, h) {
  const p = await openPage('?about', { width: w, height: h });
  await p.send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__tmErr=[];window.addEventListener("error",e=>__tmErr.push(String(e.message)+" @"+String(e.filename).split("/").pop()+":"+e.lineno));window.addEventListener("unhandledrejection",e=>__tmErr.push("rej "+String(e.reason&&e.reason.message||e.reason)));' });
  await p.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const loc = await p.evaluate('location.href');
  await p.send('Page.navigate', { url: loc.split('?')[0] + q });
  return p;
}
async function ready(p) {
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    try {
      if (await p.evaluate(`!!(window.Office && Office.TaskMap && Office.TaskMap.debug && Office.TaskMap.debug.S.data) || (${JSON.stringify(1)} && document.querySelector('.tm-state,.tm-skel'))`)) break;
    } catch { /* loading */ }
  }
  await sleep(1700);
}
async function shot(p, name) {
  const r = await p.send('Page.captureScreenshot', { format: 'png' });
  saveDataUrl('data:image/png;base64,' + r.result.data, path.join(outDir, name + '.png'));
}

if (which[0] === 'perf') {
  const p = await open('?mock=1&tab=taskmap&' + NOW + '&tmN=600&lang=th&theme=dark', 1840, 920);
  await ready(p);
  const out = await p.evaluate(`(async () => {
    const O = Office, D = O.TaskMap.debug, S = D.S;
    const raf = () => new Promise((r) => requestAnimationFrame(() => r()));
    const t = (fn) => { const a = performance.now(); fn(); return +(performance.now() - a).toFixed(1); };
    const med = (a) => +a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)].toFixed(2);
    const res = { tasks: S.data.tasks.length };
    document.querySelector('#tab-taskmap').click();
    document.querySelector('[data-act="expand"]').click();
    await raf(); await new Promise((r) => setTimeout(r, 300));
    // show everything: reveal every lane's old completed trees, so all 600 tasks are rows
    for (const l of D.M.info.lanes) S.showOld.add(l.key);
    res.model = []; for (let i = 0; i < 5; i++) res.model.push(t(() => D.recompute()));
    res.rows = D.M.rows.length; res.taskRows = D.M.shown;
    for (const v of ['map', 'list', 'timeline']) {
      D.setView(v); await raf(); await new Promise((r) => setTimeout(r, 200));
      const cold = []; for (let i = 0; i < 4; i++) cold.push(t(() => D.cold()));
      await raf();
      const h = D.hosts.find((x) => x.expanded);
      const cv = h.canvas; const max = cv.scrollHeight - cv.clientHeight;
      // the cost of one scroll step = the synchronous paint (what the rAF callback does), measured directly
      const paints = [];
      for (let y = 0; y <= max; y += Math.max(40, max / 150)) { cv.scrollTop = y; paints.push(t(() => D.paint(h))); }
      // and the real frame cadence while scrolling (rAF to rAF)
      const frames = []; let last = performance.now();
      for (let y = 0; y <= max; y += Math.max(40, max / 150)) { cv.scrollTop = y; await raf(); const n = performance.now(); frames.push(n - last); last = n; }
      res[v] = { coldRenderMs: cold, paintMedianMs: med(paints), paintMaxMs: +Math.max(...paints).toFixed(1), steps: paints.length, frameMedianMs: med(frames), frameP95Ms: +frames.slice().sort((a, b) => a - b)[Math.floor(frames.length * 0.95)].toFixed(1), mountedEls: h.nodeEls.size, domNodesInOverlay: document.querySelectorAll('#tmEx *').length, scrollHeight: cv.scrollHeight, scrollWidth: cv.scrollWidth };
    }
    res.filterMs = t(() => { S.q = 'CORE'; D.refilter(); D.renderAll(); });
    S.q = ''; D.refilter();
    res.errors = window.__tmErr;
    return JSON.stringify(res, null, 1);
  })()`);
  console.log(out);
  await shot(p, 'perf-600-timeline');
  await p.close();
  process.exit(0);
}

if (which[0] === 'layout') {
  let fail = 0;
  for (const [w, h] of [[1440, 900], [1280, 720]]) for (const lang of ['th', 'en']) {
    const p = await open(base(lang, 'dark', 'tmFull=1&tmN=1300&tmLanes=250'), w, h);
    await ready(p);
    const m = JSON.parse(await p.evaluate(`JSON.stringify((() => {
      const r = (sel) => { const n = document.querySelector(sel); if (!n) return null; const b = n.getBoundingClientRect(); return { top: Math.round(b.top), h: Math.round(b.height), w: Math.round(b.width) }; };
      const lanes = document.querySelector('#tmExMain [data-slot="lanes"]');
      const chips = lanes ? [...lanes.children].filter((c) => !c.hidden) : [];
      const tops = new Set(chips.map((c) => Math.round(c.getBoundingClientRect().top)));
      return { vh: innerHeight, vw: innerWidth, body: r('#tmExMain [data-slot="body"]'), bars: r('#tmExMain .tm-bars'), lanebar: r('#tmExMain [data-slot="lanebar"]'), laneBtn: (document.querySelector('#tmExMain [data-slot="laneBtn"]') || {}).textContent, chips: chips.length, chipRows: tops.size, chip: chips.map((c) => c.dataset.lane), docOverflow: document.documentElement.scrollWidth > innerWidth, sum: (document.querySelector('#tmExMain [data-slot="sum"]') || {}).textContent, tasks: Office.TaskMap.debug.S.data.tasks.length, lanesN: Office.TaskMap.debug.M.info.lanes.length, rowsShown: Office.TaskMap.debug.M.shown, errors: window.__tmErr };
    })())`));
    const ok = m.body && m.body.h >= m.vh * 0.5 && m.chipRows <= 1 && m.lanebar && m.lanebar.h < 60 && !(m.errors || []).length;
    if (!ok) fail++;
    console.log(ok ? 'ok  ' : 'FAIL', w + 'x' + h, lang, JSON.stringify(m));
    await shot(p, `layout-${w}x${h}-${lang}`);
    await p.close();
  }
  process.exit(fail ? 1 : 0);
}

const names = which[0] === 'all' ? Object.keys(SHOTS) : which;
let bad = 0;
for (const name of names) {
  const s = SHOTS[name];
  if (!s) { console.log('unknown shot', name); continue; }
  const p = await open(s.q, s.w, s.h);
  await ready(p);
  if (s.after) { await p.evaluate(s.after); await sleep(300); }
  await shot(p, name);
  const errs = JSON.parse(await errorsOf(p));
  if (errs.length) bad++;
  console.log(errs.length ? 'ERR ' : 'ok  ', name, errs.join(' | '));
  await p.close();
}
process.exit(bad ? 1 : 0);

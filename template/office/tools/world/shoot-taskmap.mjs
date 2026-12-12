/* CORE-21c — proofs of the Task map tab on the REAL office page (index.html?mock=1 over HTTP, headless Chrome via CDP).
 *
 *   node tools/world/shoot-taskmap.mjs <outDir> [shotName,shotName,…|all]
 *   node tools/world/shoot-taskmap.mjs <outDir> perf        # render timing at 600 tasks (map / list / timeline / scroll)
 *
 * Every shot opens ?mock=1&tab=taskmap&tmNow=2026-12-12T12:00 (a pinned clock → the same picture every time), sets up
 * the view with the page's own test hooks (tm* query params) and saves a PNG of the whole window. Page errors are
 * collected (Runtime.exceptionThrown) and printed — a shot with a console error is a failed shot. */
import path from 'node:path';
import fs from 'node:fs';
import { openPage, saveDataUrl, sleep } from './cdp-page.mjs';

const outDir = path.resolve(process.argv[2] || 'tools/sprites/world/v19/review11');
const which = (process.argv[3] || 'all').split(',');
fs.mkdirSync(outDir, { recursive: true });
const NOW = 'tmNow=2026-12-12T12:00';
const base = (lang, theme, extra) => `?mock=1&tab=taskmap&${NOW}&lang=${lang}&theme=${theme}${extra ? '&' + extra : ''}`;

const SHOTS = {
  'compact-map-th-dark': { q: base('th', 'dark', 'tmsel=CORE-21c'), w: 1440, h: 900 },
  'compact-map-en-light': { q: base('en', 'light', 'tmsel=CORE-21c'), w: 1440, h: 900 },
  'compact-detail-handover-th-dark': { q: base('th', 'dark', 'tmsel=CORE-21c&tmdetail=1'), w: 1440, h: 1500 },
  'compact-detail-longrunning-en-dark': { q: base('en', 'dark', 'tmsel=CORE-05c&tmdetail=1'), w: 1440, h: 1500 },
  'priority-filter-full-en-dark': { q: base('en', 'dark', 'tmfull=1&tmprio=P0,P1&tmsel=CORE-21'), w: 1840, h: 920 },
  'compact-list-th-dark': { q: base('th', 'dark', 'tmview=list&tmsel=APP-10c'), w: 1440, h: 900 },
  'compact-lanes-th-light': { q: base('th', 'light', 'tmlane=CORE,APP'), w: 1440, h: 900 },
  'full-map-th-dark': { q: base('th', 'dark', 'tmfull=1&tmsel=CORE-15b'), w: 1840, h: 920 },
  'full-map-en-light': { q: base('en', 'light', 'tmfull=1&tmsel=CORE-05c'), w: 1840, h: 920 },
  'full-timeline-month-th-dark': { q: base('th', 'dark', 'tmfull=1&tmview=timeline&tmzoom=month&tmsel=CORE-15b&tmlane=CORE'), w: 1840, h: 920 },
  'full-timeline-year-en-dark': { q: base('en', 'dark', 'tmfull=1&tmview=timeline&tmzoom=year&tmsel=CORE-05c'), w: 1840, h: 920 },
  'full-timeline-year-th-light': { q: base('th', 'light', 'tmfull=1&tmview=timeline&tmzoom=year&tmsel=APP-10d'), w: 1840, h: 920 },
  'compact-timeline-quarter-th-dark': { q: base('th', 'dark', 'tmview=timeline&tmzoom=quarter'), w: 1440, h: 900 },
  'compact-timeline-week-en-dark': { q: base('en', 'dark', 'tmview=timeline&tmzoom=week&tmrange=2026-12-05..2026-12-12'), w: 1440, h: 900 },
  'calendar-range-th-dark': { q: base('th', 'dark', 'tmrange=2026-09-01..2026-11-30&tmcal=1'), w: 1440, h: 900 },
  'calendar-range-en-light': { q: base('en', 'light', 'tmrange=2026-09-01..2026-11-30&tmcal=1'), w: 1440, h: 900 },
  'calendar-months-th-dark': { q: base('th', 'dark', 'tmcal=1'), w: 1440, h: 900, after: `document.querySelector('.cal-title').click()` },
  'filtered-range-full-th-dark': { q: base('th', 'dark', 'tmfull=1&tmrange=2026-01-01..2026-03-31'), w: 1840, h: 920 },
  'states-empty-th-dark': { q: base('th', 'dark', 'tmState=empty'), w: 1440, h: 700 },
  'states-error-en-light': { q: base('en', 'light', 'tmState=error'), w: 1440, h: 700 },
  'states-loading-th-dark': { q: base('th', 'dark', 'tmState=loading'), w: 1440, h: 700 },
  'tablet-th-light': { q: base('th', 'light', 'tmsel=CORE-21c'), w: 768, h: 1100, after: `document.getElementById('panel-taskmap').scrollIntoView()` },
  'phone-full-th-dark': { q: base('th', 'dark', 'tmfull=1&tmview=timeline&tmzoom=quarter'), w: 390, h: 844 },
  'phone-th-dark': { q: base('th', 'dark', 'tmview=list'), w: 390, h: 900, after: `document.getElementById('panel-taskmap').scrollIntoView()` },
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

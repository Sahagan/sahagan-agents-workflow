/* v1.9.2 — a tiny Chrome DevTools-Protocol driver for the frame-sequence proofs (no puppeteer).
 *
 * Starts the built-in static server over office/web, launches headless Chrome with a remote-debugging port,
 * opens one page and hands back { evaluate(expr), sleep(ms), close() }. Node ≥ 22 (global WebSocket).
 * Used by tools/world/shoot-seq.mjs; the page's own QA hooks (O.Scene.debugSnapshot / debugCats …) do the rest. */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const WEB = fileURLToPath(new URL('../../web', import.meta.url));
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.css': 'text/css', '.ttf': 'font/ttf', '.svg': 'image/svg+xml' };

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function serve() {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    const f = path.join(WEB, url === '/' ? 'index.html' : url.replace(/^\/+/, ''));
    if (!f.startsWith(WEB)) {
      res.writeHead(403);
      return res.end();
    }
    fs.readFile(f, (err, buf) => {
      if (err) {
        res.writeHead(404);
        return res.end('404');
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
      res.end(buf);
    });
  });
  return new Promise((res) => server.listen(0, '127.0.0.1', () => res(server)));
}

/** open `query` (e.g. '?mock=1&scene=crowd&world=hm&theme=dark&lang=en') in headless Chrome */
export async function openPage(query, { width = 1840, height = 920 } = {}) {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/index.html`;
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'cdp-prof-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
    '--force-color-profile=srgb', `--user-data-dir=${prof}`, `--window-size=${width},${height}`, '--remote-debugging-port=0', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let wsUrl = null;
  for (let i = 0; i < 100 && !wsUrl; i++) {
    await sleep(100);
    try {
      const [port] = fs.readFileSync(path.join(prof, 'DevToolsActivePort'), 'utf8').split('\n');
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const pg = list.find((t) => t.type === 'page');
      if (pg) wsUrl = pg.webSocketDebuggerUrl;
    } catch {
      /* not up yet */
    }
  }
  if (!wsUrl) throw new Error('chrome did not expose a debugging port');
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  };
  const send = (method, params = {}) => new Promise((res) => {
    const mid = ++id;
    pending.set(mid, res);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: base + query });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  const close = async () => {
    try {
      ws.close();
    } catch {
      /* ignore */
    }
    chrome.kill('SIGKILL');
    server.close();
    await sleep(200);
    fs.rmSync(prof, { recursive: true, force: true });
  };
  return { evaluate, send, sleep, close };
}

/** save a data: URL PNG */
export function saveDataUrl(dataUrl, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(String(dataUrl).split(',')[1], 'base64'));
  return file;
}

/* v1.9.0 part 2k — headless-Chrome proof: drive the REAL office page (index.html?mock=1) over HTTP and screenshot
 * the baked highrise world. No puppeteer: a built-in static server + Chrome's --headless --screenshot with a
 * virtual-time budget (advances rAF + waits on the baked-PNG loads deterministically).
 *
 *   node tools/world/shoot-real.mjs <outDir> [sizes=s,m,l] [budgetMs=9000]
 *
 * Writes REAL-{S,M,L}-{day,night}.png + the request sequences (arrive / stair / elevator / report) into <outDir>. */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const WEB = fileURLToPath(new URL('../../web', import.meta.url));
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.css': 'text/css', '.ttf': 'font/ttf', '.svg': 'image/svg+xml' };

const outDir = process.argv[2] || path.join(WEB, 'tmp-shots');
const sizes = (process.argv[3] || 's,m,l').split(',');
const budget = Number(process.argv[4] || 9000);
fs.mkdirSync(outDir, { recursive: true });

const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  let f = path.join(WEB, url === '/' ? 'index.html' : url.replace(/^\/+/, ''));
  if (!f.startsWith(WEB)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('404'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    res.end(buf);
  });
});

let shot = 0;
// async so the in-process static server keeps answering Chrome's requests while it loads
const shoot = (url, out, win) => new Promise((resolve) => {
  const prof = path.join(outDir, `.cr-prof-${shot++}`); // a fresh profile per shot (screenshot writes nothing without one)
  const p = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--no-default-browser-check',
    '--hide-scrollbars', '--force-color-profile=srgb', '--run-all-compositor-stages-before-draw',
    `--user-data-dir=${prof}`, `--window-size=${win}`, `--virtual-time-budget=${budget}`, `--screenshot=${out}`, url,
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  p.stderr.on('data', (d) => (err += d));
  const kill = setTimeout(() => p.kill('SIGKILL'), budget + 25000);
  p.on('close', () => {
    clearTimeout(kill);
    fs.rmSync(prof, { recursive: true, force: true });
    const ok = fs.existsSync(out) && fs.statSync(out).size > 0;
    if (!ok) process.stderr.write(`FAILED ${out}\n${err.slice(0, 400)}\n`);
    resolve(ok);
  });
});

await new Promise((res) => server.listen(0, '127.0.0.1', res));
const port = server.address().port;
const base = `http://127.0.0.1:${port}/index.html`;
// window per size (world fits the camera; give it room so letterboxing is small). Native W×H ×2 ≈ these.
const WIN = { s: '1480,920', m: '1840,920', l: '2200,1000' };

let okAll = true;
for (const size of sizes) {
  for (const [theme, tag] of [['light', 'day'], ['dark', 'night']]) {
    const url = `${base}?mock=1&scene=world&n=4&world=h${size}&theme=${theme}`;
    const out = path.join(outDir, `REAL-${size.toUpperCase()}-${tag}.png`);
    const ok = await shoot(url, out, WIN[size] || '1840,920');
    console.log(`${ok ? 'ok ' : 'XX '} ${path.basename(out)}  ${url}`);
    okAll = okAll && ok;
  }
}
server.close();
process.exit(okAll ? 0 : 1);

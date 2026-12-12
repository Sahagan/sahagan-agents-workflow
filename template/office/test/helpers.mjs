// Test helpers — synthetic data only (no real names, emails or IDs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// v1.7.1: hooks spawned by tests inherit this → no detached `handoff.mjs` refresh racing the temp-dir cleanup
// (hooks/claude-hook.mjs regenHandoff). The one test that checks the refresh itself clears it explicitly.
// v1.8.1 (r22 QA): run from inside an office session, the inherited OFFICE_* (workspace, agent id, session, role …) and
// CLAUDE_CODE_SESSION_ID (bin/spawn.mjs reads it as the parent session) leaked into every hook / wrapper / server the tests
// spawn (32 office tests failed). Cleared here, before anything is spawned; a test that needs one sets it explicitly.
for (const k of Object.keys(process.env)) if (k.startsWith('OFFICE_') || k === 'CLAUDE_CODE_SESSION_ID') delete process.env[k];
process.env.OFFICE_HOOK_HANDOFF = '0';

export const OFFICE_DIR = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
export const TEMPLATE_DIR = path.resolve(OFFICE_DIR, '..');

export const tmpWorkspace = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-test-')));
  fs.mkdirSync(path.join(dir, 'persona'), { recursive: true });
  for (const f of ['orchestrator', 'dev-lead', 'qa-lead', 'uxui-designer', 'researcher']) fs.writeFileSync(path.join(dir, 'persona', `${f}.md`), `synthetic persona ${f}`);
  fs.mkdirSync(path.join(dir, 'projects'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'context'), { recursive: true });
  // r19: the default office mode is "viewer"; the legacy suite exercises the console → pinned here. Viewer tests call
  // viewerWorkspace() (or write their own office/config.json).
  fs.mkdirSync(path.join(dir, 'office'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'office', 'config.json'), JSON.stringify({ mode: 'console' }));
  return dir;
};
export const viewerWorkspace = (extra = {}) => {
  const dir = tmpWorkspace();
  fs.writeFileSync(path.join(dir, 'office', 'config.json'), JSON.stringify({ mode: 'viewer', ...extra }));
  return dir;
};

// A workspace that can run the real bridge: scripts/agent_bridge.py + interconnect/ from the template.
export const bridgeWorkspace = (limits = {}) => {
  const dir = tmpWorkspace();
  fs.mkdirSync(path.join(dir, 'scripts'));
  for (const f of ['agent_bridge.py', 'model_table.py', 'task_log.py']) fs.copyFileSync(path.join(TEMPLATE_DIR, 'scripts', f), path.join(dir, 'scripts', f));
  fs.mkdirSync(path.join(dir, 'interconnect'));
  for (const f of ['worker-contract.md', 'no-mcp.json', 'model-budget-policy.json']) fs.copyFileSync(path.join(TEMPLATE_DIR, 'interconnect', f), path.join(dir, 'interconnect', f));
  if (Object.keys(limits).length) fs.writeFileSync(path.join(dir, 'interconnect', 'model-budget-policy.local.json'), JSON.stringify({ limits }));
  return dir;
};

// Fake `claude` / `codex` executables on PATH (node scripts). body = JS run with the prompt on stdin.
// login: true → `claude auth status` / `codex login status` report a subscription login (what dispatch and
// the console check first); false → the fake has no login command, like the one in QA's repro.
// POSIX only (shebang scripts): tests that use it are skipped on Windows (see POSIX_ONLY).
const LOGIN_OK = `const [c1, c2] = process.argv.slice(2);
if (c1 === 'auth' && c2 === 'status') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' })); process.exit(0); }
if (c1 === 'login' && c2 === 'status') { console.error('Logged in using ChatGPT'); process.exit(0); }
`;
// v1.7.0: `claude -p --input-format stream-json` (every console turn) keeps stdin open. Like the real CLI (2.1.333) the fake
// handles one user line at a time, echoes it as a replay (--replay-user-messages) and runs the body for it, then waits for
// the next line until stdin ends. `input` keeps its old meaning: the plain text, or the raw JSON line when it has images.
const STREAM_JSON_FAKE = `const SJ=process.argv.includes('--input-format')&&process.argv[process.argv.indexOf('--input-format')+1]==='stream-json';
const REPLAY=process.argv.includes('--replay-user-messages');
const sjLoop=(run)=>{let buf='';process.stdin.on('data',(c)=>{buf+=c;let i;while((i=buf.indexOf('\\n'))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);let o;try{o=JSON.parse(line);}catch{continue;}
if(o.type==='control_request'){console.log(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:o.request_id}}));if(globalThis.onInterrupt)globalThis.onInterrupt();continue;}
if(o.type!=='user')continue;const ct=o.message&&o.message.content;const img=Array.isArray(ct)&&ct.some((x)=>x.type!=='text');
if(REPLAY)console.log(JSON.stringify({type:'user',isReplay:true,message:o.message}));run(img?line+'\\n':Array.isArray(ct)?ct.map((x)=>x.text||'').join(''):String(ct));}});};
`;
export const fakeBin = (scripts, { login = true } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-bin-'));
  for (const [name, body] of Object.entries(scripts)) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `#!${process.execPath}\n${login ? LOGIN_OK : ''}${STREAM_JSON_FAKE}const run=(input)=>{${body}};\nif (SJ) sjLoop(run); else {let input='';process.stdin.on('data',c=>input+=c);process.stdin.on('end',()=>run(input));}\n`);
    fs.chmodSync(file, 0o755);
  }
  return dir;
};
export const POSIX_ONLY = process.platform === 'win32' ? 'fake CLIs are POSIX shebang scripts' : false;

export const withPath = (dir) => {
  const old = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${old}`;
  return () => {
    process.env.PATH = old;
  };
};

// retries: a hook process may still be writing its last file when a test cleans up (ENOTEMPTY flake under parallel load)
export const rm = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });

export const ev = (kind, extra = {}) => ({
  v: 1,
  ts: extra.ts || new Date().toISOString(),
  id: `evt_${Math.random().toString(36).slice(2)}`,
  engine: 'claude',
  role: 'phayu',
  agentId: 'a1',
  sessionId: null,
  kind,
  summary: '',
  detail: {},
  ...extra,
});

export const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

export const waitFor = async (fn, ms = 10000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
};

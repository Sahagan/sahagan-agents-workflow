#!/usr/bin/env node
// `aw workspace` — folders of the VS Code workspace + what the office team may use there (round 14).
//
//   aw workspace add <path> [--name "<name>"] [--read|--write] [--no-vscode] [--json]
//   aw workspace list [--json]
//   aw workspace remove <path|name>
//
// add: validates the folder (lib/workspace.mjs), then adds it to <name>.code-workspace (JSONC-preserving, atomic —
//      VS Code shows it at once) and gives the team read (default) or read+write access; --no-vscode only allows it
//      for the team (office/config.json extraFolders, like `aw office --allow`).
// Inside an office session (OFFICE_SESSION_ID / OFFICE_AGENT_ID / a bridge worker) it NEVER writes: add becomes a
// folder proposal card the user approves in the office; remove is refused (the user removes in Settings).
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { requireWorkspace, parseArgs, proposesHere, workspaceLang } from '../lib/paths.mjs';
import { checkFolder, addWorkspaceFolder, removeWorkspaceFolder, mergedFolders } from '../lib/workspace.mjs';
import { FolderError, expandPath } from '../lib/folders.mjs';
import { writeFolderProposal } from '../lib/proposals.mjs';
import { fullTurnChat } from '../lib/fullturn.mjs';

export const MESSAGES = {
  th: {
    usage: `ใช้:
  aw workspace add <โฟลเดอร์> [--name "<ชื่อ>"] [--read|--write] [--no-vscode] [--json]
  aw workspace list [--json]
  aw workspace remove <โฟลเดอร์|ชื่อ>
add: เพิ่มเข้า .code-workspace (VS Code เห็นทันที) และให้ทีมอ่านได้ (--read ค่าเริ่มต้น) หรืออ่าน+เขียน (--write)
     --no-vscode = อนุญาตให้ทีมใช้อย่างเดียว ไม่แสดงใน VS Code · ใน session ของ office จะสร้างการ์ดให้ผู้ใช้อนุมัติแทน`,
    added: (d, vs, mode) => `✅ เพิ่ม ${d} แล้ว — ${vs ? 'แสดงใน VS Code' : 'ไม่แสดงใน VS Code'} · ทีม${mode === 'write' ? 'อ่าน+เขียน' : 'อ่านอย่างเดียว'}`,
    removed: (d) => `🗑️ เอา ${d} ออกจาก workspace และสิทธิ์ของทีมแล้ว`,
    proposal: (id, d) => `📝 ส่งคำขอเพิ่ม ${d} ให้ผู้ใช้อนุมัติใน office แล้ว (proposal ${id}) — ยังไม่มีอะไรถูกแก้ รอผู้ใช้กด "เพิ่ม" บนการ์ด`,
    removeRefused: '❌ ใน session ของ office เอาโฟลเดอร์ออกเองไม่ได้ — ให้ผู้ใช้เอาออกที่ Settings → โฟลเดอร์',
    bothModes: '❌ เลือก --read หรือ --write อย่างใดอย่างหนึ่ง',
    missing: '❌ ระบุโฟลเดอร์',
    title: '📁 โฟลเดอร์ของ workspace และสิทธิ์ของทีม',
    vscode: (on) => (on ? 'VS Code ✓' : 'VS Code ✗'),
    mode: (m) => (m === 'write' ? 'อ่าน+เขียน' : 'อ่านอย่างเดียว'),
    builtin: '(หลัก)',
    stale: '⚠️ ใช้ไม่ได้',
    git: (g) => (g?.repo ? `git: ${g.branch || '?'}` : 'ไม่ใช่ git repo'),
    wouldAdd: (d, name, vs, mode, git) => `จะเพิ่ม: ${d}\n  ชื่อ: ${name} · ${vs ? 'แสดงใน VS Code' : 'ไม่แสดงใน VS Code'} · ทีม${mode === 'write' ? 'อ่าน+เขียน' : 'อ่านอย่างเดียว'} · ${git}`,
    error: (m) => `❌ ${m}`,
    unknown: (c) => `❌ ไม่รู้จักคำสั่ง workspace "${c}"`,
    pdpa: '🔒 โฟลเดอร์อาจมีข้อมูลส่วนบุคคล (PDPA) — ให้สิทธิ์เท่าที่จำเป็น ใช้ --read ถ้าไม่ต้องเขียน',
  },
  en: {
    usage: `usage:
  aw workspace add <folder> [--name "<name>"] [--read|--write] [--no-vscode] [--json]
  aw workspace list [--json]
  aw workspace remove <folder|name>
add: adds it to the .code-workspace (VS Code shows it at once) and gives the team read (--read, default) or read + write
     (--write) access · --no-vscode = allow it for the team only · inside an office session it creates an approval card.`,
    added: (d, vs, mode) => `✅ Added ${d} — ${vs ? 'shown in VS Code' : 'not shown in VS Code'} · team ${mode === 'write' ? 'read + write' : 'read only'}`,
    removed: (d) => `🗑️ Removed ${d} from the workspace and the team's access`,
    proposal: (id, d) => `📝 Sent "add ${d}" to the user for approval in the office (proposal ${id}) — nothing changed yet; it is added when the user presses "Add" on the card.`,
    removeRefused: '❌ Inside an office session folders cannot be removed — the user removes them in Settings → Folders',
    bothModes: '❌ Pick one of --read or --write',
    missing: '❌ Give a folder',
    title: '📁 Workspace folders and team access',
    vscode: (on) => (on ? 'VS Code ✓' : 'VS Code ✗'),
    mode: (m) => (m === 'write' ? 'read + write' : 'read only'),
    builtin: '(main)',
    stale: '⚠️ not usable',
    git: (g) => (g?.repo ? `git: ${g.branch || '?'}` : 'not a git repo'),
    wouldAdd: (d, name, vs, mode, git) => `Would add: ${d}\n  name: ${name} · ${vs ? 'shown in VS Code' : 'not in VS Code'} · team ${mode === 'write' ? 'read + write' : 'read only'} · ${git}`,
    error: (m) => `❌ ${m}`,
    unknown: (c) => `❌ unknown workspace command "${c}"`,
    pdpa: '🔒 Folders may hold personal data (PDPA) — grant only what is needed, use --read when no writes are needed',
  },
};

const byFromEnv = (env) => ({
  sessionId: env.OFFICE_SESSION_ID || null,
  agentId: env.OFFICE_AGENT_ID || null,
  role: env.OFFICE_ROLE || env.OFFICE_BRIDGE_ROLE || 'angpao',
  engine: env.OFFICE_ENGINE === 'codex' || env.CODEX_THREAD_ID || env.CODEX_SANDBOX ? 'codex' : 'claude',
});

const errText = (err, lang) => (lang === 'th' && err.th ? err.th : err.message);

export const main = async (argv = process.argv.slice(2), env = process.env, { cwd = process.cwd(), fullTurn = (r) => fullTurnChat(r) } = {}) => {
  const args = parseArgs(argv, { booleans: ['read', 'write', 'no-vscode', 'json', 'help', 'yes'] });
  let lang = args.lang === 'th' || args.lang === 'en' ? args.lang : 'en';
  let root;
  try {
    root = requireWorkspace(args.workspace, env);
    if (!args.lang) lang = workspaceLang(root);
  } catch (err) {
    console.error(MESSAGES[lang].error(err.message));
    return 2;
  }
  const m = MESSAGES[lang];
  const [cmd, target] = args._;
  // v1.7.0: inside a FULL-access console turn the command acts like outside the office (no card — the user chose "no
  // approvals"); the check is process ancestry vs. the server-private state, never env (lib/fullturn.mjs)
  // r19: viewer mode (office/config.json "mode") → an office-launched env acts like outside the office (lib/paths.mjs proposesHere)
  const office = proposesHere(root, env) && !fullTurn(root);
  try {
    if (!cmd || args.help) {
      console.log(m.usage);
      return cmd ? 0 : 2;
    }
    if (cmd === 'list' || cmd === 'ls') {
      const v = mergedFolders(root);
      if (args.json) {
        console.log(JSON.stringify(v, null, 2));
        return 0;
      }
      console.log(m.title);
      for (const f of v.folders) console.log(`  ${f.name.padEnd(20)} ${f.display.padEnd(40)} ${m.vscode(f.inVSCode).padEnd(10)} ${m.mode(f.access)}${f.builtin ? ` ${m.builtin}` : ''}${f.ok ? '' : `  ${m.stale} (${f.error})`}`);
      if (v.workspaceError) console.log(m.error(lang === 'th' && v.workspaceError.th ? v.workspaceError.th : v.workspaceError.message));
      return 0;
    }
    if (cmd === 'add') {
      if (!target) {
        console.error(m.missing);
        console.error(m.usage);
        return 2;
      }
      if (args.read && args.write) {
        console.error(m.bothModes);
        return 2;
      }
      const mode = args.write ? 'write' : 'read';
      const vscode = !args['no-vscode'];
      const name = typeof args.name === 'string' ? args.name : null;
      const abs = expandPath(String(target), { base: cwd });
      const c = checkFolder(root, abs, { base: cwd });
      if (!c.ok) {
        console.error(m.error(lang === 'th' && c.error.th ? c.error.th : c.error.message));
        return 1;
      }
      const shownName = name && name.trim() ? name.trim() : c.suggestedName;
      if (!args.json) console.log(m.wouldAdd(c.display, shownName, vscode, mode, m.git(c.git)));
      if (office) {
        const pid = writeFolderProposal(root, { input: { path: c.path, name, mode, vscode }, by: byFromEnv(env) });
        if (args.json) console.log(JSON.stringify({ proposal: pid, check: c }, null, 2));
        else console.log(m.proposal(pid, c.display));
        return 0;
      }
      const r = addWorkspaceFolder(root, { path: c.path, name, mode, vscode }, { base: cwd });
      if (args.json) console.log(JSON.stringify(r, null, 2));
      else {
        console.log(m.added(r.added.display, r.added.inVSCode, r.added.access));
        console.log(m.pdpa);
      }
      return 0;
    }
    if (cmd === 'remove' || cmd === 'rm') {
      if (office) {
        console.error(m.removeRefused);
        return 1;
      }
      if (!target) {
        console.error(m.missing);
        return 2;
      }
      const r = removeWorkspaceFolder(root, String(target), { base: cwd });
      if (args.json) console.log(JSON.stringify(r, null, 2));
      else console.log(m.removed(r.removed.display));
      return 0;
    }
    console.error(m.unknown(cmd));
    console.error(m.usage);
    return 2;
  } catch (err) {
    if (err instanceof FolderError) {
      console.error(m.error(errText(err, lang)));
      return 1;
    }
    console.error(m.error(err.message));
    return 2;
  }
};

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main().then((code) => process.exit(code));

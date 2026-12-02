#!/usr/bin/env node
// `aw persona` — add / list / show / remove office personas (round 12).
//
//   aw persona add --id kanom --name "ขนม" [--name-en Khanom] --role "Data Analyst"
//                  [--room research|dev|qa|design|hotdesk] [--permissions dev|qa|ux|research]
//                  [--sprite pool-cow|…] [--accessory glasses|bow|beret|headphones|scarf|none] [--fur "#rrggbb"]
//                  [--description "…"] [--from-file draft.md] [--dry-run] [--yes] [--json]
//   aw persona list [--json] · aw persona show <id> [--json] · aw persona remove <id> [--yes] [--force] [--dry-run]
//
// Writes ONLY persona/<id>.md and .claude/agents/<id>.md (lib/persona.mjs). Inside an office session
// (OFFICE_SESSION_ID / OFFICE_AGENT_ID — an office-launched agent, whose Bash is limited to this command) it NEVER
// writes: add / remove become a proposal card the user approves in the office (lib/proposals.mjs), --yes is ignored.
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { requireWorkspace, parseArgs, proposesHere, workspaceLang } from '../lib/paths.mjs';
import { planAdd, planRemove, writePersona, removePersona, listPersonas, showPersona, readDraftFile, specInput, PersonaError, personaMessage } from '../lib/persona.mjs';
import { writePersonaProposal } from '../lib/proposals.mjs';
import { fullTurnChat } from '../lib/fullturn.mjs';

export const MESSAGES = {
  th: {
    usage: `ใช้:
  aw persona add --id <id> --name "<ชื่อ>" --role "<ตำแหน่ง>" [--name-en <ชื่ออังกฤษ>]
                 [--room research|dev|qa|design|hotdesk] [--permissions dev|qa|ux|research]
                 [--sprite pool-cow|pool-orange|pool-khaomanee|pool-siamese|pool-mainecoon]
                 [--accessory glasses|bow|beret|headphones|scarf|none] [--fur "#rrggbb"] [--description "…"]
                 [--from-file ร่าง.md] [--dry-run] [--yes] [--json]
  aw persona list [--json]
  aw persona show <id> [--json]
  aw persona remove <id> [--yes] [--force] [--dry-run]
เขียนเฉพาะ persona/<id>.md และ .claude/agents/<id>.md · ใน session ของ office จะสร้างการ์ดให้ผู้ใช้อนุมัติแทน`,
    wouldWrite: 'จะเขียนไฟล์:',
    wouldRemove: 'จะลบไฟล์:',
    dryRun: '(dry-run — ยังไม่เขียนอะไร)',
    proposal: (id) => `📝 ส่งคำขอให้ผู้ใช้อนุมัติใน office แล้ว (proposal ${id}) — ยังไม่มีไฟล์ถูกเขียน รอผู้ใช้กด "สร้าง" บนการ์ด`,
    proposalRemove: (id) => `📝 ส่งคำขอลบให้ผู้ใช้อนุมัติใน office แล้ว (proposal ${id}) — ยังไม่มีไฟล์ถูกลบ`,
    yesIgnored: 'ℹ️ --yes ไม่มีผลใน session ของ office: ผู้ใช้ต้องอนุมัติเองในหน้า office',
    confirm: 'ยืนยัน? [y/N] ',
    needYes: '❌ ต้องยืนยัน: รันใน terminal แล้วตอบ y หรือใส่ --yes',
    cancelled: 'ยกเลิก',
    added: (id, files) => `✅ เพิ่ม persona ${id} แล้ว: ${files.join(', ')}\n   เปิด/รีเฟรช aw office แล้วแมวตัวใหม่จะเดินเข้าออฟฟิศ · วาดสไปรต์เอง: aw office --draw ${id}`,
    removed: (id, files) => `🗑️ ลบ persona ${id} แล้ว: ${files.join(', ')}`,
    builtin: 'บทบาทหลัก',
    none: '(ยังไม่มี persona เพิ่มเติม)',
    error: (m) => `❌ ${m}`,
    unknown: (c) => `❌ ไม่รู้จักคำสั่ง persona "${c}"`,
  },
  en: {
    usage: `usage:
  aw persona add --id <id> --name "<name>" --role "<role>" [--name-en <English name>]
                 [--room research|dev|qa|design|hotdesk] [--permissions dev|qa|ux|research]
                 [--sprite pool-cow|pool-orange|pool-khaomanee|pool-siamese|pool-mainecoon]
                 [--accessory glasses|bow|beret|headphones|scarf|none] [--fur "#rrggbb"] [--description "…"]
                 [--from-file draft.md] [--dry-run] [--yes] [--json]
  aw persona list [--json]
  aw persona show <id> [--json]
  aw persona remove <id> [--yes] [--force] [--dry-run]
Writes only persona/<id>.md and .claude/agents/<id>.md · inside an office session it creates an approval card instead.`,
    wouldWrite: 'Would write:',
    wouldRemove: 'Would remove:',
    dryRun: '(dry run — nothing written)',
    proposal: (id) => `📝 Sent to the user for approval in the office (proposal ${id}) — nothing was written yet; it is created when the user presses "Create" on the card.`,
    proposalRemove: (id) => `📝 Removal sent to the user for approval in the office (proposal ${id}) — nothing was removed yet.`,
    yesIgnored: 'ℹ️ --yes has no effect inside an office session: the user approves in the office.',
    confirm: 'Proceed? [y/N] ',
    needYes: '❌ Confirmation needed: run it in a terminal and answer y, or pass --yes',
    cancelled: 'Cancelled',
    added: (id, files) => `✅ Added persona ${id}: ${files.join(', ')}\n   Open / reload aw office and the new cat walks in · custom sprite: aw office --draw ${id}`,
    removed: (id, files) => `🗑️ Removed persona ${id}: ${files.join(', ')}`,
    builtin: 'built-in',
    none: '(no extra personas yet)',
    error: (m) => `❌ ${m}`,
    unknown: (c) => `❌ unknown persona command "${c}"`,
  },
};

const ask = (q) =>
  new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(q, (a) => {
      rl.close();
      resolve(/^y(es)?$/i.test(String(a).trim()));
    });
  });

const confirmed = async (args, m) => {
  if (args.yes) return true;
  if (!process.stdin.isTTY) {
    console.error(m.needYes);
    return false;
  }
  return ask(m.confirm);
};

const byFromEnv = (env) => ({
  sessionId: env.OFFICE_SESSION_ID || null,
  agentId: env.OFFICE_AGENT_ID || null,
  role: env.OFFICE_ROLE || env.OFFICE_BRIDGE_ROLE || 'angpao',
  engine: env.OFFICE_ENGINE === 'codex' || env.CODEX_THREAD_ID || env.CODEX_SANDBOX ? 'codex' : 'claude',
});

const printFiles = (title, files) => {
  console.log(title);
  for (const f of files) {
    console.log(`\n── ${f.rel} ──`);
    console.log(f.content.trimEnd());
  }
  console.log('');
};

export const main = async (argv = process.argv.slice(2), env = process.env, { fullTurn = (r) => fullTurnChat(r) } = {}) => {
  const args = parseArgs(argv, { booleans: ['dry-run', 'yes', 'json', 'force', 'help'] });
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
  const [cmd, idArg] = args._;
  // an office-launched agent or a bridge worker never writes directly — it proposes
  // v1.7.0: inside a FULL-access console turn the command acts like outside the office (no card — the user chose "no
  // approvals"); the check is process ancestry vs. the server-private state, never env (lib/fullturn.mjs)
  // r19: viewer mode (office/config.json "mode") → an office-launched env acts like outside the office (lib/paths.mjs proposesHere)
  const office = proposesHere(root, env) && !fullTurn(root);
  try {
    if (!cmd || args.help) {
      console.log(m.usage);
      return cmd ? 0 : 2;
    }
    if (cmd === 'list') {
      const r = listPersonas(root);
      if (args.json) console.log(JSON.stringify(r, null, 2));
      else {
        for (const x of r.roles) console.log(`${x.id.padEnd(16)} ${String(x.name).padEnd(12)} ${String(x.name_en).padEnd(14)} room=${x.room.padEnd(9)} permissions=${x.permissions.padEnd(12)} ${x.builtin ? m.builtin : `${x.sprite.kind}:${x.sprite.id}  ${x.source}`}`);
        if (!r.roles.some((x) => !x.builtin)) console.log(m.none);
      }
      return 0;
    }
    if (cmd === 'show') {
      const r = showPersona(root, String(idArg || args.id || ''));
      if (args.json) console.log(JSON.stringify(r, null, 2));
      else {
        console.log(`${r.role.id} · ${r.role.name} / ${r.role.name_en} · room=${r.role.room} · permissions=${r.role.permissions} · ${r.role.builtin ? m.builtin : `${r.role.sprite.kind}:${r.role.sprite.id}`}`);
        printFiles('', r.files);
      }
      return 0;
    }
    if (cmd === 'add') {
      const draft = typeof args['from-file'] === 'string' ? readDraftFile(root, args['from-file']) : null;
      const input = specInput(args, draft);
      const plan = planAdd(root, input);
      if (args.json) console.log(JSON.stringify({ spec: plan.spec, files: plan.files }, null, 2));
      else printFiles(m.wouldWrite, plan.files);
      if (office) {
        if (args.yes) console.log(m.yesIgnored);
        const pid = writePersonaProposal(root, { action: 'add', input: { ...input, id: plan.spec.id }, by: byFromEnv(env) });
        console.log(m.proposal(pid));
        return 0;
      }
      if (args['dry-run']) {
        console.log(m.dryRun);
        return 0;
      }
      if (!(await confirmed(args, m))) return 1;
      const written = writePersona(root, plan.files, plan.spec.id);
      console.log(m.added(plan.spec.id, written));
      return 0;
    }
    if (cmd === 'remove' || cmd === 'rm') {
      const id = String(idArg || args.id || '');
      const plan = planRemove(root, id, { force: Boolean(args.force) });
      console.log(m.wouldRemove);
      for (const f of plan.files) console.log(`  ${f.rel}`);
      if (office) {
        if (args.yes) console.log(m.yesIgnored);
        const pid = writePersonaProposal(root, { action: 'remove', id: plan.id, by: byFromEnv(env) });
        console.log(m.proposalRemove(pid));
        return 0;
      }
      if (args['dry-run']) {
        console.log(m.dryRun);
        return 0;
      }
      if (!(await confirmed(args, m))) return 1;
      console.log(m.removed(id, removePersona(root, plan)));
      return 0;
    }
    console.error(m.unknown(cmd));
    console.error(m.usage);
    return 2;
  } catch (err) {
    console.error(m.error(err instanceof PersonaError ? personaMessage(err, lang) : err.message));
    return err instanceof PersonaError ? 1 : 2;
  }
};

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main().then((code) => process.exit(code));

#!/usr/bin/env node
/**
 * agents-workflow CLI
 * Usage:
 *   aw init <project-name> [workspace-parent-dir] [--office|--no-office] [--yes] [--lang th|en] [--tool claude|codex|both] [--no-skills]
 *   aw upgrade [agents-workflow-path] [--office|--no-office] [--yes] [--lang th|en] [--tool …] [--no-skills] [--no-self-update] [--dry-run] [--strict]
 *   aw upgrade [agents-workflow-path] --rollback [<backup>]  |  aw upgrade --resolve [<file>[,<file>…]]
 *   aw office [--workspace <path>] [--port <n>] [--no-open] [--install] [--uninstall-hooks] [--font <file>|none] [--rotate-token]
 *   aw office --clean-uploads [--older-than 7d]
 *   aw office --folders | --allow <folder> [--read|--write] | --disallow <folder>
 *   aw office --draw <persona-id> [--dry-run]
 *   aw ask … | aw handoff … | aw doctor
 *   aw models [--json] [--sync] [--workspace <path>]
 * Node >= 18. The Virtual Office (template/office/) is ESM and is loaded with dynamic import().
 */

const { execSync, spawn, spawnSync } = require('child_process')
const { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync, readdirSync, statSync, lstatSync, realpathSync, renameSync, chmodSync, mkdtempSync, rmdirSync } = require('fs')
const { join, resolve, dirname, basename, relative, isAbsolute, sep } = require('path')
const { createHash } = require('crypto')
const { pathToFileURL } = require('url')
const readline = require('readline')
const os = require('os')
const net = require('net')

const TEMPLATE_SRC          = join(__dirname, '..', 'template')
const UXUI_SKILL_REPO       = 'https://github.com/nextlevelbuilder/ui-ux-pro-max-skill.git'
const ADDYOSMANI_SKILL_REPO = 'https://github.com/addyosmani/agent-skills.git'

// Flags may appear anywhere; positional arguments keep their old meaning.
const BOOL_FLAGS  = ['strict', 'office', 'no-office', 'yes', 'no-skills', 'no-self-update', 'no-open', 'install', 'uninstall-hooks', 'clean-uploads', 'dry-run', 'help', 'version', 'folders', 'read', 'write', 'rotate-token']
const VALUE_FLAGS = ['lang', 'tool', 'workspace', 'port', 'font', 'older-than', 'draw', 'allow', 'disallow', 'rollback', 'resolve']

function parseCli(argv) {
  const out = { positional: [], flags: {}, passthrough: argv.slice(1) }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) { out.positional.push(a); continue }
    const [key, inline] = a.slice(2).split(/=(.*)/s, 2)
    if (BOOL_FLAGS.includes(key)) out.flags[key] = true
    // A value flag with no value (end of argv, or followed by another --flag) never swallows the next flag.
    // Keep missing --font and --draw values so the office command can report the usage error.
    else if (VALUE_FLAGS.includes(key)) {
      const missing = inline === undefined && (argv[i + 1] === undefined || argv[i + 1].startsWith('--'))
      out.flags[key] = inline !== undefined ? inline : missing ? (['font', 'draw', 'allow', 'disallow', 'rollback', 'resolve'].includes(key) ? true : undefined) : argv[++i]
    }
    else out.flags[key] = inline !== undefined ? inline : true
  }
  return out
}

const rawArgs = process.argv.slice(2)
const cli     = parseCli(rawArgs)
const args    = cli.positional
const flags   = cli.flags
const command = args[0] || (flags.version ? 'version' : flags.help ? 'help' : undefined)

// ─── i18n messages ────────────────────────────────────────────────────────────

const MSGS = {
  th: {
    langPrompt:    '🌐 เลือกภาษา / Choose language:\n  [1] ภาษาไทย (Thai)\n  [2] English (default — press Enter)\n> ',
    toolPrompt:    '\n🤖 เลือก AI tool:\n  [1] Claude Code (Anthropic) — ค่าเริ่มต้น\n  [2] Codex (OpenAI)\n  [3] ทั้งคู่ (Claude Code + Codex)\n> ',
    toolClaude:    'Claude Code',
    toolCodex:     'Codex',
    toolBoth:      'Claude Code + Codex',
    errorNoProject:  '❌ ต้องระบุชื่อ project\nUsage: aw init <project-name> [parent-dir]',
    errorExists:   d => `❌ Workspace '${d}' มีอยู่แล้ว`,
    starting:      n => `🐱 อั่งเปา: เริ่มสร้าง workspace '${n}'...`,
    workspaceAt:   d => `📁 Workspace: ${d}`,
    copying:       '📦 กำลัง copy template...',
    copied:        '✅ Copy เสร็จแล้ว (bundled — ไม่ต้อง internet)',
    aiSetup:       t => `\n🤖 Setup สำหรับ ${t}...`,
    aiReady:       t => `✅ ${t} พร้อมแล้ว`,
    gitInit:       '🔗 Init git repo ใหม่...',
    gitDone:       '✅ Git init เสร็จแล้ว (local only)',
    skillSetup:    '🎨 UI/UX Pro Max Skill (ติ่มซำ)...',
    skillDone:     '✅ UI/UX Pro Max ติดตั้งแล้ว',
    skillFail:     '⚠️  UI/UX Pro Max ไม่สำเร็จ (ข้ามไป)',
    addySetup:     '⚙️  Planning, Review & Dev Skills (อั่งเปา + ใต้ฝุ่น + พายุ)...',
    addyDone:      '✅ Planning, Code Review, Security & Dev Skills ติดตั้งแล้ว',
    addyFail:      '⚠️  Planning, Review & Dev Skills ไม่สำเร็จ (ข้ามไป)',
    mirrorSetup:   '🪞 มิเรอร์ skills ไปที่ .agents/skills/ (ให้ Codex เห็นชุดเดียวกัน)...',
    mirrorDone:    n => `✅ มิเรอร์ skills แล้ว ${n} ชุด — Claude Code และ Codex ใช้ skills ชุดเดียวกัน`,
    mirrorFail:    '⚠️  มิเรอร์ skills ไป .agents/skills/ ไม่สำเร็จ (ข้ามไป — Codex อาจไม่เห็น skills ที่เพิ่งติดตั้ง)',
    creatingFiles: '📝 สร้าง project files...',
    wsFile:        '🗂️  สร้าง VS Code Workspace file...',
    wsFileDone:    '✅ Workspace file สร้างแล้ว',
    teamReady:     '🐱 ทีม: อั่งเปา, พายุ, โบนัส, ใต้ฝุ่น, ติ่มซำ พร้อมทำงาน',
    howToUse:      '💡 วิธีใช้งาน:',
    step1:         f => `   1. เปิด ${f} ใน VS Code`,
    step2: {
      claude: '   2. รัน /session-start → อั่งเปาพร้อมแล้ว',
      codex:  '   2. รัน codex ใน terminal → อั่งเปาอ่าน AGENTS.md พร้อมแล้ว',
      both:   '   2. Claude Code: /session-start  |  Codex: codex ใน terminal',
    },
    step3: '   3. ✨ Add Folder to Workspace เพื่อเพิ่ม project repos ได้เลย',
    upgradeNotFound:  d => `❌ ไม่พบ agents-workflow directory ที่ '${d}'\n   ระบุ path ตรงๆ หรือรันใน workspace directory`,
    upgradeDetected:  d => `📁 พบ agents-workflow: ${d}`,
    upgradeBackup:    d => `💾 Backup ไฟล์เดิมไปที่: ${d}`,
    upgradeBackupDone:  '✅ Backup เสร็จแล้ว',
    upgradeFiles:       '📄 อัปเดต template files...',
    upgradeFilesDone:   '✅ Template files อัปเดตแล้ว',
    upgradeSkills:      '\n🔄 อัปเดต skills ทั้งหมด...',
    upgradeCommit:      '🔗 Commit การเปลี่ยนแปลง...',
    upgradeUpdated:     '\n✅ สิ่งที่อัปเดต:',
    upgradeKept:        '🔒 สิ่งที่ไม่แตะ (user data):',
    bridgeReady:   v => `🐍 Cross-CLI bridge และตัวช่วย task-log พร้อมใช้งาน (${v})`,
    bridgeMissing:      '⚠️  ไม่พบ Python 3.9+ — cross-CLI bridge และตัวช่วย task-log จะใช้ไม่ได้',
    bridgeTooOld:  v => `⚠️  พบ ${v} แต่ cross-CLI bridge และตัวช่วย task-log ต้องใช้ Python 3.9+`,
    coworkNote:         '🤝 workspace นี้ให้ Claude Code และ Codex ทำงานร่วมกันบนกฎชุดเดียว (WORKFLOW.md)',
    officePrompt:       '\n🏢 ติดตั้ง Virtual Office ด้วยไหม? (Y/n)\n   ออฟฟิศแมวแบบ local: ดูทุก agent แบบ live, สั่งงานผ่าน bridge, ส่งต่อ Claude ⇄ Codex ปุ่มเดียว\n> ',
    upgradeOfficePrompt: '\n🏢 ติดตั้ง Virtual Office ใน workspace นี้ด้วยไหม? (y/N)\n> ',
    officeInstalling:   '🏢 ติดตั้ง Virtual Office...',
    officeInstalled:    notes => `✅ Virtual Office พร้อมแล้ว (${notes})`,
    officeSkipped:      '⏭️  ไม่ติดตั้ง Virtual Office (ติดตั้งทีหลังได้ด้วย aw office --install)',
    officeConcurrency:  n => `⚙️  bridge รันพร้อมกันได้ ${n} งาน (interconnect/model-budget-policy.local.json — แก้ได้)`,
    officeCodexTrust:   '💡 Codex: คำสั่ง codex ที่ office เปิดเองส่ง notify ให้แล้ว ส่วน codex ที่คุณเปิดเองใน terminal ต้อง trust โฟลเดอร์นี้ก่อน .codex/config.toml จึงจะมีผล (ดู office/README.md)',
    officeNext:         d => `   4. เปิดออฟฟิศ: cd ${d} && aw office`,
    officeNotInstalled: d => `❌ ยังไม่ได้ติดตั้ง Virtual Office ใน ${d}\n   ติดตั้ง: aw office --install`,
    officeHooksRemoved: '✅ เอา hooks ของ office ออกจาก .claude/settings.json แล้ว',
    officeStarting:     '🐱 กำลังเปิด Virtual Office...',
    drawBadId:          '❌ ใช้ aw office --draw <persona-id> [--dry-run] โดย ID ต้องยาว 1–64 ตัว ใช้ a–z, 0–9, _ หรือ - และขึ้นต้นด้วยตัวอักษรหรือตัวเลข',
    drawUnsafePath:     file => `❌ ตรวจสอบเส้นทางไฟล์สไปรต์ไม่ได้ว่าอยู่ใน workspace (${file})`,
    drawRequest:        (id, file) => `🎨 งาน ${id} สำหรับ timsum@codex → ${file}`,
    drawDryRun:         model => `✅ bridge ตรวจ packet แล้ว (${model}) ใช้คำสั่งเดิมโดยเอา --dry-run ออกเพื่อเริ่มวาด`,
    drawReady:          file => `✅ ไฟล์สไปรต์อยู่ที่ ${file}`,
    drawMissing:        file => `❌ bridge ทำงานเสร็จแล้ว แต่หาไฟล์สไปรต์ไม่พบที่ ${file}`,
    drawFailed:         detail => `❌ aw office --draw ล้มเหลว (${detail})`,
    fontInstalled:      (name, file) => `🔤 ใช้ฟอนต์ "${name}" แล้ว — คัดลอกไว้ที่ .office/fonts/${file} (เก็บในเครื่องเท่านั้น ไม่ถูก commit)`,
    fontLicense:        '   ⚖️  ฟอนต์เชิงพาณิชย์มักห้ามแจกจ่ายต่อ — อย่า commit หรือแชร์ไฟล์นี้ (.office/ อยู่ใน .gitignore แล้ว)',
    fontRemoved:        '🔤 เอาฟอนต์ที่กำหนดเองออกแล้ว — กลับไปใช้ฟอนต์ของระบบ',
    fontNone:           '🔤 ไม่มีฟอนต์ที่กำหนดเองอยู่แล้ว',
    fontMissingArg:     '❌ ระบุไฟล์ฟอนต์: aw office --font <ไฟล์ .ttf|.otf|.woff|.woff2>  (หรือ --font none เพื่อเอาออก)',
    fontError:          (code, detail) => `❌ ใช้ฟอนต์นี้ไม่ได้: ${({ bad_ext: 'รองรับเฉพาะ .ttf .otf .woff .woff2', missing: 'ไม่พบไฟล์', not_file: 'ไม่ใช่ไฟล์ปกติ', too_big: 'ไฟล์ใหญ่เกิน 20 MB', too_small: 'ไฟล์เล็กเกินกว่าจะเป็นฟอนต์', bad_magic: 'header ของไฟล์ไม่ตรงกับนามสกุล (ไม่ใช่ฟอนต์จริง?)' })[code] || detail}\n   (${detail})`,
    uploadsCleaned:     (n, age) => `🧹 ลบรูปที่แนบใน Office Console แล้ว ${n} ไฟล์${age ? ` (เก่ากว่า ${age})` : ' (ทั้งหมด)'} — .office/uploads/ และสำเนาของ bridge`,
    badOlderThan:       '❌ --older-than ต้องเป็นระยะเวลา เช่น 7d, 12h, 30m (หรือ 0 = ทั้งหมด)',
    foldersTitle:       '📁 โฟลเดอร์ที่ agent ของ office อ่าน/เขียนได้',
    foldersWorkspace:   '   workspace (อ่าน+เขียน เสมอ):',
    foldersExtra:       '   โฟลเดอร์เพิ่มเติม (office/config.json extraFolders):',
    foldersNone:        '   (ยังไม่มี — เพิ่มด้วย aw office --allow <โฟลเดอร์> --read|--write)',
    foldersMode:        mode => (mode === 'write' ? 'อ่าน+เขียน' : 'อ่านอย่างเดียว'),
    foldersStale:       '⚠️ ใช้ไม่ได้',
    foldersCodex:       '   ℹ️  Codex จำกัดได้เฉพาะการเขียน — การอ่านของ Codex ไม่ถูกจำกัด (อ่านไฟล์ใดก็ได้ในเครื่อง)',
    foldersProtected:   '   🛡️  แก้ไม่ได้เสมอ แม้อยู่ใน workspace: office/, scripts/, interconnect/, package.json, node_modules/ และ .claude/ .codex/ .agents/ .git/ .vscode/ .mcp.json ของทุกโฟลเดอร์ที่เขียนได้',
    foldersPdpa:        '   🔒 โฟลเดอร์เพิ่มเติมอาจมีข้อมูลส่วนบุคคล (PDPA) — อนุญาตเฉพาะที่จำเป็น และใช้ --read ถ้าไม่ต้องเขียน',
    folderAllowed:      (d, mode) => `✅ อนุญาต ${d} (${mode === 'write' ? 'อ่าน+เขียน' : 'อ่านอย่างเดียว'}) แล้ว — มีผลกับเทิร์นถัดไปของ agent`,
    folderRemoved:      d => `✅ เอา ${d} ออกจากโฟลเดอร์ที่อนุญาตแล้ว`,
    folderBothModes:    '❌ เลือกอย่างเดียว: --read หรือ --write',
    folderMissingArg:   '❌ ระบุโฟลเดอร์: aw office --allow <โฟลเดอร์> [--read|--write]  ·  aw office --disallow <โฟลเดอร์>',
    // round 12 (r11 QA): the reason in Thai too (FolderError.code), the English text only for an unknown code
    folderError:        (msg, code) => `❌ อนุญาตโฟลเดอร์นี้ไม่ได้: ${({
      bad_path: 'ระบุ path ของโฟลเดอร์', bad_mode: 'mode ต้องเป็น read หรือ write', not_found: 'ไม่พบโฟลเดอร์นี้', not_dir: 'ไม่ใช่โฟลเดอร์',
      forbidden_root: 'อนุญาต "/" ไม่ได้เด็ดขาด', forbidden_system: 'อนุญาตโฟลเดอร์ระบบไม่ได้เด็ดขาด',
      forbidden_home: 'อนุญาตทั้งโฟลเดอร์ home (หรือโฟลเดอร์ที่อยู่เหนือ home) ไม่ได้ — เลือกโฟลเดอร์ย่อย เช่น ~/Downloads',
      forbidden_hidden: 'โฟลเดอร์ซ่อนใน home (~/.ssh, ~/.aws, ~/.config…) เก็บรหัสผ่าน/กุญแจ จึงอนุญาตไม่ได้เด็ดขาด',
      inside_workspace: 'โฟลเดอร์นี้อยู่ใน workspace อยู่แล้ว (อนุญาตเสมอ)', too_many: 'เพิ่มได้ไม่เกิน 20 โฟลเดอร์', not_listed: 'โฟลเดอร์นี้ไม่ได้อยู่ในรายการที่อนุญาต',
    })[code] || msg}`,
    notWorkflow:        d => `❌ ไม่พบ agents-workflow ที่ '${d}' — รันใน workspace หรือระบุ --workspace`,
    projectMd: (n, now) => `# ${n}\n\n## Project Info\n- Name: ${n}\n- Created: ${now}\n- Workspace: workspace-${n}/\n- Template: agents-workflow\n\n## Tech Stack\n<!-- TODO: ระบุ tech stack ของ project นี้ -->\n\n## Team\n- Orchestrator: อั่งเปา\n- Dev Lead: พายุ\n- QA Lead: ใต้ฝุ่น\n- UX/UI: ติ่มซำ\n`,
    memoryMd: n => `# Memory Index — ${n}\n\n_ยังไม่มี memories บันทึกไว้ — อั่งเปาจะบันทึกระหว่าง session_\n`,
  },

  en: {
    langPrompt:    '🌐 เลือกภาษา / Choose language:\n  [1] ภาษาไทย (Thai)\n  [2] English (default — press Enter)\n> ',
    toolPrompt:    '\n🤖 Choose AI tool:\n  [1] Claude Code (Anthropic) — default\n  [2] Codex (OpenAI)\n  [3] Both (Claude Code + Codex)\n> ',
    toolClaude:    'Claude Code',
    toolCodex:     'Codex',
    toolBoth:      'Claude Code + Codex',
    errorNoProject:  '❌ Project name required\nUsage: aw init <project-name> [parent-dir]',
    errorExists:   d => `❌ Workspace '${d}' already exists`,
    starting:      n => `🐱 Angpao: Creating workspace '${n}'...`,
    workspaceAt:   d => `📁 Workspace: ${d}`,
    copying:       '📦 Copying template...',
    copied:        '✅ Template copied (bundled — no internet needed)',
    aiSetup:       t => `\n🤖 Setting up ${t}...`,
    aiReady:       t => `✅ ${t} ready`,
    gitInit:       '🔗 Initializing git repo...',
    gitDone:       '✅ Git initialized (local only)',
    skillSetup:    '🎨 UI/UX Pro Max Skill (Timsum)...',
    skillDone:     '✅ UI/UX Pro Max installed',
    skillFail:     '⚠️  UI/UX Pro Max failed (skipped)',
    addySetup:     '⚙️  Planning, Review & Dev Skills (Angpao + Taifoon + Phayu)...',
    addyDone:      '✅ Planning, Code Review, Security & Dev Skills installed',
    addyFail:      '⚠️  Planning, Review & Dev Skills failed (skipped)',
    mirrorSetup:   '🪞 Mirroring skills into .agents/skills/ (so Codex sees the same set)...',
    mirrorDone:    n => `✅ Mirrored ${n} skill(s) — Claude Code and Codex share one skill set`,
    mirrorFail:    '⚠️  Mirroring skills into .agents/skills/ failed (skipped — Codex may not see the newly installed skills)',
    creatingFiles: '📝 Creating project files...',
    wsFile:        '🗂️  Creating VS Code Workspace file...',
    wsFileDone:    '✅ Workspace file created',
    teamReady:     '🐱 Team: Angpao, Phayu, Bonus, Taifoon, Timsum are ready',
    howToUse:      '💡 How to use:',
    step1:         f => `   1. Open ${f} in VS Code`,
    step2: {
      claude: '   2. Run /session-start → Angpao is ready',
      codex:  '   2. Run codex in terminal → Angpao reads AGENTS.md and is ready',
      both:   '   2. Claude Code: /session-start  |  Codex: run codex in terminal',
    },
    step3: '   3. ✨ Add Folder to Workspace to add project repos',
    upgradeNotFound:  d => `❌ Could not find agents-workflow directory at '${d}'\n   Pass the path directly or run from within a workspace directory`,
    upgradeDetected:  d => `📁 Found agents-workflow: ${d}`,
    upgradeBackup:    d => `💾 Backing up existing files to: ${d}`,
    upgradeBackupDone:  '✅ Backup complete',
    upgradeFiles:       '📄 Applying template updates...',
    upgradeFilesDone:   '✅ Template files updated',
    upgradeSkills:      '\n🔄 Updating all skills...',
    upgradeCommit:      '🔗 Committing changes...',
    upgradeUpdated:     '\n✅ What was updated:',
    upgradeKept:        '🔒 What was preserved (user data):',
    bridgeReady:   v => `🐍 Cross-CLI bridge and task-log helper ready (${v})`,
    bridgeMissing:      '⚠️  Python 3.9+ not found — the cross-CLI bridge and task-log helper will not run',
    bridgeTooOld:  v => `⚠️  Found ${v}. The cross-CLI bridge and task-log helper need Python 3.9+`,
    coworkNote:         '🤝 This workspace runs Claude Code and Codex against one shared rule set (WORKFLOW.md)',
    officePrompt:       '\n🏢 Install the Virtual Office? (Y/n)\n   A local cat office: see every agent live, delegate through the bridge, hand off Claude ⇄ Codex in one click\n> ',
    upgradeOfficePrompt: '\n🏢 Install the Virtual Office in this workspace? (y/N)\n> ',
    officeInstalling:   '🏢 Installing the Virtual Office...',
    officeInstalled:    notes => `✅ Virtual Office ready (${notes})`,
    officeSkipped:      '⏭️  Virtual Office not installed (add it later with aw office --install)',
    officeConcurrency:  n => `⚙️  The bridge may run ${n} workers at once (interconnect/model-budget-policy.local.json — editable)`,
    officeCodexTrust:   '💡 Codex: codex commands the office launches get notify passed explicitly; for codex sessions you open yourself, trust this folder first so .codex/config.toml applies (see office/README.md)',
    officeNext:         d => `   4. Open the office: cd ${d} && aw office`,
    officeNotInstalled: d => `❌ The Virtual Office is not installed in ${d}\n   Install it: aw office --install`,
    officeHooksRemoved: '✅ Removed the office hooks from .claude/settings.json',
    officeStarting:     '🐱 Starting the Virtual Office...',
    drawBadId:          '❌ Use aw office --draw <persona-id> [--dry-run] with a 1–64 character ID using a–z, 0–9, _ or -, starting with a letter or digit.',
    drawUnsafePath:     file => `❌ Could not resolve the sprite output path inside the workspace (${file})`,
    drawRequest:        (id, file) => `🎨 Task ${id} for timsum@codex → ${file}`,
    drawDryRun:         model => `✅ Bridge validated the packet (${model}). Run again without --dry-run to draw the sprite.`,
    drawReady:          file => `✅ Sprite available at ${file}`,
    drawMissing:        file => `❌ The bridge finished, but the sprite file is missing at ${file}`,
    drawFailed:         detail => `❌ aw office --draw failed (${detail})`,
    fontInstalled:      (name, file) => `🔤 Using font "${name}" — copied to .office/fonts/${file} (local only, never committed)`,
    fontLicense:        '   ⚖️  Commercial fonts often forbid redistribution — do not commit or share this file (.office/ is gitignored)',
    fontRemoved:        '🔤 Custom font removed — back to the system font',
    fontNone:           '🔤 No custom font was set',
    fontMissingArg:     '❌ Give a font file: aw office --font <file .ttf|.otf|.woff|.woff2>  (or --font none to remove it)',
    fontError:          (code, detail) => `❌ Cannot use this font: ${detail}`,
    uploadsCleaned:     (n, age) => `🧹 Removed ${n} Office Console image upload(s)${age ? ` older than ${age}` : ' (all)'} — .office/uploads/ and bridge copies`,
    badOlderThan:       '❌ --older-than takes a duration such as 7d, 12h, 30m (or 0 = everything)',
    foldersTitle:       '📁 Folders the office agents may read / write',
    foldersWorkspace:   '   workspace (read + write, always):',
    foldersExtra:       '   extra folders (office/config.json extraFolders):',
    foldersNone:        '   (none — add one with aw office --allow <folder> --read|--write)',
    foldersMode:        mode => (mode === 'write' ? 'read + write' : 'read only'),
    foldersStale:       '⚠️ not usable',
    foldersCodex:       '   ℹ️  Codex can only be limited for writes — Codex reads are not limited (it can read any file on this machine)',
    foldersProtected:   '   🛡️  Never writable, even inside the workspace: office/, scripts/, interconnect/, package.json, node_modules/ and .claude/ .codex/ .agents/ .git/ .vscode/ .mcp.json of every writable folder',
    foldersPdpa:        '   🔒 Extra folders may hold personal data (PDPA) — allow only what is needed, and use --read when no writes are needed',
    folderAllowed:      (d, mode) => `✅ Allowed ${d} (${mode === 'write' ? 'read + write' : 'read only'}) — applies to the agents' next turn`,
    folderRemoved:      d => `✅ Removed ${d} from the allowed folders`,
    folderBothModes:    '❌ Pick one: --read or --write',
    folderMissingArg:   '❌ Give a folder: aw office --allow <folder> [--read|--write]  ·  aw office --disallow <folder>',
    folderError:        (msg) => `❌ Cannot allow this folder: ${msg}`,
    notWorkflow:        d => `❌ No agents-workflow found at '${d}' — run inside a workspace or pass --workspace`,
    projectMd: (n, now) => `# ${n}\n\n## Project Info\n- Name: ${n}\n- Created: ${now}\n- Workspace: workspace-${n}/\n- Template: agents-workflow\n\n## Tech Stack\n<!-- TODO: specify tech stack for this project -->\n\n## Team\n- Orchestrator: Angpao (อั่งเปา)\n- Dev Lead: Phayu (พายุ)\n- QA Lead: Taifoon (ใต้ฝุ่น)\n- UX/UI: Timsum (ติ่มซำ)\n`,
    memoryMd: n => `# Memory Index — ${n}\n\n_No memories yet — Angpao will record during sessions_\n`,
  },
}

// ─── helpers ──────────────────────────────────────────────────────────────────

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  return new Promise(res => rl.question(question, ans => { rl.close(); res(ans) }))
}

// --yes answers every prompt with its default; an explicit flag always wins over a prompt.
async function chooseLang() {
  if (flags.lang === 'th' || flags.lang === 'en') return flags.lang
  if (flags.yes) return 'en'
  const raw = await ask(MSGS.th.langPrompt)
  return raw.trim() === '1' ? 'th' : 'en'
}

async function chooseTool(m) {
  if (['claude', 'codex', 'both'].includes(flags.tool)) return flags.tool
  if (flags.yes) return 'claude'
  const n = (await ask(m.toolPrompt)).trim()
  return n === '2' ? 'codex' : n === '3' ? 'both' : 'claude'
}

async function chooseOffice(question, defaultYes) {
  if (flags.office) return true
  if (flags['no-office']) return false
  if (flags.yes) return defaultYes
  const a = (await ask(question)).trim().toLowerCase()
  if (!a) return defaultYes
  return a === 'y' || a === 'yes' || a === 'ใช่'
}

// 1.6.0 > 1.5.0; non-numeric parts compare as 0. Used so self-update never downgrades.
function isNewer(latest, current) {
  const a = String(latest).split('.').map(n => parseInt(n, 10) || 0)
  const b = String(current).split('.').map(n => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) { if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0) }
  return false
}

// Round 14: git on the workflow folder — an office agent may have planted config in a repo there, so fsmonitor, hooks,
// pagers, editors, external diff and prompts are off, GIT_DIR-style overrides from the environment are dropped, and
// no shell is involved (argv). (The user's global/system config still applies: it is not agent-writable.)
// r19 (QA r18 ❌ flaky ENOTEMPTY): automatic maintenance / gc are off too — git ≥ 2.4x may detach a background
// maintenance run after a commit that keeps writing .git/objects after `aw` returned.
const GIT_SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=cat', '-c', 'core.editor=false',
  '-c', 'diff.external=', '-c', 'core.sshCommand=false', '-c', 'safe.bareRepository=explicit', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0',
  '-c', 'commit.gpgSign=false', '-c', 'tag.gpgSign=false']
function gitEnv() {
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/^GIT_/.test(k) && !/^GIT_(CONFIG_GLOBAL|AUTHOR_|COMMITTER_)/.test(k)) delete env[k]
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat' }
}
function gitRun(args, cwd, opts = {}) {
  return spawnSync('git', [...GIT_SAFE, ...args], { cwd: resolve(cwd), env: gitEnv(), encoding: 'utf8', stdio: 'pipe', shell: false, windowsHide: true, ...opts })
}
const gitOk = (args, cwd) => gitRun(args, cwd).status === 0

function run(cmd, cwd = '.', silent = false) {
  try {
    execSync(cmd, { cwd: resolve(cwd), stdio: silent ? 'pipe' : 'inherit' })
    return true
  } catch {
    return false
  }
}

function getSelfVersion() {
  try { return require('../package.json').version } catch { return null }
}

function getLatestNpmVersion(pkg) {
  try {
    return execSync(`npm view ${pkg} version`, { stdio: 'pipe', timeout: 8000 }).toString().trim()
  } catch { return null }
}

function quoteCliDisplayArg(value) {
  return `"${String(value).replace(/"/g, '\\"')}"`
}

// User-created data and bridge runtime state that upgrade must never overwrite
const USER_DATA_PREFIXES = ['memories', 'projects', '.upgrade-backup', 'context/agent-bridge-runs', 'context/agent-bridge-packets', 'tasks', 'research', '.office']
const USER_DATA_FILES    = ['PROJECT.md', 'context/session-state.json', 'context/agent-bridge-ledger.jsonl', 'context/agent-bridge.lock', 'interconnect/model-budget-policy.local.json']
// User-editable once installed: never overwritten when it already exists in the workspace
const USER_EDITABLE_ONCE = ['office/config.json']

// Files removed from the template since v1.0.0 that may still exist in older installs.
// aw upgrade deletes these (office-only files only when office is installed; never user data).
const REMOVED_TEMPLATE_FILES = [
  // v1.9.0: console mode removed — chat UI files no longer exist in the template
  'office/web/console.js',
  'office/web/proposals.js',
  'office/web/chatscroll.js',
  'office/lib/chat.mjs',
  'office/lib/access.mjs',
]

function isUserData(relPath) {
  const norm = relPath.replace(/\\/g, '/')
  return USER_DATA_PREFIXES.some(p => norm === p || norm.startsWith(p + '/')) ||
         USER_DATA_FILES.includes(norm) ||
         /^context\/agent-bridge\.lock\.\d+$/.test(norm) || norm === 'context/agent-bridge-ledger.jsonl.mutex'
}

const isOfficePath = relPath => relPath.replace(/\\/g, '/').startsWith('office/')
const isRuntimeJunk = relPath => /(^|\/)(__pycache__|node_modules)(\/|$)|\.pyc$|\.DS_Store$/.test(relPath.replace(/\\/g, '/'))
// Package-development tools (sprite generator + preview.png, r20 layout generator): never copied into a workspace or published
const isDevOnly = relPath => /^(office\/)?tools(\/|$)/.test(relPath.replace(/\\/g, '/')) || relPath.replace(/\\/g, '/') === KNOWN_BASES_FILE

// ─── Virtual Office (template/office/) ────────────────────────────────────────

const OFFICE_SRC = join(TEMPLATE_SRC, 'office')
const OFFICE_CONCURRENCY = 3

const importEsm = file => import(pathToFileURL(file).href)
const officeInstalled = dir => existsSync(join(dir, 'office', 'server.mjs'))
// The workspace's own office when installed; otherwise this package's bundled copy (for aw ask / aw handoff).
const officeCode = dir => (officeInstalled(dir) ? join(dir, 'office') : OFFICE_SRC)

function readJsonSafe(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return fallback }
}

// Every workspace write of init / upgrade goes through a writer: fsWriter (init, plain atomic writes) or the upgrade
// journal (snapshot + durable backup + rollback). Both: write(rel, buf, mode) · remove(rel).
function fsWriter(root) {
  return {
    write: (rel, buf, mode) => writeAtomic(join(root, safeRel(root, rel, { allowAw: true })), buf, mode),
    remove: rel => rmSync(join(root, safeRel(root, rel, { allowAw: true })), { force: true }),
  }
}
const writeJson = (w, rel, value) => w.write(rel, Buffer.from(JSON.stringify(value, null, 2) + '\n'))

// Keep local-only runtime data out of git for EVERY workspace (office or not): .office/, raw task packets,
// raw worker output, the bridge ledger and its locks (office/lib/paths.mjs), plus the upgrade backups and
// conflict copies (1.10.1).
async function ensureWorkspaceGitignore(dir, w = fsWriter(dir)) {
  const { missingGitignore, GITIGNORE_HEADER } = await importEsm(join(OFFICE_SRC, 'lib', 'paths.mjs'))
  const file = join(dir, '.gitignore')
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  let next = text
  const append = (header, lines) => {
    if (!lines.length) return
    next = `${next}${next && !next.endsWith('\n') ? '\n' : ''}${next.includes(header) ? '' : `${header}\n`}${lines.join('\n')}\n`
  }
  const runtime = missingGitignore(text)
  append(GITIGNORE_HEADER, runtime)
  const have = new Set(next.split(/\r?\n/).map(l => l.trim().replace(/^\//, '').replace(/\/$/, '')))
  const ours = AW_IGNORES.filter(p => !have.has(p.replace(/\/$/, '')))
  append('# aw upgrade: backups and conflict copies (local only; .aw/ itself is committed)', ours)
  if (next !== text) w.write('.gitignore', Buffer.from(next, 'utf8'))
  return [...runtime, ...ours]
}
const BACKUP_IGNORE = '.upgrade-backup-*/'
// conflict copies written next to a file by aw upgrade, and a write that was interrupted
// .aw/state/: per-machine session start markers written by the SessionStart hook (never committed; .aw/manifest.json is)
const AW_IGNORES = [BACKUP_IGNORE, '*.aw-new', '*.aw-merge', '*.aw-tmp-*', '.aw/state/']

// .gitignore does not untrack backups that an older version already committed: print the command, never run it.
function warnTrackedBackups(dir) {
  const r = gitRun(['ls-files', '--', '.upgrade-backup-*'], dir)
  const tracked = r.status === 0 ? r.stdout.split('\n').filter(Boolean) : []
  if (!tracked.length) return
  console.log(`\n⚠️  ${tracked.length} file(s) under .upgrade-backup-* are already committed. .gitignore does not untrack them. To stop tracking (files stay on disk), run:`)
  console.log('   git rm -r --cached .upgrade-backup-*')
}

// ─── Upgrade engine (1.10.1): baseline, 3-way merge, team sections ────────────
// Package-owned text files (MERGE_KINDS: every .md / .toml of the template outside office/ and user data) are merged
// three ways on `aw upgrade`: base = what aw wrote last time (.aw/baseline/<rel>.base, committed with the workspace),
// ours = the workspace file, theirs = the new package file. All three are compared after the same transforms aw
// applies (language directive, English agent files, model/effort lines owned by `aw models --sync`), with BOM and
// CRLF normalised, so an untouched workspace upgrade is a true no-op. Every other package file is package-owned and
// replaced as before (with a backup); .claude/settings.json keeps its JSON merge.
// The team section: everything from the first `<!-- local additions` (md) / `# local additions` (toml) line outside a
// code fence / TOML multi-line string to the end of the file (with a `---` line right before it) is always the user's.

const AW_DIR = '.aw'
const AW_BASELINE = `${AW_DIR}/baseline`
const AW_MANIFEST = `${AW_DIR}/manifest.json`
const AW_BASE_SUFFIX = '.base' // `.aw/baseline/CLAUDE.md` would be loaded as a nested CLAUDE.md / SKILL.md by the runtimes
const AW_JOURNAL = 'aw-backup.json'
const KNOWN_BASES_FILE = '.aw-known-bases.json' // package metadata in template/, never copied into a workspace
const AW_SKILLS = `${AW_DIR}/skills.json`
const BACKUP_PREFIX = '.upgrade-backup-'
const CONFLICT_SUFFIXES = ['.aw-new', '.aw-merge']
const posix = p => String(p).replace(/\\/g, '/')

// Every path aw reads, writes or removes in a workspace (template files, manifest keys, journal / backup entries,
// rollback and resolve targets) must be a plain relative path: no absolute / drive / UNC, no '', '.' or '..'
// segment, no NUL; never in .git (any depth); .aw/ and backup folders only where aw itself allows them; and no
// symlink or junction on the way (lstat of every existing component), so it cannot leave the workflow root.
class PathError extends Error {}
function safeRel(root, rel, { allowAw = false, allowBackup = false } = {}) {
  const n = typeof rel === 'string' ? rel.replace(/\\/g, '/') : ''
  const segs = n.split('/')
  if (!n || n.includes('\0') || n.startsWith('/') || /^[A-Za-z]:/.test(n) || segs.some(s => s === '' || s === '.' || s === '..')) throw new PathError(`unsafe path ${JSON.stringify(String(rel))}: not a plain workspace-relative path`)
  if (segs.some(s => s.toLowerCase() === '.git')) throw new PathError(`unsafe path ${JSON.stringify(n)}: inside .git`)
  const top = segs[0].toLowerCase()
  if (top === AW_DIR && !allowAw) throw new PathError(`unsafe path ${JSON.stringify(n)}: .aw/ is written by aw only`)
  if (top.startsWith(BACKUP_PREFIX) && !allowBackup) throw new PathError(`unsafe path ${JSON.stringify(n)}: inside an upgrade backup`)
  let cur = root
  for (const s of segs) {
    cur = join(cur, s)
    let st
    try { st = lstatSync(cur) } catch { break } // the rest does not exist yet
    if (st.isSymbolicLink()) throw new PathError(`unsafe path ${JSON.stringify(n)}: a symlink or junction on the way`)
  }
  return n
}
const isSafeRel = (root, rel, opts) => { try { safeRel(root, rel, opts); return true } catch { return false } }

// The team-section marker each package md/toml file ships with (the template is Thai; English workspaces get the
// English line). Detection only needs the `local additions` token, so both languages and older hand-written markers
// such as `<!-- my-team local additions — … -->` are recognised.
const TEAM_MARK = {
  md: {
    th: '<!-- local additions: กฎ บทเรียน และการปรับของทีมเขียนต่อใต้บรรทัดนี้ — aw upgrade เก็บส่วนนี้ไว้เสมอ -->',
    en: "<!-- local additions: write your team's rules, lessons and tweaks below this line — aw upgrade always keeps this part -->",
  },
  toml: {
    th: '# local additions: ค่าของทีมเขียนต่อใต้บรรทัดนี้ (อยู่ใน [table] สุดท้ายด้านบน ถ้ามี) — aw upgrade เก็บส่วนนี้ไว้เสมอ',
    en: "# local additions: your team's settings go below this line (they belong to the last [table] above, if any) — aw upgrade always keeps this part",
  },
}
const MARK_RE = { md: /^<!--[ \t]*(?:[\w.-]+[ \t]+){0,2}local additions\b/, toml: /^#[ \t]*(?:[\w.-]+[ \t]+){0,2}local additions\b/ }

// md / toml outside office/ (office code is never user-edited) — .claude/settings.json is JSON and merged elsewhere.
function mergeKind(relPath) {
  const n = posix(relPath)
  if (n.startsWith('office/') || isUserData(n) || isRuntimeJunk(n) || isDevOnly(n)) return null
  if (n.endsWith('.md')) return 'md'
  if (n.endsWith('.toml')) return 'toml'
  return null
}

// BOM + line endings: compared and merged as LF text, written back in the workspace file's own style.
function decodeText(buf) {
  let text = buf.toString('utf8')
  const bom = text.charCodeAt(0) === 0xfeff
  if (bom) text = text.slice(1)
  const crlf = (text.match(/\r\n/g) || []).length
  const lf = (text.match(/\n/g) || []).length - crlf
  return { text: text.replace(/\r\n/g, '\n'), bom, eol: crlf > lf ? '\r\n' : '\n' }
}
const encodeText = (text, style) => Buffer.from((style.bom ? '﻿' : '') + (style.eol === '\r\n' ? text.replace(/\n/g, '\r\n') : text), 'utf8')

// Iterate the lines of LF text with "is this line inside a code fence / frontmatter / TOML multi-line string".
// TOML: which lines START inside a multi-line string (""" basic with \ escapes, ''' literal). A small lexer of the
// string forms (single-line basic with escapes, literal, multi-line with up to two extra closing quotes, comments),
// so an escaped quote such as \""" never ends a string early.
function tomlInsideLines(text) {
  const inside = []
  let state = null // null | '"""' | "'''"
  for (const line of text.split('\n')) {
    inside.push(state !== null)
    let i = 0
    while (i < line.length) {
      if (state) {
        const q = state[0]
        if (state === '"""' && line[i] === '\\') { i += 2; continue }
        if (line.startsWith(state, i)) {
          let j = i + 3
          for (let extra = 0; extra < 2 && line[j] === q; extra++) j++ // """"" = two quotes of content + the delimiter
          state = null
          i = j
          continue
        }
        i++
        continue
      }
      const c = line[i]
      if (c === '#') break
      if (line.startsWith('"""', i) || line.startsWith("'''", i)) { state = line.slice(i, i + 3); i += 3; continue }
      if (c === '"') { i++; while (i < line.length && line[i] !== '"') i += line[i] === '\\' ? 2 : 1; i++; continue }
      if (c === "'") { i++; while (i < line.length && line[i] !== "'") i++; i++; continue }
      i++
    }
  }
  return inside
}

// Iterate the lines of LF text with "is this line inside a code fence / frontmatter (md) or a multi-line string (toml)".
// Markdown fences follow CommonMark: ``` or ~~~ (3+, up to 3 spaces indent) closed only by the same character, at
// least as long, with nothing but spaces after it.
function* scanLines(text, kind) {
  const lines = text.split('\n')
  const tomlInside = kind === 'toml' ? tomlInsideLines(text) : null
  let offset = 0
  let fence = null
  let front = kind === 'md' && lines[0] === '---'
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const start = offset
    offset += line.length + 1
    let inside
    if (kind === 'md') {
      inside = Boolean(fence) || front
      if (front) { if (i > 0 && /^---[ \t]*$/.test(line)) front = false }
      else if (fence) {
        const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
        if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null
      } else {
        const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
        if (open && !(open[1][0] === '`' && open[2].includes('`'))) { fence = open[1]; inside = true }
      }
    } else inside = tomlInside[i]
    yield { i, line, start, inside }
  }
}

// -> { above, block } where block (or null) runs from the team marker (plus a `---` line right before it) to EOF.
function splitTeam(text, kind) {
  let sep = -1
  for (const { line, start, inside } of scanLines(text, kind)) {
    if (inside) { sep = -1; continue }
    if (MARK_RE[kind].test(line)) {
      const at = sep >= 0 ? sep : start
      return { above: text.slice(0, at), block: text.slice(at) }
    }
    if (kind === 'md' && /^---[ \t]*$/.test(line)) sep = start
    else if (line.trim() !== '') sep = -1
  }
  return { above: text, block: null }
}

// model / effort lines that `aw models --sync` owns: masked before comparing or merging so they never conflict, and
// restored from the workspace file (then re-synced from the model table after the upgrade).
const OWNED_KEYS_TOML = /^(model|model_reasoning_effort|default_subagent_model|default_subagent_reasoning_effort)[ \t]*=.*$/
const OWNED_KEYS_MD = /^(model|effort):.*$/
const OWNED_MASK = ' \u27e6aw-synced\u27e7'
function ownedRule(relPath) {
  const n = posix(relPath)
  if (/^\.claude\/agents\/[^/]+\.md$/.test(n)) return { re: OWNED_KEYS_MD, frontmatter: true }
  if (/^\.codex\/.+\.toml$/.test(n)) return { re: OWNED_KEYS_TOML, frontmatter: false }
  return null
}
function maskOwned(text, relPath) {
  const rule = ownedRule(relPath)
  const values = {}
  if (!rule) return { text, values }
  const lines = text.split('\n')
  let eligible
  if (rule.frontmatter) {
    // YAML frontmatter only (the body may quote `model:` lines)
    const end = lines[0] === '---' ? lines.findIndex((l, i) => i > 0 && /^---[ \t]*$/.test(l)) : -1
    eligible = i => i > 0 && i < end
  } else {
    const inside = tomlInsideLines(text)
    eligible = i => !inside[i]
  }
  for (let i = 0; i < lines.length; i++) {
    const m = eligible(i) && rule.re.exec(lines[i])
    if (!m) continue
    ;(values[m[1]] = values[m[1]] || []).push(lines[i])
    lines[i] = `${m[1]}${OWNED_MASK}`
  }
  return { text: lines.join('\n'), values }
}
// Masked lines take the workspace value first (aw models --sync re-applies the table afterwards), then the package's.
function unmaskOwned(text, ...sources) {
  if (!text.includes(OWNED_MASK)) return text
  const seen = {}
  const out = []
  for (const line of text.split('\n')) {
    if (!line.endsWith(OWNED_MASK)) { out.push(line); continue }
    const key = line.slice(0, -OWNED_MASK.length)
    const n = seen[key] = (seen[key] || 0) + 1
    const hit = sources.find(v => v[key] && v[key][n - 1] !== undefined) || sources.find(v => v[key] && v[key].length)
    if (hit) out.push(hit[key][n - 1] !== undefined ? hit[key][n - 1] : hit[key][0])
  }
  return out.join('\n')
}

// 3-way merge of LF texts with `git merge-file --diff3` (no shell, temp files). -> { text, conflicts } | null (no git)
function gitMerge3(oursText, baseText, theirsText, labels) {
  if (oursText === theirsText || theirsText === baseText) return { text: oursText, conflicts: 0 }
  if (oursText === baseText) return { text: theirsText, conflicts: 0 }
  const tmp = mkdtempSync(join(os.tmpdir(), 'aw-merge-'))
  try {
    const f = name => join(tmp, name)
    writeFileSync(f('ours'), oursText)
    writeFileSync(f('base'), baseText)
    writeFileSync(f('theirs'), theirsText)
    const r = gitRun(['merge-file', '-p', '--diff3', '-L', labels[0], '-L', labels[1], '-L', labels[2], f('ours'), f('base'), f('theirs')], tmp, { maxBuffer: 64 * 1024 * 1024 })
    if (r.error || r.status === null || r.status < 0 || r.status > 127) return null
    return { text: r.stdout, conflicts: r.status }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

const joinTeam = (above, block, oursAbove) => {
  if (block === null) return above
  if (!above) return block
  if (above === oursAbove) return above + block
  return above.replace(/\n*$/, '\n\n') + block
}

// Lines of `ours` that would be lost when only the team block survives (legacy workspaces, no baseline).
function rescueLines(oursAbove, theirsText, oursBlock) {
  const known = new Set(theirsText.split('\n').map(l => l.trim()))
  for (const l of (oursBlock || '').split('\n')) known.add(l.trim())
  const out = []
  for (const raw of oursAbove.split('\n')) {
    const t = raw.trim()
    if (!t || known.has(t) || /^(-{3,}|`{3,}|~{3,}|\*{3,})$/.test(t) || t.startsWith('> **Response Language:') || t.includes(OWNED_MASK)) continue
    if (!out.includes(raw.trimEnd())) out.push(raw.trimEnd())
  }
  return out
}
function rescueBlock(kind, lines, version, lang) {
  const head = `moved here by aw upgrade ${version || ''} — please review (these lines were outside the team section)`.replace('  ', ' ')
  return kind === 'md'
    ? `\n<!-- ${head} -->\n${lines.join('\n')}\n`
    : `\n# ${head}\n${lines.map(l => `# ${l}`).join('\n')}\n`
}
const emptyTeamBlock = (kind, lang) => (kind === 'md' ? `---\n\n${TEAM_MARK.md[lang] || TEAM_MARK.md.th}\n` : `${TEAM_MARK.toml[lang] || TEAM_MARK.toml.th}\n`)

// The merge decision for one package text file.
// -> { action, content?: Buffer, awNew?: Buffer, awMerge?: Buffer, rescued?: [lines], via?: 'baseline'|'git'|'markers' }
// actions: unchanged · update (take package) · keep-user (package unchanged) · merge-clean · conflict · rescue
function mergePackageText({ relPath, kind, oursBuf, baseBuf, theirsBuf, lang, version, via }) {
  const o = decodeText(oursBuf)
  const t = decodeText(theirsBuf)
  const mo = maskOwned(o.text, relPath)
  const mt = maskOwned(t.text, relPath)
  let baseValues = {}
  const out = text => encodeText(unmaskOwned(text, mo.values, mt.values, baseValues), o)
  const result = (action, text, extra = {}) => {
    const content = text === null ? null : out(text)
    if (content && content.equals(oursBuf)) return { action: 'unchanged', via }
    return { action, content, via, ...extra }
  }
  if (mo.text === mt.text) return { action: 'unchanged', via }
  const so = splitTeam(mo.text, kind)
  const st = splitTeam(mt.text, kind)
  if (baseBuf) {
    const mb = maskOwned(decodeText(baseBuf).text, relPath)
    baseValues = mb.values
    if (mo.text === mb.text) return result('update', mt.text)
    if (mt.text === mb.text) return { action: 'keep-user', via }
    const sb = splitTeam(mb.text, kind)
    // the team section is always the user's: a user who removed the package's section keeps it removed
    const block = so.block !== null ? so.block : sb.block !== null ? null : st.block
    const merged = gitMerge3(so.above, sb.above, st.above, ['yours', 'previous package', `package ${version || 'new'}`])
    if (merged && merged.conflicts === 0) return result('merge-clean', joinTeam(merged.text, block, so.above))
    if (merged) {
      return {
        action: 'conflict', via,
        awNew: encodeText(t.text, o),
        awMerge: out(joinTeam(merged.text, block, so.above)),
        conflicts: merged.conflicts,
      }
    }
    // no git: fall through to the marker logic below (never loses a line: rescue)
    via = 'markers'
  }
  const lost = rescueLines(so.above, mt.text, so.block)
  let block = so.block !== null ? so.block : st.block
  if (lost.length) {
    if (block === null) block = emptyTeamBlock(kind, lang)
    block = block.replace(/\n*$/, '\n') + rescueBlock(kind, lost, version, lang)
  }
  const text = joinTeam(st.above, block, so.above)
  return lost.length ? result('rescue', text, { rescued: lost }) : result(so.block !== null ? 'merge-clean' : 'update', text)
}

// ─── rendering: the exact bytes aw writes for a package file in a workspace of this language ───────────────────
const LANG_DIRECTIVE =
  '> **Response Language: English** — Always respond to the user in English, ' +
  'regardless of the language used in these instruction files.\n\n'
const DIRECTIVE_FILES = ['CLAUDE.md', 'AGENTS.md', 'WORKFLOW.md', 'interconnect/worker-contract.md', 'interconnect/runtime-adapters.md', 'interconnect/model-budget-policy.md', 'persona/orchestrator.md', 'persona/dev-lead.md', 'persona/qa-lead.md', 'persona/uxui-designer.md', 'persona/researcher.md', 'interconnect/coordination.md', '.claude/skills/session-start/SKILL.md', '.claude/skills/session-end/SKILL.md', '.claude/skills/initproject/SKILL.md', '.agents/skills/session-start/SKILL.md', '.agents/skills/session-end/SKILL.md']

function renderPackageFile(relPath, srcPath, lang) {
  const n = posix(relPath)
  const localized = localizedTemplate(n, lang)
  const raw = localized || readFileSync(srcPath)
  if (lang !== 'en' || !/\.(md|toml)$/.test(n) || n.startsWith('office/')) return raw
  let text = raw.toString('utf8')
  if (n === 'CLAUDE.md') for (const [th, en] of Object.entries(THAI_AGENT_NAMES)) text = text.split(`"${th}"`).join(`"${en}"`)
  text = text.split(TEAM_MARK.md.th).join(TEAM_MARK.md.en).split(TEAM_MARK.toml.th).join(TEAM_MARK.toml.en)
  if (DIRECTIVE_FILES.includes(n)) {
    // skills must start with YAML frontmatter for runtime discovery
    const frontmatter = /^---\r?\n[\s\S]*?\r?\n---\r?\n(?:\r?\n)?/.exec(text)
    const start = frontmatter ? frontmatter[0].length : 0
    text = text.slice(0, start) + LANG_DIRECTIVE + text.slice(start)
  }
  return Buffer.from(text, 'utf8')
}

// ─── atomic writes + the upgrade journal (in-memory snapshots, on-disk backup, automatic rollback) ──────────────
function writeAtomic(file, buf, mode) {
  mkdirSync(dirname(file), { recursive: true })
  const tmpFile = `${file}.aw-tmp-${process.pid}`
  writeFileSync(tmpFile, buf, mode !== undefined ? { mode } : undefined)
  try { renameSync(tmpFile, file) } catch (err) { rmSync(tmpFile, { force: true }); throw err }
  if (mode !== undefined) { try { chmodSync(file, mode & 0o7777) } catch { /* best-effort */ } }
}
const fileMode = file => { try { return statSync(file).mode & 0o7777 } catch { return undefined } }

function listFiles(root, relDir = '') {
  const dir = relDir ? join(root, relDir) : root
  if (!existsSync(dir)) return []
  const out = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const rel = relDir ? `${relDir}/${e.name}` : e.name
    if (e.isDirectory()) out.push(...listFiles(root, rel))
    else if (e.isFile()) out.push(rel)
  }
  return out
}

// The upgrade journal: every file is snapshotted (in memory, and in the backup folder once it exists) before aw
// changes it; finalize() keeps only what really changed; restore() puts every byte back. Paths are checked with
// safeRel (no .git, no symlink / junction on the way), and only regular files are ever replaced or removed.
function createJournal(root, meta, { suffix = '', allowBackup = false } = {}) {
  const orig = new Map()
  const restorers = new Map() // rel → fn(original) used by restore() instead of rewriting the file (the task log)
  let backupDir = null
  const persist = (rel, o) => {
    if (!backupDir || !o) return
    writeAtomic(join(backupDir, rel), o.buf, o.mode)
  }
  const j = {
    get backupDir() { return backupDir },
    snap(rel) {
      rel = safeRel(root, posix(rel), { allowAw: true, allowBackup })
      if (orig.has(rel)) return
      const file = join(root, rel)
      let o = null
      const st = lstatSync(file, { throwIfNoEntry: false })
      if (st && !st.isFile()) throw new PathError(`${rel} is not a regular file (${st.isDirectory() ? 'a directory' : 'a link or special file'}); aw will not replace it`)
      if (st) o = { buf: readFileSync(file), mode: st.mode & 0o7777 }
      orig.set(rel, o)
      persist(rel, o)
      if (backupDir) j.writeJournal('in-progress') // a crash leaves a usable journal for aw upgrade --rollback
    },
    snapTree(relDir) { for (const rel of listFiles(root, relDir)) j.snap(rel) },
    onRestore(rel, fn) { restorers.set(posix(rel), fn) },
    ensureBackup() {
      if (backupDir) return
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      let dir = join(root, `${BACKUP_PREFIX}${ts}${suffix}`)
      for (let k = 1; existsSync(dir); k++) dir = join(root, `${BACKUP_PREFIX}${ts}${suffix}-${k}`)
      mkdirSync(dir, { recursive: true })
      backupDir = dir
      for (const [rel, o] of orig) persist(rel, o)
      j.writeJournal('in-progress')
    },
    write(rel, buf, mode) {
      j.snap(rel)
      j.ensureBackup()
      failpoint('write')
      writeAtomic(join(root, posix(rel)), buf, mode)
    },
    remove(rel) {
      j.snap(rel)
      j.ensureBackup()
      rmSync(join(root, posix(rel)), { force: true })
      pruneEmptyParents(root, posix(rel))
    },
    changes() {
      const out = []
      for (const [rel, o] of orig) {
        const st = lstatSync(join(root, rel), { throwIfNoEntry: false })
        const now = st && st.isFile() ? readFileSync(join(root, rel)) : null
        if (o === null && now === null) continue
        if (o && now && o.buf.equals(now)) continue
        out.push({ rel, added: o === null, removed: now === null })
      }
      return out.sort((a, b) => a.rel.localeCompare(b.rel))
    },
    writeJournal(status, changes) {
      if (!backupDir) return
      const list = changes || [...orig].map(([rel, o]) => ({ rel, added: o === null }))
      const body = { format: 1, status, ...meta, changed: list.filter(c => !c.added).map(c => c.rel), added: list.filter(c => c.added).map(c => c.rel) }
      writeAtomic(join(backupDir, AW_JOURNAL), Buffer.from(JSON.stringify(body, null, 2) + '\n'))
    },
    // keep only the files that really changed; no backup folder when nothing changed
    finalize() {
      const changes = j.changes()
      if (!changes.length) { if (backupDir) rmSync(backupDir, { recursive: true, force: true }); backupDir = null; return changes }
      j.ensureBackup()
      const keep = new Set(changes.filter(c => !c.added).map(c => c.rel))
      for (const rel of listFiles(backupDir)) {
        if (rel !== AW_JOURNAL && !keep.has(rel)) rmSync(join(backupDir, rel), { force: true })
      }
      removeEmptyDirs(backupDir)
      j.writeJournal('complete', changes)
      return changes
    },
    restore() {
      const errors = []
      for (const [rel, o] of orig) {
        try {
          if (restorers.has(rel)) restorers.get(rel)(o)
          else if (o) writeAtomic(join(root, rel), o.buf, o.mode)
          else { rmSync(join(root, rel), { force: true }); pruneEmptyParents(root, rel) }
        } catch (err) { errors.push(`${rel}: ${err.message}`) }
      }
      if (backupDir && !errors.length) rmSync(backupDir, { recursive: true, force: true })
      return errors
    },
  }
  return j
}

// Folders left empty by a removed file (up to, never including, the root) go too: a rollback leaves no empty .aw/.
function pruneEmptyParents(root, rel) {
  let d = dirname(join(root, rel))
  while (d.startsWith(root + sep) && d !== root) {
    try { if (readdirSync(d).length) return; rmdirSync(d) } catch { return }
    d = dirname(d)
  }
}

function removeEmptyDirs(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue
    const sub = join(dir, e.name)
    removeEmptyDirs(sub)
    if (!readdirSync(sub).length) rmSync(sub, { recursive: true, force: true })
  }
}

// Test hook (package tests only): AW_UPGRADE_FAILPOINT=write:<n> | baseline throws inside the upgrade so the
// automatic rollback can be verified. Unset in normal use.
let failpointWrites = 0
function failpoint(stage) {
  const fp = process.env.AW_UPGRADE_FAILPOINT
  if (!fp) return
  if (stage === 'write') {
    const m = /^write:(\d+)$/.exec(fp)
    if (m && ++failpointWrites > Number(m[1])) throw new Error(`failpoint ${fp}`)
  } else if (fp === stage) throw new Error(`failpoint ${fp}`)
}

// ─── baseline / manifest ───────────────────────────────────────────────────────────────────────────────────────
const sha256 = buf => createHash('sha256').update(buf).digest('hex')
const baselineRel = rel => `${AW_BASELINE}/${posix(rel)}${AW_BASE_SUFFIX}`
// a conflict's package version, kept until `aw upgrade --resolve` makes it the base
const pendingRel = rel => `${AW_BASELINE}/${posix(rel)}.new`

// The manifest, with every key checked (plain relative path, a package text file, outside .aw/.git/backups).
function readManifest(dir) {
  const m = readJsonSafe(join(dir, AW_MANIFEST), null)
  if (!m || typeof m !== 'object' || !m.files || typeof m.files !== 'object' || Array.isArray(m.files)) return null
  const files = {}
  const rejected = []
  for (const [rel, entry] of Object.entries(m.files)) {
    if (entry && typeof entry === 'object' && typeof entry.sha256 === 'string' && mergeKind(rel) && isSafeRel(dir, rel)) files[rel] = entry
    else rejected.push(rel)
  }
  return { ...m, files, rejected }
}
const readHashed = (dir, rel, hash) => {
  if (typeof hash !== 'string') return null
  try {
    const file = join(dir, safeRel(dir, rel, { allowAw: true }))
    const st = lstatSync(file)
    if (!st.isFile()) return null
    const buf = readFileSync(file)
    return sha256(buf) === hash ? buf : null
  } catch { return null }
}
// The stored base of one file, verified against the manifest hash (a tampered / truncated base is not trusted).
function readBaseline(dir, manifest, rel) {
  const entry = manifest && manifest.files[posix(rel)]
  return entry ? readHashed(dir, baselineRel(rel), entry.sha256) : null
}
function readPending(dir, manifest, rel) {
  const entry = manifest && manifest.files[posix(rel)]
  return entry && entry.pending ? readHashed(dir, pendingRel(rel), entry.pending.sha256) : null
}

// Short hash of a package text file as aw compares it (BOM/CRLF normalised, model lines masked).
const knownBaseKey = (rel, buf) => sha256(Buffer.from(maskOwned(decodeText(buf).text, rel).text, 'utf8')).slice(0, 16)
let knownBasesCache = null
function knownBases() {
  if (!knownBasesCache) {
    const data = readJsonSafe(join(TEMPLATE_SRC, KNOWN_BASES_FILE), {})
    knownBasesCache = data && typeof data.files === 'object' && data.files ? data.files : {}
  }
  return knownBasesCache
}

// Legacy workspaces (≤ 1.10.0, no .aw/): the newest commit aw itself made (`aw init` / `aw upgrade`) MAY hold the
// package files aw wrote. A commit message proves nothing (old upgrades ran `git add .`), so a file from it is used
// as base only when it is byte-for-byte (normalised) a known release of that file: listed in .aw-known-bases.json
// (every released version, th + en) or what this version renders. Anything else is untrusted: the marker / rescue
// path handles that file and never drops a line. -> { read(rel) => Buffer|null, untrusted: [rel] } | null
const AW_COMMIT_GREP = '^(upgrade: agents-workflow updated to bundled template|init: fresh template for )'
function gitBaselineReader(dir) {
  const prefix = gitRun(['rev-parse', '--show-prefix'], dir)
  if (prefix.status !== 0) return null
  const log = gitRun(['log', '-1', '--format=%H', '-E', `--grep=${AW_COMMIT_GREP}`], dir)
  const commit = log.status === 0 ? log.stdout.trim() : ''
  if (!/^[0-9a-f]{40,64}$/.test(commit)) return null
  const pre = prefix.stdout.trim()
  const known = knownBases()
  const untrusted = []
  const read = (rel, srcPath) => {
    const r = gitRun(['show', `${commit}:${pre}${posix(rel)}`], dir, { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 })
    if (r.status !== 0 || !Buffer.isBuffer(r.stdout)) return null
    const key = knownBaseKey(rel, r.stdout)
    const listed = Array.isArray(known[rel]) && known[rel].includes(key)
    const current = srcPath && ['th', 'en'].some(l => knownBaseKey(rel, renderPackageFile(rel, srcPath, l)) === key)
    if (listed || current) return r.stdout
    untrusted.push(rel)
    return null
  }
  return { read, untrusted, commit }
}

// Write .aw/baseline + manifest. entries: [{ rel, buf }]; pending: Map rel → package version of an open conflict.
// Stale bases are pruned. `put(rel, buf)` / `del(rel)` do the IO (the journal during an upgrade).
function writeBaseline(dir, entries, { lang, version, put, del, pending = new Map() }) {
  const old = readManifest(dir)
  const files = {}
  const transform = lang === 'en' ? 'lang=en' : 'lang=th'
  const want = new Map()
  for (const { rel, buf } of entries.sort((a, b) => a.rel.localeCompare(b.rel))) {
    files[rel] = { sha256: sha256(buf), transform }
    want.set(baselineRel(rel), buf)
    const p = pending.get(rel)
    if (p) {
      files[rel].pending = { sha256: sha256(p), packageVersion: version || null }
      want.set(pendingRel(rel), p)
    }
  }
  for (const [rel, buf] of want) {
    let same = false
    try { same = readFileSync(join(dir, rel)).equals(buf) } catch { /* missing */ }
    if (!same) put(rel, buf)
  }
  for (const rel of listFiles(dir, AW_BASELINE)) if (!want.has(rel)) del(rel)
  const sameFiles = old && old.packageVersion === (version || null) && old.lang === lang && JSON.stringify(old.files) === JSON.stringify(files) && !old.rejected.length
  if (sameFiles) return false
  const now = new Date().toISOString()
  const manifest = {
    _readme: 'Written by aw init / aw upgrade: the package version of every package-owned text file this workspace received (base of the 3-way merge on the next aw upgrade). Commit it with the workspace; do not edit.',
    format: 1, packageVersion: version || null, lang, createdAt: (old && old.createdAt) || now, updatedAt: now, files,
    ...(old && old.codexHooks ? { codexHooks: old.codexHooks } : {}),
  }
  put(AW_MANIFEST, Buffer.from(JSON.stringify(manifest, null, 2) + '\n'))
  return true
}

// 1.5.0 workspaces may already have committed bridge runtime files; .gitignore does not untrack them.
function warnTrackedRuntime(dir) {
  const r = gitRun(['ls-files', '--', 'context/agent-bridge-packets', 'context/agent-bridge-runs', 'context/agent-bridge-ledger.jsonl', '.office'], dir)
  const tracked = r.status === 0 ? r.stdout.split('\n').filter(Boolean) : []
  if (!tracked.length) return
  console.log(`\n⚠️  ${tracked.length} bridge/office runtime file(s) are already committed (raw task text / worker output).`)
  console.log('   .gitignore does not untrack them. Review, then run:')
  console.log('   git rm -r --cached context/agent-bridge-packets context/agent-bridge-runs context/agent-bridge-ledger.jsonl .office')
}

// Merge the template's .claude/settings.json over the user's file (user keys win; permission lists are
// unioned; hook entries added once). Falls back to the template file only when the user's file is not JSON.
async function mergeTemplateSettings(srcPath, dir, w = fsWriter(dir)) {
  const rel = '.claude/settings.json'
  const { mergeClaudeSettings } = await importEsm(join(OFFICE_SRC, 'lib', 'settings.mjs'))
  let mine
  try { mine = JSON.parse(readFileSync(join(dir, rel), 'utf8')) } catch { mine = null }
  if (!mine || typeof mine !== 'object' || Array.isArray(mine)) { w.write(rel, readFileSync(srcPath)); return 'replaced (yours was not valid JSON — see the backup)' }
  const { settings, changed } = mergeClaudeSettings(mine, JSON.parse(readFileSync(srcPath, 'utf8')))
  if (changed) writeJson(w, rel, settings)
  return changed ? 'merged (your permissions, hooks and statusLine kept)' : 'already up to date'
}

// Merge the office hook block into .claude/settings.json (idempotent; keeps permissions and other hooks).
async function wireClaudeHooks(dir, w = fsWriter(dir)) {
  const { mergeClaudeSettings } = await importEsm(join(OFFICE_SRC, 'lib', 'settings.mjs'))
  const block = readJsonSafe(join(dir, 'office', 'claude-settings.office.json'), null) || readJsonSafe(join(OFFICE_SRC, 'claude-settings.office.json'), {})
  const existing = readJsonSafe(join(dir, '.claude', 'settings.json'), {})
  const { settings, changed, notes } = mergeClaudeSettings(existing, block)
  if (changed) writeJson(w, '.claude/settings.json', settings)
  return notes
}

// Bridge concurrency for office users lives in the bridge's own local override (never in the shared policy).
function seedBridgeConcurrency(dir, w = fsWriter(dir)) {
  const current = readJsonSafe(join(dir, 'interconnect', 'model-budget-policy.local.json'), null)
  if (current && current.limits && current.limits.maxConcurrentCliWorkflows !== undefined) return current.limits.maxConcurrentCliWorkflows
  const next = current || { _readme: 'Local overrides merged over model-budget-policy.json by scripts/agent_bridge.py. `aw upgrade` never overwrites this file. Remove a key to fall back to the shared policy.' }
  next.limits = { ...(next.limits || {}), maxConcurrentCliWorkflows: OFFICE_CONCURRENCY }
  writeJson(w, 'interconnect/model-budget-policy.local.json', next)
  return OFFICE_CONCURRENCY
}

// The office UI/server language = the workspace language chosen at init/upgrade (office/config.json "lang").
// Rewrites only that key; every other user setting in config.json is kept.
function recordOfficeLang(dir, lang, w = fsWriter(dir)) {
  if (lang !== 'th' && lang !== 'en') return
  const cfg = readJsonSafe(join(dir, 'office', 'config.json'), null)
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg) || cfg.lang === lang) return
  writeJson(w, 'office/config.json', { ...cfg, lang })
}

// Copy office/ (code only), wire hooks, gitignore .office/, opt the bridge into parallel slots.
async function installOffice(dir, m, lang, w = fsWriter(dir)) {
  console.log(m.officeInstalling)
  for (const { relPath, fullPath } of collectTemplateFiles(OFFICE_SRC)) {
    if (isRuntimeJunk(relPath) || isDevOnly(relPath)) continue
    const rel = `office/${posix(relPath)}`
    if (relPath === 'config.json' && existsSync(join(dir, rel))) continue // user-editable
    w.write(rel, readFileSync(fullPath), fileMode(fullPath))
  }
  recordOfficeLang(dir, lang, w)
  await ensureWorkspaceGitignore(dir, w)
  const notes = await wireClaudeHooks(dir, w)
  console.log(m.officeInstalled(notes.join(', ')))
  console.log(m.officeConcurrency(seedBridgeConcurrency(dir, w)))
  console.log(m.officeCodexTrust)
}

// The agents-workflow root for a path: the path itself, its agents-workflow/ child, or an ancestor.
function findWorkflowDir(start) {
  const isWf = d => existsSync(join(d, 'WORKFLOW.md')) && existsSync(join(d, 'persona'))
  let dir = resolve(start || '.')
  if (isWf(dir)) return dir
  if (isWf(join(dir, 'agents-workflow'))) return join(dir, 'agents-workflow')
  for (;;) {
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
    if (isWf(dir)) return dir
  }
}

// Messages follow the language chosen at init (English adds a directive to WORKFLOW.md).
function workspaceLang(dir) {
  if (flags.lang === 'th' || flags.lang === 'en') return flags.lang
  const cfgLang = readJsonSafe(join(dir, 'office', 'config.json'), {}).lang
  if (cfgLang === 'th' || cfgLang === 'en') return cfgLang
  try { return readFileSync(join(dir, 'WORKFLOW.md'), 'utf8').startsWith('> **Response Language: English**') ? 'en' : 'th' } catch { return 'en' }
}

function collectTemplateFiles(srcDir, relDir = '') {
  const results = []
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const relPath = relDir ? `${relDir}/${entry.name}` : entry.name
    const fullPath = join(srcDir, entry.name)
    if (entry.isDirectory()) results.push(...collectTemplateFiles(fullPath, relPath))
    else results.push({ relPath, fullPath })
  }
  return results
}

function toolLabel(m, tool) {
  return { claude: m.toolClaude, codex: m.toolCodex, both: m.toolBoth }[tool]
}

// r21 (QA r21): Claude Code subagent types are the frontmatter `name:` of .claude/agents/*.md, so an English
// workspace gets English agent files (the template ships the Thai ones). The office maps both name sets to roles
// (lib/paths.mjs roleFromText: "Phayu" / "พายุ", "Dev Lead" …). A frontmatter file cannot take the language
// directive (it must start with "---"), so the whole file is written in English.
const AGENT_LEAF_EN = 'Use interconnect/model-budget-policy.md: a teammate is a leaf. Do not call agents or CLIs yourself. Follow the worker contract with the role brief you were given; do not reload the session or the whole memory. Set model and effort by the budget; never inherit them from the main session.'
const AGENT_FILES_EN = {
  'dev-lead.md': {
    name: 'Phayu Dev Lead',
    head: 'description: Senior Dev Lead, son of Angpao — use for technical architecture, implementation and code review',
    who: 'Phayu', persona: 'persona/dev-lead.md', what: 'the full persona and guidelines',
    steps: ['Read `persona/dev-lead.md`', 'Read the related project files before implementing', 'Plan the approach before coding', 'Run lint / type checks before reporting done'],
  },
  'qa-lead.md': {
    name: 'Taifoon QA Lead',
    head: 'description: QA Lead, wife of Angpao — use for code review, quality gates and test strategy (read-only)',
    who: 'Taifoon', persona: 'persona/qa-lead.md', what: 'the full persona and review checklist',
    steps: ['Read `persona/qa-lead.md`', 'Read every changed file — skip nothing', 'Check against the checklist in the persona', 'Report: ✅ pass / ⚠️ should fix / ❌ must fix, with file:line references'],
    tail: 'This role is **read-only** — never modify files.',
  },
  'uxui-designer.md': {
    name: 'Timsum UX/UI Designer',
    head: 'description: UX/UI Designer, daughter of Angpao — use for UI components, design systems, accessibility and visual design',
    who: 'Timsum', persona: 'persona/uxui-designer.md', what: 'the full persona and guidelines',
    steps: ['Read `persona/uxui-designer.md`', 'Read `.claude/skills/ui-ux-pro-max/SKILL.md` (UI/UX Pro Max Skill) — **required every time**', 'Look at the existing components in the project before creating new ones', 'Check the design tokens the project uses', 'Implement following the accessibility checklist in the persona'],
  },
  'researcher.md': {
    name: 'Bonus Researcher',
    head: 'description: Research Specialist, youngest son of Angpao — use for research, information synthesis, comparing options and summarizing documents (read-only)\ntools: Read, Glob, Grep, WebSearch, WebFetch',
    who: 'Bonus', persona: 'persona/researcher.md', what: 'the full persona and guidelines',
    steps: ['Read `persona/researcher.md`', 'Read the relevant sources before concluding; keep facts and assumptions clearly apart', 'Cite the source of every conclusion (file + line, or URL)', 'Send a short, to-the-point report with options someone can decide on — do not edit project files'],
  },
}
// 1.10.0: the frontmatter model / effort of a template agent file = the bundled model table (roleDefaults → taskModels).
// `aw models --sync` (also run by aw upgrade) then applies the workspace's model-budget-policy.local.json.
const AGENT_FILE_ROLES = { 'dev-lead.md': 'phayu', 'qa-lead.md': 'taifoon', 'uxui-designer.md': 'timsum', 'researcher.md': 'bonus' }
function templateAgentModel(file) {
  const policy = readJsonSafe(join(TEMPLATE_SRC, 'interconnect', 'model-budget-policy.json'), {})
  const category = (policy.roleDefaults || {})[AGENT_FILE_ROLES[file]] || policy.defaultCategory
  const row = ((policy.taskModels || {})[category] || {}).claude
  return row && row.model && row.reasoningEffort ? `model: ${row.model}\neffort: ${row.reasoningEffort}\n` : ''
}
const THAI_AGENT_NAMES = { 'พายุ Dev Lead': 'Phayu Dev Lead', 'ใต้ฝุ่น QA Lead': 'Taifoon QA Lead', 'ติ่มซำ UX/UI Designer': 'Timsum UX/UI Designer', 'โบนัส Researcher': 'Bonus Researcher' }

// The bytes a template file should have in a workspace of this language (null = the template file as is).
function localizedTemplate(relPath, lang) {
  if (lang !== 'en') return null
  const norm = relPath.replace(/\\/g, '/')
  const m = /^\.claude\/agents\/([^/]+\.md)$/.exec(norm)
  const a = m && AGENT_FILES_EN[m[1]]
  if (!a) return null
  return Buffer.from(
    `---\nname: ${a.name}\n${a.head}\n${templateAgentModel(m[1])}---\n\nYou are **${a.who}** — read \`${a.persona}\` for ${a.what} before every task.\n\n${AGENT_LEAF_EN}\n\n\n` +
    `When you take a task:\n${a.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n${a.tail ? `\n${a.tail}\n` : ''}` +
    `\n---\n\n${TEAM_MARK.md.en}\n`,
    'utf8')
}

// Every package file of a fresh workspace as aw renders it for this language (English agent files, CLAUDE.md
// subagent_type examples, the Response-Language directive, the English team-section marker). init only: the copy is
// the template, so each file is rendered exactly once.
function renderWorkspace(dir, lang) {
  if (lang !== 'en') return
  for (const { relPath, fullPath } of collectTemplateFiles(TEMPLATE_SRC)) {
    if (isOfficePath(relPath) || isRuntimeJunk(relPath) || !existsSync(join(dir, relPath))) continue
    const buf = renderPackageFile(relPath, fullPath, lang)
    if (!buf.equals(readFileSync(fullPath))) writeAtomic(join(dir, relPath), buf, fileMode(fullPath))
  }
}

// The baseline entries of a workspace: every package text file it has, as rendered for its language.
function packageTextFiles() {
  return collectTemplateFiles(TEMPLATE_SRC).filter(({ relPath }) => mergeKind(relPath))
}

// The cross-CLI bridge and task-log helper need Python 3.9+; never fatal.
// Returns { version, ok } for the best interpreter found, or null when none parses.
function detectPython() {
  let older = null
  for (const bin of ['python', 'python3']) {
    try {
      const out = execSync(`${bin} --version`, { stdio: 'pipe', timeout: 5000 }).toString().trim()
      const match = out && out.match(/(\d+)\.(\d+)/)
      if (!match) continue // unexpected output — treat as not found
      const major = Number(match[1])
      const minor = Number(match[2])
      if (major > 3 || (major === 3 && minor >= 9)) return { version: out, ok: true }
      if (!older) older = { version: out, ok: false }
    } catch { /* not installed on this PATH — try the next name */ }
  }
  return older
}

function reportPython(m) {
  let py = null
  try { py = detectPython() } catch { py = null }
  if (!py) console.log(m.bridgeMissing)
  else if (py.ok) console.log(m.bridgeReady(py.version))
  else console.log(m.bridgeTooOld(py.version))
}

// ─── skills (1.10.1): staged download + the same keep-yours rules as package files ────────────────────────────
// The external skills aw installs: cloned into a temp dir first (a failed clone changes nothing), then applied file
// by file through the writer (journal during an upgrade: backed up, rolled back on failure). .aw/skills.json records
// what aw installed (sha256 per file) so a refresh can tell a file you changed from an old package file:
//   unchanged → nothing · yours untouched → updated · package unchanged since → yours kept · both changed → yours
//   kept + <file>.aw-new (resolve with aw upgrade --resolve) · dropped by the package → removed only if untouched.
// Files aw never installed (your own files, custom skills) are never replaced or removed. Without a record (a
// workspace from ≤ 1.10.0) differing package files are replaced with a backup and extra files are kept.
const SKILL_SOURCES = [
  { id: 'ui-ux-pro-max', repo: UXUI_SKILL_REPO, env: 'AW_SKILL_REPO_UIUX', skills: [['ui-ux-pro-max', '']] },
  { id: 'agent-skills', repo: ADDYOSMANI_SKILL_REPO, env: 'AW_SKILL_REPO_ADDY',
    skills: ['planning-and-task-breakdown', 'code-review-and-quality', 'security-and-hardening', 'api-and-interface-design', 'debugging-and-error-recovery'].map(s => [s, `skills/${s}`]) },
]
const SKILL_TREES = ['.claude/skills', '.agents/skills']
// Codex loads skills from .agents/skills/, Claude Code from .claude/skills/. session-start / session-end ship in both
// trees already; initproject is Claude-only.
const MIRROR_SKIP = ['session-start', 'session-end', 'initproject']
const isSidecar = rel => CONFLICT_SUFFIXES.some(s => rel.endsWith(s)) || /\.aw-tmp-\d+$/.test(rel)

// Regular files under root/relDir (relative to relDir), never following links, skipping .git and aw sidecars.
function walkFiles(root, relDir = '') {
  const out = []
  const visit = (abs, rel) => {
    let entries
    try { entries = readdirSync(abs, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (e.name.toLowerCase() === '.git') continue
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) visit(join(abs, e.name), r)
      else if (e.isFile() && !isSidecar(r)) out.push(r)
    }
  }
  const start = relDir ? join(root, relDir) : root
  const st = lstatSync(start, { throwIfNoEntry: false })
  if (st && st.isDirectory()) visit(start, '')
  return out
}

function fetchSkills() {
  const tmp = mkdtempSync(join(os.tmpdir(), 'aw-skills-'))
  const fetched = []
  const failed = []
  try {
    for (const s of SKILL_SOURCES) {
      const dst = join(tmp, s.id)
      const r = gitRun(['clone', '--depth', '1', '--quiet', '--', process.env[s.env] || s.repo, dst], tmp)
      if (r.status !== 0) { failed.push(s.id); continue }
      try {
        const sets = s.skills.map(([skill, sub]) => {
          const root = sub ? join(dst, sub) : dst
          const files = new Map()
          for (const rel of walkFiles(root)) {
            const f = join(root, rel)
            files.set(rel, { buf: readFileSync(f), mode: statSync(f).mode & 0o7777 })
          }
          if (!files.size) throw new Error(`${s.id}: ${sub || '/'} is empty`)
          return { source: s.id, skill, files }
        })
        fetched.push(...sets)
      } catch { failed.push(s.id) }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  return { fetched, failed }
}

function readSkillsRecord(dir) {
  const rec = readJsonSafe(join(dir, AW_SKILLS), null)
  const dirs = {}
  if (rec && rec.dirs && typeof rec.dirs === 'object') {
    for (const [base, v] of Object.entries(rec.dirs)) {
      if (!v || typeof v.files !== 'object' || !SKILL_TREES.some(t => base.startsWith(`${t}/`)) || !isSafeRel(dir, base)) continue
      dirs[base] = { source: v.source, files: { ...v.files }, ...(v.pending && typeof v.pending === 'object' ? { pending: { ...v.pending } } : {}) }
    }
  }
  return { format: 1, dirs }
}

// -> { actions: [{ rel, action, buf?, mode? }], record } — nothing is written here
function planSkills(dir, fetched) {
  const record = readSkillsRecord(dir)
  const actions = []
  const roots = gitlinkRoots(dir)
  for (const { source, skill, files } of fetched) {
    for (const tree of SKILL_TREES) {
      const base = `${tree}/${skill}`
      if (!isSafeRel(dir, base)) { actions.push({ rel: base, action: 'skip-unsafe' }); continue }
      // a skill folder that is a submodule / its own repo: never written into (a refresh would dirty someone else's checkout)
      const link = gitlinkOf(dir, base, roots)
      if (link) { actions.push({ rel: base, action: 'skip-submodule', repo: link }); continue }
      const old = record.dirs[base]
      const rec = old ? old.files : null
      const next = {}
      const pending = {}
      for (const [rel, inc] of files) {
        const full = `${base}/${rel}`
        const incSha = sha256(inc.buf)
        if (!isSafeRel(dir, full)) { actions.push({ rel: full, action: 'skip-unsafe' }); continue }
        const st = lstatSync(join(dir, full), { throwIfNoEntry: false })
        if (st && !st.isFile()) { actions.push({ rel: full, action: 'skip-unsafe' }); if (rec && rec[rel]) next[rel] = rec[rel]; continue }
        const cur = st ? readFileSync(join(dir, full)) : null
        const curSha = cur ? sha256(cur) : null
        next[rel] = incSha
        if (!cur) actions.push({ rel: full, action: 'add', buf: inc.buf, mode: inc.mode })
        else if (curSha === incSha) { /* up to date */ }
        else if (!rec || rec[rel] === curSha) actions.push({ rel: full, action: 'update', buf: inc.buf, mode: inc.mode, legacy: !rec })
        else if (rec[rel] === incSha) { actions.push({ rel: full, action: 'keep-user' }); next[rel] = rec[rel] }
        else {
          actions.push({ rel: full, action: 'conflict', awNew: inc.buf })
          if (rec[rel]) next[rel] = rec[rel]
          else delete next[rel]
          pending[rel] = incSha
        }
      }
      for (const rel of walkFiles(dir, base)) {
        if (files.has(rel)) continue
        const full = `${base}/${rel}`
        if (!isSafeRel(dir, full)) continue
        if (rec && rec[rel] && sha256(readFileSync(join(dir, full))) === rec[rel]) actions.push({ rel: full, action: 'remove' })
        else if (rec && rec[rel]) actions.push({ rel: full, action: 'keep-removed' })
        // never recorded: your own file — kept, never reported as a change
      }
      record.dirs[base] = { source, files: next, ...(Object.keys(pending).length ? { pending } : {}) }
    }
  }
  // custom skills in .claude/skills: mirrored to .agents/skills without ever replacing or removing a file there
  const managed = new Set(fetched.map(f => f.skill))
  for (const base of Object.keys(record.dirs)) managed.add(base.split('/').pop())
  const claudeSkills = join(dir, '.claude', 'skills')
  for (const e of (lstatSync(claudeSkills, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(claudeSkills, { withFileTypes: true }) : [])) {
    if (!e.isDirectory() || MIRROR_SKIP.includes(e.name) || managed.has(e.name)) continue
    for (const rel of walkFiles(dir, `.claude/skills/${e.name}`)) {
      const src = `.claude/skills/${e.name}/${rel}`
      const dst = `.agents/skills/${e.name}/${rel}`
      if (!isSafeRel(dir, src) || !isSafeRel(dir, dst) || lstatSync(join(dir, dst), { throwIfNoEntry: false }) || gitlinkOf(dir, dst, roots)) continue
      actions.push({ rel: dst, action: 'add', buf: readFileSync(join(dir, src)), mode: fileMode(join(dir, src)), mirror: true })
    }
  }
  return { actions, record }
}

function applySkills(dir, plan, w) {
  for (const a of plan.actions) {
    if (a.action === 'add' || a.action === 'update') w.write(a.rel, a.buf, a.mode)
    else if (a.action === 'conflict') w.write(`${a.rel}.aw-new`, a.awNew)
    else if (a.action === 'remove') w.remove(a.rel)
  }
  const next = Buffer.from(JSON.stringify(plan.record, null, 2) + '\n')
  const exists = existsSync(join(dir, AW_SKILLS))
  // nothing recorded and nothing to record (e.g. every download failed): don't create an empty record
  if (!exists && !Object.keys(plan.record.dirs || {}).length) return
  let same = false
  try { same = readFileSync(join(dir, AW_SKILLS)).equals(next) } catch { /* new */ }
  if (!same) w.write(AW_SKILLS, next)
}

function summarizeSkills(plan, fetchedResult, m) {
  const n = a => plan.actions.filter(x => x.action === a && !x.mirror).length
  const mirrored = plan.actions.filter(x => x.mirror).length
  const sources = SKILL_SOURCES.map(s => s.id)
  for (const id of sources) if (fetchedResult.failed.includes(id)) console.log(`   ⚠️  ${id}: download failed — its skills were left exactly as they were`)
  const parts = [['add', 'new'], ['update', 'updated'], ['remove', 'removed'], ['keep-user', 'kept yours'], ['conflict', 'conflict → .aw-new'], ['keep-removed', 'kept yours (dropped by the package)']]
    .map(([a, label]) => [n(a), label]).filter(([c]) => c).map(([c, label]) => `${c} ${label}`)
  const subs = plan.actions.filter(x => x.action === 'skip-submodule')
  if (subs.length) parts.push(`${subs.length} skill folder(s) are a submodule / separate repo — left untouched (update them there): ${subs.map(x => x.rel).join(', ')}`)
  if (mirrored) parts.push(`${mirrored} of your own .claude/skills file(s) copied to .agents/skills for Codex`)
  if (plan.actions.some(a => a.legacy)) parts.push('no earlier record (workspace from ≤ 1.10.0): differing files replaced, the old copies are in the backup')
  console.log(`   🧩 skills: ${parts.length ? parts.join(' · ') : 'already up to date'}`)
}

// aw init: the same path, applied with plain atomic writes.
function installSkills(workflowDir, m) {
  console.log(m.skillSetup)
  const fetchedResult = fetchSkills()
  if (fetchedResult.failed.includes('ui-ux-pro-max')) console.log(m.skillFail); else console.log(m.skillDone)
  if (fetchedResult.failed.includes('agent-skills')) console.log(m.addyFail); else console.log(m.addyDone)
  const plan = planSkills(workflowDir, fetchedResult.fetched)
  applySkills(workflowDir, plan, fsWriter(workflowDir))
  summarizeSkills(plan, fetchedResult, m)
}

// Fresh workspaces need a live context/session-state.json — WORKFLOW.md and the
// session-start skill both read it. Init only; an existing file is user data.
function seedSessionState(workflowDir, projectName, now) {
  try {
    const tplPath   = join(workflowDir, 'context', 'session-state.template.json')
    const statePath = join(workflowDir, 'context', 'session-state.json')
    if (!existsSync(tplPath)) return
    const state = JSON.parse(readFileSync(tplPath, 'utf8'))
    state.session   = `SESS-${now.slice(0, 10).replace(/-/g, '')}-INIT`
    state.started   = now
    state.updatedAt = now
    state.project   = projectName
    if (state.paths) state.paths.workflowRoot = workflowDir
    writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n', 'utf8')
  } catch { /* template missing or unreadable — not worth failing init over */ }
}

// ─── init ─────────────────────────────────────────────────────────────────────

async function initProject(projectName, parentDir = '.') {
  // 1. Language
  const lang = await chooseLang()
  const m = MSGS[lang]

  if (!projectName) {
    console.error(m.errorNoProject)
    process.exit(1)
  }

  // 2. AI tool
  const tool = await chooseTool(m)
  const label = toolLabel(m, tool)

  // 2b. Virtual Office (opt-in, default yes for new workspaces)
  const withOffice = await chooseOffice(m.officePrompt, true)

  const workspaceDir  = resolve(parentDir, `workspace-${projectName}`)
  const workflowDir   = join(workspaceDir, 'agents-workflow')
  const workspaceFile = join(workspaceDir, `${projectName}.code-workspace`)

  if (existsSync(workspaceDir)) {
    console.error(m.errorExists(workspaceDir))
    process.exit(1)
  }

  console.log(m.starting(projectName))
  console.log(m.workspaceAt(workspaceDir))

  // 3. Copy bundled template
  console.log('\n' + m.copying)
  mkdirSync(workflowDir, { recursive: true })
  cpSync(TEMPLATE_SRC, workflowDir, {
    recursive: true,
    // office/ is copied by installOffice() only when chosen; never ship runtime junk
    filter: src => {
      const rel = src.slice(TEMPLATE_SRC.length + 1)
      return !(rel === 'office' || rel.startsWith('office' + sep)) && !isRuntimeJunk(rel) && !isDevOnly(rel)
    },
  })
  console.log(m.copied)

  // 4. Language: English agent files, CLAUDE.md examples, the Response-Language directive, team-section markers
  renderWorkspace(workflowDir, lang)

  // 5. Handle AI instruction files
  // Only the entrypoints are tool-specific. WORKFLOW.md and both skill trees
  // (.claude/skills/, .agents/skills/) stay in place for every tool choice.
  console.log(m.aiSetup(label))
  if (tool === 'claude' && existsSync(join(workflowDir, 'AGENTS.md'))) rmSync(join(workflowDir, 'AGENTS.md'))
  if (tool === 'codex'  && existsSync(join(workflowDir, 'CLAUDE.md'))) rmSync(join(workflowDir, 'CLAUDE.md'))
  console.log(m.aiReady(label))
  reportPython(m)

  // 5b. Virtual Office
  if (withOffice) await installOffice(workflowDir, m, lang)
  else console.log(m.officeSkipped)

  // 6. Init git — runtime data (.office/, bridge packets/runs/ledger/locks) is gitignored first
  await ensureWorkspaceGitignore(workflowDir)
  // 6a. Baseline (.aw/): what aw wrote, so the next aw upgrade can merge three ways. Committed with the workspace.
  writeBaseline(workflowDir, packageTextFiles()
    .filter(({ relPath }) => existsSync(join(workflowDir, relPath)))
    .map(({ relPath, fullPath }) => ({ rel: posix(relPath), buf: renderPackageFile(relPath, fullPath, lang) })),
  { lang, version: getSelfVersion(), put: (rel, buf) => writeAtomic(join(workflowDir, rel), buf), del: rel => rmSync(join(workflowDir, rel), { force: true }) })
  console.log(m.gitInit)
  gitOk(['init'], workflowDir)
  gitOk(['add', '.'], workflowDir)
  gitOk(['commit', '-m', `init: fresh template for ${projectName}`], workflowDir)
  console.log(m.gitDone)

  // 7. Install skills
  console.log('')
  if (!flags['no-skills']) installSkills(workflowDir, m)

  // 8. Project files
  console.log('\n' + m.creatingFiles)
  const now = new Date().toISOString()
  writeFileSync(join(workflowDir, 'PROJECT.md'), m.projectMd(projectName, now))
  writeFileSync(join(workflowDir, 'memories', 'MEMORY.md'), m.memoryMd(projectName))
  writeFileSync(join(workflowDir, 'projects', 'task-log.jsonl'), '')
  seedSessionState(workflowDir, projectName, now)
  gitOk(['add', '.'], workflowDir)
  gitOk(['commit', '-m', `setup: ${projectName} project initialized`], workflowDir)

  // 9. VS Code workspace file
  console.log(m.wsFile)
  writeFileSync(workspaceFile, JSON.stringify({
    folders: [{ name: '🐱 agents-workflow (template)', path: './agents-workflow' }],
    settings: { 'window.title': `${projectName} — agents-workflow` },
    extensions: { recommendations: ['anthropic.claude-code'] },
  }, null, 2))
  console.log(m.wsFileDone)

  // 10. Done
  console.log('\n╔════════════════════════════════════════════════╗')
  console.log(`║  ✅ Workspace '${projectName}' ready!`)
  console.log('╚════════════════════════════════════════════════╝')
  console.log(`\n📁 ${workspaceDir}`)
  console.log(`├── ${projectName}.code-workspace`)
  console.log(`└── agents-workflow/`)
  console.log('\n' + m.teamReady)
  console.log(`🤖 AI: ${label}`)
  console.log(m.coworkNote)
  console.log('\n' + m.howToUse)
  console.log(m.step1(`${projectName}.code-workspace`))
  console.log(m.step2[tool])
  console.log(m.step3)
  if (withOffice) console.log(m.officeNext(workflowDir))
  await codexSetupFlow(workflowDir, lang === 'th')
}

// ─── upgrade ──────────────────────────────────────────────────────────────────

// The agents-workflow folder for `aw upgrade [path]`: the path itself or its agents-workflow/ child.
function upgradeTarget(targetPath, m) {
  let workflowDir = resolve(targetPath)
  if (!existsSync(join(workflowDir, 'persona'))) {
    const nested = join(workflowDir, 'agents-workflow')
    if (existsSync(join(nested, 'persona'))) workflowDir = nested
    else {
      console.error(m.upgradeNotFound(workflowDir))
      process.exit(1)
    }
  }
  return workflowDir
}

// The workspace's own settings: what `aw upgrade` keeps unless the user explicitly asks for something else.
function detectLang(dir) {
  const manifest = readManifest(dir)
  if (manifest && (manifest.lang === 'th' || manifest.lang === 'en')) return manifest.lang
  const cfgLang = readJsonSafe(join(dir, 'office', 'config.json'), {}).lang
  if (cfgLang === 'th' || cfgLang === 'en') return cfgLang
  try { return readFileSync(join(dir, 'WORKFLOW.md'), 'utf8').replace(/^﻿/, '').startsWith('> **Response Language: English**') ? 'en' : 'th' } catch { return 'th' }
}
function detectTool(dir) {
  const claude = existsSync(join(dir, 'CLAUDE.md'))
  const codex = existsSync(join(dir, 'AGENTS.md'))
  return claude && !codex ? 'claude' : codex && !claude ? 'codex' : 'both'
}
// --lang / --tool win; --yes keeps the current values; a prompt defaults (Enter) to the current values.
// Only an explicit tool choice may remove the other runtime's entrypoint.
async function chooseUpgradeSettings(dir) {
  const curLang = detectLang(dir)
  const curTool = detectTool(dir)
  let lang = curLang
  if (flags.lang === 'th' || flags.lang === 'en') lang = flags.lang
  else if (!flags.yes) {
    const a = (await ask(`🌐 ภาษา / Language (Enter = keep ${curLang}):\n  [1] ภาษาไทย (Thai)\n  [2] English\n> `)).trim()
    lang = a === '1' ? 'th' : a === '2' ? 'en' : curLang
  }
  let tool = curTool
  let toolExplicit = false
  if (['claude', 'codex', 'both'].includes(flags.tool)) { tool = flags.tool; toolExplicit = true }
  else if (!flags.yes) {
    const a = (await ask(`\n🤖 AI tool (Enter = keep ${curTool}):\n  [1] Claude Code\n  [2] Codex\n  [3] Claude Code + Codex\n> `)).trim()
    if (['1', '2', '3'].includes(a)) { tool = { 1: 'claude', 2: 'codex', 3: 'both' }[a]; toolExplicit = true }
  }
  return { lang, tool, toolExplicit: toolExplicit && tool !== curTool, curLang, curTool }
}

// Conflict copies anywhere in the workspace (outside .git, backups, runtime data).
function findSidecars(dir) {
  const out = []
  const visit = (abs, rel) => {
    let entries
    try { entries = readdirSync(abs, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (['.git', 'node_modules', '.office'].includes(e.name) || e.name.startsWith(BACKUP_PREFIX) || r === AW_DIR) continue
        visit(join(abs, e.name), r)
      } else if (e.isFile() && CONFLICT_SUFFIXES.some(s => r.endsWith(s))) out.push(r)
    }
  }
  visit(dir, '')
  return out.sort()
}
const sidecarOwner = rel => { for (const s of CONFLICT_SUFFIXES) if (rel.endsWith(s)) return rel.slice(0, -s.length); return rel }

// Per-file plan: nothing is written here (aw upgrade --dry-run prints it and stops).
function planUpgrade(dir, { lang, tool, toolExplicit, hadOffice, version }) {
  const manifest = readManifest(dir)
  const gitBase = manifest ? null : gitBaselineReader(dir)
  const entries = []
  const templateSet = new Set()
  const otherEntrypoint = tool === 'claude' ? 'AGENTS.md' : tool === 'codex' ? 'CLAUDE.md' : null
  for (const { relPath, fullPath } of collectTemplateFiles(TEMPLATE_SRC)) {
    const rel = posix(relPath)
    if (isUserData(rel) || isRuntimeJunk(rel) || isDevOnly(rel)) continue
    templateSet.add(rel)
    if (isOfficePath(rel) && !hadOffice) continue // installOffice() handles a fresh install
    if (!isSafeRel(dir, rel)) { entries.push({ rel, action: 'skip-unsafe' }); continue }
    const dst = join(dir, rel)
    if (USER_EDITABLE_ONCE.includes(rel) && existsSync(dst)) continue
    const st = lstatSync(dst, { throwIfNoEntry: false })
    if (st && !st.isFile()) { entries.push({ rel, action: 'skip-unsafe', reason: 'not a regular file' }); continue }
    if (rel === otherEntrypoint) { // the entrypoint of the runtime that was not chosen: removed only on an explicit choice
      if (st && toolExplicit) entries.push({ rel, action: 'remove', reason: `tool choice: ${tool}` })
      continue
    }
    const theirs = renderPackageFile(rel, fullPath, lang)
    if (!st) { entries.push({ rel, action: 'add', content: theirs, mode: fileMode(fullPath) }); continue }
    const ours = readFileSync(dst)
    if (rel === '.claude/settings.json') { // merged as JSON, never overwritten
      if (!theirs.equals(ours)) entries.push({ rel, action: 'settings', srcPath: fullPath })
      continue
    }
    const kind = mergeKind(rel)
    if (!kind) { // package-owned code / data: replaced (the backup keeps yours)
      if (!theirs.equals(ours)) entries.push({ rel, action: 'update', content: theirs, mode: fileMode(fullPath) })
      continue
    }
    let baseBuf = readBaseline(dir, manifest, rel)
    let via = 'baseline'
    if (!baseBuf && gitBase) { baseBuf = gitBase.read(rel, fullPath); via = 'git' }
    if (!baseBuf) via = 'markers'
    const r = mergePackageText({ relPath: rel, kind, oursBuf: ours, baseBuf, theirsBuf: theirs, lang, version, via })
    // a file whose recorded conflict merges cleanly now no longer needs the copies aw wrote for it (only copies of a
    // conflict aw recorded as pending; any other .aw-new stays and counts as pending until --resolve)
    const hadPending = Boolean(manifest && manifest.files[rel] && manifest.files[rel].pending)
    const stale = r.action === 'conflict' || !hadPending ? [] : CONFLICT_SUFFIXES.map(s => `${rel}${s}`).filter(s => lstatSync(join(dir, s), { throwIfNoEntry: false })?.isFile())
    entries.push({ rel, kind, ...r, theirs, baseBuf, mode: fileMode(dst), stale })
  }
  // Files the package no longer ships: removed when untouched, kept (and reported) when you changed them.
  if (manifest) {
    for (const rel of Object.keys(manifest.files)) {
      if (templateSet.has(rel)) continue
      const st = lstatSync(join(dir, rel), { throwIfNoEntry: false })
      if (!st || !st.isFile()) continue
      const base = readBaseline(dir, manifest, rel)
      const same = base && maskOwned(decodeText(base).text, rel).text === maskOwned(decodeText(readFileSync(join(dir, rel))).text, rel).text
      entries.push({ rel, action: same ? 'remove' : 'keep-removed', reason: 'no longer in the package' })
    }
  }
  for (const rel of REMOVED_TEMPLATE_FILES) {
    if (isOfficePath(rel) && !hadOffice) continue
    if (lstatSync(join(dir, rel), { throwIfNoEntry: false })?.isFile() && !entries.some(e => e.rel === rel)) entries.push({ rel, action: 'remove', reason: 'obsolete' })
  }
  const source = manifest ? 'baseline' : gitBase ? 'git' : 'markers'
  return { entries, source, untrusted: gitBase ? gitBase.untrusted : [], rejected: manifest ? manifest.rejected : [] }
}

const PLAN_GROUPS = [
  ['add', 'New'],
  ['update', 'Updated (package version)'],
  ['settings', 'Merged JSON settings'],
  ['merge-clean', 'Merged (your edits + package changes)'],
  ['rescue', 'Rescued (your lines moved into the team section — please review)'],
  ['conflict', 'Conflict (your file kept, package version written as <file>.aw-new)'],
  ['keep-user', 'Kept yours (package unchanged)'],
  ['remove', 'Removed'],
  ['keep-removed', 'Kept yours (no longer in the package, but you changed it)'],
  ['skip-unsafe', 'Skipped (a symlink, a folder or an unsafe path where a package file belongs — left untouched)'],
]
const PLAN_SOURCE = {
  baseline: 'base: .aw/baseline (3-way merge)',
  git: 'legacy workspace: base taken from the last aw commit in git history where it matches a released package file (3-way merge); .aw/baseline is written after this upgrade',
  markers: 'legacy workspace without a base: team sections kept by marker, other edits rescued into the team section; .aw/baseline is written after this upgrade',
}
const planMark = action => ({ add: '+', update: '~', settings: '~', 'merge-clean': '⇄', rescue: '⛑', conflict: '⚠', 'keep-user': '=', remove: '-', 'keep-removed': '!', 'skip-unsafe': '✗' })[action] || ' '
function printPlan(plan) {
  console.log(`   ${PLAN_SOURCE[plan.source]}`)
  if (plan.untrusted.length) console.log(`   ⚠️  ${plan.untrusted.length} file(s) in that commit are not a released package version (edited before it was committed?) — handled by marker + rescue instead: ${plan.untrusted.join(', ')}`)
  if (plan.rejected.length) console.log(`   ⚠️  .aw/manifest.json: ignored ${plan.rejected.length} invalid entr${plan.rejected.length === 1 ? 'y' : 'ies'} (unsafe path or not a package text file)`)
  const shown = plan.entries.filter(e => e.action !== 'unchanged')
  const stale = plan.entries.flatMap(e => e.stale || [])
  if (!shown.length && !stale.length) { console.log('   ✅ All template files are already up to date'); return }
  for (const [action, title] of PLAN_GROUPS) {
    const list = shown.filter(e => e.action === action)
    if (!list.length) continue
    console.log(`\n   ${title} (${list.length}):`)
    for (const e of list) console.log(`     ${planMark(action)} ${e.rel}${e.reason ? `  (${e.reason})` : ''}${e.via && e.via !== 'baseline' && action !== 'update' ? `  [${e.via}]` : ''}`)
  }
  if (stale.length) {
    console.log(`\n   Cleared conflict copies (the file merges cleanly now) (${stale.length}):`)
    stale.forEach(s => console.log(`     - ${s}`))
  }
}

// model / effort lines of .claude/agents and .codex follow the workspace model table — through the writer; errors
// propagate (an upgrade whose model sync fails is rolled back, never reported as a success).
async function syncModelsWith(dir, w) {
  const { syncNative, loadPolicy } = await importEsm(join(OFFICE_SRC, 'lib', 'models.mjs'))
  for (const warning of loadPolicy(dir).warnings) console.log(`   ⚠️  ${warning}`)
  const res = syncNative(dir, { writeFile: (file, text) => w.write(posix(relative(dir, file)), Buffer.from(text, 'utf8'), fileMode(file)) })
  if (res.skipped) console.log(`   ⚠️  model table sync skipped: ${res.skipped}`)
  else if (res.changed.length) console.log(`   🎛️  model table → ${res.changed.join(', ')}`)
  return res
}

// Task log v2 backfill (1.11.0): the PACKAGE's task_log.py appends one derived `migrate` row per legacy task of the
// workspace log (`migrate --log <log>`, under the same flock as every `append`; it never invents createdBy / priority).
// The log is never rewritten: a session appending at the same time loses nothing. The journal only snapshots it (backup
// + change list); its restore and `aw upgrade --rollback` remove just the backfill rows after the pre-upgrade length
// (`migrate --undo-since <bytes>`, under the lock) and keep every other row. Python missing → skipped, never fatal.
const TASK_LOG_REL = 'projects/task-log.jsonl'
const PY_NOT_FOUND = new Set([9009, 127]) // Windows Store stub / a shell's "command not found": try the next name
function runTaskLogPy(args) {
  for (const bin of process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python']) {
    const r = spawnSync(bin, [join(TEMPLATE_SRC, 'scripts', 'task_log.py'), ...args],
      { encoding: 'utf8', timeout: 60000, maxBuffer: 256 * 1024 * 1024, windowsHide: true })
    if (r.error || PY_NOT_FOUND.has(r.status) || /Python was not found/i.test(String(r.stderr || ''))) continue
    if (r.status !== 0) return { error: String(r.stderr || '').trim().split('\n').pop() || `exit ${r.status}` }
    return { stdout: String(r.stdout || '') }
  }
  return { error: 'Python 3 not found' }
}
const taskLogFile = (dir) => {
  const st = lstatSync(join(dir, TASK_LOG_REL), { throwIfNoEntry: false })
  return st && st.isFile() && isSafeRel(dir, TASK_LOG_REL) ? join(dir, TASK_LOG_REL) : null
}
function taskLogBackfill(dir) { // dry run: the rows that would be appended
  const log = taskLogFile(dir)
  if (!log) return null
  const r = runTaskLogPy(['migrate', '--dry-run', '--rows', '--log', log])
  return r.error ? r : { rows: r.stdout.split('\n').filter(l => l.trim()) }
}

// Rolling back the task log removes only the backfill rows: the pre-upgrade bytes come back exactly, and rows the team
// appended after the upgrade are kept. Node fallback (no Python, or the prefix changed): one rewrite without them.
const isBackfillLine = (line) => { try { const r = JSON.parse(line); return r && r.event === 'migrate' && r.migratedFrom === 'v1' && r.auto === true } catch { return false } }
function rollbackTaskLog(orig, cur) {
  if (!cur) return orig
  if (cur.subarray(0, orig.length).equals(orig)) {
    const tail = cur.subarray(orig.length).toString('utf8').split('\n').filter(l => l.trim() && !isBackfillLine(l))
    const sep = tail.length && orig.length && orig[orig.length - 1] !== 0x0a ? '\n' : ''
    return Buffer.concat([orig, Buffer.from(sep + tail.map(l => `${l}\n`).join(''), 'utf8')])
  }
  const kept = new Set(orig.toString('utf8').split('\n'))
  return Buffer.from(cur.toString('utf8').split('\n').filter(l => kept.has(l) || !isBackfillLine(l)).join('\n'), 'utf8')
}
function undoTaskLogBackfill(dir, orig) {
  const file = join(dir, TASK_LOG_REL)
  const cur = lstatSync(file, { throwIfNoEntry: false }) ? readFileSync(file) : null
  if (!orig) { if (cur && cur.toString('utf8').split('\n').every(l => !l.trim() || isBackfillLine(l))) { rmSync(file, { force: true }) } return }
  if (cur && cur.subarray(0, orig.length).equals(orig)) {
    const r = runTaskLogPy(['migrate', '--undo-since', String(orig.length), '--log', file])
    if (!r.error) return
  }
  const want = rollbackTaskLog(orig, cur)
  if (!cur || !cur.equals(want)) writeAtomic(file, want, fileMode(file))
}

function appendTaskLogBackfill(dir, journal) {
  const log = taskLogFile(dir)
  if (!log) return
  journal.snap(TASK_LOG_REL)   // the pre-upgrade bytes: backup, change list, rollback offset
  journal.ensureBackup()
  journal.onRestore(TASK_LOG_REL, (orig) => undoTaskLogBackfill(dir, orig && orig.buf))
  const r = runTaskLogPy(['migrate', '--json', '--log', log])
  if (r.error) { console.log(`   ⚠️  task log backfill skipped (${r.error}) — run \`python3 scripts/task_log.py migrate\` later`); return }
  let count = 0
  try { count = JSON.parse(r.stdout.trim().split('\n').pop()).count || 0 } catch { /* unreadable summary: the rows are in the log */ }
  if (count) console.log(`   🗂️  task log: ${count} legacy task(s) backfilled (event "migrate": dates, title, engine from their own rows; old lines untouched)`)
}

// Apply the plan through the journal: every touched file is snapshotted (and backed up) first, so a failure
// restores all of it.
async function applyUpgrade(dir, plan, skillPlan, journal, { lang, hadOffice, addOffice, m, version }) {
  journal.ensureBackup() // durable from the first write; removed again by finalize() when nothing changed
  for (const e of plan.entries) {
    if (['add', 'update', 'merge-clean', 'rescue'].includes(e.action)) journal.write(e.rel, e.content, e.mode)
    else if (e.action === 'settings') console.log(`   .claude/settings.json: ${await mergeTemplateSettings(e.srcPath, dir, journal)}`)
    else if (e.action === 'conflict') {
      journal.write(`${e.rel}.aw-new`, e.awNew)
      journal.write(`${e.rel}.aw-merge`, e.awMerge)
    } else if (e.action === 'remove') journal.remove(e.rel)
    for (const s of e.stale || []) journal.remove(s)
  }
  failpoint('apply')

  // office/config.json: drop keys removed in this version
  if (hadOffice || addOffice) {
    let cfg = null
    try { cfg = JSON.parse(readFileSync(join(dir, 'office', 'config.json'), 'utf8')) } catch { /* missing or unreadable — leave it */ }
    if (cfg && typeof cfg === 'object' && !Array.isArray(cfg) && 'mode' in cfg) {
      const { mode: _dropped, ...rest } = cfg
      writeJson(journal, 'office/config.json', rest)
    }
  }

  // runtime data (raw packets, worker output, ledger, locks, .office/), backups and conflict copies stay out of git
  await ensureWorkspaceGitignore(dir, journal)
  warnTrackedRuntime(dir)
  warnTrackedBackups(dir)

  // office: re-wire hooks (a template settings.json update must not drop them) or install fresh
  if (hadOffice) {
    recordOfficeLang(dir, lang, journal)
    console.log(m.officeInstalled((await wireClaudeHooks(dir, journal)).join(', ')))
  } else if (addOffice) await installOffice(dir, m, lang, journal)

  // skills downloaded before the journal started: applied with the same keep-yours rules
  if (skillPlan) applySkills(dir, skillPlan, journal)

  // native agent files follow the workspace model table (local overrides survive the package update)
  await syncModelsWith(dir, journal)

  // legacy task-log rows → one derived backfill row each, so the task map shows them (append-only, idempotent)
  appendTaskLogBackfill(dir, journal)
  failpoint('backfill')

  // the new baseline: what this upgrade wrote. A file left in conflict keeps its previous base, and the package
  // version it conflicted with is kept as pending until `aw upgrade --resolve` accepts it.
  const conflicted = new Map(plan.entries.filter(e => e.action === 'conflict').map(e => [e.rel, e]))
  const entries = []
  const pending = new Map()
  for (const { relPath, fullPath } of packageTextFiles()) {
    const rel = posix(relPath)
    if (!lstatSync(join(dir, rel), { throwIfNoEntry: false })?.isFile()) continue
    const c = conflicted.get(rel)
    const buf = c ? c.baseBuf : renderPackageFile(rel, fullPath, lang)
    if (!buf) continue
    entries.push({ rel, buf })
    if (c) pending.set(rel, c.theirs)
  }
  writeBaseline(dir, entries, { lang, version, pending, put: (rel, buf) => journal.write(rel, buf), del: rel => journal.remove(rel) })
  failpoint('baseline')
}

// Commit exactly the paths aw changed: the user's index (staged work) and every unrelated change stay as they were.
// Repo-local clean/smudge filters are switched off for these calls (an untrusted workspace cannot run code through
// `git add`); hooks, fsmonitor and signing are off for every aw git call (GIT_SAFE).
function gitFilterOff(dir) {
  const r = gitRun(['config', '--get-regexp', '^filter\\.'], dir)
  const names = new Set()
  for (const line of (r.status === 0 ? r.stdout : '').split('\n')) {
    const m = /^filter\.(.+)\.(clean|smudge|process|required)(\s|$)/.exec(line)
    if (m && !/[=\n]/.test(m[1])) names.add(m[1])
  }
  return [...names].flatMap(n => ['-c', `filter.${n}.clean=`, '-c', `filter.${n}.smudge=`, '-c', `filter.${n}.process=`, '-c', `filter.${n}.required=false`])
}
// Paths that belong to ANOTHER repository: a gitlink in the index (mode 160000, a submodule) or any folder that has
// its own .git (nested clone). The parent repo cannot commit a file inside one ("pathspec did not match"), and aw must
// not write into it either: it is someone else's checkout.
function gitlinkRoots(dir) {
  const out = new Set()
  const r = gitRun(['ls-files', '-s', '-z'], dir)
  if (r.status === 0) for (const rec of r.stdout.split('\0')) { const m = /^160000 [0-9a-f]+ \d\t(.+)$/.exec(rec); if (m) out.add(m[1]) }
  return out
}
function gitlinkOf(dir, rel, roots = gitlinkRoots(dir)) {
  const parts = posix(rel).split('/')
  let acc = ''
  for (let i = 0; i < parts.length; i++) {
    acc = acc ? `${acc}/${parts[i]}` : parts[i]
    if (roots.has(acc)) return acc
    if (i < parts.length - 1 && lstatSync(join(dir, acc, '.git'), { throwIfNoEntry: false })) return acc
  }
  return null
}
function commitPaths(dir, rels, message) {
  if (gitRun(['rev-parse', '--is-inside-work-tree'], dir).stdout.trim() !== 'true') return { ok: false, reason: 'not a git repository' }
  const nul = list => list.join('\0') + '\0'
  const all = [...new Set(rels)].filter(r => !isSidecar(r) && !r.startsWith(BACKUP_PREFIX))
  const roots = gitlinkRoots(dir)
  const submodules = {}
  const candidates = all.filter(r => { const g = gitlinkOf(dir, r, roots); if (g) (submodules[g] ||= []).push(r); return !g })
  if (!candidates.length) return { ok: true, committed: false, submodules }
  const ignored = new Set(gitRun(['check-ignore', '-z', '--stdin'], dir, { input: nul(candidates) }).stdout.split('\0').filter(Boolean))
  let paths = candidates.filter(r => !ignored.has(r))
  const tracked = new Set(gitRun(['--literal-pathspecs', 'ls-files', '-z', '--pathspec-from-file=-', '--pathspec-file-nul'], dir, { input: nul(paths) }).stdout.split('\0').filter(Boolean))
  paths = paths.filter(r => tracked.has(r) || existsSync(join(dir, r)))
  if (!paths.length) return { ok: true, committed: false, submodules }
  const off = gitFilterOff(dir)
  const fresh = paths.filter(r => !tracked.has(r))
  if (fresh.length) gitRun([...off, '--literal-pathspecs', 'add', '--intent-to-add', '--pathspec-from-file=-', '--pathspec-file-nul'], dir, { input: nul(fresh) })
  const r = gitRun([...off, '--literal-pathspecs', 'commit', '-q', '--no-verify', '--only', '-m', message, '--pathspec-from-file=-', '--pathspec-file-nul'], dir, { input: nul(paths) })
  if (r.status !== 0) {
    if (fresh.length) gitRun(['--literal-pathspecs', 'rm', '-q', '--cached', '--pathspec-from-file=-', '--pathspec-file-nul'], dir, { input: nul(fresh) })
    return { ok: false, reason: (r.stderr || r.stdout || '').trim().split('\n')[0], submodules }
  }
  return { ok: true, committed: true, count: paths.length, submodules }
}

async function upgradeWorkflow(targetPath = '.') {
  if (flags.rollback !== undefined) return rollbackUpgrade(targetPath)
  if (flags.resolve !== undefined) return resolveUpgrade(targetPath)
  const dryRun = Boolean(flags['dry-run'])

  // 0. Self-update check (never during a dry run)
  const currentVer = getSelfVersion()
  const latestVer  = flags['no-self-update'] || dryRun ? null : getLatestNpmVersion('sahagan-agents-workflow')
  // Only ever move forward: a published version older than this one must not "update" it.
  if (latestVer && currentVer && isNewer(latestVer, currentVer)) {
    console.log(`📦 New version available: v${currentVer} → v${latestVer}`)
    console.log('🔄 Updating sahagan-agents-workflow globally...')
    if (run('npm install -g sahagan-agents-workflow@latest', '.', false)) {
      console.log('✅ Package updated to v' + latestVer)
      const rerunHint = targetPath === '.'
        ? '`aw upgrade`'
        : `the same \`aw upgrade ${quoteCliDisplayArg(targetPath)}\` command`
      console.log(`➡️  Run ${rerunHint} again to apply the newly installed package template.`)
      return
    }
    console.log(`⚠️  Self-update failed; continuing with the currently running v${currentVer} bundled template.`)
  } else if (latestVer) {
    console.log(`✅ Already on latest version (${currentVer}${latestVer !== currentVer ? `; npm latest is ${latestVer}` : ''})`)
  }

  // 1–3. Workspace, language and AI tool: the workspace's current values unless asked otherwise
  const workflowDir = upgradeTarget(targetPath, MSGS[flags.lang === 'th' ? 'th' : 'en'])
  const { lang, tool, toolExplicit, curLang, curTool } = await chooseUpgradeSettings(workflowDir)
  const m = MSGS[lang]
  const label = toolLabel(m, tool)
  console.log(m.upgradeDetected(workflowDir))
  console.log(`   language: ${lang}${lang !== curLang ? ` (was ${curLang})` : ''} · tool: ${tool}${tool !== curTool ? ` (was ${curTool})` : ''}`)

  // 3b. Virtual Office: upgraded when installed; offered (default no) when not — never forced
  const hadOffice = officeInstalled(workflowDir)
  const addOffice = !hadOffice && (dryRun ? Boolean(flags.office) : await chooseOffice(m.upgradeOfficePrompt, false))

  // 4. Plan: every package file against the workspace (3-way for package text files); skills staged in a temp dir
  console.log(`\n📊 Scanning bundled template${currentVer ? ` v${currentVer}` : ''} for changes...`)
  const plan = planUpgrade(workflowDir, { lang, tool, toolExplicit, hadOffice, version: currentVer })
  printPlan(plan)
  let skillPlan = null
  let skillFetch = null
  if (!flags['no-skills']) {
    console.log(m.upgradeSkills)
    skillFetch = fetchSkills()
    skillPlan = planSkills(workflowDir, skillFetch.fetched)
    summarizeSkills(skillPlan, skillFetch, m)
  }
  const conflicts = plan.entries.filter(e => e.action === 'conflict')
  if (dryRun) {
    if (addOffice) console.log('\n   + office/ (Virtual Office would be installed)')
    const backfill = taskLogBackfill(workflowDir)
    if (backfill?.rows?.length) console.log(`\n   🗂️  task log: ${backfill.rows.length} legacy task(s) would be backfilled (task_log.py migrate)`)
    console.log('\n🔍 Dry run — nothing was written.')
    const stale = new Set(plan.entries.flatMap(e => e.stale || []))
    const pending = findSidecars(workflowDir).filter(s => !stale.has(s))
    printAttention(plan, skillPlan, pending, null)
    if (flags.strict && (conflicts.length || pending.length || skillPlan?.actions.some(a => a.action === 'conflict'))) process.exitCode = 2
    return
  }

  // 5–8. Apply under the journal: backup of every changed file, automatic rollback on any failure
  const journal = createJournal(workflowDir, { packageVersion: currentVer || null, createdAt: new Date().toISOString(), command: 'upgrade' })
  let changes
  try {
    console.log('\n' + m.upgradeFiles)
    await applyUpgrade(workflowDir, plan, skillPlan, journal, { lang, hadOffice, addOffice, m, version: currentVer })
    changes = journal.finalize()
  } catch (err) {
    const errors = journal.restore()
    console.error(`\n❌ Upgrade failed: ${err.message}`)
    if (errors.length) console.error(`   ⚠️  Rollback incomplete:\n   ${errors.join('\n   ')}${journal.backupDir ? `\n   Originals: ${journal.backupDir}` : ''}`)
    else console.error('   ↩️  Rolled back: every file is as it was before this upgrade.')
    process.exitCode = 1
    return
  }

  console.log(m.aiSetup(label))
  console.log(m.aiReady(label))
  reportPython(m)

  // 10. Git commit of exactly what aw changed (the message is how a legacy workspace finds its base: keep it stable)
  console.log('\n' + m.upgradeCommit)
  // the task log is the team's data (it may hold rows not committed yet): backfilled in place, never committed by aw
  const commit = commitPaths(workflowDir, changes.map(c => c.rel).filter(rel => rel !== TASK_LOG_REL), `upgrade: agents-workflow updated to bundled template${currentVer ? ` v${currentVer}` : ''}`)
  if (!commit.ok) console.log(`   ⚠️  Not committed (${commit.reason}) — review with \`git status\` and commit the changed files and .aw/ yourself.`)
  else if (commit.committed) console.log(`   ✅ Committed ${commit.count} path(s) changed by aw; your other changes and staged work were left as they were.`)
  else console.log('   ✅ Nothing to commit')
  for (const [g, files] of Object.entries(commit.submodules || {})) console.log(`   ℹ️  ${files.length} changed path(s) inside a submodule / separate repository (${g}) — not committed here, commit them there yourself.`)

  // 11. Done
  console.log('\n╔════════════════════════════════════════════════╗')
  console.log('║  ✅ Upgrade complete!')
  console.log('╚════════════════════════════════════════════════╝')
  console.log(`\n📁 ${workflowDir}`)
  console.log(`🤖 AI: ${label}`)
  console.log(m.coworkNote)
  const visible = changes.filter(c => !c.rel.startsWith(`${AW_DIR}/`))
  if (!visible.length) console.log('\n   ✅ Template already up to date')
  else {
    console.log(m.upgradeUpdated)
    visible.forEach(({ rel, added, removed }) => console.log(`   ${added ? '+' : removed ? '-' : '~'} ${rel}`))
  }
  if (changes.some(c => c.rel === AW_MANIFEST)) console.log('   📌 .aw/ baseline updated (committed with the workspace — the next aw upgrade merges against it)')
  console.log(`\n${m.upgradeKept}`)
  console.log('   🔒 memories/')
  console.log('   🔒 projects/')
  console.log('   🔒 PROJECT.md')
  console.log('   🔒 context/session-state.json')
  console.log('   🔒 context/agent-bridge-ledger.jsonl, context/agent-bridge.lock, context/agent-bridge-runs/')
  console.log('   🔒 tasks/, research/')
  console.log('   🔒 interconnect/model-budget-policy.local.json, context/agent-bridge-packets/')
  console.log('   🔒 .office/ (Virtual Office runtime data), office/config.json')
  console.log('   🔒 the team section (local additions) at the end of every package file, and your other edits (3-way merge)')
  console.log('   🔒 your own skill files and custom skills')
  if (journal.backupDir) console.log(`\n💾 Backup: ${journal.backupDir}  (undo: aw upgrade --rollback)`)
  await codexSetupFlow(workflowDir, lang === 'th')
  const pending = findSidecars(workflowDir).filter(s => !conflicts.some(e => sidecarOwner(s) === e.rel) && !skillPlan?.actions.some(a => a.action === 'conflict' && s === `${a.rel}.aw-new`))
  printAttention(plan, skillPlan, pending, journal.backupDir)
  if (flags.strict && findSidecars(workflowDir).length) process.exitCode = 2
}

// The prominent "needs attention" summary: conflicts, unresolved copies, rescued lines, kept files the package dropped.
function printAttention(plan, skillPlan, pending, backupDir) {
  const conflicts = plan.entries.filter(e => e.action === 'conflict')
  const skillConflicts = skillPlan ? skillPlan.actions.filter(a => a.action === 'conflict') : []
  const rescued = plan.entries.filter(e => e.action === 'rescue')
  const keptRemoved = [...plan.entries.filter(e => e.action === 'keep-removed'), ...(skillPlan ? skillPlan.actions.filter(a => a.action === 'keep-removed') : [])]
  const unsafe = [...plan.entries, ...(skillPlan ? skillPlan.actions : [])].filter(e => e.action === 'skip-unsafe')
  if (!conflicts.length && !skillConflicts.length && !rescued.length && !keptRemoved.length && !pending.length && !unsafe.length) return
  console.log('\n┌─ ⚠️  NEEDS ATTENTION ─────────────────────────────────────────')
  for (const e of conflicts) console.log(`│  conflict  ${e.rel}  → yours kept; package version: ${e.rel}.aw-new (merge with markers: ${e.rel}.aw-merge)`)
  for (const a of skillConflicts) console.log(`│  conflict  ${a.rel}  → yours kept; package version: ${a.rel}.aw-new`)
  for (const p of pending) console.log(`│  pending   ${p}  (not resolved yet)`)
  for (const e of rescued) console.log(`│  rescued   ${e.rel}  → ${e.rescued.length} line(s) moved into the team section at the end; please review`)
  for (const e of keptRemoved) console.log(`│  kept      ${e.rel}  → no longer in the package; your changed copy was kept`)
  for (const e of unsafe) console.log(`│  skipped   ${e.rel}  → a symlink, folder or unsafe path where a package file belongs; left untouched`)
  if (conflicts.length || skillConflicts.length || pending.length) {
    console.log('│  Next: ask your orchestrator (Angpao): "resolve aw-new files" — it merges each .aw-new into the file,')
    console.log('│        then runs `aw upgrade --resolve <file>` (records the package version as the new base, removes the copies).')
  }
  if (backupDir) console.log(`│  Originals: ${backupDir}`)
  console.log('└───────────────────────────────────────────────────────────────')
}

// aw upgrade --resolve [<file>[,<file>…]] — after merging a conflict by hand: the package version it conflicted with
// becomes the file's base (so the next upgrade does not offer the same change again) and the .aw-new / .aw-merge
// copies are removed. Refuses a file that still has conflict markers. Journaled and backed up like an upgrade.
function resolveUpgrade(targetPath) {
  const dir = upgradeTarget(targetPath, MSGS.en)
  const manifest = readManifest(dir)
  const skills = readSkillsRecord(dir)
  const all = new Set(findSidecars(dir).map(sidecarOwner))
  if (manifest) for (const [rel, e] of Object.entries(manifest.files)) if (e.pending) all.add(rel)
  for (const [base, d] of Object.entries(skills.dirs)) for (const r of Object.keys(d.pending || {})) all.add(`${base}/${r}`)
  const asked = typeof flags.resolve === 'string'
    ? flags.resolve.split(',').map(s => s.trim()).filter(Boolean).map(s => posix(isAbsolute(s) ? relative(dir, s) : s)).map(sidecarOwner)
    : [...all]
  if (!asked.length) { console.log('✅ Nothing to resolve: no .aw-new / .aw-merge files and no pending conflict.'); return }
  // validate everything before writing anything
  const work = []
  const errors = []
  for (const rel of asked) {
    try { safeRel(dir, rel) } catch (err) { errors.push(err.message); continue }
    const st = lstatSync(join(dir, rel), { throwIfNoEntry: false })
    if (!st || !st.isFile()) { errors.push(`${rel}: not a file in this workspace`); continue }
    if (!all.has(rel)) { errors.push(`${rel}: no pending conflict`); continue }
    const text = readFileSync(join(dir, rel), 'utf8')
    if (/^(<<<<<<<|>>>>>>>|\|\|\|\|\|\|\|) /m.test(text)) { errors.push(`${rel}: still has conflict markers — finish the merge first`); continue }
    const skillBase = Object.keys(skills.dirs).find(b => rel.startsWith(`${b}/`))
    if (manifest && manifest.files[rel]) {
      let base = readPending(dir, manifest, rel)
      if (!base) {
        const src = collectTemplateFiles(TEMPLATE_SRC).find(f => posix(f.relPath) === rel)
        base = src ? renderPackageFile(rel, src.fullPath, manifest.lang === 'en' ? 'en' : 'th') : null
      }
      if (!base) { errors.push(`${rel}: the package version is not available`); continue }
      work.push({ rel, kind: 'text', base })
    } else if (skillBase) {
      const r = rel.slice(skillBase.length + 1)
      const d = skills.dirs[skillBase]
      let sha = d.pending && d.pending[r]
      if (!sha) { try { sha = sha256(readFileSync(join(dir, safeRel(dir, `${rel}.aw-new`)))) } catch { /* none */ } }
      if (!sha) { errors.push(`${rel}: the package version is not available`); continue }
      work.push({ rel, kind: 'skill', base: skillBase, r, sha })
    } else errors.push(`${rel}: not a package file aw tracks`)
  }
  if (errors.length) {
    console.error(`❌ Nothing was resolved:\n   ${errors.join('\n   ')}`)
    process.exit(1)
  }
  const journal = createJournal(dir, { createdAt: new Date().toISOString(), command: 'resolve' }, { suffix: '-resolve' })
  try {
    journal.ensureBackup()
    const files = manifest ? { ...manifest.files } : {}
    for (const wk of work) {
      if (wk.kind === 'text') {
        journal.write(baselineRel(wk.rel), wk.base)
        if (lstatSync(join(dir, pendingRel(wk.rel)), { throwIfNoEntry: false })) journal.remove(pendingRel(wk.rel))
        const { pending: _p, ...entry } = files[wk.rel]
        files[wk.rel] = { ...entry, sha256: sha256(wk.base) }
      } else {
        const d = skills.dirs[wk.base]
        d.files[wk.r] = wk.sha
        if (d.pending) { delete d.pending[wk.r]; if (!Object.keys(d.pending).length) delete d.pending }
      }
      for (const s of CONFLICT_SUFFIXES) if (lstatSync(join(dir, `${wk.rel}${s}`), { throwIfNoEntry: false })?.isFile()) journal.remove(`${wk.rel}${s}`)
    }
    if (work.some(wk => wk.kind === 'text')) {
      const { rejected: _r, ...rest } = manifest
      journal.write(AW_MANIFEST, Buffer.from(JSON.stringify({ ...rest, updatedAt: new Date().toISOString(), files }, null, 2) + '\n'))
    }
    if (work.some(wk => wk.kind === 'skill')) journal.write(AW_SKILLS, Buffer.from(JSON.stringify(skills, null, 2) + '\n'))
    journal.finalize()
  } catch (err) {
    journal.restore()
    console.error(`❌ Resolve failed, nothing changed: ${err.message}`)
    process.exit(1)
  }
  work.forEach(wk => console.log(`✅ resolved ${wk.rel}`))
  console.log('   The package version is now the base of these files; the .aw-new / .aw-merge copies were removed.')
  console.log('   Commit the files and .aw/ (git status shows them).')
}

// aw upgrade --rollback [<backup>] — restore the files the given (default: the latest) aw change changed and remove
// the files it added (incl. the .aw/ baseline it wrote). Every target is validated before anything is written; the
// restore itself is journaled: the state before the rollback is saved in a new, unique <backup>-pre-rollback[-n]/
// folder, and a failure puts every file back.
function rollbackUpgrade(targetPath) {
  const m = MSGS[detectLang(resolve(targetPath)) === 'th' ? 'th' : 'en']
  let value = flags.rollback
  // `aw upgrade --rollback <workflow-path>`: the value is the workspace, not a backup
  if (typeof value === 'string' && !basename(resolve(value)).startsWith(BACKUP_PREFIX) && findWorkflowDir(value) === resolve(value) && targetPath === '.') { targetPath = value; value = true }
  const dir = upgradeTarget(targetPath, m)
  const fail = msg => { console.error(`❌ ${msg}\n   Nothing was changed.`); process.exit(1) }
  const isBackupDir = name => name.startsWith(BACKUP_PREFIX) && lstatSync(join(dir, name), { throwIfNoEntry: false })?.isDirectory()
  let name
  if (typeof value === 'string') {
    const v = posix(value).replace(/\/+$/, '')
    const candidates = [basename(v), `${BACKUP_PREFIX}${basename(v)}`]
    if (isAbsolute(value) && dirname(resolve(value)) !== dir) fail(`'${value}' is not a backup folder of ${dir}`)
    name = candidates.find(isBackupDir)
  } else {
    const list = readdirSync(dir).filter(n => isBackupDir(n) && !/-pre-rollback(-\d+)?$/.test(n)).sort()
    name = list[list.length - 1]
  }
  if (!name) fail(`No upgrade backup found${typeof value === 'string' ? ` for '${value}'` : ''} in ${dir} (folders named ${BACKUP_PREFIX}<time>/)`)
  const pick = join(dir, name)
  const journalFile = readJsonSafe(join(pick, AW_JOURNAL), null)
  let restore
  let remove
  if (journalFile && Array.isArray(journalFile.changed) && Array.isArray(journalFile.added)) {
    restore = journalFile.changed
    remove = journalFile.added
  } else {
    restore = walkFiles(pick).filter(rel => rel !== AW_JOURNAL)
    remove = []
    console.log('⚠️  This backup predates 1.10.1 (no journal): its files are restored, files that upgrade added are not removed.')
  }
  // validate every target before touching anything
  const problems = []
  const sources = new Map()
  for (const rel of [...restore, ...remove]) {
    try { safeRel(dir, rel, { allowAw: true }) } catch (err) { problems.push(err.message); continue }
    const st = lstatSync(join(dir, rel), { throwIfNoEntry: false })
    if (st && !st.isFile()) problems.push(`${rel}: is ${st.isDirectory() ? 'a folder' : 'a link or special file'} now — move it away first`)
  }
  for (const rel of restore) {
    try {
      safeRel(pick, rel, { allowAw: true })
      const st = lstatSync(join(pick, rel), { throwIfNoEntry: false })
      if (!st || !st.isFile()) throw new Error('missing from the backup')
      sources.set(rel, { buf: readFileSync(join(pick, rel)), mode: st.mode & 0o7777 })
    } catch (err) { problems.push(`${rel}: ${err.message}`) }
  }
  if (problems.length) fail(`Cannot roll back from ${pick}:\n   ${[...new Set(problems)].join('\n   ')}`)
  console.log(`↩️  Rolling back ${dir}\n   from ${pick}`)
  restore.forEach(rel => console.log(`   ~ ${rel}`))
  remove.forEach(rel => console.log(`   - ${rel}`))
  if (flags['dry-run']) { console.log('\n🔍 Dry run — nothing was written.'); return }
  const journal = createJournal(dir, { createdAt: new Date().toISOString(), command: 'rollback', of: name }, { suffix: '-pre-rollback' })
  let changes
  try {
    for (const rel of restore) {
      const cur = lstatSync(join(dir, rel), { throwIfNoEntry: false }) ? readFileSync(join(dir, rel)) : null
      if (rel === TASK_LOG_REL) { // only the backfill rows go; rows appended since stay (no full rewrite when Python runs)
        journal.snap(rel)
        journal.ensureBackup()
        undoTaskLogBackfill(dir, sources.get(rel).buf)
        continue
      }
      if (!cur || !cur.equals(sources.get(rel).buf)) journal.write(rel, sources.get(rel).buf, sources.get(rel).mode)
    }
    for (const rel of remove) if (lstatSync(join(dir, rel), { throwIfNoEntry: false })) journal.remove(rel)
    failpoint('rollback')
    changes = journal.finalize()
  } catch (err) {
    const errors = journal.restore()
    console.error(`❌ Rollback failed: ${err.message}${errors.length ? `\n   ⚠️  ${errors.join('\n   ')}` : '\n   Every file is as it was before the rollback.'}`)
    process.exit(1)
  }
  console.log(`\n✅ Rolled back: ${changes.length} file(s) changed. ${journal.backupDir ? `The state before the rollback: ${journal.backupDir}` : 'Everything already matched the backup.'}`)
  console.log('   Review with `git status`, then commit.')
}

// ─── office / ask / handoff / doctor ──────────────────────────────────────────

function requireWorkflowDir() {
  const dir = findWorkflowDir(flags.workspace || '.')
  if (!dir) {
    console.error(MSGS[flags.lang === 'th' ? 'th' : 'en'].notWorkflow(resolve(flags.workspace || '.')))
    process.exit(1)
  }
  return dir
}

function openBrowser(url) {
  const opener = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]]
  try { spawn(opener[0], opener[1], { stdio: 'ignore', detached: true }).unref() } catch { /* print the link instead */ }
}

async function officeCommand() {
  const dir = requireWorkflowDir()
  const lang = workspaceLang(dir)
  const m = MSGS[lang]
  if (flags.draw !== undefined) return drawOfficeSprite(dir, m)
  if (flags['uninstall-hooks']) {
    const { removeOfficeHooks } = await importEsm(join(OFFICE_SRC, 'lib', 'settings.mjs'))
    const file = join(dir, '.claude', 'settings.json')
    if (existsSync(file)) writeFileSync(file, JSON.stringify(removeOfficeHooks(readJsonSafe(file, {})), null, 2) + '\n')
    console.log(m.officeHooksRemoved)
    return
  }
  if (flags['clean-uploads']) return cleanUploadsFlag(dir, m)
  if (flags.folders || flags.allow !== undefined || flags.disallow !== undefined) return foldersFlag(dir, m)
  if (flags.install) await installOffice(dir, m, lang)
  if (!officeInstalled(dir)) {
    console.error(m.officeNotInstalled(dir))
    process.exit(1)
  }
  if (flags.font !== undefined) await applyFontFlag(dir, m)
  console.log(m.officeStarting)
  const serverArgs = [join(dir, 'office', 'server.mjs'), '--workspace', dir]
  if (flags.port !== undefined) serverArgs.push('--port', String(flags.port))
  if (flags['rotate-token']) serverArgs.push('--rotate-token')
  const child = spawn(process.execPath, serverArgs, { stdio: ['inherit', 'inherit', 'inherit', 'ipc'] })
  child.on('message', msg => { if (msg && msg.ready && !flags['no-open']) openBrowser(msg.url) })
  const forward = sig => () => { try { child.kill(sig) } catch { /* gone */ } }
  process.on('SIGINT', forward('SIGINT'))
  process.on('SIGTERM', forward('SIGTERM'))
  child.on('close', code => process.exit(code ?? 0))
}

async function drawOfficeSprite(dir, m) {
  const id = typeof flags.draw === 'string' ? flags.draw.toLowerCase() : ''
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) {
    console.error(m.drawBadId)
    process.exitCode = 2
    return
  }
  if (!officeInstalled(dir)) {
    console.error(m.officeNotInstalled(dir))
    process.exitCode = 1
    return
  }

  // round 12: office/ is protected for bridge workers → the worker draws into .office/sprites/<id>.png and this
  // command (run by the user) checks the PNG and installs it under office/web/assets/sprites/custom/ (lib/draw.mjs)
  const draw = await importEsm(join(officeCode(dir), 'lib', 'draw.mjs')).catch(() => importEsm(join(OFFICE_SRC, 'lib', 'draw.mjs')))
  const output = draw.customSpriteRel(id)
  const staged = draw.stagedSpriteRel(id)
  try {
    const { isInside } = await importEsm(join(OFFICE_SRC, 'lib', 'paths.mjs'))
    const realRoot = realpathSync(dir)
    for (const rel of [output, staged]) {
      let parent = join(dir, rel)
      while (!lstatSync(parent, { throwIfNoEntry: false })) parent = dirname(parent)
      if (!isInside(realpathSync(parent), realRoot)) throw new Error()
    }
  } catch {
    console.error(m.drawUnsafePath(output))
    process.exitCode = 1
    return
  }

  const dryRun = Boolean(flags['dry-run'])
  let temp, file
  try {
    const { buildPacket, writePacket, writeTempPacket, dispatch } = await importEsm(join(officeCode(dir), 'lib', 'bridge.mjs'))
    const t = draw.drawTask(id)
    const packet = buildPacket(dir, { ...t, sources: [join(dir, draw.MANIFEST_REL)], from: { role: 'user', via: 'aw office --draw' } })
    temp = dryRun ? writeTempPacket(packet) : null
    file = temp ? temp.file : writePacket(dir, packet)
    console.log(m.drawRequest(packet.taskId, output))
    const result = await dispatch({ root: dir, packetFile: file, provider: 'codex', dryRun })
    file = null // Keep dispatched packets for bridge history.
    if (result.code !== 0) {
      console.error(m.drawFailed(result.report?.error || result.stderr || result.report?.status || String(result.code)))
      process.exitCode = result.code || 1
    } else if (dryRun) {
      console.log(m.drawDryRun(result.report.model))
    } else {
      try {
        draw.installSprite(dir, id)
        console.log(m.drawReady(output))
      } catch (err) {
        console.error(err.code === 'missing' ? m.drawMissing(staged) : m.drawFailed(err.message))
        process.exitCode = 1
      }
    }
  } catch (err) {
    if (!temp && file) rmSync(file, { force: true })
    console.error(m.drawFailed(err.message))
    process.exitCode = 1
  } finally {
    temp?.cleanup()
  }
}

// aw office --clean-uploads [--older-than 7d] — remove images attached in the Office Console
// (.office/uploads/) and their bridge copies (context/agent-bridge-packets/attachments/). Without
// --older-than everything goes. The server also removes uploads older than media.retentionDays (default 14) at start.
async function cleanUploadsFlag(dir, m) {
  const { cleanUploads, parseDuration } = await importEsm(join(OFFICE_SRC, 'lib', 'media.mjs'))
  const age = flags['older-than']
  const ms = age === undefined ? 0 : parseDuration(age)
  if (ms === null || age === true) { console.error(m.badOlderThan); process.exit(1) }
  console.log(m.uploadsCleaned(cleanUploads(dir, { olderThanMs: ms }), ms ? String(age) : null))
}

// aw office --folders | --allow <folder> [--read|--write] | --disallow <folder> — the extra folders office agents
// may use besides the workspace (office/config.json "extraFolders", kept by aw upgrade). Default mode: read.
async function foldersFlag(dir, m) {
  if (!officeInstalled(dir)) { console.error(m.officeNotInstalled(dir)); process.exit(1) }
  const lib = await importEsm(join(dir, 'office', 'lib', 'folders.mjs')).catch(() => importEsm(join(OFFICE_SRC, 'lib', 'folders.mjs')))
  const { setFolder, foldersView, FolderError } = lib
  try {
    if (flags.allow !== undefined) {
      if (flags.allow === true || flags.allow === '') { console.error(m.folderMissingArg); process.exit(1) }
      if (flags.read && flags.write) { console.error(m.folderBothModes); process.exit(1) }
      const mode = flags.write ? 'write' : 'read'
      const list = setFolder(dir, String(flags.allow), mode)
      const added = list.find(f => f.ok && f.mode === mode && f.path === realpathSync(lib.expandPath(String(flags.allow))))
      console.log(m.folderAllowed(added ? added.display : String(flags.allow), mode))
      console.log(m.foldersPdpa)
      return
    }
    if (flags.disallow !== undefined) {
      if (flags.disallow === true || flags.disallow === '') { console.error(m.folderMissingArg); process.exit(1) }
      setFolder(dir, String(flags.disallow), null)
      console.log(m.folderRemoved(String(flags.disallow)))
      return
    }
  } catch (err) {
    if (err instanceof FolderError) { console.error(m.folderError(err.message, err.code)); process.exit(1) }
    throw err
  }
  const v = foldersView(dir)
  console.log(m.foldersTitle)
  console.log(m.foldersWorkspace)
  for (const f of v.workspace) console.log(`     ${f.display}`)
  console.log(m.foldersExtra)
  if (!v.extra.length) console.log(m.foldersNone)
  for (const f of v.extra) console.log(`     ${f.display}  [${m.foldersMode(f.mode)}]${f.ok ? '' : `  ${m.foldersStale} (${f.error})`}`)
  console.log(m.foldersCodex)
  console.log(m.foldersProtected)
  console.log(m.foldersPdpa)
}

// aw office --font <file>|none — bring-your-own font. The package never ships one: the user's file is
// validated (extension, ≤ 20 MB, magic bytes) and copied to .office/fonts/ (gitignored), then recorded
// in office/config.json (the bundled fonts.mjs writes only workspace files).
async function applyFontFlag(dir, m) {
  const { installFont, removeFont, FontError } = await importEsm(join(OFFICE_SRC, 'lib', 'fonts.mjs'))
  const value = flags.font
  if (value === true || value === undefined || value === '') { console.error(m.fontMissingArg); process.exit(1) }
  if (String(value).toLowerCase() === 'none') { console.log(removeFont(dir) ? m.fontRemoved : m.fontNone); return }
  try {
    const r = installFont(dir, resolve(String(value)))
    console.log(m.fontInstalled(r.family, r.file))
    console.log(m.fontLicense)
  } catch (err) {
    if (err instanceof FontError) { console.error(m.fontError(err.code, err.message)); process.exit(1) }
    throw err
  }
}

// aw ask / aw handoff: pass every argument through to the office script (the bundled copy works
// without office/ installed, so the bridge front-end and the handoff exist for every workspace).
// Round 12 (r11 QA ❌2): inside an office context (an office-launched agent) the workspace is pinned to
// OFFICE_WORKSPACE — set by office/bin/spawn.mjs, not changeable by a Claude agent (Bash is limited to `aw ask …`).
// Otherwise `aw ask --workspace <ws>/fake` ran <ws>/fake/office/bin/ask.mjs and its bridge: agent-written code.
const realOr = p => { try { return realpathSync(p) } catch { return resolve(p) } }
const nestedInWorkflow = root => {
  for (let d = dirname(root); ; d = dirname(d)) {
    if (existsSync(join(d, 'WORKFLOW.md')) && existsSync(join(d, 'persona'))) return true
    if (dirname(d) === d) return false
  }
}
function officePinnedDir() {
  if (!process.env.OFFICE_SESSION_ID && !process.env.OFFICE_AGENT_ID) return null
  const pinned = process.env.OFFICE_WORKSPACE ? findWorkflowDir(process.env.OFFICE_WORKSPACE) : null
  const th = (pinned ? workspaceLang(pinned) : flags.lang) === 'th'
  // findWorkflowDir walks up: a fake root inside the real one resolves to the real one → mismatch → refused;
  // and a root nested in another agents-workflow root is never an office workspace
  if (!pinned || realOr(pinned) !== realOr(process.env.OFFICE_WORKSPACE) || nestedInWorkflow(pinned)) {
    console.error(th ? '❌ อยู่ใน session ของ office แต่ OFFICE_WORKSPACE ไม่ใช่ workspace ของ office (ไม่พบ หรืออยู่ซ้อนใน agents-workflow อื่น)' : '❌ inside an office session but OFFICE_WORKSPACE is not an office workspace (missing, or nested inside another agents-workflow)')
    process.exit(2)
  }
  if (flags.workspace && realOr(flags.workspace) !== realOr(pinned)) {
    console.error(th ? `❌ ภายใน session ของ office เปลี่ยน workspace ไม่ได้ (--workspace ${flags.workspace} ไม่ใช่ ${pinned})` : `❌ inside an office session the workspace cannot be changed (--workspace ${flags.workspace} is not ${pinned})`)
    process.exit(2)
  }
  return pinned
}

// `aw models`: the resolved model table of this workspace (shared policy + model-budget-policy.local.json).
async function syncModelTable(dir, { quiet = false } = {}) {
  try {
    const { syncNative, loadPolicy } = await importEsm(join(officeCode(dir), 'lib', 'models.mjs'))
    for (const w of loadPolicy(dir).warnings) console.log(`   ⚠️  ${w}`)
    const res = syncNative(dir)
    if (!quiet && res.changed.length) console.log(`   🎛️  model table → ${res.changed.join(', ')}`)
    return res
  } catch (err) {
    console.log(`   ⚠️  model table sync skipped: ${err.message}`)
    return { changed: [] }
  }
}

async function modelsCommand() {
  const dir = officePinnedDir() || requireWorkflowDir()
  const models = await importEsm(join(officeCode(dir), 'lib', 'models.mjs'))
  const { policy, warnings } = models.loadPolicy(dir)
  if (!models.hasTable(policy)) {
    console.error('❌ interconnect/model-budget-policy.json has no taskModels table — run aw upgrade')
    process.exit(1)
  }
  const table = models.resolvedTable(policy)
  const synced = flags.sync ? models.syncNative(dir) : null
  if (flags.json) {
    console.log(JSON.stringify({ ...table, ...(warnings.length ? { warnings } : {}), ...(synced ? { synced: synced.changed } : {}) }, null, 2))
    return
  }
  const rows = Object.entries(table.taskModels).map(([cat, r]) => [cat, r.budgetProfile, `${r.claude.model} / ${r.claude.reasoningEffort}`, `${r.codex.model} / ${r.codex.reasoningEffort}`,
    Object.entries(table.roleDefaults).filter(([, c]) => c === cat).map(([role]) => role).join(', ')])
  const head = ['category', 'budget', 'claude', 'codex', 'default for']
  const width = head.map((h, i) => Math.max(h.length, ...rows.map(r => r[i].length)))
  const fmt = r => '  ' + r.map((c, i) => c.padEnd(width[i])).join('  ').trimEnd()
  console.log(`\n  Model table — ${dir}`)
  console.log('  (interconnect/model-budget-policy.json + model-budget-policy.local.json)\n')
  console.log(fmt(head))
  console.log(fmt(width.map(w => '─'.repeat(w))))
  rows.forEach(r => console.log(fmt(r)))
  console.log(`\n  Other roles: ${table.defaultCategory || '—'}   ·   premium = needs a reason, counts against maxPremiumExecutionsPerTask`)
  warnings.forEach(w => console.log(`  ⚠️  ${w}`))
  if (synced) console.log(synced.changed.length ? `  ✅ synced: ${synced.changed.join(', ')}` : '  ✅ .claude/agents and .codex already follow the table')
  else console.log('  Change a value in interconnect/model-budget-policy.local.json, then run `aw models --sync`.')
  console.log('')
}

function passthrough(script) {
  const dir = officePinnedDir() || requireWorkflowDir()
  const forwarded = cli.passthrough.filter((a, i, all) => !(a === '--workspace' || all[i - 1] === '--workspace' || a.startsWith('--workspace=')))
  const r = spawnSync(process.execPath, [join(officeCode(dir), 'bin', script), '--workspace', dir, ...forwarded], { stdio: 'inherit' })
  process.exit(r.status ?? 1)
}

const portFree = port => new Promise(res => {
  const srv = net.createServer()
  srv.once('error', () => res(false))
  srv.once('listening', () => srv.close(() => res(true)))
  srv.listen(port, '127.0.0.1')
})

// ─── Codex setup (1.11.1): project trust + hook review ───────────────────────────────────────────────────────
// codex-cli ignores a project's .codex/config.toml (developer_instructions, model table, hooks, agents) until the
// folder is trusted: `[projects."<abs path>"] trust_level = "trusted"` in $CODEX_HOME/config.toml (`codex --trust`
// writes it). Project hooks also need a one-time review ("Trust all and continue" / /hooks), stored as
// `[hooks.state."<hook key>"] trusted_hash = …` in the same file. aw only READS that file — `aw codex-setup` lets
// Codex itself write it. Mirrors task_log.codex_status (parity-tested); hook review is a heuristic (a state entry
// whose key names this workflow root), because the key format is Codex's own.
const TOML_STR = String.raw`(?:"((?:[^"\\]|\\.)*)"|'([^']*)')`
const CODEX_PROJECT_RE = new RegExp(String.raw`^\s*\[\s*projects\s*\.\s*` + TOML_STR + String.raw`\s*\]\s*(?:#.*)?$`)
const CODEX_HOOK_STATE_RE = new RegExp(String.raw`^\s*\[\s*hooks\s*\.\s*state\s*\.\s*` + TOML_STR + String.raw`\s*\]\s*(?:#.*)?$`)
const CODEX_PROJECT_DOTTED_RE = new RegExp(String.raw`^\s*projects\s*\.\s*` + TOML_STR + String.raw`\s*\.\s*trust_level\s*=\s*["']([^"']*)["']`)
const CODEX_HOOK_DOTTED_RE = new RegExp(String.raw`^\s*hooks\s*\.\s*state\s*\.\s*` + TOML_STR + String.raw`\s*\.\s*trusted_hash\s*=`)
const codexHomeDir = () => process.env.CODEX_HOME || join(process.env.HOME || process.env.USERPROFILE || os.homedir(), '.codex')
const normCodexPath = v => { const t = String(v).replace(/\\\\/g, '/').replace(/\\/g, '/').replace(/\/+$/, ''); return process.platform === 'win32' || process.platform === 'darwin' ? t.toLowerCase() : t }
function codexRootCandidates(dir) {
  const paths = new Set([resolve(dir)])
  try { paths.add(realpathSync(dir)) } catch { /* keep the given path */ }
  for (const base of [...paths]) {
    let d = base
    for (;;) {
      if (existsSync(join(d, '.git'))) { paths.add(d); break }
      const up = dirname(d)
      if (up === d) break
      d = up
    }
  }
  return new Set([...paths].map(normCodexPath))
}
function codexOnPath() {
  try { const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['codex'], { encoding: 'utf8', timeout: 5000 }); return r.status === 0 } catch { return false }
}
const snakeEvent = e => e.replace(/(?<!^)(?=[A-Z])/g, '_').toLowerCase()
function codexHookEvents(dir) {
  let lines
  try { lines = readFileSync(join(dir, '.codex', 'config.toml'), 'utf8').split(/\r?\n/) } catch { return [] }
  const events = []
  for (const line of lines) {
    const m = /^\s*hooks\s*\.\s*([A-Za-z]+)\s*=/.exec(line)
    if (m && m[1] !== 'state' && !events.includes(snakeEvent(m[1]))) events.push(snakeEvent(m[1]))
  }
  return events
}
// -> { enabled, trusted, hooksReviewed, hooksChanged, state } — state: disabled | untrusted | hooks_unreviewed | hooks_changed | ok. enabled: the workspace carries the Codex tool and Codex looks installed or
// used (so people who never use Codex are not nagged). AW_CODEX_CHECK=off disables it.
// hooksReviewed (codex-cli 0.172): Codex keeps `[hooks.state."<root>/.codex/config.toml:<event>:<group>:<hook>"]` with a
// trusted_hash per reviewed hook (snake_case event; 0:0 = the package's one group / one hook). Reviewed = every event
// the workspace registers has its exact key, and the hook block is the one whose review was recorded (a different
// `codexHooks` hash in .aw/manifest.json = aw changed the hooks since: review again).
function codexStatus(dir) {
  const st = { enabled: false, trusted: false, hooksReviewed: false, hooksChanged: false, state: 'disabled' }
  if (String(process.env.AW_CODEX_CHECK || '').trim().toLowerCase() === 'off') return st
  if (!existsSync(join(dir, '.codex', 'config.toml')) || !existsSync(join(dir, 'AGENTS.md'))) return st
  const home = codexHomeDir()
  if (!(existsSync(home) || codexOnPath())) return st
  st.enabled = true
  st.state = 'untrusted'
  let lines
  try { lines = readFileSync(join(home, 'config.toml'), 'utf8').split(/\r?\n/) } catch { return st }
  const candidates = codexRootCandidates(dir)
  const names = m => (m[1] !== undefined ? m[1] : m[2])
  const reviewed = new Set()
  let section = null
  for (const line of lines) {
    let m = CODEX_PROJECT_RE.exec(line)
    if (m) { section = ['project', normCodexPath(names(m).replace(/\\"/g, '"'))]; continue }
    m = CODEX_HOOK_STATE_RE.exec(line)
    if (m) { section = ['hook', normCodexPath(names(m))]; continue }
    if (/^\s*\[/.test(line)) { section = null; continue }
    m = CODEX_HOOK_DOTTED_RE.exec(line)
    if (m) { reviewed.add(normCodexPath(names(m))); continue }
    m = CODEX_PROJECT_DOTTED_RE.exec(line) // projects."<path>".trust_level = "trusted" (dotted form)
    if (m) {
      const name = m[1] !== undefined ? m[1] : m[2]
      if (m[3] === 'trusted' && candidates.has(normCodexPath(name.replace(/\\"/g, '"')))) st.trusted = true
      continue
    }
    if (section && section[0] === 'project' && candidates.has(section[1])) {
      const t = /^\s*trust_level\s*=\s*["']([^"']*)["']/.exec(line)
      if (t && t[1] === 'trusted') st.trusted = true
    } else if (section && section[0] === 'hook' && /^\s*trusted_hash\s*=\s*["'][^"']+["']/.test(line)) reviewed.add(section[1])
  }
  const events = codexHookEvents(dir)
  st.hooksReviewed = events.every(e => [...candidates].some(c => reviewed.has(`${c}/.codex/config.toml:${e}:0:0`)))
  if (st.hooksReviewed && events.length) {
    const recorded = readJsonSafe(join(dir, AW_MANIFEST), {}).codexHooks
    if (recorded && recorded !== codexHooksHash(dir)) { st.hooksReviewed = false; st.hooksChanged = true } // every key exists, but aw changed the hook block since the recorded review
  }
  st.state = !st.trusted ? 'untrusted' : st.hooksReviewed ? 'ok' : st.hooksChanged ? 'hooks_changed' : 'hooks_unreviewed'
  return st
}
// A clear two-step status, printed by init / upgrade / doctor (nothing when Codex is not part of this workspace).
// -> 'ok' | 'trust' | 'hooks' | null
function printCodexSetup(dir, th) {
  const st = codexStatus(dir)
  if (!st.enabled) return null
  const T = (a, b) => (th ? a : b)
  if (st.trusted && st.hooksReviewed) {
    console.log(T('✅ Codex: trust โฟลเดอร์นี้แล้ว และ hooks ผ่านการ review แล้ว', '✅ Codex: this folder is trusted and its hooks are reviewed'))
    return 'ok'
  }
  console.log(T('\n⚠️  Codex ตั้งค่าไม่ครบ — ถ้าไม่ทำ Codex จะไม่ใช้กฎของ workflow นี้ (ไม่มี error ขึ้น)', '\n⚠️  Codex setup is incomplete — until it is done Codex silently ignores this workflow'))
  console.log(T(`   1. Trust โฟลเดอร์: ${st.trusted ? 'เสร็จแล้ว ✅' : 'ยังไม่ได้ทำ — Codex ข้าม .codex/config.toml ทั้งไฟล์ (developer_instructions, ตารางโมเดล, hooks, roles)'}`,
    `   1. Trust the folder: ${st.trusted ? 'done ✅' : 'not done — Codex skips the whole .codex/config.toml (developer_instructions, model table, hooks, roles)'}`))
  console.log(T(`   2. Review hooks (ครั้งเดียว): ${st.hooksReviewed ? 'เสร็จแล้ว ✅' : st.hooksChanged ? 'aw เปลี่ยน hooks หลัง review ครั้งก่อน — ต้อง review ใหม่ (รัน `aw codex-setup`)' : st.trusted ? 'ยังไม่พบ — hooks ยังไม่ทำงาน' : 'ทำหลังข้อ 1'}`,
    `   2. Review the hooks (once): ${st.hooksReviewed ? 'done ✅' : st.hooksChanged ? 'aw changed the hooks since your last review — run `aw codex-setup` to review them again' : st.trusted ? 'not detected — the hooks do not run yet' : 'after step 1'}`))
  console.log(T('   → รัน `aw codex-setup` (ทำข้อ 1 ให้ แล้วบอกขั้นข้อ 2) หรือเอง: `codex exec --trust` ในโฟลเดอร์นี้ แล้วเปิด `codex` หนึ่งครั้งและเลือก "Trust all and continue" (หรือ /hooks)',
    '   → run `aw codex-setup` (does step 1, then tells you step 2) or by hand: `codex exec --trust` in this folder, then open `codex` once and choose "Trust all and continue" (or /hooks)'))
  console.log(T('   (กฎรับงานยังไปถึง Codex ผ่าน AGENTS.md เมื่อมันอ่านไฟล์นั้น แต่ developer_instructions และ hooks ต้องรอ trust)', '   (the intake rules still reach Codex through AGENTS.md once it reads that file, but developer_instructions and hooks need the trust)'))
  return st.trusted ? 'hooks' : 'trust'
}

// The hooks Codex would ask to review: the `hooks.*` lines of .codex/config.toml. Its hash is stored in
// .aw/manifest.json (codexHooks) when the review was shown or detected; a later aw upgrade that changes them needs a new review.
function codexHooksHash(dir) {
  try {
    const lines = readFileSync(join(dir, '.codex', 'config.toml'), 'utf8').split(/\r?\n/).filter(l => /^\s*hooks\s*\./.test(l) || /^\s*\[\s*hooks[\s.\]]/.test(l))
    return lines.length ? sha256(Buffer.from(lines.join('\n'))) : null
  } catch { return null }
}
function recordCodexHooksHash(dir, hash) {
  if (!hash) return
  const file = join(dir, AW_MANIFEST)
  const m = readJsonSafe(file, null)
  if (!m || typeof m !== 'object' || m.codexHooks === hash) return
  try { writeFileSync(file, JSON.stringify({ ...m, codexHooks: hash }, null, 2) + '\n') } catch { /* best effort */ }
}
// AW_FORCE_TTY=1 is a test hook (a spawned test cannot own a terminal).
const isInteractive = () => process.env.AW_FORCE_TTY === '1' || (Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY))

// Do the setup: `codex exec --trust` (Codex writes its own config) when the folder is not trusted yet, then, with
// tui, the interactive `codex` so its "Hooks need review" screen appears. Never passes --dangerously-bypass-hook-trust.
async function performCodexSetup(dir, th, { tui }) {
  const T = (a, b) => (th ? a : b)
  const { resolveArgv, scrubApiEnv } = await importEsm(join(OFFICE_SRC, 'lib', 'engines.mjs'))
  const env = scrubApiEnv(process.env).env
  let st = codexStatus(dir)
  if (!st.trusted) {
    const [file, args] = resolveArgv(['codex', 'exec', '--trust', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', 'Reply with the single word: ok'])
    const r = spawnSync(file, args, { cwd: dir, encoding: 'utf8', timeout: 180000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env })
    if (r.status !== 0) {
      console.error(T('❌ `codex exec --trust` ไม่สำเร็จ — ลอง login (`codex login`) หรือรันเองในโฟลเดอร์นี้', '❌ `codex exec --trust` failed — try `codex login`, or run it yourself in this folder'))
      const tail = String(r.stderr || r.stdout || '').trim().split('\n').slice(-3).join('\n')
      if (tail) console.error(tail)
      process.exitCode = 1
      return false
    }
    st = codexStatus(dir)
    console.log(st.trusted ? T('✅ Codex บันทึก trust ของโฟลเดอร์นี้แล้ว', '✅ Codex saved trust for this folder') : T('⚠️  รันสำเร็จ แต่ยังไม่พบ trust ใน config.toml — ตรวจ CODEX_HOME หรือรัน `codex` แล้วยอมรับ trust เอง', '⚠️  It ran, but no trust entry was found in config.toml — check CODEX_HOME, or start `codex` and accept the trust prompt'))
  }
  if (tui && !st.hooksReviewed) {
    console.log(T('\n👉 เลือก "Trust all and continue" แล้วพิมพ์ /quit', "\n👉 Choose 'Trust all and continue', then type /quit"))
    const [file, args] = resolveArgv(['codex'])
    spawnSync(file, args, { cwd: dir, stdio: 'inherit', windowsHide: true, env })
    recordCodexHooksHash(dir, codexHooksHash(dir))
  }
  const after = codexStatus(dir)
  if (after.trusted && after.hooksReviewed) console.log(T('✅ Codex: trust โฟลเดอร์นี้แล้ว และ hooks ผ่านการ review แล้ว', '✅ Codex: this folder is trusted and its hooks are reviewed'))
  else if (after.trusted && tui) console.log(T('⚠️  trust แล้ว แต่ยังไม่พบการ review hooks — รัน `aw codex-setup` อีกครั้ง (จะเปิด `codex` ให้เลือก "Trust all and continue" หรือ /hooks) ตรวจด้วย `aw doctor`', '⚠️  Trusted, but the hook review was not detected — run `aw codex-setup` again (it opens `codex`; choose "Trust all and continue" or /hooks); check with `aw doctor`'))
  else if (after.trusted) console.log(T('\nขั้นสุดท้าย (ต้องทำเองครั้งเดียว): รัน `aw codex-setup` บน terminal (เปิด `codex` ให้) → เมื่อขึ้น "Hooks need review" เลือก "Trust all and continue" (หรือพิมพ์ /hooks) แล้วเช็กด้วย `aw doctor`', '\nLast step (you do it once): run `aw codex-setup` in a terminal (it opens `codex`) → at "Hooks need review" choose "Trust all and continue" (or type /hooks), then check with `aw doctor`'))
  return true
}

// aw init / aw upgrade: when Codex is part of the workspace, installed, and we have a terminal, ask once (default yes)
// and run the setup. --yes, no TTY, CI or "no" → never launches anything: the two steps are printed. Nothing is asked
// when trust and hook review are both detected (then the hook block's hash is recorded in .aw/manifest.json, so a later
// upgrade that changes the hooks asks again).
async function codexSetupFlow(dir, th) {
  const st = codexStatus(dir)
  if (!st.enabled) return null
  const canAsk = !flags.yes && !process.env.CI && isInteractive() && codexOnPath()
  if (st.trusted && st.hooksReviewed) { recordCodexHooksHash(dir, codexHooksHash(dir)); return printCodexSetup(dir, th) }
  if (!canAsk) return printCodexSetup(dir, th)
  const T = (a, b) => (th ? a : b)
  const a = (await ask(T('\nตั้งค่า Codex สำหรับ workspace นี้ตอนนี้เลยไหม? (trust โฟลเดอร์ + review hooks ของ workflow) [Y/n] ', '\nSet up Codex for this workspace now? (trust this folder + review the workflow hooks) [Y/n] '))).trim().toLowerCase()
  if (a && a !== 'y' && a !== 'yes' && a !== 'ใช่') { printCodexSetup(dir, th); return 'declined' }
  await performCodexSetup(dir, th, { tui: true })
  return 'done'
}

// aw codex-setup [--workspace <dir>] [--yes]: an explicit run. Codex itself writes the trust entry (`codex exec
// --trust`); aw never edits ~/.codex/config.toml. On a terminal (not --yes) it then opens `codex` for the hook review.
async function codexSetupCommand() {
  const dir = findWorkflowDir(flags.workspace || '.')
  if (!dir) { console.error('❌ Not inside an agents-workflow workspace — run inside one or pass --workspace <dir>'); process.exit(1) }
  const th = workspaceLang(dir) === 'th'
  const T = (a, b) => (th ? a : b)
  // same "enabled" test as codexStatus's workspace half: the Codex tool is part of this workspace (.codex/config.toml + AGENTS.md)
  if (!existsSync(join(dir, '.codex', 'config.toml')) || !existsSync(join(dir, 'AGENTS.md'))) { console.log(T('workspace นี้ไม่ได้ใช้ Codex (ไม่มี .codex/config.toml หรือ AGENTS.md) — ไม่มีอะไรต้องตั้ง ไม่ได้รัน codex', 'This workspace does not use Codex (no .codex/config.toml or AGENTS.md) — nothing to set up; codex was not run')); return }
  const { resolveArgv } = await importEsm(join(OFFICE_SRC, 'lib', 'engines.mjs'))
  let probe
  try { const [file, args] = resolveArgv(['codex', '--version']); probe = spawnSync(file, args, { encoding: 'utf8', timeout: 10000, windowsHide: true }) } catch { probe = { status: 1 } }
  if (probe.status !== 0) { console.error(T('❌ ไม่พบคำสั่ง codex — ติดตั้ง Codex CLI ก่อน แล้วรัน aw codex-setup อีกครั้ง', '❌ `codex` was not found — install the Codex CLI, then run aw codex-setup again')); process.exitCode = 1; return }
  console.log(`📁 ${dir}`)
  const st = printCodexSetup(dir, th)
  if (st === 'ok') return
  const tui = !flags.yes && isInteractive()
  if (!flags.yes) {
    const q = tui
      ? T('\nตั้งค่า Codex ตอนนี้เลยไหม? (`codex exec --trust` หนึ่งครั้ง แล้วเปิด `codex` ให้ review hooks) [y/N] ', '\nSet up Codex now? (`codex exec --trust` once, then `codex` opens for the hook review) [y/N] ')
      : T('\nให้ Codex บันทึก trust ของโฟลเดอร์นี้ใน ~/.codex/config.toml ตอนนี้? (รัน `codex exec --trust` หนึ่งครั้ง ใช้โควตา Codex เล็กน้อย) [y/N] ', '\nLet Codex save trust for this folder in ~/.codex/config.toml now? (runs `codex exec --trust` once, a tiny Codex request) [y/N] ')
    const a = (await ask(q)).trim().toLowerCase()
    if (a !== 'y' && a !== 'yes' && a !== 'ใช่') { console.log(T('ยกเลิก — ไม่ได้เปลี่ยนอะไร', 'Cancelled — nothing was changed')); return }
  }
  await performCodexSetup(dir, th, { tui })
}

async function doctor() {
  const dir = findWorkflowDir(flags.workspace || '.')
  const th = (dir ? workspaceLang(dir) : flags.lang) === 'th'
  const T = (thai, eng) => (th ? thai : eng)
  let problems = 0
  const line = (ok, text, hint) => {
    if (ok === false) problems += 1
    console.log(`${ok === true ? '✅' : ok === false ? '❌' : '⚠️ '} ${text}${hint ? `\n     → ${hint}` : ''}`)
  }
  console.log(T('\n🩺 aw doctor — ตรวจความพร้อม\n', '\n🩺 aw doctor — readiness check\n'))
  const major = Number(process.versions.node.split('.')[0])
  line(major >= 18, `Node ${process.versions.node}`, major >= 18 ? null : T('ต้องใช้ Node 18 ขึ้นไป', 'Node 18 or newer is required'))
  let py = null
  try { py = detectPython() } catch { py = null }
  line(py ? py.ok : false, py ? py.version : 'Python', py && py.ok ? null : T('bridge ต้องใช้ Python 3.9+', 'the bridge needs Python 3.9+'))

  const { checkSubscriptionLogin, scrubApiEnv, resolveArgv } = await importEsm(join(OFFICE_SRC, 'lib', 'engines.mjs'))
  const cacheRoot = dir || os.tmpdir()
  for (const engine of ['claude', 'codex']) {
    let v
    try { const [file, args] = resolveArgv([engine, '--version']); v = spawnSync(file, args, { encoding: 'utf8', timeout: 10000, windowsHide: true }) } catch { v = { status: 1 } }
    if (v.status !== 0) { line(null, T(`${engine} CLI ไม่ได้ติดตั้ง`, `${engine} CLI not installed`)); continue }
    const login = checkSubscriptionLogin(engine, join(cacheRoot, dir ? '' : 'aw-doctor'), scrubApiEnv(process.env).env)
    line(login.ok, `${engine} ${String(v.stdout).trim().split('\n')[0]} — ${login.ok ? T('login แบบ subscription', 'subscription login') : login.message}`)
  }
  const keys = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY'].filter(k => process.env[k])
  line(keys.length ? null : true, keys.length
    ? T(`ตั้ง ${keys.join(', ')} ไว้ — office/aw ask ตัดออกให้เสมอ (ใช้ subscription เท่านั้น)`, `${keys.join(', ')} set — office and aw ask always strip them (subscription only)`)
    : T('ไม่มี API key ใน environment', 'no API keys in the environment'))

  if (!dir) { line(null, T('ไม่ได้อยู่ใน agents-workflow workspace — ข้ามการตรวจ workspace', 'not inside an agents-workflow workspace — skipping workspace checks')); return }
  console.log(`\n📁 ${dir}`)
  const policy = Object.assign({}, (readJsonSafe(join(dir, 'interconnect', 'model-budget-policy.json'), {}).limits || {}), (readJsonSafe(join(dir, 'interconnect', 'model-budget-policy.local.json'), {}).limits || {}))
  line(true, T(`bridge: รันพร้อมกัน ${policy.maxConcurrentCliWorkflows || 1} · ${policy.maxExecutionsPerTask || '?'} dispatch/งาน · premium ${policy.maxPremiumExecutionsPerTask ?? '?'}`,
    `bridge: ${policy.maxConcurrentCliWorkflows || 1} concurrent · ${policy.maxExecutionsPerTask || '?'} dispatches/task · ${policy.maxPremiumExecutionsPerTask ?? '?'} premium`))
  const { missingGitignore } = await importEsm(join(OFFICE_SRC, 'lib', 'paths.mjs'))
  const missing = missingGitignore(existsSync(join(dir, '.gitignore')) ? readFileSync(join(dir, '.gitignore'), 'utf8') : '')
  line(!missing.length, missing.length
    ? T(`.gitignore ยังไม่มี: ${missing.join(', ')} (ข้อความงานดิบ/ผลลัพธ์ worker อาจถูก commit)`, `.gitignore is missing: ${missing.join(', ')} (raw task text / worker output could be committed)`)
    : T('ข้อมูล runtime (.office/, packets, runs, ledger, locks) อยู่ใน .gitignore', 'runtime data (.office/, packets, runs, ledger, locks) is gitignored'),
    missing.length ? 'aw upgrade  (or: aw ask / aw office adds them automatically)' : null)
  if (!officeInstalled(dir)) { line(null, T('ยังไม่ได้ติดตั้ง Virtual Office (aw office --install)', 'Virtual Office not installed (aw office --install)')); }
  else {
    const { officeHooksWired } = await importEsm(join(OFFICE_SRC, 'lib', 'settings.mjs'))
    const wired = officeHooksWired(readJsonSafe(join(dir, '.claude', 'settings.json'), {}))
    line(wired, T('Claude hooks ต่อกับ office แล้ว', 'Claude hooks wired to the office'), wired ? null : 'aw office --install')
    const port = Number(flags.port) || readJsonSafe(join(dir, 'office', 'config.json'), {}).port || 4777
    const free = await portFree(port)
    line(free ? true : null, T(`port ${port} ${free ? 'ว่าง' : 'ถูกใช้อยู่ (office เปิดอยู่แล้ว? หรือใช้ --port 0)'}`, `port ${port} ${free ? 'free' : 'in use (office already running? or use --port 0)'}`))
  }
  printCodexSetup(dir, th) // a warning, never a failed check: Codex may be intentionally unused here
  console.log(problems ? T(`\n${problems} รายการต้องแก้`, `\n${problems} problem(s) to fix`) : T('\nพร้อมใช้งาน 🐱', '\nAll good 🐱'))
  if (problems) process.exitCode = 1
}

// ─── help ─────────────────────────────────────────────────────────────────────

function showHelp() {
  const version = getSelfVersion()
  const versionLabel = version ? ` v${version}` : ''
  const line = '─'.repeat(60)
  console.log('')
  console.log('  agents-workflow CLI 🐱')
  console.log('  Multi-agent workflow for Claude Code & OpenAI Codex')
  console.log('  Both CLIs co-work on one shared rule set: WORKFLOW.md')
  console.log('')
  console.log(line)
  console.log('  COMMANDS')
  console.log(line)
  console.log('')
  console.log('  aw init <project-name> [parent-dir] [--office|--no-office] [--yes]')
  console.log('    Create a new agents-workflow workspace.')
  console.log('    Prompts for language, AI tool and the Virtual Office, then:')
  console.log(`      • Copies this package's bundled template${versionLabel} (no internet needed)`)
  console.log('      • Installs CLAUDE.md and/or AGENTS.md based on tool choice')
  console.log('      • Always keeps the shared WORKFLOW.md rule file and both skill trees')
  console.log('      • Checks for Python so the cross-CLI bridge can run')
  console.log('      • Applies language directive to all instruction files')
  console.log('      • Installs all agent skills from GitHub')
  console.log('      • Creates a VS Code .code-workspace file')
  console.log('      • Initializes a local git repo')
  console.log('      • With --office: adds office/, merges its hooks into .claude/settings.json,')
  console.log('        and lets the bridge run 3 workers at once')
  console.log('      • Always gitignores runtime data: .office/, bridge packets (raw task text), runs, ledger, locks')
  console.log('    Non-interactive: --yes [--lang th|en] [--tool claude|codex|both] [--no-skills]')
  console.log('')
  console.log('  aw upgrade [agents-workflow-path] [--dry-run] [--strict]')
  console.log('  aw upgrade [agents-workflow-path] --rollback [<backup>]')
  console.log('  aw upgrade --resolve [<file>[,<file>…]]')
  console.log(`    Upgrade an existing workspace with this package's bundled template${versionLabel}.`)
  console.log('    Keeps the workspace language and AI tool (--lang / --tool change them; only an explicit')
  console.log('    --tool removes the other runtime\'s entrypoint), then:')
  console.log('      • Checks npm for a newer package version; if installed, rerun upgrade')
  console.log('      • 3-way merges package text files (.md/.toml): base = .aw/baseline (what aw wrote last time),')
  console.log('        yours = the workspace file, theirs = the new package. Your edits and the team section')
  console.log('        (below `<!-- local additions` / `# local additions`) are kept')
  console.log('      • Same-line conflicts: your file is kept, the package version goes to <file>.aw-new')
  console.log('        (+ <file>.aw-merge with markers) and a NEEDS ATTENTION summary is printed')
  console.log('      • Other package files are replaced; .claude/settings.json is merged as JSON')
  console.log('      • Skills are downloaded to a temp dir first (a failed download changes nothing) and follow')
  console.log('        the same keep-yours rules; your own files and custom skills are never replaced or removed')
  console.log('      • Backs up every file it changes (.upgrade-backup-<time>/, gitignored); any failure rolls back')
  console.log('      • Commits only the paths it changed (incl. the .aw/ baseline); your staged and other work stay')
  console.log('    --dry-run  print the per-file plan, write nothing   --strict  exit 2 while any conflict / .aw-new remains')
  console.log('    --rollback [<backup>]  restore the latest (or the named) backup, incl. the baseline; the state')
  console.log('                           before it is kept in a new <backup>-pre-rollback folder')
  console.log('    --resolve [<files>]    after merging an .aw-new by hand: record the package version as the new')
  console.log('                           base and remove the .aw-new / .aw-merge copies (all pending when no file)')
  console.log('    Preserves: memories/, projects/, PROJECT.md, tasks/, research/,')
  console.log('               context/session-state.json and all agent-bridge runtime state,')
  console.log('               model-budget-policy.local.json, .office/ and office/config.json')
  console.log('    Upgrades office/ when installed; offers to install it otherwise (default no).')
  console.log('    Path defaults to ./agents-workflow if not specified.')
  console.log('')
  console.log('  aw office [--workspace <path>] [--port <n>] [--no-open] [--install] [--uninstall-hooks] [--font <file>|none] [--rotate-token]')
  console.log('  aw office --clean-uploads [--older-than 7d]')
  console.log('  aw office --draw <persona-id> [--dry-run]')
  console.log('    Start the Virtual Office (127.0.0.1 only) and open it in the browser.')
  console.log('    --install adds it to an existing workspace.')
  console.log('    The UI token is kept per workspace (~/.agents-workflow/office-state/, owner-only), so open tabs')
  console.log('    keep working after a restart; --rotate-token makes a new one (old tabs must open the new link).')
  console.log('    --draw sends a custom sprite sheet task to timsum@codex. --dry-run validates the packet.')
  console.log('    --font uses your own .ttf/.otf/.woff/.woff2 (≤ 20 MB), copied to .office/fonts/ (local only,')
  console.log('    never committed or published); --font none removes it. UI language = the workspace language.')
  console.log('')
  console.log('  aw ask --to <role>[@claude|@codex] --task "…" [--own <file>] [--no-wait]')
  console.log('  aw ask --check <taskId> | aw ask --list')
  console.log('    Delegate through scripts/agent_bridge.py (same lock, budget and ledger).')
  console.log('    Roles: angpao, phayu, taifoon, timsum, bonus.')
  console.log('')
  console.log('    Model: --category <c> (default: the role\'s category in the model table); --model/--effort need --model-reason.')
  console.log('')
  console.log('  aw models [--json] [--sync]')
  console.log('    Print the model table (task category → Claude / Codex model + effort, role defaults).')
  console.log('    --sync rewrites model/effort in .claude/agents/*.md, .codex/agents/*.toml and .codex/config.toml')
  console.log('    from the table, after you change interconnect/model-budget-policy.local.json.')
  console.log('')
  console.log('  aw persona add --id <id> --name "<name>" --role "<role>" [--room …] [--permissions dev|qa|ux|research]')
  console.log('                 [--sprite pool-…] [--accessory …] [--fur "#rrggbb"] [--from-file draft.md] [--dry-run] [--yes]')
  console.log('  aw persona list | show <id> | remove <id> [--yes]')
  console.log('    Add a teammate: writes only persona/<id>.md + .claude/agents/<id>.md (strictly validated).')
  console.log('  aw workspace add <folder> [--name "<name>"] [--read|--write] [--no-vscode]')
  console.log('  aw workspace list | remove <folder|name>')
  console.log('    Add a folder to <name>.code-workspace (comments kept, VS Code updates live) + team access.')
  console.log('    Inside an office session it becomes an approval card; only the user applies it.')
  console.log('    Inside an office session it never writes — the user approves a card in the office.')
  console.log('')
  console.log('  aw handoff [--print]')
  console.log('    Write .office/context/handoff.md (nothing else is started).')
  console.log('  aw handoff continue --to codex|claude [--role <role>]')
  console.log('    Only when you ask for it: continue the role on the other CLI.')
  console.log('')
  console.log('  aw doctor')
  console.log('  aw codex-setup [--workspace <dir>] [--yes]   trust this folder for Codex (runs `codex exec --trust`, never edits ~/.codex yourself)')
  console.log('    Check Node, Python, CLI subscription logins, API-key env vars, office wiring.')
  console.log('')
  console.log('  aw help')
  console.log('    Show this help message.')
  console.log('')
  console.log(line)
  console.log('  PROMPTS (asked by init & upgrade)')
  console.log(line)
  console.log('')
  console.log('  Language:')
  console.log('    [1] ภาษาไทย (Thai)   — all agent responses in Thai')
  console.log('    [2] English           — prepends English directive to all files')
  console.log('')
  console.log('  AI Tool:')
  console.log('    [1] Claude Code       — installs CLAUDE.md, uses claude -p to spawn')
  console.log('    [2] Codex             — installs AGENTS.md, uses codex --approval-mode')
  console.log('    [3] Both              — installs both files; the two CLIs co-work')
  console.log('')
  console.log(line)
  console.log('  CO-WORK BRIDGE')
  console.log(line)
  console.log('')
  console.log('  WORKFLOW.md is the shared rule set both CLIs read, so Claude Code and')
  console.log('  Codex run the same workflow. With tool option [3] (Both), either CLI can')
  console.log('  hand one task packet to the other through the Python bridge:')
  console.log('')
  console.log('    python scripts/agent_bridge.py --provider codex [--category review] \\')
  console.log('      --packet context/agent-task.json          # dry-run; add --execute to run')
  console.log('')
  console.log('  The bridge validates the packet, enforces one run at a time, and records')
  console.log('  every dispatch in context/agent-bridge-ledger.jsonl. It reports process')
  console.log('  status only — a finished run is never QA approval.')
  console.log('')
  console.log(line)
  console.log('  INSTALLED SKILLS')
  console.log(line)
  console.log('')
  console.log('  Agent           Skill                        Source')
  console.log('  ─────────────  ────────────────────────────  ──────────────────────────')
  console.log('  Angpao         planning-and-task-breakdown   addyosmani/agent-skills ⭐62k')
  console.log('  Taifoon (QA)   code-review-and-quality       addyosmani/agent-skills ⭐62k')
  console.log('  Taifoon (QA)   security-and-hardening        addyosmani/agent-skills ⭐62k')
  console.log('  Phayu (Dev)    api-and-interface-design      addyosmani/agent-skills ⭐62k')
  console.log('  Phayu (Dev)    debugging-and-error-recovery  addyosmani/agent-skills ⭐62k')
  console.log('  Timsum (UX)    ui-ux-pro-max                 nextlevelbuilder        ⭐93k')
  console.log('  Bonus (Research)  planning-and-task-breakdown   addyosmani/agent-skills ⭐62k')
  console.log('')
  console.log(line)
  console.log('  EXAMPLES')
  console.log(line)
  console.log('')
  console.log('  aw init my-app')
  console.log('  aw init my-app D:\\working')
  console.log('  aw upgrade')
  console.log('  aw upgrade D:\\working\\workspace-my-app')
  console.log('  aw init my-app --office --yes --lang th --tool both')
  console.log('  aw office')
  console.log('  aw ask --to taifoon --task "review src/auth.ts"')
  console.log('')
  console.log(line)
  console.log('  REQUIREMENTS')
  console.log(line)
  console.log('')
  console.log('  • Node.js ≥ 18')
  console.log('  • Git (for skill installation and repo init)')
  console.log('  • claude CLI  — Claude Code mode')
  console.log('  • codex CLI   — Codex mode')
  console.log('  • Python ≥ 3.9 — cross-CLI bridge and task-log helper; optional')
  console.log('  • Virtual Office: no extra installs (zero npm dependencies); local only;')
  console.log('    agents run only through the logged-in subscription CLIs, never a paid API')
  console.log('')
}

// ─── desktop connector (MCP for Claude Desktop / Codex Desktop) ──────────────

async function desktopCommand() {
  const sub = args[1]
  const mcpSrc = join(OFFICE_SRC, 'mcp', 'server.mjs')
  if (!existsSync(mcpSrc)) {
    console.error('❌ office/mcp/server.mjs not found — run: aw upgrade')
    process.exit(1)
  }
  if (sub === 'pack') await desktopPack(mcpSrc)
  else if (sub === 'codex') await desktopCodex(mcpSrc)
  else {
    console.log('')
    console.log('  aw desktop — MCP connector for Claude Desktop & the Codex desktop app')
    console.log('')
    console.log('  aw desktop pack                   Create agents-workflow.mcpb for Claude Desktop')
    console.log('  aw desktop codex [--write]        Print (or append) Codex MCP config block')
    console.log('                                    --workspace <dir>  override workspace path')
    console.log('')
  }
}

async function desktopPack(mcpSrc) {
  const tmpDir = join(os.tmpdir(), `aw-mcpb-${Date.now()}`)
  mkdirSync(tmpDir, { recursive: true })
  try {
    const { copyFileSync } = require('fs')
    copyFileSync(mcpSrc, join(tmpDir, 'server.mjs'))

    const manifest = {
      schema_version: 'v1',
      name: 'agents-workflow',
      display_name: 'Agents Workflow (อั่งเปา)',
      description: 'อั่งเปา orchestrator — เชื่อมต่อ workflow กับ Claude Desktop / Codex Desktop. Zero dependencies, local only.',
      platforms: ['darwin', 'win32'],
      command: { type: 'stdio', command: 'node', args: ['server.mjs', '--workspace', '${workspace}'] },
      user_config: {
        workspace: {
          type: 'directory',
          description: 'เลือก workspace folder ที่มี WORKFLOW.md / Choose your agents-workflow folder (contains WORKFLOW.md)',
        },
      },
    }
    writeFileSync(join(tmpDir, 'manifest.json'), JSON.stringify(manifest, null, 2))

    const outDir = flags.workspace ? resolve(flags.workspace) : resolve('.')
    const output = join(outDir, 'agents-workflow.mcpb')

    if (process.platform === 'win32') {
      execSync(
        `powershell.exe -NoProfile -Command "Compress-Archive -Path '${tmpDir}\\*' -DestinationPath '${output.replace(/'/g, "''")}' -Force"`,
        { stdio: 'inherit' },
      )
    } else {
      execSync(`cd "${tmpDir}" && zip -j "${output}" manifest.json server.mjs`, { stdio: 'inherit' })
    }

    console.log(`✅ Created: ${output}`)
    console.log('   Claude Desktop: double-click the .mcpb file to install')
    console.log('   ส่งไฟล์นี้ให้ทีม แล้วดับเบิลคลิกใน Claude Desktop')
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

async function desktopCodex(mcpSrc) {
  const workspaceDir = flags.workspace ? resolve(flags.workspace) : (findWorkflowDir('.') || resolve('.'))
  const toml = [
    '[mcp_servers.agents-workflow]',
    'type = "stdio"',
    'command = "node"',
    `args = [${JSON.stringify(mcpSrc)}, "--workspace", ${JSON.stringify(workspaceDir)}]`,
    '',
  ].join('\n')

  console.log('\n# Add to ~/.codex/config.toml — เพิ่มใน ~/.codex/config.toml\n')
  console.log(toml)

  if (!flags.write) {
    console.log('💡 Run: aw desktop codex --write   to append automatically (with backup)')
    return
  }

  const configPath = join(os.homedir(), '.codex', 'config.toml')
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const answer = await new Promise(resolve => rl.question(`เขียนลง ${configPath} ? (y/N) `, resolve))
  rl.close()
  if (!answer.toLowerCase().startsWith('y')) { console.log('ยกเลิก / Cancelled'); return }

  if (existsSync(configPath)) {
    const backup = configPath + '.bak'
    cpSync(configPath, backup)
    console.log(`💾 Backup: ${backup}`)
  } else {
    mkdirSync(dirname(configPath), { recursive: true })
  }

  const existing = existsSync(configPath) ? readFileSync(configPath, 'utf8') : ''
  const sep = existing && !existing.endsWith('\n') ? '\n' : ''
  writeFileSync(configPath, existing + sep + toml)
  console.log(`✅ Written: ${configPath}`)
  console.log('   ChatGPT Desktop: Settings › MCP servers will now show agents-workflow')
}

// ─── router ───────────────────────────────────────────────────────────────────

// Run as the `aw` command; required as a module (package dev tools such as scripts/gen-known-bases.mjs) it only
// exports the pure helpers and runs nothing.
if (require.main === module) {
  switch (command) {
    case 'init':
      initProject(args[1], args[2]).catch(err => {
        console.error('❌ Error:', err.message)
        process.exit(1)
      })
      break
    case 'upgrade':
      upgradeWorkflow(args[1]).catch(err => {
        console.error('❌ Error:', err.message)
        process.exit(1)
      })
      break
    case 'office':
      officeCommand().catch(err => { console.error('❌ Error:', err.message); process.exit(1) })
      break
    case 'ask':
      passthrough('ask.mjs')
      break
    case 'persona':
      passthrough('persona.mjs')
      break
    case 'workspace':
      passthrough('workspace.mjs')
      break
    case 'handoff':
      passthrough('handoff.mjs')
      break
    case 'spawn':
      // r19: aw spawn --role <id> --engine claude|codex --task "…" [--parent-session <id>] [--cwd <dir>] -- <command…>
      passthrough('spawn.mjs')
      break
    case 'desktop':
      desktopCommand().catch(err => { console.error('❌ Error:', err.message); process.exit(1) })
      break
    case 'models':
      modelsCommand().catch(err => { console.error('❌ Error:', err.message); process.exit(1) })
      break
    case 'codex-setup':
      codexSetupCommand().catch(err => { console.error('❌ Error:', err.message); process.exit(1) })
      break
    case 'doctor':
      doctor().catch(err => { console.error('❌ Error:', err.message); process.exit(1) })
      break
    case '--version':
    case '-v':
    case 'version':
      console.log(getSelfVersion() || 'unknown')
      break
    case 'help':
      showHelp()
      break
    default:
      console.log('')
      console.log('  agents-workflow CLI 🐱')
      console.log('  Claude Code + Codex on one shared rule set (WORKFLOW.md)')
      console.log('')
      console.log('  aw init <project-name> [parent-dir]    Create a new workspace')
      console.log('  aw upgrade [agents-workflow-path]      Upgrade an existing workspace')
      console.log('  aw office                              Open the Virtual Office')
      console.log('  aw ask --to <role> --task "…"          Delegate through the bridge')
      console.log('  aw persona add|list|show|remove        Manage office personas')
      console.log('  aw workspace add|list|remove           Folders of the VS Code workspace')
      console.log('  aw handoff | aw doctor                 Living handoff · readiness check')
      console.log('  aw models [--sync]                     Model table: task category → model + effort')
      console.log('  aw spawn --role <id> --task "…" -- …   Run a persona CLI so the office shows it')
      console.log('  aw help                                Show full help')
      console.log('')
      console.log('  Co-work: choose tool [3] Both, then hand a packet across CLIs with')
      console.log('  python scripts/agent_bridge.py --provider codex [--category <c>] --packet <file>')
      console.log('')
  }
} else {
  module.exports = { mergeKind, knownBaseKey, renderPackageFile, maskOwned, splitTeam, tomlInsideLines }
}

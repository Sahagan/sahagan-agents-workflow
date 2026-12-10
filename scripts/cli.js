#!/usr/bin/env node
/**
 * agents-workflow CLI
 * Usage:
 *   aw init <project-name> [workspace-parent-dir] [--office|--no-office] [--yes] [--lang th|en] [--tool claude|codex|both] [--no-skills]
 *   aw upgrade [agents-workflow-path] [--office|--no-office] [--yes] [--lang th|en] [--tool …] [--no-skills] [--no-self-update]
 *   aw office [--workspace <path>] [--port <n>] [--no-open] [--install] [--uninstall-hooks] [--font <file>|none] [--rotate-token]
 *   aw office --clean-uploads [--older-than 7d]
 *   aw office --folders | --allow <folder> [--read|--write] | --disallow <folder>
 *   aw office --draw <persona-id> [--dry-run]
 *   aw ask … | aw handoff … | aw doctor
 *   aw models [--json] [--sync] [--workspace <path>]
 * Node >= 18. The Virtual Office (template/office/) is ESM and is loaded with dynamic import().
 */

const { execSync, spawn, spawnSync } = require('child_process')
const { existsSync, mkdirSync, writeFileSync, readFileSync, rmSync, cpSync, readdirSync, statSync, lstatSync, realpathSync } = require('fs')
const { join, resolve, dirname, sep } = require('path')
const { pathToFileURL } = require('url')
const readline = require('readline')
const os = require('os')
const net = require('net')

const TEMPLATE_SRC          = join(__dirname, '..', 'template')
const UXUI_SKILL_REPO       = 'https://github.com/nextlevelbuilder/ui-ux-pro-max-skill.git'
const ADDYOSMANI_SKILL_REPO = 'https://github.com/addyosmani/agent-skills.git'

// Flags may appear anywhere; positional arguments keep their old meaning.
const BOOL_FLAGS  = ['office', 'no-office', 'yes', 'no-skills', 'no-self-update', 'no-open', 'install', 'uninstall-hooks', 'clean-uploads', 'dry-run', 'help', 'version', 'folders', 'read', 'write', 'rotate-token']
const VALUE_FLAGS = ['lang', 'tool', 'workspace', 'port', 'font', 'older-than', 'draw', 'allow', 'disallow']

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
      out.flags[key] = inline !== undefined ? inline : missing ? (['font', 'draw', 'allow', 'disallow'].includes(key) ? true : undefined) : argv[++i]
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
  '-c', 'diff.external=', '-c', 'core.sshCommand=false', '-c', 'safe.bareRepository=explicit', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0']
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
const isDevOnly = relPath => /^(office\/)?tools(\/|$)/.test(relPath.replace(/\\/g, '/'))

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

// Keep local-only runtime data out of git for EVERY workspace (office or not): .office/, raw task packets,
// raw worker output, the bridge ledger and its locks. Single source of truth: office/lib/paths.mjs.
async function ensureWorkspaceGitignore(dir) {
  const { ensureGitignore } = await importEsm(join(OFFICE_SRC, 'lib', 'paths.mjs'))
  return ensureGitignore(dir)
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
async function mergeTemplateSettings(srcPath, dstPath) {
  const { mergeClaudeSettings } = await importEsm(join(OFFICE_SRC, 'lib', 'settings.mjs'))
  let mine
  try { mine = JSON.parse(readFileSync(dstPath, 'utf8')) } catch { mine = null }
  if (!mine || typeof mine !== 'object' || Array.isArray(mine)) { cpSync(srcPath, dstPath); return 'replaced (yours was not valid JSON — see the backup)' }
  const { settings, changed } = mergeClaudeSettings(mine, JSON.parse(readFileSync(srcPath, 'utf8')))
  if (changed) writeFileSync(dstPath, JSON.stringify(settings, null, 2) + '\n')
  return changed ? 'merged (your permissions, hooks and statusLine kept)' : 'already up to date'
}

// Merge the office hook block into .claude/settings.json (idempotent; keeps permissions and other hooks).
async function wireClaudeHooks(dir) {
  const { mergeClaudeSettings } = await importEsm(join(OFFICE_SRC, 'lib', 'settings.mjs'))
  const block = readJsonSafe(join(dir, 'office', 'claude-settings.office.json'), null) || readJsonSafe(join(OFFICE_SRC, 'claude-settings.office.json'), {})
  const file = join(dir, '.claude', 'settings.json')
  const existing = readJsonSafe(file, {})
  const { settings, changed, notes } = mergeClaudeSettings(existing, block)
  if (changed) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(settings, null, 2) + '\n')
  }
  return notes
}

// Bridge concurrency for office users lives in the bridge's own local override (never in the shared policy).
function seedBridgeConcurrency(dir) {
  const file = join(dir, 'interconnect', 'model-budget-policy.local.json')
  const current = readJsonSafe(file, null)
  if (current && current.limits && current.limits.maxConcurrentCliWorkflows !== undefined) return current.limits.maxConcurrentCliWorkflows
  const next = current || { _readme: 'Local overrides merged over model-budget-policy.json by scripts/agent_bridge.py. `aw upgrade` never overwrites this file. Remove a key to fall back to the shared policy.' }
  next.limits = { ...(next.limits || {}), maxConcurrentCliWorkflows: OFFICE_CONCURRENCY }
  writeFileSync(file, JSON.stringify(next, null, 2) + '\n')
  return OFFICE_CONCURRENCY
}

// The office UI/server language = the workspace language chosen at init/upgrade (office/config.json "lang").
// Rewrites only that key; every other user setting in config.json is kept.
function recordOfficeLang(dir, lang) {
  if (lang !== 'th' && lang !== 'en') return
  const file = join(dir, 'office', 'config.json')
  const cfg = readJsonSafe(file, null)
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg) || cfg.lang === lang) return
  writeFileSync(file, JSON.stringify({ ...cfg, lang }, null, 2) + '\n')
}

// Copy office/ (code only), wire hooks, gitignore .office/, opt the bridge into parallel slots.
async function installOffice(dir, m, lang) {
  console.log(m.officeInstalling)
  const dst = join(dir, 'office')
  for (const { relPath, fullPath } of collectTemplateFiles(OFFICE_SRC)) {
    if (isRuntimeJunk(relPath) || isDevOnly(relPath)) continue
    const target = join(dst, relPath)
    if (relPath === 'config.json' && existsSync(target)) continue // user-editable
    mkdirSync(dirname(target), { recursive: true })
    cpSync(fullPath, target)
  }
  recordOfficeLang(dir, lang)
  await ensureWorkspaceGitignore(dir)
  const notes = await wireClaudeHooks(dir)
  console.log(m.officeInstalled(notes.join(', ')))
  console.log(m.officeConcurrency(seedBridgeConcurrency(dir)))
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
    `When you take a task:\n${a.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n${a.tail ? `\n${a.tail}\n` : ''}`,
    'utf8')
}

// English agent files + the subagent_type examples in CLAUDE.md follow the workspace language. Idempotent.
function applyAgentNames(dir, lang) {
  if (lang !== 'en') return
  for (const file of Object.keys(AGENT_FILES_EN)) {
    const rel = `.claude/agents/${file}`
    if (existsSync(join(dir, rel))) writeFileSync(join(dir, rel), localizedTemplate(rel, lang))
  }
  const claudeMd = join(dir, 'CLAUDE.md')
  if (existsSync(claudeMd)) {
    let text = readFileSync(claudeMd, 'utf8')
    for (const [th, en] of Object.entries(THAI_AGENT_NAMES)) text = text.split(`"${th}"`).join(`"${en}"`)
    writeFileSync(claudeMd, text, 'utf8')
  }
}

function applyLanguageDirective(dir, lang) {
  applyAgentNames(dir, lang)
  if (lang === 'th') return

  const directive =
    '> **Response Language: English** — Always respond to the user in English, ' +
    'regardless of the language used in these instruction files.\n\n'

  for (const file of ['CLAUDE.md', 'AGENTS.md', 'WORKFLOW.md', 'interconnect/worker-contract.md', 'interconnect/runtime-adapters.md', 'interconnect/model-budget-policy.md', 'persona/orchestrator.md', 'persona/dev-lead.md', 'persona/qa-lead.md', 'persona/uxui-designer.md', 'persona/researcher.md', 'interconnect/coordination.md', '.claude/skills/session-start/SKILL.md', '.claude/skills/session-end/SKILL.md', '.claude/skills/initproject/SKILL.md', '.agents/skills/session-start/SKILL.md', '.agents/skills/session-end/SKILL.md']) {
    const p = join(dir, file)
    if (!existsSync(p)) continue
    // Skills must start with YAML frontmatter for runtime discovery.
    const text = readFileSync(p, 'utf8')
    const frontmatter = /^---\r?\n[\s\S]*?\r?\n---\r?\n(?:\r?\n)?/.exec(text)
    const start = frontmatter?.[0].length ?? 0
    writeFileSync(p, text.slice(0, start) + directive + text.slice(start), 'utf8')
  }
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

function installSkills(workflowDir, m) {
  const skillsDir = join(workflowDir, '.claude', 'skills')
  mkdirSync(skillsDir, { recursive: true })

  // UI/UX Pro Max (ติ่มซำ)
  console.log(m.skillSetup)
  const uxuiDir = join(skillsDir, 'ui-ux-pro-max')
  if (existsSync(uxuiDir)) rmSync(uxuiDir, { recursive: true, force: true })
  mkdirSync(uxuiDir, { recursive: true })
  const tmpUxui = join(os.tmpdir(), `uxui-${Date.now()}`)
  if (gitOk(['clone', UXUI_SKILL_REPO, tmpUxui, '--depth', '1', '--quiet'], '.')) {
    try { cpSync(tmpUxui, uxuiDir, { recursive: true }); rmSync(tmpUxui, { recursive: true, force: true }); console.log(m.skillDone) }
    catch { console.log(m.skillFail) }
  } else { console.log(m.skillFail) }

  // addyosmani: planning + code-review + security (อั่งเปา + ใต้ฝุ่น)
  console.log(m.addySetup)
  const tmpAddy = join(os.tmpdir(), `addy-${Date.now()}`)
  if (gitOk(['clone', ADDYOSMANI_SKILL_REPO, tmpAddy, '--depth', '1', '--quiet'], '.')) {
    try {
      for (const skill of ['planning-and-task-breakdown', 'code-review-and-quality', 'security-and-hardening', 'api-and-interface-design', 'debugging-and-error-recovery']) {
        const dst = join(skillsDir, skill)
        if (existsSync(dst)) rmSync(dst, { recursive: true, force: true })
        cpSync(join(tmpAddy, 'skills', skill), dst, { recursive: true })
      }
      rmSync(tmpAddy, { recursive: true, force: true })
      console.log(m.addyDone)
    } catch { console.log(m.addyFail) }
  } else { console.log(m.addyFail) }

  mirrorSkillsToAgents(workflowDir, m)
}

// Codex loads skills from .agents/skills/, Claude Code from .claude/skills/.
// session-start / session-end ship in both trees already; initproject is Claude-only.
const MIRROR_SKIP = ['session-start', 'session-end', 'initproject']

function mirrorSkillsToAgents(workflowDir, m) {
  console.log(m.mirrorSetup)
  try {
    const srcDir = join(workflowDir, '.claude', 'skills')
    const dstDir = join(workflowDir, '.agents', 'skills')
    if (!existsSync(srcDir)) { console.log(m.mirrorFail); return }
    mkdirSync(dstDir, { recursive: true })
    const skills = readdirSync(srcDir, { withFileTypes: true })
      .filter(e => e.isDirectory() && !MIRROR_SKIP.includes(e.name))
      .map(e => e.name)
    for (const skill of skills) {
      const dst = join(dstDir, skill)
      // replace, never merge — repeated upgrades must not accumulate stale files
      if (existsSync(dst)) rmSync(dst, { recursive: true, force: true })
      cpSync(join(srcDir, skill), dst, { recursive: true })
    }
    console.log(m.mirrorDone(skills.length))
  } catch { console.log(m.mirrorFail) }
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
      return !(rel === 'office' || rel.startsWith('office' + sep)) && !isRuntimeJunk(rel)
    },
  })
  console.log(m.copied)

  // 4. Apply language directive
  applyLanguageDirective(workflowDir, lang)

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
}

// ─── upgrade ──────────────────────────────────────────────────────────────────

async function upgradeWorkflow(targetPath = '.') {
  // 0. Self-update check
  const currentVer = getSelfVersion()
  const latestVer  = flags['no-self-update'] ? null : getLatestNpmVersion('sahagan-agents-workflow')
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

  // 1. Language
  const lang = await chooseLang()
  const m = MSGS[lang]

  // 2. Detect agents-workflow directory
  let workflowDir = resolve(targetPath)
  if (!existsSync(join(workflowDir, 'persona'))) {
    const nested = join(workflowDir, 'agents-workflow')
    if (existsSync(join(nested, 'persona'))) {
      workflowDir = nested
    } else {
      console.error(m.upgradeNotFound(workflowDir))
      process.exit(1)
    }
  }
  console.log(m.upgradeDetected(workflowDir))

  // 3. AI tool
  const tool = await chooseTool(m)
  const label = toolLabel(m, tool)

  // 3b. Virtual Office: upgraded when installed; offered (default no) when not — never forced
  const hadOffice = officeInstalled(workflowDir)
  const addOffice = !hadOffice && await chooseOffice(m.upgradeOfficePrompt, false)

  // 4. Diff template vs installed — detect every changed/new file automatically
  console.log(`\n📊 Scanning bundled template${currentVer ? ` from v${currentVer}` : ''} for changes...`)
  const templateFiles = collectTemplateFiles(TEMPLATE_SRC)
  const toUpdate = []

  for (const { relPath, fullPath: srcPath } of templateFiles) {
    if (isUserData(relPath) || isRuntimeJunk(relPath) || isDevOnly(relPath)) continue
    if (isOfficePath(relPath) && !hadOffice) continue // installOffice() handles a fresh install
    const dstPath = join(workflowDir, relPath)
    if (USER_EDITABLE_ONCE.includes(relPath) && existsSync(dstPath)) continue
    if (!existsSync(dstPath)) {
      toUpdate.push({ relPath, srcPath, dstPath, isNew: true })
    } else {
      const a = localizedTemplate(relPath, lang) || readFileSync(srcPath)
      const b = readFileSync(dstPath)
      if (!a.equals(b)) toUpdate.push({ relPath, srcPath, dstPath, isNew: false })
    }
  }

  const newFiles     = toUpdate.filter(f => f.isNew)
  const changedFiles = toUpdate.filter(f => !f.isNew)

  if (toUpdate.length === 0) {
    console.log('   ✅ All template files are already up to date')
  } else {
    if (newFiles.length)     { console.log(`\n   New (${newFiles.length}):`);     newFiles.forEach(f => console.log(`     + ${f.relPath}`)) }
    if (changedFiles.length) { console.log(`\n   Changed (${changedFiles.length}):`); changedFiles.forEach(f => console.log(`     ~ ${f.relPath}`)) }
  }

  // 5. Backup only the files that will actually change
  let backupDir = null
  if (changedFiles.length > 0) {
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    backupDir = join(workflowDir, `.upgrade-backup-${ts}`)
    mkdirSync(backupDir, { recursive: true })
    console.log('\n' + m.upgradeBackup(backupDir))
    for (const { relPath, dstPath } of changedFiles) {
      const dest = join(backupDir, relPath)
      mkdirSync(dirname(dest), { recursive: true })
      cpSync(dstPath, dest)
    }
    console.log(m.upgradeBackupDone)
  }

  // 6. Apply all updates (changed + new)
  if (toUpdate.length > 0) {
    console.log('\n' + m.upgradeFiles)
    for (const { relPath, srcPath, dstPath, isNew } of toUpdate) {
      mkdirSync(dirname(dstPath), { recursive: true })
      // .claude/settings.json is merged, never overwritten: user permissions/statusLine/hooks survive (backup kept)
      if (relPath.replace(/\\/g, '/') === '.claude/settings.json' && !isNew) console.log(`   .claude/settings.json: ${await mergeTemplateSettings(srcPath, dstPath)}`)
      else cpSync(srcPath, dstPath)
    }
    console.log(m.upgradeFilesDone)
  }

  // 6a. Delete obsolete template files that were removed in past versions
  const removed = []
  for (const rel of REMOVED_TEMPLATE_FILES) {
    if (isOfficePath(rel) && !hadOffice) continue
    const target = join(workflowDir, rel)
    if (existsSync(target)) {
      try { rmSync(target); removed.push(rel) } catch { /* best-effort */ }
    }
  }
  if (removed.length) {
    console.log(`\n🗑️  Removed ${removed.length} obsolete file(s):`)
    removed.forEach(f => console.log(`   - ${f}`))
  }

  // 6b. Migrate office/config.json: drop keys removed in this version
  if (hadOffice || addOffice) {
    const cfgFile = join(workflowDir, 'office', 'config.json')
    if (existsSync(cfgFile)) {
      try {
        const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'))
        if ('mode' in cfg) {
          const { mode: _dropped, ...rest } = cfg
          writeFileSync(cfgFile, JSON.stringify(rest, null, 2) + '\n')
        }
      } catch { /* config unreadable — leave it */ }
    }
  }

  // 6c. Keep runtime data (raw packets, worker output, ledger, locks, .office/) out of git
  await ensureWorkspaceGitignore(workflowDir)
  warnTrackedRuntime(workflowDir)

  // 6d. Office: re-wire hooks (a template settings.json update must not drop them) or install fresh
  if (hadOffice) {
    recordOfficeLang(workflowDir, lang)
    console.log(m.officeInstalled((await wireClaudeHooks(workflowDir)).join(', ')))
  } else if (addOffice) await installOffice(workflowDir, m, lang)

  // 7. Apply language directive
  applyLanguageDirective(workflowDir, lang)
  // 7a. Native agent files follow the workspace model table (local overrides survive the template copy)
  await syncModelTable(workflowDir)

  // 8. Handle AI instruction files
  // Only the entrypoints are tool-specific. WORKFLOW.md and both skill trees
  // (.claude/skills/, .agents/skills/) stay in place for every tool choice.
  console.log(m.aiSetup(label))
  if (tool === 'claude' && existsSync(join(workflowDir, 'AGENTS.md'))) rmSync(join(workflowDir, 'AGENTS.md'))
  if (tool === 'codex'  && existsSync(join(workflowDir, 'CLAUDE.md'))) rmSync(join(workflowDir, 'CLAUDE.md'))
  console.log(m.aiReady(label))
  reportPython(m)

  // 9. Update all skills
  if (!flags['no-skills']) {
    console.log(m.upgradeSkills)
    installSkills(workflowDir, m)
  }

  // 10. Git commit
  console.log('\n' + m.upgradeCommit)
  gitOk(['add', '.'], workflowDir)
  gitOk(['commit', '-m', `upgrade: agents-workflow updated to bundled template${currentVer ? ` v${currentVer}` : ''}`], workflowDir)

  // 11. Done
  console.log('\n╔════════════════════════════════════════════════╗')
  console.log('║  ✅ Upgrade complete!')
  console.log('╚════════════════════════════════════════════════╝')
  console.log(`\n📁 ${workflowDir}`)
  console.log(`🤖 AI: ${label}`)
  console.log(m.coworkNote)
  if (toUpdate.length === 0) {
    console.log('\n   ✅ Template already up to date — skills refreshed only')
  } else {
    console.log(m.upgradeUpdated)
    newFiles.forEach(({ relPath }) => console.log(`   + ${relPath}`))
    changedFiles.forEach(({ relPath }) => console.log(`   ~ ${relPath}`))
    if (!flags['no-skills']) console.log('   ✅ skills (api-and-interface-design, debugging-and-error-recovery, ui-ux-pro-max, planning, code-review, security)')
  }
  console.log(`\n${m.upgradeKept}`)
  console.log('   🔒 memories/')
  console.log('   🔒 projects/')
  console.log('   🔒 PROJECT.md')
  console.log('   🔒 context/session-state.json')
  console.log('   🔒 context/agent-bridge-ledger.jsonl, context/agent-bridge.lock, context/agent-bridge-runs/')
  console.log('   🔒 tasks/, research/')
  console.log('   🔒 interconnect/model-budget-policy.local.json, context/agent-bridge-packets/')
  console.log('   🔒 .office/ (Virtual Office runtime data), office/config.json')
  if (backupDir) console.log(`\n💾 Backup: ${backupDir}`)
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
  console.log('  aw upgrade [agents-workflow-path]')
  console.log(`    Upgrade an existing workspace with this package's bundled template${versionLabel}.`)
  console.log('    Prompts for language and AI tool, then:')
  console.log('      • Checks npm for a newer package version; if installed, rerun upgrade')
  console.log('      • Smart-diffs bundled template files against the workspace')
  console.log('      • Backs up only changed existing files before overwriting')
  console.log('      • Adds new bundled template files when missing')
  console.log('      • Re-installs all skills to their latest versions')
  console.log('      • Commits the upgrade with a descriptive message')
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

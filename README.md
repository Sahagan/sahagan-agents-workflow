# sahagan-agents-workflow 🐱

[![npm version](https://img.shields.io/npm/v/sahagan-agents-workflow.svg)](https://www.npmjs.com/package/sahagan-agents-workflow) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT) [![npm downloads](https://img.shields.io/npm/dm/sahagan-agents-workflow.svg)](https://www.npmjs.com/package/sahagan-agents-workflow)

A multi-agent working method for **Claude Code** and **OpenAI Codex**, packaged as a workspace template you can install in one command.

Most agent setups are a pile of prompts. This one is a **workflow**: a single shared rule set that both AI tools obey, five specialist roles with real boundaries, a budget that stops runaway spending, an independent QA gate that cannot be faked, and a bridge that lets a Claude session hand work to Codex and back — on the same rules, in the same repository, with the accounting written down.

---

## The team

| Role | Name | Owns | Reviews |
|------|------|------|---------|
| Orchestrator | **Angpao** (อั่งเปา) | Coordination, state, task log, memory | Scope, routing, synthesis |
| Dev Lead | **Phayu** (พายุ) | Code, within assigned file ownership | Architecture and implementation |
| QA Lead | **Taifoon** (ใต้ฝุ่น) | Nothing — read-only by design | Independent quality and security gate |
| UX/UI Designer | **Timsum** (ติ่มซำ) | UI and design files in scope | UX and accessibility |
| Research Specialist | **Bonus** (โบนัส) | Research reports only | Research, source and codebase archaeology |

The orchestrator does not write code. The reviewer does not write files. Each worker is a **leaf**: it does the one task it was given and stops — it never spawns another agent or calls another CLI. That single constraint is what keeps a multi-agent run from turning into an unbounded tree of subprocesses.

![PIXEL AGENTS — agents working in VS Code](.github/assets/pixel-agents-demo.png)
*Spawned agents are real OS subprocesses, so they show up in the [PIXEL AGENTS](https://marketplace.visualstudio.com/items?itemName=sahagan.pixel-agents) VS Code extension as pixel characters in an office layout.*

---

## Install

```bash
npm install -g sahagan-agents-workflow
```

## Quick start

```bash
aw init my-app                       # create the workspace
# open my-app.code-workspace in VS Code
# run /session-start — Angpao loads the rules, memory and pending work
```

`aw init` asks three questions: your language (English by default, Thai available), your AI tool — Claude Code, Codex, or **both** — and whether to add the optional [Virtual Office](#virtual-office). Choosing *both* is the point: one workspace, one rule set, two runtimes.

Non-interactive: `aw init my-app --yes --lang en --tool both --office` (or `--no-office`).

---

## What makes this different

### One rule set, two runtimes

`CLAUDE.md` and `AGENTS.md` are thin entrypoints. Neither contains rules. Both point at **`WORKFLOW.md`**, the single shared rule file that Claude Code, Codex and even a plain chat window all read. Change a rule once and every runtime gets it. There is no second copy to drift.

```
WORKFLOW.md                          the rules — read once per session by the orchestrator
├── interconnect/coordination.md     routing, the task packet, parallel and review rules
├── interconnect/worker-contract.md  the short contract a leaf worker receives (≈4 KB, not the whole rule set)
├── interconnect/runtime-adapters.md how to actually invoke each tool, and what each sandbox really guarantees
└── interconnect/model-budget-policy.md   which model for which job, and the spend ceiling
```

### Workers get a contract, not the library

A naive setup injects the full persona and rule set into every spawn, and pays for it on every call. Here the orchestrator loads the rules once; each worker receives a compact **worker contract** plus a role brief scoped to its task. Long personas and reference documents are passed as paths with versions, and read only within scope.

### A budget that is actually enforced

The default work package is four dispatches: **do → review → fix → re-check**, with at most one premium-model call. The bridge counts dispatches per task ID in a ledger and refuses the fifth. A call that failed to even start a process is recorded as `voided`, so it does not consume a slot it never used.

### Honest status, by construction

The bridge reports `process_succeeded` when a subprocess returned without a runtime error — and in the same object reports `taskStatus: "unverified"` and `qaApproved: false`. A process exiting zero is not a passing task, a worker's self-review is never an independent QA pass, and the workflow requires you to say so plainly when a reviewer was unavailable. Every layer of this template is written to make an unearned "done" hard to produce by accident.

### Roles are boundaries, not costumes

`workMode` (what kind of work) is separate from `accessMode` (what the runtime may touch). Only `accessMode` selects the sandbox and tool list: a review runs `readonly` with `Read,Glob,Grep`; write work runs with `Edit,Write` added. A Claude leaf never receives `Bash` or an agent-spawning tool. A Codex leaf gets the filesystem sandbox and has native delegation switched off, but the sandbox restricts writes rather than command execution — the wrapper says so in its own output rather than implying more. The role table is documentation; the access mode is what the runtime enforces.

---

## The cross-CLI bridge

`template/scripts/agent_bridge.py` lets the runtime you are sitting in hand a bounded task to the other one. A Claude Code session can dispatch to Codex; a Codex session can dispatch to Claude Code. The receiver is a leaf: it does the task, returns its report, and stops.

It is a wrapper around the CLIs you already have installed and logged into. It is **not** an API proxy, it does not move quota between accounts, and it does not enable any billing.

### Using it

```bash
# 1. copy the packet template and fill it in
cp context/agent-task.template.json context/task-PROJ-101.json

# 2. dry run — validates the packet, renders the exact argv, calls no model
python scripts/agent_bridge.py --provider codex --profile economy --packet context/task-PROJ-101.json

# 3. run it for real
python scripts/agent_bridge.py --provider codex --profile economy --packet context/task-PROJ-101.json --execute
```

Swap `--provider claude` to send the other way. `--profile premium` selects the stronger model and requires a written `premiumReason` and a known `billingBasis` in the packet before it will execute.

### The task packet

```jsonc
{
  "taskId": "PROJ-101",
  "projectRoot": "/absolute/path/to/project",   // must exist
  "role": "dev-lead",
  "roleBrief": "Implement only the owned files; report evidence and blockers.",
  "workMode": "write",        // write | revise | expand | deterministic | review
  "accessMode": "write",      // readonly | write  — this alone controls the sandbox
  "goal": "State the bounded task.",
  "ownedFiles": ["src/api.ts"],                 // relative, no "..", nothing else may be touched
  "sources": [{ "path": "/absolute/path", "version": "commit-or-date" }],
  "constraints": ["Do not modify files outside ownedFiles."],
  "acceptanceCriteria": ["State observable completion evidence."],
  "billingBasis": "subscription"                // subscription | authorized_credits | unknown
}
```

The packet is validated before anything runs: `review` may not request write access, write modes may not run read-only, owned paths may not escape the project, sources must exist, and premium requires its justification. Bad packets are rejected with a reason instead of being sent to a model.

### What it guarantees, and what it does not

**Enforced by the runtime:** the Codex filesystem sandbox (`read-only` vs `workspace-write`) with native delegation disabled, and for Claude a tool allowlist plus an empty strict MCP configuration so the leaf inherits no external tools. Codex is given no tool allowlist and no MCP restriction by this wrapper, and its dry-run report states that explicitly.

**Enforced by the wrapper:** one active CLI workflow at a time (single-flight lock), leaf depth of one, the dispatch and premium ceilings, a 24,000-character prompt cap, and a 600-second timeout.

**Cooperative only:** file ownership, task scope, and work-package identity — the ledger counts per task ID, so starting a new ID starts a new budget, and nothing but the operator's discipline prevents that. Native or direct CLI calls made outside the bridge are outside its lock and its counters too. The policy still applies to all of these, but by agreement rather than by enforcement, and the wrapper says so in its own output rather than implying a guarantee it cannot make.

### Operational details that matter in practice

- **Stale locks recover safely.** The lock records its owner's PID. A later run releases it only when that process is genuinely gone, logging `stale_lock_released` to the ledger. A PID that cannot be inspected is treated as alive — the safe direction. `--lock-status` reports the state without acquiring or releasing anything.
- **Worker output is never lost.** If the run directory cannot be written, the report carries `stdoutInline` and `stderrInline` rather than discarding the work.
- **A corrupt ledger fails loudly.** One malformed line stops the bridge with the file, the line number and the repair instruction, because silently skipping records would undercount the budget.
- **Evidence is kept.** Every dispatch writes stdout and stderr under `context/agent-bridge-runs/`, with an append-only ledger at `context/agent-bridge-ledger.jsonl`.

The bridge ships with its unit test suite, which lands at `agents-workflow/tests/` in your workspace. Run it from the workflow directory any time — it is the only way to confirm the bridge behaves on your own Python and OS before trusting it with `--execute`:

```bash
python -m unittest discover -s tests -t tests
```

---

## Virtual Office

> ออฟฟิศแมวแบบ local (ไม่บังคับ): เห็นทุก agent ทั้ง Claude Code และ Codex แบบ live, สั่งงานข้าม role ผ่าน bridge ตัวเดิม, คุยกับแต่ละ role ในเบราว์เซอร์ และกดปุ่มเดียวส่งต่อ Claude ⇄ Codex เมื่อใกล้ชน usage limit — ใช้เฉพาะ CLI ที่ login แบบ subscription, ข้อมูลอยู่ในเครื่องเท่านั้น

An optional, local-only office for the team. Install it with `aw init --office`, or add it to an existing workspace with `aw office --install`; `aw upgrade` keeps it up to date when present and never installs it unasked.

```bash
aw office                                   # opens http://127.0.0.1:4777/?token=…
aw ask --to taifoon --task "review src/auth.ts"
aw ask --to phayu@codex --task "add input validation" --own src/form.ts --no-wait
aw ask --check <taskId>                     # status, reply and remaining budget
aw handoff                                  # write the living handoff file (only that)
aw handoff continue --to codex --role phayu # you: the same role continues on the other CLI
aw doctor                                   # Node, Python, subscription logins, hook wiring
aw office --font ~/fonts/MyFont.ttf         # use your own font (local only) · --font none to remove
aw ask --to phayu@codex --task "fix the layout in this screenshot" --attach shot.png
aw office --clean-uploads --older-than 7d   # remove old images attached in the Console
aw office --allow ~/Downloads --read         # let office agents read a folder (--write to write) · --disallow · --folders
aw workspace add ~/projects/site --write    # add a folder to the .code-workspace (VS Code updates live) + team access · list · remove
```

<!-- screenshot placeholder: .github/assets/virtual-office.png (office floor) and the Console panel -->

- **One dispatch system.** `aw ask` and the office's "assign" button only build a valid task packet and run `scripts/agent_bridge.py --execute`. The lock, the ledger, the per-task budget and the sandbox mapping are the bridge's — Codex workers get `workspace-write` (read-only for Taifoon), never full access. Claude workers never get general `Bash` (only อั่งเปา in the Console gets Bash limited to `aw ask`); Codex in `workspace-write` *can* still run shell commands, inside its sandbox (writes confined to the workspace, no network). The office reads the ledger, lock and run artifacts to show requests, replies, running workers and **remaining budget**.
- **Opt-in parallelism.** The bridge now reads an optional `interconnect/model-budget-policy.local.json` (preserved by `aw upgrade`). Installing the office sets `limits.maxConcurrentCliWorkflows` to 3 there; without that file the bridge is single-flight exactly as in 1.5.0.
- **Living handoff.** `.office/context/handoff.md` is regenerated from session state, task log, git status, bridge ledger and agent notes, in the same sections as `context/handoff.template.md`. Agents read it with `notes.md` at session start and write summaries to `notes.md` at milestones (rules in `WORKFLOW.md` → *Virtual Office และ shared context*).
- **Console.** Talk to any of the five roles on either engine from the browser, with per-role permissions (write roles: `Read,Glob,Grep,Edit,Write` / `workspace-write`; QA and Plan mode: read-only), streaming output, stop, and resume.
- **Hooks only when installed.** `aw init --office` / `aw office --install` merge `office/claude-settings.office.json` into `.claude/settings.json` — your permissions and hooks are kept, and re-running adds nothing. Hook commands are guarded with a `node -e` file check, so they work in any shell (Windows included). Office-launched Codex commands pass `notify` explicitly, because Codex ignores an untrusted project's `.codex/config.toml`.

- **Talk to อั่งเปา.** The Console's main target is the orchestrator. **+ New session** starts an อั่งเปา chat whose first turn runs `session-start`; sessions are `active`, `paused` (resumable — อั่งเปา sleeps at the head desk) or `ended` (after `session-end` succeeds; read-only history of who was summoned, their task and report). อั่งเปา delegates from the Console with Claude's `Agent` tool or `aw ask` (Bash is limited to that command), and each teammate walks in carrying that session's id — through subagents, `bin/spawn.mjs` and the bridge alike. Click a cat to see its brief, live activity, files, images and report, and to stop it where the CLI allows (Claude Agent-tool subagents can't be stopped one by one). Ending a session while teammates still work asks first: wait, stop all, or let them finish. — *คุยกับอั่งเปา อั่งเปาปลุกทีมเอง ทีมผูกกับ session ที่เรียกมา* (details: `office/README.md` → *Session และการสั่งงาน*)
- **New teammates from the office.** Tell อั่งเปา "สร้าง persona ใหม่ชื่อ ขนม เป็น Data Analyst": it drafts the persona and the office shows a card (preview + cat) — press **Create** and the new cat walks in. Or run `aw persona add --id kanom --name "ขนม" --role "Data Analyst" [--dry-run|--yes]` yourself (`list`, `show`, `remove`). Only `persona/<id>.md` and `.claude/agents/<id>.md` are written, every field is validated, and inside an office session the command can only propose. When an agent is refused a protected file (`.claude/settings.json`, `office/…`), you get a one-time approval card with the exact diff — hooks and settings in red. — *สร้างสมาชิกใหม่จาก office ได้ ทุกการแก้ไฟล์ที่ป้องกันไว้ต้องผ่านการ์ดอนุมัติ* (details: `office/README.md` → *Persona ใหม่และการขออนุมัติ*)
- **Your own personas.** Add `persona/<id>.md` (optional `office:` frontmatter: name, match keywords, room, colours, accessory) and the office shows them, maps subagents and `aw ask --to <id>` to them, and seats them — rooms have fixed desks and extra cats work from the living room. See `persona/README.office.md`.
- **Thai / English.** The office UI and `aw office` messages follow the language you chose at `aw init` / `aw upgrade` (stored as `"lang"` in `office/config.json`; older workspaces are detected from the WORKFLOW.md language directive). A TH/EN toggle in the header overrides it per browser. — *UI และข้อความของ office ใช้ภาษาที่เลือกตอน init/upgrade และสลับ TH/EN ได้จากหัวหน้า*
- **Images in the Console.** Attach png/jpeg/webp/gif (📎, drag & drop, paste; ≤ 10 MB, ≤ 4 per message) and see images agents produce inline. Codex gets them with `exec --image`, Claude as image blocks via `-p --input-format stream-json` in Standard chats, and by path (opened with Read) in Full access chats, which use the plain text input so your claude.ai connectors load (all verified with real CLIs), bridge workers via `aw ask --attach`. Uploads live in `.office/uploads/` (gitignored, 0600, original names never stored, removed after 14 days by default); produced images are served only from the workspace folders through short-lived signed URLs. **Images may contain personal data — they stay on this machine.** — *แนบรูปให้ agent และดูรูปที่ agent สร้างได้ใน Console รูปเก็บในเครื่องเท่านั้น* (details: `office/README.md` → *รูปภาพใน Console*)
- **Allowed folders.** Agents the office launches (Console, bridge workers it starts, spawn) write **only** in the workspace folders plus folders you allow (Claude also reads only there): `aw office --allow <dir> --read|--write` (or Settings → Allowed folders, or approve the card that appears when an agent is refused — "พายุอยากเข้าถึง ~/Downloads — [อนุญาตอ่าน] [อนุญาตเขียน] [ไม่อนุญาต]"). Claude is enforced with path-scoped `Read`/`Edit`/`Write` rules; Codex writes with a permissions profile — **Codex reads cannot be limited**, and `/tmp` is read-only for Codex unless `"codexTmpWritable": true`. **Protected paths** — the code and config the office and bridge run (`office/`, `scripts/`, `interconnect/`, `.claude/`, `.codex/`, `.agents/`, `.git/`, `.vscode/` …) — are never writable for an agent, even inside the workspace, and inside an office session `aw ask` cannot switch to another workspace. `/`, your home folder, hidden home folders and system folders can never be allowed. Any file type can be attached (📎), and files agents write show up with ⬇ download and *Save to…*. **Extra folders may hold personal data — allow only what the task needs.** — *agent ของ office เขียนได้เฉพาะ workspace และโฟลเดอร์ที่คุณอนุญาต (ยกเว้นโฟลเดอร์ที่ office รันเอง ซึ่งแก้ไม่ได้เสมอ) · Claude อ่านได้เฉพาะที่เดียวกัน ส่วน Codex อ่านได้ทุกที่* (details: `office/README.md` → *โฟลเดอร์ที่อนุญาตและไฟล์*)
- **Workspace folders from the office.** Settings → *Folders* is one list of every folder the team may use (name, path, shown in VS Code ✓/✗, read or read + write), with add / remove. Ask อั่งเปา "เพิ่ม ~/projects/site เข้า workspace" and it proposes a **folder card** (path, exists, git branch, editable name, *show in VS Code*, team access) that only you can approve; or run `aw workspace add <path> [--name …] [--read|--write] [--no-vscode]` / `list` / `remove`. The `<name>.code-workspace` file is edited in place as JSONC — comments, settings and formatting are kept, the write is atomic, and VS Code picks it up at once. `/`, your home, hidden folders, system folders and the folder that holds the `.code-workspace` itself can never be added. Agents can never edit the `.code-workspace` or approve a card themselves.
- **Residual risk.** An agent that can write files (and Codex, which has a shell in its sandbox) can still leave things *your own tools* run later — project scripts, husky/pre-commit hooks, `.envrc`, build output folders. **Review agent work like a PR from an outside contributor** before you build, test or commit (the office shows this reminder on the first writable turn and in Settings; details: `office/README.md` → *Residual risk*).
- **Bring your own font.** This package ships **no font files**. `aw office --font <file>` (`.ttf`, `.otf`, `.woff`, `.woff2`, ≤ 20 MB, header-checked) copies your font to `.office/fonts/` — gitignored, local only — and the office uses it everywhere (`aw office --font none` goes back to the system font). Commercial fonts usually forbid redistribution: never commit or share that file. — *ใช้ฟอนต์ของคุณเองได้ด้วย `aw office --font <ไฟล์>` ไฟล์อยู่ใน `.office/fonts/` ในเครื่องเท่านั้น ฟอนต์เชิงพาณิชย์มักห้ามแจกจ่ายต่อ อย่า commit หรือแชร์* (details: `office/README.md` → *ภาษาและฟอนต์*)

**Cost.** Every agent runs through the CLIs you are already signed in to (`claude` with a claude.ai subscription, `codex` with ChatGPT). API-key environment variables are stripped from every process the office or `aw ask` starts, and before any worker runs — Console, `aw handoff continue`, the office's assign button / `POST /api/request`, and `aw ask` — the CLI's own login is checked (`claude auth status` / `codex login status`): a CLI logged in with a Console API key, or not logged in, is refused with `not_logged_in` and nothing is spawned. The office server does this check asynchronously (warmed at startup, successes cached 10 minutes), so it never blocks. The office's HTTP "API" is local plumbing between the page and the server on `127.0.0.1` — it never calls a model API.

**PDPA / privacy.** The office itself makes no outbound calls (zero npm dependencies, no CDN, no telemetry); the agent CLIs talk to their own vendors as usual, and Bonus (research) may use WebSearch/WebFetch, which can send data out in a URL — don't give Bonus tasks that involve personal data. Event summaries, chat titles and the handoff pass a redactor (emails, LINE IDs, Thai phone numbers, 13-digit national IDs, card numbers, keys, tokens and Basic auth) and are capped at 140 characters. **Raw text is stored locally in three places:** task packets in `context/agent-bridge-packets/` hold the task text exactly as typed (`aw ask --task`, the office's assign box), `context/agent-bridge-runs/` holds raw worker output, and `.office/logs/` holds raw CLI output (mode 0600). All of these, plus the bridge ledger and locks, are added to `.gitignore` by `aw init`, `aw upgrade`, `aw office --install`, `aw ask` and `aw handoff` (`aw doctor` checks it) — never share or commit them. `dryRun` writes nothing. The office token only stops other web pages; any local process can use the office (threat model in `office/README.md`).

---

## Session lifecycle

### `/session-start`

Angpao reads `WORKFLOW.md` and the coordination rules, scans `persona/` so newly added roles are discovered rather than remembered, loads `PROJECT.md`, `memories/MEMORY.md` and the relevant memory files, parses the whole of `projects/task-log.jsonl` to find the latest status per task ID, reconciles it against `context/session-state.json`, and reports what is genuinely pending — separating stale entries from confirmed ones.

### `/session-end`

Completed work is appended to the task log with evidence; unfinished work records its last action and blockers. Decisions worth keeping go into `memories/` as individual files with an index line. Rules are improved only where the session produced evidence — and improvements go into the shared rule files, never into a parallel copy. Nothing is committed or pushed automatically.

Both skills are mirrored byte-for-byte in `.claude/skills/` and `.agents/skills/` so Claude Code and Codex run the same protocol.

---

## State and handoff

| File | Purpose |
|------|---------|
| `projects/task-log.jsonl` | Append-only history. Read the latest record per `taskId`; never overwrite. |
| `context/session-state.json` | Snapshot of the current session: runtime, agents, decisions, validation, budget. |
| `context/session-state.template.json` | Clean starting point. Never copy it over a state file that has live work in it. |
| `context/handoff.template.md` | Crossing runtimes, machines or days: goal, ownership, source versions, what is done and not done, QA result, next instruction. |
| `memories/MEMORY.md` | One-line index into `memories/` — loaded at session start. |

---

## CLI reference

### `aw init <project-name> [parent-dir] [--office | --no-office] [--yes]`

Creates `workspace-<project-name>/` containing `agents-workflow/` and a VS Code `.code-workspace` file. Copies the bundled template (no network needed), applies your language choice, keeps the entrypoints for your chosen tool, optionally installs the Virtual Office, initialises a local git repository, installs the agent skills from GitHub, and checks whether Python is available for the bridge. `--yes` takes every default; `--lang th|en`, `--tool claude|codex|both` and `--no-skills` (offline) skip their questions.

### `aw upgrade [agents-workflow-path]`

Applies the template bundled with the installed package. If a newer version of the package exists, `upgrade` installs it and then stops, asking you to rerun the same command so the newly installed package applies its own bundled template rather than the one you started with.

On the run that does the work, it walks the entire bundled template and compares every file against your installed copy — new and changed files are listed explicitly, changed files are backed up to a timestamped `.upgrade-backup-*` directory before being replaced, and the skills are refreshed and re-mirrored.

**Never overwritten:** `memories/`, `projects/`, `tasks/`, `research/`, `PROJECT.md`, `context/session-state.json`, the bridge's runtime state (`context/agent-bridge-ledger.jsonl`, `context/agent-bridge.lock*`, `context/agent-bridge-runs/`, `context/agent-bridge-packets/`), `interconnect/model-budget-policy.local.json`, `.office/` and `office/config.json`.

The office is upgraded when installed and offered (default *no*) when it is not. `.claude/settings.json` is **merged**, not overwritten: your permissions, hooks and statusLine stay, the template's permissions are added, and the previous file is kept in the backup; the office hooks are then re-merged. Runtime paths (`.office/`, bridge packets, runs, ledger, locks) are added to `.gitignore`, and you are warned if an older workspace already committed any of them. The self-update step only ever moves to a **newer** published version (`--no-self-update` skips it). Same non-interactive flags as `init`.

### `aw office [--workspace <path>] [--port <n>] [--no-open] [--install] [--uninstall-hooks] [--font <file>|none]`

Starts the [Virtual Office](#virtual-office) for the workspace you are in (or `--workspace`) and opens the browser. `--install` adds it to an existing workspace; `--uninstall-hooks` removes its hook block from `.claude/settings.json`; `--font <file>` installs your own font locally (`--font none` removes it). Messages follow the workspace language.

`aw office --clean-uploads [--older-than 7d]` removes images attached in the Console (`.office/uploads/`) and their bridge copies — all of them, or only those older than the given age (`7d`, `12h`, `30m`) — without starting the office.

### `aw ask` · `aw persona` · `aw handoff` · `aw doctor`

`aw ask --to <role>[@claude|@codex] --task "…"` delegates through the bridge (`--own`, `--source`, `--accept`, `--mode`, `--task-id`, `--attach <image>` (repeatable, ≤ 4), `--no-wait`, `--dry-run`, `--check <taskId>`, `--list`). `aw handoff [--print]` only writes the living handoff; `aw handoff continue --to codex|claude [--role <role>]` (yours to run) continues on the other CLI — inside a standard office session it becomes an approval card, and it is refused while a session is ending. `aw doctor` checks Node, Python, subscription logins, API-key variables and office wiring. `aw persona add|list|show|remove` creates or removes a teammate (only `persona/<id>.md` + `.claude/agents/<id>.md`; `--dry-run`, `--yes`; inside an office session it proposes instead of writing). `aw ask`, `aw persona` and `aw handoff` work without the office installed.

### `aw help`

Full help, including the bridge dry-run example.

---

## Workspace layout

```
workspace-my-app/
├── my-app.code-workspace
└── agents-workflow/
    ├── WORKFLOW.md                  shared rules — the one source of truth
    ├── CLAUDE.md / AGENTS.md        thin entrypoints, one per runtime
    ├── PROJECT.md                   your project's own facts
    ├── interconnect/
    │   ├── coordination.md          routing, task packet, review rules
    │   ├── worker-contract.md       the compact contract a leaf receives
    │   ├── runtime-adapters.md      how to invoke each tool; what each sandbox really means
    │   ├── model-budget-policy.md   model and spend policy, in prose
    │   ├── model-budget-policy.json the values the bridge actually enforces
    │   └── no-mcp.json              empty strict MCP config for leaf workers
    ├── persona/                     the five roles, in full
    ├── context/                     session state, task packet and handoff templates
    ├── scripts/agent_bridge.py      the cross-CLI bridge
    ├── tests/                       the bridge's unit tests
    ├── templates/project-runtime/   model/effort config to copy into any project root
    ├── memories/                    project memory (yours — never overwritten)
    ├── projects/task-log.jsonl      append-only task history
    ├── .claude/                     Claude Code settings, subagents, skills
    ├── .agents/skills/              the same session skills, for Codex
    ├── .codex/config.toml           Codex model defaults for this root
    ├── office/                      Virtual Office (only when installed)
    └── .office/                     office runtime data — local only, gitignored
```

---

## Choosing models

Role and model are deliberately separate. A worker does not inherit the orchestrator's expensive model — general work runs on a mid-tier model at medium reasoning, and a premium model is chosen once per work package with a stated reason.

`interconnect/model-budget-policy.json` holds the values the bridge enforces: the economy and premium model per provider, the dispatch ceilings, the prompt cap and the timeout. **Set the model names to what your account can actually use** — the shipped values are examples, not entitlements. An optional `allowedModelPrefixes` map lets a team pin a floor and refuse silent downgrades; leave it out and any non-empty model name is accepted.

Model and effort settings only apply to sessions opened at the root that contains the config file. To make them apply inside a project repository, copy `templates/project-runtime/` into that root and **merge** the keys rather than overwriting — permissions and hooks live in the same file.

---

## Skills

Installed automatically by `aw init` and refreshed by `aw upgrade`:

| Skill | Used by | Source |
|-------|---------|--------|
| `api-and-interface-design` | Phayu | [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills) |
| `debugging-and-error-recovery` | Phayu | [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills) |
| `ui-ux-pro-max` | Timsum | [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) |
| `planning-and-task-breakdown` | Angpao, Bonus | [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills) |
| `code-review-and-quality` | Taifoon | [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills) |
| `security-and-hardening` | Taifoon | [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills) |

Bundled with the template: `session-start`, `session-end`, `initproject`. The downloaded skills are installed into `.claude/skills/` and mirrored into `.agents/skills/`, so Codex finds them where the shared rules say to look.

Phayu injects at most **one** skill per task — `api-and-interface-design` for interface and contract work, `debugging-and-error-recovery` for bug hunting, and neither for general implementation. Injecting two at once is explicitly disallowed.

---

## Requirements

- **Node.js 18+** for the CLI
- **Claude Code** and/or **Codex CLI**, installed and signed in
- **Python 3.9+** — only for the cross-CLI bridge (and so `aw ask`); everything else works without it
- Virtual Office: nothing extra — it runs on the same Node 18+ with zero npm dependencies
- **git** for skill installation and workspace initialisation

---

## Design principles

1. **One rule set.** Change it once; every runtime sees it. No parallel copies to drift apart.
2. **Leaf workers.** A spawned agent never spawns. Depth is one, and concurrency is one by default.
3. **Access mode is the enforcement.** Role names are documentation; the sandbox and tool list decide what can actually happen.
4. **Independent review.** A writer reviewing its own work is a self-review and must be reported as one.
5. **Bounded spend.** Four dispatches per work package, one premium call, counted in a ledger.
6. **Say what is true.** A zero exit code is not a passing task. An unavailable reviewer is a blocked gate, not an approval.
7. **The template stays neutral.** Project-specific rules live in their own file, registered in `WORKFLOW.md`. Nothing in the shared core hardcodes a project, a path or an account.

---

## License

MIT © Sahagan — see [LICENSE](LICENSE).

Issues and pull requests: [github.com/Sahagan/sahagan-agents-workflow](https://github.com/Sahagan/sahagan-agents-workflow)

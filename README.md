# sahagan-agents-workflow 🐱

[![npm version](https://img.shields.io/npm/v/sahagan-agents-workflow.svg)](https://www.npmjs.com/package/sahagan-agents-workflow) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT) [![npm downloads](https://img.shields.io/npm/dm/sahagan-agents-workflow.svg)](https://www.npmjs.com/package/sahagan-agents-workflow)

**A multi-agent team for Claude Code and Codex, in one command, with a pixel-art office where you can watch every agent work live.**

Created and maintained by **[Sahagan Nuytoom](https://github.com/Sahagan)** · [Website](https://sahagan.github.io/sahagan-agents-workflow/) · [npm](https://www.npmjs.com/package/sahagan-agents-workflow)

![The high-rise Virtual Office at night: lead offices on the mezzanine, hot desks, QA lab, studio, library and lounge around the golden Angpao statue, with the city lit up behind the glass](https://raw.githubusercontent.com/Sahagan/sahagan-agents-workflow/v1.9.2/.github/assets/office-hero.png)

- **One rule set for Claude Code and Codex.** Both CLIs read the same `WORKFLOW.md`. A Claude session can hand a bounded task to Codex and back, in the same repository, with a budget ledger.
- **A real team of roles with a QA gate.** An orchestrator, a dev lead, a designer, a researcher and a read-only QA lead. Each worker is a leaf that cannot spawn more agents, and a self-review never counts as QA.
- **A Virtual Office to watch every agent live.** You keep working in VS Code or a terminal. Every session and subagent, Claude and Codex, walks into a local pixel-art office, where you can follow it and read what it did.

---

## What's new in 1.11

![The high-rise Virtual Office with the Task map tab beside it: counts, the top open tasks by priority with the agent on each (Claude or Codex), and an Expand to full screen button (mock data)](https://raw.githubusercontent.com/Sahagan/sahagan-agents-workflow/v1.11.1/.github/assets/office-taskmap.png)

- **Task map in the Virtual Office.** The tab shows a short summary first (counts, the top open tasks, lanes); **Expand to full screen** opens the whole map, which you can drag, zoom and filter. It draws every task in the task log as a pixel-art mind map: lanes per project, parent → subtask, "waits for" and related links, status icons, priority badges, who created it (owner or Angpao), which agent is on it (Claude or Codex) and when it finished. Click a task for its timeline: who did what and when, and who picked up unfinished work (for example Codex → Claude). Map, List and Timeline views; the Timeline zooms from weeks to years for long-running work; a calendar picks the date range. Screenshots use mock data.
- **The workflow always follows the task log, in Claude Code and Codex.** Every owner request is prioritised (P0–P3), related to existing work and recorded before work starts; when a required detail is missing, Angpao asks one question and records the task as pending. Hooks re-inject the role, the intake rules and the open tasks after compaction or resume, and remind on every request, in both Claude Code and Codex (`scripts/workflow_hook.py`).
- **Task log v2, recorded automatically.** Tasks carry createdAt / createdBy, priority, lane, acceptance, relations and completedBy (agent + engine). `aw spawn`, the bridge, the Claude Agent tool and Codex `spawn_agent` write assign / handover / result events on their own. `task_log.py brief` / `touched` give session start and end a 2 KB view of the log; `find` and `audit` keep it complete.
- **Old tasks show up too.** `aw upgrade` backfills tasks from older versions (append-only; nothing is invented) so they appear on the map with dates and lanes.

| Full-screen map (drag to pan, filters) | Timeline, weeks to years |
|---|---|
| ![Full-screen Task map: lanes, parent and dependency links, priority and status, creator, agent and engine, with the task detail and its timeline (mock data)](https://raw.githubusercontent.com/Sahagan/sahagan-agents-workflow/v1.11.1/.github/assets/office-taskmap-full.png) | ![Full-screen timeline at year zoom: one bar per task from creation to completion, handover markers and a today line (mock data)](https://raw.githubusercontent.com/Sahagan/sahagan-agents-workflow/v1.11.1/.github/assets/office-taskmap-timeline.png) |

---

## What's new in 1.9

- **Desktop connector (MCP) for people who don't use a terminal.** Claude Desktop and the Codex desktop app can now work in the same workspace as Claude Code and Codex CLI: the same identity (Angpao), task log, memory and handoff. See [Desktop connector](#desktop-connector-claude-desktop--codex-desktop).
- **Codex keeps the Angpao identity after compaction.** `AGENTS.md` and `CLAUDE.md` share one core: identity, session start, task-log rules, and re-anchoring after compaction. Codex also gets `developer_instructions` that send it back to `AGENTS.md` when its context is compacted. Both runtimes write the task log through one helper, `scripts/task_log.py` (`append`, `latest --open`, `check`), which validates and locks each entry.
- **A new office: a two-level high-rise.** The office now has a mezzanine with a grand staircase, a glass elevator, an elevator entrance and a golden Angpao statue in the atrium. It has a city skyline with day and night themes and comes in S, M and L sizes. Walls and furniture block the cats, so a cat never walks through a wall.
- **Old cat sprites no longer appear.** A sheet that fails to load is retried on its own. Nothing is drawn before the sheets are ready. Helper agents (Claude and Codex) get one of the six pool cats. A failed agent leaves through the elevator, and an agent whose process has died is removed.
- **The office is a viewer only.** The console mode and the Office Bus panel are removed. Every write endpoint returns `403 viewer_mode`, except the two that the viewer needs.
- **Budget counting in one place.** `office/bin/spawn.mjs` counts dispatches in the same ledger as the bridge. It takes `--task-id`, refuses a spawn once a task reaches its cap, and `--over-budget "<reason>"` overrides the cap and records why.

---

## Quick start

```bash
npm install -g sahagan-agents-workflow

aw init my-app --office      # create the workspace, with the Virtual Office
cd workspace-my-app/agents-workflow
aw office                    # open the office in your browser (local only)
```

Open `workspace-my-app/my-app.code-workspace` in VS Code and talk to the orchestrator as usual: run `/session-start` in Claude Code, or start `codex`. The cats walk into the office by themselves.

`aw init` asks for your language (English by default), your AI tool (Claude Code, Codex, or **both**) and whether to add the office. Non-interactive: `aw init my-app --yes --lang en --tool both --office` (or `--no-office`).

---

## Virtual Office

**Command in VS Code or a terminal, watch in the office.**

1. **Viewer mode (the default).** The office only watches. It never starts, stops, steers or approves a session. You keep commanding in your own editor or terminal.
2. **"All cats" monitor.** One live row per agent, Claude and Codex, grouped by session, showing its role, source (VS Code / CLI / Codex), state and current action.
3. **Transcript reader.** Click a cat to read its session: prompts, replies, tool calls with ✓/✕, subagent spawns and images. Absolute paths are removed and personal data is redacted.
4. **Zoom and follow.** Wheel or pinch to zoom and drag to pan. Click a cat and the camera follows it while it walks to its room, works, and carries its report back.
5. **Child topics.** Every spawned child shows what it works on, taken from the Agent tool `description`, the `--task` of `aw spawn` / `aw ask`, or the `Task: …` first line of a Codex `spawn_agent` message. The redactor removes emails, phone numbers, LINE IDs and card numbers, but it cannot detect people's names, so keep names out of those briefs and use internal IDs instead (PDPA).
6. **Office sizes.** The office grows with the team, from S to M to L, and the cats walk to their new seats when it does.

| The "All cats" monitor | The transcript reader |
|---|---|
| ![The high-rise office by day with the All cats monitor: Claude and Codex agents grouped by session, with live actions](https://raw.githubusercontent.com/Sahagan/sahagan-agents-workflow/v1.9.2/.github/assets/office-monitor.png) | ![A session's transcript: the prompt, an attached screenshot, a tool call, a subagent spawn, edits and the reply](https://raw.githubusercontent.com/Sahagan/sahagan-agents-workflow/v1.9.2/.github/assets/office-transcript.png) |

![The high-rise office at three sizes: S, M and L, growing with the number of cats](https://raw.githubusercontent.com/Sahagan/sahagan-agents-workflow/v1.9.2/.github/assets/office-sizes.png)

<sub>Screenshots come from a fresh demo workspace (`aw init demo-app --office --lang en --tool both`). The sessions include real `claude -p` and `codex exec` runs, plus scripted hook events that fill the office. All prompts and data are synthetic.</sub>

### Using it

The office is optional and local-only. Install it with `aw init --office`, or add it to an existing workspace with `aw office --install`. `aw upgrade` keeps it up to date when it is present and never installs it unasked.

```bash
aw office                                   # opens http://127.0.0.1:4777/?token=…
aw spawn --role bonus --engine codex --task "research" -- codex exec --json "…"   # a persona CLI run, shown as a teammate
aw ask --to taifoon --task "review src/auth.ts"                                   # delegate through the bridge
aw ask --to phayu@codex --task "add input validation" --own src/form.ts --no-wait
aw ask --check <taskId>                     # status, reply and remaining budget
aw handoff                                  # write the living handoff file (only that)
aw handoff continue --to codex --role phayu # the same role continues on the other CLI
aw doctor                                   # Node, Python, subscription logins, hook wiring
aw office --allow ~/Downloads --read        # let office agents read a folder (--write to write) · --disallow · --folders
aw workspace add ~/projects/site --write    # add a folder to the .code-workspace + team access · list · remove
aw office --font ~/fonts/MyFont.ttf         # use your own font (local only) · --font none to remove
```

- **Who shows up.** Claude Code subagents from `.claude/agents/` map to their roles automatically. Persona CLI runs (`claude -p`, `codex exec`) do too when they are wrapped in `aw spawn`. Codex threads started in the workflow root are discovered on their own. Each teammate walks into the room for its kind of task (dev, design, research, QA). Sessions with no activity for 20 minutes walk out, and are never ended.
- **One dispatch system.** `aw ask` and the office only build a valid task packet and run `scripts/agent_bridge.py --execute`, so the lock, ledger, per-task budget and sandbox mapping all come from the bridge. Codex workers get `workspace-write` (read-only for Taifoon), never full access. Claude workers never get general `Bash`. Installing the office raises bridge concurrency to 3 in `interconnect/model-budget-policy.local.json`. Without that file the bridge is single-flight.
- **Living handoff.** `.office/context/handoff.md` is regenerated from session state, the task log, git status, the bridge ledger and agent notes. Agents read it at session start and write milestone summaries to `notes.md`.
- **Hooks only when installed.** The office hooks are merged into `.claude/settings.json`, and your permissions and hooks are kept. Every hook command is guarded by a file check, so it works in any shell, Windows included.
- **Allowed folders and protected paths.** Agents that the office launches write only in the workspace and in folders you allow. The code and config the office and bridge run (`office/`, `scripts/`, `interconnect/`, `.claude/`, `.codex/`, `.agents/`, `.git/`, `.vscode/` …) are never writable for an agent. `/`, your home folder and system folders can never be allowed. Codex reads cannot be limited.
- **Console mode (legacy).** Set `"mode": "console"` in `office/config.json` to chat with the roles from the browser, with per-role permissions, image attachments, approval cards for new personas and protected files, and a one-click Claude ⇄ Codex handoff. Console mode is frozen and no longer developed.
- **Your own personas.** Add `persona/<id>.md` (optional `office:` frontmatter: name, keywords, room, colours) or run `aw persona add --id kanom --name "Kanom" --role "Data Analyst"`. The office seats the new cat.
- **Language and font.** The office UI follows the language you chose at `aw init` and has a TH/EN toggle. This package ships no font files. `aw office --font <file>` copies your own font to the gitignored `.office/fonts/`, so never commit it.
- **Residual risk.** An agent that can write files, and Codex with its sandboxed shell, can still leave behind things that *your own tools* run later: project scripts, git hooks, `.envrc`, build output. Review agent work like a PR from an outside contributor.

**Cost.** Every agent runs through the CLIs you are already signed in to: `claude` with a claude.ai subscription and `codex` with ChatGPT. API-key environment variables are stripped from every process the office or `aw ask` starts. A CLI that is logged in with an API key, or not logged in, is refused with `not_logged_in`. The office's HTTP "API" is local plumbing on `127.0.0.1`, and it never calls a model API.

**Privacy.** The office makes no outbound calls: it has zero npm dependencies, no CDN and no telemetry. Event summaries, titles and transcripts pass a redactor that removes emails, phone numbers, national IDs, card numbers, keys and tokens. Raw task text and CLI output stay in `context/agent-bridge-packets/`, `context/agent-bridge-runs/` and `.office/logs/`. All of these are gitignored, so never share or commit them. Full details are in `office/README.md`.

> Spawned agents are real OS processes, so they also appear in the [PIXEL AGENTS](https://marketplace.visualstudio.com/items?itemName=sahagan.pixel-agents) VS Code extension.

---

## Desktop connector (Claude Desktop & Codex desktop)

A small local MCP server (`office/mcp/server.mjs`, no dependencies) lets **Claude Desktop** and the **Codex desktop app** work in the same workspace as the CLIs, so people who don't code can work with the team too. It runs on your machine, reads and writes only inside the workspace folder you choose, and sends nothing anywhere else.

| Tool | What it does |
|---|---|
| `start_session` | Loads the Angpao identity, the project, the memory index, open tasks and the handoff (the same as `/session-start`) |
| `log_task` | Appends one task-log entry, validated the same way as `scripts/task_log.py` |
| `list_tasks` | Lists open tasks, or all tasks |
| `read_workflow` | Reads only `WORKFLOW.md`, `CLAUDE.md`, `AGENTS.md`, `PROJECT.md`, `persona/`, `memories/` and `context/` |
| `save_memory` | Writes a memory file and its index entry. It refuses content that contains an email, a phone number or an ID or card number (PDPA) |
| `end_session` | Updates the session state and writes the handoff |
| `open_office` | Starts the Virtual Office and returns its URL |

It also offers an **Angpao** prompt, which starts the chat as the orchestrator. Sessions from the desktop apps show up in the Virtual Office as well.

**Claude Desktop.** Run `aw desktop pack` in the workspace to create `agents-workflow.mcpb`, then share that file. To install it, double-click the file in Claude Desktop and choose the workspace folder (the one with `WORKFLOW.md`). You can also add it by hand under `mcpServers` with `node <workspace>/office/mcp/server.mjs --workspace <workspace>`.

**Codex desktop app.** Run `aw desktop codex` to print the `[mcp_servers]` block for `~/.codex/config.toml`, then paste it in yourself. `aw desktop codex --write` appends the block for you, after backing up the file. It never changes your config unless you pass `--write`.

Details: [`office/mcp/README.md`](template/office/mcp/README.md).

---

## The team

| Role | Name | Owns | Reviews |
|------|------|------|---------|
| Orchestrator | **Angpao** | Coordination, state, task log, memory | Scope, routing, synthesis |
| Dev Lead | **Phayu** | Code, within assigned file ownership | Architecture and implementation |
| QA Lead | **Taifoon** | Nothing: read-only by design | Independent quality and security gate |
| UX/UI Designer | **Timsum** | UI and design files in scope | UX and accessibility |
| Research Specialist | **Bonus** | Research reports only | Research, sources, codebase archaeology |

The orchestrator does not write code, and the reviewer does not write files. Each worker is a **leaf**: it does the one task it was given and stops. It never spawns another agent or calls another CLI, which keeps a multi-agent run from growing into an unbounded tree of subprocesses.

---

## What makes this different

### One rule set, two runtimes

`CLAUDE.md` and `AGENTS.md` are thin entrypoints that hold no rules. Both point to **`WORKFLOW.md`**, the single rule file that Claude Code, Codex and even a plain chat window read. Change a rule once and every runtime gets it.

```
WORKFLOW.md                          the rules, read once per session by the orchestrator
├── interconnect/coordination.md     routing, the task packet, parallel and review rules
├── interconnect/worker-contract.md  the short contract a leaf worker receives (≈4 KB)
├── interconnect/runtime-adapters.md how to invoke each tool, and what each sandbox really guarantees
└── interconnect/model-budget-policy.md   which model for which job, and the spend ceiling
```

### Workers get a contract, not the library

The orchestrator loads the rules once. Each worker receives a compact **worker contract** and a role brief scoped to its task. Long personas and reference documents are passed as paths with versions, and are read only when the task needs them.

### A budget that is actually enforced

The default work package is four dispatches (**do → review → fix → re-check**), with at most one premium-model call. The bridge counts dispatches per task ID in a ledger and refuses a fifth. A call that failed to start a process is recorded as `voided` and does not use up a slot.

### Honest status, by construction

When a subprocess returns without a runtime error, the bridge reports `process_succeeded`. The same report also carries `taskStatus: "unverified"` and `qaApproved: false`. A zero exit code does not mean the task passed, and a self-review is never an independent QA pass. When the reviewer was unavailable, the workflow requires saying so.

### Roles are boundaries, not costumes

`workMode` (what kind of work) is separate from `accessMode` (what the runtime may touch), and only `accessMode` picks the sandbox and the tool list. A review runs `readonly` with `Read,Glob,Grep`. Write work adds `Edit,Write`. A Claude leaf never gets `Bash` or an agent-spawning tool. A Codex leaf gets the filesystem sandbox with native delegation switched off. That sandbox restricts writes but not command execution, and the wrapper says so in its own output.

---

## The cross-CLI bridge

`scripts/agent_bridge.py` lets the runtime you are in hand a bounded task to the other one, Claude Code → Codex or Codex → Claude Code. The receiver is a leaf: it does the task, returns its report and stops. The bridge wraps the CLIs you already have installed and are logged in to. It is **not** an API proxy, it does not move quota between accounts, and it does not turn on any billing.

```bash
cp context/agent-task.template.json context/task-PROJ-101.json            # 1. fill in a packet
python scripts/agent_bridge.py --provider codex --packet context/task-PROJ-101.json            # 2. dry run, no model call
python scripts/agent_bridge.py --provider codex --packet context/task-PROJ-101.json --execute  # 3. run it
```

Use `--provider claude` to send the other way. The model comes from the [model table](#model-table) (`--category <c>`, default: the role's category). A premium category (or the older `--profile premium`) needs a written `premiumReason` and a known `billingBasis` in the packet.

```jsonc
{
  "taskId": "PROJ-101",
  "projectRoot": "/absolute/path/to/project",   // must exist
  "role": "dev-lead",
  "roleBrief": "Implement only the owned files; report evidence and blockers.",
  "workMode": "write",        // write | revise | expand | deterministic | review
  "accessMode": "write",      // readonly | write: this alone controls the sandbox
  "goal": "State the bounded task.",
  "ownedFiles": ["src/api.ts"],                 // relative, no "..", nothing else may be touched
  "sources": [{ "path": "/absolute/path", "version": "commit-or-date" }],
  "constraints": ["Do not modify files outside ownedFiles."],
  "acceptanceCriteria": ["State observable completion evidence."],
  "billingBasis": "subscription"                // subscription | authorized_credits | unknown
}
```

Packets are validated before anything runs. A `review` may not ask for write access, owned paths may not escape the project, sources must exist, and a premium call needs its justification. A bad packet is rejected with a reason instead of being sent to a model.

**Enforced by the runtime:** the Codex filesystem sandbox (`read-only` or `workspace-write`) with native delegation off, and for Claude a tool allowlist plus an empty strict MCP config, so the leaf inherits no external tools.
**Enforced by the wrapper:** one active workflow at a time (single-flight lock, unless the office raised it), a leaf depth of one, the dispatch and premium ceilings, a 24,000-character prompt cap and a 600-second timeout.
**Cooperative only:** file ownership, task scope and work-package identity. A new task ID starts a new budget, and CLI calls made outside the bridge are outside its counters. The wrapper says so in its own output.

In practice: a stale lock is released only when its owner PID is really gone (`--lock-status` inspects it). Worker output is never lost (`stdoutInline` is used if the run directory can't be written). A corrupt ledger line stops the bridge with the file, line number and repair instruction. Every dispatch keeps its stdout and stderr under `context/agent-bridge-runs/`. The bridge's unit tests ship with it: run `python -m unittest discover -s tests -t tests` from the workflow directory before you trust `--execute` on your own Python and OS.

---

## Session lifecycle

**`/session-start`.** Angpao reads `WORKFLOW.md` and the coordination rules, scans `persona/` for roles, and loads `PROJECT.md` and the memory index. It reads the open tasks as one compact line each (`task_log.py brief --open`, about 2 KB for a log with a dozen open tasks) plus the `audit` summary — full rows (`latest`) only for the tasks it will work on — reconciles that with `context/session-state.json`, and reports what is really pending, keeping stale entries apart from confirmed ones.

**`/session-end`.** `task_log.py touched --since-session-start` lists only the tasks that had rows during this session (the SessionStart hook records each session's start in the gitignored `.aw/state/sessions.json`), so `session_end` rows go to those tasks, not to the whole log. Completed work goes into the task log with evidence. Unfinished work records its last action and blockers. Decisions worth keeping become memory files. Rules change only where the session produced evidence, and only in the shared rule files. Nothing is committed or pushed automatically.

Both skills are mirrored byte-for-byte in `.claude/skills/` and `.agents/skills/`, so Claude Code and Codex run the same protocol.

| File | Purpose |
|------|---------|
| `projects/task-log.jsonl` | Append-only history. Read the latest record per `taskId`; never overwrite. |
| `context/session-state.json` | Snapshot of the current session: runtime, agents, decisions, validation, budget. |
| `context/handoff.template.md` | For crossing runtimes, machines or days: goal, ownership, sources, done and not done, QA result, next instruction. |
| `memories/MEMORY.md` | One-line index into `memories/`, loaded at session start. |

---

## CLI reference

| Command | What it does |
|---|---|
| `aw init <name> [parent-dir] [--office\|--no-office] [--yes] [--lang th\|en] [--tool claude\|codex\|both] [--no-skills]` | Creates `workspace-<name>/` with `agents-workflow/` and a VS Code `.code-workspace`, from the bundled template (no network needed). Optionally installs the office, initialises a local git repository, and installs the agent skills from GitHub. |
| `aw codex-setup [--workspace <dir>] [--yes]` | Trusts the workflow root for Codex by running `codex exec --trust` there (asks first), then tells you the one-time hook review. Never edits `~/.codex/config.toml` itself. |
| `aw upgrade [path] [--dry-run] [--strict] [--rollback [<backup>]]` | Applies the template bundled with the installed package with a 3-way merge that keeps your edits and the team section of every file (see [Upgrading & customising](#upgrading--customising)). Changed files are backed up to `.upgrade-backup-*` (gitignored); a failure rolls back. `.claude/settings.json` is merged, not overwritten. If a newer package exists, it installs that and asks you to rerun. **Never overwritten:** `memories/`, `projects/`, `tasks/`, `research/`, `PROJECT.md`, `context/session-state.json`, the bridge's runtime state, `model-budget-policy.local.json`, `.office/` and `office/config.json`. |
| `aw office [--workspace <p>] [--port <n>] [--no-open] [--install] [--uninstall-hooks] [--font <file>\|none] [--rotate-token]` | Starts the office for the workspace you are in. `--clean-uploads [--older-than 7d]` removes Console uploads without starting the office. |
| `aw spawn --role <r> --engine claude\|codex [--category <c>] --task "…" -- <cmd>` | Runs a persona CLI so it shows up in the office as a teammate of the calling session, with the model and effort of its [model table](#model-table) row. |
| `aw ask --to <role>[@claude\|@codex] --task "…"` | Delegates through the bridge (`--category`, `--own`, `--source`, `--accept`, `--mode`, `--attach`, `--no-wait`, `--dry-run`, `--check <id>`, `--list`). |
| `aw models [--json] [--sync]` | Prints the model table this workspace uses; `--sync` makes `.claude/agents`, `.codex/agents` and `.codex/config.toml` follow it. |
| `aw handoff [--print]` · `aw handoff continue --to codex\|claude [--role r]` | Writes the living handoff, or continues the same role on the other CLI. |
| `aw persona add\|list\|show\|remove` · `aw workspace add\|list\|remove` | Manages teammates and workspace folders. |
| `python3 scripts/task_log.py brief [--open\|--all] [--limit N] [--json]` · `touched --since <ISO\|session-id> \| --session <id> \| --since-session-start [--json]` | Not an `aw` command — the workspace's own helper. `brief`: one line per task (id · priority · status · title · last actor · idle · blockers · owner question), P0 → P3, blocked first. `touched`: the tasks with any row since a time or this session's start, and what changed. Also `latest`, `find`, `audit`, `append`, `event`. |
| `aw doctor` · `aw help` | Checks Node, Python, subscription logins, API-key variables and office wiring. `aw help` prints the full help. |

---

## Upgrading & customising

`aw upgrade` updates a workspace to the template bundled with the installed package without losing what your team changed. You do not need to learn a format: tell Angpao "add this rule" and it writes the rule in the right place (the workspace rules in `WORKFLOW.md`, `CLAUDE.md` and `AGENTS.md` tell it how).

**What is merged.** Every package text file outside `office/` (`CLAUDE.md`, `AGENTS.md`, `WORKFLOW.md`, `persona/*.md`, `interconnect/*.md`, `.claude/agents/*.md`, the session skills, `.codex/**/*.toml`, `templates/project-runtime/*`) is merged three ways:

- **base:** what aw wrote last time, stored in `.aw/baseline/<file>.base` with hashes in `.aw/manifest.json`;
- **yours:** the file in the workspace;
- **theirs:** the new package file, after the same transforms aw applies (English workspaces get English agent files and the Response-Language line).

If only you changed a file, it is kept. If only the package changed it, it is updated. If both changed different lines, both changes are kept (`git merge-file`). An untouched workspace upgrade changes nothing and creates no backup. Line endings (CRLF), a UTF-8 BOM and the `model:` / `effort:` lines that `aw models --sync` owns never cause a difference or a conflict.

Commit `.aw/` with the workspace (aw init and aw upgrade do), so a fresh clone still upgrades correctly. It holds text files only.

**The team section.** Every package `.md` / `.toml` file ends with a team section:

```markdown
---

<!-- local additions: write your team's rules, lessons and tweaks below this line — aw upgrade always keeps this part -->

**Codex needs two one-time steps per machine.** Codex (codex-cli 0.172+) silently ignores a project's `.codex/config.toml` (developer instructions, model table, hooks, agent roles) until the folder is trusted, and runs project hooks only after you review them. `aw init` and `aw upgrade` on a terminal ask once ("Set up Codex for this workspace now? [Y/n]"): yes runs `codex exec --trust` and then opens `codex` so its "Hooks need review" screen appears (choose "Trust all and continue", then type /quit). With `--yes`, CI, no terminal or "no" nothing is launched and the two steps are printed; nothing is asked when the setup is already detected as done. `aw doctor` shows both steps too. `aw codex-setup` (asks first; `--yes` skips the question) runs `codex exec --trust` in the workflow root so Codex itself saves the trust in `~/.codex/config.toml`; aw only reads that file and never edits it. Then open `codex` in the folder once and choose "Trust all and continue" (or `/hooks`). `task_log.py audit` reports `codex_untrusted` / `codex_hooks_unreviewed` until both are done (hook review is detected from the exact state keys); `AW_CODEX_CHECK=off` silences the check. The intake rules still reach Codex before that through `AGENTS.md`.

**Submodules.** A skill folder that is a git submodule (or its own repository) is never written into by the skill refresh, and changed paths inside a submodule are left out of the upgrade commit with a note — update and commit them in their own repository.
## Our team rules
- ...
```

Everything from that marker (TOML: `# local additions: …`) to the end of the file belongs to you and is never changed. The first marker line outside a code fence or a TOML multi-line string counts; a `---` line right before it belongs to the section. Older hand-written markers such as `<!-- my-team local additions -->` are recognised too.

**Conflicts.** When you and the package changed the same lines, `aw upgrade` keeps your file as it is, writes the new package version next to it as `<file>.aw-new` and a merge with conflict markers as `<file>.aw-merge` (both gitignored), records the package version as pending in `.aw/`, and prints a **NEEDS ATTENTION** summary. Ask Angpao to "resolve aw-new files": it merges each `.aw-new` into the file and runs `aw upgrade --resolve <file>`, which makes that package version the file's new base and removes the copies (it refuses a file that still has conflict markers). Deleting the copies by hand is not enough: without `--resolve` the next upgrade offers the same change again. The exit code stays 0; `--strict` exits with 2 while any conflict or `.aw-new` remains (for CI).

**Files the package removed** are deleted if you never changed them, and kept (and reported) if you did. `.claude/settings.json` is merged as JSON. Other package files (scripts, `office/`, `model-budget-policy.json`) are replaced; your copy is in the backup.

**Skills** (UI/UX Pro Max and the five agent-skills) are downloaded into a temporary folder first; if a download fails, nothing in the workspace changes. `.aw/skills.json` records what aw installed, so a refresh follows the same rules as package files: your edits are kept (both changed → `.aw-new`, resolved with `--resolve`), files you added and custom skills are never replaced or removed, and a custom skill in `.claude/skills/` is copied to `.agents/skills/` only where Codex has no copy yet. Every replaced or removed skill file is in the backup.

**Language and tool stay as they are.** `aw upgrade --yes` keeps the workspace language (from `.aw/manifest.json`, else the office config or `WORKFLOW.md`) and its entrypoints (`CLAUDE.md` / `AGENTS.md`). Only an explicit `--lang` / `--tool` (or a prompt answer) changes them, and only an explicit tool choice removes the other runtime's entrypoint (with a backup).

**The commit** holds only the paths aw changed: anything you had staged, other modified files and untracked files stay exactly as they were. aw's git calls run without hooks, fsmonitor, signing, pagers, and with repository clean/smudge filters switched off.

**Model changes** go in `interconnect/model-budget-policy.local.json`, then `aw models --sync`. Never edit the model lines of the agent files.

**Safety.**

| Command | What it does |
|---|---|
| `aw upgrade --dry-run` | Prints the plan per file (new · updated · merged · conflict · kept yours · rescued · removed) and writes nothing. |
| `aw upgrade` | Saves every file it changes in `.upgrade-backup-<time>/` (gitignored, with a journal) and writes atomically. Every path is checked first: never inside `.git/`, never through a symlink or junction, never outside the workspace (a package file replaced by a link is skipped and reported). If any step fails (including the model-table sync), it restores every file and exits non-zero. |
| `aw upgrade --rollback [<backup>]` | Restores the latest (or the named) backup: the changed files, the previous `.aw/` baseline, and removes the files that upgrade added. Every target is validated before anything is written (a folder where a file belongs stops it), and the rollback is journaled itself: the state before it is kept in a new `<backup>-pre-rollback[-n]/` folder (never overwritten) and a failure puts every file back. |
| `aw upgrade --resolve [<file>[,<file>…]]` | After merging an `.aw-new` by hand: records the package version as the file's base and removes `.aw-new` / `.aw-merge`. Without a file it resolves every pending conflict. Journaled and backed up like an upgrade. |

**Workspaces from 1.10.0 or older** have no `.aw/` yet. The first upgrade looks at the last commit aw made (`init: fresh template …` / `upgrade: agents-workflow updated to bundled template …`), but trusts a file from it only when it is byte for byte (line endings and model lines aside) a version some released package wrote: `template/.aw-known-bases.json` lists short hashes of every package text file of every release (Thai and English), and the current version counts too. Old upgrades ran `git add .`, so such a commit may contain your edits; those files are reported as "not a released package version". Trusted files merge three ways. Every other file goes the conservative way: the team section is found by its marker (including the `---` + blank line + prefixed-marker form) and any other line that would be lost is moved into the team section under `moved here by aw upgrade <version> — please review` (TOML lines as comments), so nothing is dropped silently. The first upgrade then writes `.aw/`, and later upgrades are real 3-way merges.

Maintainers: run `node scripts/gen-known-bases.mjs` before each release (it runs every tagged version's own `aw init` in Thai and English and hashes what it wrote) and commit `template/.aw-known-bases.json`.

## Workspace layout

```
workspace-my-app/
├── my-app.code-workspace
└── agents-workflow/
    ├── WORKFLOW.md                  shared rules, the one source of truth
    ├── CLAUDE.md / AGENTS.md        thin entrypoints, one per runtime
    ├── PROJECT.md                   your project's own facts
    ├── interconnect/                coordination, worker contract, runtime adapters, model and budget policy
    ├── persona/                     the five roles, in full
    ├── context/                     session state, task packet and handoff templates
    ├── scripts/agent_bridge.py      the cross-CLI bridge
    ├── tests/                       the bridge's unit tests
    ├── templates/project-runtime/   model and effort config to copy into any project root
    ├── memories/                    project memory (yours, never overwritten)
    ├── projects/task-log.jsonl      append-only task history
    ├── .claude/ · .agents/skills/ · .codex/config.toml
    ├── office/                      Virtual Office (only when installed)
    ├── .aw/                         upgrade baseline + manifest (written by aw, commit it)
    └── .office/                     office runtime data, local only and gitignored
```

---

## Model table

Every task has a category, and every agent Angpao starts gets the model and effort of that category from one table, so no job runs on a model more expensive than it needs. These are the package defaults (`taskModels` in `interconnect/model-budget-policy.json`):

| Category | For | Default for | Claude Code | Codex | Budget |
|---|---|---|---|---|---|
| `orchestration` | the orchestrator session: routing, synthesis, gate decisions | Angpao | `sonnet` / medium | `gpt-6.2-sol` / medium | economy |
| `routine` | delegated mechanical jobs: status, targeted lookup, formatting | (ask for it) | `haiku` / low | `gpt-6-luna` / low | economy |
| `research` | research and source synthesis | Bonus | `sonnet` / low | `gpt-6-luna` / medium | economy |
| `implementation` | features and bug fixes | Phayu, any other role | `sonnet` / medium | `gpt-6.2-sol` / medium | economy |
| `review` | independent review and QA | Taifoon | `sonnet` / medium | `gpt-6.2-sol` / medium | economy |
| `design` | UX/UI, accessibility, visual review | Timsum | `sonnet` / medium | `gpt-6.1-terra` / medium | economy |
| `architecture` | cross-system decisions, high-risk changes | (ask for it) | `opus` / medium | `gpt-6.2-astra` / medium | premium |
| `prose` | Thai or English drafting and editing | (ask for it) | `sonnet` / medium | `gpt-6.1-terra` / medium | economy |

- **Change it any time.** Put the values you want in `interconnect/model-budget-policy.local.json` (deep-merged over the shared file, never overwritten by `aw upgrade`), for example `{"taskModels": {"research": {"claude": {"model": "haiku"}}}}`, then run `aw models --sync`. `aw models` prints the table this workspace really uses. Make model changes **only** there: `aw upgrade` resets hand edits to the model lines of `.claude/agents/*` and `.codex/*` and then re-syncs them from the table. Merge rules: objects merge key by key, arrays replace, `null` overwrites (so `{"taskModels": null}` removes the table and `spawn.mjs` then refuses every spawn). Pointing an economy row at a pricier model in the local file keeps it economy, because that is your recorded choice.
- **Enforced on every dispatch path.** `aw spawn` / `office/bin/spawn.mjs`, `aw ask` and `scripts/agent_bridge.py` take `--category` (default: the role's category), inject `--model`/`--effort` (Claude) or `-m`/`model_reasoning_effort` (Codex) when the command has none, and refuse a command that sets a different model in any flag form, sets it twice, uses `--fallback-model` or a Codex profile, unless you give a reason (`--model-override "…"`, or `--model`/`--effort` with `--model-reason "…"`). `env claude …`, `npx codex …` and `.cmd`/`.exe` shims are checked too. A missing or broken table makes `spawn.mjs` refuse (fail closed). Overrides are recorded in the ledger; an unlisted model or an effort above the row counts as premium. `CLAUDE_CODE_SUBAGENT_MODEL` is removed from every worker env. Premium categories need a reason and count against `maxPremiumExecutionsPerTask`. There is no automatic fallback or escalation.
- **Native agents follow the same table.** `.claude/agents/*.md` carry `model:` and `effort:`, `.codex/agents/<role>.toml` lock each Codex teammate's model (used with `spawn_agent` `agent_type`), and `.codex/config.toml` sets Angpao's Codex session (the `orchestration` row) and the default subagent model. Angpao also passes the Agent tool `model` explicitly.
- One resolver in two languages reads the same files (`scripts/model_table.py`, `office/lib/models.mjs`); `python3 scripts/model_table.py --role phayu --engine codex [--category review]` prints one resolution as JSON.

Names and aliases are what the CLIs accepted on 10 Dec 2026 (Claude Code 2.1.170, codex-cli 0.172.0). They do not prove your account can use them, so check them against your installed CLI. An optional `allowedModelPrefixes` map makes the bridge refuse silent downgrades. Model and effort settings apply only to sessions opened at the root that holds the config. To use them in a project repository, copy `templates/project-runtime/` into it and **merge** the keys.

## Skills

Installed by `aw init` and refreshed by `aw upgrade` into `.claude/skills/`, then mirrored into `.agents/skills/` for Codex:

| Skill | Used by | Source |
|-------|---------|--------|
| `api-and-interface-design`, `debugging-and-error-recovery` | Phayu | [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills) |
| `ui-ux-pro-max` | Timsum | [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) |
| `planning-and-task-breakdown` | Angpao, Bonus | [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills) |
| `code-review-and-quality`, `security-and-hardening` | Taifoon | [addyosmani/agent-skills](https://github.com/addyosmani/agent-skills) |

Bundled with the template: `session-start`, `session-end` and `initproject`. Phayu injects at most **one** skill per task.

## Requirements

- **Node.js 18+** for the CLI and the Virtual Office (zero npm dependencies)
- **Claude Code** and/or **Codex CLI**, installed and signed in
- **Python 3.9+**, only for the cross-CLI bridge (and so `aw ask`)
- **git**, for skill installation and workspace initialisation

## Design principles

1. **One rule set.** Change it once and every runtime sees it.
2. **Leaf workers.** A spawned agent never spawns. Depth is one.
3. **Access mode is the enforcement.** Role names are documentation; the sandbox and tool list decide what can happen.
4. **Independent review.** A writer reviewing its own work is a self-review and must be reported as one.
5. **Bounded spend.** Four dispatches per work package and one premium call, counted in a ledger.
6. **Say what is true.** A zero exit code is not a passing task, and an unavailable reviewer is a blocked gate, not an approval.
7. **The template stays neutral.** Nothing in the shared core hardcodes a project, a path or an account.

---

## License

MIT © Sahagan Nuytoom. See [LICENSE](LICENSE).

Issues and pull requests: [github.com/Sahagan/sahagan-agents-workflow](https://github.com/Sahagan/sahagan-agents-workflow)

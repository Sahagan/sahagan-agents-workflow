# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.7.0] - 2026-12-02

Drive the Virtual Office like the Claude Code VS Code extension.

### Added
- **Full access mode, per chat** (`office/README.md` "Full access และการส่งข้อความระหว่างทำงาน"): the composer of every chat (อั่งเปา and teammates) chooses **Standard** (default, unchanged) or **Full access**. Full = Claude `--permission-mode bypassPermissions` with the default tool set and every settings source (user + project + local: CLAUDE.md, skills, MCP — office hooks are still added outside the workflow root, so cats, feed and usage keep working); Codex `exec --dangerously-bypass-approvals-and-sandbox` / `exec resume --dangerously-…` without the office profile (notify, API-key scrubbing and persistent sessions kept). Plan mode always wins (read-only). Verified with real turns on Claude Code 2.1.333 and codex-cli 0.172.0
  - one-time TH/EN risk confirmation per browser session; an always-visible **FULL ACCESS** badge on the chat header and on the cat while a full turn runs, showing the policy actually dispatched
  - children inherit the mode: Claude `Agent` subagents and Codex native `spawn_agent` (same process); `aw ask` bridge workers through a one-shot grant (`office/bin/ask.mjs` finds a running full turn among its own process ancestors → `agent_bridge.py --full-grant`, bound to the packet's sha256, 10 minutes). Windows: the ancestry comes from one CIM process snapshot by the system PowerShell at a fixed path (no snapshot → standard; not verified on a real Windows machine yet)
  - **Full = unattended, zero approvals** (owner's decision: "the office only visualises"): a full turn behaves like the extension in bypass-permissions mode — no approval cards of any kind. `aw persona add/remove`, `aw workspace add/remove` and `aw handoff continue` act directly, exactly like outside the office (a full turn is recognised by process ancestry only, `lib/fullturn.mjs` — env can never make a turn "full"); no access requests, protected-file cards or git quarantine for full chats and full bridge workers; full Claude bridge workers load every setting source and the user's MCP servers. The one-time confirm when switching to full is the only human click. Kept as visualisation integrity: the human-only switch, office hooks, Stop/End kill-tree and the session-end fixes below. No separate runaway guard — the bridge budget, timeouts and the running-chat cap still apply
  - `POST /api/chat/:id/access {access, confirm}`; `POST /api/chat` takes `access` + `confirmFull` for a new chat; `/api/state` has `fullAccess.agents`
- **Messages while a chat works (steer)**: the composer stays enabled during a turn (no more 409)
  - Claude **standard**: console turns run with `--input-format stream-json --replay-user-messages` and keep stdin open; a mid-turn message is written as another user line. Verified on 2.1.333: it is consumed at the **next tool boundary** and the same result answers both. stdin closes after a result with nothing unconsumed
  - Claude **full access**: plain text input, exactly like `claude -p` / the extension — `--input-format stream-json` loads **no claude.ai connectors** (2.1.333 init in the same folder: 30 tools / 3 MCP servers vs 123 / 41 with text input; no flag or env restores them). So a full Claude turn queues mid-turn messages and runs them as the next turn with `--resume` right after (like Codex); Interrupt & send = one SIGINT, then resume. Attachments (images too) go by path + `--add-dir` and the model opens them with Read. Verified with real turns: the full turn's init tool set equals a plain `claude -p --permission-mode bypassPermissions` in the same folder (123 tools, 41 MCP servers incl. claude.ai connectors); a message sent during `sleep 25` was queued and answered by the auto-continued turn; a blue PNG was answered "blue". The UI says per turn whether it steers live or queues (`steer: live | queue`)
  - Codex: queued and run as the next turn (`exec resume`) as soon as the current one ends
  - **Interrupt** and **Interrupt & send** for both engines: Claude `control_request` interrupt over stdin; Codex ONE `SIGINT` to the spawn wrapper (codex writes `turn_aborted`), then resume with the message. Stop stays a hard stop
  - durable, cancellable queue with message ids (`queued → sending → delivered`, `uncertain`); after a restart, in-flight messages are reconciled against the engine's own transcript and never resent blindly; queued ones wait for "Send now". `POST /api/chat/:id/interrupt`, `POST /api/chat/:id/queue/:msg/cancel`, `POST /api/chat/:id/queue/send`

- **Force end — "End without running the skill"** (TH: "ปิดโดยไม่รันสกิล"), with a confirm, for a session stuck in `session_end_failed` (or stuck running): `POST /api/session/:id/end {force: true, confirm: true}` stops the team and the running turn, marks the session `ended` (`forcedEnd: true`) and อั่งเปา walks out; the skill is not re-run
- **Handoff card**: `aw handoff continue --to …` inside a standard office session becomes a proposal (type `handoff`); approving it opens the continuation chat, like the office's own handoff button
- `office/lib/killtree.mjs`: one stop path for chats, agents, sessions and timeouts — POSIX process group, **Windows `taskkill /T /F /PID`**

### Fixed
- **Field report (Windows, 1.6.0): a new อั่งเปา appeared after `/session-end` and kept working for ~10 minutes.** Root causes, each fixed and tested (`office/test/r17-fieldfix.test.mjs`):
  1. `aw handoff` mixed a safe write with a spawning `--to`, and its usage led with `--to`. Now `aw handoff` / `node office/bin/handoff.mjs` **only writes the handoff file**; continuing is the explicit `aw handoff continue --to …` (legacy `--to` means the same). Inside a standard office session it starts nothing and creates a card; during the session-end turn (`OFFICE_SESSION_ENDING=1`, inherited by everything that turn runs) it is refused in every mode. The generated handoff.md names `continue` "only when the user asks"
  2. The session-end SKILL (both `.claude/skills` and `.agents/skills`) step 6: run `aw handoff` with no option, never `--to` / `continue`; ending a session starts no new work. WORKFLOW.md updated. อั่งเปา's Bash now allows `aw handoff` (before, the skill's `aw handoff` was refused, so the agent fell back to `node office/bin/handoff.mjs --to claude`)
  3. **The console's Bash was wider than intended**: a standard turn at the workflow root loaded the project's `.claude/settings.json`, whose `Bash(node:*)`, `Bash(bash:*)`, `Bash(claude:*)`, `Bash(codex:*)` allows were merged with the office's narrow `--allowedTools` (true on 1.6.0 and this branch until now). Every standard Claude turn — and every standard Claude bridge worker — now runs with `--setting-sources ""` (no user / project / local settings files, root included); the office passes its hooks (`--settings`), the root's subagents (`--agents`), the root's CLAUDE.md (context) and expands `/skill` itself (verified on Claude Code 2.1.333: project skills and CLAUDE.md only load with the project source, and the CLI merges a trusted workspace's `permissions.allow`). The template's `.claude/settings.json` no longer allows `Bash(claude:*)`, `Bash(codex:*)`, `Bash(bash:*)`, `Bash(sh:*)` (`aw upgrade` merges and never removes — older workspaces keep them, but office turns no longer read them). The worktree `Edit`/`Write` rules seen on the reporter's machine are not written by any code in this repo (Claude Code's own "don't ask again" writes such rules)
  4. A continuation started with only persona + "continue". Every continuation (terminal, office button, approved card) gets the handoff and the previous session's state; an ENDED session is summarised and the new chat waits for the human instead of resuming its tasks
  5. Stop on a session did not stop what it had started. Stop / End / force end now stop the turn **and every running teammate with the session id** (linked chats, handoff / spawn workers, `aw ask` bridge workers), even after the session's own turn ended — on Windows with `taskkill /T /F` (before: only the wrapper died, the CLI kept running)
- **MCP**: full turns (and full bridge workers) load the user's MCP servers — stdio, plugin and claude.ai connectors (r16c: full Claude turns no longer use stream-json input, which silently dropped the connectors) — like the extension; standard keeps MCP off — now stated in the UI and README (MCP-dependent work such as a game-engine MCP needs Full access)
- **Bridge timeout** default 600 → **1800 s**; still `limits.timeoutSeconds` in `interconnect/model-budget-policy.local.json`
- **Windows / PowerShell**: `bash …` may start WSL instead of Git Bash — the office, bridge and CLI never call `bash` (documented in WORKFLOW.md and office/README.md); the template no longer allows `Bash(bash:*)` / `Bash(sh:*)`
- r16 QA ⚠️1: the redactor masked digit runs inside office ids (`prop_062625269bfa1244` → `prop_[phone]bfa1244`, ~0.6 %), so a proposal card (git quarantine included) never showed until a restart — `prop_` / `msg_` / `chat_` ids now pass through (test flake gone)
- r16 QA ⚠️2: a standard Codex turn can no longer even read the server-private state folder (`"none"` in the permissions profile)
- r16 QA ⚠️3: a full chat gets `.office/context/handoff.md` between `<<<HANDOFF … HANDOFF>>>` markers, labelled untrusted data
- r16 QA ⚠️4: a queue mixing plan and work messages runs as separate turns, each in its own mode (a plan message never rides a work / full turn)
- r16 QA ⚠️5: after a restart, a message counts as delivered only when a **user** line of the transcript written at/after it went "sending" contains it (a short text typed earlier no longer counts)
- r16 QA ⚠️6: `spawn.mjs` stops its CLI when its reader is gone (EPIPE after a server crash), and the server kills full turns left over from a crashed run at boot (pid + start time must match)
- r16b QA ❌1: `aw handoff continue --to claude` always failed (exit 1, "Error parsing streaming input line") — it sent a plain prompt to an argv with `--input-format stream-json`. Continuations now run with the plain text input, and every Claude spawner takes its stdin from the argv (`stdinFor`), so the two cannot disagree; a strict fake CLI checks console (standard + full), continuation, the handoff button / approved card and the bridge (`office/test/r16c-io.test.mjs`, `tests/test_agent_bridge.py`). Verified: a real `handoff continue --to claude` exits 0
- r16b QA ⚠️1: the continuation prompt named the wrong source engine ("the previous codex session" on claude → claude). It now uses the previous session's real engine (the card's `by.engine`, the caller's `OFFICE_ENGINE`, else that session's engine)
- r16b QA ⚠️2: `spawn.mjs` also polls its parent (every 2 s: re-parented or gone), so a quiet turn stops when the server dies, not at its next write

### Security
- The authoritative mode, its binding (engine + role + cwd + engine session id), running full turns, grants and queued human messages live in a server-private folder `~/.agents-workflow/office-state/<hash>/` (0700/0600; home from the user database, not `$HOME`) — never in `.office/`, env, `aw` flags, packets or proposals. Editing `.office/chats.json` drops a full chat back to standard; the folder is a protected path for every write turn and bridge worker, and Full is refused if it ever sits inside a writable folder
- Codex: the mode is applied explicitly on **every** dispatch — a resume without a selection reuses the thread's stored permissions, so a thread that once ran full is confined again (verified: a standard resume of a previously-full thread could not write outside the workspace). Plan / QA resumes now use `exec --sandbox read-only resume`
- Claude research role: `WebFetch` is denied for `localhost`, `127.0.0.1`, `[::1]` and `0.0.0.0`. Verified: a standard Codex turn cannot reach the office listener (`curl` exit 7)

### Changed
- Codex watcher handles `turn_aborted` (interrupted turns settle the feed and native children like `task_complete`)
- `claudeStdin()` returns one stream-json user line (standard Claude turns); full turns and continuations use `claudeTextStdin()` — pick with `stdinFor(argv, …)`

## [1.6.0] - 2026-12-02

### Added
- **Virtual Office** (`template/office/`, opt-in) — a local-only office (127.0.0.1, zero npm dependencies, Node 18+) that shows every Claude Code and Codex agent live, the bridge's requests and replies, running workers and remaining budget, a living handoff, and a browser Console to talk to any of the five roles on either engine. Installed only by `aw init --office` or `aw office --install`; workspaces without it work exactly as before
- **`aw office`** — start the office for the current workspace and open the browser; `--install` adds it to an existing workspace, `--uninstall-hooks` removes its hook block
- **`aw ask`** — a thin front-end to `scripts/agent_bridge.py`: builds a valid task packet (role → persona role, QA always read-only, `billingBasis: subscription`), stores it under `context/agent-bridge-packets/`, runs the bridge with `--execute` and prints the worker's reply; `--no-wait`, `--check <taskId>`, `--list`, `--dry-run`. There is still exactly one dispatch system
- **`aw handoff`** — regenerate `.office/context/handoff.md` (same sections as `context/handoff.template.md`, filled from session state, task log, git, ledger and notes), or continue the same role on the other CLI with `--to codex|claude`
- **`aw doctor`** — checks Node, Python, `claude`/`codex` subscription logins, API-key variables, bridge concurrency and office wiring
- **Bridge: opt-in concurrency** — `limits.maxConcurrentCliWorkflows` (1–8) now takes effect; extra slots are `agent-bridge.lock.1…`, and the count-then-record budget check is serialized by a short-lived `agent-bridge-ledger.jsonl.mutex` when more than one slot is allowed
- **Bridge: local policy override** — `interconnect/model-budget-policy.local.json` is deep-merged over the shared policy (dispatch caps, premium caps, concurrency, profiles) and is never touched by `aw upgrade`
- **Bridge ledger** records `runId`, `role`, `accessMode`, `packet` and `pid` on `started`, and `runId` on `voided`/`finished`, so parallel runs pair correctly; 1.5.0 ledgers without `runId` are still read correctly
- 18 new bridge tests (`tests/test_agent_bridge_concurrency.py`, 68 in total with the attachment test), office tests (`office/test/`, `node --test`, fake CLIs on PATH — no model calls) and package-level CLI tests (`test/cli.test.mjs`, not published)
- **CI** (`.github/workflows/ci.yml`): Python bridge tests, office and CLI `node --test`, and `npm pack --dry-run` on Ubuntu, Windows and macOS × Node 18 and 22
- `WORKFLOW.md` section *Virtual Office และ shared context*: read `.office/context/handoff.md` + `notes.md` at session start when present, write summaries (no personal data) to `notes.md` at milestones, delegate only through the bridge / `aw ask`, one-button handoff. Every rule is conditional on `office/` existing
- **Office language (TH/EN)** — the UI and `aw office` messages follow the language chosen at `aw init` / `aw upgrade` (`office/config.json` `"lang"`; older workspaces are detected from the WORKFLOW.md English directive); a header toggle overrides it per browser; `/api/state` exposes `ui.lang`
- **Bring your own font** — `aw office --font <file.ttf|otf|woff|woff2>|none`: the file is checked (extension, ≤ 20 MB, magic bytes), copied to `.office/fonts/` (gitignored) and served only at `/fonts/custom.<ext>`. The package ships no font files (`package.json` excludes them; a test checks `npm pack`)
- **Images in the Office Console** — attach png/jpeg/webp/gif (📎, drag & drop, paste; ≤ 10 MB, ≤ 4 per message, `office/config.json` `media`) and see images agents produce:
  - `POST /api/uploads` (raw bytes, magic-byte checked) → `.office/uploads/<random id>.<ext>`; `DELETE /api/uploads/:id`; `POST /api/chat` and `POST /api/request` take `attachments: [uploadId]`
  - Codex gets `exec --image <file>` (also on `exec resume`); Claude gets base64 image blocks through `-p --input-format stream-json` (images over 3.75 MB go by path with `--add-dir` + Read). Both verified with a real round trip on Claude Code 2.1.333 and codex-cli 0.172.0
  - Bridge: `aw ask --attach <image>` and packet `attachments: [{path, mime, bytes}]` — copied to `context/agent-bridge-packets/attachments/`, passed as `--image` (Codex) or `--add-dir` + named in the prompt (Claude); `agent_bridge.py` validates them (absolute, existing, image extension, ≤ 50 MB, ≤ 10)
  - Produced images (Claude Write/Edit/NotebookEdit, Codex file changes, image paths in the final answer or a bridge reply) become `event: media` on the chat stream, a `media` timeline event and `requests[].media`; served by `GET /media/file?path=` / `GET /media/upload/:id` through 30-minute HMAC-signed URLs (`POST /api/media/sign` refreshes them)
  - Retention: uploads older than `media.retentionDays` (default 14) are removed at server start; `aw office --clean-uploads [--older-than 7d]`
- QA's i18n parity test now lives in `office/test/` so CI catches missing TH/EN keys
- **Office sessions — talk to อั่งเปา** (round 8): every orchestrator Console chat is a *session* (`.office/chats.json` `kind: "session"`, states `active | paused | ended` + `endedAt`/`resumedAt`/`lastError`). `POST /api/session` opens one whose first turn runs the `session-start` skill; the `session-end` skill ending with exit 0 marks it `ended` (read-only history with a snapshot of the team: role, task, report); a failed `session-end` keeps it `active` with `lastError: "session_end_failed"`. Server restart / `POST /api/session/:id/pause` / 15 quiet minutes → `paused`; `/resume` brings it back
- **อั่งเปา can delegate from the Console** (work mode only, orchestrator only): Claude gets the `Agent` tool plus Bash limited to `Bash(aw ask:*)` / `Bash(node office/bin/ask.mjs:*)`; Codex keeps `workspace-write` and may call `aw ask`. Its first turn lists the real subagent names (`name:` in `.claude/agents/*.md` frontmatter — the file stem is rejected by Claude Code). Verified end to end from the Console API: one teammate via the Agent tool and one via the bridge, both shown with `sessionId` + `parentAgentId`
- **Teammates belong to their session**: `OFFICE_SESSION_ID` travels through `bin/spawn.mjs --session` (inherited by nested runs), every hook event (`officeSessionId`), `aw ask` packets (`requestedBy.sessionId/agentId`), the bridge ledger (`started.sessionId`) and the bridge worker env. Ending a session with teammates still running answers `409 teammates_running` so the UI can ask *wait / stop all / end but let them finish*; "wait" ends it automatically once the team is done
- **Teammate drawer data**: per agent `task` (Claude Agent-tool briefs are captured from the parent's `PreToolUse(Agent)` because `SubagentStart` has no prompt), activity `feed` (tool ✅/❌), `files` touched, `media` produced (signed URLs), final `report`, `parent`, `session`, and `stop` semantics — `GET /api/agent/:id`, `POST /api/agent/:id/stop` (console chat → process group, spawn → SIGTERM, bridge → SIGINT for a clean worker shutdown; Claude Agent-tool subagents cannot be stopped individually, and running headless agents cannot take new messages)
- **Seats** (`lib/seats.mjs`, `state.seats` + `state.layout`): head 1 (+4 meeting seats), dev 4, qa 2, design 2, research 2, and a living room of 8-seat rows (sofa / bean bags / floor cushions) that grows instead of stacking cats; a full room sends working cats to the living room with a laptop; finished teammates nap 2 minutes then leave; a paused session's team naps, resuming brings it back to the desks; an ended session's team leaves with อั่งเปา (unless told to finish)
- **Session titles and rename** (round 9): a session is named after the user's first real message (redacted, ≤ 60 characters; `/session-start`, `/session-end` and server-made prompts never name it) and shows `Session · YYYY-MM-DD HH:MM` until then. `PATCH /api/sessions/:id {title}` renames it (token required, redacted, and the name stays when later messages arrive); `{title: null}` goes back to the automatic title. Sessions expose `titleSource: default | message | user`. Sessions saved before 1.6 that are titled `/session-start` get the date title when the server starts
- **Resume info for the teammate drawer**: `GET /api/agent/:id` now returns `resumeReason` with `resumable` and `chatId`. A console chat that is not running and has an engine session can be resumed. Otherwise the reason is `running`, `subagent`, `bridge`, `session` (open the session console), `session_ended`, `no_chat` or `no_session_key`
- `GET /api/sessions` includes the live `team` for sessions that have not ended. Ended sessions keep the snapshot taken when they ended. `state.delegation = {claude: true, codex: false}` tells the UI which engine's อั่งเปา can hand work to teammates
- **Dynamic roster in the server**: `lib/team.mjs` wires `lib/roster.mjs` (persona/*.md, .claude/agents/*.md, .agents/agents/*.md) into `/api/state` `roles`, `GET /api/roster`, console role checks, bridge packets, hooks (agent_type / packet role matching) and the handoff — the hardcoded five-role lists are gone (the five stay as built-in defaults)
- **Task rooms** (round 10): a working teammate moves to the room that matches its task type (`research` | `dev` | `design` | `qa`). The type comes from the Claude `Agent` tool brief (captured from the parent's `PreToolUse(Agent)`, verified with real delegations on Claude Code 2.1.333), the bridge packet (`workMode: review` → qa, otherwise its goal) or `spawn.mjs --task`. A pure TH+EN keyword classifier (`office/lib/tasktype.mjs`) scores verbs at 2 and nouns at 1, and a tie stays home. A live hint (≥ 60% of the last 8 tool calls are WebSearch/WebFetch, at least 5 calls) means research. The type changes at most once per 60 s, so cats do not ping-pong. The cat takes a visitor seat in that room (2 per room), then a free desk, both with the laptop pose, and otherwise the living room. Owners are always seated before visitors. `/api/state`: `agents[].taskType` / `taskSource`, `seats[].reason` (`home` | `task` | `overflow`) / `taskType` / `kind: "visitor"`, `layout.visitors`, `layout.roomByTask`, `roles[].roam`. `office/config.json` `"roomByTask": false` turns it off, and persona frontmatter `office.roam: false` pins a persona (built-ins included)
- Feed lines the server writes in the workspace language carry `feed[].code` (+ `exitCode`), and agents carry `activityCode`, so the UI can show them in the viewer's language
- Non-interactive `aw init` / `aw upgrade`: `--yes`, `--lang th|en`, `--tool claude|codex|both`, `--office` / `--no-office`, `--no-skills`, `--no-self-update`; `aw --version`

- **Allowed folders (office)** — `office/config.json` `extraFolders` (`[{path, mode: read|write}]`, kept by `aw upgrade`), managed with `aw office --allow <dir> [--read|--write]`, `aw office --disallow <dir>`, `aw office --folders`, `GET/PATCH /api/folders` and the Console's Settings → Allowed folders. `~` is expanded and symlinks resolved; `/`, the home folder (and its ancestors), hidden home folders and system folders are always refused
- **Access-request cards** — when an agent is refused a path outside the allowed folders the chat stream gets `access_request` (`{id, tool, op: read|write, path, display, folder, approvable, current}`); `POST /api/access/:id {decision: read|write|deny}` adds the folder for the next turn. Claude refusals are read from the tool result / `permission_denials`; Codex 0.172.0 drops refused commands from `--json`, so Codex is asked to print `ACCESS_DENIED: <path>` (best effort)
- **Any file type in the Console** — 📎 accepts any file (non-images are stored as `.office/uploads/<id>.<ext>` and passed by path); files agents create or edit inside the allowed folders become `file` events with a signed ⬇ download (`/download/file`, always `attachment` + `octet-stream`) and **Save to…** (`POST /api/files/save`) into a write-mode folder

- **`aw persona add|list|show|remove` (round 12)** — create an office teammate safely. `add --id <id> --name … --role … [--name-en] [--room research|dev|qa|design|hotdesk] [--permissions dev|qa|ux|research] [--sprite pool-…] [--accessory …] [--fur "#rrggbb"] [--description] [--from-file draft.md] [--dry-run] [--yes]` writes **only** `persona/<id>.md` (generated `office:` frontmatter + markdown body) and `.claude/agents/<id>.md` (Claude subagent `name: "<name> <role>"`, description, `tools` from the permission kind — never hooks, MCP servers, permissionMode or model). Strict allow-list validation: id `^[a-z][a-z0-9-]{1,30}$`, no built-in / reserved / existing id or name, names without quotes, colons, `#`, backticks, `$`, `<>`, brackets, commas, control or bidi characters, body ≤ 16 KB markdown, draft frontmatter limited to `name, name_en, role, description, office.{id,name,name_en,room,permissions,sprite,accessory,fur,match}` with no YAML anchors, aliases, tags, block or flow values; never `orchestrator`. Files are created with `O_EXCL` through plain (non-symlink) folders, rolled back on a partial failure; `remove` refuses built-ins, symlinks and files `aw persona` did not generate (unless `--force`). TH/EN messages. Codex needs no extra file: it reaches a persona through the bridge (`aw ask --to <id>@codex`), whose packet names `persona/<id>.md`
- **Persona proposals in the office (round 12)** — inside an office session (or a bridge worker) `aw persona add|remove` never writes: it saves the request to `.office/proposals/<id>/proposal.json` and logs a `proposal` event; the server re-validates the request, renders the files itself and shows a card (preview + pool-sprite thumbnail, สร้าง / แก้ไข / ยกเลิก). อั่งเปา (work mode) gets one more narrow allow — `Bash(aw persona:*)`, `Bash(node office/bin/persona.mjs:*)` (+ the absolute form); verified on Claude Code 2.1.333 `dontAsk` that `&&`, `;`, newline, pipes, `>`/`>>`/`2>` redirects, `$(…)`, backticks, `VAR=` / `env` / `NODE_OPTIONS=` prefixes are all denied. Real run: "สร้าง persona ใหม่ชื่อ ขนม เป็น Data Analyst" → card → approve → roster has `kanom` (pool sprite) → อั่งเปา delegated to ขนม with the Agent tool
- **Protected-path proposals (round 12)** — when an agent's Edit/Write into a protected path is refused, the office makes a one-time **file proposal** with the exact diff: Claude's intended content is taken from the refused tool call (Write content, Edit/MultiEdit applied to the current file); any engine can stage the file at `.office/proposals/staged/<relpath>` and print `PROPOSE_FILE: <relpath>`. The content is snapshotted when the card is made; approve writes exactly that snapshot once (temp file + rename), refuses if the file changed since (`stale`), through a symlink, into `.git/` or `node_modules/`, or for a path that is not protected. Settings / hooks / MCP / editor tasks / executable code / folder grants / package scripts are **high risk**: approving needs `confirm: "high-risk"` (the UI shows a red warning). Every step lands in the timeline (`proposal` events)
- API: `GET /api/proposals[?all=1]`, `GET /api/proposals/:id`, `PATCH /api/proposals/:id {changes}`, `POST /api/proposals/:id {decision, confirm?, changes?}`, `POST /api/persona/:id/draw`; chat stream events `proposal` / `proposal_resolved`; `/api/state` `proposals` + `drawing`
- **Workspace folders from the office (round 14, owner request)** — one Settings page (*โฟลเดอร์ / Folders*) merges the allowed folders (round 11) and the folders of the VS Code workspace: name, path, shown in VS Code ✓/✗, team access read | read + write, add (with live validation) and remove (from the `.code-workspace` **and** the team's access). The agents-workflow folder is always listed (read + write, not removable)
- **Folder proposals** — "เพิ่ม <path> เข้า workspace" in the Console: อั่งเปา runs `node office/bin/workspace.mjs add <path> …` (new Bash prefix `aw workspace` / `office/bin/workspace.mjs`), which inside an office session only saves a proposal; the server re-validates it and shows a card with the path, whether it exists, its git repo + branch (read with the hardened `gitSafe`), an editable name, *show in VS Code* and team access. Only the human approves (token-protected endpoint); the path itself cannot be edited on the card
- **`aw workspace add <path> [--name] [--read|--write] [--no-vscode]`, `aw workspace list [--json]`, `aw workspace remove <path|name>`** — the same operations from a terminal (default access: read; inside an office session `add` makes a card and `remove` is refused)
- **JSONC-preserving `.code-workspace` edits** (`office/lib/jsonc.mjs`, `office/lib/workspace.mjs`) — one entry of `"folders"` is spliced in or out of the text, so comments, trailing commas, key order, settings, indentation and CRLF stay as they were; the result must parse to the old document plus exactly that change or nothing is written; temp file + rename keeping the mode; symlinked / non-regular files refused; a file changed while saving → `stale`. Paths are stored relative to the `.code-workspace` folder when inside it, absolute otherwise. VS Code shows the folder at once and the next agent turn already has it (allowed roots are computed per turn)
- Read-only workspace folders: `office/config.json` `"workspaceReadOnly": ["/abs/path"]` (absolute, so another `HOME` can never turn one back into a writable folder); Claude gets only a `Read` rule there, Codex no writable root
- API: `GET /api/folders` adds the merged `folders` list + `workspaceFile`; `POST /api/folders {path, name?, mode?, vscode?}`; `DELETE /api/folders {path|name}` (or `?path=`); `POST /api/folders/check {path}` (validate only); `PATCH /api/folders` also changes access of / removes workspace folders; folder errors carry `error_th`; proposal `type: "folder"` with a `folder` block and `PATCH /api/proposals/:id {changes: {name, vscode, mode}}`; `/api/state` `folders.list` (display paths only)

### Changed
- Defaults are unchanged: with no local override the bridge is single-flight on `agent-bridge.lock` with the 1.5.0 caps, and its dry-run report is byte-for-byte the same shape
- `session-start` / `session-end` (both `.claude/skills/` and `.agents/skills/`, still byte-identical) read and update the office's handoff and notes only when `office/` exists
- `runtime-adapters.md`, `model-budget-policy.md` and the policy JSON's `_readme` document `aw ask`, the local override and parallel slots; `CLAUDE.md`/`AGENTS.md` say "up to the policy ceiling (one by default)" instead of "one at a time"
- `aw upgrade` preserves `context/agent-bridge-packets/`, `interconnect/model-budget-policy.local.json`, `.office/` and `office/config.json`; upgrades `office/` only when installed, offers it (default no) otherwise, and re-merges the office hooks after template files are applied
- The published package excludes `.office/`, logs, `__pycache__`/`*.pyc`, `.DS_Store`, temp files and the sprite generator (`office/tools/sprites/`, a package dev tool that is also no longer copied into workspaces)
- `aw upgrade` **merges** the template's `.claude/settings.json` into yours (your permissions, hooks and statusLine are kept; template permissions are added; the old file stays in the backup) instead of overwriting it
- Bridge ledger lines are appended with a single `O_APPEND` write, so long `finished`/`voided` records from parallel workers can no longer interleave and corrupt the ledger
- The office server refuses to start without a real workspace (no `--workspace` and no `.code-workspace` next to the folder), instead of writing `.office/` into the package's `template/`
- Windows: office spawns resolve npm's `claude.cmd` / `codex.cmd` shims to the real entrypoint (no shell), like the bridge; not yet verified against real CLIs on Windows

### Fixed
- Round 12: `aw office --draw <id>` broke when `office/` became protected for bridge workers — the worker now draws `.office/sprites/<id>.png` and the command (or the office server for "ให้ Codex วาดใหม่") checks it (real PNG, 32-px grid, ≤ 2048 px, ≤ 2 MB) and installs it as `office/web/assets/sprites/custom/<id>.png`
- Roster: `office.permissions` (dev | qa | ux | research) sets a persona's permission kind independently of its room (never orchestrator)
- Round 12 (r11 QA minors): a task-room visitor no longer takes the desk of an idle home owner (a desk fallback keeps enough desks for that room's idle owners); the server remembers the last seats like `web/seats.js`, so a cat that changes room later never bumps an earlier visitor; Codex 0.172 `custom_tool_call` `exec` feeds name the program from the JS `input` (`exec: git`, redacted, never the code); an oversized non-image upload says "file is larger than …" (with `code: too_big`); re-signing a file over `media.maxServeBytes` returns `too_big` instead of "not found" (the ⬇ chip says so); `aw office --allow` in a Thai workspace gives the reason in Thai; the Console no longer claims agents cannot ask for permission mid-run, and the Allowed-folders panel no longer claims Codex reads are confined
- A second open session sat at the meeting seat next to the head desk, so its name tag covered Angpao's at 1440 px; it now takes the far side of the table first
- Codex feeds showed "exec codex: exec" for every shell call; they now name the program (`exec: git`, arguments never shown), and Codex web searches count as `WebSearch`
- `GET /api/agent/:id` returned 404 right after `POST /api/chat` (before the first event); it now answers from the chat (`pending: true`)
- Bridge workers started from an office-launched agent no longer inherit the caller's `OFFICE_AGENT_ID`/`OFFICE_ROLE`, so their Claude hook events are attributed to `bridge-<runId>` instead of to the caller
- A flaky media test (a "tampered" signature could equal the real one 1 time in 64)
- A font one byte over the limit was reported as "font is 20.0 MB — the limit is 20 MB"; the message now reads "font is over the 20 MB limit (20.00 MB)"
- `aw upgrade`'s self-update ran `npm install -g …@latest` whenever the npm version merely *differed*, so a pre-release or locally newer CLI could be downgraded; it now updates only to a newer version

### Security
- Office Console and bridge Claude workers no longer get a bare `Edit,Write` allow rule: `--allowedTools` scopes them to the workspace folders (`Edit(//<abs>/**)`, `Write(//<abs>/**)`; the bridge uses the packet's `projectRoot`). Verified on Claude Code 2.1.333 with `dontAsk`: writes inside are allowed, writes outside (absolute and `../`) are denied. A folder path containing `,` `(` `)` gets no rule (fails closed)
- `aw ask` run inside an office session (`OFFICE_SESSION_ID`) refuses a `--project` or `--source` that resolves (symlinks included) outside the workspace folders
- **Office agents read and write only inside the allowed folders** (workspace + `extraFolders`). Claude (Console and bridge workers started from a session): no bare `Read,Glob,Grep` any more — `Read(//<root>/**)` per readable folder (it also scopes Glob and Grep) and `Edit/Write(//<root>/**)` per writable folder. Verified on Claude Code 2.1.333 with `dontAsk`: write outside denied, write to a write-folder allowed, read from a read-only folder allowed and write there denied, Read/Glob/Grep outside (absolute and `../`) denied. Codex: `workspace-write` with the other workspace folders and write-mode folders as writable roots (`exec --add-dir`; `exec resume -c sandbox_workspace_write.writable_roots=[…]`), verified on codex-cli 0.172.0 (outside → "Operation not permitted"). Codex reads are not sandboxed and `/tmp` / `$TMPDIR` stay writable by default (`"codexTmpWritable": false` excludes them, verified) — documented in the office README and shown in the UI
- `aw ask` inside an office session (`OFFICE_SESSION_ID` or `OFFICE_AGENT_ID`) checks `--source` against the readable folders and `--project` against the writable ones (read-only review work may use a read folder); the error (`outside_roots`) says in Thai and English how to allow the folder. Packets carry `allowedRoots`, and the bridge scopes its Claude worker's reads to them
- Office and `aw ask` use subscription CLIs only: `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `OPENAI_API_KEY` and `CODEX_API_KEY` are stripped from every spawned process, and every path that starts a worker (Console, `aw handoff --to`, `POST /api/request`, `aw ask`) first checks the CLI's own login is a subscription — a CLI logged in with a Console API key is refused (`not_logged_in`) and nothing runs. The server's check is async and warmed at startup. The bridge itself is unchanged for direct users (`authorized_credits` billing still works)
- Office-launched agents follow the bridge's `accessMode` mapping: Codex `workspace-write` (QA/Plan `read-only`), Claude `Read,Glob,Grep,Edit,Write` with `--permission-mode dontAsk` (QA/Plan read tools only); never `danger-full-access` or `bypassPermissions`, and Claude never gets general `Bash` — only อั่งเปา in work mode gets the `Agent` tool and Bash restricted to the `aw ask` prefixes (compound commands such as `a && b`, `a; b` and `$(…)` were verified to be refused). Codex in `workspace-write` can still run shell commands inside its sandbox (workspace-only writes, no network). Bonus gets `WebFetch` in work mode only
- Console `cwd` is confined to the workflow root and the folders of the `.code-workspace` file (symlinks resolved); private endpoints need the session token; `Host` and `Origin` are checked; the office only reads bridge artifacts inside `context/agent-bridge-runs/`
- **Protected paths (round 12, r11 QA)** — an office-launched agent could edit the code the office and bridge execute (`office/hooks/claude-hook.mjs`, `office/bin/ask.mjs`, `scripts/agent_bridge.py`, `.claude/settings.json`, `office/config.json` …) and so run code outside its permissions without Bash. Now `office/`, `scripts/`, `interconnect/`, `package.json`, `node_modules/` of the workflow root and `.claude/`, `.codex/`, `.agents/`, `.git/`, `.vscode/`, `.mcp.json` of every writable root are never writable: Claude Console chats, their Agent-tool subagents and bridge workers get `--disallowedTools Edit/Write(//<path>)` + `(//<path>/**)` (deny beats allow); Codex write turns and workers use a permissions profile (`-c permissions.office.filesystem={…}` + `-c default_permissions="office"`, protected paths `read`) and no longer pass `--sandbox` (it overrides profiles). Verified on Claude Code 2.1.333 (QA's exact hook-escape Edit is refused; a control run without the deny rules escapes) and codex-cli 0.172.0 (shell writes, renames and apply_patch refused on `exec` and `exec resume`). Codex older than 0.172.0 and Codex on Windows fall back to plain `workspace-write` (documented)
- **Protected paths at every depth + Claude config isolation (round 13, r12 QA)** — a Codex worker could write `projects/app/.claude/settings.json` with hooks, and the next Claude worker on that project ran them outside the sandbox (QA repro, reproduced again here as a control). Now: (1) `.claude/`, `.codex/`, `.agents/`, `.git/`, `.vscode/`, `.mcp.json` are protected at every depth of every writable root. Claude gets `--disallowedTools Edit/Write(//<root>/**/<name>)` + `/**` (verified on 2.1.333). Codex gets `<root>/*/**/<name>` + `/**` = `deny` glob entries (a glob may only deny; verified with `codex sandbox` on 0.172.0); nested `.git` denies only `hooks/` and keeps git working by making the config of nested repos found at turn start read-only. (2) Every Claude process the office starts outside the workflow root (Console chats, bridge workers; `aw handoff` always runs at the root) runs with `--setting-sources user --settings <office hooks JSON>` (+ `--agents` with the root's subagents for อั่งเปา), so project `.claude/settings*.json` hooks never load while office events still arrive (verified: control run executes the planted hook, isolated run does not and still emits session_start/prompt/tool/stop events). (3) `persona/` is protected in the workflow root: a direct write becomes a high-risk (`persona_prompt`) proposal card; `aw persona add` is unchanged. Nested config writes also become proposal cards with the same risk rules. Codex gets no config-isolation flag (`--ignore-rules` would also drop the user's `forbidden` rules); project `.codex` config/rules load only for trusted projects (verified: a nested project's `notify` and allow rule did not run). Limits are listed in the office README "Protected paths"
- **Git dirs found by signature, quarantined after a turn, and hardened office git (round 14, r12b QA)** — a Codex worker could run `git init --separate-git-dir ../sep2.git ../wt`, plant `core.fsmonitor` and a hook in a git dir NOT named `.git` created during the turn, and the next `git status` in `../wt` (the user, an IDE, or the office itself) ran it on the host; the rest of a nested `.git` (HEAD, info/, objects) was writable too. Now: (1) git dirs are recognised like git does (`HEAD` + `objects/` + `refs/`, or `HEAD` + `commondir`) whatever their name — `.git`, bare, `--separate-git-dir` targets, `.git` pointer files and symlinks followed, linked worktrees' common dir included — rescanned at every launch, and each one is read-only AS A WHOLE for both engines (Codex: exact `read` entry; Claude: `Edit/Write(//<gitdir>)` + `/**`). Claude also cannot create a git dir at all (`Edit/Write(//<root>/**/HEAD)` denied); agents can no longer commit in existing repos (status/log/diff still work). (2) Every git command the office/CLI runs (`handoff`, bridge `sourceVersions`, `aw init`/`upgrade`) uses `--git-dir`/`--work-tree` (no discovery), `-c core.fsmonitor=false -c core.hooksPath=/dev/null` and the rest of `GIT_SAFE_CONFIG`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_TERMINAL_PROMPT=0`, no inherited `GIT_DIR`/`GIT_CONFIG_PARAMETERS`, argv without a shell — and does not run at all in a repo whose own config names filters/textconv/include/shell aliases. `aw`'s own commits therefore skip the user's pre-commit hooks. (3) After every write turn (Console chats in the server; bridge workers through `office/bin/git-guard.mjs`, reported as `gitGuard`), a git dir that is new since the turn started and has an exec-capable config key or a hook is quarantined at once (config → minimal safe config + `config.office-quarantine-<stamp>`, hooks renamed), logged as a red `error` event and shown as a high-risk `git` proposal card whose approval restores it once. (4) Office README "Residual risk": what a shell-capable agent can still plant for the user's own tools, and how to review. Verified end to end on codex-cli 0.172.0 + Claude Code 2.1.333 with QA's repro: writes into launch-time git dirs → "Operation not permitted" / "denied by your permission settings"; office git in the planted worktree → not PWNED; control (plain user `git status`, not yet quarantined) → PWNED; after quarantine user `git status` + `commit` → not PWNED; next turn cannot re-plant
- **Workspace folders are validated where they are used (round 14)** — `/`, home or an ancestor of it, hidden folders (`~/.ssh`, `.git` …), `~/Library`, system folders (`/etc`, `/System`, `/usr`, `/private` …), the folder that contains the `.code-workspace` file (adding it would let agents edit their own folder list) and folders that contain the workflow root can never be added — and a hand-edited `.code-workspace` entry like `"path": ".."` or `"/"` is now ignored when the allowed roots are computed (shown as not usable in Settings) instead of becoming writable. The `.code-workspace` is read as JSONC everywhere (a file with comments used to silently fall back to the workflow root alone). A Codex turn whose cwd is inside a read-only folder no longer gets that cwd as a writable root (it used to be added unconditionally). Fuzz tests cover the validator and the JSONC edits
- Office README: the git-quarantine section now states the **allowlist** (every config key except the `git init`/`clone` set is quarantined, round 15) instead of the old denylist wording; *Residual risk* gains an English summary, the `dist/`/`build/` scan gap, and the one-line UI reminder ("review agent work like a PR from an outside contributor")
- **Workspace pinned in an office session (round 12, r11 QA)** — `aw ask` / `office/bin/ask.mjs` / `aw` refuse a `--workspace` or `OFFICE_WORKSPACE` whose realpath is not the office root (or that is nested inside another agents-workflow root), so an agent-written `.code-workspace` can no longer widen `--project` / `--source` and `aw` never runs an agent-written `office/bin/ask.mjs`
- `codexTmpWritable` now defaults to **false**: `/tmp` and `$TMPDIR` are read-only for Codex unless `office/config.json` says `true`
- Hook commands are guarded with a cross-platform `node -e` file check, so a Claude session in a folder without `office/` runs nothing; older `[ -f … ]` entries are upgraded in place
- **PDPA:** task packets (`context/agent-bridge-packets/`, the raw task text), raw worker output (`context/agent-bridge-runs/`), the ledger and locks are added to `.gitignore` together with `.office/` by `aw init`, `aw upgrade`, `aw office --install`, `aw ask`, `aw handoff` and the server; `aw upgrade` warns when an older workspace already committed them. `dryRun` (`POST /api/request`, `POST /api/handoff`, `aw ask --dry-run`) writes nothing into the workspace
- Redactor also masks `Authorization:` values (Basic/Digest/Token), bare `Basic <base64>` and LINE IDs
- Raw logs in `.office/logs/` are created 0600 (folder 0700)
- Request bodies over 64 KB get a `413` response instead of a reset connection
- **Media (PDPA):** uploads are 0600 in a 0700 folder, gitignored, never stored under their original name, never sent anywhere except the local CLI child; `/media/*` serves only png/jpeg/webp/gif (no SVG) whose bytes are re-sniffed, only inside the workspace root and `.code-workspace` folders (realpath — traversal and symlink escapes refused), size-capped, with `nosniff` and `default-src 'none'`; signed URLs die on server restart; `chats.json` keeps a path index only and `events.jsonl` keeps the extension and size, never a file name or image bytes
- The office token's threat model is documented: it stops other web pages, not other local processes
- **Round 15 final2 (QA ❌1): bridge git guard parity** — `agent_bridge.py` follows `commondir` to a HEAD-less common dir (objects/ + refs/ only, like git and `lib/gitguard.mjs` `commonDirOf`); `office/bin/git-guard.mjs` inspects the common dir of every gitdir it receives, also outside `--root`; the bridge denies `*.code-workspace` at every depth (Claude rules + Codex globs + the sibling workspace file). v9/v9b/v9c repros through the bridge path tested in Python and Node (payload no longer runs on a user `git status`)
- **Claude usage gauge (QA ❌2)** — stream-json `rate_limit_event` (`unifiedWindows.five_hour|seven_day`) parsed in Console turns (`lib/chat.mjs`) and `spawn.mjs` logs → `recordLimit` source `stream` (warn ≥ 80 %, hit when status is not allowed); 5-hour + 7-day windows shown in the gauge (TH/EN, local reset time); the last value is kept in `.office/cache/limits.json` and survives a restart (newest source wins over the statusline)
- Office polish (QA ⚠️): handoff paths keep their first character (`trimEnd`); Console permission note per engine; `.claude/agents/researcher.md` (โบนัส) + general-purpose subagents mapped to the teammate named in their brief; folder card → `stale` when the `.code-workspace` changed after the card; one `stop` per Claude turn (Stop + SessionEnd deduped); `office/config.json` `_readme` lists every protected path incl. `*.code-workspace`

## [1.5.0] - 2026-09-09

### Added
- **Full Claude Code + Codex co-working** — `WORKFLOW.md` is now the single shared rule set that both runtimes read; `CLAUDE.md` and `AGENTS.md` became thin entrypoints that carry no rules of their own, so a rule is changed once and never drifts between copies
- **Cross-CLI bridge** (`template/scripts/agent_bridge.py`) — dispatch a bounded task from Claude Code to Codex or from Codex to Claude Code through the CLIs you already have installed. Dry-run by default, `--execute` to run, `--lock-status` to inspect. Not an API proxy and moves no quota
- **Task packet contract** (`context/agent-task.template.json`) — `workMode` (write/revise/expand/deterministic/review) is separate from `accessMode` (readonly/write), and `accessMode` alone selects the runtime sandbox and tool list. Packets are validated before anything runs
- **Worker contract** (`interconnect/worker-contract.md`) — a compact contract for leaf workers instead of injecting the full rule set and persona into every spawn
- **Runtime adapters** (`interconnect/runtime-adapters.md`) — how to invoke each tool, and an explicit account of what each sandbox does and does not guarantee
- **Model and budget policy** (`interconnect/model-budget-policy.md` + `.json`) — role and model are separate; four dispatches and one premium call per work package, enforced by a ledger. Optional `allowedModelPrefixes` lets a team pin a model floor; omitted by default so the template stays neutral
- **Handoff template** (`context/handoff.template.md`) for crossing runtimes, machines or days
- **`templates/project-runtime/`** — model and effort config to copy into any project root, with merge-not-overwrite guidance. No project path is hardcoded anywhere in the shared core
- **Codex skill mirror** (`.agents/skills/`) — `session-start` and `session-end` are byte-identical to the Claude copies so both runtimes run the same protocol
- **Bridge unit tests** (`template/tests/`) — 49 tests covering packet validation, budget accounting, lock recovery, process cleanup and model policy
- `.codex/config.toml` with Codex model defaults for the workflow root

### Changed
- `interconnect/coordination.md` rewritten around the shared task packet, ownership, parallel and review rules; routing rules preserved
- `context/session-state.template.json` extended with runtime, validation and budget sections
- `.claude/settings.json` allows `python`, `python3` and `codex` so the bridge can run
- Claude subagent definitions now state the leaf rule and point at the budget policy
- `aw upgrade` preserves bridge runtime state (`context/agent-bridge-ledger.jsonl`, `context/agent-bridge.lock`, `context/agent-bridge-runs/`) plus `tasks/` and `research/`
- `aw init` and `aw upgrade` probe for Python and only report the bridge as ready at 3.9 or newer; an older interpreter is named explicitly. The probe can never fail the command
- `installSkills()` mirrors every downloaded skill into `.agents/skills/` so a Codex-only workspace finds them where the rules say to look; the shipped session skills and the Claude-only `initproject` are left alone, and re-running an upgrade replaces rather than accumulates
- `aw init` seeds `context/session-state.json` from the template so the first `/session-start` in a new workspace does not look for a missing file; `independentQa` stays `pending` and every budget counter stays at zero
- Added `.gitignore` (the repo had none) and excluded `__pycache__`/`*.pyc` from the published package, so running the bridge test suite can never leak compiled bytecode — or the absolute path baked into it — into a release
- The English-response directive is applied to the new shared rule files as well
- README rewritten in full: what the workflow enforces, how the bridge works, what it guarantees and what is cooperative only

### Fixed
- `pid_alive()` treated a live process as dead on Windows whenever the OS denied access, so a lock held by a running worker could be released. Only `ERROR_INVALID_PARAMETER` now means dead; every other error reports alive. `OpenProcess`/`CloseHandle` are bound with `restype`/`argtypes` so high handle values round-trip and close
- A dispatch that never managed to start a process consumed one of the four budgeted slots; it is now recorded as `voided` and refunded. Timeouts, interrupts, failed cleanups and non-zero exits still consume budget
- Worker output was discarded when the run directory could not be written; the report now carries `stdoutInline` and `stderrInline`
- A malformed ledger line now fails with the file, line number and repair instruction instead of an opaque error

[1.5.0]: https://github.com/Sahagan/sahagan-agents-workflow/compare/v1.4.1...v1.5.0

## [1.4.1] - 2026-07-04

### Fixed
- **CLI upgrade messaging** — `aw init` and `aw upgrade` now describe the package's bundled template version instead of implying the process always applies the latest npm template.
- **Self-update flow** — when `aw upgrade` installs a newer global package, it now stops and asks users to rerun the same upgrade command so the newly installed package can apply its own bundled template.
- **Smart-diff documentation** — README/help text now matches the current backup and preserved user-data behavior, including `interconnect/` being template-managed.

[1.4.1]: https://github.com/Sahagan/sahagan-agents-workflow/compare/v1.4.0...v1.4.1

## [1.4.0] - 2026-07-04

### Added
- **Dev Lead skills for Phayu** — `api-and-interface-design` and `debugging-and-error-recovery` (addyosmani/agent-skills), injected per task type: API/interface design work gets `api-and-interface-design`, bug/debugging work gets `debugging-and-error-recovery`, general implementation gets neither. Never inject both at once.

### Removed
- **Ponytail skill** — removed entirely. It was written for interactive Claude Code sessions (slash commands, session state) and never worked once injected into one-shot `claude -p` / `codex` subprocess spawns. Replaced by the two task-specific skills above.

[1.4.0]: https://github.com/Sahagan/sahagan-agents-workflow/compare/v1.3.3...v1.4.0

## [1.3.3] - 2026-06-26

### Fixed
- **Smart upgrade diff** — `aw upgrade` now walks the entire template directory and compares every file's content against the installed version, instead of overwriting a hardcoded list
- `interconnect/coordination.md` and any future template files are now correctly detected and updated
- Backup only contains files that actually changed (not a fixed set)
- Final summary shows exactly which files were `+` added or `~` changed
- Preserved user data is now explicit: `memories/`, `projects/`, `PROJECT.md`, `context/session-state.json`

[1.3.3]: https://github.com/Sahagan/sahagan-agents-workflow/compare/v1.3.2...v1.3.3

## [1.3.2] - 2026-06-26

### Fixed
- **Full English support** — English-speaking users can now use the workflow without friction
- `applyLanguageDirective()` now covers `interconnect/coordination.md` + all 3 bundled skills (`session-start`, `session-end`, `initproject`) so English directive propagates to routing rules and session protocols
- Default language changed to **English** (press Enter or 2); Thai requires explicit `[1]`; `langPrompt` updated to show `English (default — press Enter)`
- `session-start` skill: greeting is now language-neutral (no hardcoded Thai); summary template in English; memory-absent message in English
- `session-end` skill: session summary template headings in English; closing message language-neutral
- `initproject` skill: PROJECT.md team section bilingual (English + Thai); report output in English; tech stack TODO comment in English

[1.3.2]: https://github.com/Sahagan/sahagan-agents-workflow/compare/v1.3.1...v1.3.2

## [1.3.1] - 2026-06-26

### Fixed
- **coordination.md** — add Bonus (โบนัส) to Roles table; add explicit Routing Decision Rules with trigger scenarios per agent; add mandatory Planning Gate (Angpao must declare agent map before every spawn); add `Research → Implement` pattern (Bonus → Phayu); Angpao forbidden from WebSearch/WebFetch directly
- **session-start skill** — scan `persona/` and `interconnect/coordination.md` on every session start so Angpao auto-discovers new team members and refreshes routing rules without relying on memory alone

[1.3.1]: https://github.com/Sahagan/sahagan-agents-workflow/compare/v1.3.0...v1.3.1

## [1.3.0] - 2026-06-26

### Added
- **Bonus (โบนัส)** — new Research Specialist agent; 5th family member; calm and methodical younger brother of Phayu; tools: Read/Write/Bash/Glob/Grep/WebSearch/WebFetch; skill: planning-and-task-breakdown; output: structured markdown reports with sources
- **Git Worktrees pattern** — parallel agents run in isolated branches to prevent file conflicts; documented in CLAUDE.md
- **Shared Session State** — context/session-state.template.json; all agents read shared state before starting; Angpao writes task assignments; eliminates agents operating in isolation
- **Error Recovery** — spawn_agent() bash wrapper with configurable retry count; workflow survives agent failures
- **Structured Agent Output** — JSON summary block standard; every agent closes with { agent, taskId, status, filesChanged, summary, nextSteps }
- **Context Engineering** — dynamic prompt assembly injects session-state.json into each agent's prompt for cross-agent awareness
- **MCP per Role** — documented --mcp-config pattern; mcp-researcher.json.example for Bonus's web research tools
- **aw upgrade: self-update** — checks npm for newer package version and auto-updates before applying template

### Changed
- aw upgrade now self-updates the CLI package first (npm install -g), then applies the latest bundled template
- All team announcements and help text updated to include Bonus (5-member family)
- applyLanguageDirective now includes persona/researcher.md

[1.3.0]: https://github.com/Sahagan/sahagan-agents-workflow/compare/v1.2.3...v1.3.0

## [1.2.3] - 2026-06-19

### Added
- GitHub Actions CI/CD — auto-publish to npm and GitHub Packages on tag push
- GitHub Release created automatically with release notes on each version tag
- PIXEL AGENTS VS Code extension demo screenshot in README
- CHANGELOG.md, `homepage`, and `bugs` fields in package.json

## [1.2.2] - 2024-12-19

### Fixed
- Add star count for `ui-ux-pro-max` skill (93k stars) in README skill table

## [1.2.1] - 2024-12-18

### Fixed
- Rename agent `Taitoon` → `Taifoon` (ใต้ฝุ่น) throughout all files
- Add MIT `LICENSE` file to repository

## [1.2.0] - 2024-12-17

### Added
- **OpenAI Codex support** — `AGENTS.md` for Codex, `CLAUDE.md` for Claude Code, or both
- **Language selection** — English directive prepended to all instruction files when chosen
- **`aw upgrade` command** — upgrade existing workspace to latest template version with backup
- **Agent skills** — auto-install from top open-source skill repos at init time:
  - `planning-and-task-breakdown` (addyosmani/agent-skills)
  - `code-review-and-quality` (addyosmani/agent-skills)
  - `security-and-hardening` (addyosmani/agent-skills)
  - `ponytail` + `ponytail-review` + `ponytail-audit` (DietrichGebert/ponytail)
  - `ui-ux-pro-max` (nextlevelbuilder/ui-ux-pro-max-skill)
- **`aw help` command** — full help page with commands, prompts, and skills

## [1.0.1] - 2024-12-10

### Changed
- README updated to npm-only usage (no GitHub clone required)
- Template uses `claude -p` spawn pattern for real OS subprocess visibility

## [1.0.0] - 2024-12-01

### Added
- Initial release of `sahagan-agents-workflow` npm package
- Bundle template inside npm package (no internet required at init)
- Four-cat agent family: Angpao (Orchestrator), Phayu (Dev Lead), Taifoon (QA Lead), Timsum (UX/UI)
- `aw init <project-name>` CLI command
- VS Code `.code-workspace` file generation
- Local git repo initialization

[1.2.3]: https://github.com/Sahagan/sahagan-agents-workflow/compare/v1.2.2...v1.2.3
[1.2.2]: https://github.com/Sahagan/sahagan-agents-workflow/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/Sahagan/sahagan-agents-workflow/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/Sahagan/sahagan-agents-workflow/compare/v1.0.1...v1.2.0
[1.0.1]: https://github.com/Sahagan/sahagan-agents-workflow/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/Sahagan/sahagan-agents-workflow/releases/tag/v1.0.0

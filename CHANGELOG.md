# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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

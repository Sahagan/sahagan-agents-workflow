#!/usr/bin/env python3
"""Re-anchor hook for Claude Code and Codex: keeps Angpao on the workflow across compaction, resume and long sessions.

Registered by aw in .claude/settings.json and .codex/config.toml (`hooks.*`): SessionStart + UserPromptSubmit (+ the
delegation events below). Works without the
Virtual Office: it needs only this folder and scripts/task_log.py. Both runtimes accept the same JSON on stdout:
  {"hookSpecificOutput": {"hookEventName": "SessionStart" | "UserPromptSubmit", "additionalContext": "<text>"}}
(verified in Claude Code 2.1.170 and codex-cli 0.172.0 hook output schemas).

SessionStart (startup / resume / clear / compact / fork): role reminder, the intake protocol, open tasks (P0/P1 first,
  at most workflowGuard.maxOpenTasks) and the audit finding counts.
UserPromptSubmit: one line asking to attach the ask to a task first; a second line to run `task_log.py audit` every
  workflowGuard.auditEveryPrompts prompts or whenever the audit has stale / missing-field findings.
  SessionStart also records the session's start time in .aw/state/sessions.json (gitignored, pruned) — the marker that
  `task_log.py touched --since-session-start` reads (session-end uses it to pick the tasks that need a session_end row).
Task-log events for delegation (office-independent; one event per runId, so replays and the office never double up):
  Codex  every hook event with a Codex transcript_path replays that rollout (scripts/codex_tasklog.py): spawn_agent
         with `Task: [taskId]` → assign / agent_result / handover, engine codex.
  Claude PreToolUse / PostToolUse of the Agent tool with `[taskId]` → assign / agent_result, engine claude — only when the
         office is not installed (office/hooks/claude-hook.mjs writes them otherwise).
Context skipped (prints nothing): a leaf worker (OFFICE_ROLE other than angpao, a payload agent_id or
  a non-Angpao agent_type, a prompt that is a task packet), a print run (`claude -p`: Claude Code 2.1.170 sets
  CLAUDE_CODE_ENTRYPOINT=sdk-cli for non-interactive runs and the hook inherits it), a slash command, AW_WORKFLOW_HOOK=off
  (set it in any launcher script that starts a worker; spawn.mjs sets it for its children).
  Stop (both runtimes, orchestrator only): scripts/task_batch.py `stop_guard` blocks the end of the turn while THIS session's
  active batch (`task_log.py batch`) has actionable items, pauses it after 3 blocks without a newly recorded item;
  A bulk owner order (is_bulk_order) with no open batch is flagged at UserPromptSubmit (also in print runs) and answered with ONE
  Stop block asking to `batch start`. AW_BATCH_GUARD=off / workflowGuard.batchGuard=0 turns it off. SessionStart / UserPromptSubmit add one line for the batch.
  Stop (Codex, runs first): scripts/codex_stopguard.py blocks the end of the turn with {"decision":"block",
  "reason":…} while a child of this thread (native spawn_agent or `aw spawn`) is running or finished but unread, so the
  parent keeps going (wait_agent / poll the terminal / read the result). Capped, fail-open; AW_CODEX_STOP_GUARD=off or
  workflowGuard.codexStopGuard=0 turns it off. SubagentStop only records.
  The per-prompt reminder is throttled: skipped for a prompt under workflowGuard.minPromptChars (8: "ok", "ต่อ") and within
  workflowGuard.followUpSeconds (60) of the previous reminder in the same session (a follow-up); the audit line is not. Fail-safe: any error → no output, exit 0.
"""

import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).resolve().parent))

import task_log  # noqa: E402
import codex_tasklog  # noqa: E402

DEFAULTS = {"auditEveryPrompts": 20, "staleDays": task_log.STALE_DAYS, "maxOpenTasks": 15, "followUpSeconds": 60, "minPromptChars": 8,
            "codexStopGuard": 1, "stopGuardMaxRepeats": 3, "stopGuardMaxChildHours": 6, "batchGuard": 1, "batchGuardMaxStalls": 3}
ZERO_OK = ("followUpSeconds", "minPromptChars", "codexStopGuard", "batchGuard")
PACKET_RE = re.compile(r"task packet|worker[- ]contract", re.IGNORECASE)
NAG_KINDS = ("stale", "missing_priority", "missing_created_by")

TEXT = {
    "th": {
        "head": "[agents-workflow · re-anchor หลัง {source}] workflow root: {root}",
        "role": "บทบาท: ถ้าคุณคุม session นี้ คุณคืออั่งเปา ผู้ใช้คือเจ้าของงาน เรียก “คุณ” ห้ามเรียกผู้ใช้ว่า “ลูก” — ถ้าเป็น leaf ที่ได้ task packet ให้ยึด packet และข้ามข้อความนี้",
        "recover": "หลัง compaction/resume: ทำขั้นกู้บริบทใน WORKFLOW.md (อ่าน entrypoint, context/session-state.json, task log) ก่อนทำงานต่อ",
        "intake": [
            "รับงาน (ทุกข้อความของเจ้าของที่สั่งงาน ก่อนลงมือ) — WORKFLOW.md#รับงานจากเจ้าของ:",
            "1. งานใหม่หรือส่วนของงานเดิม: `task_log.py brief --open` + `task_log.py find \"<คำ>\"` (`latest` เฉพาะงานที่จะทำ)",
            "2. lane (ส่วนนำหน้า taskId ก่อนตัวเลข เช่น PILOT-APP-12 → PILOT-APP) · parentTaskId/dependsOn/relatedTaskIds · acceptance (done คืออะไร)",
            "3. priority P0–P3 (P0 ด่วนสุด) แล้ว append ทันทีด้วย createdBy:\"owner\" ก่อนเริ่มงาน",
            "4. ขาดข้อมูลจำเป็น → ถามเจ้าของหนึ่งคำถาม บันทึก status pending + blockers [\"ถามเจ้าของ: …\"] แล้วทำงานอื่นต่อ",
            "5. หลายคำขอในข้อความเดียว = หนึ่ง task ต่อคำขอ; คำขอกลางงาน = task ใหม่หรืออัปเดต task เดิม (ระบุให้ชัด)",
        ],
        "open": "งานค้าง {n} งาน (แสดง {shown}; id · priority · status · title · ผู้ทำล่าสุด · idle · blk:จำนวน blockers · ?owner = รอคำตอบเจ้าของ; รายละเอียดเต็มของงานที่จะทำ: `task_log.py latest --open`):",
        "none": "งานค้าง: ไม่มี",
        "audit": "audit: {total} รายการ ({detail}) → รัน `python3 scripts/task_log.py audit` แล้วแก้",
        "audit_ok": "audit: ไม่มี finding",
        "codex": "Codex setup: {detail} — รัน `aw codex-setup` (Codex จะไม่ใช้ .codex/config.toml ของ workspace นี้จนกว่าจะ trust)",
        "remind": "[workflow] ถ้าข้อความนี้สั่งงาน: ผูกกับ task ใน task log ก่อนลงมือ (งานใหม่ → append พร้อม createdBy \"owner\" + priority; ส่วนของงานเดิม → taskId เดิม) ข้อมูลจำเป็นขาด → ถามเจ้าของหนึ่งคำถามและบันทึกเป็น pending",
        "remind_audit": "[workflow] {why}: รัน `python3 scripts/task_log.py audit` แล้วแก้ findings ก่อนทำต่อ",
        "why_count": "ครบ {n} prompt",
        "why_find": "audit พบ {detail}",
    },
    "en": {
        "head": "[agents-workflow · re-anchor after {source}] workflow root: {root}",
        "role": "Role: if you run this session you are Angpao; the user is the owner — never call them “ลูก”. A leaf worker with a task packet follows its packet and ignores this.",
        "recover": "After compaction/resume: do the context-recovery step in WORKFLOW.md (entrypoint, context/session-state.json, task log) before continuing.",
        "intake": [
            "Task intake (every owner message that asks for work, before starting) — WORKFLOW.md task intake:",
            "1. New task or part of an existing one: `task_log.py brief --open` + `task_log.py find \"<words>\"` (`latest` only for the tasks you will work on)",
            "2. lane (the taskId prefix before the first number, PILOT-APP-12 → PILOT-APP) · parentTaskId/dependsOn/relatedTaskIds · acceptance (what done means)",
            "3. priority P0–P3 (P0 most urgent), then append at once with createdBy:\"owner\" before working",
            "4. A required field is unclear → ask the owner one question, record status pending + blockers [\"ask owner: …\"], carry on with other work",
            "5. Several asks in one message = one task each; a mid-task ask = a new task or an update of the current one (say which)",
        ],
        "open": "Open tasks: {n} (showing {shown}; id · priority · status · title · last actor · idle · blk:N blockers · ?owner = waiting on the owner; full rows of the tasks you will work on: `task_log.py latest --open`):",
        "none": "Open tasks: none",
        "audit": "audit: {total} finding(s) ({detail}) → run `python3 scripts/task_log.py audit` and fix them",
        "audit_ok": "audit: no findings",
        "codex": "Codex setup: {detail} — run `aw codex-setup` (Codex ignores this workspace's .codex/config.toml until it is trusted)",
        "remind": "[workflow] If this message asks for work: attach it to a task in the task log before working (new → append with createdBy \"owner\" + priority; part of an existing task → its taskId). A required field is missing → ask the owner one question and record it as pending.",
        "remind_audit": "[workflow] {why}: run `python3 scripts/task_log.py audit` and fix the findings before continuing",
        "why_count": "{n} prompts since the last check",
        "why_find": "audit found {detail}",
    },
}


def workspace_lang(root=ROOT):
    try:
        manifest = json.loads((root / ".aw" / "manifest.json").read_text(encoding="utf-8"))
        return "en" if manifest.get("lang") == "en" else "th"
    except (OSError, ValueError, AttributeError):
        return "th"


def guard_settings(root=ROOT):
    """workflowGuard from interconnect/model-budget-policy.json, overridden by model-budget-policy.local.json."""
    out = dict(DEFAULTS)
    for name in ("model-budget-policy.json", "model-budget-policy.local.json"):
        try:
            block = json.loads((root / "interconnect" / name).read_text(encoding="utf-8")).get("workflowGuard")
        except (OSError, ValueError, AttributeError):
            continue
        if isinstance(block, dict):
            for key in DEFAULTS:
                value = block.get(key)
                if isinstance(value, int) and not isinstance(value, bool) and value >= (0 if key in ZERO_OK else 1):
                    out[key] = value
    return out


def is_leaf(payload, environ, print_run_is_leaf=True):
    role = str(environ.get("OFFICE_ROLE", "")).strip().lower()
    if role and role != "angpao":
        return True
    if print_run_is_leaf and str(environ.get("CLAUDE_CODE_ENTRYPOINT", "")).strip() == "sdk-cli":  # `claude -p` (verified in 2.1.170)
        return True
    # Codex sends agent_id / agent_type for a subagent's own events; Claude sends agent_type for `claude --agent <name>`
    if payload.get("agent_id"):
        return True
    agent_type = str(payload.get("agent_type") or "").strip().lower()
    return bool(agent_type) and not any(name in agent_type for name in ("angpao", "orchestrator", "อั่งเปา"))


def read_state(root, stale_days):
    """(open-task brief entries — `task_log.py brief --open` order: P0 → P3, blocked first, most recent —, audit report);
    an unreadable log → ([], report with error)."""
    try:
        rows = task_log.read_rows_at(root / "projects" / "task-log.jsonl")
    except (OSError, ValueError) as exc:
        return [], {"total": 0, "counts": {}, "findings": [], "error": str(exc)[:160]}
    return task_log.brief_entries(rows), task_log.audit_report(task_log.audit_rows(rows, stale_days=stale_days))


def count_detail(report):
    return ", ".join(f"{kind} {count}" for kind, count in report["counts"].items() if count)


def hook_runtime(payload, environ):
    return "codex" if is_codex(payload) or (environ.get("CODEX_THREAD_ID") and not environ.get("CLAUDE_CODE_SESSION_ID")) else "claude"


def batch_lines(payload, root, environ, lang, source=None):
    """This session's open / paused batch (re-anchor after compaction), and — at startup / resume, when this session owns none —
    the batches of other sessions that could be adopted after a runtime switch. Silent when AW_BATCH_GUARD is off."""
    try:
        if str(environ.get("AW_BATCH_GUARD", "")).strip().lower() in ("0", "off", "false", "no") or not (root / ".aw" / "state" / "batches").is_dir():
            return []
        import task_batch  # lazy: a partial upgrade without the module just loses the lines

        runtime = hook_runtime(payload, environ)
        mine = task_batch.reminder_lines(root, payload, environ, lang, runtime)
        if mine or source not in ("startup", "resume", "clear"):
            return mine
        return task_batch.foreign_lines(root, payload, environ, lang, runtime)
    except Exception:  # noqa: BLE001
        return []


def session_start(payload, root, environ):
    lang = workspace_lang(root)
    text = TEXT[lang]
    settings = guard_settings(root)
    source = str(payload.get("source") or "startup")
    session_id = payload.get("session_id") or environ.get("CODEX_THREAD_ID") or environ.get("CLAUDE_CODE_SESSION_ID")
    # start marker for `task_log.py touched --since-session-start` (first start per session id wins: compaction keeps it)
    task_log.record_session_start(root, session_id, "codex" if is_codex(payload) or environ.get("CODEX_THREAD_ID") else "claude", source)
    open_tasks, report = read_state(root, settings["staleDays"])
    lines = [text["head"].format(source=source, root=root), text["role"]]
    if source in ("compact", "resume", "clear", "fork"):
        lines.append(text["recover"])
    lines.extend(text["intake"])
    shown = open_tasks[: settings["maxOpenTasks"]]
    if open_tasks:
        lines.append(text["open"].format(n=len(open_tasks), shown=len(shown)))
        lines.extend(task_log.brief_line(entry) for entry in shown)
    else:
        lines.append(text["none"])
    lines.extend(batch_lines(payload, root, environ, lang, source))
    if report.get("error"):
        lines.append(f"task log: {report['error']}")
    elif report["total"]:
        lines.append(text["audit"].format(total=report["total"], detail=count_detail(report)))
    else:
        lines.append(text["audit_ok"])
    if not environ.get("CODEX_THREAD_ID"):  # a running Codex session already has its hooks → trusted and reviewed
        try:
            codex = task_log.codex_findings(root, environ)
        except Exception:  # never let the setup hint break a session start
            codex = []
        if codex:
            lines.append(text["codex"].format(detail=", ".join(f["kind"] for f in codex)))
    return "\n".join(lines)


COUNTER_FILE = "aw-workflow-hook.json"  # one file in the system temp dir, never in the workspace
COUNTER_MAX_AGE = 2 * 86400
COUNTER_MAX_ENTRIES = 200


def bump_counter(root, session_id, now=None):
    """(prompts seen in this session, seconds since the last reminder or None). One JSON file for every session,
    pruned (entries idle for two days, at most 200), replaced atomically."""
    now = time.time() if now is None else now
    key = hashlib.sha256(f"{root}\0{session_id}".encode("utf-8")).hexdigest()[:32]
    path = Path(tempfile.gettempdir()) / COUNTER_FILE
    try:
        state = json.loads(path.read_text(encoding="utf-8"))
        state = state if isinstance(state, dict) else {}
    except (OSError, ValueError):
        state = {}
    entry = state.get(key) if isinstance(state.get(key), dict) else {}
    count = int(entry.get("prompts", 0)) + 1 if isinstance(entry.get("prompts", 0), int) else 1
    last = entry.get("remindedAt")
    since = now - last if isinstance(last, (int, float)) else None
    state[key] = {**entry, "prompts": count, "seenAt": now}
    fresh = {k: v for k, v in state.items() if isinstance(v, dict) and now - float(v.get("seenAt", 0)) < COUNTER_MAX_AGE}
    state = dict(sorted(fresh.items(), key=lambda kv: kv[1].get("seenAt", 0))[-COUNTER_MAX_ENTRIES:])
    return count, since, (path, state, key)


def save_counter(handle, reminded, now=None):
    path, state, key = handle
    if reminded:
        state[key]["remindedAt"] = time.time() if now is None else now
    try:
        tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
        tmp.write_text(json.dumps(state), encoding="utf-8")
        os.replace(tmp, path)
    except OSError:
        pass


def bulk_order_hint(payload, root, environ, settings, lang, inject=True):
    """The one-line "open a batch first" hint for a bulk owner order (and the Stop-nudge flag); None otherwise."""
    try:
        import task_batch

        return task_batch.note_prompt(root, payload, environ, settings, lang, hook_runtime(payload, environ), inject)
    except Exception:  # noqa: BLE001
        return None


def user_prompt(payload, root, environ):
    prompt = str(payload.get("prompt") or "")
    if prompt.lstrip().startswith("/") or PACKET_RE.search(prompt[:4000]):
        return None
    lang = workspace_lang(root)
    text = TEXT[lang]
    settings = guard_settings(root)
    # a bulk order is flagged even in a print run (`claude -p`: no context injection there, but the Stop hook still nudges once)
    print_run = str(environ.get("CLAUDE_CODE_ENTRYPOINT", "")).strip() == "sdk-cli"
    bulk_hint = bulk_order_hint(payload, root, environ, settings, lang, inject=not print_run)
    if print_run:
        return None
    count, since, handle = bump_counter(root, str(payload.get("session_id") or "no-session"))
    # throttle: a very short prompt ("ok", "ต่อ") or a follow-up within 60 s of the last reminder gets no reminder line
    remind = len(prompt.strip()) >= settings["minPromptChars"] and (since is None or since >= settings["followUpSeconds"])
    lines = [text["remind"]] if remind else []
    _, report = read_state(root, settings["staleDays"])
    nag = {kind: report["counts"].get(kind, 0) for kind in NAG_KINDS if report["counts"].get(kind)}
    if nag:
        lines.append(text["remind_audit"].format(why=text["why_find"].format(detail=", ".join(f"{k} {v}" for k, v in nag.items()))))
    elif count % settings["auditEveryPrompts"] == 0:
        lines.append(text["remind_audit"].format(why=text["why_count"].format(n=settings["auditEveryPrompts"])))
    lines.extend(batch_lines(payload, root, environ, lang))
    if bulk_hint:
        lines.append(bulk_hint)
    save_counter(handle, remind)
    return "\n".join(lines) or None


ROLE_NAMES = {"พายุ": "phayu", "ใต้ฝุ่น": "taifoon", "ติ่มซำ": "timsum", "โบนัส": "bonus", "phayu": "phayu", "taifoon": "taifoon",
              "timsum": "timsum", "bonus": "bonus", "dev lead": "phayu", "qa lead": "taifoon", "designer": "timsum", "researcher": "bonus"}


def is_codex(payload):
    transcript = str(payload.get("transcript_path") or "").replace("\\", "/")
    return "turn_id" in payload or ("/.codex/" in transcript or Path(transcript).name.startswith("rollout-"))


def claude_role(subagent_type):
    name = str(subagent_type or "").strip().lower()
    for key, role in ROLE_NAMES.items():
        if key in name:
            return role
    return name[:64] or "claude-helper"


def claude_task_id(tool_input):
    description = codex_tasklog.PREFIX_RE.match(str(tool_input.get("description") or ""))
    return description.group(1) if description else codex_tasklog.task_id_of_message(tool_input.get("prompt"))


def record_delegation(payload, root, environ):
    """Write the delegation events this payload proves (best-effort, never raises)."""
    log_path = root / "projects" / "task-log.jsonl"
    try:
        if is_codex(payload):
            transcript = payload.get("transcript_path")
            if transcript and Path(transcript).is_file():
                codex_tasklog.ingest_rollout(transcript, log_path=log_path, environ=environ)
            return
        event = payload.get("hook_event_name")
        if event not in ("PreToolUse", "PostToolUse") or payload.get("tool_name") not in ("Agent", "Task"):
            return
        if (root / "office" / "hooks" / "claude-hook.mjs").exists():
            return
        tool_input = payload.get("tool_input") if isinstance(payload.get("tool_input"), dict) else {}
        task_id = claude_task_id(tool_input)
        run_id = str(payload.get("tool_use_id") or "")[:128]
        if not task_id or not run_id:
            return
        actor = {"role": claude_role(tool_input.get("subagent_type")), "engine": "claude", "runId": run_id}
        if isinstance(tool_input.get("model"), str) and tool_input["model"].strip():
            actor["model"] = tool_input["model"].strip()
        if event == "PreToolUse":
            row = {"taskId": task_id, "event": "assign", "actor": actor, "summary": str(tool_input.get("description") or "Agent")[:200]}
        else:
            duration = payload.get("duration_ms")
            result = {"exitCode": None, "status": "returned"}
            if isinstance(duration, int) and not isinstance(duration, bool) and duration >= 0:
                result["durationMs"] = duration
            row = {"taskId": task_id, "event": "agent_result", "actor": actor, "summary": "subagent returned", "result": result}
        task_log.append_event(json.dumps(row, ensure_ascii=False), path=log_path, environ=environ, once_per_run=True)
    except Exception:  # noqa: BLE001 — unknown task, unreadable log, odd transcript: the session goes on
        return


def codex_stop(payload, root, environ):
    """Codex only: do not let the orchestrator end its turn while a child's result is unread (scripts/codex_stopguard.py)."""
    if not is_codex(payload):
        return None
    try:
        import codex_stopguard  # lazy: a workspace that lacks the file (partial upgrade) just loses the guard

        return codex_stopguard.stop_guard(payload, root, environ, guard_settings(root), workspace_lang(root))
    except Exception:  # noqa: BLE001
        return None


def batch_stop(payload, root, environ):
    """Both runtimes: the orchestrator may not end its turn while this session's batch has actionable items (scripts/task_batch.py)."""
    try:
        import task_batch

        settings, lang, runtime = guard_settings(root), workspace_lang(root), hook_runtime(payload, environ)
        return (task_batch.stop_guard(payload, root, environ, settings, lang, runtime)
                or task_batch.bulk_stop_guard(payload, root, environ, settings, lang, runtime))
    except Exception:  # noqa: BLE001
        return None


def handle(payload, root=ROOT, environ=None):
    """The hook output object for one payload, or None for no output."""
    environ = os.environ if environ is None else environ
    if str(environ.get("AW_WORKFLOW_HOOK", "")).strip().lower() in ("0", "off", "false", "no"):
        return None
    if not isinstance(payload, dict):
        return None
    record_delegation(payload, root, environ)
    event = payload.get("hook_event_name")
    # a print run (`claude -p`) is a leaf for the context hooks, but Stop / UserPromptSubmit still serve the batch bound to that session
    if is_leaf(payload, environ, print_run_is_leaf=event not in ("Stop", "UserPromptSubmit")):
        return None
    if event == "Stop":  # SubagentStop stays record-only: a block there would make the CHILD continue
        return codex_stop(payload, root, environ) or batch_stop(payload, root, environ)
    if event == "SessionStart":
        context = session_start(payload, root, environ)
    elif event == "UserPromptSubmit":
        context = user_prompt(payload, root, environ)
    else:
        return None
    if not context:
        return None
    return {"hookSpecificOutput": {"hookEventName": event, "additionalContext": context}}


def main():
    try:
        raw = sys.stdin.buffer.read(4_000_000).decode("utf-8", "replace")
        output = handle(json.loads(raw) if raw.strip() else {})
        if output:
            sys.stdout.buffer.write(json.dumps(output, ensure_ascii=False).encode("utf-8") + b"\n")
    except Exception:  # noqa: BLE001 — a hook must never break the session
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Codex Stop-hook guard: an orchestrator must not end its turn while a child's result is still unread.

Codex has no wake-up when a child finishes (Claude Code re-invokes the parent for a background Bash / Agent subagent). The
rule in AGENTS.md says "wait_agent until every child's result is read"; this module is the safety net behind it. On a
Codex `Stop` event (scripts/workflow_hook.py calls `stop_guard`) it looks for children of THIS thread:

  native   `spawn_agent` calls in the parent rollout (payload.transcript_path, codex-cli 0.172.0). The child's lifecycle is
           event_msg/item_completed/SubAgentActivity {kind: started | interacted | completed, id (= the spawn call id for
           `started`), agent_thread_id, agent_path} and its result reaches the parent as response_item/agent_message
           {author: <agent_path>, recipient: "/root"} carrying metadata.history_sequence. Every model output item carries
           metadata.sampled_through_sequence = the highest history item that sample had seen, so a result is READ when the
           latest sampled_through_sequence of the rollout >= its history_sequence.
  aw spawn `office/bin/spawn.mjs` runs: .office/agents.json (parentAgentId = codex-<thread id> or parentSession = <thread id>, status, pid, startedAt,
           endedAt, log) and context/agent-bridge-ledger.jsonl (started/finished; `parentSession` since 2.0.2). A finished
           run is unread when it ended after the last tool output of the rollout; a running run has a live pid.

Any running or unread child → {"decision":"block","reason":"<Thai/English, 3 lines>"}: Codex continues the same turn with the
reason as the next prompt (verified with `codex exec` 0.172.0; the second Stop carries stop_hook_active=true).

Safety: acts only for the orchestrator (the caller already skipped leaves; a subagent rollout is skipped here too), never for
another thread's children, blocks at most MAX_REPEATS times in a row while the child set/status is unchanged (state in
.aw/state/stop-guard.json, gitignored), never waits on a child older than MAX_CHILD_HOURS or on a dead pid (reported once as
stale), and fails open (no output) on anything unreadable. Off with AW_CODEX_STOP_GUARD=off or workflowGuard.codexStopGuard=0.
SubagentStop is never blocked (that would make the CHILD continue).
"""

from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re

MAX_REPEATS = 3
MAX_CHILD_HOURS = 6
ROLLOUT_TAIL_BYTES = 96 * 1024 * 1024  # a 40 MB rollout scans in ~0.15 s; only a rollout beyond this loses its oldest spawns (fail open)
STATE_REL = Path(".aw") / "state" / "stop-guard.json"
STATE_KEEP_DAYS = 14
STATE_KEEP_MAX = 50
SESSION_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
OFF_VALUES = ("0", "off", "false", "no")
LIST_MAX = 5

TEXT = {
    "th": {
        "head": "[workflow] ยังมี child ที่ยังไม่ได้อ่านผล: {items}",
        "stale": "(ค้าง/ไม่รู้สถานะ: {items} — ไม่ต้องรอ ตรวจ log แล้วจัดการตามกฎงาน)",
        "how": "ใช้ `wait_agent` (timeout_ms 60000–600000) จนครบทุกตัว; ตัวที่ใช้ `aw spawn` ให้ poll terminal เดิมด้วย `write_stdin` (ห้าม spawn ซ้ำ) แล้วอ่านผลจากไฟล์ log{logs}",
        "next": "อ่านผลของแต่ละ child แล้วทำขั้นถัดไปของแผนก่อนตอบสรุป (ปิดการเตือน: AW_CODEX_STOP_GUARD=off)",
        "running": "กำลังรัน",
        "unread": "เสร็จแล้วแต่ยังไม่ได้อ่านผล",
    },
    "en": {
        "head": "[workflow] Children whose result is not read yet: {items}",
        "stale": "(stale / status unknown: {items} — do not wait; check the log and handle it per the task rules)",
        "how": "Use `wait_agent` (timeout_ms 60000–600000) until every one is back; for `aw spawn` runs keep polling the same terminal with `write_stdin` (never re-spawn) and read the result from the log file{logs}",
        "next": "Read each child's result and do the next step of the plan before the final answer (turn the guard off: AW_CODEX_STOP_GUARD=off)",
        "running": "running",
        "unread": "finished, result unread",
    },
}


# ---- small helpers ---------------------------------------------------------------------------------------------
def parse_time(value):
    """datetime (UTC, aware) from an ISO-8601 string or epoch seconds; None when not a time."""
    try:
        if isinstance(value, bool):
            return None
        if isinstance(value, (int, float)):
            return datetime.fromtimestamp(float(value), tz=timezone.utc)
        if isinstance(value, str) and value.strip():
            parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
            return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
    except (ValueError, OverflowError, OSError):
        return None
    return None


def pid_alive(pid):
    """True / False, or None when it cannot be told. Never os.kill(pid, 0) on Windows (that would terminate the process)."""
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        return None
    if os.name == "nt":
        try:
            import ctypes

            kernel32 = ctypes.windll.kernel32
            handle = kernel32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
            if not handle:
                return False if ctypes.GetLastError() == 87 else None  # ERROR_INVALID_PARAMETER = no such pid
            try:
                code = ctypes.c_ulong()
                if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                    return None
                return code.value == 259  # STILL_ACTIVE
            finally:
                kernel32.CloseHandle(handle)
        except Exception:  # noqa: BLE001
            return None
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return None


def guard_off(environ, settings):
    if str(environ.get("AW_CODEX_STOP_GUARD", "")).strip().lower() in OFF_VALUES:
        return True
    return settings.get("codexStopGuard", 1) == 0


# ---- native children: the parent rollout --------------------------------------------------------------------------
SEQ_READ = re.compile(rb'"sampled_through_sequence"\s*:\s*(\d+)')
SEQ_HIST = re.compile(rb'"history_sequence"\s*:\s*(\d+)')
STAMP = re.compile(rb'"timestamp"\s*:\s*"([^"]+)"')
CALL_ID = re.compile(rb'"call_id"\s*:\s*"([^"]+)"')
OUTPUT_MARKS = (b'"function_call_output"', b'"custom_tool_call_output"')


def read_tail(path, limit=ROLLOUT_TAIL_BYTES):
    """The rollout's last `limit` bytes as a list of complete lines (the cut first line dropped)."""
    with open(path, "rb") as handle:
        size = handle.seek(0, os.SEEK_END)
        cut = size > limit
        handle.seek(size - limit if cut else 0)
        data = handle.read()
    lines = data.split(b"\n")
    return lines[1:] if cut else lines


def loads(line):
    try:
        value = json.loads(line.decode("utf-8", "replace"))
        return value if isinstance(value, dict) else None
    except ValueError:
        return None


def last_stamp(lines, marks):
    """(datetime, index) of the last line containing any mark — the timestamp of the newest tool output."""
    for index in range(len(lines) - 1, -1, -1):
        line = lines[index]
        if any(mark in line for mark in marks):
            match = STAMP.search(line[:200])
            when = parse_time(match.group(1).decode("ascii", "ignore")) if match else None
            if when:
                return when, index
    return None, -1


def scan_rollout(path):
    """What the parent rollout says: {children: [...], readThrough: int, lastOutputAt: datetime|None, subagent: bool}.
    children: [{key, callId, path, role, startedAt, state: running|completed, resultSeq: int|None, closed: bool}]."""
    lines = read_tail(path)
    read_through = 0
    for line in reversed(lines):
        match = SEQ_READ.search(line)
        if match:
            read_through = int(match.group(1))
            break
    last_output, _ = last_stamp(lines, OUTPUT_MARKS)
    calls = {}  # call_id -> child
    by_thread = {}
    by_path = {}
    closed_refs = []
    for line in lines:
        if b"SubAgentActivity" in line:
            record = loads(line)
            item = ((record or {}).get("payload") or {}).get("item") or {}
            if item.get("type") != "SubAgentActivity":
                continue
            when = parse_time(record.get("timestamp"))
            kind = item.get("kind")
            thread, agent_path = item.get("agent_thread_id"), item.get("agent_path")
            if kind == "started":
                child = calls.setdefault(str(item.get("id")), {"callId": str(item.get("id")), "role": None, "startedAt": when})
                child.update({"thread": thread, "path": agent_path, "state": "running", "startedAt": child.get("startedAt") or when})
                by_thread[thread] = child
                by_path[agent_path] = child
            else:
                child = by_thread.get(thread) or by_path.get(agent_path)
                if child and kind == "completed":
                    child["state"], child["completedAt"] = "completed", when
                elif child and kind == "interacted":
                    child["state"] = "running"
        elif b"spawn_agent" in line and re.search(rb'"type"\s*:\s*"function_call"', line):
            record = loads(line)
            payload = (record or {}).get("payload") or {}
            if payload.get("name") != "spawn_agent":
                continue
            args = payload.get("arguments")
            try:
                args = json.loads(args) if isinstance(args, str) else (args if isinstance(args, dict) else {})
            except ValueError:
                args = {}
            call_id = str(payload.get("call_id") or "")
            child = calls.setdefault(call_id, {"callId": call_id, "state": "running", "startedAt": parse_time(record.get("timestamp"))})
            name = args.get("agent_type") or args.get("task_name") or args.get("role")
            child["role"] = str(name).strip().split("/")[-1][:64] if isinstance(name, str) and name.strip() else None
            child["spawnedAt"] = parse_time(record.get("timestamp"))
        elif b"function_call_output" in line and b"task_name" in line:
            match = CALL_ID.search(line)
            child = calls.get(match.group(1).decode("ascii", "ignore")) if match else None
            if child is not None and not child.get("path"):
                output = (loads(line) or {}).get("payload", {}).get("output")
                try:
                    output = json.loads(output) if isinstance(output, str) else output
                except ValueError:
                    output = None
                if isinstance(output, dict) and isinstance(output.get("task_name"), str):
                    child["path"] = output["task_name"]
                    by_path[child["path"]] = child
        elif b'"agent_message"' in line and b'"author"' in line:
            record = loads(line)
            payload = (record or {}).get("payload") or {}
            if payload.get("type") != "agent_message":
                continue
            child = by_path.get(payload.get("author"))
            seq = ((record.get("metadata") or {}).get("history_sequence"))
            if child is not None and isinstance(seq, int) and not isinstance(seq, bool):
                child["resultSeq"] = max(child.get("resultSeq") or 0, seq)
        elif b"close_agent" in line and re.search(rb'"type"\s*:\s*"function_call"', line):
            record = loads(line)
            payload = (record or {}).get("payload") or {}
            if payload.get("name") == "close_agent":
                closed_refs.append(str(payload.get("arguments") or ""))
    children = []
    for child in calls.values():
        if not child.get("path") and not child.get("thread"):
            continue  # a spawn that never started (rejected call)
        refs = [r for r in (child.get("path"), child.get("thread"), (child.get("path") or "").split("/")[-1]) if r]
        child["closed"] = any(ref in text for text in closed_refs for ref in refs)
        child["key"] = child.get("thread") or child.get("path") or child["callId"]
        child["startedAt"] = child.get("spawnedAt") or child.get("startedAt")
        children.append(child)
    return {"children": children, "readThrough": read_through, "lastOutputAt": last_output}


def native_findings(scan, now, max_hours):
    """[(key, label, status)] for native children that are running or finished but unread; status running|unread|stale."""
    out = []
    for child in scan["children"]:
        if child["closed"]:
            continue
        label = f"{child.get('role') or 'codex-child'} · {child.get('path') or child['key']} · {child['callId'][:24]}"
        started = child.get("startedAt")
        if child["state"] == "running":
            old = started is not None and (now - started).total_seconds() > max_hours * 3600
            out.append((child["key"], label, "stale" if old else "running"))
        elif child.get("resultSeq") and child["resultSeq"] > scan["readThrough"]:
            out.append((child["key"], label, "unread"))
    return out


# ---- aw spawn children: registry + ledger ---------------------------------------------------------------------------
def read_json(path):
    try:
        value = json.loads(Path(path).read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def read_ledger(path, limit=4000):
    rows = []
    try:
        with open(path, "rb") as handle:
            for raw in handle.read().splitlines()[-limit:]:
                row = loads(raw)
                if row and row.get("event"):
                    rows.append(row)
    except OSError:
        pass
    return rows


def spawn_runs(root, session_id):
    """Runs started by `aw spawn` from this thread: {runId: {...}} merged from .office/agents.json and the ledger."""
    mine = {session_id, f"codex-{session_id}"}
    runs = {}
    for run_id, entry in read_json(Path(root) / ".office" / "agents.json").items():
        if isinstance(entry, dict) and (entry.get("parentAgentId") in mine or entry.get("parentSession") in mine):
            runs[run_id] = {
                "runId": run_id, "role": entry.get("role"), "taskId": entry.get("taskId"), "pid": entry.get("pid"), "log": entry.get("log"),
                "startedAt": parse_time(entry.get("startedAt")),
                "endedAt": parse_time(entry.get("endedAt")) if entry.get("status") in ("done", "failed") else None,
            }
    ledger = read_ledger(Path(root) / "context" / "agent-bridge-ledger.jsonl")
    for row in ledger:
        run_id = row.get("runId")
        if row.get("event") == "started" and row.get("parentSession") in mine and run_id and run_id not in runs:
            runs[run_id] = {"runId": run_id, "role": row.get("role"), "taskId": row.get("taskId"), "pid": row.get("pid"), "log": None,
                            "startedAt": parse_time(row.get("at")), "endedAt": None}
    for row in ledger:
        if row.get("event") in ("finished", "voided") and row.get("runId") in runs and not runs[row["runId"]]["endedAt"]:
            runs[row["runId"]]["endedAt"] = parse_time(row.get("at")) or datetime.now(timezone.utc)
    return runs


def spawn_findings(runs, last_output, now, max_hours):
    out = []
    for run in runs.values():
        label = f"{run.get('role') or 'child'} · {run.get('taskId') or '-'} · {run['runId']}"
        if run["endedAt"]:
            if (now - run["endedAt"]).total_seconds() < 86400 and (last_output is None or run["endedAt"] > last_output):
                out.append((run["runId"], label, "unread"))
            continue
        started = run.get("startedAt")
        alive = pid_alive(run.get("pid"))
        old = started is not None and (now - started).total_seconds() > max_hours * 3600
        out.append((run["runId"], label, "stale" if alive is False or old else "running"))
    return out


# ---- loop-safety state ------------------------------------------------------------------------------------------------
def load_state(root):
    return read_json(Path(root) / STATE_REL).get("threads") or {}


def save_state(root, threads, now):
    horizon = now.timestamp() - STATE_KEEP_DAYS * 86400
    fresh = {k: v for k, v in threads.items() if isinstance(v, dict) and float(v.get("at") or 0) >= horizon}
    fresh = dict(sorted(fresh.items(), key=lambda kv: kv[1].get("at") or 0)[-STATE_KEEP_MAX:])
    path = Path(root) / STATE_REL
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
        tmp.write_text(json.dumps({"threads": fresh}, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)
    except OSError:
        pass


# ---- the guard -------------------------------------------------------------------------------------------------------
def build_reason(lang, findings, stale, runs):
    text = TEXT[lang]
    items = [f"{label} [{text[status]}]" for _, label, status in findings[:LIST_MAX]]
    if len(findings) > LIST_MAX:
        items.append(f"+{len(findings) - LIST_MAX}")
    head = text["head"].format(items="; ".join(items)) if findings else ""
    if stale:
        tail = text["stale"].format(items="; ".join(label for _, label, _ in stale[:LIST_MAX]))
        head = f"{head} {tail}".strip()
    logs = [str(run["log"]) for run in runs.values() if run.get("log") and run["runId"] in {k for k, _, _ in findings}][:3]
    how = text["how"].format(logs=(": " + ", ".join(logs)) if logs else "")
    return "\n".join([head, how, text["next"]])


def stop_guard(payload, root, environ, settings, lang="th", now=None):
    """The Stop hook output for a Codex orchestrator thread with unread children, else None. Never raises."""
    try:
        return _stop_guard(payload, Path(root), environ, settings, lang, now)
    except Exception:  # noqa: BLE001 — a guard must never break the session
        return None


def _stop_guard(payload, root, environ, settings, lang, now):
    if guard_off(environ, settings):
        return None
    session_id = str(payload.get("session_id") or environ.get("CODEX_THREAD_ID") or "")
    transcript = payload.get("transcript_path")
    if not SESSION_ID_RE.match(session_id) or not transcript or not Path(transcript).is_file():
        return None
    now = now or datetime.now(timezone.utc)
    max_hours = settings.get("stopGuardMaxChildHours", MAX_CHILD_HOURS)
    max_repeats = settings.get("stopGuardMaxRepeats", MAX_REPEATS)
    try:  # a subagent rollout is a leaf: its session_meta names a parent thread
        with open(transcript, "rb") as handle:
            meta = loads(handle.readline(4 * 1024 * 1024))
        source = ((meta or {}).get("payload") or {}).get("source")
        if isinstance(source, dict) and isinstance(source.get("subagent"), dict):
            return None
    except OSError:
        return None
    scan = scan_rollout(transcript)
    runs = spawn_runs(root, session_id)
    found = native_findings(scan, now, max_hours) + spawn_findings(runs, scan["lastOutputAt"], now, max_hours)
    blocking = [f for f in found if f[2] != "stale"]
    stale = [f for f in found if f[2] == "stale"]
    threads = load_state(root)
    entry = threads.get(session_id) if isinstance(threads.get(session_id), dict) else {}
    reported = set(entry.get("stale") or [])
    new_stale = [f for f in stale if f[0] not in reported]
    if not blocking and not new_stale:
        if entry.get("sig") or entry.get("count"):
            threads[session_id] = {**entry, "sig": "", "count": 0, "at": now.timestamp()}
            save_state(root, threads, now)
        return None
    signature = hashlib.sha256("|".join(sorted(f"{k}:{s}" for k, _, s in blocking + new_stale)).encode("utf-8")).hexdigest()[:16]
    active = payload.get("stop_hook_active")
    previous = int(entry.get("count") or 0) if isinstance(entry.get("count"), int) else 0
    same = entry.get("sig") == signature and (active is True or (active is None and now.timestamp() - float(entry.get("at") or 0) < 1800))
    count = previous + 1 if same else 1
    if count > max_repeats:
        return None
    threads[session_id] = {"sig": signature, "count": count, "at": now.timestamp(), "stale": sorted(reported | {k for k, _, _ in new_stale})[-20:]}
    save_state(root, threads, now)
    return {"decision": "block", "reason": build_reason(lang, blocking, new_stale, runs)}

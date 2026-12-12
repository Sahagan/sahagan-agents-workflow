#!/usr/bin/env python3
"""Read and append the shared workflow's UTF-8 JSON Lines task log.

Task log v2 (backward compatible): every row is an event. `append` writes Angpao's task snapshot (status is
Angpao's decision); `event` writes an automatic event row (assign / agent_result / handover) that never carries a
status. Task-level fields are inherited from the previous snapshot; event-level fields (EVENT_FIELDS) never are.
"""

import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import sys


LOG_PATH = Path(__file__).resolve().parents[1] / "projects" / "task-log.jsonl"
OPEN_STATUSES = ("pending", "in_progress", "blocked")
STATUSES = OPEN_STATUSES + ("completed", "failed")
EVENTS = ("start", "dispatch_result", "qa_verdict", "blocker", "completion", "session_end", "assign", "handover", "agent_result", "migrate")
AUTO_EVENTS = ("assign", "handover", "agent_result")
ENGINES = ("claude", "codex")
CREATORS = ("owner", "angpao")
# Intake: P0 = drop everything (prod down, deadline today) … P3 = whenever. Required on the first row of a NEW task.
PRIORITIES = ("P0", "P1", "P2", "P3")
TASK_TEXT_FIELDS = ("title", "parentTaskId", "lane", "acceptance")
# A blocker that is an open question to the owner (intake: "ask the owner, record the task as pending").
OWNER_QUESTION_RE = re.compile(r"^\s*(?:ถามเจ้าของ|ask owner|owner\?|Q:)", re.IGNORECASE)
# Lane rule (shared with office/lib/tasklog.mjs taskLane and web/taskmap-core.js laneKey; vectors in
# tests/fixtures/lane-vectors.json): the leading letter segments up to (not including) the first segment that starts
# with a digit, else a leading all-caps segment, else "" (Other). Upper-cased.
LANE_RE = re.compile(r"^([A-Za-z][A-Za-z0-9]*(?:[-_.][A-Za-z]+)*)[-_.]\d")
LANE_CAPS_RE = re.compile(r"^([A-Z]{2,})[-_.]")
DATE_ONLY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
STALE_DAYS = 14
# Event-level fields: they describe one row, so a new snapshot never inherits them from the previous one.
EVENT_FIELDS = ("event", "actor", "summary", "at", "from", "to", "result", "category", "auto", "migratedFrom")


def lock_log(log, *, exclusive):
    """Lock until the handle closes, including validation and append."""
    if sys.platform == "win32":
        import msvcrt

        # Lock a byte beyond EOF so other readers such as Office can still read.
        log.seek(1 << 40)
        msvcrt.locking(log.fileno(), msvcrt.LK_LOCK if exclusive else msvcrt.LK_RLCK, 1)
    else:
        import fcntl

        fcntl.flock(log.fileno(), fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH)
    log.seek(0)


def open_log(mode, path=None):
    # The Office allowlist grants this command access to the workspace log only.
    path = path or LOG_PATH
    if path.parent.is_symlink() or path.is_symlink():
        raise ValueError("the projects directory and task log must not be symbolic links")
    return path.open(mode, buffering=0)


def reject_constant(value):
    raise ValueError(f"{value} is not valid JSON")


def parse_record(raw):
    record = json.loads(raw, parse_constant=reject_constant)
    if not isinstance(record, dict):
        raise ValueError("expected a JSON object")
    require_text(record, "taskId")
    if "status" in record and record["status"] not in STATUSES:
        raise ValueError(f"status must be one of {', '.join(STATUSES)}")
    return record


def require_text(record, key):
    value = record.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{key} must be a non-empty string")


class UnknownTask(ValueError):
    """An automatic event names a taskId that Angpao has not created in the log."""


def read_rows(log):
    rows = []
    for number, raw in enumerate(log.read().split(b"\n"), 1):
        if not raw.strip():
            continue
        try:
            rows.append(parse_record(raw.decode("utf-8")))
        except ValueError as exc:
            raise ValueError(f"line {number}: {exc}") from exc
    return rows


def merge_latest(rows):
    latest = {}
    for record in rows:
        # Older entries may contain only the changed fields. Match Office's merge.
        latest.setdefault(record["taskId"], {}).update(record)
    return latest


def read_latest(log):
    rows = read_rows(log)
    return merge_latest(rows), len(rows)


def utc_timestamp(value, key):
    if isinstance(value, str) and "T" in value:
        try:
            timestamp = datetime.fromisoformat(value[:-1] + "+00:00" if value.endswith("Z") else value)
            if timestamp.utcoffset() is not None:
                return timestamp.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
        except (ValueError, OverflowError):
            pass
    raise ValueError(f"{key} must be an ISO-8601 timestamp with a timezone")


def now_utc():
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def detect_engine(environ=None):
    """OFFICE_ENGINE (set by the office spawn wrapper), else the runtime's own session variable."""
    env = os.environ if environ is None else environ
    engine = str(env.get("OFFICE_ENGINE", "")).strip().lower()
    if engine in ENGINES:
        return engine
    if env.get("CODEX_THREAD_ID"):
        return "codex"
    if env.get("CLAUDE_CODE_SESSION_ID"):
        return "claude"
    return None


def default_actor(role, environ=None):
    """actor.role = OFFICE_ROLE, else the given role (the record's agent); actor.engine = detect_engine()."""
    env = os.environ if environ is None else environ
    actor = {}
    role = str(env.get("OFFICE_ROLE", "")).strip() or role
    if isinstance(role, str) and role.strip():
        actor["role"] = role.strip()[:64]
    engine = detect_engine(env)
    if engine:
        actor["engine"] = engine
    return actor


def check_agent_ref(value, key):
    """{role, engine?, model?, effort?, runId?}: who did it, on which engine."""
    if not isinstance(value, dict):
        raise ValueError(f"{key} must be an object like {{\"role\":\"phayu\",\"engine\":\"claude\"}}")
    if not isinstance(value.get("role"), str) or not value["role"].strip():
        raise ValueError(f"{key}.role must be a non-empty string")
    if "engine" in value and value["engine"] not in ENGINES:
        raise ValueError(f"{key}.engine must be one of {', '.join(ENGINES)}")
    for field in ("model", "effort", "runId"):
        if field in value and value[field] is not None and (not isinstance(value[field], str) or not value[field].strip()):
            raise ValueError(f"{key}.{field} must be a non-empty string")


def check_id_list(record, key):
    if key in record and (
        not isinstance(record[key], list) or any(not isinstance(value, str) or not value.strip() for value in record[key])
    ):
        raise ValueError(f"{key} must be an array of taskIds")


def validate_task_fields(record):
    for key in TASK_TEXT_FIELDS:
        if key in record and record[key] is not None:
            require_text(record, key)
    if "createdBy" in record and record["createdBy"] not in CREATORS:
        raise ValueError(f"createdBy must be one of {', '.join(CREATORS)} (owner = the user asked for it)")
    if "priority" in record and record["priority"] is not None and record["priority"] not in PRIORITIES:
        raise ValueError(f"priority must be one of {', '.join(PRIORITIES)} (P0 = most urgent)")
    if record.get("parentTaskId") == record.get("taskId"):
        raise ValueError("parentTaskId must name another task")
    for key in ("dependsOn", "relatedTaskIds"):
        check_id_list(record, key)
    if record.get("completedBy") is not None:
        check_agent_ref(record["completedBy"], "completedBy")


def validate_event_fields(record):
    if "event" in record:
        require_text(record, "event")
        if record["event"] not in EVENTS:
            raise ValueError(f"event must be one of {', '.join(EVENTS)}")
    for key in ("summary", "category"):
        if key in record:
            require_text(record, key)
    if "auto" in record and not isinstance(record["auto"], bool):
        raise ValueError("auto must be a boolean")
    if "actor" in record:
        check_agent_ref(record["actor"], "actor")
    for key in ("from", "to"):
        if key in record:
            check_agent_ref(record[key], key)
    if record.get("event") == "handover" and not ("from" in record and "to" in record):
        raise ValueError("a handover needs from and to ({role, engine})")
    if "result" in record:
        result = record["result"]
        if not isinstance(result, dict):
            raise ValueError("result must be an object like {\"exitCode\":0,\"durationMs\":1200}")
        code = result.get("exitCode")
        if code is not None and (isinstance(code, bool) or not isinstance(code, int)):
            raise ValueError("result.exitCode must be an integer or null")
        duration = result.get("durationMs")
        if duration is not None and (isinstance(duration, bool) or not isinstance(duration, int) or duration < 0):
            raise ValueError("result.durationMs must be a non-negative integer")
        if "status" in result and (not isinstance(result["status"], str) or not result["status"].strip()):
            raise ValueError("result.status must be a non-empty string")


def relation_warnings(record, known):
    """Relations that name a taskId not (yet) in the log: a warning, never an error."""
    names = []
    if isinstance(record.get("parentTaskId"), str):
        names.append(("parentTaskId", record["parentTaskId"]))
    for key in ("dependsOn", "relatedTaskIds"):
        names.extend((key, value) for value in record.get(key) or [])
    return [f"{key} {value} is not in the task log yet" for key, value in names if value not in known and value != record.get("taskId")]


def ref_of(actor):
    """The {role, engine} part of an actor (what completedBy / handover from-to store)."""
    return {key: actor[key] for key in ("role", "engine") if isinstance(actor, dict) and key in actor}


def last_worker(rows, task_id):
    """The actor of the latest automatic event (assign / agent_result) of a task: who did the work."""
    for row in reversed(rows):
        if row.get("taskId") == task_id and row.get("event") in ("assign", "agent_result") and isinstance(row.get("actor"), dict):
            return ref_of(row["actor"]) or None
    return None


def build_snapshot(previous, changes, environ=None, worker=None):
    # Event-level fields describe one row only: drop them from what the new snapshot inherits.
    record = {**{key: value for key, value in previous.items() if key not in EVENT_FIELDS}, **changes}
    for key in ("agent", "task"):
        require_text(record, key)
    for key in ("files", "blockers"):
        if key in record and (
            not isinstance(record[key], list) or any(not isinstance(value, str) for value in record[key])
        ):
            raise ValueError(f"{key} must be an array of strings")
    for key in ("lastAction", "verificationGate"):
        if key in record:
            require_text(record, key)
    if "qaApproved" in record and not isinstance(record["qaApproved"], bool):
        raise ValueError("qaApproved must be a boolean")
    validate_task_fields(record)
    validate_event_fields(changes)
    if "files" in record:
        record["files"] = [file.replace("\\", "/") for file in record["files"]]

    status = record["status"]
    now = now_utc()
    record["updatedAt"] = now
    record["at"] = now
    if not previous:
        if "createdBy" not in changes:
            raise ValueError("createdBy is required for a new task: owner (the user asked for it) or angpao")
        if changes.get("priority") is None:
            raise ValueError("priority is required for a new task: P0, P1, P2 or P3 (ask the owner when it is unclear)")
        record["createdAt"] = changes.get("createdAt") or now
    else:
        # Who created a task and when never changes; a legacy task without them may get them once.
        for key in ("createdAt", "createdBy"):
            if previous.get(key) is not None:
                record[key] = previous[key]
    if "actor" not in changes:
        actor = default_actor(record.get("agent"), environ)
        if actor:
            record["actor"] = actor
    elif "engine" not in changes["actor"]:
        engine = detect_engine(environ)
        if engine:
            record["actor"] = {**changes["actor"], "engine": engine}
    if previous.get("status") in ("completed", "failed") and status in OPEN_STATUSES:
        # A reopened task needs its own QA verdict.
        record["verificationGate"] = changes.get("verificationGate", "pending")
        record["qaApproved"] = changes.get("qaApproved", False)
    if record.get("startedAt") is None and status != "pending":
        record["startedAt"] = now
    if status == "completed":
        record["completedAt"] = record.get("completedAt") or now
        if "completedBy" not in changes and (previous.get("status") != "completed" or not record.get("completedBy")):
            # Default: the agent whose run did the work (latest assign / agent_result), else this row's actor.
            by = worker or ref_of(record.get("actor"))
            if by and by.get("role"):
                record["completedBy"] = by
    else:
        record["completedAt"] = None
        record["completedBy"] = None
    for key in ("startedAt", "completedAt", "createdAt"):
        if record.get(key) is not None:
            record[key] = utc_timestamp(record[key], key)
    return record


def json_line(record):
    return json.dumps(record, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def write_lines(log, lines):
    """One write of whole lines (after a newline if the file lacks one); undone on a short write."""
    end = log.seek(0, 2)
    separator = b""
    if end:
        log.seek(-1, 2)
        if log.read(1) != b"\n":
            separator = b"\n"
    data = separator + b"".join(line.encode("utf-8") + b"\n" for line in lines)
    try:
        if log.write(data) != len(data):
            raise OSError("short write")
    except BaseException:
        log.truncate(end)
        raise


def append(raw, warnings=None, path=None, environ=None):
    changes = parse_record(raw)
    if "status" not in changes:
        raise ValueError("status is required")
    for key in ("startedAt", "completedAt", "createdAt"):
        if changes.get(key) is not None:
            utc_timestamp(changes[key], key)

    path = path or LOG_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    with open_log("a+b", path) as log:
        lock_log(log, exclusive=True)
        rows = read_rows(log)
        latest = merge_latest(rows)
        record = build_snapshot(latest.get(changes["taskId"], {}), changes, environ, last_worker(rows, changes["taskId"]))
        if warnings is not None:
            warnings.extend(relation_warnings(record, latest))
        row = json_line(record)
        write_lines(log, [row])
    return row


def run_seen(rows, task_id, event, run_id):
    """True when the log already has this automatic event for this run (re-ingesting a transcript writes nothing)."""
    return any(r.get("taskId") == task_id and r.get("event") == event and isinstance(r.get("actor"), dict) and r["actor"].get("runId") == run_id
               for r in rows)


def append_event(raw, path=None, environ=None, detect_handover=True, at=None, once_per_run=False):
    """Append one automatic event row (assign / agent_result / handover) to a task Angpao already created.

    The row has no status — an automatic event never changes the task's status. For `assign`, when the previous
    assign of an unfinished task was another role or engine, a `handover` {from, to} row is written first (same write).
    Returns the stored lines. Raises UnknownTask when the taskId is not in the log.
    `at` keeps the time the event happened (a transcript replay); `once_per_run` writes nothing when the same event of
    the same actor.runId is already logged.
    """
    changes = parse_record(raw) if isinstance(raw, str) else parse_record(json.dumps(raw, ensure_ascii=False))
    if "status" in changes:
        raise ValueError("an automatic event never carries status (status is Angpao's decision); use append")
    if changes.get("event") not in AUTO_EVENTS:
        raise ValueError(f"event must be one of {', '.join(AUTO_EVENTS)}")
    validate_event_fields(changes)
    path = path or LOG_PATH
    if not path.exists():
        raise UnknownTask(f"unknown taskId {changes['taskId']}: the task log does not exist yet")
    with open_log("a+b", path) as log:
        lock_log(log, exclusive=True)
        rows = read_rows(log)
        latest = merge_latest(rows)
        task = latest.get(changes["taskId"])
        if task is None:
            raise UnknownTask(f"unknown taskId {changes['taskId']}: Angpao creates the task with append first")
        run_id = (changes.get("actor") or {}).get("runId")
        if once_per_run and run_id and run_seen(rows, changes["taskId"], changes["event"], run_id):
            return []
        now = utc_timestamp(at, "at") if at else now_utc()
        actor = dict(changes.get("actor") or {})
        if not actor.get("role") or "engine" not in actor:
            actor = {**default_actor(task.get("agent"), environ), **actor}
        row = {"taskId": changes["taskId"], **changes, "actor": actor, "at": now, "auto": True}
        validate_event_fields(row)
        lines = []
        if detect_handover and row["event"] == "assign" and task.get("status") != "completed":
            previous = next((r for r in reversed(rows) if r.get("taskId") == row["taskId"] and r.get("event") == "assign"), None)
            before, after = ref_of(previous.get("actor")) if previous else {}, ref_of(actor)
            if before.get("role") and after.get("role") and before != after:
                lines.append(json_line({"taskId": row["taskId"], "event": "handover", "from": before, "to": after, "actor": actor, "summary": row.get("summary") or "handover", "at": now, "auto": True}))
        lines.append(json_line(row))
        write_lines(log, lines)
    return lines


def derived_lane(task_id):
    """CORE-3QA → CORE · PILOT-APP-12 → PILOT-APP · APP-deck → APP · T-103 → T · fix-sprite-race → "" (Other)."""
    text = str(task_id or "")
    match = LANE_RE.match(text) or LANE_CAPS_RE.match(text)
    return match.group(1).upper() if match else ""


def task_lane(record):
    """The task's lane / project: its own explicit `lane`, else derived_lane(taskId) ("" = Other)."""
    lane = record.get("lane")
    if isinstance(lane, str) and lane.strip():
        return lane.strip()
    return derived_lane(record.get("taskId"))


def task_title(record):
    """title, else task, else a pre-v1 `goal`, else lastAction (very old rows have no task text)."""
    for key in ("title", "task", "goal", "lastAction"):
        value = record.get(key)
        if isinstance(value, str) and value.strip():
            return " ".join(value.split())
    return ""


def parse_time(value):
    try:
        return datetime.fromisoformat(value[:-1] + "+00:00" if value.endswith("Z") else value).astimezone(timezone.utc)
    except (AttributeError, TypeError, ValueError, OverflowError):
        return None


def last_activity(rows):
    """taskId → the newest at / updatedAt of any of its rows (snapshots and automatic events)."""
    latest = {}
    for row in rows:
        for key in ("at", "updatedAt"):
            when = parse_time(row.get(key))
            if when and (row["taskId"] not in latest or when > latest[row["taskId"]]):
                latest[row["taskId"]] = when
    return latest


def priority_rank(record):
    priority = record.get("priority")
    return PRIORITIES.index(priority) if priority in PRIORITIES else len(PRIORITIES)


def summary_of(record, activity=None):
    """The compact view find / audit / hooks print: one short line of JSON per task."""
    out = {"taskId": record["taskId"], "status": record.get("status"), "priority": record.get("priority"), "lane": task_lane(record),
           "title": task_title(record)}
    for key in ("parentTaskId", "acceptance", "lastAction"):
        if record.get(key):
            out[key] = record[key]
    if record.get("blockers"):
        out["blockers"] = record["blockers"]
    if activity is not None:
        out["lastActivity"] = activity.isoformat().replace("+00:00", "Z")
    return out


def find_tasks(rows, text, *, include_all=False, recent_days=30, limit=20, now=None):
    """Open tasks plus tasks closed in the last `recent_days` (or all with include_all) that match `text`.

    Case-insensitive; each whitespace-separated word that appears in taskId / title / task / lastAction / lane /
    acceptance scores one point, the whole text as one phrase scores one more (Thai is not space-separated).
    Sorted by score, open first, then priority and recency."""
    now = now or datetime.now(timezone.utc)
    latest = merge_latest(rows)
    activity = last_activity(rows)
    query = " ".join(str(text).split()).casefold()
    words = [word for word in query.split(" ") if word]
    if not words:
        return []
    found = []
    for task_id, record in latest.items():
        is_open = record.get("status") in OPEN_STATUSES
        when = activity.get(task_id)
        if not (is_open or include_all or (when and now - when <= timedelta(days=recent_days))):
            continue
        haystack = " ".join(str(record.get(key) or "") for key in ("taskId", "title", "task", "goal", "lastAction", "acceptance")) + " " + task_lane(record)
        haystack = haystack.casefold()
        score = sum(1 for word in words if word in haystack) + (1 if len(words) > 1 and query in haystack else 0)
        if score:
            found.append((score, is_open, record, when))
    found.sort(key=lambda item: (-item[0], not item[1], priority_rank(item[2]), -(item[3].timestamp() if item[3] else 0)))
    return [{**summary_of(record, when), "score": score} for score, _, record, when in found[:limit]]


AUDIT_KINDS = ("stale", "missing_priority", "missing_created_by", "no_agent_activity", "missing_completed_by", "owner_question")


def audit_rows(rows, *, stale_days=STALE_DAYS, now=None):
    """Findings that mean the log no longer follows the real work. Each: {kind, taskId, detail}.

    stale               an open task with no row for more than stale_days
    missing_priority    an open task without priority (legacy tasks too: fill it with append)
    missing_created_by  an open task without createdBy
    no_agent_activity   an in_progress v2 task (has createdBy) whose agent is not angpao and that has no assign /
                        agent_result / handover / dispatch_result row: work started but nothing was dispatched
    missing_completed_by a completed v2 task without completedBy
    owner_question      an open task whose blockers hold an open question to the owner (ถามเจ้าของ: … / ask owner: …)
    """
    now = now or datetime.now(timezone.utc)
    latest = merge_latest(rows)
    activity = last_activity(rows)
    dispatched = {row["taskId"] for row in rows if row.get("event") in ("assign", "agent_result", "handover", "dispatch_result")}
    findings = []
    for task_id, record in latest.items():
        status = record.get("status")
        title = task_title(record)
        if status in OPEN_STATUSES:
            when = activity.get(task_id)
            if when and now - when > timedelta(days=stale_days):
                findings.append({"kind": "stale", "taskId": task_id, "detail": f"{status}, no update for {(now - when).days} days: {title}"[:200]})
            if record.get("priority") not in PRIORITIES:
                findings.append({"kind": "missing_priority", "taskId": task_id, "detail": f"{status}: {title}"[:200]})
            if record.get("createdBy") not in CREATORS:
                findings.append({"kind": "missing_created_by", "taskId": task_id, "detail": f"{status}: {title}"[:200]})
            if (status == "in_progress" and record.get("createdBy") in CREATORS and record.get("agent") != "angpao"
                    and task_id not in dispatched):
                findings.append({"kind": "no_agent_activity", "taskId": task_id, "detail": f"agent {record.get('agent')}: no assign / agent_result yet"[:200]})
            for blocker in record.get("blockers") or []:
                if isinstance(blocker, str) and OWNER_QUESTION_RE.match(blocker):
                    findings.append({"kind": "owner_question", "taskId": task_id, "detail": blocker[:200]})
        elif status == "completed" and record.get("createdBy") in CREATORS and not record.get("completedBy"):
            findings.append({"kind": "missing_completed_by", "taskId": task_id, "detail": title[:200]})
    order = {kind: index for index, kind in enumerate(AUDIT_KINDS)}
    findings.sort(key=lambda f: (order[f["kind"]], priority_rank(latest[f["taskId"]]), f["taskId"]))
    return findings


def audit_report(findings):
    counts = {kind: 0 for kind in AUDIT_KINDS}
    for finding in findings:
        counts[finding["kind"]] += 1
    return {"total": len(findings), "counts": counts, "findings": findings}


def infer_engine(record):
    """claude / codex from a legacy row's engine / runtime / provider / model fields, else None (never guessed)."""
    for key in ("engine", "runtime", "provider"):
        value = str(record.get(key) or "").strip().lower()
        if value in ENGINES:
            return value
    model = str(record.get("modelActual") or record.get("model") or "").lower()
    if re.search(r"claude|opus|sonnet|haiku|fable", model):
        return "claude"
    if re.search(r"gpt|codex|^o\d", model):
        return "codex"
    return None


def migration_rows(rows, now=None):
    """One backfill row per legacy task (no createdAt / createdBy on any row and no earlier migrate row).

    Every value is derived from the task's own rows: createdAt (first row's startedAt / updatedAt / at), title (task
    text, trimmed), lane (taskId prefix), actor {role: last agent, engine when inferable} and, for a completed task,
    completedBy = that actor. createdBy and priority are never invented — audit lists the open ones for the owner.
    The row has no status, so it never changes the task's state."""
    now = now or now_utc()
    by_task = {}
    for row in rows:
        by_task.setdefault(row["taskId"], []).append(row)
    out = []
    for task_id, task_rows in by_task.items():
        if any(r.get("createdAt") or r.get("createdBy") or r.get("event") == "migrate" for r in task_rows):
            continue
        merged = merge_latest(task_rows)[task_id]
        row = {"taskId": task_id, "event": "migrate", "auto": True, "migratedFrom": "v1"}
        first = task_rows[0]
        for key in ("startedAt", "updatedAt", "at"):
            value = first.get(key)
            if isinstance(value, str) and DATE_ONLY_RE.match(value.strip()):
                value = value.strip() + "T00:00:00Z"  # a date-only legacy value → midnight UTC
            try:
                row["createdAt"] = utc_timestamp(value, key)
                break
            except ValueError:
                continue
        text = task_title({key: merged.get(key) for key in ("task", "goal")})
        if text and not merged.get("title"):
            row["title"] = text if len(text) <= 120 else text[:119].rstrip() + "…"
        # no `lane`: the lane is derived from the taskId at read time; only an explicit lane is ever stored
        engine = None
        for candidate in [merged] + list(reversed(task_rows)):
            engine = infer_engine(candidate)
            if engine:
                break
        agent = merged.get("agent")
        if isinstance(agent, str) and agent.strip():
            actor = {"role": agent.strip()[:64], **({"engine": engine} if engine else {})}
            row["actor"] = actor
            # completedBy only with real evidence of who worked: Angpao's own row with no engine proves nothing
            if merged.get("status") == "completed" and not merged.get("completedBy") and not (actor["role"] == "angpao" and not engine):
                row["completedBy"] = dict(actor)
        row["summary"] = "backfill of a task logged before task log v2"
        row["at"] = now
        out.append(row)
    return out


def is_backfill_line(raw):
    try:
        row = json.loads(raw)
    except (ValueError, TypeError):
        return False
    return isinstance(row, dict) and row.get("event") == "migrate" and row.get("migratedFrom") == "v1" and row.get("auto") is True


def undo_backfill(path, since_offset):
    """Remove the backfill rows written after byte `since_offset` without ever moving another row.

    Under the log lock (writers through this script wait), each backfill line is overwritten IN PLACE with spaces (a
    blank line every reader skips); rows that anyone appended meanwhile — even an unlocked O_APPEND writer — are never
    touched, because nothing is truncated or re-written around them. Only when everything after the offset is blank and
    the file has not grown since it was read is it truncated back to the offset, so an upgrade rolled back with no
    concurrent writer leaves the exact pre-upgrade bytes. Returns the number of rows removed."""
    with open_log("r+b", path) as log:
        lock_log(log, exclusive=True)
        data = bytearray(log.read())
        if since_offset < 0 or since_offset > len(data):
            raise ValueError(f"offset {since_offset} is outside the task log ({len(data)} bytes)")
        removed = 0
        position = since_offset
        for line in bytes(data[since_offset:]).split(b"\n"):
            if line.strip() and is_backfill_line(line.decode("utf-8", "replace")):
                log.seek(position)
                log.write(b" " * len(line))
                data[position:position + len(line)] = b" " * len(line)
                removed += 1
            position += len(line) + 1
        log.flush()
        if removed and not bytes(data[since_offset:]).strip() and os.fstat(log.fileno()).st_size == len(data):
            log.truncate(since_offset)
    return removed


def migrate(path=None, dry_run=False):
    """Append the backfill rows under the log lock. Returns the rows (written unless dry_run). Idempotent."""
    path = path or LOG_PATH
    if not path.exists():
        return []
    with open_log("rb" if dry_run else "a+b", path) as log:
        lock_log(log, exclusive=not dry_run)
        rows = read_rows(log)
        backfill = migration_rows(rows)
        if backfill and not dry_run:
            write_lines(log, [json_line(row) for row in backfill])
    return backfill


def read_rows_at(path=None):
    path = path or LOG_PATH
    if not path.exists():
        return []
    with open_log("rb", path) as log:
        lock_log(log, exclusive=False)
        return read_rows(log)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    writer = commands.add_parser("append", help="append one task update and print the stored row")
    writer.add_argument("record", help="a JSON object, or - to read one object from UTF-8 stdin")
    events = commands.add_parser("event", help="append one automatic event (assign / agent_result / handover) to an existing task")
    events.add_argument("record", help="a JSON object, or - to read one object from UTF-8 stdin")
    events.add_argument("--no-handover", action="store_true", help="do not add a handover row before an assign")
    reader = commands.add_parser("latest", help="print the merged latest state per taskId as JSONL")
    reader.add_argument("--open", action="store_true", help="show pending, in_progress and blocked tasks")
    commands.add_parser("check", help="validate all JSONL rows, accepting legacy partial updates")
    migrator = commands.add_parser("migrate", help="append one derived backfill row per legacy (pre-v2) task; idempotent, append-only")
    migrator.add_argument("--dry-run", action="store_true", help="count and show the rows without writing")
    migrator.add_argument("--json", action="store_true", help="print one JSON object {count, dryRun, taskIds}")
    migrator.add_argument("--rows", action="store_true", help="with --dry-run: print the backfill rows as JSONL (aw upgrade appends them itself)")
    migrator.add_argument("--log", help="another task log (aw upgrade passes the workspace log)")
    migrator.add_argument("--undo-since", type=int, metavar="OFFSET", help="remove the backfill rows after this byte offset (aw upgrade rollback); keeps every other row")
    ingest = commands.add_parser("ingest-codex", help="replay recent Codex rollouts: spawn_agent with Task: [taskId] → assign / agent_result events")
    ingest.add_argument("--rollout", help="one rollout file (a child rollout replays its parent)")
    ingest.add_argument("--days", type=float, default=2, help="rollouts changed in the last N days (2)")
    ingest.add_argument("--any-cwd", action="store_true", help="also sessions whose cwd is outside this workflow root")
    finder = commands.add_parser("find", help="search open and recent tasks by id / title / task / lastAction (task intake)")
    finder.add_argument("text", help="words to look for (case-insensitive)")
    finder.add_argument("--all", action="store_true", help="also search tasks closed more than --recent-days ago")
    finder.add_argument("--recent-days", type=int, default=30, help="closed tasks updated within this many days count as recent (30)")
    finder.add_argument("--limit", type=int, default=20)
    auditor = commands.add_parser("audit", help="report log drift: stale / missing priority, createdBy, completedBy / open owner questions; exits 0")
    auditor.add_argument("--json", action="store_true", help="print one JSON object {total, counts, findings}")
    auditor.add_argument("--stale-days", type=int, default=STALE_DAYS, help=f"open tasks with no row for this many days are stale ({STALE_DAYS})")
    args = parser.parse_args()

    if args.command == "audit":
        # Used by session-start and the re-anchor hooks: never fails, a broken log is a finding.
        try:
            findings = audit_rows(read_rows_at(), stale_days=max(1, args.stale_days))
        except (OSError, ValueError) as exc:
            findings = [{"kind": "log_error", "taskId": "-", "detail": str(exc)[:200]}]
        report = audit_report([f for f in findings if f["kind"] in AUDIT_KINDS])
        if findings and findings[0]["kind"] == "log_error":
            report["error"] = findings[0]["detail"]
        if args.json:
            sys.stdout.buffer.write(json_line(report).encode("utf-8") + b"\n")
        elif report.get("error"):
            print(f"audit: cannot read the task log: {report['error']}")
        elif not findings:
            print("audit: OK — no findings")
        else:
            print(f"audit: {len(findings)} finding(s) — " + ", ".join(f"{kind} {count}" for kind, count in report["counts"].items() if count))
            sys.stdout.flush()
            for finding in findings:
                sys.stdout.buffer.write(f"{finding['kind']}\t{finding['taskId']}\t{finding['detail']}\n".encode("utf-8"))
        return 0

    try:
        if args.command in ("append", "event"):
            raw = sys.stdin.buffer.read().decode("utf-8") if args.record == "-" else args.record
            if args.command == "append":
                warnings = []
                lines = [append(raw, warnings)]
                for warning in warnings:
                    print(f"task_log: warning: {warning}", file=sys.stderr)
            else:
                lines = append_event(raw, detect_handover=not args.no_handover)
            for line in lines:
                sys.stdout.buffer.write(line.encode("utf-8") + b"\n")
        elif args.command == "migrate":
            log_path = Path(args.log).resolve() if args.log else LOG_PATH
            if args.undo_since is not None:
                removed = undo_backfill(log_path, args.undo_since) if log_path.exists() else 0
                print(json.dumps({"removed": removed}) if args.json else f"migrate: removed {removed} backfill row(s)")
                return 0
            offset = log_path.stat().st_size if log_path.exists() else 0
            backfill = migrate(path=log_path, dry_run=args.dry_run)
            if args.rows and args.dry_run:
                for row in backfill:
                    sys.stdout.buffer.write(json_line(row).encode("utf-8") + b"\n")
            elif args.json:
                sys.stdout.buffer.write(json_line({"count": len(backfill), "dryRun": args.dry_run, "offset": offset, "taskIds": [r["taskId"] for r in backfill]}).encode("utf-8") + b"\n")
            else:
                verb = "would append" if args.dry_run else "appended"
                print(f"migrate: {verb} {len(backfill)} backfill row(s)" + (f" for {', '.join(r['taskId'] for r in backfill[:20])}{' …' if len(backfill) > 20 else ''}" if backfill else " — log already v2"))
        elif args.command == "ingest-codex":
            sys.path.insert(0, str(Path(__file__).resolve().parent))
            import codex_tasklog

            if args.rollout:
                lines = codex_tasklog.ingest_rollout(args.rollout, log_path=LOG_PATH)
            else:
                lines = codex_tasklog.ingest_recent(LOG_PATH.parents[1], log_path=LOG_PATH, days=max(0.01, args.days), any_cwd=args.any_cwd)
            print(f"ingest-codex: {len(lines)} event row(s) written")
        elif args.command == "find":
            for item in find_tasks(read_rows_at(), args.text, include_all=args.all, recent_days=max(0, args.recent_days), limit=max(1, args.limit)):
                sys.stdout.buffer.write(json_line(item).encode("utf-8") + b"\n")
        else:
            with open_log("rb") as log:
                lock_log(log, exclusive=False)
                latest, count = read_latest(log)
            if args.command == "check":
                print(f"OK: {count} row(s), {len(latest)} task(s)")
                legacy = sorted(task_id for task_id, record in latest.items() if "createdBy" not in record)
                if legacy:
                    # Info only: rows written before task log v2 have no createdBy; old logs never fail.
                    print(f"info: {len(legacy)} legacy task(s) without createdBy: {', '.join(legacy[:20])}{' …' if len(legacy) > 20 else ''}")
            else:
                for record in latest.values():
                    if not args.open or record.get("status") in OPEN_STATUSES:
                        sys.stdout.buffer.write(json_line(record).encode("utf-8") + b"\n")
    except UnknownTask as exc:
        print(f"task_log: {exc}", file=sys.stderr)
        return 3
    except (OSError, ValueError, NotImplementedError) as exc:  # NotImplementedError: Path.glob on odd CODEX_HOME paths
        print(f"task_log: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

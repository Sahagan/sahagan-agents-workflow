#!/usr/bin/env python3
"""Codex `spawn_agent` → task-log events (assign / agent_result / handover), without the Virtual Office.

Codex has no Agent-tool description to carry a taskId, so Angpao starts the spawn_agent message with
`Task: [<taskId>] …` (or `[<taskId>] …` on its first line). This module replays a Codex rollout
($CODEX_HOME/sessions/**/rollout-*.jsonl, verified on codex-cli 0.172.0):

  parent  response_item function_call {name: spawn_agent, call_id, arguments: {message, task_name, agent_type?, model?,
          reasoning_effort?}}  →  function_call_output {call_id, output: {"task_name": "/root/<name>"}}
  child   session_meta.payload.source.subagent.thread_spawn {parent_thread_id, agent_path: "/root/<name>"};
          event_msg task_complete {duration_ms} | turn_aborted  →  the child's run ended

and appends, for every taskId that Angpao already created: `assign` {actor: {role, engine: codex, model?, effort?,
runId: codex-<call_id>}} at the call's time (a `handover` first when another role/engine held the unfinished task) and
`agent_result` {exitCode 0 | 130, durationMs} when the child's turn ended. Re-running writes nothing new (one event per
runId). Callers: the Codex hooks (scripts/workflow_hook.py on SessionStart / UserPromptSubmit / SubagentStart /
SubagentStop / Stop), `task_log.py ingest-codex` (session-start / session-end, any time) — so it works whether or not the
office runs. spawn_agent calls made from inside a code-mode `exec` script are not in the rollout as function calls and
are not seen; Angpao records those with `append` (dispatch_result / handover) as before.
"""

import json
import os
from pathlib import Path
import re
import time

import task_log

TASK_ID = r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}"
PREFIX_RE = re.compile(rf"^\s*\[({TASK_ID})\]")
TASK_LINE_RE = re.compile(r"^\s*Task(?:-Id)?\s*:\s*", re.IGNORECASE)
MAX_META_BYTES = 4 * 1024 * 1024


def task_id_of_message(message):
    """`[ID] …` on the first non-empty line, else a `Task: [ID] …` / `Task-Id: ID` line among the first five lines."""
    lines = [line for line in str(message or "")[:2000].split("\n") if line.strip()]
    if not lines:
        return None
    first = PREFIX_RE.match(lines[0])
    if first:
        return first.group(1)
    for line in lines[:5]:
        if TASK_LINE_RE.match(line):
            rest = TASK_LINE_RE.sub("", line, count=1)
            bracket = PREFIX_RE.match(rest)
            if bracket:
                return bracket.group(1)
            if re.match(r"^\s*Task-Id\s*:", line, re.IGNORECASE) and re.fullmatch(TASK_ID, rest.strip()):
                return rest.strip()
    return None


def role_of_spawn(args):
    for key in ("agent_type", "task_name", "role"):
        value = args.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip().split("/")[-1].strip().lower()[:64] or None
    return None


def codex_home(environ=None):
    env = os.environ if environ is None else environ
    return Path(env.get("CODEX_HOME") or Path.home() / ".codex")


def read_meta(path):
    """The session_meta payload of a rollout (its first line), or None."""
    try:
        with open(path, "rb") as handle:
            line = handle.readline(MAX_META_BYTES)
        record = json.loads(line.decode("utf-8", "replace"))
    except (OSError, ValueError):
        return None
    if not isinstance(record, dict) or record.get("type") != "session_meta" or not isinstance(record.get("payload"), dict):
        return None
    return record["payload"]


def spawn_info(meta):
    source = meta.get("source") if isinstance(meta, dict) else None
    spawn = source.get("subagent", {}).get("thread_spawn") if isinstance(source, dict) and isinstance(source.get("subagent"), dict) else None
    return spawn if isinstance(spawn, dict) else None


def iter_records(path):
    try:
        with open(path, "rb") as handle:
            for raw in handle:
                try:
                    record = json.loads(raw.decode("utf-8", "replace"))
                except ValueError:
                    continue
                if isinstance(record, dict):
                    yield record
    except OSError:
        return


def json_of(value):
    if isinstance(value, dict):
        return value
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
            return parsed if isinstance(parsed, dict) else {}
        except ValueError:
            return {}
    return {}


def parent_calls(path):
    """spawn_agent calls of one rollout that name a taskId: [{callId, taskId, role, model, effort, at, agentPath}]."""
    calls, order = {}, []
    for record in iter_records(path):
        payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
        if record.get("type") != "response_item":
            continue
        if payload.get("type") == "function_call" and payload.get("name") == "spawn_agent" and isinstance(payload.get("call_id"), str):
            args = json_of(payload.get("arguments"))
            task_id = task_id_of_message(args.get("message") or args.get("prompt"))
            if not task_id:
                continue
            call = {"callId": payload["call_id"], "taskId": task_id, "role": role_of_spawn(args) or "codex-helper",
                    "model": args.get("model") if isinstance(args.get("model"), str) else None,
                    "effort": args.get("reasoning_effort") if isinstance(args.get("reasoning_effort"), str) else None,
                    "at": record.get("timestamp"), "agentPath": None}
            calls[payload["call_id"]] = call
            order.append(call)
        elif payload.get("type") == "function_call_output" and payload.get("call_id") in calls:
            output = json_of(payload.get("output"))
            for key in ("task_name", "agent_path", "agent_id", "thread_id"):
                if isinstance(output.get(key), str) and output[key].strip():
                    calls[payload["call_id"]]["agentPath"] = output[key].strip()
                    break
    return order


def child_result(path):
    """(at, exitCode, durationMs) of the child's last finished turn, or None while it is still running."""
    result = None
    for record in iter_records(path):
        payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
        if record.get("type") != "event_msg":
            continue
        if payload.get("type") == "task_complete":
            duration = payload.get("duration_ms")
            result = (record.get("timestamp"), 0, duration if isinstance(duration, int) and not isinstance(duration, bool) and duration >= 0 else None)
        elif payload.get("type") == "turn_aborted":
            result = (record.get("timestamp"), 130, None)
    return result


def candidate_dirs(rollout, sessions, days=3):
    """The rollout's day folder plus the following days (children start after their parent), newest last."""
    out = [rollout.parent]
    try:
        stamp = time.strptime("/".join(rollout.parent.parts[-3:]), "%Y/%m/%d")
        start = time.mktime(stamp)
        for offset in range(1, days + 1):
            day = time.strftime("%Y/%m/%d", time.localtime(start + offset * 86400))
            if (sessions / day).is_dir():
                out.append(sessions / day)
    except ValueError:
        pass
    return out


def find_children(rollout, thread_id, sessions):
    """agent_path → [child rollout paths] for one parent thread (oldest first)."""
    children = {}
    for folder in candidate_dirs(rollout, sessions):
        for path in sorted(folder.glob("rollout-*.jsonl")):
            if path == rollout:
                continue
            spawn = spawn_info(read_meta(path))
            if spawn and spawn.get("parent_thread_id") == thread_id and isinstance(spawn.get("agent_path"), str):
                children.setdefault(spawn["agent_path"], []).append(path)
    return children


def find_rollout(thread_id, sessions, near=None):
    folders = candidate_dirs(near, sessions) if near else []
    for folder in folders + [sessions]:
        for path in (folder.glob(f"rollout-*{thread_id}.jsonl") if folder != sessions else folder.glob(f"**/rollout-*{thread_id}.jsonl")):
            return path
    return None


def ingest_rollout(rollout, log_path=None, sessions=None, environ=None):
    """Replay one Codex rollout (a child rollout replays its parent). Returns the task-log lines written."""
    rollout = Path(rollout)
    sessions = Path(sessions) if sessions else codex_home(environ) / "sessions"
    meta = read_meta(rollout)
    if not meta:
        return []
    spawn = spawn_info(meta)
    if spawn and isinstance(spawn.get("parent_thread_id"), str):
        parent = find_rollout(spawn["parent_thread_id"], sessions, near=rollout)
        if not parent:
            return []
        rollout, meta = parent, read_meta(parent) or {}
    calls = parent_calls(rollout)
    if not calls:
        return []
    thread_id = meta.get("id") or meta.get("session_id")
    children = find_children(rollout, thread_id, sessions) if thread_id else {}
    written = []
    for call in calls:
        actor = {"role": call["role"], "engine": "codex", "runId": f"codex-{call['callId']}"[:128]}
        if call["model"]:
            actor["model"] = call["model"]
        if call["effort"]:
            actor["effort"] = call["effort"]
        assign = {"taskId": call["taskId"], "event": "assign", "actor": actor, "summary": f"spawn_agent {call['role']}"}
        try:
            written += task_log.append_event(json.dumps(assign, ensure_ascii=False), path=log_path, environ=environ,
                                             at=valid_time(call["at"]), once_per_run=True)
        except ValueError:  # UnknownTask included: a taskId Angpao never created is not logged
            continue
        queue = children.get(call["agentPath"]) or []
        if not queue:
            continue
        child = queue.pop(0)
        result = child_result(child)
        if not result:
            continue
        at, exit_code, duration = result
        event = {"taskId": call["taskId"], "event": "agent_result", "actor": actor, "summary": "codex subagent finished" if exit_code == 0 else "codex subagent interrupted",
                 "result": {"exitCode": exit_code, **({"durationMs": duration} if duration is not None else {}), "status": "completed" if exit_code == 0 else "interrupted"}}
        try:
            written += task_log.append_event(json.dumps(event, ensure_ascii=False), path=log_path, environ=environ, at=valid_time(at), once_per_run=True)
        except ValueError:
            continue
    return written


def valid_time(value):
    try:
        return task_log.utc_timestamp(value, "at")
    except ValueError:
        return None


def within(path, root):
    try:
        Path(path).resolve().relative_to(Path(root).resolve())
        return True
    except (ValueError, OSError):
        return False


def ingest_recent(root, log_path=None, days=2, sessions=None, any_cwd=False, environ=None):
    """Replay every parent rollout changed in the last `days` days whose cwd is inside the workflow root (or any cwd)."""
    sessions = Path(sessions) if sessions else codex_home(environ) / "sessions"
    if not sessions.is_dir():
        return []
    cutoff = time.time() - days * 86400
    written = []
    for path in sorted(sessions.glob("*/*/*/rollout-*.jsonl")):
        try:
            if path.stat().st_mtime < cutoff:
                continue
        except OSError:
            continue
        meta = read_meta(path)
        if not meta or spawn_info(meta):
            continue
        if not any_cwd and not (isinstance(meta.get("cwd"), str) and within(meta["cwd"], root)):
            continue
        written += ingest_rollout(path, log_path=log_path, sessions=sessions, environ=environ)
    return written

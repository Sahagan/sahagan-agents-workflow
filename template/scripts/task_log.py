#!/usr/bin/env python3
"""Read and append the shared workflow's UTF-8 JSON Lines task log."""

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sys


LOG_PATH = Path(__file__).resolve().parents[1] / "projects" / "task-log.jsonl"
OPEN_STATUSES = ("pending", "in_progress", "blocked")
STATUSES = OPEN_STATUSES + ("completed", "failed")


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


def open_log(mode):
    # The Office allowlist grants this command access to the workspace log only.
    if LOG_PATH.parent.is_symlink() or LOG_PATH.is_symlink():
        raise ValueError("the projects directory and task log must not be symbolic links")
    return LOG_PATH.open(mode, buffering=0)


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


def read_latest(log):
    latest = {}
    count = 0
    for number, raw in enumerate(log.read().split(b"\n"), 1):
        if not raw.strip():
            continue
        try:
            record = parse_record(raw.decode("utf-8"))
        except ValueError as exc:
            raise ValueError(f"line {number}: {exc}") from exc
        task_id = record["taskId"]
        # Older entries may contain only the changed fields. Match Office's merge.
        latest.setdefault(task_id, {}).update(record)
        count += 1
    return latest, count


def utc_timestamp(value, key):
    if isinstance(value, str) and "T" in value:
        try:
            timestamp = datetime.fromisoformat(value[:-1] + "+00:00" if value.endswith("Z") else value)
            if timestamp.utcoffset() is not None:
                return timestamp.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
        except (ValueError, OverflowError):
            pass
    raise ValueError(f"{key} must be an ISO-8601 timestamp with a timezone")


def build_snapshot(previous, changes):
    record = {**previous, **changes}
    for key in ("agent", "task"):
        require_text(record, key)
    for key in ("files", "blockers"):
        if key in record and (
            not isinstance(record[key], list) or any(not isinstance(value, str) for value in record[key])
        ):
            raise ValueError(f"{key} must be an array of strings")
    for key in ("event", "lastAction", "verificationGate"):
        if key in record:
            require_text(record, key)
    if "qaApproved" in record and not isinstance(record["qaApproved"], bool):
        raise ValueError("qaApproved must be a boolean")
    if "files" in record:
        record["files"] = [file.replace("\\", "/") for file in record["files"]]

    status = record["status"]
    now = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    record["updatedAt"] = now
    if previous.get("status") in ("completed", "failed") and status in OPEN_STATUSES:
        # A reopened task needs its own QA verdict.
        record["verificationGate"] = changes.get("verificationGate", "pending")
        record["qaApproved"] = changes.get("qaApproved", False)
    if record.get("startedAt") is None and status != "pending":
        record["startedAt"] = now
    if status == "completed":
        record["completedAt"] = record.get("completedAt") or now
    else:
        record["completedAt"] = None
    for key in ("startedAt", "completedAt"):
        if record.get(key) is not None:
            record[key] = utc_timestamp(record[key], key)
    return record


def json_line(record):
    return json.dumps(record, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def append(raw):
    changes = parse_record(raw)
    if "status" not in changes:
        raise ValueError("status is required")
    for key in ("startedAt", "completedAt"):
        if changes.get(key) is not None:
            utc_timestamp(changes[key], key)

    LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    with open_log("a+b") as log:
        lock_log(log, exclusive=True)
        latest, _ = read_latest(log)
        row = json_line(build_snapshot(latest.get(changes["taskId"], {}), changes))
        end = log.seek(0, 2)
        separator = b""
        if end:
            log.seek(-1, 2)
            if log.read(1) != b"\n":
                separator = b"\n"
        data = separator + row.encode("utf-8") + b"\n"
        try:
            if log.write(data) != len(data):
                raise OSError("short write")
        except BaseException:
            log.truncate(end)
            raise
    return row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    writer = commands.add_parser("append", help="append one task update and print the stored row")
    writer.add_argument("record", help="a JSON object, or - to read one object from UTF-8 stdin")
    reader = commands.add_parser("latest", help="print the merged latest state per taskId as JSONL")
    reader.add_argument("--open", action="store_true", help="show pending, in_progress and blocked tasks")
    commands.add_parser("check", help="validate all JSONL rows, accepting legacy partial updates")
    args = parser.parse_args()

    try:
        if args.command == "append":
            raw = sys.stdin.buffer.read().decode("utf-8") if args.record == "-" else args.record
            sys.stdout.buffer.write(append(raw).encode("utf-8") + b"\n")
        else:
            with open_log("rb") as log:
                lock_log(log, exclusive=False)
                latest, count = read_latest(log)
            if args.command == "check":
                print(f"OK: {count} row(s), {len(latest)} task(s)")
            else:
                for record in latest.values():
                    if not args.open or record.get("status") in OPEN_STATUSES:
                        sys.stdout.buffer.write(json_line(record).encode("utf-8") + b"\n")
    except (OSError, ValueError) as exc:
        print(f"task_log: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

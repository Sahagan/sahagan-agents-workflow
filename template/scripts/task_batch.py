#!/usr/bin/env python3
"""Batch queue: lets the orchestrator (Codex or Claude) run a bulk owner order ("finish all 99 in_progress tasks") to the end.

Why: a model drifts into a final answer after a wave of workers (Codex: ~5 tasks; Claude: when no child is pending) and the
owner has to type "continue". The queue lives on disk, outside the context, so compaction cannot lose it, and a Stop hook
(scripts/workflow_hook.py → `stop_guard` here) refuses to let the turn end while this session's batch still has work.

  python3 scripts/task_log.py batch start (--status in_progress[,pending,blocked] | --ids ID ...) [--wave 5] [--session ID]
  python3 scripts/task_log.py batch next                      the current wave (same wave until every item in it is recorded)
  python3 scripts/task_log.py batch record --task-id X --outcome completed --evidence "<what proves it>"
  python3 scripts/task_log.py batch status | stop | resume | list
  python3 scripts/task_log.py batch adopt [--batch B]         the NEW session takes the batch over (token limit → other runtime, /clear, crash)

State: .aw/state/batches/<batchId>.json (gitignored: frozen ordered task ids, the claimed wave, the guard counters). Progress is
NEVER stored there: it is read from the task log, from the snapshot rows `batch record` writes (field `batch: {id, evidence,
verifiedBy}`) — assign / agent_result rows never count (a worker finishing is not a verified result), and a crash or compaction
loses nothing. Every mutation runs under the task log's exclusive lock (the one `append` uses), so two sessions cannot both
claim a task. A task claimed by another ACTIVE batch is skipped and reported.
"""

from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sys

import task_log

BATCH_REL = Path(".aw") / "state" / "batches"
ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")
SESSION_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
OUTCOMES = ("completed", "blocked", "failed", "in_progress", "pending")
WAVE_DEFAULT = 5
WAVE_MAX = 50
MAX_STALLS = 3          # blocks in a row, with no new recorded item, before the guard pauses the batch and lets the turn end
MIN_EVIDENCE = 8        # characters: "ok" / "done" prove nothing
OFF_VALUES = ("0", "off", "false", "no")
LIST_MAX = 3
RUNTIMES = ("claude", "codex")
FOREIGN_DAYS = 14


class BatchError(ValueError):
    """A user-facing problem (printed as `task_log: …`, exit 1)."""


# ---- state files -----------------------------------------------------------------------------------------------------
def batches_dir(root):
    return Path(root) / BATCH_REL


def batch_path(root, batch_id):
    if not ID_RE.match(str(batch_id or "")):
        raise BatchError(f"invalid batch id {batch_id!r}")
    return batches_dir(root) / f"{batch_id}.json"


def load_batch(path):
    """The batch dict (with `_path`), or None when the file is unreadable / not a batch (fail soft)."""
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or not ID_RE.match(str(data.get("id") or "")) or not isinstance(data.get("items"), list):
        return None
    data["_path"] = str(path)
    return data


def list_batches(root):
    folder = batches_dir(root)
    try:
        names = sorted(name for name in os.listdir(folder) if name.endswith(".json"))
    except OSError:
        return []
    return [batch for batch in (load_batch(folder / name) for name in names) if batch]


def save_batch(root, batch):
    path = batch_path(root, batch["id"])
    path.parent.mkdir(parents=True, exist_ok=True)
    data = {key: value for key, value in batch.items() if not key.startswith("_")}
    tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def locked_rows(root, fn):
    """fn(rows, latest) under the task log's exclusive lock (the log is created empty when missing)."""
    path = Path(root) / "projects" / "task-log.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    with task_log.open_log("a+b", path) as log:
        task_log.lock_log(log, exclusive=True)
        rows = task_log.read_rows(log)
        return fn(log, rows, task_log.merge_latest(rows))


# ---- session binding -------------------------------------------------------------------------------------------------
def resolve_session(session=None, runtime=None, environ=None):
    """(runtime, session id): --session, else the runtime's own thread / session id. Never guessed: an error when unknown."""
    env = os.environ if environ is None else environ
    runtime = runtime if runtime in RUNTIMES else None
    if session:
        session = str(session).strip()
        if not SESSION_RE.match(session):
            raise BatchError("--session must be 1–128 characters of letters, digits and _ . : -")
        return runtime or task_log.detect_engine(env) or "unknown", session
    engine = runtime or task_log.detect_engine(env)
    own = ""
    if engine == "codex":
        own = str(env.get("CODEX_THREAD_ID") or "").strip()
    elif engine == "claude":
        own = str(env.get("CLAUDE_CODE_SESSION_ID") or "").strip()
    if own and SESSION_RE.match(own):
        return engine, own
    raise BatchError("cannot tell which session this is (no CODEX_THREAD_ID / CLAUDE_CODE_SESSION_ID in the environment) — pass --session <id>; the id is never guessed")


def bound_to(batch, runtime, session):
    if str(batch.get("session")) != str(session):
        return False
    own = batch.get("runtime")
    return own not in RUNTIMES or runtime not in RUNTIMES or own == runtime


# ---- progress (always from the task log) -----------------------------------------------------------------------------
def recorded_rows(rows, batch):
    """taskId → the latest row of this batch for that task (re-recording overwrites), for the batch's own items only."""
    items = set(batch["items"])
    out = {}
    for row in rows:
        mark = row.get("batch")
        if isinstance(mark, dict) and mark.get("id") == batch["id"] and row.get("taskId") in items:
            out[row["taskId"]] = row
    return out


def is_active(batch):
    return batch.get("status") == "active" and not batch.get("paused")


def recorded_elsewhere(rows, batch, done):
    """taskId → batch id for items of this batch whose LATEST snapshot is a batch record of ANOTHER batch (someone else just handled it)."""
    items = set(batch["items"]) - set(done)
    last = {}
    for row in rows:
        if "status" in row and row.get("taskId") in items:
            mark = row.get("batch")
            last[row["taskId"]] = mark.get("id") if isinstance(mark, dict) else None
    return {task_id: other for task_id, other in last.items() if other and other != batch["id"]}


def other_claims(root, batch, rows):
    """taskId → batch id for what this batch must skip: unrecorded claimed items of every OTHER active (not paused / stopped / done)
    batch, and items whose latest row is another batch's record."""
    claimed = dict(recorded_elsewhere(rows, batch, recorded_rows(rows, batch)))
    for other in list_batches(root):
        if other["id"] == batch["id"] or not is_active(other):
            continue
        done = recorded_rows(rows, other)
        for task_id in other.get("claims") or []:
            if task_id not in done:
                claimed.setdefault(task_id, other["id"])
    return claimed


def progress(batch, rows, latest, claimed_elsewhere=None):
    done = recorded_rows(rows, batch)
    counts = {"completed": 0, "blocked": 0, "failed": 0, "unchanged": 0}
    for row in done.values():
        status = row.get("status")
        counts[status if status in counts else "unchanged"] += 1
    unrecorded = [task_id for task_id in batch["items"] if task_id not in done]
    waiting = {task_id: owner for task_id, owner in (claimed_elsewhere or {}).items() if task_id in set(unrecorded)}
    actionable = [task_id for task_id in unrecorded if task_id not in waiting]
    return {"total": len(batch["items"]), "recorded": len(done), **counts, "notProcessed": len(unrecorded), "unrecorded": unrecorded,
            "waitingOnOthers": waiting, "actionable": actionable}


def current_wave(batch, done):
    return [task_id for task_id in batch.get("claims") or [] if task_id not in done]


def settle_done(root, batch, prog):
    """Persist `done` once every item is recorded (idempotent)."""
    if not prog["notProcessed"] and batch.get("status") == "active":
        batch["status"] = "done"
        batch["doneAt"] = task_log.now_utc()
        batch["paused"] = None
        save_batch(root, batch)


# ---- selection / display ---------------------------------------------------------------------------------------------
def order_ids(rows, latest, ids):
    """P0 → P3 (none last), then the task with the OLDEST last activity first, then taskId."""
    activity = task_log.last_activity(rows)
    epoch = datetime(1970, 1, 1, tzinfo=timezone.utc)
    return sorted(dict.fromkeys(ids), key=lambda tid: (task_log.priority_rank(latest[tid]), activity.get(tid) or epoch, tid))


def item_line(task_id, latest, rows_by_task=None):
    record = latest.get(task_id) or {}
    parts = [task_id, record.get("priority") or "—", record.get("status") or "—", task_log.clip_text(task_log.task_title(record), 70)]
    if record.get("acceptance"):
        parts.append("acc: " + task_log.clip_text(record["acceptance"], 90))
    if record.get("lastAction"):
        parts.append("last: " + task_log.clip_text(record["lastAction"], 70))
    return " · ".join(parts)


def new_batch_id(now=None):
    stamp = (now or datetime.now(timezone.utc)).strftime("%Y%m%d")
    return f"BATCH-{stamp}-{secrets.token_hex(2)}"


def pick_batch(root, batch_id, session_args, runtime_arg=None, environ=None, states=("active", "paused", "stopped")):
    """The batch named by --batch, else the one bound to this session that is not done (one expected); never a guess."""
    if batch_id:
        batch = load_batch(batch_path(root, batch_id))
        if not batch:
            raise BatchError(f"unknown batch {batch_id}")
        return batch
    runtime, session = resolve_session(session_args, runtime_arg, environ)
    every = [b for b in list_batches(root) if bound_to(b, runtime, session)]
    mine = [b for b in every if b.get("status") != "done"]
    if not mine and every:  # all done: the newest one, so `status` / `next` still report the summary
        mine = [max(every, key=lambda b: str(b.get("createdAt")))]
    live = [b for b in mine if b.get("status") == "active"] or mine
    if not live:
        raise BatchError("no open batch for this session — `batch start …` first, or pass --batch <id> (`batch list`)")
    if len(live) > 1:
        raise BatchError("several open batches for this session: " + ", ".join(b["id"] for b in live) + " — pass --batch")
    return live[0]


def batch_last_activity(batch, rows):
    """The newest of: a record of this batch, its creation, its last adopt (a datetime, or None)."""
    stamps = [task_log.parse_time(r.get("at")) for r in recorded_rows(rows, batch).values()]
    stamps += [task_log.parse_time(batch.get("createdAt")), task_log.parse_time((batch.get("adopts") or [{}])[-1].get("at"))]
    return max((t for t in stamps if t), default=None)


# ---- commands --------------------------------------------------------------------------------------------------------
def cmd_start(root, args, environ=None):
    runtime, session = resolve_session(args.session, getattr(args, "runtime", None), environ)
    wave = args.wave if args.wave is not None else WAVE_DEFAULT
    if not 1 <= wave <= WAVE_MAX:
        raise BatchError(f"--wave must be 1–{WAVE_MAX}")
    if args.ids:
        wanted = list(dict.fromkeys(part for raw in args.ids for part in raw.replace(",", " ").split()))  # `--ids A B` and `--ids A,B`
    else:
        statuses = [s.strip() for s in str(args.status).split(",") if s.strip()]
        bad = [s for s in statuses if s not in task_log.STATUSES]
        if not statuses or bad:
            raise BatchError(f"--status must be a comma list of {', '.join(task_log.STATUSES)}")
        wanted = None

    warnings = []

    def work(log, rows, latest):
        if wanted is not None:
            missing = [tid for tid in wanted if tid not in latest]
            if missing:
                raise BatchError("not in the task log: " + ", ".join(missing[:10]) + (" …" if len(missing) > 10 else ""))
            ids = wanted
        else:
            ids = [tid for tid, record in latest.items() if record.get("status") in statuses]
        if not ids:
            raise BatchError("no task matches — nothing to batch")
        for existing in list_batches(root):
            if bound_to(existing, runtime, session) and existing.get("status") in ("active",):
                done = progress(existing, rows, latest)
                settle_done(root, existing, done)
                if existing.get("status") == "active":
                    raise BatchError(f"this session already has the open batch {existing['id']} ({done['notProcessed']} left) — finish it or `batch stop --batch {existing['id']}`")
        ordered = order_ids(rows, latest, ids)
        chosen = set(ordered)
        for other in list_batches(root):
            if not is_active(other) or bound_to(other, runtime, session):
                continue
            held = [tid for tid in other.get("claims") or [] if tid in chosen and tid not in recorded_rows(rows, other)]
            if held:
                last = batch_last_activity(other, rows)
                idle = f"{max(0, int((datetime.now(timezone.utc) - last).total_seconds() // 60))} min" if last else "?"
                warnings.append(f"{len(held)} selected item(s) are claimed by the active batch {other['id']} (owner {other.get('runtime')}:{str(other.get('session'))[:8]}, idle {idle}; e.g. {', '.join(held[:3])}) "
                                f"— they will be skipped here; if that session is gone, `batch adopt --batch {other['id']}` it or `batch stop --batch {other['id']}`")
        batch = {"id": new_batch_id(), "runtime": runtime, "session": session, "title": (args.title or "").strip()[:120] or None,
                 "wave": wave, "status": "active", "paused": None, "createdAt": task_log.now_utc(), "items": ordered, "claims": [], "waves": 0,
                 "guard": {"last": 0, "stalls": 0, "blocks": 0}}
        save_batch(root, batch)
        return batch, latest

    batch, latest = locked_rows(root, lambda log, rows, latest: work(log, rows, latest))
    by_priority = {}
    for task_id in batch["items"]:
        key = latest[task_id].get("priority") or "—"
        by_priority[key] = by_priority.get(key, 0) + 1
    detail = {"id": batch["id"], "runtime": runtime, "session": session, "total": len(batch["items"]), "wave": wave, "byPriority": by_priority, "warnings": warnings}
    if args.json:
        return json.dumps(detail, ensure_ascii=False, separators=(",", ":"))
    spread = " ".join(f"{k}:{v}" for k, v in sorted(by_priority.items()))
    notes = "".join(f"\nwarning: {w}" for w in warnings)
    return f"batch {batch['id']} started · {len(batch['items'])} task(s) · wave {wave} · {spread}{notes}\nnext: python3 scripts/task_log.py batch next"


def cmd_next(root, args, environ=None):
    def work(log, rows, latest):
        batch = pick_batch(root, args.batch, args.session, getattr(args, "runtime", None), environ)
        done = recorded_rows(rows, batch)
        claimed = other_claims(root, batch, rows)
        prog = progress(batch, rows, latest, claimed)
        if batch.get("status") == "stopped":
            raise BatchError(f"batch {batch['id']} is stopped — `batch resume --batch {batch['id']}` to continue")
        if batch.get("paused"):
            raise BatchError(f"batch {batch['id']} is paused ({batch['paused']}) — look at `batch status`, then `batch resume --batch {batch['id']}`")
        if batch.get("status") == "done" or not prog["notProcessed"]:
            settle_done(root, batch, prog)
            return batch, prog, [], [], False, []
        wave = current_wave(batch, done)
        fresh = False
        if not wave:
            wave = prog["actionable"][: batch.get("wave") or WAVE_DEFAULT]
            if wave:
                batch["claims"] = wave
                batch["waves"] = int(batch.get("waves") or 0) + 1
                save_batch(root, batch)
                fresh = True
        recheck = [tid for tid in wave if tid in set(batch.get("recheck") or [])]
        lines = [("[re-check] " if tid in recheck else "") + item_line(tid, latest) for tid in wave]
        for tid in recheck:
            lines.extend("    " + hint for hint in child_hints(root, tid, rows))
        return batch, prog, wave, lines, fresh, recheck

    batch, prog, wave, lines, fresh, recheck = locked_rows(root, work)
    skipped = prog["waitingOnOthers"]
    if args.json:
        return json.dumps({"id": batch["id"], "status": batch["status"], "wave": int(batch.get("waves") or 0), "items": wave, "left": prog["notProcessed"],
                           "waitingOnOthers": skipped, "recheck": recheck, "done": batch["status"] == "done"}, ensure_ascii=False, separators=(",", ":"))
    if batch["status"] == "done" or not prog["notProcessed"]:
        return f"batch {batch['id']} done · {prog['total']} recorded (completed {prog['completed']} · blocked {prog['blocked']} · failed {prog['failed']} · unchanged {prog['unchanged']}) — give the owner ONE summary"
    out = []
    if not wave:
        out.append(f"batch {batch['id']}: {prog['notProcessed']} left but all of it is claimed by, or already recorded in, another batch: "
                   + ", ".join(f"{t} ({b})" for t, b in list(skipped.items())[:10]) + " — nothing actionable here now; `batch status`")
        return "\n".join(out)
    out.append(f"batch {batch['id']} · wave {int(batch.get('waves') or 0)}{'' if fresh else ' (same wave, not yet recorded)'} · {len(wave)} item(s) · {prog['notProcessed']} left")
    if recheck:
        out.append("re-check = claimed by the previous session but never recorded: see whether its child already finished (hints below); do NOT re-dispatch one that is still running — wait for it or record blocked")
    out.extend(lines)
    if skipped:
        out.append("skipped (claimed by another active batch, or latest row recorded by another batch): " + ", ".join(f"{t} ({b})" for t, b in list(skipped.items())[:10]))
    out.append("then for EACH item: work/dispatch → verify against acceptance → python3 scripts/task_log.py batch record --task-id <id> --outcome completed|blocked|failed|in_progress|pending --evidence \"<proof>\" [--question \"<for owner>\"]")
    return "\n".join(out)


# a `completed` proof must point at something that can be checked again: a path, a file name, a run id, a commit / hash, a task or
# test id, or an exit code
CHECKABLE_RE = re.compile(
    r"(?:[\w.~-]+/[\w./~-]+"                      # a path with a slash
    r"|\b[\w-]+\.[A-Za-z][A-Za-z0-9]{1,5}\b"        # a file name with an extension
    r"|\b[0-9a-f]{7,40}\b"                         # a commit / hash
    r"|\bexit\s*(?:code\s*)?[=:]?\s*-?\d+"            # exit=0, exit 0, exit code 1
    r"|\b(?:qa|verdict)\b[^\n]{0,30}\b(?:pass|passed|approve|approved)\b"  # a QA verdict
    r"|\b(?:run|agent|spawn|runid|run_id)[-_:= ]+[A-Za-z0-9][\w-]{2,}"  # run id
    r"|\b[A-Za-z][A-Za-z0-9]*-\d+\b"               # task / test id (CORE-34, r-9, K1-37)
    r"|\btest_\w+|\b\w+\.test\.\w+|\b\w+_test\b)", re.IGNORECASE)


def check_record(outcome, evidence, question):
    evidence = " ".join(str(evidence or "").split())
    question = " ".join(str(question or "").split())
    if outcome not in OUTCOMES:
        raise BatchError(f"--outcome must be one of {', '.join(OUTCOMES)}")
    if outcome in ("completed", "failed") and len(evidence) < MIN_EVIDENCE:
        what = "what proves it is done (files / commits / test output / QA verdict / run id)" if outcome == "completed" else "the cause and the run id / log"
        raise BatchError(f"--outcome {outcome} needs --evidence with {what} (at least {MIN_EVIDENCE} characters) — a status is never recorded without proof")
    if outcome == "completed" and not CHECKABLE_RE.search(evidence):
        raise BatchError("--evidence must contain something checkable: a path or file name (src/a.py, report.md), a run id (run r-12), a commit / hash (7+ hex), "
                         "a task or test id (CORE-34, test_x) or exit=<code> — prose alone does not prove it")
    if outcome == "blocked" and not question and len(evidence) < MIN_EVIDENCE:
        raise BatchError("--outcome blocked needs --question (what the owner must decide) or the reason in --evidence")
    return evidence, question


def cmd_record(root, args, environ=None):
    evidence, question = check_record(args.outcome, args.evidence, args.question)

    def work(log, rows, latest):
        batch = pick_batch(root, args.batch, args.session, getattr(args, "runtime", None), environ)
        if args.batch and not getattr(args, "force", False):
            try:
                mine = bound_to(batch, *resolve_session(args.session, getattr(args, "runtime", None), environ))
            except BatchError:
                mine = True  # the session cannot be told (no env, no --session): nothing to compare
            if not mine:
                raise BatchError(f"batch {batch['id']} belongs to {batch.get('runtime')}:{str(batch.get('session'))[:8]}, not to this session — `batch adopt --batch {batch['id']}` first (or --force to record anyway)")
        if args.task_id not in batch["items"]:
            raise BatchError(f"{args.task_id} is not an item of batch {batch['id']}")
        previous = latest.get(args.task_id)
        if not previous:
            raise BatchError(f"{args.task_id} is not in the task log")
        mark = {"id": batch["id"], "evidence": evidence[:1500], "verifiedBy": "angpao"}
        action = " ".join(str(args.summary or "").split()) or f"batch {batch['id']}: {args.outcome} — {evidence[:140]}".rstrip(" —")
        changes = {"taskId": args.task_id, "status": args.outcome, "lastAction": action[:400], "batch": mark}
        if args.outcome == "blocked":
            changes["blockers"] = [f"ถามเจ้าของ: {question[:400]}" if question else f"blocked: {evidence[:300]}"]
        elif args.outcome == "completed" and previous.get("blockers"):
            changes["blockers"] = []
        elif question:
            changes["blockers"] = [f"ถามเจ้าของ: {question[:400]}"]
        record = task_log.build_snapshot(previous, changes, environ, task_log.last_worker(rows, args.task_id))
        task_log.write_lines(log, [task_log.json_line(record)])
        rows.append(record)
        latest[args.task_id] = {**previous, **record}
        prog = progress(batch, rows, latest, other_claims(root, batch, rows))
        settle_done(root, batch, prog)
        return batch, prog

    batch, prog = locked_rows(root, work)
    if args.json:
        return json.dumps({"id": batch["id"], "taskId": args.task_id, "outcome": args.outcome, "recorded": prog["recorded"], "left": prog["notProcessed"],
                           "done": batch["status"] == "done"}, ensure_ascii=False, separators=(",", ":"))
    tail = "batch done — give the owner ONE summary" if batch["status"] == "done" else f"{prog['notProcessed']} left"
    return f"recorded {args.task_id} → {args.outcome} ({prog['recorded']}/{prog['total']}) · {tail}"


def child_hints(root, task_id, rows):
    """What the previous session left for one claimed-but-unrecorded task: its latest assign / agent_result rows, any `aw spawn`
    run in .office/agents.json (running = live pid → do not re-dispatch) and the child's last-message file."""
    hints = []
    events = [r for r in rows if r.get("taskId") == task_id and r.get("event") in ("assign", "agent_result")][-2:]
    for row in events:
        actor = row.get("actor") if isinstance(row.get("actor"), dict) else {}
        result = row.get("result") if isinstance(row.get("result"), dict) else {}
        hints.append(f"log: {row['event']} {actor.get('role') or '?'}/{actor.get('engine') or '?'} {result.get('status') or ''} {row.get('at') or ''}".replace("  ", " ").rstrip())
    try:
        agents = json.loads((Path(root) / ".office" / "agents.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        agents = {}
    try:
        from codex_stopguard import pid_alive
    except Exception:  # noqa: BLE001
        pid_alive = lambda _pid: None  # noqa: E731
    for run_id, entry in (agents.items() if isinstance(agents, dict) else []):
        if not isinstance(entry, dict) or entry.get("taskId") != task_id:
            continue
        alive = pid_alive(entry.get("pid")) if entry.get("status") not in ("done", "failed") else False
        if alive:
            state = "RUNNING (live pid) — wait for it, do not re-dispatch"
        elif entry.get("status") in ("done", "failed"):
            state = entry["status"]
        else:
            state = "ended (pid dead)" if alive is False else f"{entry.get('status') or 'unknown'} (pid unknown)"
        last = Path(root) / ".office" / "logs" / f"{run_id}.last.txt"
        hints.append(f"child {run_id}: {state}" + (f" · last message: {last}" if last.is_file() else "") + (f" · log: {entry['log']}" if entry.get("log") else ""))
    return hints or ["no child trace found — verify the work in the repo, then record it, or dispatch it again"]


def cmd_adopt(root, args, environ=None):
    """The NEW session (other runtime, or a fresh session of the same runtime) takes over an open batch: tokens ran out, /clear, a crash."""
    runtime, session = resolve_session(args.session, getattr(args, "runtime", None), environ)

    def work(log, rows, latest):
        if args.batch:
            batch = load_batch(batch_path(root, args.batch))
            if not batch:
                raise BatchError(f"unknown batch {args.batch}")
        else:
            options = [b for b in list_batches(root) if b.get("status") in ("active", "paused") and not bound_to(b, runtime, session)]
            if len(options) != 1:
                raise BatchError(("no adoptable batch (active / paused, owned by another session)" if not options else "several adoptable batches: " + ", ".join(b["id"] for b in options)) + " — pass --batch <id> (`batch list`)")
            batch = options[0]
        if bound_to(batch, runtime, session):
            raise BatchError(f"batch {batch['id']} already belongs to this session")
        if batch.get("status") == "stopped":
            raise BatchError(f"batch {batch['id']} was stopped by the owner — `batch resume --batch {batch['id']} --rebind <session>` if they want it continued")
        prog = progress(batch, rows, latest)
        if batch.get("status") == "done" or not prog["notProcessed"]:
            settle_done(root, batch, prog)
            raise BatchError(f"batch {batch['id']} is done — nothing to adopt")
        for other in list_batches(root):
            if other["id"] != batch["id"] and bound_to(other, runtime, session) and other.get("status") == "active":
                raise BatchError(f"this session already has the open batch {other['id']} — stop or finish it first")
        done = recorded_rows(rows, batch)
        before = {"runtime": batch.get("runtime"), "session": batch.get("session")}
        batch.setdefault("adopts", []).append({"from": before, "to": {"runtime": runtime, "session": session}, "at": task_log.now_utc()})
        batch.update({"runtime": runtime, "session": session, "status": "active", "paused": None,
                      "recheck": current_wave(batch, done), "guard": {"last": prog["recorded"], "stalls": 0, "blocks": 0}})
        save_batch(root, batch)
        return batch, before, prog

    batch, before, prog = locked_rows(root, work)
    if args.json:
        return json.dumps({"id": batch["id"], "from": before, "to": {"runtime": runtime, "session": session}, "left": prog["notProcessed"], "recheck": batch["recheck"]}, ensure_ascii=False, separators=(",", ":"))
    again = f" · re-check (claimed, unrecorded): {', '.join(batch['recheck'])}" if batch["recheck"] else ""
    return f"batch {batch['id']} adopted: {before['runtime']}:{str(before['session'])[:8]} → {runtime}:{session[:8]} · {prog['notProcessed']} left{again}\nnext: python3 scripts/task_log.py batch next"


def status_data(root, batch, rows, latest):
    claimed = other_claims(root, batch, rows)
    prog = progress(batch, rows, latest, claimed)
    done = recorded_rows(rows, batch)
    wave = current_wave(batch, done)
    return batch, prog, wave


def cmd_status(root, args, environ=None):
    def work(log, rows, latest):
        batch = pick_batch(root, args.batch, args.session, getattr(args, "runtime", None), environ)
        _, prog, wave = status_data(root, batch, rows, latest)
        settle_done(root, batch, prog)
        return batch, prog, wave

    batch, prog, wave = locked_rows(root, work)
    data = {"id": batch["id"], "status": batch["status"], "paused": batch.get("paused"), "runtime": batch.get("runtime"), "title": batch.get("title"),
            "total": prog["total"], "recorded": prog["recorded"], "completed": prog["completed"], "blocked": prog["blocked"], "failed": prog["failed"],
            "unchanged": prog["unchanged"], "notProcessed": prog["notProcessed"], "actionable": len(prog["actionable"]),
            "waitingOnOthers": prog["waitingOnOthers"], "wave": int(batch.get("waves") or 0), "waveLeft": wave, "next": prog["actionable"][:LIST_MAX]}
    if args.json:
        return json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    head = f"batch {batch['id']} · {batch['status']}" + (f" (paused: {batch['paused']})" if batch.get("paused") else "") + (f" · {batch['title']}" if batch.get("title") else "")
    lines = [head,
             f"recorded {prog['recorded']}/{prog['total']} · completed {prog['completed']} · blocked (owner) {prog['blocked']} · failed {prog['failed']} · unchanged (in_progress|pending) {prog['unchanged']} · not yet processed {prog['notProcessed']}"]
    if wave:
        lines.append(f"wave {data['wave']}: {len(wave)} not recorded yet: " + ", ".join(wave))
    if prog["waitingOnOthers"]:
        lines.append("claimed by / recorded in another batch: " + ", ".join(f"{t} ({b})" for t, b in list(prog["waitingOnOthers"].items())[:10]))
    if batch["status"] == "active" and not batch.get("paused"):
        lines.append("nothing actionable left — give the owner ONE summary" if not prog["actionable"] else f"actionable: {len(prog['actionable'])} — `batch next`")
    elif batch["status"] == "done":
        lines.append("done — give the owner ONE summary (completed / waiting owner / failed / unchanged)")
    else:
        lines.append(f"not running — `batch resume --batch {batch['id']}` to continue")
    return "\n".join(lines)


def set_state(root, args, environ, status):
    def work(log, rows, latest):
        batch = pick_batch(root, args.batch, args.session, getattr(args, "runtime", None), environ)
        prog = progress(batch, rows, latest)
        if status == "stopped":
            if batch.get("status") == "done":
                raise BatchError(f"batch {batch['id']} is already done")
            batch["status"] = "stopped"
            batch["stoppedAt"] = task_log.now_utc()
        else:
            if batch.get("status") == "done" or not prog["notProcessed"]:
                raise BatchError(f"batch {batch['id']} is done — nothing to resume")
            runtime, session = batch.get("runtime"), batch.get("session")
            if getattr(args, "rebind", None):
                runtime, session = resolve_session(args.rebind, getattr(args, "runtime", None), environ)
            for other in list_batches(root):
                if other["id"] != batch["id"] and bound_to(other, runtime, session) and other.get("status") == "active":
                    raise BatchError(f"this session already has the open batch {other['id']} — stop or finish it first")
            batch.update({"status": "active", "paused": None, "runtime": runtime, "session": session, "guard": {"last": prog["recorded"], "stalls": 0, "blocks": 0}})
            batch.pop("stoppedAt", None)
        save_batch(root, batch)
        return batch, prog

    batch, prog = locked_rows(root, work)
    return f"batch {batch['id']} {batch['status']} · {prog['notProcessed']} left"


def cmd_list(root, args, environ=None):
    lines = []
    for batch in list_batches(root):
        label = batch.get("status", "?") + (f"/{batch['paused']}" if batch.get("paused") else "")
        lines.append(" · ".join([batch["id"], label, f"{batch.get('runtime')}:{str(batch.get('session'))[:8]}", f"{len(batch['items'])} item(s)", batch.get("title") or ""]).rstrip(" ·"))
    if args.json:
        return json.dumps([{"id": b["id"], "status": b.get("status"), "paused": b.get("paused"), "runtime": b.get("runtime"), "items": len(b["items"])} for b in list_batches(root)], separators=(",", ":"))
    return "\n".join(lines) or "no batches"


def run(root, args, environ=None):
    """The text a `task_log.py batch <sub>` prints. Raises BatchError for user mistakes."""
    command = args.batch_command
    if command == "start":
        return cmd_start(root, args, environ)
    if command == "next":
        return cmd_next(root, args, environ)
    if command == "record":
        return cmd_record(root, args, environ)
    if command == "status":
        return cmd_status(root, args, environ)
    if command == "adopt":
        return cmd_adopt(root, args, environ)
    if command == "stop":
        return set_state(root, args, environ, "stopped")
    if command == "resume":
        return set_state(root, args, environ, "active")
    return cmd_list(root, args, environ)


def add_parsers(commands):
    """Register `batch` and its sub-commands on task_log's argparse."""
    import argparse

    parser = commands.add_parser("batch", help="queue for a bulk order (many tasks): start / next / record / status / adopt / stop / resume / list — the Stop hook keeps the turn going until it is done",
                                 description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="batch_command", required=True)

    def common(p, batch=True):
        if batch:
            p.add_argument("--batch", help="batch id (default: the open batch of this session)")
        p.add_argument("--session", help="session id when the environment has none (CODEX_THREAD_ID / CLAUDE_CODE_SESSION_ID are used otherwise)")
        p.add_argument("--runtime", choices=RUNTIMES, help=argparse.SUPPRESS)
        p.add_argument("--json", action="store_true", help="print one JSON object")

    start = sub.add_parser("start", help="freeze an ordered task list (P0→P3, then oldest activity) bound to this session")
    pick = start.add_mutually_exclusive_group(required=True)
    pick.add_argument("--status", help="comma list: pending, in_progress, blocked, completed, failed (e.g. in_progress)")
    pick.add_argument("--ids", nargs="+", metavar="ID", help="explicit taskIds")
    start.add_argument("--wave", type=int, help=f"items per wave ({WAVE_DEFAULT})")
    start.add_argument("--title", help="short label")
    common(start, batch=False)
    nxt = sub.add_parser("next", help="the current wave (claims the next N unrecorded items when the previous wave is fully recorded)")
    common(nxt)
    rec = sub.add_parser("record", help="record one verified result as a task snapshot (completed / failed need --evidence)")
    rec.add_argument("--task-id", required=True)
    rec.add_argument("--outcome", required=True, choices=OUTCOMES)
    rec.add_argument("--evidence", default="", help="what proves it: files / commits / test output / QA verdict / run id")
    rec.add_argument("--question", help="the one question for the owner (blocked)")
    rec.add_argument("--summary", help="lastAction text (default: outcome + evidence)")
    rec.add_argument("--force", action="store_true", help="record into a batch another session owns (adopt it first instead)")
    common(rec)
    adopt = sub.add_parser("adopt", help="take over an open batch in THIS session (runtime switch after a token limit, /clear, a crash); the old session's guard goes silent")
    common(adopt)
    status = sub.add_parser("status", help="recorded / completed / blocked / failed / unchanged / not yet processed")
    common(status)
    stop = sub.add_parser("stop", help="cancel: no new claims, no more Stop-hook blocks; state and recorded results are kept")
    common(stop)
    resume = sub.add_parser("resume", help="continue a stopped or paused batch")
    resume.add_argument("--rebind", metavar="SESSION", help="bind the batch to another session id (e.g. after /clear)")
    common(resume)
    lister = sub.add_parser("list", help="every batch in this workspace")
    common(lister, batch=False)
    return parser


# ---- Stop hook guard + reminders (called by scripts/workflow_hook.py) ------------------------------------------------
TEXT = {
    "th": {
        "block": "[workflow] batch {id}: เหลือ {left} (ถัดไป: {ids})",
        "how": "ทำ wave ถัดไป: `python3 scripts/task_log.py batch next` → dispatch/ตรวจ → `batch record` ทุกตัวพร้อมหลักฐาน",
        "ask": "รายการที่ต้องให้เจ้าของตัดสินให้ record เป็น blocked พร้อม --question แล้วทำตัวอื่นต่อ (ปิด: `batch stop` หรือ AW_BATCH_GUARD=off)",
        "active": "batch {id} active: เหลือ {left} — รัน `python3 scripts/task_log.py batch next` แล้วทำต่อจากคิว (ไม่ต้องรอเจ้าของพิมพ์ “ต่อ”)",
        "paused": "batch {id} หยุดชั่วคราว ({why}): เหลือ {left} — ตรวจ `batch status` แล้ว `batch resume --batch {id}` เมื่อพร้อม",
        "bulk": "คำสั่งนี้เป็นงานเหมา → `python3 scripts/task_log.py batch start --status in_progress` (หรือ `--ids …`) ก่อนเริ่ม แล้ววน `batch next` → ทำ → `batch record` ทีละ wave",
        "bulk_stop": "คำสั่งล่าสุดเป็นงานเหมาแต่ยังไม่ได้เปิด batch: เปิด `python3 scripts/task_log.py batch start …` กับรายการที่เหลือ หรือถ้างานครบจริงแล้ว ให้ตอบสรุปพร้อมหลักฐาน",
        "foreign": "batch {id} (เจ้าของ: {runtime} session {session}…, idle {idle} นาที, เหลือ {left}) — ถ้าสลับค่ายมาทำต่อ (เจ้าของสั่ง เช่น “ทำต่อจาก Claude/Codex”): `python3 scripts/task_log.py batch adopt --batch {id}` แล้ว `batch next` (ห้าม adopt เอง)",
        "stopped": "batch {id} ถูก stop: เหลือ {left} — `batch resume --batch {id}` ถ้าเจ้าของสั่งให้ทำต่อ",
    },
    "en": {
        "block": "[workflow] batch {id}: {left} left (next: {ids})",
        "how": "Do the next wave: `python3 scripts/task_log.py batch next` → dispatch/verify → `batch record` every item with evidence",
        "ask": "An item the owner must decide: record it blocked with --question and carry on with the rest (off: `batch stop` or AW_BATCH_GUARD=off)",
        "active": "batch {id} active: {left} left — run `python3 scripts/task_log.py batch next` and continue from the queue (do not wait for the owner to type “continue”)",
        "paused": "batch {id} paused ({why}): {left} left — check `batch status`, then `batch resume --batch {id}` when ready",
        "bulk": "This order is a bulk order → run `python3 scripts/task_log.py batch start --status in_progress` (or `--ids …`) BEFORE starting, then loop `batch next` → work → `batch record` wave by wave",
        "bulk_stop": "The last owner order was a bulk order but no batch was opened: open `python3 scripts/task_log.py batch start …` for what is left, or — if everything really is done — answer with a summary and evidence",
        "foreign": "batch {id} (owner: {runtime} session {session}…, idle {idle} min, {left} left) — if the owner switched runtime and says continue (e.g. “continue from Claude/Codex”): `python3 scripts/task_log.py batch adopt --batch {id}` then `batch next` (never adopt on your own)",
        "stopped": "batch {id} was stopped: {left} left — `batch resume --batch {id}` if the owner wants it continued",
    },
}


def guard_off(environ, settings):
    return str(environ.get("AW_BATCH_GUARD", "")).strip().lower() in OFF_VALUES or settings.get("batchGuard", 1) == 0


def my_batches(root, runtime, session):
    return [b for b in list_batches(root) if bound_to(b, runtime, session)]


def stop_guard(payload, root, environ, settings, lang="th", runtime="claude"):
    """The Stop hook output ({"decision":"block","reason":…}) while this session's active batch has actionable items, else None.
    Never raises. After `batchGuardMaxStalls` (3) blocks in a row with no new recorded item it pauses the batch (paused:
    "no_progress") and stays silent so the final answer can go out."""
    try:
        return _stop_guard(payload, Path(root), environ, settings, lang, runtime)
    except Exception:  # noqa: BLE001 — a guard must never break the session
        return None


def _stop_guard(payload, root, environ, settings, lang, runtime):
    if guard_off(environ, settings):
        return None
    session = str(payload.get("session_id") or (environ.get("CODEX_THREAD_ID") if runtime == "codex" else environ.get("CLAUDE_CODE_SESSION_ID")) or "")
    if not SESSION_RE.match(session):
        return None
    mine = [b for b in my_batches(root, runtime, session) if is_active(b)]
    if not mine:  # the common case: no log read at all
        return None
    max_stalls = settings.get("batchGuardMaxStalls", MAX_STALLS)

    def work(log, rows, latest):
        for batch in mine:
            prog = progress(batch, rows, latest, other_claims(root, batch, rows))
            if not prog["notProcessed"]:
                settle_done(root, batch, prog)
                continue
            if not prog["actionable"]:  # everything left is claimed by another active batch: nothing this session can do
                continue
            guard = batch.get("guard") if isinstance(batch.get("guard"), dict) else {}
            stalls = int(guard.get("stalls") or 0)
            if prog["recorded"] > int(guard.get("last") or 0):
                stalls = 0
            if stalls >= max_stalls:
                batch["paused"] = "no_progress"
                batch["pausedAt"] = task_log.now_utc()
                batch["pausedLeft"] = prog["unrecorded"][:20]
                batch["guard"] = {"last": prog["recorded"], "stalls": stalls, "blocks": int(guard.get("blocks") or 0)}
                save_batch(root, batch)
                continue
            batch["guard"] = {"last": prog["recorded"], "stalls": stalls + 1, "blocks": int(guard.get("blocks") or 0) + 1}
            save_batch(root, batch)
            wave = current_wave(batch, recorded_rows(rows, batch)) or prog["actionable"]
            ids = ", ".join(wave[:LIST_MAX]) + (" …" if len(wave) > LIST_MAX else "")
            text = TEXT[lang]
            return {"decision": "block", "reason": "\n".join([text["block"].format(id=batch["id"], left=prog["notProcessed"], ids=ids), text["how"], text["ask"]])}
        return None

    return locked_rows(root, work)


def reminder_lines(root, payload, environ, lang="th", runtime="claude"):
    """One line per open / paused / stopped-with-work batch of THIS session (SessionStart and the per-prompt reminder)."""
    try:
        session = str(payload.get("session_id") or (environ.get("CODEX_THREAD_ID") if runtime == "codex" else environ.get("CLAUDE_CODE_SESSION_ID")) or "")
        if not SESSION_RE.match(session):
            return []
        mine = [b for b in my_batches(root, runtime, session) if b.get("status") in ("active", "stopped")]
        if not mine:
            return []
        rows = task_log.read_rows_at(Path(root) / "projects" / "task-log.jsonl")
        text = TEXT[lang]
        out = []
        for batch in mine:
            left = len(batch["items"]) - len(recorded_rows(rows, batch))
            if left <= 0:
                continue
            if batch.get("status") == "stopped":
                continue  # the owner cancelled it: not worth a line on every prompt
            key = "paused" if batch.get("paused") else "active"
            out.append(text[key].format(id=batch["id"], left=left, why=batch.get("paused") or ""))
        return out
    except Exception:  # noqa: BLE001
        return []


def foreign_lines(root, payload, environ, lang="th", runtime="claude", now=None):
    """SessionStart in a session that owns no open batch: one line per active / paused batch of this workspace owned by ANOTHER
    session (a runtime switch needs the owner to say "continue" there — never an automatic adopt)."""
    try:
        session = str(payload.get("session_id") or (environ.get("CODEX_THREAD_ID") if runtime == "codex" else environ.get("CLAUDE_CODE_SESSION_ID")) or "")
        batches = [b for b in list_batches(root) if b.get("status") in ("active", "paused")]
        if not batches or any(bound_to(b, runtime, session) for b in batches):
            return []
        rows = task_log.read_rows_at(Path(root) / "projects" / "task-log.jsonl")
        now = now or datetime.now(timezone.utc)
        out = []
        for batch in batches[:LIST_MAX]:
            done = recorded_rows(rows, batch)
            left = len(batch["items"]) - len(done)
            if left <= 0:
                continue
            last = batch_last_activity(batch, rows)
            if last and (now - last).total_seconds() > FOREIGN_DAYS * 86400:
                continue  # an old abandoned batch is not worth an offer on every start
            idle = max(0, int((now - last).total_seconds() // 60)) if last else "?"
            out.append(TEXT[lang]["foreign"].format(id=batch["id"], runtime=batch.get("runtime"), session=str(batch.get("session"))[:8], idle=idle, left=left))
        return out
    except Exception:  # noqa: BLE001
        return []


def digest(value):
    return hashlib.sha256(str(value).encode("utf-8")).hexdigest()[:8]


# ---- bulk-order detection (UserPromptSubmit) and the one-time Stop nudge ---------------------------------------------------------
# A bulk owner order must open a batch. If the model does not, the Stop hook blocks ONCE: the prompt time is kept in
# .aw/state/bulk-orders.json per session, so this works for print runs (`claude -p`) whose context hooks are skipped.
BULK_FILE = Path(".aw") / "state" / "bulk-orders.json"
BULK_KEEP_SECONDS = 2 * 86400
BULK_KEEP_MAX = 50
TASK_ID_IN_TEXT = re.compile(r"\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+\b")
_ACTION = (r"(?:เคลียร์|ทำ(?!ไม)|ปิด|จบ|เสร็จ|แก้|ดำเนินการ|จัดการ|ลุย"
           r"|\b(?:clear|finish|close|complete|do|process|handle|fix|run|resolve)\b|\bwork\s+(?:on|through)\b|\bknock\s+out\b|\bwrap\s+up\b|\bgo\s+through\b)")
_NOUN = r"(?:งาน|task|tasks|in_progress|in-progress|pending|backlog|ticket|tickets)"
_ALL = r"(?:ทั้งหมด|ทุกงาน|ทุก\s*task|ทุกตัว|ทุกอัน|ทุกรายการ|ให้หมด|หมดทุก|all|every|each|whole\s+(?:queue|backlog))"
ACTION_RE = re.compile(_ACTION, re.IGNORECASE)
# "ทุกงาน" / "ทุก task" / "the backlog" already name the tasks: with an action verb they are a bulk order on their own
STANDALONE_RE = re.compile(r"(?:ทุกงาน|ทุก\s*tasks?\b|ทุก\s*ticket|\b(?:the|whole|entire)\s+backlog\b)", re.IGNORECASE)
# a product / UI change that merely mentions "tasks" ("fix the all tasks view", "แก้หน้า task ทั้งหมด") is not a bulk order
UI_RE = re.compile(r"(?:\b(?:page|tab|view|screen|component|button|modal|ui|ux|layout|list\s+page)\b|หน้า(?!ที่)|แท็บ|ปุ่ม|คอมโพเนนต์|หน้าจอ)", re.IGNORECASE)
ALL_NEAR_NOUN_RE = re.compile(rf"(?:{_ALL}[^\n]{{0,40}}{_NOUN}|{_NOUN}[^\n]{{0,40}}{_ALL})", re.IGNORECASE)
COUNT_RE = re.compile(rf"(?<![\w-])(\d{{1,4}})\s*(?:[A-Za-z_]+\s+)?{_NOUN}\b|{_NOUN}\s*(?:x|×)\s*(\d{{1,4}})\b", re.IGNORECASE)


def is_bulk_order(prompt):
    """True for an owner prompt that asks for MANY tasks (conservative: an action verb is always required, so a status question
    like "show all tasks" is not a bulk order): all / ทั้งหมด / ทุก … near a task noun, a count of 3+ tasks, or 3+ distinct task ids."""
    text = " ".join(str(prompt or "").split())[:4000]
    if len(text) < 8 or not ACTION_RE.search(text):
        return False
    if (STANDALONE_RE.search(text) or ALL_NEAR_NOUN_RE.search(text)) and not UI_RE.search(text):
        return True
    if len(set(TASK_ID_IN_TEXT.findall(text))) >= 3:
        return True
    for match in COUNT_RE.finditer(text):
        if int(next(g for g in match.groups() if g)) >= 3:
            return True
    return False


def _load_flags(root):
    try:
        data = json.loads((Path(root) / BULK_FILE).read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_flags(root, flags):
    cutoff = datetime.now(timezone.utc).timestamp() - BULK_KEEP_SECONDS
    fresh = {k: v for k, v in flags.items() if isinstance(v, dict) and float(v.get("ts") or 0) >= cutoff}
    fresh = dict(sorted(fresh.items(), key=lambda kv: kv[1].get("ts") or 0)[-BULK_KEEP_MAX:])
    path = Path(root) / BULK_FILE
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
        tmp.write_text(json.dumps(fresh), encoding="utf-8")
        os.replace(tmp, path)
    except OSError:
        pass


def note_prompt(root, payload, environ, settings, lang="th", runtime="claude", inject=True):
    """UserPromptSubmit: if the prompt is a bulk order and this session has no open batch, record the flag (always) and return the
    one-line hint for context injection (None when `inject` is False or nothing to say). Never raises."""
    try:
        if guard_off(environ, settings):
            return None
        session = str(payload.get("session_id") or "")
        prompt = str(payload.get("prompt") or "")
        if not SESSION_RE.match(session) or prompt.lstrip().startswith("/") or not is_bulk_order(prompt):
            return None
        if any(is_active(b) for b in my_batches(root, runtime, session)):
            return None
        flags = _load_flags(root)
        flags[session] = {"ts": datetime.now(timezone.utc).timestamp(), "at": task_log.now_utc(), "runtime": runtime}
        _save_flags(root, flags)
        return TEXT[lang]["bulk"] if inject else None
    except Exception:  # noqa: BLE001
        return None


def bulk_stop_guard(payload, root, environ, settings, lang="th", runtime="claude"):
    """Stop: the last owner prompt was a bulk order but this session never opened a batch → block ONCE, then clear the flag."""
    try:
        if guard_off(environ, settings):
            return None
        session = str(payload.get("session_id") or "")
        flags = _load_flags(root)
        flag = flags.get(session)
        if not SESSION_RE.match(session) or not isinstance(flag, dict):
            return None
        flags.pop(session, None)  # one flag blocks at most once
        _save_flags(root, flags)
        since = task_log.parse_time(flag.get("at"))
        for batch in my_batches(root, runtime, session):
            made = task_log.parse_time(batch.get("createdAt"))
            adopted = task_log.parse_time((batch.get("adopts") or [{}])[-1].get("at"))
            if (made and since and made >= since) or (adopted and since and adopted >= since):
                return None  # a batch was opened (or adopted) after the order
        return {"decision": "block", "reason": TEXT[lang]["bulk_stop"]}
    except Exception:  # noqa: BLE001
        return None

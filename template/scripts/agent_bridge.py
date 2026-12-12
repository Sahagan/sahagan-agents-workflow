#!/usr/bin/env python3
"""Run one policy-controlled Codex or Claude CLI worker from a task packet.

The lock and ledger apply only to calls through this wrapper.  They cannot stop
an agent from invoking a CLI directly, nor do they measure provider billing.
"""
from __future__ import annotations

import argparse
import ctypes
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
import uuid
from pathlib import Path
from typing import Any, Mapping

# scripts/model_table.py is the model table resolver shared with office/lib/models.mjs (run as a script or imported as
# scripts.agent_bridge by the tests: both find it next to this file).
sys.path.insert(0, str(Path(__file__).resolve().parent))
import model_table  # noqa: E402
try:  # task log v2: automatic assign / agent_result events (best-effort: a workspace without it still dispatches)
    import task_log  # noqa: E402
except ImportError:  # pragma: no cover
    task_log = None

WORKFLOW_ROOT = Path(__file__).resolve().parents[1]
POLICY_PATH = WORKFLOW_ROOT / "interconnect" / "model-budget-policy.json"
CONTRACT_PATH = WORKFLOW_ROOT / "interconnect" / "worker-contract.md"
NO_MCP_PATH = WORKFLOW_ROOT / "interconnect" / "no-mcp.json"
CONTEXT_DIR = WORKFLOW_ROOT / "context"
LOCK_PATH = CONTEXT_DIR / "agent-bridge.lock"
LEDGER_PATH = CONTEXT_DIR / "agent-bridge-ledger.jsonl"
TASK_LOG_PATH = WORKFLOW_ROOT / "projects" / "task-log.jsonl"
TASK_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
WORK_MODES = {"write", "revise", "expand", "deterministic", "review"}
ACCESS_MODES = {"readonly", "write"}
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
MAX_ATTACHMENTS = 10
MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024
REQUIRED_PACKET = {"taskId", "projectRoot", "role", "roleBrief", "workMode", "accessMode", "goal", "ownedFiles", "sources", "constraints", "acceptanceCriteria", "billingBasis"}


SPAWN_ERROR_PREFIX = "spawn error: "


class BridgeError(Exception):
    pass


def read_json(path: Path) -> dict[str, Any]:
    try:
        with path.open("r", encoding="utf-8-sig") as handle:
            value = json.load(handle)
    except (OSError, json.JSONDecodeError) as exc:
        raise BridgeError(f"invalid JSON: {path}: {exc}") from exc
    if not isinstance(value, dict):
        raise BridgeError(f"JSON object required: {path}")
    return value


# ---- v1.7.0 Full access inheritance (office/lib/fullaccess.mjs) ---------------------------------------------------
# A bridge worker runs with full access ONLY for a one-shot grant that office/bin/ask.mjs minted in the server-private
# state folder after finding a running full console turn among its own process ancestors. The grant is bound to the
# sha256 of the packet bytes; the packet is hashed and parsed from the SAME bytes (no swap between check and use). Packet
# accessMode, env and OFFICE_* values are never read for this. The folder comes from the user database (not $HOME).
GRANT_RE = re.compile(r"^[0-9a-f]{48}$")


def account_home() -> str:
    try:
        import pwd  # POSIX only

        return pwd.getpwuid(os.getuid()).pw_dir
    except (ImportError, KeyError, AttributeError):
        return os.path.expanduser("~")


def state_base_dir() -> Path:
    return Path(account_home()) / ".agents-workflow"


def office_state_dir() -> Path:
    key = hashlib.sha256(os.path.realpath(str(WORKFLOW_ROOT)).encode("utf-8")).hexdigest()[:16]
    return state_base_dir() / "office-state" / key


def read_packet_bytes(path: Path) -> tuple[dict[str, Any], bytes]:
    try:
        raw = path.read_bytes()
        value = json.loads(raw.decode("utf-8-sig"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise BridgeError(f"invalid JSON: {path}: {exc}") from exc
    if not isinstance(value, dict):
        raise BridgeError(f"JSON object required: {path}")
    return value, raw


def consume_full_grant(nonce: str | None, raw: bytes, now: float | None = None) -> bool:
    """True only for an existing, unexpired grant for exactly these packet bytes. The grant file is deleted either way."""
    if not nonce or not GRANT_RE.match(nonce):
        return False
    grant_file = office_state_dir() / "grants" / f"{nonce}.json"
    try:
        grant = json.loads(grant_file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    finally:
        try:
            grant_file.unlink()
        except OSError:
            pass
    if not isinstance(grant, dict):
        return False
    when = (time.time() if now is None else now) * 1000
    return grant.get("sha256") == hashlib.sha256(raw).hexdigest() and isinstance(grant.get("expiresAt"), (int, float)) and grant["expiresAt"] > when


MAX_CONCURRENT_CEILING = 8
BUDGET_MUTEX_STALE_SECONDS = 30


def local_policy_path() -> Path:
    """Optional per-workspace override next to the shared policy; `aw upgrade` never overwrites it."""
    return POLICY_PATH.with_name("model-budget-policy.local.json")


merge_policy = model_table.merge_policy


def load_policy(warnings: list[str] | None = None) -> dict[str, Any]:
    """Shared policy, deep-merged with model-budget-policy.local.json when that file exists."""
    policy = read_json(POLICY_PATH)
    override = local_policy_path()
    if override.exists():
        local = read_json(override)
        if warnings is not None:
            warnings.extend(model_table.legacy_warnings(policy, local))
        policy = merge_policy(policy, local)
    return policy


def max_concurrent(limits: dict[str, Any]) -> int:
    """maxConcurrentCliWorkflows; absent means 1 (the single-flight default)."""
    value = limits.get("maxConcurrentCliWorkflows", 1)
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise BridgeError(f"limits.maxConcurrentCliWorkflows must be a positive integer; got {value!r}")
    if value > MAX_CONCURRENT_CEILING:
        raise BridgeError(f"limits.maxConcurrentCliWorkflows must be at most {MAX_CONCURRENT_CEILING}; got {value}")
    return value


def validate_packet(packet: dict[str, Any], profile: str, premium_reason: str | None = None) -> None:
    if "mode" in packet:
        raise BridgeError(f"mode is not supported; use workMode and accessMode; got {packet['mode']!r}")
    missing = REQUIRED_PACKET - packet.keys()
    if missing:
        raise BridgeError("packet missing: " + ", ".join(sorted(missing)))
    task_id = packet["taskId"]
    if not isinstance(task_id, str) or not TASK_ID_RE.fullmatch(task_id):
        raise BridgeError("taskId must contain only letters, numbers, dot, underscore, or dash")
    root = packet["projectRoot"]
    if not isinstance(root, str) or not root.strip() or not Path(root).is_absolute() or not Path(root).is_dir():
        raise BridgeError("projectRoot must be an existing absolute directory")
    work_mode = packet["workMode"]
    access_mode = packet["accessMode"]
    if work_mode not in WORK_MODES:
        raise BridgeError(f"workMode must be write, revise, expand, deterministic, or review; got {work_mode!r}")
    if access_mode not in ACCESS_MODES:
        raise BridgeError(f"accessMode must be readonly or write; got {access_mode!r}")
    if work_mode == "review" and access_mode != "readonly":
        raise BridgeError(f"accessMode must be readonly when workMode is review; got {access_mode!r}")
    if work_mode in {"write", "revise", "expand"} and access_mode != "write":
        raise BridgeError(f"accessMode must be write when workMode is {work_mode}; got {access_mode!r}")
    for key in ("role", "roleBrief", "goal"):
        if not isinstance(packet[key], str) or not packet[key].strip():
            raise BridgeError(f"packet {key} must be a non-empty string")
    for key in ("ownedFiles", "sources", "constraints", "acceptanceCriteria"):
        if not isinstance(packet[key], list):
            raise BridgeError(f"packet {key} must be an array")
    for owned in packet["ownedFiles"]:
        candidate = Path(owned) if isinstance(owned, str) else None
        if candidate is None or candidate.is_absolute() or ".." in candidate.parts:
            raise BridgeError("ownedFiles must contain safe relative paths")
    for source in packet["sources"]:
        if not isinstance(source, dict) or not isinstance(source.get("path"), str) or not isinstance(source.get("version"), str):
            raise BridgeError("each source must have path and version strings")
        source_path = Path(source["path"])
        if not source_path.is_absolute() or not source_path.exists() or not source["version"].strip():
            raise BridgeError("sources must use existing absolute paths and non-empty versions")
    for item in packet_attachments(packet):
        candidate = Path(item)
        if not candidate.is_absolute() or candidate.suffix.lower() not in IMAGE_SUFFIXES or not candidate.is_file():
            raise BridgeError("attachments must be existing absolute image files (.png .jpg .jpeg .webp .gif)")
        if candidate.stat().st_size > MAX_ATTACHMENT_BYTES:
            raise BridgeError("attachment is too large")
    if packet["billingBasis"] not in {"subscription", "authorized_credits", "unknown"}:
        raise BridgeError("billingBasis must be subscription, authorized_credits, or unknown")
    if profile == "premium":
        reason = packet.get("premiumReason") or premium_reason
        if not isinstance(reason, str) or not reason.strip():
            raise BridgeError("premium profile requires packet premiumReason (or --model-reason for a premium override)")
        if packet["billingBasis"] == "unknown":
            raise BridgeError("premium execution requires known billingBasis")


def packet_attachments(packet: dict[str, Any]) -> list[str]:
    """Optional image attachments: [{"path": "/abs/file.png", ...}]. Codex gets --image; Claude gets
    --add-dir for each folder and reads the files with its Read tool (named in the prompt)."""
    items = packet.get("attachments", [])
    if not isinstance(items, list) or len(items) > MAX_ATTACHMENTS:
        raise BridgeError(f"attachments must be an array of at most {MAX_ATTACHMENTS} items")
    paths: list[str] = []
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get("path"), str) or not item["path"].strip():
            raise BridgeError("each attachment must have a path string")
        paths.append(item["path"])
    return paths


OFFICE_SESSION_RE = re.compile(r"^chat_[A-Za-z0-9]{4,40}$")


def task_log_event(event: dict[str, Any]) -> str:
    """Best-effort task log v2 event (assign / agent_result) for the packet's taskId, under task_log's lock.

    Never changes the task's status and never fails the dispatch. Returns "recorded", "unknown_task" (Angpao has not
    created the task in projects/task-log.jsonl; the ledger still has the run) or "error: …"."""
    if task_log is None:
        return "error: scripts/task_log.py is missing"
    try:
        task_log.append_event(event, path=TASK_LOG_PATH)
        return "recorded"
    except task_log.UnknownTask:
        return "unknown_task"
    except Exception as exc:  # noqa: BLE001 — best-effort by contract
        return f"error: {str(exc)[:200]}"


def office_session_id(packet: dict[str, Any]) -> str | None:
    """The Virtual Office session (an อั่งเปา console chat) that asked for this run, if any."""
    by = packet.get("requestedBy")
    value = by.get("sessionId") if isinstance(by, dict) else None
    return value if isinstance(value, str) and OFFICE_SESSION_RE.fullmatch(value) else None


def office_worker_env(environ: Mapping[str, str], packet: dict[str, Any], run_id: str) -> dict[str, str]:
    """Worker env: the caller's OFFICE_* identity must not leak into the worker (its Claude hooks would log the
    worker's tools as the caller). The worker becomes bridge-<runId> (the agent id the office derives from the
    ledger), keeps the office session, and records the caller as its parent. No effect without the office."""
    env = dict(environ)
    caller = env.get("OFFICE_AGENT_ID")
    for key in ("OFFICE_ROLE", "OFFICE_AGENT_ID", "OFFICE_ENGINE", "OFFICE_PARENT_AGENT_ID", "OFFICE_DEPTH", "OFFICE_REQ_ID", "OFFICE_SESSION_ID", "OFFICE_BRIDGE_ROLE"):
        env.pop(key, None)
    # 1.10.0: Claude Code lets this beat agent frontmatter and the Agent tool model, which would switch the table off.
    env.pop("CLAUDE_CODE_SUBAGENT_MODEL", None)
    env["OFFICE_AGENT_ID"] = f"bridge-{run_id}"
    env["OFFICE_BRIDGE_ROLE"] = str(packet.get("role", ""))[:64]
    env["AW_WORKFLOW_HOOK"] = "off"  # a bridge worker is a leaf: no re-anchor context, no intake reminders
    if caller:
        env["OFFICE_PARENT_AGENT_ID"] = caller[:120]
    session_id = office_session_id(packet) or (environ.get("OFFICE_SESSION_ID") if OFFICE_SESSION_RE.fullmatch(environ.get("OFFICE_SESSION_ID", "")) else None)
    if session_id:
        env["OFFICE_SESSION_ID"] = session_id
    return env


def compact_packet(packet: dict[str, Any]) -> str:
    return json.dumps(packet, ensure_ascii=False, separators=(",", ":"))


def build_prompt(packet: dict[str, Any], limit: int) -> str:
    try:
        contract = CONTRACT_PATH.read_text(encoding="utf-8")
    except OSError as exc:
        raise BridgeError(f"cannot read worker contract: {exc}") from exc
    prompt = ("Follow this compact worker contract. Runtime sandbox/tool controls are the only "
              "enforced restrictions; all task-scope restrictions below are cooperative.\n\n"
              f"{contract.strip()}\n\nTask packet JSON:\n{compact_packet(packet)}")
    attachments = packet_attachments(packet)
    if attachments:
        prompt += ("\n\nAttached images (look at them before you answer; if they are not already attached to this "
                   "prompt, open each with your Read tool): " + ", ".join(attachments))
    if len(prompt) > limit:
        raise BridgeError(f"prompt is {len(prompt)} characters; policy maximum is {limit}")
    return prompt


def ledger_repair_message(number: int, detail: str) -> str:
    return (f"malformed ledger line {number} in {LEDGER_PATH}: {detail}; repair or remove that line "
            "before the bridge can run (budget counting refuses to skip records)")


def read_ledger() -> list[dict[str, Any]]:
    if not LEDGER_PATH.exists():
        return []
    events: list[dict[str, Any]] = []
    try:
        handle = LEDGER_PATH.open("r", encoding="utf-8")
    except OSError as exc:
        raise BridgeError(f"cannot read ledger: {exc}") from exc
    with handle:
        for number, line in enumerate(handle, 1):
            try:
                item = json.loads(line)
            except json.JSONDecodeError as exc:
                raise BridgeError(ledger_repair_message(number, str(exc))) from exc
            if not isinstance(item, dict):
                raise BridgeError(ledger_repair_message(number, "JSON object required"))
            events.append(item)
    return events


def count_executions(task_id: str, profile: str) -> int:
    started = voided = 0
    for item in read_ledger():
        if item.get("taskId") != task_id or (profile == "premium" and item.get("profile") != "premium"):
            continue
        if item.get("event") == "started":
            started += 1
        elif item.get("event") == "voided":
            voided += 1
    return max(started - voided, 0)


def is_spawn_failure(status: str, returncode: int | None, stdout: str, stderr: str) -> bool:
    """True only when the child never started, so the dispatch never reached a model."""
    return status == "subprocess_error" and returncode is None and not stdout and stderr.startswith(SPAWN_ERROR_PREFIX)


def append_ledger(event: dict[str, Any]) -> None:
    """Append one JSON line with a single O_APPEND write.

    With concurrency > 1, finished/voided records are written outside the budget mutex.  A buffered
    text-mode writer may split a long line (> ~8 KB) into several write() calls that interleave with
    another worker's line and corrupt the ledger, after which every dispatch is refused.  One os.write()
    of the whole encoded line on an O_APPEND descriptor is appended as a unit on POSIX local filesystems.
    """
    CONTEXT_DIR.mkdir(parents=True, exist_ok=True)
    data = (json.dumps(event, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
    flags = os.O_WRONLY | os.O_APPEND | os.O_CREAT | getattr(os, "O_BINARY", 0)
    fd = os.open(LEDGER_PATH, flags, 0o644)
    try:
        written = os.write(fd, data)
        while written < len(data):  # regular files write everything at once; guard against short writes anyway
            written += os.write(fd, data[written:])
    finally:
        os.close(fd)


PROCESS_QUERY_LIMITED_INFORMATION = 0x00100000
ERROR_INVALID_PARAMETER = 87
_KERNEL32: Any = None


def _kernel32() -> Any:
    """kernel32 bound with use_last_error so GetLastError cannot be clobbered by other ctypes calls."""
    global _KERNEL32
    if _KERNEL32 is None:
        lib = ctypes.WinDLL("kernel32", use_last_error=True)
        lib.OpenProcess.restype = ctypes.c_void_p  # a handle above 0x7FFFFFFF must not come back negative
        lib.OpenProcess.argtypes = (ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32)
        lib.CloseHandle.restype = ctypes.c_int
        lib.CloseHandle.argtypes = (ctypes.c_void_p,)
        _KERNEL32 = lib
    return _KERNEL32


def pid_alive(pid: int) -> bool:
    """Conservative liveness: unknown states report alive, so a live lock is never dropped."""
    if os.name == "nt":
        # os.kill on Windows terminates the target; only ask the OS for a handle.
        lib = _kernel32()
        handle = lib.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
        if not handle:
            # Only "no such pid" proves death; access denied and every other failure report alive.
            return ctypes.get_last_error() != ERROR_INVALID_PARAMETER
        lib.CloseHandle(handle)
        return True
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return True
    return True


def slot_path(index: int) -> Path:
    """Slot 0 is the original agent-bridge.lock; extra slots exist only when maxConcurrentCliWorkflows > 1."""
    return LOCK_PATH if index == 0 else LOCK_PATH.with_name(f"{LOCK_PATH.name}.{index}")


def held_slots() -> list[Path]:
    slots = [LOCK_PATH] if LOCK_PATH.exists() else []
    for index in range(1, MAX_CONCURRENT_CEILING):
        candidate = slot_path(index)
        if candidate.exists():
            slots.append(candidate)
    return slots


def read_lock(path: Path | None = None) -> dict[str, Any] | None:
    """None when no lock is held; {} when the lock file exists but cannot be understood."""
    try:
        with (path or LOCK_PATH).open("r", encoding="utf-8-sig") as handle:
            value = json.load(handle)
    except FileNotFoundError:
        return None
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


def lock_pid(info: dict[str, Any] | None) -> int | None:
    pid = info.get("pid") if isinstance(info, dict) else None
    return pid if isinstance(pid, int) and not isinstance(pid, bool) and pid > 0 else None


def release_stale_lock(path: Path | None = None) -> bool:
    path = path or LOCK_PATH
    info = read_lock(path)
    pid = lock_pid(info)
    if info is None or pid is None or pid_alive(pid):
        return False
    event = {"event": "stale_lock_released", "taskId": info.get("taskId"), "pid": pid, "startedAt": info.get("startedAt"), "at": int(time.time())}
    if path != LOCK_PATH:
        event["slot"] = path.name
    append_ledger(event)
    try:
        path.unlink()
    except FileNotFoundError:
        pass
    except OSError:
        return False
    return True


def _try_slot(path: Path, task_id: str, run_id: str | None) -> bool:
    flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY
    try:
        fd = os.open(str(path), flags)
    except FileExistsError:
        if not release_stale_lock(path):
            return False
        try:
            fd = os.open(str(path), flags)
        except OSError:
            return False
    record: dict[str, Any] = {"taskId": task_id, "pid": os.getpid(), "startedAt": int(time.time())}
    if run_id:
        record["runId"] = run_id
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(record, handle)
    return True


def acquire_lock(task_id: str, concurrency: int = 1, run_id: str | None = None) -> Path:
    """Take the first free slot; with concurrency 1 this is exactly the single agent-bridge.lock."""
    CONTEXT_DIR.mkdir(parents=True, exist_ok=True)
    for index in range(max(1, concurrency)):
        path = slot_path(index)
        if _try_slot(path, task_id, run_id):
            return path
    if concurrency <= 1:
        raise BridgeError("another bridge workflow is active (agent-bridge.lock)")
    raise BridgeError(f"all {concurrency} bridge slots are active (agent-bridge.lock*); maxConcurrentCliWorkflows={concurrency}")


def release_lock(path: Path | None = None) -> None:
    try:
        (path or LOCK_PATH).unlink()
    except FileNotFoundError:
        pass


def budget_mutex_path() -> Path:
    return LEDGER_PATH.with_name(LEDGER_PATH.name + ".mutex")


def acquire_budget_mutex(timeout: float = 10.0) -> Path:
    """Serialize count-then-append between concurrent bridge processes (only used when concurrency > 1)."""
    path = budget_mutex_path()
    deadline = time.monotonic() + timeout
    while True:
        try:
            fd = os.open(str(path), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            try:
                if time.time() - path.stat().st_mtime > BUDGET_MUTEX_STALE_SECONDS:
                    path.unlink()
                    continue
            except FileNotFoundError:
                continue
            except OSError:
                pass
            if time.monotonic() >= deadline:
                raise BridgeError(f"budget ledger is busy ({path.name}); retry shortly")
            time.sleep(0.05)
            continue
        os.close(fd)
        return path


def cli_entrypoint(provider: str) -> list[str]:
    found = shutil.which(provider)
    if not found:
        raise BridgeError(f"{provider} CLI not found")
    shim = Path(found)
    if os.name != "nt" or shim.suffix.lower() not in {".ps1", ".cmd", ".bat"}:
        return [str(shim)]
    base = shim.parent
    if provider == "codex":
        node, script = base / "node.exe", base / "node_modules" / "@openai" / "codex" / "bin" / "codex.js"
        if node.is_file() and script.is_file():
            return [str(node), str(script)]
    else:
        executable = base / "node_modules" / "@anthropic-ai" / "claude-code" / "bin" / "claude.exe"
        if executable.is_file():
            return [str(executable)]
    raise BridgeError(f"cannot resolve safe native entrypoint behind {shim}")


def allowed_models(policy: dict[str, Any], provider: str) -> list[str]:
    """Configured exact names or name prefixes for a provider; empty means no restriction."""
    table = policy.get("allowedModelPrefixes")
    if not isinstance(table, dict):
        return []
    values = table.get(provider)
    if not isinstance(values, list):
        return []
    return [item for item in values if isinstance(item, str) and item.strip()]


def validate_model(provider: str, model: Any, policy: dict[str, Any]) -> None:
    """Model policy comes from the workspace policy file, not from this script."""
    if not isinstance(model, str) or not model.strip():
        raise BridgeError(f"{provider} model must be a non-empty string; got {model!r}")
    allowed = allowed_models(policy, provider)
    if not allowed:
        return
    if any(model == item or model.startswith(item) for item in allowed):
        return
    raise BridgeError(f"{provider} model {model!r} is not allowed; allowedModelPrefixes.{provider} in {POLICY_PATH} permits: " + ", ".join(allowed))


def scoped_write_rules(folder: str) -> list[str]:
    """Edit/Write only under the packet's project root (office r9 QA). `Edit(//<abs>/**)` = absolute path rule,
    verified on Claude Code 2.1.333 with --permission-mode dontAsk (inside allowed, outside denied). A path with
    characters that break the comma list gets no rule: writes are then denied (fails closed)."""
    p = folder.replace("\\", "/").rstrip("/")
    if re.match(r"^[A-Za-z]:/", p):
        p = "/" + p[0].lower() + p[2:]
    if not p.startswith("/") or re.search(r"[,()]", p):
        return []
    return [f"Edit(/{p}/**)", f"Write(/{p}/**)"]


def scoped_read_rules(packet: dict[str, Any], project_root: str) -> list[str] | None:
    """Office round 11: a packet built inside an office session carries allowedRoots {read: [...], write: [...]}
    (workspace folders + office/config.json extraFolders). Then the Claude worker may Read only there (plus the
    project root and attachment folders): `Read(//<abs>/**)` also scopes Glob and Grep (verified on Claude Code
    2.1.333, dontAsk). None = no office confinement (a person's own terminal): Read/Glob/Grep stay unscoped."""
    roots = packet.get("allowedRoots")
    if not isinstance(roots, dict) or not isinstance(roots.get("read"), list):
        return None
    folders = [project_root]
    for item in roots["read"]:
        if isinstance(item, str) and Path(item).is_absolute() and item not in folders:
            folders.append(item)
    for item in packet_attachments(packet):
        folder = str(Path(item).parent)
        if folder not in folders:
            folders.append(folder)
    rules: list[str] = []
    for folder in folders:
        rules += [rule.replace("Edit(", "Read(", 1) for rule in scoped_write_rules(folder)[:1]]
    return rules


# Office round 12 (r11 QA): paths a worker may never modify, even inside its writable project root — the code and
# config the office and this bridge execute (hooks, ask.mjs, this script, policies) and the agent/editor/VCS config
# that runs code (Claude/Codex settings and hooks, git hooks, VS Code tasks). Mirrors office/lib/protect.mjs.
# Round 13: + persona/ (a persona body is a teammate's system prompt) and the config names at EVERY depth of the project
# root (r12 QA: projects/app/.claude/settings.json planted by Codex ran as hooks in the next Claude worker).
PROTECTED_IN_WORKFLOW = ("office", "scripts", "interconnect", "persona", "package.json", "node_modules")
PROTECTED_IN_EVERY_ROOT = (".claude", ".codex", ".agents", ".git", ".vscode", ".mcp.json")
CODEX_PROFILE = "office"
# Round 15: `*.code-workspace` at every depth of every writable root + the ones next to the workflow root (the office
# reads the sibling one to decide which folders are writable). Mirrors office/lib/protect.mjs PROTECTED_GLOBS.
PROTECTED_SUFFIXES = (".code-workspace",)
PROTECTED_GLOBS = tuple(f"*{suffix}" for suffix in PROTECTED_SUFFIXES)


def sibling_workspace_files(root: str) -> list[str]:
    parent = os.path.dirname(os.path.normpath(root))
    try:
        names = sorted(os.listdir(parent))
    except OSError:
        return []
    return [os.path.join(parent, name) for name in names if name.lower().endswith(PROTECTED_SUFFIXES)]


def protected_paths(project_root: str) -> list[str]:
    out: list[str] = []
    for name in PROTECTED_IN_WORKFLOW:
        out.append(str(WORKFLOW_ROOT / name))
    for root in (str(WORKFLOW_ROOT), project_root):
        for name in PROTECTED_IN_EVERY_ROOT:
            item = str(Path(root) / name)
            if item not in out:
                out.append(item)
    for item in sibling_workspace_files(str(WORKFLOW_ROOT)):
        if item not in out:
            out.append(item)
    # v1.7.0: the office's server-private state (full-access records, queued messages, grants)
    state = str(state_base_dir())
    if state not in out:
        out.append(state)
    return out


def protected_deny_rules(paths: list[str], nested_roots: tuple[str, ...] | list[str] = ()) -> list[str]:
    """Claude --disallowedTools: Edit/Write on the path itself and below it (deny beats the Edit/Write allow rule;
    verified on Claude Code 2.1.333, dontAsk). nested_roots: also `<root>/**/<name>` (+ `/**`) for every protected
    config name — `**/` matches any depth, zero included (verified on 2.1.333). Mirrors office/lib/protect.mjs."""
    rules: list[str] = []

    def add(rule: str) -> None:
        if rule not in rules:
            rules.append(rule)

    for item in paths:
        allow = scoped_write_rules(item)  # [Edit(//p/**), Write(//p/**)] or [] when the path cannot be written in a rule
        for rule in allow:
            add(rule[: -len("/**)")] + ")")
            add(rule)
    for root in nested_roots:
        for rule in scoped_write_rules(root):  # Edit(//root/**) → Edit(//root/**/<name>) and Edit(//root/**/<name>/**)
            for name in (*PROTECTED_IN_EVERY_ROOT, *GIT_CREATE_DENY, *PROTECTED_GLOBS):
                add(rule[: -1] + f"/{name})")
                add(rule[: -1] + f"/{name}/**)")
    # round 14: every git dir found now (any name) — Edit/Write inside it denied
    for git_dir in (nested_git_read_only(list(nested_roots)) if nested_roots else []):
        for rule in scoped_write_rules(git_dir):
            add(rule[: -len("/**)")] + ")")
            add(rule)
    return rules


def codex_nested_deny(roots: list[str]) -> list[tuple[str, str]]:
    """Codex glob entries (only "deny" is allowed for a glob, verified on codex-cli 0.172.0): protected config names
    nested below each root; `.git` → only .git/hooks (denying .git or .git/config breaks every git command)."""
    out: list[tuple[str, str]] = []
    for root in roots:
        for name in PROTECTED_IN_EVERY_ROOT:
            base = str(Path(root) / "*" / "**" / (".git/hooks" if name == ".git" else name))
            out += [(base, "deny"), (base + "/**", "deny")]
        for glob in PROTECTED_GLOBS:  # round 15: root level AND nested
            out += [(str(Path(root) / glob), "deny"), (str(Path(root) / "**" / glob), "deny")]
    return out


_SKIP_DIRS = {"node_modules", ".venv", "venv", "__pycache__", ".next", ".cache", "dist", "build", "target"}
_NO_DESCEND = {".claude", ".codex", ".agents", ".vscode"}
GIT_CREATE_DENY = ("HEAD",)


def _is_file(path: str) -> bool:
    try:
        return os.path.isfile(path)
    except OSError:
        return False


def is_git_dir(folder: str) -> bool:
    """git's own test (setup.c is_git_directory): HEAD + objects/ + refs/, or a linked worktree gitdir (HEAD + commondir).
    Mirrors office/lib/gitguard.mjs isGitDir."""
    if not _is_file(os.path.join(folder, "HEAD")):
        return False
    return (os.path.isdir(os.path.join(folder, "objects")) and os.path.isdir(os.path.join(folder, "refs"))) or _is_file(os.path.join(folder, "commondir"))


def _read_small(path: str, limit: int = 4096) -> str | None:
    try:
        if not os.path.isfile(path) or os.path.getsize(path) > limit:
            return None
        with open(path, encoding="utf-8", errors="replace") as handle:
            return handle.read()
    except OSError:
        return None


def _git_pointer(path: str) -> str | None:
    text = _read_small(path)
    match = re.search(r"^gitdir:\s*(.+?)\s*$", text or "", re.M)
    return os.path.normpath(os.path.join(os.path.dirname(path), match.group(1))) if match else None


def common_dir_of(git_dir: str) -> str | None:
    """Round 15 (v9): git reads config/hooks/objects from `commondir` and only needs objects/ + refs/ there — NO HEAD.
    Followed wherever it points (also outside the walked roots). Mirrors office/lib/gitguard.mjs commonDirOf."""
    text = _read_small(os.path.join(git_dir, "commondir"))
    if not text or not text.strip():
        return None
    first = text.split("\n")[0].strip()
    if not first:
        return None
    target = os.path.normpath(os.path.join(git_dir, first))
    return target if os.path.isdir(os.path.join(target, "objects")) and os.path.isdir(os.path.join(target, "refs")) else None


def _with_common(git_dir: str) -> list[str]:
    common = common_dir_of(git_dir)
    return [git_dir, common] if common and common != git_dir else [git_dir]


def find_git_dirs(roots: list[str], max_depth: int = 8, max_dirs: int = 6000) -> list[str]:
    """Round 14 (r12b QA): every git dir in the roots found by SIGNATURE, whatever its name (`.git`, bare,
    --separate-git-dir), `.git` pointer files and symlinks followed. Bounded walk. Mirrors office/lib/gitguard.mjs."""
    out: list[str] = []

    def add(git_dir: str) -> None:
        for item in _with_common(git_dir):
            if item not in out:
                out.append(item)

    for root in roots:
        if not root:
            continue
        if is_git_dir(root):
            add(root)
            continue
        seen = 0
        queue: list[tuple[str, int]] = [(root, 0)]
        while queue and seen <= max_dirs:
            folder, depth = queue.pop(0)
            if depth > max_depth:
                continue
            try:
                entries = sorted(os.scandir(folder), key=lambda e: e.name)
            except OSError:
                continue
            for entry in entries:
                try:
                    link = entry.is_symlink()
                    if entry.name == ".git" and (link or entry.is_file()):
                        target = os.path.realpath(entry.path) if link else _git_pointer(entry.path)
                        if target and is_git_dir(target):
                            add(target)
                        continue
                    if link or not entry.is_dir():
                        continue
                except OSError:
                    continue
                if is_git_dir(entry.path):
                    add(entry.path)
                    continue
                if entry.name in _SKIP_DIRS or entry.name in _NO_DESCEND or entry.name == ".git":
                    continue
                seen += 1
                if seen > max_dirs:
                    break
                queue.append((entry.path, depth + 1))
    return out


def nested_git_read_only(roots: list[str]) -> list[str]:
    """Round 14: every git dir in the roots is read-only as a WHOLE (config, hooks, info/, objects, refs) — found by
    signature at every launch. (Round 13 returned only the config files of nested `.git` folders.)"""
    return find_git_dirs(roots)


def git_guard_after(project_root: str, baseline: list[str], packet: dict[str, Any], provider: str) -> dict[str, Any] | None:
    """Round 14: after a write worker — git dirs that are new since `baseline` go to office/bin/git-guard.mjs, which
    quarantines the ones with exec-capable config or hooks (red warning + restore card in the office). Without the
    office (or node) the new git dirs are only reported."""
    before = set(baseline)
    new = [item for item in find_git_dirs([project_root]) if item not in before]
    if not new:
        return None
    guard = WORKFLOW_ROOT / "office" / "bin" / "git-guard.mjs"
    node = shutil.which("node")
    if guard.exists() and node:
        argv = [node, str(guard), "--workspace", str(WORKFLOW_ROOT), "--root", project_root, "--engine", provider, "--role", str(packet.get("role", ""))]
        session = office_session_id(packet)
        if session:
            argv += ["--session", session]
        for item in new[:50]:
            argv += ["--gitdir", item]
        try:
            done = subprocess.run(argv, capture_output=True, text=True, check=False, timeout=30, shell=False)
            result = json.loads(done.stdout.strip().splitlines()[-1]) if done.stdout.strip() else {}
            if isinstance(result, dict) and "quarantined" in result:
                return result
        except (OSError, subprocess.TimeoutExpired, ValueError, IndexError):
            pass
    return {"newGitDirs": new[:50], "warning": "new git folder(s) created by the worker — not checked (office guard unavailable); review before running git there"}


def office_hook_settings() -> str:
    """The office hook config as a --settings JSON string with an absolute hook path ("{}" without the office)."""
    hook = WORKFLOW_ROOT / "office" / "hooks" / "claude-hook.mjs"
    try:
        events = list(json.loads((WORKFLOW_ROOT / "office" / "claude-settings.office.json").read_text(encoding="utf-8")).get("hooks", {}))
    except (OSError, ValueError, AttributeError):
        events = []
    posix = str(hook).replace("\\", "/")
    if not events or not hook.exists() or re.search(r'["$`%!\r\n\\]', posix):
        return "{}"
    def entry(event: str) -> list[dict[str, Any]]:
        item: dict[str, Any] = {"hooks": [{"type": "command", "command": f'node "{posix}"', "timeout": 5}]}
        if re.match(r"^(Pre|Post)ToolUse", event):
            item = {"matcher": "*", **item}
        return [item]
    return json.dumps({"hooks": {event: entry(event) for event in events}}, ensure_ascii=False, separators=(",", ":"))


def claude_isolation_args(project_root: str) -> list[str]:
    """v1.7.0: a STANDARD worker loads no settings file at all (`--setting-sources ""`), at the workflow root too — user or
    project `permissions.allow` (e.g. the old template's Bash(node:*), Edit(**)) must never widen its tool rules. The office
    hooks come with --settings, so events still reach the office. Mirrors office/lib/engines.mjs claudeIsolationArgs.
    (Round 13 isolated only workers outside the root, with user settings.)"""
    return ["--setting-sources", "", "--settings", office_hook_settings()]


def claude_full_args(project_root: str) -> list[str]:
    """v1.7.0 Full access worker = a plain bypass-permissions Claude: every setting source (CLAUDE.md, skills, the user's
    MCP servers and plugins). Outside the workflow root the office hooks are ADDED with --settings (no source limit)."""
    try:
        same = Path(project_root).resolve() == WORKFLOW_ROOT.resolve()
    except OSError:
        same = False
    return [] if same else ["--settings", office_hook_settings()]


def codex_tmp_writable() -> bool:
    """office/config.json "codexTmpWritable": default false when the office is installed (round 12); a workspace
    without the office keeps the old workspace-write default (temp folders writable)."""
    config = WORKFLOW_ROOT / "office" / "config.json"
    if not config.exists():
        return True
    try:
        value = json.loads(config.read_text(encoding="utf-8")).get("codexTmpWritable")
    except (OSError, ValueError, AttributeError):
        return False
    return value is True


def codex_write_args(project_root: str) -> list[str]:
    """Codex write workers: a permissions profile, NOT the --sandbox flag (verified on codex-cli 0.172.0: --sandbox
    overrides a profile; the profile beats -c sandbox_mode, which stays as the fallback for CLIs without profiles).
    Read everywhere (unchanged), write in the project root only, protected paths read-only."""
    tmp = codex_tmp_writable()
    args = ["-c", 'sandbox_mode="workspace-write"']
    if not tmp:
        args += ["-c", "sandbox_workspace_write.exclude_slash_tmp=true", "-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true"]
    if os.name == "nt":
        return args  # profiles not verified on Windows: legacy sandbox only (protected paths not enforced there)
    entries: dict[str, str] = {"/": "read", project_root: "write"}
    for item in protected_paths(project_root):
        entries[item] = "read"
    for item in nested_git_read_only([project_root]):
        entries[item] = "read"
    for key, value in codex_nested_deny([project_root]):
        entries[key] = value
    entries[":slash_tmp"] = entries[":tmpdir"] = "write" if tmp else "read"
    table = ",".join(f"{json.dumps(k, ensure_ascii=False)}={json.dumps(v)}" for k, v in entries.items())
    return args + ["-c", f"permissions.{CODEX_PROFILE}.filesystem={{{table}}}", "-c", f'default_permissions="{CODEX_PROFILE}"']


def build_argv(provider: str, model: str, effort: str, packet: dict[str, Any], full: bool = False) -> list[str]:
    project_root = str(Path(packet["projectRoot"]).resolve())
    argv = cli_entrypoint(provider)
    attachments = packet_attachments(packet)
    if full:
        # v1.7.0 Full access, inherited from a full console turn (consume_full_grant). Codex: no sandbox, no approvals
        # (verified on codex-cli 0.172.0); Claude: bypassPermissions, the default tool set, every setting source and the
        # user's MCP servers (like the extension). Workers stay leaves (no session persistence, Codex agents off).
        if provider == "codex":
            images = [arg for item in attachments for arg in ("--image", item)]
            return argv + ["exec", "--dangerously-bypass-approvals-and-sandbox", *images, "-m", model, "-c", f"model_reasoning_effort=\"{effort}\"", "-c", "agents.enabled=false", "-C", project_root, "--ephemeral", "-"]
        add_dirs = [arg for folder in dict.fromkeys(str(Path(item).parent) for item in attachments) for arg in ("--add-dir", folder)]
        return argv + ["-p", *add_dirs, "--model", model, "--effort", effort, *claude_full_args(project_root), "--permission-mode", "bypassPermissions", "--no-session-persistence", "--output-format", "json"]
    if provider == "codex":
        sandbox = ["--sandbox", "read-only"] if packet["accessMode"] == "readonly" else codex_write_args(project_root)
        # `exec --image <FILE>...` is variadic: the images go before -m so the next flag ends the list.
        images = [arg for item in attachments for arg in ("--image", item)]
        return argv + ["-a", "never", "exec", *images, "-m", model, "-c", f"model_reasoning_effort=\"{effort}\"", "-c", "agents.enabled=false", *sandbox, "-C", project_root, "--ephemeral", "-"]
    tools = "Read,Glob,Grep" if packet["accessMode"] == "readonly" else "Read,Glob,Grep,Edit,Write"
    read_rules = scoped_read_rules(packet, project_root)
    reads = "Read,Glob,Grep" if read_rules is None else ",".join(read_rules)
    allowed = reads if packet["accessMode"] == "readonly" else ",".join(part for part in [reads, *scoped_write_rules(project_root)] if part)
    dirs: list[str] = []
    for item in attachments:
        folder = str(Path(item).parent)
        if folder not in dirs:
            dirs.append(folder)
    add_dirs = [arg for folder in dirs for arg in ("--add-dir", folder)]
    deny = [] if packet["accessMode"] == "readonly" else ["--disallowedTools", ",".join(protected_deny_rules(protected_paths(project_root), [project_root]))]
    return argv + ["-p", *add_dirs, "--model", model, "--effort", effort, "--tools", tools, "--allowedTools", allowed, *deny, *claude_isolation_args(project_root), "--permission-mode", "dontAsk", "--strict-mcp-config", "--mcp-config", str(NO_MCP_PATH), "--no-session-persistence", "--output-format", "json"]


def terminate_process(process: subprocess.Popen[str], force: bool = False) -> bool:
    if os.name == "nt":
        command = ["taskkill", "/PID", str(process.pid), "/T"]
        if force:
            command.append("/F")
        try:
            completed = subprocess.run(command, capture_output=True, text=True, check=False, timeout=5)
        except (OSError, subprocess.TimeoutExpired):
            return False
        return completed.returncode == 0
    try:
        os.killpg(process.pid, signal.SIGKILL if force else signal.SIGTERM)
    except ProcessLookupError:
        return True
    except OSError:
        return False
    if force:
        deadline = time.monotonic() + 5
        while True:
            # Reap the leader before checking whether its group still exists.
            process.poll()
            try:
                os.killpg(process.pid, 0)
            except ProcessLookupError:
                return True
            except OSError:
                return False
            if time.monotonic() >= deadline:
                return False
            time.sleep(0.05)
    return True


def shutdown_process(process: subprocess.Popen[str], status: str, cause: BaseException) -> tuple[str, int | None, str, str]:
    stdout, stderr = "", ""
    uncertain = isinstance(cause, OSError)
    errors = [str(cause)] if uncertain else []

    def preserve(output: Any, error: Any) -> None:
        nonlocal stdout, stderr
        if output:
            stdout = output.decode("utf-8", errors="replace") if isinstance(output, bytes) else output
        if error:
            stderr = error.decode("utf-8", errors="replace") if isinstance(error, bytes) else error

    if isinstance(cause, subprocess.TimeoutExpired):
        preserve(cause.output, cause.stderr)
    for force in (False, True):
        try:
            terminated = terminate_process(process, force=force)
        except (OSError, KeyboardInterrupt) as exc:
            terminated = False
            errors.append(f"termination: {type(exc).__name__}: {exc}")
        drained = False
        try:
            output, error = process.communicate(timeout=5)
            preserve(output, error)
            drained = True
        except subprocess.TimeoutExpired as exc:
            preserve(exc.output, exc.stderr)
        except OSError as exc:
            uncertain = True
            errors.append(f"communicate: {exc}")
        except KeyboardInterrupt:
            status = "interrupted"
            errors.append("interrupted during shutdown")
        # POSIX pipes can close while other group members remain alive.
        # Force and verify the group even when the leader has already exited.
        if terminated and drained and (force or os.name == "nt"):
            if not uncertain:
                return status, None, stdout, stderr
            break
    detail = f"cleanup unconfirmed for PID {process.pid} ({status})"
    if errors:
        detail += ": " + "; ".join(errors)
    return "termination_failed", None, stdout, stderr + ("\n" if stderr else "") + detail


def execute(argv: list[str], prompt: str, timeout: int, env: dict[str, str] | None = None, cwd: str | None = None) -> tuple[str, int | None, str, str]:
    creationflags = subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0
    try:
        process = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace", shell=False, creationflags=creationflags, start_new_session=os.name != "nt", env=env, cwd=cwd)
    except OSError as exc:
        return "subprocess_error", None, "", f"{SPAWN_ERROR_PREFIX}{exc}"
    try:
        stdout, stderr = process.communicate(prompt, timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        return shutdown_process(process, "timeout", exc)
    except KeyboardInterrupt as exc:
        return shutdown_process(process, "interrupted", exc)
    except OSError as exc:
        return shutdown_process(process, "subprocess_error", exc)
    return ("success" if process.returncode == 0 else "subprocess_error"), process.returncode, stdout, stderr


def write_artifacts(task_id: str, stdout: str, stderr: str) -> dict[str, Any]:
    run_dir = CONTEXT_DIR / "agent-bridge-runs"
    token = f"{int(time.time())}-{os.getpid()}-{uuid.uuid4().hex}"
    stdout_path = run_dir / f"{task_id}-{token}.stdout.txt"
    stderr_path = run_dir / f"{task_id}-{token}.stderr.txt"
    artifacts: dict[str, Any] = {}
    errors: list[str] = []
    try:
        run_dir.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        return {"errors": [f"cannot preserve CLI output: {exc}"]}
    for name, path, output in (("stdout", stdout_path, stdout), ("stderr", stderr_path, stderr)):
        try:
            path.write_text(output, encoding="utf-8")
        except OSError as exc:
            errors.append(f"cannot preserve {name}: {exc}")
            if path.exists():
                artifacts[name] = str(path)
        else:
            artifacts[name] = str(path)
    if errors:
        artifacts["errors"] = errors
    return artifacts


def result_evidence(stdout: str, stderr: str) -> dict[str, Any]:
    evidence: dict[str, Any] = {"stdoutCharacters": len(stdout), "stderrCharacters": len(stderr)}
    try:
        parsed = json.loads(stdout)
        if isinstance(parsed, dict):
            for key in ("is_error", "subtype", "total_cost_usd", "usage", "model"):
                if key in parsed:
                    evidence[key] = parsed[key]
    except json.JSONDecodeError:
        pass
    return evidence


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--provider", choices=("codex", "claude"))
    parser.add_argument("--profile", choices=("economy", "premium"), help="legacy alias: premium = profileCategories.premium; economy = the role's category, which must be economy")
    parser.add_argument("--category", help="task category from taskModels in the policy (default: roleDefaults for the packet role)")
    parser.add_argument("--model", help="explicit per-task model; differs from the table only with --model-reason")
    parser.add_argument("--effort", help="explicit per-task reasoning effort; differs from the table only with --model-reason")
    parser.add_argument("--model-reason", help="why this task overrides the model table (recorded in the ledger)")
    parser.add_argument("--packet", type=Path)
    parser.add_argument("--execute", action="store_true", help="run the CLI; default is dry-run")
    parser.add_argument("--lock-status", action="store_true", help="report the lock state and exit without acquiring or releasing it")
    parser.add_argument("--full-grant", help=argparse.SUPPRESS)  # v1.7.0: one-shot nonce from office/bin/ask.mjs
    args = parser.parse_args(argv)
    if args.lock_status:
        info = read_lock()
        pid = lock_pid(info)
        report = {"status": "lock_status", "lockPath": str(LOCK_PATH), "held": info is not None, "lock": info, "pidAlive": pid is not None and pid_alive(pid)}
        extra = [path for path in held_slots() if path != LOCK_PATH]
        if extra:
            slots = []
            for path in extra:
                slot_info = read_lock(path)
                slot_pid = lock_pid(slot_info)
                slots.append({"lockPath": str(path), "lock": slot_info, "pidAlive": slot_pid is not None and pid_alive(slot_pid)})
            report["extraSlots"] = slots
        print(json.dumps(report, ensure_ascii=False))
        return 0
    missing = [name for name, value in (("--provider", args.provider), ("--packet", args.packet)) if value is None]
    if missing:
        parser.error("the following arguments are required: " + ", ".join(missing))
    try:
        # v1.7.0: with a grant the packet is hashed and parsed from the SAME bytes; consumed on --execute only (a dry run
        # never spends it); a refused / missing grant = standard, never an error. Without one: unchanged.
        full = False
        if args.execute and args.full_grant:
            packet, packet_raw = read_packet_bytes(args.packet)
            full = consume_full_grant(args.full_grant, packet_raw)
        else:
            packet = read_json(args.packet)
        warnings: list[str] = []
        policy = load_policy(warnings)
        # One resolver for every dispatch (scripts/model_table.py = office/lib/models.mjs): category → model + effort.
        selection = model_table.resolve(policy, args.provider, role=packet.get("role"), category=args.category, profile=args.profile,
                                        model=args.model, effort=args.effort, override_reason=args.model_reason)
        budget_profile = selection["budgetProfile"]
        validate_packet(packet, budget_profile, selection.get("overrideReason"))
        validate_model(args.provider, selection["model"], policy)
        limits = policy["limits"]
        concurrency = max_concurrent(limits)
        prompt = build_prompt(packet, int(limits["maxPromptCharacters"]))
        command = build_argv(args.provider, selection["model"], selection["reasoningEffort"], packet, full)
        report_extra: dict[str, Any] = {"fullAccess": True} if full else {}
        model_record = {key: selection[key] for key in ("category", "categorySource", "reasoningEffort", "modelSource", "overrideReason", "tableModel", "tableReasoningEffort") if selection.get(key) is not None}
        report: dict[str, Any] = {**report_extra, "status": "dry_run", "provider": args.provider, "profile": budget_profile, "model": selection["model"], **model_record, "command": command, "promptCharacters": len(prompt), "runtimeGuarantees": "Claude tool allowlist and Codex filesystem sandbox; Codex external MCP is not guaranteed by this wrapper.", "cooperativeRestrictions": "worker contract prohibits delegation and work outside packet ownership."}
        if selection.get("categorySource") == "default":
            warnings.append(f"role {packet.get('role')!r} has no roleDefaults entry; using defaultCategory {selection['category']} (pass --category to choose)")
        if "CLAUDE_CODE_SUBAGENT_MODEL" in os.environ:
            warnings.append("CLAUDE_CODE_SUBAGENT_MODEL is removed from the worker env: it overrides the model table")
        if warnings:
            report["warnings"] = warnings
        if concurrency > 1:
            report["maxConcurrent"] = concurrency
        if not args.execute:
            print(json.dumps(report, ensure_ascii=False))
            return 0
        run_id = uuid.uuid4().hex[:12]
        lock_path = acquire_lock(packet["taskId"], concurrency, run_id if concurrency > 1 else None)
        retain_lock = False
        inline_output: dict[str, Any] = {}
        try:
            if os.environ.get("AGENT_BRIDGE_DELEGATION_DEPTH", "0") != "0":
                raise BridgeError("bridge workers cannot dispatch another CLI worker")
            # With one slot the lock already serializes dispatches; parallel slots also need the budget check to be atomic.
            mutex = acquire_budget_mutex() if concurrency > 1 else None
            try:
                total = count_executions(packet["taskId"], "all")
                premium = count_executions(packet["taskId"], "premium")
                if total >= int(limits["maxExecutionsPerTask"]):
                    raise BridgeError("task execution limit reached")
                if budget_profile == "premium" and premium >= int(limits["maxPremiumExecutionsPerTask"]):
                    raise BridgeError("premium execution limit reached")
                started = {"event": "started", "taskId": packet["taskId"], "runId": run_id, "role": packet["role"], "accessMode": packet["accessMode"], "provider": args.provider, "profile": budget_profile, "model": selection["model"], **model_record, "packet": str(args.packet.resolve()), "pid": os.getpid(), "at": int(time.time()), **report_extra}
                session_id = office_session_id(packet)
                if session_id:
                    started["sessionId"] = session_id
                append_ledger(started)
            finally:
                if mutex is not None:
                    release_lock(mutex)
            run_started = time.monotonic()
            actor = {"role": str(packet["role"])[:64], "engine": args.provider, "model": selection["model"], "effort": selection["reasoningEffort"], "runId": run_id}
            assign_event: dict[str, Any] = {"taskId": packet["taskId"], "event": "assign", "actor": actor}
            if selection.get("category"):
                assign_event["category"] = selection["category"]
            goal = " ".join(str(packet.get("goal", "")).split())[:140]
            if goal:
                assign_event["summary"] = goal
            task_log_report = {"assign": task_log_event(assign_event)}
            child_env = office_worker_env(os.environ, packet, run_id)
            child_env["AGENT_BRIDGE_DELEGATION_DEPTH"] = "1"
            # argv is deliberately passed directly; no command text is interpreted by a shell.
            # Default to retention if execution exits without a structured result.
            retain_lock = True
            project_root = str(Path(packet["projectRoot"]).resolve())
            git_baseline = find_git_dirs([project_root]) if packet["accessMode"] != "readonly" else []
            status, returncode, stdout, stderr = execute(command, prompt, int(limits["timeoutSeconds"]), child_env, project_root)
            git_guard = None
            # Full access: like a plain CLI session — no quarantine cards (nothing may wait on the user)
            if packet["accessMode"] != "readonly" and not full:
                try:
                    git_guard = git_guard_after(project_root, git_baseline, packet, args.provider)
                except OSError as exc:
                    git_guard = {"warning": f"git guard failed: {exc}"}
            retain_lock = status == "termination_failed"
            evidence = result_evidence(stdout, stderr)
            if retain_lock:
                evidence["terminationError"] = stderr
            if status == "success" and (evidence.get("is_error") is True or evidence.get("subtype") == "error"):
                status = "model_error"
            if is_spawn_failure(status, returncode, stdout, stderr):
                # The child never started, so this dispatch never reached a model; give the budget back.
                append_ledger({"event": "voided", "taskId": packet["taskId"], "runId": run_id, "provider": args.provider, "profile": budget_profile, "reason": "spawn_failed", "at": int(time.time())})
            process_status = "process_succeeded" if status == "success" else status
            persistence_failed = False
            try:
                artifacts = write_artifacts(packet["taskId"], stdout, stderr)
            except BridgeError as exc:
                artifacts = {}
                evidence["artifactError"] = str(exc)
                persistence_failed = True
            if artifacts.get("errors"):
                evidence["artifactError"] = "; ".join(artifacts["errors"])
                persistence_failed = True
            if persistence_failed:
                # Artifact files are unavailable; carry the worker output in the report instead of losing it.
                inline_output = {"stdoutInline": stdout, "stderrInline": stderr}
            try:
                append_ledger({"event": "finished", "taskId": packet["taskId"], "runId": run_id, "provider": args.provider, "profile": budget_profile, "status": "persistence_failed" if persistence_failed else process_status, "processStatus": process_status, "returncode": returncode, "at": int(time.time()), "evidence": evidence, "artifacts": artifacts})
            except OSError as exc:
                evidence["ledgerError"] = str(exc)
                inline_output = {"stdoutInline": stdout, "stderrInline": stderr}
                status = "persistence_failed"
            else:
                status = "persistence_failed" if persistence_failed else process_status
            task_log_report["agent_result"] = task_log_event({
                "taskId": packet["taskId"], "event": "agent_result", "actor": {"role": actor["role"], "engine": args.provider, "runId": run_id},
                "summary": status, "result": {"exitCode": returncode if isinstance(returncode, int) else None, "durationMs": int((time.monotonic() - run_started) * 1000), "status": status},
            })
        finally:
            if not retain_lock:
                release_lock(lock_path)
        report["taskLog"] = task_log_report
        if git_guard:
            report["gitGuard"] = git_guard
        report.update({"status": status, "processStatus": process_status, "taskStatus": "unverified", "qaApproved": False, "returncode": returncode, "evidence": evidence, "artifacts": artifacts, "usage": evidence.get("usage", "unknown"), **inline_output})
        print(json.dumps(report, ensure_ascii=False))
        return 0 if status == "process_succeeded" else 1
    except (BridgeError, KeyError, TypeError, ValueError, OSError) as exc:
        print(json.dumps({"status": "rejected", "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Run one policy-controlled Codex or Claude CLI worker from a task packet.

The lock and ledger apply only to calls through this wrapper.  They cannot stop
an agent from invoking a CLI directly, nor do they measure provider billing.
"""
from __future__ import annotations

import argparse
import ctypes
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
from typing import Any

WORKFLOW_ROOT = Path(__file__).resolve().parents[1]
POLICY_PATH = WORKFLOW_ROOT / "interconnect" / "model-budget-policy.json"
CONTRACT_PATH = WORKFLOW_ROOT / "interconnect" / "worker-contract.md"
NO_MCP_PATH = WORKFLOW_ROOT / "interconnect" / "no-mcp.json"
CONTEXT_DIR = WORKFLOW_ROOT / "context"
LOCK_PATH = CONTEXT_DIR / "agent-bridge.lock"
LEDGER_PATH = CONTEXT_DIR / "agent-bridge-ledger.jsonl"
TASK_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
WORK_MODES = {"write", "revise", "expand", "deterministic", "review"}
ACCESS_MODES = {"readonly", "write"}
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


def validate_packet(packet: dict[str, Any], profile: str) -> None:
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
    if packet["billingBasis"] not in {"subscription", "authorized_credits", "unknown"}:
        raise BridgeError("billingBasis must be subscription, authorized_credits, or unknown")
    if profile == "premium":
        if not isinstance(packet.get("premiumReason"), str) or not packet["premiumReason"].strip():
            raise BridgeError("premium profile requires packet premiumReason")
        if packet["billingBasis"] == "unknown":
            raise BridgeError("premium execution requires known billingBasis")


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
    CONTEXT_DIR.mkdir(parents=True, exist_ok=True)
    with LEDGER_PATH.open("a", encoding="utf-8", newline="\n") as handle:
        handle.write(json.dumps(event, ensure_ascii=False, separators=(",", ":")) + "\n")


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


def read_lock() -> dict[str, Any] | None:
    """None when no lock is held; {} when the lock file exists but cannot be understood."""
    try:
        with LOCK_PATH.open("r", encoding="utf-8-sig") as handle:
            value = json.load(handle)
    except FileNotFoundError:
        return None
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


def lock_pid(info: dict[str, Any] | None) -> int | None:
    pid = info.get("pid") if isinstance(info, dict) else None
    return pid if isinstance(pid, int) and not isinstance(pid, bool) and pid > 0 else None


def release_stale_lock() -> bool:
    info = read_lock()
    pid = lock_pid(info)
    if info is None or pid is None or pid_alive(pid):
        return False
    append_ledger({"event": "stale_lock_released", "taskId": info.get("taskId"), "pid": pid, "startedAt": info.get("startedAt"), "at": int(time.time())})
    try:
        LOCK_PATH.unlink()
    except FileNotFoundError:
        pass
    except OSError:
        return False
    return True


def acquire_lock(task_id: str) -> None:
    CONTEXT_DIR.mkdir(parents=True, exist_ok=True)
    flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY
    try:
        fd = os.open(str(LOCK_PATH), flags)
    except FileExistsError as exc:
        if not release_stale_lock():
            raise BridgeError("another bridge workflow is active (agent-bridge.lock)") from exc
        try:
            fd = os.open(str(LOCK_PATH), flags)
        except OSError as retry:
            raise BridgeError("another bridge workflow is active (agent-bridge.lock)") from retry
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
        json.dump({"taskId": task_id, "pid": os.getpid(), "startedAt": int(time.time())}, handle)


def release_lock() -> None:
    try:
        LOCK_PATH.unlink()
    except FileNotFoundError:
        pass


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


def build_argv(provider: str, model: str, effort: str, packet: dict[str, Any]) -> list[str]:
    project_root = str(Path(packet["projectRoot"]).resolve())
    argv = cli_entrypoint(provider)
    if provider == "codex":
        sandbox = "read-only" if packet["accessMode"] == "readonly" else "workspace-write"
        return argv + ["-a", "never", "exec", "-m", model, "-c", f"model_reasoning_effort=\"{effort}\"", "-c", "agents.enabled=false", "--sandbox", sandbox, "-C", project_root, "--ephemeral", "-"]
    tools = "Read,Glob,Grep" if packet["accessMode"] == "readonly" else "Read,Glob,Grep,Edit,Write"
    return argv + ["-p", "--model", model, "--effort", effort, "--tools", tools, "--allowedTools", tools, "--permission-mode", "dontAsk", "--strict-mcp-config", "--mcp-config", str(NO_MCP_PATH), "--no-session-persistence", "--output-format", "json"]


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
    parser.add_argument("--profile", choices=("economy", "premium"))
    parser.add_argument("--packet", type=Path)
    parser.add_argument("--execute", action="store_true", help="run the CLI; default is dry-run")
    parser.add_argument("--lock-status", action="store_true", help="report the lock state and exit without acquiring or releasing it")
    args = parser.parse_args(argv)
    if args.lock_status:
        info = read_lock()
        pid = lock_pid(info)
        print(json.dumps({"status": "lock_status", "lockPath": str(LOCK_PATH), "held": info is not None, "lock": info, "pidAlive": pid is not None and pid_alive(pid)}, ensure_ascii=False))
        return 0
    missing = [name for name, value in (("--provider", args.provider), ("--profile", args.profile), ("--packet", args.packet)) if value is None]
    if missing:
        parser.error("the following arguments are required: " + ", ".join(missing))
    try:
        packet = read_json(args.packet)
        policy = read_json(POLICY_PATH)
        validate_packet(packet, args.profile)
        profile = policy["profiles"][args.provider][args.profile]
        validate_model(args.provider, profile["model"], policy)
        limits = policy["limits"]
        prompt = build_prompt(packet, int(limits["maxPromptCharacters"]))
        command = build_argv(args.provider, profile["model"], profile["reasoningEffort"], packet)
        report: dict[str, Any] = {"status": "dry_run", "provider": args.provider, "profile": args.profile, "model": profile["model"], "reasoningEffort": profile["reasoningEffort"], "command": command, "promptCharacters": len(prompt), "runtimeGuarantees": "Claude tool allowlist and Codex filesystem sandbox; Codex external MCP is not guaranteed by this wrapper.", "cooperativeRestrictions": "worker contract prohibits delegation and work outside packet ownership."}
        if not args.execute:
            print(json.dumps(report, ensure_ascii=False))
            return 0
        acquire_lock(packet["taskId"])
        retain_lock = False
        inline_output: dict[str, Any] = {}
        try:
            if os.environ.get("AGENT_BRIDGE_DELEGATION_DEPTH", "0") != "0":
                raise BridgeError("bridge workers cannot dispatch another CLI worker")
            total = count_executions(packet["taskId"], "all")
            premium = count_executions(packet["taskId"], "premium")
            if total >= int(limits["maxExecutionsPerTask"]):
                raise BridgeError("task execution limit reached")
            if args.profile == "premium" and premium >= int(limits["maxPremiumExecutionsPerTask"]):
                raise BridgeError("premium execution limit reached")
            append_ledger({"event": "started", "taskId": packet["taskId"], "provider": args.provider, "profile": args.profile, "model": profile["model"], "at": int(time.time())})
            child_env = os.environ.copy()
            child_env["AGENT_BRIDGE_DELEGATION_DEPTH"] = "1"
            # argv is deliberately passed directly; no command text is interpreted by a shell.
            # Default to retention if execution exits without a structured result.
            retain_lock = True
            status, returncode, stdout, stderr = execute(command, prompt, int(limits["timeoutSeconds"]), child_env, str(Path(packet["projectRoot"]).resolve()))
            retain_lock = status == "termination_failed"
            evidence = result_evidence(stdout, stderr)
            if retain_lock:
                evidence["terminationError"] = stderr
            if status == "success" and (evidence.get("is_error") is True or evidence.get("subtype") == "error"):
                status = "model_error"
            if is_spawn_failure(status, returncode, stdout, stderr):
                # The child never started, so this dispatch never reached a model; give the budget back.
                append_ledger({"event": "voided", "taskId": packet["taskId"], "provider": args.provider, "profile": args.profile, "reason": "spawn_failed", "at": int(time.time())})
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
                append_ledger({"event": "finished", "taskId": packet["taskId"], "provider": args.provider, "profile": args.profile, "status": "persistence_failed" if persistence_failed else process_status, "processStatus": process_status, "returncode": returncode, "at": int(time.time()), "evidence": evidence, "artifacts": artifacts})
            except OSError as exc:
                evidence["ledgerError"] = str(exc)
                inline_output = {"stdoutInline": stdout, "stderrInline": stderr}
                status = "persistence_failed"
            else:
                status = "persistence_failed" if persistence_failed else process_status
        finally:
            if not retain_lock:
                release_lock()
        report.update({"status": status, "processStatus": process_status, "taskStatus": "unverified", "qaApproved": False, "returncode": returncode, "evidence": evidence, "artifacts": artifacts, "usage": evidence.get("usage", "unknown"), **inline_output})
        print(json.dumps(report, ensure_ascii=False))
        return 0 if status == "process_succeeded" else 1
    except (BridgeError, KeyError, TypeError, ValueError, OSError) as exc:
        print(json.dumps({"status": "rejected", "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())

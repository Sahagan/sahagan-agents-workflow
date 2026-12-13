"""Codex Stop-hook guard (2.0.2): the orchestrator must not end its turn while a child's result is unread.

Rollouts are synthetic but follow the structure observed on codex-cli 0.172.0: spawn_agent function_call, event_msg
item_completed SubAgentActivity {kind started|completed|interacted, id, agent_thread_id, agent_path}, response_item
agent_message {author, recipient} with metadata.history_sequence, and metadata.sampled_through_sequence on model output."""
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

TEMPLATE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TEMPLATE / "scripts"))

import codex_stopguard  # noqa: E402
import workflow_hook  # noqa: E402

THREAD = "01a2aaaa-0000-7000-8000-000000000001"
OTHER = "01a2aaaa-0000-7000-8000-000000000002"
CHILD = "01a2aaaa-0000-7000-8000-0000000000c1"
CHILD2 = "01a2aaaa-0000-7000-8000-0000000000c2"
ENV_KEYS = ("OFFICE_ENGINE", "OFFICE_ROLE", "CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID", "CLAUDE_PROJECT_DIR",
            "AW_WORKFLOW_HOOK", "AW_CODEX_STOP_GUARD", "CODEX_HOME", "CLAUDE_CODE_ENTRYPOINT")
CLEAN_ENV = {key: value for key, value in os.environ.items() if key not in ENV_KEYS}


def iso(delta_seconds=0):
    return (datetime.now(timezone.utc) + timedelta(seconds=delta_seconds)).strftime("%Y-%m-%dT%H:%M:%S.000Z")


class Rollout:
    """Builds a parent rollout the way Codex writes it (one JSON object per line)."""

    def __init__(self, path, thread=THREAD, subagent=False):
        self.path = Path(path)
        self.lines = []
        self.seq = 0
        self.read = 0
        source = {"subagent": {"thread_spawn": {"parent_thread_id": OTHER, "agent_path": "/root/x"}}} if subagent else "exec"
        self.add("session_meta", {"id": thread, "session_id": thread, "source": source, "cwd": "/w"})

    def add(self, kind, payload, metadata=None, at=0):
        record = {"timestamp": iso(at), "type": kind, "payload": payload}
        if metadata is not None:
            record["metadata"] = metadata
        self.lines.append(json.dumps(record))
        return self

    def model(self, kind="message", **extra):
        """A model output item: it has seen everything up to the newest history item so far."""
        self.read = self.seq
        self.seq += 1
        payload = {"type": kind, "role": "assistant", **extra}
        return self.add("response_item", payload, {"history_sequence": self.seq, "sampled_through_sequence": self.read})

    THREADS = {"timsum": CHILD, "bonus": CHILD2}

    def spawn(self, call_id, name="timsum", at=-60):
        self.read = self.seq
        self.seq += 1
        args = json.dumps({"task_name": name, "model": "m", "message": "x"})
        self.add("response_item", {"type": "function_call", "name": "spawn_agent", "call_id": call_id, "arguments": args},
                 {"history_sequence": self.seq, "sampled_through_sequence": self.read}, at=at)
        self.seq += 1
        self.add("response_item", {"type": "function_call_output", "call_id": call_id, "output": json.dumps({"task_name": f"/root/{name}"})},
                 {"history_sequence": self.seq, "sampled_through_sequence": self.read}, at=at)
        return self.activity("started", call_id, f"/root/{name}", self.THREADS.get(name, CHILD), at=at)

    def activity(self, kind, item_id, path, thread=None, at=0):
        thread = thread or self.THREADS.get(path.split("/")[-1], CHILD)
        item = {"type": "SubAgentActivity", "kind": kind, "id": item_id, "agent_thread_id": thread, "agent_path": path}
        return self.add("event_msg", {"type": "item_completed", "thread_id": THREAD, "item": item}, at=at)

    def result(self, name="timsum", at=-5):
        """The child's answer reaching the parent (agent_message) — not yet seen by any model sample."""
        self.seq += 1
        self.add("inter_agent_communication_metadata", {"trigger_turn": False}, at=at)
        return self.add("response_item", {"type": "agent_message", "author": f"/root/{name}", "recipient": "/root",
                                          "content": [{"type": "input_text", "text": "done"}]},
                        {"history_sequence": self.seq, "sampled_through_sequence": self.read}, at=at)

    def tool_output(self, at=0):
        self.seq += 1
        return self.add("response_item", {"type": "function_call_output", "call_id": "c-tool", "output": "ok"},
                        {"history_sequence": self.seq, "sampled_through_sequence": self.read}, at=at)

    def write(self):
        self.path.write_text("\n".join(self.lines) + "\n", encoding="utf-8")
        return self.path


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="wf-stop-"))
        self.root = self.tmp / "workflow"
        (self.root / "scripts").mkdir(parents=True)
        for name in ("task_log.py", "workflow_hook.py", "codex_tasklog.py", "codex_stopguard.py"):
            shutil.copyfile(TEMPLATE / "scripts" / name, self.root / "scripts" / name)
        (self.root / "interconnect").mkdir()
        (self.root / "WORKFLOW.md").write_text("# Shared Team Workflow\n", encoding="utf-8")
        (self.root / "projects").mkdir()
        self.rollout = Rollout(self.tmp / "sessions" / "rollout-2026-12-13T10-00-00-" f"{THREAD}.jsonl")
        self.rollout.path.parent.mkdir(parents=True)
        self.env = dict(CLEAN_ENV)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def payload(self, **extra):
        return {"session_id": THREAD, "turn_id": "t1", "transcript_path": str(self.rollout.path), "cwd": str(self.root),
                "hook_event_name": "Stop", "model": "m", "permission_mode": "default", "stop_hook_active": False,
                "last_assistant_message": "done", **extra}

    def stop(self, **extra):
        self.rollout.write()
        return workflow_hook.handle(self.payload(**extra), root=self.root, environ=self.env)

    def registry(self, entries):
        (self.root / ".office").mkdir(exist_ok=True)
        (self.root / ".office" / "agents.json").write_text(json.dumps(entries), encoding="utf-8")

    def state(self):
        return json.loads((self.root / ".aw" / "state" / "stop-guard.json").read_text(encoding="utf-8"))["threads"]


class NativeChildren(Base):
    def test_running_child_blocks(self):
        self.rollout.model().spawn("call_a")
        self.rollout.model()  # the parent's last message, with the child still running
        out = self.stop()
        self.assertEqual(out["decision"], "block")
        lines = out["reason"].split("\n")
        self.assertLessEqual(len(lines), 3)
        self.assertIn("timsum", out["reason"])
        self.assertIn("call_a", out["reason"])
        self.assertIn("wait_agent", out["reason"])
        self.assertIn("กำลังรัน", out["reason"])

    def test_finished_but_unread_blocks(self):
        self.rollout.model().spawn("call_a")
        self.rollout.model()
        self.rollout.activity("completed", "subagent-completed-1", "/root/timsum")
        self.rollout.result()  # arrives after the model's last sample
        out = self.stop()
        self.assertEqual(out["decision"], "block")
        self.assertIn("ยังไม่ได้อ่านผล", out["reason"])

    def test_read_result_is_silent(self):
        self.rollout.model().spawn("call_a")
        self.rollout.model()
        self.rollout.activity("completed", "subagent-completed-1", "/root/timsum")
        self.rollout.result()
        self.rollout.model()  # the final answer: its sampled_through_sequence covers the agent_message
        self.assertIsNone(self.stop())

    def test_two_children_one_unread(self):
        self.rollout.model().spawn("call_a", "timsum").spawn("call_b", "bonus")
        self.rollout.activity("completed", "done-a", "/root/timsum")
        self.rollout.result("timsum")
        self.rollout.model()  # reads timsum's result
        out = self.stop()
        self.assertIn("bonus", out["reason"])
        self.assertNotIn("timsum", out["reason"])

    def test_interacted_child_is_running_again(self):
        self.rollout.model().spawn("call_a")
        self.rollout.activity("completed", "done-a", "/root/timsum")
        self.rollout.result()
        self.rollout.model()
        self.rollout.activity("interacted", "talk-1", "/root/timsum")
        self.assertEqual(self.stop()["decision"], "block")

    def test_closed_child_does_not_block(self):
        self.rollout.model().spawn("call_a")
        self.rollout.add("response_item", {"type": "function_call", "name": "close_agent", "call_id": "c2", "arguments": json.dumps({"target": "/root/timsum"})})
        self.rollout.model()
        self.assertIsNone(self.stop())

    def test_no_children_is_silent(self):
        self.rollout.model()
        self.assertIsNone(self.stop())

    def test_subagent_stop_never_blocks(self):
        self.rollout.model().spawn("call_a")
        self.assertIsNone(self.stop(hook_event_name="SubagentStop"))

    def test_other_thread_children_are_ignored(self):
        # a child whose parent is another thread lives in that thread's rollout, not this one
        other = Rollout(self.tmp / "sessions" / f"rollout-2026-12-13T10-00-01-{OTHER}.jsonl", thread=OTHER)
        other.model().spawn("call_z")
        other.write()
        self.rollout.model()
        self.assertIsNone(self.stop())

    def test_child_running_longer_than_the_cap_is_reported_once_then_ignored(self):
        self.rollout.model().spawn("call_a", at=-7 * 3600)
        self.rollout.model()
        first = self.stop()
        self.assertEqual(first["decision"], "block")
        self.assertIn("ค้าง", first["reason"])
        self.assertIsNone(self.stop(stop_hook_active=True))
        self.assertIsNone(self.stop())


class SpawnChildren(Base):
    def entry(self, **extra):
        return {"agentId": "phayu-claude-1", "role": "phayu", "engine": "claude", "pid": os.getpid(), "taskId": "T-1", "parentAgentId": f"codex-{THREAD}",
                "startedAt": iso(-120), "status": "running", "log": ".office/logs/phayu-claude-1.log", **extra}

    def test_running_run_with_live_pid_blocks(self):
        self.rollout.model()
        self.registry({"phayu-claude-1": self.entry()})
        out = self.stop()
        self.assertEqual(out["decision"], "block")
        self.assertIn("phayu · T-1 · phayu-claude-1", out["reason"])
        self.assertIn(".office/logs/phayu-claude-1.log", out["reason"])
        self.assertIn("write_stdin", out["reason"])

    def test_parent_session_field_matches_too(self):
        self.rollout.model()
        entry = self.entry(parentAgentId="office-agent", parentSession=THREAD)
        self.registry({"phayu-claude-1": entry})
        self.assertEqual(self.stop()["decision"], "block")

    def test_finished_after_last_tool_output_is_unread(self):
        self.rollout.model().tool_output(at=-100)
        self.rollout.model()
        self.registry({"phayu-claude-1": self.entry(status="done", exitCode=0, endedAt=iso(-30))})
        self.assertEqual(self.stop()["decision"], "block")

    def test_finished_before_last_tool_output_is_read(self):
        self.rollout.model().tool_output(at=-10)  # the foreground `aw spawn` call returned after the child ended
        self.rollout.model()
        self.registry({"phayu-claude-1": self.entry(status="done", exitCode=0, endedAt=iso(-30))})
        self.assertIsNone(self.stop())

    def test_dead_pid_is_stale_reported_once(self):
        self.rollout.model()
        self.registry({"phayu-claude-1": self.entry(pid=2_000_000_000)})  # no such process
        first = self.stop()
        self.assertEqual(first["decision"], "block")
        self.assertIn("ค้าง", first["reason"])
        self.assertIsNone(self.stop())

    def test_other_sessions_runs_are_ignored(self):
        self.rollout.model()
        self.registry({"phayu-claude-1": self.entry(parentAgentId=f"codex-{OTHER}")})
        self.assertIsNone(self.stop())

    def test_ledger_run_with_parent_session(self):
        self.rollout.model()
        rows = [{"event": "started", "taskId": "T-9", "runId": "r-9", "role": "bonus", "engine": "codex", "pid": os.getpid(), "parentSession": THREAD, "at": int(datetime.now(timezone.utc).timestamp()) - 30}]
        (self.root / "context").mkdir()
        (self.root / "context" / "agent-bridge-ledger.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
        out = self.stop()
        self.assertIn("bonus · T-9 · r-9", out["reason"])
        rows.append({"event": "finished", "taskId": "T-9", "runId": "r-9", "exitCode": 0, "at": int(datetime.now(timezone.utc).timestamp()) - 5})
        (self.root / "context" / "agent-bridge-ledger.jsonl").write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
        self.assertEqual(self.stop(stop_hook_active=True)["decision"], "block")  # finished after the last tool output: unread


class Switches(Base):
    def setUp(self):
        super().setUp()
        self.rollout.model().spawn("call_a")
        self.rollout.model()

    def test_baseline_blocks(self):
        self.assertEqual(self.stop()["decision"], "block")

    def test_hook_off(self):
        self.env["AW_WORKFLOW_HOOK"] = "off"
        self.assertIsNone(self.stop())

    def test_guard_env_off(self):
        self.env["AW_CODEX_STOP_GUARD"] = "off"
        self.assertIsNone(self.stop())

    def test_policy_opt_out(self):
        (self.root / "interconnect" / "model-budget-policy.local.json").write_text(json.dumps({"workflowGuard": {"codexStopGuard": 0}}), encoding="utf-8")
        self.assertIsNone(self.stop())

    def test_leaf_by_role_env_agent_id_and_agent_type(self):
        self.env["OFFICE_ROLE"] = "phayu"
        self.assertIsNone(self.stop())
        self.env.pop("OFFICE_ROLE")
        self.assertIsNone(self.stop(agent_id="abc"))
        self.assertIsNone(self.stop(agent_type="phayu"))

    def test_subagent_rollout_is_a_leaf(self):
        leaf = Rollout(self.tmp / "sessions" / "leaf.jsonl", subagent=True)
        leaf.model().spawn("call_q")
        leaf.write()
        self.assertIsNone(workflow_hook.handle(self.payload(transcript_path=str(leaf.path)), root=self.root, environ=self.env))

    def test_claude_stop_payload_is_ignored(self):
        claude = {"session_id": "abc", "transcript_path": str(self.tmp / "p" / "abc.jsonl"), "cwd": str(self.root), "hook_event_name": "Stop", "stop_hook_active": False}
        self.assertIsNone(workflow_hook.handle(claude, root=self.root, environ=self.env))


class LoopSafety(Base):
    def setUp(self):
        super().setUp()
        self.rollout.model().spawn("call_a")
        self.rollout.model()

    def test_repeat_cap(self):
        self.assertEqual(self.stop()["decision"], "block")  # a fresh turn
        self.assertEqual(self.stop(stop_hook_active=True)["decision"], "block")
        self.assertEqual(self.stop(stop_hook_active=True)["decision"], "block")
        self.assertIsNone(self.stop(stop_hook_active=True))  # the fourth in a row with nothing changed
        self.assertIsNone(self.stop(stop_hook_active=True))

    def test_a_new_turn_starts_counting_again(self):
        for _ in range(3):
            self.stop(stop_hook_active=True)
        self.assertEqual(self.stop(stop_hook_active=False)["decision"], "block")

    def test_status_change_resets_the_count(self):
        self.stop()
        self.stop(stop_hook_active=True)
        self.rollout.activity("completed", "done-a", "/root/timsum")
        self.rollout.result()  # running → finished-unread: another signature
        out = self.stop(stop_hook_active=True)
        self.assertEqual(out["decision"], "block")
        self.assertEqual(self.state()[THREAD]["count"], 1)

    def test_clearing_resets_the_state(self):
        self.stop()
        self.rollout.activity("completed", "done-a", "/root/timsum")
        self.rollout.result()
        self.rollout.model()
        self.assertIsNone(self.stop(stop_hook_active=True))
        self.assertEqual(self.state()[THREAD]["count"], 0)


class FailOpen(Base):
    def test_corrupt_rollout(self):
        self.rollout.path.write_bytes(b"\xff\xfe not json\n{\"a\":\n" + b"\x00" * 50)
        self.assertIsNone(workflow_hook.handle(self.payload(), root=self.root, environ=self.env))

    def test_missing_rollout_and_bad_session_id(self):
        self.assertIsNone(workflow_hook.handle(self.payload(), root=self.root, environ=self.env))  # nothing written yet
        self.rollout.model().spawn("call_a")
        self.rollout.write()
        self.assertIsNone(workflow_hook.handle(self.payload(session_id="../../etc"), root=self.root, environ=self.env))

    def test_corrupt_registry_and_state(self):
        self.rollout.model()
        (self.root / ".office").mkdir()
        (self.root / ".office" / "agents.json").write_text("{not json", encoding="utf-8")
        (self.root / ".aw" / "state").mkdir(parents=True)
        (self.root / ".aw" / "state" / "stop-guard.json").write_text("[1,2", encoding="utf-8")
        self.assertIsNone(self.stop())

    def test_workspace_without_the_module_loses_only_the_guard(self):
        self.rollout.model().spawn("call_a")
        (self.root / "scripts" / "codex_stopguard.py").unlink()
        code = "import json,sys;sys.path.insert(0,sys.argv[1]);import workflow_hook;print(workflow_hook.handle(json.loads(sys.argv[2]),root=__import__('pathlib').Path(sys.argv[3]),environ={}))"
        self.rollout.write()
        result = subprocess.run([sys.executable, "-c", code, str(self.root / "scripts"), json.dumps(self.payload()), str(self.root)],
                                cwd=self.tmp, capture_output=True, encoding="utf-8", timeout=30, env=CLEAN_ENV)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "None")

    def test_unwritable_state_still_decides(self):
        self.rollout.model().spawn("call_a")
        (self.root / ".aw").write_text("a file where the folder should be", encoding="utf-8")
        self.assertEqual(self.stop()["decision"], "block")

    def test_fast_on_a_big_rollout(self):
        import time

        self.rollout.model().spawn("call_a")
        filler = json.dumps({"timestamp": iso(), "type": "response_item", "payload": {"type": "function_call_output", "call_id": "x", "output": "y" * 4000}, "metadata": {"history_sequence": 1, "sampled_through_sequence": 1}})
        self.rollout.lines.extend([filler] * 12000)  # ~50 MB
        self.rollout.model()
        started = time.time()
        out = self.stop()
        self.assertEqual(out["decision"], "block")
        self.assertLess(time.time() - started, 5.0)


class CommandLine(Base):
    def test_main_prints_the_decision_and_exits_zero(self):
        self.rollout.model().spawn("call_a")
        self.rollout.model()
        self.rollout.write()
        result = subprocess.run([sys.executable, str(self.root / "scripts" / "workflow_hook.py")], input=json.dumps(self.payload()), cwd=self.tmp,
                                capture_output=True, encoding="utf-8", timeout=30, env=self.env)
        self.assertEqual(result.returncode, 0, result.stderr)
        out = json.loads(result.stdout)
        self.assertEqual(out["decision"], "block")
        self.assertNotIn("hookSpecificOutput", out)

    def test_english_workspace_reason(self):
        (self.root / ".aw").mkdir()
        (self.root / ".aw" / "manifest.json").write_text(json.dumps({"lang": "en"}), encoding="utf-8")
        self.rollout.model().spawn("call_a")
        self.rollout.model()
        out = self.stop()
        self.assertIn("Use `wait_agent`", out["reason"])


class ShippedRule(unittest.TestCase):
    NEEDLES = ("`wait_agent`", "60000–600000", "`write_stdin`", "`aw spawn`", "foreground")

    def test_rule_text_in_agents_md_and_developer_instructions(self):
        agents = (TEMPLATE / "AGENTS.md").read_text(encoding="utf-8")
        config = (TEMPLATE / ".codex" / "config.toml").read_text(encoding="utf-8")
        workflow = (TEMPLATE / "WORKFLOW.md").read_text(encoding="utf-8")
        adapters = (TEMPLATE / "interconnect" / "runtime-adapters.md").read_text(encoding="utf-8")
        rule = "อั่งเปาบน Codex ต้องรอผล child ก่อนจบ turn: จด id/run ของ child ทุกตัว"
        for name, text in (("AGENTS.md", agents), ("config.toml", config), ("WORKFLOW.md", workflow), ("runtime-adapters.md", adapters)):
            self.assertIn(rule, text, name)
            for needle in self.NEEDLES[:3]:
                self.assertIn(needle, text, f"{name}: {needle}")
        self.assertIn("foreground", workflow + adapters + agents + config)
        # the CLAUDE.md core stays Codex-free: the rule lives in the Codex-only section of AGENTS.md
        self.assertNotIn("wait_agent", (TEMPLATE / "CLAUDE.md").read_text(encoding="utf-8"))
        core = lambda name: (TEMPLATE / name).read_text(encoding="utf-8").split("## แกนกลางของทีม\n")[1].split("\n## เครื่องมือ ")[0]
        self.assertEqual(core("CLAUDE.md"), core("AGENTS.md"))

    def test_developer_instructions_parse(self):
        try:
            import tomllib
        except ImportError:  # Python < 3.11
            self.skipTest("tomllib needs Python 3.11")
        config = tomllib.loads((TEMPLATE / ".codex" / "config.toml").read_text(encoding="utf-8"))
        self.assertIn("รอผล child", config["developer_instructions"])
        self.assertIn("Stop", config["hooks"])


if __name__ == "__main__":
    unittest.main()

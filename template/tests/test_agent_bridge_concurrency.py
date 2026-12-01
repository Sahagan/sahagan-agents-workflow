"""Opt-in concurrency slots and local budget overrides (v1.6.0).

Defaults must behave exactly like 1.5.0: one slot (agent-bridge.lock) and the
caps from model-budget-policy.json. Fixtures come from AgentBridgeTests.setUp.
"""
import io
import json
import os
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import scripts.agent_bridge as bridge
import test_agent_bridge as base_tests  # module import: keeps unittest from collecting the base suite twice

EXECUTE = ["--provider", "codex", "--profile", "economy", "--execute"]


class BridgeConcurrencyTests(unittest.TestCase):
    setUp = base_tests.AgentBridgeTests.setUp
    tearDown = base_tests.AgentBridgeTests.tearDown

    def write_local_policy(self, data):
        bridge.local_policy_path().write_text(json.dumps(data), encoding="utf-8")

    def run_main(self, extra=None):
        with patch("sys.stdout", new_callable=io.StringIO), patch("sys.stderr", new_callable=io.StringIO) as stderr:
            code = bridge.main(EXECUTE + ["--packet", str(self.packet_path)] + (extra or []))
        return code, stderr.getvalue()

    def hold_slot(self, index, task_id="OTHER-TASK"):
        path = bridge.slot_path(index)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"taskId": task_id, "pid": os.getpid(), "startedAt": int(time.time())}), encoding="utf-8")
        return path

    # ---- defaults stay 1.5.0 ------------------------------------------------------------
    def test_default_is_single_flight_on_the_original_lock_file(self):
        self.assertEqual(bridge.max_concurrent({}), 1)
        path = bridge.acquire_lock("TASK-001")
        self.assertEqual(path, bridge.LOCK_PATH)
        with self.assertRaisesRegex(bridge.BridgeError, "another bridge workflow is active"):
            bridge.acquire_lock("TASK-002")
        self.assertFalse(bridge.slot_path(1).exists())
        bridge.release_lock()

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute")
    def test_default_rejects_when_the_single_slot_is_busy(self, execute, _entry):
        self.hold_slot(0)
        code, err = self.run_main()
        self.assertEqual(code, 2)
        self.assertIn("another bridge workflow is active", err)
        execute.assert_not_called()

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    def test_dry_run_report_is_unchanged_without_override(self, _entry):
        with patch("sys.stdout", new_callable=io.StringIO) as stdout:
            self.assertEqual(bridge.main(["--provider", "claude", "--profile", "economy", "--packet", str(self.packet_path)]), 0)
        self.assertNotIn("maxConcurrent", json.loads(stdout.getvalue()))

    # ---- opt-in concurrency -------------------------------------------------------------
    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute", return_value=("success", 0, "done", ""))
    def test_local_override_opens_extra_slots(self, execute, _entry):
        self.write_local_policy({"limits": {"maxConcurrentCliWorkflows": 3}})
        busy = self.hold_slot(0)
        original = busy.read_bytes()
        code, _ = self.run_main()
        self.assertEqual(code, 0)
        execute.assert_called_once()
        self.assertEqual(busy.read_bytes(), original, "a live owner's slot is never touched")
        self.assertFalse(bridge.slot_path(1).exists(), "the borrowed slot is released after the run")
        self.assertFalse(bridge.budget_mutex_path().exists())
        started, finished = bridge.read_ledger()
        self.assertEqual((started["event"], finished["event"]), ("started", "finished"))
        self.assertEqual(started["runId"], finished["runId"])
        self.assertEqual(started["role"], "dev-lead")
        self.assertEqual(started["packet"], str(self.packet_path.resolve()))

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute")
    def test_all_slots_busy_is_rejected_without_ledger_records(self, execute, _entry):
        self.write_local_policy({"limits": {"maxConcurrentCliWorkflows": 2}})
        self.hold_slot(0)
        self.hold_slot(1)
        code, err = self.run_main()
        self.assertEqual(code, 2)
        self.assertIn("all 2 bridge slots are active", err)
        execute.assert_not_called()
        self.assertFalse(bridge.LEDGER_PATH.exists())

    def test_dead_owner_in_an_extra_slot_is_released_as_stale(self):
        self.hold_slot(0)
        stale = self.hold_slot(1, "OLD")
        stale.write_text(json.dumps({"taskId": "OLD", "pid": 424242, "startedAt": 1}), encoding="utf-8")
        with patch("scripts.agent_bridge.pid_alive", side_effect=lambda pid: pid != 424242):
            path = bridge.acquire_lock("TASK-001", 2)
        self.assertEqual(path, bridge.slot_path(1))
        released = bridge.read_ledger()[0]
        self.assertEqual((released["event"], released["slot"], released["pid"]), ("stale_lock_released", bridge.slot_path(1).name, 424242))
        bridge.release_lock(path)

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute", return_value=("termination_failed", None, "", "still alive"))
    def test_termination_failure_retains_only_its_own_slot(self, _execute, _entry):
        self.write_local_policy({"limits": {"maxConcurrentCliWorkflows": 2}})
        self.hold_slot(0)
        code, _ = self.run_main()
        self.assertEqual(code, 1)
        self.assertTrue(bridge.slot_path(1).exists())
        self.assertEqual(json.loads(bridge.slot_path(1).read_text(encoding="utf-8"))["taskId"], "TASK-001")

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.subprocess.Popen", side_effect=OSError("no executable"))
    def test_spawn_failure_refund_carries_the_run_id(self, _popen, _entry):
        self.write_local_policy({"limits": {"maxConcurrentCliWorkflows": 2}})
        self.run_main()
        started, voided, finished = bridge.read_ledger()
        self.assertEqual(voided["event"], "voided")
        self.assertEqual(started["runId"], voided["runId"])
        self.assertEqual(voided["runId"], finished["runId"])
        self.assertEqual(bridge.count_executions("TASK-001", "all"), 0)

    def test_max_concurrent_rejects_invalid_values(self):
        for value in (0, -1, "3", True, 1.5, bridge.MAX_CONCURRENT_CEILING + 1):
            with self.subTest(value=value):
                with self.assertRaises(bridge.BridgeError):
                    bridge.max_concurrent({"maxConcurrentCliWorkflows": value})
        self.assertEqual(bridge.max_concurrent({"maxConcurrentCliWorkflows": 3}), 3)

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute")
    def test_invalid_override_is_rejected_before_spawn(self, execute, _entry):
        self.write_local_policy({"limits": {"maxConcurrentCliWorkflows": 0}})
        code, err = self.run_main()
        self.assertEqual(code, 2)
        self.assertIn("maxConcurrentCliWorkflows", err)
        execute.assert_not_called()

    # ---- budget caps from the override ----------------------------------------------------
    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute", return_value=("success", 0, "ok", ""))
    def test_local_override_lowers_the_dispatch_cap(self, execute, _entry):
        self.write_local_policy({"limits": {"maxExecutionsPerTask": 1}})
        self.assertEqual(self.run_main()[0], 0)
        code, err = self.run_main()
        self.assertEqual(code, 2)
        self.assertIn("task execution limit reached", err)
        self.assertEqual(execute.call_count, 1)

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute", return_value=("success", 0, "ok", ""))
    def test_local_override_raises_the_premium_cap(self, execute, _entry):
        self.packet["premiumReason"] = "bounded escalation"
        self.packet_path.write_text(json.dumps(self.packet), encoding="utf-8")
        self.write_local_policy({"limits": {"maxPremiumExecutionsPerTask": 2}})
        premium = ["--provider", "codex", "--profile", "premium", "--execute", "--packet", str(self.packet_path)]
        with patch("sys.stdout", new_callable=io.StringIO), patch("sys.stderr", new_callable=io.StringIO):
            self.assertEqual(bridge.main(premium), 0)
            self.assertEqual(bridge.main(premium), 0)
            self.assertEqual(bridge.main(premium), 2)
        self.assertEqual(execute.call_count, 2)

    def test_merge_policy_is_deep_and_skips_comment_keys(self):
        base = {"profiles": {"codex": {"economy": {"model": "a", "reasoningEffort": "medium"}}}, "limits": {"maxExecutionsPerTask": 4, "timeoutSeconds": 600}}
        merged = bridge.merge_policy(base, {"_readme": "x", "limits": {"maxExecutionsPerTask": 6}, "profiles": {"codex": {"economy": {"model": "b"}}}})
        self.assertEqual(merged["limits"], {"maxExecutionsPerTask": 6, "timeoutSeconds": 600})
        self.assertEqual(merged["profiles"]["codex"]["economy"], {"model": "b", "reasoningEffort": "medium"})
        self.assertNotIn("_readme", merged)
        self.assertEqual(base["limits"]["maxExecutionsPerTask"], 4, "the shared policy object is not mutated")

    def test_malformed_override_is_a_clear_error(self):
        bridge.local_policy_path().write_text("{bad", encoding="utf-8")
        with self.assertRaisesRegex(bridge.BridgeError, "model-budget-policy.local.json"):
            bridge.load_policy()

    # ---- budget mutex and lock status ------------------------------------------------------
    def test_budget_mutex_times_out_when_busy_and_clears_when_stale(self):
        path = bridge.budget_mutex_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("", encoding="utf-8")
        with self.assertRaisesRegex(bridge.BridgeError, "busy"):
            bridge.acquire_budget_mutex(timeout=0.1)
        old = time.time() - bridge.BUDGET_MUTEX_STALE_SECONDS - 5
        os.utime(path, (old, old))
        self.assertEqual(bridge.acquire_budget_mutex(timeout=0.1), path)
        bridge.release_lock(path)
        self.assertFalse(path.exists())

    def test_lock_status_lists_extra_slots_only_when_held(self):
        with patch("sys.stdout", new_callable=io.StringIO) as stdout:
            bridge.main(["--lock-status"])
        self.assertNotIn("extraSlots", json.loads(stdout.getvalue()))
        self.hold_slot(2, "PARALLEL")
        with patch("sys.stdout", new_callable=io.StringIO) as stdout:
            bridge.main(["--lock-status"])
        report = json.loads(stdout.getvalue())
        self.assertFalse(report["held"])
        self.assertEqual(report["extraSlots"][0]["lock"]["taskId"], "PARALLEL")
        self.assertTrue(report["extraSlots"][0]["pidAlive"])


if __name__ == "__main__":
    unittest.main()


class LedgerAppendAtomicityTests(unittest.TestCase):
    """QA r3 #8: concurrent finished/voided appends (outside the mutex) must never interleave."""

    setUp = base_tests.AgentBridgeTests.setUp
    tearDown = base_tests.AgentBridgeTests.tearDown

    def test_large_lines_from_parallel_processes_stay_whole(self):
        import subprocess
        import textwrap
        writers, per_writer = 4, 25
        script = textwrap.dedent("""
            import sys
            from pathlib import Path
            sys.path.insert(0, sys.argv[1])
            import scripts.agent_bridge as bridge
            bridge.LEDGER_PATH = Path(sys.argv[2]); bridge.CONTEXT_DIR = bridge.LEDGER_PATH.parent
            for i in range(int(sys.argv[4])):
                # ~40 KB per line: far above a buffered writer's 8 KB chunk size
                bridge.append_ledger({"event": "finished", "taskId": "T-" + sys.argv[3], "i": i, "pad": sys.argv[3] * 40000})
        """)
        template_root = str(Path(__file__).resolve().parents[1])
        procs = [subprocess.Popen([sys.executable, "-c", script, template_root, str(bridge.LEDGER_PATH), str(w), str(per_writer)]) for w in range(writers)]
        for proc in procs:
            self.assertEqual(proc.wait(timeout=60), 0)
        rows = bridge.read_ledger()  # raises BridgeError on any malformed line
        self.assertEqual(len(rows), writers * per_writer)
        for w in range(writers):
            self.assertEqual(sorted(r["i"] for r in rows if r["taskId"] == f"T-{w}"), list(range(per_writer)))

    def test_append_is_one_write_call(self):
        calls = []
        real_write = os.write

        def spy(fd, data):
            calls.append(len(data))
            return real_write(fd, data)

        with patch("scripts.agent_bridge.os.write", side_effect=spy):
            bridge.append_ledger({"event": "voided", "taskId": "T", "pad": "x" * 50000})
        self.assertEqual(len(calls), 1)
        self.assertGreater(calls[0], 50000)

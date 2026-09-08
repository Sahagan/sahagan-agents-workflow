import json
import io
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, call, patch

# tests/ and scripts/ are siblings inside the workflow template; import without installing anything.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import scripts.agent_bridge as bridge


class AgentBridgeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.project = self.root / "project"
        self.project.mkdir()
        self.packet_path = self.root / "packet.json"
        self.packet = {"taskId":"TASK-001","projectRoot":str(self.project),"role":"dev-lead","roleBrief":"return a report","workMode":"review","accessMode":"readonly","goal":"ตรวจ UTF-8","ownedFiles":["x"],"sources":[],"constraints":[],"acceptanceCriteria":["report"],"billingBasis":"subscription"}
        self.packet_path.write_text(json.dumps(self.packet, ensure_ascii=False), encoding="utf-8")
        # Fixtures, so the suite tests this script rather than one workspace's configuration.
        interconnect = self.root / "interconnect"
        interconnect.mkdir()
        policy_path = interconnect / "model-budget-policy.json"
        policy_path.write_text(json.dumps({
            "profiles": {
                "codex": {"economy": {"model": "codex-model", "reasoningEffort": "medium"}, "premium": {"model": "codex-model-pro", "reasoningEffort": "high"}},
                "claude": {"economy": {"model": "claude-model", "reasoningEffort": "medium"}, "premium": {"model": "claude-model-pro", "reasoningEffort": "high"}},
            },
            "limits": {"maxPromptCharacters": 100000, "maxExecutionsPerTask": 3, "maxPremiumExecutionsPerTask": 1, "timeoutSeconds": 600},
        }), encoding="utf-8")
        contract_path = interconnect / "worker-contract.md"
        contract_path.write_text("# worker contract\n\nDo only the packet.\n", encoding="utf-8")
        no_mcp_path = interconnect / "no-mcp.json"
        no_mcp_path.write_text(json.dumps({"mcpServers": {}}), encoding="utf-8")
        self.paths = {"CONTEXT_DIR": bridge.CONTEXT_DIR, "LOCK_PATH": bridge.LOCK_PATH, "LEDGER_PATH": bridge.LEDGER_PATH, "POLICY_PATH": bridge.POLICY_PATH, "CONTRACT_PATH": bridge.CONTRACT_PATH, "NO_MCP_PATH": bridge.NO_MCP_PATH}
        bridge.CONTEXT_DIR = self.root / "context"; bridge.LOCK_PATH = bridge.CONTEXT_DIR / "agent-bridge.lock"; bridge.LEDGER_PATH = bridge.CONTEXT_DIR / "ledger.jsonl"
        bridge.POLICY_PATH = policy_path; bridge.CONTRACT_PATH = contract_path; bridge.NO_MCP_PATH = no_mcp_path

    def tearDown(self):
        bridge.CONTEXT_DIR, bridge.LOCK_PATH, bridge.LEDGER_PATH, bridge.POLICY_PATH, bridge.CONTRACT_PATH, bridge.NO_MCP_PATH = self.paths.values()
        self.temp.cleanup()

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.subprocess.Popen")
    def test_dry_run_does_not_spawn_and_preserves_utf8(self, popen, _entry):
        self.packet["goal"] = "แก้ไข ไทย"
        self.packet_path.write_text(json.dumps(self.packet, ensure_ascii=False), encoding="utf-8")
        self.assertEqual(bridge.main(["--provider","claude","--profile","economy","--packet",str(self.packet_path)]), 0)
        popen.assert_not_called()

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    def test_provider_argv_and_readonly(self, _entry):
        codex = bridge.build_argv("codex", "codex-model", "high", self.packet)
        claude = bridge.build_argv("claude", "claude-model", "medium", self.packet)
        self.assertLess(codex.index("-a"), codex.index("exec"))
        self.assertIn('model_reasoning_effort="high"', codex)
        self.assertNotIn("--ignore-rules", codex)
        self.assertNotIn("--ignore-user-config", codex)
        self.assertIn("read-only", codex); self.assertIn("Read,Glob,Grep", claude); self.assertNotIn("Edit,Write", claude)

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    def test_work_and_access_modes_allow_valid_combinations(self, _entry):
        for work_mode, access_mode in (("review", "readonly"), ("write", "write"), ("revise", "write"), ("expand", "write"), ("deterministic", "readonly"), ("deterministic", "write")):
            with self.subTest(workMode=work_mode, accessMode=access_mode):
                self.packet["workMode"] = work_mode
                self.packet["accessMode"] = access_mode
                bridge.validate_packet(self.packet, "economy")
        self.packet["workMode"] = "deterministic"
        self.packet["accessMode"] = "write"
        codex = bridge.build_argv("codex", "codex-model", "high", self.packet)
        claude = bridge.build_argv("claude", "claude-model", "medium", self.packet)
        self.assertIn("workspace-write", codex)
        self.assertIn("Read,Glob,Grep,Edit,Write", claude)

    def test_work_and_access_modes_reject_invalid_combinations(self):
        for work_mode, access_mode, message in (("review", "write", "accessMode must be readonly when workMode is review; got 'write'"), ("write", "readonly", "accessMode must be write when workMode is write; got 'readonly'"), ("revise", "readonly", "accessMode must be write when workMode is revise; got 'readonly'"), ("expand", "readonly", "accessMode must be write when workMode is expand; got 'readonly'")):
            with self.subTest(workMode=work_mode, accessMode=access_mode):
                self.packet["workMode"] = work_mode
                self.packet["accessMode"] = access_mode
                with self.assertRaisesRegex(bridge.BridgeError, re.escape(message)):
                    bridge.validate_packet(self.packet, "economy")

    def test_legacy_mode_is_rejected(self):
        self.packet["mode"] = "readonly"
        with self.assertRaisesRegex(bridge.BridgeError, re.escape("mode is not supported; use workMode and accessMode; got 'readonly'")):
            bridge.validate_packet(self.packet, "economy")

    @unittest.skipUnless(shutil.which("codex"), "codex CLI not installed")
    def test_installed_codex_accepts_global_approval_before_exec(self):
        try:
            entrypoint = bridge.cli_entrypoint("codex")
        except bridge.BridgeError as exc:
            self.skipTest(f"codex CLI entrypoint unavailable: {exc}")
        result = subprocess.run(entrypoint + ["-a", "never", "exec", "--help"], capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_premium_reason_and_billing_required(self):
        with self.assertRaisesRegex(bridge.BridgeError, "premiumReason"):
            bridge.validate_packet(self.packet, "premium")
        self.packet["premiumReason"] = "complex"
        self.packet["billingBasis"] = "unknown"
        with self.assertRaisesRegex(bridge.BridgeError, "billingBasis"):
            bridge.validate_packet(self.packet, "premium")

    def test_unsafe_owned_path_and_source_are_rejected(self):
        self.packet["ownedFiles"] = ["../outside"]
        with self.assertRaisesRegex(bridge.BridgeError, "safe relative"):
            bridge.validate_packet(self.packet, "economy")
        self.packet["ownedFiles"] = ["safe.txt"]
        self.packet["sources"] = [{"path": "relative.txt", "version": "v1"}]
        with self.assertRaisesRegex(bridge.BridgeError, "existing absolute"):
            bridge.validate_packet(self.packet, "economy")

    def test_depth_count_and_lock_reject(self):
        bridge.acquire_lock("TASK-001")
        with self.assertRaisesRegex(bridge.BridgeError, "active"):
            bridge.acquire_lock("TASK-001")
        bridge.release_lock()
        bridge.append_ledger({"event":"started","taskId":"TASK-001","profile":"economy"})
        self.assertEqual(bridge.count_executions("TASK-001", "all"), 1)

    @patch("scripts.agent_bridge.subprocess.Popen")
    def test_timeout_and_failure_are_not_success(self, popen):
        process = popen.return_value; process.pid = 99
        process.communicate.side_effect = [subprocess.TimeoutExpired(["x"], 1), ("", ""), ("", "")]
        with patch("scripts.agent_bridge.terminate_process", return_value=True) as terminate:
            status, code, _, _ = bridge.execute(["x"], "p", 1)
        self.assertEqual((status, code), ("timeout", None))
        expected = [call(process, force=False)]
        if os.name != "nt":
            expected.append(call(process, force=True))
        self.assertEqual(terminate.call_args_list, expected)
        process.communicate.side_effect = None; process.communicate.return_value = ("", "bad"); process.returncode = 3
        status, code, _, _ = bridge.execute(["x"], "p", 1)
        self.assertEqual((status, code), ("subprocess_error", 3))

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute", return_value=("timeout", None, "", ""))
    def test_timeout_records_state_and_releases_lock(self, _execute, _entry):
        self.assertEqual(bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"]), 1)
        self.assertFalse(bridge.LOCK_PATH.exists())
        events = bridge.read_ledger()
        self.assertEqual([event["event"] for event in events], ["started", "finished"])
        self.assertEqual(events[-1]["status"], "timeout")
        self.assertTrue(Path(events[-1]["artifacts"]["stdout"]).is_file())
        self.assertTrue(Path(events[-1]["artifacts"]["stderr"]).is_file())

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute", return_value=("success", 0, "ไทย output", "warning"))
    def test_execute_preserves_report_artifacts(self, _execute, _entry):
        self.assertEqual(bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"]), 0)
        event = bridge.read_ledger()[-1]
        self.assertEqual(Path(event["artifacts"]["stdout"]).read_text(encoding="utf-8"), "ไทย output")
        self.assertEqual(Path(event["artifacts"]["stderr"]).read_text(encoding="utf-8"), "warning")

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute")
    def test_main_enforces_cap_depth_and_malformed_ledger_before_spawn(self, execute, _entry):
        bridge.append_ledger({"event": "started", "taskId": "TASK-001", "profile": "economy"})
        bridge.append_ledger({"event": "started", "taskId": "TASK-001", "profile": "economy"})
        bridge.append_ledger({"event": "started", "taskId": "TASK-001", "profile": "economy"})
        bridge.append_ledger({"event": "started", "taskId": "TASK-001", "profile": "economy"})
        self.assertEqual(bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"]), 2)
        execute.assert_not_called()
        bridge.LEDGER_PATH.write_text("{bad\n", encoding="utf-8")
        self.assertEqual(bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"]), 2)
        execute.assert_not_called()
        bridge.LEDGER_PATH.unlink()
        with patch.dict(os.environ, {"AGENT_BRIDGE_DELEGATION_DEPTH": "1"}):
            self.assertEqual(bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"]), 2)
        execute.assert_not_called()

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute", return_value=("termination_failed", None, "", "still alive"))
    def test_termination_failure_retains_lock(self, _execute, _entry):
        self.assertEqual(bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"]), 1)
        self.assertTrue(bridge.LOCK_PATH.exists())

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute", return_value=("termination_failed", None, "partial", "cleanup unconfirmed for PID 99"))
    def test_cleanup_failure_retains_lock_when_artifacts_fail(self, _execute, _entry):
        with patch("scripts.agent_bridge.write_artifacts", side_effect=bridge.BridgeError("disk full")):
            result = bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"])
        self.assertEqual(result, 1)
        self.assertTrue(bridge.LOCK_PATH.exists())
        event = bridge.read_ledger()[-1]
        self.assertEqual(event["status"], "persistence_failed")
        self.assertEqual(event["processStatus"], "termination_failed")
        self.assertIn("99", event["evidence"]["terminationError"])
        self.assertIn("disk full", event["evidence"]["artifactError"])

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute", return_value=("termination_failed", None, "partial", "cleanup unconfirmed for PID 99"))
    def test_cleanup_failure_retains_lock_when_finished_ledger_fails(self, execute, _entry):
        with patch("scripts.agent_bridge.append_ledger", side_effect=[None, OSError("disk full")]), patch("sys.stdout", new_callable=io.StringIO) as stdout:
            result = bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"])
        self.assertEqual(result, 1)
        execute.assert_called_once()
        self.assertTrue(bridge.LOCK_PATH.exists())
        outputs = list((bridge.CONTEXT_DIR / "agent-bridge-runs").glob("*.stderr.txt"))
        self.assertEqual(len(outputs), 1)
        self.assertIn("99", outputs[0].read_text(encoding="utf-8"))
        report = json.loads(stdout.getvalue())
        self.assertEqual(report["status"], "persistence_failed")
        self.assertEqual(report["processStatus"], "termination_failed")
        self.assertIn("disk full", report["evidence"]["ledgerError"])
        self.assertEqual(report["artifacts"]["stderr"], str(outputs[0]))

    def test_write_artifacts_preserves_partial_files_when_stderr_write_fails(self):
        original_write_text = Path.write_text

        def write_then_fail(path, data, encoding=None):
            result = original_write_text(path, data, encoding=encoding)
            if path.name.endswith(".stderr.txt"):
                raise OSError("disk full")
            return result

        with patch.object(Path, "write_text", autospec=True, side_effect=write_then_fail):
            artifacts = bridge.write_artifacts(self.packet["taskId"], "stdout", "stderr")
        self.assertEqual(Path(artifacts["stdout"]).read_text(encoding="utf-8"), "stdout")
        self.assertEqual(Path(artifacts["stderr"]).read_text(encoding="utf-8"), "stderr")
        self.assertIn("cannot preserve stderr", artifacts["errors"][0])

    def test_write_artifacts_reports_directory_failure_without_paths(self):
        with patch.object(Path, "mkdir", side_effect=OSError("permission denied")):
            artifacts = bridge.write_artifacts(self.packet["taskId"], "stdout", "stderr")
        self.assertNotIn("stdout", artifacts)
        self.assertNotIn("stderr", artifacts)
        self.assertIn("permission denied", artifacts["errors"][0])

    def test_model_validation_is_permissive_without_policy_allowlist(self):
        for policy in ({}, {"allowedModelPrefixes": {}}, {"allowedModelPrefixes": {"claude": [], "codex": []}}, {"allowedModelPrefixes": "not-a-map"}, {"allowedModelPrefixes": {"claude": "not-a-list"}}):
            for provider in ("claude", "codex"):
                with self.subTest(policy=policy, provider=provider):
                    bridge.validate_model(provider, "any-model-name", policy)

    def test_model_validation_rejects_empty_model_for_both_providers(self):
        for provider in ("claude", "codex"):
            for model in ("", "   ", None, 7):
                with self.subTest(provider=provider, model=model):
                    with self.assertRaisesRegex(bridge.BridgeError, "non-empty string"):
                        bridge.validate_model(provider, model, {})

    def test_model_validation_accepts_exact_names_and_prefixes_for_both_providers(self):
        policy = {"allowedModelPrefixes": {"claude": ["alpha", "vendor-a-"], "codex": ["beta", "vendor-b-"]}}
        for provider, models in (("claude", ("alpha", "vendor-a-1", "vendor-a-2-mini")), ("codex", ("beta", "vendor-b-1"))):
            for model in models:
                with self.subTest(provider=provider, model=model):
                    bridge.validate_model(provider, model, policy)

    def test_model_validation_rejects_models_outside_the_allowlist_for_both_providers(self):
        policy = {"allowedModelPrefixes": {"claude": ["alpha", "vendor-a-"], "codex": ["beta"]}}
        for provider, model, other in (("claude", "beta", "vendor-a-"), ("codex", "alpha", "beta")):
            with self.subTest(provider=provider, model=model):
                with self.assertRaises(bridge.BridgeError) as caught:
                    bridge.validate_model(provider, model, policy)
                message = str(caught.exception)
                self.assertIn(provider, message)
                self.assertIn(repr(model), message)
                self.assertIn(other, message)
                self.assertIn(str(bridge.POLICY_PATH), message)

    @patch("scripts.agent_bridge.read_json")
    def test_dry_run_rejects_a_model_outside_the_policy_allowlist(self, read_json):
        for provider in ("claude", "codex"):
            with self.subTest(provider=provider):
                read_json.side_effect = [
                    self.packet,
                    {"profiles": {provider: {"economy": {"model": "blocked-model", "reasoningEffort": "medium"}}},
                     "limits": {"maxPromptCharacters": 1000},
                     "allowedModelPrefixes": {"claude": ["alpha"], "codex": ["beta"]}},
                ]
                self.assertEqual(
                    bridge.main(["--provider", provider, "--profile", "economy", "--packet", str(self.packet_path)]),
                    2,
                )

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.read_json")
    def test_dry_run_accepts_an_allowlisted_model(self, read_json, _entry):
        read_json.side_effect = [
            self.packet,
            {"profiles": {"claude": {"economy": {"model": "alpha-2", "reasoningEffort": "medium"}}},
             "limits": {"maxPromptCharacters": 100000},
             "allowedModelPrefixes": {"claude": ["alpha"], "codex": ["beta"]}},
        ]
        with patch.object(Path, "read_text", return_value="compact contract"), patch("sys.stdout", new_callable=io.StringIO) as stdout:
            self.assertEqual(
                bridge.main(["--provider", "claude", "--profile", "economy", "--packet", str(self.packet_path)]),
                0,
            )
        self.assertEqual(json.loads(stdout.getvalue())["model"], "alpha-2")

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute", return_value=("success", 0, "done", ""))
    def test_artifact_errors_make_successful_process_persistence_failed(self, _execute, _entry):
        with patch("scripts.agent_bridge.write_artifacts", return_value={"errors": ["disk full"]}), patch("sys.stdout", new_callable=io.StringIO) as stdout:
            result = bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"])
        report = json.loads(stdout.getvalue())
        self.assertEqual(result, 1)
        self.assertEqual(report["status"], "persistence_failed")
        self.assertEqual(report["processStatus"], "process_succeeded")
        self.assertEqual(report["taskStatus"], "unverified")
        self.assertFalse(report["qaApproved"])
        self.assertIn("disk full", report["evidence"]["artifactError"])

    @patch("scripts.agent_bridge.subprocess.Popen")
    def test_graceful_failure_still_forces_and_preserves_partial_output(self, popen):
        process = popen.return_value
        process.pid = 99
        process.communicate.side_effect = [
            subprocess.TimeoutExpired(["x"], 1, output=b"partial", stderr=b"warning"),
            subprocess.TimeoutExpired(["x"], 5, output=b"partial more"),
            ("", ""),
        ]
        with patch("scripts.agent_bridge.terminate_process", side_effect=[False, True]) as terminate:
            result = bridge.execute(["x"], "p", 1)
        self.assertEqual(result, ("timeout", None, "partial more", "warning"))
        self.assertEqual(terminate.call_args_list, [call(process, force=False), call(process, force=True)])
        self.assertEqual(process.communicate.call_args_list, [
            call("p", timeout=1), call(timeout=5), call(timeout=5),
        ])

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.subprocess.Popen")
    def test_keyboard_interrupt_cleanup_is_structured_in_main(self, popen, _entry):
        process = popen.return_value
        process.pid = 99
        for forced_success in (True, False):
            with self.subTest(forced_success=forced_success):
                process.communicate.side_effect = [
                    KeyboardInterrupt(),
                    subprocess.TimeoutExpired(["x"], 5, output=b"partial", stderr=b"warning"),
                    ("partial output", "warning"),
                ]
                with patch("scripts.agent_bridge.terminate_process", side_effect=[False, forced_success]) as terminate:
                    result = bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"])
                self.assertEqual(result, 1)
                self.assertEqual(bridge.LOCK_PATH.exists(), not forced_success)
                event = bridge.read_ledger()[-1]
                self.assertEqual(event["status"], "interrupted" if forced_success else "termination_failed")
                self.assertEqual(Path(event["artifacts"]["stdout"]).read_text(encoding="utf-8"), "partial output")
                self.assertEqual(terminate.call_args_list, [call(process, force=False), call(process, force=True)])
                bridge.release_lock()
                bridge.LEDGER_PATH.unlink()

    @patch("scripts.agent_bridge.subprocess.Popen")
    def test_communicate_oserror_keeps_shutdown_uncertain(self, popen):
        process = popen.return_value
        process.pid = 99
        process.communicate.side_effect = [OSError("pipe error"), ("partial", ""), ("partial", "")]
        with patch("scripts.agent_bridge.terminate_process", return_value=True):
            status, _, stdout, stderr = bridge.execute(["x"], "p", 1)
        self.assertEqual(status, "termination_failed")
        self.assertEqual(stdout, "partial")
        self.assertIn("99", stderr)
        self.assertIn("pipe error", stderr)

    @patch("scripts.agent_bridge.subprocess.Popen")
    def test_repeated_interrupt_and_forced_wait_are_bounded(self, popen):
        process = popen.return_value
        process.pid = 99
        process.communicate.side_effect = [
            KeyboardInterrupt(), KeyboardInterrupt(),
            subprocess.TimeoutExpired(["x"], 5, output=b"partial", stderr=b"warning"),
        ]
        with patch("scripts.agent_bridge.terminate_process", return_value=True):
            status, _, stdout, stderr = bridge.execute(["x"], "p", 1)
        self.assertEqual(status, "termination_failed")
        self.assertEqual(stdout, "partial")
        self.assertIn("warning", stderr)
        self.assertIn("99", stderr)
        self.assertEqual(process.communicate.call_args_list, [
            call("p", timeout=1), call(timeout=5), call(timeout=5),
        ])

    @unittest.skipIf(os.name == "nt", "POSIX process groups")
    @patch("scripts.agent_bridge.subprocess.Popen")
    def test_closed_pipes_do_not_prove_group_cleanup(self, popen):
        process = popen.return_value
        process.pid = 99
        process.communicate.side_effect = [subprocess.TimeoutExpired(["x"], 1), ("partial", ""), ("partial", "")]
        with patch("scripts.agent_bridge.terminate_process", side_effect=[True, False]) as terminate:
            status, _, _, stderr = bridge.execute(["x"], "p", 1)
        self.assertEqual(status, "termination_failed")
        self.assertIn("99", stderr)
        self.assertEqual(terminate.call_args_list, [call(process, force=False), call(process, force=True)])

    @unittest.skipIf(os.name == "nt", "POSIX process groups")
    def test_posix_force_requires_group_disappearance(self):
        process = Mock(pid=99)
        with patch("scripts.agent_bridge.os.killpg", side_effect=[None, ProcessLookupError()]) as killpg:
            self.assertTrue(bridge.terminate_process(process, force=True))
        self.assertEqual(killpg.call_args_list, [call(99, bridge.signal.SIGKILL), call(99, 0)])
        with patch("scripts.agent_bridge.os.killpg"), patch("scripts.agent_bridge.time.monotonic", side_effect=[0, 6]):
            self.assertFalse(bridge.terminate_process(process, force=True))
        with patch("scripts.agent_bridge.os.killpg", side_effect=ProcessLookupError()):
            self.assertTrue(bridge.terminate_process(process, force=True))

    def test_windows_taskkill_failure_is_not_proof_of_cleanup(self):
        process = Mock(pid=99)
        for failure in (subprocess.TimeoutExpired(["taskkill"], 5), OSError("taskkill failed")):
            with self.subTest(failure=type(failure).__name__):
                process.communicate.return_value = ("partial", "")
                with patch("scripts.agent_bridge.os.name", "nt"), patch("scripts.agent_bridge.subprocess.run", side_effect=failure) as run:
                    status, _, stdout, stderr = bridge.shutdown_process(process, "timeout", subprocess.TimeoutExpired(["x"], 1))
                self.assertEqual(status, "termination_failed")
                self.assertEqual(stdout, "partial")
                self.assertIn("99", stderr)
                self.assertEqual(run.call_count, 2)
                self.assertEqual(run.call_args.args[0], ["taskkill", "/PID", "99", "/T", "/F"])
                self.assertTrue(all(item.kwargs["timeout"] == 5 for item in run.call_args_list))

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute")
    def test_second_premium_dispatch_is_rejected(self, execute, _entry):
        self.packet["premiumReason"] = "bounded escalation"
        self.packet_path.write_text(json.dumps(self.packet), encoding="utf-8")
        bridge.append_ledger({"event": "started", "taskId": "TASK-001", "profile": "premium"})
        with patch("sys.stderr") as stderr:
            result = bridge.main(["--provider", "codex", "--profile", "premium", "--packet", str(self.packet_path), "--execute"])
        self.assertEqual(result, 2)
        self.assertIn("premium execution limit", "".join(item.args[0] for item in stderr.write.call_args_list))
        execute.assert_not_called()
        self.assertFalse(bridge.LOCK_PATH.exists())

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute")
    def test_active_lock_rejects_main_without_removing_owner_lock(self, execute, _entry):
        bridge.acquire_lock("OTHER-TASK")
        original = bridge.LOCK_PATH.read_bytes()
        result = bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"])
        self.assertEqual(result, 2)
        execute.assert_not_called()
        self.assertEqual(bridge.LOCK_PATH.read_bytes(), original)
        self.assertFalse(bridge.LEDGER_PATH.exists())

    def test_prompt_cap_includes_contract_and_packet(self):
        with patch.object(Path, "read_text", return_value="compact contract"):
            prompt = bridge.build_prompt(self.packet, 10000)
            self.assertEqual(bridge.build_prompt(self.packet, len(prompt)), prompt)
            with self.assertRaisesRegex(bridge.BridgeError, "policy maximum"):
                bridge.build_prompt(self.packet, len(prompt) - 1)

    @patch("scripts.agent_bridge.subprocess.Popen", side_effect=OSError("no executable"))
    def test_spawn_error_is_structured(self, _popen):
        status, code, stdout, stderr = bridge.execute(["missing"], "prompt", 1)
        self.assertEqual((status, code, stdout), ("subprocess_error", None, ""))
        self.assertIn("spawn error", stderr)

    def test_json_model_error_is_not_success(self):
        evidence = bridge.result_evidence('{"is_error":true,"usage":{"x":1}}', "")
        self.assertTrue(evidence["is_error"])

    def test_dead_owner_lock_is_released_as_stale(self):
        bridge.acquire_lock("OLD-TASK")
        stale = json.loads(bridge.LOCK_PATH.read_text(encoding="utf-8"))
        stale["pid"] = 424242
        bridge.LOCK_PATH.write_text(json.dumps(stale), encoding="utf-8")
        with patch("scripts.agent_bridge.pid_alive", return_value=False) as alive:
            bridge.acquire_lock("TASK-001")
        alive.assert_called_once_with(424242)
        self.assertEqual(json.loads(bridge.LOCK_PATH.read_text(encoding="utf-8"))["taskId"], "TASK-001")
        released = bridge.read_ledger()[0]
        self.assertEqual(released["event"], "stale_lock_released")
        self.assertEqual((released["taskId"], released["pid"]), ("OLD-TASK", 424242))
        bridge.release_lock()

    def test_live_or_unreadable_lock_is_never_released(self):
        bridge.acquire_lock("OLD-TASK")
        with patch("scripts.agent_bridge.pid_alive", return_value=True):
            with self.assertRaisesRegex(bridge.BridgeError, "active"):
                bridge.acquire_lock("TASK-001")
        self.assertEqual(json.loads(bridge.LOCK_PATH.read_text(encoding="utf-8"))["taskId"], "OLD-TASK")
        for payload in ("{bad", json.dumps({"taskId": "OLD-TASK"}), json.dumps({"taskId": "OLD-TASK", "pid": "x"})):
            with self.subTest(payload=payload):
                bridge.LOCK_PATH.write_text(payload, encoding="utf-8")
                with patch("scripts.agent_bridge.pid_alive", return_value=False):
                    with self.assertRaisesRegex(bridge.BridgeError, "active"):
                        bridge.acquire_lock("TASK-001")
                self.assertEqual(bridge.LOCK_PATH.read_text(encoding="utf-8"), payload)
        self.assertFalse(bridge.LEDGER_PATH.exists())
        bridge.release_lock()

    def test_pid_alive_reports_this_process(self):
        self.assertTrue(bridge.pid_alive(os.getpid()))

    @unittest.skipUnless(os.name == "nt", "the NULL-handle branch is Windows only")
    def test_access_denied_pid_reports_alive(self):
        """A live pid this user cannot open must stay alive, or a reused pid loses its lock."""
        import ctypes

        lib = bridge._kernel32()
        handle = lib.OpenProcess(bridge.PROCESS_QUERY_LIMITED_INFORMATION, 0, 4)
        if handle:
            lib.CloseHandle(handle)
            self.skipTest("pid 4 is openable here, so the access-denied case cannot be exercised")
        self.assertEqual(ctypes.get_last_error(), 5)  # ERROR_ACCESS_DENIED
        self.assertTrue(bridge.pid_alive(4))

    def test_absent_pid_reports_dead(self):
        self.assertFalse(bridge.pid_alive(999999))

    def test_lock_status_reports_state_without_touching_the_lock(self):
        with patch("sys.stdout", new_callable=io.StringIO) as stdout:
            self.assertEqual(bridge.main(["--lock-status"]), 0)
        report = json.loads(stdout.getvalue())
        self.assertEqual((report["status"], report["held"], report["lock"], report["pidAlive"]), ("lock_status", False, None, False))
        self.assertFalse(bridge.LOCK_PATH.exists())
        bridge.acquire_lock("TASK-001")
        with patch("sys.stdout", new_callable=io.StringIO) as stdout:
            self.assertEqual(bridge.main(["--lock-status"]), 0)
        report = json.loads(stdout.getvalue())
        self.assertTrue(report["held"])
        self.assertTrue(report["pidAlive"])
        self.assertEqual(report["lock"]["taskId"], "TASK-001")
        self.assertEqual(report["lockPath"], str(bridge.LOCK_PATH))
        self.assertTrue(bridge.LOCK_PATH.exists())
        bridge.release_lock()

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute", return_value=("success", 0, "ผลงาน", "warning"))
    def test_persistence_failure_keeps_worker_output_inline(self, _execute, _entry):
        with patch("scripts.agent_bridge.write_artifacts", return_value={"errors": ["disk full"]}), patch("sys.stdout", new_callable=io.StringIO) as stdout:
            self.assertEqual(bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"]), 1)
        report = json.loads(stdout.getvalue())
        self.assertEqual(report["status"], "persistence_failed")
        self.assertEqual((report["stdoutInline"], report["stderrInline"]), ("ผลงาน", "warning"))
        bridge.LEDGER_PATH.unlink()
        with patch("sys.stdout", new_callable=io.StringIO) as stdout:
            self.assertEqual(bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"]), 0)
        report = json.loads(stdout.getvalue())
        self.assertEqual(report["status"], "process_succeeded")
        self.assertNotIn("stdoutInline", report)
        self.assertNotIn("stderrInline", report)

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute", return_value=("termination_failed", None, "partial", "cleanup unconfirmed for PID 99"))
    def test_ledger_failure_keeps_worker_output_inline(self, _execute, _entry):
        with patch("scripts.agent_bridge.append_ledger", side_effect=[None, OSError("disk full")]), patch("sys.stdout", new_callable=io.StringIO) as stdout:
            self.assertEqual(bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"]), 1)
        report = json.loads(stdout.getvalue())
        self.assertEqual(report["stdoutInline"], "partial")
        self.assertIn("99", report["stderrInline"])

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.subprocess.Popen", side_effect=OSError("no executable"))
    def test_spawn_failure_is_voided_and_refunds_budget(self, _popen, _entry):
        self.assertEqual(bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"]), 1)
        events = bridge.read_ledger()
        self.assertEqual([event["event"] for event in events], ["started", "voided", "finished"])
        self.assertEqual(events[1]["reason"], "spawn_failed")
        self.assertEqual(bridge.count_executions("TASK-001", "all"), 0)
        self.assertFalse(bridge.LOCK_PATH.exists())

    def test_only_genuine_spawn_failures_are_voided(self):
        self.assertTrue(bridge.is_spawn_failure("subprocess_error", None, "", "spawn error: no executable"))
        for case in (("subprocess_error", 3, "", "boom"), ("subprocess_error", None, "output", "spawn error: x"), ("timeout", None, "", ""), ("termination_failed", None, "", "cleanup unconfirmed for PID 99"), ("interrupted", None, "", "")):
            with self.subTest(case=case):
                self.assertFalse(bridge.is_spawn_failure(*case))

    def test_voided_runs_subtract_from_started_counts(self):
        bridge.append_ledger({"event": "started", "taskId": "TASK-001", "profile": "premium"})
        bridge.append_ledger({"event": "voided", "taskId": "TASK-001", "profile": "premium"})
        bridge.append_ledger({"event": "started", "taskId": "TASK-001", "profile": "economy"})
        bridge.append_ledger({"event": "started", "taskId": "OTHER", "profile": "economy"})
        self.assertEqual(bridge.count_executions("TASK-001", "all"), 1)
        self.assertEqual(bridge.count_executions("TASK-001", "premium"), 0)
        self.assertEqual(bridge.count_executions("OTHER", "all"), 1)

    def test_malformed_ledger_names_file_line_and_repair(self):
        bridge.append_ledger({"event": "started", "taskId": "TASK-001"})
        with bridge.LEDGER_PATH.open("a", encoding="utf-8", newline="\n") as handle:
            handle.write("{bad\n")
        with self.assertRaises(bridge.BridgeError) as caught:
            bridge.read_ledger()
        message = str(caught.exception)
        self.assertIn(str(bridge.LEDGER_PATH), message)
        self.assertIn("line 2", message)
        self.assertIn("repair or remove", message)


if __name__ == "__main__":
    unittest.main()

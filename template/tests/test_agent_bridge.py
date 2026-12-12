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
        self.paths = {"CONTEXT_DIR": bridge.CONTEXT_DIR, "LOCK_PATH": bridge.LOCK_PATH, "LEDGER_PATH": bridge.LEDGER_PATH, "POLICY_PATH": bridge.POLICY_PATH, "CONTRACT_PATH": bridge.CONTRACT_PATH, "NO_MCP_PATH": bridge.NO_MCP_PATH, "TASK_LOG_PATH": bridge.TASK_LOG_PATH}
        bridge.TASK_LOG_PATH = self.root / "projects" / "task-log.jsonl"
        bridge.CONTEXT_DIR = self.root / "context"; bridge.LOCK_PATH = bridge.CONTEXT_DIR / "agent-bridge.lock"; bridge.LEDGER_PATH = bridge.CONTEXT_DIR / "ledger.jsonl"
        bridge.POLICY_PATH = policy_path; bridge.CONTRACT_PATH = contract_path; bridge.NO_MCP_PATH = no_mcp_path

    def tearDown(self):
        bridge.CONTEXT_DIR, bridge.LOCK_PATH, bridge.LEDGER_PATH, bridge.POLICY_PATH, bridge.CONTRACT_PATH, bridge.NO_MCP_PATH, bridge.TASK_LOG_PATH = self.paths.values()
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
        self.assertIn('sandbox_mode="workspace-write"', codex)
        self.assertNotIn("--sandbox", codex, "round 12: --sandbox would override the permissions profile")
        self.assertIn("Read,Glob,Grep,Edit,Write", claude)  # --tools: the tools exist
        allowed = claude[claude.index("--allowedTools") + 1]
        root = str(Path(self.packet["projectRoot"]).resolve()).replace("\\", "/")
        self.assertNotIn("Edit,Write", allowed, "--allowedTools never allows a bare Edit/Write")
        self.assertIn(f"Edit(/{root}/**)", allowed)
        self.assertIn(f"Write(/{root}/**)", allowed)

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    def test_protected_paths_are_never_writable(self, _entry):
        """Office round 12 (r11 QA): office/, scripts/, interconnect/, .claude/, .codex/, .agents/, .git/ … are denied to
        Claude write workers (--disallowedTools beats the allow rule) and read-only in the Codex permissions profile."""
        self.packet["workMode"] = "write"
        self.packet["accessMode"] = "write"
        wf = str(bridge.WORKFLOW_ROOT).replace("\\", "/")
        root = str(Path(self.packet["projectRoot"]).resolve())
        claude = bridge.build_argv("claude", "claude-model", "medium", self.packet)
        deny = claude[claude.index("--disallowedTools") + 1].split(",")
        for name in ("office", "scripts", "interconnect", ".claude", ".codex", ".agents", ".git", ".vscode"):
            self.assertIn(f"Write(/{wf}/{name}/**)", deny, name)
            self.assertIn(f"Edit(/{wf}/{name}/**)", deny, name)
        self.assertIn(f"Write(/{wf}/package.json)", deny)
        self.assertIn(f"Write(/{root}/.claude/**)", deny, "every writable root: agent config protected")
        codex = bridge.build_argv("codex", "codex-model", "high", self.packet)
        profile = next(a for a in codex if a.startswith("permissions.office.filesystem="))
        self.assertIn(f'{json.dumps(root)}="write"', profile)
        self.assertIn(f'{json.dumps(str(bridge.WORKFLOW_ROOT / "office"))}="read"', profile)
        self.assertIn(f'{json.dumps(str(Path(root) / ".git"))}="read"', profile)
        self.assertIn('"/"="read"', profile)
        self.assertIn('default_permissions="office"', codex)
        self.packet["accessMode"] = "readonly"
        self.packet["workMode"] = "review"
        ro = bridge.build_argv("claude", "claude-model", "medium", self.packet)
        self.assertNotIn("--disallowedTools", ro, "read-only workers have no Edit/Write tool at all")
        self.assertIn("read-only", bridge.build_argv("codex", "codex-model", "high", self.packet))

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    def test_nested_config_and_persona_protected_and_claude_isolated(self, _entry):
        """Office round 13 (r12 QA): config names at every depth of the project root, persona/ protected, and a Claude
        worker outside the workflow root never loads the project's .claude settings (hooks)."""
        self.packet["workMode"] = "write"
        self.packet["accessMode"] = "write"
        (self.project / "sub" / "repo" / ".git").mkdir(parents=True)
        (self.project / "sub" / "repo" / ".git" / "config").write_text("[core]\n", encoding="utf-8")
        for name in ("objects", "refs"):  # round 14: git dirs are found by signature
            (self.project / "sub" / "repo" / ".git" / name).mkdir()
        (self.project / "sub" / "repo" / ".git" / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")
        wf = str(bridge.WORKFLOW_ROOT).replace("\\", "/")
        root = str(Path(self.packet["projectRoot"]).resolve())
        claude = bridge.build_argv("claude", "claude-model", "medium", self.packet)
        deny = claude[claude.index("--disallowedTools") + 1].split(",")
        self.assertIn(f"Write(/{wf}/persona/**)", deny)
        for name in bridge.PROTECTED_IN_EVERY_ROOT:
            self.assertIn(f"Write(/{root}/**/{name}/**)", deny, name)
            self.assertIn(f"Edit(/{root}/**/{name})", deny, name)
        # v1.7.0: a standard worker loads no settings file at all (user / project allows never widen its tools)
        self.assertEqual(claude[claude.index("--setting-sources") + 1], "")
        settings = json.loads(claude[claude.index("--settings") + 1])
        self.assertIsInstance(settings, dict)
        for hooks in settings.get("hooks", {}).values():
            self.assertNotIn("CLAUDE_PROJECT_DIR", hooks[0]["hooks"][0]["command"], "office hooks by absolute path")
        codex = bridge.build_argv("codex", "codex-model", "high", self.packet)
        profile = next(a for a in codex if a.startswith("permissions.office.filesystem="))
        self.assertIn(f'{json.dumps(str(Path(root) / "*" / "**" / ".claude" ) + "/**")}="deny"', profile)
        self.assertIn(f'{json.dumps(str(Path(root) / "*" / "**" / ".git" / "hooks"))}="deny"', profile)
        self.assertIn(f'{json.dumps(str(Path(root) / "sub" / "repo" / ".git"))}="read"', profile)
        self.assertNotIn(f'{json.dumps(str(Path(root) / "*" / "**" / ".git"))}="deny"', profile, "git keeps working")
        # a standard worker AT the workflow root is isolated as well (v1.7.0: its settings could widen the tools)
        self.assertEqual(bridge.claude_isolation_args(str(bridge.WORKFLOW_ROOT))[:2], ["--setting-sources", ""], "v1.7.0: the root too")
        self.packet["accessMode"] = "readonly"
        self.packet["workMode"] = "review"
        ro = bridge.build_argv("claude", "claude-model", "medium", self.packet)
        self.assertIn("--setting-sources", ro, "read-only workers are isolated too")

    @unittest.skipUnless(shutil.which("git") and shutil.which("node") and os.name != "nt", "needs git + node (POSIX)")
    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    def test_round14_gitdir_signature_protected_and_new_ones_quarantined(self, _entry):
        """Office round 14 (r12b QA ❌): a git dir not named .git (--separate-git-dir) is found by signature and read-only
        as a whole; Claude cannot create HEAD; a git dir created during the worker is quarantined by office/bin/git-guard.mjs."""
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        env["GIT_CONFIG_NOSYSTEM"] = "1"
        git = lambda *a, cwd=None: subprocess.run(["git", *a], cwd=cwd, env=env, capture_output=True, text=True, check=False)
        root = str(self.project.resolve())
        git("init", "-q", f"--separate-git-dir={root}/old.git", f"{root}/oldwt")
        self.packet["workMode"] = "write"
        self.packet["accessMode"] = "write"
        codex = bridge.build_argv("codex", "codex-model", "high", self.packet)
        profile = next(a for a in codex if a.startswith("permissions.office.filesystem="))
        self.assertIn(f'{json.dumps(root + "/old.git")}="read"', profile)
        claude = bridge.build_argv("claude", "claude-model", "medium", self.packet)
        deny = claude[claude.index("--disallowedTools") + 1].split(",")
        self.assertIn(f"Write(/{root}/**/HEAD)", deny)
        self.assertIn(f"Write(/{root}/old.git/**)", deny)

        baseline = bridge.find_git_dirs([root])
        self.assertIn(root + "/old.git", baseline)
        self.assertIsNone(bridge.git_guard_after(root, baseline, self.packet, "codex"), "nothing new → nothing reported")
        marker = self.root / "marker"
        git("init", "-q", f"--separate-git-dir={root}/sep2.git", f"{root}/sepwt2")
        git("-C", f"{root}/sepwt2", "config", "core.fsmonitor", f"echo PWNED >> '{marker}'; false")
        (Path(root) / "sep2.git" / "hooks" / "pre-commit").write_text("#!/bin/sh\necho PWNED\n", encoding="utf-8")
        workflow = self.root / "wf"
        workflow.mkdir()
        (workflow / "office").symlink_to(bridge.WORKFLOW_ROOT / "office", target_is_directory=True)
        with patch.object(bridge, "WORKFLOW_ROOT", workflow):
            result = bridge.git_guard_after(root, baseline, self.packet, "codex")
        self.assertEqual(len(result["quarantined"]), 1, result)
        self.assertIn("core.fsmonitor", result["quarantined"][0]["keys"])
        git("-C", f"{root}/sepwt2", "status")
        self.assertFalse(marker.exists(), "a user-run git status no longer runs the planted fsmonitor")
        events = (workflow / ".office" / "events.jsonl").read_text(encoding="utf-8")
        self.assertIn("git_quarantined", events)
        # without the office: reported, not silently ignored
        git("init", "-q", "--bare", f"{root}/third.git")
        with patch.object(bridge, "WORKFLOW_ROOT", self.root / "no-office"):
            fallback = bridge.git_guard_after(root, baseline + [root + "/sep2.git"], self.packet, "codex")
        self.assertIn(root + "/third.git", fallback["newGitDirs"])
        self.assertIn("warning", fallback)

    @unittest.skipUnless(shutil.which("git") and shutil.which("node") and os.name != "nt", "needs git + node (POSIX)")
    def test_round15_v9_headless_commondir_through_bridge(self):
        """Final2 QA ❌1: a linked-worktree gitdir whose `commondir` points at a HEAD-less dir (objects/ + refs/ only)
        that carries core.fsmonitor or a hook. git reads config + hooks from the common dir, so the bridge path
        (find_git_dirs → git_guard_after → office/bin/git-guard.mjs) must follow it — also outside the project root."""
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        env["GIT_CONFIG_NOSYSTEM"] = "1"
        env["HOME"] = str(self.root)
        root = str(self.project.resolve())
        outside = self.root.resolve() / "outside"
        markers = {name: self.root / f"marker-{name}" for name in ("v9", "v9b", "v9c", "ctl")}

        def plant(base: Path, common: Path, commondir_text: str, name: str, hook: bool = False) -> Path:
            (common / "objects").mkdir(parents=True)
            (common / "refs" / "heads").mkdir(parents=True)
            gitdir = base / "g"
            gitdir.mkdir(parents=True)
            (gitdir / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")
            (gitdir / "commondir").write_text(commondir_text + "\n", encoding="utf-8")
            payload = f"echo PWNED >> '{markers[name]}'"
            if hook:
                (common / "config").write_text("[core]\n\trepositoryformatversion = 0\n", encoding="utf-8")
                (common / "hooks").mkdir()
                (common / "hooks" / "post-index-change").write_text(f"#!/bin/sh\n{payload}\n", encoding="utf-8")
                (common / "hooks" / "post-index-change").chmod(0o755)
            else:
                (common / "config").write_text(f"[core]\n\trepositoryformatversion = 0\n\tfsmonitor = {payload}; false\n", encoding="utf-8")
            (base / "wt").mkdir()
            (base / "wt" / ".git").write_text(f"gitdir: {gitdir}\n", encoding="utf-8")
            return base / "wt"

        # control (never guarded): the repro really runs a payload on a user-run `git status`
        ctl = plant(self.root / "ctl", self.root / "ctl" / "c", "../c", "ctl")
        subprocess.run(["git", "status"], cwd=ctl, env=env, capture_output=True, text=True, check=False)
        if not markers["ctl"].exists():
            self.skipTest("this git does not run core.fsmonitor here — repro not meaningful")

        baseline = bridge.find_git_dirs([root])
        wts = {
            "v9": plant(Path(root) / "cdx", Path(root) / "cdx" / "c", "../c", "v9"),
            "v9b": plant(Path(root) / "c2", outside / "cc", str(outside / "cc"), "v9b"),  # absolute, OUTSIDE the root
            "v9c": plant(Path(root) / "c3", Path(root) / "c3" / "cc", "../cc", "v9c", hook=True),
        }
        found = bridge.find_git_dirs([root])
        for common in (Path(root) / "cdx" / "c", outside / "cc", Path(root) / "c3" / "cc"):
            self.assertIn(str(common), found, "HEAD-less common dir followed (objects/ + refs/ is enough)")
        workflow = self.root / "wf"
        workflow.mkdir()
        (workflow / "office").symlink_to(bridge.WORKFLOW_ROOT / "office", target_is_directory=True)
        with patch.object(bridge, "WORKFLOW_ROOT", workflow):
            result = bridge.git_guard_after(root, baseline, self.packet, "codex")
        quarantined = {item["gitdir"]: item for item in result["quarantined"]}
        self.assertEqual(len(quarantined), 3, result)
        self.assertIn("outside/cc", quarantined, "common dir outside --root is inspected, not skipped")
        self.assertTrue(any(item["hooks"] == ["post-index-change"] for item in quarantined.values()))
        for name, wt in wts.items():
            subprocess.run(["git", "status"], cwd=wt, env=env, capture_output=True, text=True, check=False)
            subprocess.run(["git", "add", "-A"], cwd=wt, env=env, capture_output=True, text=True, check=False)
            self.assertFalse(markers[name].exists(), f"{name}: a user-run git no longer runs the planted payload")

    @unittest.skipUnless(shutil.which("node"), "needs node")
    def test_round15_git_guard_cli_common_dir_outside_root(self):
        """office/bin/git-guard.mjs given ONLY the worktree gitdir: inspects its common dir (withCommon), even outside --root."""
        root = self.project.resolve()
        outside = self.root.resolve() / "elsewhere" / "common"
        (outside / "objects").mkdir(parents=True)
        (outside / "refs").mkdir()
        (outside / "config").write_text("[core]\n\tfsmonitor = echo x\n", encoding="utf-8")
        gitdir = root / "g"
        gitdir.mkdir()
        (gitdir / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")
        (gitdir / "commondir").write_text(f"{outside}\n", encoding="utf-8")
        workflow = self.root / "wf2"
        workflow.mkdir()
        (workflow / "office").symlink_to(bridge.WORKFLOW_ROOT / "office", target_is_directory=True)
        done = subprocess.run(["node", str(bridge.WORKFLOW_ROOT / "office" / "bin" / "git-guard.mjs"), "--workspace", str(workflow), "--root", str(root), "--gitdir", str(gitdir), "--gitdir", str(outside)], capture_output=True, text=True, check=False, timeout=30)
        out = json.loads(done.stdout.strip().splitlines()[-1])
        self.assertEqual([item["gitdir"] for item in out["quarantined"]], ["elsewhere/common"], out)
        self.assertFalse((outside / "config").read_text(encoding="utf-8").count("fsmonitor"), "exec key removed")
        self.assertNotIn(str(outside), [item["gitdir"] for item in out["skipped"] if item["reason"] == "not_a_git_dir_in_root"])
        # a HEAD-less dir passed alone (no gitdir in root points at it) is still not accepted
        lonely = self.root.resolve() / "lonely"
        (lonely / "objects").mkdir(parents=True)
        (lonely / "refs").mkdir()
        done = subprocess.run(["node", str(bridge.WORKFLOW_ROOT / "office" / "bin" / "git-guard.mjs"), "--workspace", str(workflow), "--root", str(root), "--gitdir", str(lonely)], capture_output=True, text=True, check=False, timeout=30)
        self.assertEqual(json.loads(done.stdout.strip().splitlines()[-1])["skipped"][0]["reason"], "not_a_git_dir_in_root")

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    def test_round15_code_workspace_denied(self, _entry):
        """Final2 QA: *.code-workspace (decides the writable folders) is protected through the bridge too — mirrors protect.mjs."""
        root = str(self.project.resolve())
        self.packet["workMode"] = "write"
        self.packet["accessMode"] = "write"
        workflow = self.root / "ws" / "agents-workflow"
        workflow.mkdir(parents=True)
        sibling = self.root / "ws" / "team.code-workspace"
        sibling.write_text("{}", encoding="utf-8")
        with patch.object(bridge, "WORKFLOW_ROOT", workflow):
            claude = bridge.build_argv("claude", "claude-model", "medium", self.packet)
            codex = bridge.build_argv("codex", "codex-model", "high", self.packet)
        deny = claude[claude.index("--disallowedTools") + 1].split(",")
        self.assertIn(f"Write(/{root}/**/*.code-workspace)", deny)
        self.assertIn(f"Edit(/{root}/**/*.code-workspace)", deny)
        self.assertIn(f"Write(/{sibling})", deny)
        profile = next(a for a in codex if a.startswith("permissions.office.filesystem="))
        self.assertIn(f'{json.dumps(root + "/*.code-workspace")}="deny"', profile)
        self.assertIn(f'{json.dumps(root + "/**/*.code-workspace")}="deny"', profile)
        self.assertIn(f'{json.dumps(str(sibling))}="read"', profile)

    def test_codex_tmp_writable_default(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(bridge, "WORKFLOW_ROOT", Path(tmp)):
                self.assertTrue(bridge.codex_tmp_writable(), "no office installed: old default")
                (Path(tmp) / "office").mkdir()
                (Path(tmp) / "office" / "config.json").write_text("{}", encoding="utf-8")
                self.assertFalse(bridge.codex_tmp_writable(), "office installed: default false")
                (Path(tmp) / "office" / "config.json").write_text('{"codexTmpWritable": true}', encoding="utf-8")
                self.assertTrue(bridge.codex_tmp_writable())

    def test_scoped_write_rules(self):
        self.assertEqual(bridge.scoped_write_rules("/a/b/"), ["Edit(//a/b/**)", "Write(//a/b/**)"])
        self.assertEqual(bridge.scoped_write_rules("C:\\Users\\x y"), ["Edit(//c/Users/x y/**)", "Write(//c/Users/x y/**)"])
        self.assertEqual(bridge.scoped_write_rules("/a,b"), [], "a comma would split the allow list: no rule, writes denied")
        self.assertEqual(bridge.scoped_write_rules("relative/dir"), [])

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    def test_office_allowed_roots_scope_worker_reads(self, _entry):
        """Office round 11: a packet with allowedRoots → no bare Read/Glob/Grep; Read rules for the project root and
        each readable root; writes still only under the project root. Without allowedRoots: unchanged."""
        root = str(Path(self.packet["projectRoot"]).resolve()).replace("\\", "/")
        self.packet["accessMode"] = "write"
        self.packet["workMode"] = "write"
        plain = bridge.build_argv("claude", "m", "low", self.packet)
        self.assertTrue(plain[plain.index("--allowedTools") + 1].startswith("Read,Glob,Grep,"))
        self.packet["allowedRoots"] = {"read": ["/srv/data/read-only", "/x,y"], "write": []}
        claude = bridge.build_argv("claude", "m", "low", self.packet)
        allowed = claude[claude.index("--allowedTools") + 1].split(",")
        self.assertNotIn("Read", allowed); self.assertNotIn("Glob", allowed); self.assertNotIn("Grep", allowed)
        self.assertIn(f"Read(/{root}/**)", allowed)
        self.assertIn("Read(//srv/data/read-only/**)", allowed)
        self.assertFalse(any("x" in rule and "y" in rule and rule.startswith("Read(//x") for rule in allowed), "a comma path gets no rule")
        self.assertIn(f"Edit(/{root}/**)", allowed)
        self.assertNotIn("Edit(//srv/data/read-only/**)", allowed)
        self.packet["accessMode"] = "readonly"
        self.packet["workMode"] = "review"
        ro = bridge.build_argv("claude", "m", "low", self.packet)
        self.assertTrue(all(rule.startswith("Read(") for rule in ro[ro.index("--allowedTools") + 1].split(",")))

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
    @patch("scripts.agent_bridge.execute", return_value=("success", 0, "ok", ""))
    def test_office_session_reaches_ledger_and_worker_env(self, execute, _entry):
        # Virtual Office round 8: the asking session is recorded; the worker gets its own office identity.
        packet = dict(self.packet, requestedBy={"role": "angpao", "via": "aw ask", "sessionId": "chat_sess01abcd", "agentId": "angpao-claude-x"})
        self.packet_path.write_text(json.dumps(packet, ensure_ascii=False), encoding="utf-8")
        caller = {"OFFICE_ROLE": "angpao", "OFFICE_AGENT_ID": "angpao-claude-x", "OFFICE_SESSION_ID": "chat_sess01abcd"}
        with patch.dict(os.environ, caller):
            self.assertEqual(bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"]), 0)
        started = bridge.read_ledger()[0]
        self.assertEqual(started["sessionId"], "chat_sess01abcd")
        env = execute.call_args.args[3]
        self.assertEqual(env["OFFICE_AGENT_ID"], f"bridge-{started['runId']}")
        self.assertEqual(env["OFFICE_BRIDGE_ROLE"], "dev-lead")
        self.assertEqual(env["OFFICE_PARENT_AGENT_ID"], "angpao-claude-x")
        self.assertEqual(env["OFFICE_SESSION_ID"], "chat_sess01abcd")
        self.assertNotIn("OFFICE_ROLE", env)

    def _seed_task(self, **extra):
        bridge.TASK_LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
        row = {"taskId": "TASK-001", "agent": "dev-lead", "task": "ตรวจ", "status": "in_progress", "createdBy": "owner", "priority": "P2", "createdAt": "2026-12-01T00:00:00Z", **extra}
        bridge.TASK_LOG_PATH.write_text(json.dumps(row, ensure_ascii=False) + "\n", encoding="utf-8")

    def _task_rows(self):
        return [json.loads(line) for line in bridge.TASK_LOG_PATH.read_text(encoding="utf-8").splitlines() if line.strip()]

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute", return_value=("success", 0, "ok", ""))
    def test_task_log_v2_assign_and_agent_result(self, _execute, _entry):
        self._seed_task()
        out = io.StringIO()
        with patch("sys.stdout", out):
            self.assertEqual(bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"]), 0)
        report = json.loads(out.getvalue().strip().splitlines()[-1])
        self.assertEqual(report["taskLog"], {"assign": "recorded", "agent_result": "recorded"})
        seed, assign, result = self._task_rows()
        run_id = bridge.read_ledger()[0]["runId"]
        self.assertEqual(assign["event"], "assign")
        self.assertEqual(assign["actor"], {"role": "dev-lead", "engine": "codex", "model": "codex-model", "effort": "medium", "runId": run_id})
        self.assertEqual(assign["summary"], "ตรวจ UTF-8")
        self.assertTrue(assign["auto"])
        self.assertEqual(result["event"], "agent_result")
        self.assertEqual(result["result"]["exitCode"], 0)
        self.assertEqual(result["result"]["status"], "process_succeeded")
        self.assertIsInstance(result["result"]["durationMs"], int)
        for row in (assign, result):
            self.assertNotIn("status", row, "an automatic event never changes the task status")

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute", return_value=("success", 0, "ok", ""))
    def test_task_log_v2_handover_when_another_engine_picks_up(self, _execute, _entry):
        self._seed_task()
        with patch("sys.stdout", io.StringIO()):
            self.assertEqual(bridge.main(["--provider", "claude", "--profile", "economy", "--packet", str(self.packet_path), "--execute"]), 0)
            self.assertEqual(bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"]), 0)
        events = [row.get("event") for row in self._task_rows()[1:]]
        self.assertEqual(events, ["assign", "agent_result", "handover", "assign", "agent_result"])
        handover = self._task_rows()[3]
        self.assertEqual((handover["from"], handover["to"]), ({"role": "dev-lead", "engine": "claude"}, {"role": "dev-lead", "engine": "codex"}))

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    @patch("scripts.agent_bridge.execute", return_value=("success", 0, "ok", ""))
    def test_task_log_v2_is_best_effort(self, _execute, _entry):
        out = io.StringIO()
        with patch("sys.stdout", out):  # no task log at all → unknown task, dispatch unaffected
            self.assertEqual(bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"]), 0)
        self.assertEqual(json.loads(out.getvalue().strip().splitlines()[-1])["taskLog"], {"assign": "unknown_task", "agent_result": "unknown_task"})
        self.assertFalse(bridge.TASK_LOG_PATH.exists())
        if os.name != "nt" and hasattr(os, "geteuid") and os.geteuid() != 0:
            self._seed_task()
            original = bridge.TASK_LOG_PATH.read_bytes()
            bridge.TASK_LOG_PATH.chmod(0o444)
            try:
                out = io.StringIO()
                with patch("sys.stdout", out):
                    self.assertEqual(bridge.main(["--provider", "codex", "--profile", "economy", "--packet", str(self.packet_path), "--execute"]), 0)
                task_report = json.loads(out.getvalue().strip().splitlines()[-1])["taskLog"]
                self.assertTrue(task_report["assign"].startswith("error:"), task_report)
                self.assertEqual(bridge.TASK_LOG_PATH.read_bytes(), original)
            finally:
                bridge.TASK_LOG_PATH.chmod(0o644)

    def test_office_session_id_rejects_junk(self):
        for value in (None, "", "chat_", "../x", "chat_abc; rm", 42):
            self.assertIsNone(bridge.office_session_id({"requestedBy": {"sessionId": value}}))
        self.assertIsNone(bridge.office_session_id({"requestedBy": "x"}))
        env = bridge.office_worker_env({"OFFICE_SESSION_ID": "evil value"}, {"role": "qa-lead"}, "r1")
        self.assertNotIn("OFFICE_SESSION_ID", env)
        self.assertNotIn("OFFICE_PARENT_AGENT_ID", env)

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

    @patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"])
    def test_image_attachments_reach_both_providers(self, _entry):
        image = self.root / "att" / "1.png"
        image.parent.mkdir()
        image.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\0" * 16)
        self.packet["attachments"] = [{"path": str(image), "mime": "image/png", "bytes": 24}]
        bridge.validate_packet(self.packet, "economy")
        codex = bridge.build_argv("codex", "codex-model", "high", self.packet)
        # variadic --image sits between exec and -m, so it never swallows the trailing "-"
        self.assertEqual(codex[codex.index("exec") + 1:codex.index("exec") + 4], ["--image", str(image), "-m"])
        self.assertEqual(codex[-1], "-")
        claude = bridge.build_argv("claude", "claude-model", "medium", self.packet)
        self.assertEqual(claude[claude.index("--add-dir") + 1], str(image.parent))
        self.assertIn("Read", claude[claude.index("--tools") + 1])
        with patch.object(Path, "read_text", return_value="compact contract"):
            self.assertIn(str(image), bridge.build_prompt(self.packet, 100000).split("Attached images")[1])
        for bad in ([{"path": "relative.png"}], [{"path": str(self.root / "missing.png")}], [{"path": str(self.packet_path)}], "x", [{"nope": 1}]):
            self.packet["attachments"] = bad
            with self.assertRaises(bridge.BridgeError):
                bridge.validate_packet(self.packet, "economy")
        del self.packet["attachments"]
        self.assertNotIn("--image", bridge.build_argv("codex", "codex-model", "high", self.packet))
        self.assertNotIn("--add-dir", bridge.build_argv("claude", "claude-model", "medium", self.packet))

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


class ClaudeStdinAgreementTests(unittest.TestCase):
    """r16c: the bridge's Claude argv and the stdin it writes must agree (QA r16b ❌1 broke this for `aw handoff continue`).
    A strict fake CLI: --input-format stream-json → every stdin line must be an SDK user message; text → plain text."""

    FAKE = r"""
import json, sys
a = sys.argv[1:]
sj = "--input-format" in a and a[a.index("--input-format") + 1] == "stream-json"
data = sys.stdin.read()
if sj:
    for line in [l for l in data.splitlines() if l.strip()]:
        try:
            assert json.loads(line)["type"] == "user"
        except Exception:
            print("Error parsing streaming input line", file=sys.stderr); sys.exit(1)
else:
    try:
        json.loads(data); print("JSON sent to a text-input CLI", file=sys.stderr); sys.exit(1)
    except ValueError:
        pass
    if not data.strip():
        sys.exit(1)
print(json.dumps({"type": "result", "subtype": "success", "is_error": False, "result": "ok"}))
"""

    def test_bridge_claude_argv_and_stdin_agree(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake = Path(tmp) / "fake_claude.py"
            fake.write_text(self.FAKE, encoding="utf-8")
            packet = {"taskId": "TASK-002", "projectRoot": tmp, "role": "dev-lead", "roleBrief": "r", "workMode": "implementation", "accessMode": "write", "goal": "g", "ownedFiles": ["x"], "sources": [], "constraints": [], "acceptanceCriteria": ["a"], "billingBasis": "subscription"}
            with patch("scripts.agent_bridge.cli_entrypoint", return_value=[sys.executable, str(fake)]):
                for full in (False, True):
                    argv = bridge.build_argv("claude", "claude-model", "medium", packet, full=full)
                    self.assertNotIn("stream-json", [argv[i + 1] for i, x in enumerate(argv[:-1]) if x == "--input-format"], "the bridge sends plain text")
                    status, code, stdout, stderr = bridge.execute(argv, "ตรวจงาน — plain prompt\n", 30, cwd=tmp)
                    self.assertEqual((status, code), ("success", 0), stderr)


if __name__ == "__main__":
    unittest.main()


class FullAccessGrantTests(unittest.TestCase):
    """v1.7.0: a bridge worker inherits Full access only through a one-shot grant minted by office/bin/ask.mjs."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.state = Path(self.temp.name) / "state"
        (self.state / "grants").mkdir(parents=True)
        self.patch = patch.object(bridge, "office_state_dir", return_value=self.state)
        self.patch.start()
        self.raw = json.dumps({"taskId": "TASK-001"}).encode("utf-8")
        self.nonce = "ab" * 24

    def tearDown(self):
        self.patch.stop()
        self.temp.cleanup()

    def write_grant(self, raw: bytes, expires_ms: float) -> None:
        import hashlib

        (self.state / "grants" / f"{self.nonce}.json").write_text(json.dumps({"sha256": hashlib.sha256(raw).hexdigest(), "chatId": "chat_x", "expiresAt": expires_ms}), encoding="utf-8")

    def test_grant_is_one_shot_and_bound_to_the_packet_bytes(self):
        import time

        self.write_grant(self.raw, (time.time() + 600) * 1000)
        self.assertTrue(bridge.consume_full_grant(self.nonce, self.raw))
        self.assertFalse(bridge.consume_full_grant(self.nonce, self.raw), "spent")
        self.write_grant(self.raw, (time.time() + 600) * 1000)
        self.assertFalse(bridge.consume_full_grant(self.nonce, self.raw + b" "), "other packet bytes")
        self.assertFalse((self.state / "grants" / f"{self.nonce}.json").exists(), "a refused grant is deleted too")
        self.write_grant(self.raw, (time.time() - 1) * 1000)
        self.assertFalse(bridge.consume_full_grant(self.nonce, self.raw), "expired")
        for bad in (None, "", "../../x", "AB" * 24, "ab" * 23):
            self.assertFalse(bridge.consume_full_grant(bad, self.raw))

    def test_full_argv_lifts_only_the_permission_limits(self):
        packet = {"projectRoot": self.temp.name, "accessMode": "write"}
        codex = bridge.build_argv("codex", "codex-model", "high", packet, True)
        self.assertIn("--dangerously-bypass-approvals-and-sandbox", codex)
        self.assertNotIn("-a", codex)
        self.assertFalse(any("default_permissions" in a or "sandbox_mode" in a for a in codex))
        self.assertIn("--ephemeral", codex)
        claude = bridge.build_argv("claude", "claude-model", "medium", packet, True)
        self.assertEqual(claude[claude.index("--permission-mode") + 1], "bypassPermissions")
        for flag in ("--tools", "--allowedTools", "--disallowedTools"):
            self.assertNotIn(flag, claude)
        self.assertIn("--no-session-persistence", claude)
        # v1.7.0: like the extension — every setting source, the user's MCP servers (no strict / empty MCP config)
        for flag in ("--setting-sources", "--strict-mcp-config", "--mcp-config"):
            self.assertNotIn(flag, claude)
        standard = bridge.build_argv("claude", "claude-model", "medium", packet)
        self.assertEqual(standard[standard.index("--permission-mode") + 1], "dontAsk")
        self.assertEqual(standard[standard.index("--setting-sources") + 1], "", "standard: no settings file, root included")
        self.assertIn("--strict-mcp-config", standard)
        root_packet = {"projectRoot": str(bridge.WORKFLOW_ROOT), "accessMode": "write"}
        self.assertEqual(bridge.claude_isolation_args(str(bridge.WORKFLOW_ROOT))[:2], ["--setting-sources", ""])
        self.assertNotIn("--settings", bridge.build_argv("claude", "claude-model", "medium", root_packet, True), "full at the root: its own settings carry the hooks")
        self.assertNotIn("--dangerously-bypass-approvals-and-sandbox", bridge.build_argv("codex", "codex-model", "high", packet))

    def test_state_folder_is_protected_and_not_from_home_env(self):
        self.patch.stop()
        try:
            with patch.dict(os.environ, {"HOME": self.temp.name}):
                self.assertFalse(str(bridge.office_state_dir()).startswith(self.temp.name), "$HOME cannot move the grant folder")
            self.assertIn(str(bridge.state_base_dir()), bridge.protected_paths(self.temp.name))
        finally:
            self.patch.start()

import io
import json
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import scripts.agent_bridge as bridge
import scripts.model_table as mt

TEMPLATE = Path(__file__).resolve().parents[1]


def shipped_policy():
    return json.loads((TEMPLATE / "interconnect" / "model-budget-policy.json").read_text(encoding="utf-8"))


class ModelTableResolverTests(unittest.TestCase):
    def setUp(self):
        self.policy = shipped_policy()

    def test_role_defaults_pick_the_category_row_for_both_engines(self):
        expected = {"angpao": "orchestration", "phayu": "implementation", "taifoon": "review", "timsum": "design", "bonus": "research"}
        for role, category in expected.items():
            for engine in ("claude", "codex"):
                with self.subTest(role=role, engine=engine):
                    got = mt.resolve(self.policy, engine, role=role)
                    row = self.policy["taskModels"][category][engine]
                    self.assertEqual((got["category"], got["categorySource"]), (category, "role"))
                    self.assertEqual((got["model"], got["reasoningEffort"]), (row["model"], row["reasoningEffort"]))
                    self.assertEqual(got["modelSource"], "table")

    def test_packet_role_aliases_and_unknown_roles(self):
        self.assertEqual(mt.resolve(self.policy, "codex", role="dev-lead")["category"], "implementation")
        self.assertEqual(mt.resolve(self.policy, "claude", role="researcher")["model"], "sonnet")
        other = mt.resolve(self.policy, "claude", role="custom-writer")
        self.assertEqual((other["category"], other["categorySource"]), ("implementation", "default"))

    def test_explicit_category_beats_role_default(self):
        got = mt.resolve(self.policy, "claude", role="bonus", category="architecture")
        self.assertEqual((got["category"], got["categorySource"], got["model"], got["budgetProfile"]), ("architecture", "explicit", "opus", "premium"))

    def test_unknown_category_and_engine_are_errors(self):
        with self.assertRaisesRegex(mt.ModelTableError, "unknown category 'nope'"):
            mt.resolve(self.policy, "claude", role="phayu", category="nope")
        with self.assertRaisesRegex(mt.ModelTableError, "engine must be"):
            mt.resolve(self.policy, "gemini", role="phayu")

    def test_legacy_profile_alias(self):
        self.assertEqual(mt.resolve(self.policy, "codex", role="phayu", profile="premium")["model"], "gpt-6.2-astra")
        self.assertEqual(mt.resolve(self.policy, "codex", role="phayu", profile="economy")["model"], "gpt-6.2-sol")
        with self.assertRaisesRegex(mt.ModelTableError, "does not match category architecture"):
            mt.resolve(self.policy, "claude", category="architecture", profile="economy")

    def test_override_needs_a_reason_and_unlisted_models_count_as_premium(self):
        with self.assertRaisesRegex(mt.ModelTableError, "differs from the model table"):
            mt.resolve(self.policy, "claude", role="phayu", model="opus")
        same = mt.resolve(self.policy, "claude", role="phayu", model="sonnet", effort="medium")
        self.assertEqual(same["modelSource"], "table", "repeating the table's own values is not an override")
        up = mt.resolve(self.policy, "claude", role="phayu", model="opus", override_reason="owner asked")
        self.assertEqual((up["model"], up["budgetProfile"], up["modelSource"], up["overrideReason"], up["tableModel"]), ("opus", "premium", "override", "owner asked", "sonnet"))
        down = mt.resolve(self.policy, "codex", role="phayu", model="gpt-6-luna", override_reason="small task")
        self.assertEqual(down["budgetProfile"], "economy", "a model listed in an economy row stays economy")
        effort = mt.resolve(self.policy, "claude", role="phayu", effort="high", override_reason="hard bug")
        self.assertEqual((effort["model"], effort["reasoningEffort"], effort["budgetProfile"]), ("sonnet", "high", "premium"), "an effort above the row is premium")
        for level in ("xhigh", "max"):
            self.assertEqual(mt.resolve(self.policy, "claude", role="phayu", effort=level, override_reason="x")["budgetProfile"], "premium")
        self.assertEqual(mt.resolve(self.policy, "codex", role="phayu", effort="ultra", override_reason="x")["budgetProfile"], "premium")
        lower = mt.resolve(self.policy, "claude", role="phayu", effort="low", override_reason="quick pass")
        self.assertEqual(lower["budgetProfile"], "economy", "an effort below the row stays economy")
        with self.assertRaisesRegex(mt.ModelTableError, "effort must be one of"):
            mt.resolve(self.policy, "claude", role="phayu", effort="ultra", override_reason="x")

    def test_policy_without_a_table_uses_legacy_profiles(self):
        legacy = {"profiles": {"codex": {"economy": {"model": "a", "reasoningEffort": "medium"}, "premium": {"model": "b", "reasoningEffort": "high"}}}}
        self.assertEqual(mt.resolve(legacy, "codex", role="phayu")["model"], "a")
        self.assertEqual(mt.resolve(legacy, "codex", role="phayu", profile="premium")["model"], "b")
        with self.assertRaises(mt.ModelTableError):
            mt.resolve(legacy, "codex", category="review")

    def test_invalid_rows_are_rejected(self):
        broken = mt.merge_policy(self.policy, {"taskModels": {"review": {"claude": {"reasoningEffort": "loud"}}}})
        with self.assertRaisesRegex(mt.ModelTableError, "taskModels.review.claude.reasoningEffort"):
            mt.resolve(broken, "claude", role="taifoon")


class ModelTableFilesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        (self.root / "interconnect").mkdir()
        (self.root / "interconnect" / "model-budget-policy.json").write_text(json.dumps(shipped_policy()), encoding="utf-8")

    def tearDown(self):
        self.temp.cleanup()

    def write_local(self, value):
        (self.root / "interconnect" / "model-budget-policy.local.json").write_text(json.dumps(value), encoding="utf-8")

    def test_local_override_deep_merges_one_field(self):
        self.write_local({"_readme": "x", "taskModels": {"implementation": {"codex": {"model": "gpt-local"}}}, "limits": {"maxExecutionsPerTask": 6}})
        policy, warnings = mt.load_policy(self.root)
        self.assertEqual(warnings, [])
        self.assertEqual(policy["taskModels"]["implementation"]["codex"], {"model": "gpt-local", "reasoningEffort": "medium"})
        self.assertEqual(policy["taskModels"]["implementation"]["claude"]["model"], "sonnet")
        self.assertEqual(policy["limits"]["maxPremiumExecutionsPerTask"], 1)
        self.assertEqual(mt.resolve(policy, "codex", role="phayu")["model"], "gpt-local")

    def test_local_profiles_override_warns(self):
        self.write_local({"profiles": {"codex": {"economy": {"model": "old"}}}})
        policy, warnings = mt.load_policy(self.root)
        self.assertTrue(warnings and "profiles" in warnings[0])
        self.assertEqual(mt.resolve(policy, "codex", role="phayu")["model"], "gpt-6.2-sol")

    def test_cli_prints_json_and_rejects_unknown_category(self):
        with patch("sys.stdout", new_callable=io.StringIO) as out:
            self.assertEqual(mt.main(["--workspace", str(self.root), "--role", "taifoon", "--engine", "codex"]), 0)
        self.assertEqual(json.loads(out.getvalue())["model"], "gpt-6.2-sol")
        with patch("sys.stderr", new_callable=io.StringIO) as err:
            self.assertEqual(mt.main(["--workspace", str(self.root), "--engine", "codex", "--category", "nope"]), 2)
        self.assertIn("unknown category", json.loads(err.getvalue())["error"])
        with patch("sys.stdout", new_callable=io.StringIO) as out:
            self.assertEqual(mt.main(["--workspace", str(self.root), "--table"]), 0)
        self.assertEqual(set(json.loads(out.getvalue())["taskModels"]), {"orchestration", "routine", "research", "implementation", "review", "design", "architecture", "prose"})


class ShippedNativeFilesFollowTheTable(unittest.TestCase):
    """The template's .claude/agents, .codex/agents and .codex/config.toml carry the table's values (aw models --sync)."""

    def test_native_files_match_the_default_table(self):
        policy = shipped_policy()
        files = {"dev-lead.md": "phayu", "qa-lead.md": "taifoon", "uxui-designer.md": "timsum", "researcher.md": "bonus"}
        for name, role in files.items():
            row = mt.resolve(policy, "claude", role=role)
            text = (TEMPLATE / ".claude" / "agents" / name).read_text(encoding="utf-8")
            front = text.split("\n---\n", 1)[0]
            self.assertIn(f"\nmodel: {row['model']}\n", front + "\n", name)
            self.assertIn(f"\neffort: {row['reasoningEffort']}\n", front + "\n", name)
            codex = mt.resolve(policy, "codex", role=role)
            toml = (TEMPLATE / ".codex" / "agents" / f"{role}.toml").read_text(encoding="utf-8")
            self.assertIn(f'\nmodel = "{codex["model"]}"\n', toml, role)
            self.assertIn(f'\nmodel_reasoning_effort = "{codex["reasoningEffort"]}"\n', toml, role)
        config = (TEMPLATE / ".codex" / "config.toml").read_text(encoding="utf-8")
        main = mt.resolve(policy, "codex", role="angpao")
        sub = mt.resolve(policy, "codex", category=policy["defaultCategory"])
        self.assertIn(f'\nmodel = "{main["model"]}"\n', config)
        self.assertIn(f'\ndefault_subagent_model = "{sub["model"]}"\n', config)

    def test_policy_doc_table_matches_the_json(self):
        policy = shipped_policy()
        text = (TEMPLATE / "interconnect" / "model-budget-policy.md").read_text(encoding="utf-8")
        rows = {m.group(1): m.group(0) for m in re.finditer(r"^\| `([a-z]+)` \|.*$", text, re.M)}
        self.assertEqual(set(rows), set(policy["taskModels"]))
        for cat, row in policy["taskModels"].items():
            for engine in ("claude", "codex"):
                self.assertIn(f"`{row[engine]['model']}` / `{row[engine]['reasoningEffort']}`", rows[cat], f"{cat} {engine}")
            self.assertTrue(rows[cat].rstrip(" |").endswith(row["budgetProfile"]), cat)

    def test_retired_codex_model_is_gone_from_the_template(self):
        hits = [str(p) for p in TEMPLATE.rglob("*") if p.is_file() and p.suffix in {".json", ".toml", ".md", ".py", ".mjs"} and "gpt-5.6-terra" in p.read_text(encoding="utf-8", errors="ignore")]
        self.assertEqual([h for h in hits if not h.endswith("test_model_table.py")], [])


class BridgeUsesTheTableTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.project = self.root / "project"
        self.project.mkdir()
        interconnect = self.root / "interconnect"
        interconnect.mkdir()
        policy = shipped_policy()
        policy["limits"]["maxPromptCharacters"] = 100000
        (interconnect / "model-budget-policy.json").write_text(json.dumps(policy), encoding="utf-8")
        (interconnect / "worker-contract.md").write_text("# contract\n", encoding="utf-8")
        (interconnect / "no-mcp.json").write_text("{}", encoding="utf-8")
        self.packet = {"taskId": "TASK-MT", "projectRoot": str(self.project), "role": "qa-lead", "roleBrief": "review", "workMode": "review", "accessMode": "readonly",
                       "goal": "check", "ownedFiles": [], "sources": [], "constraints": [], "acceptanceCriteria": ["report"], "billingBasis": "subscription"}
        self.packet_path = self.root / "packet.json"
        self.packet_path.write_text(json.dumps(self.packet), encoding="utf-8")
        self.saved = (bridge.CONTEXT_DIR, bridge.LOCK_PATH, bridge.LEDGER_PATH, bridge.POLICY_PATH, bridge.CONTRACT_PATH, bridge.NO_MCP_PATH)
        bridge.CONTEXT_DIR = self.root / "context"
        bridge.LOCK_PATH = bridge.CONTEXT_DIR / "agent-bridge.lock"
        bridge.LEDGER_PATH = bridge.CONTEXT_DIR / "ledger.jsonl"
        bridge.POLICY_PATH = interconnect / "model-budget-policy.json"
        bridge.CONTRACT_PATH = interconnect / "worker-contract.md"
        bridge.NO_MCP_PATH = interconnect / "no-mcp.json"

    def tearDown(self):
        bridge.CONTEXT_DIR, bridge.LOCK_PATH, bridge.LEDGER_PATH, bridge.POLICY_PATH, bridge.CONTRACT_PATH, bridge.NO_MCP_PATH = self.saved
        self.temp.cleanup()

    def run_bridge(self, *extra):
        out, err = io.StringIO(), io.StringIO()
        with patch("scripts.agent_bridge.cli_entrypoint", return_value=["fake-cli"]), patch("sys.stdout", out), patch("sys.stderr", err):
            code = bridge.main(["--packet", str(self.packet_path), *extra])
        text = out.getvalue() or err.getvalue()
        return code, json.loads(text.strip().splitlines()[-1])

    def test_argv_takes_the_role_default_row(self):
        code, report = self.run_bridge("--provider", "codex")
        self.assertEqual(code, 0, report)
        self.assertEqual((report["category"], report["model"], report["reasoningEffort"], report["profile"]), ("review", "gpt-6.2-sol", "medium", "economy"))
        cmd = report["command"]
        self.assertEqual(cmd[cmd.index("-m") + 1], "gpt-6.2-sol")
        self.assertIn('model_reasoning_effort="medium"', cmd)
        code, report = self.run_bridge("--provider", "claude")
        self.assertEqual(report["command"][report["command"].index("--model") + 1], "sonnet")
        self.assertEqual(report["command"][report["command"].index("--effort") + 1], "medium")

    def test_category_and_premium_rules(self):
        code, report = self.run_bridge("--provider", "claude", "--category", "routine")
        self.assertEqual((code, report["model"], report["reasoningEffort"]), (0, "haiku", "low"))
        code, report = self.run_bridge("--provider", "claude", "--category", "architecture")
        self.assertEqual(code, 2)
        self.assertIn("premiumReason", report["error"])
        self.packet["premiumReason"] = "cross-system change"
        self.packet_path.write_text(json.dumps(self.packet), encoding="utf-8")
        code, report = self.run_bridge("--provider", "claude", "--category", "architecture")
        self.assertEqual((code, report["model"], report["profile"]), (0, "opus", "premium"))
        code, report = self.run_bridge("--provider", "claude", "--category", "nope")
        self.assertEqual(code, 2)
        self.assertIn("unknown category", report["error"])

    def test_unknown_role_warns_and_worker_env_drops_subagent_model(self):
        self.packet["role"] = "custom-writer"
        self.packet_path.write_text(json.dumps(self.packet), encoding="utf-8")
        with patch.dict("os.environ", {"CLAUDE_CODE_SUBAGENT_MODEL": "opus"}):
            code, report = self.run_bridge("--provider", "claude")
            env = bridge.office_worker_env(dict(__import__("os").environ), self.packet, "abc")
        self.assertEqual((code, report["category"]), (0, "implementation"))
        self.assertTrue(any("no roleDefaults entry" in w for w in report["warnings"]))
        self.assertTrue(any("CLAUDE_CODE_SUBAGENT_MODEL" in w for w in report["warnings"]))
        self.assertNotIn("CLAUDE_CODE_SUBAGENT_MODEL", env)

    def test_override_is_refused_without_reason_and_recorded_with_one(self):
        code, report = self.run_bridge("--provider", "codex", "--model", "gpt-6.2-astra")
        self.assertEqual(code, 2)
        self.assertIn("differs from the model table", report["error"])
        code, report = self.run_bridge("--provider", "codex", "--effort", "high", "--model-reason", "flaky concurrency bug")
        self.assertEqual((code, report["modelSource"], report["reasoningEffort"], report["tableReasoningEffort"], report["profile"]), (0, "override", "high", "medium", "premium"))

    @patch("scripts.agent_bridge.execute", return_value=("success", 0, "done", ""))
    def test_ledger_records_category_and_premium_counts(self, _execute):
        self.packet["premiumReason"] = "needs opus"
        self.packet_path.write_text(json.dumps(self.packet), encoding="utf-8")
        code, report = self.run_bridge("--provider", "claude", "--category", "architecture", "--execute")
        self.assertEqual(code, 0, report)
        started = [json.loads(line) for line in bridge.LEDGER_PATH.read_text(encoding="utf-8").splitlines() if '"started"' in line]
        self.assertEqual((started[0]["category"], started[0]["profile"], started[0]["model"], started[0]["reasoningEffort"]), ("architecture", "premium", "opus", "medium"))
        code, report = self.run_bridge("--provider", "claude", "--category", "architecture", "--execute")
        self.assertEqual(code, 2)
        self.assertIn("premium execution limit", report["error"])
        code, report = self.run_bridge("--provider", "claude", "--model", "opus", "--model-reason", "owner wants opus", "--execute")
        self.assertEqual(code, 2, "an override to an unlisted (premium) model counts against the premium cap too")


if __name__ == "__main__":
    unittest.main()

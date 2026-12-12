"""Task intake + re-anchoring (1.11.0): priority / lane / acceptance, find, audit, migrate, the re-anchor hook
(Claude + Codex), Codex spawn_agent rollout ingestion, and the shipped config that wires them."""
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

import task_log  # noqa: E402

ENV_KEYS = ("OFFICE_ENGINE", "OFFICE_ROLE", "CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID", "CLAUDE_PROJECT_DIR",
            "AW_WORKFLOW_HOOK", "CODEX_HOME", "CLAUDE_CODE_ENTRYPOINT")
CLEAN_ENV = {key: value for key, value in os.environ.items() if key not in ENV_KEYS}


def make_root(tmp, office=False):
    """A minimal workflow root: the scripts, WORKFLOW.md and the policy — no office/ unless asked."""
    root = Path(tmp) / "workflow"
    (root / "scripts").mkdir(parents=True)
    for name in ("task_log.py", "workflow_hook.py", "codex_tasklog.py"):
        shutil.copyfile(TEMPLATE / "scripts" / name, root / "scripts" / name)
    (root / "interconnect").mkdir()
    shutil.copyfile(TEMPLATE / "interconnect" / "model-budget-policy.json", root / "interconnect" / "model-budget-policy.json")
    (root / "WORKFLOW.md").write_text("# Shared Team Workflow\n", encoding="utf-8")
    (root / "projects").mkdir()
    if office:
        (root / "office" / "hooks").mkdir(parents=True)
        (root / "office" / "hooks" / "claude-hook.mjs").write_text("// stub\n", encoding="utf-8")
    return root


def rows_of(path):
    return [json.loads(line) for line in Path(path).read_text(encoding="utf-8").splitlines() if line.strip()]


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="wf-guard-"))
        self.root = make_root(self.tmp)
        self.log = self.root / "projects" / "task-log.jsonl"

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def cli(self, *args, env=None, input_text=None):
        return subprocess.run([sys.executable, str(self.root / "scripts" / "task_log.py"), *args], cwd=self.tmp, input=input_text,
                              capture_output=True, encoding="utf-8", timeout=30, env={**CLEAN_ENV, **(env or {})})

    def append(self, record, env=None):
        result = self.cli("append", json.dumps(record, ensure_ascii=False), env=env)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def new(self, task_id, priority="P2", status="in_progress", **extra):
        return self.append({"taskId": task_id, "agent": "phayu", "task": f"งาน {task_id}", "status": status, "createdBy": "owner",
                            "priority": priority, **extra})

    def write_raw(self, rows):
        with self.log.open("a", encoding="utf-8") as handle:
            for row in rows:
                handle.write(json.dumps(row, ensure_ascii=False) + "\n")

    def hook(self, payload, env=None, root=None):
        result = subprocess.run([sys.executable, str((root or self.root) / "scripts" / "workflow_hook.py")], input=json.dumps(payload, ensure_ascii=False),
                                capture_output=True, encoding="utf-8", timeout=30, env={**CLEAN_ENV, "TMPDIR": str(self.tmp), **(env or {})})
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout) if result.stdout.strip() else None


class IntakeFields(Base):
    def test_new_task_needs_priority_legacy_tasks_do_not(self):
        missing = self.cli("append", json.dumps({"taskId": "A-1", "agent": "phayu", "task": "x", "status": "pending", "createdBy": "owner"}))
        self.assertEqual(missing.returncode, 1)
        self.assertIn("priority is required for a new task", missing.stderr)
        bad = self.cli("append", json.dumps({"taskId": "A-1", "agent": "phayu", "task": "x", "status": "pending", "createdBy": "owner", "priority": "high"}))
        self.assertIn("priority must be one of P0, P1, P2, P3", bad.stderr)
        empty_lane = self.cli("append", json.dumps({"taskId": "A-1", "agent": "phayu", "task": "x", "status": "pending", "createdBy": "owner", "priority": "P1", "lane": " "}))
        self.assertIn("lane must be a non-empty string", empty_lane.stderr)
        row = self.new("A-1", priority="P0", acceptance="test ผ่าน", lane="CORE")
        self.assertEqual((row["priority"], row["lane"], row["acceptance"]), ("P0", "CORE", "test ผ่าน"))
        # priority may change later; it is inherited by the next snapshot
        later = self.append({"taskId": "A-1", "status": "in_progress", "priority": "P1"})
        self.assertEqual(later["priority"], "P1")
        self.assertEqual(self.append({"taskId": "A-1", "status": "blocked", "blockers": ["x"]})["priority"], "P1")
        # a legacy task (no createdBy, no priority) keeps working without them
        self.write_raw([{"taskId": "OLD-1", "agent": "phayu", "task": "เก่า", "status": "in_progress", "updatedAt": "2026-01-01T00:00:00Z"}])
        legacy = self.append({"taskId": "OLD-1", "status": "completed"})
        self.assertNotIn("priority", legacy)

    def test_lane_rule_shared_vectors(self):
        vectors = json.loads((TEMPLATE / "tests" / "fixtures" / "lane-vectors.json").read_text(encoding="utf-8"))["vectors"]
        for task_id, lane in vectors:
            self.assertEqual(task_log.task_lane({"taskId": task_id}), lane, task_id)
        for task_id, lane in (("CORE-3QA", "CORE"), ("PILOT-APP-12", "PILOT-APP"), ("APP-8n", "APP"), ("APP-deck", "APP"),
                              ("APP-tech-dep", "APP"), ("T-103", "T"), ("fix-sprite-race", "")):
            self.assertEqual(task_log.derived_lane(task_id), lane, task_id)
        self.assertEqual(task_log.task_lane({"taskId": "X-1", "lane": "web"}), "web")  # explicit lane wins


class FindAndAudit(Base):
    def seed(self):
        self.new("CORE-1", priority="P1", title="Task map UI", lastAction="กำลังทำหน้า task map")
        self.new("CORE-2", priority="P0", title="hotfix login", status="pending")
        self.new("SHOP-1", priority="P3", title="ปรับรายงานยอดขาย", status="pending", blockers=["ถามเจ้าของ: รายงานนี้ของโครงการไหน"])
        self.new("DONE-1", priority="P2", title="task map เก่า", status="completed")
        self.write_raw([
            {"taskId": "OLD-1", "agent": "phayu", "task": "task map legacy", "status": "in_progress", "updatedAt": "2020-01-01T00:00:00Z"},
            {"taskId": "OLD-2", "agent": "phayu", "task": "ปิดแล้วนานมาก", "status": "completed", "updatedAt": "2020-01-01T00:00:00Z"},
        ])

    def test_find_open_and_recent_ranked(self):
        self.seed()
        result = self.cli("find", "task map")
        self.assertEqual(result.returncode, 0, result.stderr)
        found = [json.loads(line) for line in result.stdout.splitlines()]
        ids = [f["taskId"] for f in found]
        self.assertEqual(ids[0], "CORE-1")  # open, both words + the phrase, P1
        self.assertIn("DONE-1", ids)        # closed recently → still found
        self.assertIn("OLD-1", ids)          # open legacy → found
        self.assertNotIn("OLD-2", ids)       # closed long ago → only with --all
        self.assertEqual(found[0]["lane"], "CORE")
        self.assertIn("OLD-2", self.cli("find", "ปิดแล้ว", "--all").stdout)
        self.assertEqual(self.cli("find", "ยอดขาย").stdout.count("SHOP-1"), 1)
        self.assertEqual(self.cli("find", "nothing-like-this").stdout, "")

    def test_audit_findings_and_always_exit_zero(self):
        self.seed()
        # completed v2 task without completedBy (written raw, as an old tool would)
        self.write_raw([{"taskId": "NOBY-1", "agent": "phayu", "task": "x", "status": "completed", "createdBy": "owner", "priority": "P2",
                         "updatedAt": task_log.now_utc(), "completedBy": None}])
        result = self.cli("audit", "--json")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        kinds = {(f["kind"], f["taskId"]) for f in report["findings"]}
        self.assertIn(("stale", "OLD-1"), kinds)
        self.assertIn(("missing_priority", "OLD-1"), kinds)
        self.assertIn(("missing_created_by", "OLD-1"), kinds)
        self.assertIn(("no_agent_activity", "CORE-1"), kinds)
        self.assertIn(("missing_completed_by", "NOBY-1"), kinds)
        self.assertIn(("owner_question", "SHOP-1"), kinds)
        self.assertNotIn(("missing_completed_by", "OLD-2"), kinds)  # legacy completed tasks are not nagged
        self.assertEqual(report["total"], len(report["findings"]))
        text = self.cli("audit")
        self.assertEqual(text.returncode, 0)
        self.assertIn("finding(s)", text.stdout)
        # an assign clears no_agent_activity
        self.cli("event", json.dumps({"taskId": "CORE-1", "event": "assign", "actor": {"role": "phayu", "engine": "claude"}}))
        report = json.loads(self.cli("audit", "--json").stdout)
        self.assertNotIn(("no_agent_activity", "CORE-1"), {(f["kind"], f["taskId"]) for f in report["findings"]})

    def test_output_is_utf8_even_when_the_console_code_page_is_not(self):
        """Windows pipes default to cp1252: the audit line's em dash came out as byte 0x97 and broke UTF-8 readers.
        PYTHONIOENCODING=cp1252 reproduces that default on any OS."""
        result = self.cli("audit", env={"PYTHONIOENCODING": "cp1252"})
        self.assertEqual(result.returncode, 0)
        self.assertIn("audit: OK \u2014 no findings", result.stdout)

    def test_audit_on_missing_and_broken_logs_exits_zero(self):
        self.assertIn("no findings", self.cli("audit").stdout)
        self.log.write_text("{broken\n", encoding="utf-8")
        result = self.cli("audit", "--json")
        self.assertEqual(result.returncode, 0)
        self.assertIn("error", json.loads(result.stdout))


class Migrate(Base):
    LEGACY = [
        {"taskId": "OLD-1", "agent": "phayu", "task": "  แก้   validation  ", "status": "in_progress", "startedAt": "2026-01-02T03:04:05Z", "updatedAt": "2026-01-02T03:04:05Z", "runtime": "codex"},
        {"taskId": "OLD-1", "status": "completed", "updatedAt": "2026-01-03T00:00:00Z"},
        {"taskId": "OLD-2", "agent": "taifoon", "task": "ตรวจ", "status": "pending", "updatedAt": "2026-01-04T00:00:00+07:00"},
        {"taskId": "OLD-3", "agent": "phayu", "task": "x", "status": "completed", "updatedAt": "2026-01-05T00:00:00Z", "modelActual": "claude-opus"},
    ]

    def test_backfill_is_derived_append_only_and_idempotent(self):
        self.write_raw(self.LEGACY)
        self.new("NEW-1")
        original = self.log.read_bytes()
        dry = self.cli("migrate", "--dry-run", "--json")
        self.assertEqual(json.loads(dry.stdout), {"count": 3, "dryRun": True, "offset": len(original), "taskIds": ["OLD-1", "OLD-2", "OLD-3"]})
        self.assertEqual(self.log.read_bytes(), original)
        first = self.cli("migrate")
        self.assertEqual(first.returncode, 0, first.stderr)
        after = self.log.read_bytes()
        self.assertTrue(after.startswith(original), "old bytes must stay a prefix")
        backfill = {row["taskId"]: row for row in rows_of(self.log)[len(self.LEGACY) + 1:]}
        self.assertEqual(set(backfill), {"OLD-1", "OLD-2", "OLD-3"})
        one = backfill["OLD-1"]
        self.assertEqual((one["event"], one["auto"], one["migratedFrom"]), ("migrate", True, "v1"))
        self.assertEqual(one["createdAt"], "2026-01-02T03:04:05Z")
        self.assertEqual(one["title"], "แก้ validation")
        self.assertNotIn("lane", one)  # derived at read time; only an explicit lane is ever stored
        self.assertEqual(one["actor"], {"role": "phayu", "engine": "codex"})
        self.assertEqual(one["completedBy"], {"role": "phayu", "engine": "codex"})
        self.assertEqual(backfill["OLD-2"]["createdAt"], "2026-01-03T17:00:00Z")
        self.assertEqual(backfill["OLD-2"]["actor"], {"role": "taifoon"})  # no engine evidence → none invented
        self.assertNotIn("completedBy", backfill["OLD-2"])                   # not completed
        self.assertEqual(backfill["OLD-3"]["completedBy"], {"role": "phayu", "engine": "claude"})
        for row in backfill.values():
            self.assertNotIn("createdBy", row)
            self.assertNotIn("priority", row)
            self.assertNotIn("status", row)
        # merged state: status unchanged, still legacy for audit (createdBy / priority asked of the owner)
        latest = task_log.merge_latest(rows_of(self.log))
        self.assertEqual(latest["OLD-2"]["status"], "pending")
        audit = json.loads(self.cli("audit", "--json").stdout)
        self.assertIn(("missing_created_by", "OLD-2"), {(f["kind"], f["taskId"]) for f in audit["findings"]})
        # second run appends nothing
        again = self.cli("migrate", "--json")
        self.assertEqual(json.loads(again.stdout)["count"], 0)
        self.assertEqual(self.log.read_bytes(), after)
        self.assertEqual(self.cli("check").returncode, 0)
        # a later snapshot does not inherit the event-level migratedFrom
        later = self.append({"taskId": "OLD-2", "status": "in_progress", "createdBy": "owner", "priority": "P2"})
        self.assertNotIn("migratedFrom", later)

    def test_backfill_evidence_rules(self):
        long_task = "ก" * 200
        self.write_raw([
            {"taskId": "OLD-A", "agent": "angpao", "task": "ปิดเอง", "status": "completed", "updatedAt": "2026-03-01"},
            {"taskId": "OLD-B", "agent": "angpao", "task": "ปิดผ่าน codex", "status": "completed", "updatedAt": "2026-03-02T00:00:00Z", "runtime": "codex"},
            {"taskId": "OLD-C", "agent": "phayu", "task": long_task, "status": "pending", "updatedAt": "2026-03-03T00:00:00Z"},
        ])
        self.assertEqual(self.cli("migrate").returncode, 0)
        rows = {r["taskId"]: r for r in rows_of(self.log) if r.get("event") == "migrate"}
        self.assertNotIn("completedBy", rows["OLD-A"], "angpao + unknown engine is no evidence of who did the work")
        self.assertEqual(rows["OLD-A"]["createdAt"], "2026-03-01T00:00:00Z", "a date-only value becomes midnight UTC")
        self.assertEqual(rows["OLD-B"]["completedBy"], {"role": "angpao", "engine": "codex"})
        self.assertEqual(len(rows["OLD-C"]["title"]), 120)
        self.assertTrue(rows["OLD-C"]["title"].endswith("…"))

    def test_undo_since_blanks_only_backfill_rows_and_keeps_later_rows(self):
        self.write_raw(self.LEGACY)
        original = self.log.read_bytes()
        out = json.loads(self.cli("migrate", "--json").stdout)
        self.assertEqual(out["offset"], len(original))
        # nothing appended since → the exact pre-migrate bytes come back
        undo = self.cli("migrate", "--undo-since", str(out["offset"]), "--json")
        self.assertEqual(json.loads(undo.stdout), {"removed": 3})
        self.assertEqual(self.log.read_bytes(), original)
        # a row appended after the backfill stays; the backfill lines are blanked in place, the prefix is untouched
        out = json.loads(self.cli("migrate", "--json").stdout)
        self.write_raw([{"taskId": "OLD-2", "status": "in_progress", "updatedAt": "2026-12-12T00:00:00Z"}])
        size = self.log.stat().st_size
        self.assertEqual(json.loads(self.cli("migrate", "--undo-since", str(out["offset"]), "--json").stdout), {"removed": 3})
        data = self.log.read_bytes()
        self.assertEqual(len(data), size, "nothing moved")
        self.assertTrue(data.startswith(original))
        lines = [line for line in data.decode("utf-8").splitlines() if line.strip()]
        self.assertEqual(len(lines), len(self.LEGACY) + 1)
        self.assertNotIn('"migrate"', data.decode("utf-8"))
        self.assertEqual(self.cli("check").returncode, 0, "blank lines are valid")
        # a log without a trailing newline: a kept row never glues onto the last line
        self.log.write_bytes(original.rstrip(b"\n"))
        out = json.loads(self.cli("migrate", "--json").stdout)
        with self.log.open("ab") as handle:
            handle.write(b'{"taskId":"OLD-2","status":"blocked"}\n')
        self.cli("migrate", "--undo-since", str(out["offset"]))
        self.assertEqual(self.cli("check").returncode, 0)

    def test_rows_flag_prints_without_writing(self):
        self.write_raw(self.LEGACY[:1])
        original = self.log.read_bytes()
        out = self.cli("migrate", "--dry-run", "--rows", "--log", str(self.log))
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(len(out.stdout.splitlines()), 1)
        self.assertEqual(json.loads(out.stdout)["event"], "migrate")
        self.assertEqual(self.log.read_bytes(), original)


def rollout_line(kind, payload, ts="2026-12-12T10:00:00.000Z"):
    return json.dumps({"timestamp": ts, "type": kind, "payload": payload}, ensure_ascii=False)


class CodexIngest(Base):
    """A synthetic Codex 0.172 rollout: the parent spawns /root/phayu with `Task: [CORE-5] …`; the child finishes."""

    PARENT = "01a00000-0000-7000-8000-00000000aaaa"
    CHILD = "01a00000-0000-7000-8000-00000000bbbb"

    def make_sessions(self, task_line="Task: [CORE-5] แก้ validation", child_done=True, cwd=None):
        sessions = self.tmp / "codex-home" / "sessions"
        day = sessions / "2026" / "12" / "12"
        day.mkdir(parents=True, exist_ok=True)
        parent = day / f"rollout-2026-12-12T10-00-00-{self.PARENT}.jsonl"
        parent.write_text("\n".join([
            rollout_line("session_meta", {"id": self.PARENT, "cwd": str(cwd or self.root), "source": "cli"}),
            rollout_line("response_item", {"type": "function_call", "name": "spawn_agent", "call_id": "call_spawn1",
                                           "arguments": json.dumps({"task_name": "phayu", "message": f"Role brief: you are phayu\n{task_line}\nแก้ให้ครบ",
                                                                    "model": "gpt-6.2-sol", "reasoning_effort": "medium", "fork_turns": "none"})},
                         ts="2026-12-12T10:00:01.000Z"),
            rollout_line("response_item", {"type": "function_call_output", "call_id": "call_spawn1", "output": json.dumps({"task_name": "/root/phayu"})}),
            rollout_line("response_item", {"type": "function_call", "name": "wait_agent", "call_id": "call_wait1", "arguments": "{}"}),
            rollout_line("response_item", {"type": "function_call_output", "call_id": "call_wait1", "output": json.dumps({"message": "Wait completed.", "timed_out": False})}),
        ]) + "\n", encoding="utf-8")
        child = day / f"rollout-2026-12-12T10-00-02-{self.CHILD}.jsonl"
        lines = [rollout_line("session_meta", {"id": self.CHILD, "cwd": str(self.root), "source": {"subagent": {"thread_spawn": {
            "parent_thread_id": self.PARENT, "depth": 1, "agent_path": "/root/phayu", "agent_nickname": "Boole", "agent_role": None}}}}),
                 rollout_line("event_msg", {"type": "task_started", "turn_id": "t1"}, ts="2026-12-12T10:00:02.000Z")]
        if child_done:
            lines.append(rollout_line("event_msg", {"type": "task_complete", "turn_id": "t1", "duration_ms": 4567}, ts="2026-12-12T10:00:07.000Z"))
        child.write_text("\n".join(lines) + "\n", encoding="utf-8")
        return sessions, parent, child

    def test_rollout_replay_writes_assign_and_result_once(self):
        self.new("CORE-5")
        self.cli("event", json.dumps({"taskId": "CORE-5", "event": "assign", "actor": {"role": "phayu", "engine": "claude"}}))
        sessions, parent, child = self.make_sessions()
        env = {"CODEX_HOME": str(sessions.parent)}
        result = self.cli("ingest-codex", env=env)
        self.assertEqual(result.returncode, 0, result.stderr)
        events = [r for r in rows_of(self.log) if r.get("auto") and r.get("actor", {}).get("engine") == "codex"]
        self.assertEqual([e["event"] for e in events], ["handover", "assign", "agent_result"])
        handover, assign, done = events
        self.assertEqual((handover["from"], handover["to"]), ({"role": "phayu", "engine": "claude"}, {"role": "phayu", "engine": "codex"}))
        self.assertEqual(assign["actor"], {"role": "phayu", "engine": "codex", "runId": "codex-call_spawn1", "model": "gpt-6.2-sol", "effort": "medium"})
        self.assertEqual(assign["at"], "2026-12-12T10:00:01Z")
        self.assertEqual(done["result"], {"exitCode": 0, "durationMs": 4567, "status": "completed"})
        self.assertEqual(done["at"], "2026-12-12T10:00:07Z")
        self.assertNotIn("status", assign)
        before = self.log.read_bytes()
        self.cli("ingest-codex", env=env)                                # replay: nothing new
        self.cli("ingest-codex", "--rollout", str(child), env=env)        # a child rollout replays its parent
        self.assertEqual(self.log.read_bytes(), before)
        # status stays Angpao's decision
        self.assertEqual(task_log.merge_latest(rows_of(self.log))["CORE-5"]["status"], "in_progress")

    def test_result_arrives_later_and_unknown_or_unmarked_tasks_are_ignored(self):
        self.new("CORE-5")
        sessions, parent, child = self.make_sessions(child_done=False)
        env = {"CODEX_HOME": str(sessions.parent)}
        self.cli("ingest-codex", env=env)
        self.assertEqual([r["event"] for r in rows_of(self.log) if r.get("auto")], ["assign"])
        with child.open("a", encoding="utf-8") as handle:
            handle.write(rollout_line("event_msg", {"type": "turn_aborted", "turn_id": "t1"}, ts="2026-12-12T10:01:00.000Z") + "\n")
        self.cli("ingest-codex", env=env)
        last = rows_of(self.log)[-1]
        self.assertEqual((last["event"], last["result"]["exitCode"]), ("agent_result", 130))
        # a session outside the workflow root is skipped unless --any-cwd
        shutil.rmtree(sessions)
        self.new("CORE-6")
        self.make_sessions(task_line="Task: [CORE-6] x", cwd=self.tmp / "elsewhere")
        self.cli("ingest-codex", env=env)
        self.assertFalse(any(r.get("taskId") == "CORE-6" and r.get("auto") for r in rows_of(self.log)))
        self.cli("ingest-codex", "--any-cwd", env=env)
        self.assertTrue(any(r.get("taskId") == "CORE-6" and r.get("event") == "assign" for r in rows_of(self.log)))
        # no taskId in the message, or a taskId Angpao never created → nothing
        shutil.rmtree(sessions)
        self.make_sessions(task_line="แก้งานโดยไม่มี task id")
        size = self.log.stat().st_size
        self.cli("ingest-codex", env=env)
        shutil.rmtree(sessions)
        self.make_sessions(task_line="Task: [NOPE-1] x")
        self.cli("ingest-codex", env=env)
        self.assertEqual(self.log.stat().st_size, size)

    def test_codex_hook_event_replays_its_transcript(self):
        self.new("CORE-5")
        sessions, parent, _ = self.make_sessions()
        out = self.hook({"hook_event_name": "Stop", "session_id": self.PARENT, "turn_id": "t9", "cwd": str(self.root),
                         "transcript_path": str(parent), "model": "gpt-6.2-sol", "permission_mode": "default", "stop_hook_active": False},
                        env={"CODEX_HOME": str(sessions.parent)})
        self.assertIsNone(out)  # Stop never prints
        self.assertEqual([r["event"] for r in rows_of(self.log) if r.get("auto")], ["assign", "agent_result"])

    def test_task_id_parsing_matches_the_node_rules(self):
        import codex_tasklog
        self.assertEqual(codex_tasklog.task_id_of_message("[PROJ-1] fix"), "PROJ-1")
        self.assertEqual(codex_tasklog.task_id_of_message("brief\nTask: [PROJ-2] fix"), "PROJ-2")
        self.assertEqual(codex_tasklog.task_id_of_message("brief\nTask-Id: PROJ-3"), "PROJ-3")
        self.assertIsNone(codex_tasklog.task_id_of_message("a\nb\nc\nd\ne\nTask: [LATE-1] x"))
        self.assertIsNone(codex_tasklog.task_id_of_message("Task: fix PROJ-4"))

    def test_engine_detection_under_codex(self):
        row = self.new("ENG-1")
        self.assertNotIn("engine", row.get("actor", {}))
        result = self.cli("append", json.dumps({"taskId": "ENG-1", "status": "in_progress", "lastAction": "x"}), env={"CODEX_THREAD_ID": "t-1"})
        self.assertEqual(json.loads(result.stdout)["actor"], {"role": "phayu", "engine": "codex"})


class ReanchorHook(Base):
    def seed(self):
        self.new("CORE-3", priority="P2", title="งานปกติ")
        self.new("CORE-4", priority="P0", title="ด่วนมาก", status="pending")
        self.write_raw([{"taskId": "OLD-9", "agent": "phayu", "task": "legacy open", "status": "blocked", "updatedAt": "2020-01-01T00:00:00Z"}])

    def test_session_start_compact_injects_role_intake_open_tasks_and_audit(self):
        self.seed()
        out = self.hook({"hook_event_name": "SessionStart", "source": "compact", "session_id": "s1", "cwd": str(self.root)})
        self.assertEqual(out["hookSpecificOutput"]["hookEventName"], "SessionStart")
        text = out["hookSpecificOutput"]["additionalContext"]
        self.assertIn("อั่งเปา", text)
        self.assertIn("ห้ามเรียกผู้ใช้ว่า “ลูก”", text)
        self.assertIn("กู้บริบท", text)
        self.assertIn('createdBy:"owner"', text)
        self.assertIn("task_log.py find", text)
        lines = text.splitlines()
        start = next(n for n, line in enumerate(lines) if line.startswith("งานค้าง"))
        task_lines = lines[start + 1:next(n for n, line in enumerate(lines) if line.startswith("audit:"))]
        self.assertTrue(task_lines[0].startswith("CORE-4 · P0 · pending · ด่วนมาก · "))   # brief format, P0 first
        self.assertTrue(task_lines[-1].startswith("OLD-9 · — · blocked"))                  # no priority → last
        self.assertIn("audit:", text)
        self.assertIn("stale 1", text)
        # startup: no recovery line
        startup = self.hook({"hook_event_name": "SessionStart", "source": "startup", "session_id": "s1"})
        self.assertNotIn("กู้บริบท", startup["hookSpecificOutput"]["additionalContext"])

    def test_open_task_list_is_capped(self):
        for n in range(20):
            self.new(f"CAP-{n}", priority="P3")
        text = self.hook({"hook_event_name": "SessionStart", "source": "resume"})["hookSpecificOutput"]["additionalContext"]
        lines = text.splitlines()
        start = next(n for n, line in enumerate(lines) if line.startswith("งานค้าง"))
        self.assertEqual(len([line for line in lines[start + 1:] if line.startswith("CAP-")]), 15)
        self.assertIn("งานค้าง 20 งาน (แสดง 15", text)

    def unthrottle(self):
        self.root.joinpath("interconnect", "model-budget-policy.local.json").write_text(json.dumps({"workflowGuard": {"followUpSeconds": 0, "minPromptChars": 0, "auditEveryPrompts": 3}}))

    def test_user_prompt_reminder_is_short_and_skips_slash_packets_and_leaves(self):
        self.new("CORE-3")
        self.unthrottle()
        out = self.hook({"hook_event_name": "UserPromptSubmit", "prompt": "ช่วยแก้หน้า login", "session_id": "s2"})
        text = out["hookSpecificOutput"]["additionalContext"]
        self.assertEqual(len(text.splitlines()), 1)
        self.assertLess(len(text), 400)
        self.assertIn("createdBy", text)
        self.assertIsNone(self.hook({"hook_event_name": "UserPromptSubmit", "prompt": "/compact", "session_id": "s2"}))
        self.assertIsNone(self.hook({"hook_event_name": "UserPromptSubmit", "prompt": "Your task packet: /tmp/x.md", "session_id": "s2"}))
        for env in ({"OFFICE_ROLE": "phayu"}, {"AW_WORKFLOW_HOOK": "off"}, {"CLAUDE_CODE_ENTRYPOINT": "sdk-cli"}):
            self.assertIsNone(self.hook({"hook_event_name": "UserPromptSubmit", "prompt": "x", "session_id": "s2"}, env=env))
            self.assertIsNone(self.hook({"hook_event_name": "SessionStart", "source": "compact"}, env=env))
        self.assertIsNotNone(self.hook({"hook_event_name": "UserPromptSubmit", "prompt": "x", "session_id": "s2"}, env={"OFFICE_ROLE": "angpao"}))
        self.assertIsNone(self.hook({"hook_event_name": "UserPromptSubmit", "prompt": "x", "agent_id": "a1", "agent_type": "worker"}))
        self.assertIsNone(self.hook({"hook_event_name": "SessionStart", "source": "startup", "agent_type": "พายุ Dev Lead"}))

    def test_audit_line_every_n_prompts_and_on_findings(self):
        self.new("CORE-3")
        self.unthrottle()
        counts = []
        for _ in range(6):
            text = self.hook({"hook_event_name": "UserPromptSubmit", "prompt": "งาน", "session_id": "s3"})["hookSpecificOutput"]["additionalContext"]
            counts.append(len(text.splitlines()))
        self.assertEqual(counts, [1, 1, 2, 1, 1, 2])
        # a stale / missing-priority finding → the audit line on every prompt
        self.write_raw([{"taskId": "OLD-1", "agent": "phayu", "task": "x", "status": "in_progress", "updatedAt": "2020-01-01T00:00:00Z"}])
        text = self.hook({"hook_event_name": "UserPromptSubmit", "prompt": "งาน", "session_id": "s4"})["hookSpecificOutput"]["additionalContext"]
        lines = text.splitlines()
        self.assertEqual(len(lines), 2)
        self.assertIn("task_log.py audit", lines[1])
        self.assertIn("missing_priority 1", lines[1])

    def test_reminder_throttle_and_one_pruned_counter_file(self):
        self.new("CORE-3")
        ask = lambda prompt, sid="t1": self.hook({"hook_event_name": "UserPromptSubmit", "prompt": prompt, "session_id": sid})
        self.assertIsNotNone(ask("ช่วยแก้หน้า login ให้หน่อย"))
        self.assertIsNone(ask("ช่วยทำต่ออีกข้อหนึ่งนะ"), "a follow-up within 60 s gets no reminder")
        self.assertIsNone(ask("ok", sid="t2"), "a very short prompt gets no reminder")
        self.assertIsNotNone(ask("งานใหม่อีกเรื่องหนึ่งครับ", sid="t3"))
        files = sorted(p.name for p in self.tmp.iterdir() if p.name.startswith("aw-workflow-hook"))
        self.assertEqual(files, ["aw-workflow-hook.json"], "one counter file, no per-session files")
        state = json.loads((self.tmp / "aw-workflow-hook.json").read_text())
        self.assertEqual(len(state), 3)
        # entries idle for two days are pruned on the next write
        for value in state.values():
            value["seenAt"] -= 3 * 86400
        (self.tmp / "aw-workflow-hook.json").write_text(json.dumps(state))
        ask("ช่วยดูอีกงานหนึ่งด้วยครับ", sid="t4")
        self.assertEqual(len(json.loads((self.tmp / "aw-workflow-hook.json").read_text())), 1)

    def test_english_workspace_and_no_log(self):
        (self.root / ".aw").mkdir()
        (self.root / ".aw" / "manifest.json").write_text(json.dumps({"lang": "en"}))
        text = self.hook({"hook_event_name": "SessionStart", "source": "clear"})["hookSpecificOutput"]["additionalContext"]
        self.assertIn("you are Angpao", text)
        self.assertIn("Open tasks: none", text)

    def test_claude_agent_events_only_without_office(self):
        self.new("CORE-7")
        pre = {"hook_event_name": "PreToolUse", "tool_name": "Agent", "tool_use_id": "toolu_1", "session_id": "s5",
               "tool_input": {"description": "[CORE-7] แก้ validation", "prompt": "…", "subagent_type": "พายุ Dev Lead", "model": "sonnet"}}
        self.assertIsNone(self.hook(pre))
        self.assertIsNone(self.hook(pre))  # once per runId
        post = {**pre, "hook_event_name": "PostToolUse", "tool_response": {}, "duration_ms": 1200}
        self.hook(post)
        events = [r for r in rows_of(self.log) if r.get("auto")]
        self.assertEqual([e["event"] for e in events], ["assign", "agent_result"])
        self.assertEqual(events[0]["actor"], {"role": "phayu", "engine": "claude", "runId": "toolu_1", "model": "sonnet"})
        self.assertEqual(events[1]["result"], {"exitCode": None, "status": "returned", "durationMs": 1200})
        # with the office installed its own hook writes these → the workflow hook stays out
        office_root = make_root(self.tmp / "with-office", office=True)
        office_log = office_root / "projects" / "task-log.jsonl"
        subprocess.run([sys.executable, str(office_root / "scripts" / "task_log.py"), "append", json.dumps({"taskId": "CORE-7", "agent": "phayu", "task": "x", "status": "in_progress", "createdBy": "owner", "priority": "P2"})],
                       check=True, capture_output=True, env=CLEAN_ENV)
        self.hook(pre, root=office_root)
        self.assertEqual(len(rows_of(office_log)), 1)

    def test_guard_command_runs_the_hook_without_office(self):
        settings = json.loads((TEMPLATE / ".claude" / "settings.json").read_text(encoding="utf-8"))
        command = settings["hooks"]["SessionStart"][0]["hooks"][0]["command"]
        self.assertIn("workflow_hook.py", command)
        self.assertFalse((self.root / "office").exists())
        sub = self.root / "deep" / "sub"
        sub.mkdir(parents=True)
        for env, cwd in (({"CLAUDE_PROJECT_DIR": str(self.root)}, self.tmp), ({}, sub)):
            result = subprocess.run(command, shell=True, cwd=cwd, input=json.dumps({"hook_event_name": "SessionStart", "source": "compact", "cwd": str(sub)}),
                                    capture_output=True, encoding="utf-8", timeout=30, env={**CLEAN_ENV, "TMPDIR": str(self.tmp), **env})
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("additionalContext", result.stdout)
        # no workflow above → silent, exit 0
        lonely = self.tmp / "lonely"
        lonely.mkdir()
        result = subprocess.run(command, shell=True, cwd=lonely, input="{}", capture_output=True, encoding="utf-8", timeout=30, env=CLEAN_ENV)
        self.assertEqual((result.returncode, result.stdout), (0, ""))


class LeafLaunchers(unittest.TestCase):
    def test_spawn_children_run_with_the_hook_off(self):
        spawn = (TEMPLATE / "office" / "bin" / "spawn.mjs").read_text(encoding="utf-8")
        self.assertIn("if (role !== 'angpao') childEnv.AW_WORKFLOW_HOOK = 'off';", spawn)

    def test_guard_falls_through_on_a_non_zero_python_status(self):
        for path in (TEMPLATE / ".claude" / "settings.json", TEMPLATE / ".codex" / "config.toml"):
            text = path.read_text(encoding="utf-8")
            self.assertIn("if(!r.error&&r.status===0)", text, path.name)
            self.assertNotIn("if(!r.error){", text, path.name)


class ShippedConfig(unittest.TestCase):
    def test_claude_settings_register_the_workflow_hook(self):
        hooks = json.loads((TEMPLATE / ".claude" / "settings.json").read_text(encoding="utf-8"))["hooks"]
        for event in ("SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse"):
            self.assertIn("workflow_hook.py", json.dumps(hooks[event]), event)
        self.assertEqual(hooks["PreToolUse"][0]["matcher"], "Agent|Task")

    def test_codex_config_has_the_intake_protocol_and_hooks(self):
        text = (TEMPLATE / ".codex" / "config.toml").read_text(encoding="utf-8")
        for needle in ("รับงาน", "task_log.py find", "createdBy \"owner\"", "priority P0–P3", "ถามเจ้าของ", "task_log.py audit"):
            self.assertIn(needle, text)
        self.assertFalse((TEMPLATE / ".codex" / "hooks.json").exists(), "hooks live in one representation only")
        try:
            import tomllib
        except ImportError:  # Python < 3.11
            self.skipTest("tomllib needs Python 3.11")
        config = tomllib.loads(text)
        self.assertIn("รับงาน", config["developer_instructions"])
        for event in ("SessionStart", "UserPromptSubmit", "SubagentStart", "SubagentStop", "Stop"):
            self.assertIn("workflow_hook.py", config["hooks"][event][0]["hooks"][0]["command"])
        self.assertTrue(config["agents"]["enabled"])  # the hooks did not swallow the [agents] table

    def test_entrypoint_cores_and_skills_are_identical(self):
        core = lambda name: (TEMPLATE / name).read_text(encoding="utf-8").split("## แกนกลางของทีม\n")[1].split("\n## เครื่องมือ ")[0]
        self.assertEqual(core("CLAUDE.md"), core("AGENTS.md"))
        self.assertIn("รับงานทุกครั้ง", core("CLAUDE.md"))
        for skill in ("session-start", "session-end"):
            claude = (TEMPLATE / ".claude" / "skills" / skill / "SKILL.md").read_text(encoding="utf-8")
            self.assertEqual(claude, (TEMPLATE / ".agents" / "skills" / skill / "SKILL.md").read_text(encoding="utf-8"))
            self.assertIn("task_log.py audit", claude)
            self.assertIn("ingest-codex", claude)
        self.assertIn("ห้ามปิด session เงียบ ๆ", (TEMPLATE / ".claude" / "skills" / "session-end" / "SKILL.md").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()

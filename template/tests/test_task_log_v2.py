"""Task log v2: createdBy / createdAt, relations, actor + engine detection, automatic events, legacy compatibility."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import scripts.task_log as task_log  # noqa: E402

CLEAN_ENV = {key: value for key, value in os.environ.items() if key not in ("OFFICE_ENGINE", "OFFICE_ROLE", "CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID")}


class TaskLogV2Tests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="tasklog-v2-"))
        root = self.tmp / "workflow"
        self.script = root / "scripts" / "task_log.py"
        self.script.parent.mkdir(parents=True)
        shutil.copyfile(Path(task_log.__file__), self.script)
        self.log = root / "projects" / "task-log.jsonl"

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_cmd(self, *args, env=None, input_text=None):
        return subprocess.run([sys.executable, str(self.script), *args], cwd=self.tmp, input=input_text, capture_output=True,
                              encoding="utf-8", timeout=15, env={**CLEAN_ENV, **(env or {})})

    def ok(self, *args, env=None):
        result = self.run_cmd(*args, env=env)
        self.assertEqual(result.returncode, 0, result.stderr)
        return [json.loads(line) for line in result.stdout.splitlines()]

    def create(self, task_id="T-1", env=None, **extra):
        row, = self.ok("append", json.dumps({"taskId": task_id, "agent": "phayu", "task": "งานทดสอบ", "status": "in_progress", "event": "start", "createdBy": "owner", "priority": "P1", **extra}, ensure_ascii=False), env=env)
        return row

    def rows(self):
        return [json.loads(line) for line in self.log.read_text(encoding="utf-8").splitlines() if line.strip()]

    # ---- task-level fields ---------------------------------------------------------------------------------------
    def test_new_task_requires_created_by_and_gets_created_at(self):
        result = self.run_cmd("append", json.dumps({"taskId": "T-1", "agent": "phayu", "task": "x", "status": "pending"}))
        self.assertEqual(result.returncode, 1)
        self.assertIn("createdBy is required", result.stderr)
        self.assertFalse(self.log.exists() and self.log.read_text().strip())
        bad = self.run_cmd("append", json.dumps({"taskId": "T-1", "agent": "phayu", "task": "x", "status": "pending", "createdBy": "user"}))
        self.assertIn("createdBy must be one of owner, angpao", bad.stderr)
        row = self.create()
        self.assertEqual(row["createdBy"], "owner")
        self.assertTrue(row["createdAt"].endswith("Z"))
        self.assertEqual(row["createdAt"], row["updatedAt"])
        self.assertEqual(row["at"], row["updatedAt"])
        # createdAt / createdBy never change afterwards
        later, = self.ok("append", '{"taskId":"T-1","status":"in_progress","createdBy":"angpao","createdAt":"2020-01-01T00:00:00Z","lastAction":"x"}')
        self.assertEqual((later["createdBy"], later["createdAt"]), ("owner", row["createdAt"]))

    def test_relations_are_typed_and_unknown_ids_only_warn(self):
        self.create("T-1")
        result = self.run_cmd("append", json.dumps({"taskId": "T-2", "agent": "timsum", "task": "UI", "status": "pending", "createdBy": "angpao", "priority": "P2",
                                                    "title": "Mindmap tab", "parentTaskId": "T-1", "dependsOn": ["T-1", "T-9"], "relatedTaskIds": ["T-8"]}))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("dependsOn T-9 is not in the task log yet", result.stderr)
        self.assertIn("relatedTaskIds T-8 is not in the task log yet", result.stderr)
        self.assertNotIn("parentTaskId", result.stderr)
        row = json.loads(result.stdout)
        self.assertEqual((row["title"], row["parentTaskId"], row["dependsOn"]), ("Mindmap tab", "T-1", ["T-1", "T-9"]))
        for raw, message in (
            ('{"taskId":"T-2","status":"pending","dependsOn":"T-1"}', "dependsOn must be an array of taskIds"),
            ('{"taskId":"T-2","status":"pending","relatedTaskIds":[1]}', "relatedTaskIds must be an array of taskIds"),
            ('{"taskId":"T-2","status":"pending","parentTaskId":"T-2"}', "parentTaskId must name another task"),
            ('{"taskId":"T-2","status":"pending","event":"done"}', "event must be one of"),
            ('{"taskId":"T-2","status":"pending","actor":{"role":"phayu","engine":"gpt"}}', "actor.engine must be one of claude, codex"),
            ('{"taskId":"T-2","status":"completed","completedBy":"phayu"}', "completedBy must be an object"),
            ('{"taskId":"T-2","status":"pending","event":"handover","from":{"role":"phayu"}}', "a handover needs from and to"),
        ):
            with self.subTest(raw=raw):
                before = self.log.read_bytes()
                bad = self.run_cmd("append", raw)
                self.assertEqual(bad.returncode, 1)
                self.assertIn(message, bad.stderr)
                self.assertEqual(self.log.read_bytes(), before)

    # ---- actor + engine detection --------------------------------------------------------------------------------
    def test_actor_engine_detection_order(self):
        cases = (
            ({"OFFICE_ENGINE": "codex", "CLAUDE_CODE_SESSION_ID": "s"}, "codex"),
            ({"CODEX_THREAD_ID": "t", "CLAUDE_CODE_SESSION_ID": "s"}, "codex"),
            ({"CLAUDE_CODE_SESSION_ID": "s"}, "claude"),
            ({"OFFICE_ENGINE": "bogus", "CLAUDE_CODE_SESSION_ID": "s"}, "claude"),
            ({}, None),
        )
        for env, engine in cases:
            with self.subTest(env=env):
                self.assertEqual(task_log.detect_engine(env), engine)
        row = self.create(env={"OFFICE_ROLE": "angpao", "CODEX_THREAD_ID": "t"})
        self.assertEqual(row["actor"], {"role": "angpao", "engine": "codex"})
        plain, = self.ok("append", '{"taskId":"T-1","status":"in_progress","lastAction":"y"}')
        self.assertEqual(plain["actor"], {"role": "phayu"}, "no OFFICE_ROLE → the record's agent; no engine detected → none")
        given, = self.ok("append", '{"taskId":"T-1","status":"in_progress","actor":{"role":"taifoon"}}', env={"CLAUDE_CODE_SESSION_ID": "s"})
        self.assertEqual(given["actor"], {"role": "taifoon", "engine": "claude"})

    def test_event_fields_are_not_inherited(self):
        self.create()
        handover, = self.ok("append", json.dumps({"taskId": "T-1", "status": "in_progress", "event": "handover", "summary": "ส่งต่อ",
                                                   "from": {"role": "phayu", "engine": "claude"}, "to": {"role": "phayu", "engine": "codex"}}))
        self.assertEqual(handover["to"], {"role": "phayu", "engine": "codex"})
        plain, = self.ok("append", '{"taskId":"T-1","status":"in_progress","lastAction":"ทำต่อ"}')
        for key in ("event", "summary", "from", "to"):
            self.assertNotIn(key, plain)
        self.assertEqual(plain["lastAction"], "ทำต่อ")

    def test_completion_records_completed_by_and_reopen_clears_it(self):
        self.create()
        task_log.append_event({"taskId": "T-1", "event": "assign", "actor": {"role": "phayu", "engine": "codex", "runId": "r1"}}, path=self.log, environ={})
        done, = self.ok("append", '{"taskId":"T-1","status":"completed","event":"completion","qaApproved":true}', env={"OFFICE_ROLE": "angpao", "CLAUDE_CODE_SESSION_ID": "s"})
        self.assertEqual(done["completedBy"], {"role": "phayu", "engine": "codex"}, "default: the agent whose run did the work")
        self.assertEqual(done["actor"], {"role": "angpao", "engine": "claude"})
        explicit, = self.ok("append", '{"taskId":"T-1","status":"completed","completedBy":{"role":"taifoon","engine":"claude"}}')
        self.assertEqual(explicit["completedBy"], {"role": "taifoon", "engine": "claude"})
        reopened, = self.ok("append", '{"taskId":"T-1","status":"in_progress"}')
        self.assertIsNone(reopened["completedBy"])
        self.assertIsNone(reopened["completedAt"])

    # ---- automatic events ----------------------------------------------------------------------------------------
    def test_event_rows_never_carry_status_and_need_an_existing_task(self):
        missing = self.run_cmd("event", '{"taskId":"T-1","event":"assign","actor":{"role":"phayu","engine":"claude"}}')
        self.assertEqual(missing.returncode, 3)
        self.assertIn("unknown taskId T-1", missing.stderr)
        self.create()
        with_status = self.run_cmd("event", '{"taskId":"T-1","event":"assign","status":"completed"}')
        self.assertEqual(with_status.returncode, 1)
        self.assertIn("never carries status", with_status.stderr)
        manual = self.run_cmd("event", '{"taskId":"T-1","event":"completion"}')
        self.assertEqual(manual.returncode, 1)
        row, = self.ok("event", '{"taskId":"T-1","event":"agent_result","result":{"exitCode":0,"durationMs":1500,"status":"exit"}}', env={"OFFICE_ROLE": "phayu", "OFFICE_ENGINE": "codex"})
        self.assertEqual((row["actor"], row["auto"], row["result"]["durationMs"]), ({"role": "phayu", "engine": "codex"}, True, 1500))
        self.assertNotIn("status", row)
        latest, = self.ok("latest")
        self.assertEqual(latest["status"], "in_progress", "an automatic event never changes the status")
        self.assertEqual(self.run_cmd("check").returncode, 0)

    def test_assign_by_another_agent_on_unfinished_work_adds_a_handover(self):
        self.create()
        first = self.ok("event", '{"taskId":"T-1","event":"assign","actor":{"role":"phayu","engine":"claude","runId":"a"},"summary":"เริ่ม"}')
        self.assertEqual([r["event"] for r in first], ["assign"])
        same = self.ok("event", '{"taskId":"T-1","event":"assign","actor":{"role":"phayu","engine":"claude","runId":"b"}}')
        self.assertEqual([r["event"] for r in same], ["assign"], "same role + engine = no handover")
        moved = self.ok("event", '{"taskId":"T-1","event":"assign","actor":{"role":"phayu","engine":"codex","runId":"c"},"summary":"ทำต่อ"}')
        self.assertEqual([r["event"] for r in moved], ["handover", "assign"])
        self.assertEqual((moved[0]["from"], moved[0]["to"]), ({"role": "phayu", "engine": "claude"}, {"role": "phayu", "engine": "codex"}))
        self.assertEqual(len(self.rows()), 5, "the handover and the assign are written together")
        self.ok("append", '{"taskId":"T-1","status":"completed"}')
        after_done = self.ok("event", '{"taskId":"T-1","event":"assign","actor":{"role":"taifoon","engine":"claude"}}')
        self.assertEqual([r["event"] for r in after_done], ["assign"], "a finished task is not handed over")
        no = self.ok("event", "--no-handover", '{"taskId":"T-1","event":"assign","actor":{"role":"bonus","engine":"codex"}}')
        self.assertEqual(len(no), 1)

    # ---- legacy compatibility ------------------------------------------------------------------------------------
    # ---- 1.11.1: legacy rows that are not v2-valid ---------------------------------------------------------------
    def write_legacy(self, *rows):
        self.log.parent.mkdir(parents=True, exist_ok=True)
        self.log.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")

    def test_append_on_legacy_task_with_invalid_inherited_fields(self):
        self.write_legacy(
            {"taskId": "L-1", "owner": "phayu", "goal": "legacy goal text", "status": "in_progress", "startedAt": "2026-12-03",
             "blockers": [{"type": "dependency", "description": "waits for the API"}, "plain"], "files": ["a\\b.txt"]},
            {"taskId": "L-2", "agent": "angpao", "task": "old", "status": "pending", "createdAt": "2026-11-01", "priority": "high"},
            {"taskId": "L-3", "status": "blocked", "lastAction": "only text"},
        )
        for task_id in ("L-1", "L-2", "L-3"):
            row, = self.ok("append", json.dumps({"taskId": task_id, "status": "pending", "priority": "P2"}))
            self.assertEqual(row["priority"], "P2")
            self.assertTrue(row["agent"] and row["task"])
        l1 = [r for r in self.rows() if r["taskId"] == "L-1"][-1]
        self.assertEqual(l1["agent"], "phayu")
        self.assertEqual(l1["task"], "legacy goal text")
        self.assertEqual(l1["startedAt"], "2026-12-03T00:00:00Z")
        self.assertEqual(l1["blockers"], ["dependency: waits for the API", "plain"])
        l2 = [r for r in self.rows() if r["taskId"] == "L-2"][-1]
        self.assertEqual(l2["createdAt"], "2026-11-01T00:00:00Z")
        l3 = [r for r in self.rows() if r["taskId"] == "L-3"][-1]
        self.assertEqual(l3["task"], "only text")

    def test_only_the_new_row_is_validated(self):
        self.write_legacy({"taskId": "L-1", "owner": "phayu", "goal": "g", "status": "pending"})
        bad = self.run_cmd("append", json.dumps({"taskId": "L-1", "status": "pending", "priority": "urgent"}))
        self.assertEqual(bad.returncode, 1)
        self.assertIn("priority must be one of", bad.stderr)
        bad = self.run_cmd("append", json.dumps({"taskId": "L-1", "status": "pending", "blockers": [{"type": "x"}]}))
        self.assertIn("blockers must be an array of strings", bad.stderr)
        # a NEW task still needs its fields
        new = self.run_cmd("append", json.dumps({"taskId": "N-1", "status": "pending", "priority": "P2"}))
        self.assertEqual(new.returncode, 1)

    # ---- 1.11.1: createdBy "unknown" -----------------------------------------------------------------------------
    def test_unknown_creator_only_on_existing_tasks(self):
        new = self.run_cmd("append", json.dumps({"taskId": "N-1", "agent": "a", "task": "t", "status": "pending", "priority": "P2", "createdBy": "unknown"}))
        self.assertEqual(new.returncode, 1)
        self.assertIn("createdBy must be one of owner, angpao", new.stderr)
        self.write_legacy({"taskId": "L-1", "agent": "phayu", "task": "g", "status": "pending"})
        row, = self.ok("append", json.dumps({"taskId": "L-1", "status": "pending", "createdBy": "unknown"}))
        self.assertEqual(row["createdBy"], "unknown")
        again, = self.ok("append", json.dumps({"taskId": "L-1", "status": "in_progress"}))
        self.assertEqual(again["createdBy"], "unknown")
        named, = self.ok("append", json.dumps({"taskId": "L-1", "status": "in_progress", "createdBy": "owner"}))
        self.assertEqual(named["createdBy"], "owner")
        # a real creator is never overwritten by "unknown"
        kept, = self.ok("append", json.dumps({"taskId": "L-1", "status": "in_progress", "createdBy": "unknown"}))
        self.assertEqual(kept["createdBy"], "owner")

    def test_audit_ignores_unknown_creator_and_set_unknown_creators_is_idempotent(self):
        self.write_legacy(
            {"taskId": "L-1", "agent": "a", "task": "t", "status": "pending", "priority": "P2"},
            {"taskId": "L-2", "agent": "a", "task": "t", "status": "completed"},
            {"taskId": "L-3", "agent": "a", "task": "t", "status": "pending", "priority": "P2", "createdBy": "owner"},
        )
        before = self.log.read_text(encoding="utf-8")
        dry = self.run_cmd("set-unknown-creators", "--dry-run")
        self.assertEqual(dry.returncode, 0, dry.stderr)
        self.assertIn("would set createdBy=unknown on 1 open task(s): L-1", dry.stdout)
        self.assertEqual(self.log.read_text(encoding="utf-8"), before)
        audit = json.loads(self.run_cmd("audit", "--json").stdout)
        self.assertEqual(audit["counts"]["missing_created_by"], 1)
        done = self.run_cmd("set-unknown-creators")
        self.assertIn("set createdBy=unknown on 1 open task(s)", done.stdout)
        after = self.log.read_text(encoding="utf-8")
        self.assertTrue(after.startswith(before))
        self.assertEqual(len(after.splitlines()), len(before.splitlines()) + 1)
        audit = json.loads(self.run_cmd("audit", "--json").stdout)
        self.assertEqual(audit["counts"]["missing_created_by"], 0)
        self.assertIn("set createdBy=unknown on 0 open task(s)", self.run_cmd("set-unknown-creators").stdout)
        self.assertEqual(self.log.read_text(encoding="utf-8"), after)
        latest = {r["taskId"]: r for r in self.ok("latest")}
        self.assertEqual(latest["L-1"]["createdBy"], "unknown")
        self.assertNotIn("createdBy", latest["L-2"])
        self.assertEqual(latest["L-3"]["createdBy"], "owner")
        # the set-unknown row never changes status and the task can still be updated
        row, = self.ok("append", json.dumps({"taskId": "L-1", "status": "completed"}))
        self.assertEqual(row["status"], "completed")

    def test_legacy_log_checks_with_info_and_keeps_working(self):
        self.log.parent.mkdir(parents=True)
        legacy = [
            {"taskId": "OLD-1", "agent": "phayu", "task": "เก่า", "status": "in_progress", "event": "start", "startedAt": "2026-06-13T10:00:00Z", "updatedAt": "2026-06-13T10:00:00Z"},
            {"taskId": "OLD-1", "status": "blocked", "event": "blocker", "blockers": ["fixture"]},
            {"taskId": "OLD-2", "status": "pending"},
        ]
        self.log.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in legacy) + "\n", encoding="utf-8")
        check = self.run_cmd("check")
        self.assertEqual(check.returncode, 0, check.stderr)
        self.assertEqual(check.stdout.splitlines()[0], "OK: 3 row(s), 2 task(s)")
        self.assertIn("info: 2 legacy task(s) without createdBy: OLD-1, OLD-2", check.stdout)
        # an existing legacy task needs no createdBy to keep going, and its inherited legacy `event` is dropped
        row, = self.ok("append", '{"taskId":"OLD-1","status":"in_progress","blockers":[]}')
        self.assertNotIn("createdBy", row)
        self.assertNotIn("event", row)
        self.assertNotIn("createdAt", row)
        # automatic events work on legacy tasks too
        self.ok("event", '{"taskId":"OLD-1","event":"assign","actor":{"role":"phayu","engine":"claude"}}')
        # a legacy task may receive createdBy once
        tagged, = self.ok("append", '{"taskId":"OLD-1","status":"in_progress","createdBy":"owner"}')
        self.assertEqual(tagged["createdBy"], "owner")


if __name__ == "__main__":
    unittest.main()

"""Batch queue (2.0.2): `task_log.py batch …` and the Stop-hook guard for Claude and Codex. Synthetic task ids only."""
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

import task_batch  # noqa: E402
import workflow_hook  # noqa: E402

CLAUDE_S = "11111111-aaaa-4aaa-8aaa-000000000001"
CLAUDE_S2 = "11111111-aaaa-4aaa-8aaa-000000000002"
CODEX_S = "019e0000-0000-7000-8000-000000000001"
ENV_KEYS = ("OFFICE_ENGINE", "OFFICE_ROLE", "CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID", "CLAUDE_PROJECT_DIR", "AW_WORKFLOW_HOOK",
            "AW_BATCH_GUARD", "AW_CODEX_STOP_GUARD", "CODEX_HOME", "CLAUDE_CODE_ENTRYPOINT")
CLEAN_ENV = {key: value for key, value in os.environ.items() if key not in ENV_KEYS}


class Workspace(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="aw-batch-")
        self.root = Path(self.tmp)
        shutil.copytree(TEMPLATE / "scripts", self.root / "scripts", ignore=shutil.ignore_patterns("__pycache__"))
        (self.root / "projects").mkdir()
        (self.root / "WORKFLOW.md").write_text("# w\n", encoding="utf-8")
        for n in range(1, 8):
            self.append({"taskId": f"SYN-{n}", "status": "in_progress", "agent": "angpao", "task": f"Synthetic task {n}",
                         "createdBy": "owner", "priority": ["P0", "P1", "P2"][n % 3], "acceptance": f"fixture {n} is read"})

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def cli(self, *args, env=None, ok=True):
        run_env = {**CLEAN_ENV, **(env or {})}
        done = subprocess.run([sys.executable, str(self.root / "scripts" / "task_log.py"), *args], capture_output=True, text=True, encoding="utf-8", env=run_env, cwd=self.root)
        if ok:
            self.assertEqual(done.returncode, 0, done.stderr)
        return done

    def append(self, record):
        done = subprocess.run([sys.executable, str(self.root / "scripts" / "task_log.py"), "append", "-"], input=json.dumps(record), capture_output=True, text=True, encoding="utf-8",
                              env=CLEAN_ENV, cwd=self.root)
        self.assertEqual(done.returncode, 0, done.stderr)

    def rows(self):
        return [json.loads(line) for line in (self.root / "projects" / "task-log.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()]

    def start(self, session=CLAUDE_S, runtime="claude", *extra):
        env = {"CLAUDE_CODE_SESSION_ID": session} if runtime == "claude" else {"CODEX_THREAD_ID": session}
        out = self.cli("batch", "start", "--status", "in_progress", "--wave", "3", "--json", *extra, env=env).stdout
        return json.loads(out)["id"], env

    def record(self, env, batch, task, outcome="completed", evidence="read fixtures/item.txt: 12 bytes, matches the acceptance"):
        return self.cli("batch", "record", "--batch", batch, "--task-id", task, "--outcome", outcome, "--evidence", evidence, env=env)

    def stop_payload(self, session, codex=False, **extra):
        payload = {"hook_event_name": "Stop", "session_id": session, "stop_hook_active": False, **extra}
        if codex:
            payload.update({"turn_id": "t1", "transcript_path": str(self.root / "rollout-x.jsonl")})
        else:
            payload["transcript_path"] = str(self.root / "claude-session.jsonl")
        return payload

    def guard(self, session, codex=False, environ=None, **extra):
        return workflow_hook.handle(self.stop_payload(session, codex, **extra), self.root, dict(environ or {}))

    def batch_file(self, batch_id):
        return json.loads((self.root / ".aw" / "state" / "batches" / f"{batch_id}.json").read_text(encoding="utf-8"))


class BatchCommands(Workspace):
    def test_start_freezes_priority_order_and_binds_the_session(self):
        batch_id, _ = self.start()
        data = self.batch_file(batch_id)
        self.assertEqual(data["session"], CLAUDE_S)
        self.assertEqual(data["runtime"], "claude")
        self.assertEqual(len(data["items"]), 7)
        priorities = {r["taskId"]: r["priority"] for r in self.rows()}
        self.assertEqual([priorities[t] for t in data["items"]], sorted(priorities[t] for t in data["items"]))  # P0 → P2

    def test_start_needs_a_session_and_never_guesses(self):
        done = self.cli("batch", "start", "--status", "in_progress", ok=False)
        self.assertEqual(done.returncode, 1)
        self.assertIn("--session", done.stderr)
        explicit = self.cli("batch", "start", "--status", "in_progress", "--session", "manual-1", "--json")
        self.assertEqual(json.loads(explicit.stdout)["session"], "manual-1")

    def test_codex_session_comes_from_codex_thread_id(self):
        batch_id, _ = self.start(CODEX_S, "codex")
        self.assertEqual(self.batch_file(batch_id)["runtime"], "codex")

    def test_one_open_batch_per_session_and_ids_must_exist(self):
        batch_id, env = self.start()
        done = self.cli("batch", "start", "--ids", "SYN-1", env=env, ok=False)
        self.assertIn("already has the open batch", done.stderr)
        self.cli("batch", "stop", env=env)
        self.cli("batch", "start", "--ids", "SYN-1", "SYN-2", env=env)  # a stopped batch no longer blocks
        missing = self.cli("batch", "start", "--ids", "NOPE-1", env={"CLAUDE_CODE_SESSION_ID": CLAUDE_S2}, ok=False)
        self.assertIn("not in the task log", missing.stderr)

    def test_next_returns_the_same_wave_until_every_item_is_recorded(self):
        batch_id, env = self.start()
        first = self.cli("batch", "next", "--json", env=env).stdout
        again = self.cli("batch", "next", "--json", env=env).stdout
        self.assertEqual(json.loads(first)["items"], json.loads(again)["items"])
        wave = json.loads(first)["items"]
        self.assertEqual(len(wave), 3)
        self.record(env, batch_id, wave[0])
        partial = json.loads(self.cli("batch", "next", "--json", env=env).stdout)["items"]
        self.assertEqual(partial, wave[1:])  # the same wave, minus what is recorded
        for task in wave[1:]:
            self.record(env, batch_id, task, "in_progress", "worker still running, run r-1")
        second = json.loads(self.cli("batch", "next", "--json", env=env).stdout)
        self.assertTrue(set(second["items"]).isdisjoint(wave))
        self.assertEqual(second["wave"], 2)

    def test_next_text_lists_one_compact_line_per_item_and_what_is_left(self):
        _, env = self.start()
        text = self.cli("batch", "next", env=env).stdout
        self.assertIn("wave 1", text)
        self.assertIn("7 left", text)
        self.assertIn("acc: fixture", text)

    def test_completed_without_evidence_is_rejected_and_writes_nothing(self):
        batch_id, env = self.start()
        before = len(self.rows())
        for evidence in ("", "ok", "   "):
            done = self.cli("batch", "record", "--batch", batch_id, "--task-id", "SYN-1", "--outcome", "completed", "--evidence", evidence, env=env, ok=False)
            self.assertEqual(done.returncode, 1)
            self.assertIn("evidence", done.stderr)
        self.assertEqual(len(self.rows()), before)
        blocked = self.cli("batch", "record", "--batch", batch_id, "--task-id", "SYN-1", "--outcome", "blocked", env=env, ok=False)
        self.assertIn("--question", blocked.stderr)
        failed = self.cli("batch", "record", "--batch", batch_id, "--task-id", "SYN-1", "--outcome", "failed", env=env, ok=False)
        self.assertEqual(failed.returncode, 1)

    def test_record_writes_one_snapshot_with_the_batch_mark(self):
        batch_id, env = self.start()
        self.record(env, batch_id, "SYN-2", "completed", "tests: 14 passed; QA verdict pass run r-9")
        row = self.rows()[-1]
        self.assertEqual((row["taskId"], row["status"]), ("SYN-2", "completed"))
        self.assertEqual(row["batch"]["id"], batch_id)
        self.assertEqual(row["batch"]["verifiedBy"], "angpao")
        self.assertIn("QA verdict", row["batch"]["evidence"])
        self.assertIn(row["priority"], ("P0", "P1", "P2"))  # inherited from the previous snapshot
        self.assertEqual(row["completedBy"]["role"], "angpao")
        self.assertEqual(self.cli("check").returncode, 0)

    def test_blocked_with_question_becomes_an_owner_question_and_rerecord_overwrites(self):
        batch_id, env = self.start()
        self.cli("batch", "record", "--batch", batch_id, "--task-id", "SYN-4", "--outcome", "blocked", "--question", "which supplier should we use?", env=env)
        self.assertTrue(self.rows()[-1]["blockers"][0].startswith("ถามเจ้าของ: which supplier"))
        status = json.loads(self.cli("batch", "status", "--json", env=env).stdout)
        self.assertEqual((status["recorded"], status["blocked"]), (1, 1))
        self.record(env, batch_id, "SYN-4", "completed", "owner answered in chat; implemented in commit abc1234")
        status = json.loads(self.cli("batch", "status", "--json", env=env).stdout)
        self.assertEqual((status["recorded"], status["blocked"], status["completed"]), (1, 0, 1))
        self.assertEqual(self.rows()[-1]["blockers"], [])

    def test_progress_counts_only_batch_records(self):
        batch_id, env = self.start()
        self.cli("event", json.dumps({"taskId": "SYN-1", "event": "assign", "actor": {"role": "phayu", "engine": "codex", "runId": "r1"}, "summary": "dispatch"}), env=env)
        self.cli("event", json.dumps({"taskId": "SYN-1", "event": "agent_result", "actor": {"role": "phayu", "engine": "codex", "runId": "r1"}, "summary": "done", "result": {"exitCode": 0}}), env=env)
        self.append({"taskId": "SYN-2", "status": "completed", "agent": "angpao", "task": "x", "lastAction": "closed by hand"})
        status = json.loads(self.cli("batch", "status", "--json", env=env).stdout)
        self.assertEqual(status["recorded"], 0)
        self.assertEqual(status["notProcessed"], 7)

    def test_status_counts_and_done_state(self):
        batch_id, env = self.start("s-done")
        ids = self.batch_file(batch_id)["items"]
        outcomes = ["completed", "completed", "blocked", "failed", "in_progress", "pending", "completed"]
        for task, outcome in zip(ids, outcomes):
            extra = {"blocked": ("--question", "decide?")}.get(outcome, ())
            self.cli("batch", "record", "--task-id", task, "--outcome", outcome, "--evidence", "evidence for this item, run r-3", *extra, env=env)
        status = json.loads(self.cli("batch", "status", "--json", env=env).stdout)
        self.assertEqual((status["completed"], status["blocked"], status["failed"], status["unchanged"], status["notProcessed"]), (3, 1, 1, 2, 0))
        self.assertEqual(status["status"], "done")
        self.assertIn("done", self.cli("batch", "next", env={"CLAUDE_CODE_SESSION_ID": "s-done"}, ok=False).stdout + self.cli("batch", "list").stdout)

    def test_two_sessions_never_claim_the_same_task(self):
        a, env_a = self.start(CLAUDE_S)
        b, env_b = self.start(CODEX_S, "codex")
        wave_a = json.loads(self.cli("batch", "next", "--json", env=env_a).stdout)["items"]
        wave_b = json.loads(self.cli("batch", "next", "--json", env=env_b).stdout)
        self.assertTrue(set(wave_a).isdisjoint(wave_b["items"]))
        self.assertEqual(len(wave_b["items"]), 3)
        self.assertEqual(set(wave_b["waitingOnOthers"]), set(wave_a))  # reported, not silently dropped
        # a stopped batch releases its claims
        self.cli("batch", "stop", env=env_a)
        c, env_c = self.start(CLAUDE_S2)
        wave_c = json.loads(self.cli("batch", "next", "--json", env=env_c).stdout)["items"]
        self.assertTrue(set(wave_c).isdisjoint(wave_b["items"]))

    def test_stop_resume_list_and_next_on_stopped(self):
        batch_id, env = self.start()
        self.cli("batch", "next", env=env)
        self.cli("batch", "stop", env=env)
        done = self.cli("batch", "next", env=env, ok=False)
        self.assertIn("stopped", done.stderr)
        self.assertIn("stopped", self.cli("batch", "list").stdout)
        self.cli("batch", "resume", "--batch", batch_id, env=env)
        self.assertIn("wave 1", self.cli("batch", "next", env=env).stdout)

    def test_migrate_and_audit_accept_the_batch_field(self):
        batch_id, env = self.start()
        self.record(env, batch_id, "SYN-1")
        self.assertEqual(self.cli("migrate", "--dry-run").returncode, 0)
        self.assertIn("audit:", self.cli("audit").stdout)
        latest = [json.loads(line) for line in self.cli("latest").stdout.splitlines()]
        self.assertEqual(next(r for r in latest if r["taskId"] == "SYN-1")["batch"]["id"], batch_id)

    def test_a_later_snapshot_does_not_inherit_old_evidence(self):
        batch_id, env = self.start()
        self.record(env, batch_id, "SYN-1")
        self.append({"taskId": "SYN-1", "status": "in_progress", "lastAction": "reopened"})
        self.assertNotIn("batch", self.rows()[-1])


class FixRound(Workspace):
    def test_completed_evidence_must_be_checkable(self):
        batch_id, env = self.start()
        for prose in ("I checked everything carefully and it is all fine", "looks good to me, done"):
            done = self.cli("batch", "record", "--batch", batch_id, "--task-id", "SYN-1", "--outcome", "completed", "--evidence", prose, env=env, ok=False)
            self.assertEqual(done.returncode, 1)
            self.assertIn("checkable", done.stderr)
        good = ["src/app/main.py updated", "see report.md", "commit 3fa9c21 pushed", "run r-12 finished exit=0", "QA verdict for CORE-34 pass", "test_login passes exit 0", "agent run_8f3a ok exit=0 · QA verdict PASS"]
        for index, evidence in enumerate(good, 1):
            self.record(env, batch_id, f"SYN-{index}", "completed", evidence)
        self.assertEqual(len([r for r in self.rows() if r.get("batch")]), len(good))

    def test_start_warns_about_items_claimed_by_another_active_batch(self):
        a, env_a = self.start(CLAUDE_S)
        wave = json.loads(self.cli("batch", "next", "--json", env=env_a).stdout)["items"]
        env_b = {"CODEX_THREAD_ID": CODEX_S}
        out = self.cli("batch", "start", "--ids", *wave, "SYN-7", env=env_b).stdout
        self.assertIn("warning:", out)
        self.assertIn(a, out)
        self.assertIn("claude:", out)
        self.assertIn("batch adopt", out)
        self.assertIn("batch stop", out)

    def test_next_skips_items_another_batch_just_recorded(self):
        a, env_a = self.start(CLAUDE_S)
        env_b = {"CODEX_THREAD_ID": CODEX_S}
        self.cli("batch", "start", "--ids", "SYN-1", env=env_b)
        b = next(x for x in json.loads(self.cli("batch", "list", "--json").stdout) if x["runtime"] == "codex")["id"]
        self.record(env_b, b, "SYN-1", "completed", "report.md written")
        items = json.loads(self.cli("batch", "next", "--json", env=env_a).stdout)
        self.assertNotIn("SYN-1", items["items"])
        self.assertEqual(items["waitingOnOthers"].get("SYN-1"), b)

    def test_record_into_a_batch_of_another_session_needs_force(self):
        a, env_a = self.start(CLAUDE_S)
        other = {"CODEX_THREAD_ID": CODEX_S}
        refused = self.cli("batch", "record", "--batch", a, "--task-id", "SYN-1", "--outcome", "completed", "--evidence", "report.md written", env=other, ok=False)
        self.assertIn("belongs to claude", refused.stderr)
        self.assertIn("batch adopt", refused.stderr)
        self.assertEqual(len([r for r in self.rows() if r.get("batch")]), 0)
        self.cli("batch", "record", "--batch", a, "--task-id", "SYN-1", "--outcome", "completed", "--evidence", "report.md written", "--force", env=other)
        self.cli("batch", "record", "--batch", a, "--task-id", "SYN-2", "--outcome", "completed", "--evidence", "report.md written")  # no session known: allowed

    def test_ids_accept_commas(self):
        out = json.loads(self.cli("batch", "start", "--ids", "SYN-1,SYN-2", "SYN-3", "--session", "comma-1", "--json").stdout)
        self.assertEqual(out["total"], 3)

    def test_dead_pid_is_labelled_ended(self):
        batch_id, env = self.start(CLAUDE_S)
        wave = json.loads(self.cli("batch", "next", "--json", env=env).stdout)["items"]
        (self.root / ".office").mkdir()
        (self.root / ".office" / "agents.json").write_text(json.dumps({"run-x": {"taskId": wave[0], "pid": 999999, "status": "running"}}), encoding="utf-8")
        self.cli("batch", "adopt", "--batch", batch_id, env={"CODEX_THREAD_ID": CODEX_S})
        self.assertIn("ended (pid dead)", self.cli("batch", "next", env={"CODEX_THREAD_ID": CODEX_S}).stdout)

    def test_adopt_offer_only_for_batches_active_in_the_last_14_days(self):
        batch_id, _ = self.start(CLAUDE_S)
        path = self.root / ".aw" / "state" / "batches" / f"{batch_id}.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        data["createdAt"] = "2026-01-01T00:00:00Z"
        path.write_text(json.dumps(data), encoding="utf-8")
        offer = workflow_hook.handle({"hook_event_name": "SessionStart", "session_id": CODEX_S, "source": "startup", "turn_id": "t0"}, self.root, {"CODEX_THREAD_ID": CODEX_S})
        self.assertNotIn("batch adopt", offer["hookSpecificOutput"]["additionalContext"])


BULK_YES = ["ทำทุกงานที่ค้างให้เสร็จ", "ปิดทุกงานที่ค้างอยู่", "เคลียร์ทุก task ที่ค้าง", "clear the backlog", "เคลียร์ task in_progress ทั้งหมดในเลน BT ให้จบ รอบละ 3 ตัว", "finish all in_progress tasks", "close every task in lane BT", "ทำงาน CORE-1 CORE-2 CORE-3 ให้เสร็จ",
            "please do these 5 tasks", "clear 12 tasks today", "ปิดงานค้างทั้งหมดให้หน่อย", "Fix CORE-1, CORE-2 and CORE-3", "ช่วยเคลียร์ in_progress ทุกงานที"]
BULK_NO = ["fix the bug in all tasks view", "แก้ bug ในหน้า task ทั้งหมด", "finish the task list page, all tasks tab should show tasks", "show me all tasks", "ทำไมงานทั้งหมดช้า", "สรุปงานทั้งหมดให้หน่อย", "fix the bug in TASK-12", "แก้บั๊กในงานนี้", "all tests pass? run the tests", "close this task",
           "run the 2 tasks", "what is the status of all tasks?", "ok", "ต่อ", "implement the login page", "Do the docs for CORE-1 and compare with CORE-2"]


class BulkOrder(Workspace):
    def prompt(self, text, session=CLAUDE_S, environ=None):
        return workflow_hook.handle({"hook_event_name": "UserPromptSubmit", "session_id": session, "prompt": text}, self.root, dict(environ or {}))

    def test_vectors(self):
        for text in BULK_YES:
            self.assertTrue(task_batch.is_bulk_order(text), text)
        for text in BULK_NO:
            self.assertFalse(task_batch.is_bulk_order(text), text)

    def test_bulk_prompt_gets_the_hint_and_one_stop_block_then_never_again(self):
        out = self.prompt("เคลียร์ task in_progress ทั้งหมดให้จบ")
        self.assertIn("batch start", out["hookSpecificOutput"]["additionalContext"])
        self.assertIn("งานเหมา", out["hookSpecificOutput"]["additionalContext"])
        first = self.guard(CLAUDE_S)
        self.assertEqual(first["decision"], "block")
        self.assertIn("ยังไม่ได้เปิด batch", first["reason"])
        self.assertIsNone(self.guard(CLAUDE_S))  # one flag blocks once

    def test_a_batch_started_after_the_order_clears_the_nudge(self):
        self.prompt("finish all in_progress tasks")
        self.start(CLAUDE_S)
        out = self.guard(CLAUDE_S)
        self.assertNotIn("ยังไม่ได้เปิด batch", (out or {}).get("reason", ""))  # only the normal batch block remains

    def test_print_run_is_flagged_without_context_and_still_nudged(self):
        env = {"CLAUDE_CODE_ENTRYPOINT": "sdk-cli"}
        self.assertIsNone(self.prompt("finish all in_progress tasks", environ=env))
        self.assertEqual(self.guard(CLAUDE_S, environ=env)["decision"], "block")

    def test_never_for_leaves_off_switches_or_normal_prompts_or_an_open_batch(self):
        self.assertIsNone(self.prompt("finish all in_progress tasks", environ={"OFFICE_ROLE": "phayu"}))
        self.assertIsNone(self.prompt("finish all in_progress tasks", environ={"AW_WORKFLOW_HOOK": "off"}))
        self.assertIsNone(self.guard(CLAUDE_S))
        self.prompt("finish all in_progress tasks", environ={"AW_BATCH_GUARD": "off"})
        self.assertIsNone(self.guard(CLAUDE_S))
        self.prompt("show me all tasks")
        self.assertIsNone(self.guard(CLAUDE_S))
        self.start(CLAUDE_S)
        self.prompt("close every task please")
        self.cli("batch", "stop", env={"CLAUDE_CODE_SESSION_ID": CLAUDE_S})
        self.assertIsNone(self.guard(CLAUDE_S))

    def test_other_session_is_not_nudged_and_codex_works_too(self):
        self.prompt("finish all in_progress tasks")
        self.assertIsNone(self.guard(CLAUDE_S2))
        out = workflow_hook.handle({"hook_event_name": "UserPromptSubmit", "session_id": CODEX_S, "turn_id": "t", "prompt": "finish all in_progress tasks"}, self.root, {"CODEX_THREAD_ID": CODEX_S})
        self.assertIn("batch start", out["hookSpecificOutput"]["additionalContext"])
        self.assertEqual(self.guard(CODEX_S, codex=True)["decision"], "block")


class StopGuard(Workspace):
    def test_blocks_the_owner_session_for_claude_and_codex_payloads(self):
        batch_id, _ = self.start(CLAUDE_S)
        out = self.guard(CLAUDE_S)
        self.assertEqual(out["decision"], "block")
        reason = out["reason"]
        self.assertLessEqual(len(reason.splitlines()), 3)
        for needle in (batch_id, "batch next", "batch record", "blocked", "--question", "เหลือ 7"):
            self.assertIn(needle, reason)
        self.cli("batch", "stop", "--batch", batch_id)
        codex_id, _ = self.start(CODEX_S, "codex")
        out = self.guard(CODEX_S, codex=True)
        self.assertEqual(out["decision"], "block")
        self.assertIn(codex_id, out["reason"])

    def test_print_run_session_is_still_guarded_but_a_leaf_is_not(self):
        self.start(CLAUDE_S)
        self.assertEqual(self.guard(CLAUDE_S, environ={"CLAUDE_CODE_ENTRYPOINT": "sdk-cli"})["decision"], "block")
        self.assertIsNone(self.guard(CLAUDE_S, environ={"OFFICE_ROLE": "phayu"}))
        self.assertIsNone(self.guard(CLAUDE_S, agent_id="a1"))
        self.assertIsNone(self.guard(CLAUDE_S, environ={"AW_WORKFLOW_HOOK": "off"}))

    def test_silent_for_other_sessions_and_the_other_runtime(self):
        self.start(CLAUDE_S)
        self.assertIsNone(self.guard(CLAUDE_S2))
        self.assertIsNone(self.guard(CLAUDE_S, codex=True))  # same id string but a Codex payload: not this batch's runtime

    def test_silent_when_off_stopped_paused_or_done(self):
        batch_id, env = self.start(CLAUDE_S)
        self.assertIsNone(self.guard(CLAUDE_S, environ={"AW_BATCH_GUARD": "off"}))
        (self.root / "interconnect").mkdir()
        (self.root / "interconnect" / "model-budget-policy.local.json").write_text(json.dumps({"workflowGuard": {"batchGuard": 0}}), encoding="utf-8")
        self.assertIsNone(self.guard(CLAUDE_S))
        (self.root / "interconnect" / "model-budget-policy.local.json").unlink()
        self.assertIsNotNone(self.guard(CLAUDE_S))
        self.cli("batch", "stop", env=env)
        self.assertIsNone(self.guard(CLAUDE_S))
        self.cli("batch", "resume", env=env)
        for task in self.batch_file(batch_id)["items"]:
            self.record(env, batch_id, task)
        self.assertIsNone(self.guard(CLAUDE_S))
        self.assertEqual(self.batch_file(batch_id)["status"], "done")

    def test_no_progress_for_three_blocks_pauses_and_lets_the_turn_end(self):
        batch_id, env = self.start(CLAUDE_S)
        for _ in range(3):
            self.assertEqual(self.guard(CLAUDE_S)["decision"], "block")
        self.assertIsNone(self.guard(CLAUDE_S))
        data = self.batch_file(batch_id)
        self.assertEqual(data["paused"], "no_progress")
        self.assertTrue(data["pausedLeft"])
        self.assertIsNone(self.guard(CLAUDE_S))  # stays silent
        # a paused batch is mentioned by the next SessionStart / prompt
        hint = workflow_hook.handle({"hook_event_name": "SessionStart", "session_id": CLAUDE_S, "source": "compact"}, self.root, {})
        self.assertIn("no_progress", hint["hookSpecificOutput"]["additionalContext"])
        self.cli("batch", "resume", "--batch", batch_id, env=env)
        self.assertEqual(self.guard(CLAUDE_S)["decision"], "block")

    def test_progress_resets_the_stall_counter(self):
        batch_id, env = self.start(CLAUDE_S)
        tasks = self.batch_file(batch_id)["items"]
        for task in tasks[:5]:
            self.assertEqual(self.guard(CLAUDE_S)["decision"], "block")
            self.assertEqual(self.guard(CLAUDE_S)["decision"], "block")
            self.record(env, batch_id, task)  # progress between blocks: never reaches 3 in a row
        self.assertEqual(self.guard(CLAUDE_S)["decision"], "block")

    def test_nothing_actionable_left_is_silent(self):
        a, env_a = self.start(CLAUDE_S)
        wave = json.loads(self.cli("batch", "next", "--json", env=env_a).stdout)["items"]
        env_b = {"CODEX_THREAD_ID": CODEX_S}
        self.cli("batch", "start", "--ids", *wave, env=env_b)
        self.assertIn("claimed by, or already recorded in, another batch", self.cli("batch", "next", env=env_b).stdout)
        self.assertIsNone(self.guard(CODEX_S, codex=True))  # everything left is held by the other batch: nothing to do here

    def test_child_guard_still_comes_first_for_codex(self):
        self.start(CODEX_S, "codex")
        calls = []
        original = workflow_hook.codex_stop
        workflow_hook.codex_stop = lambda payload, root, environ: calls.append("child") or {"decision": "block", "reason": "child first"}
        try:
            out = self.guard(CODEX_S, codex=True)
        finally:
            workflow_hook.codex_stop = original
        self.assertEqual((calls, out["reason"]), (["child"], "child first"))

    def test_fails_open_on_a_corrupt_state_file(self):
        batch_id, _ = self.start(CLAUDE_S)
        (self.root / ".aw" / "state" / "batches" / f"{batch_id}.json").write_text("{not json", encoding="utf-8")
        self.assertIsNone(self.guard(CLAUDE_S))


class Reminders(Workspace):
    def test_session_start_and_prompt_carry_one_line_for_the_owner_session(self):
        batch_id, _ = self.start(CLAUDE_S)
        start = workflow_hook.handle({"hook_event_name": "SessionStart", "session_id": CLAUDE_S, "source": "compact"}, self.root, {})
        text = start["hookSpecificOutput"]["additionalContext"]
        self.assertIn(f"batch {batch_id} active: เหลือ 7", text)
        self.assertIn("batch next", text)
        prompt = workflow_hook.handle({"hook_event_name": "UserPromptSubmit", "session_id": CLAUDE_S, "prompt": "ต่อ"}, self.root, {})
        self.assertIn(batch_id, prompt["hookSpecificOutput"]["additionalContext"])
        other = workflow_hook.handle({"hook_event_name": "SessionStart", "session_id": CLAUDE_S2, "source": "compact"}, self.root, {})
        self.assertNotIn(batch_id, other["hookSpecificOutput"]["additionalContext"])

    def test_off_switch_removes_the_lines(self):
        batch_id, _ = self.start(CLAUDE_S)
        start = workflow_hook.handle({"hook_event_name": "SessionStart", "session_id": CLAUDE_S, "source": "compact"}, self.root, {"AW_BATCH_GUARD": "off"})
        self.assertNotIn(batch_id, start["hookSpecificOutput"]["additionalContext"])


class Adopt(Workspace):
    def test_claude_to_codex_moves_the_guard_and_keeps_claimed_items(self):
        batch_id, env = self.start(CLAUDE_S)
        wave = json.loads(self.cli("batch", "next", "--json", env=env).stdout)["items"]
        self.record(env, batch_id, wave[0])
        self.assertEqual(self.guard(CLAUDE_S)["decision"], "block")
        # a fresh Codex session (tokens ran out in Claude) sees the batch at startup but does not take it by itself
        offer = workflow_hook.handle({"hook_event_name": "SessionStart", "session_id": CODEX_S, "source": "startup", "turn_id": "t0"}, self.root, {"CODEX_THREAD_ID": CODEX_S})
        text = offer["hookSpecificOutput"]["additionalContext"]
        self.assertIn(f"batch adopt --batch {batch_id}", text)
        self.assertIn("claude session", text)
        self.assertIsNone(self.guard(CODEX_S, codex=True))
        codex_env = {"CODEX_THREAD_ID": CODEX_S}
        done = self.cli("batch", "adopt", "--batch", batch_id, env=codex_env)
        self.assertIn("re-check", done.stdout)
        data = self.batch_file(batch_id)
        self.assertEqual((data["runtime"], data["session"]), ("codex", CODEX_S))
        self.assertEqual(data["adopts"][0]["from"], {"runtime": "claude", "session": CLAUDE_S})
        self.assertEqual(data["adopts"][0]["to"], {"runtime": "codex", "session": CODEX_S})
        self.assertIsNone(self.guard(CLAUDE_S))  # the old session no longer owns it
        self.assertEqual(self.guard(CODEX_S, codex=True)["decision"], "block")  # the new one does
        nxt = self.cli("batch", "next", env=codex_env).stdout
        for task in wave[1:]:
            self.assertIn(f"[re-check] {task}", nxt)  # claimed but unrecorded: kept, marked
        self.assertNotIn(f"[re-check] {wave[0]}", nxt)  # recorded: not asked again
        again = json.loads(self.cli("batch", "next", "--json", env=codex_env).stdout)
        self.assertEqual(again["items"], wave[1:])

    def test_codex_to_claude(self):
        batch_id, env = self.start(CODEX_S, "codex")
        self.cli("batch", "next", env=env)
        claude_env = {"CLAUDE_CODE_SESSION_ID": CLAUDE_S}
        self.cli("batch", "adopt", env=claude_env)  # the only adoptable batch: no --batch needed
        data = self.batch_file(batch_id)
        self.assertEqual((data["runtime"], data["session"]), ("claude", CLAUDE_S))
        self.assertIsNone(self.guard(CODEX_S, codex=True))
        self.assertEqual(self.guard(CLAUDE_S)["decision"], "block")

    def test_adopt_refuses_own_stopped_done_and_ambiguous(self):
        batch_id, env = self.start(CLAUDE_S)
        self.assertIn("already belongs", self.cli("batch", "adopt", "--batch", batch_id, env=env, ok=False).stderr)
        self.cli("batch", "stop", env=env)
        self.assertIn("stopped by the owner", self.cli("batch", "adopt", "--batch", batch_id, env={"CODEX_THREAD_ID": CODEX_S}, ok=False).stderr)
        self.assertIn("no adoptable", self.cli("batch", "adopt", env={"CODEX_THREAD_ID": CODEX_S}, ok=False).stderr)

    def test_a_running_child_is_not_redispatched(self):
        batch_id, env = self.start(CLAUDE_S)
        wave = json.loads(self.cli("batch", "next", "--json", env=env).stdout)["items"]
        office = self.root / ".office"
        (office / "logs").mkdir(parents=True)
        sleeper = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
        try:
            (office / "agents.json").write_text(json.dumps({
                "run-live": {"role": "phayu", "taskId": wave[0], "pid": sleeper.pid, "status": "running", "log": ".office/logs/run-live.log"},
                "run-done": {"role": "phayu", "taskId": wave[1], "pid": 999999, "status": "done", "log": ".office/logs/run-done.log"},
            }), encoding="utf-8")
            (office / "logs" / "run-done.last.txt").write_text("finished: fixture read", encoding="utf-8")
            self.cli("batch", "adopt", "--batch", batch_id, env={"CODEX_THREAD_ID": CODEX_S})
            text = self.cli("batch", "next", env={"CODEX_THREAD_ID": CODEX_S}).stdout
        finally:
            sleeper.kill()
            sleeper.wait()
        self.assertIn("RUNNING (live pid) — wait for it, do not re-dispatch", text)
        self.assertIn("child run-done", text)
        self.assertIn("run-done.last.txt", text)
        self.assertIn("do NOT re-dispatch", text)

    def test_resume_can_rebind_after_clear(self):
        batch_id, env = self.start(CLAUDE_S)
        self.cli("batch", "stop", env=env)
        self.cli("batch", "resume", "--batch", batch_id, "--rebind", CLAUDE_S2, env=env)
        self.assertEqual(self.batch_file(batch_id)["session"], CLAUDE_S2)


class SettingsAndRules(unittest.TestCase):
    def test_template_registers_a_claude_stop_hook_with_the_same_launcher(self):
        settings = json.loads((TEMPLATE / ".claude" / "settings.json").read_text(encoding="utf-8"))
        stop = settings["hooks"]["Stop"][0]["hooks"][0]
        self.assertEqual(stop["command"], settings["hooks"]["SessionStart"][0]["hooks"][0]["command"])
        self.assertIn("workflow_hook.py", stop["command"])
        self.assertNotIn("matcher", settings["hooks"]["Stop"][0])

    def test_the_rule_is_everywhere_it_must_be(self):
        needle = "task_log.py batch"
        for rel in ("WORKFLOW.md", "CLAUDE.md", "AGENTS.md", ".codex/config.toml", "interconnect/runtime-adapters.md",
                    ".claude/skills/session-start/SKILL.md", ".claude/skills/session-end/SKILL.md",
                    ".agents/skills/session-start/SKILL.md", ".agents/skills/session-end/SKILL.md"):
            self.assertIn(needle, (TEMPLATE / rel).read_text(encoding="utf-8"), rel)


if __name__ == "__main__":
    unittest.main()

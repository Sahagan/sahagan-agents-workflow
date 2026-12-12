import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path


class TaskLogTests(unittest.TestCase):

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="tasklog-test-"))
        root = self.tmp / "workflow"
        script_src = Path(__file__).resolve().parents[1] / "scripts" / "task_log.py"
        script_dst = root / "scripts" / "task_log.py"
        script_dst.parent.mkdir(parents=True)
        shutil.copyfile(script_src, script_dst)
        self.log = root / "projects" / "task-log.jsonl"
        self.script = script_dst

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_cmd(self, *args, input_text=None):
        return subprocess.run(
            [sys.executable, str(self.script), *args],
            cwd=self.tmp,
            input=input_text,
            capture_output=True,
            encoding="utf-8",
            timeout=15,
        )

    def rows(self, result):
        self.assertEqual(result.returncode, 0, result.stderr)
        return [json.loads(line) for line in result.stdout.splitlines()]

    BASE = {"taskId": "TEST-1", "agent": "phayu", "task": "ตรวจ fixture", "status": "in_progress", "createdBy": "owner", "priority": "P2"}

    def test_appends_milestones_from_any_cwd_and_preserves_history(self):
        start, = self.rows(self.run_cmd("append", "-", input_text=json.dumps({
            **self.BASE, "event": "start", "files": [r"src\index.js"], "startedAt": "2026-06-13T17:00:00+07:00",
        }, ensure_ascii=False)))
        self.assertEqual(start["files"], ["src/index.js"])
        self.assertEqual(start["startedAt"], "2026-06-13T10:00:00Z")
        self.assertTrue(start["updatedAt"].endswith("Z"))
        self.assertIsNone(start["completedAt"])
        original = self.log.read_bytes()
        done, = self.rows(self.run_cmd("append", '{"taskId":"TEST-1","status":"completed","event":"completion","qaApproved":true}'))
        self.assertTrue(self.log.read_bytes().startswith(original))
        self.assertEqual(done["agent"], "phayu")
        self.assertEqual(done["task"], self.BASE["task"])
        self.assertEqual(done["startedAt"], start["startedAt"])
        self.assertEqual(done["completedAt"], done["updatedAt"])
        end, = self.rows(self.run_cmd("append", '{"taskId":"TEST-1","status":"completed","event":"session_end"}'))
        self.assertEqual(end["completedAt"], done["completedAt"])
        self.assertEqual(self.rows(self.run_cmd("latest")), [end])
        self.assertEqual(self.rows(self.run_cmd("latest", "--open")), [])
        check = self.run_cmd("check")
        self.assertEqual(check.returncode, 0, check.stderr)
        self.assertEqual(check.stdout.strip(), "OK: 3 row(s), 1 task(s)")

    def test_legacy_snapshots_sparse_updates_and_missing_tail_newline(self):
        self.log.parent.mkdir()
        legacy = [
            {**self.BASE, "startedAt": "2026-06-13T10:00:00Z", "verificationGate": "pending", "qaApproved": False},
            {"taskId": "TEST-2", "status": "pending"},
            {"taskId": "TEST-3", "status": "failed"},
            {"taskId": "TEST-1", "status": "blocked", "blockers": ["fixture"]},
            {"taskId": "TEST-1", "lastAction": "asked for fixture"},
        ]
        original = ("\r\n\r\n".join(json.dumps(record) for record in legacy)).encode()
        self.log.write_bytes(original)
        first, second = self.rows(self.run_cmd("latest", "--open"))
        self.assertEqual([first["status"], second["status"]], ["blocked", "pending"])
        self.assertEqual(first["task"], self.BASE["task"])
        self.assertEqual(first["lastAction"], "asked for fixture")
        update, = self.rows(self.run_cmd("append", '{"taskId":"TEST-1","status":"in_progress","blockers":[]}'))
        self.assertEqual(update["blockers"], [])
        self.assertTrue(self.log.read_bytes().startswith(original + b"\n"))
        self.assertEqual(self.run_cmd("check").returncode, 0)

    def test_reopening_clears_completion_and_inherited_qa(self):
        self.rows(self.run_cmd("append", json.dumps({
            **self.BASE, "status": "completed", "verificationGate": "passed", "qaApproved": True,
        })))
        reopened, = self.rows(self.run_cmd("append", '{"taskId":"TEST-1","status":"in_progress"}'))
        self.assertIsNone(reopened["completedAt"])
        self.assertEqual(reopened["verificationGate"], "pending")
        self.assertFalse(reopened["qaApproved"])

    def _assert_reject(self, raw, message):
        self.rows(self.run_cmd("append", json.dumps(self.BASE)))
        original = self.log.read_bytes()
        result = self.run_cmd("append", raw)
        self.assertEqual(result.returncode, 1)
        self.assertIn(message, result.stderr)
        self.assertEqual(self.log.read_bytes(), original)

    def test_rejects_array_input(self):
        self._assert_reject("[]", "JSON object")

    def test_rejects_missing_taskId(self):
        self._assert_reject('{"status":"pending"}', "taskId")

    def test_rejects_missing_status(self):
        self._assert_reject('{"taskId":"TEST-2"}', "status is required")

    def test_rejects_invalid_status_value(self):
        self._assert_reject('{"taskId":"TEST-2","status":"done"}', "status must be")

    def test_rejects_missing_agent_on_first_append(self):
        self._assert_reject('{"taskId":"TEST-2","status":"pending"}', "agent")

    def test_rejects_missing_task_string(self):
        self._assert_reject('{"taskId":"TEST-2","status":"pending","agent":"phayu"}', "task must be")

    def test_rejects_non_iso_startedAt(self):
        self._assert_reject('{"taskId":"TEST-1","status":"in_progress","startedAt":"2026-06-13"}', "ISO-8601")

    def test_rejects_string_blockers(self):
        self._assert_reject('{"taskId":"TEST-1","status":"blocked","blockers":"fixture"}', "array of strings")

    def test_rejects_non_bool_qaApproved(self):
        self._assert_reject('{"taskId":"TEST-1","status":"in_progress","qaApproved":"true"}', "boolean")

    def test_rejects_nan_constant(self):
        self._assert_reject('{"taskId":"TEST-1","status":"in_progress","extra":NaN}', "valid JSON")

    def test_reports_malformed_line_and_blocks_append(self):
        self.rows(self.run_cmd("append", json.dumps(self.BASE)))
        with self.log.open("ab") as handle:
            handle.write(b"\n{truncated\n")
        original = self.log.read_bytes()
        for args in [("check",), ("latest",), ("append", json.dumps(self.BASE))]:
            result = self.run_cmd(*args)
            self.assertEqual(result.returncode, 1)
            self.assertIn("line 3:", result.stderr)
            self.assertFalse(result.stdout)
        self.assertEqual(self.log.read_bytes(), original)

    def test_task_log_cannot_redirect_writes_outside_the_workflow(self):
        self.log.parent.mkdir()
        outside = self.tmp / "outside.jsonl"
        outside.write_text(json.dumps(self.BASE) + "\n", encoding="utf-8")
        original = outside.read_bytes()
        try:
            self.log.symlink_to(outside)
        except OSError as exc:
            self.skipTest(f"symlinks unavailable: {exc}")
        result = self.run_cmd("append", json.dumps(self.BASE))
        self.assertEqual(result.returncode, 1)
        self.assertIn("symbolic links", result.stderr)
        self.assertEqual(outside.read_bytes(), original)

    def test_parallel_appends_merge_updates_without_losing_fields(self):
        self.rows(self.run_cmd("append", json.dumps(self.BASE)))

        def update(number):
            payload = {"taskId": "TEST-1", "status": "in_progress", f"field{number}": number}
            self.rows(self.run_cmd("append", json.dumps(payload)))

        with ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(update, range(12)))
        latest, = self.rows(self.run_cmd("latest"))
        self.assertEqual(len(self.log.read_bytes().splitlines()), 13)
        for i in range(12):
            self.assertEqual(latest[f"field{i}"], i)


if __name__ == "__main__":
    unittest.main()

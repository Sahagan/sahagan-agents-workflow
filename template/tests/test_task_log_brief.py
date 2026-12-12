"""`brief` / `touched` and the session start marker, plus the 1.11.1 QA fixes that live in task_log.py
(Codex hooks_changed state, dotted trust, legacy actor role / files stringification). Synthetic data only."""
import json
import os
from pathlib import Path
import shutil
import sys
import unittest

from test_workflow_guard import Base, CLEAN_ENV, TEMPLATE, rows_of  # noqa: E402

sys.path.insert(0, str(TEMPLATE / "scripts"))
import task_log  # noqa: E402


def iso(days=0, hours=0, minutes=0):
    from datetime import datetime, timedelta, timezone
    base = datetime.now(timezone.utc).replace(microsecond=0)  # brief's idle is relative to the real clock
    return (base - timedelta(days=days, hours=hours, minutes=minutes)).isoformat().replace("+00:00", "Z")


def snapshot(task_id, status, when, **extra):
    row = {"taskId": task_id, "agent": "angpao", "task": f"task {task_id}", "status": status, "updatedAt": when, "at": when,
           "createdBy": "owner", "priority": "P2", "actor": {"role": "angpao", "engine": "claude"}}
    row.update(extra)
    return row


class BriefTests(Base):
    def synthetic_log(self):
        """50 tasks, 11 open: 39 closed ones plus a spread of priorities / blocked / owner questions."""
        rows = []
        for n in range(39):
            rows.append(snapshot(f"DONE-{n}", "completed", iso(days=3 + n % 5), title=f"Closed task number {n} that is long enough to matter"))
        spec = [
            ("A-1", "P2", "in_progress", iso(hours=2), "Wire the checkout page to the promotion service and add the retry banner for failed payments", []),
            ("A-2", "P0", "in_progress", iso(days=1), "Production login redirect loop", []),
            ("A-3", "P0", "blocked", iso(days=2), "Fix the order sync", ["waiting for the vendor API key rotation", "second blocker"]),
            ("A-4", "P1", "pending", iso(minutes=5), "Draft the parent-facing summary", ["ask owner: which school list to use"]),
            ("A-5", "P3", "pending", iso(days=9), "Tidy the old fixtures", []),
            ("A-6", "P1", "blocked", iso(days=4), "Migrate the report job", ["needs DBA review"]),
            ("A-7", "P2", "pending", iso(hours=30), "Refactor the exporter", []),
            ("A-8", "P1", "in_progress", iso(hours=1), "Review the new onboarding flow", []),
            ("A-9", "P2", "blocked", iso(hours=3), "Upgrade the queue worker", ["Q: which region?"]),
            ("A-10", "P3", "in_progress", iso(days=20), "Prototype the dashboard", []),
            ("A-11", None, "pending", iso(days=1), "Legacy task without a priority", []),
        ]
        for task_id, priority, status, when, title, blockers in spec:
            row = snapshot(task_id, status, when, title=title, blockers=blockers, actor={"role": "phayu", "engine": "codex"})
            if priority:
                row["priority"] = priority
            else:
                del row["priority"]
            rows.append(row)
        self.write_raw(rows)

    def brief(self, *args):
        result = self.cli("brief", *args)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def test_open_brief_sort_format_and_size_bound(self):
        self.synthetic_log()
        out = self.brief("--open")
        lines = out.splitlines()
        self.assertEqual(lines[0], "11 open · 50 tasks in log")
        ids = [line.split(" · ")[0] for line in lines[1:]]
        # P0 (blocked first), P1 (blocked first, then most recent), P2 (blocked first, then recent), P3, no priority last
        self.assertEqual(ids, ["A-3", "A-2", "A-6", "A-4", "A-8", "A-9", "A-1", "A-7", "A-5", "A-10", "A-11"])
        by_id = {line.split(" · ")[0]: line for line in lines[1:]}
        self.assertTrue(by_id["A-3"].startswith("A-3 · P0 · blocked · Fix the order sync · phayu/codex · 2d idle · blk:2"))
        self.assertIn("· ?owner", by_id["A-4"])          # "ask owner:" blocker
        self.assertIn("· ?owner", by_id["A-9"])          # "Q:" blocker
        self.assertNotIn("?owner", by_id["A-3"])
        self.assertNotIn("blk:", by_id["A-2"])
        self.assertTrue(by_id["A-11"].startswith("A-11 · — · pending"))
        long_title = by_id["A-1"].split(" · ")[3]
        self.assertEqual(len(long_title), 60)
        self.assertTrue(long_title.endswith("…"))
        self.assertIn(" · 2h idle", by_id["A-1"])
        self.assertIn(" · 5m idle", by_id["A-4"])
        self.assertLessEqual(len(out.encode("utf-8")), 2048, f"{len(out.encode('utf-8'))} bytes")
        latest_open = self.cli("latest", "--open").stdout
        self.assertLess(len(out.encode("utf-8")) * 2, len(latest_open.encode("utf-8")))  # far smaller than the full rows

    def test_limit_all_and_json(self):
        self.synthetic_log()
        limited = self.brief("--open", "--limit", "3").splitlines()
        self.assertEqual(len(limited), 5)
        self.assertEqual(limited[-1], "… +8 more (raise --limit)")
        everything = self.brief("--all").splitlines()
        self.assertEqual(len(everything), 51)
        self.assertTrue(everything[-1].startswith("DONE-"))
        self.assertIn(" ago", everything[-1])
        self.assertEqual(everything[1].split(" · ")[0], "A-3")  # open still first
        data = json.loads(self.brief("--json", "--limit", "2"))
        self.assertEqual([d["taskId"] for d in data], ["A-3", "A-2"])
        self.assertEqual(data[0]["blockers"], 2)
        self.assertIs(data[0]["ownerQuestion"], False)
        self.assertEqual(data[0]["lastActor"], "phayu/codex")
        self.assertEqual(data[0]["idleSeconds"] > 0, True)

    def test_empty_and_missing_log(self):
        out = self.cli("brief", "--open")
        self.assertEqual(out.returncode, 0, out.stderr)
        self.assertEqual(out.stdout.strip(), "0 open · 0 tasks in log")

    def test_legacy_row_without_actor_uses_agent_and_missing_times_do_not_crash(self):
        self.write_raw([{"taskId": "OLD-1", "agent": "bonus", "task": "legacy research", "status": "pending"}])
        out = self.brief("--open").splitlines()
        self.assertTrue(out[1].startswith("OLD-1 · — · pending · legacy research · bonus · ? idle"))


class TouchedTests(Base):
    def seed(self):
        self.write_raw([
            snapshot("T-OLD", "in_progress", iso(days=2), title="only before"),
            snapshot("T-MOVE", "pending", iso(days=2), title="moves during the session"),
            snapshot("T-NEW0", "completed", iso(days=3), title="closed long ago"),
            # the session started at iso(hours=1); everything below is after it
            snapshot("T-MOVE", "in_progress", iso(minutes=40), lastAction="started the work"),
            {"taskId": "T-MOVE", "event": "assign", "auto": True, "actor": {"role": "phayu", "engine": "claude"}, "summary": "assign", "at": iso(minutes=39)},
            {"taskId": "T-MOVE", "event": "agent_result", "auto": True, "actor": {"role": "phayu", "engine": "claude"}, "summary": "subagent returned", "at": iso(minutes=10)},
            snapshot("T-MOVE", "completed", iso(minutes=5), lastAction="verified by QA"),
            snapshot("T-CREATED", "pending", iso(minutes=30), title="created in this session"),
            # an automatic event on an old task is a touch too, even with no snapshot
            {"taskId": "T-OLD", "event": "assign", "auto": True, "actor": {"role": "taifoon", "engine": "codex"}, "summary": "assign", "at": iso(minutes=20)},
        ])

    def touched(self, *args, env=None):
        result = self.cli("touched", *args, env=env)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def test_touched_since_time_with_transitions_and_auto_events(self):
        self.seed()
        data = json.loads(self.touched("--since", iso(hours=1), "--json"))
        tasks = {t["taskId"]: t for t in data["tasks"]}
        self.assertEqual(sorted(tasks), ["T-CREATED", "T-MOVE", "T-OLD"])   # T-NEW0 untouched
        move = tasks["T-MOVE"]
        self.assertEqual((move["statusBefore"], move["transitions"], move["statusAfter"]), ("pending", ["in_progress", "completed"], "completed"))
        self.assertEqual((move["rows"], move["autoRows"]), (4, 2))
        self.assertEqual(move["events"]["assign"], 1)
        self.assertEqual(move["lastAction"], "verified by QA")
        self.assertTrue(tasks["T-CREATED"]["new"])
        self.assertEqual(tasks["T-OLD"]["transitions"], [])
        self.assertEqual(tasks["T-OLD"]["autoRows"], 1)
        self.assertEqual(tasks["T-OLD"]["statusAfter"], "in_progress")
        text = self.touched("--since", iso(hours=1)).splitlines()
        self.assertIn("3 task(s)", text[0])
        move_line = next(line for line in text if line.startswith("T-MOVE"))
        self.assertIn("pending→in_progress→completed", move_line)
        self.assertIn("4 rows (2 auto)", move_line)
        self.assertIn("last: verified by QA", move_line)
        self.assertIn("new→pending", next(line for line in text if line.startswith("T-CREATED")))

    def sessions_file(self):
        return self.root / ".aw" / "state" / "sessions.json"

    def start(self, session_id, source="startup", payload=None, env=None, root=None):
        return self.hook({"hook_event_name": "SessionStart", "source": source, "session_id": session_id, **(payload or {})}, env=env, root=root)

    def test_hook_writes_session_start_and_compaction_keeps_it(self):
        self.start("sess-aaa")
        first = json.loads(self.sessions_file().read_text(encoding="utf-8"))["sessions"]["sess-aaa"]
        self.assertEqual(first["engine"], "claude")
        self.assertEqual(first["source"], "startup")
        # compaction / resume of the same session id never moves the start
        data = json.loads(self.sessions_file().read_text(encoding="utf-8"))
        moved = iso(hours=1)  # computed once: a second tick between two iso() calls made this flaky
        data["sessions"]["sess-aaa"]["startedAt"] = moved
        self.sessions_file().write_text(json.dumps(data), encoding="utf-8")
        self.start("sess-aaa", source="compact")
        self.start("sess-aaa", source="resume")
        self.assertEqual(json.loads(self.sessions_file().read_text(encoding="utf-8"))["sessions"]["sess-aaa"]["startedAt"], moved)
        # Codex payloads are recorded as codex; a leaf worker never writes a marker
        self.start("sess-cdx", payload={"turn_id": "t1", "transcript_path": "/x/.codex/sessions/rollout-1.jsonl"})
        self.assertEqual(json.loads(self.sessions_file().read_text(encoding="utf-8"))["sessions"]["sess-cdx"]["engine"], "codex")
        self.start("sess-leaf", env={"OFFICE_ROLE": "phayu"})
        self.start("sess-leaf2", payload={"agent_id": "a1"})
        self.assertEqual(sorted(json.loads(self.sessions_file().read_text(encoding="utf-8"))["sessions"]), ["sess-aaa", "sess-cdx"])

    def test_touched_since_session_start_after_compaction(self):
        self.seed()
        self.start("sess-aaa")
        data = json.loads(self.sessions_file().read_text(encoding="utf-8"))
        data["sessions"]["sess-aaa"]["startedAt"] = iso(hours=1)
        self.sessions_file().write_text(json.dumps(data), encoding="utf-8")
        self.start("sess-aaa", source="compact")   # compaction: same id, marker survives
        env = {"CLAUDE_CODE_SESSION_ID": "sess-aaa"}
        for args in (["--since-session-start"], ["--session", "sess-aaa"], ["--since", "sess-aaa"]):
            out = self.touched(*args, env=env if args == ["--since-session-start"] else None)
            self.assertIn("3 task(s)", out.splitlines()[0], args)
            self.assertIn("sess-aaa", out.splitlines()[0])
        # without the env id: the latest session of the runtime (claude by default marker) is used
        self.assertIn("3 task(s)", self.touched("--since-session-start", env={"OFFICE_ENGINE": "claude"}).splitlines()[0])
        bad = self.cli("touched", "--session", "nope")
        self.assertEqual(bad.returncode, 1)
        self.assertIn("no start recorded for session nope", bad.stderr)

    def test_since_session_start_falls_back_to_session_state_then_errors(self):
        self.seed()
        none = self.cli("touched", "--since-session-start")
        self.assertEqual(none.returncode, 1)
        self.assertIn("no session start recorded", none.stderr)
        (self.root / "context").mkdir()
        (self.root / "context" / "session-state.json").write_text(json.dumps({"started": "2026-12-12"}), encoding="utf-8")
        out = self.touched("--since-session-start")
        self.assertIn("context/session-state.json started", out.splitlines()[0])
        self.assertIn("task(s)", out.splitlines()[0])

    def test_session_marker_is_pruned(self):
        root = self.root
        for n in range(60):
            task_log.record_session_start(root, f"s-{n:02d}", "claude", "startup", now=iso(minutes=60 - n))
        task_log.record_session_start(root, "ancient", "claude", "startup", now=iso(days=30))  # prune is relative to the newest write
        task_log.record_session_start(root, "fresh", "claude", "startup", now=iso())
        sessions = task_log.load_sessions(root)
        self.assertLessEqual(len(sessions), task_log.SESSION_KEEP_MAX)
        self.assertIn("fresh", sessions)
        self.assertNotIn("ancient", sessions)
        self.assertNotIn("s-00", sessions)
        self.assertEqual(task_log.record_session_start(root, "", "claude"), False)

    def test_sessions_state_is_gitignored_by_aw(self):
        cli = (TEMPLATE.parent / "scripts" / "cli.js").read_text(encoding="utf-8")
        self.assertIn("'.aw/state/'", cli)


class SkillAndDocsTests(unittest.TestCase):
    def test_session_skills_use_brief_and_touched_and_trees_are_identical(self):
        for skill in ("session-start", "session-end"):
            claude = (TEMPLATE / ".claude" / "skills" / skill / "SKILL.md").read_text(encoding="utf-8")
            agents = (TEMPLATE / ".agents" / "skills" / skill / "SKILL.md").read_bytes()
            self.assertEqual(claude.encode("utf-8"), agents)
        start = (TEMPLATE / ".claude" / "skills" / "session-start" / "SKILL.md").read_text(encoding="utf-8")
        end = (TEMPLATE / ".claude" / "skills" / "session-end" / "SKILL.md").read_text(encoding="utf-8")
        self.assertIn("task_log.py brief --open", start)
        self.assertIn("task_log.py audit", start)
        self.assertIn("task_log.py touched --since-session-start", end)
        self.assertNotIn("task_log.py latest` แล้วเทียบ", end)
        workflow = (TEMPLATE / "WORKFLOW.md").read_text(encoding="utf-8")
        for needle in ("`brief`", "`touched", ".aw/state/sessions.json", "--since-session-start"):
            self.assertIn(needle, workflow)


class LegacyNormalizationTests(Base):
    def test_legacy_task_without_agent_gets_actor_role_legacy_and_files_are_json(self):
        self.write_raw([{"taskId": "OLD-2", "task": "legacy", "status": "in_progress", "files": ["a/b.py", 5, True, {"k": "é", "n": 1}, None],
                         "updatedAt": "2020-01-01T00:00:00Z"}])
        event = self.cli("event", json.dumps({"taskId": "OLD-2", "event": "assign", "summary": "x"}))
        self.assertEqual(event.returncode, 0, event.stderr)
        self.assertEqual(json.loads(event.stdout.splitlines()[-1])["actor"]["role"], "legacy")
        snap = self.append({"taskId": "OLD-2", "status": "completed", "completedBy": {"role": "phayu", "engine": "claude"}})
        self.assertEqual(snap["agent"], "legacy")
        self.assertEqual(snap["files"], ["a/b.py", "5", "true", '{"k":"é","n":1}', "null"])


class CodexStateTests(unittest.TestCase):
    EVENTS = ("SessionStart", "Stop")

    def setUp(self):
        import tempfile
        self.tmp = Path(tempfile.mkdtemp(prefix="codex-state-"))
        self.root = self.tmp / "ws"
        (self.root / ".codex").mkdir(parents=True)
        (self.root / ".aw").mkdir()
        (self.root / "AGENTS.md").write_text("x\n", encoding="utf-8")
        (self.root / ".codex" / "config.toml").write_text("".join(f'hooks.{e} = [{{ hooks = [{{ type = "command", command = "true" }}] }}]\n' for e in self.EVENTS), encoding="utf-8")
        self.home = self.tmp / "home"
        self.home.mkdir()
        self.env = {"CODEX_HOME": str(self.home), "HOME": str(self.tmp)}

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def config(self, text):
        (self.home / "config.toml").write_text(text, encoding="utf-8")

    def reviewed(self):
        root = str(self.root.resolve())
        return "".join(f'\n[hooks.state."{root}/.codex/config.toml:{e}:0:0"]\ntrusted_hash = "sha256:abc"\n' for e in ("session_start", "stop"))

    def status(self):
        return task_log.codex_status(self.root, self.env)

    def test_states(self):
        root = str(self.root.resolve())
        self.assertEqual(self.status()["state"], "untrusted")
        self.config(f'[projects."{root}"]\ntrust_level = "trusted"\n')
        self.assertEqual(self.status()["state"], "hooks_unreviewed")
        self.config(f'[projects."{root}"]\ntrust_level = "trusted"\n' + self.reviewed())
        ok = self.status()
        self.assertEqual((ok["state"], ok["hooksReviewed"], ok["hooksChanged"]), ("ok", True, False))
        # aw recorded an older hook block: every key exists but the hash differs → hooks_changed, not "never reviewed"
        (self.root / ".aw" / "manifest.json").write_text(json.dumps({"codexHooks": "0" * 64}), encoding="utf-8")
        changed = self.status()
        self.assertEqual((changed["state"], changed["hooksReviewed"], changed["hooksChanged"]), ("hooks_changed", False, True))
        findings = task_log.codex_findings(self.root, self.env)
        self.assertEqual([f["kind"] for f in findings], ["codex_hooks_changed"])
        self.assertIn("aw codex-setup", findings[0]["detail"])
        # re-recording the current hash (what `aw codex-setup` does after the TUI) clears it
        (self.root / ".aw" / "manifest.json").write_text(json.dumps({"codexHooks": task_log.codex_hooks_hash(self.root)}), encoding="utf-8")
        self.assertEqual(self.status()["state"], "ok")
        # never reviewed keeps its own message
        self.config(f'[projects."{root}"]\ntrust_level = "trusted"\n')
        (self.root / ".aw" / "manifest.json").write_text("{}", encoding="utf-8")
        unreviewed = task_log.codex_findings(self.root, self.env)
        self.assertEqual([f["kind"] for f in unreviewed], ["codex_hooks_unreviewed"])
        self.assertIn("aw codex-setup", unreviewed[0]["detail"])

    def test_dotted_trust_form_is_recognised(self):
        root = str(self.root.resolve())
        self.config(f'projects."{root}".trust_level = "trusted"\n')
        self.assertTrue(self.status()["trusted"])
        self.config(f'projects."{root}-other".trust_level = "trusted"\n')
        self.assertFalse(self.status()["trusted"])
        self.config(f'projects."{root}".trust_level = "untrusted"\n')
        self.assertFalse(self.status()["trusted"])
        self.config(f"projects.'{root}'.trust_level = 'trusted'\n")
        self.assertTrue(self.status()["trusted"])


if __name__ == "__main__":
    unittest.main()

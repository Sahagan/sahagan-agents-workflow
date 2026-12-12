"""Turn test failures in a saved log into GitHub ::error annotations (public via the check-run API)."""
import re
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # Windows runners default to cp1252
suite, path = sys.argv[1], sys.argv[2]
text = open(path, encoding="utf-8", errors="replace").read().splitlines()
out = []
for i, line in enumerate(text):
    m = re.match(r"^(FAIL|ERROR): (.+)$", line)  # python unittest
    if m:
        detail = ""
        for nxt in text[i + 1:i + 60]:
            if nxt.startswith("=" * 10) or nxt.startswith("-" * 10) and detail:
                break
            if nxt.strip() and not nxt.startswith("-" * 10):
                detail = nxt.strip()
        out.append((m.group(2), detail))
        continue
    m = re.match(r"^\s*not ok \d+ - (.+)$", line)  # node TAP
    if m:
        detail = ""
        for nxt in text[i + 1:i + 40]:
            if re.match(r"^\s*(ok|not ok) \d+ ", nxt):
                break
            d = re.match(r"^\s+(error|expected|actual|location): (.+)$", nxt)
            if d:
                detail += f"{d.group(1)}={d.group(2).strip()[:200]} "
        out.append((m.group(1), detail.strip()))
for name, detail in out[:40]:
    msg = f"{name} :: {detail}".replace("%", "%25").replace("\r", "").replace("\n", " ")
    print(f"::error title={suite} test failed::{msg}")

"""Print EVERY failing block of a saved TAP log in full (the CI step only shows the tail of a long log)."""
import re
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # Windows runners default to cp1252
lines = open(sys.argv[1], encoding="utf-8", errors="replace").read().splitlines()
blocks, cur = [], None
for line in lines:
    if re.match(r"^\s*not ok \d+ ", line):
        cur = [line]
        blocks.append(cur)
    elif cur is not None and re.match(r"^\s*(ok \d+ |# Subtest:)", line):
        cur = None
    elif cur is not None:
        cur.append(line)
print(f"===== {len(blocks)} failing test block(s) in {sys.argv[1]} =====")
for b in blocks:
    print("\n".join(b[:80]))
    print("-----")

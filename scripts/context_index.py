#!/usr/bin/env python3
from pathlib import Path

root = Path(__file__).resolve().parents[1]
state = root / "docs" / "state"
for name in ("STATE.md", "DECISIONS.md", "SESSIONS.md", "RESEARCH.md"):
    path = state / name
    print(f"\n===== {name} =====")
    if path.exists():
        print(path.read_text())
    else:
        print("(missing)")

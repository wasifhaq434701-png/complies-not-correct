#!/usr/bin/env python3
"""Climb the ladder for every result of a harness run. Writes <run>/ladder.jsonl and prints the funnel.
  TREE=l scripts/indocker.sh python3 scripts/run_ladder.py runs/NAME <tasks.jsonl>
"""
import json, os, subprocess, sys, tempfile
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from harness import kbuild, ladder

RUNGS = ["applies", "compiles", "static", "migration", "reference_object", "reference_strict"]


def patched(old, patch):
    """Old text + unified diff -> new text (None if it does not apply)."""
    if patch is None:
        return None
    if patch == "":
        return old
    with tempfile.TemporaryDirectory() as d:
        open(f"{d}/old", "w").write(old)
        r = subprocess.run(["patch", "-s", "-o", f"{d}/new", f"{d}/old"], input=patch, capture_output=True, text=True)
        return open(f"{d}/new").read() if r.returncode == 0 else None


def main():
    run, tasks = sys.argv[1], {t["id"]: t for t in map(json.loads, open(sys.argv[2]))}
    kbuild.lock()
    rows = []
    with open(f"{run}/ladder.jsonl", "w") as f:
        for r in map(json.loads, open(f"{run}/results.jsonl")):
            t = tasks[r["id"]]
            old = kbuild.git_show(f"{t['commit']}^:{t['files'][0]}") or ""
            final = next((x["patch"] for x in reversed(r["rounds"]) if x["patch"] is not None), None)
            res = ladder.climb(t, patched(old, final))
            res.update(id=r["id"], label=t.get("label"), empty_patch=final == "",
                       context_covers_fix=r["context_covers_fix"])
            f.write(json.dumps(res) + "\n"); f.flush()
            rows.append(res)
            print(r["id"], " ".join(f"{k}={res.get(k)}" for k in RUNGS), "EMPTY" if res["empty_patch"] else "", flush=True)
    alive = len(rows)
    print(f"funnel ({len(rows)} tasks):", end="")
    for k in RUNGS:
        alive = sum(all(x.get(j) for j in RUNGS[:RUNGS.index(k) + 1]) for x in rows)
        print(f"  {k} {alive}", end="")
    print(f"\nmigration unchecked (no rule, nothing to check): {sum(x.get('migration') is None and bool(x.get('static') is not None) for x in rows)}")


if __name__ == "__main__":
    main()

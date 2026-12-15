#!/usr/bin/env python3
"""Ladder controls: the reference must pass every rung; the do-nothing patch must fail migration/reference.
  python3 scripts/ladder_controls.py <tasks.jsonl> <out.jsonl> [--limit N]     (inside Docker: scripts/indocker.sh)
"""
import argparse, json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from harness import kbuild, ladder

ap = argparse.ArgumentParser()
ap.add_argument("tasks"); ap.add_argument("out"); ap.add_argument("--limit", type=int)
a = ap.parse_args()
kbuild.lock()
with open(a.out, "w") as f:
    for t in [json.loads(l) for l in open(a.tasks)][:a.limit]:
        sha, path = t["commit"], t["files"][0]
        t0 = time.time()
        ref = ladder.climb(t, kbuild.git_show(f"{sha}:{path}"))
        nothing = ladder.climb(t, kbuild.git_show(f"{sha}^:{path}") or "")
        ok_ref = all(ref.get(k) for k in ("applies", "compiles", "static", "migration", "reference_object", "reference_strict"))
        ok_nothing = not (nothing.get("migration") and nothing.get("reference_strict"))
        f.write(json.dumps(dict(id=t["id"], label=t.get("label"), reference=ref, do_nothing=nothing,
                                reference_passes_all=ok_ref, do_nothing_caught=ok_nothing)) + "\n"); f.flush()
        print(f"{t['id']} {t.get('label','')[:14]:14} ref_all={ok_ref} nothing: compiles={nothing.get('compiles')} "
              f"migration={nothing.get('migration')} caught={ok_nothing} "
              f"[{ref.get('migration_detail', {}).get('method')}] {time.time() - t0:.0f}s", flush=True)

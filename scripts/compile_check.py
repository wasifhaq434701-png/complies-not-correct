#!/usr/bin/env python3
"""Label tasks by compiling (runs inside the mgrip-ladder container; see scripts/compile_check.sh).

For each task (commit C, driver files F):
  ref:  tree at C, compile each F.c as a single object (x86_64 allmodconfig, WERROR off) -> must pass
  pre:  same tree with F reverted to C^                                                   -> label
        fails = build-breaking, passes = build-compatible (as in CoEvoBench, arXiv 2611.24269, preprint)
A task whose reference does not compile on x86_64 allmodconfig is dropped (arch-only drivers).
Limit (say so in the write-up): a single-object compile does not link, so missing exports are not caught.

Usage: compile_check.py tasks.jsonl out.jsonl   (resumes: tasks with a final status in out.jsonl are skipped)
"""
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from harness import kbuild


def check(t):
    sha, files = t["commit"], t["files"]
    if not any(f.endswith(".c") for f in files):
        return dict(status="skip-no-c-file")
    ref = kbuild.compile_files(sha, {f: kbuild.git_show(f"{sha}:{f}") for f in files})
    if not all(r["ok"] for r in ref.values()):
        return dict(status="drop-ref-does-not-compile", ref=ref)
    pre = kbuild.compile_files(sha, {f: kbuild.git_show(f"{sha}^:{f}") for f in files})
    breaking = not all(r["ok"] for r in pre.values())
    for r in list(ref.values()) + list(pre.values()):
        if r["ok"]:
            r.pop("log")
    return dict(status="ok", label="build-breaking" if breaking else "build-compatible", ref=ref, pre=pre)


def main():
    kbuild.lock()
    kbuild.run(["git", "config", "--global", "--add", "safe.directory", kbuild.REPO])
    tasks = [json.loads(l) for l in open(sys.argv[1])]
    prev = [json.loads(l) for l in open(sys.argv[2])] if os.path.exists(sys.argv[2]) else []
    keep = [r for r in prev if r["status"] != "error"]  # retry errors
    done = {r["id"] for r in keep}
    with open(sys.argv[2], "w") as out:
        for r in keep:
            out.write(json.dumps(r) + "\n")
        for i, t in enumerate(tasks):
            if t["id"] in done:
                continue
            t0 = time.time()
            try:
                res = check(t)
            except Exception as e:  # one broken tree must not stop the batch
                res = dict(status="error", error=str(e)[-1500:])
            res.update(id=t["id"], seconds=round(time.time() - t0))
            out.write(json.dumps(res) + "\n"); out.flush()
            print(f"[{i + 1}/{len(tasks)}] {t['id']} {res['status']} {res.get('label', '')} {res['seconds']}s", flush=True)


if __name__ == "__main__":
    main()

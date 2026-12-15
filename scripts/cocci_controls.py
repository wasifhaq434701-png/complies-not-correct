#!/usr/bin/env python3
"""Coccinelle rules: controls, then agreement with the hand check.
  TREE=l scripts/indocker.sh python3 scripts/cocci_controls.py tasks/confirmed.jsonl [runs/mac-NAME ...]
Controls: for every task with a rule, the old file must be reported and the reference file must not.
Agreement: for every compiled patch in the given runs, the rule's verdict vs tasks/handcheck.json
(a patch with the reference's machine code counts as correct)."""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from harness import kbuild, ladder
from run_ladder import patched


def rule_for(t):
    p = os.path.join(ladder.COCCI_DIR, f"{(t.get('interface_commit') or t['commit'])[:12]}.cocci")
    return p if os.path.exists(p) else None


def main():
    tasks = [t for t in map(json.loads, open(sys.argv[1])) if rule_for(t)]
    bad = 0
    for t in tasks:
        sha, path, rule = t["commit"], t["files"][0], rule_for(t)
        o = ladder.cocci_check(rule, path, kbuild.git_show(f"{sha}^:{path}") or "")
        r = ladder.cocci_check(rule, path, kbuild.git_show(f"{sha}:{path}") or "")
        ok = not o["ok"] and r["ok"]
        bad += not ok
        print(f"{'ok  ' if ok else 'FAIL'} {t['id']:32} old: {o['report'].strip()[:90]!r}  ref: {r['report'].strip()[:90]!r}")
    print(f"controls: {len(tasks) - bad}/{len(tasks)} pass")
    hand = {(h["model"], h["task"]): h["verdict"] for h in json.load(open("tasks/handcheck.json"))}
    agree = {}
    for run in sys.argv[2:]:
        model = os.path.basename(run.rstrip("/")).removeprefix("mac-")
        lad = {x["id"]: x for x in map(json.loads, open(f"{run}/ladder.jsonl"))}
        res = {x["id"]: x for x in map(json.loads, open(f"{run}/results.jsonl"))}
        for t in tasks:
            L = lad.get(t["id"], {})
            if not L.get("compiles"):
                continue
            truth = "correct" if L.get("reference_object") else hand.get((model, t["id"]))
            sha, path = t["commit"], t["files"][0]
            r = res[t["id"]]
            final = next((x["patch"] for x in reversed(r["rounds"]) if x["patch"] is not None), None)
            new = patched(kbuild.git_show(f"{sha}^:{path}") or "", final)
            c = ladder.cocci_check(rule_for(t), path, new)
            key = (truth == "correct", c["ok"])
            agree[key] = agree.get(key, 0) + 1
            if key[0] != key[1]:
                print(f"DISAGREE {model:12} {t['id']:32} hand={truth} rule={'pass' if c['ok'] else 'fail'} {c['report'].strip()[:150]!r}")
    if agree:
        print("rule vs hand check (correct, rule passes):", {f"{'correct' if k[0] else 'wrong'}/{'pass' if k[1] else 'fail'}": v
                                                            for k, v in sorted(agree.items())})


if __name__ == "__main__":
    main()

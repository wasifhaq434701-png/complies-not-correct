#!/usr/bin/env python3
"""site/data.js for the project page: results/summary.json plus, for every compiled-but-wrong patch, the model's
diff and the developer's diff side by side.  Run after scripts/analyze.py:  .venv/bin/python scripts/build_site_data.py"""
import json, subprocess

S = json.load(open("results/summary.json"))
tasks = {t["id"]: t for t in map(json.loads, open("tasks/confirmed.jsonl"))}
results = {m: {r["id"]: r for r in map(json.loads, open(f"{S['run_dirs'][m]}/results.jsonl"))} for m in S["models"]}


def ref_diff(t):
    r = subprocess.run(["git", "-C", "linux/src", "show", "--format=", "-U3", t["commit"], "--", t["files"][0]],
                       capture_output=True, text=True, check=True).stdout
    return "\n".join(l for l in r.splitlines() if not l.startswith(("diff --git", "index ")))


examples = []
for w in S["wrong_patches"]:
    t = tasks[w["task"]]
    examples.append(dict(w, subject=t["subject"], file=t["files"][0], commit=t["commit"][:12],
                         interface=(t.get("interface_commit") or t["commit"])[:12],
                         model_diff=results[w["model"]][w["task"]]["final_patch"] or "(empty: no change)",
                         ref_diff=ref_diff(t)))
S["examples"] = examples
# a script, not JSON, so the page also opens from file:// (fetch is blocked there)
open("site/data.js", "w").write("window.DATA = " + json.dumps(S) + ";\n")
print(len(examples), "examples ->", "site/data.js")

#!/usr/bin/env python3
"""All headline numbers from the run files: funnel, correctness (Claude's verdicts), check accuracy, kinds of wrong.
  .venv/bin/python scripts/analyze.py      -> results/summary.json, results/tables.md
Truth for a compiled patch: same machine code as the reference (code changed) = correct, else the verdict
in tasks/handcheck.json (likely_wrong counts as wrong). Intervals: 95% percentile bootstrap over tasks
(a task's patches from all models are resampled together), 10,000 resamples, seed 0."""
import json, os, random, collections

LOCAL = {"qwen25c-7b": "Qwen2.5-Coder 7B", "qwen25c-14b": "Qwen2.5-Coder 14B", "glm47flash": "GLM-4.7-Flash"} | \
    ({"qwen25c-32b": "Qwen2.5-Coder 32B"} if os.path.exists("runs/mac-qwen25c-32b/ladder.jsonl") else {})
# frontier comparison: its own rows, never pooled with the local models; included once its ladder exists
FRONTIER = {k: v for k, v in {"claude-haiku": "Claude Haiku 4.5"}.items()
            if os.path.exists(f"runs/api-{k}/ladder.jsonl")}
MODELS = LOCAL | FRONTIER
RUN_DIRS = {m: f"runs/{'api' if m in FRONTIER else 'mac'}-{m}" for m in MODELS}
LABELS = ["build-breaking", "build-compatible"]
RUNGS = ["applies", "compiles", "static", "migration", "reference_object"]


def load(p):
    return [json.loads(l) for l in open(p)]


def rows():
    conf = {t["id"]: t for t in load("tasks/confirmed.jsonl")}
    hand = {(h["model"], h["task"]): h for h in json.load(open("tasks/handcheck.json"))}
    out = []
    for m in MODELS:
        v1 = f"{RUN_DIRS[m]}/ladder_v1_identifiers.jsonl"  # older runs only; newer runs leave this column empty
        old = {x["id"]: x for x in load(v1)} if os.path.exists(v1) else {}
        for x in load(f"{RUN_DIRS[m]}/ladder.jsonl"):
            if x["id"] not in conf:
                continue
            r = dict(model=m, task=x["id"], label=conf[x["id"]]["label"], **{k: x.get(k) for k in RUNGS},
                     migration_method=(x.get("migration_detail") or {}).get("method"),
                     identifier_check=old.get(x["id"], {}).get("migration"))
            if x.get("compiles"):
                h = hand.get((m, x["id"]))
                if x.get("reference_object"):
                    r["truth"], r["kind"] = "correct", "same-object"
                else:
                    assert h, f"no verdict in tasks/handcheck.json for {m} {x['id']}"
                    r["truth"], r["kind"], r["reason"] = ("correct" if h["verdict"] == "correct" else "wrong"), h["kind"], h["reason"]
            out.append(r)
    return out


def boot_ci(rs, num, den, n=10000, seed=0):
    """Ratio sum(num)/sum(den) with a task-level percentile bootstrap."""
    by = collections.defaultdict(list)
    for r in rs:
        by[r["task"]].append(r)
    tasks = list(by)
    rnd, vals = random.Random(seed), []
    for _ in range(n):
        s = [r for t in (rnd.choice(tasks) for _ in tasks) for r in by[t]]
        d = sum(map(den, s))
        if d:
            vals.append(sum(map(num, s)) / d)
    vals.sort()
    if not vals:  # nothing compiled for this model/label
        return dict(k=0, n=0, rate=None, ci=None)
    d = sum(map(den, rs))
    return dict(k=sum(map(num, rs)), n=d, rate=round(sum(map(num, rs)) / d, 3) if d else None,
                ci=[round(vals[int(.025 * len(vals))], 3), round(vals[int(.975 * len(vals)) - 1], 3)])


def check_accuracy(rs, field):
    """How a check's pass/fail matches the truth on compiled patches (None = could not decide)."""
    c = collections.Counter()
    for r in rs:
        if "truth" in r:
            v = r[field]
            c[f"{r['truth']}/{'undecided' if v is None else 'pass' if v else 'fail'}"] += 1
    return dict(sorted(c.items()))


def main():
    rs = rows()
    S = dict(models=MODELS, local=list(LOCAL), frontier=list(FRONTIER), run_dirs=RUN_DIRS, tasks={l: len({r["task"] for r in rs if r["label"] == l}) for l in LABELS})
    S["funnel"] = {m: {l: {k: sum(bool(r.get(k)) for r in rs if r["model"] == m and r["label"] == l) for k in RUNGS}
                       | dict(correct=sum(r.get("truth") == "correct" for r in rs if r["model"] == m and r["label"] == l))
                       for l in LABELS} for m in MODELS}
    comp_all = [r for r in rs if r.get("compiles")]
    comp = [r for r in comp_all if r["model"] in LOCAL]  # pooled numbers: local models only
    S["correct_given_compiled"] = {l: boot_ci([r for r in comp if r["label"] == l], lambda r: r["truth"] == "correct", lambda r: 1)
                                   for l in LABELS}
    S["correct_given_compiled_by_model"] = {m: {l: boot_ci([r for r in comp_all if r["label"] == l and r["model"] == m],
                                                           lambda r: r["truth"] == "correct", lambda r: 1) for l in LABELS} for m in MODELS}
    # difference of the two rates, same task-level bootstrap per label (labels are disjoint task sets)
    rnd, diffs = random.Random(1), []
    groups = {l: collections.defaultdict(list) for l in LABELS}
    for r in comp:
        groups[r["label"]][r["task"]].append(r)
    for _ in range(10000):
        rate = []
        for l in LABELS:
            ts = list(groups[l]); s = [r for t in (rnd.choice(ts) for _ in ts) for r in groups[l][t]]
            rate.append(sum(r["truth"] == "correct" for r in s) / len(s))
        diffs.append(rate[0] - rate[1])
    diffs.sort()
    S["breaking_minus_compatible"] = dict(diff=round(S["correct_given_compiled"][LABELS[0]]["rate"] - S["correct_given_compiled"][LABELS[1]]["rate"], 3),
                                          ci=[round(diffs[250], 3), round(diffs[9749], 3)])
    v1c = [r for r in comp if os.path.exists(f"{RUN_DIRS[r['model']]}/ladder_v1_identifiers.jsonl")]
    S["check_accuracy"] = {
        "identifier check, all compiled (7B/14B/GLM runs only)": check_accuracy(v1c, "identifier_check"),
        "migration rung (Coccinelle on build-compatible), build-compatible": check_accuracy(
            [r for r in comp if r["label"] == "build-compatible"], "migration"),
        "identifier check, build-compatible (7B/14B/GLM runs only)": check_accuracy([r for r in v1c if r["label"] == "build-compatible"], "identifier_check"),
        "same machine code (code changed)": check_accuracy(comp, "reference_object"),
    }
    S["kinds_of_wrong"] = dict(collections.Counter(r["kind"] for r in comp if r["truth"] == "wrong").most_common())
    S["check_accuracy_frontier"] = {m: {
        "migration rung (Coccinelle on build-compatible), build-compatible": check_accuracy(
            [r for r in comp_all if r["model"] == m and r["label"] == "build-compatible"], "migration"),
        "same machine code (code changed)": check_accuracy([r for r in comp_all if r["model"] == m], "reference_object"),
    } for m in FRONTIER}
    wrong = [r for r in comp_all if r["truth"] == "wrong"]
    S["wrong_patches"] = [{k: r[k] for k in ("model", "task", "label", "kind", "reason")} for r in wrong]
    if os.path.exists("work/boot/results.jsonl"):
        S["boot"] = load("work/boot/results.jsonl")
        truth = {(r["model"], r["task"]): r for r in rs if "truth" in r}
        rowsb = collections.OrderedDict()
        for b in S["boot"]:
            k = (b["task"], b["variant"]); t = truth.get((b["variant"], b["task"]))
            e = rowsb.setdefault(k, dict(task=b["task"], module=b["module"], variant=b["variant"], ko=b["ko_sha"],
                                         truth={"old": "old code", "reference": "developer's fix"}.get(b["variant"]) or
                                         (t["truth"] + (f" ({t['kind']})" if t["truth"] == "wrong" else "")),
                                         boots=0, passed=0, errors=set(), early=0))
            e["boots"] += 1; e["passed"] += b["pass"]; e["errors"] |= set(b["errors"]); e["early"] += bool(b["early_errors"])
        S["boot_summary"] = [dict(v, errors=sorted(v["errors"])) for v in rowsb.values()]
    os.makedirs("results", exist_ok=True)
    json.dump(S, open("results/summary.json", "w"), indent=1)

    L = ["# Results (generated by scripts/analyze.py; do not edit by hand)\n",
         f"Tasks: {S['tasks']}. Compiled patches (local models): {len(comp)}.\n",
         "## Funnel per model (63 confirmed tasks)\n", "| model | label | applies | compiles | static | migration | same object | correct (Claude's verdict) |",
         "|---|---|---|---|---|---|---|---|"]
    for m in MODELS:
        for l in LABELS:
            f = S["funnel"][m][l]
            L.append(f"| {MODELS[m]}{' (frontier, not pooled)' if m in FRONTIER else ''} | {l} ({S['tasks'][l]}) | {f['applies']} | {f['compiles']} | {f['static']} | {f['migration']} | {f['reference_object']} | {f['correct']} |")
    L += [f"\n## Correct, given that it compiled (local models pooled: {', '.join(LOCAL.values())}; 95% task-bootstrap interval)\n", "| label | correct / compiled | rate | interval |", "|---|---|---|---|"]
    for l in LABELS:
        c = S["correct_given_compiled"][l]
        L.append(f"| {l} | {c['k']} / {c['n']} | {c['rate']:.0%} | {c['ci'][0]:.0%}–{c['ci'][1]:.0%} |")
    b = S["breaking_minus_compatible"]
    L.append(f"\nDifference (breaking − compatible): {b['diff']:.0%}, interval {b['ci'][0]:.0%}–{b['ci'][1]:.0%}.\n")
    L += ["## How well each automatic check matches Claude's verdicts (compiled patches; verdict/check)\n"]
    for k, v in S["check_accuracy"].items():
        L.append(f"- {k}: {v}")
    for m, d in S["check_accuracy_frontier"].items():
        L += [f"- {MODELS[m]} (frontier, not pooled): " + "; ".join(f"{k}: {v}" for k, v in d.items())]
    L += ["\n## Correct, given that it compiled, per model\n", "| model | label | correct / compiled | rate | interval |", "|---|---|---|---|---|"]
    for m in MODELS:
        for l in LABELS:
            c = S["correct_given_compiled_by_model"][m][l]
            L.append(f"| {MODELS[m]} | {l} | {c['k']} / {c['n']} | " + (f"{c['rate']:.0%} | {c['ci'][0]:.0%}–{c['ci'][1]:.0%} |" if c["n"] else "- | - |"))
    L += ["\n## Kinds of wrong (compiled but wrong, local models)\n"] + [f"- {k}: {v}" for k, v in S["kinds_of_wrong"].items()]
    if "boot_summary" in S:
        L += ["\n## Boot rung (QEMU TCG + KASAN; each variant booted twice)\n", "| task | module | variant | Claude's verdict | passed | errors after module load |", "|---|---|---|---|---|---|"]
        L += [f"| {b['task']} | {b['module']} | {b['variant']} | {b['truth']} | {b['passed']}/{b['boots']} | {', '.join(b['errors']) or '-'} |" for b in S["boot_summary"]]
        L.append(f"\nEarly-boot KASAN flake (before any module, filtered): {sum(b['early'] for b in S['boot_summary'])} of {len(S['boot'])} boots.")
    open("results/tables.md", "w").write("\n".join(L) + "\n")
    print("\n".join(L))


if __name__ == "__main__":
    main()

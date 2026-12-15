#!/usr/bin/env python3
"""Turn labelled candidates into review batches for hand confirmation.

  make_review_batches.py <mine_dir> [--batch 20] [--batches 3]

Keeps: compile status ok; tree-wide candidates only if build-breaking (otherwise mostly noise).
Order: round-robin over interface commits (one task per interface change before any repeats),
QEMU-emulated drivers and small diffs first. Writes <mine_dir>/review/batchN.md and review/pool.jsonl.
"""
import argparse, collections, json, re, subprocess, sys
from pathlib import Path

IDENT = re.compile(r"\b[A-Za-z_][A-Za-z0-9_]{3,}\b")
COMMENT = re.compile(r"/\*.*?\*/|//[^\n]*|^\s*\*.*$", re.S | re.M)
COMMON = {"struct", "static", "const", "return", "void", "unsigned", "extern", "inline", "define", "include",
          "NULL", "bool", "true", "false", "sizeof", "int", "long", "char", "else", "goto", "u8", "u16", "u32", "u64"}


def code_idents(repo, sha, paths):
    """Identifiers on changed code lines (comments stripped) of a commit, limited to paths."""
    d = subprocess.run(["git", "-C", repo, "show", "--format=", "-U0", sha, "--", *paths],
                       capture_output=True, text=True).stdout
    lines = [l[1:] for l in d.split("\n") if l[:1] in "+-" and not l.startswith(("+++", "---"))]
    return set(IDENT.findall(COMMENT.sub(" ", "\n".join(lines)))) - COMMON

URL = "https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/commit/?id="


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mine_dir")
    ap.add_argument("--batch", type=int, default=20)
    ap.add_argument("--batches", type=int, default=3)
    ap.add_argument("--repo", default="linux/src")
    a = ap.parse_args()
    d = Path(a.mine_dir)
    labels = {r["id"]: r for r in map(json.loads, open(d / "compile_labels.jsonl"))}
    pool = []
    for t in map(json.loads, open(d / "candidates.jsonl")):
        r = labels.get(t["id"])
        if not r or r["status"] != "ok":
            continue
        if "tree-wide" in t["label_guess"] and r["label"] != "build-breaking":
            # Keep a build-compatible tree-wide change only if the driver's code change touches the interface
            # (semantic changes like NULL -> ERR_PTR returns); otherwise it is usually noise.
            shared = code_idents(a.repo, t["commit"], t["files"]) & code_idents(a.repo, t["commit"], ["include/"])
            if not shared:
                continue
            t["shared_idents"] = sorted(shared)[:5]
        t["label"] = r["label"]
        pool.append(t)
    groups = collections.defaultdict(list)
    for t in pool:
        groups[t["interface_commit"]].append(t)
    for g in groups.values():
        g.sort(key=lambda t: (not t["qemu_device"], t["lines_changed"]))
    order = sorted(groups.values(), key=lambda g: (not any(t["qemu_device"] for t in g), g[0]["lines_changed"]))
    picked = []
    while any(order):
        for g in order:
            if g:
                picked.append(g.pop(0))
    # Interleave labels so each batch is near 50/50 while both kinds last.
    by = {k: [t for t in picked if t["label"] == k] for k in ("build-breaking", "build-compatible")}
    picked = [t for pair in zip(by["build-breaking"], by["build-compatible"]) for t in pair]
    n = len(picked) // 2
    picked += by["build-breaking"][n:] + by["build-compatible"][n:]
    out = d / "review"; out.mkdir(exist_ok=True)
    with open(out / "pool.jsonl", "w") as f:
        f.writelines(json.dumps(t) + "\n" for t in picked)
    c = collections.Counter(t["label"] for t in picked)
    print(f"pool: {len(picked)} tasks over {len(groups)} interface changes; {dict(c)}")
    for b in range(a.batches):
        rows = picked[b * a.batch:(b + 1) * a.batch]
        if not rows:
            break
        with open(out / f"batch{b + 1}.md", "w") as f:
            f.write(f"# Review batch {b + 1}\n\nFor each row: keep only if (1) the driver commit really adapts to the "
                    "interface change, (2) the diff has no unrelated changes, (3) it is solvable from the interface "
                    "change + old file. Reply with the numbers to reject.\n\n"
                    "| # | label | driver file | driver commit | interface change | ±lines | qemu |\n"
                    "|---|---|---|---|---|---|---|\n")
            for i, t in enumerate(rows, b * a.batch + 1):
                f.write(f"| {i} | {t['label'].replace('build-', '')} | `{t['files'][0]}` "
                        f"| [{t['commit'][:12]}]({URL}{t['commit']}) {t['subject'][:70]} "
                        f"| [{(t['interface_commit'] or '')[:12]}]({URL}{t['interface_commit']}) "
                        f"{(t['interface_subject'] or '')[:70]} | {t['lines_changed']} "
                        f"| {'yes' if t['qemu_device'] else ''} |\n")
        print(f"wrote {out}/batch{b + 1}.md ({len(rows)} rows)")


if __name__ == "__main__":
    main()

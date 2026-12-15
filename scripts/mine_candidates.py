#!/usr/bin/env python3
"""Mine candidate driver-migration tasks from Linux git history.

Method (following CoEvoBench's recipe, arXiv 2611.24269, preprint): a task is a
driver commit that moves from an old kernel interface X to a new one Y. We find
them by pairing identifiers a small driver commit removes (X) with ones it adds
(Y); a pair that recurs across several drivers is an interface migration.

Output: work/candidates.jsonl (one task per line) + work/candidates_batchN.md.
Stores commit IDs and metadata only (kernel code is GPL-2.0).

Usage: mine_candidates.py <repo> <rev-range> [--min-drivers 3]
"""
import argparse, collections, json, re, subprocess, sys
from pathlib import Path

IDENT = re.compile(r"\b[A-Za-z_][A-Za-z0-9_]{3,}\b")
# Identifiers that change for reasons unrelated to an interface (types, keywords, common macros).
NOISE = {"return", "struct", "static", "const", "unsigned", "sizeof", "void", "else", "goto", "break",
         "NULL", "true", "false", "int", "char", "long", "bool", "dev_err", "dev_dbg", "dev_info",
         "dev_warn", "pr_err", "pr_info", "pr_debug", "ERR_PTR", "PTR_ERR", "IS_ERR", "EINVAL",
         "ENOMEM", "ENODEV", "EBUSY", "EIO", "u8", "u16", "u32", "u64", "size_t", "inline", "case",
         "default", "switch", "while", "for", "dev", "pdev", "ret", "err", "data", "priv"}
DRIVER_ROOTS = ("drivers/", "sound/")
# Drivers for which QEMU (x86_64) has an emulated device: candidates for the boot rung.
QEMU_DEVICES = ("net/ethernet/intel/e1000", "net/ethernet/intel/e1000e", "net/ethernet/intel/igb",
                "net/ethernet/realtek/8139", "net/virtio", "virtio/", "block/virtio", "nvme/host",
                "ata/ahci", "ata/ata_piix", "usb/host/xhci", "usb/host/ehci", "usb/host/uhci",
                "gpu/drm/bochs", "gpu/drm/tiny/bochs", "gpu/drm/virtio", "gpu/drm/qxl", "scsi/virtio",
                "net/ethernet/amd/pcnet", "sound/pci/hda", "sound/pci/intel8x0", "input/serio",
                "char/tpm/tpm_tis", "watchdog/i6300esb", "rtc/rtc-cmos", "i2c/busses/i2c-i801",
                "net/tun", "net/veth", "net/dummy", "block/loop", "block/null_blk", "char/hw_random/virtio")


def git(repo, *args):
    return subprocess.run(["git", "-C", repo, *args], capture_output=True, text=True, check=True).stdout


def driver_dir(path):
    return str(Path(path).parent)


def commits(repo, rev_range):
    """Small non-merge commits whose changes stay inside one driver directory."""
    out = git(repo, "log", "--no-merges", "--format=@@%H\t%s", "--numstat", rev_range, "--", *DRIVER_ROOTS)
    for block in out.split("@@")[1:]:
        head, *rows = block.strip().split("\n")
        sha, subject = head.split("\t", 1)
        files = [r.split("\t") for r in rows if r.strip()]
        if not files or len(files) > 3:
            continue
        paths = [f[2] for f in files]
        if any(not p.endswith((".c", ".h")) or not p.startswith(DRIVER_ROOTS) for p in paths):
            continue
        if len({driver_dir(p) for p in paths}) != 1:
            continue
        changed = sum(int(a) + int(d) for a, d, _ in files if a != "-")
        if 2 <= changed <= 80:
            yield sha, subject, paths, changed


def removed_added(repo, sha):
    diff = git(repo, "show", "--format=", "-U0", sha)
    minus, plus = collections.Counter(), collections.Counter()
    for line in diff.splitlines():
        if line.startswith(("---", "+++")):
            continue
        body = line[1:].split("//")[0]
        if line.startswith("-"):
            minus.update(IDENT.findall(body))
        elif line.startswith("+"):
            plus.update(IDENT.findall(body))
    rem = {t for t in minus if t not in plus and t not in NOISE}
    add = {t for t in plus if t not in minus and t not in NOISE}
    return rem, add


class Headers:
    """Cached 'is this identifier in include/ at this commit?' lookups."""

    def __init__(self, repo):
        self.repo, self.cache = repo, {}

    def has(self, ident, rev):
        key = (ident, rev)
        if key not in self.cache:
            r = subprocess.run(["git", "-C", self.repo, "grep", "-q", "-w", ident, rev, "--", "include/"])
            self.cache[key] = r.returncode == 0
        return self.cache[key]


def interface_commits(repo, ident, rev_range):
    """Commits in range, oldest first, that changed the count of `ident` in include/ (pickaxe)."""
    out = git(repo, "log", "--format=%H\t%s", "--reverse", f"-S{ident}", rev_range, "--", "include/")
    return [l.split("\t", 1) for l in out.splitlines()]


def treewide(repo, rev_range, seen, per_commit=2):
    """Commits that change include/ and fix several drivers at once: the usual shape of a
    build-breaking interface change. Each touched driver file is one candidate task."""
    out = git(repo, "log", "--no-merges", "--full-diff", "--format=@@%H\t%s", "--numstat", rev_range, "--", "include/")
    tasks = []
    for block in out.split("@@")[1:]:
        head, *rows = block.strip().split("\n")
        sha, subject = head.split("\t", 1)
        if sha in seen:
            continue
        files = [r.split("\t") for r in rows if r.strip()]
        if not any(f[2].startswith("include/") for f in files):
            continue
        drv = [(f[2], int(f[0]) + int(f[1])) for f in files
               if f[0] != "-" and f[2].startswith(DRIVER_ROOTS) and f[2].endswith(".c")]
        if len({driver_dir(p) for p, _ in drv}) < 2:
            continue
        rem, add = removed_added(repo, sha)
        drv = [d for d in drv if 1 <= d[1] <= 30]
        drv.sort(key=lambda d: (not any(q in d[0] for q in QEMU_DEVICES), d[1]))
        for path, changed in drv[:per_commit]:
            tasks.append(dict(
                id=f"{sha[:12]}:{Path(path).name}", commit=sha, subject=subject, files=[path],
                lines_changed=changed, old_api=",".join(sorted(rem)[:3]), new_api=",".join(sorted(add)[:3]),
                migration_drivers=len({driver_dir(f[2]) for f in files if f[2].startswith(DRIVER_ROOTS)}),
                interface_commit=sha, interface_subject=subject,
                label_guess="build-breaking (tree-wide)",
                qemu_device=any(q in path for q in QEMU_DEVICES)))
    return tasks


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("repo")
    ap.add_argument("rev_range")
    ap.add_argument("--min-drivers", type=int, default=3)
    ap.add_argument("--out", default="work")
    ap.add_argument("--batch", type=int, default=20)
    ap.add_argument("--per-migration", type=int, default=4)
    a = ap.parse_args()
    end = a.rev_range.split("..")[-1] or "HEAD"
    hdr = Headers(a.repo)

    start = a.rev_range.split("..")[0]
    cache = Path(a.out) / "pairs_cache.json"  # the commit scan takes ~10 min; filters below are cheap
    if cache.exists():
        pairs = {tuple(k.split(" ")): v for k, v in json.loads(cache.read_text()).items()}
    else:
        pairs = collections.defaultdict(list)  # (old, new) -> [commit info]
        n = 0
        for sha, subject, paths, changed in commits(a.repo, a.rev_range):
            n += 1
            rem, add = removed_added(a.repo, sha)
            if len(rem) > 6 or len(add) > 6:  # big rewrites, not migrations
                continue
            for old in rem:
                for new in add:
                    pairs[(old, new)].append(dict(sha=sha, subject=subject, files=paths, changed=changed))
        print(f"scanned {n} small driver commits, {len(pairs)} raw pairs", file=sys.stderr)
        Path(a.out).mkdir(exist_ok=True)
        cache.write_text(json.dumps({" ".join(k): v for k, v in pairs.items()}))

    # An interface migration: the pair recurs across drivers AND the interface itself changed in the
    # window (new API introduced, or old API removed, in include/). This drops generic cleanups.
    kept = []
    for (old, new), cs in pairs.items():
        dirs = {driver_dir(c["files"][0]) for c in cs}
        if len(dirs) < a.min_drivers:
            continue
        introduced = hdr.has(new, end) and not hdr.has(new, start)
        removed = hdr.has(old, start) and not hdr.has(old, end)
        if introduced or removed:
            kept.append(((old, new), cs, len(dirs), "introduced" if introduced else "removed"))
    # A commit can feed several pairs; give it to its most frequent pair. Cap tasks per migration.
    kept.sort(key=lambda k: -k[2])
    seen, tasks = set(), []
    for (old, new), cs, ndirs, kind in kept:
        hits = interface_commits(a.repo, new if kind == "introduced" else old, a.rev_range)
        icommit, isubj = (hits[0] if kind == "introduced" else hits[-1]) if hits else (None, None)
        cs = sorted(cs, key=lambda c: (not any(d in c["files"][0] for d in QEMU_DEVICES), c["changed"]))
        took = 0
        for c in cs:
            if c["sha"] in seen or took >= a.per_migration:
                continue
            seen.add(c["sha"])
            took += 1
            parent = c["sha"] + "^"
            tasks.append(dict(
                id=c["sha"][:12], commit=c["sha"], subject=c["subject"], files=c["files"],
                lines_changed=c["changed"], old_api=old, new_api=new, migration_drivers=ndirs,
                interface_change=kind, interface_commit=icommit, interface_subject=isubj,
                # Guess only: the real label comes from compiling the pre-patch driver on the new tree.
                label_guess="build-breaking" if not hdr.has(old, c["sha"]) and hdr.has(old, parent)
                            else "build-compatible",
                qemu_device=any(d in c["files"][0] for d in QEMU_DEVICES)))

    tasks += treewide(a.repo, a.rev_range, seen)
    # One interface change shows up under several identifier pairs: cap tasks per interface commit.
    per, deduped = collections.Counter(), []
    for t in tasks:
        key = t["interface_commit"] or (t["old_api"], t["new_api"])
        if per[key] < a.per_migration:
            per[key] += 1
            deduped.append(t)
    print(f"{len(tasks)} tasks before, {len(deduped)} after capping per interface commit", file=sys.stderr)
    tasks = deduped

    out = Path(a.out)
    out.mkdir(exist_ok=True)
    with open(out / "candidates.jsonl", "w") as f:
        for t in tasks:
            f.write(json.dumps(t) + "\n")
    for b in range(0, len(tasks), a.batch):
        with open(out / f"candidates_batch{b // a.batch + 1}.md", "w") as f:
            f.write("| # | commit | driver | old → new | guess | qemu | subject |\n|---|---|---|---|---|---|---|\n")
            for i, t in enumerate(tasks[b:b + a.batch], b + 1):
                f.write(f"| {i} | `{t['id']}` | `{t['files'][0]}` | `{t['old_api']}` → `{t['new_api']}` "
                        f"| {t['label_guess']} | {'yes' if t['qemu_device'] else ''} | {t['subject']} |\n")
    print(f"{len(kept)} migrations, {len(tasks)} candidate tasks -> {out}/", file=sys.stderr)


if __name__ == "__main__":
    main()

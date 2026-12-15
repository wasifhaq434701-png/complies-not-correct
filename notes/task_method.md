# How the task set is built

Our task set is **built following CoEvoBench's method** (Yang et al., arXiv 2611.24269, Nov 2026, **preprint**). It is not CoEvoBench, and it does not reuse its tasks.

## Window

Kernel history **v7.2 → v7.4-rc6** (7 Dec 2026). CoEvoBench covers v6.19 → v7.2, so the two windows don't overlap. A newer window also lowers the chance that a model saw the developer's fix during training. Record each model's stated training cutoff next to its results.

Source: a shallow clone of torvalds/linux from git.kernel.org, history since 2025-12-01 (`linux/src`, gitignored).

## A task

A **driver commit C** that adapts driver file(s) F to an interface change made in `include/`.
- Input to the agent: the interface change, plus F as it was at C^.
- Reference: F as it is at C.
- Build-breaking: F@C^ fails to compile on the tree at C. Build-compatible: it compiles, but the migration is still wanted.

## Mining (`scripts/mine_candidates.py`)

Two sources:

1. **Staged migrations** (new API added, drivers converted one commit at a time). These are small driver-only commits (≤3 files in one driver directory, 2–80 changed lines). Each commit's diff gives identifiers it removes (X) and adds (Y). A pair (X, Y) is kept when:
   - it recurs in ≥3 different driver directories, and
   - the interface really changed in the window: Y is absent from `include/` at v7.2 and present at the end, or X is present at v7.2 and gone at the end.

   The second test removes generic cleanups such as `sprintf→sysfs_emit` and typo fixes. The interface commit is found with `git log -S` on `include/`.
2. **Tree-wide changes** (one commit changes `include/` and fixes every caller, the usual shape of a build-breaking change). Each driver `.c` file the commit touches with ≤30 changed lines is a candidate. At most 2 are taken per commit, preferring drivers that QEMU can emulate.

Then: at most 4 tasks per interface commit, so one big refactor (the DRM `atomic_create_state` rework) can't dominate.

**First run, 8 Dec 2026:**
- 16,102 small driver commits scanned, giving 12,902 raw pairs.
- 72 pair-migrations. 197 tree-wide commits.
- 467 candidates after capping.

## Labelling by compiling (`scripts/compile_check.py`, Docker)

For each candidate:
1. Take the tree at C. Run x86_64 `allmodconfig` with WERROR, KASAN, KCSAN, KCOV, GCOV and UBSAN off, then `modules_prepare`.
2. Compile each F.c as one object. **Reference must compile.** If it doesn't, the task is dropped: usually an arch-only driver that x86 can't build.
3. Revert F to C^ and compile again. If it fails, the task is build-breaking. If it compiles, it's build-compatible.

Tree-wide candidates that come out build-compatible are kept only if the driver's changed **code** (comments stripped) shares an identifier with the interface commit's `include/` code change. That keeps semantic interface changes and drops noise such as maintainer edits and new drivers.

**Labelling run, 8 Dec 2026** (467 candidates, ~10 s each, ~80 min on the Mac):

| Outcome | Count |
|---|---|
| build-breaking | 186 |
| build-compatible | 244 |
| dropped: reference doesn't compile on x86_64 allmodconfig (arch-only drivers) | 24 |
| skipped: no .c file | 2 |
| after filtering (`scripts/make_review_batches.py`) | **387 tasks over 192 interface changes** (186 breaking / 201 compatible) |

Batches go round-robin over interface changes (one task per change before any repeats), alternating labels, with QEMU-emulated drivers and small diffs first.

Infrastructure bugs found while labelling and fixed:
1. Two labeller containers sharing one tree corrupted each other. Fix: an exclusive lock per tree (`kbuild.lock()`); those labels were discarded and redone.
2. Stale objtool objects or config from a previous commit broke `modules_prepare`/`allmodconfig`. Fix: wipe the build directory and reconfigure once.

Known miss: `virtio_ring: return an error pointer from vring_create_virtqueue()` (1dc13e623ead) is a pure semantic change (NULL → ERR_PTR; the old caller code still compiles). Its `include/` change is in a comment only, so the filter drops it. It's a candidate to add by hand.

Known limit: a single-object compile does not link, so a missing `EXPORT_SYMBOL` is not caught at this rung.

## Hand confirmation (the user)

Candidates go to the user in batches of 25 (`work/mine_v7.2_v7.4rc6/review/batchN.md`). A task is kept only if a human agrees that:
1. the commit really is an adaptation to the named interface change;
2. the reference diff is self-contained (no unrelated changes in the same commit);
3. the task is solvable from the interface change plus the old file.

### Review log
- **Batch 1 (8 Dec 2026):** 25 reviewed, 2 rejected, 23 confirmed (13 breaking / 10 compatible, 11 on QEMU-emulated devices).
  - Rejected: #14 tun.c (adds a new exported function; not a migration) and #18 mlx5 main.c (internal locking fix).
  - Kept, borderline: #9 USB core (a bug fix, but it does move `need_parent_lock` from bus to device type).
  - Decisions (keyed by task id) are in `tasks/decisions.json`; the confirmed set is in `tasks/confirmed.jsonl`.
- **Batches 2–3 (9 Dec 2026):** 50 reviewed (user, on Claude's pre-screen), 10 rejected, 40 confirmed.
  - Not solvable (the changed name lives in a driver-private header the model never sees): #39 vfio, #55 usb-storage, #73 i915.
  - Not a migration: #40 typo, #44 message string, #56 ACPI core adds the hook, #41 mlx5 internal, #47 vxlan internal, #58 new feature, #66 existing helper.
  - Kept, borderline (core code, not a driver): #53 DRM display helper, #71 SCSI core.
  - **Confirmed set: 63 tasks** (33 build-breaking / 30 build-compatible), 63 distinct interface changes, 11 on QEMU-emulated devices.
  - Miner fix for next time: drop tasks whose changed identifiers are declared only under `drivers/` (criterion 3 can be checked automatically).

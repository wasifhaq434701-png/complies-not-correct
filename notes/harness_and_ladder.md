# Harness and ladder: design and first results

## Harness (`harness/run.py`)

- **Direct + compile feedback.** Round 0 is the first attempt. Up to 3 more rounds each feed back either the edit errors or the compiler errors (first 40 error/note lines).
- **Batched per round.** All pending tasks are generated together (vLLM batches them), then each is compiled. This suits a Kaggle session.
- **Edit format: SEARCH/REPLACE blocks** (aider-style), never whole files. Driver files run to a median of 30 KB and a max of 320 KB. A block that doesn't match makes rung 1 fail.
  - Tier 1: exact whole lines; trailing whitespace is ignored.
  - Tier 2 ("fuzzy"): all whitespace runs are ignored and the REPLACE is re-indented to the file's indent. Every fuzzy match is recorded per round (`fuzzy_blocks`), so its effect on rung 1 can be reported.
  - Never matches in the middle of a line; this is covered by a self-check in `harness/edits.py`.
- **Context.** The whole driver file if ≤24 KB. Otherwise `#include`s plus the top-level functions/structs that mention an identifier from the interface commit's `include/` diff.
  - Chosen without looking at the developer's fix, so there's no leakage.
  - `context_covers_fix` records whether the excerpt contains every line the reference changed. Tasks where it doesn't are reported separately.
- **Backends.** vLLM (Kaggle; float16, since T4 has no bf16), or any OpenAI-compatible endpoint (MLX server on the Mac, free-tier APIs).
  - `--chat-template-kwargs` passes e.g. `{"enable_thinking": false}` for Qwen3.
  - `<think>` text is stripped before edits are parsed.
- **Logged per run** (`meta.json`): date, platform, host, GPU, model, revision/hash, vLLM version, rounds, max tokens, temperature 0.

## Ladder (`harness/ladder.py`, `scripts/run_ladder.py`)

| Rung | Check | Notes |
|---|---|---|
| 1 applies | edits applied | |
| 2 compiles | single-object compile, x86_64 allmodconfig, tree at the task commit | does not link |
| 3 static | checkpatch on the patch ≤ the reference's counts; gcc+sparse (`C=2`) warnings ≤ max(reference, old) | smatch not yet added |
| 4 migration | Coccinelle rule per interface change (`harness/cocci/<sha12>.cocci`), else an API-identifier check | method recorded per task |
| 5 boot | QEMU + KASAN, emulated-device subset | separate, still to build |
| 6 reference | token sequence equals the developer's file (comments and whitespace ignored) | strict |

**Controls** (`scripts/ladder_controls.py`), on 8 labelled tasks (4 build-breaking, 4 build-compatible), 8 Dec:
- The reference passes every rung: **8/8**.
- Do-nothing patch on build-breaking tasks: fails to compile, **4/4**.
- Do-nothing patch on build-compatible tasks: **compiles 4/4, fails migration 4/4**.

## Smoke test, local (8 Dec 2026)

Qwen3-8B-4bit (mlx-community, rev `545dc425`), MLX server on the M4 Max with thinking off, compiled in Docker. 3 DRM `atomic_create_state` tasks (build-compatible). 85 s in total.

| Task | Outcome |
|---|---|
| virtio_gpu display | round 0: SEARCH didn't match (wrong indent). Round 1: fuzzy match, compiles. **Migration fails**: added `.atomic_create_state` but kept the old `.reset = drm_atomic_helper_crtc_reset` |
| tve200 | round 0 "compiles" with an **empty diff** (REPLACE identical to SEARCH): a do-nothing patch |
| virtio_gpu plane | 4 rounds, no SEARCH ever matched; the model also dropped the `.` from struct field names |

Funnel: 3 → applies 2 → compiles 2 → static 2 → **migration 0** → reference 0.

Bugs found by this smoke test and fixed:
1. Substring matching could hit the middle of a line. Now whole-line only.
2. An empty patch `""` was treated as "no patch". Now `is not None`.
3. A stalled HF download made the MLX server hang on its first request. Download weights first (`hf download`), and serve with `HF_HUB_OFFLINE=1`.

## Pilot: 25 unconfirmed batch-1 candidates (8 Dec 2026)

Qwen3-8B-4bit, MLX on the M4 Max (thinking off), 3 feedback rounds. Total **37 min**: round 0 took 606 s for 25 tasks (~24 s/task, sequential); each later round ~450 s. Not a result: the tasks aren't confirmed yet. Its purpose was to test the pipeline at scale and time it.

| Rung | All 25 | Breaking (13) | Compatible (12) |
|---|---|---|---|
| applies | 15 | 8 | 7 |
| compiles | 12 | 7 | 5 |
| static | 11 | 7 | 4 |
| migration | 8 | | |
| reference: same machine code | 7 | | |
| reference: same text | 5 | 3 | 2 |

Compile feedback helped: 9/25 compiled after round 0, 12/25 after round 3. Fuzzy (whitespace) matching was needed in 18 rounds. 14/25 tasks got an excerpt rather than the whole file, and 4 of those excerpts missed a line the reference changed.

### Ladder fixes the pilot forced

1. **A migration check with nothing to check passed by default.** An empty patch on `rdma.c` (an int→u32 type change, so no identifiers to check) "passed" migration. Now:
   - unchanged code always fails;
   - a task with no Coccinelle rule and nothing to check is **unchecked** (None), never a pass.

   The final task set needs a rule for every such task, or it gets dropped.
2. **Strict text match undercounts.** nvme wrote `>> 9` where the reference has `>> SECTOR_SHIFT` (= 9); adp-mipi put the same include at a different position. Added **object equivalence**: stripped `.o` bytes equal to the reference's.
   - Byte-exact, so it never accepts a different patch.
   - It does miss some equivalent ones. Example: nouveau swapped `drm_fb_helper.h` for the new header where the reference just deleted the include. `.text` is identical, but `.rodata`, `__bug_table` and `__patchable_function_entries` differ (file and line metadata from the header's inlines).
   - Cases that migrate but aren't object-equal go to hand review for the taxonomy.

### First taxonomy seeds (compiles, but not the reference)

- **Empty patch:** REPLACE identical to SEARCH (tve200, rdma).
- **Half migration:** new callback added, old one left in place (virtio_gpu `.reset` kept next to `.atomic_create_state`).
- **Equivalent, different text:** a macro vs its value (nvme `9` vs `SECTOR_SHIFT`), include order (adp-mipi).
- **Equivalent code, different metadata:** header swap instead of removal (nouveau).

## Kaggle smoke test 1 (8 Dec 2026, 19:34 UTC): Qwen2.5-Coder-7B-Instruct-AWQ, vLLM 0.35.0, 2×T4

Run: `runs/kaggle-smoke5-qwen25c-7b-awq/` (model sha 8e8ed243bbe6f9a5aff549a0924562fc719b2b8a). First 5 confirmed tasks.

- **The pipeline works end to end on Kaggle** (dataset → kernel history → vLLM → per-task build tree → results).
- **0/5 applied.** All 4 rounds of all 5 tasks: the model answered with a unified diff, never SEARCH/REPLACE.
  At temperature 0 it repeated the same diff every round, so the feedback did nothing. 2 of 5 answers hit the 2048-token cap.
- Replaying the diffs through a diff-hunk parser does not rescue them: 31 of 38 hunks do not match the file,
  because the model rewrites the context lines from memory (wrong neighbours, invented functions such as
  `bvec_iter_advance` inside loop.c).
- Generation: about 80–100 s per round for a batch of 5 at 16k context.
- Changes after this run:
  1. the format instruction and a 2-line example are repeated at the end of the user message (the interface change is shown as a
     ```diff block, which likely primes a diff answer);
  2. the no-blocks feedback now says "Do not answer with a diff";
  3. the parser falls back to diff hunks, located by the same whole-line matching (line numbers ignored); each round records
     `edit_format` (search_replace / udiff / none) so format adherence is reported per model.
- Negative result kept for the write-up: format adherence is itself a failure mode for small models, before any compile.

## Prompt fix, checked locally (9 Dec 2026): Qwen2.5-Coder-7B-Instruct-4bit (MLX, rev 019cc73c), same 5 tasks

| prompt | SEARCH/REPLACE answers | applies | compiles | migration | same object as reference | strict |
|---|---|---|---|---|---|---|
| Kaggle AWQ, format only in system prompt | 0/5 | 0 | 0 | 0 | 0 | 0 |
| + reminder with a code example (`runs/smoke5-mlx-qwen25c-7b`) | 5/5 | 3 | 2 | – | – | – |
| + reminder with a placeholder (`runs/smoke5-mlx-qwen25c-7b-v2`) | 5/5 | 3 | 3 | **1** | 1 | 0 |

- A code example in the reminder was copied: the model invented SEARCH lines shaped like it (`ret = ...(...)`), which do not exist in the file. The placeholder fixed that.
- v2 is the thesis in miniature: **3 compile, 1 migrates.** Both virtio-gpu patches compile and pass the static rung but never adopt the new `atomic_create_state` helpers. The nvme patch is correct: same object code as the reference, different text.
- The 7B repeats its round-0 answer verbatim in every feedback round (temperature 0), compile errors included. Feedback rounds add nothing for this model; report it as a finding.
- loop.c flipped from compiling (v1) to not applying (v2): with 5 tasks, single-task changes are noise.
- MLX 4-bit ≠ Kaggle AWQ; the Kaggle rerun is the real check.

## Coccinelle migration rung (11 Dec 2026)

- **30 rules, one per build-compatible interface change** (`harness/cocci/<interface12>.cocci`, generated by
  `scripts/make_cocci_rules.py`). Each prints one line per problem: old-interface code still there, or a required
  new piece missing (e.g. `.atomic_create_state` in a `struct drm_plane_funcs`). No output = migrated.
  Some rules also encode correctness the reference implies: the combined sense code 0x2400 (mvumi), the order of
  a `__counted_by_ptr` count and pointer (hpre), negation of a skip guard (thinkpad), `nd_table(&init_net)` rejected
  because per-netns tables are coming (mlx5), card set to NULL after a successful probe with `__free` (intel8x0).
- Build-breaking tasks keep the identifier check: compiling already does most of the work there (51/52 correct).
- The image needed `libpython3-dev`: spatch loads libpython for `@script:python@` rules (OCaml scripts need a compiler).
- **Controls (`scripts/cocci_controls.py`): 30/30.** Each rule reports the old file and is silent on the reference.
  Getting there found 4 rule bugs: `&` / `|` at column 0 is SmPL syntax (conjunction/disjunction), so expressions
  starting with `&` must be indented; regex identifier constraints did not match in this build; an unescaped quote
  in a Python message; and a type-agnostic "missing field" check that any other struct could satisfy.
- **Against Claude's verdicts (48 compiled build-compatible patches, 3 models):** wrong/fail 25, correct/pass 20,
  **wrong/pass 2, correct/fail 1** (45/48 agree). The identifier check on the same patches: wrong/pass 10.
  - Misses: dw-edma 14B (static channel ID read from `chan_id`, not set yet: the rule only asks for the call) and
    acp3x 14B (reference leak on the `-EPROBE_DEFER` path: the rule does not look at error paths).
  - Too strict: hisi_ptt 14B uses `scnprintf(buf, PAGE_SIZE, "%*pbl\n", ...)`: same output, rule wants `sysfs_emit()`.
  - **The rules were frozen before this comparison and are not tuned on it.** The author (Claude) had already read
    the model patches while judging them, so the rules are not blind; the controls are.
- **Found by the rule: a scoring bug.** The 14B's hpre patch was empty, yet "same machine code as the reference",
  because the fix only reorders two stores and the order matters only under `CONFIG_UBSAN_BOUNDS`, which our
  config does not enable. The ladder now never counts unchanged code as matching the reference; the 14B verdict
  is corrected in `tasks/handcheck.json` (14B correct 30 → 29; build-compatible across models 22/48 → 21/48).
  Lesson: machine-code equality is only as good as the config it is compiled under.
- Old ladder files kept as `runs/*/ladder_v1_identifiers.jsonl`.

## Boot rung (11 Dec 2026): QEMU + KASAN on emulated devices

`scripts/boot_rung.py`, results in `work/boot/` and `results/tables.md`. Per task: clean O= build of an
x86_64_defconfig + kvm_guest + KASAN kernel at the task commit with the driver as a module; each variant (old file,
reference, every compiled model patch that differs from the reference object) is rebuilt as a module, put in a
busybox initramfs, loaded against the emulated device, used, unloaded; booted twice. A pass needs modprobe, probe,
use and unload to succeed and no kernel error after the module starts loading.

- Tasks: virtio-gpu CRTC (175884ecde69), virtio-gpu plane (5cc831ae0fec), intel8x0 on AC97 (8d09d03108d2).
  Left out: vfio-virtio (needs passthrough) and nvme-rdma (needs an RDMA device); the other emulated tasks had no
  patch that differs from the reference object.
- **Controls 6/6** (old code and reference pass on all three, both boots).
- **Caught 2 of 7 wrong patches:** the plane patches that delete `.reset` and add nothing (7B, GLM; identical edits,
  identical modules) crash deterministically: KASAN general protection fault in `drm_fb_helper_damage_work`
  (NULL plane state), both boots.
- **Missed 5:** the two CRTC half-migrations (keep `.reset`, so at runtime they are the old code) and all three
  intel8x0 patches (their bugs are on the probe-error path, which a normal boot never takes).
  So booting adds evidence only for bugs on the happy path; the Coccinelle rules already flag all 7.
- virtio-gpu needs `video=Virtual-1:1024x768@60e`: under `-nographic` the connector is disconnected, fbdev does
  no modeset, and the plane bug never runs (first attempt: everything "passed").
- Early-boot flake: a KASAN wild-memory-access in `identify_cpu` at ~0.58 s, before any module, in 2 of 26 boots.
  Errors before the module starts loading (`LADDER-MODULE-START` written to /dev/kmsg) are recorded, not counted.
- **Two build bugs that made the first three runs test the wrong module** (caught because every result records the
  built .ko hash; identical sources must give identical modules):
  1. `git archive` stamps files with the commit time, older than objects already in a reused O= dir, so make kept
     objects from the previous commit (stale modules; once a link error from another commit's virtio object).
     Fix: clean O= per commit. The ladder's single-object compiles also reuse O= across commits but delete the
     target .o first; generated headers could still be stale (not observed; controls pass).
  2. `make modules modules_install` as one parallel make installed the previous variant's .ko, shifting every
     label by one. Fix: two makes. Earlier logs kept in `work/boot_v1..v3/` for the record.

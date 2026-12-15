# Compiles ≠ Correct

When a Linux kernel interface changes, every driver that uses it must be updated. If an LLM writes that update and
the result compiles, is it right? This repository measures that on 63 real driver updates, and tests which automatic
checks can tell a right patch from a wrong one.

**Website:** <https://compiles-not-correct.pages.dev> · **Code:** <https://github.com/wasifhaq434701-png/complies-not-correct>

> **Who judged the patches.** The six automatic checks use no model. The correct/wrong labels they are compared against were judged by Claude
> (Anthropic's model), reading each patch against the developer's fix and the kernel headers, with a reason stored for
> each in [`tasks/handcheck.json`](tasks/handcheck.json). I confirmed the 63 tasks myself
> ([`tasks/decisions.json`](tasks/decisions.json)) but did not review the verdicts.

## Result

It depends on the kind of interface change:

- **Build-breaking:** the old driver code no longer compiles. A patch that compiles is almost always right.
- **Build-compatible:** the old driver code still compiles. A patch that compiles is right only about half the time.

| Patches that compile | Build-breaking: correct | Build-compatible: correct |
|---|---|---|
| **4 local models, pooled** | **70 of 72 (97%, interval 92–100%)** | **32 of 65 (49%, interval 31–66%)** |
| Qwen2.5-Coder 7B | 13 of 13 | 4 of 12 |
| Qwen2.5-Coder 14B | 20 of 21 | 9 of 23 |
| Qwen2.5-Coder 32B | 19 of 20 | 11 of 17 |
| GLM-4.7-Flash | 18 of 18 | 8 of 13 |
| Claude Haiku 4.5 (frontier comparison, not pooled) | 25 of 26 | 12 of 22 |

"Correct" means the patch compiles to the same machine code as the developer's fix, or Claude judged it correct when
reading it against that fix. Intervals are 95% bootstrap intervals over tasks. All tables: [`results/tables.md`](results/tables.md).

## Which checks catch the wrong patches

Counts are compiled patches from the 4 local models.

| Check | Patches | Wrong, caught | Wrong, passed | Right, passed | Right, rejected |
|---|---|---|---|---|---|
| Compiles | all 137 | 0 | 35 | 102 | 0 |
| One Coccinelle rule per interface change | 65 build-compatible | 30 | 3 | 30 | 2 |
| Same machine code as the developer's fix | all 137 | 35 | 0 | 85 | 17 |

"Wrong" and "right" here are Claude's verdicts. Claude also wrote the Coccinelle rules, after it had read the model
patches, so the rules are not blind to them. They were frozen before this comparison, and each rule was checked to
flag the old driver code and pass the developer's fix.

- **Booting in QEMU with KASAN** caught 2 of the 7 wrong patches whose devices QEMU can emulate. The other 5 boot
  normally: their bugs are on error paths, or they leave the old behaviour in place.
- **Same machine code is not proof.** One *empty* patch matched, because the fix only matters under
  `CONFIG_UBSAN_BOUNDS`, which our build does not enable. One developer fix (mvumi, `d6dba463d867`) is itself wrong
  at its own commit.

## Negative results

- The 32B model is not better than the 14B: 37 patches compile against 44, and 30 are correct against 29.
- GLM-4.7-Flash produced no edit on 16 of 63 tasks: 9 times it said no change was needed, 7 times it repeated
  `#include` lines until the token limit.

## Limits

- This is a pilot: 63 tasks, one driver file each, and wide intervals.
- **Claude judged the patches.** Every verdict in [`tasks/handcheck.json`](tasks/handcheck.json) gives its reason and
  is labelled as Claude's. For Claude Haiku's patches this is a conflict of interest. The automatic checks use no model.
- Claude Haiku ran through the Claude Code CLI, where temperature and output length cannot be set and thinking is on.
  The local models ran with temperature 0 and at most 2,048 output tokens.

## How it works

1. **Tasks.** 33 build-breaking and 30 build-compatible changes from Linux v7.2 to v7.4-rc6, each from a different
   interface change. Built following the method of CoEvoBench (Yang et al., below); **this is not CoEvoBench.**
   See [`notes/task_method.md`](notes/task_method.md).
2. **Patches.** The model gets the driver file and the interface change, then up to 3 rounds of compiler errors.
3. **Checks, in order.** Applies; compiles; static checks (checkpatch, sparse, gcc warnings) no worse than the
   developer's fix; migration (Coccinelle rule, or an identifier check for build-breaking tasks); boot (3 tasks);
   same tokens or machine code as the developer's fix.

| Path | Contents |
|---|---|
| [`tasks/`](tasks/) | The 63 tasks (`confirmed.jsonl`: commit IDs and metadata) and the verdicts (`handcheck.json`) |
| [`harness/`](harness/) | The agent loop (`run.py`), the checks (`ladder.py`) and the 30 Coccinelle rules (`cocci/`) |
| [`runs/`](runs/) | Every model output and check result, with model revision, settings and date (`meta.json`) |
| [`results/`](results/) | Generated tables and `summary.json` |
| [`scripts/`](scripts/) | Run, check and analyse |
| [`site/`](site/) | The website |
| [`notes/`](notes/) | Method, run logs and the problems met on the way |

## Reproduce

**The tables, from the stored runs** (Python 3 only, no kernel needed):

```bash
python3 scripts/analyze.py
```

**A full run** (Apple silicon Mac with Docker):

```bash
# 1. one-time setup
docker build -t mgrip-ladder docker/
git clone --shallow-since=2025-12-01 https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git linux/src
python3 -m venv .venv && .venv/bin/pip install mlx-lm

# 2. generate patches and run the checks; results go to runs/mac-qwen25c-7b/
scripts/overnight.sh tasks/confirmed.jsonl 'qwen25c-7b mlx-community/Qwen2.5-Coder-7B-Instruct-4bit'

# 3. boot check, for the 3 tasks QEMU can emulate
TREE=b scripts/indocker.sh sh -c 'PYTHONPATH=scripts python3 scripts/boot_rung.py tasks/confirmed.jsonl runs/mac-qwen25c-7b'
```

The 32B model needs `SERVER_ARGS="--prompt-cache-bytes 2147483648"` in front of step 2 on a 36 GB Mac; without it the
model server runs out of GPU memory. The Claude Haiku run uses [`scripts/claude_shim.py`](scripts/claude_shim.py).

## Related work

- Yang, Liu, Kharlamova, Alqasimi, Zhang, Ismail, Sun, Xue. *Keeping Up with the Kernel: Can LLMs Adapt Linux Drivers
  to Interface Changes?* [arXiv 2611.24269](https://arxiv.org/abs/2611.24269), 2026. Preprint.
- Kharlamova et al. *LLM-Driven Kernel Evolution: Automating Driver Updates in Linux.*
  [arXiv 2511.18924](https://arxiv.org/abs/2511.18924), 2025. Preprint.

## License

Our code is under the [MIT License](LICENSE). Model outputs and the website include short excerpts of Linux kernel
code, which stay under GPL-2.0.

# Overnight Mac runs (9 Dec 2026): Qwen2.5-Coder 7B and 14B

Setup: MLX 4-bit, mlx_lm.server, temperature 0, 1 attempt + up to 3 compile-feedback rounds, compile in Docker (x86_64 cross).
Models: `mlx-community/Qwen2.5-Coder-7B-Instruct-4bit` rev 019cc73c45c7, `mlx-community/Qwen2.5-Coder-14B-Instruct-4bit` rev 29efdbab55a1.
Platform: M4 Max, 36 GB. 7B 01:32–02:16, 14B 02:16–03:34, checks done 03:44. No chunk failed.
Runs: `runs/mac-qwen25c-7b/`, `runs/mac-qwen25c-14b/` (73 tasks each: the 23 confirmed + 50 not yet reviewed).
**Only the 23 confirmed tasks are results.** The other 50 wait for review.

## Funnel, 23 confirmed tasks (13 build-breaking / 10 build-compatible)

| rung | 7B | 14B |
|---|---|---|
| applies | 13 | 19 |
| compiles | 8 | 16 |
| static (no new warnings) | 8 | 15 |
| migration check passes (automatic) | 5 | 11 |
| same object code as reference | 4 | 8 |
| same tokens as reference | 3 | 6 |
| **correct (Claude's verdict)** | **5** | **9** |
| **compiles but wrong (Claude's verdict)** | **3 of 8** | **7 of 16** |

By label, 14B: build-breaking 8 compile / 6 pass migration check; build-compatible 8 compile / 5 pass.

## Claude's verdicts on every compiled patch where the rungs disagree

Compiles, migration check fails:
- 14B veth.c: `skb_netmem_ref(netmem, false)` instead of `get_netmem(netmem)`. With recycle=false the helper calls
  `get_netmem()` (include/linux/skbuff_ref.h), so it is **correct**: a false negative of the identifier check.
- 7B and 14B virtio-gpu crtc: add `.atomic_create_state` but keep the old `.reset`. **Half migration.**
- 14B vfio main.c: deletes `.error_detected = vfio_pci_core_aer_err_detected` and does not add
  `VFIO_PCI_CORE_DEFINE_CALLBACKS`. Compiles; **AER error handling silently dropped.**
- 14B nvme rdma.c and pcie-designware.c: empty patch. rdma: capability fields became u32, so the unchanged
  `max_send_sge - 1` can now underflow; the reference adds a guard. **Do-nothing compiles, latent bug.**
- 7B virtio-gpu plane: deletes `.reset` and adds nothing. **Broken.**
- 7B intel8x0: drops the `snd_card_free_on_error()` wrapper with no replacement cleanup. **Leak on probe error.**

Migration check passes, object differs from reference:
- 7B and 14B nouveau disp.c: swaps the include for `drm/clients/drm_fbdev_helper.h` (reference only removes it). **Correct.**
- 14B intel8x0: `snd_card_free(pci->dev.platform_data)`: the card is not stored there. **Wrong** (frees the wrong
  pointer); a false positive of the identifier check.
- 14B dw-edma-core: `dmaengine_set_static_chan_id(&chan->vc.chan, chan->vc.chan.chan_id)` vs the reference's loop index.
  **Likely wrong** (assigns the channel its own, not yet set, ID). Needs a second look.
- 14B sun4i_hdmi_enc: calls `drm_hdmi_connector_debugfs_init(conn, NULL)` directly instead of setting the
  `.debugfs_init` callback. **Likely wrong** (NULL root; wrong lifetime). Needs a second look.

## What this says

- **Compiling is not enough: 7 of 16 compiling 14B patches and 3 of 8 compiling 7B patches are wrong or incomplete.**
- The automatic identifier check is too lenient: on the 14B, 1 false negative and 3 false positives (1 certain, 2 likely)
  out of 16 compiled patches. Next step: Coccinelle rules per interface change, and report Claude-judged numbers until then.
- Bigger model, more compiles (8 → 16) **and** more compiles-but-wrong (3 → 7).
- Feedback rounds barely help: 7B compiled 8 after round 0 and 8 after feedback; 14B 15 → 16. The 7B gave the same answer
  in every round on 10 of 23 tasks.
- Format: 7B answered without SEARCH/REPLACE blocks on 3 of 23 tasks in round 0; 14B on 0.
- n = 23: every count here has a wide interval. No percentages in the write-up until the set is ~50.
- Unreviewed 50 included, automatic rungs only (not a result): 7B 73 → applies 35, compiles 27, migration 13; 14B 73 → 57, 50, 30.

## Update: 63 confirmed tasks (batches 1–3, 9 Dec 2026). Automatic rungs; Claude's verdicts so far only on the first 23

Compiled patches, split by what the checks can say for sure:

| | 7B | 14B |
|---|---|---|
| compiled | 25 / 63 | 44 / 63 |
| same machine code as the reference (correct) | 14 | 25 |
| identifier check passes, code differs (needs a verdict) | 4 | 12 |
| identifier check fails, code differs (likely wrong) | 6 | 7 |
| unchecked, code differs | 1 | 0 |

By label, 14B: **build-breaking: 18 of 21 compiled patches are identical in machine code to the reference.
Build-compatible: only 7 of 23.** Same direction as CoEvoBench's reported result (authors' numbers: DeepSeek Direct
strict agreement 41.0% build-breaking vs 3.3% build-compatible): when the old code still compiles, compiling says little.

- "Compiles but wrong" on the 14B is at least 7 and at most 19 of 44, until the 12 "passes but differs" are checked.
  On the first 23, 3 of 4 such patches were wrong, so the identifier check over-passes.
- Bootstrap 95% intervals at n = 63 are still ±15–20 points (e.g. 14B, compiled but failing the identifier check: 16/44 counting
  unchecked as fail, 23–50%). Report counts, intervals only next to them.

## Claude's verdicts complete: all compiled patches on the 63 confirmed tasks (9 Dec 2026)

Every compiled patch whose machine code differs from the reference was read by Claude against the reference and the headers
(31 patches; verdicts with reasons in `tasks/handcheck.json`). Same machine code as the reference counts as correct.

| compiled patches | 7B | 14B |
|---|---|---|
| all | 25: **17 correct, 8 wrong** | 44: **30 correct, 12 wrong, 2 likely wrong** |
| build-breaking | 13: 13 correct, 0 wrong | 21: 20 correct, 1 wrong |
| build-compatible | 12: **4 correct, 8 wrong** | 23: **10 correct, 13 wrong or likely wrong** |

- **When the old code no longer compiles, a compiling patch is almost always right (33 of 34 across both models).
  When the old code still compiles, most compiling patches are wrong (21 of 35).** That is the thesis, by Claude's verdicts.
- Kinds of wrong (23 patches, both models): no change at all 4, unrelated harmful edit 4 (e.g. a hardware reset
  replaced by `return 0`), wrong argument 4 (e.g. DMA sync on the channel device, swapped count/offset halves), half migration 3,
  functionality dropped 3 (e.g. AER handler removed), wrong mechanism 2, wrong order 1 (`__counted_by_ptr`), leak 1.
- The identifier-based migration check, against Claude's verdicts on 69 compiled patches: right on 46, **passed 8 wrong
  patches**, failed 2 correct ones, could not decide on 13 (12 of them correct). Too lenient to report on its own.
- **A reference that is wrong at its own commit:** mvumi (d6dba463d867) passes `INVALID_FIELD_IN_CDB`, which at that
  commit still expands to the old `0x24` macro from scsi_proto.h (checked by preprocessing), so `scsi_set_sense()` gets
  ASC 0x00 / ASCQ 0x24. The 14B's `0x2400` is right. ddfb3e0257, 11 commits later in the same merge, removes the macro;
  never in a release. Lesson for the method: "same as the reference" is not proof either.
- Caveat: one judge (Claude), not reviewed by a person; the 2 "likely wrong" need a kernel-literate second look.

## GLM-4.7-Flash on the 63 confirmed tasks (11 Dec 2026)

Run: `mlx-community/GLM-4.7-Flash-4bit`, revision 1454cffb1a21737e162f508e5bc70be9def89276 (16.9 GB, MoE), served by
mlx_lm.server (mlx-lm 0.32.2) on the M4 Max (36 GB), `enable_thinking: false` through the chat template,
temperature 0, max_tokens 2048, 1 attempt + 3 compile-feedback rounds; compile in Docker as before. Harness
16:04–17:30 IST (85 min for 73 tasks; the 14B took 78), ladder done 17:37. `runs/mac-glm47flash/`. About 32% of
memory stayed free with Docker running.

| on 63 confirmed | Qwen 7B | Qwen 14B | GLM-4.7-Flash |
|---|---|---|---|
| compiled | 25 | 44 | 31 |
| compiled, correct by Claude's verdict (same object counts as correct) | 17 | 30 | 26 |
| build-breaking: correct / compiled | 13/13 | 20/21 | **18/18** |
| build-compatible: correct / compiled | 4/12 | 10/23 | **8/13** |

- GLM compiles fewer patches than the 14B, but more of what it compiles is right (26/31 vs 30/44). Same thesis:
  across three models, **build-breaking 51/52 compiled patches correct, build-compatible 22/48.**
- Its 5 wrong compiled patches are all build-compatible: 2 delete `.reset` without adding `.atomic_create_state`
  (no initial DRM state gets created), 1 drops the probe-error card free (intel8x0), 1 nonsense sense arguments
  (`scsi_set_sense(scmd, 5, 5, 5)`, mvumi), 1 edits the wrong call sites (nbpfaxi).
- The identifier check on these 10 differing patches: passed 2 wrong ones (mvumi, nbpfaxi), failed 2 correct ones
  (ethosu leaves a harmless extra include; cxgb4 open-codes `READ_ONCE(dev->num_tc)`, the accessor's exact body).
- **Negative result, why GLM compiles less (32 non-compiling tasks):** 9 never produce an edit because the model says
  no change is needed, 7 never produce one because greedy decoding falls into a repetition loop (e.g. the same
  `#include` lines until the 2048-token limit), 8 have edits that do not apply, 8 apply but do not compile.
  Temperature 0 was kept for comparability with the Qwen runs; a repetition penalty or sampling might change this,
  untested.
- Correction to Claude's 9 Dec verdicts: the 7B intel8x0 verdict said "leak". The card comes from `snd_devm_card_new()`,
  so devres does free it, only late; verdict (wrong, functionality dropped) unchanged, reason fixed in `tasks/handcheck.json`.

## Correction (11 Dec 2026, later)

The 14B's hpre patch is empty; it had counted as correct through "same machine code" (see the Coccinelle section
of `notes/harness_and_ladder.md`). Corrected numbers: **14B 29 correct of 44 compiled (build-compatible 9/23);
across three models build-compatible 21/48 correct, build-breaking 51/52.** From now on the numbers live in
`results/tables.md` (generated by `scripts/analyze.py`); the tables above are kept as they were written.

## Claude Haiku 4.5, frontier comparison (13 Dec 2026, overnight). Its own row, never pooled with the local models

Setup: `claude -p` on the user's Claude plan (no API key, no extra spend) through `scripts/claude_shim.py`, an
OpenAI-style shim, so `harness/run.py --backend openai` ran unchanged: same 63 tasks, same prompts, Direct + up to 3
compile-feedback rounds, real multi-turn (each feedback round `--resume`s the model's own session). Run:
`runs/api-claude-haiku/` (00:29–01:21 IST generation, 52 min; ladder done 01:32). No usage-limit pauses.

- Model `claude-haiku-4-5-20251001`, Claude Code CLI 2.1.252. Stated training cutoff February 2025, before every
  fix commit in the task window (2026), so the fixes themselves cannot be in its training data.
- **Protocol differences (cannot be removed through the CLI):** temperature and max output tokens are not settable
  (CLI defaults, not greedy / 2048); extended thinking is on by default (~600–2,500 thinking tokens per call); the
  CLI prefixes our system prompt with one Agent SDK line and appends an environment block (cwd, platform, model id,
  date) and the account's email address. No tools, MCP, skills, CLAUDE.md or memory reached it (leak check).
- **Conflict of interest:** an Anthropic model graded on a task set that Claude helped build, and whose verdicts
  Claude made. The rungs are deterministic; the 16 verdicts on Haiku are Claude's and say so.

| | build-breaking (33) | build-compatible (30) |
|---|---|---|
| applies | 27 | 24 |
| compiles | 26 | 22 |
| same machine code as the fix | 22 | 10 |
| **correct (Claude's verdict)** | **25 of 26 compiled (96%, 88–100%)** | **12 of 22 compiled (55%, 36–73%)** |

- The same split as the local models: when the old code stops compiling, compiling is nearly enough; when it still
  compiles, about half of Haiku's compiling patches are wrong too.
- Coccinelle rules on its build-compatible patches: catch 9 of 10 wrong, reject 1 of 12 right. The miss:
  457a6eeb484b passes NULL funcs to `drm_encoder_init()`, which reads `funcs->destroy` — a NULL dereference at probe.
- Its wrong patches: half migration ×2 (keeps `.reset`), no change ×2, functionality dropped ×3 (incl. passing a
  NULL station in ath11k, so mac80211 drops every 802.3 frame), wrong site ×2, wrong mechanism ×1, wrong argument ×1.
- Boot rung (QEMU + KASAN) on its two wrong patches with an emulated device: both pass 2/2 (a half migration that
  keeps `.reset`, and an intel8x0 patch whose bug is on the probe-error path). Controls passed again with the same
  module hashes; Haiku's modules hash the same as the byte-identical 7B patches.

## Qwen2.5-Coder 32B on the 63 confirmed tasks (13 Dec 2026, overnight)

Setup: same as the other Mac runs (`scripts/overnight.sh`, `mlx-community/Qwen2.5-Coder-32B-Instruct-4bit` rev
d1e3b690c8e2, mlx-lm 0.32.2, temperature 0, `--max-tokens 2048`, Direct + up to 3 compile-feedback rounds, compiles
in Docker). Run: `runs/mac-qwen25c-32b/`. Download 1 h 45 min (~1–6 MB/s link). Generation 02:22–06:41 (4 h 19 min,
~4 min per task), ladder done 06:49.

- **Memory.** A 3-task smoke run passed (peak: 6% free, 4.1 GB swap). The first full try then died with a Metal
  out-of-memory error: mlx_lm.server's prompt cache had grown to 9.8 GB next to the 18 GB weights (the 14B has
  smaller weights; GLM's MLA attention keeps a tiny KV cache). Rerun with `--prompt-cache-bytes 2147483648`, a
  server memory setting that changes nothing in the protocol (same prompts, greedy, rounds); no failure after that,
  25–40% memory free. The only difference from the other runs: long feedback rounds re-read their prompt instead of
  hitting the cache, so it is slower.
- `overnight.sh` fix found on the way: a server whose generation thread died still answers `/v1/models`, so every
  later chunk failed in a second with HTTP 404. It now restarts the server after a failed try.

| | build-breaking (33) | build-compatible (30) |
|---|---|---|
| applies | 22 | 22 |
| compiles | 20 | 17 |
| same machine code as the fix | 17 | 9 |
| **correct (Claude's verdict)** | **19 of 20 (95%, 85–100%)** | **11 of 17 (65%, 41–88%)** |

- **Negative result: bigger is not better here.** The 32B compiles fewer patches than the 14B (37 vs 44 of 63) and
  gets about as many right (30 vs 29). Its build-compatible rate looks higher (65% vs 39%), but on 17 patches the
  interval is wide and overlaps.
- 7 wrong: wrong mechanism ×4 (e.g. packs `.combined` with count and offset swapped; multiplies eDMA register
  offsets by a `ch_space_sz` that is never set), wrong argument ×1 (NULL funcs to `drm_encoder_init()`, the same
  patch as Haiku's), no change ×1, functionality dropped ×1 (NULL station in ath11k, the same patch as Haiku's).
- Its correct mvumi patch (`(0x24 << 8) | 0` = 0x2400, better than the reference) is rejected by the Coccinelle
  rule, which only knows the named constant: the rules' second false reject.
- No boot run needed: its only boot-task patch has the reference's machine code.

## Pooled again, 4 local models (13 Dec 2026)

Build-breaking 70 / 72 correct (97%, 92–100%), build-compatible 32 / 65 (49%, 31–66%), difference 48 points (31–66).
35 of 137 compiling patches wrong. Coccinelle rules: catch 30 / 33 wrong, reject 2 / 32 right. Same machine code:
85 / 102 correct patches, never a wrong one. Haiku (above) is not in these numbers. Full tables: `results/tables.md`.

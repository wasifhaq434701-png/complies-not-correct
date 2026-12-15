# Laptop timing subset (11 Dec 2026)

What it costs to run the agent's first attempt on a laptop. **Timing only**: correctness is not re-scored here.

- Machine: Apple M4 Max, 36 GB, macOS 27.2.1, on AC power. MLX 0.32.5, mlx_lm 0.32.2, 4-bit models, the same
  revisions as the main runs (`runs/mac-*/meta.json`).
- Tasks: the first 5 build-breaking and the first 5 build-compatible tasks in `tasks/confirmed.jsonl`.
- Prompts: exactly the harness's first-round messages (`work/timing_prompts.jsonl`). Greedy, max 2048 tokens, one
  request at a time, a warm-up call before timing. Script: `scripts/timing_subset.py`; raw rows: `results/timing_subset.jsonl`.
- Check that we timed the same work: each output was compared with the main run's first-round output. Qwen 7B and 14B:
  10/10 identical. GLM-4.7-Flash: 7/10 identical (see the caveat below).

| model (4-bit MLX) | median per task | prompt read (median) | writing speed | prompt share of time | peak memory | 10 tasks |
|---|---|---|---|---|---|---|
| Qwen2.5-Coder 7B | **12 s** | 9.8 s at 541 tok/s | 70 tok/s | 69% | 5.6 GB | 223 s |
| Qwen2.5-Coder 14B | **28 s** | 23 s at 228 tok/s | 23 tok/s | 69% | 10.7 GB | 341 s |
| GLM-4.7-Flash (MoE) | **12 s** | 9.7 s at 547 tok/s | 58 tok/s | 58% | 19.9 GB | 171 s |

Median prompt is about 5,300 tokens (the interface change plus the driver file); median answer is 126–147 tokens.

## What it shows

1. **Reading the prompt, not writing the patch, is most of the time.** The edit itself is short; for Qwen 69% of the
   wall time is before the first output token. Cutting context (a smaller driver excerpt) would save more than a faster
   decoder.
2. **Long outputs are the outliers.** The slowest calls are a 7B answer of 1,672 tokens (95 s) and a GLM repetition loop
   that hits the 2,048-token cap (63 s). A loop detector or a lower token cap would bound the worst case.
3. **Generation and compiling cost about the same.** On these tasks a compile check in Docker took a median of 9–11 s
   per round (from the main runs), similar to one 7B or GLM generation.
4. **14B is about 2.3× slower than 7B per task** on this laptop; GLM-4.7-Flash, a mixture-of-experts model, runs at 7B
   speed but needs about 20 GB.

## Caveat

GLM-4.7-Flash did not reproduce the main run exactly on 3 of 10 tasks (the main run went through `mlx_lm.server`, this
one calls MLX directly). On one task (6a5f427bee12:main.c) the main run looped to 2,048 tokens and this run stopped after
135, so its time here is lower than in the main run. Greedy decoding on this MoE model is not bit-stable between the two
paths; the Qwen models were. Numbers are one run each, not averaged.

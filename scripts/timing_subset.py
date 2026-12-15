"""Laptop timing subset: first-round generation for 10 tasks, one request at a time, on the Mac with MLX.

  TREE=h scripts/indocker.sh python3 scripts/timing_subset.py prompts work/timing_prompts.jsonl   # needs the kernel tree
  .venv/bin/python scripts/timing_subset.py run work/timing_prompts.jsonl results/timing_subset.jsonl

Tasks: the first 5 build-breaking and first 5 build-compatible tasks in tasks/confirmed.jsonl. Prompts are exactly the
harness's first-round messages; decoding is greedy with max 2048 tokens, as in the main runs. Each output is compared
with the main run's first-round output, so the timing is of the same work. Timing only: correctness is not re-scored.
"""
import json, platform, subprocess, sys, time
from pathlib import Path

MODELS = [  # name, repo, chat-template kwargs (as in the main runs)
    ("qwen25c-7b", "mlx-community/Qwen2.5-Coder-7B-Instruct-4bit", {}),
    ("qwen25c-14b", "mlx-community/Qwen2.5-Coder-14B-Instruct-4bit", {}),
    ("glm47flash", "mlx-community/GLM-4.7-Flash-4bit", {"enable_thinking": False}),
]


def pick():
    tasks = [json.loads(l) for l in open("tasks/confirmed.jsonl")]
    out = []
    for label in ("build-breaking", "build-compatible"):
        out += [t for t in tasks if t["label"] == label][:5]
    return out


def prompts(out):
    sys.path.insert(0, ".")
    from harness import context
    with open(out, "w") as f:
        for t in pick():
            f.write(json.dumps(dict(id=t["id"], label=t["label"], messages=context.build(t)["messages"])) + "\n")


def sh(*cmd):
    return subprocess.run(cmd, capture_output=True, text=True).stdout.strip()


def run(prompts_file, out):
    import mlx.core as mx, mlx_lm
    from mlx_lm import load, stream_generate
    ps = [json.loads(l) for l in open(prompts_file)]
    hub = Path.home() / ".cache/huggingface/hub"
    rows = []
    for name, repo, kw in MODELS:
        rev = json.load(open(f"runs/mac-{name}/meta.json"))["revision"]
        model, tok = load(str(hub / f"models--{repo.replace('/', '--')}" / "snapshots" / rev))
        first = {}
        for l in open(f"runs/mac-{name}/results.jsonl"):
            r = json.loads(l)
            first[r["id"]] = r["rounds"][0]["output"]
        for _ in stream_generate(model, tok, "Say hi.", max_tokens=8):  # warm-up, not timed
            pass
        for p in ps:
            prompt = tok.apply_chat_template(p["messages"], add_generation_prompt=True, tokenize=False, **kw)
            mx.reset_peak_memory()
            t0 = time.perf_counter(); ttft = None; text = ""; last = None
            for resp in stream_generate(model, tok, prompt, max_tokens=2048):
                if ttft is None:
                    ttft = time.perf_counter() - t0
                text += resp.text; last = resp
            wall = time.perf_counter() - t0
            row = dict(model=name, revision=rev, id=p["id"], label=p["label"], prompt_tokens=last.prompt_tokens,
                       gen_tokens=last.generation_tokens, prompt_tps=round(last.prompt_tps, 1),
                       gen_tps=round(last.generation_tps, 1), ttft_s=round(ttft, 3), wall_s=round(wall, 2),
                       peak_mem_gb=round(last.peak_memory, 2), finish=last.finish_reason,
                       same_as_main_run=text.strip() == first.get(p["id"], "").strip())
            rows.append(row); print(json.dumps(row), flush=True)
        del model; mx.clear_cache()
    meta = dict(date=time.strftime("%Y-%m-%dT%H:%M:%S"), chip=sh("sysctl", "-n", "machdep.cpu.brand_string"),
                mem_gb=int(sh("sysctl", "-n", "hw.memsize")) // 2**30, macos=platform.mac_ver()[0],
                mlx=mx.__version__, mlx_lm=mlx_lm.__version__, power=sh("pmset", "-g", "batt").splitlines()[0],
                decoding="greedy, max 2048 tokens, one request at a time, first round only")
    with open(out, "w") as f:
        f.write(json.dumps(dict(meta=meta)) + "\n")
        for r in rows:
            f.write(json.dumps(r) + "\n")


if __name__ == "__main__":
    {"prompts": prompts, "run": run}[sys.argv[1]](*sys.argv[2:])

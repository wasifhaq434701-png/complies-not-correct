"""Agent harness: Direct generation + up to N compile-feedback rounds, batched per round.

  python -m harness.run --tasks tasks.jsonl --out runs/NAME --backend vllm   --model Qwen/... [--revision SHA]
  python -m harness.run --tasks tasks.jsonl --out runs/NAME --backend openai --model NAME --base-url URL

Writes runs/NAME/meta.json (platform, GPU, model, revision hash, date) and results.jsonl (one line per task:
every round's raw output, edit errors, compile result, and the final unified diff vs the old file).
"""
import argparse, datetime, difflib, json, os, platform, re, subprocess, time
from pathlib import Path
from . import context, edits, kbuild

FEEDBACK_ERR_LINES = 40
THINK = re.compile(r"<think>.*?</think>", re.S)


def vllm_backend(a):
    from vllm import LLM, SamplingParams
    kw = dict(dtype="float16", tensor_parallel_size=a.tp, max_model_len=a.max_len, gpu_memory_utilization=0.9,
              seed=0)  # T4: no bf16
    if a.revision:
        kw["revision"] = a.revision
    llm = LLM(a.model, **kw)
    sp = SamplingParams(temperature=0, max_tokens=a.max_tokens)

    def gen(convs):
        outs = llm.chat(convs, sp, use_tqdm=False, chat_template_kwargs=a.chat_template_kwargs)
        return [(o.outputs[0].text, len(o.outputs[0].token_ids)) for o in outs]
    return gen


def openai_backend(a):
    import requests
    key = os.environ.get("API_KEY", "none")

    def gen(convs):
        res = []
        for c in convs:
            deadline = time.time() + a.patience
            for attempt in range(10**6):
                r = requests.post(f"{a.base_url}/chat/completions", timeout=600,
                                  headers={"Authorization": f"Bearer {key}"},
                                  json=dict(model=a.model, messages=c, temperature=0, max_tokens=a.max_tokens,
                                            **({"chat_template_kwargs": a.chat_template_kwargs}
                                               if a.chat_template_kwargs else {})))
                if r.status_code != 429 or time.time() > deadline:
                    break
                time.sleep(min(20 * (attempt + 1), 600))  # rate limits / usage limits; back off
            r.raise_for_status()
            j = r.json()
            res.append((j["choices"][0]["message"]["content"], j.get("usage", {}).get("completion_tokens")))
            time.sleep(a.sleep)
        return res
    return gen


def meta(a):
    m = dict(date=datetime.datetime.now().isoformat(timespec="seconds"), backend=a.backend, model=a.model,
             revision=a.revision, platform=platform.platform(), host=platform.node(), rounds=a.rounds,
             max_tokens=a.max_tokens, temperature=0,
             chat_template_kwargs=a.chat_template_kwargs)
    gpu = subprocess.run("nvidia-smi --query-gpu=name --format=csv,noheader", shell=True, capture_output=True, text=True)
    m["gpu"] = gpu.stdout.strip().replace("\n", " + ") or None
    if a.backend == "vllm":
        import vllm
        from huggingface_hub import HfApi
        m["vllm"] = vllm.__version__
        m["model_sha"] = HfApi().model_info(a.model, revision=a.revision).sha
    return m


def diff(old, new, path):
    return "".join(difflib.unified_diff(old.splitlines(True), new.splitlines(True), f"a/{path}", f"b/{path}"))


def feedback(edit_errors, comp):
    if edit_errors:
        return ("Your edits could not be applied:\n" + "\n".join(edit_errors) +
                ("\nDo not answer with a diff." if edit_errors == ["no SEARCH/REPLACE blocks found"] else "") +
                "\nResend all edits as SEARCH/REPLACE blocks against the ORIGINAL file shown above.")
    errs = [l for l in comp["log"].split("\n") if "error" in l or "note:" in l][:FEEDBACK_ERR_LINES]
    return ("The patched driver does not compile. Compiler output:\n```\n" + "\n".join(errs) +
            "\n```\nResend all edits as SEARCH/REPLACE blocks against the ORIGINAL file shown above.")


def main():
    kbuild.lock()
    ap = argparse.ArgumentParser()
    ap.add_argument("--tasks", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--backend", choices=["vllm", "openai"], required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--revision")
    ap.add_argument("--base-url")
    ap.add_argument("--rounds", type=int, default=3, help="feedback rounds after the first attempt")
    ap.add_argument("--max-tokens", type=int, default=2048)
    ap.add_argument("--max-len", type=int, default=16384)
    ap.add_argument("--tp", type=int, default=2)
    ap.add_argument("--sleep", type=float, default=0, help="seconds between API calls")
    ap.add_argument("--patience", type=float, default=420, help="seconds to keep retrying HTTP 429")
    ap.add_argument("--limit", type=int)
    ap.add_argument("--chat-template-kwargs", type=json.loads, default=None,
                    help='e.g. \'{"enable_thinking": false}\' for Qwen3')
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    tasks = [json.loads(l) for l in open(a.tasks)][:a.limit]
    gen = (vllm_backend if a.backend == "vllm" else openai_backend)(a)
    m = meta(a); m["tasks"] = len(tasks)
    (out / "meta.json").write_text(json.dumps(m, indent=1))

    state = {}
    for t in tasks:
        c = context.build(t)
        state[t["id"]] = dict(task=t, ctx=c, convo=list(c["messages"]), rounds=[], done=False)
    for r in range(a.rounds + 1):
        pending = [s for s in state.values() if not s["done"]]
        if not pending:
            break
        t0 = time.time()
        outs = gen([s["convo"] for s in pending])
        gen_s = time.time() - t0
        for s, (text, ntok) in zip(pending, outs):
            t, c = s["task"], s["ctx"]
            answer = THINK.sub("", text)  # reasoning text may quote code; only the answer is applied
            fuzzy = []
            blocks = edits.parse(answer)
            new, errs = edits.apply(c["old"], blocks, fuzzy)
            if not blocks:
                errs = ["no SEARCH/REPLACE blocks found"]
            t1 = time.time()
            comp = None
            if not errs:
                comp = kbuild.compile_files(t["commit"], {c["path"]: new})[c["path"]]
            rec = dict(round=r, output=text, tokens=ntok, gen_batch_s=round(gen_s, 1), batch=len(pending),
                       edit_format=edits.edit_format(answer), edit_errors=errs, fuzzy_blocks=fuzzy, compile_ok=bool(comp and comp["ok"]),
                       compile_warnings=comp and comp["warnings"], compile_s=round(time.time() - t1, 1),
                       patch=diff(c["old"], new, c["path"]) if not errs else None)
            s["rounds"].append(rec)
            if rec["compile_ok"]:
                s["done"] = True
            else:
                s["convo"] += [{"role": "assistant", "content": text},
                               {"role": "user", "content": feedback(errs, comp)}]
        print(f"round {r}: {len(pending)} tasks, gen {gen_s:.0f}s, "
              f"{sum(s['done'] for s in state.values())}/{len(state)} compile", flush=True)

    with open(out / "results.jsonl", "w") as f:
        for s in state.values():
            last = s["rounds"][-1]
            f.write(json.dumps(dict(
                id=s["task"]["id"], commit=s["task"]["commit"], path=s["ctx"]["path"],
                context_mode=s["ctx"]["context_mode"], context_covers_fix=s["ctx"]["context_covers_fix"],
                compiled=s["done"], rounds_used=len(s["rounds"]),
                final_patch=next((x["patch"] for x in reversed(s["rounds"]) if x["patch"] is not None), None),
                final_compiles=last["compile_ok"], rounds=s["rounds"])) + "\n")


if __name__ == "__main__":
    main()

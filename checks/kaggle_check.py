# Kaggle compute check (milestone 1). Paste into a Kaggle notebook cell by cell (cells split on "# %%"),
# with Accelerator = "GPU T4 x2" and Internet = on. Copy the printed RESULT lines back into
# notes/compute_checks.md. Also note from Settings -> Account: weekly GPU quota left, session limit.

# %% 1. Hardware
import subprocess, time, os, shutil
def sh(cmd):
    t = time.time(); r = subprocess.run(cmd, shell=True, capture_output=True, text=True)
    print(f"$ {cmd}\n{(r.stdout + r.stderr)[-2000:]}\n[{time.time() - t:.0f}s, rc={r.returncode}]"); return r
sh("nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv")
sh("nproc; free -g | head -2; df -h /kaggle/working /tmp | tail -2; uname -r; cat /etc/os-release | head -2")

# %% 2. Kernel build tools: does apt work, and how fast is a module build on this CPU?
r = sh("curl -sS -m 10 -o /dev/null -w '%{http_code}' https://pypi.org/")
assert r.returncode == 0, "No internet: turn on Session options -> Internet (needs a phone-verified account), then rerun"
sh("apt-get update -q > /tmp/apt-update.log 2>&1 || sudo apt-get update -q")
r = sh("apt-get install -y -q flex bison libelf-dev bc libssl-dev > /tmp/apt.log 2>&1 || sudo apt-get install -y -q flex bison libelf-dev bc libssl-dev")
print("RESULT apt:", "ok" if r.returncode == 0 else "FAILED")
sh("cd /tmp && rm -rf linux && (git clone -q --depth 1 --branch v7.2 https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git || git clone -q --depth 1 --branch v7.2 https://github.com/torvalds/linux.git)")
t = time.time()
sh("cd /tmp/linux && make -s defconfig && ./scripts/config -m E1000 && make -s olddefconfig && make -s -j$(nproc) modules_prepare")
print(f"RESULT modules_prepare: {time.time() - t:.0f}s")
t = time.time()
# Single-object compile, as the harness does (no link/modpost: that needs a full vmlinux build).
r = sh("cd /tmp/linux && make -s -j$(nproc) drivers/net/ethernet/intel/e1000/e1000_main.o")
print(f"RESULT module build (e1000): {'ok' if r.returncode == 0 else 'FAILED'} {time.time() - t:.0f}s")

# %% 3. vLLM on 2xT4 with an AWQ coder model (T4 = compute 7.5, no bf16 -> float16)
r = sh("pip install -q vllm 2>&1 | tail -3; python -c 'import vllm; print(vllm.__version__)'")
MODEL = "Qwen/Qwen2.5-Coder-7B-Instruct-AWQ"  # swap for the 14B/32B AWQ to test the bigger sizes
from vllm import LLM, SamplingParams
t = time.time()
llm = LLM(MODEL, quantization="awq", dtype="float16", tensor_parallel_size=2, max_model_len=8192, gpu_memory_utilization=0.9)
print(f"RESULT vllm load {MODEL}: {time.time() - t:.0f}s")
prompts = ["Write a Linux kernel platform_driver skeleton in C with probe and remove callbacks."] * 8
t = time.time()
outs = llm.generate(prompts, SamplingParams(temperature=0, max_tokens=512))
toks = sum(len(o.outputs[0].token_ids) for o in outs)
print(f"RESULT vllm batch of 8: {toks} tokens in {time.time() - t:.0f}s = {toks / (time.time() - t):.0f} tok/s")
print(outs[0].outputs[0].text[:600])

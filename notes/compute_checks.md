# Compute checks (milestone 1)

Every number here was measured, with date and platform. Free tiers change without notice: re-check before relying on them.

## Mac (M4 Max, Docker Desktop 29.6.2, 14 CPUs / 8 GB given to Docker)

Image `mgrip-ladder` (`docker/Dockerfile`): Debian trixie arm64; cross-gcc x86_64 14.2, QEMU 10.0.13, Coccinelle 1.3, sparse 0.6.4.
Design: cross-build **x86_64** (same arch as Kaggle, so compile results agree); QEMU runs x86_64 under TCG (no KVM on a Mac).
Trees live in Docker volume `mgrip-trees` (ext4), because the kernel has file names that differ only by case and APFS is case-insensitive.

Script: `checks/mac_boot_check.sh <tag>`.

**8 Dec 2026, kernel v7.3, x86_64_defconfig + kvm_guest.config + KASAN (generic, inline), e1000=m: ALL OK.**

| Step | Result |
|---|---|
| Full kernel + modules build, cold ccache | 174 s |
| Same, warm ccache (incremental) | 25 s |
| One-module rebuild (`make M=drivers/net/ethernet/intel/e1000`) | 1–2 s |
| QEMU TCG boot → insmod e1000 → checks → poweroff | **10 s** |
| e1000 probe on emulated NIC | eth0 present |
| KASAN initialised | yes |
| KASAN after loading e1000 | clean |
| **Negative control** (`checks/kasan_oob/`: deliberate 1-byte heap OOB write) | KASAN reported `slab-out-of-bounds` ✔ |

Bug hit on the way: feeding the in-container script to `bash -s` over stdin lets a child process eat the rest of the script, and the run exits 0 silently. Fixed by mounting the script as a file (`checks/mac_boot_inner.sh`).

Meaning for the plan: the ladder's boot rung costs ~10 s per patch on the Mac, so the Actions/KVM path is **not needed for speed**. That check is now optional (cut-list item 2).

## Kaggle (2×T4)

Script: `checks/kaggle_check.py` (run by the user: needs their account).

- Hardware (8 Dec 2026, GPU T4 x2 session): 2× Tesla T4 15360 MiB, driver 580.178.04; 4 CPUs, 31 GB RAM, 20 GB /kaggle/working; Ubuntu 24.04.4, host kernel 6.18.55+. Only 4 CPUs, so compile feedback will be slower than on the Mac.
- Internet: off by default. The first runs failed on DNS ("Temporary failure resolving"); it has to be switched on per notebook.
- Weekly GPU quota / session limit (from account settings): **not checked yet**
- apt-get of flex/bison/libelf-dev/bc: **ok** (update 6 s, install 16 s)
- Shallow clone of v7.2 from git.kernel.org: **ok**, 72 s
- defconfig + modules_prepare: **ok**, 27 s
- One module: `M=... modules` compiled but failed at modpost (no Module.symvers without a full build). That was a bug in the check, not the platform: the harness compiles single objects and never links. Single-object time: **not checked yet**
- vLLM + Qwen2.5-Coder-7B-Instruct-AWQ, tp=2, float16 on 2×T4: **ok** (9 Dec 2026). Batch of 8 prompts, 512 max tokens: 2344 tokens in 6 s = **394 tok/s**. Output is sensible kernel C. Load time and vLLM version were not copied back.
  - Estimate: 50 tasks × 4 rounds × ~1k tokens ≈ 200k tokens ≈ 10 min of generation per 7B model, so **the 4-CPU compile loop, not the GPU, is the bottleneck**.

## GitHub Actions KVM

Workflow: `checks/kvm_check.yml` (needs a repo; **not created**, waiting for the user's OK).

- /dev/kvm on ubuntu-latest: **not checked yet**

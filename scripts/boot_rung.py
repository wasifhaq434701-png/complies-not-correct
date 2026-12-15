#!/usr/bin/env python3
"""Rung 5: boot the patched driver in QEMU (TCG) on a KASAN kernel, load it against an emulated device,
use it a little, unload it, and look for kernel errors.
  TREE=b scripts/indocker.sh python3 scripts/boot_rung.py tasks/confirmed.jsonl runs/mac-A runs/mac-B ...
Variants per task: the old file (control: the old interface still works), the reference (control: must
pass), and every compiled model patch whose machine code differs from the reference. Writes work/boot/results.jsonl.
"""
import json, os, re, shutil, subprocess, sys, time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from harness import kbuild
from run_ladder import patched

VIRTIO_GPU = dict(module="virtio-gpu", cfg=["-e", "DRM", "-m", "DRM_VIRTIO_GPU", "-e", "DRM_FBDEV_EMULATION",
                                            "-e", "VIRTIO_PCI", "-e", "VIRTIO_MENU", "-e", "FB", "-e", "FRAMEBUFFER_CONSOLE"],
                  qemu=["-vga", "none", "-device", "virtio-gpu-pci"],
                  # -nographic leaves the connector disconnected, so no fbdev modeset; force it on
                  append="video=Virtual-1:1024x768@60e",
                  # probing does a first modeset through the fbdev client; reading fb0 and a second modeset via blank
                  use="test -e /dev/fb0 && echo LADDER probed; cat /dev/fb0 > /dev/null 2>&1; "
                      "echo 1 > /sys/class/graphics/fb0/blank; echo 0 > /sys/class/graphics/fb0/blank")
BOOT = {
    "175884ecde69": VIRTIO_GPU,
    "5cc831ae0fec": VIRTIO_GPU,
    "8d09d03108d2": dict(module="snd-intel8x0", cfg=["-e", "SOUND", "-e", "SND", "-e", "SND_PCI", "-m", "SND_INTEL8X0"],
                         qemu=["-audiodev", "none,id=a0", "-device", "AC97,audiodev=a0"],
                         use="grep -q ICH /proc/asound/cards && echo LADDER probed; cat /proc/asound/cards"),
}
BAD = re.compile(r"BUG: |WARNING: |Oops|general protection|KASAN|Call Trace|refcount_t:|list_(add|del) corruption")
OUTDIR = "work/boot"


def sh(cmd, **kw):
    return subprocess.run(cmd, shell=True, capture_output=True, text=True, **kw)


def make(*targets):
    r = kbuild.run(kbuild.MAKE + list(targets))
    if r.returncode:
        raise RuntimeError(f"make {targets} failed: {r.stderr[-2000:]}")


def build_kernel(sha, spec):
    # Clean O= dir per commit: git archive stamps files with the commit time, older than objects left from the
    # previous commit, so make would reuse them (seen: stale modules, and a link error from another commit's object).
    sh(f"rm -rf {kbuild.SRC} {kbuild.OUT}"); os.makedirs(kbuild.SRC); os.makedirs(kbuild.OUT)
    sh(f"git -C {kbuild.REPO} archive {sha} | tar -x -C {kbuild.SRC}", check=True)
    make("x86_64_defconfig", "kvm_guest.config")
    cfg = ["-e", "KASAN", "-e", "KASAN_GENERIC", "-e", "KASAN_INLINE", "-d", "DEBUG_INFO", "-e", "DEBUG_INFO_NONE",
           "-e", "BLK_DEV_INITRD", "-e", "DEVTMPFS", "-e", "DEVTMPFS_MOUNT", "-e", "MODULES", "-e", "MODULE_UNLOAD",
           "-d", "WERROR"] + spec["cfg"]
    subprocess.run([f"{kbuild.SRC}/scripts/config", "--file", f"{kbuild.OUT}/.config"] + cfg, check=True)
    make("olddefconfig")
    conf = open(f"{kbuild.OUT}/.config").read()
    for flag, name in zip(spec["cfg"][::2], spec["cfg"][1::2]):  # olddefconfig silently drops unmet options
        want = {"-e": "y", "-m": "m"}[flag]
        if f"CONFIG_{name}={want}" not in conf and not (want == "y" and f"CONFIG_{name}=m" in conf):
            raise RuntimeError(f"CONFIG_{name}={want} did not stick")
    make("bzImage", "modules")


def install(path, module):
    """Rebuild the module from the file now in the tree, install it into a fresh initramfs; returns the .ko hash."""
    I = "/tmp/initramfs"; sh(f"rm -rf {I}"); os.makedirs(f"{I}/bin")
    for d in ("proc", "sys", "dev"):
        os.makedirs(f"{I}/{d}")
    # Delete the object so make cannot reuse it: an earlier run booted a stale module (two identical patches,
    # different results). The .ko hash in each result lets identical sources be checked for identical modules.
    for f in (f"{kbuild.OUT}/{path[:-2]}.o",):
        if os.path.exists(f):
            os.remove(f)
    # Two separate makes: in one parallel "make modules modules_install" the install did not wait for the rebuild,
    # so every boot got the previous variant's module (found by the .ko hashes; all labels were shifted by one).
    make("modules")
    make("modules_install", f"INSTALL_MOD_PATH={I}", "INSTALL_MOD_STRIP=1")
    return sh(f"find {I}/lib/modules -name '{module}.ko*' -exec sha256sum {{}} +").stdout.split()[0][:16]


def boot(spec, tag):
    """Boot the prepared initramfs, return the verdict."""
    I = "/tmp/initramfs"
    shutil.copy("/bin/busybox", f"{I}/bin/busybox")
    m = spec["module"]
    open(f"{I}/init", "w").write(f"""#!/bin/busybox sh
/bin/busybox --install -s /bin
mount -t proc p /proc; mount -t sysfs s /sys; mount -t devtmpfs d /dev
echo LADDER-MODULE-START > /dev/kmsg
modprobe {m} && echo LADDER modprobe ok || echo LADDER modprobe FAILED
sleep 3
{spec['use']}
sleep 1
modprobe -r {m} && echo LADDER unload ok || echo LADDER unload FAILED
sleep 1
echo LADDER dmesg-begin; dmesg; echo LADDER dmesg-end
poweroff -f
""")
    os.chmod(f"{I}/init", 0o755)
    sh(f"cd {I} && find . | cpio -o -H newc 2>/dev/null | gzip > /tmp/initramfs.gz", check=True)
    t0 = time.time()
    r = sh("timeout 180 qemu-system-x86_64 -accel tcg -cpu max -m 2G -smp 4 -nographic -no-reboot "
           f"-kernel {kbuild.OUT}/arch/x86/boot/bzImage -initrd /tmp/initramfs.gz {' '.join(spec['qemu'])} "
           f"-append 'console=ttyS0 panic=-1 oops=panic loglevel=4 {spec.get('append', '')}'")
    log = r.stdout + r.stderr
    open(f"{OUTDIR}/{tag}.log", "w").write(log)
    dmesg = log.split("LADDER dmesg-begin")[-1].split("LADDER dmesg-end")[0] if "LADDER dmesg-begin" in log else log
    # Only errors after the module starts loading count; earlier ones are the kernel under TCG, not the patch
    # (seen once: a KASAN wild-memory-access in identify_cpu at 0.58 s, before any module).
    before, _, after = dmesg.partition("LADDER-MODULE-START")
    bad = sorted({x.group(0) for x in BAD.finditer(after if _ else dmesg)})
    early = sorted({x.group(0) for x in BAD.finditer(before)}) if _ else []
    res = dict(modprobe="LADDER modprobe ok" in log, probed="LADDER probed" in log, unload="LADDER unload ok" in log,
               finished="LADDER dmesg-end" in log, errors=bad, early_errors=early, boot_s=round(time.time() - t0))
    res["pass"] = all(res[k] for k in ("modprobe", "probed", "unload", "finished")) and not bad
    return res


def main():
    tasks = {t["id"]: t for t in map(json.loads, open(sys.argv[1]))}
    runs = sys.argv[2:]
    os.makedirs(OUTDIR, exist_ok=True)
    kbuild.lock()
    out = open(f"{OUTDIR}/results.jsonl", "a")
    for tid, spec in BOOT.items():
        t = tasks[tid]; sha, path = t["commit"], t["files"][0]
        old, ref = kbuild.git_show(f"{sha}^:{path}"), kbuild.git_show(f"{sha}:{path}")
        variants = [("old", old), ("reference", ref)]
        for run in runs:
            model = os.path.basename(run.rstrip("/")).removeprefix("mac-").removeprefix("api-")
            lad = {x["id"]: x for x in map(json.loads, open(f"{run}/ladder.jsonl"))}.get(tid, {})
            if lad.get("compiles") and not lad.get("reference_object"):
                r = {x["id"]: x for x in map(json.loads, open(f"{run}/results.jsonl"))}[tid]
                final = next((x["patch"] for x in reversed(r["rounds"]) if x["patch"] is not None), None)
                variants.append((model, patched(old, final)))
        t0 = time.time()
        build_kernel(sha, spec)
        print(f"{tid}: kernel built in {time.time() - t0:.0f}s, {len(variants)} variants", flush=True)
        seen = {}
        for name, text in variants:
            kbuild.write_file(path, text)
            ko = install(path, spec["module"])
            # different source, same module is fine only if the change has no effect on code; flag it for a look
            same = [n for n, (tx, k) in seen.items() if k == ko and tx != text]
            seen[name] = (text, ko)
            if same:
                print(f"  note: {name} builds the same module as {same}", flush=True)
            for rep in (1, 2):  # twice: a pass/fail split would mean a race, not the patch
                res = boot(spec, f"{tid}_{name}_{rep}")
                res.update(task=tid, variant=name, module=spec["module"], ko_sha=ko, rep=rep)
                out.write(json.dumps(res) + "\n"); out.flush()
                print(f"  {name:12} #{rep} {'PASS' if res['pass'] else 'FAIL'} ko={ko} {res['errors']} {res['boot_s']}s", flush=True)
        kbuild.write_file(path, ref)


if __name__ == "__main__":
    main()

"""Kernel tree + single-object compile, shared by the labeller, the harness and the ladder.

Env (defaults are the mgrip-ladder Docker image; on Kaggle set KCC=gcc and the paths):
  KREPO  git repo with the kernel history      (/repo)
  KSRC   where a tree is extracted             (/trees/task-src)
  KOUT   O= build directory                    (/trees/task-build)
  KCC    compiler                              (ccache x86_64-linux-gnu-gcc)
"""
import fcntl, os, re, subprocess

REPO = os.environ.get("KREPO", "/repo")
SRC = os.environ.get("KSRC", "/trees/task-src")
OUT = os.environ.get("KOUT", "/trees/task-build")
CC = os.environ.get("KCC", "ccache x86_64-linux-gnu-gcc")
MAKE = ["make", "-s", "-C", SRC, f"O={OUT}", f"CC={CC}", f"-j{os.cpu_count()}"]
OBJCOPY = "objcopy"
if "x86_64-linux-gnu" in CC:
    MAKE += ["ARCH=x86_64", "CROSS_COMPILE=x86_64-linux-gnu-"]
    OBJCOPY = "x86_64-linux-gnu-objcopy"
WARN = re.compile(r"\bwarning:")
_prepared = None
_lock = None


def lock():
    """Hold an exclusive lock on this tree for the life of the process: two runs on one tree corrupt each other."""
    global _lock
    os.makedirs(os.path.dirname(SRC), exist_ok=True)
    _lock = open(SRC + ".lock", "w")
    try:
        fcntl.flock(_lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise SystemExit(f"another run is using {SRC}; set KSRC/KOUT to other paths")


def run(cmd, **kw):
    return subprocess.run(cmd, capture_output=True, text=True, **kw)


def git_show(rev_path):
    """File content at rev ('sha:path'), or None if it does not exist there."""
    r = run(["git", "-C", REPO, "show", rev_path])
    return r.stdout if r.returncode == 0 else None


def prepare(sha):
    """Extract the tree at sha and configure it (x86_64 allmodconfig, WERROR and sanitizers off)."""
    global _prepared
    if _prepared == sha:  # files written since then are restored by the caller via write_file
        return
    run(["rm", "-rf", SRC]); os.makedirs(SRC)
    subprocess.run(f"git -C {REPO} archive {sha} | tar -x -C {SRC}", shell=True, check=True)
    os.makedirs(OUT, exist_ok=True)
    r = _configure()
    if r.returncode:  # stale objects/config from another commit (seen: objtool link errors): start clean once
        run(["rm", "-rf", OUT]); os.makedirs(OUT)
        r = _configure()
    if r.returncode:
        raise RuntimeError("modules_prepare failed: " + r.stderr[-1500:])
    _prepared = sha


def _configure():
    """allmodconfig, sanitizers/WERROR off, modules_prepare. Returns the last make result."""
    r = run(MAKE + ["allmodconfig"])
    if r.returncode:
        return r
    _quiet_config()
    return run(MAKE + ["modules_prepare"])


def _quiet_config():
    run([f"{SRC}/scripts/config", "--file", f"{OUT}/.config", "-d", "WERROR", "-d", "KASAN", "-d", "KCSAN",
         "-d", "GCOV_KERNEL", "-d", "KCOV", "-d", "UBSAN"], check=True)
    run(MAKE + ["olddefconfig"], check=True)


def write_file(path, text):
    """Write text into the prepared tree; None deletes the file."""
    full = f"{SRC}/{path}"
    if text is None:
        if os.path.exists(full):
            os.remove(full)
    else:
        open(full, "w").write(text)


def compile_obj(cfile, extra=()):
    """extra: make args, e.g. ("C=2",) to also run sparse on the file."""
    obj = cfile[:-2] + ".o"
    if os.path.exists(f"{OUT}/{obj}"):
        os.remove(f"{OUT}/{obj}")
    r = run(MAKE + list(extra) + [obj])
    built = os.path.exists(f"{OUT}/{obj}")
    return dict(ok=r.returncode == 0 and built, built=built, rc=r.returncode,
                warnings=len(WARN.findall(r.stderr)), log=r.stderr[-3000:])


def compile_files(sha, files, extra=(), keep=None):
    """files: {path: text or None}. Compile every .c among them on the tree at sha, then restore.
    keep: a directory; each built object is saved there, debug info stripped (res[path]["obj"])."""
    prepare(sha)
    for p, text in files.items():
        write_file(p, text)
    res = {p: compile_obj(p, extra) for p, text in files.items() if p.endswith(".c") and text is not None}
    for p, r in res.items():
        if keep and r["built"]:
            r["obj"] = os.path.join(keep, os.path.basename(p)[:-2] + ".o")
            run([OBJCOPY, "--strip-debug", "-R", ".comment", "-R", ".note.gnu.build-id", f"{OUT}/{p[:-2]}.o", r["obj"]])
    for p in files:  # restore the reference state so the prepared tree can be reused
        write_file(p, git_show(f"{sha}:{p}"))
    return res

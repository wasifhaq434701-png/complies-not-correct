"""The verification ladder. Every rung is deterministic; no model grades anything.

  1 applies      the edits applied (new text exists)
  2 compiles     the driver object compiles on the tree at the task commit
  3 static       checkpatch on the patch and sparse+gcc warnings on the file: no worse than the reference
  4 migration    the interface change was made: Coccinelle rule for this interface change if we wrote
                 one (harness/cocci/<interface12>.cocci), else an API-identifier check (recorded as such)
  5 boot         QEMU + KASAN on the emulated-device subset (separate script, not here)
  6 reference    strict: same token sequence as the developer's file (comments and whitespace ignored);
                 object: same machine code as the developer's file (stripped .o bytes equal)

Controls (scripts/ladder_controls.py): the reference must pass every rung; the do-nothing patch
(old file unchanged) must fail rung 4 or 6.
"""
import os, re, subprocess, tempfile
from . import context, kbuild

TOKEN = re.compile(r'[A-Za-z_]\w*|\d[\w.]*|"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|\S')
COMMENT = re.compile(r"/\*.*?\*/|//[^\n]*", re.S)
IDENT = re.compile(r"\b[A-Za-z_][A-Za-z0-9_]{3,}\b")
COCCI_DIR = os.path.join(os.path.dirname(__file__), "cocci")


def tokens(src):
    return TOKEN.findall(COMMENT.sub(" ", src))


def udiff(old, new, path):
    import difflib
    return "".join(difflib.unified_diff(old.splitlines(True), new.splitlines(True), f"a/{path}", f"b/{path}"))


def checkpatch(patch):
    """(errors, warnings) checkpatch reports on a patch's added lines. Needs a prepared tree."""
    if not patch:
        return 0, 0
    r = subprocess.run(["perl", f"{kbuild.SRC}/scripts/checkpatch.pl", "--no-tree", "--no-signoff", "-q",
                        "--terse", "-"], input=patch, capture_output=True, text=True)
    return r.stdout.count(": ERROR:"), r.stdout.count(": WARNING:")


def warnings(sha, path, text):
    """gcc + sparse warning count for the file (make C=2)."""
    return kbuild.compile_files(sha, {path: text}, ("C=2",))[path]["warnings"]


def api_check(task, old, ref, new):
    """Fallback migration rung: identifiers the reference removed must be gone, the ones it added present,
    restricted to identifiers of the interface change (its include/ diff), else to the mined API pair."""
    icommit = task.get("interface_commit") or task["commit"]
    _, idiff = context.interface_text(icommit)
    iface = set(IDENT.findall(idiff))
    o, r = set(IDENT.findall(COMMENT.sub(" ", old))), set(IDENT.findall(COMMENT.sub(" ", ref)))
    gone, added = (o - r) & iface, (r - o) & iface
    if not gone and not added:
        gone = {x for x in task.get("old_api", "").split(",") if x in o - r}
        added = {x for x in task.get("new_api", "").split(",") if x in r - o}
    n = set(IDENT.findall(COMMENT.sub(" ", new)))
    ok = not (gone & n) and added <= n
    return dict(ok=ok, method="api-identifiers", must_remove=sorted(gone), must_add=sorted(added),
                still_there=sorted(gone & n), missing=sorted(added - n), checkable=bool(gone or added))


def cocci_check(rule, path, new):
    """A rule reports (prints) any remaining old-interface usage; no output = migrated."""
    with tempfile.NamedTemporaryFile("w", suffix=".c", delete=False) as f:
        f.write(new)
    r = subprocess.run(["spatch", "--very-quiet", "--sp-file", rule, f.name], capture_output=True, text=True)
    os.unlink(f.name)
    return dict(ok=r.returncode == 0 and not r.stdout.strip(), method="coccinelle", report=r.stdout[-1500:])


def climb(task, new, ref_cache={}):
    """Run rungs 1-4 and 6 for one candidate file text (None = edits did not apply)."""
    sha, path = task["commit"], task["files"][0]
    old = kbuild.git_show(f"{sha}^:{path}") or ""
    ref = kbuild.git_show(f"{sha}:{path}") or ""
    res = dict(applies=new is not None)
    if new is None:
        return res
    comp = kbuild.compile_files(sha, {path: new})[path]
    res["compiles"] = comp["ok"]
    if not comp["ok"]:
        res["compile_log"] = comp["log"][-1500:]
        return res
    if sha not in ref_cache:  # the reference's own static counts are the bar
        ref_cache.clear()
        ref_cache[sha] = dict(cp=checkpatch(udiff(old, ref, path)), w=warnings(sha, path, ref),
                              w_old=warnings(sha, path, old))
    rc = ref_cache[sha]
    cp, w = checkpatch(udiff(old, new, path)), warnings(sha, path, new)
    res["static"] = cp[0] <= rc["cp"][0] and cp[1] <= rc["cp"][1] and w <= max(rc["w"], rc["w_old"])
    res["static_detail"] = dict(checkpatch=cp, checkpatch_ref=rc["cp"], warnings=w, warnings_ref=rc["w"],
                                warnings_old=rc["w_old"])
    rule = os.path.join(COCCI_DIR, f"{(task.get('interface_commit') or sha)[:12]}.cocci")
    if tokens(new) == tokens(old):  # code unchanged: never a migration (the reference always changes code)
        res["migration_detail"] = dict(ok=False, method="no-change")
    elif os.path.exists(rule):
        res["migration_detail"] = cocci_check(rule, path, new)
    else:
        res["migration_detail"] = api_check(task, old, ref, new)
    # A check with nothing to check must not pass: None = unchecked (task needs a Coccinelle rule).
    md = res["migration_detail"]
    res["migration"] = md["ok"] if md.get("checkable", True) else None
    res["reference_strict"] = tokens(new) == tokens(ref)
    # Object equivalence: same machine code as the reference (debug info stripped). Sufficient, not necessary:
    # equivalent fixes that shift __LINE__ (WARN/BUG tables) still differ, so this can only undercount.
    # Unchanged code never counts: the reference always changes code, and an object match then only means our
    # config cannot see the difference (hpre: store order matters only under CONFIG_UBSAN_BOUNDS).
    res["reference_object"] = res["reference_strict"] or (tokens(new) != tokens(old) and object_equal(sha, path, new, ref))
    return res


def object_equal(sha, path, a, b):
    with tempfile.TemporaryDirectory() as da, tempfile.TemporaryDirectory() as db:
        oa = kbuild.compile_files(sha, {path: a}, keep=da)[path].get("obj")
        ob = kbuild.compile_files(sha, {path: b}, keep=db)[path].get("obj")
        return bool(oa and ob) and open(oa, "rb").read() == open(ob, "rb").read()

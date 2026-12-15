"""Build the agent's prompt for a task: the interface change + the old driver file (or an excerpt).

No reference leakage: the excerpt is chosen only from identifiers in the interface commit's
include/ diff, never from the developer's fix. We record whether the excerpt covers every hunk
the reference changed ("context_covers_fix"), so tasks the excerpt made unsolvable are reported.
"""
import re
from . import kbuild

IDENT = re.compile(r"\b[A-Za-z_][A-Za-z0-9_]{3,}\b")
COMMON = {"struct", "static", "const", "return", "void", "unsigned", "extern", "inline", "define", "include",
          "ifdef", "ifndef", "endif", "else", "NULL", "bool", "true", "false", "sizeof", "int", "long", "char",
          "linux", "device", "data", "type", "flags", "size", "u8", "u16", "u32", "u64"}
FULL_FILE_MAX = 24_000   # bytes: about 7k tokens
EXCERPT_MAX = 24_000
INTERFACE_MAX = 8_000

SYSTEM = """You are a Linux kernel developer. A kernel interface has changed. Update the given driver so it \
uses the interface correctly after the change. Change only what the interface change requires.

Answer with one or more edit blocks in exactly this format, and nothing else is applied:

<<<<<<< SEARCH
exact lines copied from the current file
=======
the new lines
>>>>>>> REPLACE

Each SEARCH must match the current file exactly and in only one place. Keep blocks small."""


# Repeated at the end of the user turn: small models (Qwen2.5-Coder-7B on Kaggle) otherwise answer with a unified diff.
# A placeholder, not code: with a code example (`ret = old_helper(dev);`) the 7B invented SEARCH lines of that shape.
FORMAT_REMINDER = ("Answer only with SEARCH/REPLACE blocks, not a diff. Copy the SEARCH lines exactly from the driver "
                   "file above. Format:\n\n<<<<<<< SEARCH\n[lines copied exactly from the driver file]\n=======\n"
                   "[the same lines, updated]\n>>>>>>> REPLACE")


def interface_text(sha):
    msg = kbuild.run(["git", "-C", kbuild.REPO, "log", "-1", "--format=%s%n%n%b", sha]).stdout.strip()
    diff = kbuild.run(["git", "-C", kbuild.REPO, "show", "--format=", sha, "--", "include/"]).stdout
    if len(diff) > INTERFACE_MAX:
        diff = diff[:INTERFACE_MAX] + "\n[... interface diff truncated ...]\n"
    return msg, diff


def chunks(text):
    """Split C source into top-level chunks ending at a column-0 '}' or '};' line."""
    out, cur = [], []
    for line in text.split("\n"):
        cur.append(line)
        if line in ("}", "};"):
            out.append("\n".join(cur)); cur = []
    if cur:
        out.append("\n".join(cur))
    return out


def excerpt(text, idents):
    parts, size = [], 0
    includes = "\n".join(l for l in text.split("\n") if l.startswith("#include"))
    for c in chunks(text):
        if set(IDENT.findall(c)) & idents and size + len(c) <= EXCERPT_MAX:
            parts.append(c.strip("\n")); size += len(c)
    return includes + "\n\n/* ... */\n\n" + "\n\n/* ... */\n\n".join(parts)


def changed_old_lines(sha, path):
    """Lines of the old file that the reference fix removes or edits (for the coverage check only)."""
    diff = kbuild.run(["git", "-C", kbuild.REPO, "show", "--format=", "-U0", sha, "--", path]).stdout
    return [l[1:] for l in diff.split("\n") if l.startswith("-") and not l.startswith("---") and l[1:].strip()]


def build(task):
    sha, path = task["commit"], task["files"][0]
    icommit = task.get("interface_commit") or sha
    old = kbuild.git_show(f"{sha}^:{path}") or ""
    msg, idiff = interface_text(icommit)
    idents = {t for l in idiff.split("\n") if l[:1] in "+-" for t in IDENT.findall(l)} - COMMON
    if len(old) <= FULL_FILE_MAX:
        shown, mode = old, "full"
    else:
        shown, mode = excerpt(old, idents), "excerpt"
    covers = all(l in shown for l in changed_old_lines(sha, path))
    user = (f"## Interface change\n\n{msg}\n\n```diff\n{idiff}```\n\n"
            f"## Driver file `{path}` ({'complete' if mode == 'full' else 'excerpt: only parts that may be affected'})\n\n"
            f"```c\n{shown}\n```\n\nUpdate the driver for this interface change. {FORMAT_REMINDER}")
    return dict(messages=[{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}],
                old=old, path=path, context_mode=mode, context_covers_fix=covers)

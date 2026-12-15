"""SEARCH/REPLACE edit blocks (aider-style): parse model output and apply it to a file."""
import re

BLOCK = re.compile(r"<<<<<<< SEARCH\n(.*?)\n?=======\n(.*?)\n?>>>>>>> REPLACE", re.S)


def parse(text):
    """SEARCH/REPLACE blocks; if there are none, unified-diff hunks (some models answer with a diff anyway)."""
    return [(m.group(1), m.group(2)) for m in BLOCK.finditer(text)] or parse_udiff(text)


def edit_format(text):
    return "search_replace" if BLOCK.search(text) else ("udiff" if parse_udiff(text) else None)


def parse_udiff(text):
    """Each @@ hunk -> (context + '-' lines, context + '+' lines). Line numbers are ignored (models invent them);
    the existing whole-line matching locates the hunk. Hunks that change nothing are dropped."""
    blocks, hunk = [], None
    for line in text.split("\n") + ["@@"]:
        if hunk is not None and (line.startswith(("@@", "```", "diff ", "--- a/", "+++ b/", "--- /", "+++ /"))
                                 or (line and line[0] not in " +-")):
            while hunk and hunk[-1] == "":  # blank separator lines after the hunk are not context
                hunk.pop()
            old = [l[1:] for l in hunk if l[:1] in (" ", "-", "")]
            new = [l[1:] for l in hunk if l[:1] in (" ", "+", "")]
            if old != new:
                blocks.append(("\n".join(old), "\n".join(new)))
            hunk = None
        if line.startswith("@@"):
            hunk = []
        elif hunk is not None:
            hunk.append(line)
    return blocks


def _find(text, search, norm=str.rstrip):
    """Whole-line match under `norm`. Returns [(start, end, first_line_index), ...] for every match."""
    want = [norm(l) for l in search.strip("\n").split("\n")]
    lines = text.split("\n")
    offs = [0]
    for l in lines:
        offs.append(offs[-1] + len(l) + 1)
    return [(offs[i], offs[i] + len("\n".join(lines[i:i + len(want)])), i)
            for i in range(len(lines) - len(want) + 1)
            if [norm(l) for l in lines[i:i + len(want)]] == want]


def _squash(line):
    return " ".join(line.split())


def _indent(line):
    return line[:len(line) - len(line.lstrip())]


def _reindent(search, replace, file_first_line):
    """Swap the model's indent prefix (from its first SEARCH line) for the file's, on every REPLACE line."""
    first = next(l for l in search.strip("\n").split("\n") if l.strip())
    theirs, ours = _indent(first), _indent(file_first_line)
    return "\n".join(ours + l[len(theirs):] if l.startswith(theirs) else l for l in replace.split("\n"))


def apply(text, blocks, fuzzy=None):
    """Apply blocks in order. Returns (new_text, errors). A block must match exactly one place.
    Tier 1: exact lines (trailing whitespace ignored). Tier 2: all whitespace runs ignored, REPLACE re-indented
    to the file's indent; each tier-2 match is appended to `fuzzy` (a list) so callers can report it."""
    errors = []
    for n, (search, replace) in enumerate(blocks, 1):
        if not search.strip():
            errors.append(f"block {n}: empty SEARCH")
            continue
        spans = _find(text, search)
        if not spans:
            spans = _find(text, search, _squash)
            if len(spans) == 1:
                replace = _reindent(search, replace, text.split("\n")[spans[0][2]])
                if fuzzy is not None:
                    fuzzy.append(n)
        if len(spans) == 1:
            a, b, _ = spans[0]
            if not replace.strip("\n") and text[b:b + 1] == "\n":
                b += 1  # deleting whole lines: take their newline too
            text = text[:a] + replace.strip("\n") + text[b:]
        else:
            first = search.strip().split("\n")[0][:80]
            errors.append(f"block {n}: SEARCH text {'matches ' + str(len(spans)) + ' places' if spans else 'not found'}"
                          f" (starts: {first!r})")
    return text, errors


if __name__ == "__main__":  # self-check
    src = "int a;\nint b;  \nint c;\n"
    out, err = apply(src, parse("<<<<<<< SEARCH\nint b;\n=======\nint bb;\n>>>>>>> REPLACE"))
    assert out == "int a;\nint bb;\nint c;\n" and not err, (out, err)  # trailing spaces ignored
    out, err = apply(src, parse("<<<<<<< SEARCH\nint z;\n=======\nx\n>>>>>>> REPLACE"))
    assert out == src and "not found" in err[0]
    out, err = apply("x\nx\n", parse("<<<<<<< SEARCH\nx\n=======\ny\n>>>>>>> REPLACE"))
    assert "2 places" in err[0]
    out, err = apply("max = 1;\n", parse("<<<<<<< SEARCH\nx = 1;\n=======\nx = 2;\n>>>>>>> REPLACE"))
    assert out == "max = 1;\n" and "not found" in err[0], "must not match mid-line"
    out, err = apply("a\nb\n", parse("<<<<<<< SEARCH\nb\n=======\n>>>>>>> REPLACE"))
    assert out == "a\n" and not err, repr(out)  # deletion removes the lines cleanly
    fz = []
    out, err = apply("\tstatic int x = {\n\t\t.a\t= 1,\n\t};\n".replace("\tstatic", "static").replace("\t};", "};"),
                     parse("<<<<<<< SEARCH\n\tstatic int x = {\n\t\t.a = 1,\n\t};\n=======\n"
                           "\tstatic int x = {\n\t\t.a = 2,\n\t};\n>>>>>>> REPLACE"), fz)
    assert out == "static int x = {\n\t.a = 2,\n};\n" and not err and fz == [1], repr(out)  # extra indent removed
    d = ("```diff\n--- a/x.c\n+++ b/x.c\n@@ -9,3 +9,3 @@ bogus\n int a;\n-int b;\n+int bb;\n int c;\n"
         "@@ -20,1 +20,1 @@\n-int a;\n+int a;\n```\n")
    assert parse(d) == [("int a;\nint b;\nint c;", "int a;\nint bb;\nint c;")] and edit_format(d) == "udiff"
    out, err = apply(src, parse(d))
    assert out == "int a;\nint bb;\nint c;\n" and not err, (out, err)  # diff hunk applied by matching, no-op dropped
    assert edit_format("no edits here") is None
    print("edits ok")

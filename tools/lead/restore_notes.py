import json, sys, os, glob, re, io
root, outdir = sys.argv[1], sys.argv[2]
notes = os.path.join(root, "agents", "notes")
names = ["ui", "road", "world", "input", "audio", "camera", "car", "weather"]
me = "agent-ae0424806cd45d162.jsonl"
CUT = "2026-12-22T15:32:40"   # just before my overwriting command was issued (UTC)
pat = re.compile(r"agents[\\/]+notes[\\/]+(" + "|".join(names) + r")\.md$", re.I)
ops = {n: [] for n in names}
files = glob.glob(os.path.join(root, "*.jsonl")) + glob.glob(os.path.join(root, "*", "subagents", "*.jsonl"))
for f in files:
    if os.path.basename(f) == me:
        continue
    with open(f, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            if "notes" not in line:
                continue
            try:
                o = json.loads(line)
            except Exception:
                continue
            ts = o.get("timestamp", "")
            content = (o.get("message") or {}).get("content")
            if not isinstance(content, list):
                continue
            for c in content:
                if not isinstance(c, dict) or c.get("type") != "tool_use":
                    continue
                inp = c.get("input") or {}
                if c.get("name") in ("Write", "Edit"):
                    m = pat.search(str(inp.get("file_path", "")))
                    if m:
                        ops[m.group(1).lower()].append((ts, c["name"], inp))
                elif c.get("name") == "PowerShell":
                    cmd = str(inp.get("command", ""))
                    m = re.search(r"notes\\(" + "|".join(names) + r")\.md'", cmd, re.I)
                    if m and "Add-Content" in cmd:
                        h = re.search(r"\$add = @'\r?\n(.*?)\r?\n'@", cmd, re.S)
                        if h:
                            ops[m.group(1).lower()].append((ts, "Append", {"text": h.group(1)}))
log = io.StringIO()
for n in names:
    ops[n].sort(key=lambda x: x[0])
    text = None
    for ts, kind, inp in ops[n]:
        if ts >= CUT:
            log.write(f"{n}: op {kind} at {ts[11:19]} is AFTER my overwrite, left to the current file\n")
            continue
        if kind == "Write":
            text = inp.get("content", "")
        elif kind == "Append":
            text = (text or "") + ("" if (text or "").endswith("\n") else "\n") + inp["text"] + "\n"
        elif kind == "Edit":
            old, new = inp.get("old_string", ""), inp.get("new_string", "")
            if text is not None and old in text:
                text = text.replace(old, new) if inp.get("replace_all") else text.replace(old, new, 1)
            else:
                log.write(f"{n}: Edit at {ts[11:19]} did not replay; its new text ({len(new)} chars) is appended under a marked heading\n")
                text = (text or "") + f"\n\n<!-- recovered: an edit made at {ts[11:19]} UTC could not be placed; its new text follows -->\n" + new + "\n"
    cur_path = os.path.join(notes, n + ".md")
    current = open(cur_path, encoding="utf-8-sig", errors="replace").read()
    if text is None:
        log.write(f"{n}: nothing recovered\n")
        continue
    if "<!-- restored by the integration architect" in current:
        log.write(f"{n}: already restored, skipped\n")
        continue
    restored = text.rstrip("\n") + "\n\n---\n\n<!-- restored by the integration architect: the text above was overwritten at 21:03 and recovered from the session transcripts; the notes below were added then -->\n\n" + current.lstrip("\ufeff")
    open(cur_path, "w", encoding="utf-8", newline="\n").write(restored)
    log.write(f"{n}: restored {len(text)} chars of earlier notes from {len([o for o in ops[n] if o[0] < CUT])} operation(s); file is now {len(restored)} chars\n")
open(os.path.join(outdir, "notes-recovery-log.txt"), "w", encoding="utf-8").write(log.getvalue())
sys.stdout.write(log.getvalue().encode("ascii", "replace").decode("ascii"))

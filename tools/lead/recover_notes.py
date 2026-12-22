import json, sys, os, glob, re
root = sys.argv[1]
names = ["ui", "road", "world", "input", "audio", "camera", "car", "weather"]
pat = re.compile(r"agents[\\/]+notes[\\/]+(" + "|".join(names) + r")\.md$", re.I)
ops = {n: [] for n in names}
shell = {n: [] for n in names}
files = glob.glob(os.path.join(root, "*.jsonl")) + glob.glob(os.path.join(root, "*", "subagents", "*.jsonl"))
for f in files:
    with open(f, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            if "notes" not in line:
                continue
            try:
                o = json.loads(line)
            except Exception:
                continue
            ts = o.get("timestamp", "")
            msg = o.get("message") or {}
            content = msg.get("content")
            if not isinstance(content, list):
                continue
            for c in content:
                if not isinstance(c, dict) or c.get("type") != "tool_use":
                    continue
                inp = c.get("input") or {}
                name = c.get("name")
                if name in ("Write", "Edit"):
                    m = pat.search(str(inp.get("file_path", "")))
                    if m:
                        ops[m.group(1).lower()].append((ts, name, os.path.basename(f), inp))
                elif name in ("PowerShell", "Bash"):
                    cmd = str(inp.get("command", ""))
                    for n in names:
                        if re.search(r"notes[\\/]+" + n + r"\.md", cmd, re.I):
                            shell[n].append((ts, os.path.basename(f), len(cmd)))
out = {}
for n in names:
    ops[n].sort(key=lambda x: x[0])
    print(f"== {n}.md: {len(ops[n])} Write/Edit op(s), {len(shell[n])} shell command(s) mentioning it")
    for ts, kind, src, inp in ops[n]:
        size = len(inp.get("content", "")) if kind == "Write" else len(inp.get("new_string", ""))
        print(f"   {ts[11:19]} {kind:5} {size:6} chars  from {src}")
    for ts, src, ln in sorted(shell[n]):
        print(f"   {ts[11:19]} shell  ({ln} chars of command) from {src}")
    text = None
    for ts, kind, src, inp in ops[n]:
        if kind == "Write":
            text = inp.get("content", "")
        elif kind == "Edit" and text is not None:
            old, new = inp.get("old_string", ""), inp.get("new_string", "")
            if old in text:
                text = text.replace(old, new) if inp.get("replace_all") else text.replace(old, new, 1)
            else:
                print(f"   !! an Edit at {ts[11:19]} did not apply cleanly")
    out[n] = text
json.dump(out, open(sys.argv[2], "w", encoding="utf-8"))

import json, sys, os, glob, re
root = sys.argv[1]
names = ["ui", "road", "world", "input", "audio", "camera", "car", "weather"]
me = "agent-ae0424806cd45d162.jsonl"
files = glob.glob(os.path.join(root, "*.jsonl")) + glob.glob(os.path.join(root, "*", "subagents", "*.jsonl"))
writey = re.compile(r"Set-Content|Add-Content|Out-File|>>|\s>\s|tee |Copy-Item|Move-Item|Remove-Item|WriteAllText|AppendAllText", re.I)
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
            content = (o.get("message") or {}).get("content")
            if not isinstance(content, list):
                continue
            for c in content:
                if isinstance(c, dict) and c.get("type") == "tool_use" and c.get("name") in ("PowerShell", "Bash"):
                    cmd = str((c.get("input") or {}).get("command", ""))
                    hit = [n for n in names if re.search(r"notes[\\/]+" + n + r"\.md", cmd, re.I)]
                    if hit and writey.search(cmd):
                        print("##", o.get("timestamp", "")[11:19], os.path.basename(f), hit, len(cmd), "chars")
                        print(cmd[:700].replace("\n", "\n   "))
                        print()
# the road.md edit that did not replay
ops = []
for f in files:
    with open(f, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            if "road.md" not in line:
                continue
            try:
                o = json.loads(line)
            except Exception:
                continue
            content = (o.get("message") or {}).get("content")
            if not isinstance(content, list):
                continue
            for c in content:
                if isinstance(c, dict) and c.get("type") == "tool_use" and c.get("name") in ("Write", "Edit"):
                    inp = c.get("input") or {}
                    if re.search(r"notes[\\/]+road\.md$", str(inp.get("file_path", "")), re.I):
                        ops.append((o.get("timestamp", ""), c.get("name"), inp))
ops.sort(key=lambda x: x[0])
for ts, kind, inp in ops:
    if kind == "Edit":
        print("== road.md Edit", ts[11:19], "old_string starts:", repr(inp.get("old_string", "")[:160]))

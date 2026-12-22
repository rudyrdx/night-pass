import json, sys
src, dst = sys.argv[1], sys.argv[2]
best = ""
def walk(o):
    global best
    if isinstance(o, str):
        i = o.find("# Stack recommendation")
        if i >= 0 and len(o) - i > len(best):
            best = o[i:]
    elif isinstance(o, dict):
        for v in o.values(): walk(v)
    elif isinstance(o, list):
        for v in o: walk(v)
with open(src, encoding="utf-8") as f:
    for line in f:
        line = line.strip()
        if line:
            try: walk(json.loads(line))
            except Exception: pass
head = "<!-- Report of the Opus 5.6 stack consultation, 2026-12-22. Saved verbatim from the agent's final message. -->\n\n"
open(dst, "w", encoding="utf-8").write(head + best)
print("chars written:", len(best))

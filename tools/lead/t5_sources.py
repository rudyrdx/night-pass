import json, re, collections
d = json.load(open(r"assets-raw/audio/sfx/sources.json", encoding="utf-8"))
print("entries:", len(d), "| keys of one:", list(next(iter(d.values())).keys()))
hosts = collections.Counter(); lic = collections.Counter()
for k, v in d.items():
    src = v.get("source") or v.get("page") or ""
    host = re.sub(r"^https?://([^/]+)/.*$", r"\1", src)
    hosts[host] += 1; lic[str(v.get("licence"))] += 1
print("hosts:", dict(hosts)); print("licences:", dict(lic))
for k, v in d.items():
    src = v.get("source") or v.get("page") or ""
    print(f"{k[:18]:18} | {str(v.get('licence'))[:16]:16} | {str(v.get('author'))[:26]:26} | {str(v.get('title'))[:44]:44} | {src[:95]}")

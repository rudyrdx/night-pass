"""Fetch the recordings named in recordings.json, with their licence, one at a time.

  fetch.py              fetch everything that is missing
  fetch.py KEY ...      only these

Sources are the Internet Archive and Wikimedia Commons, both open to scripts.
freesound.org and bigsoundbank.com are not contacted: they ask automated clients
to leave their audio alone (docs/SWARM.md rule 21). The few Freesound previews in
sources.json were fetched before that rule; anything else from those two sites is
downloaded by hand into assets-raw/audio/sfx/manual/ (see manual.json).

A recording is refused unless its own page or record states CC0, public domain or
CC BY. What was learned goes to assets-raw/audio/sfx/sources.json, the untouched
original beside it.
"""
import hashlib
import html
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
RAW = HERE.parents[2] / "assets-raw" / "audio" / "sfx"
DB = RAW / "sources.json"
UA = {"User-Agent": "sfx-fetch/1.0"}
PAUSE = 1.5

LICENCES = [
    (r"creativecommons\.org/publicdomain/zero/1\.0", "CC0 1.0"),
    (r"creativecommons\.org/publicdomain/mark/1\.0", "Public Domain Mark 1.0"),
    (r"creativecommons\.org/licenses/by/(1\.0|2\.0|2\.5|3\.0|4\.0)/?$", "CC BY {}"),
]


def licence_of(url: str) -> str | None:
    for pattern, name in LICENCES:
        m = re.search(pattern, url or "")
        if m:
            return name.format(*m.groups())
    return None


def get(url: str) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=300) as r:
        return r.read()


def text(v) -> str:
    v = " ".join(v) if isinstance(v, list) else str(v or "")
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", v))).strip()


def from_archive(spec: dict) -> dict:
    d = json.loads(get("https://archive.org/metadata/" + spec["item"]))
    f = next(f for f in d["files"] if f["name"] == spec["name"])
    m = d["metadata"]
    return {
        "title": spec.get("title") or f"{Path(spec['name']).stem} ({text(m['title'])})",
        "author": spec.get("author") or text(m.get("creator")) or None,
        "source": "https://archive.org/details/" + spec["item"],
        "licence": licence_of(text(m.get("licenseurl"))),
        "licence_url": text(m.get("licenseurl")),
        "original": f.get("source") == "original",
        "md5": f["md5"],
        "url": f"https://archive.org/download/{spec['item']}/{urllib.parse.quote(spec['name'])}",
    }


def from_commons(spec: dict) -> dict:
    q = urllib.parse.urlencode({
        "action": "query", "format": "json", "titles": "File:" + spec["name"], "prop": "imageinfo",
        "iiprop": "url|sha1|extmetadata",
    })
    page = next(iter(json.loads(get("https://commons.wikimedia.org/w/api.php?" + q))["query"]["pages"].values()))
    i = page["imageinfo"][0]
    m = {k: text(v["value"]) for k, v in i["extmetadata"].items()}
    return {
        "title": spec.get("title") or m.get("ObjectName") or Path(spec["name"]).stem,
        "author": m.get("Artist"),
        "source": i["descriptionurl"],
        "licence": licence_of(m.get("LicenseUrl", "")),
        "licence_url": m.get("LicenseUrl", ""),
        "original": True,
        "sha1": i["sha1"],
        "url": i["url"],
    }


def main() -> None:
    wanted = json.loads((HERE / "recordings.json").read_text("utf-8"))
    db = json.loads(DB.read_text("utf-8")) if DB.exists() else {}
    for key in sys.argv[1:] or wanted:
        if key in db and (RAW / db[key]["file"]).exists():
            continue
        spec = wanted[key]
        try:
            rec = from_archive(spec) if "item" in spec else from_commons(spec)
            if not rec["licence"]:
                print(f"{key}: REFUSED, licence {rec['licence_url']!r}", flush=True)
                continue
            time.sleep(PAUSE)
            data = get(rec["url"])
        except Exception as e:  # noqa: BLE001 - report and carry on with the next one
            print(f"{key}: failed, {e!r}", flush=True)
            continue
        algo = "md5" if "md5" in rec else "sha1"
        if hashlib.new(algo, data).hexdigest() != rec[algo]:
            print(f"{key}: checksum mismatch, not kept", flush=True)
            continue
        rec["file"] = key + Path(spec["name"]).suffix.lower()
        rec["checked"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        (RAW / rec["file"]).write_bytes(data)
        db[key] = rec
        DB.write_text(json.dumps(db, indent=1, ensure_ascii=False), "utf-8")
        print(f"{key} [{rec['licence']}] {len(data) >> 10} KB, {rec['author']} | {rec['title']}", flush=True)
        time.sleep(PAUSE)


if __name__ == "__main__":
    main()

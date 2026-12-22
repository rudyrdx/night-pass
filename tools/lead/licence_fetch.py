"""Fetch licence facts for audio sources over plain HTTP. Prints compact text; stores nothing.

Usage: python -I licence_fetch.py freesound 141240 141245 ...
       python -I licence_fetch.py url <url> [regex ...]      # print lines of visible text matching any regex
       python -I licence_fetch.py links <url> <regex>        # print hrefs matching regex
"""
import html
import re
import sys
import time
import urllib.request

UA = "licence-audit/1.0 (generic research client)"


def get(url, timeout=40):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "en"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
        return r.geturl(), r.status, raw.decode("utf-8", "replace")


def text_of(page):
    page = re.sub(r"(?is)<(script|style|noscript)[^>]*>.*?</\1>", " ", page)
    page = re.sub(r"(?i)<br\s*/?>|</p>|</div>|</li>|</h\d>|</tr>", "\n", page)
    page = re.sub(r"(?s)<[^>]+>", " ", page)
    page = html.unescape(page)
    lines = [re.sub(r"\s+", " ", l).strip() for l in page.split("\n")]
    return [l for l in lines if l]


def freesound(ids):
    for i in ids:
        url = f"https://freesound.org/s/{i}/"
        try:
            final, status, page = get(url)
        except Exception as e:  # noqa: BLE001
            print(f"{i}: ERROR {e}")
            continue
        title = re.search(r"(?is)<title>(.*?)</title>", page)
        lic = sorted(set(re.findall(r'https?://creativecommons\.org/[a-z]+/[a-z0-9\-]+/[0-9.]+/?', page)))
        m = re.search(r"/people/([^/]+)/sounds/(\d+)/", final)
        dur = re.search(r'(?i)"duration"\s*:\s*"?([^",}]+)', page)
        desc = re.search(r'(?is)<meta\s+name="description"\s+content="(.*?)"', page)
        prev = sorted(set(re.findall(r'https://cdn\.freesound\.org/previews/[^"\']+?-hq\.(?:ogg|mp3)', page)))
        print(f"--- freesound {i} ---")
        print(" status:", status, "| url:", final)
        print(" title:", html.unescape(title.group(1)).strip() if title else None)
        print(" author:", m.group(1) if m else None)
        print(" licence links:", lic)
        print(" duration:", dur.group(1) if dur else None)
        print(" description:", (html.unescape(desc.group(1))[:400] if desc else None))
        print(" hq previews:", prev[:2])
        time.sleep(1.5)


def url_lines(url, patterns):
    final, status, page = get(url)
    print(f"--- {final} (status {status}, {len(page)} chars) ---")
    lines = text_of(page)
    if not patterns:
        for l in lines[:400]:
            print(l[:600])
        return
    rx = [re.compile(p, re.I) for p in patterns]
    for n, l in enumerate(lines):
        if any(r.search(l) for r in rx):
            print(f"[{n}] {l[:900]}")


def links(url, pattern):
    final, status, page = get(url)
    print(f"--- {final} (status {status}) ---")
    rx = re.compile(pattern, re.I)
    seen = set()
    for href, label in re.findall(r'(?is)<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', page):
        label = re.sub(r"\s+", " ", re.sub(r"(?s)<[^>]+>", " ", label)).strip()
        if (rx.search(href) or rx.search(label)) and href not in seen:
            seen.add(href)
            print(href, "|", html.unescape(label)[:120])


if __name__ == "__main__":
    mode = sys.argv[1]
    if mode == "freesound":
        freesound(sys.argv[2:])
    elif mode == "url":
        url_lines(sys.argv[2], sys.argv[3:])
    elif mode == "links":
        links(sys.argv[2], sys.argv[3])

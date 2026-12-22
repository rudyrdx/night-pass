"""Rebuild the engine grain bank from the recordings, with one command:

    tools\\.venv\\Scripts\\python.exe tools\\audio\\engine\\build.py [--proof <folder>]

Recordings: Freesound 141240 and 141245 (lovretta, CC0). If assets-raw/audio/engine/manual/ holds a file
whose name contains the number (the lossless original, downloaded by hand while logged in; the site's own
file name is fine), it is used and bank.json says preview: false. Otherwise the lossy preview is used.
Takes a few minutes. Stops without touching the bank if an rpm label cannot be proven.
"""
import argparse
import subprocess
import sys
import tempfile
from pathlib import Path

from common import RAW, SR, load, source

HERE = Path(__file__).resolve().parent
LENGTHS = {"141240": 82.25, "141245": 145.68}  # seconds; a different edit would not fit the segment map


def step(script, *args):
    print(f"\n== {script}", flush=True)
    if subprocess.run([sys.executable, str(HERE / script), *map(str, args)]).returncode:
        sys.exit(f"{script} failed; the bank was not updated")


ap = argparse.ArgumentParser()
ap.add_argument("--work", default=str(Path(tempfile.gettempdir()) / "np-engine"))
ap.add_argument("--proof", help="also render and measure the proof sounds into this folder")
a = ap.parse_args()

for rec, want in LENGTHS.items():
    path, preview = source(rec)
    have = len(load(path)) / SR
    print(f"{rec}: {path.relative_to(RAW)}, {'lossy preview' if preview else 'original'}, {have:.2f} s")
    if abs(have - want) > 0.3:
        sys.exit(f"{path.name} is {have:.2f} s long, the segment map was made on {want:.2f} s")
step("analyse.py", a.work)
step("checks.py", a.work)
step("cut_bank.py", a.work)
if a.proof:
    step("prove.py", a.proof, a.work)

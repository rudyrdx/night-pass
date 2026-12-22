"""Contact sheet of frames, for looking at many at once (thinker T9).

    python tools/realism/sheet.py <folder> <out.png> [--cols 4] [--match text]
"""
import argparse, glob, os
from PIL import Image, ImageDraw

ap = argparse.ArgumentParser()
ap.add_argument('folder'); ap.add_argument('out')
ap.add_argument('--cols', type=int, default=4); ap.add_argument('--match', default='')
a = ap.parse_args()
files = sorted(f for f in glob.glob(os.path.join(a.folder, '*.png')) if any(m in os.path.basename(f) for m in a.match.split(',')) and os.path.getsize(f) > 0)
W, H, BAR = 480, 270, 18
rows = (len(files) + a.cols - 1) // a.cols
sheet = Image.new('RGB', (a.cols * W, rows * (H + BAR)), (0, 0, 0))
d = ImageDraw.Draw(sheet)
for i, f in enumerate(files):
    x, y = (i % a.cols) * W, (i // a.cols) * (H + BAR)
    sheet.paste(Image.open(f).convert('RGB').resize((W, H), Image.LANCZOS), (x, y + BAR))
    d.text((x + 4, y + 3), os.path.basename(f)[:70], fill=(255, 255, 255))
sheet.save(a.out)
print(len(files), 'frames ->', a.out)

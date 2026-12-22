"""Compare a frame of real night footage with a frame of the game (thinker T9).

    python tools/realism/measure.py pair <real.png> <game.png> --out <sheet.png>
           [--real-roi x0,y0,x1,y1] [--game-roi x0,y0,x1,y1]   (fractions of the frame)

The real frame is first blurred and given noise until it is as soft and as noisy as the
game frame, because the player only ever sees the game's soft, noisy picture. What is
measured after that is what still tells the two apart: where the light is, how it falls
off, how big the glows are, what colour things are, how many separate lights there are.
Prints one JSON object and writes a side-by-side sheet (degraded real | game).
"""
import argparse, json, sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi


def load(path):
    return np.asarray(Image.open(path).convert('RGB'), dtype=np.float32)


def luma(rgb):
    return 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]


def crop(a, roi):
    h, w = a.shape[:2]
    x0, y0, x1, y1 = roi
    return a[int(y0 * h):int(y1 * h), int(x0 * w):int(x1 * w)]


def noise_sd(y):
    """Grain: robust spread of the finest detail in the flattest dark-to-mid blocks."""
    hp = y - ndi.gaussian_filter(y, 1.5)
    b = 16
    h, w = (y.shape[0] // b) * b, (y.shape[1] // b) * b
    blocks_hp = hp[:h, :w].reshape(h // b, b, w // b, b).swapaxes(1, 2).reshape(-1, b * b)
    blocks_y = ndi.gaussian_filter(y, 4)[:h, :w].reshape(h // b, b, w // b, b).swapaxes(1, 2).reshape(-1, b * b)
    structure = blocks_y.max(1) - blocks_y.min(1)
    flat = structure < np.percentile(structure, 30)
    return float(np.median(blocks_hp[flat].std(1))) if flat.any() else float(hp.std())


def blur_sigma(y):
    """Effective softness in pixels at 1920 wide, from the strongest edges.
    For a step edge blurred by s, gradient after extra smoothing t is ~ 1/sqrt(s^2+t^2)."""
    g1 = ndi.gaussian_gradient_magnitude(y, 2.0)
    g3 = ndi.gaussian_gradient_magnitude(y, 6.0)
    m = g3 > np.percentile(g3, 99.0)
    r = float(np.median(g1[m] / np.maximum(g3[m], 1e-6)))
    r = min(max(r, 1.02), 2.98)
    s2 = (36.0 - 4.0 * r * r) / (r * r - 1.0)
    return float(np.sqrt(max(s2, 0.0)))


def chroma_noise(rgb):
    cb = rgb[..., 2] - luma(rgb)
    cr = rgb[..., 0] - luma(rgb)
    return float(np.median([noise_sd(cb), noise_sd(cr)]))


def degrade(real, game):
    """Blur and add grain to the real frame until it matches the game frame's softness and grain."""
    yr, yg = luma(real), luma(game)
    sr, sg = blur_sigma(yr), blur_sigma(yg)
    extra = float(np.sqrt(max(sg * sg - sr * sr, 0.0)))
    out = ndi.gaussian_filter(real, (extra, extra, 0)) if extra > 0.05 else real.copy()
    nr, ng = noise_sd(luma(out)), noise_sd(yg)
    add = float(np.sqrt(max(ng * ng - nr * nr, 0.0)))
    if add > 0.05:
        rng = np.random.default_rng(1)
        grain = ndi.gaussian_filter(rng.normal(0, 1, yr.shape).astype(np.float32), 0.8)
        grain *= add / grain.std()
        out = out + grain[..., None]
    return np.clip(out, 0, 255), {'real_soft_px': round(sr, 2), 'game_soft_px': round(sg, 2), 'blur_added_px': round(extra, 2),
                                  'real_grain': round(nr, 2), 'game_grain': round(ng, 2), 'grain_added': round(add, 2)}


def lamp_stats(y):
    """Separate light sources and the size of the glow round the biggest ones."""
    ys = ndi.gaussian_filter(y, 1.5)
    core = ys > 235
    lab, n = ndi.label(core)
    if n == 0:
        return {'sources': 0}
    areas = ndi.sum(core, lab, range(1, n + 1))
    frame = y.size
    order = np.argsort(areas)[::-1][:5]
    halos = []
    bg = float(np.percentile(ys, 20))
    for i in order:
        if areas[i] < 30:
            continue
        cy, cx = ndi.center_of_mass(core, lab, i + 1)
        core_r = float(np.sqrt(areas[i] / np.pi))
        yy, xx = np.ogrid[:y.shape[0], :y.shape[1]]
        rr = np.sqrt((yy - cy) ** 2 + (xx - cx) ** 2)
        prof = []
        for k in range(1, 40):
            ring = (rr >= core_r * k * 0.5) & (rr < core_r * (k + 1) * 0.5)
            if ring.any():
                prof.append((core_r * (k + 0.5) * 0.5, float(ys[ring].mean())))
        half = next((r for r, v in prof if v < bg + 0.5 * (245 - bg)), None)
        tenth = next((r for r, v in prof if v < bg + 0.1 * (245 - bg)), None)
        halos.append({'core_r_px': round(core_r, 1), 'half_r_over_core': round(half / core_r, 2) if half else None,
                      'tenth_r_over_core': round(tenth / core_r, 2) if tenth else None})
    return {'sources': int(n), 'sources_over_30px': int((areas >= 30).sum()), 'clipped_frac_pct': round(100 * float(core.sum()) / frame, 3), 'halos': halos[:3]}


def small_lights(y):
    """Small separate lights (windows, distant lamps, reflectors, other cars): local peaks well above their surroundings."""
    ys = ndi.gaussian_filter(y, 2.0)
    local = ndi.gaussian_filter(y, 14.0)
    peaks = (ys == ndi.maximum_filter(ys, 15)) & (ys - local > 22) & (ys > 70)
    return int(peaks.sum())


def column_streaks(y):
    """Reflection of lights on the road: how much of the lower half is lit in vertical streaks
    (columns much brighter than their neighbours)."""
    lower = y[int(y.shape[0] * 0.55):int(y.shape[0] * 0.92)]
    col = ndi.gaussian_filter1d(lower.mean(0), 6)
    base = ndi.gaussian_filter1d(col, 80)
    return {'streak_contrast': round(float(np.percentile(col - base, 98)), 2), 'lower_mean': round(float(lower.mean()), 1)}


def pool_stats(y):
    """Where the light is: how much of the view is lit at all, how wide the lit patch is,
    and how the road's brightness changes from the car toward the horizon."""
    ys = ndi.gaussian_filter(y, 6)
    floor = float(np.percentile(ys, 10))
    thr = floor + 0.25 * (float(np.percentile(ys, 99)) - floor)
    lit = ys > thr
    h, w = y.shape
    rows = [r for r in range(h // 2, h) if lit[r].any()]
    width = float(np.median([lit[r].mean() for r in rows])) if rows else 0.0
    xs = np.nonzero(lit.any(0))[0]
    centre = ys[:, int(w * 0.4):int(w * 0.6)].mean(1)
    centre = centre - floor
    peak_row = int(np.argmax(centre))
    above = centre[:peak_row][::-1]
    half = next((i for i, v in enumerate(above) if v < 0.5 * centre[peak_row]), len(above))
    return {'lit_area_pct': round(100 * float(lit.mean()), 1), 'lit_width_frac_lower_half': round(width, 2),
            'lit_span_frac': round(float((xs.max() - xs.min()) / w), 2) if len(xs) else 0.0,
            'pool_peak_row_pct': round(100 * peak_row / h, 0), 'pool_half_reach_pct_of_height': round(100 * half / h, 0)}


def colour_stats(rgb):
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    rg, yb = r - g, 0.5 * (r + g) - b
    colourful = float(np.sqrt(rg.std() ** 2 + yb.std() ** 2) + 0.3 * np.sqrt(rg.mean() ** 2 + yb.mean() ** 2))
    y = luma(rgb)
    lit = y > 90
    mx, mn = rgb.max(-1), rgb.min(-1)
    sat = np.where(mx > 1, (mx - mn) / np.maximum(mx, 1), 0)
    dark = y <= np.percentile(y, 15)
    return {'colourfulness': round(colourful, 1), 'lit_saturation': round(float(sat[lit].mean()), 3) if lit.any() else None,
            'lit_rgb': [round(float(c[lit].mean()), 0) for c in (r, g, b)] if lit.any() else None,
            'dark_rgb': [round(float(c[dark].mean()), 1) for c in (r, g, b)]}


def stats(rgb):
    y = luma(rgb)
    p = np.percentile(y, [1, 5, 25, 50, 75, 95, 99])
    rows = ndi.gaussian_filter1d(y.mean(1), 8)
    top = float(rows[: len(rows) // 3].mean())
    return {
        'luma_pct_1_5_25_50_75_95_99': [round(float(v), 1) for v in p], 'mean': round(float(y.mean()), 1),
        'dark_frac_under_30_pct': round(100 * float((y < 30).mean()), 1), 'bright_frac_over_200_pct': round(100 * float((y > 200).mean()), 2),
        'top_third_mean': round(top, 1), 'brightest_row_at_pct_height': round(100 * float(np.argmax(rows)) / len(rows), 0),
        'grain': round(noise_sd(y), 2), 'chroma_grain': round(chroma_noise(rgb), 2), 'soft_px': round(blur_sigma(y), 2),
        'lamps': lamp_stats(y), 'small_lights': small_lights(y), 'road': column_streaks(y), 'pool': pool_stats(y), 'colour': colour_stats(rgb),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('mode')
    ap.add_argument('real')
    ap.add_argument('game')
    ap.add_argument('--out')
    ap.add_argument('--real-roi', default='0,0,1,1')
    ap.add_argument('--game-roi', default='0,0,1,1')
    a = ap.parse_args()
    real = np.asarray(Image.open(a.real).convert('RGB').resize((1920, 1080), Image.LANCZOS), dtype=np.float32)
    game = np.asarray(Image.open(a.game).convert('RGB').resize((1920, 1080), Image.LANCZOS), dtype=np.float32)
    rr = crop(real, [float(v) for v in a.real_roi.split(',')])
    gr = crop(game, [float(v) for v in a.game_roi.split(',')])
    # compare like with like: same size window on both
    size = (960, 540)
    rr = np.asarray(Image.fromarray(rr.astype(np.uint8)).resize(size, Image.LANCZOS), dtype=np.float32)
    gr = np.asarray(Image.fromarray(gr.astype(np.uint8)).resize(size, Image.LANCZOS), dtype=np.float32)
    deg, how = degrade(rr, gr)
    out = {'real': a.real.replace('\\', '/').split('/')[-1], 'game': '/'.join(a.game.replace('\\', '/').split('/')[-2:]), 'matching': how,
           'real_as_shot': stats(rr), 'real_degraded': stats(deg), 'game': stats(gr)}
    if a.out:
        sheet = np.concatenate([deg, np.zeros((size[1], 8, 3), np.float32), gr], axis=1)
        Image.fromarray(sheet.astype(np.uint8)).save(a.out)
    json.dump(out, sys.stdout, indent=1)


if __name__ == '__main__':
    main()

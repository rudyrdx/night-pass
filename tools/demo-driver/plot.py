"""The lap seen from above, the car every quarter second (red = more than 15 degrees sideways), and the slide
and the controls over time. For looking at a lap without the game; needs matplotlib.

  node --import tsx tools/demo-driver/make.ts city --plot=<folder>      writes <folder>/city.json
  node --import tsx tools/demo-driver/road.ts city <folder>/road-city.json
  python tools/demo-driver/plot.py <folder>/city.json <folder>/road-city.json <folder>/city
"""
import json, sys, math
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

d = json.load(open(sys.argv[1]))
road = json.load(open(sys.argv[2]))
out = sys.argv[3]
S = d['samples']
fig, ax = plt.subplots(figsize=(22, 16))
for side in ('left', 'right', 'll', 'rl'):
    ax.plot([p[0] for p in road[side]], [p[1] for p in road[side]], '-', lw=0.6 if side in ('ll', 'rl') else 1, color='#999' if side in ('ll', 'rl') else '#333')
step = road['step']
for k, q in enumerate(S):
    if k % 5: continue
    i = int(q['s'] / step) % len(road['x'])
    j = (i + 1) % len(road['x'])
    f = q['s'] / step - int(q['s'] / step)
    x = road['x'][i] + (road['x'][j] - road['x'][i]) * f
    z = road['z'][i] + (road['z'][j] - road['z'][i]) * f
    psi = road['psi'][i]
    x += math.cos(psi) * q['d']; z += math.sin(psi) * q['d']
    # nose = road direction as the car travels, minus the slip (course angle left out)
    n = q['nose'] if 'nose' in q else psi - math.radians(q['slip'])
    fx, fz = math.sin(n), -math.cos(n)
    rx, rz = math.cos(n), math.sin(n)
    pts = [(x + fx * a * 2.165 + rx * b * 0.825, z + fz * a * 2.165 + rz * b * 0.825) for a, b in ((1, -1), (1, 1), (-1, 1), (-1, -1), (1, -1))]
    a = abs(q['slip'])
    c = '#1f77b4' if a < 8 else '#ff9f1c' if a < 15 else '#d62728'
    ax.fill([p[0] for p in pts], [p[1] for p in pts], color=c, lw=0)
ax.set_aspect('equal'); ax.invert_yaxis(); ax.axis('off')
fig.tight_layout(); fig.savefig(out + '-map.png', dpi=110)

n = 4
fig, axs = plt.subplots(n, 1, figsize=(22, 16))
T = S[-1]['t']
for r in range(n):
    a = axs[r]; w = [q for q in S if r * T / n <= q['t'] <= (r + 1) * T / n]
    t = [q['t'] for q in w]
    a.plot(t, [q['slip'] for q in w], color='#d62728', label='slip deg')
    a.plot(t, [q['wheel'] / 10 for q in w], color='#1f77b4', lw=1, label='steering wheel deg/10')
    a.plot(t, [q['speed'] * 3.6 / 4 for q in w], color='#888', lw=1, label='km/h / 4')
    a.fill_between(t, -45, [-45 + 12 * q['throttle'] for q in w], color='#2ca02c', alpha=.5, label='throttle')
    a.fill_between(t, -45, [-45 + 12 * q['brake'] for q in w], color='#9467bd', alpha=.6, label='brake')
    a.fill_between(t, -45, [-45 + 12 * q['hand'] for q in w], color='k', alpha=.6, label='handbrake')
    a.axhline(0, color='k', lw=.4); a.set_ylim(-46, 46); a.set_xlim(t[0], t[-1])
    for q in w[::20]: a.text(q['t'], 40, f"{q['s']:.0f}", fontsize=8)
axs[0].legend(ncol=6, loc='lower right', fontsize=9)
fig.tight_layout(); fig.savefig(out + '-time.png', dpi=100)

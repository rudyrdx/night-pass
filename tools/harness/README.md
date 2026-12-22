# Harness

How to find out whether the game works, what it looks like, how fast it runs and
whether the engine sounds right, without a person watching. Run everything from
the repository root.

Every tool starts its **own Chrome** with a throwaway profile, never touches a
Chrome that is already running, and ends what it started even when a check
fails or the tool is killed. Every tool starts its own dev server on a free port
(5212, then 5220-5239) with hot reload off, so edits made meanwhile cannot
disturb a run. No WebGPU flags are passed: the page sees what a player's Chrome
offers.

| Command | Question |
|---|---|
| `node tools/harness/check.mjs [page...]` | Does it start and run without errors? |
| `node tools/harness/drive.mjs --out <folder>` | What does it look like around the lap? |
| `node tools/harness/bench.mjs --out <file>` | How fast is it on this machine? |
| `tools/.venv/Scripts/python.exe tools/harness/audio-check.py <wav> --trace <json>` | Is a rendered sound clean and at the right pitch? |
| `node tests/e2e/run.mjs [check cleanup drive bench audio]` | Do these tools still fail when they should? |

Each script lists its options at the top of the file.

## check.mjs

`check.mjs` checks the game, `check.mjs road` checks `demos/road.html`, `--all`
checks the game and every demo and prints a table, `--url <address>` uses a
server that is already running, `--shots <folder>` keeps a screenshot of each page.
Exit code 0 = passed, 1 = something failed, 2 = could not run.

**Fails on:** any console error, uncaught exception or unhandled rejection; a
WebGPU validation error or lost device (JavaScript never sees these); no WebGPU
adapter, a software one, or one that is not the NVIDIA card; drawing with WebGL;
not ready in time; a picture of one flat colour; an AudioWorklet that throws; on
the game page also a missing file, and a module that failed and was replaced by
a stand-in.

**When a page counts as ready.** Best: the page sets `window.__ready = true`
after its first complete frame (set it to `false` at the start). Without that, it
is ready after 30 frames on a WebGPU canvas with no new pipeline for 0.7 s. The
game is ready when `window.__game` exists. A page can report its own failure with
`window.__error = 'reason'`.

The draw, triangle, pipeline and texture numbers are counted from the WebGPU
calls, not taken from the page.

**Cannot tell:** whether the picture is right or good, whether it can be heard,
whether it is fast. It watches for 2 s (`--settle`) on the start screen and does
not drive; errors that need driving show up in `drive.mjs` and `bench.mjs`.

## drive.mjs

Puts the car before each standard view, lets the autopilot drive into it frame by
frame, and takes the picture there, so motion blur, exposure and rain have a real
history. Writes one PNG per view, `contact.png` with all of them, and
`index.json`. `--list` prints the views. They come from the track's landmarks
(grid, each tunnel's approach, inside and exit, tightest bends, steepest slopes,
longest straight, six points around the lap), so they follow a change of the
track. `--at 1200,3450` adds places in metres. `Math.random` is seeded.

On a page without `window.__game` it takes pictures over time, or one per query
string with `--queries "wet=1;wet=0"`.

The calls it needs from `window.__game` are listed at the top of `lib/game.mjs`.

**Cannot tell:** whether a picture is good; somebody has to open it. Frames are
stepped by hand, so nothing about speed. Places and random
numbers repeat from run to run, but do not expect pixel-identical pictures.

## bench.mjs

**A window covers the whole screen while it runs** (about 70 s plus loading). It
does not take the keyboard. Let it finish without covering it.

Drives the autopilot in a real 1920x1080 window and records every frame.
Reports median, 95th and 99th percentile frame time, the worst hitches with time,
place and cause where one is visible (a pipeline built while driving, a long
script), GPU and CPU time from `stats()`, draws, triangles, textures, video memory,
GPU clock and temperature.

**Refuses** (exit 3) while another benchmark holds the lock, other test Chromes
are running, or other programs use over 10% of the GPU or 40% of the processor.
It also refuses while somebody has a full-screen program such as a game in front;
`--force` does not override that. `--wait 10` waits up to ten minutes for quiet.
`--force` runs on a busy machine anyway.
**Marks the result unreliable** (exit 4) when other programs used over 3% of the
GPU or 15% of the processor during the run, the window was not 1920x1080 or was
hidden, the game was paused, or the car did not drive. **Quote only results that
say RELIABLE.** Video playing in another browser is enough to spoil one.

The lock is `night-pass-benchmark.lock` in the temp folder. `check` and `drive`
wait for it; `tools/lead/shot.mjs` does not know it.

**Cannot tell:** how much faster it could go. The game caps itself at 72 fps, so
a median of 13.9 ms says "holds the cap"; read the headroom from `gpuMs` and
`cpuMs`. `gpuMs` comes from the renderer, which smooths it. It runs the
development build. `nvidia-smi` cannot name the programs using the GPU on this
card, so that part comes from the Windows performance counters; on a saturated card
the shares can add up to more than 100%.

## audio-check.py

Give it a WAV rendered offline (`tests/audio/render.mjs`) and the rpm trace next to
it. Prints a verdict and writes a spectrogram PNG with the expected and the measured
firing frequency drawn in. `--out` writes the numbers as JSON.

**Fails on:** clicks, gaps of exact silence, clipping, silence, and an engine note
that is missing, at the wrong multiple of the firing frequency, or more than 50
cents (half a semitone) away from the trace. Reports loudness over time (LUFS).

Use a render of the **engine alone** for clicks and pitch. Rain, stones and
impacts are ticks by nature: pass `--mix` for a full mix (clicks are listed, not
failed), and `--no-engine` when there is no engine in it.

**Cannot tell:** whether it sounds good or real. A click that comes with every
single firing looks like part of the engine to it, and near idle some repeated
clicks hide each other; look at the picture.

# Checking City performance before a change

Use one physical machine per comparison. The question is whether a change regresses a matched drive, and separately whether that machine can hold the 60 FPS target at the selected resolution. A slower laptop can have a clean comparison while still missing the target. Record the two results together.

## A review run

With the project's dependencies and Chrome already installed, keep two local, trusted **production** builds. Build the reference before changing code. Keep the same browser, driver, power mode, thermals, foreground load and display setup. Use one of these comparisons at a time.

```sh
# Solo, with the 60 FPS target enforced
pnpm perf:check --reference dist-before --candidate dist-after --scenario solo --require60

# Same paired workload on two lobby builds
pnpm perf:check --reference dist-old-lobby --candidate dist-lobby --scenario host

# Added cost of a second driver in a single lobby build
pnpm perf:check --candidate dist-lobby --scenario overhead --require60
```

Use `pnpm build --outDir dist-before` or `pnpm exec vite build --config tools/lobby/vite.config.ts --mode lobby --outDir dist-old-lobby` to keep a reference before rebuilding. Use a clean output directory for each build. The ordinary game and the lobby build with `?lobby=0` can both run the solo test. A host comparison requires the lobby mode in both builds. For overhead, A is the owner waiting alone and B is the same owner driving with a connected guest. The host still uses the live room loop in both cases.

The default comparison runs A1, B1, B2, A2 with 17 seconds of rest between trials. Each pair uses the same replay. The harness starts one isolated headless Chrome and a temporary loopback preview. It runs one renderer at a time. It checks for another Night Pass benchmark and requires three consecutive three-second readings at or below 30% background CPU with at least 4 GiB free. It stops at a single reading of 90% CPU or above, two consecutive readings above 74% CPU, or a reading below 3.6 GiB free. These are workload precautions, separate from the performance budget. Unset the LAN preview variables before running.

### Keep a baseline on each test machine

After a load cutoff, allow the machine to cool down. The rejected report keeps available load samples. For a fresh alternating comparison, `--tape dist-baseline-host/tape.json --cooldown 40` skips the recording boot and gives the machine 40 seconds of rest between drives. The cooldown can be extended to 120 seconds. Use a trusted tape from a previous run of the same course and physics. A saved baseline already includes its own tape. If a saved comparison fails, repeat with the two builds in alternating order before attributing the difference to code.

```sh
# Record two valid local reference runs, then compare a later build
pnpm perf:check --record --candidate dist-lobby --scenario host --out dist-baseline-host
pnpm perf:check --against dist-baseline-host/baseline.json --candidate dist-lobby --scenario host
```

Use a fresh output directory. Recording checks reference stability only. Saved comparisons reuse the original inputs and run the new candidate twice. Prefer the alternating test for review because it can reveal a thermal or background load change during the session. Never replace a known-good reference with an unreviewed candidate just to make a comparison pass.

The runner defaults to 1280 × 720. Pass `--height 900` for a **separate** 1600 × 900 baseline. Keep instrumented runs separate from `--frames-only` runs. The latter remove the extra CPU timing brackets and GPU result observer. Both modes retain timeline logging, game instrumentation and the workload checks.

## What is measured

- The reference autopilot records 5,400 fixed steps at 120 Hz from City distance 180 m, speed 18 m/s, realistic handling and automatic shifts. The timer covers seconds 4–44 of that 45-second cockpit drive. Low quality, 0.67 render scale, DPR 1, the same seeded randomness and uncapped rendering are used throughout. The game normally renders 858 × 482 internally at 720p. The harness fails closed if the selected mode, resolution or replay state changes.
- The solo case uses game replay. The host cases feed the same sampled controls through the lobby's input source. A lightweight second page sends real WebRTC bundles at about 30 Hz. The test starts the guest at the same pose half a second earlier. All 45 one-second position checks must agree within one micrometre, the guest must continuously advance and the opponent's body must be submitted to the main camera in at least 90% of sampled frames. Submission cannot establish how many pixels were visible. This test includes local transport and a second simulated car. A second player's full display, prediction costs, wide-area latency and relay service are outside its scope.
- FPS is the number of frame intervals divided by elapsed browser timeline time. Percentiles use nearest rank. Timeline intervals reflect drawn browser frames and include scheduling delays. They cannot measure physical presentation or input-to-photon latency. The refresh field is measured on a blank page in that browser session.
- CPU is the elapsed wall time of the render call. Simulation time is the sum of synchronous vehicle step times since the previous render, including both cars for the owner. The report also includes total vehicle step milliseconds per simulated second. The CPU timers have browser clock quantization and omit other game code. GPU time uses individual asynchronous results from the game's existing whole-frame timer. It attempts a sample every sixth draw when previous reads have completed. At least 100 samples, half the nominal cadence and 10% of samples in each quarter are required to quote GPU percentiles. CPU and GPU can overlap.
- A full run rejects hidden pages, dropped simulation time, failed modules, camera changes and incorrect final vehicle hashes. Solo runs also require the game's replay confirmation and zero impacts or respawns. Host runs check role, epoch, input acknowledgements, missed commands and traffic. Failed drive validation keeps collected frames and the error in an `*-invalid.json` file. A failure before capture may have no frame data.

## Decisions

The target is about **16.67 ms per frame**. The operational tolerance for the 60 FPS goal is at least 59 FPS, p95 at most 17.5 ms and at most 1% of intervals over 24 ms on **each** run. Losing a previously met goal is a regression. `--require60` also enforces the goal when the reference missed it. Without that flag, read the separate `target` fields before claiming 60 FPS.

These initial regression limits are review choices. They are not estimates of normal variation on every GPU. For a time metric with two limits, the increase must exceed both.

| Metric | Regression relative to its paired reference |
| --- | --- |
| FPS | More than 5% lower |
| Intervals over 24 ms | More than 2 percentage points higher |
| GPU median | More than 0.5 ms and 5% higher |
| Render CPU median | More than 0.75 ms and 10% higher |
| Simulation median per frame | More than 0.25 ms and 20% higher |
| Vehicle CPU time per simulated second | More than 15 ms and 20% higher. This covers fast displays where many frames contain no simulation tick |
| Frame or GPU p95 | More than 1 ms and 10% higher |
| Frame p99 | More than 2 ms and 20% higher, advisory only |

A repeated breach of the same non-advisory metric fails. A single breach or conflicting signals request another run. Frame p95 alone is advisory when all four percentiles are within 1 ms of a positive multiple of the browser's refresh interval. A freeze of at least 250 ms in each candidate run, or a 100 ms increase in either the longest interval or cumulative excess above 50 ms, also require a recheck. A reference spread over 5% of the faster FPS, 2 percentage points of slow frames or both 1 ms and 10% of median GPU time cannot earn a pass.

Missing WebGPU vendor, architecture or fallback status makes even a frames-only run inconclusive. If all runs lack usable GPU timers, the decision covers the remaining metrics only. A browser that schedules fewer than 59 animation callbacks per second can miss the absolute target even on a fast GPU.

The same hardware and software profile is required across all four runs. It includes the game WebGPU vendor and architecture, any model fields the browser exposes, a separate WebGL hint, CPU model and logical core count, OS, Chrome version, browser cadence, input digest, camera, scenario, instrumentation and rendering settings. Browser privacy controls can obscure the exact adapter. WebGL may select a different GPU on hybrid laptops. A matching profile cannot detect every driver, thermal, power or background change. After a hardware or browser change, measure a fresh reference on that machine. Never average the absolute FPS of different devices into a common pass.

| Exit | Meaning |
| --- | --- |
| 0 | Comparison passed, or recording validated. Check the separate 60 FPS result and any unavailable counters |
| 1 | Repeated regression or repeated required-target miss |
| 2 | Inconclusive or invalid. Inspect the reason and repeat under matched conditions |

The output directory defaults to `dist-performance-<timestamp>`. Keep the per-run JSON, tape, build digests and `comparison.json` together. Frame rows store simulation seconds, browser timeline milliseconds, renderer CPU milliseconds and vehicle CPU milliseconds. GPU rows store simulation seconds and total GPU milliseconds. Raw reports include machine and browser information. Keep those local. Regular `pnpm test` runs the small [comparison](../tools/performance/budget.test.mjs) and [statistics](../tools/performance/metrics.test.mjs) tests without launching Chrome. Run this hardware check explicitly for changes under review.

## Which pass costs what, and did a change help?

The check above answers for a whole drive. Three more tools look inside a frame. They work on every map, preset, size and camera view, and all of them draw the same steps of the same recorded drive, two simulation steps to a picture, whatever the speed of the build.

```sh
# Every render pass of one build on the graphics card, the processor's share, and 20 s in real time
node tools/performance/profile.mjs --build dist --sizes low:1280x720,medium:1920x1080 --out profile.json

# Two builds, frame for frame, drawing in turns in one browser
node tools/performance/pair.mjs --a dist-before --b dist-after --maps city --sizes low:1280x720

# Is it the same picture? Every byte of the canvas, on all maps and camera views. Exit code 1 if not
node tools/performance/frames.mjs --a dist-before --b dist-after --out differing-pictures

# What the main thread and the browser's other threads do. Build with: vite build --minify false
node tools/performance/processor.mjs --build dist-plain --out folder
```

- The game's own timers name six steps of a frame. `passes.mjs` gives every single pass a pair of timestamps, so the small passes hidden inside a step have a number each. The tools start Chrome with its WebGPU developer features, which makes the timestamps exact; a player's Chrome rounds them to about 0.066 ms.
- `pair.mjs` compares each frame of build B with the same frame of build A. The builds take turns every twelve frames, so heat, clocks and background work fall on both. It prints the middle difference with the range it falls into when the blocks of frames are drawn again at random, in how many blocks B was lower, and how far A is from itself between two rounds. It says *faster* or *slower* only if the range is clear of zero and at least 70% of the blocks agree. The processor's time also depends on how the browser compiled the page this time: use `--loads 4` for it, and it has to show in every loading.
- Lines that start with *before* are the time between one pass and the next, in which the card finishes, copies and changes targets. It is part of the frame and of no pass.
- `frames.mjs` compares the canvas, not the menus and read-outs over it. The same build can differ from itself after another loading, by one level of 255 in a few channels of ten thousand, so it loads the first build twice and says how far that is apart.
- They wait up to ten minutes for a quiet machine and give up after that. `NP_BENCH_WANTED` names a file that exists while they wait and measure, for other work to look for. `NP_BENCH_TURN=30-55` lets them begin only in those minutes of every hour. `frames.mjs` does neither: its result does not depend on how busy the machine is.
- **Look at the card's clocks in the output.** A card that idles between frames may stay at low clocks, and then every pass takes longer, some more than others. Two results are comparable only at the same clocks.

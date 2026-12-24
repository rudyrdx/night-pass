# Night Pass

A single-player driving game that runs in a browser tab: one car, a wet road at night, and your own best lap to beat. It is meant to look and sound like worn tape from a small camera inside the car.

![The city map from the driver's seat: neon signs reflected in a wet street, seen through a rainy windscreen](docs/screenshot-city.jpg)

**Play it: https://rudyrdx.github.io/night-pass/**

The first visit downloads about 45 MB. After that, starting took 12 to 17 seconds on the computer it was made on. Sound begins when you press a key.

This is an early play-test build. Please [say how it went](#feedback).

## What it needs

- **A desktop browser with WebGPU.** It has only been run in Chrome on Windows. A current Edge should work too; nothing else has been tried. A browser without a working WebGPU graphics card gets a message saying the game cannot run there.
- **Phones and tablets get a demo, not the game.** Opening the link on a phone offers the two maps and then plays a recorded film of the game drifting round a full lap (a lighter 60 frames-a-second file on phones; `?video=hq` asks for the 120 frames-a-second one, which is about 450 MB). If the film cannot be loaded, the game drives itself live instead, at the lowest quality; `?demo=live` asks for that directly. It has only been tried with phone emulation in desktop Chrome, never on a real phone, and it downloads about 40 MB once a map is chosen. On a computer, "Watch demo" on the standby screen, or `?demo=1` in the address, shows the same lap.
- **A graphics card around an NVIDIA GTX 1060 6 GB.** It is designed for that card at 1920x1080 and 72 frames a second. Whether it reaches that has not been measured properly yet.

If it runs slowly, try https://rudyrdx.github.io/night-pass/?quality=low, which leaves out some shadows and reflections.

## Controls

| Action | Keyboard | Controller (Xbox names) |
|---|---|---|
| Throttle | W / Up | RT |
| Brake; at a standstill, hold to reverse | S / Down | LT |
| Steer | A, D / Left, Right | Left stick |
| Handbrake | Space | A |
| Shift up, down | E, Q / full stop, comma | RB, LB |
| Pause and settings | Esc / P | Start |
| Restart the lap | Backspace | Back |
| Back to the last split | Enter | Y |
| Next camera: driver, dashboard, bumper | C | X |
| High beam | L | B |
| Best-lap ghost on or off | G | D-pad down |
| Music on or off, next track | M, N | D-pad left, right |
| Camera text on or off | H | D-pad up |
| Horn | B | Left stick press |

"Pause and settings" also leads to the settings for the controller, the volume, how worn the tape looks and how wide the picture is ("Field of view": 65 to 110 degrees from the driver's seat, 85 to begin with; the other cameras follow in proportion), and to these three for the car:

- **Drive mode.** Two cars to choose from; the start screen says which one is on.
  - **Arcade** (where everybody starts) is made for drifting: easy to get sideways, easy to hold there, hard to do perfectly. Slides score points.
  - **Realistic** is closer to a real car, with help to keep it from sliding. The times to beat belong to it.
- **Gear mode.** With **Automatic** the gearbox does the work; if you shift yourself, it takes over again about three seconds later. With **Manual** only you change gear, one up or one down at a time. There is no clutch pedal. The camera text shows the gear with an A or an M beside it.
- **Engine power.** From 80 to 400 hp, 130 as standard, from the next restart of the lap. With any other engine than the standard one the lap is marked as modified and wins no medal.

A new drive mode takes effect at once if the car is standing still, otherwise at the next restart of the lap. The pause screen says so while it waits. Best laps and ghosts are kept apart for each drive mode and each engine.

### The drift score

Only in Arcade. While you slide, points build up at the top of the picture: more for a larger angle and for more speed. Go straight into the next slide, or swing over to the other side, and a multiplier goes up. When the car comes straight again the points are kept. Touch a wall, spin or stop sideways, and they are lost. Each stretch of road pays once a lap, so going round in circles brings nothing. The points of a lap are added up at the line; the pause screen has the total so far and the best lap total for the map.

## Maps

- **Night Pass:** a 3.3 km circuit on a mountain road, with two tunnels.
- **Glass District:** a 3.1 km loop through a city at night.
- **Practice yard:** a wide, flat, wet apron for learning to slide, with a circle, a figure of eight and three bends taken from the two maps, painted with their walls as lines. Nothing to hit but cones. Enter (Y on a controller) marks where you are, Backspace (Back) puts you back there. The camera text shows the slide angle, and how the last slide and the last bend went. No laps, no medals.

Switch with "Map" on the pause screen, or open one directly: https://rudyrdx.github.io/night-pass/?map=city or https://rudyrdx.github.io/night-pass/?map=yard. Best laps and ghosts are kept separately for each map, in your browser only.

## Known to be rough

- The steering was reworked just before this build and has hardly been driven by hand.
- The sound has been checked with measurements, not yet by ear.
- No real controller has been tried, only simulated ones. Controllers and wheels with an unknown layout get a guessed layout and a guided set-up on the pause screen; "Copy for feedback" there copies what the browser sees, which is the most useful thing to paste into a report.
- The lap times to beat are provisional.
- The scenery on both maps is still being worked on.

More in the [release notes](docs/RELEASE-0.1.0.md).

## Feedback

[Fill in the play-test form](https://github.com/rudyrdx/night-pass/issues/new?template=playtest.yml). You need a GitHub account; one question is required and the rest are optional. The same link is on the pause screen.

## Run it on your own computer

You need [Node.js](https://nodejs.org) 22.12 or newer and [pnpm](https://pnpm.io) 10.

```
git clone https://github.com/rudyrdx/night-pass.git
cd night-pass
pnpm install
pnpm dev
```

Then open http://127.0.0.1:5173 in Chrome.

`pnpm test` runs the tests, `pnpm typecheck` checks the types, and `pnpm build` writes the files for a web server to `dist/`. To serve them from a folder of a site instead of its root, set `NP_BASE` to the name of the folder when building.

Most parts of the game have a page of their own under `demos/`, for example http://127.0.0.1:5173/demos/car.html.

### Two-driver playtest

Run `pnpm lobby` and open [Tandem](http://127.0.0.1:5190/?map=city&quality=low) in two visible windows. Create a room in one, then use its eight-character code in the other with the same course, handling and gearbox. Press **Esc** for room controls. This local experiment runs separately from the single-player site.

See the [playtest and handoff guide](docs/player-hosted-lobbies.md) and [hardware-specific performance checks](docs/performance-checks.md).

## How it is built

- Rendering: [three.js](https://threejs.org) with its WebGPU renderer and shaders written in TSL.
- Physics: a simulation of the car in TypeScript, written for this game.
- Sound: recordings played through Web Audio. The engine is built from short pieces cut out of recordings of a real car.
- Music: generated, not recorded. The tracks are written as [Strudel](https://strudel.cc) patterns and played by a small synthesiser in the game.

## Licence

Copyright (C) 2026 rudyrdx

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It is distributed without any warranty. The full text is in [LICENSE](LICENSE).

If you publish the game, changed or not, you must offer the people who play it the complete source code of your version under this same licence. Putting it on a website counts as publishing. The link to the source on the credits screen is there for that: point `SOURCE_URL` in `src/core/project.ts` at your own source.

Textures and recordings made by others keep their own licences. They are listed with their authors in [CREDITS.md](CREDITS.md).

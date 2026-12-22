# Night Pass

A single-player driving game that runs in a browser tab. You drive one car around a closed mountain circuit at night in the rain, seen and heard as if through a small camera inside the car, against your own best lap.

*Screenshot: to be added.*

## Run it

You need [Node.js](https://nodejs.org) 22.12 or newer and [pnpm](https://pnpm.io) 10.

```
pnpm install
pnpm dev
```

Then open http://127.0.0.1:5173 in Chrome.

## Controls

| Key | Action |
|---|---|
| W / Up | Throttle |
| S / Down | Brake |
| A, D / Left, Right | Steer |
| Space | Handbrake |
| E or . | Shift up |
| Q or , | Shift down |
| Backspace | Restart the lap |
| Enter | Back to the last split |
| B | Horn |
| C | Next camera: driver's head, dashboard, bumper |
| G | Best-lap ghost on or off |
| L | High beam |
| M | Music on or off |
| N | Next track |
| H | Overlay on or off |
| Esc or P | Pause and settings |

The car starts with an automatic gearbox. A gamepad with the standard layout is supported in code but has not been tried with a real one.

## What it needs

- A browser with WebGPU. It is developed in Chrome on Windows; other browsers have not been tried. There is no fallback without WebGPU.
- A graphics card around an NVIDIA GTX 1060 6 GB. That is the card it is designed for, at 1920x1080. Nothing slower has been tried. The aim there is 72 frames a second, which a full benchmark has not confirmed yet.

## State

Under construction. As of 22 December 2026:

- Working: the game starts, the car can be driven on the circuit with the keyboard, the recorded sounds load, and the music plays.
- Not yet final: the engine is cut from compressed previews of two recordings, to be replaced with the originals.
- Not yet passing: some of the tests.

## How it is built

- Rendering: [three.js](https://threejs.org) with its WebGPU renderer and shaders written in TSL.
- Physics: a custom simulation of the car in TypeScript, without a physics engine.
- Sound: real recordings played through Web Audio. The engine is built from short pieces cut out of recordings of a real car.
- Music: generated, not recorded. The tracks are written as [Strudel](https://strudel.cc) patterns and played by a small synthesiser in the game.
- Tools: TypeScript, Vite and Vitest. `pnpm test` runs the tests, `pnpm typecheck` checks the types, `pnpm build` makes the files for a web server.

Each part of the game has a page of its own under `demos/`, for example http://127.0.0.1:5173/demos/car.html.

## Licence

Copyright (C) 2026 **[COPYRIGHT HOLDER: fill in before publishing]**

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It is distributed without any warranty. The full text is in [LICENSE](LICENSE).

The licence follows from Strudel, which is part of the game and is under the same one. Anyone who publishes the game, changed or not, including as a website, must offer its players the complete source code of that version under this licence.

Textures and recordings made by others keep their own licences. They are listed with their authors in [CREDITS.md](CREDITS.md).

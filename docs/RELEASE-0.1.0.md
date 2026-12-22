# Night Pass 0.1.0

The first public build, for play-testing. It is early: the whole game is there to be driven, but much of it has been checked only by scripts and measurements, not by people.

Play: https://rudyrdx.github.io/night-pass/ (city map: https://rudyrdx.github.io/night-pass/?map=city)

It is made for a desktop browser with WebGPU and has only been run in Chrome on Windows, with an NVIDIA GTX 1060 6 GB. Without WebGPU it falls back to a plainer picture that has not been tested beyond the start screen.

## What is in this build

- Two maps: Night Pass, a 3.3 km mountain circuit with two tunnels, and Glass District, a 3.1 km city loop.
- Time attack against yourself: split times, a ghost of your best lap, and four times to beat on each map.
- One car, driven from the inside, with three cameras: driver, dashboard and bumper.
- An automatic gearbox that hands over when you shift, and driving aids that can be switched off.
- Keyboard and controller, with settings for the controller on the pause screen.
- Engine, tyre, rain and road sounds made from recordings, and a car stereo with seven generated tracks: four on the mountain, three in the city.
- A "Tape look" setting, from a clean picture to a worn one.

## Known to be rough

- **Handling.** With the driving aids off, the car spins if you throw it from one side to the other at 80 km/h or more. The handbrake turns the car but does not gain time in most corners.
- **Lap times to beat.** Gold may be too easy on the mountain, and the last one too hard on a keyboard.
- **Mountain.** The roadside is bare, so the headlights light the road and little else. The marker posts and reflectors are too many and too bright.
- **City.** Few lit shop fronts or windows at street level. One sign shines through the wall of the underpass, and light from signs can show as a flat rectangle on the instrument panel.
- **Wet road.** Signs and walls reflect in the wet road at the default quality, but pavements, kerbs and rails do not, and the reflections have only been judged from still frames, not in motion.
- **Engine sound.** It is cut from compressed previews of two recordings, not from the originals. When pulling away from a standstill you may hear it repeat.
- **Low quality.** `?quality=low` leaves out some shadows and reflections but does not lower the resolution yet.

## Not verified

- The frame rate, on any computer.
- Any browser other than Chrome, any system other than Windows, any other graphics card.
- A real controller, including steering feel and vibration. Only simulated ones were used.
- How the steering feels. It was reworked just before the release and tested with scripted drivers.
- How anything sounds: the mix was measured, not listened to.

## Feedback that would help most

1. Your graphics card and browser, and whether it ran smoothly.
2. How the car feels in the first five minutes. Can you keep it on the road? Does it do what you expect?
3. If you have a controller: which one, whether it was recognised, and how the steering and vibration feel.
4. Whether the engine sounds like a car, and whether anything is too loud or too quiet.
5. Whether the picture looks like a recording to you, or just hard to see.

Use the [play-test form](https://github.com/rudyrdx/night-pass/issues/new?template=playtest.yml). The game links to it from the pause screen and the credits.

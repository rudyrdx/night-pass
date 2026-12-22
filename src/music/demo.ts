/** Stand-alone page for listening: demos/music.html */
import { createMusic, type TapeName } from './index.ts';
import sodium from './tracks/sodium.ts?raw';
import aquaplane from './tracks/aquaplane.ts?raw';
import guardRail from './tracks/guard-rail.ts?raw';
import homeBeforeLight from './tracks/home-before-light.ts?raw';
import vacancy from './tracks/vacancy.ts?raw';
import overpass from './tracks/overpass.ts?raw';
import afterimage from './tracks/afterimage.ts?raw';

const code = { trance: [sodium, aquaplane, guardRail, homeBeforeLight], synthwave: [vacancy, overpass, afterimage] };
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const context = new AudioContext();
const tape = $<HTMLSelectElement>('tape');
const music = await createMusic({ context, volume: 0.8, tape: tape.value as TapeName });
tape.onchange = () => music.setTape(tape.value as TapeName);

// A rough door speaker, to judge the tracks the way the game will play them.
const low = new BiquadFilterNode(context, { type: 'highpass', frequency: 120 });
const high = new BiquadFilterNode(context, { type: 'lowpass', frequency: 7000 });
const honk = new BiquadFilterNode(context, { type: 'peaking', frequency: 1300, Q: 1, gain: 3 });
const scope = new AnalyserNode(context, { fftSize: 2048, smoothingTimeConstant: 0.7 });
low.connect(high).connect(honk).connect(scope);
scope.connect(context.destination);
const route = (car: boolean) => {
  music.output.disconnect();
  music.output.connect(car ? low : scope);
};
route(false);

const play = $<HTMLButtonElement>('play');
play.onclick = () => {
  void context.resume();
  if (music.position.playing) music.stop();
  else music.play();
  play.textContent = music.position.playing ? 'Stop' : 'Play';
};
$('next').onclick = () => music.next();
$<HTMLInputElement>('volume').oninput = (e) => music.setVolume(Number((e.target as HTMLInputElement).value));
$<HTMLInputElement>('speed').oninput = (e) => music.setOpen(Number((e.target as HTMLInputElement).value));
$<HTMLInputElement>('car').onchange = (e) => route((e.target as HTMLInputElement).checked);

let ready = false;
void music.ready.then(() => (ready = true));
const g = $<HTMLCanvasElement>('scope').getContext('2d')!;
const bins = new Uint8Array(scope.frequencyBinCount);
let shown: unknown = null;
const draw = () => {
  requestAnimationFrame(draw);
  const { index, bar, section } = music.position;
  const t = music.current;
  if (t !== shown) {
    shown = t;
    $('title').textContent = t.title;
    $('code').textContent = code[music.tape][index];
    $('code').scrollTop = 0;
  }
  $('where').textContent = ready
    ? `Track ${index + 1} of ${music.tracks.length}, ${t.bpm} bpm, ${Math.floor(t.seconds / 60)}:${String(Math.round(t.seconds % 60)).padStart(2, '0')}. Bar ${bar + 1} of ${t.bars}, ${section}`
    : 'getting the tracks ready';
  scope.getByteFrequencyData(bins);
  g.clearRect(0, 0, 900, 90);
  g.fillStyle = '#ffb35c';
  for (let x = 0; x < 90; x++) {
    // Logarithmic: 40 Hz on the left, 16 kHz on the right.
    const hz = 40 * Math.pow(400, x / 90);
    const v = bins[Math.min(bins.length - 1, Math.round((hz / context.sampleRate) * 2048))] / 255;
    g.fillRect(x * 10 + 1, 90 - v * 86, 8, v * 86);
  }
};
draw();
// For the automated check.
Object.assign(window, { music, context, scope });

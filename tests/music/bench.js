// Engine feasibility bench: what one bar of a full trance stack costs in Strudel's own synth.
import * as S from '@strudel/web';
S.miniAllStrings();
const { n, s, stack, sine, rand } = S;
const root = '<0 5 2 6>/2';
const layers = {
  arp: n('<0 4 7 2 9>*16').add(n(root)).scale('f#3:minor').s('sawtooth').lpf(sine.slow(8).range(500, 3000)).lpenv(2).lpd(0.12).decay(0.15).sustain(0.2).release(0.1).pan(rand).delay(0.4).room(0.3).orbit(3).gain(0.5),
  bass: n('[~ 0 0 0]*4').add(n(root)).scale('f#1:minor').s('sawtooth').lpf(700).lpenv(2).lpd(0.1).release(0.03).orbit(2).gain(0.8),
  chords: n('[0,2,4,7]').add(n(root)).scale('f#3:minor').s('supersaw').struct('x ~ ~ x ~ ~ x ~ x ~ ~ x ~ ~ x ~').lpf(3500).release(0.1).room(0.3).orbit(3).gain(0.5),
  lead: n('<[4@3 2@3 4@2] [7@3 6@3 4@2]>').scale('f#4:minor').s('supersaw').release(0.2).delay(0.4).orbit(3).gain(0.5),
  kick: s('sbd*4').decay(0.3).orbit(1),
  hats: s('[~ white]*4').hpf(8000).decay(0.06).sustain(0).orbit(1).gain(0.5),
  shaker: s('white*16').hpf(9000).decay(0.02).sustain(0).orbit(1).gain(0.2),
};
async function bench(names, seconds) {
  const cps = 138 / 240;
  const ac = new OfflineAudioContext(2, 48000 * seconds, 48000);
  // setAudioContext closes the context it replaces, which an offline one does not support.
  try { S.setAudioContext(null); } catch {}
  S.setAudioContext(ac);
  S.setSuperdoughAudioController(null);
  await S.loadWorklets();
  await S.registerSynthSounds();
  const p = stack(...names.map((k) => layers[k]));
  const chunk = 0.5; let notes = 0, main = 0, max = 0, done = 0;
  const sched = async (a, b) => {
    const haps = p.queryArc(a * cps, b * cps).filter((h) => h.hasOnset());
    for (const h of haps) {
      const t = performance.now();
      const pr = S.superdough(h.value, h.whole.begin.valueOf() / cps + 0.05, h.duration.valueOf() / cps, cps, h.whole.begin.valueOf());
      let d = performance.now() - t; await pr; d = performance.now() - t; main += d; max = Math.max(max, d); notes++;
    }
  };
  await sched(0, 1);
  let render = 0, prom;
  for (let t = chunk; t < seconds - 1; t += chunk) {
    const sp = ac.suspend(t);
    const t0 = performance.now();
    if (!prom) prom = ac.startRendering(); else ac.resume();
    await sp; render += performance.now() - t0;
    await new Promise((r) => setTimeout(r, 0));
    await sched(t + 0.5, t + 0.5 + chunk);
  }
  const t0 = performance.now(); ac.resume(); const buf = await prom; render += performance.now() - t0;
  const d = buf.getChannelData(0); let pk = 0, sq = 0; for (const x of d) { pk = Math.max(pk, Math.abs(x)); sq += x * x; }
  return { names: names.join('+'), seconds, notesPerSec: +(notes / seconds).toFixed(1), mainMsPerNote: +(main / notes).toFixed(3), mainMaxMs: +max.toFixed(2), mainMsPerSec: +(main / seconds).toFixed(2), audioThreadPct: +(render / (seconds * 10)).toFixed(2), peak: +pk.toFixed(2), rms: +Math.sqrt(sq / d.length).toFixed(3) };
}
window.bench = bench;
window.layers = { all: Object.keys(layers) };
window.run = async () => {
  const out = [];
  for (const set of [['kick', 'hats'], ['bass'], ['arp'], ['chords'], ['lead'], Object.keys(layers)]) {
    try { out.push(await bench(set, 20)); } catch (e) { out.push(set.join('+') + ' ' + (e.stack || e)); }
  }
  return out;
};
// Same machine, same moment: a plain native graph as a yardstick, and variants that show where the cost sits.
window.yardstick = async () => {
  const ac = new OfflineAudioContext(2, 48000 * 20, 48000);
  for (let i = 0; i < 20; i++) { const o = new OscillatorNode(ac, { type: 'sawtooth', frequency: 110 + i * 7 }); const f = new BiquadFilterNode(ac, { frequency: 1200 }); const g = new GainNode(ac, { gain: 0.03 }); o.connect(f).connect(g).connect(ac.destination); o.start(); }
  const t = performance.now(); await ac.startRendering(); return '20 osc+biquad+gain: ' + ((performance.now() - t) / 200).toFixed(2) + '%';
};
window.variants = async () => {
  Object.assign(layers, {
    arpDry: n('<0 4 7 2 9>*16').scale('f#3:minor').s('sawtooth').release(0.1),
    arpFilter: n('<0 4 7 2 9>*16').scale('f#3:minor').s('sawtooth').release(0.1).lpf(1500),
    arpFilterEnv: n('<0 4 7 2 9>*16').scale('f#3:minor').s('sawtooth').release(0.1).lpf(1500).lpenv(2).lpd(0.1),
    arpRoom: n('<0 4 7 2 9>*16').scale('f#3:minor').s('sawtooth').release(0.1).room(0.3),
    chordsDry: n('[0,2,4,7]').scale('f#3:minor').s('supersaw').struct('x ~ ~ x ~ ~ x ~ x ~ ~ x ~ ~ x ~').release(0.1),
    padDry: n('[0,2,4,7]').scale('f#3:minor').s('supersaw'),
  });
  const out = [await window.yardstick()];
  for (const k of ['arpDry', 'arpFilter', 'arpFilterEnv', 'arpRoom', 'chordsDry', 'padDry']) { const r = await bench([k], 12); out.push([k, r.audioThreadPct + '%', r.notesPerSec + ' notes/s'].join(' ')); }
  out.push(await window.yardstick());
  return out;
};

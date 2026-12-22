import type { Hints } from './controls';
import { button, chars, el } from './dom';
import { CharLine } from './chargen';
import type { BenchmarkResult } from './ports';

const whole = new Intl.NumberFormat('en');

/** The numbers handed over, as a plain list. */
export function createBenchmark(hints: Hints, back: () => void) {
  const list = el('div');
  const close = new CharLine();
  const refresh = () => close.set(`${hints.back()} `, ['close', 'dim']);
  refresh();
  const element = el('section', 'np-panel np-bench', list, el('div', 'np-gap'), button('Close', back, close.element));
  element.setAttribute('role', 'dialog');
  element.setAttribute('aria-label', 'Benchmark result');
  element.hidden = true;

  const ms = (v: number) => `${v.toFixed(1)} ms`;
  return {
    element,
    refresh,
    open(r: BenchmarkResult) {
      const rows: [string, string][] = [
        ['Median frame', ms(r.frameMs.p50)],
        ['95th percentile', ms(r.frameMs.p95)],
        ['99th percentile', ms(r.frameMs.p99)],
      ];
      if (r.frameMs.max !== undefined) rows.push(['Longest frame', ms(r.frameMs.max)]);
      rows.push(['Draw calls', whole.format(r.drawCalls)]);
      if (r.triangles !== undefined) rows.push(['Triangles', whole.format(r.triangles)]);
      if (r.renderSize) rows.push(['Rendered at', r.renderSize.join(' x ')]);
      if (r.frames !== undefined) rows.push(['Frames', whole.format(r.frames)]);
      if (r.seconds !== undefined) rows.push(['Seconds', r.seconds.toFixed(0)]);
      rows.push(['Graphics', r.gpu]);
      list.replaceChildren(...rows.map(([name, value]) => chars([name.padEnd(17), 'dim'], value)));
      element.hidden = false;
    },
    close() {
      element.hidden = true;
    },
  };
}

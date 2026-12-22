/** The parts of Strudel this module uses. The package ships no types. */
declare module '@strudel/web' {
  // Patterns are heavily dynamic (hundreds of chained controls), so they stay `any` here.
  export type Pattern = any;
  export const n: (p: any) => Pattern;
  export const s: (p: any) => Pattern;
  export const note: (p: any) => Pattern;
  export const stack: (...p: any[]) => Pattern;
  export const sine: Pattern;
  export const saw: Pattern;
  export const tri: Pattern;
  export const rand: Pattern;
  export const perlin: Pattern;
  export const silence: Pattern;
  export function noteToMidi(name: string): number;
  export function miniAllStrings(): void;
}

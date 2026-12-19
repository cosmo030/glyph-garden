// The Shore's colours through the day, for when Colours follow the clock is on.
//
// The canvas stays near-black at every hour so the luminous ASCII characters keep their high-contrast
// aerial look and white page text stays effortless to read. Across the day the glyph hues shift
// gently from cool moonlit silver-teal and slate sand at night to sea-glass aqua and warm bronze sand
// by day and amber-lit foam at sunset.
import { hexToRgb, type RGB } from '../render/color';

/** The coastal glyph colours of one moment, written in place by `shorePaletteAt` (no allocation). */
export type ShoreColors = {
  deep: RGB;
  teal: RGB;
  aqua: RGB;
  foam: RGB;
  sand: RGB;
  wetSand: RGB;
};

type Key = [time: string, deep: string, teal: string, aqua: string, foam: string, sand: string, wetSand: string];

// prettier-ignore
const KEYS: Key[] = [
  //  time     deep       teal       aqua       foam       dry sand   wet sand
  ['00:00', '#19455e', '#33839c', '#7bc4d4', '#e4eff8', '#9c866c', '#242a32'], // midnight
  ['04:00', '#19455e', '#33839c', '#7bc4d4', '#e4eff8', '#9c866c', '#242a32'],
  ['05:30', '#1f4c63', '#4290a3', '#98ced4', '#f2e4de', '#c79878', '#302728'], // dawn
  ['07:00', '#1d596e', '#3ea1ab', '#8edcd6', '#f7f3ee', '#d6a674', '#332a21'], // morning light
  ['09:30', '#1a5c70', '#3badb3', '#86e3dc', '#f6fafa', '#d6a36a', '#30271e'], // day
  ['16:00', '#1a5c70', '#3badb3', '#86e3dc', '#f6fafa', '#d6a36a', '#30271e'],
  ['18:00', '#224963', '#4c91a3', '#a6cfd1', '#f7e6d4', '#e09b5e', '#36261e'], // golden hour
  ['19:30', '#1d405c', '#3e7d96', '#8cb9cc', '#ece0d9', '#ba8a69', '#2b2324'], // dusk
  ['21:30', '#19455e', '#33839c', '#7bc4d4', '#e4eff8', '#9c866c', '#242a32'], // night
];

// Parsed once at load: minutes since midnight and the six RGB colours
const PARSED = KEYS.map(([time, ...rest]) => {
  const [h, m] = time.split(':').map(Number);
  const colours = rest.map((c) => hexToRgb(c));
  return { at: h! * 60 + m!, colours };
});

/** Fresh ShoreColors to write into (call once, then reuse). */
export function makeShoreColors(): ShoreColors {
  return {
    deep: [0, 0, 0],
    teal: [0, 0, 0],
    aqua: [0, 0, 0],
    foam: [0, 0, 0],
    sand: [0, 0, 0],
    wetSand: [0, 0, 0],
  };
}

/** Writes the coastal glyph colours for `minutes` since midnight into `out` with smoothstep blending. */
export function shorePaletteAt(minutes: number, out: ShoreColors): ShoreColors {
  const day = 24 * 60;
  const t = ((minutes % day) + day) % day;
  let a = PARSED.length - 1;
  for (let i = 0; i < PARSED.length; i++) if (PARSED[i]!.at <= t) a = i;
  const b = (a + 1) % PARSED.length;
  const ka = PARSED[a]!;
  const kb = PARSED[b]!;
  const span = (kb.at - ka.at + day) % day || day;
  const u = ((t - ka.at + day) % day) / span;
  const s = u * u * (3 - 2 * u);
  const ca = ka.colours;
  const cb = kb.colours;
  mix(out.deep, ca[0]!, cb[0]!, s);
  mix(out.teal, ca[1]!, cb[1]!, s);
  mix(out.aqua, ca[2]!, cb[2]!, s);
  mix(out.foam, ca[3]!, cb[3]!, s);
  mix(out.sand, ca[4]!, cb[4]!, s);
  mix(out.wetSand, ca[5]!, cb[5]!, s);
  return out;
}

/** Writes the blend of a and b (s from 0 to 1) into out. */
function mix(out: RGB, a: RGB, b: RGB, s: number) {
  out[0] = a[0] + (b[0] - a[0]) * s;
  out[1] = a[1] + (b[1] - a[1]) * s;
  out[2] = a[2] + (b[2] - a[2]) * s;
}

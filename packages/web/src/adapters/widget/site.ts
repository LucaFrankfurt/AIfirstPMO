/**
 * The site's colour, turned into the window's.
 *
 * One colour is given and four jobs want one: a filled button, the ink on it, a
 * tint to stand things on, and words. Used raw for all four, a yellow site had
 * a yellow it could not read on white, and a pale tint made of a dark red was
 * pink for one site and mud for the next. So the fill is the site's own, and
 * the rest is derived from it and checked against what it lands on.
 */

const rgb = (hex: string): number[] => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
const linear = (value: number): number => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((value) => linear(value / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(one: string, other: string): number {
  const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

/** `share` of one colour in another, both `#rrggbb`. */
export const mix = (one: string, other: string, share: number): string =>
  `#${rgb(one).map((value, at) => Math.round(value * share + rgb(other)[at] * (1 - share)).toString(16).padStart(2, '0')).join('')}`;

/**
 * Black or white, whichever has more contrast on the site's colour.
 *
 * Compared, not cut at a guess: the cut used to be at luminance 0.4, which put
 * white on a mid red (#e5383b) at 4.2:1 — below what text needs — where black
 * reads at 5:1. Pure black and white, because whichever wins then clears 4.5:1
 * on every colour there is.
 */
export const inkFor = (hex: string): string => (contrast(hex, '#000000') > contrast(hex, '#ffffff') ? '#000000' : '#ffffff');

/**
 * The site's colour as words on `ground`: moved towards black or white, a step
 * at a time, until it reads. A site whose colour already reads keeps it.
 */
export function wordsOf(hex: string, ground: string): string {
  const towards = luminance(ground) > 0.3 ? '#000000' : '#ffffff';
  for (let share = 1; share > 0; share -= 0.05) {
    const candidate = mix(hex, towards, share);
    if (contrast(candidate, ground) >= 4.6) return candidate;
  }
  return towards;
}

/** The window's own grounds, as `app.css` has them; what the tint is mixed into. */
const GROUND = { light: '#ffffff', dark: '#12272c' } as const;

/**
 * Below this a colour cannot be told from the page: `#fff7ed`, which a site
 * uses for its visitors' own lines, stands at 1.06 on white.
 */
const SEEN = 1.25;

/** What the window sets on its root for a site's colour. Nothing for a widget without one: it keeps Kolibri's. */
export function siteColours(hex: string | null, dark: boolean): Record<string, string> {
  if (!hex) return {};
  const ground = dark ? GROUND.dark : GROUND.light;
  // A colour that pale is the tint already: a tenth of it was no tint at all,
  // and the site's letter stood in a square nobody could see. And a button in
  // it looked switched off, so what is pressed takes the colour as words.
  const faint = contrast(hex, ground) < SEEN;
  const tint = faint ? hex : mix(hex, ground, dark ? 0.22 : 0.11);
  const fill = faint ? wordsOf(hex, hex) : hex;
  const ink = inkFor(hex);
  return {
    // The app's own names, so links, rings and tints inside a message follow without knowing.
    '--accent': wordsOf(hex, tint),
    '--accent-soft': tint,
    '--accent-fg': dark ? '#000000' : '#ffffff',
    '--thread-accent': fill,
    '--thread-ring': wordsOf(hex, ground),
    '--thread-accent-fg': inkFor(fill),
    '--thread-mine-bg': hex,
    '--thread-mine-fg': ink,
    '--thread-mine-meta': ink === '#ffffff' ? 'rgb(255 255 255 / 75%)' : 'rgb(0 0 0 / 60%)',
  };
}

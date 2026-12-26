import { dueTone, isDoneGroup, monthOf, type Priority, todayIn } from '@kolibri/shared';
import { currentLocale, type TranslationKey } from '../i18n/i18n';
import { now } from '../sync/clock';

export const PRIORITY_COLOR: Record<Priority, string> = {
  // How much, in one ink: the bars already say it by their number. Orange,
  // yellow and blue beside them put three more colours in every row of every
  // list, and none of the three meant what it means anywhere else here.
  urgent: 'var(--danger)',
  high: 'var(--fg)',
  medium: 'var(--fg)',
  low: 'var(--fg)',
  none: 'var(--fg-muted)',
};

/* -------------------------------------------------------------------- dates */

/** The reader's own calendar day; UTC's is yesterday or tomorrow for hours at a time. */
export const today = (): string => todayIn();

export function shortDate(value?: string | number | null): string {
  if (!value) return '';
  const date = typeof value === 'number' ? new Date(value) : new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return '';
  // The reader's own calendar decides what "this year" is, the way it does in
  // `longDate` — a year is read off the wall, not off the server.
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(currentLocale(), { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}

/**
 * A month, named.
 *
 * `shortDate` on the first of the month gives "Aug 1", which is the right
 * label for a point on a cumulative chart and the wrong one for a bucket a
 * whole month wide: it names a day the money did not necessarily move on.
 * Anywhere a month is the unit — a heading, a description written into the
 * ledger — it should read as one.
 */
export function monthName(month: string): string {
  const date = new Date(`${month}-01T00:00:00`);
  if (Number.isNaN(date.getTime())) return month;
  return date.toLocaleDateString(currentLocale(), { month: 'long', year: 'numeric' });
}

/**
 * A run of months, the way it is said: a whole year is the year, the rest is
 * `Mar – Sep 2026`. A budget's row carried `2026-01 → 2026-12`, which is what
 * the column holds and not what anybody calls it.
 */
export function monthSpan(from: string, to: string): string {
  const [start, end] = [new Date(`${from}-01T00:00:00`), new Date(`${to}-01T00:00:00`)];
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return `${from} – ${to}`;
  if (from.slice(0, 4) === to.slice(0, 4) && from.endsWith('-01') && to.endsWith('-12')) return from.slice(0, 4);
  return new Intl.DateTimeFormat(currentLocale(), { month: 'short', year: 'numeric' }).formatRange(start, end);
}

/**
 * The whole moment, spelled out.
 *
 * "3 minutes ago" is the right thing to read and the wrong thing to rely on:
 * it is computed once at render and quietly goes stale, and it cannot answer
 * "was that before or after the deploy". This is what hangs off a hover.
 */
export function exactTime(timestamp?: number | null): string {
  if (!timestamp) return '';
  return new Date(timestamp).toLocaleString(currentLocale(), { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * When, in the width a list row can spare: a clock time for today, a date
 * before that. The unit carries the age, so no row has to say "yesterday".
 */
export function briefWhen(timestamp?: number | null): string {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  if (date.toDateString() === new Date().toDateString()) {
    return date.toLocaleTimeString(currentLocale(), { hour: 'numeric', minute: '2-digit' });
  }
  return shortDate(timestamp);
}

/**
 * Just the clock, for the corner of a message.
 *
 * The date is not repeated on every line because the divider above the day's
 * first message already said it, and a bubble has room for four characters
 * rather than fourteen. The whole moment is on the hover.
 */
export function clockTime(timestamp?: number | null): string {
  if (!timestamp) return '';
  return new Date(timestamp).toLocaleTimeString(currentLocale(), { hour: 'numeric', minute: '2-digit' });
}

/** A day named in full, for the line that separates one from the next. */
export function longDate(timestamp?: number | null): string {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(currentLocale(), {
    weekday: 'long', day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }),
  });
}

/**
 * How long ago, in words — counted on the clock the timestamp was stamped on.
 *
 * `now()` rather than `Date.now()`, and that is the whole of what used to be
 * wrong here: every instant this renders was stamped by the server, and the
 * browser was measuring them against itself. Where the two machines disagreed
 * by five minutes — a container whose host had suspended, a laptop nobody had
 * pointed at NTP — a task saved a second ago read "vor 5 Minuten", and so did
 * everything else on the screen, because the difference is the same everywhere.
 * The arithmetic below was never the bug and changing it could not have fixed
 * one; see `kernel/sync/clock.ts`.
 */
export function relativeTime(timestamp?: number | null): string {
  if (!timestamp) return '';
  const diff = timestamp - now();
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 31_536_000_000], ['month', 2_592_000_000], ['week', 604_800_000],
    ['day', 86_400_000], ['hour', 3_600_000], ['minute', 60_000],
  ];
  const formatter = new Intl.RelativeTimeFormat(currentLocale(), { numeric: 'auto' });
  for (const [unit, ms] of units) {
    if (Math.abs(diff) >= ms) return formatter.format(Math.round(diff / ms), unit);
  }
  return formatter.format(0, 'second');
}

/**
 * What to colour a due date, or nothing.
 *
 * The rule is `dueTone` in `@kolibri/shared`, so this and the assistant's
 * at-risk report agree about what late means — including that finished work is
 * not late, which is the disagreement they used to have: a task shipped in
 * January was painted red for ever, because a bare date was all this looked at.
 * The state group is therefore no longer optional.
 *
 * The classes are Tailwind utilities rather than hand-written rules on purpose.
 * They were `.due-overdue` and `.due-today`, and they had no effect at all: the
 * chip these land on already carries `text-soft` from `chipVariants`, and a
 * utility beats a plain rule. `cn` merges through `twMerge`, which drops the
 * loser — which is the whole reason `cn` exists.
 */
export function dueClass(due: string | null | undefined, group: string | null | undefined): string {
  const tone = dueTone(due, group, today());
  return tone === 'overdue' ? 'text-danger' : tone === 'today' ? 'text-warn' : '';
}

/**
 * A due date in the words somebody would use for it, where there are any.
 *
 * "2 days late", "Today", "Tomorrow" — and nothing for the rest, which are
 * written as a date. The colour above says the same thing a second time, so it
 * is never the only signal (UX-10); the words are what the clock icon and the
 * hidden "Overdue" used to stand in for.
 */
export function dueWord(
  due: string | null | undefined, group: string | null | undefined,
): { key: TranslationKey; count?: number } | null {
  const day = today();
  const tone = dueTone(due, group, day);
  if (tone === 'overdue') return { key: 'due.late', count: daysBetween(due!, day) };
  if (tone === 'today') return { key: 'due.today' };
  // Finished work has no tomorrow to be warned of.
  return due && !isDoneGroup(group) && daysBetween(day, due) === 1 ? { key: 'due.tomorrow' } : null;
}

/** Whole days from one ISO date to another. Dates, not instants: no clock change is in it. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86_400_000);

/** How many days ahead "due soon" looks. The number is `shared`'s, because the server reads the same views. */
export { HORIZON_DAYS } from '@kolibri/shared';

/** A day, shifted. The sum is on the calendar, so it does not drift over a clock change. */
export function shiftDay(day: string, count: number): string {
  const at = new Date(`${day}T00:00:00.000Z`);
  at.setUTCDate(at.getUTCDate() + count);
  return at.toISOString().slice(0, 10);
}

/** The day a month opens on: the one that was picked, or today. A form says "none" with an empty text as often as with null. */
export const opensOn = (picked: string | null | undefined): string => picked || today();

/** The Monday on or before a day. Weeks here start on one, in all three languages. */
export const mondayOf = (day: string): string => shiftDay(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

/** One month as weeks, whole ones, so a week is a row and never half of one. */
export function weeksOf(day: string): string[][] {
  const month = monthOf(day);
  const weeks: string[][] = [];
  for (let at = mondayOf(`${month}-01`); at.slice(0, 7) <= month; at = shiftDay(at, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, index) => shiftDay(at, index)));
  }
  return weeks;
}

/** A day by its name while it is close enough to have one: "Fri, 25 Dec". */
export function dayLabel(day: string): string {
  const at = new Date(`${day}T00:00:00`);
  if (Number.isNaN(at.getTime())) return day;
  return Math.abs(daysBetween(today(), day)) > 180 ? shortDate(day)
    : at.toLocaleDateString(currentLocale(), { weekday: 'short', day: 'numeric', month: 'short' });
}

/** Today, the way a page about it is headed: "Wednesday, 23 December". */
export const dayName = (short = false): string =>
  new Date(`${today()}T00:00:00`).toLocaleDateString(currentLocale(), {
    weekday: 'long', day: 'numeric', month: short ? 'short' : 'long',
  });

/* ------------------------------------------------------------------ people */

export function initials(name?: string | null): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

/**
 * The relative luminance of an `hsl(hue 62% l%)`, for the contrast maths below.
 *
 * Only the two numbers this file actually varies are parameters; saturation is
 * fixed, so this is a small function rather than a colour library.
 */
function luminance(hue: number, lightness: number): number {
  const l = lightness / 100;
  const chroma = 0.62 * Math.min(l, 1 - l);
  const at = (n: number): number => {
    const k = (n + hue / 30) % 12;
    const channel = l - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return channel <= 0.03928 / 1 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * at(0) + 0.7152 * at(8) + 0.0722 * at(4);
}

/**
 * How dark this hue has to be for white initials to be readable on it.
 *
 * A fixed lightness cannot work: at 52% a blue avatar gave white 6.7:1 and a
 * yellow-green one gave 1.6 — the same number, wildly different results,
 * because lightness is not brightness. So the lightness is solved per hue for
 * 4.5:1 and capped at the old 52%, which leaves every avatar that already
 * worked exactly as it was and only darkens the ones that did not.
 */
function darkEnough(hue: number): number {
  let low = 5;
  let high = 52;
  // Sixteen halvings put this inside a hundredth of a percent, which is far
  // finer than the eye or the hex rounding that follows.
  for (let i = 0; i < 16; i++) {
    const mid = (low + high) / 2;
    // 4.6, not 4.5: rounding the answer to a tenth of a percent moves it by a
    // hundredth or so, and solving for the floor exactly landed every avatar
    // on 4.48 — passing the maths and failing the check.
    if (1.05 / (luminance(hue, mid) + 0.05) >= 4.6) low = mid;
    else high = mid;
  }
  return low;
}

/** Stable colour derived from an id, so avatars stay recognisable. */
export function colorFor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue} 62% ${darkEnough(hue).toFixed(1)}%)`;
}

export const bytes = (size: number): string => {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
};

export const pluralize = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;


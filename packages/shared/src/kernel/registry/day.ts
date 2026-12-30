/** Today as somebody's own calendar has it, not UTC's. */

const formats = new Map<string, Intl.DateTimeFormat | null>();

function formatFor(zone: string): Intl.DateTimeFormat | null {
  if (!formats.has(zone)) {
    try {
      formats.set(zone, new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }));
    } catch {
      formats.set(zone, null);
    }
  }
  return formats.get(zone) ?? null;
}

/**
 * A plain day as a language writes it, with its year: it goes into a sentence
 * somebody keeps, and "14 March" is another day next year. It is not an
 * instant, so no zone may move it.
 */
export function sayDay(iso: string, locale: string): string {
  const at = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(at.getTime()) ? iso : new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(at);
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** The hour of the day, 0 to 23, at `at` in an IANA zone; the runtime's own zone when none is given or it is unknown. */
export function hourIn(zone?: string | null, at: number = Date.now()): number {
  if (!zone || !formatFor(zone)) return new Date(at).getHours();
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(at));
}

/** `YYYY-MM-DD` at `at` in an IANA zone; the runtime's own zone when none is given or it is unknown. */
export function todayIn(zone?: string | null, at: number = Date.now()): string {
  const format = zone ? formatFor(zone) : null;
  if (!format) {
    const date = new Date(at);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }
  const parts = format.formatToParts(at);
  const part = (type: string) => parts.find((each) => each.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

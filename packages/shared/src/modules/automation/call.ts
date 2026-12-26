/**
 * Reading a call from another system.
 *
 * Pure, and shared, because it is asked twice: by the server about the call
 * that has just arrived, and by the editor about the last one that did, so
 * that "this one would have set it off" is the same answer in both places.
 */
import type { CallMatch, RuleWhen } from '../../kernel/registry/rules.ts';
import { valueAt } from './vocabulary.ts';

/** Entries of one list a rule runs for. A monitor with more to say than this has something else wrong. */
export const MAX_ENTRIES = 50;

const plain = (value: string): string => value.trim().toLowerCase();

/** Whether a call holds one of the values asked for. With none given, the field only has to be there. */
export function fits(body: unknown, match: CallMatch): boolean {
  const value = valueAt(body, match.path);
  if (value === undefined) return false;
  const wanted = match.is.map(plain).filter(Boolean);
  return !wanted.length || wanted.includes(plain(value));
}

/** The first thing asked of a call that does not hold, and what stood there instead. */
export function misfit(body: unknown, match: readonly CallMatch[] | undefined): { path: string; is: string[]; was: string | null } | null {
  const missed = (match ?? []).find((entry) => !fits(body, entry));
  return missed ? { path: missed.path, is: missed.is, was: valueAt(body, missed.path) ?? null } : null;
}

/** The same body with something else at this place. Only the way there is copied. */
function placed(body: unknown, path: readonly string[], value: unknown): unknown {
  if (!path.length) return value;
  const [key, ...rest] = path;
  if (Array.isArray(body)) return body.map((entry, index) => (String(index) === key ? placed(entry, rest, value) : entry));
  const from = body as Record<string, unknown>;
  return { ...from, [key]: placed(from[key], rest, value) };
}

/**
 * A call as a rule reads it: once, or once for each entry of the list it was
 * pointed into.
 *
 * Alertmanager and Grafana send several alerts in one call, and the field
 * somebody picked is the first one's — `alerts.0.fingerprint`. Each entry then
 * takes the place of the picked one, so every other path in the rule goes on
 * meaning the alert it is about. The key says which list, and without one the
 * first field that is asked for something: "only when it is critical" is asked
 * of the second alert as well.
 *
 * `left` is how many there were beyond what one rule runs for.
 */
export function entriesOf(body: unknown, when: Pick<Extract<RuleWhen, { on: 'call' }>, 'key' | 'match' | 'tasks_in' | 'done'>): { entries: unknown[]; left: number } {
  const path = (when.key ?? [...(when.match ?? []).map((entry) => entry.path), ...(when.tasks_in ?? []), ...(when.done ? [when.done.path] : [])]
    .find((one) => one.split('.').some((part) => /^\d+$/.test(part))))?.split('.') ?? [];
  let left = 0;
  const entries = path.reduce<unknown[]>((views, part, at) => {
    if (!/^\d+$/.test(part)) return views;
    const all = views.flatMap((view) => {
      const list = path.slice(0, at).reduce<unknown>((inner, step) => (
        inner !== null && typeof inner === 'object' && Object.prototype.propertyIsEnumerable.call(inner, step) ? (inner as Record<string, unknown>)[step] : undefined
      ), view);
      if (!Array.isArray(list) || !(Number(part) < list.length)) return [view];
      // Not placed before they are counted: a list of a million would be a million copies.
      left += Math.max(0, list.length - MAX_ENTRIES);
      return list.slice(0, MAX_ENTRIES).map((entry) => placed(view, path.slice(0, at + 1), entry));
    });
    left += Math.max(0, all.length - MAX_ENTRIES);
    return all.slice(0, MAX_ENTRIES);
  }, [body]);
  return { entries, left };
}

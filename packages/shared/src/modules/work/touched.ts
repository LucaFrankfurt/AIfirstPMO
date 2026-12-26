/**
 * Whether a change to a task is somebody touching it.
 *
 * "Untouched for fourteen days" is read by two sides: the server, which keeps
 * the date, and a device without a connection, where a task somebody has just
 * dealt with should leave the list of stuck work now and not in the evening.
 * So what counts is said once, here.
 */

/** What moves about a task when nobody has touched it: its place in a list, and what the server keeps count of. */
const UNTOUCHED = new Set(['sort_order', 'subscribers', 'completed_at', 'state_since', 'touched_at']);

/**
 * A value as the trail writes it down: text, and an empty list like no answer
 * at all. A list is an array on a device and its JSON in the database, and
 * this reads both the same.
 */
export const asTrail = (value: unknown): string => {
  const text = Array.isArray(value) ? JSON.stringify(value) : String(value ?? '');
  return text === '[]' ? '' : text;
};

/** The fields of a change that say something new about the task: none, and nobody has touched it. */
export const touchedFields = (task: object, change: Record<string, unknown>): string[] => Object.keys(change).filter((field) =>
  !UNTOUCHED.has(field) && change[field] !== undefined && asTrail(change[field]) !== asTrail((task as Record<string, unknown>)[field]));

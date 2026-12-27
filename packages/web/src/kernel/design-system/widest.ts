/** How many of a column are tried. Letters are not equally wide, so the longest word is only nearly always the widest. */
const TRIED = 6;

/**
 * The rows with the longest texts in one column, each text once.
 *
 * Told by the text and not measured: this is asked over the whole of a list
 * that is too long to be drawn, for the browser to measure the few that come
 * out of it.
 */
export function widest<T>(rows: readonly T[], text: (row: T) => string): T[] {
  const longest = new Map<string, T>();
  let shortest = '';
  for (const row of rows) {
    const own = text(row);
    if (!own || longest.has(own) || (longest.size === TRIED && own.length <= shortest.length)) continue;
    longest.set(own, row);
    if (longest.size > TRIED) longest.delete(shortest);
    shortest = [...longest.keys()].reduce((least, one) => (one.length < least.length ? one : least));
  }
  return [...longest.values()];
}

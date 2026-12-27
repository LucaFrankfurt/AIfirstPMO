/**
 * The tasks ticked on the screen, for what stands outside of it.
 *
 * A selection is the state of one list, and the search palette is no part of
 * that list. It opens over it with the selection standing, and somebody who
 * types a button's name there means the button in the bar behind: read only
 * for the open task, it offered none and led into the settings instead.
 *
 * Asked once, when the palette opens. Nothing behind it can be ticked then.
 */
let ticked: readonly string[] = [];

export const tickedTasks = (): readonly string[] => ticked;

/** Said by the bar over a selection for as long as it is there. Returns the end of it. */
export function sayTicked(ids: readonly string[]): () => void {
  ticked = ids;
  return () => { if (ticked === ids) ticked = []; };
}

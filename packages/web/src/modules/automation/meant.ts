/**
 * What somebody has answered a button's questions with, the name still
 * standing in a box included.
 *
 * One name left in the list is that person, as it is with Enter. More than one,
 * or none, is a question back. A name that was typed and then not taken used to
 * leave the task with nobody on it, under a message that read like a success —
 * and on a phone, where nothing says "press Enter", that was the ordinary way.
 */
export interface Typed {
  /** What stands in the box. */
  text: string;
  /** The people it leaves in the list. */
  ids: string[];
}

export function meant(answers: Record<string, string>, typed: Record<string, Typed>): { answers: Record<string, string>; /** Questions nobody can tell the answer to. */ unclear: string[] } {
  const out = { ...answers };
  const unclear: string[] = [];
  for (const [id, { text, ids }] of Object.entries(typed)) {
    if (!text.trim() || ids.includes(answers[id])) continue;
    if (ids.length === 1) [out[id]] = ids;
    else unclear.push(id);
  }
  return { answers: out, unclear };
}

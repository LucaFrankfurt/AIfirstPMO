/**
 * `{@richard}`: a line of a page that belongs to somebody.
 *
 * Written into the text rather than kept beside it, and that is the decision
 * the rest of this follows from. An audit with twenty findings and an owner on
 * each is a document with an owner column, and the owner has to be where the
 * finding is: in the export, in the page's history, in `git diff`, in what an
 * assistant reads over MCP — and on the line, so that moving the finding moves
 * its owner. A row beside the page would have to be found again after every
 * edit, the way an anchored comment is, and would be missing from every copy
 * of the page that left the app.
 *
 * Braces, like `{48%}`: that is how this dialect spells a thing drawn inline
 * that is not text. A bare `@richard` already means something else — it tells
 * Richard he was named — and an assignment is not a mention: it is a claim
 * about who has the line, and it stays true until somebody changes it.
 *
 * This file is the syntax and the people it names. Reading a page's lines and
 * rewriting them is `assign.ts`; drawing the chip is the renderer's.
 */

import { handleFor, resolveHandle, type Handleable } from '../../kernel/identity/handles.ts';

/**
 * Who a marker names is the kernel's question (`kernel/identity/handles.ts`),
 * answered once for a mention and an owner alike. Re-exported here because a
 * line's owner is where most callers come from.
 */
export { handleFor, resolveHandle };

/** Somebody a marker can name. */
export type Assignable = Handleable;

/**
 * A handle: letters in any script, digits, and the punctuation an email's
 * local part uses — then optionally the rest of the address.
 *
 * Unicode on purpose. `\w` is ASCII in a JavaScript pattern without the `u`
 * flag, which would cut `{@jörg}` at the `ö` and leave a handle nobody has.
 */
const HANDLE = String.raw`[\p{L}\p{N}_.+-]+(?:@[\p{L}\p{N}_.-]+\.\p{L}{2,})?`;

/** One marker, anywhere in a line. Global and stateful: use it through `matchAll` or `replace`. */
export const ASSIGNEE = new RegExp(String.raw`\{@(${HANDLE})\}`, 'gu');

/** The handles written in one piece of text, in order, repeats kept. */
export function handlesIn(text: string): string[] {
  return [...String(text ?? '').matchAll(ASSIGNEE)].map((match) => match[1]);
}

/**
 * The text with a space for each of its markers.
 *
 * What a mention is looked for in, on the server: `{@richard}` contains
 * `@richard`, and without this every assignment would also arrive as a
 * mention — and to whoever `findMentions` thinks `richard` is, which on a
 * workspace with two of them is not necessarily the person the line was given
 * to.
 *
 * A space, so that what stood on either side does not grow together: a mail
 * that says `@{@x}lin` has no handle in it when it is quoted (`quoting`), and
 * must not have one when it is read.
 */
export const withoutAssignees = (text: string): string => String(text ?? '').replace(ASSIGNEE, ' ');

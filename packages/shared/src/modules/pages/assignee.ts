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

/** Somebody a marker can name. The same three fields a mention reads. */
export interface Assignable {
  id: string;
  name?: string | null;
  email?: string | null;
}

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

/** Whether a string is a handle a marker could be written with. */
const WHOLE_HANDLE = new RegExp(`^${HANDLE}$`, 'u');

/**
 * What a person answers to, most specific first: the address, the part of it
 * before the `@`, the name without spaces, the first name.
 *
 * The same four a mention reads (`findMentions`), so a person is not called one
 * thing in a chat and another on a page — but in a fixed order, and with a
 * missing one kept as an empty slot, because `resolveHandle` reads them by
 * position.
 */
function handlesOf(person: Assignable): [string, string, string, string] {
  const email = String(person.email ?? '').trim().toLowerCase();
  const name = String(person.name ?? '').trim().toLowerCase();
  return [email, email.split('@')[0] ?? '', name.replace(/\s+/g, ''), name.split(/\s+/)[0] ?? ''];
}

/**
 * Who a handle names, or null when it names nobody — or more than one person.
 *
 * Read tier by tier, most specific first, and the first tier anybody answers
 * in decides. Within it, two people is no answer: `findMentions` gives a shared
 * first name to whoever happens to be listed first, which is tolerable for a
 * notification and wrong for ownership. A line drawn as Richard's that Richard
 * Roe reads as his and Richard Miles is told about is worse than a line that
 * shows its handle and asks to be written more precisely — and `handleFor`
 * never writes an ambiguous one in the first place.
 */
export function resolveHandle<P extends Assignable>(people: readonly P[], handle: string): P | null {
  const wanted = String(handle ?? '').trim().toLowerCase();
  // One character is never a handle, as with a mention.
  if (wanted.length < 2) return null;
  for (let tier = 0; tier < 4; tier++) {
    let found: P | null = null;
    for (const person of people) {
      if (handlesOf(person)[tier] !== wanted) continue;
      if (found && found.id !== person.id) return null;
      found = person;
    }
    if (found) return found;
  }
  return null;
}

/**
 * The handle to write for this person: the shortest that comes back as them.
 *
 * First name first, because `{@richard}` is what somebody reading the source
 * wants to see; then the name without spaces, the address's local part, and
 * the address itself, which is unique by construction. Each candidate is
 * checked by resolving it again against the same people, so the round trip is
 * the definition and not an assumption — two Richards get `{@richardroe}` and
 * `{@richardmiles}`, and a third Richard added next month does not change what
 * the existing markers mean, because those already resolve by a longer handle.
 *
 * Null only for somebody with neither a usable name nor an address.
 */
export function handleFor(person: Assignable, people: readonly Assignable[]): string | null {
  const [email, local, joined, first] = handlesOf(person);
  for (const candidate of [first, joined, local, email]) {
    if (candidate.length < 2 || !WHOLE_HANDLE.test(candidate)) continue;
    if (resolveHandle(people, candidate)?.id === person.id) return candidate;
  }
  return null;
}

/** The handles written in one piece of text, in order, repeats kept. */
export function handlesIn(text: string): string[] {
  return [...String(text ?? '').matchAll(ASSIGNEE)].map((match) => match[1]);
}

/**
 * The text with its markers taken out.
 *
 * What a mention is looked for in, on the server: `{@richard}` contains
 * `@richard`, and without this every assignment would also arrive as a
 * mention — and to whoever `findMentions` thinks `richard` is, which on a
 * workspace with two of them is not necessarily the person the line was given
 * to.
 */
export const withoutAssignees = (text: string): string => String(text ?? '').replace(ASSIGNEE, '');

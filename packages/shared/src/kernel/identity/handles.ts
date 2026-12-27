/**
 * Who a handle names: `@richard` in a sentence, `{@richard}` on a line.
 *
 * One rule, read by three things that used to answer it apart: the server
 * deciding whom a mention notifies, the page deciding whose a line is, and the
 * screen drawing either. They disagreed in a way nobody could see. A mention
 * gave a shared first name to whoever happened to be listed first — the server
 * listed people in one order and the screen in another — while an owner refused
 * an ambiguous handle outright. So the screen could not honestly draw who a
 * mention reached, and on a workspace where `@Elvir` reaches the account called
 * "elvirsin" that is exactly the question a reader has.
 *
 * Kernel, because it is about people and nothing else: a chat and a page both
 * lean on it, and neither should lean on the other to get it.
 */

/** Somebody a handle can name. The three fields every handle is read against. */
export interface Handleable {
  id: string;
  name?: string | null;
  email?: string | null;
}

/**
 * A mention as it is written in a sentence: `@` and a handle, and an address
 * may stand as the handle (`@ada@example.com`).
 *
 * Not after a letter, a digit or the punctuation a handle is made of, so the
 * domain of `ada@example.com` written in prose is nobody's mention — and not
 * after `{`, which is the start of a line's owner (`{@ada}`, see `assignee.ts`),
 * a different statement about the same person. ASCII, as it always was here: a
 * mention that suddenly reached further would be a change in who gets told.
 *
 * Global: use it through `matchAll` or `replace`.
 */
export const MENTION = /(?<![\w.+@{-])@([\w.+-]+(?:@[\w.-]+\.[a-z]{2,})?)/gi;

/**
 * The handle a mention wrote, without the full stop that ended its sentence.
 *
 * `[\w.+-]` has to allow a dot, for `@ada.lovelace`, and so it also took the
 * dot after "… ask @Elvir." — `elvir.` names nobody, and the one mention at the
 * end of a sentence, which is where people put them, told nobody.
 */
export const mentionHandle = (written: string): string => String(written ?? '').replace(/\.+$/, '');

/**
 * What a person answers to, most specific first: the address, the part of it
 * before the `@`, the name without spaces, the first name. Fixed positions, a
 * missing one kept as an empty slot, because `answering` reads them by tier.
 */
function handlesOf(person: Handleable): [string, string, string, string] {
  const email = String(person.email ?? '').trim().toLowerCase();
  const name = String(person.name ?? '').trim().toLowerCase();
  return [email, email.split('@')[0] ?? '', name.replace(/\s+/g, ''), name.split(/\s+/)[0] ?? ''];
}

/**
 * Everybody a handle names: read tier by tier, most specific first, and the
 * first tier anybody answers in decides.
 *
 * Usually one person. Several when two answer at the same tier — two people
 * whose first name is Richard, and `@richard` written — and then it is all of
 * them: a mention tells each, and the screen says the handle is shared, which
 * is how the author finds out to write `@richardroe`. Never "whoever is listed
 * first", which is a different person on the server and on the screen.
 *
 * One character is never a handle, or `@a` in a sentence would be a mention.
 */
export function answering<P extends Handleable>(people: readonly P[], handle: string): P[] {
  const wanted = String(handle ?? '').trim().toLowerCase();
  if (wanted.length < 2) return [];
  for (let tier = 0; tier < 4; tier++) {
    const found = new Map<string, P>();
    for (const person of people) if (handlesOf(person)[tier] === wanted) found.set(person.id, person);
    if (found.size) return [...found.values()];
  }
  return [];
}

/** What stands between the `@` and a handle that is quoted: a word joiner, which has no width and is no part of a handle. */
const QUOTED = '\u2060';

/**
 * A text with somebody else's words in it, in which only `own` names anybody.
 *
 * A report, a mail, a visitor's chat and a call from another system are written
 * into tasks and comments here. Whoever wrote them is not here, so a handle in
 * them addresses nobody who is: the one in a mail's signature is an account
 * somewhere else that happens to spell a colleague's first name. `own` is the
 * part of the text that was written here, a rule's sentence around the values
 * it fills in, and its handles go on naming people.
 *
 * Done to the text itself and not noted beside it, so that it holds wherever
 * the text goes: into a copy, onto a device that is offline, and on the screen,
 * which draws a mention as somebody who was told. And only to a handle that
 * reaches somebody. `@media` in a stylesheet and `@types/node` in an error are
 * there to be copied out again, and stay the characters they were.
 */
export function quoting(text: string, people: readonly Handleable[], own = ''): string {
  const reached = (written: string): string[] => answering(people, mentionHandle(written)).map((person) => person.id);
  const named = new Set([...own.matchAll(MENTION)].flatMap((match) => reached(match[1])));
  return text.replace(MENTION, (match, written: string) => (reached(written).every((id) => named.has(id)) ? match : `@${QUOTED}${written}`));
}

/**
 * The one person a handle names, or null — for nobody, and for more than one.
 *
 * What a line's owner reads (`{@richard}`). An owner is a claim about who has
 * the line, and two people answering is no answer to that: a line drawn as
 * Richard's that both Richards read as theirs is worse than a handle shown as
 * written and asking to be made precise.
 */
export function resolveHandle<P extends Handleable>(people: readonly P[], handle: string): P | null {
  const found = answering(people, handle);
  return found.length === 1 ? found[0] : null;
}

/** Whether a string is a handle a line's owner could be written with — any script. */
const WHOLE_HANDLE = /^[\p{L}\p{N}_.+-]+(?:@[\p{L}\p{N}_.-]+\.\p{L}{2,})?$/u;
/** …and one a mention could: ASCII, as `MENTION` reads, and not ending in the dot a sentence would eat. */
const MENTION_HANDLE = /^[\w.+-]*[\w+-](?:@[\w.-]+\.[a-z]{2,})?$/i;

/**
 * The handle to write for this person: the most readable that comes back as
 * them — not the shortest, which for Richard Roe at `rr@` would be `@rr`.
 *
 * First name first, because `{@richard}` is what somebody reading the source
 * wants to see; then the name without spaces, the address's local part, and
 * the address itself, which is unique by construction. Each candidate is
 * checked by resolving it again against the same people, so the round trip is
 * the definition and not an assumption — two Richards get `{@richardroe}` and
 * `{@richardmiles}`.
 *
 * `mention` asks for one a sentence can carry: `@jörg` is a fine owner and
 * not a mention, whose pattern has always been ASCII — so for Jörg the answer
 * is his address's local part instead.
 *
 * Null only for somebody with neither a usable name nor an address.
 */
export function handleFor(person: Handleable, people: readonly Handleable[], { mention = false } = {}): string | null {
  const [email, local, joined, first] = handlesOf(person);
  const shape = mention ? MENTION_HANDLE : WHOLE_HANDLE;
  for (const candidate of [first, joined, local, email]) {
    if (candidate.length < 2 || !shape.test(candidate)) continue;
    if (resolveHandle(people, candidate)?.id === person.id) return candidate;
  }
  return null;
}

const folded = (value: string | null | undefined): string => String(value ?? '').trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/**
 * Whoever a name typed behind an `@` means on a line that is read while it is
 * typed: the one a new task is written on, and the one a list is filtered by.
 *
 * The full name first, then a run-together form of it, then the first word of
 * it — so `@ada`, `@Ada`, `@"Ada Lovelace"` and `@adalovelace` all find the
 * same person, and so does an address written out. Everybody at the first of
 * those that anybody answers at, for the caller to say that it is two.
 *
 * Not `answering`: a mention stands in prose, where an accent is part of a
 * handle and an address answers by its first half as well.
 */
export function peopleCalled<P extends Handleable>(people: readonly P[], typed: string): P[] {
  const wanted = folded(typed);
  if (!wanted) return [];
  const answers: ((person: P) => boolean)[] = [
    ({ name }) => folded(name) === wanted || folded(name).replace(/\s+/g, '') === wanted,
    ({ name }) => folded(name).split(/\s+/)[0] === wanted,
    ({ email }) => folded(email) === wanted,
  ];
  for (const answer of answers) {
    const found = people.filter(answer);
    if (found.length) return found;
  }
  return [];
}

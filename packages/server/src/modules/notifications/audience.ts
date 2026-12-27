/**
 * Who a change is news to — the half of it that is about how it was made.
 *
 * Every notice skips whoever acted, because nobody needs telling what they
 * have just done. That was asked as "is this the actor?", and the actor is
 * whose *authority* a write has: an assistant files and finishes under its
 * owner's token, a commit closes a task as whoever set the hook up, a rule
 * writes as whoever set it off. All three were "you did it yourself", so the
 * person whose assistant finished the thing they were waiting for heard
 * nothing — in a team that works through assistants, most of what happens.
 *
 * So the question is asked here, once, and it is asked about the door.
 *
 * ## Which notices ask it
 *
 * Whatever *puts* something on somebody or *happens to* their work: being
 * assigned (a task, a page's lines, a point on a meeting, an incident), being
 * named, and a task finished, dropped, sent back, free to start or moved by
 * the schedule. A name in a comment counts because a program that writes
 * `@ada` is addressing Ada, whosever token it holds.
 *
 * A plain comment, a chat message, an edited page and what the whole workspace
 * is told do not. An assistant that finishes a task usually says so in a
 * comment as well, and its owner would hear about one act twice — once from
 * the finish, once from the sentence describing it.
 */
import type { translatorFor } from '../../kernel/i18n/i18n.ts';
import { displayName, knowsCause, type Door, type WriteOpts } from '../../kernel/write-path/repo.ts';

type Translator = ReturnType<typeof translatorFor>;

/** Doors a program comes through under somebody's name. */
const ON_BEHALF: ReadonlySet<Door> = new Set<Door>(['assistant', 'api', 'hook', 'rule']);

/**
 * Doors whose writes tell nobody.
 *
 * An import is filing what is already known, a repeating task arrives the way
 * it did last week, and the schedule's own moves have a notice of their own —
 * see `tellMoved` in `task-news.ts`.
 */
const QUIET: ReadonlySet<Door> = new Set<Door>(['import', 'recurrence', 'cascade']);

const doorOf = (opts: WriteOpts): Door => opts.cause?.door ?? 'person';

/** Whether this person made the change with their own hands, and so needs no telling. */
export const didItThemselves = (userId: string, opts: WriteOpts): boolean =>
  userId === opts.actorId && !ON_BEHALF.has(doorOf(opts));

const A_DAY = 86_400_000;

/**
 * Whether it may be said again that something has gone over its line.
 *
 * A figure that is measured every few minutes and sits on the line goes over it
 * all day, and each time is a turn for the worse. So it is said once a day at
 * most. The turn is not lost: whoever holds it back leaves the last answer as it
 * was, and asks again at the next change or the next hourly look.
 */
export const mayBeSaid = (lastTold: unknown, now: number): boolean => !lastTold || now - Number(lastTold) >= A_DAY;

/** Whether a write like this one is told to anybody at all: not through a quiet door, and not as one part of what is told already. */
export const isNews = (opts: WriteOpts): boolean => !opts.part && !QUIET.has(doorOf(opts));

/**
 * Whose face a notice wears, for this reader.
 *
 * Nobody's, when a rule or a hook did it — the actor is only who set it off —
 * and nobody's when the reader's own assistant did: their own picture beside
 * the news reads as a mistake.
 */
export const faceFor = (userId: string, opts: WriteOpts): string | null => {
  const door = doorOf(opts);
  return door === 'rule' || door === 'hook' || userId === opts.actorId ? null : opts.actorId;
};

/** How it came about, in the reader's words, and by name where they may know it; null when a person did it at a screen. */
export function cameAbout(t: Translator, userId: string, opts: WriteOpts): string | null {
  const known = knowsCause(userId, opts.cause?.door, opts.cause?.ref);
  const name = known ? opts.cause?.name ?? null : null;
  switch (doorOf(opts)) {
    case 'assistant': return t('notify.viaAssistant', { name: displayName(opts.actorId) });
    case 'api': return t('notify.viaApi', { name: displayName(opts.actorId) });
    case 'rule': return name ? t('notify.viaRule', { name }) : known ? null : t('notify.viaSomeRule');
    case 'hook': return name ? t('notify.viaHook', { name }) : t('notify.viaCommit');
    default: return null;
  }
}

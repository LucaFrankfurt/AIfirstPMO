/**
 * The way back out of a slip.
 *
 * An undo is an ordinary edit: the app writes back what stood there before, and
 * it does so from a queue, so nothing about it says that it is one. Three things
 * have to know all the same. A column asks for something at the door, or is
 * kept to some roles — and a card that stood in it a minute ago was refused
 * its way back, while the screen had long shown it there. And putting a card
 * back counted as touching it, so a slip over the stuck work, taken back at
 * once, left nothing on the list of stuck work. And whoever heard of the slip
 * heard of the way back as "sent back", as if somebody had looked at it.
 *
 * What is asked is the trail, never the client: whether this person, with
 * their own hands and a few minutes ago, changed the very field from the very
 * value that is written now. So it is as true of somebody who drags the card
 * back as of somebody who presses Undo, and gets nobody further than they were.
 *
 * And only as long as nobody else has changed that field since. Whoever took
 * the card out after them has decided something about it, and what they decided
 * is not a slip of the first one's to take back.
 *
 * Beside the write path, because the door of a column, the notices and the
 * rules all ask it, and none of those may lean on another for it.
 */
import { asTrail, touchedFields } from '@kolibri/shared';
import { all, type Row } from '../platform/db/index.ts';
import type { Door, WriteOpts } from './repo.ts';

/** How long after a change its way back is one. A toast stands for seconds; a tunnel takes minutes. */
const LATELY = 10 * 60_000;

/** Doors somebody is behind, their own hands or a program working for them. */
const HANDS: ReadonlySet<string> = new Set<Door>(['person', 'button', 'assistant', 'api']);

export const byHand = (opts: WriteOpts): boolean => !opts.system && HANDS.has(opts.cause?.door ?? 'person');

/** By hand, or brought along by what somebody moved by hand: the parts of a task go where it goes, and back. */
const theirs = (door: unknown): boolean => HANDS.has(String(door ?? 'person')) || door === 'cascade';

/** The line this person left when they changed this field from this value, if that was lately and nobody else has changed it since. */
function lineFrom(task: Row, field: string, value: unknown, opts: WriteOpts): Row | undefined {
  if (opts.system || !theirs(opts.cause?.door)) return undefined;
  const lines = all<Row>(
    `SELECT actor_id, old_value, via, was_since, was_touched, created_at FROM activities
      WHERE task_id = ? AND created_at > ? AND field = ? AND verb = 'updated' ORDER BY seq DESC`,
    task.id, Date.now() - LATELY, field,
  );
  const others = lines.findIndex((line) => line.actor_id !== opts.actorId);
  return (others < 0 ? lines : lines.slice(0, others))
    .find((line) => theirs(line.via) && asTrail(line.old_value) === asTrail(value));
}

/**
 * The line of the change this one takes back, if it takes one back: `task` as it
 * is after it. For what is said about a change, to people and to rules. Nothing
 * for a press or an answer, whatever it comes to: somebody who presses *Send
 * back* on a card they had put there themselves is sending it back.
 */
export const takenBack = (task: Row, field: string, opts: WriteOpts): Row | undefined =>
  (opts.cause?.ref ? undefined : lineFrom(task, field, task[field], opts));

/** Whether this person has just taken the task out of this column. Then it may go back, whatever the column asks of others. */
export const cameFrom = (task: Row | undefined, stateId: unknown, opts: WriteOpts): boolean =>
  !!task && !!lineFrom(task, 'state_id', stateId, opts);

/**
 * The two dates of a task, for a change that takes another one back.
 *
 * `since` is when it had come to the column it returns to. `touched` is when
 * anybody last touched it before — only where all of the change is a way back,
 * and nobody has touched the task between the two.
 */
export function datesBefore(task: Row, values: Record<string, unknown>, opts: WriteOpts): { since?: number; touched?: number } {
  const lines = touchedFields(task, values).map((field) => ({ field, line: lineFrom(task, field, values[field], opts) }));
  const since = lines.find(({ field }) => field === 'state_id')?.line?.was_since;
  const [first, ...rest] = lines.map(({ line }) => line);
  const whole = first?.was_touched && Number(task.touched_at) <= Number(first.created_at)
    && rest.every((line) => line?.was_touched === first.was_touched);
  return { ...(since ? { since: Number(since) } : {}), ...(whole ? { touched: Number(first.was_touched) } : {}) };
}

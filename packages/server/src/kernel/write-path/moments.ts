/**
 * Something happened in one of the areas, said once by whoever knows it.
 *
 * A rule waits for a task to change by listening to the write path. Most of
 * what the other areas would tell it is not a write: a support chat begins
 * with its first line and not with its row, a KPI falls behind because a day
 * passed, a budget is overspent by an invoice. Only the area can say when its
 * moment has come, and none of them may know that rules exist. So they say it
 * here, and whoever cares is handed over by the wiring.
 *
 * Synchronous and inside whatever transaction is open, like everything else a
 * rule hears: what it files belongs to the change that set it off.
 */
import type { RuleMoment } from '@kolibri/shared';
import type { Row } from '../platform/db/index.ts';
import { currentCause, type Cause, type WriteOpts } from './repo.ts';

export interface Moment {
  workspaceId: string;
  /** The project it belongs to; null when it is the whole workspace's. */
  projectId: string | null;
  /** Every project it covers, where that can be several — a KPI's, a budget's. */
  projects?: string[];
  /** Whoever set it off, or '' when nobody in the workspace did: a visitor, a form, the clock. */
  actorId: string;
  /** What it is about, in a few words: what `{title}` stands for. */
  title: string;
  /** Where it is, as a path in the app. */
  url: string;
  /** For `{details}`. A function where it holds money or a number: how one is written is a matter of who reads the rule. */
  details?: string | null | ((locale: string) => string);
  /** Who set it off when `actorId` cannot say: the name a visitor typed. Not verified. */
  actorName?: string;
  /** The row it is about. For `page_status`, the page. */
  subject: Row;
  /** Who may be told about it, where the project alone does not decide. */
  seenBy?: (userId: string) => boolean;
  /** How it came about, for a write that knows; otherwise the current one's. */
  cause?: Cause;
}

export type MomentListener = (moment: RuleMoment, what: Moment) => void;

const listeners: MomentListener[] = [];

/** @port somebody who acts on what happens in the other areas */
export function onMoment(listener: MomentListener): void {
  if (!listeners.includes(listener)) listeners.push(listener);
}

/** What one of them was, by the id of the row it was about. Null once there is nothing left to tell. */
export type Recalling = (id: string) => Moment | null;

const recalling = new Map<RuleMoment, Recalling>();

/**
 * An area that can say a second time that something happened, for whoever could
 * not act on it then: a rule that is held back takes it up later. Asked for
 * again and not kept, so that what is told is what is there by then, to those
 * who may read it by then.
 *
 * @port an area that can say again what happened in it
 */
export function onRecall(moment: RuleMoment, say: Recalling): void {
  recalling.set(moment, say);
}

/** Whether it can be asked for again at all, or has to be acted on now. */
export const isRecalled = (moment: RuleMoment): boolean => recalling.has(moment);
export const recall = (moment: RuleMoment, id: string): Moment | null => recalling.get(moment)?.(id) ?? null;

/**
 * Whether a write is something happening, for an area that raises a moment
 * from the write path.
 *
 * The server's own writes are mostly rows being moved: a file read in, a
 * project copied, a budget line taken off the invoices that named it. None of
 * that is a chat being opened. What a visitor does is written by the server as
 * well, and is — so it says it was a visitor.
 */
export const happened = (opts: WriteOpts): boolean =>
  (!opts.system || !!opts.announce || opts.cause?.door === 'visitor') && opts.cause?.door !== 'import' && opts.cause?.door !== 'cascade';

/**
 * Say that it happened.
 *
 * Old data arriving is not something happening: an import, and the schedule
 * pushing dates along, are heard by nobody. A listener that fails is logged
 * and stepped over — what was being done when the moment came is somebody's
 * work, and not the listener's to take back.
 */
export function raise(moment: RuleMoment, what: Moment): void {
  const cause = what.cause ?? currentCause();
  if (cause?.door === 'import' || cause?.door === 'cascade') return;
  for (const hear of listeners) {
    try {
      hear(moment, { ...what, cause });
    } catch (error) {
      console.error(`[moments] nobody could act on ${moment}`, error);
    }
  }
}

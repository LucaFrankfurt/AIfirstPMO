/**
 * What happened to somebody's task, told to the people it matters to.
 *
 * Handing work over used to be the whole of it: being assigned was a notice,
 * and what became of the task afterwards was something to go and look for. A
 * reviewer who sent work back told nobody, whoever asked for a thing never
 * heard it was done, and *Tell me about this task* told them about comments.
 *
 * Which changes count is short on purpose — see `stateNews` in shared — and
 * who hears is narrower still. Finished and dropped go to everybody with a
 * stake: who is on it, who filed it, who asked to be told. Sent back goes to
 * whoever is on it, because they are the ones who can do something about it.
 * And being asked to look at something goes to the one person who was asked.
 */
import {
  excerpt, isDoneGroup, isReviewColumn, SENT_BACK, stateNews, visitorLabel, waitsForReview,
  type Column, type Conversation, type EntityName, type ReviewColumn,
} from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { hasFeature } from '../../kernel/platform/features.ts';
import { translatorFor } from '../../kernel/i18n/i18n.ts';
import { canSeeSubject, displayName, parseIds, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { takenBack } from '../../kernel/write-path/takeback.ts';
import { cameAbout, didItThemselves, faceFor, isNews } from './audience.ts';
import { createNotification } from './notify.ts';

type Translator = ReturnType<typeof translatorFor>;

export interface TaskNotice {
  kind: string;
  title: (t: Translator) => string;
  /** What somebody said with it, where they did. */
  body?: string | null;
}

const columnOf = (stateId: unknown): (Column & { name: string }) | undefined =>
  stateId
    ? get<Column & { name: string }>(`SELECT name, group_key, sort_order FROM states WHERE id = ?`, stateId)
    : undefined;

/** Who hears about this write's change of column, and what they are told. */
export function aboutState(
  row: Row, before: Row, changed: Record<string, unknown>, opts: WriteOpts,
): Map<string, TaskNotice> {
  const told = new Map<string, TaskNotice>();
  // Pressed as an answer to a review rather than read off where the card
  // landed: a project may keep its review column before the ones for work, and
  // one with no such column has nothing to move.
  const answered = opts.cause?.ref === SENT_BACK;
  const moved = changed.state_id !== undefined && before.state_id !== row.state_id;
  if ((!moved && !answered) || row.deleted_at) return told;
  const to = columnOf(row.state_id);
  const news = answered ? 'sent_back' : stateNews(columnOf(before.state_id), to);
  if (!news) return told;
  // Filed under another project, its column was picked by meaning from a
  // different set. Two orders that were never one line have no "back".
  if (news === 'sent_back' && before.project_id !== row.project_id) return told;
  // Whoever takes back their own move of a moment ago sends nobody anything back.
  if (news === 'sent_back' && !answered && takenBack(row, 'state_id', opts)) return told;

  const names = { identifier: row.identifier, title: row.title };
  const notice: TaskNotice = {
    kind: news,
    title: (t) => news === 'finished' ? t('notify.finished', names)
      : news === 'dropped' ? t('notify.dropped', names)
        : t('notify.sentBack', { ...names, state: to?.name ?? '' }),
    body: answered ? sentenceWith(row, opts) : null,
  };
  const audience = news === 'sent_back'
    ? parseIds(row.assignees)
    : [...parseIds(row.assignees), ...parseIds(row.subscribers), String(row.created_by ?? '')];
  for (const userId of audience) {
    if (userId && !didItThemselves(userId, opts)) told.set(userId, notice);
  }
  return told;
}

/** How old a comment may be and still be what somebody said on sending the work back. */
const JUST_NOW = 60 * 60_000;

/**
 * What the reviewer wrote on sending it back.
 *
 * Their comment, which arrives as a write of its own just before the move. Its
 * notice is held back from the people on the task — see the comment branch in
 * `effects.ts` — because one answer is one thing to be told, and "sent back"
 * without the reason is a notice that only sends somebody looking for it.
 */
const sentenceWith = (row: Row, opts: WriteOpts): string | null => {
  const said = get<Row>(
    `SELECT body FROM comments WHERE task_id = ? AND author_id = ? AND deleted_at IS NULL AND created_at > ?
      ORDER BY created_at DESC, rowid DESC LIMIT 1`, row.id, opts.actorId, Date.now() - JUST_NOW,
  );
  return said ? excerpt(String(said.body ?? ''), 280) : null;
};

/* ------------------------------------------------------- asked to look at it */

/**
 * Somebody is asked to review this task: named on it, or waited for again.
 *
 * Named is news whatever column it is in, and says which of the two it is.
 * Where it waits already, somebody is asking them to look; where it is still
 * being worked on, they are told they will be asked. Every later arrival in a
 * review column is the next round, and theirs too — the name stayed on the
 * task for that. Not the other way round: a card that merely moves between two
 * open columns of a project without one asks nobody anything.
 */
export function aboutReview(row: Row, before: Row | undefined, opts: WriteOpts): Map<string, TaskNotice> {
  const told = new Map<string, TaskNotice>();
  const reviewer = String(row.reviewer_id ?? '');
  if (!reviewer || row.deleted_at || didItThemselves(reviewer, opts)) return told;
  const named = reviewer !== String(before?.reviewer_id ?? '');
  const arrived = !!before && before.state_id !== row.state_id
    && isReviewColumn(columnOf(row.state_id)) && !isReviewColumn(columnOf(before.state_id));
  if (!named && !arrived) return told;

  const waits = waitsForReview(row as never, all<Row>(
    `SELECT id, name, group_key, sort_order FROM states WHERE project_id = ? AND deleted_at IS NULL`, row.project_id,
  ) as unknown as ReviewColumn[]);
  if (!named && !waits) return told;
  const names = { identifier: row.identifier, title: row.title };
  told.set(reviewer, {
    kind: 'review_requested',
    title: (t) => !waits ? t('notify.reviewNamed', names)
      // "Ada asks you" only where there is an Ada: a rule asks nobody, and
      // somebody's own assistant would be them asking themselves.
      : named && faceFor(reviewer, opts) ? t('notify.reviewAsked', { ...names, name: displayName(opts.actorId) })
        : t('notify.reviewWaiting', names),
  });
  return told;
}

/* ------------------------------------------------- asked for in a chat */

export interface ChatNotice extends TaskNotice {
  body: null;
  conversationId: string;
}

/**
 * Who looks after the chat: whoever it was given to. Nobody was, more often
 * than not, and then it is whoever answered in it, and failing that the people
 * the widget names. Not the administrators a visitor's first line falls back
 * on — nobody is waiting yet, and this is about a chat somebody has read.
 */
function agentsOf(chat: Row): string[] {
  if (chat.assignee_id) return [String(chat.assignee_id)];
  const answered = all<Row>(
    `SELECT DISTINCT author_id FROM conversation_messages WHERE conversation_id = ? AND author = 'agent' AND author_id IS NOT NULL AND deleted_at IS NULL`,
    chat.id,
  ).map((line) => String(line.author_id));
  return answered.length ? answered : parseIds(get<Row>(`SELECT agents FROM widgets WHERE id = ?`, chat.widget_id)?.agents);
}

/**
 * A visitor asked for it, and it is finished or dropped.
 *
 * Told to whoever looks after the chat, with the question that follows from
 * it. Nothing is sent to the visitor: whether, when and in what words to tell
 * a customer is a person's to decide, and a task called finished on the board
 * is often not finished for them yet.
 */
export function aboutChat(row: Row, before: Row, changed: Record<string, unknown>, opts: WriteOpts): Map<string, ChatNotice> {
  const told = new Map<string, ChatNotice>();
  if (changed.state_id === undefined || before.state_id === row.state_id || row.deleted_at) return told;
  const news = stateNews(columnOf(before.state_id), columnOf(row.state_id));
  if (news !== 'finished' && news !== 'dropped') return told;
  for (const chat of all<Row>(`SELECT * FROM conversations WHERE task_id = ? AND deleted_at IS NULL`, row.id)) {
    if (!hasFeature(String(chat.workspace_id), 'support')) continue;
    const vars = { identifier: row.identifier, name: visitorLabel(chat as Conversation) };
    for (const userId of agentsOf(chat)) {
      // The task may be filed somewhere they may not look by now; the chat is
      // in the widget's project, and it is the chat this opens.
      if (didItThemselves(userId, opts) || !canSeeSubject(userId, 'project', String(chat.project_id))) continue;
      told.set(userId, {
        kind: 'support_task', body: null, conversationId: String(chat.id),
        title: (t) => t(news === 'finished' ? 'notify.supportFinished' : 'notify.supportDropped', vars),
      });
    }
  }
  return told;
}

/* --------------------------------------------------------- free to start */

/** The two ends of a link, whichever of its spellings it was stored in. See `waitOf` in shared. */
const waiting = (link: string) => `CASE ${link}.kind WHEN 'blocks' THEN ${link}.related_task_id ELSE ${link}.task_id END`;
const blocker = (link: string) => `CASE ${link}.kind WHEN 'blocks' THEN ${link}.task_id ELSE ${link}.related_task_id END`;
const isWait = (link: string) => `${link}.deleted_at IS NULL AND ${link}.kind IN ('blocks', 'blocked_by')`;
const OPEN = `NOT IN ('completed', 'cancelled')`;

/** Open work that waits for this task, and for nothing else that is still open. */
const freedBy = (taskId: string): Row[] => all<Row>(
  `SELECT DISTINCT w.*, ws.group_key, p.lead_id FROM task_relations r
     JOIN tasks w ON w.id = ${waiting('r')}
     JOIN states ws ON ws.id = w.state_id
     LEFT JOIN projects p ON p.id = w.project_id
    WHERE ${isWait('r')} AND ${blocker('r')} = ?
      AND w.deleted_at IS NULL AND w.archived = 0 AND ws.group_key ${OPEN}
      AND NOT EXISTS (
        SELECT 1 FROM task_relations o
          JOIN tasks b ON b.id = ${blocker('o')}
          JOIN states bs ON bs.id = b.state_id
         WHERE ${isWait('o')} AND ${waiting('o')} = w.id
           AND b.deleted_at IS NULL AND bs.group_key ${OPEN})`,
  taskId,
);

/**
 * The last thing a task was waiting for is out of the way.
 *
 * Told to whoever is on the waiting task, or to the project's lead when nobody
 * is: work that can start and has nobody to start it is the lead's to hand
 * out. The blocker is named by its key and never by its title, because it may
 * be in a project the reader is not on — the key is already what their own
 * task says it is waiting for.
 *
 * Asked while the write is happening rather than after the commit, unlike the
 * rest of this module: "was that the last one?" is a question about this
 * moment, and two blockers finished in one transaction would both find every
 * blocker finished when they looked back. A row written here is taken back
 * with the write, and nothing carries it to a phone before the commit — see
 * `createNotification`.
 */
export function tellFreed(
  entity: EntityName, row: Row, before: Row | undefined, changed: Record<string, unknown>, opts: WriteOpts,
): void {
  if (entity !== 'task' || !before || changed.state_id === undefined || row.deleted_at || !isNews(opts)) return;
  // Out of the open columns, and only then: from Done to Cancelled it stopped
  // being in the way some time ago.
  const [from, to] = [columnOf(before.state_id), columnOf(row.state_id)];
  if (!from || !to || isDoneGroup(from.group_key) || !isDoneGroup(to.group_key)) return;
  // Never fatal, for the reason a ballot's announcement in `effects.ts` is not:
  // this runs inside the write, and losing the finish over the telling of it is
  // the worse half.
  try {
    for (const task of freedBy(String(row.id))) {
      const onIt = parseIds(task.assignees);
      const audience = onIt.length ? onIt : [String(task.lead_id ?? '')];
      // Work somebody had begun and then got stuck on does not start twice.
      const begun = task.group_key === 'started';
      tell(audience, task, 'unblocked', opts, (t, userId) => t(
        to.group_key === 'completed'
          ? (begun ? 'notify.goOn' : 'notify.unblocked') : (begun ? 'notify.goOnDropped' : 'notify.unblockedDropped'),
        { identifier: task.identifier, blocker: called(row, t, userId) },
      ));
    }
  } catch (error) {
    console.error('[notify] could not say what is free to start', error);
  }
}

/* ------------------------------------------------------ moved by the schedule */

/**
 * The schedule moved a date, because something this task waits for got later.
 *
 * `opts` are the ones of the write that set it off, so whoever dragged the
 * blocker is not told about the bars they watched moving, and whoever's
 * assistant did it is. Called by `cascadeSchedule` in the planning rules, once
 * per task however long the chain.
 */
export function tellMoved(task: Row, field: 'due_date' | 'start_date', blocker: Row, opts: WriteOpts): void {
  if (!isNews(opts) || !task[field]) return;
  if (isDoneGroup(columnOf(task.state_id)?.group_key)) return;
  try {
    tell(parseIds(task.assignees), task, 'date_moved', opts, (t, userId) => t(
      field === 'due_date' ? 'notify.dueMoved' : 'notify.startMoved',
      // As `2027-01-08`: one stored sentence serves the mail, the phone and the
      // inbox, and the inbox writes the day the way the rest of the screen does.
      { identifier: task.identifier, date: task[field], blocker: called(blocker, t, userId) },
    ));
  } catch (error) {
    console.error('[notify] could not say a date moved', error);
  }
}

/* --------------------------------------------------------- a slip put back */

/**
 * A task is back where it was a moment ago, for those who had read by then that
 * it had gone somewhere else. Not "sent back": nobody has looked at it and
 * wants it done again. Called by `withdraw.ts`, which knows who had read it.
 */
export function tellPutBack(audience: string[], task: Row, opts: WriteOpts): void {
  if (!audience.length || !isNews(opts)) return;
  tell(audience, task, 'put_back', opts, (t) => t('notify.putBack', { identifier: task.identifier, state: columnOf(task.state_id)?.name ?? '' }));
}

/** Its key, for somebody who may open it. What waits for something private is told that it does, and not for what. */
const called = (blocker: Row, t: Translator, userId: string): string =>
  (canSeeSubject(userId, 'task', String(blocker.id)) ? String(blocker.identifier) : t('notify.hiddenTask'));

/** One notice about one task, to whoever of these may open it and did not do it. */
function tell(audience: string[], task: Row, kind: string, opts: WriteOpts, title: (t: Translator, userId: string) => string): void {
  for (const userId of new Set(audience)) {
    if (!userId || didItThemselves(userId, opts) || !canSeeSubject(userId, 'task', String(task.id))) continue;
    const t = translatorFor(userId);
    createNotification({
      workspaceId: String(task.workspace_id),
      userId,
      kind,
      title: title(t, userId),
      body: [task.title, cameAbout(t, userId, opts)].filter(Boolean).join(' · '),
      taskId: String(task.id),
      actorId: faceFor(userId, opts),
    });
  }
}

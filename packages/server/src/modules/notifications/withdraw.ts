/**
 * A slip that is taken back is taken back from everybody's list as well.
 *
 * Somebody puts a card on Done by mistake and presses Undo a second later. The
 * people on it had "Finished" and then "Sent back", both about nothing, and
 * after a button that also comments a line about a comment that is not there.
 * So a change of one's own that is undone sends no word of its own (see
 * `aboutState`), and the notices of the first half go with it, as far as nobody
 * has read them.
 *
 * What has been read stays: somebody knows it, and a list that forgets what
 * they have seen is worse than one that is a step behind. Where it was about the
 * column, they are told where the task is again, or the last thing they know
 * would be that it is finished; whoever had not read it has nothing to be told.
 * What a phone or a chat has shown is out, too. And so is what a *rule* made of the first half: it
 * said that by itself, the log says that it did, and a rule can say the
 * opposite when the card comes back.
 *
 * Which change is a way back is asked of the trail, not of the client: see
 * `takeback.ts`.
 */
import type { EntityName } from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { parseIds, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { takenBack } from '../../kernel/write-path/takeback.ts';
import { asShown, withdrawNotification } from './notify.ts';
import { aboutReview, tellPutBack } from './task-news.ts';

/** The notices one change can have caused, by the field it was a change of. */
const NOTICES = {
  state_id: ['finished', 'dropped', 'sent_back', 'review_requested', 'support_task'],
  reviewer_id: ['sent_back', 'review_requested'],
  assignees: ['assigned'],
} as const;

/** Asked before the write tells its own news, or that would go with it. */
export function withdrawUndone(entity: EntityName, row: Row, before: Row | undefined, changed: Record<string, unknown>, opts: WriteOpts): void {
  if (entity === 'comment' && row.deleted_at && !before?.deleted_at) return withdrawComment(row);
  if (entity !== 'task' || !before || row.deleted_at) return undefined;
  for (const field of Object.keys(NOTICES) as (keyof typeof NOTICES)[]) {
    if (changed[field] === undefined) continue;
    const since = takenBack(row, field, opts)?.created_at;
    if (!since) continue;
    const chats = field === 'state_id' ? all<Row>(`SELECT id FROM conversations WHERE task_id = ?`, row.id).map(({ id }) => id) : [];
    const freed = field === 'state_id' ? waitingFor(String(row.id)) : [];
    const know = new Set<string>();
    for (const notice of caused(NOTICES[field], since, opts, [row.id], chats)) {
      if (stillTrue(notice, row, since)) continue;
      if (!notice.read_at) withdrawNotification(notice);
      else if (field === 'state_id') know.add(String(notice.user_id));
    }
    // Asked to review it again, they are told where it is by that.
    for (const userId of aboutReview(row, before, opts).keys()) know.delete(userId);
    tellPutBack([...know], row, opts);
    // Whatever was free to start because this was finished waits for it again.
    for (const notice of caused(['unblocked'], since, opts, freed)) if (!notice.read_at) withdrawNotification(notice);
  }
  return undefined;
}

/** Asked to review it, or given it, by another change than the one that is undone: that holds as it did. */
function stillTrue(notice: Row, row: Row, since: unknown): boolean {
  if (notice.kind === 'assigned') return parseIds(row.assignees).includes(String(notice.user_id));
  return notice.kind === 'review_requested' && row.reviewer_id === notice.user_id
    && !!get(`SELECT 1 FROM activities WHERE task_id = ? AND field = 'reviewer_id' AND new_value = ? AND created_at >= ?`, row.id, notice.user_id, since);
}

/**
 * Asked of the tasks and of the chats apart, and of a chat's as the ones about
 * no task: both are then found by `notifications_task`, and not by reading what
 * everybody has ever been told, for each card of a selection that is put back.
 */
const caused = (kinds: readonly string[], since: unknown, opts: WriteOpts, tasks: unknown[], chats: unknown[] = []): Row[] => {
  const about = (which: string, ids: unknown[]): Row[] => (ids.length ? all<Row>(
    `SELECT * FROM notifications WHERE ${which} IN (SELECT value FROM json_each(?)) AND created_at >= ?
        AND kind IN (SELECT value FROM json_each(?)) AND (actor_id = ? OR actor_id IS NULL) AND deleted_at IS NULL`,
    JSON.stringify(ids), since, JSON.stringify(kinds), opts.actorId,
  ) : []);
  return [...about('task_id', tasks), ...about('task_id IS NULL AND conversation_id', chats)];
};

/** The tasks that have this one in their way, whichever of its spellings the link was stored in. */
const waitingFor = (taskId: string): unknown[] => all<Row>(
  `SELECT CASE kind WHEN 'blocks' THEN related_task_id ELSE task_id END AS id FROM task_relations
    WHERE deleted_at IS NULL AND ((kind = 'blocks' AND task_id = ?1) OR (kind = 'blocked_by' AND related_task_id = ?1))`, taskId,
).map(({ id }) => id);

/**
 * "New comment" about one that is gone, whoever took it away and whenever:
 * there is nothing to go and read.
 *
 * A notice does not say which comment it is about, and "Done" is written by two
 * people under one task. So it is one with the same words from the same person,
 * or from nobody where a program wrote it, and of those the first after the
 * comment: each person had one.
 */
function withdrawComment(comment: Row): void {
  const seen = new Set<unknown>();
  for (const notice of all<Row>(
    `SELECT * FROM notifications WHERE kind IN ('comment', 'mention') AND task_id IS ? AND page_id IS ? AND created_at >= ? AND body = ?
        AND (actor_id = ? OR actor_id IS NULL) AND deleted_at IS NULL ORDER BY created_at, rowid`,
    comment.task_id ?? null, comment.page_id ?? null, comment.created_at, asShown(comment.body), comment.author_id ?? null,
  )) {
    if (!seen.has(notice.user_id) && !notice.read_at) withdrawNotification(notice);
    seen.add(notice.user_id);
  }
}

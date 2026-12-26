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
 */
import { isDoneGroup, stateNews, type Column, type EntityName } from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { translatorFor } from '../../kernel/i18n/i18n.ts';
import { canSeeSubject, parseIds, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { cameAbout, didItThemselves, faceFor, isNews } from './audience.ts';
import { createNotification } from './notify.ts';

type Translator = ReturnType<typeof translatorFor>;

export interface TaskNotice {
  kind: string;
  title: (t: Translator) => string;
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
  if (changed.state_id === undefined || before.state_id === row.state_id || row.deleted_at) return told;
  const to = columnOf(row.state_id);
  const news = stateNews(columnOf(before.state_id), to);
  if (!news) return told;
  // Filed under another project, its column was picked by meaning from a
  // different set. Two orders that were never one line have no "back".
  if (news === 'sent_back' && before.project_id !== row.project_id) return told;

  const names = { identifier: row.identifier, title: row.title };
  const notice: TaskNotice = {
    kind: news,
    title: (t) => news === 'finished' ? t('notify.finished', names)
      : news === 'dropped' ? t('notify.dropped', names)
        : t('notify.sentBack', { ...names, state: to!.name }),
  };
  const audience = news === 'sent_back'
    ? parseIds(row.assignees)
    : [...parseIds(row.assignees), ...parseIds(row.subscribers), String(row.created_by ?? '')];
  for (const userId of audience) {
    if (userId && !didItThemselves(userId, opts)) told.set(userId, notice);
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
      tell(audience, task, 'unblocked', opts, (t) => t(
        to.group_key === 'completed'
          ? (begun ? 'notify.goOn' : 'notify.unblocked') : (begun ? 'notify.goOnDropped' : 'notify.unblockedDropped'),
        { identifier: task.identifier, blocker: row.identifier },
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
export function tellMoved(task: Row, field: 'due_date' | 'start_date', blockedBy: string, opts: WriteOpts): void {
  if (!isNews(opts) || !task[field]) return;
  if (isDoneGroup(columnOf(task.state_id)?.group_key)) return;
  try {
    tell(parseIds(task.assignees), task, 'date_moved', opts, (t) => t(
      field === 'due_date' ? 'notify.dueMoved' : 'notify.startMoved',
      // As `2027-01-08`: one stored sentence serves the mail, the phone and the
      // inbox, and the inbox writes the day the way the rest of the screen does.
      { identifier: task.identifier, date: task[field], blocker: blockedBy },
    ));
  } catch (error) {
    console.error('[notify] could not say a date moved', error);
  }
}

/** One notice about one task, to whoever of these may open it and did not do it. */
function tell(audience: string[], task: Row, kind: string, opts: WriteOpts, title: (t: Translator) => string): void {
  for (const userId of new Set(audience)) {
    if (!userId || didItThemselves(userId, opts) || !canSeeSubject(userId, 'task', String(task.id))) continue;
    const t = translatorFor(userId);
    createNotification({
      workspaceId: String(task.workspace_id),
      userId,
      kind,
      title: title(t),
      body: [task.title, cameAbout(t, opts)].filter(Boolean).join(' · '),
      taskId: String(task.id),
      actorId: faceFor(userId, opts),
    });
  }
}

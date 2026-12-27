/**
 * What a write was, in the words a rule waits for.
 *
 * The write path hands over a row, what it was and which fields moved. A rule
 * says "somebody is put on it" or "the last thing blocking it is finished".
 * Every translation between the two is here, so a trigger means one thing
 * whichever door the change came through — and a new trigger is an entry here
 * and one in the vocabulary.
 */
import { isDoneGroup, isSentBack, RULE_FIELDS, waitOf, type EntityName, type RuleField, type RuleMaker, type RuleTrigger, type StateGroup } from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { parseIds, type Door, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { takenBack } from '../../kernel/write-path/takeback.ts';
import { hasOpenSubtasks, isBlocked } from './facts.ts';

export interface RuleEvent {
  on: RuleTrigger;
  /** The task or page it is about, which is not always the row that was written. */
  subject: Row;
  /** For `entered`: the column, and its group where the group changed too. */
  state?: string;
  group?: StateGroup | null;
  field?: RuleField;
  /** For `changed`: what it is now, or for labels what was added. */
  to?: string[];
  /** For `changed`: the task was created with it, so there was no change, only a value it became. */
  born?: boolean;
  /** For the clock's: how many days. */
  days?: number;
  /** A clock's: what it has handled once this has run, so it does not come round again. */
  mark?: string;
  /** For a moment in another area: who may be told about it, and where it is in the app. */
  seenBy?: (userId: string) => boolean;
  link?: string;
  /** Every project it belongs to, where that can be several. */
  covers?: string[];
  /** What it is called outside, and its id. */
  thing?: { event: string; id: string };
  /** A call's: the value that says which thing it is about, where it names no task. */
  about?: string;
}

/**
 * Who a change was made by, for a condition that asks.
 *
 * The door says, not the actor: an assistant and an API token both write under
 * somebody's name. A repeating task that comes round is Kolibri's own doing,
 * like a rule's.
 */
const MAKER: Record<Door, RuleMaker> = {
  person: 'person', button: 'person', import: 'person', assistant: 'assistant', rule: 'rule', recurrence: 'rule', cascade: 'rule',
  api: 'system', hook: 'system', form: 'system', visitor: 'system',
};
export const makerOf = (door: Door | undefined): RuleMaker => MAKER[door ?? 'person'];

const taskRow = (id: unknown): Row | undefined => get<Row>(`SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL`, id);
const stateRow = (id: unknown): Row | undefined => (id ? get<Row>(`SELECT * FROM states WHERE id = ?`, id) : undefined);

export function eventsOf(entity: EntityName, row: Row, before: Row | undefined, changed: Record<string, unknown>, opts: WriteOpts): RuleEvent[] {
  if (entity === 'comment') {
    // A rule's own comment is not somebody saying something.
    if (before || !row.task_id || opts.cause?.door === 'rule') return [];
    const task = taskRow(row.task_id);
    return task ? [{ on: 'commented', subject: task }] : [];
  }
  if (entity === 'page') {
    // A page only its author may read stays out of what a team's rules say.
    if (row.access === 'private') return [];
    return before && changed.content !== undefined && String(before.content ?? '') !== String(row.content ?? '')
      ? [{ on: 'page_edited', subject: row }] : [];
  }
  if (entity !== 'task') return [];
  return taskEvents(row, before, changed, opts);
}

function taskEvents(row: Row, before: Row | undefined, changed: Record<string, unknown>, opts: WriteOpts): RuleEvent[] {
  const out: RuleEvent[] = [];
  const state = stateRow(row.state_id);
  const was = before ? stateRow(before.state_id) : undefined;
  const moved = !before || before.state_id !== row.state_id;

  if (!before) out.push({ on: 'created', subject: row });
  else if (before.project_id !== row.project_id) out.push({ on: 'arrived', subject: row });

  if (moved && state) {
    // Created there counts as entering: work filed straight into a watched
    // column skipped the rule without a line anywhere saying so.
    out.push({
      on: 'entered', subject: row, state: String(row.state_id),
      // Only when the group really changes. From one `started` column to the
      // next is not "started" a second time.
      group: !before || was?.group_key !== state.group_key ? state.group_key as StateGroup : null,
    });
    // Nor is it sent back by whoever takes back their own move of a moment ago.
    if (was && before?.project_id === row.project_id && isSentBack(was as never, state as never) && !takenBack(row, 'state_id', opts)) out.push({ on: 'sent_back', subject: row });
  }

  const people = parseIds(row.assignees);
  const present = before ? parseIds(before.assignees) : [];
  if (!before || changed.assignees !== undefined) {
    if (people.some((id) => !present.includes(id))) out.push({ on: 'assigned', subject: row });
    if (before && present.length && !people.length) out.push({ on: 'unassigned', subject: row });
  }

  for (const field of RULE_FIELDS) {
    if (before && (changed[field] === undefined || String(before[field] ?? '') === String(row[field] ?? ''))) continue;
    const to = field === 'labels'
      ? parseIds(row.labels).filter((id) => !parseIds(before?.labels).includes(id))
      : [String(row[field] ?? '')];
    if (before) out.push({ on: 'changed', subject: row, field, to });
    // Filed as urgent, it is urgent from then on, and that is how a report
    // usually arrives. What nobody gave it, it has not become.
    else if (to.some((value) => value && !(field === 'priority' && value === 'none'))) out.push({ on: 'changed', subject: row, field, to, born: true });
  }

  // Finishing or dropping a task is news to its neighbours.
  if (before && moved && isDoneGroup(state?.group_key) && !isDoneGroup(was?.group_key)) out.push(...neighbours(row));
  return out;
}

/** The parent whose last open part this was, and whatever was waiting only for this. */
function neighbours(row: Row): RuleEvent[] {
  const out: RuleEvent[] = [];
  const open = (task: Row | undefined): task is Row => !!task && !task.archived && !isDoneGroup(stateRow(task.state_id)?.group_key);
  const parent = row.parent_id ? taskRow(row.parent_id) : undefined;
  if (open(parent) && !hasOpenSubtasks(String(parent.id))) out.push({ on: 'subtasks_done', subject: parent });

  const links = all<Row>(
    `SELECT * FROM task_relations WHERE deleted_at IS NULL AND kind IN ('blocks', 'blocked_by') AND (task_id = ? OR related_task_id = ?)`,
    row.id, row.id,
  );
  const waiting = new Set(links.map((link) => waitOf(link as never)).filter((wait) => wait?.blocker === row.id).map((wait) => wait!.waiting));
  for (const id of waiting) {
    const task = taskRow(id);
    if (open(task) && !isBlocked(id)) out.push({ on: 'unblocked', subject: task });
  }
  return out;
}

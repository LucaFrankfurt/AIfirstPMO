/**
 * When a task waits for somebody to look at it, and where the answer sends it.
 *
 * A review used to be a column and nothing else: a card stood in *In Review*
 * and nobody in particular was asked. A task names one person now
 * (`reviewer_id`), and that name alone is not yet a question: somebody can be
 * put down for it while the work is still being done. It becomes one when the
 * card reaches the column for it. "Is this waiting for you" is therefore asked
 * in one function, because a list, a card, a notice and an assistant all ask
 * it and would otherwise each have an answer of their own.
 *
 * The name stays while the task is open, so a second round goes to whoever
 * knows the first one. A project without such a column has only the name to say
 * that something waits: there an open task with a reviewer waits, and sending
 * it back takes the name off, or it would go on waiting for the person who has
 * just answered.
 */
import { compareOrder } from '../../kernel/registry/order.ts';
import { isDoneGroup, type ID } from '../../kernel/registry/types.ts';

/** As much of a column as the questions here need. */
export interface ReviewColumn {
  id: ID;
  name: string | null | undefined;
  group_key: string | null | undefined;
  sort_order: string | null | undefined;
}

/** What a device writes on the two changes of "Send back", a comment and a move, so the server tells of them once. */
export const SENT_BACK = 'sent_back';

/**
 * Whole words, in the three languages the app speaks. German builds its own
 * out of two, so what a word there ends in is enough: "Codeprüfung",
 * "Endabnahme". English does not, and "Preview" is not a review. Nor is
 * "Needs revision", which is work to do again; the French "révision" is one,
 * and its accent is what tells the two apart.
 */
const LOOKING = new RegExp(`(?:^| )(?:${[
  '(?:code|peer|design|qa)?reviews?', 'reviewing', '(?:to be|being) reviewed', 'approval', 'approving', 'sign ?off', 'acceptance',
  '\\p{L}*pr(?:ü|ue)fung', '(?:über|ueber)?pr(?:ü|ue)fen', 'wird gepr(?:ü|ue)ft', '\\p{L}*abnahme', '\\p{L}*freigabe', '\\p{L}*begutachtung', 'gegenlesen',
  'relecture', 'relire', 'revue', 'révision', 'v[ée]rification', 'vérifier', 'validation', 'valider', 'approbation', 'recette',
].join('|')})(?: |$)`, 'u');

/** "Review done" is where the looking is over. */
const OVER = /(?:^| )(?:done|finished|complete|completed|passed|erledigt|fertig|abgeschlossen|beendet|bestanden|terminée?|finie?|faite?)(?: |$)/u;

/** Whether this is the column work stands in to be looked at, by its name: a project says so nowhere else. */
export function isReviewColumn(state: Pick<ReviewColumn, 'name' | 'group_key'> | null | undefined): boolean {
  if (!state || isDoneGroup(state.group_key)) return false;
  const name = String(state.name ?? '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return LOOKING.test(name) && !OVER.test(name);
}

/** As much of a task as the question needs. */
export interface Reviewed {
  state_id: ID | null;
  reviewer_id?: ID | null;
  archived?: number | boolean | null;
  deleted_at?: number | null;
}

/** Whether the person named on this task is asked to look now. `columns` are its project's. */
export function waitsForReview(task: Reviewed, columns: readonly ReviewColumn[]): boolean {
  if (!task.reviewer_id || task.archived || task.deleted_at) return false;
  const here = columns.find((column) => column.id === task.state_id);
  if (!here || isDoneGroup(here.group_key)) return false;
  return isReviewColumn(here) || !columns.some(isReviewColumn);
}

const inLine = <C extends ReviewColumn>(columns: readonly C[]): C[] =>
  [...columns].sort((a, b) => compareOrder(String(a.sort_order ?? ''), String(b.sort_order ?? '')));

/** Where work goes that somebody has approved: the project's first finished column. */
export const approvedInto = <C extends ReviewColumn>(columns: readonly C[]): C | undefined =>
  inLine(columns).find((column) => column.group_key === 'completed');

/**
 * Where work goes that is not there yet: back to where it is worked on.
 *
 * The last such column before the review, so "Doing, Testing, In Review" goes
 * back to Testing. A project whose review comes before any of them has the
 * first there is, and one with none at all the column the card came from in
 * the line. Outside a review column it is the first column for work in
 * progress, which may be the one it stands in: then nothing has to move.
 */
export function sentBackInto<C extends ReviewColumn>(columns: readonly C[], hereId: ID | null): C | undefined {
  const line = inLine(columns);
  const at = line.findIndex((column) => column.id === hereId);
  if (at < 0) return undefined;
  const working = line.filter((column) => column.group_key === 'started' && !isReviewColumn(column));
  if (!isReviewColumn(line[at])) return working[0] ?? line[at];
  const before = line.slice(0, at);
  return before.filter((column) => working.includes(column)).pop()
    ?? working[0]
    ?? before.filter((column) => !isDoneGroup(column.group_key) && !isReviewColumn(column)).pop();
}

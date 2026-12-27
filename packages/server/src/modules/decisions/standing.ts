/**
 * A vote is over, once: for the rules and the webhooks that wait for it.
 *
 * A decision is closed by somebody pressing Close, or by its deadline passing,
 * and the second is a fact nobody writes: `isOpen` reads it off the clock. That
 * stays so. The column is not flipped by a job, and a vote is refused from the
 * minute the deadline says, whether anything here has run or not. This only
 * notices. The last answer is kept beside the row, as a KPI's `standing` is, and
 * the hourly look finds the ones that have ended since.
 */
import { byBallotOrder, isOpen, tallyOf, type Decision, type DecisionOption, type DecisionVote } from '@kolibri/shared';
import { all, run, type Row } from '../../kernel/platform/db/index.ts';
import { happened, raise } from '../../kernel/write-path/moments.ts';
import { canSeeSubject, serialize, type WriteOpts } from '../../kernel/write-path/repo.ts';

const open = (row: Row, now?: number): boolean => isOpen(row as unknown as Decision, now);

// Straight into the column: it is the server's own memory, and no device has a copy.
const keep = (row: Row, standing: 'open' | 'closed'): void => { run(`UPDATE decisions SET standing = ? WHERE id = ?`, standing, row.id); };

/** After a write: somebody closed it, or it is open — from the start, again, or for longer. */
export function noteStanding(row: Row, before: Row | undefined, opts: WriteOpts): void {
  if (row.deleted_at) return;
  if (open(row)) {
    if (row.standing !== 'open') keep(row, 'open');
  } else if (before && open(before)) {
    keep(row, 'closed');
    if (happened(opts)) raiseClosed(row, opts);
  }
}

/** Every open one, once an hour: whose deadline has passed. Returns how many ended. */
export function closeWhatIsDue(now = Date.now()): number {
  let ended = 0;
  for (const row of all<Row>(`SELECT * FROM decisions WHERE deleted_at IS NULL AND (standing IS NULL OR standing = 'open')`)) {
    if (open(row, now)) {
      if (!row.standing) keep(row, 'open');
      continue;
    }
    keep(row, 'closed');
    // One nobody had looked at before may have ended last year.
    if (!row.standing) continue;
    raiseClosed(row);
    ended++;
  }
  return ended;
}

function raiseClosed(row: Row, opts?: WriteOpts): void {
  raise('decision_closed', {
    workspaceId: String(row.workspace_id), projectId: (row.project_id as string | null) ?? null, actorId: opts?.actorId ?? '', cause: opts?.cause,
    title: String(row.question), url: `/decisions/${row.id}`, details: outcomeOf(row), subject: row,
    seenBy: (userId) => canSeeSubject(userId, 'decision', String(row.id)),
  });
}

/** What came first, and with how many of those who voted: "Postgres (5/8)". Several where they are level, nothing where nobody voted. */
function outcomeOf(row: Row): string | null {
  const options = all<Row>(`SELECT * FROM decision_options WHERE decision_id = ? AND deleted_at IS NULL`, row.id) as unknown as DecisionOption[];
  const votes = all<Row>(`SELECT * FROM decision_votes WHERE decision_id = ? AND deleted_at IS NULL`, row.id) as unknown as DecisionVote[];
  const { leading, voters } = tallyOf(serialize('decision', row) as unknown as Decision, [...options].sort(byBallotOrder), votes);
  return leading.length ? `${leading.map(({ option }) => option.label).join(' / ')} (${leading[0].votes}/${voters})` : null;
}

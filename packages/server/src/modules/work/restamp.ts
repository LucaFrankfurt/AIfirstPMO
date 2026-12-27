/**
 * Dates that stood still while an older version was in charge.
 *
 * Somebody goes back to the version from before, and a week later forward
 * again. In between cards were moved and tasks were edited by a program that
 * does not know `state_since` and `touched_at`, so both say what they said the
 * day this version was left, and "five days in review" is counted from there.
 *
 * The trail knows better. That version writes a line for each of them as well,
 * and this one's can be told apart: it writes a change and its stamp in one go,
 * and beside the change what it wrote over (`was_since`). So a line without that
 * which is later than the stamp is an older version's. The stamp is moved to it,
 * and the task gets a `seq` of its own, or no device would hear of it.
 *
 * Only lines without a door count for `touched_at`: what a rule or a commit
 * does goes into the trail here as well, and is nobody touching the task. A
 * comment has no door written on it, so one from that week does not count.
 */
import { all, nextSeq, run, tx, type Row } from '../../kernel/platform/db/index.ts';

/** How far a stamp and its own line can be apart: both are the clock's, read twice in one write. */
const ONE_WRITE = 60_000;

export function restampTasks(): number {
  return tx(() => {
    const behind = all<Row>(
      `SELECT * FROM (
         SELECT t.id, t.seq, t.state_since, t.touched_at,
                (SELECT max(a.created_at) FROM activities a WHERE a.task_id = t.id AND a.field = 'state_id' AND a.verb = 'updated' AND a.was_since IS NULL) AS moved,
                (SELECT max(a.created_at) FROM activities a WHERE a.task_id = t.id AND a.via IS NULL AND a.was_since IS NULL AND a.actor_id <> 'system') AS edited
           FROM tasks t WHERE t.state_since IS NOT NULL)
        WHERE moved > state_since + ?1 OR edited > COALESCE(touched_at, 0) + ?1 ORDER BY seq`, ONE_WRITE,
    );
    for (const task of behind) {
      run(
        `UPDATE tasks SET state_since = ?, touched_at = ?, seq = ? WHERE id = ?`,
        Math.max(Number(task.state_since), Number(task.moved ?? 0)), Math.max(Number(task.touched_at ?? 0), Number(task.edited ?? 0)), nextSeq(), task.id,
      );
    }
    return behind.length;
  });
}

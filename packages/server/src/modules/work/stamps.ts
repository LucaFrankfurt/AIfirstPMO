/**
 * Dates for the tasks from before anybody kept them.
 *
 * `state_since` and `touched_at` arrived long after most tasks, and an empty
 * one would make every list that asks "how long has this been here" pass over
 * exactly the work it exists to find. The history knows: every change of
 * column and every edit left a line in `activities`, and every comment is a
 * row. So this reads them out of there, once, and gives each task a new `seq`
 * — a column that is only added on the server never reaches a device that
 * already holds the row.
 *
 * A `seq` of its own, each. The first version of this gave all of them one,
 * and a pull that hands out a page and goes on behind the page's last `seq`
 * went on behind every task there was: a workspace with more of them than a
 * page holds arrived with the rest missing, on every device and without a
 * word. Tasks that still share one are given their own here, so that a device
 * which was left with half a workspace is sent the other half.
 */
import { all, get, nextSeq, run, tx, type Row } from '../../kernel/platform/db/index.ts';

export function backfillTaskStamps(): number {
  return tx(() => {
    const undated = get(`SELECT 1 FROM tasks WHERE state_since IS NULL LIMIT 1`) ? dateThem() : [];
    // In the order they had: a `seq` also says what was changed last.
    const due = undated.length ? undated : all<Row>(
      `SELECT id FROM tasks WHERE seq IN (SELECT seq FROM tasks GROUP BY seq HAVING count(*) > 1) ORDER BY seq, rowid`,
    );
    for (const task of due) run(`UPDATE tasks SET seq = ? WHERE id = ?`, nextSeq(), task.id);
    return undated.length;
  });
}

function dateThem(): Row[] {
  const undated = all<Row>(`SELECT id FROM tasks WHERE state_since IS NULL ORDER BY seq, rowid`);
  // What a rule filed, from the log that is about to be pruned. A rule that
  // only changed a task used to write that task's own id there. And the parts
  // of what a rule filed are its work as well.
  run(`UPDATE tasks SET rule_id = (SELECT r.automation_id FROM automation_runs r WHERE r.created_task_id = tasks.id AND r.created_task_id <> r.task_id LIMIT 1)
        WHERE state_since IS NULL`);
  run(`UPDATE tasks SET rule_id = (SELECT p.rule_id FROM tasks p WHERE p.id = tasks.parent_id)
        WHERE state_since IS NULL AND rule_id IS NULL AND parent_id IN (SELECT id FROM tasks WHERE rule_id IS NOT NULL)`);
  run(`UPDATE tasks SET
         state_since = COALESCE(
           (SELECT max(a.created_at) FROM activities a WHERE a.task_id = tasks.id AND a.field = 'state_id' AND a.verb = 'updated'),
           created_at),
         touched_at = max(
           created_at,
           COALESCE((SELECT max(a.created_at) FROM activities a WHERE a.task_id = tasks.id AND a.actor_id <> 'system'), 0),
           COALESCE((SELECT max(c.created_at) FROM comments c WHERE c.task_id = tasks.id AND c.deleted_at IS NULL), 0))
        WHERE state_since IS NULL`);
  return undated;
}

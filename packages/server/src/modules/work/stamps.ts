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
 */
import { get, nextSeq, run } from '../../kernel/platform/db/index.ts';

export function backfillTaskStamps(): number {
  if (!get(`SELECT 1 FROM tasks WHERE state_since IS NULL LIMIT 1`)) return 0;
  const seq = nextSeq();
  const done = run(
    `UPDATE tasks SET
       state_since = COALESCE(
         (SELECT max(a.created_at) FROM activities a WHERE a.task_id = tasks.id AND a.field = 'state_id' AND a.verb = 'updated'),
         created_at),
       touched_at = max(
         created_at,
         COALESCE((SELECT max(a.created_at) FROM activities a WHERE a.task_id = tasks.id AND a.actor_id <> 'system'), 0),
         COALESCE((SELECT max(c.created_at) FROM comments c WHERE c.task_id = tasks.id AND c.deleted_at IS NULL), 0)),
       -- What a rule filed, from the log that is about to be pruned. A rule
       -- that only changed a task used to write that task's own id there.
       rule_id = (SELECT r.automation_id FROM automation_runs r WHERE r.created_task_id = tasks.id AND r.created_task_id <> r.task_id LIMIT 1),
       seq = ?
     WHERE state_since IS NULL`, seq,
  ).changes;
  // The parts of what a rule filed are its work as well.
  run(`UPDATE tasks SET rule_id = (SELECT p.rule_id FROM tasks p WHERE p.id = tasks.parent_id)
        WHERE rule_id IS NULL AND seq = ? AND parent_id IN (SELECT id FROM tasks WHERE rule_id IS NOT NULL)`, seq);
  return Number(done);
}

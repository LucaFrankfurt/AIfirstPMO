/**
 * What the rules from before are given, once.
 *
 * Three things that are true of a rule saved today and cannot be of one saved
 * last month: its log says "changed" and "filed" apart, "at most once" is
 * remembered outside the log, and a clock's rule knows what it has dealt with.
 * Without the last two an upgrade would itself set rules off — once for every
 * task that was handled long ago.
 */
import { get, run } from '../../kernel/platform/db/index.ts';
import { settleOldClocks } from './clock.ts';

export function upgradeRules(): void {
  // A rule that changed a task wrote the task's own id as "created", and every
  // other rule then took it for a rule's work and skipped it for good.
  run(`UPDATE automation_runs SET created_task_id = NULL WHERE created_task_id = task_id`);
  if (!get(`SELECT 1 FROM rule_marks LIMIT 1`)) {
    run(
      `INSERT OR IGNORE INTO rule_marks (rule_id, mark, created_at)
         SELECT automation_id, 'once:' || task_id, min(created_at) FROM automation_runs WHERE skipped = '' AND task_id <> '' GROUP BY automation_id, task_id`,
    );
  }
  settleOldClocks();
}

/**
 * What the rules from before are given, once.
 *
 * Three things that are true of a rule saved today and cannot be of one saved
 * last month: its log says "changed" and "filed" apart, "at most once" is
 * remembered outside the log, and a clock's rule knows what it has dealt with.
 * Without the last two an upgrade would itself set rules off — once for every
 * task that was handled long ago.
 */
import { all, get, nextSeq, run, type Row } from '../../kernel/platform/db/index.ts';
import { LOCALES, translate, type Locale } from '../../kernel/i18n/i18n.ts';
import { parseIds } from '../../kernel/write-path/repo.ts';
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
  tickListsForReviews();
}

/**
 * The review every project was given, without its loose ends.
 *
 * Its checklist became three sub-tasks nobody was on, and finishing the review
 * left them open: the real workspace this was measured in had one unassigned
 * task in six from here. Only the template as it was seeded, in whichever
 * language — one somebody has written anything into is theirs, and keeps
 * making sub-tasks until they say otherwise.
 */
function tickListsForReviews(): void {
  const seeded = new Set((Object.keys(LOCALES) as Locale[]).map((locale) =>
    JSON.stringify((['seed.feedbackSub1', 'seed.feedbackSub2', 'seed.feedbackSub3'] as const).map((key) => translate(locale, key)))));
  for (const row of all<Row>(`SELECT id, subtasks FROM templates WHERE kind = 'feedback' AND as_subtasks = 1 AND updated_at = created_at AND deleted_at IS NULL`)) {
    if (seeded.has(JSON.stringify(parseIds(row.subtasks)))) run(`UPDATE templates SET as_subtasks = 0, seq = ? WHERE id = ?`, nextSeq(), row.id);
  }
}

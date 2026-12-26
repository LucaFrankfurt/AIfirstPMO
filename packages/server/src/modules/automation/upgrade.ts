/**
 * What the rules from before are given, at every start and after a restore.
 *
 * What is true of a rule saved today and cannot be of one saved last month: its
 * log says "changed" and "filed" apart, "at most once" is remembered outside the
 * log, a clock's rule knows what it has dealt with, and what its template says
 * and its connection leads to is written beside it. Without the second and the
 * third an upgrade would itself set rules off — once for every task that was
 * handled long ago — and without the last it would stop some, for a change
 * nobody has made.
 *
 * Not "once, the first time": a team that goes back to the older version for a
 * week brings back a week of what that one did, and none of this about it.
 * Each step asks the rows what is missing, and finds nothing on an ordinary day.
 */
import { definitionOf } from '@kolibri/shared';
import { all, get, nextSeq, run, type Row } from '../../kernel/platform/db/index.ts';
import { LOCALES, translate, translatorFor, type Locale } from '../../kernel/i18n/i18n.ts';
import { canSeeProject, parseIds } from '../../kernel/write-path/repo.ts';
import { createNotification } from '../notifications/notify.ts';
import { settleOldClocks } from './clock.ts';
import { reaches } from './engine.ts';
import { markedNow } from './facts.ts';
import { roleOf } from './rules/automation.ts';

/** A line of the log an older version wrote: this one says which chain a run was part of, or what a button did. */
const OLDER = `r.chain_id IS NULL AND r.detail IS NULL`;

/** Up to when that log has been read for the rules a private project had. */
const LOOKED = 'rules-ask';

export function upgradeRules(): void {
  // A rule that changed a task wrote the task's own id as "created", and every
  // other rule then took it for a rule's work and skipped it for good.
  run(`UPDATE automation_runs SET created_task_id = NULL WHERE created_task_id = task_id`);
  run(
    `INSERT OR IGNORE INTO rule_marks (rule_id, mark, created_at)
       SELECT r.automation_id, 'once:' || r.task_id, min(r.created_at) FROM automation_runs r
        WHERE ${OLDER} AND r.skipped = '' AND r.task_id <> '' GROUP BY r.automation_id, r.task_id`,
  );
  for (const row of all<Row>(`SELECT id, definition FROM automations WHERE definition IS NOT NULL AND deleted_at IS NULL`)) {
    const said = definitionOf(row);
    const marked = said && JSON.stringify(markedNow(said));
    if (marked && marked !== JSON.stringify(said)) run(`UPDATE automations SET definition = ? WHERE id = ?`, marked, row.id);
  }
  settleOldClocks();
  tellPrivateProjects();
  tickListsForReviews();
}

/**
 * A rule for every project no longer runs in a private one until somebody
 * there lets it in. Said once to the people of a project it had been working
 * in, because a rule that has stopped looks like one with nothing to do.
 *
 * To those who may let it in: the members of the project who are not guests of
 * the workspace. That it had been working there, or filing into it, is read out
 * of the older version's log, so a project none of them ever came to hears nothing.
 * And only out of what was added to it since the last start of this one: a
 * project that is made private next month is no news of an update.
 */
function tellPrivateProjects(): void {
  const stopped = new Map<string, { project: Row; rules: string[] }>();
  const looked = Number(get<Row>(`SELECT created_at FROM reminders WHERE marker = ?`, LOOKED)?.created_at ?? 0);
  for (const row of all<Row>(
    `SELECT DISTINCT a.*, p.id AS home, p.name AS home_name FROM automation_runs r
       JOIN automations a ON a.id = r.automation_id
       JOIN projects p ON p.id IN ((SELECT project_id FROM tasks WHERE id = r.task_id), (SELECT project_id FROM pages WHERE id = r.task_id), (SELECT project_id FROM tasks WHERE id = r.created_task_id))
      WHERE ${OLDER} AND r.skipped = '' AND r.created_at > ? AND a.project_id IS NULL AND a.enabled = 1 AND a.deleted_at IS NULL
        AND p.visibility <> 'public' AND p.deleted_at IS NULL AND p.archived = 0
      ORDER BY a.sort_order, a.created_at`, looked,
  )) {
    if (reaches(row, String(row.home))) continue;
    const entry = stopped.get(String(row.home)) ?? { project: row, rules: [] };
    entry.rules.push(String(row.name));
    stopped.set(String(row.home), entry);
  }
  for (const [projectId, { project, rules }] of stopped) {
    const workspaceId = String(project.workspace_id);
    for (const { user_id: member } of all<Row>(`SELECT user_id FROM project_members WHERE project_id = ? AND deleted_at IS NULL`, projectId)) {
      const userId = String(member);
      if (!canSeeProject(userId, projectId) || roleOf(workspaceId, userId) === 'guest') continue;
      createNotification({
        workspaceId, userId, kind: 'rule_problem', title: translatorFor(userId)('notify.rulesAsk', { project: String(project.home_name) }),
        body: rules.join(', '), projectId, link: `/projects/${projectId}?tab=settings`,
      });
    }
  }
  run(`INSERT OR REPLACE INTO reminders (marker, user_id, created_at) VALUES (?, '', ?)`, LOOKED, Date.now());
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

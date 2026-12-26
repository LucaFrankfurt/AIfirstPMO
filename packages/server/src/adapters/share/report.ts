/**
 * A report through the public form, as whoever waits for one hears of it.
 *
 * The one thing here that starts outside the app. An intake row is written by
 * the form's route rather than through `writeEntity` — there is no account
 * behind it — so it is said too, or a form submission would be the only thing
 * that happens in Kolibri without a rule or a webhook being able to hear it.
 * The reporter's email address is not in it: nobody filing a report needs it,
 * and it was given to this instance rather than to whoever runs the hook.
 */
import { get, type Row } from '../../kernel/platform/db/index.ts';
import { onRecall, type Moment } from '../../kernel/write-path/moments.ts';
import { canSeeProject } from '../../kernel/write-path/repo.ts';

/**
 * Whether somebody may read what the form sends in.
 *
 * It promises that only the team does. So not a guest, who is sent no report
 * by the pull and gets none over REST, and nobody the project is closed to, an
 * administrator included.
 */
export const readsReports = ({ workspace_id, project_id }: Row) => (userId: string): boolean => canSeeProject(userId, String(project_id)) && !!get(
  `SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND role <> 'guest' AND deleted_at IS NULL`, workspace_id, userId,
);

export function reportOf(intake: Row): Moment {
  const share = get<Row>(`SELECT name FROM shares WHERE id = ?`, intake.share_id);
  return {
    workspaceId: String(intake.workspace_id), projectId: String(intake.project_id), actorId: '',
    actorName: String(intake.reporter ?? ''), cause: { door: 'form', name: String(share?.name ?? '') || null },
    title: String(intake.title), url: `/projects/${intake.project_id}?tab=intake`, details: String(intake.body ?? ''),
    subject: { id: intake.id, workspace_id: intake.workspace_id, project_id: intake.project_id, share_id: intake.share_id }, seenBy: readsReports(intake),
  };
}

/** For a rule that could not take them all at once. One that somebody has dealt with meanwhile is no longer waiting for anybody. */
export const installReportRecall = (): void => onRecall('report_arrived', (id) => {
  const intake = get<Row>(`SELECT * FROM intakes WHERE id = ? AND status = 'new' AND deleted_at IS NULL`, id);
  return intake ? reportOf(intake) : null;
});

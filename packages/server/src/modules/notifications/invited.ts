/**
 * Told that they are in a private project now.
 *
 * Such a project appears among somebody's others from one moment to the next,
 * and until they look there nothing says so. An open project is everybody's
 * already, so a name on its list is no news.
 */
import { translatorFor } from '../../kernel/i18n/i18n.ts';
import { get, nextSeq, run, type Row } from '../../kernel/platform/db/index.ts';
import { canSeeProject, displayName, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { cameAbout, didItThemselves, faceFor } from './audience.ts';
import { createNotification } from './notify.ts';

export function tellInvited(row: Row, before: Row | undefined, opts: WriteOpts): void {
  const userId = String(row.user_id);
  const projectId = String(row.project_id);
  // Taken out again: the invitation goes too. It would name a project they cannot open, and lead nowhere.
  if (row.deleted_at) {
    run(
      `UPDATE notifications SET deleted_at = ?1, updated_at = ?1, seq = ?2 WHERE user_id = ?3 AND project_id = ?4 AND kind = 'invite' AND deleted_at IS NULL`,
      Date.now(), nextSeq(), userId, projectId,
    );
    return;
  }
  if ((before && !before.deleted_at && before.user_id === row.user_id) || didItThemselves(userId, opts)) return;
  const project = get<Row>(`SELECT name, visibility, deleted_at FROM projects WHERE id = ?`, projectId);
  if (!project || project.deleted_at || project.visibility === 'public' || !canSeeProject(userId, projectId)) return;
  // Two people may have had the same thought. One that still lies there unread has said it.
  if (get(
    `SELECT 1 FROM notifications WHERE user_id = ? AND project_id = ? AND kind = 'invite' AND read_at IS NULL AND archived_at IS NULL AND deleted_at IS NULL`,
    userId, projectId,
  )) return;
  const t = translatorFor(userId);
  createNotification({
    workspaceId: String(row.workspace_id), userId, kind: 'invite',
    title: t('notify.invited', { name: displayName(opts.actorId), project: String(project.name) }),
    body: cameAbout(t, userId, opts),
    projectId, link: `/projects/${projectId}`, actorId: faceFor(userId, opts),
  });
}

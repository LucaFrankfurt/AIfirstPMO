/**
 * Who is in a private project, and that there is always somebody.
 *
 * `canSeeProject` asks one table who may open such a project, so a row in it is
 * the invitation itself. Anybody in the project who may write can add one, for
 * somebody else; `guardReferences` turns away whoever is outside, because the
 * row names a project they cannot open. What is left to say is here: who stays
 * (`whyStays`), who is in it from the moment it is closed, and that one person
 * is one row.
 */
import { whyStays, type EntityName, type PersonIn } from '@kolibri/shared';
import { all, get, nextSeq, run, type Row } from '../../../kernel/platform/db/index.ts';
import { HttpError } from '../../../kernel/platform/http.ts';
import { uid } from '../../../kernel/platform/ids.ts';
import { type EntityRule, writeEntity, type WriteOpts } from '../../../kernel/write-path/repo.ts';

/** What a membership is one of, and the column that says so. */
const MEMBER_OF = { projectMember: ['project_members', 'project_id'], teamMember: ['team_members', 'team_id'] } as const;

/** Whoever is in the project and still in its workspace. */
const peopleOf = (projectId: string): PersonIn[] => all<Row>(
  `SELECT m.user_id AS id, w.role FROM project_members m
     JOIN workspace_members w ON w.workspace_id = m.workspace_id AND w.user_id = m.user_id
    WHERE m.project_id = ? AND m.deleted_at IS NULL AND w.deleted_at IS NULL`, projectId,
) as unknown as PersonIn[];

const isPrivate = (project: Row | undefined): boolean => !!project && !project.deleted_at && project.visibility !== 'public';

function guardLeaving(values: Record<string, unknown>, existing: Row, opts: WriteOpts): void {
  const leaves = opts.op === 'delete' || (['project_id', 'user_id'] as const).some((field) => values[field] !== undefined && values[field] !== existing[field]);
  if (!leaves || existing.deleted_at) return;
  const project = get<Row>(`SELECT visibility, lead_id, deleted_at FROM projects WHERE id = ?`, existing.project_id);
  // In the trash too: whoever is on the list then is who can put it back.
  if (!project || project.visibility === 'public') return;
  const why = whyStays(peopleOf(String(existing.project_id)), project.lead_id as string | null, String(existing.user_id));
  if (why === 'last') throw new HttpError(409, 'Somebody who can invite others has to stay in a private project', 'project_last_person');
  if (why === 'lead') throw new HttpError(409, 'Whoever leads a private project stays in it until somebody else leads it', 'project_lead_stays');
}

/**
 * One person, one row, whichever device wrote it.
 *
 * The table holds one for each pair, and keeps the one of somebody who has been
 * taken out. So whoever came back, or was invited on two devices at once, was
 * refused with an error out of the database. The newer row takes the place of
 * the one there is, and the devices are told that the other is gone. A device
 * that has not heard yet takes them out by the row it knows, so what is written
 * down says which one stands for it now; the push goes by that (`nowCalled`).
 */
function onlyOne(entity: keyof typeof MEMBER_OF, id: string, values: Record<string, unknown>, workspaceId: string): void {
  const [table, column] = MEMBER_OF[entity];
  if (!values[column] || !values.user_id) return;
  const now = Date.now();
  for (const other of all<Row>(`SELECT id FROM ${table} WHERE ${column} = ? AND user_id = ? AND id <> ?`, values[column], values.user_id, id)) {
    run(`DELETE FROM ${table} WHERE id = ?`, other.id);
    run(
      `INSERT INTO purges (id, workspace_id, entity, row_id, reason, replaced_by, created_at, updated_at, seq, clocks)
       VALUES (?, ?, ?, ?, 'replaced', ?, ?, ?, ?, '{}')`,
      uid(), workspaceId, entity, other.id, id, now, now, nextSeq(),
    );
  }
}

/** Onto the project's list with them, unless they are on it or are not in the workspace. */
function letIn(project: Row, userId: unknown, opts: WriteOpts): void {
  if (!userId || get(`SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ? AND deleted_at IS NULL`, project.id, userId)) return;
  if (!get(`SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND deleted_at IS NULL`, project.workspace_id, userId)) return;
  writeEntity('projectMember', uid(), { project_id: project.id, user_id: userId, role: 'member' }, { ...opts, op: 'upsert' });
}

const asServer = (opts: WriteOpts): WriteOpts => ({ ...opts, system: true, announce: false });

export const peopleRules = {
  entities: ['projectMember', 'teamMember', 'project'],
  guards(entity, _id, values, existing, opts) {
    if (entity === 'projectMember' && existing) guardLeaving(values, existing, opts);
  },
  invariants(entity: EntityName, id, values, existing, _forced, opts) {
    if (!existing && (entity === 'projectMember' || entity === 'teamMember')) onlyOne(entity, id, values, opts.workspaceId);
    // Before the door shuts: they could open it all along, and are not sent all of it once more for having been let in.
    if (entity === 'project' && !opts.system && existing?.visibility === 'public' && (values.visibility ?? 'public') !== 'public') {
      for (const who of [opts.actorId, values.lead_id === undefined ? existing.lead_id : values.lead_id]) letIn(existing, who, asServer(opts));
    }
  },
  /**
   * Whoever closes a project is in it, and so is its lead.
   *
   * An open project asks nobody whether they are on its list, so most are not,
   * and closing one shut out the person who did it a moment later. They are not
   * told: they could open it all along. Somebody named as the lead of one that
   * is closed already could not, so that is an invitation like any other.
   *
   * Not where the server writes for itself. A new, a copied and an imported
   * project say themselves who is in them.
   */
  effects(entity, row, before, changed, opts) {
    if (entity !== 'project' || opts.system || !isPrivate(row)) return;
    if (!isPrivate(before)) {
      letIn(row, opts.actorId, asServer(opts));
      letIn(row, row.lead_id, asServer(opts));
    } else if (changed.lead_id !== undefined) letIn(row, row.lead_id, { ...asServer(opts), announce: true });
  },
} satisfies EntityRule;

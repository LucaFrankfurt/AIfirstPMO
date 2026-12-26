/**
 * The rows that reach a device because of the role of whoever it belongs to.
 *
 * A pull knows rows and not readers. So where somebody's role changes, and with
 * it what they are sent, nothing about these rows says so: they lie behind the
 * cursor of a guest who has just become a member, and they stay in the mirror
 * of a member who has just become a guest. They are sent out once more by
 * moving their `seq`, the same way as `resendUser` and the addresses of the
 * webhooks. What the pull then makes of one is a row for whoever may have it,
 * and for everybody else word that it is gone; see `takenBack` in `sync.ts`.
 *
 * Everything whose clause in `filterFor` asks for a role belongs in this list.
 * What asks for a role inside a row instead, as a hook's address does, is
 * resent by its own area.
 */
import { ENTITIES, WORKSPACE_ROLES, type EntityName, type WorkspaceRole } from '@kolibri/shared';
import { all, nextSeq, run, type Row } from '../platform/db/index.ts';
import type { EntityRule } from '../write-path/repo.ts';

/** The role each kind asks for. A secret's is its environment's to say, so any change of role may be about it. */
export const BY_ROLE = {
  rate: 'admin',
  intake: 'member',
  meeting: 'member',
  agendaItem: 'member',
  application: 'member',
  incident: 'member',
  incidentUpdate: 'member',
  secret: null,
  /** The files on an incident, and no others. */
  attachment: 'member',
} as const satisfies Partial<Record<EntityName, WorkspaceRole | null>>;

export type ByRole = keyof typeof BY_ROLE;

/** Deleted ones too: a tombstone holds everything the row did. A number each, because a pull pages by it. */
export function resendRows(entity: ByRole, column: 'workspace_id' | 'environment_id', id: string): void {
  const { table } = ENTITIES[entity];
  const only = entity === 'attachment' ? `AND subject_kind = 'incident'` : '';
  for (const row of all<Row>(`SELECT id FROM ${table} WHERE ${column} = ? ${only}`, id)) run(`UPDATE ${table} SET seq = ? WHERE id = ?`, nextSeq(), row.id);
}

/** The registry lists the roles with the one that may do most first. */
const reaches = (role: WorkspaceRole, asks: WorkspaceRole): boolean => WORKSPACE_ROLES.indexOf(role) <= WORKSPACE_ROLES.indexOf(asks);

export const byRoleRules = {
  entities: ['member'],

  /** The role alone, whether or not the membership is alive: somebody let back in as a guest still has the device they had. */
  effects(_entity, row, before) {
    if (!before || before.role === row.role) return;
    for (const [entity, asks] of Object.entries(BY_ROLE) as [ByRole, WorkspaceRole | null][]) {
      const same = asks && reaches(before.role as WorkspaceRole, asks) === reaches(row.role as WorkspaceRole, asks);
      if (!same) resendRows(entity, 'workspace_id', String(row.workspace_id));
    }
  },
} satisfies EntityRule;

/**
 * Who may change a rule or a template, on this side of the wire. Mirrors
 * `mayEditRule` on the server, which is the half that refuses.
 */
export interface Owned {
  project_id: string | null;
  created_by?: string | null;
}

/** Every member writes them for their projects; one for the whole workspace is its author's and the admins'. */
export const mayEdit = (who: { me: string; admin: boolean; canWrite: boolean }, row: Owned): boolean =>
  who.canWrite && (who.admin || !!row.project_id || (!!row.created_by && row.created_by === who.me));

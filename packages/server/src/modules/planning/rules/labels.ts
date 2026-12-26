/**
 * A label that has become another one, arriving after it did.
 *
 * Somebody on a train labels a task "Bug" while a colleague merges the ten
 * labels of that name into one. What arrives in the evening names a label in
 * the trash, which no screen draws: the word would be gone without anybody
 * having taken it off. So an id whose label is gone means the living one of
 * the same name, where the task or the page may wear one, and the device is
 * told. A label nobody replaced stays what it was, a name that shows nowhere.
 */
import { labelApplies, sameName, type Label } from '@kolibri/shared';
import { all, type Row } from '../../../kernel/platform/db/index.ts';
import { parseIds, type EntityRule } from '../../../kernel/write-path/repo.ts';

export const labelRules = {
  entities: ['task', 'page'],
  invariants(entity, id, values, existing, forced, opts) {
    if (opts.system || values.labels === undefined) return;
    const worn = parseIds(values.labels);
    const gone = worn.length ? all<Row>(
      `SELECT id, name FROM labels WHERE deleted_at IS NOT NULL AND id IN (SELECT value FROM json_each(?))`, JSON.stringify(worn),
    ) : [];
    if (!gone.length) return;
    const projectId = (values.project_id !== undefined ? values.project_id : existing?.project_id) ?? null;
    const living = all<Row>(
      `SELECT * FROM labels WHERE workspace_id = ? AND deleted_at IS NULL AND (project_id IS NULL OR project_id = ?) ORDER BY project_id IS NULL, created_at`,
      opts.workspaceId, projectId,
    ).filter((label) => labelApplies(label as unknown as Label, entity === 'page' ? 'page' : 'task'));
    const now = new Map(gone.flatMap((label) => {
      const twin = living.find((one) => sameName(String(one.name), String(label.name)));
      return twin ? [[String(label.id), String(twin.id)] as const] : [];
    }));
    if (!now.size) return;
    values.labels = JSON.stringify([...new Set(worn.map((one) => now.get(one) ?? one))]);
    forced.labels = values.labels;
  },
} satisfies EntityRule;

/**
 * The tasks somebody else's text names.
 *
 * A commit message, a branch, the description of a pull request, a field of a
 * call: what counts as naming a task is one thing, or a reference that works in
 * a commit would silently not work in the pull request that brings it.
 */
import { all, type Row } from '../../kernel/platform/db/index.ts';

/** `WEB-12`, `fixes WEB-12`, `feature/web-12-login` — anything that names a task. */
export const REFERENCE = /\b([A-Za-z][A-Za-z0-9]{0,9})-(\d{1,7})\b/g;

/** Tasks one text may name. A changelog pasted into a description is not a hundred references. */
const MAX_NAMED = 20;
/** How much of a text is read for them. */
const MAX_READ = 50_000;

export interface NamedScope {
  workspaceId: string;
  /** Only this project's, when whoever asks was given one. */
  projectId?: string | null;
}

/** In the order they are named, each once. */
export function tasksNamed(text: string, scope: NamedScope): Row[] {
  const names = [...new Set(
    [...text.slice(0, MAX_READ).matchAll(REFERENCE)].map((match) => `${match[1].toUpperCase()}-${match[2]}`),
  )].slice(0, 500);
  if (!names.length) return [];
  const found = new Map(all<Row>(
    `SELECT * FROM tasks
      WHERE workspace_id = ? AND (? IS NULL OR project_id = ?) AND deleted_at IS NULL
        AND upper(identifier) IN (${names.map(() => '?').join(',')})`,
    scope.workspaceId, scope.projectId ?? null, scope.projectId ?? null, ...names,
  ).map((task) => [String(task.identifier).toUpperCase(), task]));
  return names.flatMap((name) => found.get(name) ?? []).slice(0, MAX_NAMED);
}

/**
 * The words the rest of the registry is built from.
 *
 * Under `types.ts` rather than in it, because two files there need each other:
 * a row that holds a rule is described in one, and what a rule may say — which
 * priorities, whose filters — in the other. Neither may import its importer,
 * so what they share stands below both. Everything here is exported from
 * `types.ts` as well; nothing outside this directory needs to know the split.
 */

export type ID = string;
export type ISODate = string;

export const PRIORITIES = ['urgent', 'high', 'medium', 'low', 'none'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const STATE_GROUPS = ['backlog', 'unstarted', 'started', 'completed', 'cancelled'] as const;
export type StateGroup = (typeof STATE_GROUPS)[number];

export const WORKSPACE_ROLES = ['owner', 'admin', 'member', 'guest'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export const RELATION_KINDS = ['blocks', 'blocked_by', 'relates_to', 'duplicates', 'duplicated_by'] as const;
export type RelationKind = (typeof RELATION_KINDS)[number];

/**
 * Who gets the task an automation creates.
 *
 * Deliberately a list of *selectors* rather than a list of user ids: a rule
 * that says "the people working on it and whoever leads the project" keeps
 * meaning that after the team changes, which a list of ids does not. Several
 * selectors combine, and the result is de-duplicated.
 */
export const RECIPIENT_KINDS = [
  'user', 'assignees', 'creator', 'actor', 'lead', 'team', 'role',
  /** Whoever is on it, and the project's lead where nobody is. */
  'responsible',
  /** Whoever was named to look at it. */
  'reviewer',
  /** Whoever a button asked for. */
  'answer',
] as const;
export type RecipientKind = (typeof RECIPIENT_KINDS)[number];

export interface Recipient {
  kind: RecipientKind;
  /** User id for `user`, team id for `team`, role name for `role`, the question's id for `answer`. */
  ref?: ID | WorkspaceRole | null;
}

export interface Filters {
  state?: ID[];
  group?: StateGroup[];
  priority?: Priority[];
  assignee?: ID[];
  label?: ID[];
  cycle?: ID[];
  module?: ID[];
  project?: ID[];
  created_by?: ID[];
  /** Who is asked to look at it. `''` is nobody. */
  reviewer?: ID[];
  /**
   * Custom field answers: the field's id, then the answers that pass. Two
   * reserved tokens let a filter ask about a field with no list of options —
   * `''` is "nothing here" and `'*'` is "something here". See `fields.ts`.
   */
  field?: Record<ID, string[]>;
  text?: string;
  due?: 'overdue' | 'today' | 'week' | 'none';
  /** Whether something unfinished stands in its way. */
  blocked?: boolean;
  /**
   * Whether it stands in a column for reviews, by the column's name.
   *
   * A question of its own, and not the ids of the columns that are called so
   * today: a view holding those would leave out the reviews of every project
   * made after it was saved.
   */
  in_review?: boolean;
  /** Touched by no person for at least this many days. A rule's own change does not count. */
  quiet?: number;
  /** In its present column for at least this many days. */
  waiting?: number;
  /** Whether it still has unfinished sub-tasks. */
  subtasks?: 'open' | 'none';
  /**
   * The same questions, asked the other way round.
   *
   * `Filters` is otherwise a conjunction of "is one of", which cannot say
   * *not* — and "everything except the done column" is the second thing
   * anybody wants from a filter. A field named here excludes rather than
   * includes; for a field that holds a list (assignees, labels) a task is
   * excluded when **any** of its values is named.
   */
  not?: {
    state?: ID[];
    group?: StateGroup[];
    priority?: Priority[];
    assignee?: ID[];
    label?: ID[];
    cycle?: ID[];
    module?: ID[];
    project?: ID[];
    reviewer?: ID[];
  };
}

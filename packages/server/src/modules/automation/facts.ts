/**
 * What a rule needs to know about a task that the task does not carry.
 *
 * The shared code decides; this reads. Kept in one place because three things
 * ask it — the engine as a task changes, the clock as it looks for tasks that
 * have waited, and "Try it" — and a preview that reads the world differently
 * from the run is worse than none.
 */
import {
  fieldValueId, HORIZON_DAYS, addDays, isReviewColumn, refsOf, relocate, sameName, widen,
  type FieldKind, type Filters, type NameOf, type PlanContext, type Recipient, type RefKind, type Remap, type RuleDefinition, type RuleFacts, type RuleStep, type Scoped, type StateGroup, type Task, type ViewLookup,
} from '@kolibri/shared';
import { createHash } from 'node:crypto';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { todayFor } from '../../kernel/i18n/i18n.ts';
import { canSeeProject, parseIds, serialize } from '../../kernel/write-path/repo.ts';
import { hasOpenSubtasks, isBlocked } from '../work/open.ts';
import { followsParent, keptOut, vocabularyOf } from '../work/rules/work.ts';
import { resolveRecipients } from './recipients.ts';

export { hasOpenSubtasks, isBlocked };

export const taskOf = (row: Row): Task => serialize('task', row) as unknown as Task;

/** The filters' questions, answered out of the database for whoever's day this is. */
export function lookup(whose: string, now = Date.now()): ViewLookup {
  const day = todayFor(whose, now);
  const columns = new Map<string, Row | undefined>();
  const column = (id: string): Row | undefined => {
    if (!columns.has(id)) columns.set(id, get<Row>(`SELECT name, group_key FROM states WHERE id = ?`, id));
    return columns.get(id);
  };
  return {
    day,
    horizon: addDays(day, HORIZON_DAYS),
    now,
    groupOf: (stateId) => column(stateId)?.group_key as StateGroup | undefined,
    inReview: (stateId) => isReviewColumn(column(stateId) as Parameters<typeof isReviewColumn>[0]),
    kindOf: (fieldId) => get<Row>(`SELECT kind FROM custom_fields WHERE id = ? AND deleted_at IS NULL`, fieldId)?.kind as FieldKind | undefined,
    answerTo: (taskId, fieldId) => get<Row>(
      `SELECT value FROM field_values WHERE id = ? AND deleted_at IS NULL`, fieldValueId(taskId, fieldId),
    )?.value as string | undefined,
    blocked: isBlocked,
    openSubtasks: hasOpenSubtasks,
  };
}

/* ---------------------------------------------------------- names for ids */

/** What an id was called: its row's name, or the name the rule remembers it by. */
function nameOf(table: 'states' | 'labels', id: string, names: Record<string, string> | undefined): string | undefined {
  return names?.[id] ?? (get<Row>(`SELECT name FROM ${table} WHERE id = ?`, id)?.name as string | undefined);
}

/**
 * The column an id means in this project: itself where it belongs there,
 * otherwise the one called the same.
 *
 * Called what it was when the rule was saved, before what it is called now. A
 * rule for every project is its author's, and whoever renames one column of
 * one project would otherwise have rewritten it for all the others.
 */
export function columnIn(projectId: string, stateId: string, names?: Record<string, string>): string | null {
  const own = get<Row>(`SELECT id FROM states WHERE id = ? AND project_id = ? AND deleted_at IS NULL`, stateId, projectId);
  if (own) return String(own.id);
  const name = nameOf('states', stateId, names);
  const twin = name && all<Row>(`SELECT id, name FROM states WHERE project_id = ? AND deleted_at IS NULL ORDER BY sort_order`, projectId)
    .find((row) => sameName(String(row.name), name));
  return twin ? String(twin.id) : null;
}

/** The first column of a kind in this project, as its board shows them. */
export const firstColumn = (projectId: string, group: string): string | null => (get<Row>(
  `SELECT id FROM states WHERE project_id = ? AND group_key = ? AND deleted_at IS NULL ORDER BY sort_order LIMIT 1`, projectId, group,
)?.id as string | undefined) ?? null;

/** The labels a project's tasks can wear: its own, and the whole workspace's. */
const labelsOf = (projectId: string): Row[] => all<Row>(
  `SELECT l.id, l.name, l.project_id FROM labels l JOIN projects p ON p.id = ?1
    WHERE l.workspace_id = p.workspace_id AND l.deleted_at IS NULL
      AND (l.project_id = ?1 OR (l.project_id IS NULL AND COALESCE(l.applies_to, 'all') <> 'pages'))
    ORDER BY l.project_id IS NULL, l.name`,
  projectId,
);

export function labelIn(projectId: string, labelId: string, names?: Record<string, string>): string | null {
  const known = labelsOf(projectId);
  if (known.some((row) => row.id === labelId)) return labelId;
  const name = nameOf('labels', labelId, names);
  const twin = name && known.find((row) => sameName(String(row.name), name));
  return twin ? String(twin.id) : null;
}

/**
 * A workspace rule's conditions, with the ids that mean the same in this project.
 *
 * Every label of that name and not only the first: a project can have its own
 * beside the whole workspace's, where the others of that name were merged and
 * it stayed out, and its tasks wear its own.
 */
export const spellFor = <T extends Filters>(projectId: string, filters: T, names?: Record<string, string>): T => widen(filters, (kind, id) => {
  const column = kind === 'state' ? columnIn(projectId, id, names) : null;
  if (kind === 'state') return column ? [column] : [];
  const name = nameOf('labels', id, names);
  return labelsOf(projectId).filter((row) => row.id === id || sameName(String(row.name), name)).map((row) => String(row.id));
});

/** Whose calendar a task goes by: its first assignee's, else its creator's, else the server's. */
export const whoseDay = (task: Row): string => String(parseIds(task.assignees)[0] ?? task.created_by ?? '');

export const dayOfTask = (task: Row, at = Date.now()): string => todayFor(whoseDay(task), at);

/* ------------------------------------------------------------ for the plan */

export interface PlanFacts {
  actorId: string;
  /** Whether whoever set it off is left out of who gets work. */
  excludeActor: boolean;
  answers?: Record<string, string>;
  names?: Record<string, string>;
  mayMove: boolean;
  /** Whether work may be filed here on the authority this runs under. */
  mayFile: (projectId: string) => boolean;
  now?: number;
}

export function planContext(facts: PlanFacts): PlanContext {
  return {
    today: todayFor(facts.actorId, facts.now),
    mayMove: facts.mayMove,
    people: (who: Recipient[], task) => resolveRecipients(who, {
      workspaceId: task.workspace_id,
      task: { ...task, assignees: JSON.stringify(task.assignees ?? []) } as Row,
      project: get<Row>(`SELECT * FROM projects WHERE id = ?`, task.project_id),
      actorId: facts.actorId,
      excludeActor: facts.excludeActor,
      targetProjectId: task.project_id,
      answers: facts.answers,
    }),
    column: (project, state) => columnIn(project, state, facts.names),
    first: firstColumn,
    label: (project, label) => labelIn(project, label, facts.names),
    labelNamed: (project, word) => (labelsOf(project).find((row) => sameName(String(row.name), word))?.id as string | undefined) ?? null,
    landing: () => null,
    missing: (task) => (task.state_id ? keptOut(task.state_id, task) : []),
  };
}

/** `planContext` for one task: what it wears once it is filed elsewhere depends on where it is now. */
export function planContextFor(row: Row, facts: PlanFacts): PlanContext {
  const context = planContext(facts);
  // "In three days" from the day it is for whoever has the task, where a clock
  // asked and nobody is there to have a day of their own.
  if (!facts.actorId) context.today = dayOfTask(row, facts.now);
  context.landing = (project, task): Scoped | null => {
    if (!takesWork(project, row.workspace_id) || !facts.mayFile(project)) return null;
    return relocate(
      { state_id: task.state_id, labels: task.labels, cycle_id: task.cycle_id, module_id: task.module_id },
      vocabularyOf(task.project_id), vocabularyOf(project), followsParent(task.parent_id, project),
    );
  };
  // A reviewer who cannot open the project it goes to does not come along (see
  // `settleProjectMove`), so a column that asks for one is not given this one.
  const { missing } = context;
  context.missing = (task) => missing!(task.project_id === row.project_id || !task.reviewer_id || canSeeProject(task.reviewer_id, task.project_id)
    ? task : { ...task, reviewer_id: null });
  return context;
}

/** Whether work can be filed in this project at all: it is there, still going on, and no folder of others. */
export const takesWork = (projectId: string, workspaceId: unknown): boolean => !!get(
  `SELECT 1 FROM projects WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL AND archived = 0 AND coalesce(is_container, 0) = 0`, projectId, workspaceId,
);

/** Whether everybody in the workspace may open this project. */
export const isOpen = (projectId: unknown): boolean =>
  !!get(`SELECT 1 FROM projects WHERE id = ? AND visibility = 'public'`, projectId);

/* ------------------------------------------------------- what an id points at */

export const TABLES: Record<RefKind, string> = {
  state: 'states', label: 'labels', project: 'projects', cycle: 'cycles', module: 'modules', user: 'users',
  team: 'teams', template: 'templates', webhook: 'webhooks', field: 'custom_fields',
};

/**
 * Whether the workspace has a column or a label called this, other than the
 * one that went. Asked for somebody, only where they may look: the name of a
 * private project's column is not theirs to guess at.
 */
export const stillNamed = (workspaceId: string, kind: 'state' | 'label', name: string, except: string, userId: string | null = null): boolean =>
  !!name && all<Row>(`SELECT name, project_id FROM ${TABLES[kind]} WHERE workspace_id = ? AND deleted_at IS NULL AND id <> ?`, workspaceId, except)
    .some((row) => sameName(String(row.name), name) && (userId === null || canSeeProject(userId, row.project_id as string | null)));

/**
 * What an id points at, for somebody who may be asking about work that is not
 * theirs to see, or for nobody in particular. Undefined for a row of another workspace and for one in a
 * project they cannot open — both are "never heard of it".
 *
 * With what the rule remembers a column or label was called: whether one of
 * that name is still there, also once the row itself has left the trash.
 */
export function lookFor(workspaceId: string, userId: string | null): NonNullable<RuleFacts['look']> {
  const seen = (kind: RefKind, id: string): { gone?: boolean; project?: string | null; hidden?: boolean; target?: string | null } | undefined => {
    if (kind === 'user') {
      const member = get<Row>(`SELECT deleted_at FROM workspace_members WHERE workspace_id = ? AND user_id = ? ORDER BY deleted_at IS NOT NULL LIMIT 1`, workspaceId, id);
      return member ? { gone: member.deleted_at != null } : undefined;
    }
    const row = get<Row>(`SELECT * FROM ${TABLES[kind]} WHERE id = ? AND workspace_id = ?`, id, workspaceId);
    if (!row) return undefined;
    const project = kind === 'project' ? String(row.id) : (row.project_id as string | null) ?? null;
    if (project && userId !== null && !canSeeProject(userId, project)) return undefined;
    return { gone: row.deleted_at != null || (kind === 'template' && !!row.archived), project, hidden: !!project && !isOpen(project),
      ...(kind === 'template' ? { target: (row.target_project_id as string | null) ?? null } : {}) };
  };
  return (kind, id, name) => {
    const found = seen(kind, id);
    if ((found && !found.gone) || !name || (kind !== 'state' && kind !== 'label') || !stillNamed(workspaceId, kind, name, id, userId)) return found;
    return { ...found, gone: true, named: true };
  };
}

/**
 * What an id is called, for one reader: a sentence about a rule is read by
 * people who may not open everything it names. Nothing for what is gone or not
 * theirs, unless the rule remembers what the column or label was called.
 */
export function namesFor(workspaceId: string, userId: string, remembered?: Record<string, string>): NameOf {
  const look = lookFor(workspaceId, userId);
  return Object.assign((kind: RefKind, id: string) => {
    const found = look(kind, id);
    const name = found && !found.gone ? get<Row>(`SELECT name FROM ${TABLES[kind]} WHERE id = ?`, id)?.name : undefined;
    return name ? String(name) : remembered?.[id];
  }, { fieldKind: (id: string) => (look('field', id) ? get<Row>(`SELECT kind FROM custom_fields WHERE id = ?`, id)?.kind as FieldKind | undefined : undefined) });
}

const markOf = (text: string): string => createHash('sha256').update(text).digest('base64url').slice(0, 16);

/** The words a template writes on a task, as a mark to compare. Only those a value can be put into: the rest tells nobody anything about the work it was filed for. */
export const wordsOf = (template: Row): string =>
  markOf(JSON.stringify([template.title ?? template.name ?? '', template.description ?? '', parseIds(template.subtasks)]));

/** Where a template files and what it says there, as of now. */
const agreedOf = (id: string): { target: string | null; says: string | null } => {
  const template = get<Row>(`SELECT * FROM templates WHERE id = ?`, id);
  return { target: (template?.target_project_id as string | null) ?? null, says: template ? wordsOf(template) : null };
};

/**
 * Where a connection leads and how much goes there, as a mark to compare and
 * not to read: addresses are the administrators'. All of the address and not
 * only the server, because at Slack two companies differ in the path. And a
 * chat is sent the rule's own sentence, where any other receiver is sent the
 * whole task beside it, so the one is no agreement to the other.
 */
const marksOf = (hook: string): { all: string; now: string } | null => {
  const row = get<Row>(`SELECT url, format FROM webhooks WHERE id = ?`, hook);
  if (!row?.url) return null;
  const all = markOf(String(row.url));
  return { all, now: (row.format ?? 'kolibri') === 'kolibri' ? all : markOf(`${row.url} words`) };
};
const leadsTo = (hook: string): string | null => marksOf(hook)?.now ?? null;

/**
 * Whether a connection still goes where it went when the rule was read, and is
 * sent no more than then. Less is nothing to ask anybody about. A rule from
 * before this was written down says nothing about it.
 */
export const leadsAsAgreed = (leads: string | null | undefined, hook: string): boolean => {
  if (leads === undefined) return true;
  const marks = marksOf(hook);
  return leads === (marks?.now ?? null) || leads === marks?.all;
};

/**
 * Whether a template still files what this rule was read as filing.
 *
 * The template is its own author's to change, and the rule was read — and let
 * in, where that was needed — as filing where the template filed then. A rule
 * from before that was written down keeps to itself what is private.
 *
 * Where private work would leave its project, also with the words the template
 * had then: "one more task" can be made to say the title. The project's own
 * templates are its own to word. `home` is the project it is about, and `from`
 * every project it belongs to, which can be several for a KPI.
 */
export function filesAsAgreed(step: Extract<RuleStep, { do: 'file' }>, template: Row, home: string, from: readonly unknown[]): boolean {
  const target = (template.target_project_id as string | null) ?? null;
  const goesOut = from.some((id) => !!id && id !== (target ?? home) && !isOpen(id));
  const agreed = step.target !== undefined ? step.target === target : !target || target === home || (isOpen(target) && isOpen(home));
  return agreed && !(goesOut && template.project_id !== home && step.says !== wordsOf(template));
}

/**
 * What the columns and labels are called today, for the day one of them is
 * gone, and where its templates file, what they say and where its connections
 * lead today, for the day one is changed.
 *
 * Without the names of anything private that is not this rule's own: everybody
 * who reads the rule reads them. `known` is what was written down before: one
 * that has gone since is still called that.
 */
export function remember(definition: RuleDefinition, projectId: string | null, known: Record<string, string> = {}): RuleDefinition {
  const names: Record<string, string> = {};
  for (const { kind, id } of refsOf(definition)) {
    if (kind !== 'state' && kind !== 'label') continue;
    const row = get<Row>(`SELECT name, project_id, deleted_at FROM ${TABLES[kind]} WHERE id = ?`, id);
    const readable = row?.name && (!row.project_id || row.project_id === projectId || isOpen(row.project_id));
    const name = (row && !row.deleted_at ? undefined : known[id]) ?? (readable ? String(row.name) : undefined);
    if (name) names[id] = name;
  }
  return {
    ...definition,
    then: definition.then.map((step) => (step.do === 'file' ? { ...step, ...agreedOf(step.template) }
      : step.do === 'send' ? { ...step, leads: leadsTo(step.hook) } : step)),
    ...(Object.keys(names).length ? { names } : { names: undefined }),
  };
}

/** What a rule says, as a mark: with all that is written down beside it, and whatever order its parts are stored in. */
export const sayingOf = (definition: RuleDefinition): string => markOf(JSON.stringify(definition, (_key, value: unknown) => (
  value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value)));

/** The marks a version that kept fewer of them has left out, as of today. One that knew nothing of targets is left as it is: see `fileTemplate`. */
export const markedNow = (definition: RuleDefinition): RuleDefinition => ({
  ...definition,
  then: definition.then.map((step) => (step.do === 'file' && step.target !== undefined && step.says === undefined ? { ...step, says: agreedOf(step.template).says }
    : step.do === 'send' && step.leads === undefined ? { ...step, leads: leadsTo(step.hook) } : step)),
});

/**
 * The marks of a rule that is taken along, into a copy of its project or out of
 * a file: what was agreed to there, and not what is there today.
 *
 * Copying a project is no more reading its rules than merging two labels is.
 * One that has stopped until somebody looks at it is a rule that has stopped
 * in the copy as well. The words are compared by what they say, so a template
 * that came along unchanged is the one that was read; and where it files is
 * its project's counterpart where the template itself has one.
 */
export const takenAlong = (before: RuleDefinition, after: RuleDefinition, remap: Remap): RuleDefinition => markedNow({
  ...after,
  then: after.then.map((step, index) => {
    const was = before.then[index];
    if (step.do !== 'file' || was?.do !== 'file' || !was.target || was.template === step.template) return step;
    return { ...step, target: remap('project', was.target) };
  }),
});

/** Whether a template still goes where it went, with the words it had, when the rule was saved. */
const asAgreed = (step: Extract<RuleStep, { do: 'file' }>): boolean => {
  const now = agreedOf(step.template);
  return step.target === now.target && step.says === now.says;
};

/**
 * A definition with other ids in it, keeping what was written down about the
 * ones that stayed.
 *
 * `remember` looks everything up as it is today, which is right when somebody
 * has just read the rule and saved it. Nobody has here: a merge of two labels
 * would agree to a template that was pointed somewhere else last night, and
 * have a rule for every project follow a column one of them has renamed.
 *
 * `same` says that another template stands in for the one there was because it
 * says the same today. That is what was agreed to only where the old one had
 * not been changed since.
 */
export function carried(before: RuleDefinition, after: RuleDefinition, projectId: string | null, same = false): RuleDefinition {
  const fresh = remember(after, projectId);
  const names = Object.fromEntries(refsOf(after).flatMap(({ id }) => {
    const name = before.names?.[id] ?? fresh.names?.[id];
    return name ? [[id, name]] : [];
  }));
  return {
    ...fresh,
    names: Object.keys(names).length ? names : undefined,
    then: fresh.then.map((step, index) => {
      const was = before.then[index];
      if (step.do === 'file' && was?.do === 'file' && (was.template === step.template || (same && !asAgreed(was)))) return { ...step, target: was.target, says: was.says };
      if (step.do === 'send' && was?.do === 'send' && was.hook === step.hook) return { ...step, leads: was.leads };
      return step;
    }),
  };
}

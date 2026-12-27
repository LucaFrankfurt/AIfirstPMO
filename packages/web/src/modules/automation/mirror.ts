/**
 * What a rule reads, answered from this device's copy.
 *
 * The server has the same questions in `automation/facts.ts` and answers them
 * from the database. They have to agree, because a button pressed on a train
 * is planned here and the changes are sent on as they are: so the decisions
 * are the shared `planSteps`, and only the looking-up is written twice.
 */
import {
  missingFor, refuses,
  definitionOf, isDoneGroup, labelApplies, meetsAny, relocate, respell, sameName, triggerSpec, widen,
  type Automation, type Filters, type Label, type NameOf, type PlanContext, type Project, type ProjectVocabulary, type Recipient, type RefKind,
  type RuleDefinition, type RuleFacts, type Scoped, type State, type StateGroup, type Task,
} from '@kolibri/shared';
import { byId, list, tables } from '../../kernel/sync/store';
import { byOrder, followsParent } from '../../kernel/sync/mutations';
import { today } from '../../kernel/design-system/format';
import { needLookup } from '../planning/needs';
import { viewLookup } from '../work/lookup';

const TABLE = {
  state: 'state', label: 'label', project: 'project', cycle: 'cycle', module: 'module', user: 'user',
  team: 'team', template: 'template', webhook: 'webhook', field: 'field',
} as const satisfies Record<RefKind, string>;

/** What an id is called, or what the rule remembers it was called. */
export const namesOf = (definition?: RuleDefinition | null): NameOf => Object.assign((kind: RefKind, id: string) => {
  const row = byId(TABLE[kind], id) as { name?: string } | undefined;
  return row?.name ?? definition?.names?.[id];
}, { fieldKind: (id: string) => byId('field', id)?.kind });

/** For `problemsOf`: whether an id points at something, where that is, and whether it is gone. `lookFor` on the server. */
export const look: NonNullable<RuleFacts['look']> = (kind, id, name) => {
  const row = tables[TABLE[kind]].get(id) as { deleted_at?: number | null; archived?: number; project_id?: string | null; target_project_id?: string | null } | undefined;
  const gone = !row || !!row.deleted_at || (kind === 'template' && !!row.archived);
  if (gone && name && (kind === 'state' || kind === 'label') && list(kind, (one) => sameName(one.name, name)).length) return { gone, named: true };
  if (!row) return undefined;
  const project = kind === 'project' ? id : row.project_id ?? null;
  return { gone, project, hidden: !!project && tables.project.get(project)?.visibility === 'private', target: kind === 'template' ? row.target_project_id : undefined };
};

export const readRule = (row: Automation): RuleDefinition | null => definitionOf(row);

/* ------------------------------------------------------- columns and labels */

export const columnsOf = (projectId: string): State[] => list('state', (row) => row.project_id === projectId).sort(byOrder);

/**
 * The columns a rule can name: its project's, or for the whole workspace one
 * of each name — an id stands for its name there, so two columns called the
 * same are one choice.
 */
export function columnsFor(projectId: string | null): State[] {
  if (projectId) return columnsOf(projectId);
  const open = new Set(list('project', (row) => !row.archived && !row.is_container).map((row) => row.id));
  const seen: State[] = [];
  for (const state of list('state', (row) => open.has(row.project_id)).sort(byOrder)) {
    if (!seen.some((known) => sameName(known.name, state.name))) seen.push(state);
  }
  return seen;
}

const wears = (label: Label, projectId: string): boolean => labelApplies(label, 'task') && (!label.project_id || label.project_id === projectId);

export function labelsFor(projectId: string | null): Label[] {
  const seen: Label[] = [];
  for (const label of list('label', (row) => (projectId ? wears(row, projectId) : labelApplies(row, 'task')))) {
    if (projectId || !seen.some((known) => sameName(known.name, label.name))) seen.push(label);
  }
  return seen.sort((a, b) => a.name.localeCompare(b.name));
}

/** The column an id means in this project: itself, or the one called the same. `columnIn` on the server. */
export function columnIn(projectId: string, stateId: string, names?: RuleDefinition['names']): string | null {
  const known = tables.state.get(stateId);
  if (known && !known.deleted_at && known.project_id === projectId) return stateId;
  // What it was called when the rule was saved comes first: see `nameOf` in the server's `facts.ts`.
  const name = names?.[stateId] ?? known?.name;
  return (name && columnsOf(projectId).find((row) => sameName(row.name, name))?.id) || null;
}

/** The first column of a kind in this project. `firstColumn` on the server. */
export const firstColumn = (projectId: string, group: StateGroup): string | null =>
  columnsOf(projectId).find((row) => row.group_key === group)?.id ?? null;

/** A project's own labels before the workspace's, as the server reads them. */
export const labelsIn = (projectId: string): Label[] => list('label', (row) => wears(row, projectId))
  .sort((a, b) => Number(!a.project_id) - Number(!b.project_id) || a.name.localeCompare(b.name));

export function labelIn(projectId: string, labelId: string, names?: RuleDefinition['names']): string | null {
  const known = tables.label.get(labelId);
  if (known && !known.deleted_at && wears(known, projectId)) return labelId;
  const name = names?.[labelId] ?? known?.name;
  return (name && labelsIn(projectId).find((row) => sameName(row.name, name))?.id) || null;
}

/**
 * A definition with the columns and labels that are there where it is to
 * apply: one project's own by the same name, or, for every project, the one of
 * each name that the menus offer. What has no namesake stays, and is said to be
 * missing.
 */
export const inScope = (definition: RuleDefinition, projectId: string | null): RuleDefinition => respell(definition, projectId, (kind, id, home) => {
  if (home) return (kind === 'state' ? columnIn : labelIn)(home, id, definition.names);
  const name = definition.names?.[id] ?? tables[kind].get(id)?.name;
  return (kind === 'state' ? columnsFor(null) : labelsFor(null)).find((row) => sameName(row.name, name))?.id ?? null;
});

/**
 * The projects a rule for all of them would run in and find no such column to
 * move the task to.
 *
 * Projects name their columns in the language of whoever made them, so "Done"
 * is soon beside "Erledigt". The step comes to nothing there while the comment
 * beside it is written, and from the list it looks as if the rule ran here too.
 */
export function projectsWithout({ when, if: conditions }: Pick<RuleDefinition, 'when' | 'if'>, step: { state?: string | null; group?: StateGroup }): Project[] {
  if (!step.state && !step.group) return [];
  return list('project', (row) => !row.archived && !row.is_container && row.visibility !== 'private')
    // Where it is never set off, nothing is missing.
    .filter((row) => (when.on !== 'entered' && when.on !== 'waiting') || !when.states?.length || when.states.some((id) => columnIn(row.id, id)))
    .filter((row) => !conditions.length || conditions.some((filters) => (!filters.project?.length || filters.project.includes(row.id)) && !filters.not?.project?.includes(row.id)))
    .filter((row) => !(step.state ? columnIn(row.id, step.state) : firstColumn(row.id, step.group!)))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * What a rule for every project names and this one has no column for: what it
 * waits for, and then it does nothing here, or only where a step would go.
 */
export function lackingHere({ when, then, names }: RuleDefinition, projectId: string): { waits: boolean; names: string[] } | null {
  const lost = (ids: readonly string[]) => ids.filter((id) => !columnIn(projectId, id, names)).map((id) => names?.[id] ?? tables.state.get(id)?.name ?? '').filter(Boolean);
  const waited = (when.on === 'entered' || when.on === 'waiting') && when.states?.length ? when.states : [];
  if (waited.length && waited.every((id) => !columnIn(projectId, id, names))) return { waits: true, names: lost(waited) };
  const steps = lost(then.flatMap((step) => (step.do === 'move' && !step.project && step.state ? [step.state] : [])));
  return steps.length ? { waits: false, names: [...new Set(steps)] } : null;
}

/** Whether a rule is found by the hourly look at the tasks, so that some may fit it already on the day it is switched on. */
export const byTheClock = (when: RuleDefinition['when']): boolean => {
  const spec = triggerSpec(when.on);
  return !!spec?.clock && spec.subject === 'task';
};

/* ----------------------------------------------------------------- matching */

/** Every label of that name, and not only the first: see `spellFor` in the server's `facts.ts`. */
const spellFor = (projectId: string, filters: Filters, names: RuleDefinition['names']): Filters => widen(filters, (kind, id) => {
  const column = kind === 'state' ? columnIn(projectId, id, names) : null;
  if (kind === 'state') return column ? [column] : [];
  const name = names?.[id] ?? tables.label.get(id)?.name;
  return labelsIn(projectId).filter((row) => row.id === id || sameName(row.name, name)).map((row) => row.id);
});

/**
 * Whether a rule belongs on work in this project: its own, or every project's
 * — and a private one only where somebody in it let this version in. `reaches`
 * on the server.
 */
export function reaches(rule: Automation, projectId: string): boolean {
  if (rule.project_id) return rule.project_id === projectId;
  const project = byId('project', projectId);
  return !!project && (project.visibility !== 'private'
    || (project.rules_let_in ?? []).some((entry) => entry.rule === rule.id && entry.saved_at === (rule.saved_at ?? null)));
}

/** Whether a rule's conditions hold for this task, on this device. */
export function holds(rule: Automation, definition: RuleDefinition, task: Task): boolean {
  const conditions = rule.project_id ? definition.if : definition.if.map((filters) => spellFor(task.project_id, filters, definition.names));
  return meetsAny(task, conditions, viewLookup());
}

/* ----------------------------------------------------------------- planning */

/** Whether somebody here may open this project, as far as a device knows: a member of the workspace, and in a private project one of its own. */
function insiders(projectId: string): (userId: string) => boolean {
  const members = new Set(list('member').map((row) => row.user_id));
  const inside = byId('project', projectId)?.visibility === 'private'
    ? new Set(list('projectMember', (row) => row.project_id === projectId).map((row) => row.user_id))
    : null;
  return (userId) => members.has(userId) && (!inside || inside.has(userId));
}

/** Who the selectors come to. The server drops anybody who may not open the project; a device knows only the members of the workspace. */
function people(who: Recipient[], task: Task, me: string, skipActor: boolean, answers: Record<string, string>): string[] {
  const out: string[] = [];
  const add = (id: unknown) => { if (typeof id === 'string' && id && !out.includes(id)) out.push(id); };
  const lead = () => add(byId('project', task.project_id)?.lead_id);
  for (const entry of who) {
    switch (entry.kind) {
      case 'user': add(entry.ref); break;
      case 'assignees': (task.assignees ?? []).forEach(add); break;
      case 'creator': add(task.created_by); break;
      case 'actor': add(me); break;
      case 'lead': lead(); break;
      case 'responsible': if (task.assignees?.length) task.assignees.forEach(add); else lead(); break;
      case 'reviewer': if (task.reviewer_id) add(task.reviewer_id); else lead(); break;
      case 'answer': add(answers[String(entry.ref ?? '')]); break;
      case 'team': list('teamMember', (row) => row.team_id === entry.ref).forEach((row) => add(row.user_id)); break;
      case 'role': list('member', (row) => row.role === entry.ref).forEach((row) => add(row.user_id)); break;
      default:
    }
  }
  const asked = who.some((entry) => entry.kind === 'actor' || entry.kind === 'answer');
  const may = insiders(task.project_id);
  return out.filter((id) => may(id) && (asked || !skipActor || id !== me));
}

export function planContext(
  definition: RuleDefinition, task: Task, me: string, answers: Record<string, string>, vocabulary: (projectId: string) => ProjectVocabulary,
  /** What the same press finishes beside this one. */
  finishing?: ReadonlySet<string>,
): PlanContext {
  const { names } = definition;
  return {
    today: today(),
    people: (who, now) => people(who, now, me, !!definition.options?.skip_actor, answers),
    column: (project, state) => columnIn(project, state, names),
    first: firstColumn,
    label: (project, label) => labelIn(project, label, names),
    missing: (now) => {
      const state = byId('state', now.state_id);
      if (!refuses(state)) return [];
      // The server lets go of a reviewer who is not on the project the task goes to.
      const kept = now.project_id === task.project_id || !now.reviewer_id || insiders(now.project_id)(now.reviewer_id) ? now : { ...now, reviewer_id: null };
      return missingFor(state, kept, needLookup(finishing));
    },
    labelNamed: (project, word) => labelsIn(project).find((row) => sameName(row.name, word))?.id ?? null,
    landing: (project, now): Scoped | null => {
      const target = byId('project', project);
      if (!target || target.is_container || target.archived) return null;
      return relocate(now, vocabulary(now.project_id), vocabulary(project), followsParent(now, project));
    },
  };
}

/* ------------------------------------------------------------------- lists */

/** The rules as they run: in the order somebody gave them. */
export const rulesIn = (scope: { workspace: string; project?: string | null }): Automation[] =>
  list('automation', (row) => row.workspace_id === scope.workspace && (scope.project === undefined || (row.project_id ?? null) === scope.project))
    .sort((a, b) => byOrder(a, b) || a.created_at - b.created_at);

/** Open tasks to try a rule on: the ones touched last first. */
export const recentTasks = (projectId: string | null, limit = 60): Task[] =>
  list('task', (row) => !row.archived && (!projectId || row.project_id === projectId) && !isDoneGroup(byId('state', row.state_id)?.group_key))
    .sort((a, b) => b.updated_at - a.updated_at).slice(0, limit);


/**
 * What is wrong with a rule, before anybody relies on it.
 *
 * Asked by the editor to say why *Save* is waiting, by the server to refuse
 * the same thing through every other door, and once an hour of the rules that
 * are already running — because a column can be deleted under one, and a rule
 * that quietly never fires again looks exactly like a rule with nothing to do.
 *
 * A code and a place rather than a sentence: the same list is read in three
 * languages and by an assistant.
 */
import {
  RULE_FIELDS, RULE_MOMENTS, type RuleCondition, type RuleDefinition, type RuleStep, type RuleWhen,
} from '../../kernel/registry/rules.ts';
import type { ID, Recipient } from '../../kernel/registry/types.ts';
import { refsOf, type RefKind } from './refs.ts';
import { ACTIONS, actionSpec, allows, leaves, subjectOf, triggerSpec, unknownPlaceholders } from './vocabulary.ts';

export type ProblemCode =
  | 'unknown' | 'no_steps' | 'too_many' | 'state_needed' | 'days_needed' | 'field_needed' | 'hook_needed' | 'moment_needed'
  | 'question_label' | 'pair' | 'admin' | 'people_needed' | 'person_needed' | 'text_needed' | 'template_needed'
  | 'title_needed' | 'project_needed' | 'outside' | 'nothing' | 'placeholder' | 'answer' | 'gone' | 'foreign' | 'elsewhere' | 'condition_open' | 'conditions_task' | 'conditions_by' | 'private' | 'key_needed';

export interface RuleProblem {
  code: ProblemCode;
  /** `when`, `if`, or the number of the step it is in. */
  at: 'when' | 'if' | number;
  /** What it is about: the placeholder, the kind of thing that is gone. */
  what?: string;
  id?: ID;
}

export interface RuleFacts {
  /** The project the rule belongs to, or null for the whole workspace. */
  project: ID | null;
  admin: boolean;
  /**
   * What an id points at. `gone` for something deleted, undefined for
   * something that was never here or is not this person's to name. `hidden`
   * for one in a private project.
   *
   * `name` is what the rule remembers it was called. `named` says that a column
   * or label called that is still there, which is what a rule for every project
   * goes by. `target` is where a template files, when it says.
   */
  look?: (kind: RefKind, id: ID, name?: string) => { gone?: boolean; project?: ID | null; hidden?: boolean; named?: boolean; target?: ID | null } | undefined;
}

/** What it names is not there for it: deleted, never heard of, or in another project. */
export const isMissing = (problem: RuleProblem): boolean =>
  problem.code === 'gone' || problem.code === 'foreign' || problem.code === 'elsewhere';

export const MAX_STEPS = 10;
export const MAX_CONDITIONS = 8;
export const MAX_DAYS = 365;

const days = (value: unknown): boolean => typeof value === 'number' && Number.isInteger(value) && Math.abs(value) <= MAX_DAYS;

function whenProblems(when: RuleWhen, facts: RuleFacts): RuleProblem[] {
  const out: RuleProblem[] = [];
  const say = (code: ProblemCode, what?: string) => out.push({ code, at: 'when', ...(what ? { what } : {}) });
  const spec = triggerSpec(when.on);
  if (!spec) return [{ code: 'unknown', at: 'when', what: String(when.on) }];
  if (spec.admin && !facts.admin) say('admin');
  switch (when.on) {
    case 'entered':
      if (!when.states?.length && !when.groups?.length) say('state_needed');
      break;
    case 'waiting':
      if (!when.states?.length && !when.groups?.length) say('state_needed');
      if (!days(when.days) || when.days < 1) say('days_needed');
      break;
    case 'quiet':
      if (!days(when.days) || when.days < 1) say('days_needed');
      break;
    case 'due':
      if (!days(when.days)) say('days_needed');
      break;
    case 'changed':
      if (!(RULE_FIELDS as readonly string[]).includes(when.field)) say('field_needed');
      break;
    case 'button':
      for (const question of when.ask ?? []) {
        if (!question.label?.trim()) say('question_label');
        if (!/^[a-z][a-z0-9_]{0,30}$/.test(question.id) || !['person', 'date', 'text'].includes(question.kind)) say('unknown', question.id);
      }
      if ((when.ask?.length ?? 0) > 3) say('too_many', 'ask');
      break;
    case 'pull_request':
      if (!when.hook) say('hook_needed');
      if (!['opened', 'merged', 'closed'].includes(when.what)) say('unknown', String(when.what));
      break;
    case 'call':
      if (!when.hook) say('hook_needed');
      if ((when.match?.length ?? 0) > MAX_CONDITIONS) say('too_many', 'match');
      if ((when.tasks_in?.length ?? 0) > MAX_CONDITIONS) say('too_many', 'tasks_in');
      // "It is over" has to be said about something: the task a key was filed as, or one the call names.
      if (when.done && !when.key && !when.tasks_in?.length) say('key_needed');
      break;
    case 'moment':
      if (!(RULE_MOMENTS as readonly string[]).includes(when.moment)) say('moment_needed');
      break;
    default:
  }
  return out;
}

function peopleProblems(who: Recipient[] | undefined, when: RuleWhen, at: number, needed = true): RuleProblem[] {
  if (!who?.length) return needed ? [{ code: 'people_needed', at }] : [];
  const asked = when.on === 'button' ? when.ask ?? [] : [];
  return who.flatMap((entry): RuleProblem[] => {
    if (['user', 'team', 'role'].includes(entry.kind) && !entry.ref) return [{ code: 'person_needed', at }];
    if (entry.kind === 'answer' && !asked.some((question) => question.id === entry.ref && question.kind === 'person')) {
      return [{ code: 'answer', at }];
    }
    return [];
  });
}

function stepProblems(step: RuleStep, when: RuleWhen, at: number, facts: RuleFacts): RuleProblem[] {
  const spec = actionSpec(step.do);
  if (!spec) return [{ code: 'unknown', at, what: String(step.do) }];
  const out: RuleProblem[] = [];
  if (!allows(when, spec)) out.push({ code: 'pair', at });
  if (spec.admin && !facts.admin) out.push({ code: 'admin', at });
  const target = step.do === 'move' || step.do === 'task' ? step.project : step.do === 'file' ? facts.look?.('template', step.template)?.target : null;
  if (leaves(when, facts.project, target)) out.push({ code: 'outside', at });
  const text = (value: string | undefined, code: ProblemCode, needed = true) => {
    if (needed && !value?.trim()) out.push({ code, at });
    for (const name of unknownPlaceholders(value ?? '', when)) out.push({ code: 'placeholder', at, what: name });
  };
  switch (step.do) {
    case 'move':
      if (step.project === '') out.push({ code: 'project_needed', at });
      else if (!step.project && !step.state && !step.group) out.push({ code: 'nothing', at });
      break;
    case 'label': if (!step.add?.length && !step.remove?.length) out.push({ code: 'nothing', at }); break;
    case 'due': if (step.in_days !== null && !days(step.in_days)) out.push({ code: 'days_needed', at }); break;
    case 'assign': case 'review': out.push(...peopleProblems(step.who, when, at)); break;
    case 'tell': out.push(...peopleProblems(step.who, when, at)); text(step.text, 'text_needed'); break;
    case 'comment': text(step.text, 'text_needed'); break;
    case 'file':
      if (!step.template) out.push({ code: 'template_needed', at });
      out.push(...peopleProblems(step.who, when, at));
      break;
    case 'task':
      text(step.title, 'title_needed');
      text(step.body, 'text_needed', false);
      if (!step.project && !facts.project) out.push({ code: 'project_needed', at });
      out.push(...peopleProblems(step.who, when, at, false));
      break;
    case 'send':
      if (!step.hook) out.push({ code: 'hook_needed', at });
      text(step.text, 'text_needed', false);
      break;
    default:
  }
  return out;
}

/**
 * Whether a condition is there with nothing chosen on it.
 *
 * Left out, it would be the worst of the three things that could happen: "only
 * if its label is …" with the label forgotten becomes a rule for every task,
 * and nobody finds out until it has run.
 */
export const unfinished = (conditions: RuleCondition[]): boolean => conditions.some((filters) => {
  const entries = Object.entries(filters).filter(([, value]) => value !== undefined);
  return !entries.length || entries.some(([key, value]) => {
    if (key === 'not' || key === 'field') {
      const lists = Object.values((value ?? {}) as Record<string, unknown[] | undefined>);
      return !lists.length || lists.some((list) => !list?.length);
    }
    return Array.isArray(value) ? !value.length : key === 'text' && !String(value).trim();
  });
});

export function problemsOf(definition: RuleDefinition, facts: RuleFacts): RuleProblem[] {
  const out = whenProblems(definition.when, facts);
  if (!definition.then.length) out.push({ code: 'no_steps', at: 'when' });
  if (definition.then.length > MAX_STEPS) out.push({ code: 'too_many', at: 'when', what: 'then' });
  if (definition.if.length > MAX_CONDITIONS) out.push({ code: 'too_many', at: 'if' });
  if (unfinished(definition.if)) out.push({ code: 'condition_open', at: 'if' });
  // Conditions are a task list's filters. Of a page or a call nobody would ask them, and the rule would run on every one.
  if (definition.if.length && subjectOf(definition.when) !== 'task') out.push({ code: 'conditions_task', at: 'if' });
  if (definition.if.some((condition) => condition.by) && !triggerSpec(definition.when.on)?.made) out.push({ code: 'conditions_by', at: 'if' });
  definition.then.forEach((step, index) => out.push(...stepProblems(step, definition.when, index, facts)));
  if (facts.look) out.push(...goneFrom(definition, facts.look, facts.project));
  return out;
}

/**
 * What a definition names that is not there, or not where the rule is.
 *
 * A column and a label belong to a project. In a rule for one project they are
 * its own: with another's it is saved without a word and never runs, because
 * no task there is ever in that column. In a rule for every project they stand
 * for their names, and the one they were picked from may go.
 */
function goneFrom(definition: RuleDefinition, look: NonNullable<RuleFacts['look']>, project: ID | null): RuleProblem[] {
  const out: RuleProblem[] = [];
  /** `homes` are the projects a column or label may be from; none where any will do. */
  const check = (part: RuleDefinition, at: RuleProblem['at'], homes: ID[]) => {
    for (const { kind, id } of refsOf(part)) {
      const worded = kind === 'state' || kind === 'label';
      const found = look(kind, id, definition.names?.[id]);
      if (!found || found.gone) {
        if (!worded || homes.length || !found?.named) out.push({ code: found ? 'gone' : 'foreign', at, what: kind, id });
      } else if (worded && homes.length && found.project && !homes.includes(found.project)) out.push({ code: 'elsewhere', at, what: kind, id });
      // Everybody in the workspace is sent a rule for every project, so naming
      // something private in one tells everybody that it is there.
      else if (!project && found.hidden) out.push({ code: 'private', at, what: kind, id });
    }
  };
  const empty = { ...definition, if: [], then: [] };
  const own = project ? [project] : [];
  // Once a step has moved the task to another project, the ones after it are about a task there.
  const visited = definition.then.flatMap((step) => (step.do === 'move' && step.project ? [step.project] : []));
  check(empty, 'when', own);
  check({ ...empty, when: { on: 'created' }, if: definition.if }, 'if', own);
  definition.then.forEach((step, index) => check(
    { ...empty, when: { on: 'created' }, then: [step] }, index,
    step.do === 'move' && step.project ? [step.project] : project ? [project, ...visited] : [],
  ));
  return out;
}

/** Whether every step can run in a browser that is offline. Only a button is asked. */
export const worksOffline = (definition: RuleDefinition): boolean =>
  definition.then.every((step) => ACTIONS.find((spec) => spec.do === step.do)?.offline);

/**
 * Two rules that would push a task back and forth.
 *
 * Each moves it into the column the other waits for. The engine stops after
 * one round either way; this is so somebody hears about it while they are
 * still looking at the rule rather than from a log.
 */
export function pushesBack(a: RuleDefinition, b: RuleDefinition): boolean {
  const into = (rule: RuleDefinition): Set<string> => new Set(rule.then.flatMap((step) => (step.do === 'move' ? [step.state || step.group || ''] : [])));
  const waits = (rule: RuleDefinition): string[] => (rule.when.on === 'entered' ? [...rule.when.states ?? [], ...rule.when.groups ?? []] : []);
  const aInto = into(a);
  const bInto = into(b);
  return waits(b).some((state) => aInto.has(state)) && waits(a).some((state) => bInto.has(state));
}

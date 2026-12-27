/**
 * What a rule can say, and what became of one, in words for an assistant.
 *
 * The lists of triggers, steps, moments and people are the shared ones, and
 * which step may follow which trigger is asked of the same function the editor
 * asks. What is written here is one line about each *field*, and those tables
 * are typed against the definition itself: a trigger, a step or a field added
 * there does not compile until somebody has said here what it is for. A
 * description of a language kept beside the language is otherwise wrong by the
 * second change, and an assistant believes what it reads.
 */
import {
  actionsFor, ASSIGN_HOW, MAX_CONDITIONS, MAX_DAYS, MAX_STEPS, MOMENTS, placeholdersFor, RECIPIENT_KINDS, RELATION_KINDS,
  RULE_FIELDS, RULE_MAKERS, RULE_VERSION, sayFilters, sayRule, sayStep, sayValues, STATE_GROUPS, triggerSpec, TRIGGERS, ACTIONS, PRIORITIES,
  type NameOf, type ProblemCode, type RecipientKind, type RefKind, type RuleAction, type RuleCondition, type RuleDefinition, type RuleOptions,
  type RuleProblem, type RuleStep, type RuleTrigger, type RuleWhen, type StepSkip,
} from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import { hasFeature } from '../../kernel/platform/features.ts';
import { canSeeTask } from '../../kernel/write-path/repo.ts';
import type { RunDetail, SkipReason } from '../../modules/automation/log.ts';

/** One line per field, every field of `T` but its own name. */
type Fields<T, Tag extends string> = { readonly [K in Exclude<keyof T, Tag>]-?: string };

const columns = 'Columns by name or id (list_states). In a rule for every project a name means the column called that in each';
const groups = `Any column that counts as one of: ${STATE_GROUPS.join(', ')}`;
const people = 'Who: see `who`';
const text = 'Text; `{names}` in it are filled in, see `texts`';

export const WHEN: { readonly [K in RuleTrigger]: { example: Extract<RuleWhen, { on: K }>; fields: Fields<Extract<RuleWhen, { on: K }>, 'on'> } } = {
  created: { example: { on: 'created' }, fields: {} },
  entered: { example: { on: 'entered', states: ['In Review'] }, fields: { states: columns, groups } },
  sent_back: { example: { on: 'sent_back' }, fields: {} },
  arrived: { example: { on: 'arrived' }, fields: {} },
  assigned: { example: { on: 'assigned' }, fields: {} },
  unassigned: { example: { on: 'unassigned' }, fields: {} },
  changed: {
    example: { on: 'changed', field: 'priority', to: ['urgent'] },
    fields: { field: `One of: ${RULE_FIELDS.join(', ')}`, to: 'Only when it becomes one of these: priorities, or names of labels, cycles or modules. A task created with it counts. Left out: any change, and creating a task is none' },
  },
  commented: { example: { on: 'commented' }, fields: {} },
  unblocked: { example: { on: 'unblocked' }, fields: {} },
  subtasks_done: { example: { on: 'subtasks_done' }, fields: {} },
  due: { example: { on: 'due', days: 2 }, fields: { days: 'Days after the due date; negative is before it, 0 the day itself' } },
  waiting: { example: { on: 'waiting', states: ['In Review'], days: 3 }, fields: { states: columns, groups, days: 'In that column for this many days' } },
  quiet: { example: { on: 'quiet', days: 14 }, fields: { days: 'Touched by no person for this many days' } },
  page_edited: { example: { on: 'page_edited' }, fields: {} },
  button: {
    example: { on: 'button', icon: '✅', ask: [{ id: 'who', kind: 'person', label: 'Who takes it?', required: true }] },
    fields: { icon: 'One emoji', ask: 'Up to three questions, each { id, kind: person | date | text, label, required }. A text uses an answer as {id}, a step as the person answer:id' },
  },
  pull_request: {
    example: { on: 'pull_request', hook: 'GitHub', what: 'merged' },
    fields: { hook: 'An incoming connection, by name or id', what: 'opened, merged, or closed without a merge' },
  },
  call: {
    example: { on: 'call', hook: 'Alerts', match: [{ path: 'status', is: ['firing'] }] },
    fields: {
      hook: 'An incoming connection, by name or id',
      match: 'What the call has to say: a list of { path: "a.0.b", is: ["value"] }, all of which must hold',
      tasks_in: 'Paths of fields that may name a task by its key; the rule is then about that task',
      key: 'The path of the field that says which thing this is about',
      done: 'The { path, is } that says it is over',
    },
  },
  moment: { example: { on: 'moment', moment: 'report_arrived' }, fields: { moment: 'One of `moments`' } },
};

export const STEP: { readonly [K in RuleAction]: { example: Extract<RuleStep, { do: K }>; fields: Fields<Extract<RuleStep, { do: K }>, 'do' | 'target' | 'says' | 'leads'> } } = {
  move: { example: { do: 'move', state: 'Done' }, fields: { project: 'Another project, by key, name or id. Left out: the same one', state: 'A column, by name or id. Left out with a project: where new arrivals go there', group: `Instead of \`state\`, the first column of a kind: ${STATE_GROUPS.join(', ')}. What a rule for every project should say, because the same column has another name in the next one` } },
  assign: { example: { do: 'assign', how: 'if_nobody', who: [{ kind: 'actor' }] }, fields: { how: `${ASSIGN_HOW.join(', ')}: as well, instead of whoever is on it, or only where nobody is`, who: people } },
  review: { example: { do: 'review', who: [{ kind: 'lead' }] }, fields: { who: `${people}. The first of them who did not do the work is asked` } },
  priority: { example: { do: 'priority', to: 'high' }, fields: { to: `One of: ${PRIORITIES.join(', ')}` } },
  due: { example: { do: 'due', in_days: 7 }, fields: { in_days: 'Days from the day it runs; null takes the date away' } },
  label: { example: { do: 'label', add: ['Bug'] }, fields: { add: 'Labels by name or id (list_labels)', remove: 'Labels by name or id' } },
  label_prefix: { example: { do: 'label_prefix' }, fields: {} },
  archive: { example: { do: 'archive' }, fields: {} },
  finish_subtasks: { example: { do: 'finish_subtasks' }, fields: {} },
  comment: { example: { do: 'comment', text: 'Moved on {title}' }, fields: { text } },
  tell: { example: { do: 'tell', who: [{ kind: 'responsible' }], text: '{identifier} needs you: {title}' }, fields: { who: people, text } },
  file: {
    example: { do: 'file', template: 'Feedback request', who: [{ kind: 'lead' }], link: 'relates_to' },
    fields: {
      template: 'A task template, by name or id (list_templates)', who: `${people}. With nobody to give it to, nothing is filed`,
      each: 'true for one task per person instead of one for all', link: `How it is linked back: ${RELATION_KINDS.join(', ')}. Left out: not linked`,
    },
  },
  task: { example: { do: 'task', title: 'Follow up: {title}' }, fields: { project: 'Left out: the project of the rule or of the task', title: text, body: text, who: `${people}. May be left out` } },
  send: { example: { do: 'send', hook: 'n8n' }, fields: { hook: 'An outgoing connection, by name or id', text: `${text}. Left out: the whole task is sent` } },
  set: { example: { do: 'set', patch: { priority: 'high' } }, fields: { patch: 'From an older rule. Read, never written new' } },
};

/** The conditions: the task list's own filters, and who made the change. */
export const IF: Fields<RuleCondition, never> = {
  by: `Who made the change: ${RULE_MAKERS.join(', ')}. An assistant and an API token count as what they are and not as whose name they use. Only after a change to a task: ${TRIGGERS.filter((spec) => spec.made).map((spec) => spec.on).join(', ')}`,
  state: columns,
  group: groups,
  priority: `Any of: ${PRIORITIES.join(', ')}`,
  assignee: 'People by name, email or id; "" is nobody',
  label: 'Labels by name or id; "" is no label',
  cycle: 'Cycles by name or id; "" is none',
  module: 'Modules by name or id; "" is none',
  project: 'Projects by key, name or id',
  created_by: 'People by name, email or id',
  reviewer: 'Who is asked to look at it: people by name, email or id; "" is nobody',
  field: 'Custom fields: { "Field name": ["answer"] }; "" is empty, "*" is filled in',
  text: 'Words the title or description holds',
  due: 'overdue, today, week or none',
  blocked: 'true or false',
  in_review: 'true or false: whether its column is one for reviews, by the name of the column',
  quiet: 'Touched by no person for at least this many days',
  waiting: 'In its present column for at least this many days',
  subtasks: 'open or none',
  not: 'The same lists the other way round: { state, group, priority, assignee, label, cycle, module, reviewer, project }',
};

export const OPTIONS: Fields<RuleOptions, never> = {
  once: 'At most once for any one task',
  skip_actor: 'Leave out whoever set it off',
  filed: 'Also for tasks another rule filed',
};

const WHO: { readonly [K in RecipientKind]: string } = {
  user: 'A person: just their name or email, or "me"',
  assignees: 'Whoever is on the task',
  creator: 'Whoever created it',
  actor: 'Whoever set the rule off',
  lead: 'The project lead',
  team: 'team:Name, everybody in a team',
  role: 'role:admin, everybody with that role',
  responsible: 'Whoever is on it, otherwise the project lead',
  reviewer: 'The reviewer, otherwise the project lead',
  answer: 'answer:id, whoever was chosen when the button was pressed',
};

/** An example as an assistant is asked to write one: people as words. */
const short = (step: RuleStep): unknown =>
  ('who' in step && step.who ? { ...step, who: step.who.map((entry) => (entry.ref ? `${entry.kind}:${entry.ref}` : entry.kind)) } : step);

/** A name written where an id goes is its own name. */
const asWritten: NameOf = (_kind, id) => id;
const ruleOf = (when: RuleWhen): RuleDefinition => ({ v: RULE_VERSION, when, if: [], then: [] });
const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((entry) => b.includes(entry));

/** The whole language, or one trigger of it: what an assistant reads before it writes a rule. */
export function vocabulary(workspaceId: string, admin: boolean): Record<string, unknown> {
  const plain: RuleWhen = { on: 'created' };
  const steps = actionsFor(plain).map((spec) => spec.do);
  const names = placeholdersFor(plain);
  const apart = (when: RuleWhen) => {
    const own = { steps: actionsFor(when).map((spec) => spec.do), texts: placeholdersFor(when) };
    return { ...(same(own.steps, steps) ? {} : { steps: own.steps }), ...(same(own.texts, names) ? {} : { texts: own.texts }) };
  };
  const admins = (needed: boolean | undefined) => (needed ? { needs: admin ? 'an administrator, which this token’s owner is' : 'an administrator, which this token’s owner is not' } : {});
  const hooks = admin ? all<Row>(`SELECT name, direction FROM webhooks WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY name`, workspaceId) : [];
  return {
    how: 'A rule is { when, if, then, options }. `when` is one thing that happens. `if` is a list of alternatives: inside one everything must hold, any one of them is enough, and [] is always. `then` is the steps, in order. Names can be written wherever a column, label, person, project, template or connection goes.',
    when: TRIGGERS.map((spec) => {
      const { example, fields } = WHEN[spec.on];
      return {
        on: spec.on,
        means: sayRule(ruleOf(example), 'Accept', asWritten).when,
        ...(Object.keys(fields).length ? { fields, example } : {}),
        ...(spec.on === 'moment' ? { moments: momentsIn(workspaceId, steps) } : apart(example)),
        ...admins(spec.admin),
      };
    }),
    if: { note: 'Asked of a task, so a rule about a page, a call that names no task, or a moment has none', fields: IF, example: [{ priority: ['urgent'], assignee: [''] }], means: sayFilters({ priority: ['urgent'], assignee: [''] }, asWritten).join(' and ') },
    then: ACTIONS.filter((spec) => !spec.hidden).map((spec) => {
      const { example, fields } = STEP[spec.do];
      return { do: spec.do, means: sayStep(example, asWritten), ...(Object.keys(fields).length ? { fields, example: short(example) } : {}), ...admins(spec.admin) };
    }),
    steps: { note: 'What may follow a trigger that says nothing else under `steps`', all: steps },
    who: { note: 'A list. In `who`, write one of these words, or a name', ...Object.fromEntries(RECIPIENT_KINDS.map((kind) => [kind, WHO[kind]])) },
    texts: { note: 'What a text may name after a trigger that says nothing else under `texts`. {body.a.b} is a field of a call, and a button’s answers go by their id', names: names.map((name) => `{${name}}`) },
    options: OPTIONS,
    limits: `${MAX_STEPS} steps, ${MAX_CONDITIONS} alternatives, ${MAX_DAYS} days`,
    ...(admin ? { connections: { in: hooks.filter((hook) => hook.direction === 'in').map((hook) => hook.name), out: hooks.filter((hook) => hook.direction !== 'in').map((hook) => hook.name) } } : {}),
  };
}

/** The moments of the areas this workspace uses, and the steps each may lead to: some can be caused by anybody. */
function momentsIn(workspaceId: string, steps: string[]): Record<string, unknown>[] {
  return MOMENTS.filter((spec) => !spec.feature || hasFeature(workspaceId, spec.feature)).map((spec) => {
    const when: RuleWhen = { on: 'moment', moment: spec.moment };
    const own = actionsFor(when).map((action) => action.do);
    return { moment: spec.moment, means: sayRule(ruleOf(when), '', asWritten).when, ...(same(own, steps) ? {} : { steps: own }), texts: placeholdersFor(when) };
  });
}

/* ---------------------------------------------------------------- problems */

const PROBLEM: { readonly [K in ProblemCode]: (problem: RuleProblem, definition: RuleDefinition) => string } = {
  unknown: (problem) => `“${problem.what}” is nothing a rule can say. rule_vocabulary lists what is`,
  no_steps: () => 'it does nothing yet: `then` needs at least one step',
  condition_open: () => 'a condition has nothing in it. Say what it should be, or leave it out: an empty one would fit every task',
  conditions_by: (_problem, definition) => `“${definition.when.on}” is nobody’s change to a task, so \`by\` has nothing to ask. Leave it out`,
  conditions_task: () => 'conditions ask about a task, and what sets this rule off is not about one. Leave `if` out',
  private: (problem) => `a rule for every project is read by everybody, so it cannot name a ${problem.what} of a private project`,
  too_many: () => `too much for one rule: at most ${MAX_STEPS} steps, ${MAX_CONDITIONS} alternatives and three questions`,
  state_needed: () => 'name the column in `states`, or a kind of column in `groups`',
  days_needed: () => `\`days\` has to be a whole number of days, at most ${MAX_DAYS}`,
  field_needed: () => `\`field\` has to be one of ${RULE_FIELDS.join(', ')}`,
  hook_needed: () => 'name the connection in `hook`',
  key_needed: () => '`done` says when something is over, so the rule has to know what: give `key`, the field that names it, or `tasks_in`',
  moment_needed: () => `\`moment\` has to be one of ${MOMENTS.map((spec) => spec.moment).join(', ')}`,
  question_label: () => 'a question needs its `label`, the words somebody reads',
  pair: (_problem, definition) => `this step cannot follow “${triggerSpec(definition.when.on)?.on ?? definition.when.on}”. These can: ${actionsFor(definition.when).map((spec) => spec.do).join(', ')}`,
  admin: () => 'only an owner or administrator can use another system in a rule, and this token’s owner is neither',
  people_needed: () => 'say who, in `who`',
  person_needed: () => 'say who exactly: a name, team:Name or role:admin',
  text_needed: () => 'the `text` is empty',
  template_needed: () => 'name the task template in `template`',
  title_needed: () => 'the task needs a `title`',
  project_needed: () => 'say which `project` it goes to',
  outside: () => 'something from outside sets this rule off, and then a rule of one project works in that project only. Leave the other project out, or make it a rule for every project',
  nothing: () => 'nothing is chosen here yet',
  placeholder: (problem, definition) => `nothing fills {${problem.what}} here. These are known: ${placeholdersFor(definition.when).map((name) => `{${name}}`).join(', ') || 'none'}`,
  answer: () => 'it uses an answer the button does not ask for: `ask` needs a question of the kind person with that id',
  gone: (problem) => `the ${kindOf(problem.what)} it names has been deleted (${problem.id})`,
  foreign: (problem) => `there is no ${kindOf(problem.what)} “${problem.id}”`,
  elsewhere: (problem) => `the ${kindOf(problem.what)} it names (${problem.id}) belongs to another project than the one this is about`,
};

/** What each kind of thing is called to somebody who reads the app. */
export const KIND: { readonly [K in RefKind]: string } = {
  state: 'column', label: 'label', project: 'project', cycle: 'cycle', module: 'module', user: 'person', team: 'team',
  template: 'task template', webhook: 'connection', field: 'custom field',
};
const kindOf = (what: string | undefined): string => KIND[what as RefKind] ?? 'thing';

export const placeOf = (at: RuleProblem['at']): string => (typeof at === 'number' ? `step ${at + 1}` : at);

export const problemsIn = (problems: RuleProblem[], definition: RuleDefinition): string[] =>
  problems.map((problem) => `${placeOf(problem.at)}: ${(PROBLEM[problem.code] ?? PROBLEM.unknown)(problem, definition)}`);

/* ---------------------------------------------------------------- outcomes */

const WHY: { readonly [K in Exclude<SkipReason, ''>]: string } = {
  failed: 'it failed, and what it had done so far was put back',
  broken: 'the rule cannot be read',
  limit: 'stopped: one change had set off too many others',
  loop: 'the call came back from something this rule had sent out itself',
  conditions: 'the task does not fit the conditions',
  nothing: 'there was nothing to do',
  'no-recipients': 'nobody to give it to',
  'already-run': 'once per task, and it had run on this one before',
  'generated-task': 'a rule filed this task, and it does not run on those',
  'no-template': 'the template is gone',
  again: 'it had already run on this task in the same moment',
  left: 'another rule had already taken the task somewhere this one may not follow',
  'not-found': 'that task is not there, or this button is not for it',
};

const STEP_WHY: { readonly [K in StepSkip]: string } & Record<string, string> = {
  moved: 'another rule had already moved it',
  no_column: 'no such column in this project',
  no_access: 'it cannot go into that project',
  outside: 'something from outside set it off, and then a rule of one project works in that project only',
  already: 'it was like that already',
  somebody: 'somebody was on it',
  nobody: 'nobody to choose',
  no_label: 'no such label in this project',
  no_word: 'the title does not begin with a [word] that is a label here',
  needs: 'the column asks for something the task does not have',
  known: 'the task this is about is there already and was brought up to date',
  no_template: 'the template is gone',
  template_moved: 'the template files into another project or says something else than when this rule was saved. A person has to read both and save the rule again',
  connection_moved: 'the connection has another address or another message shape than when this rule was saved. A person has to read the rule and save it again',
  no_project: 'no project to put it in',
  no_connection: 'the connection is gone or switched off',
  pair: 'nothing here for it to act on',
  unknown: 'a step from a newer version',
};

export const whyNot = (skipped: string, detail?: RunDetail | null): string => (skipped === 'limit' && detail?.often
  ? `held back: it had run ${detail.often} times in ten minutes${detail.waits ? '. What came after that waits, and is taken up ten minutes later' : ', and two systems may be answering each other'}`
  : WHY[skipped as Exclude<SkipReason, ''>] ?? skipped);

const FIELD: Record<string, { name: string; kind?: 'state' | 'user' | 'label' | 'cycle' | 'module' | 'project' }> = {
  state_id: { name: 'column', kind: 'state' }, assignees: { name: 'who is on it', kind: 'user' }, labels: { name: 'labels', kind: 'label' },
  cycle_id: { name: 'cycle', kind: 'cycle' }, module_id: { name: 'module', kind: 'module' }, project_id: { name: 'project', kind: 'project' },
  reviewer_id: { name: 'reviewer', kind: 'user' }, due_date: { name: 'due date' },
};

const HIDDEN = 'something you cannot open';

/** Who is told: what things are called to them, and in which language the app says a rule to them. */
export interface Telling {
  names: NameOf;
  locale: string;
  /** For the tasks a run filed. Nobody for a trial, whose tasks never existed. */
  reader: string | null;
}

/** What a run came to, for an assistant: names for ids, and a reason wherever nothing happened. */
export function outcomeView(skipped: string, detail: RunDetail | null | undefined, definition: RuleDefinition | null, { names, locale, reader }: Telling): Record<string, unknown> {
  const called = (field: string, value: unknown): unknown => {
    const kind = FIELD[field]?.kind;
    if (!kind || value === null || value === undefined) return value ?? null;
    const one = (id: unknown) => names(kind, String(id)) ?? HIDDEN;
    return Array.isArray(value) ? value.map(one) : one(value);
  };
  const changes = (detail?.changed ?? []).filter((change) => !change.field.startsWith('subtask:'));
  const finished = (detail?.changed ?? []).length - changes.length;
  const filed = detail?.filed ?? [];
  const identifier = (id: string): unknown => (canSeeTask(reader!, id) && get<Row>(`SELECT identifier FROM tasks WHERE id = ?`, id)?.identifier) || HIDDEN;
  return {
    did: skipped === '' ? 'something' : 'nothing',
    ...(skipped ? { why: whyNot(skipped, detail) } : {}),
    ...(detail?.missed?.length ? {
      not_met: (detail.missed as RuleCondition[]).map((filters, index) => {
        const had = detail.had?.[index] as RuleCondition | null | undefined;
        return `${sayFilters(filters, names, locale).join(', ')}${had ? ` (here: ${sayValues(had, names, locale)})` : ''}`;
      }),
    } : {}),
    ...(changes.length ? { changes: changes.map((change) => ({ field: FIELD[change.field]?.name ?? change.field, from: called(change.field, change.from), to: called(change.field, change.to) })) } : {}),
    ...(finished ? { sub_tasks_finished: finished } : {}),
    ...(filed.length ? { tasks_filed: reader ? filed.map(identifier) : filed.length } : {}),
    ...(detail?.told?.length ? { told: detail.told.map((id) => names('user', id) ?? 'somebody who left') } : {}),
    ...(detail?.commented ? { commented: true } : {}),
    ...(detail?.sent?.length ? { sent_to: detail.sent.map((id) => names('webhook', id) ?? 'a deleted connection') } : {}),
    ...(detail?.skipped?.length ? {
      steps_without_effect: detail.skipped.map(({ index, why }) => ({
        step: index + 1, ...(definition?.then[index] ? { says: sayStep(definition.then[index], names, locale) } : {}), why: STEP_WHY[why] ?? why,
      })),
    } : {}),
    ...(detail?.error ? { error: detail.error } : {}),
  };
}

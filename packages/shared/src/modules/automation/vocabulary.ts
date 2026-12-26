/**
 * What a rule can say, in one table.
 *
 * Read by the editor to offer only what makes sense, by the server to refuse
 * the rest, by the assistants' tools to describe it, and by the engine to know
 * what it is looking at. The trigger and the action used to be two independent
 * menus, and one of the pairs they offered — a page is edited, change the task
 * — made every page in its project impossible to save. A pair that cannot work
 * is now a pair nobody is offered and no door accepts.
 */
import type { RuleAction, RuleDefinition, RuleMoment, RuleTrigger, RuleWhen } from '../../kernel/registry/rules.ts';
import type { ID, WebhookEvent, WorkspaceFeatures } from '../../kernel/registry/types.ts';

/** What a rule acts on. `none` is a call or a moment that names no task. */
export type RuleSubject = 'task' | 'page' | 'none';

/**
 * Who can set a trigger off, from most to least trusted.
 *
 * `member` is somebody in the workspace, or its clock. `token` is a service
 * that was given a secret address. `stranger` is anybody: a public form, a
 * chat window on a website, a mail, a pull request on a public repository.
 */
export type Trust = 'member' | 'token' | 'stranger';
const RANK: Record<Trust, number> = { member: 2, token: 1, stranger: 0 };

export type TriggerGroup = 'status' | 'people' | 'arrival' | 'neighbours' | 'time' | 'pages' | 'hand' | 'outside' | 'areas';

export interface TriggerSpec {
  on: RuleTrigger;
  group: TriggerGroup;
  subject: RuleSubject;
  trust: Trust;
  /** Found by the hourly look rather than by a change. */
  clock?: boolean;
  /** Needs an administrator, because it lets something outside in. */
  admin?: boolean;
  /** Somebody's change to a task, so a condition may ask whose. Nobody makes a day pass, and a button is always pressed. */
  made?: boolean;
}

export const TRIGGERS: readonly TriggerSpec[] = [
  { on: 'entered', group: 'status', subject: 'task', trust: 'member', made: true },
  { on: 'sent_back', group: 'status', subject: 'task', trust: 'member', made: true },
  { on: 'changed', group: 'status', subject: 'task', trust: 'member', made: true },
  { on: 'assigned', group: 'people', subject: 'task', trust: 'member', made: true },
  { on: 'unassigned', group: 'people', subject: 'task', trust: 'member', made: true },
  { on: 'commented', group: 'people', subject: 'task', trust: 'member', made: true },
  { on: 'created', group: 'arrival', subject: 'task', trust: 'member', made: true },
  { on: 'arrived', group: 'arrival', subject: 'task', trust: 'member', made: true },
  { on: 'unblocked', group: 'neighbours', subject: 'task', trust: 'member', made: true },
  { on: 'subtasks_done', group: 'neighbours', subject: 'task', trust: 'member', made: true },
  { on: 'waiting', group: 'time', subject: 'task', trust: 'member', clock: true },
  { on: 'quiet', group: 'time', subject: 'task', trust: 'member', clock: true },
  { on: 'due', group: 'time', subject: 'task', trust: 'member', clock: true },
  { on: 'page_edited', group: 'pages', subject: 'page', trust: 'member', clock: true },
  { on: 'button', group: 'hand', subject: 'task', trust: 'member' },
  { on: 'pull_request', group: 'outside', subject: 'task', trust: 'token', admin: true },
  { on: 'call', group: 'outside', subject: 'none', trust: 'token', admin: true },
  { on: 'moment', group: 'areas', subject: 'none', trust: 'member' },
];

export const triggerSpec = (on: string): TriggerSpec | undefined => TRIGGERS.find((spec) => spec.on === on);

export interface MomentSpec {
  moment: RuleMoment;
  /** What an outgoing webhook calls it: every moment is something to subscribe to as well. */
  event: WebhookEvent;
  trust: Trust;
  /** The workspace switch it answers to. */
  feature?: keyof WorkspaceFeatures;
  /** `task` where the moment is about a task that already exists. */
  subject: RuleSubject;
}

export const MOMENTS: readonly MomentSpec[] = [
  { moment: 'report_arrived', event: 'intake.created', trust: 'stranger', subject: 'none' },
  { moment: 'support_opened', event: 'support.opened', trust: 'stranger', feature: 'support', subject: 'none' },
  { moment: 'support_assigned', event: 'support.assigned', trust: 'member', feature: 'support', subject: 'none' },
  { moment: 'support_resolved', event: 'support.resolved', trust: 'member', feature: 'support', subject: 'none' },
  { moment: 'incident_opened', event: 'incident.opened', trust: 'member', feature: 'incidents', subject: 'none' },
  { moment: 'incident_resolved', event: 'incident.resolved', trust: 'member', feature: 'incidents', subject: 'none' },
  { moment: 'kpi_missed', event: 'kpi.missed', trust: 'member', feature: 'kpi', subject: 'none' },
  { moment: 'budget_over', event: 'budget.exceeded', trust: 'member', feature: 'budget', subject: 'none' },
  { moment: 'mail_arrived', event: 'mail.arrived', trust: 'stranger', feature: 'mail', subject: 'none' },
  { moment: 'page_status', event: 'page.status_changed', trust: 'member', subject: 'page' },
  { moment: 'decision_closed', event: 'decision.closed', trust: 'member', feature: 'decisions', subject: 'none' },
];

export const momentSpec = (moment: string): MomentSpec | undefined => MOMENTS.find((spec) => spec.moment === moment);

/** What this trigger is about. A call is about a task once it says where a task's key may be. */
export function subjectOf(when: RuleWhen): RuleSubject {
  if (when.on === 'call') return when.tasks_in?.length ? 'task' : 'none';
  if (when.on === 'moment') return momentSpec(when.moment)?.subject ?? 'none';
  return triggerSpec(when.on)?.subject ?? 'none';
}

/**
 * How far this trigger is to be trusted.
 *
 * A pull request that was *merged* proves somebody with the right to merge
 * acted. One that was *opened* proves nothing: on a public repository anybody
 * can open one and write "KOL-12" into its title.
 */
export function trustOf(when: RuleWhen): Trust {
  if (when.on === 'pull_request') return when.what === 'opened' ? 'stranger' : 'token';
  if (when.on === 'moment') return momentSpec(when.moment)?.trust ?? 'stranger';
  return triggerSpec(when.on)?.trust ?? 'stranger';
}

export type ActionGroup = 'change' | 'people' | 'write' | 'outside';

export interface ActionSpec {
  do: RuleAction;
  group: ActionGroup;
  /** What it can act on. */
  subjects: readonly RuleSubject[];
  /** The least trusted trigger that may cause it. */
  trust: Trust;
  /** Whether a button can do it with no connection: an ordinary local edit. */
  offline: boolean;
  admin?: boolean;
  /** Understood, but not offered. */
  hidden?: boolean;
}

const TASK: readonly RuleSubject[] = ['task'];
const ANY: readonly RuleSubject[] = ['task', 'page', 'none'];

/**
 * What a stranger can never cause is what is missing from their rows: a change
 * to a task that exists, a move, an archive. They can have a task filed, a
 * comment left and somebody told — and a mail to an address out of their own
 * message is not an action at all, for anybody, because a server that mails
 * whoever a form names is a server that mails strangers on request.
 */
export const ACTIONS: readonly ActionSpec[] = [
  { do: 'move', group: 'change', subjects: TASK, trust: 'token', offline: true },
  { do: 'priority', group: 'change', subjects: TASK, trust: 'token', offline: true },
  { do: 'due', group: 'change', subjects: TASK, trust: 'token', offline: true },
  { do: 'label', group: 'change', subjects: TASK, trust: 'token', offline: true },
  { do: 'label_prefix', group: 'change', subjects: TASK, trust: 'token', offline: true },
  { do: 'finish_subtasks', group: 'change', subjects: TASK, trust: 'token', offline: false },
  { do: 'archive', group: 'change', subjects: TASK, trust: 'member', offline: true },
  { do: 'assign', group: 'people', subjects: TASK, trust: 'token', offline: true },
  { do: 'review', group: 'people', subjects: TASK, trust: 'token', offline: true },
  { do: 'tell', group: 'people', subjects: ANY, trust: 'stranger', offline: false },
  { do: 'comment', group: 'write', subjects: TASK, trust: 'stranger', offline: true },
  { do: 'file', group: 'write', subjects: ['task', 'page'], trust: 'token', offline: false },
  { do: 'task', group: 'write', subjects: ANY, trust: 'stranger', offline: false },
  { do: 'send', group: 'outside', subjects: ANY, trust: 'stranger', offline: false, admin: true },
  { do: 'set', group: 'change', subjects: TASK, trust: 'member', offline: false, hidden: true },
];

export const actionSpec = (action: string): ActionSpec | undefined => ACTIONS.find((spec) => spec.do === action);

/** Whether a rule uses another system, in or out: an administrator's to write, and to switch on. */
export const needsAdmin = ({ when, then }: Pick<RuleDefinition, 'when' | 'then'>): boolean =>
  !!triggerSpec(when.on)?.admin || then.some((step) => actionSpec(step.do)?.admin);

/** The steps this trigger can lead to, in the order an editor offers them. */
export const actionsFor = (when: RuleWhen): ActionSpec[] => ACTIONS.filter((spec) => !spec.hidden && allows(when, spec));

export function allows(when: RuleWhen, spec: ActionSpec): boolean {
  return spec.subjects.includes(subjectOf(when)) && RANK[trustOf(when)] >= RANK[spec.trust];
}

/**
 * Whether a step would carry what somebody outside set off out of the rule's
 * own project.
 *
 * The form, the mailbox and the address of one project are that project's, and
 * so is what comes in through them. A rule for the whole workspace belongs to
 * no project in particular, and names the one it means where everybody can
 * read it.
 */
export const leaves = (when: RuleWhen, home: ID | null | undefined, target: ID | null | undefined): boolean =>
  !!home && !!target && target !== home && trustOf(when) !== 'member';

/* ------------------------------------------------------------ placeholders */

/** What a text may refer to when the rule is about a task. */
export const TASK_PLACEHOLDERS = ['identifier', 'title', 'project', 'state', 'actor', 'url', 'days'] as const;

/**
 * The names a text can use after this trigger.
 *
 * `body.…` is any field of a call and is checked by its first word only: what
 * a service sends is the service's to change.
 */
export function placeholdersFor(when: RuleWhen): string[] {
  const about = subjectOf(when);
  const names: string[] = about === 'task' ? [...TASK_PLACEHOLDERS] : about === 'page' ? ['title', 'project', 'actor', 'url'] : [];
  if (when.on === 'call') names.push('body');
  if (when.on === 'pull_request') names.push('pull_request');
  if (when.on === 'moment' && about === 'none') names.push('title', 'url', 'actor', 'details');
  // The status the page has now: the half of the sentence the page's title leaves out.
  if (when.on === 'moment' && when.moment === 'page_status') names.push('details');
  if (when.on === 'button') for (const question of when.ask ?? []) names.push(question.id);
  return names;
}

/**
 * A name in braces. One out of a call is whatever its sender calls the field:
 * a form's questions come as `What is broken?`, and the editor offers them.
 */
const PLACEHOLDER = /\{(body\.[^{}\n]+|[A-Za-z_][\w.-]*)\}/g;

/** Fill what is known and leave the rest as written, so a gap is visible rather than a hole. */
export const fillText = (text: string, vars: Record<string, string>, body?: unknown): string =>
  String(text ?? '').replace(PLACEHOLDER, (match, name: string) => {
    if (name in vars) return vars[name];
    if (name.startsWith('body.')) return valueAt(body, name.slice(5)) ?? match;
    return match;
  });

/**
 * The same for a call, whose sender may leave a field out: an alert without a
 * summary is still an alert. A line that has something to say of its own says
 * `unsaid` there, and one that was only to hold the field is left out. The
 * path itself, as it stands in the rule, is nothing to put in front of a reader.
 */
export function fillCall(text: string, vars: Record<string, string>, body: unknown, unsaid: string): string {
  let short = false;
  const lines = String(text ?? '').split('\n').flatMap((line) => {
    const missing = unfilled(line, vars, body).filter((name) => name.startsWith('body.'));
    if (!missing.length) return [fillText(line, vars, body)];
    short = true;
    const without = (word: string) => fillText(line, { ...vars, ...Object.fromEntries(missing.map((name) => [name, word])) }, body);
    if (!/[\p{L}\p{N}]/u.test(without(''))) return [];
    // Of nothing but fields, it is a list of what is known.
    return [line.replace(PLACEHOLDER, '').trim() ? without(unsaid) : without('').replace(/\s+/g, ' ')];
  });
  return short ? lines.join('\n').replace(/\n{3,}/g, '\n\n') : lines.join('\n');
}

/** The names in a text this call has nothing for. A field that came empty is nothing too. */
export const unfilled = (text: string, vars: Record<string, string>, body?: unknown): string[] =>
  [...text.matchAll(PLACEHOLDER)].map((match) => match[1])
    .filter((name) => !(name in vars) && !(name.startsWith('body.') && valueAt(body, name.slice(5))?.trim()));

/** Names in a text nothing will ever fill. */
export function unknownPlaceholders(text: string, when: RuleWhen): string[] {
  const known = new Set(placeholdersFor(when));
  return [...String(text ?? '').matchAll(PLACEHOLDER)]
    .map((match) => match[1])
    .filter((name) => !known.has(name) && !known.has(name.split('.')[0]));
}

/**
 * One value of somebody else's JSON, by its dotted path, as text.
 *
 * Read by hand and only downwards: no wildcard, no filter, nothing that could
 * be long to work out or that reaches an object's own machinery.
 */
export function valueAt(body: unknown, path: string): string | undefined {
  let at: unknown = body;
  for (const key of path.split('.')) {
    if (at === null || typeof at !== 'object' || !Object.prototype.propertyIsEnumerable.call(at, key)) return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  if (at === null || at === undefined) return undefined;
  return typeof at === 'object' ? JSON.stringify(at) : String(at);
}

/**
 * Every value of a call with the path that reaches it, for picking from.
 * Bounded: a sample, not the message. Of a list only the first entry, because
 * the others hold the same fields and what is picked of one stands for each.
 */
export function pathsOf(body: unknown, limit = 200): { path: string; value: string }[] {
  const out: { path: string; value: string }[] = [];
  const walk = (value: unknown, path: string, depth: number): void => {
    if (out.length >= limit) return;
    if (value !== null && typeof value === 'object') {
      if (depth >= 8) return;
      for (const [key, inner] of Object.entries(value).slice(0, Array.isArray(value) ? 1 : 50)) {
        if (!/[.{}\n]/.test(key)) walk(inner, path ? `${path}.${key}` : key, depth + 1);
      }
      return;
    }
    if (path && value !== undefined) out.push({ path, value: String(value).slice(0, 200) });
  };
  walk(body, '', 0);
  return out;
}

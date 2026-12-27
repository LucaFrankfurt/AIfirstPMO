/**
 * What a rule is, said once.
 *
 * A rule used to be a row of flat columns: one trigger, one action, and a new
 * column with a migration, a registry line and an old-device story for every
 * further thing anybody wanted to say. It is one definition now — *when*
 * something happens, *only if* it matches, *then* these steps in this order —
 * and an automatic rule, a button somebody presses and a webhook that arrives
 * are the same definition with a different `when`.
 *
 * Here rather than beside the code that evaluates it, because the row that
 * holds a definition is described in `types.ts` next door, and the kernel may
 * not lean on a capability. What a definition *means* is
 * `modules/automation/` — this is only its shape.
 *
 * Two rules hold the shape together:
 *
 * - **Ids, never names.** A column that is renamed goes on being watched. In a
 *   rule for the whole workspace an id stands for its name, because columns
 *   belong to projects: "To Be Reviewed" in this project is the one somebody
 *   picked, and in the next it is the column called the same.
 * - **Plain data.** No expression, no template language beyond `{names}`, and
 *   nothing that is ever evaluated as code. Every value came out of a picker.
 */
import type { Filters, ID, Priority, Recipient, RelationKind, StateGroup } from './basics.ts';

/** The version a definition was written in, so a later shape can tell them apart. */
export const RULE_VERSION = 1;

/** Where a rule's message can go. The inbox is always one of them: the others only carry it. */
export const RULE_CHANNELS = ['inbox', 'telegram', 'push', 'email'] as const;
export type RuleChannel = (typeof RULE_CHANNELS)[number];
/** Until a project decides. */
export const DEFAULT_RULE_CHANNELS: readonly RuleChannel[] = ['inbox', 'telegram'];

/** A field whose change can start a rule. */
export const RULE_FIELDS = ['priority', 'labels', 'due_date', 'cycle_id', 'module_id', 'estimate'] as const;
export type RuleField = (typeof RULE_FIELDS)[number];

/** Moments of the other areas a rule can wait for. Named, because each is one line of code somewhere. */
export const RULE_MOMENTS = [
  'report_arrived', 'support_opened', 'support_assigned', 'support_resolved',
  'incident_opened', 'incident_resolved', 'kpi_missed', 'budget_over', 'mail_arrived', 'page_status', 'decision_closed',
] as const;
export type RuleMoment = (typeof RULE_MOMENTS)[number];

/** One value of an incoming call, by its dotted path: `alerts.0.labels.severity`. */
export interface CallMatch {
  path: string;
  is: string[];
}

export type RuleQuestionKind = 'person' | 'date' | 'text';

/** Something a button asks before it runs. The answer is a value its steps can use. */
export interface RuleQuestion {
  id: string;
  kind: RuleQuestionKind;
  label: string;
  required?: boolean;
}

export type RuleWhen =
  | { on: 'created' }
  /** Moves into a column, or is created there. */
  | { on: 'entered'; states?: ID[]; groups?: StateGroup[] }
  | { on: 'sent_back' }
  /** Moved in from another project. */
  | { on: 'arrived' }
  | { on: 'assigned' }
  | { on: 'unassigned' }
  | { on: 'changed'; field: RuleField; to?: string[] }
  | { on: 'commented' }
  | { on: 'unblocked' }
  | { on: 'subtasks_done' }
  /** Days after the due date; negative is before it. */
  | { on: 'due'; days: number }
  /** In this column for so many days. */
  | { on: 'waiting'; states?: ID[]; groups?: StateGroup[]; days: number }
  /** Touched by nobody for so many days. */
  | { on: 'quiet'; days: number }
  | { on: 'page_edited' }
  | { on: 'button'; icon?: string; ask?: RuleQuestion[] }
  | { on: 'pull_request'; hook: ID; what: 'opened' | 'merged' | 'closed' }
  /**
   * A call on an incoming hook. `tasks_in` names the fields that may hold a
   * task's key; `key` the field that says which thing this is about, so a
   * second call about it finds the first one's task; `done` what says it is over.
   */
  | { on: 'call'; hook: ID; match?: CallMatch[]; tasks_in?: string[]; key?: string; done?: CallMatch }
  | { on: 'moment'; moment: RuleMoment };

export type RuleTrigger = RuleWhen['on'];

export const RULE_TRIGGERS = [
  'created', 'entered', 'sent_back', 'arrived', 'assigned', 'unassigned', 'changed', 'commented',
  'unblocked', 'subtasks_done', 'due', 'waiting', 'quiet', 'page_edited', 'button', 'pull_request', 'call', 'moment',
] as const satisfies readonly RuleTrigger[];

export const ASSIGN_HOW = ['add', 'replace', 'if_nobody'] as const;
export type AssignHow = (typeof ASSIGN_HOW)[number];

export type RuleStep =
  /**
   * To a column, to another project, or both. `group` instead of `state` is the
   * first column of that kind, whatever each project calls it: "the first
   * finished column" exists in a project whose Done is called Erledigt.
   * A `project` that is `''` is a question somebody has still to answer.
   */
  | { do: 'move'; project?: ID | null; state?: ID | null; group?: StateGroup }
  | { do: 'assign'; how: AssignHow; who: Recipient[] }
  /** Name who looks at it: the first of these who did not do the work. */
  | { do: 'review'; who: Recipient[] }
  | { do: 'priority'; to: Priority }
  /** Days from the day it runs; null clears the date. */
  | { do: 'due'; in_days: number | null }
  | { do: 'label'; add?: ID[]; remove?: ID[] }
  /** `[Bug] Login fails` becomes `Login fails` with the label Bug. */
  | { do: 'label_prefix' }
  | { do: 'archive' }
  | { do: 'finish_subtasks' }
  | { do: 'comment'; text: string }
  | { do: 'tell'; who: Recipient[]; text: string }
  /** File a task from a template, linked back or not. */
  /**
   * `target` is where the template sent its tasks when the rule was saved, and
   * `says` a mark for what it wrote on them, both written by the server. A
   * template is changed by its own author, and one that goes somewhere else or
   * says something else afterwards is not what this rule was read as.
   */
  | { do: 'file'; template: ID; who: Recipient[]; each?: boolean; link?: RelationKind | ''; target?: ID | null; says?: string | null }
  /** File a task written here — what a call or a report becomes. */
  | { do: 'task'; project?: ID | null; title: string; body?: string; who?: Recipient[] }
  /** `leads` is a mark for the address the connection had then, written by the server for the same reason. */
  | { do: 'send'; hook: ID; text?: string; leads?: string | null }
  /** Fields as an older rule stored them. Read, never offered. */
  | { do: 'set'; patch: Record<string, unknown> };

export type RuleAction = RuleStep['do'];

export const RULE_ACTIONS = [
  'move', 'assign', 'review', 'priority', 'due', 'label', 'label_prefix', 'archive', 'finish_subtasks',
  'comment', 'tell', 'file', 'task', 'send', 'set',
] as const satisfies readonly RuleAction[];

/**
 * Who made a change, for a condition: somebody at a screen, an assistant
 * working under somebody's name, one of the rules, or another system.
 */
export const RULE_MAKERS = ['person', 'assistant', 'rule', 'system'] as const;
export type RuleMaker = (typeof RULE_MAKERS)[number];

/**
 * One alternative of *only if*: a view's filters, and what a view has no
 * question for. A list of tasks is asked about the tasks as they are; a rule is
 * asked at the moment one changes, and so may also ask who changed it.
 */
export interface RuleCondition extends Filters {
  by?: RuleMaker[];
}

export interface RuleOptions {
  /** At most once for any one task, whatever happens to it. */
  once?: boolean;
  /** Leave out whoever set it off — you rarely review your own work. */
  skip_actor?: boolean;
  /**
   * Also for tasks another rule filed. Left out, a rule that files something
   * keeps off them, so it cannot feed itself, and one that only changes a task
   * does not ask. `false` is a rule from before, which asked in both cases.
   */
  filed?: boolean;
}

export interface RuleDefinition {
  v: typeof RULE_VERSION;
  when: RuleWhen;
  /** Any one of these is enough. Empty means always. */
  if: RuleCondition[];
  then: RuleStep[];
  options?: RuleOptions;
  /**
   * What the columns and labels it names were called when it was saved. In a
   * rule for every project an id *stands* for its name, and has to go on doing
   * so after the project it was picked in is gone.
   */
  names?: Record<ID, string>;
}

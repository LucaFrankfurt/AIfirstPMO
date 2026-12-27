/**
 * The rules people already have, read as definitions.
 *
 * There is no migration day. A row written before definitions existed is read
 * through this every time it runs, and becomes a definition the first time
 * somebody saves it. So the engine has one way of working and an upgrade
 * changes no rule behind anybody's back.
 *
 * One thing is read more kindly than it was written. "Assign to" replaced
 * whoever was on the task, without saying so on the form or telling the person
 * dropped, while "add a label" beside it appended for the reason that
 * replacing "would quietly strip what somebody had put there". A person is
 * added now too; replacing is its own choice in the editor. An empty list is
 * no one to add and still means what it did: nobody is on the task afterwards.
 */
import { readShape } from './shape.ts';
import { RULE_VERSION, type RuleDefinition, type RuleStep, type RuleWhen } from '../../kernel/registry/rules.ts';
import type { ID, Priority, Recipient, RelationKind, StateGroup } from '../../kernel/registry/types.ts';

/** The columns of a rule row, as loosely as a database or an old device holds them. */
export type RuleRow = Record<string, any>;

const parsed = <T>(value: unknown, fallback: T): T => {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'string') return value as T;
  try { return (JSON.parse(value) ?? fallback) as T; } catch { return fallback; }
};

function whenOf(row: RuleRow): RuleWhen | null {
  switch (row.trigger_kind) {
    case 'state_entered':
      return row.trigger_state_id ? { on: 'entered', states: [String(row.trigger_state_id)] } : null;
    case 'state_group_entered':
      return row.trigger_group ? { on: 'entered', groups: [row.trigger_group as StateGroup] } : null;
    case 'task_created': return { on: 'created' };
    case 'due_in': return { on: 'due', days: -Math.max(0, Number(row.trigger_days ?? 1)) };
    case 'page_changed': return { on: 'page_edited' };
    case 'comment_added': return { on: 'commented' };
    default: return null;
  }
}

function stepsOf(row: RuleRow): RuleStep[] {
  if (row.action_kind !== 'set_fields') {
    return [{
      do: 'file',
      template: String(row.template_id ?? ''),
      who: parsed<Recipient[]>(row.recipients, []),
      each: row.fan_out === 'each',
      link: (row.link_kind ?? '') as RelationKind | '',
    }];
  }
  const patch = parsed<Record<string, any>>(row.action_patch, {});
  const steps: RuleStep[] = [];
  if (patch.priority) steps.push({ do: 'priority', to: patch.priority as Priority });
  if (Array.isArray(patch.add_labels) && patch.add_labels.length) steps.push({ do: 'label', add: patch.add_labels.map(String) });
  if (Array.isArray(patch.assignees) && patch.assignees.length) {
    steps.push({ do: 'assign', how: 'add', who: patch.assignees.map((ref: ID) => ({ kind: 'user' as const, ref: String(ref) })) });
  }
  if (typeof patch.due_in_days === 'number' && Number.isFinite(patch.due_in_days)) steps.push({ do: 'due', in_days: patch.due_in_days });
  // What the form never offered and the API always took.
  const rest: Record<string, unknown> = {};
  // Nobody at all is not somebody to add: it is how such a rule takes everybody off.
  if (Array.isArray(patch.assignees) && !patch.assignees.length) rest.assignees = [];
  for (const field of ['labels', 'due_date', 'estimate', 'archived']) if (patch[field] !== undefined) rest[field] = patch[field];
  if (Object.keys(rest).length) steps.push({ do: 'set', patch: rest });
  return steps;
}

export function fromLegacy(row: RuleRow): RuleDefinition | null {
  const when = whenOf(row);
  if (!when) return null;
  return {
    v: RULE_VERSION,
    when,
    if: [],
    then: stepsOf(row),
    options: {
      once: !!Number(row.once ?? 0),
      // A clock has nobody to leave out: excluding "whoever triggered it" there
      // meant the task's creator, usually the only person such a rule has.
      skip_actor: !!Number(row.exclude_actor ?? 1) && when.on !== 'due',
      // Off is said outright here: it was asked of every kind of rule, and one
      // that only changes a task goes on leaving those another rule filed.
      filed: !!Number(row.apply_to_generated ?? 0),
    },
  };
}

/** What a rule says, however long ago it was written. Null for a row no version of this can read. */
export function definitionOf(row: RuleRow): RuleDefinition | null {
  const stored = parsed<RuleDefinition | null>(row.definition, null);
  if (!stored) return fromLegacy(row);
  return stored.v === RULE_VERSION ? readShape(stored, false).definition ?? null : null;
}

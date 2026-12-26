/**
 * Every place an id can sit in a definition, in one walk.
 *
 * Five things ask: a project that is copied, an export read back, labels that
 * are merged, a column that is deleted, and the check whether what a rule
 * points at still exists. Each used to know the places by heart, and the copy
 * knew two of the four — so a copied rule put the *source* project's label on
 * the copy's tasks. A new step that names something names it here, once.
 */
import type { RuleDefinition, RuleStep, RuleWhen } from '../../kernel/registry/rules.ts';
import type { Filters, ID, Recipient } from '../../kernel/registry/types.ts';

export type RefKind = 'state' | 'label' | 'project' | 'cycle' | 'module' | 'user' | 'team' | 'template' | 'webhook' | 'field';

/** An id's replacement, or null when there is none. */
export type Remap = (kind: RefKind, id: ID) => ID | null;

const FILTER_REFS = {
  state: 'state', label: 'label', project: 'project', cycle: 'cycle', module: 'module', assignee: 'user', created_by: 'user',
  reviewer: 'user',
} as const satisfies Partial<Record<keyof Filters, RefKind>>;

const CHANGE_REFS: Record<string, RefKind> = { labels: 'label', cycle_id: 'cycle', module_id: 'module' };

export interface Remapped<T> {
  value: T;
  /** What had no counterpart. The rule still reads; it does not still work. */
  lost: { kind: RefKind; id: ID }[];
}

/** One `Filters` with its ids replaced. A saved view holds one too, so this is of use to more than a rule. */
export function remapFilters(filters: Filters, remap: Remap): Remapped<Filters> {
  const lost: { kind: RefKind; id: ID }[] = [];
  const one = (kind: RefKind, id: ID): ID => {
    // `''` is the empty answer — nobody, no label — and names nothing.
    if (id === '') return id;
    const next = remap(kind, id);
    if (next === null) lost.push({ kind, id });
    return next ?? id;
  };
  const half = <T extends Filters | NonNullable<Filters['not']>>(from: T): T => {
    const out: Record<string, unknown> = { ...from };
    for (const [key, kind] of Object.entries(FILTER_REFS)) {
      const ids = (from as Record<string, unknown>)[key];
      if (Array.isArray(ids)) out[key] = [...new Set(ids.map((id) => one(kind, String(id))))];
    }
    return out as T;
  };
  const value = half(filters);
  if (filters.not) value.not = half(filters.not);
  if (filters.field) {
    value.field = Object.fromEntries(Object.entries(filters.field).map(([id, answers]) => [one('field', id), answers]));
  }
  return { value, lost };
}

export function remapRule(definition: RuleDefinition, remap: Remap): Remapped<RuleDefinition> {
  const lost: { kind: RefKind; id: ID }[] = [];
  const one = (kind: RefKind, id: ID): ID => {
    if (id === '') return id;
    const next = remap(kind, id);
    if (next === null) lost.push({ kind, id });
    return next ?? id;
  };
  const many = (kind: RefKind, ids: readonly ID[] | undefined): ID[] | undefined => ids && [...new Set(ids.map((id) => one(kind, id)))];
  const people = (who: readonly Recipient[]): Recipient[] => who.map((entry) => (
    entry.kind === 'user' && entry.ref ? { ...entry, ref: one('user', entry.ref) }
      : entry.kind === 'team' && entry.ref ? { ...entry, ref: one('team', entry.ref) }
        : entry
  ));

  const when = ((): RuleWhen => {
    const from = definition.when;
    switch (from.on) {
      case 'entered':
      case 'waiting':
        return from.states ? { ...from, states: many('state', from.states) } : from;
      case 'changed':
        return from.to && CHANGE_REFS[from.field] ? { ...from, to: many(CHANGE_REFS[from.field], from.to) } : from;
      case 'pull_request':
      case 'call':
        return { ...from, hook: one('webhook', from.hook) };
      default:
        return from;
    }
  })();

  const then = definition.then.map((step): RuleStep => {
    switch (step.do) {
      case 'move':
        return {
          ...step,
          ...(step.project ? { project: one('project', step.project) } : {}),
          ...(step.state ? { state: one('state', step.state) } : {}),
        };
      case 'assign': case 'review': case 'tell':
        return { ...step, who: people(step.who) };
      case 'label':
        return { ...step, ...(step.add ? { add: many('label', step.add) } : {}), ...(step.remove ? { remove: many('label', step.remove) } : {}) };
      case 'file':
        return { ...step, template: one('template', step.template), who: people(step.who) };
      case 'task':
        return { ...step, ...(step.project ? { project: one('project', step.project) } : {}), ...(step.who ? { who: people(step.who) } : {}) };
      case 'send':
        return { ...step, hook: one('webhook', step.hook) };
      case 'set':
        return Array.isArray(step.patch.labels) ? { ...step, patch: { ...step.patch, labels: many('label', step.patch.labels.map(String)) } } : step;
      default:
        return step;
    }
  });

  const conditions = definition.if.map((filters) => {
    const next = remapFilters(filters, remap);
    lost.push(...next.lost);
    return next.value;
  });

  return { value: { ...definition, when, if: conditions, then }, lost };
}

/**
 * A definition with the columns and labels one project has for the ones it
 * names; null for a rule for every project.
 *
 * `here` answers with that project's own, or null where it has none. What has
 * none stays as it is, and `problemsOf` says so. A step that moves the task to
 * another project names a column of that one and is spelt for it.
 */
export function respell(definition: RuleDefinition, project: ID | null, here: (kind: 'state' | 'label', id: ID, project: ID | null) => ID | null): RuleDefinition {
  const at = (home: ID | null): Remap => (kind, id) => (kind === 'state' || kind === 'label' ? here(kind, id, home) ?? id : id);
  const { value } = remapRule(definition, at(project));
  return {
    ...value,
    then: definition.then.map((step, index) => (step.do === 'move' && step.project
      ? remapRule({ ...definition, if: [], then: [step] }, at(step.project)).value.then[0] : value.then[index])),
  };
}

/** Everything a definition points at. */
export function refsOf(definition: RuleDefinition): { kind: RefKind; id: ID }[] {
  const seen = new Map<string, { kind: RefKind; id: ID }>();
  remapRule(definition, (kind, id) => {
    seen.set(`${kind}:${id}`, { kind, id });
    return id;
  });
  return [...seen.values()];
}

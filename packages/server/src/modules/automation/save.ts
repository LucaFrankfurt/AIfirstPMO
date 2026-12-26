/**
 * Saving a rule: one function for the screen, the API and the assistants.
 *
 * Not through the ordinary write path, for one reason. Everything there is
 * merged field by field, which is what lets two people edit one task on a
 * train. A rule is one thought, and half of one person's joined to half of
 * another's is a rule neither of them wrote. So a save says which version it
 * started from, and one that is no longer the version is refused with what the
 * rule says now.
 *
 * And the other half of a rule's life that is not a save: trying it out, and
 * finding that something it needs has gone.
 */
import {
  definitionOf, orderKey, refsOf, remapFilters, remapRule, RULE_VERSION, checkFilters, sameName,
  type EntityName, type Filters, type RefKind, type Remap, type RuleDefinition,
} from '@kolibri/shared';
import { all, get, tx, type Row } from '../../kernel/platform/db/index.ts';
import { badRequest, forbidden, HttpError, notFound } from '../../kernel/platform/http.ts';
import { uid } from '../../kernel/platform/ids.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';
import { canSeeProject, canSeeTask, onWrite, serialize, writeEntity, type Cause, type WriteOpts } from '../../kernel/write-path/repo.ts';
import { present, settle } from './clock.ts';
import { definitionFor, letIn, newChain, runRule, tellOwners, type LetIn, type Outcome } from './engine.ts';
import { lookup, spellFor, taskOf } from './facts.ts';
import { guardDefinition, mayEditRule, roleOf } from './rules/automation.ts';

export interface RuleInput {
  name: string;
  project_id: string | null;
  definition: RuleDefinition;
  enabled?: boolean;
  /** The `saved_at` this was edited from; null for a rule saved before there was one. */
  base?: number | null;
  /** For a clock's trigger: also the tasks that match already. */
  include_present?: boolean;
}

/** A definition as somebody else's JSON, read into one or refused. */
export function readDefinition(raw: unknown): RuleDefinition {
  const given = raw as RuleDefinition | undefined;
  if (!given || typeof given !== 'object' || !given.when || typeof given.when.on !== 'string' || !Array.isArray(given.then)) {
    throw badRequest('A rule needs `when` and `then`');
  }
  if (JSON.stringify(given).length > 40_000) throw badRequest('That rule is too long');
  return {
    v: RULE_VERSION,
    when: given.when,
    if: Array.isArray(given.if) ? given.if : [],
    then: given.then,
    options: given.options && typeof given.options === 'object' ? given.options : {},
  };
}

/** What the columns and labels are called today, for the day one of them is gone. */
function remember(definition: RuleDefinition): RuleDefinition {
  const names: Record<string, string> = {};
  for (const { kind, id } of refsOf(definition)) {
    const table = kind === 'state' ? 'states' : kind === 'label' ? 'labels' : null;
    const name = table && get<Row>(`SELECT name FROM ${table} WHERE id = ?`, id)?.name;
    if (name) names[id] = String(name);
  }
  return Object.keys(names).length ? { ...definition, names } : definition;
}

export function saveRule(workspaceId: string, userId: string, id: string | null, input: RuleInput, cause?: Cause): Row {
  return tx(() => {
    const existing = id ? get<Row>(`SELECT * FROM automations WHERE id = ? AND workspace_id = ?`, id, workspaceId) : undefined;
    if (id && (!existing || existing.deleted_at)) throw notFound('Rule not found');
    if (existing && !mayEditRule(existing, userId)) {
      throw forbidden(existing.project_id ? 'That project is private' : 'A rule for the whole workspace is changed by whoever wrote it or an administrator');
    }
    if (existing && (input.base ?? null) !== ((existing.saved_at as number | null) ?? null)) {
      throw Object.assign(new HttpError(409, 'Somebody changed this rule in the meantime', 'rule_changed'), {
        details: { rule: serialize('automation', existing) },
      });
    }
    const projectId = input.project_id || null;
    const definition = readDefinition(input.definition);
    guardDefinition(workspaceId, projectId, userId, definition);

    const last = get<Row>(`SELECT sort_order FROM automations WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY sort_order DESC LIMIT 1`, workspaceId);
    const { row } = writeEntity('automation', id ?? uid(), {
      workspace_id: workspaceId,
      project_id: projectId,
      name: String(input.name ?? '').trim().slice(0, 120) || 'Rule',
      enabled: input.enabled === undefined ? existing?.enabled ?? 1 : input.enabled ? 1 : 0,
      definition: remember(definition),
      // A kind older engines and older apps do not know, and so leave alone.
      trigger_kind: 'definition',
      saved_by: userId,
      saved_at: Math.max(Date.now(), Number(existing?.saved_at ?? 0) + 1),
      saved_role: roleOf(workspaceId, userId),
      failures: 0,
      paused_reason: null,
      ...(existing ? {} : { created_by: userId, sort_order: orderKey((last?.sort_order as string | undefined) ?? null, null) }),
    }, { workspaceId, actorId: userId, hlc: serverClock.now(), system: true, ...(cause ? { cause } : {}) });
    if (Number(row.enabled) && !input.include_present) settle(row, definition.when);
    return row;
  });
}

/* --------------------------------------------------------------- trying it */

export interface Tried {
  /** Each condition, and whether this task meets it; one list per alternative. */
  checks: { filter: Filters; ok: boolean }[][];
  outcome: Outcome | null;
  /** For a clock's trigger: how many tasks match today, and the first few. */
  present: { count: number; tasks: { id: string; identifier: string; title: string }[] } | null;
}

class Back extends Error {}

/**
 * Run a rule for real, and take all of it back.
 *
 * The engine itself, not a description of it, in a transaction that is always
 * rolled back — so what is shown is what would happen, and nothing that waits
 * for a commit ever leaves: no message, no call, no live nudge.
 */
export function tryRule(workspaceId: string, userId: string, input: RuleInput, taskId: string | null, answers?: Record<string, string>): Tried {
  const definition = readDefinition(input.definition);
  guardDefinition(workspaceId, input.project_id || null, userId, definition);
  const row: Row = {
    id: `try:${uid()}`, workspace_id: workspaceId, project_id: input.project_id || null, name: input.name || 'Rule',
    saved_by: userId, saved_at: null, saved_role: roleOf(workspaceId, userId), enabled: 1, seq: 0,
    definition: JSON.stringify(definition),
  };
  const { when } = definition;
  const clock = when.on === 'due' || when.on === 'waiting' || when.on === 'quiet';
  const found = clock ? present(row, when).filter(({ task }) => canSeeTask(userId, String(task.id))) : null;
  const already = found && {
    count: found.length,
    tasks: found.slice(0, 5).map(({ task }) => ({ id: String(task.id), identifier: String(task.identifier), title: String(task.title) })),
  };
  if (!taskId) return { checks: [], outcome: null, present: already };

  const task = get<Row>(`SELECT * FROM tasks WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, taskId, workspaceId);
  if (!task || !canSeeTask(userId, taskId)) throw notFound('Task not found');
  const at = lookup(userId);
  const checks = definition.if.map((filters) => checkFilters(
    taskOf(task), row.project_id ? filters : spellFor(String(task.project_id), filters), at,
  ).map(({ filter, ok }) => ({ filter, ok })));

  let outcome: Outcome | null = null;
  try {
    tx(() => {
      const days = found?.find((entry) => entry.task.id === taskId)?.days;
      outcome = runRule({ row, definition }, { on: when.on, subject: task, ...(clock ? { days: days ?? 0 } : {}) }, {
        actorId: clock ? '' : userId, chain: newChain(), button: when.on === 'button', answers,
      });
      throw new Back();
    });
  } catch (error) {
    if (!(error instanceof Back)) throw error;
  }
  return { checks, outcome, present: already };
}

/* ---------------------------------------------------------------- pressing */

/**
 * A button, pressed on some tasks.
 *
 * As the person who pressed it, with their rights and every guard in force —
 * a rule decides for itself, a button is somebody deciding.
 *
 * The app comes here only for a button that does something it cannot do alone:
 * file a template, tell somebody, send something on. The rest it does itself
 * from the same plan, offline if need be, and the changes say which button
 * they came from.
 */
export function pressButton(rule: Row, userId: string, taskIds: string[], answers: Record<string, string>): { task_id: string; outcome: Outcome }[] {
  const definition = definitionFor(rule);
  if (!definition || definition.when.on !== 'button') throw badRequest('That rule is not a button');
  for (const question of definition.when.ask ?? []) {
    if (question.required && !answers[question.id]) throw badRequest(`“${question.label}” needs an answer`);
  }
  const chain = newChain();
  return taskIds.map((id) => {
    const task = get<Row>(`SELECT * FROM tasks WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, id, rule.workspace_id);
    if (!task || !canSeeTask(userId, id)) throw notFound('Task not found');
    chain.writes = 0;
    return { task_id: id, outcome: runRule({ row: rule, definition }, { on: 'button', subject: task }, { actorId: userId, chain, button: true, answers }) };
  });
}

/* ----------------------------------------------- when something has gone */

const KINDS: Partial<Record<EntityName, RefKind>> = {
  state: 'state', label: 'label', template: 'template', webhook: 'webhook', team: 'team', project: 'project',
};

/**
 * Something a rule needs has been deleted.
 *
 * The rule is switched off and says why, and whoever saved it is told. It used
 * to stay on, pointing at a column that was not there, and never fire again —
 * which a review process stops by without anybody noticing until the work is
 * missed. It is not pointed at another column: that would be a rule nobody
 * wrote. The dialog that deletes a column offers to.
 */
function noticeGone(entity: EntityName, row: Row, before: Row | undefined): void {
  const kind = KINDS[entity];
  if (!kind || !row.deleted_at || before?.deleted_at) return;
  for (const rule of all<Row>(`SELECT * FROM automations WHERE workspace_id = ? AND enabled = 1 AND deleted_at IS NULL`, row.workspace_id)) {
    const definition = definitionFor(rule);
    if (!definition || !refsOf(definition).some((ref) => ref.kind === kind && ref.id === row.id)) continue;
    // In a rule for every project the id stands for a name, and another project may still have it.
    if (!rule.project_id && (kind === 'state' || kind === 'label')) {
      const alike = all<Row>(`SELECT name FROM ${kind === 'state' ? 'states' : 'labels'} WHERE workspace_id = ? AND deleted_at IS NULL`, row.workspace_id);
      if (alike.some((other) => sameName(String(other.name), String(row.name)))) continue;
    }
    writeEntity('automation', String(rule.id), { enabled: 0, paused_reason: `gone:${kind}:${String(row.name ?? '')}` }, {
      workspaceId: String(rule.workspace_id), actorId: 'system', hlc: serverClock.now(), system: true,
    });
    tellOwners(rule, 'notify.ruleGone', String(row.name ?? ''));
  }
}

/** Beside the rules themselves on the write path; see `installRules`. */
export const installGone = (): void => onWrite((entity, row, before) => noticeGone(entity, row, before));

/* --------------------------------------------------------- replacing ids */

/**
 * Put other ids into everything that names them: rules, buttons, saved views,
 * templates. For labels that are merged, and for a column's rules that move on
 * with its cards. Returns how many rules and views changed.
 */
export function replaceRefs(workspaceId: string, remap: Remap, opts: Omit<WriteOpts, 'hlc' | 'workspaceId'>): number {
  let changed = 0;
  const write = (entity: EntityName, id: string, patch: Record<string, unknown>) => {
    writeEntity(entity, id, patch, { ...opts, workspaceId, hlc: serverClock.now(), system: true });
    changed++;
  };
  const other: Remap = (kind, id) => remap(kind, id) ?? id;
  for (const row of all<Row>(`SELECT * FROM automations WHERE workspace_id = ? AND deleted_at IS NULL`, workspaceId)) {
    const definition = definitionOf(row);
    if (!definition) continue;
    const next = remapRule(definition, other).value;
    if (JSON.stringify(next) === JSON.stringify(definition)) continue;
    write('automation', String(row.id), { definition: remember(next), trigger_kind: 'definition', saved_at: Math.max(Date.now(), Number(row.saved_at ?? 0) + 1) });
  }
  for (const row of all<Row>(`SELECT * FROM views WHERE workspace_id = ? AND deleted_at IS NULL`, workspaceId)) {
    let filters: Filters;
    try { filters = JSON.parse(String(row.filters ?? '{}')); } catch { continue; }
    const next = remapFilters(filters, other).value;
    if (JSON.stringify(next) !== JSON.stringify(filters)) write('view', String(row.id), { filters: next });
  }
  for (const row of all<Row>(`SELECT * FROM templates WHERE workspace_id = ? AND deleted_at IS NULL`, workspaceId)) {
    let labels: string[];
    try { labels = JSON.parse(String(row.labels ?? '[]')); } catch { continue; }
    const next = [...new Set(labels.map((id) => other('label', id)!))];
    if (JSON.stringify(next) !== JSON.stringify(labels)) write('template', String(row.id), { labels: next });
  }
  return changed;
}

/* ------------------------------------------------- private projects */

/** Let one rule for the whole workspace into a private project, or put it out again. */
export function setLetIn(project: Row, rule: Row, allow: boolean, userId: string): LetIn[] {
  const others = letIn(project).filter((entry) => entry.rule !== rule.id);
  const next = allow ? [...others, { rule: String(rule.id), saved_at: (rule.saved_at as number | null) ?? null, by: userId }] : others;
  writeEntity('project', String(project.id), { rules_let_in: next }, {
    workspaceId: String(project.workspace_id), actorId: userId, hlc: serverClock.now(), system: true,
  });
  return next;
}

/** Rules from before anybody was recorded, taken over by the administrator who read them. */
export function adoptRules(workspaceId: string, userId: string): number {
  const rows = all<Row>(`SELECT id, project_id FROM automations WHERE workspace_id = ? AND deleted_at IS NULL AND created_by IS NULL`, workspaceId)
    .filter((row) => !row.project_id || canSeeProject(userId, String(row.project_id)));
  for (const row of rows) {
    writeEntity('automation', String(row.id), { created_by: userId, saved_by: userId }, {
      workspaceId, actorId: userId, hlc: serverClock.now(), system: true,
    });
  }
  return rows.length;
}

/** A rule put back the way it was. */
export function restoreVersion(rule: Row, version: Row, userId: string): Row {
  const snapshot = JSON.parse(String(version.snapshot)) as Row;
  const definition = definitionOf(snapshot);
  if (!definition) throw badRequest('That version cannot be read any more');
  if (!mayEditRule({ ...rule, project_id: snapshot.project_id ?? null }, userId)) throw forbidden('You may not change this rule');
  if (rule.deleted_at) {
    writeEntity('automation', String(rule.id), { name: snapshot.name }, {
      workspaceId: String(rule.workspace_id), actorId: userId, hlc: serverClock.now(), system: true,
    });
  }
  const now = get<Row>(`SELECT * FROM automations WHERE id = ?`, rule.id)!;
  return saveRule(String(rule.workspace_id), userId, String(rule.id), {
    name: String(snapshot.name ?? ''), project_id: (snapshot.project_id as string | null) ?? null, definition,
    enabled: !!Number(snapshot.enabled), base: (now.saved_at as number | null) ?? null,
  });
}

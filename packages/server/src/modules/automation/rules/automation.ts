/**
 * Who may write a rule, and what one may say.
 *
 * Every member may, and may change every rule of a project they are in: a team
 * shares its rules the way it shares its board. Two things bound that. A rule
 * can do no more than the person who saved it last — it is checked here, on
 * the way in, whichever door it came through, and the screen used to be the
 * only thing that checked anything. And a rule for the whole workspace, which
 * runs in projects its reader may never have opened, is its author's and the
 * administrators' to change.
 *
 * The definition itself has a door of its own (`save.ts`), because it must not
 * be merged field by field. What arrives here is everything else: the switch,
 * the name, the order, a deletion, and the flat columns an older client or a
 * script still writes.
 */
import { definitionOf, problemsOf, type RuleDefinition } from '@kolibri/shared';
import { all, get, run, type Row } from '../../../kernel/platform/db/index.ts';
import { badRequest, forbidden } from '../../../kernel/platform/http.ts';
import { uid } from '../../../kernel/platform/ids.ts';
import { canSeeProject, isWorkspaceAdmin, type EntityRule, type WriteOpts } from '../../../kernel/write-path/repo.ts';
import { guardTaskFields, mayMoveInto } from '../../work/rules/work.ts';
import { settle } from '../clock.ts';
import { definitionFor } from '../engine.ts';
import { lookFor } from '../facts.ts';

export const roleOf = (workspaceId: string, userId: string): string | null => (get<Row>(
  `SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND deleted_at IS NULL`, workspaceId, userId,
)?.role as string | undefined) ?? null;

/** Whether this person may change, switch or delete this rule. */
export function mayEditRule(row: Row, userId: string): boolean {
  const role = roleOf(String(row.workspace_id), userId);
  if (!role || role === 'guest') return false;
  if (row.project_id) return canSeeProject(userId, String(row.project_id));
  // Nothing recorded who wrote a rule before now, so an older one is the administrators'.
  return row.created_by === userId || isWorkspaceAdmin(String(row.workspace_id), userId);
}

/**
 * Refuse what a rule may not say, or its author may not have done.
 *
 * Asked again on every save, of whoever saves: a colleague who may not open
 * the project a rule files into cannot take the rule over with it still there.
 */
export function guardDefinition(workspaceId: string, projectId: string | null, userId: string, definition: RuleDefinition): void {
  const role = roleOf(workspaceId, userId);
  if (!role || role === 'guest') throw forbidden('Rules are for members of the workspace');
  if (projectId && !canSeeProject(userId, projectId)) throw forbidden('That project is private');
  const problems = problemsOf(definition, { project: projectId, admin: role === 'owner' || role === 'admin', look: lookFor(workspaceId, userId) });
  if (problems.length) throw Object.assign(badRequest('This rule cannot work as it is'), { details: { problems } });
  for (const step of definition.then) {
    if (step.do === 'move' && step.state) mayMoveInto(step.state, role);
    // A value no task can hold is refused here, not each time the rule runs.
    if (step.do === 'set') guardTaskFields({ ...step.patch });
    if (step.do === 'file') {
      const target = get<Row>(`SELECT target_project_id FROM templates WHERE id = ?`, step.template)?.target_project_id;
      if (target && !canSeeProject(userId, String(target))) throw forbidden('That template files into a project you cannot open');
    }
  }
}

/** The columns a rule was before definitions, and the only ones that say what it does. */
const FLAT = [
  'trigger_kind', 'trigger_state_id', 'trigger_days', 'trigger_group', 'action_kind', 'action_patch', 'template_id',
  'recipients', 'fan_out', 'exclude_actor', 'link_kind', 'apply_to_generated', 'once',
] as const;

const touches = (values: Record<string, unknown>, fields: readonly string[], existing: Row | undefined): boolean =>
  fields.some((field) => values[field] !== undefined && String(values[field] ?? '') !== String(existing?.[field] ?? ''));

export const ruleRules = {
  entities: ['automation', 'template'],

  guards(entity, id, values, existing, opts) {
    const workspaceId = String(existing?.workspace_id ?? opts.workspaceId);
    const role = roleOf(workspaceId, opts.actorId);
    if (!role || role === 'guest') throw forbidden('Rules are for members of the workspace');

    if (entity === 'template') {
      for (const project of [existing?.project_id, values.project_id, values.target_project_id]) {
        if (project && !canSeeProject(opts.actorId, String(project))) throw forbidden('That project is private');
      }
      if (existing && !existing.project_id && existing.created_by !== opts.actorId && !isWorkspaceAdmin(workspaceId, opts.actorId)) {
        throw forbidden('A template for the whole workspace is changed by whoever wrote it or an administrator');
      }
      return;
    }

    if (existing && !mayEditRule(existing, opts.actorId)) {
      throw forbidden(existing.project_id ? 'That project is private' : 'A rule for the whole workspace is changed by whoever wrote it or an administrator');
    }
    if (opts.op === 'delete') return;
    const says = !existing || touches(values, [...FLAT, 'project_id'], existing);
    if (!says) return;
    if (existing?.definition && touches(values, FLAT, existing)) {
      throw badRequest('This rule was made in a newer version of Kolibri. Update the app to change it.');
    }
    const next = { ...existing, ...values } as Row;
    const definition = definitionOf(next);
    if (!definition) throw badRequest('Unknown kind of rule');
    guardDefinition(workspaceId, (next.project_id as string | null) ?? null, opts.actorId, definition);
  },

  invariants(entity, id, values, existing, forced, opts) {
    if (opts.system) return;
    const stamp = (field: string, value: unknown) => { values[field] = value; forced[field] = value; };
    if (!existing) stamp('created_by', opts.actorId);
    if (entity !== 'automation') return;
    if (!existing || touches(values, [...FLAT, 'project_id'], existing)) {
      stamp('saved_by', opts.actorId);
      stamp('saved_at', Date.now());
      values.saved_role = roleOf(opts.workspaceId, opts.actorId);
    }
    if (Number(values.enabled ?? 0) === 1 && (!existing || !Number(existing.enabled))) {
      stamp('paused_reason', null);
      values.failures = 0;
    }
  },

  effects(entity, row, before, changed, opts) {
    if (entity !== 'automation') return;
    const what = !before ? 'saved'
      : row.deleted_at && !before.deleted_at ? 'deleted'
        : !row.deleted_at && before.deleted_at ? 'restored'
          : touches(changed, [...FLAT, 'project_id', 'definition', 'name'], before) ? 'saved'
            : changed.enabled !== undefined && Number(row.enabled) !== Number(before.enabled) ? (Number(row.enabled) ? 'on' : 'off')
              : null;
    if (!what) return;
    keepVersion(row, what, opts);
    // Switched on without a word about the tasks it already matches: from now
    // on, then. The editor asks, and marks nothing when somebody says "these too".
    if (!opts.system && Number(row.enabled) && !row.deleted_at) {
      const definition = definitionFor(row);
      if (definition) settle(row, definition.when);
    }
  },
} satisfies EntityRule;

const KEPT = ['name', 'project_id', 'enabled', 'definition', 'sort_order', ...FLAT] as const;

/** What the rule said, written down each time it changes. */
function keepVersion(row: Row, what: string, opts: WriteOpts): void {
  const snapshot = Object.fromEntries(KEPT.map((field) => [field, row[field] ?? null]));
  run(
    `INSERT INTO rule_versions (id, workspace_id, rule_id, what, actor_id, via, snapshot, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    uid(), row.workspace_id, row.id, what, opts.actorId, opts.cause?.door ?? null, JSON.stringify(snapshot), Date.now(),
  );
}

export const versionsOf = (ruleId: string): Row[] => all<Row>(
  `SELECT id, what, actor_id, via, snapshot, created_at FROM rule_versions WHERE rule_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100`, ruleId,
).map((row) => ({ ...row, snapshot: JSON.parse(String(row.snapshot)) }));

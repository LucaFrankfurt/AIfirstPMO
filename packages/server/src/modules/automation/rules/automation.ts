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
import { definitionOf, isMissing, needsAdmin, problemsOf, type RuleDefinition, type RuleProblem } from '@kolibri/shared';
import { all, get, run, type Row } from '../../../kernel/platform/db/index.ts';
import { badRequest, forbidden, notFound } from '../../../kernel/platform/http.ts';
import { uid } from '../../../kernel/platform/ids.ts';
import { canSeeProject, isWorkspaceAdmin, withoutMarks, type EntityRule, type WriteOpts } from '../../../kernel/write-path/repo.ts';
import { guardTaskFields, mayMoveInto } from '../../work/rules/work.ts';
import { settle } from '../clock.ts';
import { definitionFor, FLAT, lookAfter, lookAgain } from '../engine.ts';
import { columnIn, firstColumn, isOpen, lookFor, remember } from '../facts.ts';

export const roleOf = (workspaceId: string, userId: string): string | null => (get<Row>(
  `SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND deleted_at IS NULL`, workspaceId, userId,
)?.role as string | undefined) ?? null;

/**
 * The two columns of a rule no device is sent: the role it runs with from now
 * on, and a clean slate for the failures counted under what it said before.
 * Written past the write path, which stores only what an entity declares.
 */
export function onWordOf(ruleId: string, workspaceId: string, userId: string): void {
  run(`UPDATE automations SET saved_role = ?, failures = 0 WHERE id = ?`, roleOf(workspaceId, userId), ruleId);
}

/** Whether this person may change, switch or delete this rule. */
export function mayEditRule(row: Row, userId: string): boolean {
  const role = roleOf(String(row.workspace_id), userId);
  if (!role || role === 'guest') return false;
  if (row.project_id) return canSeeProject(userId, String(row.project_id));
  // Nothing recorded who wrote a rule before now, so an older one is the administrators'.
  return row.created_by === userId || isWorkspaceAdmin(String(row.workspace_id), userId);
}

/**
 * Whether this person may change this template: who can open every project it
 * names. Where it files is part of whose it is, because rewriting its text or
 * its labels is writing into that project. One for the whole workspace is its
 * author's and the administrators', like a rule.
 */
export const mayEditTemplate = (row: Row, userId: string): boolean =>
  [row.project_id, row.target_project_id].every((project) => canSeeProject(userId, project as string | null))
  && (!!row.project_id || row.created_by === userId || isWorkspaceAdmin(String(row.workspace_id), userId));

/**
 * Refuse what a rule may not say, or its author may not have done.
 *
 * Asked again on every save, of whoever saves: a colleague who may not open
 * the project a rule files into cannot take the rule over with it still there.
 */
export function guardDefinition(workspaceId: string, projectId: string | null, userId: string, definition: RuleDefinition): void {
  const role = roleOf(workspaceId, userId);
  if (!role || role === 'guest') throw forbidden('Rules are for members of the workspace');
  // Never the reason: "that project is private" says that there is one.
  if (projectId && !(inWorkspace(projectId, workspaceId) && canSeeProject(userId, projectId))) throw notFound('Project not found');
  const problems = problemsOf(definition, { project: projectId, admin: role === 'owner' || role === 'admin', look: lookFor(workspaceId, userId) });
  if (problems.length) throw Object.assign(badRequest('This rule cannot work as it is'), { details: { problems } });
  for (const step of definition.then) {
    // The column it really is: an id picked in one project stands for its name
    // in this one, where the same name may be for administrators only.
    if (step.do === 'move' && (step.state || step.group)) {
      const home = step.project ?? projectId;
      const column = step.state ? (home && columnIn(home, step.state, definition.names)) || step.state : home && firstColumn(home, step.group!);
      // Of a kind of column in every project there is none to ask yet; the run asks the one it finds.
      if (column) mayMoveInto(column, role);
    }
    // A value no task can hold is refused here, not each time the rule runs.
    if (step.do === 'set') guardTaskFields({ ...step.patch });
    if (step.do === 'file') {
      const target = get<Row>(`SELECT target_project_id FROM templates WHERE id = ?`, step.template)?.target_project_id;
      // Neither where it files nor that there is such a project.
      if (target && (!canSeeProject(userId, String(target)) || (!projectId && !isOpen(target)))) throw badRequest('That template cannot be used in this rule');
    }
  }
}

/** What a rule names that is not there any more. Asked for nobody in particular: who may see it is another question. */
export const missingIn = (rule: Row, definition: RuleDefinition): RuleProblem[] => problemsOf(definition, {
  project: (rule.project_id as string | null) ?? null, admin: true, look: lookFor(String(rule.workspace_id), null),
}).filter(isMissing);

const inWorkspace = (projectId: string, workspaceId: string): boolean =>
  !!get(`SELECT 1 FROM projects WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`, projectId, workspaceId);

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
      if (existing && !mayEditTemplate(existing, opts.actorId)) {
        const theirs = !existing.project_id && existing.created_by !== opts.actorId && !isWorkspaceAdmin(workspaceId, opts.actorId);
        throw forbidden(theirs ? 'A template for the whole workspace is changed by whoever wrote it or an administrator' : 'You may not change this template');
      }
      return;
    }

    if (existing && !mayEditRule(existing, opts.actorId)) {
      throw forbidden(existing.project_id ? 'That project is private' : 'A rule for the whole workspace is changed by whoever wrote it or an administrator');
    }
    if (opts.op === 'delete') return;
    // A boolean has been stored as 1 or 0 by the time a rule sees it. Another number is
    // on to whoever reads it as a truth, and to whoever compares it neither on nor off.
    if (values.enabled !== undefined && values.enabled !== 0 && values.enabled !== 1) throw badRequest('automation.enabled must be true or false');
    // An edit brings a deleted row back, and for a task that is the point. A rule
    // would be back and on, under whoever saved it last, because a phone that was
    // on a train sends the new name it had been given. Bringing one back is
    // saving it: `restoreVersion`.
    if (existing?.deleted_at) throw badRequest('This rule was deleted. Bring it back from “Deleted lately” first.');
    // Switched off because it could not work, or because whoever brought it
    // along may not have it run. Whoever switches it on is asked what they
    // would be asked if they had written it.
    if (existing && Number(values.enabled ?? 0) === 1 && !Number(existing.enabled) && existing.paused_reason && existing.paused_reason !== 'failed') {
      const stored = definitionFor(existing);
      if (stored) guardDefinition(workspaceId, (existing.project_id as string | null) ?? null, opts.actorId, stored);
    }
    const says = !existing || touches(values, [...FLAT, 'project_id'], existing);
    // Switched back on: something it needs may be gone, and that is why it was
    // off. Asked for nobody in particular, since being off changed nothing
    // about who wrote it or what they may do.
    if (!says && existing && Number(values.enabled) === 1 && !Number(existing.enabled)) {
      const definition = definitionFor(existing);
      // What it does with another system it does on an administrator's word, and
      // it is off because one of them switched it off or never had it on.
      if (definition && needsAdmin(definition) && !isWorkspaceAdmin(workspaceId, opts.actorId)) {
        throw forbidden('Only an administrator can switch on a rule that uses another system');
      }
      const missing = definition ? missingIn(existing, definition) : [];
      if (!definition || missing.length) throw Object.assign(badRequest('Something this rule needs has been deleted. Open it and choose something else.'), { details: { problems: missing } });
    }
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
      // What it had written down was for the readers of the project it was in.
      const definition = existing?.definition && values.project_id !== undefined ? definitionFor({ ...existing, ...values } as Row) : null;
      if (definition) values.definition = JSON.stringify(remember(definition, (values.project_id as string | null) ?? null));
    }
    if (Number(values.enabled ?? 0) === 1 && (!existing || !Number(existing.enabled))) {
      // It is theirs then, and runs with their role: that is what was missing.
      if (existing?.paused_reason === 'rights') {
        stamp('saved_by', opts.actorId);
        values.saved_role = roleOf(opts.workspaceId, opts.actorId);
      }
      stamp('paused_reason', null);
    }
    // What a rule that is on could not do is no reason for its being off: somebody has switched it off.
    if (values.enabled === 0 && String(existing?.paused_reason ?? '').startsWith('idle:')) stamp('paused_reason', null);
  },

  effects(entity, row, before, changed, opts) {
    if (entity !== 'automation') return;
    const switched = before && changed.enabled !== undefined && Number(row.enabled) !== Number(before.enabled) ? (Number(row.enabled) ? 'on' : 'off') : null;
    const what = !before ? 'saved'
      : row.deleted_at && !before.deleted_at ? 'deleted'
        : !row.deleted_at && before.deleted_at ? 'restored'
          : touches(changed, [...FLAT, 'project_id', 'definition', 'name'], before) ? 'saved'
            : switched
              // Its place decides which of two rules moves a task, so somebody who moves it has changed what happens.
              ?? (touches(changed, ['sort_order'], before) ? 'moved' : null);
    if (!what) return;
    keepVersion(row, what, opts);
    // A save that switches it as well has done two things, and the second is the one somebody looks for.
    if (what === 'saved' && switched) keepVersion(row, switched, opts);
    // Two columns no client is sent and the registry therefore does not know:
    // written beside the row, because a write that names them drops them.
    if (what === 'saved') run(`UPDATE automations SET saved_role = ? WHERE id = ?`, roleOf(String(row.workspace_id), String(row.saved_by ?? opts.actorId)), row.id);
    if (what !== 'off' && what !== 'deleted' && what !== 'moved') run(`UPDATE automations SET failures = 0 WHERE id = ?`, row.id);
    // Switched on without a word about the tasks it already matches: from now
    // on, then. The editor asks, and marks nothing when somebody says "these too".
    // Not for a new name: that is the same rule, still working through what it was given.
    const from = switched === 'on' || what === 'restored' || !before || touches(changed, FLAT, before);
    if (!opts.system && from && Number(row.enabled) && !row.deleted_at) {
      const definition = definitionFor(row);
      if (definition) settle(row, definition.when);
    }
    if (what === 'on' || what === 'restored') lookAfter(String(row.id), { quiet: true });
  },
} satisfies EntityRule;

/**
 * Somebody is let into a project or a team, a project gets a lead, a connection
 * is switched on: a rule that said it was missing just that is asked at once,
 * so that whoever did what its row asked for sees that this was it. Only what
 * comes, and only rules that say so. What goes is found by the next run or
 * within the hour, and is told to somebody.
 */
export const idleRules = {
  entities: ['project', 'projectMember', 'member', 'teamMember', 'webhook'],
  effects(_entity, row, _before, _changed, opts) {
    if (!row.deleted_at) lookAgain(opts.workspaceId);
  },
} satisfies EntityRule;

const KEPT = ['name', 'project_id', 'enabled', 'paused_reason', 'definition', 'sort_order', ...FLAT] as const;

/** What the rule said, written down each time it changes. */
function keepVersion(row: Row, what: string, opts: WriteOpts): void {
  const snapshot = Object.fromEntries(KEPT.map((field) => [field, row[field] ?? null]));
  run(
    `INSERT INTO rule_versions (id, workspace_id, rule_id, what, actor_id, via, snapshot, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    uid(), row.workspace_id, row.id, what, opts.actorId, opts.cause?.door ?? null, JSON.stringify(snapshot), Date.now(),
  );
}

/** What a version said, as the rule itself is handed out: bringing one back reads the snapshot, and not this. */
function shown(raw: unknown): Row {
  const snapshot = JSON.parse(String(raw)) as Row;
  const definition = typeof snapshot.definition === 'string' ? JSON.parse(snapshot.definition) : snapshot.definition;
  return definition ? { ...snapshot, definition: JSON.stringify(withoutMarks('automation', 'definition', definition)) } : snapshot;
}

/** Without the versions from a project this reader cannot open: a rule that has moved out brings its past with it. */
export const versionsOf = (ruleId: string, readerId: string): Row[] => all<Row>(
  `SELECT id, what, actor_id, via, snapshot, created_at FROM rule_versions WHERE rule_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100`, ruleId,
).map((row): Row => ({ ...row, snapshot: shown(row.snapshot) }))
  .filter(({ snapshot }) => !(snapshot as Row).project_id || canSeeProject(readerId, String((snapshot as Row).project_id)));

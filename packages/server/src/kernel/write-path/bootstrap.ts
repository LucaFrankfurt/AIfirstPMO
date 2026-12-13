import {
  Clock, definitionOf, ENVIRONMENTS, labelApplies, orderKey, orderKeys, RULE_VERSION, sameName,
  type Label, type PageStatusKind, type RuleDefinition, type StateGroup,
} from '@kolibri/shared';
import { all, get, run, tx, type Row } from '../platform/db/index.ts';
import { conflict } from '../platform/http.ts';
import { translatorFor, type ServerKey } from '../i18n/i18n.ts';
import { keyFromName, slugify, uid } from '../platform/ids.ts';
import { canSeeProject, resendUser, writeEntity } from './repo.ts';

/** Server-side clock used for writes that do not originate from a client. */
export const serverClock = new Clock('server');

/**
 * The workflow every new project starts with. The name is a translation key,
 * not a string: the first thing somebody sees in a fresh project should not be
 * in a language their team does not use. They are ordinary rows afterwards.
 */
export const DEFAULT_STATES: { name: ServerKey; group_key: StateGroup; color: string }[] = [
  { name: 'seed.stateBacklog', group_key: 'backlog', color: '#94a3b8' },
  { name: 'seed.stateTodo', group_key: 'unstarted', color: '#64748b' },
  { name: 'seed.stateInProgress', group_key: 'started', color: '#f59e0b' },
  { name: 'seed.stateInReview', group_key: 'started', color: '#8b5cf6' },
  { name: 'seed.stateDone', group_key: 'completed', color: '#10b981' },
  { name: 'seed.stateCancelled', group_key: 'cancelled', color: '#ef4444' },
];

/**
 * The words a project starts with.
 *
 * There were two lists here once: work item types — Task, Bug, Feature — and
 * labels beside them, which in German were the same words. A task showed
 * `✨ Feature` as its type and `Feature` as a label, two fields answering the
 * same question with no way to tell which one anybody was filtering on.
 *
 * That collision is settled by there being one list. Labels won: a label can
 * say everything a type could say, and a type could never say two things at
 * once. Bug and Feature come back here because they were always the useful part
 * of that other list — "Task" did not, because in a task tracker it says
 * nothing.
 *
 * Four, not twelve. A list long enough to need thinking about is a list people
 * pick the first item from; the project settings can add to it.
 */
const DEFAULT_LABELS: { name: ServerKey; color: string }[] = [
  { name: 'seed.labelBug', color: '#ef4444' },
  { name: 'seed.labelFeature', color: '#0ea5e9' },
  { name: 'seed.labelImprovement', color: '#0ea5e9' },
  { name: 'seed.labelDocumentation', color: '#14b8a6' },
];

/**
 * The ladder a workspace starts with for how finished a page is.
 *
 * Translated like `DEFAULT_STATES` and unlike `ENVIRONMENTS`, and the rule is
 * the same one stated below: a state is a word people read, an environment is
 * a word a machine is handed. Nobody passes a page status to a CLI.
 *
 * Three, and the `kind` beside each is what everything downstream reads — the
 * export marker, the tidy screen, the default for a new page — so a workspace
 * may rename or recolour all three, add a fourth, or delete one, and none of
 * that changes what the rest of the product understands.
 */
export const DEFAULT_PAGE_STATUSES: { name: ServerKey; kind: PageStatusKind; color: string }[] = [
  { name: 'seed.pageStatusDraft', kind: 'draft', color: '#94a3b8' },
  { name: 'seed.pageStatusReview', kind: 'review', color: '#f59e0b' },
  { name: 'seed.pageStatusFinal', kind: 'final', color: '#10b981' },
  // Last, below "Final": a page that has been replaced is past finished, not before it.
  { name: 'seed.pageStatusSuperseded', kind: 'superseded', color: '#a1a1aa' },
];

export function seedPageStatuses(workspaceId: string, actorId: string): void {
  const translate = translatorFor(actorId);
  const orders = orderKeys(DEFAULT_PAGE_STATUSES.length);
  DEFAULT_PAGE_STATUSES.forEach((status, index) => {
    writeEntity('pageStatus', uid(), {
      workspace_id: workspaceId,
      name: translate(status.name),
      kind: status.kind,
      color: status.color,
      sort_order: orders[index],
    }, { workspaceId, actorId, hlc: serverClock.now(), system: true });
  });
}

/**
 * The same three, for the workspaces that existed before there were any.
 *
 * Exactly the shape `backfillEnvironments` has, for the reason given there:
 * `installEffects` is the one thing every entry point that can write already
 * calls once. Additive and skippable — a workspace with one status, even a
 * single renamed one, is left alone, because somebody who deleted the rest
 * meant to.
 *
 * What it deliberately does *not* do is write an id into the pages that
 * already exist. They keep `status_id` NULL and `statusOf` reads that as the
 * draft; stamping the whole wiki would have been this feature claiming an
 * editorial decision on behalf of everybody who ever wrote a page.
 */
export function backfillPageStatuses(): void {
  const workspaces = all<Row>(
    `SELECT w.id, w.owner_id FROM workspaces w
      WHERE w.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM page_statuses s WHERE s.workspace_id = w.id)`,
  );
  for (const workspace of workspaces) seedPageStatuses(String(workspace.id), String(workspace.owner_id ?? ''));

  /*
   * The fourth rung, for a ladder written before it existed — once.
   *
   * "Once" is the tombstone: a workspace that has *ever* had a `superseded`
   * row, deleted or not, is left alone, so deleting the rung is an answer that
   * stays given. And only a workspace with a live ladder — one whose every
   * rung was deleted said something this would contradict. Appended after the
   * last rung, which is where `DEFAULT_PAGE_STATUSES` puts it too.
   *
   * A tombstone does not last for ever: emptying the trash, by hand or by the
   * daily retention, deletes the row and leaves a line in `purges` — which
   * says which entity went but not which rung. So a workspace that has purged
   * *any* rung is left alone as well. That can miss a workspace that purged a
   * draft once and never had this rung, which can add it by hand; the other
   * way round, a rung somebody deleted would come back after every emptied
   * trash, measured so in review before this clause existed.
   */
  const ladders = all<Row>(
    `SELECT w.id, w.owner_id FROM workspaces w
      WHERE w.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM page_statuses s WHERE s.workspace_id = w.id AND s.deleted_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM page_statuses s WHERE s.workspace_id = w.id AND s.kind = 'superseded')
        AND NOT EXISTS (SELECT 1 FROM purges p WHERE p.workspace_id = w.id AND p.entity = 'pageStatus')`,
  );
  for (const workspace of ladders) {
    const workspaceId = String(workspace.id);
    const actorId = String(workspace.owner_id ?? '');
    const last = get<Row>(
      `SELECT sort_order FROM page_statuses WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY sort_order DESC LIMIT 1`,
      workspaceId,
    );
    writeEntity('pageStatus', uid(), {
      workspace_id: workspaceId,
      name: translatorFor(actorId)('seed.pageStatusSuperseded'),
      kind: 'superseded',
      color: '#a1a1aa',
      sort_order: orderKey((last?.sort_order as string | null) ?? null, null),
    }, { workspaceId, actorId, hlc: serverClock.now(), system: true });
  }
}

/**
 * The kinds of document a workspace starts with.
 *
 * A short list of the kinds the first real wiki turned out to be made of —
 * concepts, minutes, decisions, guides, runbooks and reports — and only a
 * start: every one is a row to rename, recolour, delete or add to. Translated
 * like the ladder above, for the same reason: these are words people read.
 */
export const DEFAULT_PAGE_TYPES: { name: ServerKey; icon: string; color: string }[] = [
  { name: 'seed.pageTypeConcept', icon: '💡', color: '#6366f1' },
  { name: 'seed.pageTypeMinutes', icon: '📝', color: '#0ea5e9' },
  { name: 'seed.pageTypeDecision', icon: '⚖️', color: '#f59e0b' },
  { name: 'seed.pageTypeGuide', icon: '📘', color: '#10b981' },
  { name: 'seed.pageTypeRunbook', icon: '🛠️', color: '#64748b' },
  { name: 'seed.pageTypeReport', icon: '📊', color: '#8b5cf6' },
];

export function seedPageTypes(workspaceId: string, actorId: string): void {
  const translate = translatorFor(actorId);
  const orders = orderKeys(DEFAULT_PAGE_TYPES.length);
  DEFAULT_PAGE_TYPES.forEach((type, index) => {
    writeEntity('pageType', uid(), {
      workspace_id: workspaceId,
      name: translate(type.name),
      icon: type.icon,
      color: type.color,
      sort_order: orders[index],
    }, { workspaceId, actorId, hlc: serverClock.now(), system: true });
  });
}

/**
 * The same list, for the workspaces that existed before page types did.
 *
 * Asked of every row ever written, tombstones and purges included, for the
 * reason the fourth rung above is: a workspace that deleted every type it was
 * given has answered, and a restart must not ask again. No page is given a type — which
 * kind of document an existing page is, is its author's to say.
 */
export function backfillPageTypes(): void {
  // `purges` for the reason the fourth rung above asks it: an emptied trash
  // removes the tombstones that said "deleted on purpose", and leaves this.
  const workspaces = all<Row>(
    `SELECT w.id, w.owner_id FROM workspaces w
      WHERE w.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM page_types t WHERE t.workspace_id = w.id)
        AND NOT EXISTS (SELECT 1 FROM purges p WHERE p.workspace_id = w.id AND p.entity = 'pageType')`,
  );
  for (const workspace of workspaces) seedPageTypes(String(workspace.id), String(workspace.owner_id ?? ''));
}

/**
 * The environments a workspace starts with, and why they are those four words.
 *
 * `ENVIRONMENTS` is not a new list invented for the vault: the infrastructure
 * register has spelled an environment `production`, `staging`, `development`
 * and `shared` since it was written, and a product where a component sits in
 * `production` while its credential sits in `prod` has taught two words for one
 * thing. One source, seeded into rows a workspace can then rename, delete or
 * add to.
 *
 * Stored untranslated, unlike `DEFAULT_STATES` beside it, and that is
 * deliberate rather than an oversight: a state is a word people read, while an
 * environment is a word a machine is going to be handed — see CAP-6, where a
 * CLI asks for `--env production`. A German workspace whose environment is
 * called `Produktion` is a workspace whose deploy script does not run. The
 * interface translates the four it knows for display; the row keeps the
 * machine word.
 */
export function seedEnvironments(workspaceId: string, actorId: string): void {
  const orders = orderKeys(ENVIRONMENTS.length);
  ENVIRONMENTS.forEach((name, index) => {
    writeEntity('environment', uid(), { workspace_id: workspaceId, name, sort_order: orders[index] }, {
      workspaceId, actorId, hlc: serverClock.now(), system: true,
    });
  });
}

/**
 * The same four, for the workspaces that existed before there were any.
 *
 * Called from `installEffects`, which is the one thing every entry point that
 * can write already calls exactly once — rather than from `db/index.ts`, which
 * may not reach the write path, or from a second hook one of the two entry
 * points would eventually forget.
 *
 * Additive and skippable: a workspace that already has one environment, even a
 * single renamed one, is left alone. Somebody who deleted the lot meant to.
 */
export function backfillEnvironments(): void {
  const workspaces = all<Row>(
    `SELECT w.id, w.owner_id FROM workspaces w
      WHERE w.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM environments e WHERE e.workspace_id = w.id)`,
  );
  for (const workspace of workspaces) seedEnvironments(String(workspace.id), String(workspace.owner_id ?? ''));
}

/**
 * Syncable backfill of `tasks.template_id` from automation history for rows
 * created before `template_id` existed. Runs through `writeEntity` so `seq`
 * advances and already-synced client devices pull the backfilled template link.
 */
export function backfillTaskTemplateIds(): void {
  const rows = all<Row>(`
    SELECT t.id, t.workspace_id, t.created_by, (
      SELECT a.template_id
        FROM automation_runs r
        JOIN automations a ON a.id = r.automation_id
       WHERE r.created_task_id = t.id AND a.template_id IS NOT NULL AND a.template_id != ''
       ORDER BY r.created_at DESC LIMIT 1
    ) AS template_id
      FROM tasks t
     WHERE t.template_id IS NULL
       AND t.deleted_at IS NULL
       AND EXISTS (
         SELECT 1 FROM automation_runs r
           JOIN automations a ON a.id = r.automation_id
          WHERE r.created_task_id = t.id AND a.template_id IS NOT NULL AND a.template_id != ''
       )
  `);
  for (const row of rows) {
    if (!row.template_id) continue;
    writeEntity('task', String(row.id), { template_id: String(row.template_id) }, {
      workspaceId: String(row.workspace_id),
      actorId: String(row.created_by ?? ''),
      hlc: serverClock.now(),
      system: true,
      silent: true,
    });
  }
}

export function createWorkspace(name: string, ownerId: string, slugHint?: string): Row {
  return tx(() => {
    const id = uid();
    let slug = slugify(slugHint || name);
    if (get(`SELECT id FROM workspaces WHERE slug = ?`, slug)) slug = `${slug}-${id.slice(0, 4)}`;
    const now = Date.now();
    run(
      `INSERT INTO workspaces (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      id, name.trim() || 'Workspace', slug, ownerId, now, now,
    );
    addMember(id, ownerId, 'owner');
    seedEnvironments(id, ownerId);
    seedPageStatuses(id, ownerId);
    seedPageTypes(id, ownerId);
    return get<Row>(`SELECT * FROM workspaces WHERE id = ?`, id)!;
  });
}

export function addMember(workspaceId: string, userId: string, role = 'member'): Row {
  const existing = get<Row>(`SELECT * FROM workspace_members WHERE workspace_id = ? AND user_id = ?`, workspaceId, userId);
  if (existing) {
    if (existing.deleted_at || existing.role !== role) {
      writeEntity('member', existing.id, { role }, { workspaceId, actorId: userId, hlc: serverClock.now(), system: true });
      // Coming back is joining again as far as everybody else's cache is concerned.
      if (existing.deleted_at) resendUser(userId);
    }
    return get<Row>(`SELECT * FROM workspace_members WHERE id = ?`, existing.id)!;
  }
  const { row } = writeEntity('member', uid(), { workspace_id: workspaceId, user_id: userId, role }, {
    workspaceId, actorId: userId, hlc: serverClock.now(), system: true,
  });
  resendUser(userId);
  // Every member joins the workspace's public projects so their inbox is useful.
  return row;
}

export interface NewProject {
  name: string;
  key?: string;
  description?: string;
  teamId?: string | null;
  icon?: string;
  color?: string;
  visibility?: 'public' | 'private';
  /** The project this one sits under. Checked, not trusted — see below. */
  parentId?: string | null;
  withDefaults?: boolean;
}

export function createProject(workspaceId: string, actorId: string, input: NewProject): Row {
  return tx(() => {
    const id = uid();
    // Checked here rather than left to `guardReferences`, which only runs on
    // writes that are *not* `system` — and this one is, because it allocates a
    // key and seeds states in the same transaction. A parent in somebody
    // else's workspace would otherwise be written without a word, and so would
    // one this person cannot open.
    const parentId = input.parentId && canSeeProject(actorId, input.parentId)
      ? get<Row>(
        `SELECT id FROM projects WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`,
        input.parentId, workspaceId,
      )?.id ?? null
      : null;
    const key = uniqueKey(workspaceId, input.key || keyFromName(input.name));
    const hlc = () => serverClock.now();
    const { row } = writeEntity('project', id, {
      workspace_id: workspaceId,
      team_id: input.teamId ?? null,
      name: input.name,
      key,
      description: input.description ?? null,
      parent_id: parentId,
      icon: input.icon ?? '🚀',
      color: input.color ?? '#6366f1',
      lead_id: actorId,
      visibility: input.visibility ?? 'public',
      status: 'in_progress',
      sort_order: 'V',
    }, { workspaceId, actorId, hlc: hlc(), system: true });

    writeEntity('projectMember', uid(), { workspace_id: workspaceId, project_id: id, user_id: actorId, role: 'lead' },
      { workspaceId, actorId, hlc: hlc(), system: true });

    if (input.withDefaults !== false) {
      const t = translatorFor(actorId);
      const orders = orderKeys(DEFAULT_STATES.length);
      let firstStateId: string | null = null;
      let reviewStateId: string | null = null;
      DEFAULT_STATES.forEach((state, index) => {
        const stateId = uid();
        if (index === 0) firstStateId = stateId;
        if (state.name === 'seed.stateInReview') reviewStateId = stateId;
        writeEntity('state', stateId, {
          workspace_id: workspaceId, project_id: id, name: t(state.name),
          group_key: state.group_key, color: state.color, sort_order: orders[index],
        }, { workspaceId, actorId, hlc: hlc(), system: true });
      });
      // A label the whole workspace has is offered here already. A copy of it
      // would be the second "Bug" in every menu, which is what merging them ended.
      const shared = all<Row>(`SELECT name, applies_to FROM labels WHERE workspace_id = ? AND project_id IS NULL AND deleted_at IS NULL`, workspaceId)
        .filter((label) => labelApplies(label as unknown as Label, 'task'));
      for (const label of DEFAULT_LABELS) {
        const name = t(label.name);
        if (shared.some((one) => sameName(String(one.name), name))) continue;
        writeEntity('label', uid(), { workspace_id: workspaceId, project_id: id, name, color: label.color },
          { workspaceId, actorId, hlc: hlc(), system: true });
      }
      if (firstStateId) {
        writeEntity('project', id, { default_state_id: firstStateId },
          { workspaceId, actorId, hlc: hlc(), system: true });
      }
      if (reviewStateId) seedReviewRule(workspaceId, get<Row>(`SELECT * FROM projects WHERE id = ?`, id)!, actorId, reviewStateId, t);
    }
    return get<Row>(`SELECT * FROM projects WHERE id = ?`, row.id)!;
  });
}

/**
 * Every project starts able to ask for feedback — by one rule for all of them.
 *
 * There was one per project, each with a template of its own. Ten projects in,
 * changing a word of the checklist was ten edits, and the list of rules was ten
 * lines saying the same thing. So the first project of a workspace brings the
 * rule for the whole workspace, which finds the column by its name in every
 * project that comes after it.
 *
 * Three cases do not get that:
 *
 * - A workspace that has such a rule, or had one and deleted it, has answered.
 *   A new project adds nothing. The same where each project had its own and
 *   none is left: ten rules deleted one by one are a "no" said ten times.
 * - A workspace from before, whose projects each have their own, goes on that
 *   way: a rule for all of them on top would file everything twice. The rules
 *   screen offers its administrators to replace them with one (`same.ts`).
 * - A private project, which a rule for the whole workspace does not reach
 *   unless somebody there lets it in. It keeps a rule of its own.
 */
function seedReviewRule(workspaceId: string, project: Row, actorId: string, stateId: string, t: (key: ServerKey) => string): void {
  const column = t('seed.stateInReview');
  /** A rule that files something when a task enters a column: where it waits, and which templates it files. */
  const filing = (row: Row): { names: Record<string, string>; states: string[]; templates: string[] } | null => {
    const definition = definitionOf(row);
    if (!definition || definition.when.on !== 'entered') return null;
    const templates = definition.then.flatMap((step) => (step.do === 'file' ? [step.template] : []));
    return templates.length ? { names: definition.names ?? {}, states: definition.when.states ?? [], templates } : null;
  };
  // By the name it goes by, which is the one it was saved with: whoever has
  // called that column something else since has changed one project.
  const about = (row: Row): boolean => {
    const rule = filing(row);
    return !!rule && rule.states.some((id) => sameName(
      rule.names[id] ?? (get<Row>(`SELECT name FROM states WHERE id = ?`, id)?.name as string | undefined), column,
    ));
  };
  const known = all<Row>(`SELECT * FROM automations WHERE workspace_id = ?`, workspaceId);
  const rules = known.filter(about);
  const wide = rules.filter((row) => !row.project_id);
  const own = rules.filter((row) => row.project_id && !row.deleted_at && get<Row>(
    `SELECT 1 AS hit FROM projects WHERE id = ? AND visibility = 'public' AND deleted_at IS NULL`, row.project_id,
  ));
  // Deleted for itself, and not along with its project. A rule from before names
  // no column, only the one it waited in, which may be called anything by now:
  // so it is known by the template it files as well.
  const declined = !own.length && known.some((row) => !!row.project_id && !!row.deleted_at
    && (about(row) || !!filing(row)?.templates.some((id) => get<Row>(`SELECT kind FROM templates WHERE id = ?`, id)?.kind === 'feedback'))
    && !!get(
      `SELECT 1 FROM projects WHERE id = ? AND visibility = 'public' AND (deleted_at IS NULL OR deleted_at > ?)`, row.project_id, row.deleted_at,
    ));
  // An emptied trash removes the row that said "deleted on purpose" and leaves
  // this, which says only that some rule went. The other seeds read it the same way.
  const emptied = !rules.length && !!get(`SELECT 1 FROM purges WHERE workspace_id = ? AND entity = 'automation'`, workspaceId);
  if (project.visibility === 'private') {
    const refused = emptied || (wide.length ? !wide.some((row) => !row.deleted_at && Number(row.enabled)) : declined);
    if (!refused) seedFeedbackAutomation(workspaceId, String(project.id), actorId, stateId, t);
    return;
  }
  if (wide.length || emptied || declined) return;
  seedFeedbackAutomation(workspaceId, own.length ? String(project.id) : null, actorId, stateId, t);
}

/**
 * The rule and the template it files.
 *
 * Enabled, because a rule nobody finds is a rule nobody uses — and because it
 * cannot fire until somebody moves a task into review, by which point the
 * project is being worked in. It goes to whoever leads the project and skips
 * the person who did the work, so on a one-person workspace it correctly does
 * nothing and says so in its run log. One switch in Settings turns it off.
 *
 * It is whoever made the project's, like a rule they had written: one nobody
 * is on record for is one an administrator is asked to look over.
 */
export function seedFeedbackAutomation(
  workspaceId: string,
  projectId: string | null,
  actorId: string,
  reviewStateId: string,
  t: (key: ServerKey, vars?: Record<string, string | number>) => string,
): { templateId: string; automationId: string } {
  const opts = () => ({ workspaceId, actorId, hlc: serverClock.now(), system: true });
  const templateId = uid();
  writeEntity('template', templateId, {
    workspace_id: workspaceId,
    project_id: projectId,
    name: t('seed.feedbackTemplate'),
    kind: 'feedback',
    icon: '🔍',
    title: t('seed.feedbackTitle'),
    description: t('seed.feedbackBody'),
    priority: 'medium',
    subtasks: [t('seed.feedbackSub1'), t('seed.feedbackSub2'), t('seed.feedbackSub3')],
    as_subtasks: 0,
    created_by: actorId,
  }, opts());

  const definition: RuleDefinition = {
    v: RULE_VERSION,
    when: { on: 'entered', states: [reviewStateId] },
    // Where a task names its reviewer they are asked already, on the task itself.
    if: [{ reviewer: [''] }],
    then: [{ do: 'file', template: templateId, who: [{ kind: 'lead' }], each: false, link: 'relates_to' }],
    options: { once: false, skip_actor: true, filed: false },
    // For a whole workspace the id stands for this name, in projects that have
    // a column of their own by it — and goes on doing so once this one is gone.
    names: { [reviewStateId]: t('seed.stateInReview') },
  };
  const automationId = uid();
  writeEntity('automation', automationId, {
    workspace_id: workspaceId,
    project_id: projectId,
    name: t('seed.feedbackRule'),
    enabled: 1,
    trigger_kind: 'definition',
    definition,
    created_by: actorId,
    saved_by: actorId,
    saved_at: Date.now(),
  }, opts());

  return { templateId, automationId };
}

function uniqueKey(workspaceId: string, desired: string): string {
  const base = desired.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'PRJ';
  let candidate = base;
  let n = 1;
  while (get(`SELECT id FROM projects WHERE workspace_id = ? AND key = ? AND deleted_at IS NULL`, workspaceId, candidate)) {
    candidate = `${base}${++n}`;
    if (n > 999) throw conflict('Could not allocate a project key');
  }
  return candidate;
}

/**
 * The roadmap over MCP: where each product stands, and the work that is part
 * of it.
 *
 * The same asymmetry the catalogue tools keep: a read answers with what is
 * *derived* — the progress, the next milestone, whether it is late, what sales
 * may do — rather than with the link rows, because an assistant handed nine
 * links and three hundred tasks will count them itself and get a different
 * answer from the screen. `roadmap` in `@kolibri/shared` is the arithmetic, and
 * the screen calls the same function over its mirror.
 *
 * And the same visibility the pull follows, asked through the same rule. A
 * link reaches the caller only if they may see what it points at, and a task
 * counts toward a product only if they may see its project. So an assistant
 * acting for somebody outside a private project gives exactly the answer that
 * person's screen gives — which is the only way "an assistant and the screen
 * agree" can be true for everybody at once.
 */
import {
  filterRoadmap, groupRoadmap, hiddenOf, isProductLinkKind, onRoadmap, PRODUCT_LINK_KINDS, PRODUCT_STAGES, productLinkId,
  readRoadmapView, roadmap, byRoadmap, ROADMAP_GROUPINGS, ROADMAP_HEALTH_ORDER, ROADMAP_KINDS, ROADMAP_LAYOUTS, ROADMAP_SORTS,
  roadmapOverview, sortRoadmap,
  type ProductLinkKind, type Product, type RoadmapItem, type RoadmapEntry, type RoadmapView,
} from '@kolibri/shared';
import { all, get, type Row } from '../../../kernel/platform/db/index.ts';
import { uid } from '../../../kernel/platform/ids.ts';
import { env } from '../../../kernel/platform/env.ts';
import { deleteEntity, serialize, writeEntity } from '../../../kernel/write-path/repo.ts';
import { roadmapWorldOf } from '../../../modules/products/roadmap-world.ts';
import {
  defaultRoadmapViewOf, hideWhatIsDone, roadmapRuleOf, ruleDays, setDefaultRoadmapView, setRoadmapRule,
} from '../../../modules/products/roadmap-rule.ts';
import { todayFor } from '../../../kernel/i18n/i18n.ts';
import {
  findCycle, findModule, findPage, findProduct, findProject, findTask, McpError, productsOf, requireFeature,
  requireWrite, str, type McpCtx, type ToolDef, workspaceOf, writeOpts,
} from '../kit.ts';

/** Why a product is not on the roadmap, in one shape whichever reason it is. */
function hiddenView(product: Product): { reason: string; note: string | null; since: string | null; automatic: boolean } | null {
  const hidden = hiddenOf(product);
  if (hidden) {
    return {
      reason: hidden.reason,
      note: hidden.note,
      since: hidden.since ? new Date(hidden.since).toISOString() : null,
      // The workspace's rule took it off, not a person — see `roadmap-rule.ts`.
      automatic: hidden.auto,
    };
  }
  if (product.status === 'retired') return { reason: 'retired', note: null, since: null, automatic: false };
  if (Number(product.archived)) return { reason: 'archived', note: null, since: null, automatic: false };
  return null;
}

/**
 * The saved views a caller can open: theirs, and the ones shared with the
 * team. Read from the table rather than through `serializeFor`, because a
 * private view of somebody else's is not the caller's to see even as a husk.
 */
function viewsFor(workspaceId: string, userId: string): Row[] {
  return all<Row>(
    `SELECT * FROM roadmap_views WHERE workspace_id = ? AND deleted_at IS NULL AND (shared = 1 OR owner_id = ?)
      ORDER BY sort_order, name`,
    workspaceId, userId,
  );
}

/** One view by id or by name, of those the caller can open; ambiguity is refused by name. */
function findView(workspaceId: string, userId: string, wanted: string): Row {
  const views = viewsFor(workspaceId, userId);
  const byId = views.find((row) => row.id === wanted);
  if (byId) return byId;
  const named = views.filter((row) => String(row.name).toLowerCase() === wanted.trim().toLowerCase());
  if (named.length === 1) return named[0]!;
  if (named.length > 1) throw new McpError(`More than one saved view is called “${wanted}”: ${named.map((row) => row.id).join(', ')} — name one by id`);
  throw new McpError(`No saved roadmap view “${wanted}” that you can open. ${views.length ? `There are: ${views.map((row) => row.name).join(', ')}` : 'There are none yet.'}`);
}

/** A saved view as an answer: what it is, and the view itself as the screen reads it. */
const savedView = (row: Row, defaultId: string | null) => ({
  id: row.id,
  name: row.name,
  shared: Number(row.shared) === 1,
  owner_id: row.owner_id,
  default: row.id === defaultId,
  view: readRoadmapView(row.config),
});

/** One linked thing, as every answer here states it. */
const itemView = (item: RoadmapItem) => ({
  kind: item.kind,
  id: item.id,
  name: item.name,
  start: item.start,
  end: item.end,
  tasks: item.total,
  done: item.done,
  finished: item.finished,
});

/**
 * One product on the roadmap.
 *
 * `percent` is null rather than 0 when nothing is linked, for the reason a
 * price is null rather than zero: "no work done" and "no work to do that you
 * can see" are not the same claim, and a model reading `0` will say the first.
 */
function entryView(entry: RoadmapEntry): Record<string, unknown> {
  const { product, work } = entry;
  return {
    id: product.id,
    name: product.name,
    code: product.code,
    // A topic is on the roadmap without being sold; `offered` says nothing about one.
    kind: product.kind === 'topic' ? 'topic' : 'product',
    offered: product.kind === 'topic' ? null : product.status,
    // Why it is off the roadmap, when it is: a reason somebody chose, or the
    // catalogue's own — retired or archived. Null when it is on it.
    hidden: hiddenView(product),
    stage: entry.stage,
    // When the rung last moved, as the server stamped it; null where nobody knows.
    stage_since: product.stage_changed_at ? new Date(Number(product.stage_changed_at)).toISOString() : null,
    target: entry.target,
    sales: entry.guidance,
    audience: product.audience ?? null,
    limitations: product.limitations ?? null,
    health: entry.health,
    signals: entry.signals,
    work: { ...work, percent: work.total ? Math.round((work.done * 100) / work.total) : null },
    /*
     * The same count over all the linked work, kept by the server, and how
     * much of it the caller cannot see. Two numbers and never which tasks:
     * the trade `sharedWorkOf` records. Null on a product the server has not
     * counted yet, which a boot puts right.
     */
    work_all: entry.shared
      ? { ...entry.shared, percent: entry.shared.total ? Math.round((entry.shared.done * 100) / entry.shared.total) : null }
      : null,
    work_not_visible: entry.hidden,
    next_milestone: entry.next ? itemView(entry.next) : null,
    overdue_milestones: entry.overdue.map(itemView),
    items: entry.items.map(itemView),
    unresolved: entry.unresolved,
    url: product.kind === 'topic' ? `${env.publicUrl}/roadmap/${product.id}` : `${env.publicUrl}/products/${product.id}?tab=roadmap`,
  };
}

/** The piece of work a caller named, found the way every other tool finds one — visibility included. */
function findWork(kind: ProductLinkKind, ref: string, workspaceId: string, ctx: McpCtx): { id: string; name: string } {
  switch (kind) {
    case 'task': {
      const row = findTask(ref, workspaceId, ctx);
      return { id: String(row.id), name: `${row.identifier} ${row.title}` };
    }
    case 'module': {
      const row = findModule(ref, workspaceId, ctx);
      return { id: String(row.id), name: String(row.name) };
    }
    case 'cycle': {
      const row = findCycle(ref, workspaceId, ctx);
      return { id: String(row.id), name: String(row.name) };
    }
    case 'project': {
      const row = findProject(ref, workspaceId, ctx);
      return { id: String(row.id), name: String(row.name) };
    }
    case 'page': {
      const row = findPage(ref, workspaceId, ctx);
      return { id: String(row.id), name: String(row.title) };
    }
  }
}

/** Every piece of the `link` / `unlink` call that is the same. */
function resolveLink(args: Record<string, any>, ctx: McpCtx) {
  const workspaceId = workspaceOf(args, ctx);
  requireWrite(ctx, workspaceId);
  requireFeature(workspaceId, 'products');
  const product = findProduct(String(args.product ?? ''), workspaceId, { topics: true });
  const kind = String(args.kind ?? '');
  if (!isProductLinkKind(kind)) throw new McpError(`kind must be one of: ${PRODUCT_LINK_KINDS.join(', ')}`);
  const ref = str(args.work);
  if (!ref) throw new McpError('Name the work: `work` is required and was not given');
  const work = findWork(kind, ref, workspaceId, ctx);
  return { workspaceId, product, kind, work, id: productLinkId(String(product.id), kind, work.id) };
}

/** The overview's lists a caller may ask for one of. */
const OVERVIEW_LISTS = ['sellable', 'upcoming', 'attention', 'moved'] as const;

export const roadmapTools: ToolDef[] = [
  {
    name: 'product_roadmap',
    title: 'Product roadmap',
    description:
      'Where every product — and every topic, which is on the roadmap without being sold — stands, '
      + 'for sales and delivery at once: its rung on the ladder '
      + `(${PRODUCT_STAGES.join(' → ')}), what sales may do with it (demo, sell), what it is aiming `
      + 'at and by when, who it is for and what it does not do yet, the work linked to it and how much '
      + 'of that is done, the next milestone, and signals where something needs a second look — late, '
      + 'a milestone overdue, or the catalogue offering something delivery says is not ready. '
      + 'What is off the roadmap — taken off as done, out of scope or on hold, retired, or archived — is left '
      + 'out unless include_hidden asks for it; `hidden.automatic` marks the ones the workspace\'s rule took off '
      + '(`hide_available_after_days`: available that long counts as done). Take one off with update_product '
      + 'roadmap_hidden — only its owner or a workspace admin may — and set the rule with set_roadmap_rule. '
      + '`overview` returns one of the roadmap overview\'s lists instead of every product, in that list\'s order: '
      + 'what sales may sell today, targets coming up, what needs a look, or what moved rung lately.',
    readOnly: true,
    schema: {
      type: 'object',
      properties: {
        product: { type: 'string', description: 'One product, by id, name or code. Omit for all of them' },
        stage: { type: 'string', enum: [...PRODUCT_STAGES], description: 'Only products on this rung' },
        include_hidden: {
          type: 'boolean',
          description: 'Also what is off the roadmap: taken off with a reason (done, out of scope, on hold), retired or archived. Each says why in `hidden`',
        },
        include_retired: { type: 'boolean', description: 'The older name of include_hidden' },
        view: {
          type: 'string',
          description: 'A saved roadmap view, by id or name: its filters and its order are applied, and its grouping is given in `groups`',
        },
        overview: {
          type: 'string',
          enum: [...OVERVIEW_LISTS],
          description: 'Only one list of the overview, the one the roadmap screen and the dashboard draw: sellable, upcoming, attention or moved',
        },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireFeature(workspaceId, 'products');
      const one = str(args.product) ? findProduct(String(args.product), workspaceId, { topics: true }) : null;
      if (args.stage !== undefined && !(PRODUCT_STAGES as readonly string[]).includes(String(args.stage))) {
        throw new McpError(`stage must be one of: ${PRODUCT_STAGES.join(', ')}`);
      }
      const today = todayFor(ctx.auth.userId);
      const products = productsOf(workspaceId)
        .map((row) => serialize('product', row) as unknown as Product)
        .filter((product) => (one ? product.id === one.id : args.include_hidden || args.include_retired ? true : onRoadmap(product)));
      const { links, world } = roadmapWorldOf(workspaceId, ctx.auth.userId);
      let entries = roadmap(products, links, world, today)
        .filter((entry) => (args.stage ? entry.stage === args.stage : true))
        .sort(byRoadmap);
      // A saved view narrows and orders the answer the way it does the screen.
      const saved = str(args.view) ? findView(workspaceId, ctx.auth.userId, String(args.view)) : null;
      const view: RoadmapView | null = saved ? readRoadmapView(saved.config) : null;
      if (view) entries = sortRoadmap(filterRoadmap(entries, view.filters, ctx.auth.userId), view.sort);
      const list = str(args.overview);
      if (list && !(OVERVIEW_LISTS as readonly string[]).includes(list)) throw new McpError(`overview must be one of: ${OVERVIEW_LISTS.join(', ')}`);
      // The overview's own reading (`roadmapOverview`), over what is left, so a
      // dashboard tile asked through here comes back as the tile draws it.
      if (list) entries = roadmapOverview(entries, today, Date.now())[list as (typeof OVERVIEW_LISTS)[number]];
      return {
        today,
        ...(saved && view ? {
          view: { id: saved.id, name: saved.name },
          groups: view.groupBy === 'none' ? undefined : groupRoadmap(entries, view.groupBy)
            .map((group) => ({ key: group.key, products: group.entries.map((entry) => entry.product.name) })),
        } : {}),
        stages: PRODUCT_STAGES,
        // The workspace's rule, so an answer that leaves a product out can say
        // it may have been the rule rather than a person. Null is "never".
        hide_available_after_days: roadmapRuleOf(workspaceId).hide_available_after_days,
        products: entries.map(entryView),
        total: entries.length,
      };
    },
  },
  {
    name: 'link_product_work',
    title: 'Link work to a product',
    description:
      'Say that a project, a milestone (module), a cycle, a task or a page is part of a product, so the '
      + 'roadmap counts it. Linking the same thing twice is one link. To say how ready the product is, '
      + 'use `update_product` with `stage`, `target_stage` and `target_date`.',
    schema: {
      type: 'object',
      required: ['product', 'kind', 'work'],
      properties: {
        product: { type: 'string', description: 'Product id, name or code' },
        kind: { type: 'string', enum: [...PRODUCT_LINK_KINDS] },
        work: { type: 'string', description: 'The work: an id, a task identifier such as WEB-12, or a name' },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const { workspaceId, product, kind, work, id } = resolveLink(args, ctx);
      const before = get<Row>(`SELECT deleted_at FROM product_links WHERE id = ?`, id);
      if (before && !before.deleted_at) return { id, product: product.name, kind, work: work.name, already: true };
      writeEntity('productLink', id, {
        product_id: product.id, subject_kind: kind, subject_id: work.id,
      }, writeOpts(workspaceId, ctx));
      return { id, product: product.name, kind, work: work.name, already: false };
    },
  },
  {
    name: 'unlink_product_work',
    title: 'Unlink work from a product',
    description:
      'Take a project, milestone, cycle, task or page off a product\'s roadmap. The work itself is not '
      + 'touched — only the claim that it is part of this product.',
    destructive: true,
    schema: {
      type: 'object',
      required: ['product', 'kind', 'work'],
      properties: {
        product: { type: 'string', description: 'Product id, name or code' },
        kind: { type: 'string', enum: [...PRODUCT_LINK_KINDS] },
        work: { type: 'string', description: 'The work: an id, a task identifier such as WEB-12, or a name' },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const { workspaceId, product, kind, work, id } = resolveLink(args, ctx);
      const before = get<Row>(`SELECT deleted_at FROM product_links WHERE id = ?`, id);
      if (!before || before.deleted_at) throw new McpError(`${work.name} is not linked to ${product.name}`);
      deleteEntity('productLink', id, writeOpts(workspaceId, ctx));
      return { id, product: product.name, kind, work: work.name, unlinked: true };
    },
  },
  {
    name: 'set_roadmap_rule',
    title: 'Set the roadmap rule for what is done',
    description:
      'How long a product or topic has to be available before it leaves the roadmap on its own, as done: '
      + '`hide_available_after_days`, a whole number of days from 1 to 3650, or null for never (the default). '
      + 'Owners and admins of the workspace only. Applied at once — the answer says how many it took off '
      + 'now — and then by the hourly sweep. It never takes off a product whose rung has no known date, or '
      + 'one somebody put back on the same rung; the owner and watchers of each are told. '
      + 'Read the current rule in product_roadmap.',
    // Not `required`, though it is: the kit reads a required null as "not
    // given", and null is the one value that switches the rule off. Asked for
    // in `run` instead.
    schema: {
      type: 'object',
      properties: {
        hide_available_after_days: {
          type: ['integer', 'null'], minimum: 1, maximum: 3650,
          description: 'Days available before it counts as done, or null for never',
        },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      requireFeature(workspaceId, 'products');
      // The same rank the screen and `PATCH /api/workspaces/:id/roadmap-rule`
      // ask for: a timer that takes products off a page everybody reads is
      // only acceptable because somebody who runs the workspace chose it.
      const role = ctx.auth.memberships.get(workspaceId);
      if (role !== 'owner' && role !== 'admin') {
        throw new McpError('Only an owner or admin of the workspace can set the roadmap rule', -32000);
      }
      if (!('hide_available_after_days' in args)) {
        throw new McpError('hide_available_after_days is required — a number of days, or null for never');
      }
      const days = args.hide_available_after_days === null ? null : ruleDays(args.hide_available_after_days);
      if (args.hide_available_after_days !== null && days === null) {
        throw new McpError('hide_available_after_days must be a whole number of days from 1 to 3650, or null for never');
      }
      const rule = setRoadmapRule(workspaceId, { days, by: ctx.auth.userId });
      return { ...rule, hidden_now: days ? hideWhatIsDone(Date.now(), workspaceId) : 0 };
    },
  },
  {
    name: 'list_roadmap_views',
    title: 'Saved roadmap views',
    description:
      'The saved ways of looking at the roadmap the caller can open — their own, and the ones shared with the team — '
      + 'each with its layout, grouping, order, filters and what it shows, and which one is the workspace default '
      + 'everybody opens on. Use one with product_roadmap `view`.',
    readOnly: true,
    schema: { type: 'object', properties: { workspace_id: { type: 'string' } } },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireFeature(workspaceId, 'products');
      const defaultId = defaultRoadmapViewOf(workspaceId);
      return { views: viewsFor(workspaceId, ctx.auth.userId).map((row) => savedView(row, defaultId)) };
    },
  },
  {
    name: 'save_roadmap_view',
    title: 'Save a roadmap view',
    description:
      'Save a way of looking at the roadmap by name, or change one of your own: the layout (cards, timeline, table, '
      + 'overview), how cards are grouped and ordered, and filters — kinds (product, topic), stages, health (late, '
      + 'at_risk, on_track, unassessed), product group ids, owner user ids, mine, attention, words. Only what is given '
      + 'changes; a new view starts from the standard one. `shared` offers it to the whole workspace; `make_default` '
      + '(owners and admins, shared views only) makes it the view everybody opens the roadmap on. Only its owner may '
      + 'change a view.',
    schema: {
      type: 'object',
      properties: {
        view: { type: 'string', description: 'One of your saved views to change, by id or name. Omit to save a new one' },
        name: { type: 'string', description: 'Its name; required for a new view' },
        shared: { type: 'boolean' },
        layout: { type: 'string', enum: [...ROADMAP_LAYOUTS] },
        group_by: { type: 'string', enum: [...ROADMAP_GROUPINGS] },
        sort: { type: 'string', enum: [...ROADMAP_SORTS] },
        filters: {
          type: 'object',
          properties: {
            kinds: { type: 'array', items: { type: 'string', enum: [...ROADMAP_KINDS] } },
            stages: { type: 'array', items: { type: 'string', enum: [...PRODUCT_STAGES, 'unassessed'] } },
            health: { type: 'array', items: { type: 'string', enum: [...ROADMAP_HEALTH_ORDER] } },
            groups: { type: 'array', items: { type: 'string' }, description: 'Product group ids; "" is in no group' },
            owners: { type: 'array', items: { type: 'string' }, description: 'User ids; "" is nobody' },
            mine: { type: 'boolean' },
            attention: { type: 'boolean' },
            query: { type: 'string' },
          },
        },
        make_default: { type: 'boolean', description: 'Make it, or stop it being, the view everybody opens on' },
        workspace_id: { type: 'string' },
      },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      requireFeature(workspaceId, 'products');
      const existing = str(args.view) ? findView(workspaceId, ctx.auth.userId, String(args.view)) : null;
      if (existing && existing.owner_id !== ctx.auth.userId) throw new McpError('Only whoever saved this view can change it');
      if (!existing && !str(args.name)) throw new McpError('A new view needs a name');
      // Asked before anything is written: a refusal after the save would leave
      // a view saved by a call that failed.
      if (args.make_default !== undefined) {
        const role = ctx.auth.memberships.get(workspaceId);
        if (role !== 'owner' && role !== 'admin') throw new McpError('Only an owner or admin chooses the view everybody opens on', -32000);
      }
      const before = existing ? readRoadmapView(existing.config) : readRoadmapView(null);
      // Read through the same function every device reads it with, so what is
      // stored is a view every one of them can draw.
      const config = readRoadmapView({
        ...before,
        ...(args.layout !== undefined ? { layout: args.layout } : {}),
        ...(args.group_by !== undefined ? { groupBy: args.group_by } : {}),
        ...(args.sort !== undefined ? { sort: args.sort } : {}),
        filters: { ...before.filters, ...(args.filters && typeof args.filters === 'object' ? args.filters : {}) },
      });
      const id = existing ? String(existing.id) : uid();
      const { row } = writeEntity('roadmapView', id, {
        ...(existing ? {} : { workspace_id: workspaceId, owner_id: ctx.auth.userId, sort_order: 'V' }),
        ...(str(args.name) ? { name: String(args.name) } : {}),
        ...(args.shared !== undefined ? { shared: args.shared ? 1 : 0 } : existing ? {} : { shared: 0 }),
        config,
      }, writeOpts(workspaceId, ctx));
      if (args.make_default !== undefined) {
        const current = defaultRoadmapViewOf(workspaceId);
        // false only clears the default if it was this view; another stays.
        setDefaultRoadmapView(workspaceId, args.make_default ? id : current === id ? null : current);
      }
      return savedView(row, defaultRoadmapViewOf(workspaceId));
    },
  },
  {
    name: 'delete_roadmap_view',
    title: 'Delete a roadmap view',
    description: 'Delete one of your saved roadmap views, by id or name. An owner or admin may also delete one shared with the team.',
    schema: {
      type: 'object',
      required: ['view'],
      properties: { view: { type: 'string' }, workspace_id: { type: 'string' } },
    },
    run: (args, ctx) => {
      const workspaceId = workspaceOf(args, ctx);
      requireWrite(ctx, workspaceId);
      const view = findView(workspaceId, ctx.auth.userId, String(args.view ?? ''));
      // The write path refuses everybody else (`guardRoadmapView`); this only says so in words.
      deleteEntity('roadmapView', String(view.id), writeOpts(workspaceId, ctx));
      return { id: view.id, name: view.name, deleted: true };
    },
  },
];

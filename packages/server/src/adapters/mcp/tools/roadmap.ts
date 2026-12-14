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
  isProductLinkKind, onRoadmap, PRODUCT_LINK_KINDS, PRODUCT_STAGES, productLinkId, roadmap, byRoadmap,
  type ProductLink, type ProductLinkKind, type Product, type RoadmapItem, type RoadmapEntry, type RoadmapWorld,
} from '@kolibri/shared';
import { all, get, type Row } from '../../../kernel/platform/db/index.ts';
import { env } from '../../../kernel/platform/env.ts';
import { canSeeSubject, deleteEntity, serialize, visibleProjectsSql, writeEntity } from '../../../kernel/write-path/repo.ts';
import { todayFor } from '../../../kernel/i18n/i18n.ts';
import {
  findCycle, findModule, findPage, findProduct, findProject, findTask, McpError, productsOf, requireFeature,
  requireWrite, str, type McpCtx, type ToolDef, workspaceOf, writeOpts,
} from '../kit.ts';

/** `?, ?, ?` for a list, because an `IN ()` with nothing in it is a syntax error, not an empty set. */
const marks = (ids: readonly string[]): string => ids.map(() => '?').join(', ');

/**
 * Everything a roadmap reads, as this caller may see it.
 *
 * Only what the links point at, rather than the whole workspace: a roadmap of
 * five products touches a few milestones and a few hundred tasks, and reading
 * ten thousand tasks to find them is the shape that makes a tool slow on
 * exactly the instance that uses it most.
 *
 * The links are filtered by `canSeeSubject` — the rule the pull and REST ask —
 * and the tasks by their project, because a milestone shared between an open
 * project and a private one is visible while the private half of its work is
 * not. The device has the same two answers for free: it was never sent either.
 */
function roadmapWorldOf(workspaceId: string, userId: string): { links: ProductLink[]; world: RoadmapWorld } {
  const links = all<Row>(`SELECT * FROM product_links WHERE workspace_id = ? AND deleted_at IS NULL`, workspaceId)
    .filter((row) => isProductLinkKind(row.subject_kind)
      && canSeeSubject(userId, row.subject_kind, String(row.subject_id)))
    .map((row) => serialize('productLink', row) as unknown as ProductLink);

  const ids = (kind: ProductLinkKind) => [...new Set(links.filter((link) => link.subject_kind === kind).map((link) => link.subject_id))];
  const live = (table: string, columns: string, wanted: string[]): Row[] => (wanted.length
    ? all<Row>(`SELECT ${columns} FROM ${table} WHERE id IN (${marks(wanted)}) AND deleted_at IS NULL`, ...wanted)
    : []);

  const projectIds = ids('project');
  const moduleIds = ids('module');
  const cycleIds = ids('cycle');
  const taskIds = ids('task');

  const reach: string[] = [];
  const params: string[] = [];
  const under = (column: string, wanted: string[]) => {
    if (!wanted.length) return;
    reach.push(`t.${column} IN (${marks(wanted)})`);
    params.push(...wanted);
  };
  under('id', taskIds);
  under('module_id', moduleIds);
  under('cycle_id', cycleIds);
  under('project_id', projectIds);

  const tasks = reach.length
    ? all<Row>(
      `SELECT t.id, t.title, t.identifier, t.project_id, t.cycle_id, t.module_id, t.start_date, t.due_date,
              s.group_key AS group_key
         FROM tasks t LEFT JOIN states s ON s.id = t.state_id
        WHERE t.workspace_id = ? AND t.deleted_at IS NULL
          AND t.project_id IN (${visibleProjectsSql()})
          AND (${reach.join(' OR ')})`,
      workspaceId, workspaceId, userId, ...params,
    )
    : [];

  return {
    links,
    world: {
      projects: live('projects', 'id, name, start_date, target_date, status', projectIds)
        .map((row) => ({ id: String(row.id), name: String(row.name), start_date: row.start_date, target_date: row.target_date, status: row.status })),
      modules: live('modules', 'id, name, start_date, target_date, status', moduleIds)
        .map((row) => ({ id: String(row.id), name: String(row.name), start_date: row.start_date, target_date: row.target_date, status: row.status })),
      cycles: live('cycles', 'id, name, start_date, end_date', cycleIds)
        .map((row) => ({ id: String(row.id), name: String(row.name), start_date: row.start_date, end_date: row.end_date })),
      pages: live('pages', 'id, title', ids('page'))
        .map((row) => ({ id: String(row.id), title: String(row.title ?? '') })),
      tasks: tasks.map((row) => ({
        id: String(row.id),
        title: String(row.title),
        identifier: row.identifier ? String(row.identifier) : null,
        project_id: String(row.project_id),
        cycle_id: row.cycle_id ? String(row.cycle_id) : null,
        module_id: row.module_id ? String(row.module_id) : null,
        start_date: row.start_date ? String(row.start_date) : null,
        due_date: row.due_date ? String(row.due_date) : null,
        group_key: row.group_key ? String(row.group_key) : null,
      })),
    },
  };
}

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
    stage: entry.stage,
    target: entry.target,
    sales: entry.guidance,
    audience: product.audience ?? null,
    limitations: product.limitations ?? null,
    health: entry.health,
    signals: entry.signals,
    work: { ...work, percent: work.total ? Math.round((work.done * 100) / work.total) : null },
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
      + 'a milestone overdue, or the catalogue offering something delivery says is not ready. Counts only '
      + 'work the caller may see. Retired and archived products are left out unless asked for.',
    readOnly: true,
    schema: {
      type: 'object',
      properties: {
        product: { type: 'string', description: 'One product, by id, name or code. Omit for all of them' },
        stage: { type: 'string', enum: [...PRODUCT_STAGES], description: 'Only products on this rung' },
        include_retired: { type: 'boolean', description: 'Also retired and archived products' },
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
        .filter((product) => (one ? product.id === one.id : args.include_retired ? true : onRoadmap(product)));
      const { links, world } = roadmapWorldOf(workspaceId, ctx.auth.userId);
      const entries = roadmap(products, links, world, today)
        .filter((entry) => (args.stage ? entry.stage === args.stage : true))
        .sort(byRoadmap);
      return { today, stages: PRODUCT_STAGES, products: entries.map(entryView), total: entries.length };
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
];

/**
 * The roadmap's world on the server, and the one count it keeps for everybody.
 *
 * Two readers of the same rows. MCP builds the world *as a caller may see it*,
 * so an assistant answers exactly what that person's screen shows. The write
 * path builds it *for nobody* — every linked task, the private projects
 * included — and keeps two numbers on the product from it: how much work is
 * linked and how much is done. That pair is what lets a salesperson who is not
 * on delivery's private project read the same progress delivery reads, without
 * being handed a single task they could not open.
 *
 * Both go through `roadmap` in `@kolibri/shared`, the function the screen runs,
 * so "a task counted once", "a cycle is over when its last day is" and the
 * rest mean the same in all three places. A second count written here in SQL
 * would be the place the screen and the server came to disagree.
 */
import {
  isProductLinkKind, roadmap,
  type EntityName, type Product, type ProductLink, type ProductLinkKind, type RoadmapWorld,
} from '@kolibri/shared';
import { all, get, type Row } from '../../kernel/platform/db/index.ts';
import {
  canSeeSubject, serialize, visibleProjectsSql, writeEntity, type EntityRule, type WriteOpts,
} from '../../kernel/write-path/repo.ts';
import { serverClock } from '../../kernel/write-path/bootstrap.ts';

/** `?, ?, ?` for a list, because an `IN ()` with nothing in it is a syntax error, not an empty set. */
const marks = (ids: readonly string[]): string => ids.map(() => '?').join(', ');

/**
 * Everything a roadmap reads, as one reader may see it — or, with no reader,
 * all of it.
 *
 * Only what the links point at, rather than the whole workspace: a roadmap of
 * five products touches a few milestones and a few hundred tasks, and reading
 * ten thousand tasks to find them is the shape that makes a tool slow on
 * exactly the instance that uses it most. `products` narrows it further, to
 * the links of the products being counted.
 *
 * With a reader, the links are filtered by `canSeeSubject` — the rule the pull
 * and REST ask — and the tasks by their project, because a module shared
 * between an open project and a private one is visible while the private half
 * of its work is not. The device has the same two answers for free: it was
 * never sent either. Without one (`null`), nothing is filtered, which is only
 * ever used to count, and the count is all that leaves.
 */
export function roadmapWorldOf(
  workspaceId: string, userId: string | null, products?: readonly string[],
): { links: ProductLink[]; world: RoadmapWorld } {
  const scoped = products && products.length
    ? all<Row>(
      `SELECT * FROM product_links WHERE workspace_id = ? AND deleted_at IS NULL AND product_id IN (${marks(products)})`,
      workspaceId, ...products,
    )
    : all<Row>(`SELECT * FROM product_links WHERE workspace_id = ? AND deleted_at IS NULL`, workspaceId);
  const links = scoped
    .filter((row) => isProductLinkKind(row.subject_kind)
      && (userId === null || canSeeSubject(userId, row.subject_kind, String(row.subject_id))))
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

  const visible = userId === null ? '' : `AND t.project_id IN (${visibleProjectsSql()})`;
  const tasks = reach.length
    ? all<Row>(
      `SELECT t.id, t.title, t.identifier, t.project_id, t.cycle_id, t.module_id, t.start_date, t.due_date,
              s.group_key AS group_key
         FROM tasks t LEFT JOIN states s ON s.id = t.state_id
        WHERE t.workspace_id = ? AND t.deleted_at IS NULL
          ${visible}
          AND (${reach.join(' OR ')})`,
      workspaceId, ...(userId === null ? [] : [workspaceId, userId]), ...params,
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

/**
 * Count one product's linked work over everything, and keep the two numbers.
 *
 * Written only when they moved, so a task edited for its title does not send
 * every device a product row. System and silent: the count is the server's to
 * keep (`work_total` is `serverOnly`), and the write that caused it already
 * tells the devices to pull, which brings this row along.
 *
 * The day handed to `roadmap` decides only what is overdue and which cycles
 * are over, and neither is stored — a stored "overdue" is wrong by tomorrow.
 */
export function recountWork(productId: string, opts: Pick<WriteOpts, 'workspaceId' | 'actorId' | 'hlc'>): void {
  const row = get<Row>(`SELECT * FROM products WHERE id = ?`, productId);
  if (!row || row.deleted_at) return;
  const product = serialize('product', row) as unknown as Product;
  const { links, world } = roadmapWorldOf(String(row.workspace_id), null, [productId]);
  const [entry] = roadmap([product], links, world, new Date().toISOString().slice(0, 10));
  if (!entry) return;
  const { total, done } = entry.work;
  if (Number(row.work_total) === total && Number(row.work_done) === done) return;
  writeEntity('product', productId, { work_total: total, work_done: done }, {
    workspaceId: String(row.workspace_id), actorId: opts.actorId, hlc: opts.hlc, system: true, silent: true,
  });
}

/** The products with a live link to any of these, by kind and id. */
function linkedTo(pairs: readonly [ProductLinkKind, unknown][]): string[] {
  const wanted = pairs.filter(([, id]) => typeof id === 'string' && id);
  if (!wanted.length) return [];
  return all<Row>(
    `SELECT DISTINCT product_id FROM product_links
      WHERE deleted_at IS NULL AND (${wanted.map(() => '(subject_kind = ? AND subject_id = ?)').join(' OR ')})`,
    ...wanted.flatMap(([kind, id]) => [kind, String(id)]),
  ).map((link) => String(link.product_id));
}

/** The fields of a task that move it in or out of a product's count, or change whether it is done. */
const TASK_COUNTED = ['state_id', 'module_id', 'cycle_id', 'project_id', 'deleted_at'];

/**
 * Which products a write may have moved the count of.
 *
 * A task is asked about both where it is and where it was: moved from one
 * module to another, it leaves one product's count and joins another's. A
 * module, a cycle or a project only when it goes to the trash or comes back —
 * a deleted module is not part of anything, and its tasks stop counting
 * through it. A state only when its group changes, which turns every task in
 * it done or undone at once; that is rare, and recounting every linked product
 * in the workspace is cheaper to get right than finding the few.
 */
function touched(entity: EntityName, row: Row, before: Row | undefined, changed: Record<string, unknown>): string[] {
  switch (entity) {
    case 'productLink':
      return [String(row.product_id)];
    case 'task': {
      if (before && !TASK_COUNTED.some((field) => changed[field] !== undefined)) return [];
      return linkedTo([
        ['task', row.id],
        ['module', row.module_id], ['module', before?.module_id],
        ['cycle', row.cycle_id], ['cycle', before?.cycle_id],
        ['project', row.project_id], ['project', before?.project_id],
      ]);
    }
    case 'module':
    case 'cycle':
    case 'project':
      if (!before || !!row.deleted_at === !!before.deleted_at) return [];
      return linkedTo([[entity, row.id]]);
    case 'state':
      if (!before || changed.group_key === undefined || before.group_key === row.group_key) return [];
      return all<Row>(
        `SELECT DISTINCT product_id FROM product_links WHERE workspace_id = ? AND deleted_at IS NULL`,
        row.workspace_id,
      ).map((link) => String(link.product_id));
    default:
      return [];
  }
}

/**
 * Keep each product's shared work count as the work changes.
 *
 * Registered beside the catalogue's own rules and listening to other modules'
 * entities, which a rule may do. **Never fatal**, for the reason the
 * notifications are not: this runs inside the write's own transaction, and
 * losing somebody's closed task because a product's count could not be kept
 * is the worse half by a distance. A count that missed is put right by the
 * next write that touches it, and at every boot by `backfillWorkCounts`.
 */
export const workCountRules = {
  entities: ['task', 'module', 'cycle', 'project', 'state', 'productLink'],
  effects(entity, row, before, changed, opts) {
    try {
      for (const productId of new Set(touched(entity, row, before, changed))) recountWork(productId, opts);
    } catch (error) {
      console.error('[roadmap] could not keep a product’s work count', error);
    }
  },
} satisfies EntityRule;

/**
 * Count every product that has links, once, at boot.
 *
 * For the products linked before the server kept a count — and as the safety
 * net the rule above leans on. It writes only what moved, so a boot on an
 * instance whose counts are right writes nothing.
 */
export function backfillWorkCounts(): void {
  const linked = all<Row>(
    `SELECT DISTINCT l.product_id, p.workspace_id FROM product_links l JOIN products p ON p.id = l.product_id
      WHERE l.deleted_at IS NULL AND p.deleted_at IS NULL`,
  );
  for (const row of linked) {
    recountWork(String(row.product_id), {
      workspaceId: String(row.workspace_id), actorId: 'system', hlc: serverClock.now(),
    });
  }
}

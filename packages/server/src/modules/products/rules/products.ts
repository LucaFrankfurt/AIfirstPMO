/**
 * The rules the catalogue's ten tables live by, and the roadmap's saved views.
 *
 * Shaped like `budgets.ts` and for the same reasons — a write path that knew
 * what a price kind was would be a write path that knows about selling — and
 * with one rule the budget does not need: a package may not contain itself.
 *
 * Everything here that can be a *correction* is one, applied through `forced`
 * so the client learns what was changed. These writes arrive in sync batches
 * from devices that have been away, and a price with a `kind` somebody's old
 * build spelled differently should not take twenty other rows down with it.
 * The one thing that is a refusal instead is the cycle, because there is no
 * correction for it that is not a guess at what somebody meant.
 */

import {
  capabilityName, COST_BASIS, COST_CATEGORIES, COST_RECURRENCES, ENTITIES, type EntityName, isProductLinkKind,
  isProductStage, PRICE_KINDS, PRODUCT_KINDS, PRODUCT_STATUS, PROMOTION_KINDS, PROMOTION_STATUS, readRoadmapView, RENEWALS,
  ROADMAP_HIDE_REASONS,
} from '@kolibri/shared';
import { all, get, type Row } from '../../../kernel/platform/db/index.ts';
import { badRequest, forbidden, HttpError } from '../../../kernel/platform/http.ts';
import { canSeeSubject, type EntityRule, isWorkspaceAdmin, writeEntity, type WriteOpts } from '../../../kernel/write-path/repo.ts';

/** The ten tables the catalogue is made of, and the roadmap's saved views beside them. */
const PRODUCT_ENTITIES = new Set<EntityName>([
  'product', 'productGroup', 'productPrice', 'productCost', 'productContributor',
  'productCapability', 'productPart', 'promotion', 'productScenario', 'productLink', 'roadmapView',
]);

/** The rows that hang off one product and die with it. */
const PRODUCT_CHILDREN = [
  ['productPrice', 'product_prices'],
  ['productCost', 'product_costs'],
  ['productContributor', 'product_contributors'],
  ['productPart', 'product_parts'],
  // The links, and only the links: the work they point at is not the
  // product's to delete. A product that goes takes the claim "this task is
  // part of it" with it, and leaves the task exactly where it was.
  ['productLink', 'product_links'],
] as const;

/** Basis points, and nothing anywhere stores a proportion any other way. */
const FULL_BPS = 10_000;

function applyProductInvariants(
  entity: EntityName, values: Record<string, unknown>, existing: Row | undefined, forced: Record<string, unknown>,
  opts: WriteOpts,
): void {
  const settle = (field: string, value: unknown) => { values[field] = value; forced[field] = value; };

  /** Snap to one of a fixed list, or to its default. See the enums in `types.ts`. */
  const oneOf = <T extends string>(field: string, allowed: readonly T[], fallback: T): void => {
    if (values[field] === undefined) return;
    const value = String(values[field] ?? '');
    if (!(allowed as readonly string[]).includes(value)) settle(field, fallback);
  };
  /**
   * A whole number, clamped.
   *
   * The same reasoning `whole` in `budgets.ts` gives — a value that is not a
   * number at all becomes the floor rather than `NaN`, which SQLite stores as
   * NULL and every later `SUM` silently skips — plus a ceiling, because these
   * are counts and proportions rather than money: a churn of 40 000 basis
   * points is four hundred per cent a month, and there is no reading of that.
   */
  const bounded = (field: string, min: number, max: number, fallback: number): void => {
    if (values[field] === undefined) return;
    if (values[field] === null && min <= 0) return;
    const value = Math.round(Number(values[field]));
    if (!Number.isFinite(value)) settle(field, fallback);
    else if (value < min || value > max) settle(field, Math.min(Math.max(value, min), max));
    else if (value !== values[field]) settle(field, value);
  };
  /** An amount is a whole number of minor units. Negative is allowed: a credit is real. */
  const money = (field: string): void => {
    if (values[field] === undefined) return;
    const value = Math.round(Number(values[field]));
    if (!Number.isFinite(value)) settle(field, 0);
    else if (value !== values[field]) settle(field, value);
  };
  /** A JSON array of ids, from whatever arrived. Anything else is an empty list. */
  const ids = (field: string): void => {
    if (values[field] === undefined) return;
    let parsed: unknown = values[field];
    if (typeof parsed === 'string') { try { parsed = JSON.parse(parsed); } catch { parsed = []; } }
    const clean = Array.isArray(parsed) ? [...new Set(parsed.filter((row): row is string => typeof row === 'string'))] : [];
    const encoded = JSON.stringify(clean);
    if (encoded !== values[field]) settle(field, encoded);
  };
  /** ISO 4217: three letters, upper case, or the default. As `budgets.ts` does it. */
  const currency = (field: string): void => {
    if (typeof values[field] !== 'string') return;
    const code = (values[field] as string).trim().toUpperCase();
    settle(field, /^[A-Z]{3}$/.test(code) ? code : 'EUR');
  };

  if (entity === 'product') {
    oneOf('kind', PRODUCT_KINDS, 'single');
    oneOf('status', PRODUCT_STATUS, 'draft');
    oneOf('renewal', RENEWALS, 'none');
    currency('currency');
    money('acquisition_cost');
    bounded('scope_amount', 0, 1_000_000, 0);
    // Null is "no ceiling" and has to survive; zero would read as a product
    // that can sell nothing, which is not what an empty field means.
    if (values.capacity !== undefined && values.capacity !== null) bounded('capacity', 1, 1_000_000, 1);
    bounded('term_months', 0, 600, 0);
    bounded('churn_bps', 0, FULL_BPS, 0);
    ids('capabilities');
    /*
     * The roadmap's rungs. A word that is not on the ladder becomes *not
     * assessed* rather than the nearest rung: an older build that meets a rung
     * a newer one added has no honest way to place it, and null is the one
     * answer that does not claim anything.
     */
    for (const field of ['stage', 'target_stage']) {
      if (values[field] !== undefined && values[field] !== null && !isProductStage(values[field])) settle(field, null);
    }
    // A day or nothing. Anything else would sort as text against an ISO day and
    // make a product late, or never late, depending on the first character.
    if (values.target_date !== undefined && values.target_date !== null
      && !(typeof values.target_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(values.target_date))) {
      settle('target_date', null);
    }
    // An empty box is "nothing said", the way every other optional text here is.
    for (const field of ['audience', 'limitations']) {
      if (typeof values[field] === 'string' && !(values[field] as string).trim()) settle(field, null);
    }
    ids('watchers');
    /*
     * When the rung moved, stamped here and never taken from a client.
     *
     * "Pilot since when" is the first thing sales asks after "is it a pilot",
     * and the card should answer it offline, without reading the activity
     * trail for every product on the screen. A client clock cannot be the one
     * that says it — a phone a week fast would make every pilot older — so
     * this is the server's, like `edited_at` on a comment.
     */
    if (values.stage !== undefined && (values.stage ?? null) !== (existing?.stage ?? null)) {
      settle('stage_changed_at', Date.now());
    }
    /*
     * Off the roadmap, and why. A word that is not a reason becomes `other`
     * rather than "on the roadmap": a product somebody took off must not come
     * back because an older build did not know the word they chose. An empty
     * one is "on the roadmap", which is what clearing the select means.
     *
     * Coming back clears the note and the stamp: the note explained why it was
     * off, and a product on the roadmap carrying "replaced by the new module"
     * reads as a contradiction. The trail keeps what it said. It also stamps
     * `roadmap_shown_at`, which is how the workspace's rule knows somebody
     * disagreed with it (`dueForAutoHide`).
     *
     * `roadmap_hidden_auto` is the rule's mark, and only a system write sets
     * it. A person who touches the reason afterwards has made it theirs, so any
     * write of theirs clears it — the screen then stops saying "automatically"
     * about a decision somebody has since taken.
     */
    if (values.roadmap_hidden !== undefined) {
      const reason = hideReason(values.roadmap_hidden);
      if (reason !== values.roadmap_hidden) settle('roadmap_hidden', reason);
      const was = existing?.roadmap_hidden ?? null;
      if (reason && !was) settle('roadmap_hidden_at', Date.now());
      if (!reason && was) {
        settle('roadmap_hidden_at', null);
        settle('roadmap_hidden_note', null);
        settle('roadmap_shown_at', Date.now());
      }
      if (!opts.system && Number(existing?.roadmap_hidden_auto ?? 0)) settle('roadmap_hidden_auto', 0);
      if (!reason && Number(existing?.roadmap_hidden_auto ?? 0)) settle('roadmap_hidden_auto', 0);
    }
    if (typeof values.roadmap_hidden_note === 'string' && !(values.roadmap_hidden_note as string).trim()) {
      settle('roadmap_hidden_note', null);
    }
  }

  if (entity === 'productPrice') {
    oneOf('kind', PRICE_KINDS, 'list');
    oneOf('recurrence', COST_RECURRENCES, 'once');
    money('amount');
    bounded('min_quantity', 1, 1_000_000, 1);
    // A window that runs backwards is a window nothing falls inside, so a price
    // entered the wrong way round would simply never apply and never say why.
    if (typeof values.valid_from === 'string' && typeof values.valid_to === 'string'
      && values.valid_from > values.valid_to) {
      const from = values.valid_from;
      settle('valid_from', values.valid_to);
      settle('valid_to', from);
    }
  }

  if (entity === 'productCost') {
    oneOf('category', COST_CATEGORIES, 'other');
    oneOf('basis', COST_BASIS, 'unit');
    money('amount');
  }

  if (entity === 'productContributor') {
    oneOf('fee_basis', COST_BASIS, 'delivery');
    money('fee');
  }

  if (entity === 'productPart') bounded('quantity', 1, 1_000_000, 1);

  /*
   * A link is the three fields that name it, and they do not change.
   *
   * Its id is derived from them (`productLinkId`), so a row whose subject moved
   * would be a row whose id names something it no longer points at — and the
   * next device to link that something would compute the old id, resurrect it,
   * and point it back. Re-pointing a link is unlinking one and linking another;
   * an edit that tries is put back, and told so.
   */
  if (entity === 'productLink' && existing) {
    for (const field of ['product_id', 'subject_kind', 'subject_id']) {
      if (values[field] !== undefined && values[field] !== existing[field]) settle(field, existing[field]);
    }
  }

  /*
   * A capability's name is text, not markup.
   *
   * `capabilityName` says what this cost: a name that arrived HTML-escaped sat
   * in the vocabulary beside the same name unescaped, indistinguishable on
   * screen and not equal to any comparison. Corrected here rather than in the
   * tool that happened to catch it, so that REST, MCP, an import and a sync
   * batch all store the one spelling — and `forced` tells the client what was
   * changed rather than leaving it to wonder.
   */
  if (entity === 'productCapability' && typeof values.name === 'string') {
    const clean = capabilityName(values.name);
    if (clean !== values.name) settle('name', clean);
  }

  if (entity === 'promotion') {
    oneOf('kind', PROMOTION_KINDS, 'percent');
    oneOf('status', PROMOTION_STATUS, 'draft');
    currency('currency');
    money('spend');
    bounded('uplift_bps', -FULL_BPS, 100 * FULL_BPS, 0);
    ids('products');
    ids('groups');
    /*
     * A percentage is basis points and cannot exceed the whole; an amount and a
     * price are money and can be anything a currency can. Clamping all three
     * would turn "€45 000 for the year" into 100%, which is how a campaign
     * quietly becomes free.
     */
    if (values.kind === 'percent') bounded('value', 0, FULL_BPS, 0);
    else money('value');
    if (typeof values.starts_on === 'string' && typeof values.ends_on === 'string'
      && values.starts_on > values.ends_on) {
      const from = values.starts_on;
      settle('starts_on', values.ends_on);
      settle('ends_on', from);
    }
  }

  if (entity === 'productScenario' && values.assumptions !== undefined) {
    /*
     * Stored as it arrived once it is an object at all, rather than settled
     * here against `DEFAULT_ASSUMPTIONS`. `assumptionsOf` clamps every field on
     * the way *out*, on both sides, so writing the settled shape in would mean
     * two places that decide what a missing `months` is — and the one that runs
     * on a three-week-old client would be the older of the two.
     */
    let parsed: unknown = values.assumptions;
    if (typeof parsed === 'string') { try { parsed = JSON.parse(parsed); } catch { parsed = {}; } }
    const clean = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    const encoded = JSON.stringify(clean);
    if (encoded !== values.assumptions) settle('assumptions', encoded);
  }
}

/** A child follows its product's workspace, the way a budget line follows its budget's. */
function followProductWorkspace(values: Record<string, unknown>, existing: Row | undefined): void {
  const productId = (values.product_id ?? existing?.product_id) as string | undefined;
  if (!productId) return;
  const product = get<Row>(`SELECT workspace_id FROM products WHERE id = ?`, productId);
  if (product) values.workspace_id = product.workspace_id;
}

/**
 * A package may not contain itself, at any depth.
 *
 * The one rule here that refuses rather than corrects, because every correction
 * available is a guess: dropping the part silently loses what somebody meant,
 * and keeping it means `bundleValue` walks a ring until the stack gives out —
 * on the server, inside the write transaction, on a row a client will retry.
 *
 * Walks upward from the proposed container rather than downward from the part,
 * which is the cheaper half: a package has a handful of parents and may have
 * many descendants. Depth is capped as well as visited-tracked, because the
 * only thing worse than a cycle here is a cycle this loop does not detect.
 */
function refuseCycle(values: Record<string, unknown>, existing: Row | undefined): void {
  const container = (values.product_id ?? existing?.product_id) as string | undefined;
  const part = (values.part_id ?? existing?.part_id) as string | undefined;
  if (!container || !part) return;
  if (container === part) throw new HttpError(422, 'A package cannot contain itself');

  const seen = new Set<string>([container]);
  let frontier = [container];
  for (let depth = 0; depth < 32 && frontier.length; depth++) {
    const placeholders = frontier.map(() => '?').join(',');
    const parents = all<Row>(
      `SELECT product_id FROM product_parts WHERE part_id IN (${placeholders}) AND deleted_at IS NULL`,
      ...frontier,
    ).map((row) => String(row.product_id));
    if (parents.includes(part)) throw new HttpError(422, 'That would put a package inside itself');
    frontier = parents.filter((id) => !seen.has(id));
    for (const id of frontier) seen.add(id);
  }
}

/**
 * A topic has no commercial half, and a product with one is not a topic.
 *
 * A roadmap topic is a row of `products` that is not sold (see
 * `CATALOGUE_KINDS`), and the catalogue leaves it out of every figure. So a
 * price, a cost, a person or a part on one would be a commercial half that no
 * screen shows and no total counts — written, synced, and invisible, which is
 * the one outcome worse than a refusal. Refused rather than corrected, because
 * there is nothing to correct it *to*: the honest move is to turn the topic
 * into a product first, and the message says so.
 *
 * The other direction is the undo of a conversion, and it is allowed exactly
 * while it loses nothing: a product with no prices, costs, people, parts or
 * scenarios, in no package and named by no campaign, can go back to being a
 * topic. One with any of those
 * cannot, because the catalogue would drop them from every figure without a
 * word.
 *
 * Taking a row away is always allowed — it removes a commercial half, which is
 * the direction this rule is for.
 */
function guardTopic(entity: EntityName, values: Record<string, unknown>, existing: Row | undefined): void {
  if (values.deleted_at) return;
  const topic = (id: unknown): boolean =>
    !!id && get<Row>(`SELECT kind FROM products WHERE id = ?`, String(id))?.kind === 'topic';

  if (entity === 'product') {
    if (values.kind !== 'topic' || !existing || existing.kind === 'topic') return;
    const id = String(existing.id);
    const live = (table: string, column = 'product_id') =>
      !!get(`SELECT 1 FROM ${table} WHERE ${column} = ? AND deleted_at IS NULL`, id);
    const held = [
      live('product_prices') && 'prices',
      live('product_costs') && 'costs',
      live('product_contributors') && 'people',
      live('product_parts') && 'parts',
      live('product_parts', 'part_id') && 'a place in a package',
      live('product_scenarios') && 'scenarios',
      !!get(`SELECT 1 FROM promotions p, json_each(p.products) j
              WHERE j.value = ? AND p.deleted_at IS NULL`, id) && 'a campaign',
    ].filter(Boolean);
    if (held.length) {
      throw new HttpError(422, `${String(existing.name)} has ${held.join(', ')}, so it stays a product — a topic is not in the catalogue and those would vanish from every figure`);
    }
    return;
  }
  if (entity === 'productPrice' || entity === 'productCost' || entity === 'productContributor') {
    if (topic(values.product_id ?? existing?.product_id)) {
      throw new HttpError(422, 'A topic is not sold, so it has no prices, costs or people — turn it into a product first');
    }
    return;
  }
  if (entity === 'productPart') {
    if (topic(values.product_id ?? existing?.product_id) || topic(values.part_id ?? existing?.part_id)) {
      throw new HttpError(422, 'A topic is not sold, so it is not a package and is in none — turn it into a product first');
    }
  }
}

/**
 * A saved roadmap view, kept to the shape every device can read.
 *
 * `config` is stored as `readRoadmapView` reads it — unknown words dropped,
 * missing ones the default — so the row on the server is never a view some
 * device cannot draw. The owner is whoever made it and stays so: a view that
 * could be handed to somebody else could be handed to somebody who never asked
 * for it.
 */
function applyRoadmapViewInvariants(values: Record<string, unknown>, existing: Row | undefined, forced: Record<string, unknown>): void {
  const settle = (field: string, value: unknown) => { values[field] = value; forced[field] = value; };
  if (values.config !== undefined) {
    const config = JSON.stringify(readRoadmapView(values.config));
    if (config !== values.config) settle('config', config);
  }
  if (values.name !== undefined) {
    const name = String(values.name ?? '').trim().slice(0, 120) || 'Untitled view';
    if (name !== values.name) settle('name', name);
  }
  if (values.shared !== undefined) {
    const shared = Number(values.shared) ? 1 : 0;
    if (shared !== values.shared) settle('shared', shared);
  }
  if (existing && values.owner_id !== undefined && values.owner_id !== existing.owner_id) settle('owner_id', existing.owner_id);
}

/**
 * Only its owner changes a saved view; a shared one may also be deleted by
 * whoever runs the workspace, who is the person asked to tidy a menu everybody
 * reads. A private view is its owner's alone, even to delete — it reaches the
 * other devices only because a view is a set of filters, not data, and the
 * menu is what keeps it private (see the registry).
 */
function guardRoadmapView(values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts): void {
  if (!existing) return;
  if (existing.owner_id === opts.actorId) return;
  if (values.deleted_at && Number(existing.shared) && isWorkspaceAdmin(opts.workspaceId, opts.actorId)) return;
  throw forbidden('Only whoever saved this view can change it');
}

/**
 * A reason off the roadmap, as it will be stored: null for "on it", `other`
 * for a word this build does not know. One spelling for the invariant that
 * stores it and the guard that asks whether it changed — two would come to
 * disagree about whether `" done "` is a change.
 */
function hideReason(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  return !raw ? null : (ROADMAP_HIDE_REASONS as readonly string[]).includes(raw) ? raw : 'other';
}

/**
 * Who may take a product off the roadmap, or put it back: whoever answers for
 * it, and whoever runs the workspace.
 *
 * Not every member, which is what it was first. The roadmap is the page sales
 * and delivery agree on, and a product vanishing from it is a statement about
 * the product — "done", "out of scope" — that its owner should be the one to
 * make. Changing its rung stays open to every member, because that is
 * reporting what happened; this is deciding what the roadmap is about.
 *
 * Asked only when the reason or the note *changes*: a device that sends the
 * whole row back with the same values has decided nothing. A product without
 * an owner is the admins' to take off, which is what "nobody answers for it"
 * comes to. A new product is its creator's unless the write names another
 * owner, the default `productRules` applies after this runs.
 *
 * The workspace's own rule writes as the system and is not asked: a person
 * who runs the workspace switched it on, which is the permission.
 */
function guardRoadmapHide(values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts): void {
  const reasonMoves = values.roadmap_hidden !== undefined
    && hideReason(values.roadmap_hidden) !== hideReason(existing?.roadmap_hidden);
  const noteMoves = values.roadmap_hidden_note !== undefined
    && (String(values.roadmap_hidden_note ?? '').trim() || null) !== (existing?.roadmap_hidden_note ?? null);
  if (!reasonMoves && !noteMoves) return;
  const owner = existing ? existing.owner_id : (values.owner_id ?? opts.actorId);
  if (owner && owner === opts.actorId) return;
  if (isWorkspaceAdmin(opts.workspaceId, opts.actorId)) return;
  // Its own code, so a device that made the change offline can say this in the
  // reader's language when the push comes back refused (`refusalText`).
  throw new HttpError(403, 'Only the product’s owner or a workspace admin can take it off the roadmap or put it back', 'roadmap_hide_forbidden');
}

/**
 * You cannot claim for a product what you cannot open.
 *
 * The attachment's rule (`guardAttachmentWrite` in `work.ts`), for the same
 * three doors — REST, a sync push from a phone that was away, MCP — and for
 * the same two questions, because the second does not imply the first:
 *
 * - **In this workspace.** A product is the whole workspace's, so somebody in
 *   two workspaces could otherwise link a task in one to a product in the
 *   other. Nobody would see that row — the pull scopes the subject to the
 *   workspace — which is the reason to refuse it rather than shrug: a link no
 *   reader can resolve looks exactly like the link having failed.
 * - **Visible to whoever writes it.** A member who is not on a private project
 *   cannot file its milestones under a product, where the people who *can* see
 *   it would read the claim as somebody's who knew.
 *
 * An unknown kind is refused by name. A row this build cannot resolve is
 * invisible to every reader, which looks like nothing having happened.
 *
 * Taking a link away asks the same question, with one exception: a subject
 * that no longer exists at all has nothing left to protect, and refusing
 * would leave a link nobody could ever remove.
 */
function guardLink(values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts): void {
  // The row as it will be stored. Guards run before the invariants, and for a
  // link that exists the invariants put its three names back — so asking about
  // the subject a patch *offered* would be asking about one it will not have.
  const named = (field: string): unknown => (existing ? existing[field] : values[field]);
  const kind = named('subject_kind');
  if (!isProductLinkKind(kind)) throw badRequest(`${String(kind)} is not something a product can be linked to`);
  const subjectId = String(named('subject_id') ?? '');
  const productId = String(named('product_id') ?? '');
  const subject = subjectId
    ? get<Row>(`SELECT workspace_id FROM ${ENTITIES[kind].table} WHERE id = ?`, subjectId)
    : undefined;
  if (values.deleted_at && existing) {
    if (subject && !canSeeSubject(opts.actorId, kind, subjectId)) throw forbidden(`That ${kind} is not yours`);
    return;
  }
  const product = get<Row>(`SELECT workspace_id FROM products WHERE id = ?`, productId);
  if (!product || product.workspace_id !== opts.workspaceId) {
    throw badRequest(`There is no product ${productId} in this workspace`);
  }
  if (!subject || subject.workspace_id !== opts.workspaceId) {
    throw badRequest(`There is no ${kind} ${subjectId} in this workspace`);
  }
  if (!canSeeSubject(opts.actorId, kind, subjectId)) throw forbidden(`That ${kind} is not yours`);
}

/**
 * A product that is gone takes its prices, costs, people and parts with it —
 * and a restored one brings them back.
 *
 * Tombstones rather than a `DELETE`, for the reason `tombstoneBudgetChildren`
 * gives: every other device holds those rows and only a tombstone tells them.
 *
 * It also takes the *memberships* — the rows where it is somebody else's part —
 * which the budget has no equivalent of. Leaving those behind would give every
 * package containing it a part that resolves to nothing: no price, no
 * capabilities, and a list value quietly short by whatever it was worth.
 *
 * **The restoring half was missing** until the trash learned to list products,
 * and the gap was the one `cascadeProject` in `work.ts` documents: a product
 * restored without its prices is a product nobody can sell, and its costs and
 * contributors would have stayed in the trash — un-purgeable, because
 * `purgeable()` collects rows whose parent is gone and theirs would be back.
 *
 * **Restoring takes back exactly what this deletion took.** `deleted_at >=` the
 * product's own timestamp is what says so: the cascade stamps its rows in the
 * same transaction, so they are at or after it, while a price somebody deleted
 * last week is before it and stays deleted. The same bounded mistake as the
 * project's — a row deleted in the same millisecond comes back with it — and
 * the same reason for accepting it: cheaper than keeping a list of what was
 * taken. Budgets still have only the deleting half; see `TODO.md`.
 */
function cascadeProduct(product: Row, restoring: boolean, opts: WriteOpts): void {
  const write = (entity: EntityName, id: string) =>
    writeEntity(entity, id, {}, { ...opts, system: true, silent: true, ...(restoring ? {} : { op: 'delete' as const }) });

  const taken = (table: string, column: 'product_id' | 'part_id') => (restoring
    ? all<Row>(`SELECT id FROM ${table} WHERE ${column} = ? AND deleted_at >= ?`, product.id, Number(product.deleted_at ?? 0))
    : all<Row>(`SELECT id FROM ${table} WHERE ${column} = ? AND deleted_at IS NULL`, product.id));

  for (const [entity, table] of PRODUCT_CHILDREN) {
    for (const row of taken(table, 'product_id')) write(entity, String(row.id));
  }
  for (const row of taken('product_parts', 'part_id')) write('productPart', String(row.id));
}

/**
 * A group that is gone leaves its products behind, ungrouped.
 *
 * The opposite of the rule above, on purpose, and the same call `detachActualsOf`
 * makes about a budget line's invoices: a product does not stop being sold
 * because somebody tidied up the families, and deleting a line of business
 * because its folder went would be the worst kind of cascade. They become
 * ungrouped — which is what they now are, and which the catalogue already has a
 * row for.
 */
function detachProductsOf(group: Row, opts: WriteOpts): void {
  for (const row of all<Row>(`SELECT id FROM products WHERE group_id = ? AND deleted_at IS NULL`, group.id)) {
    // `op: undefined`, and it is the whole of this function working — see the
    // same line in `budgets.ts` for what spreading the delete instead cost.
    writeEntity('product', String(row.id), { group_id: null }, { ...opts, op: undefined, system: true, silent: true });
  }
}

export const productRules = {
  entities: [...PRODUCT_ENTITIES],
  defaults(entity, id, values, opts, setForced) {
    // Whoever saves a view owns it, whatever the request said.
    if (entity === 'roadmapView') {
      setForced('owner_id', opts.actorId);
      if (!values.name) setForced('name', 'Untitled view');
    }
    if (entity === 'product') {
      // Whoever made it owns it until somebody says otherwise. A product with
      // no owner is a product nobody is asked about when the margin goes red.
      if (!values.owner_id) setForced('owner_id', opts.actorId);
      if (!values.name) setForced('name', 'Untitled product');
    }
    if (entity === 'productGroup' && !values.name) setForced('name', 'Untitled group');
    if (entity === 'productCapability' && !values.name) setForced('name', 'Untitled capability');
    if (entity === 'promotion') {
      if (!values.owner_id) setForced('owner_id', opts.actorId);
      if (!values.name) setForced('name', 'Untitled promotion');
    }
    if (entity === 'productScenario' && !values.name) setForced('name', 'Untitled scenario');
  },
  invariants(entity, id, values, existing, forced, opts) {
    if (entity === 'roadmapView') {
      applyRoadmapViewInvariants(values, existing, forced);
      return;
    }
    applyProductInvariants(entity, values, existing, forced, opts);
    if (entity !== 'product' && entity !== 'productGroup' && entity !== 'productCapability'
      && entity !== 'promotion' && entity !== 'productScenario') {
      followProductWorkspace(values, existing);
    }
  },
  guards(entity, id, values, existing, opts) {
    guardTopic(entity, values, existing);
    if (entity === 'product') guardRoadmapHide(values, existing, opts);
    if (entity === 'roadmapView') guardRoadmapView(values, existing, opts);
    if (entity === 'productPart') refuseCycle(values, existing);
    if (entity === 'productLink') guardLink(values, existing, opts);
  },
  effects(entity, row, before, changed, opts) {
    // The transition, not the state: an edit to an already-deleted product must
    // not cascade a second time, and `before` is the only thing that knows
    // which way this write went. The same shape `work.ts` uses for a project.
    if (entity === 'product' && before) {
      if (row.deleted_at && !before.deleted_at) cascadeProduct(row, false, opts);
      else if (!row.deleted_at && before.deleted_at) cascadeProduct(before, true, opts);
    }
    if (entity === 'productGroup' && row.deleted_at && !before?.deleted_at) detachProductsOf(row, opts);
  },
} satisfies EntityRule;

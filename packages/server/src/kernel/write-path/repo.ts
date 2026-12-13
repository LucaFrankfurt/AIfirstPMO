import {
  ENTITIES,
  ENTITY_NAMES,
  artboard,
  attachmentSubject,
  crdt,
  entityDef,
  findMentions as mentionsIn,
  hlcGreater,
  htmlText,
  isCrossWorkspace,
  projectScope,
  quoting,
  reconcileReactions,
  type AttachmentSubject,
  type CrdtState,
  type EntityName,
  type StepShort,
} from '@kolibri/shared';
import { afterCommit, all, get, nextSeq, run, tx, type Row } from '../platform/db/index.ts';
import { badRequest, notFound } from '../platform/http.ts';
import { shareToken, token, uid } from '../platform/ids.ts';
import { publish } from '../platform/bus.ts';
import { shortenAddress, shortenAddressesIn } from './addresses.ts';


/**
 * The door a write came through.
 *
 * `actorId` says on whose authority; this says how. The two were one thing
 * while everything came from a person at a screen. An assistant works under
 * its owner's token, a commit closes a task as whoever set the hook up, and a
 * rule changes one on behalf of whoever set it off — and "you did it yourself,
 * so you are not told" was wrong in all three.
 */
export const DOORS = [
  'person', 'button', 'assistant', 'api', 'rule', 'hook', 'form', 'visitor', 'recurrence', 'import', 'cascade',
] as const;
export type Door = (typeof DOORS)[number];

export interface Cause {
  door: Door;
  /** The rule or the hook, where one of them is what did it; `SENT_BACK` where a person answered a review. */
  ref?: string | null;
  /** What to call it in the trail, kept because the row behind `ref` may go. */
  name?: string | null;
  /** The run of rules this write is part of. The engine's own; see `automation/engine.ts`. */
  chain?: object;
  /** Steps of a button that came to nothing where an app pressed it. For its log. */
  short?: StepShort[];
}

export interface WriteOpts {
  workspaceId: string;
  actorId: string;
  hlc: string;
  /** Internal callers may set server-managed fields (identifiers, counters). */
  system?: boolean;
  /** Client id that produced the change; echoed on the event stream. */
  origin?: string;
  op?: 'upsert' | 'delete';
  /** When the deletion this one is a part of was made: what went together has one date, and is told by it when it comes back. */
  goneAt?: number;
  silent?: boolean;
  /**
   * A system write that is still news: recorded in the trail and handed to the
   * listeners, the way a person's write is.
   *
   * `system` means two things that are usually wanted together — the guards
   * written for people do not apply, and nobody hears about it — because most
   * system writes are bookkeeping: a cascade, a recount, a backfill. One is not.
   * A workspace's rule taking a product off the roadmap is a decision the
   * owner should be told about and the trail should show, made by the server
   * on the authority of whoever switched the rule on. Without this the only
   * way to say so was to write it as a person, which puts a name to something
   * nobody did. The actor of such a write is `system`, and the trail says that.
   */
  announce?: boolean;
  /**
   * One part of something that is written in the same go and is itself the
   * news: a sub-task out of a template's list. In the trail, to the rules and
   * to a webhook it is a write like any other. Nobody's inbox hears of it.
   */
  part?: boolean;
  /**
   * Out of a device's queue: what it names may have gone out of its writer's
   * reach since they wrote it, and they are not there to write it again. So it
   * is written without that, where the rest of it stands by itself. See `leaveOut`.
   */
  queued?: boolean;
  /**
   * A task this write may point at although its writer cannot open it by now:
   * the one they pressed a button on while they could, and this is the rest of
   * that press. Whoever sets it has asked; see `standing` in `automation/save.ts`.
   */
  pressedOn?: string;
  /** How the write came about, when it was not a person at a screen. Inherited — see `withCause`. */
  cause?: Cause;
}

let ambient: Cause | undefined;

/**
 * Everything written inside `fn` came about this way.
 *
 * Ambient rather than passed, because the writes that forgot to pass it are
 * exactly the ones it is for: a rule files a task, the template's sub-tasks
 * and the relation back are three more calls, and the guard against a rule
 * feeding itself missed all of them. Synchronous only — nothing in here may
 * await, and nothing on the write path does.
 */
export function withCause<T>(cause: Cause, fn: () => T): T {
  const outer = ambient;
  ambient = cause;
  try { return fn(); } finally { ambient = outer; }
}

/** What brought the current write about, for a listener deeper down. */
export const currentCause = (): Cause | undefined => ambient;

export interface WriteResult {
  row: Row;
  /** Fields the server decided itself — pushed back to the client verbatim. */
  forced: Record<string, unknown>;
  created: boolean;
}

const JSON_DEFAULTS: Record<string, string> = {
  assignees: '[]', labels: '[]', subscribers: '[]', reactions: '{}', filters: '{}', projects: '[]',
  recipients: '[]', action_patch: '{}', needs: '[]', answers: '[]',
  preconditions: '[]', steps: '[]', risks: '[]', open_questions: '[]', step_results: '[]',
};

const isJsonField = (entity: EntityName, field: string): boolean =>
  ((ENTITIES[entity] as { json?: readonly string[] }).json ?? []).includes(field);

/** Turn a stored row into the shape clients and the API speak. */
export function serialize(entity: EntityName, row: Row | undefined): Row | undefined {
  if (!row) return undefined;
  const def = ENTITIES[entity];
  const out: Row = { id: row.id };
  // `secret` fields are absent by construction rather than deleted afterwards:
  // a field that is never added cannot be forgotten in one code path.
  const hidden = new Set((def as { secret?: readonly string[] }).secret ?? []);
  for (const field of [...def.fields, ...((def as { serverOnly?: readonly string[] }).serverOnly ?? [])]) {
    if (hidden.has(field)) continue;
    let value = row[field];
    if (isJsonField(entity, field)) {
      try {
        value = JSON.parse(value ?? JSON_DEFAULTS[field] ?? 'null');
      } catch {
        value = JSON.parse(JSON_DEFAULTS[field] ?? 'null');
      }
      value = withoutMarks(entity, field, value);
    }
    out[field] = value ?? null;
  }
  out.created_at = row.created_at;
  out.updated_at = row.updated_at;
  out.deleted_at = row.deleted_at ?? null;
  out.seq = row.seq;
  return out;
}

/** A JSON column without what the server wrote into it for itself: the registry's `unsaid`. For every door that hands one out, an older version of it included. */
export function withoutMarks(entity: EntityName, field: string, value: any): any {
  const unsaid = (ENTITIES[entity] as { unsaid?: Record<string, { list: string; keys: readonly string[] }> }).unsaid?.[field];
  if (!unsaid || !Array.isArray(value?.[unsaid.list])) return value;
  return { ...value, [unsaid.list]: value[unsaid.list].map((entry: Row) => Object.fromEntries(Object.entries(entry).filter(([key]) => !unsaid.keys.includes(key)))) };
}

/**
 * `serialize` for one reader: a share link opens with its maker's eyes, so only
 * the maker is sent its token, and two registry rules say what else depends on
 * who is asking. A route that hands a generic row to a person calls this one.
 */
export function serializeFor(entity: EntityName, row: Row | undefined, userId: string): Row | undefined {
  const out = serialize(entity, row);
  if (out && entity === 'share' && out.created_by !== userId) out.token = null;
  // What only the owner reads while a row is not shared — see the registry's
  // `ownerOnlyUnlessShared` for why blank and not absent.
  const own = (ENTITIES[entity] as { ownerOnlyUnlessShared?: { owner: string; shared: string; fields: readonly string[] } })
    .ownerOnlyUnlessShared;
  if (out && own && out[own.owner] !== userId && !Number(out[own.shared])) {
    for (const field of own.fields) out[field] = isJsonField(entity, field) ? {} : '';
  }
  // A project this reader may not open is not named to them by a row that points
  // into it — the registry's `opensProject`.
  for (const field of (ENTITIES[entity] as { opensProject?: readonly string[] }).opensProject ?? []) {
    if (out?.[field] && !canSeeProject(userId, String(out[field]))) out[field] = null;
  }
  // An address that is a credential reaches the people who may set one up, and
  // everybody else as the host it leads to — the registry's `addressForAdmins`.
  const address = (ENTITIES[entity] as { addressForAdmins?: { field: string; quotedIn: readonly string[] } }).addressForAdmins;
  if (out && address && !isWorkspaceAdmin(String(out.workspace_id), userId)) {
    out[address.field] = shortenAddress(out[address.field]);
    for (const field of address.quotedIn) out[field] = shortenAddressesIn(out[field]);
  }
  return out;
}

/**
 * A task as the answer to whoever has just written it.
 *
 * A rule may have taken it on already, into a project they are not in. Then its
 * key is all there is to say: the column it is in there, and who was put on it,
 * are that project's.
 */
export const writtenTask = (row: Row, userId: string): Row => (canSeeProject(userId, String(row.project_id))
  ? serialize('task', row)! : { id: row.id, workspace_id: row.workspace_id, identifier: row.identifier });

export function readRaw(entity: EntityName, id: string): Row | undefined {
  return get<Row>(`SELECT * FROM ${ENTITIES[entity].table} WHERE id = ?`, id);
}

export function read(entity: EntityName, id: string): Row | undefined {
  return serialize(entity, readRaw(entity, id));
}

export function readOrThrow(entity: EntityName, id: string): Row {
  const row = read(entity, id);
  if (!row || row.deleted_at) throw notFound(`${entity} ${id} not found`);
  return row;
}

/** Whether a write scoped to `workspaceId` may touch this stored row at all. */
export const inWriteScope = (entity: EntityName, row: Row, workspaceId: string): boolean =>
  row.workspace_id === workspaceId || (row.workspace_id == null && isCrossWorkspace(entity));

/**
 * The single write path for every entity: REST, sync push, MCP and the seeder
 * all funnel through here, so merge semantics and side effects can never drift
 * apart between them.
 *
 * Per-field last-writer-wins: a field is only overwritten when the incoming HLC
 * stamp is newer than the stamp stored for that same field. Two offline clients
 * editing different fields therefore both keep their change.
 */
export function writeEntity(entity: EntityName, id: string, patch: Record<string, unknown>, opts: WriteOpts): WriteResult {
  const def = entityDef(entity);
  if (!def) throw badRequest(`Unknown entity ${entity}`);
  if (def.readOnly && !opts.system) throw badRequest(`${entity} is managed by the server`);

  if (!opts.cause && ambient) opts = { ...opts, cause: ambient };
  const written = tx((): WriteResult => {
    const table = def.table;
    const existing = get<Row>(`SELECT * FROM ${table} WHERE id = ?`, id);
    // An id names a row anywhere in the database; a write only reaches its own workspace's.
    if (existing && !opts.system && !inWriteScope(entity, existing, opts.workspaceId)) {
      throw notFound(`${entity} ${id} not found`);
    }
    const clocks: Record<string, string> = existing?.clocks ? safeJson(existing.clocks) : {};
    const now = Date.now();
    const created = !existing;

    const writable = new Set<string>(def.fields);
    if (opts.system) for (const f of def.serverOnly ?? []) writable.add(f);
    else for (const f of def.serverOnly ?? []) writable.delete(f);
    // Which workspace a row is in is never the client's to say — it comes from
    // the scope the write arrived in. It matters more now that a row is allowed
    // to have *no* workspace: left writable, a client could file an open
    // channel outside every workspace, and the pull would then hand it to
    // everybody on the instance. Only the invariants below may set this.
    if (!opts.system) writable.delete('workspace_id');

    const merging = new Set<string>(def.crdt ?? []);
    const values: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(patch)) {
      if (!writable.has(field)) continue;
      // A merged field has no stale write. Two devices that edited the same
      // page while apart both have something to contribute, and whichever
      // arrives second is not the loser — that is the whole point of it.
      if (merging.has(field)) {
        values[field] = mergeCrdt(existing?.[field], value);
        clocks[field] = opts.hlc;
        continue;
      }
      if (!opts.system && !hlcGreater(opts.hlc, clocks[field])) continue; // stale write, drop it
      values[field] = isJsonField(entity, field) && typeof value === 'object' ? JSON.stringify(value) : normalize(value);
      clocks[field] = opts.hlc;
    }

    const deleting = opts.op === 'delete';
    if (deleting && (opts.system || hlcGreater(opts.hlc, clocks.__deleted))) {
      // One that is in the trash already went there when it went.
      values.deleted_at = existing?.deleted_at ?? opts.goneAt ?? now;
      clocks.__deleted = opts.hlc;
    } else if (!deleting && existing?.deleted_at && (opts.system || hlcGreater(opts.hlc, clocks.__deleted))) {
      values.deleted_at = null; // an edit resurrects a row deleted concurrently elsewhere
      clocks.__deleted = opts.hlc;
    }

    if (!created && Object.keys(values).length === 0) {
      return { row: existing!, forced: {}, created: false };
    }

    const forced: Record<string, unknown> = {};
    if (!opts.system) {
      // First, or a module's own guard refuses the row for what it does without.
      if (opts.queued) {
        Object.assign(forced, leaveOut(entity, values, existing, opts));
        const before = safeJson(String(existing?.clocks ?? '{}'));
        for (const field of Object.keys(forced)) if (values[field] === undefined) clocks[field] = before[field];
      }
      for (const rule of rulesFor(entity)) rule.guards?.(entity, id, values, existing, opts);
      guardReferences(entity, values, existing, opts);
    }

    if (created) Object.assign(forced, applyCreateDefaults(entity, id, values, opts));
    // What the server enforces regardless of what a client sent. It used to be
    // a 194-line switch here; the rules belong to the modules that own the
    // entities now, and this is the whole of what is left of the dispatch.
    for (const rule of rulesFor(entity)) rule.invariants?.(entity, id, values, existing, forced, opts);

    const seq = nextSeq();
    // It is there again: a file read a second time gives a row the id it had.
    // The marker would go on telling every device to drop it, new ones as well.
    if (created) run(`DELETE FROM purges WHERE row_id = ? AND entity = ?`, id, entity);
    // The write's own workspace, unless something above decided otherwise: a
    // direct conversation has none, and its messages follow it.
    const workspaceId = 'workspace_id' in values ? (values.workspace_id as string | null) : opts.workspaceId;
    const row = created
      ? insertRow(table, { ...values, id, workspace_id: workspaceId, created_at: now, updated_at: now, seq, clocks: JSON.stringify(clocks) })
      : updateRow(table, id, { ...values, updated_at: now, seq, clocks: JSON.stringify(clocks) });

    afterWrite(entity, row, existing, values, opts);
    if (!opts.silent) {
      afterCommit(() => publish({ workspaceId: opts.workspaceId, seq, origin: opts.origin, kind: entity }));
      if (row.workspace_id == null && isCrossWorkspace(entity)) {
        const users = audienceOf(row);
        afterCommit(() => publish({ workspaceId: opts.workspaceId, seq, origin: opts.origin, kind: entity, users }));
      }
    }
    return { row, forced, created };
  });
  // Read again: a rule may have changed the row since, and an answer that says
  // "none" about a priority the database holds as "low" is an answer the caller
  // builds on.
  return { ...written, row: get<Row>(`SELECT * FROM ${def.table} WHERE id = ?`, id) ?? written.row };
}

/** Who pulls a row that sits in no workspace: its owner, or the people in its conversation. */
function audienceOf(row: Row): string[] {
  if (row.user_id) return [String(row.user_id)];
  if ('members' in row) return parseIds(row.members);
  return parseIds(get<Row>(`SELECT members FROM channels WHERE id = ?`, row.channel_id)?.members);
}

/**
 * A row may only point at rows in its own workspace.
 *
 * This was not checked, and it was reachable: a page in workspace B could be
 * given `parent_id` of a page in workspace A. The page tree in A is filtered by
 * workspace and never showed it — but a *public share* of the A page renders
 * its children, and it rendered that one, on somebody else's link under
 * somebody else's name. Anyone with an account and a page id could publish
 * text on a stranger's share.
 *
 * So the check goes here rather than in the share renderer. The share was where
 * it became visible; the write is where it became wrong, and there is no reason
 * for a cross-workspace reference to exist at all.
 *
 * Written out, in the manner of `REFERENCES` in `trash.ts`: a column that names
 * a row somewhere else is a line here, and a new one is a line to add. The list
 * is deliberately only the columns a *client* may write — `created_by` and
 * friends are set by the server and never come off the wire.
 */
const SCOPED_REFERENCES: Record<string, string> = {
  parent_id: '',            // same table as the row being written
  project_id: 'projects',
  task_id: 'tasks',
  page_id: 'pages',
  comment_id: 'comments',
  cycle_id: 'cycles',
  module_id: 'modules',
  state_id: 'states',
  team_id: 'teams',
  view_id: 'views',
  field_id: 'custom_fields',
  template_id: 'templates',
  related_task_id: 'tasks',
  target_project_id: 'projects',
  trigger_state_id: 'states',
  default_state_id: 'states',
  arrival_state_id: 'states',
  default_view_id: 'views',
  automation_id: 'automations',
  share_id: 'shares',
  budget_id: 'budgets',
  line_id: 'budget_lines',
  vendor_id: 'vendors',
  component_id: 'components',
  kpi_id: 'kpis',
  decision_id: 'decisions',
  option_id: 'decision_options',
  meeting_id: 'meetings',
  agenda_item_id: 'agenda_items',
  carried_from: 'agenda_items',
  minutes_page_id: 'pages',
  conversation_id: 'conversations',
  incident_id: 'incidents',
  brief_id: 'test_briefs',
};

/** The lists that name rows somewhere else, asked the same of each entry. `allocations` holds one in every share of a cost. */
const LISTED_REFERENCES: Record<string, string> = { projects: 'projects', allocations: 'projects', tasks: 'tasks', pages: 'pages' };
/** Whose own rules leave out what is not of this workspace, rather than refuse the whole list over it. */
const NARROWED: ReadonlySet<EntityName> = new Set<EntityName>(['agendaItem', 'incident']);

function listedIds(column: string, value: unknown): string[] {
  if (column !== 'allocations') return parseIds(value);
  try {
    const shares: unknown = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(shares) ? shares.flatMap((share: Row) => (typeof share?.project_id === 'string' ? [share.project_id] : [])) : [];
  } catch { return []; }
}

/**
 * How long somebody may still point at a task they have just made, wherever it
 * is by now.
 *
 * A rule can take a new task into a project its author is not in before the
 * sub-tasks and links that belong to it have been written: they come after it
 * in a template, a press and a queue. Long enough for those, and no longer.
 */
const JUST_MADE = 10 * 60_000;

const inItsProject = (table: string) => (userId: string, id: string): boolean =>
  canSeeProject(userId, get<Row>(`SELECT project_id FROM ${table} WHERE id = ?`, id)?.project_id as string | null | undefined);
const inIts = (table: string, column: string, kind: AttachmentSubject) => (userId: string, id: string): boolean =>
  canSeeSubject(userId, kind, String(get<Row>(`SELECT ${column} AS above FROM ${table} WHERE id = ?`, id)?.above ?? ''));

/** Who may read a row that a reference names, by its table. One that is missing here belongs to the whole workspace. */
const READABLE: Record<string, (userId: string, id: string) => boolean> = {
  projects: canSeeProject,
  tasks: (userId, id) => canSeeTask(userId, id)
    || !!get(`SELECT 1 FROM tasks WHERE id = ? AND created_by = ? AND created_at > ?`, id, userId, Date.now() - JUST_MADE),
  pages: canSeePage,
  comments: (userId, id) => canSeeSubject(userId, 'comment', id),
  cycles: (userId, id) => canSeeSubject(userId, 'cycle', id),
  modules: (userId, id) => canSeeSubject(userId, 'module', id),
  budgets: (userId, id) => canSeeSubject(userId, 'budget', id),
  budget_lines: inIts('budget_lines', 'budget_id', 'budget'),
  kpis: (userId, id) => canSeeSubject(userId, 'kpi', id),
  decisions: (userId, id) => canSeeSubject(userId, 'decision', id),
  decision_options: inIts('decision_options', 'decision_id', 'decision'),
  custom_fields: (userId, id) => canSeeField(userId, id),
  states: inItsProject('states'),
  views: inItsProject('views'),
  templates: inItsProject('templates'),
  automations: inItsProject('automations'),
  shares: inItsProject('shares'),
  conversations: inItsProject('conversations'),
};

/** Whether a row of this person's may name that one. `guardReferences` says why it is asked. */
export const mayPointAt = (userId: string, table: string, id: string): boolean => READABLE[table]?.(userId, id) ?? true;

/** What a table's rows are called in a refusal. */
const calledIn = (table: string): string => ENTITY_NAMES.find((name) => ENTITIES[name].table === table) ?? 'row';

/**
 * …and only at what its writer may read.
 *
 * What a row points at is changed by it. A sub-task keeps its parent out of a
 * column, a link moves the dates at its other end, a field is asked on every
 * task of its project, an hour or an invoice is added up where it is filed. An
 * id is no permission to do that: it is said in more places than a name, and a
 * device that was in the project once still has it.
 *
 * Asked of what is new in the write. A row that names something its editor
 * cannot see, because somebody else put it there, can still be edited, also by
 * a client that sends the row back whole. In the words for one that does not
 * exist, because anything else would say that it does.
 */
function guardReferences(entity: EntityName, values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts): void {
  for (const { column, table, ids, known, listed } of referencesOf(entity, values, existing, opts.workspaceId)) {
    for (const id of ids) {
      const row = get<Row>(`SELECT workspace_id FROM ${table} WHERE id = ?`, id);
      // A row that is not there is somebody else's error to report — a dangling
      // reference is a 404 elsewhere, not a leak. Only a row that exists *and*
      // lives in another workspace is refused here.
      if (!row) continue;
      // `null` is a workspace of its own: a direct conversation belongs to none,
      // and nothing in a workspace may point into one.
      if (row.workspace_id !== opts.workspaceId) {
        if (listed && NARROWED.has(entity)) continue;
        throw badRequest(`${entity}.${column} refers to another workspace`);
      }
      if (!known.has(id) && id !== opts.pressedOn && !mayPointAt(opts.actorId, table, id)) throw noSuch(table);
    }
  }
}

const noSuch = (table: string): Error => notFound(`There is no such ${calledIn(table)}`);

/** The rows this write points at, by the column that says so, and those of them it said before. */
function* referencesOf(
  entity: EntityName, values: Record<string, unknown>, existing: Row | undefined, workspaceId: string,
): Generator<{ column: string; table: string; ids: string[]; known: Set<unknown>; listed: boolean }> {
  const own = ENTITIES[entity].table;
  for (const [column, referenced] of Object.entries(SCOPED_REFERENCES)) {
    const value = values[column];
    if (value === undefined || value === null || value === '') continue;
    yield { column, table: referenced || own, ids: [String(value)], known: new Set([existing?.[column]]), listed: false };
  }
  // A point of an agenda goes on from another one, and everybody who is sent
  // meetings reads there what that one names. Said again it is no news.
  const from = values.carried_from ?? existing?.carried_from;
  const source = from ? get<Row>(`SELECT * FROM ${own} WHERE id = ? AND workspace_id = ?`, from, workspaceId) : undefined;
  for (const [column, table] of Object.entries(LISTED_REFERENCES)) {
    if (values[column] === undefined || !isJsonField(entity, column)) continue;
    // One project of its own and a list of one say the same, so an owner is no news in the list.
    const known = new Set([...listedIds(column, existing?.[column]), ...listedIds(column, source?.[column]), ...(table === 'projects' ? [existing?.project_id] : [])]);
    yield { column, table, ids: listedIds(column, values[column]), known, listed: true };
  }
}

/**
 * What a row names beside what it is about, by entity.
 *
 * A comment is about its task, an invoice about its budget, and a row that is
 * filed in a project is that project's: without it they are nothing, or
 * everybody's, so they are refused with it. The parent of a page, the sprint
 * of a task and the task an hour was spent on are said about something that is
 * worth keeping without them.
 *
 * Named, and what is missing here is refused. A share without the view it was
 * made of would show more than was meant, and an old rule without its column
 * would do more. The column of a task is `filed`'s, in `sync.ts`.
 */
const BESIDE: Partial<Record<EntityName, readonly string[]>> = {
  project: ['parent_id', 'default_state_id', 'arrival_state_id', 'default_view_id'],
  task: ['parent_id', 'cycle_id', 'module_id', 'agenda_item_id'],
  timeEntry: ['task_id'],
  page: ['parent_id'],
  comment: ['parent_id'],
  decision: ['task_id'],
  meeting: ['minutes_page_id'],
  agendaItem: ['projects'],
  incident: ['tasks', 'pages'],
  budgetLine: ['allocations'],
  budgetActual: ['line_id', 'allocations'],
  kpiTarget: ['module_id'],
  component: ['line_id', 'projects'],
  template: ['target_project_id'],
  cycle: ['projects'],
  module: ['projects'],
  field: ['projects'],
  budget: ['projects'],
  kpi: ['projects'],
};

/** Whose list of projects says who reads it, and an empty one says everybody. A point of an agenda has one too, and goes to every member. */
export const SCOPED_BY_LIST: ReadonlySet<EntityName> = new Set<EntityName>(['cycle', 'module', 'field', 'budget', 'kpi']);

/**
 * Take off what a row out of a queue names in passing and its writer may not
 * read any more, and answer with what stands there instead, for the device.
 *
 * Somebody writes two hours of notes on a train, and meanwhile the sprint, the
 * page above it or the task it is about has gone where they cannot look. They
 * wrote it in good faith and are not there to be told that there is no such
 * thing. It says nothing about the other row then, which is all that whoever
 * is not in good faith could have gained from naming it.
 *
 * A new row has nothing in that column, and one that is edited what it had. An
 * edit that was about nothing else is refused, like at every other door: then
 * it stays on the device with its reason.
 */
function leaveOut(entity: EntityName, values: Record<string, unknown>, existing: Row | undefined, opts: WriteOpts): Record<string, unknown> {
  const told: Record<string, unknown> = {};
  let unseen = '';
  for (const { column, table, ids, known, listed } of referencesOf(entity, values, existing, opts.workspaceId)) {
    if (!BESIDE[entity]?.includes(column)) continue;
    const seen = ids.filter((id) => known.has(id) || mayPointAt(opts.actorId, table, id));
    if (seen.length === ids.length) continue;
    // Left without a project it would be everybody's, which nobody said.
    if (SCOPED_BY_LIST.has(entity) && !seen.length) continue;
    // Nor of an hour that says by its task alone where it belongs, and everybody would read its note.
    if (entity === 'timeEntry' && !(values.project_id ?? existing?.project_id)) continue;
    unseen ||= table;
    // The shares of a cost add up to all of it, so one of them cannot go alone.
    const kept = !listed ? null : column === 'allocations' ? [] : seen;
    if (existing && !kept?.length) {
      delete values[column];
      told[column] = listed ? asJson(existing[column]) : existing[column] ?? null;
    } else {
      values[column] = listed ? JSON.stringify(kept) : null;
      told[column] = kept;
    }
  }
  if (unseen && existing && !Object.keys(values).some((field) => values[field] !== existing[field])) throw noSuch(unseen);
  return told;
}

export function deleteEntity(entity: EntityName, id: string, opts: Omit<WriteOpts, 'op'>): WriteResult {
  return writeEntity(entity, id, {}, { ...opts, op: 'delete' });
}

/* ------------------------------------------------------------------ helpers */

export const safeJson = (raw: string): Record<string, string> => {
  try { return JSON.parse(raw) as Record<string, string>; } catch { return {}; }
};

function normalize(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (Array.isArray(value) || (value && typeof value === 'object')) return JSON.stringify(value);
  return value;
}

// Columns sorted: one statement per set of columns, not one per order a client sent them in.
function insertRow(table: string, data: Record<string, unknown>): Row {
  const cols = Object.keys(data).sort();
  run(
    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    ...cols.map((c) => data[c]),
  );
  return get<Row>(`SELECT * FROM ${table} WHERE id = ?`, data.id)!;
}

function updateRow(table: string, id: string, data: Record<string, unknown>): Row {
  const cols = Object.keys(data).sort();
  run(
    `UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`,
    ...cols.map((c) => data[c]), id,
  );
  return get<Row>(`SELECT * FROM ${table} WHERE id = ?`, id)!;
}

/* ----------------------------------------------------------------- defaults */

function applyCreateDefaults(entity: EntityName, id: string, values: Record<string, unknown>, opts: WriteOpts): Record<string, unknown> {
  const forced: Record<string, unknown> = {};
  const setForced = (field: string, value: unknown) => {
    values[field] = value;
    forced[field] = value;
  };

  // Time is logged by whoever is logging it. Filing it under somebody else is
  // a timesheet-approval feature, not a field a client gets to set casually.
  // A measurement with no date is a measurement of nothing. Today rather than a
  // refusal, for the same reason the rest of these are corrections: this
  // arrives in sync batches from devices that have been away.
  // A rate with no start applies from today rather than from the beginning of
  // time: backdating one restates every report that has ever been run, so it is
  // something somebody types on purpose.
  // Who filed the invoice. Never the client's to claim: "somebody recorded
  // this" is the one line of an audit trail this table has.
  if (entity === 'webhook') {
    // Outgoing: what the receiver verifies the signature with. Incoming: the
    // unguessable part of the URL. Minted here either way, because a secret a
    // client chose is a secret somebody else can guess.
    setForced('secret', token());
    if (!values.created_by) setForced('created_by', opts.actorId);
    // An incoming hook has no URL to post to — it *is* one.
    if (!values.url) setForced('url', '');
  }
  if (entity === 'share') {
    // The token is the whole of the authorisation, so it is minted here from
    // the system's randomness — never taken from whoever asked for the link.
    setForced('token', shareToken());
    if (!values.created_by) setForced('created_by', opts.actorId);
  }
  for (const rule of rulesFor(entity)) rule.defaults?.(entity, id, values, opts, setForced);
  return forced;
}

/**
 * Whether making `parentId` the parent of `id` closes a circle.
 *
 * The same walk for a project tree and a task tree — two tables, one rule. Both
 * are written by devices that may be offline, so two moves that are each legal
 * can be a loop together, and only the side that sees both can say so.
 */
export function wouldLoop(table: 'projects' | 'tasks' | 'components' | 'pages', id: string, parentId: string | null): boolean {
  let cursor = parentId;
  for (let hops = 0; cursor && hops < 50; hops++) {
    if (cursor === id) return true;
    cursor = get<Row>(`SELECT parent_id FROM ${table} WHERE id = ?`, cursor)?.parent_id ?? null;
  }
  // A chain longer than fifty is a loop somebody already made; refuse to add to it.
  return !!cursor;
}

/* -------------------------------------------------------------- side effects */

function afterWrite(entity: EntityName, row: Row, before: Row | undefined, changed: Record<string, unknown>, opts: WriteOpts): void {
  indexForSearch(entity, row);
  // A budget takes its lines with it; a line leaves its invoices behind. See
  // both functions for why the two cascades go opposite ways.
  // Nothing in the register cascades a *deletion*, and that is the point: a
  // vendor going out of the list does not switch off the servers, and deleting
  // a machine's row does not delete the instances on it. What it does is
  // detach, so no row is left pointing at something that is not there.
  // A KPI takes its readings and targets with it: unlike an invoice, a
  // measurement of a metric nobody keeps is not independent evidence of
  // anything — it is a number with no unit, no direction and no owner.
  // A milestone that is gone leaves the promises made against it standing.
  for (const rule of rulesFor(entity)) rule.effects?.(entity, row, before, changed, opts);
  if (opts.system && !opts.announce) return;
  recordActivity(entity, row, before, changed, opts);
  /*
   * The two effects that leave the process — notifications reach phones and
   * webhooks reach other people's servers — wait for the commit, because a
   * rollback cannot take them back. The listeners stay inline on purpose: the
   * rules engine is one, and what it *writes* must land inside the transaction,
   * while what those writes notify comes back through here and queues itself.
   *
   * Queued before the listeners run, so the news goes out in the order it
   * happened. It used to be the other way round, and a receiver heard about the
   * task a rule filed before it heard about the move that had it filed.
   */
  for (const listener of committed) afterCommit(() => listener(entity, row, before, changed, opts));
  for (const listener of listeners) listener(entity, row, before, changed, opts);
}

/* ------------------------------------------------------------ entity rules */

/**
 * What a module knows about the rows it owns, offered to the write path.
 *
 * `writeEntity` has always had three moments where a domain gets a say: filling
 * in what a create left out, correcting what arrived, and reacting once the row
 * is written. All three used to be a chain of `if (entity === ...)` inside this
 * file, which is how a 2 370-line write path ends up holding the budget rules,
 * the KPI cascades and the landscape detachments — none of which the write path
 * has any business knowing about.
 *
 * A rule names the entities it speaks for and fills in whichever of the three
 * moments it cares about. Registration happens in `lib/wiring.ts`, beside the
 * write listeners, and the shape is deliberately the same idea one floor down:
 * synchronous, in order, inside the transaction.
 *
 * **Why appending is not a reordering.** One write is one entity, so two rules
 * for different entities never both run and their relative order cannot matter.
 * What has to be preserved is the order *within* an entity, and that is the
 * order they are registered in — which is the order they were branches in.
 */
export interface EntityRule {
  /** Which entities this rule speaks for. A rule may listen to another module's. */
  entities: readonly EntityName[];
  /** Fill in what a create left out. Only called on create. */
  defaults?(
    entity: EntityName, id: string, values: Record<string, unknown>, opts: WriteOpts,
    setForced: (field: string, value: unknown) => void,
  ): void;
  /**
   * Correct what arrived, in place. Anything put in `forced` is sent back so
   * the client learns what was changed rather than silently disagreeing.
   */
  invariants?(
    entity: EntityName, id: string, values: Record<string, unknown>,
    existing: Row | undefined, forced: Record<string, unknown>, opts: WriteOpts,
  ): void;
  /**
   * A refusal. Throws, and nothing is written.
   *
   * Only asked of a write that came from outside — the write path skips this
   * for `opts.system`, exactly as it did when these were four `if` branches,
   * because an import, a restore or a transfer is the server moving its own
   * rows and has already decided. The skip lives here rather than in each rule
   * on purpose: a permission check a module has to remember to gate is a
   * permission check that will be forgotten.
   */
  guards?(
    entity: EntityName, id: string, values: Record<string, unknown>,
    existing: Row | undefined, opts: WriteOpts,
  ): void;
  /** What else has to change now this row has. Inside the same transaction. */
  effects?(
    entity: EntityName, row: Row, before: Row | undefined,
    changed: Record<string, unknown>, opts: WriteOpts,
  ): void;
}

const entityRules: EntityRule[] = [];

/** Register a rule. Registering the same one twice is a no-op, as with `onWrite`. */
export function onEntity(rule: EntityRule): void {
  if (!entityRules.includes(rule)) entityRules.push(rule);
}

const rulesFor = (entity: EntityName): EntityRule[] =>
  entityRules.filter((rule) => rule.entities.includes(entity));

/* --------------------------------------------------------- write listeners */

/**
 * Something that wants to know a row changed, and may write in response.
 *
 * The arguments are `afterWrite`'s own, and they are handed over unchanged: the
 * entity, the row as it now stands, what it was, which fields moved, and who
 * moved them.
 */
export type WriteListener = (
  entity: EntityName,
  row: Row,
  before: Row | undefined,
  changed: Record<string, unknown>,
  opts: WriteOpts,
) => void;

const listeners: WriteListener[] = [];

/**
 * Ask to hear about every write, from inside the transaction that made it.
 *
 * This exists so the write path does not have to know what a rule engine is.
 * It used to `import { runAutomations }` directly, and `automation.ts` imports
 * `writeEntity` right back — three files that could all reach each other, so
 * none of them could be read, tested or replaced alone.
 *
 * What it is emphatically **not** is a message bus. `lib/bus.ts` is next door
 * and would have been the obvious thing to reach for, and it is the wrong
 * answer: publishing there would make the call asynchronous, and a rule's
 * writes have to land inside the transaction that triggered them or
 * `create_tasks_batch`'s "every task or none" stops holding for exactly the
 * rows a rule generated. So this is an ordinary array of functions, called in
 * order, synchronously, where `runAutomations` used to be. Only the direction
 * of the import changed.
 *
 * Registering twice is a no-op, because more than one entry point wires this
 * up and a test may import them both.
 */
/** @port a listener run inside the write's own transaction */
export function onWrite(listener: WriteListener): void {
  if (!listeners.includes(listener)) listeners.push(listener);
}

/**
 * Ask to hear about every write, but only once it cannot be taken back.
 *
 * The counterpart of `onWrite`, and the distinction is the whole reason there
 * are two. An `onWrite` listener runs inline, because what it *writes* has to
 * land in the same transaction. These run after the commit instead, because
 * what they do leaves the process: a notification reaches a phone, a webhook
 * reaches somebody else's server, and a rollback calls neither of them back.
 * However deep the write was, they wait for the outermost transaction — see
 * `afterCommit` in `platform/db`, which `create_tasks_batch` relies on for the
 * half of "every task or none" that a rollback cannot keep on its own.
 *
 * `notify` and `fireWebhooks` used to be called from `afterWrite` by name,
 * which is how the write path came to hold the notification copy and the
 * webhook payload shapes. They register here now and the write path knows
 * neither of them.
 */
const committed: WriteListener[] = [];

/** @port a listener run once the write has committed */
export function onCommitted(listener: WriteListener): void {
  if (!committed.includes(listener)) committed.push(listener);
}

/** For a test that needs the write path with nothing hanging off it. */
export function clearWriteListeners(): void {
  listeners.length = 0;
  committed.length = 0;
}

/**
 * Move a date, and everything waiting on it moves too.
 *
 * The interface already does this — it writes each shifted task itself, so the
 * Gantt works offline. This is the same rule applied where the interface is not
 * the caller: a date set over REST, over MCP, by an import or by an automation
 * used to leave every dependent task sitting behind its blocker, which made the
 * promise a Gantt chart is only true when it was a Gantt chart doing the
 * moving.
 *
 * The rule and the arithmetic are `@kolibri/shared`'s, so there is exactly one
 * of each. What is here is reading the rows and writing the answers back.
 */
/**
 * Combine two states of a merged field.
 *
 * Stored as text because that is what the column holds, and parsed on the way
 * in and out rather than kept as an object: this runs once per page save, not
 * once per keystroke, and a column that is sometimes a string and sometimes an
 * object is a bug waiting for a Tuesday.
 */
function mergeCrdt(stored: unknown, incoming: unknown): string | null {
  const parse = (value: unknown): CrdtState | null => {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'string') {
      try { return JSON.parse(value) as CrdtState; } catch { return null; }
    }
    return value as CrdtState;
  };
  const next = parse(incoming);
  const before = parse(stored);
  if (!next) return before ? JSON.stringify(before) : null;
  return JSON.stringify(crdt.merge(before, next));
}

export const SEARCHABLE: Partial<Record<EntityName, (row: Row) => { title: string; body: string }>> = {
  task: (row) => ({ title: `${row.identifier ?? ''} ${row.title ?? ''}`.trim(), body: row.description ?? '' }),
  /*
   * An HTML page is indexed as what it says, not as what it is made of. Left
   * raw, `stripMarkdown` takes the angle brackets off and leaves every tag name
   * and every class behind as words — so a workspace with one imported page in
   * it starts answering searches for "div" and "colspan".
   */
  page: (row) => ({
    title: row.title ?? '',
    body: row.format === 'html' ? htmlText(String(row.content ?? '')) : (row.content ?? ''),
  }),
  project: (row) => ({ title: `${row.key ?? ''} ${row.name ?? ''}`.trim(), body: row.description ?? '' }),
  comment: (row) => ({ title: '', body: row.body ?? '' }),
  cycle: (row) => ({ title: row.name ?? '', body: row.description ?? '' }),
  module: (row) => ({ title: row.name ?? '', body: row.description ?? '' }),
  // Indexed, but not findable by everybody — the index has no idea who may read
  // a conversation, so `searchWorkspace` checks each message hit against its
  // channel before returning it. See `search.ts`.
  message: (row) => ({ title: '', body: row.body ?? '' }),
  /*
   * A budget, on the same terms as a message and for the same reason.
   *
   * The index carries one `project_id`, and a budget covering three projects
   * carries none — so the index's own filter would read that as "belongs to no
   * project", which it treats as visible to the whole workspace. That is right
   * for a workspace-wide budget and wrong for one scoped to two private
   * projects, and the two are indistinguishable by the time a row reaches the
   * index. `searchWorkspace` asks `canSeeBudget` about each hit instead.
   */
  budget: (row) => ({ title: row.name ?? '', body: row.description ?? '' }),
  /*
   * A board, as the words a reader can see on it: `artboard.text` drops its
   * scripts, styles and tags, so a search for "div" or "grid-template" finds
   * nothing — and what a script draws at runtime is not in it, which no index
   * can help. A board has no project of its own, so `searchWorkspace` asks
   * `canSeeBoard` about each hit, as it asks about a page.
   */
  artboard: (row) => ({ title: row.title ?? '', body: artboard.text(String(row.content ?? '')) }),
  /*
   * A topic on a meeting's agenda: its title, and what was written about it.
   * Meetings are not scoped by project — a point names several or none — so
   * the index's `project_id` is empty and `searchWorkspace` asks instead the
   * question every meeting route asks: a member, not a guest, of a workspace
   * that has meetings switched on.
   */
  agendaItem: (row) => ({
    title: row.title ?? '',
    body: [String(row.description ?? ''), String(row.notes ?? '')].filter(Boolean).join('\n\n'),
  }),
  /*
   * An incident, by its number and what it says — so "INC-12", "VPN" and the
   * error message somebody pasted into the root cause all find it. Not scoped by
   * project, so `searchWorkspace` asks the meeting's question about each hit: a
   * member, not a guest, of a workspace with incidents switched on.
   */
  incident: (row) => ({
    title: `${row.identifier ?? ''} ${row.summary ?? ''}`.trim(),
    body: [row.description, row.root_cause, row.resolution].map((part) => String(part ?? '')).filter(Boolean).join('\n\n'),
  }),
};

/**
 * Put a row into the full-text index, or take it out. Answers whether it is in.
 *
 * Archived rows are out, and that is a correction rather than a preference.
 * Every list in the interface hides what is archived, including the local
 * instant search — so a query answered from the client omitted an archived page
 * and the same query answered by this index returned it. Which half you got
 * depended on how fast the server was, and the archive view is where those
 * pages are meant to be found now.
 *
 * The row stays in its table either way. Unarchiving writes it, `afterWrite`
 * calls this again, and it comes straight back.
 */
export function indexForSearch(entity: EntityName, row: Row): boolean {
  const project = SEARCHABLE[entity];
  if (!project) return false;
  unindexForSearch(entity, String(row.id));
  if (row.deleted_at || row.archived) return false;
  const { title, body } = project(row);
  const doc = run(
    `INSERT INTO search_index (kind, ref_id, workspace_id, project_id, title, body) VALUES (?, ?, ?, ?, ?, ?)`,
    entity, row.id, row.workspace_id, row.project_id ?? null, title, stripMarkdown(body).slice(0, 20_000),
  ).lastInsertRowid;
  run(`INSERT INTO search_refs (kind, ref_id, doc) VALUES (?, ?, ?)`, entity, row.id, doc);
  return true;
}

/** Take a subject out of the full-text index by rowid, through `search_refs`. */
export function unindexForSearch(kind: string, refId: string): void {
  const ref = get<Row>(`SELECT doc FROM search_refs WHERE kind = ? AND ref_id = ?`, kind, refId);
  if (!ref) return;
  // `ref_id` too, in case the index was rebuilt by hand and the rowid now holds another subject.
  run(`DELETE FROM search_index WHERE rowid = ? AND ref_id = ?`, ref.doc, refId);
  run(`DELETE FROM search_refs WHERE kind = ? AND ref_id = ?`, kind, refId);
}

const stripMarkdown = (text: string): string =>
  String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~|-]/g, ' ');

/**
 * The fields whose change is worth a line in the activity trail.
 *
 * `access`, `project_id` and `is_template` were added when pages got a history
 * screen, `public_knowledge` when a page could be told to visitors — who said
 * so is the first question once a model has. A page's text is deliberately *not* here and never will be: every
 * body edit already writes a `page_versions` row, which carries the text itself
 * and can be compared and restored — an "updated content" line beside it would
 * be the same event said twice, worse.
 */
const TRACKED_FIELDS = new Set([
  'title', 'state_id', 'priority', 'assignees', 'due_date', 'cycle_id', 'module_id', 'estimate',
  'parent_id', 'archived', 'labels', 'access', 'project_id', 'is_template', 'public_knowledge', 'reviewer_id',
]);

/**
 * A product's trail: where it stands and what it is, not what it costs.
 *
 * Its own list rather than more names in the one above, because `status` is a
 * project's field too and adding it there would start a project trail nobody
 * asked for. Prices and costs are rows with their own history (`priceHistory`),
 * and the work totals the server keeps are counts, not events — a line for
 * every task closed would bury the one line this exists for: the day it
 * became a pilot.
 */
const PRODUCT_TRACKED = new Set([
  'name', 'stage', 'target_stage', 'target_date', 'kind', 'status', 'archived', 'roadmap_hidden',
]);

/**
 * One line of the trail, as whoever the options say and through the door they name.
 *
 * Exported for the one writer that is not `afterWrite`: the schedule moves a
 * date as a system write, which starts no rule and no webhook and so leaves no
 * line either — and somebody's deadline that is two weeks later than it was
 * needs one. `cascadeSchedule` in the planning rules writes it.
 */
export function recordLine(
  entity: EntityName, row: Row, verb: string, field: string | null, oldValue: unknown, newValue: unknown,
  opts: WriteOpts, before?: Row,
): void {
  run(
    `INSERT INTO activities (id, workspace_id, project_id, task_id, page_id, product_id, actor_id, verb, field, old_value, new_value, via, cause_id, cause_name, was_since, was_touched, created_at, updated_at, seq, clocks)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')`,
    uid(), opts.workspaceId,
    entity === 'project' ? row.id : entity === 'product' ? null : row.project_id ?? null,
    entity === 'task' ? row.id : null,
    entity === 'page' ? row.id : null,
    entity === 'product' ? row.id : null,
    opts.actorId,
    verb, field, oldValue == null ? null : String(oldValue), newValue == null ? null : String(newValue),
    opts.cause?.door ?? null, opts.cause?.ref ?? null, opts.cause?.name ?? null,
    before?.state_since ?? null, before?.touched_at ?? null,
    Date.now(), Date.now(), nextSeq(),
  );
}

function recordActivity(entity: EntityName, row: Row, before: Row | undefined, changed: Record<string, unknown>, opts: WriteOpts): void {
  if (entity !== 'task' && entity !== 'page' && entity !== 'project' && entity !== 'product') return;
  const tracked = entity === 'product' ? PRODUCT_TRACKED : TRACKED_FIELDS;
  const push = (verb: string, field: string | null, oldValue: unknown, newValue: unknown) =>
    recordLine(entity, row, verb, field, oldValue, newValue, opts, before);

  if (!before) {
    push('created', null, null, row.title ?? row.name ?? null);
    return;
  }
  if (row.deleted_at && !before.deleted_at) {
    push('deleted', null, null, null);
    return;
  }
  // The way back had no line of its own. `deleted_at` is not a tracked field,
  // so a restore wrote nothing, and the trail of a task brought back from the
  // trash — or by the board's Undo, one click after the delete — ended on
  // "deleted" under a task that was plainly there.
  if (!row.deleted_at && before.deleted_at) {
    push('restored', null, null, null);
    return;
  }
  for (const field of Object.keys(changed)) {
    if (!tracked.has(field)) continue;
    if (String(before[field] ?? '') === String(row[field] ?? '')) continue;
    push('updated', field, before[field], row[field]);
  }
}

export const displayName = (userId: string | undefined): string =>
  String(get<Row>(`SELECT name FROM users WHERE id = ?`, userId ?? '')?.name ?? 'Somebody');

/**
 * Resolve `@handles` in a body to workspace members. People type what they see:
 * a first name, a display name without spaces, or an email address — so all
 * three are accepted, and unknown handles are simply left alone.
 */
/**
 * Who this text names, among the people of this workspace.
 *
 * The reading of a handle lives in `@kolibri/shared` because the screen asks
 * the same question — a channel set to "only when I am named" has to know
 * whether a message names you before it counts towards a badge — and a rule
 * written twice is a rule that drifts. This half is the part only the server
 * can do: which people there are.
 */
export function findMentions(workspaceId: string, text: string): string[] {
  if (!String(text ?? '').includes('@')) return [];
  return mentionsIn(workspacePeople(workspaceId), text);
}

/** Somebody else's words on their way into a task or a comment, naming nobody here but whom `own` names. See `quoting`. */
export const quote = (workspaceId: string, text: string, own = ''): string =>
  (text.includes('@') ? quoting(text, workspacePeople(workspaceId), own) : text);

/**
 * The people of a workspace, as much of them as a handle is read against.
 *
 * Shared by a mention and by a line's owner (`{@richard}`, see `assign.ts`):
 * the two read the same names, and a person who is `@richard` in a comment and
 * somebody else in a page's marker would be two answers to one question.
 */
export function workspacePeople(workspaceId: string): { id: string; name: string; email: string }[] {
  return all<Row>(
    `SELECT u.id, u.name, u.email FROM workspace_members m JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = ? AND m.deleted_at IS NULL AND u.deleted_at IS NULL`,
    workspaceId,
  ).map((member) => ({ id: String(member.id), name: member.name as string, email: member.email as string }));
}

export function parseIds(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
  if (typeof value === 'string' && value.startsWith('[')) {
    try { return (JSON.parse(value) as unknown[]).filter((v): v is string => typeof v === 'string'); } catch { return []; }
  }
  return [];
}

/**
 * The canonical `project_id`/`projects` pair, for the entities scoped that
 * way: a cycle, a milestone, a KPI, a budget and a custom field.
 *
 * `projectScope` in `@kolibri/shared` is the rule — one project's own, a named
 * few, or every project, and never the fourth combination of an owner *and* a
 * list. This is the half the write path needs around it: read the list off a
 * patch where it may be an array or already-encoded JSON, and put the pair back
 * through `forced` so a client that sent something else is told rather than
 * silently disagreed with.
 *
 * Here rather than in each rule because it was written twice already, letter
 * for letter, in `kpis.ts` and `budgets.ts` — and a cycle and a milestone, the
 * two entities whose *scope* is the thing people actually edit, had it in
 * neither. The scope docblock has always claimed the server normalises on the
 * way in; for half the entities it says that about, it did not.
 */
export function settleProjectScope(
  values: Record<string, unknown>, forced: Record<string, unknown>,
): void {
  if (values.project_id === undefined && values.projects === undefined) return;
  const scope = projectScope({
    project: (values.project_id as string | null) ?? null,
    projects: parseIds(values.projects),
  });
  if (values.project_id !== scope.project_id) {
    values.project_id = scope.project_id;
    forced.project_id = scope.project_id;
  }
  const encoded = JSON.stringify(scope.projects);
  if (values.projects !== encoded) {
    values.projects = encoded;
    forced.projects = encoded;
  }
}

/**
 * `coversProject` in SQL, for a row scoped by `project_id` and `projects`.
 *
 * Binds the project id twice. The same clause the move rule and the cycle
 * lookups write out inline; a custom field is the first reader that needed it
 * in more than one file at once, so it is said here once.
 */
export const coversProjectSql = (alias: string): string =>
  `((json_array_length(${alias}.projects) = 0 AND (${alias}.project_id IS NULL OR ${alias}.project_id = ?))
    OR EXISTS (SELECT 1 FROM json_each(${alias}.projects) WHERE json_each.value = ?))`;

/* ------------------------------------------------------------- visibility */

/** Ids of projects the user may see: public ones plus private ones they joined. */
export function visibleProjectIds(userId: string, workspaceId: string): Set<string> {
  const rows = all<{ id: string }>(
    `SELECT p.id FROM projects p
      WHERE p.workspace_id = ?
        AND (p.visibility = 'public'
             OR EXISTS (SELECT 1 FROM project_members m
                         WHERE m.project_id = p.id AND m.user_id = ? AND m.deleted_at IS NULL))`,
    workspaceId, userId,
  );
  return new Set(rows.map((r) => r.id));
}

/**
 * Whether somebody may read a conversation — and therefore write into it.
 *
 * The same rule the sync filter applies, in the one place a write path can ask
 * it. They are written twice on purpose: the filter has to be SQL so a pull
 * stays one query, and a guard has to be a function so it can refuse. They are
 * tested against each other rather than trusted to stay in step.
 */
/**
 * Send somebody's `user` row out again, unchanged.
 *
 * Being *allowed* to see a row is not the same as receiving it. A delta pull
 * carries rows whose `seq` is past the device's cursor, so an account that
 * existed before it became visible has a sequence everybody already walked past
 * while the row was still hidden from them — and it arrives as an id with no
 * name behind it. Restamping the sequence is the whole fix: nothing about the
 * person changed, only who may now see them.
 *
 * Two things widen that: joining a workspace, and opening a direct conversation
 * with somebody from outside it. Both call this.
 */
export function resendUser(userId: string): void {
  run(`UPDATE users SET seq = ? WHERE id = ?`, nextSeq(), userId);
}

/**
 * Can this person see this budget, and therefore its lines and its invoices?
 *
 * A budget is scoped the way a cycle is — one project's own, the whole
 * workspace's, or exactly some projects — so the question is "can they see any
 * project it covers", with a workspace-wide budget answering yes to every
 * member.
 *
 * It exists as a function because three places have to agree on the answer:
 * the pull filter in `sync.ts`, the REST guard in `routes/entities.ts`, and
 * every budget tool over MCP. `guardReferences` will not do the job on its own
 * — a line names its budget and nothing else, so without this a workspace
 * member holding a budget id could read the plan for a project they are not on.
 */
export const canSeeBudget = (userId: string, budgetId: string | null | undefined): boolean =>
  canSeeScoped(userId, 'budgets', budgetId);

/**
 * The three-state project scope, once, for the four tables that have it.
 *
 * `budgets`, `kpis`, `cycles` and `modules` carry the same pair of columns and
 * mean the same three things by them — see `coversProject` in
 * `@kolibri/shared`, which is this rule read from the other end. It was two
 * byte-identical functions here until a fifth caller wanted the cycle and the
 * module as well, and four copies of a visibility rule is how the halves drift.
 *
 * Membership is the test for a row that covers everything, so a workspace-wide
 * budget answers yes to every member and no to everybody else. The table name
 * is interpolated and is never a caller's string: the four are named by the
 * callers below and by `SCOPED_SUBJECTS`.
 *
 * `liveOnly` is the one thing the two callers disagree about, and it is a
 * parameter rather than a second function because they disagree about one
 * clause. `canSeeBudget` and `canSeeKpi` have always refused a deleted row and
 * go on doing so — the budget screens treat a tombstone as gone. `canSeeSubject`
 * must not, because an attachment inherits its subject's *visibility* and not
 * its subject's existence: nothing cascades a delete to an attachment, so a
 * file on a budget in the trash still has to reach the devices that hold it or
 * restoring the budget comes back empty. `canSeeTask` and `canSeePage` record
 * the same decision in their own docblocks.
 */
function canSeeScoped(
  userId: string, table: 'budgets' | 'kpis' | 'cycles' | 'modules' | 'custom_fields', id: string | null | undefined,
  liveOnly = true,
): boolean {
  if (!id) return false;
  const row = get<Row>(`SELECT * FROM ${table} WHERE id = ?${liveOnly ? ' AND deleted_at IS NULL' : ''}`, id);
  if (!row) return false;
  const member = get(
    `SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND deleted_at IS NULL`,
    row.workspace_id, userId,
  );
  if (!member) return false;
  const listed = parseIds(row.projects);
  if (listed.length) return listed.some((projectId) => canSeeProject(userId, projectId));
  // No list and no owner is the whole workspace, and membership was the test.
  return row.project_id ? canSeeProject(userId, String(row.project_id)) : true;
}

/**
 * Whether somebody may see a KPI. The same three-state scope as a budget.
 *
 * Not restricted by role, unlike a rate. A number the team has undertaken to
 * move is a number the team should be able to see: a target everybody is
 * working toward and nobody may read is a target in name only.
 */
export const canSeeKpi = (userId: string, kpiId: string | null | undefined): boolean =>
  canSeeScoped(userId, 'kpis', kpiId);

/**
 * Whether somebody may see a custom field: through any project that asks it.
 *
 * A field asked in several projects has no owner, and `canSeeProject(null)` is
 * the whole workspace — so without this, a field shared only between two
 * private projects answered REST for every member while their devices were
 * correctly never sent it. Not live-only, so a deleted field can still be
 * restored by whoever could see it.
 */
export const canSeeField = (userId: string, fieldId: string | null | undefined): boolean =>
  canSeeScoped(userId, 'custom_fields', fieldId, false);

/** The budget a line, an actual or a scenario hangs off. */
export const budgetOf = (row: Row): string | null => (row.budget_id as string | null) ?? null;

/**
 * `deleted` asks about a channel in the trash as it was, for the one caller
 * that needs to: putting it back. Everybody else is right to find nothing.
 */
export function canSeeChannel(userId: string, channelId: string | null | undefined, { deleted = false } = {}): boolean {
  if (!channelId) return false;
  const channel = get<Row>(`SELECT * FROM channels WHERE id = ? ${deleted ? '' : 'AND deleted_at IS NULL'}`, channelId);
  if (!channel) return false;
  // Leaving the workspace does not take your name out of the channels you were
  // in — the member list is a synced field, not a foreign key. Every caller
  // today also checks workspace membership, so this is the second lock rather
  // than the only one; it is here so that the *next* caller cannot forget.
  //
  // A direct conversation has no workspace to be a member of. Its lock is its
  // id: the members are read back out of it on every write, so "is this person
  // in it" is a question the id itself answers and cannot be talked out of.
  if (channel.workspace_id) {
    const stillHere = get(
      `SELECT 1 FROM workspace_members
        WHERE workspace_id = ? AND user_id = ? AND deleted_at IS NULL`,
      channel.workspace_id, userId,
    );
    if (!stillHere) return false;
  }
  if (!canSeeProject(userId, channel.project_id)) return false;
  if (!Number(channel.is_private)) return true;
  return parseIds(channel.members).includes(userId);
}

/**
 * Whether this person may see this project.
 *
 * **"Public" means everyone in the project's own workspace.** The screen that
 * sets it says so — *Everyone in the workspace* — and it has never meant
 * everyone with an account on the instance. This used to return `true` for a
 * public project without asking whose workspace it was in, which is only ever
 * safe because most callers had already scoped the query by workspace before
 * asking. Most is not all: an MCP lookup by raw id had not, and a stranger
 * holding a task's uuid could read, change and delete it.
 *
 * So membership is checked here, at the one place every caller goes through,
 * rather than trusted to hold at twenty of them. A project id is a claim about
 * a row anywhere in the database; this is the function that turns it into a
 * question about the person asking.
 */
export function canSeeProject(userId: string, projectId: string | null | undefined): boolean {
  if (!projectId) return true;
  const project = get<Row>(`SELECT workspace_id, visibility FROM projects WHERE id = ?`, projectId);
  if (!project) return false;
  const member = get(
    `SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND deleted_at IS NULL`,
    project.workspace_id, userId,
  );
  if (!member) return false;
  if (project.visibility === 'public') return true;
  return !!get(`SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ? AND deleted_at IS NULL`, projectId, userId);
}

/**
 * The projects this person may see, as a subquery.
 *
 * The same rule as `canSeeProject` above, said in SQL — and it lives next to
 * it rather than in whichever file needed it first, so that changing one
 * without seeing the other takes deliberate effort. `openEnvironmentSql` in
 * the secrets rules is the same idea for the same reason.
 *
 * The placeholders are the caller's to name because the two callers bind
 * differently: a pull is one prepared statement with numbered parameters, a
 * REST listing appends `?` in the order it pushes them.
 */
export const visibleProjectsSql = (workspace = '?', user = '?'): string => `
  SELECT p.id FROM projects p
   WHERE p.workspace_id = ${workspace}
     AND (p.visibility = 'public'
          OR EXISTS (SELECT 1 FROM project_members m
                      WHERE m.project_id = p.id AND m.user_id = ${user} AND m.deleted_at IS NULL))`;

/**
 * A row that is somebody's words, and what an edit to it may change.
 *
 * Two entities are this: a chat message and a comment. They have the same three
 * rules — the body may be rewritten and the rewrite is *stamped*, a short list
 * of columns is fixed for ever, and a reactions map is reconciled rather than
 * taken — and they had them as two copies, because the second was written by
 * reading the first.
 *
 * What that cost, in one commit: `edited_at` sat in `fields` on both (so the
 * stamp a docblock promised was merely *added to* whatever a client sent), and
 * the parsing of a fixed JSON column existed in the reactions branch of each
 * copy and in neither of the fixed-field loops — so a refused `anchor` went
 * back to the client as a raw string where an object is declared. One bug in
 * both halves, one bug in one half, and no rule here that could have found
 * either. `CLAUDE.md` says to move the shared thing down; this is it.
 *
 * `fixed` is the per-entity part and the only one: which columns an edit may
 * not touch. Everything else is read off the registry.
 */
export function settleAuthored(
  entity: EntityName,
  values: Record<string, unknown>,
  existing: Row,
  forced: Record<string, unknown>,
  opts: WriteOpts,
  fixed: readonly string[],
): void {
  for (const field of fixed) {
    if (values[field] === undefined || values[field] === existing[field]) continue;
    // `values` takes the stored column; `forced` takes the shape a client
    // speaks, and for a JSON column those differ. `forced` is applied straight
    // into the pushing client's own row (`applyChanges` in the web `sync.ts`),
    // so a raw string there is a string where an object is declared.
    values[field] = existing[field];
    forced[field] = isJsonField(entity, field) ? asJson(existing[field]) : existing[field];
  }

  // Stamped here rather than trusted: "edited" is a claim about this server's
  // clock, and a client that can set it is a client that can deny it.
  // `updated_at` cannot answer the question either — a reaction moves that too,
  // so a row somebody merely liked would read as rewritten.
  if (values.body !== undefined && String(values.body) !== String(existing.body ?? '')) {
    values.edited_at = Date.now();
    forced.edited_at = values.edited_at;
  }

  // A reaction is your own name in a list beside somebody's words, and only
  // yours is yours to move — see `reconcileReactions`.
  if (values.reactions !== undefined && !opts.system) {
    const settled = JSON.stringify(reconcileReactions(values.reactions, existing.reactions, opts.actorId));
    if (settled !== values.reactions) {
      values.reactions = settled;
      forced.reactions = JSON.parse(settled);
    }
  }
}

/** A stored JSON column as the value a client speaks, or `null` if it cannot be read. */
const asJson = (raw: unknown): unknown => {
  if (typeof raw !== 'string') return raw ?? null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

/**
 * Whether somebody runs this workspace.
 *
 * Here beside the `canSee*` family rather than in the one module that happened
 * to need it first. It was a four-line predicate at the top of the chat rules,
 * and the moment a second module had to ask the same question — who may take
 * down a note an outsider left through a share link — the choice was between
 * copying it and moving it down. `CLAUDE.md` says which, and the `canSeePage`
 * note below says what the fifth copy of a rule costs.
 */
export const isWorkspaceAdmin = (workspaceId: string, userId: string): boolean => !!get(
  `SELECT 1 FROM workspace_members
    WHERE workspace_id = ? AND user_id = ? AND role IN ('owner', 'admin') AND deleted_at IS NULL`,
  workspaceId, userId,
);

/**
 * Whether somebody may see a task, and therefore everything hanging off it.
 *
 * Three rows hang off a task and carry no `project_id` of their own — a
 * comment, an attachment and a relation. Every guard that asks "which project
 * is this in" read `row.project_id` on them, got `undefined`, and handed
 * `canSeeProject` a null it answers `true` to. So the guard on those three ran
 * and refused nobody: a workspace member could list, read, patch and delete
 * the comments and attachments of a project they are not on — and fetch the
 * bytes behind them, which for a screenshot is the whole of the disclosure.
 *
 * The pull filter had the rule right the entire time (`filterFor` in
 * `sync/routes/sync.ts`), which is what makes this a gap rather than a
 * decision: the same question was answered two ways depending on which door
 * you came through.
 *
 * A task that is not there answers `false`, matching that filter: a row
 * pointing at nothing is nobody's, and it is not a reason to hand it over.
 * Deletion is deliberately not asked about — a deleted task's comments still
 * have to reach the devices that hold them.
 */
export function canSeeTask(userId: string, taskId: string | null | undefined): boolean {
  if (!taskId) return false;
  const task = get<Row>(`SELECT project_id FROM tasks WHERE id = ?`, taskId);
  if (!task) return false;
  return canSeeProject(userId, String(task.project_id));
}

/**
 * The same question in SQL, for a listing that has to stay one query.
 *
 * Asked as a clause rather than as `canSeeTask` per row because `limit` should
 * count rows the caller may actually have — the reason the channel, page and
 * secret clauses in `routes/entities.ts` are SQL too. A page trimmed
 * afterwards is a page that lies about how much is left, and on a comment list
 * bounded at a thousand it would also be a thousand lookups.
 */
export const visibleTaskSql = (column: string, workspace = '?', user = '?'): string => `
  EXISTS (SELECT 1 FROM tasks t
           WHERE t.id = ${column}
             AND t.project_id IN (${visibleProjectsSql(workspace, user)}))`;

/**
 * Whether somebody may read a page, over a row somebody already holds.
 *
 * Two halves, and a page is the only row that needs both. It follows its
 * project the way everything else does — and it can *also* be private inside a
 * project everybody can see, which is what `access` means: its author and
 * nobody else. A check that asks only the first half hands out somebody's
 * private notes; one that asks only the second hands out a closed project's
 * handbook.
 *
 * This lives here, beside `canSeeTask` and `canSeeBudget`, because it had been
 * written down four times — the REST guard, the pull filter, MCP's `canSeePage`
 * and `visiblePagesSql` — and the fifth door, `canSeeFile`, did not have it and
 * served the bytes behind a private page to any member of the workspace. That
 * is the shape this repository has been bitten by twice: the same question
 * answered differently depending on which door you came through. Moving the
 * rule down is what `CLAUDE.md` says to do about that, and it is cheaper than
 * a fifth copy that agrees today.
 *
 * The two SQL spellings stay, for the reason `visibleTaskSql` above stays:
 * a `LIMIT` over an unfiltered query returns rows and then hides some of them,
 * which is a listing that silently gets shorter the more private work a
 * workspace does. They are the same rule, and they are checked against this one
 * by `page-files.test.ts` and `isolation.test.ts` rather than by inspection.
 */
export function pageIsVisible(userId: string, page: Row): boolean {
  if (page.project_id && !canSeeProject(userId, String(page.project_id))) return false;
  return page.access !== 'private' || page.created_by === userId;
}

/**
 * The same question by id, for a caller holding only that.
 *
 * A page that is not there answers `false`, matching `canSeeTask` and the pull
 * filter: a row pointing at nothing is nobody's, and it is not a reason to hand
 * anything over. Deletion is deliberately not asked about — a deleted page's
 * attachments still have to reach the devices that hold them.
 */
/** A board on a canvas, by id: exactly whether its page may be seen. */
export function canSeeBoard(userId: string, boardId: string): boolean {
  const board = get<Row>(`SELECT page_id FROM artboards WHERE id = ?`, boardId);
  return !!board && canSeePage(userId, String(board.page_id));
}

export function canSeePage(userId: string, pageId: string | null | undefined): boolean {
  if (!pageId) return false;
  const page = get<Row>(`SELECT project_id, access, created_by FROM pages WHERE id = ?`, pageId);
  if (!page) return false;
  return pageIsVisible(userId, page);
}

/**
 * The same question in SQL, for the pull filter that has to stay one query.
 *
 * The third spelling of the rule and the last one, and it is here beside the
 * other two rather than inside `sync.ts` so that a reader comparing them does
 * not have to open three files. `visibleTaskSql` above is the same arrangement
 * for the same reason.
 *
 * `user` appears twice: once for the project membership and once for the page's
 * own author. A caller passing numbered parameters has to pass the same one
 * both times — which is why it takes them rather than assuming `?`.
 */
export const visiblePageSql = (column: string, workspace = '?', user = '?'): string => `
  EXISTS (SELECT 1 FROM pages pg
           WHERE pg.id = ${column}
             AND (pg.access <> 'private' OR pg.created_by = ${user})
             AND (pg.project_id IS NULL
                  OR pg.project_id IN (${visibleProjectsSql(workspace, user)})))`;

/**
 * The subjects whose visibility is their own three-state project scope.
 *
 * Named here beside the rule rather than inferred from the columns, for the
 * reason `TASK_BOUND` in `routes/entities.ts` is named: "has `projects` and
 * `project_id`" is a fact about four tables, and a list of four is easier to
 * check against the schema than a predicate is.
 */
const SCOPED_SUBJECTS = {
  cycle: 'cycles',
  module: 'modules',
  kpi: 'kpis',
  budget: 'budgets',
} as const;

/**
 * Subjects that belong to the whole workspace, and the table that holds them.
 *
 * A product and a component carry no project at all — the pull filter has no
 * clause for either, so a device mirrors every one in the workspace — which
 * makes membership the whole of the rule.
 */
const WORKSPACE_SUBJECTS = {
  product: 'products',
  component: 'components',
} as const;

/**
 * Membership of the workspace the row is in.
 *
 * The whole rule for a product and a component, and the second half of it for a
 * decision that belongs to no project. It is asked rather than assumed, and the
 * row still has to exist, for the reason `canSeeProject` above has a paragraph
 * about: an id is a claim about a row anywhere in the database, and every caller
 * here *does* scope by workspace first — which is exactly what was true on the
 * day that stopped being enough.
 */
function canSeeWorkspaceRow(userId: string, table: 'products' | 'components' | 'decisions', id: string): boolean {
  const row = get<Row>(`SELECT workspace_id FROM ${table} WHERE id = ?`, id);
  if (!row) return false;
  return !!get(
    `SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ? AND deleted_at IS NULL`,
    row.workspace_id, userId,
  );
}

/**
 * Whether somebody may see the thing a file is attached to.
 *
 * **This is the rule, and there is one of it.** An attachment has never had a
 * visibility of its own — it inherits whatever it hangs on — and that sentence
 * used to be implemented four times: in the pull filter, in the REST guard, in
 * `canSeeFile` below, and in MCP's `findAttachment`. Each copy walked
 * `task_id`, then `page_id`, then `comment_id`, and each one ended in a
 * `return true` for the case its author had not thought about. Two of those
 * `return true`s were disclosures, both recorded in `TODO.md`.
 *
 * So every door now asks this, and a subject that is not named in
 * `ATTACHMENT_SUBJECTS` cannot be attached to in the first place. A kind with
 * no case here is a **refusal** rather than a fall-through: that is the whole
 * lesson of the two bugs, and it is why the `default` is `false` and not the
 * other thing.
 *
 * `deleted_at` is deliberately not asked about, matching `canSeeTask` and
 * `canSeePage`: a deleted decision's attachments still have to reach the
 * devices that hold them, or a restore from the trash comes back empty.
 */
export function canSeeSubject(userId: string, kind: AttachmentSubject, id: string): boolean {
  switch (kind) {
    case 'task':
      return canSeeTask(userId, id);
    case 'page':
      return canSeePage(userId, id);
    case 'comment': {
      // A comment hangs off one of the other two, so it is the only subject
      // that asks this question again one floor down. A comment on neither is
      // not a thing the write path can produce.
      const comment = get<Row>(`SELECT task_id, page_id FROM comments WHERE id = ?`, id);
      if (!comment) return false;
      if (comment.task_id) return canSeeTask(userId, String(comment.task_id));
      if (comment.page_id) return canSeePage(userId, String(comment.page_id));
      return false;
    }
    case 'project':
      return canSeeProject(userId, id);
    case 'decision': {
      const decision = get<Row>(`SELECT project_id FROM decisions WHERE id = ?`, id);
      if (!decision) return false;
      // A decision with no project is the workspace's, which is the pull
      // filter's reading of the same column — and `canSeeProject(null)` answers
      // `true` without asking whose workspace it is, so the membership half is
      // asked here rather than left to the caller.
      return decision.project_id
        ? canSeeProject(userId, String(decision.project_id))
        : canSeeWorkspaceRow(userId, 'decisions', id);
    }
    case 'cycle':
    case 'module':
    case 'kpi':
    case 'budget':
      // `liveOnly: false` — see the paragraph in `canSeeScoped` and the
      // `deleted_at` note in this function's own docblock.
      return canSeeScoped(userId, SCOPED_SUBJECTS[kind], id, false);
    case 'product':
    case 'component':
      return canSeeWorkspaceRow(userId, WORKSPACE_SUBJECTS[kind], id);
    // The members' and no guest's, as the pull has it: `case 'incident'` there.
    case 'incident':
      return !!get(
        `SELECT 1 FROM incidents i JOIN workspace_members m ON m.workspace_id = i.workspace_id AND m.user_id = ? AND m.role <> 'guest' AND m.deleted_at IS NULL
          WHERE i.id = ?`, userId, id,
      );
    default:
      return false;
  }
}

/**
 * Whether somebody may know by name what brought a change about.
 *
 * It can be somewhere they may not look: the task that got later, a private
 * project's rule or button that sent this one on, a connection of its own.
 * "Layoffs, round two" is a sentence about a project, whichever task it was
 * done to and wherever that task is now. That it was a rule is said to
 * everybody, by the door, and its name and id to whoever may open where it
 * belongs. Asked by everything that names a cause: the trail, the change log,
 * a notice, a call to a receiver.
 */
export function knowsCause(userId: string, door: unknown, ref: unknown): boolean {
  if (!ref) return true;
  if (door === 'cascade') return canSeeTask(userId, String(ref));
  // By the row and not by the door: a button pressed by an assistant comes through the assistant's.
  const table = door === 'hook' ? 'webhooks' : 'automations';
  return canSeeProject(userId, get<Row>(`SELECT project_id FROM ${table} WHERE id = ?`, ref)?.project_id as string | null | undefined);
}

/** A line of the trail as one reader may have it: without the name behind it, or the project a task was in, where those are not theirs. */
export function lineFor(userId: string, line: Row): Row {
  const out: Row = { ...line, project_id: canSeeProject(userId, line.project_id as string | null) ? line.project_id : null };
  if (!knowsCause(userId, line.via, line.cause_id)) Object.assign(out, { cause_id: null, cause_name: null });
  if (line.field === 'project_id') {
    for (const side of ['old_value', 'new_value']) if (!canSeeProject(userId, line[side] as string | null)) out[side] = null;
  }
  return out;
}

/**
 * Whether somebody may fetch the bytes behind a hash.
 *
 * The file route asked only whether the hash had a row in a workspace of
 * theirs, which is how a member who could not open a private project could
 * still download every screenshot attached to it. A blob is shared — the store
 * is content-addressed, so one hash can hang off several things in several
 * workspaces — so the question is whether **any** of the places it hangs is
 * one they may have, exactly the shape the workspace check above already had.
 *
 * **Bytes nobody has attached stay the workspace's.** An avatar, a workspace
 * logo, an image pasted into a chat message: `storeFile` writes those with no
 * attachment row at all, and there is no narrower rule available for them than
 * the one that was there before. Requiring an attachment row would have made
 * every avatar on the instance a 403.
 *
 * It used to walk the three link columns itself and ended in a `return true`
 * for anything it did not recognise — which is how a page-bound attachment came
 * to be served to the whole workspace. The walk is now `attachmentSubject` and
 * the rule is `canSeeSubject`, both of them in one place, and an unrecognised
 * subject is a refusal. A row whose `subject_kind` this build cannot name reads
 * as *no* subject, so it counts for nothing here rather than for everything:
 * `some` over an empty answer is `false`, and a hash with no usable row left
 * falls to the loose-bytes case above only when it never had one.
 *
 * The join is `checksum` and never `url`. A client may write `url` — it is a
 * registry field — so a member could otherwise mint an attachment row on a
 * task they *can* see, point its URL at a hash they cannot, and be let
 * through. `checksum` is not a registry field, so the write path drops it from
 * anything a client sends and only `storeFile`, which has the bytes in hand,
 * ever sets it.
 */
export function canSeeFile(userId: string, hash: string): boolean {
  const rows = all<Row>(
    `SELECT task_id, page_id, comment_id, subject_kind, subject_id FROM attachments
      WHERE checksum = ? AND deleted_at IS NULL`,
    hash,
  );
  if (!rows.length) return true;
  return rows.some((row) => {
    const subject = attachmentSubject(row);
    // An attachment row that names nothing is the loose case again — one row of
    // it rather than none — and it is the avatar, not a refusal.
    if (!subject) return !row.subject_kind && !row.subject_id;
    return canSeeSubject(userId, subject.kind, subject.id);
  });
}

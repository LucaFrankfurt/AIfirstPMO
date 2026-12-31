/**
 * The single source of truth for everything that syncs.
 *
 * Server and client both derive their storage, validation and merge rules from
 * this registry, so adding a field is a one-line change in one place.
 */

export type EntityName =
  | 'user'
  | 'member'
  | 'team'
  | 'teamMember'
  | 'project'
  | 'projectMember'
  | 'state'
  | 'field'
  | 'fieldValue'
  | 'baseline'
  | 'budget'
  | 'budgetLine'
  | 'budgetActual'
  | 'budgetScenario'
  | 'product'
  | 'productGroup'
  | 'productPrice'
  | 'productCost'
  | 'productContributor'
  | 'productCapability'
  | 'productPart'
  | 'promotion'
  | 'productScenario'
  | 'productLink'
  | 'roadmapView'
  | 'dashboard'
  | 'rate'
  | 'vendor'
  | 'component'
  | 'move'
  | 'share'
  | 'label'
  | 'task'
  | 'relation'
  | 'cycle'
  | 'module'
  | 'kpi'
  | 'kpiTarget'
  | 'kpiReading'
  | 'decision'
  | 'decisionOption'
  | 'decisionVote'
  | 'meeting'
  | 'agendaItem'
  | 'application'
  | 'incident'
  | 'incidentUpdate'
  | 'pageStatus'
  | 'pageType'
  | 'page'
  | 'artboard'
  | 'comment'
  | 'attachment'
  | 'view'
  | 'timeEntry'
  | 'template'
  | 'automation'
  | 'webhook'
  | 'notification'
  | 'activity'
  | 'intake'
  | 'channel'
  | 'message'
  | 'channelRead'
  | 'mailbox'
  | 'secret'
  | 'environment'
  | 'purge'
  | 'widget'
  | 'conversation'
  | 'conversationMessage'
  | 'testBrief'
  | 'testRun'
  | 'codeRef';

export interface EntityDef {
  /** SQL table name. */
  table: string;
  /** Mutable fields that participate in last-writer-wins merging. */
  fields: readonly string[];
  /** Fields only the server may write. Clients that try are ignored. */
  serverOnly?: readonly string[];
  /**
   * Fields that never leave the server at all — not written by a client and
   * not sent to one. A signing secret is the case: the receiver has it, and
   * nobody's browser needs it.
   */
  secret?: readonly string[];
  /** Entity rows are never created or edited by clients. */
  readOnly?: boolean;
  /** Rows belong to a single user and are not shared with the workspace. */
  private?: boolean;
  /**
   * Fields only the row's owner reads while the row is not shared: `owner`
   * names the column holding the owner, `shared` the 0/1 column saying whether
   * it is shared, `fields` what the others are sent blank.
   *
   * Blanked rather than left out of the pull. A row the pull stops sending is
   * a row every other device keeps as it last was — so a view somebody made
   * private would stay on their colleagues' devices, name and filters
   * included, for ever. Sent blank, the same update that made it private
   * overwrites what they held. `serializeFor` applies it, on every door.
   */
  ownerOnlyUnlessShared?: { owner: string; shared: string; fields: readonly string[] };
  /**
   * An address that is itself the key to what is behind it, sent whole to the
   * workspace's owners and admins and as its host to everybody else: `field`
   * holds the address, `quotedIn` names the columns whose text may repeat it.
   *
   * Shortened rather than left out, for two reasons. A list that says where a
   * hook leads is worth having, and a row the pull stops sending is a row a
   * device keeps as it last was — here with the whole address in it.
   * `serializeFor` applies it, on every door.
   */
  addressForAdmins?: { field: string; quotedIn: readonly string[] };
  /**
   * Fields holding a project the row points into rather than belongs to. Sent
   * empty to whoever may not open that project: that it exists is already more
   * than they were told.
   */
  opensProject?: readonly string[];
  /**
   * Keys inside a JSON column that the server wrote for itself, by the list in
   * it whose entries carry them. No reader is sent them, and none has a use for
   * them: a client saves the column whole and they are worked out again.
   */
  unsaid?: Readonly<Record<string, { list: string; keys: readonly string[] }>>;
  /**
   * Writable by a guest, who may otherwise write nothing at all.
   *
   * Only for a row that is **entirely about the person writing it** and is not
   * content anybody else will read. A read marker is the case: it says "I have
   * got this far", it is private to them, and without it a guest's unread count
   * climbs and can never come down — a number that cannot reach zero is worse
   * than no number.
   *
   * This is deliberately narrow. It is not "guests may write some things"; it
   * is "a note somebody keeps about themselves is not content".
   */
  guestWritable?: boolean;
  /**
   * A row of this entity may belong to **no workspace at all**.
   *
   * Almost everything here is inside an organisation: a task, a page, a label
   * only mean anything within one, and `workspace_id` is how sync, permissions
   * and export all find them. A direct conversation is not. It is between two
   * people, who may have no workspace in common and may each have several, and
   * filing it under one of them would mean it disappeared when they switched —
   * or, worse, that it could not exist at all until somebody invited somebody.
   *
   * So a direct channel carries `workspace_id = NULL`, and so do its messages
   * and read markers. Named here rather than special-cased in the four places
   * that ask, so that the *next* query cannot forget the case.
   */
  crossWorkspace?: boolean;
  /** Columns holding JSON-encoded values. */
  json?: readonly string[];
  /**
   * Columns that are **merged** rather than replaced.
   *
   * Last-writer-wins is right for almost everything: a title has one value and
   * the newer one is it. A page body does not — two people typing at once want
   * both changes, and picking one of them is a merge in name only. A field
   * named here carries a state-based CRDT and is combined with what is already
   * stored, on the server and on every device. See `text-crdt.ts`.
   */
  crdt?: readonly string[];
}

export const ENTITIES = {
  user: {
    table: 'users',
    fields: ['name', 'email', 'avatar_url', 'timezone', 'locale', 'bio', 'digest'],
    readOnly: true,
  },
  member: {
    table: 'workspace_members',
    fields: ['workspace_id', 'user_id', 'role'],
    readOnly: true,
  },
  team: {
    table: 'teams',
    fields: ['workspace_id', 'name', 'key', 'description', 'icon', 'color', 'archived'],
  },
  teamMember: {
    table: 'team_members',
    fields: ['workspace_id', 'team_id', 'user_id', 'role'],
  },
  project: {
    table: 'projects',
    fields: [
      'workspace_id', 'team_id', 'parent_id', 'name', 'key', 'description', 'icon', 'color',
      'lead_id', 'start_date', 'target_date', 'status', 'visibility', 'archived',
      'default_state_id', 'default_view_id', 'arrival_state_id', 'rule_channels', 'working_days', 'sort_order', 'is_container',
    ],
    /** Which workspace rules a private project lets in: written by its own route, which knows the version somebody read. */
    serverOnly: ['rules_let_in'],
    json: ['working_days', 'rule_channels', 'rules_let_in'],
  },
  projectMember: {
    table: 'project_members',
    fields: ['workspace_id', 'project_id', 'user_id', 'role'],
  },
  state: {
    table: 'states',
    fields: [
      'workspace_id', 'project_id', 'name', 'group_key', 'color', 'sort_order',
      'wip_limit', 'allowed_roles', 'needs', 'needs_mode', 'is_testing',
    ],
    json: ['allowed_roles', 'needs'],
  },
  /** A field a project adds to its tasks. Every task in the project is asked. */
  /**
   * A question tasks are asked. Scoped exactly as a cycle is — one project's
   * own, every project's, or a list — so one field can be asked in several
   * projects and a task moving between them keeps its answers. See
   * `coversProject` in `scope.ts`.
   */
  field: {
    table: 'custom_fields',
    fields: [
      'workspace_id', 'project_id', 'projects', 'name', 'kind', 'options',
      'help', 'required', 'show_in_table', 'archived', 'sort_order',
    ],
    json: ['options', 'projects'],
  },
  /**
   * One task's answer to one field. Its own row rather than a map on the task,
   * so two people filling in two different fields on the same task merge
   * instead of overwriting each other. The id is derived from the pair, so two
   * devices answering the same field offline converge on one row rather than
   * two.
   */
  fieldValue: {
    table: 'field_values',
    fields: ['workspace_id', 'project_id', 'task_id', 'field_id', 'value'],
  },
  label: {
    table: 'labels',
    fields: ['workspace_id', 'project_id', 'name', 'color', 'description', 'applies_to'],
  },
  task: {
    table: 'tasks',
    fields: [
      'workspace_id', 'project_id', 'title', 'description', 'state_id', 'priority',
      'assignees', 'labels', 'parent_id', 'cycle_id', 'module_id', 'estimate',
      'start_date', 'due_date', 'sort_order', 'completed_at', 'archived', 'created_by',
      'subscribers', 'recurrence', 'recurred_from', 'agenda_item_id', 'reviewer_id', 'template_id',
    ],
    serverOnly: ['number', 'identifier', 'state_since', 'touched_at', 'rule_id'],
    json: ['assignees', 'labels', 'subscribers'],
  },
  /**
   * A plan, kept. Dates as they were on the day it was taken, so the chart can
   * draw what was promised behind what is happening.
   */
  baseline: {
    table: 'baselines',
    fields: ['workspace_id', 'project_id', 'name', 'taken_at', 'entries'],
    json: ['entries'],
  },
  /**
   * An envelope of money over a period, scoped exactly as a cycle is:
   * `project_id` set is one project's own, `project_id` null with an empty
   * `projects` is the whole workspace, and `projects` non-empty is exactly
   * those. See `coversProject` in `scope.ts`.
   */
  budget: {
    table: 'budgets',
    fields: [
      'workspace_id', 'project_id', 'projects', 'name', 'description', 'currency',
      'approved', 'period_start', 'period_end', 'status', 'owner_id', 'archived', 'sort_order',
    ],
    json: ['projects'],
  },
  /**
   * One planned cost. Its own row rather than an array on the budget, so two
   * people editing two lines from two devices merge instead of one of them
   * winning the whole plan — the same reason `fieldValue` is a row.
   */
  budgetLine: {
    table: 'budget_lines',
    fields: [
      'workspace_id', 'budget_id', 'name', 'category', 'kind', 'amount', 'recurrence',
      'starts_on', 'ends_on', 'vendor', 'confidence', 'allocations', 'note', 'sort_order',
    ],
    json: ['allocations'],
  },
  /** Money that actually moved. `line_id` null is a cost nobody planned for. */
  budgetActual: {
    table: 'budget_actuals',
    fields: [
      'workspace_id', 'budget_id', 'line_id', 'description', 'category', 'amount',
      'spent_on', 'stage', 'vendor', 'reference', 'allocations', 'note',
    ],
    /** Who filed it. Not the client's to claim — see `applyCreateDefaults`. */
    serverOnly: ['recorded_by'],
    json: ['allocations'],
  },
  /** A what-if over the plan. Never edits a line; see `applyScenario`. */
  budgetScenario: {
    table: 'budget_scenarios',
    fields: [
      'workspace_id', 'budget_id', 'name', 'description', 'adjustments', 'weights', 'sort_order',
    ],
    json: ['adjustments', 'weights'],
  },
  /**
   * The catalogue: what is sold, what it is worth, and what it costs to make.
   *
   * Ten tables and not one, for the reason a budget is four: a product has
   * several prices, several costs, several people, several parts when it is a
   * package and several pieces of work on the roadmap, and every one of those
   * lists is edited by two people from two devices. A `prices` array on the
   * product merges by one device winning the whole list; rows merge row by row.
   *
   * Workspace-scoped throughout, with no `project_id` anywhere. See `Product`
   * in `types.ts` for why a catalogue is the one thing here that is not about
   * some projects.
   */
  product: {
    table: 'products',
    fields: [
      'workspace_id', 'group_id', 'name', 'code', 'description', 'kind', 'status',
      'owner_id', 'currency', 'unit_label', 'scope_amount', 'scope_unit', 'capacity',
      'term_months', 'renewal', 'churn_bps', 'acquisition_cost',
      'capabilities', 'archived', 'sort_order',
      // The roadmap's. Added after the table synced — read through `stageOf`.
      'stage', 'target_stage', 'target_date', 'audience', 'limitations', 'watchers',
      'roadmap_hidden', 'roadmap_hidden_note',
    ],
    /*
     * The write path's, not a client's: when the rung last moved, and the work
     * total over everything linked, which only the server can count because
     * only the server can see every private project. See `recountWork`.
     */
    serverOnly: ['stage_changed_at', 'work_total', 'work_done', 'roadmap_hidden_at', 'roadmap_hidden_auto', 'roadmap_shown_at'],
    json: ['capabilities', 'watchers'],
  },
  productGroup: {
    table: 'product_groups',
    fields: ['workspace_id', 'name', 'description', 'owner_id', 'archived', 'sort_order'],
  },
  productPrice: {
    table: 'product_prices',
    fields: [
      'workspace_id', 'product_id', 'name', 'kind', 'amount', 'min_quantity',
      'recurrence', 'term_months', 'valid_from', 'valid_to', 'note', 'sort_order',
    ],
  },
  productCost: {
    table: 'product_costs',
    fields: [
      'workspace_id', 'product_id', 'name', 'category', 'basis', 'amount',
      'vendor', 'note', 'sort_order',
    ],
  },
  /** An external speaker or subcontractor. A person, not a cost line — see `types.ts`. */
  productContributor: {
    table: 'product_contributors',
    fields: [
      'workspace_id', 'product_id', 'name', 'role', 'organisation', 'email',
      'fee', 'fee_basis', 'note', 'sort_order',
    ],
  },
  productCapability: {
    table: 'product_capabilities',
    fields: ['workspace_id', 'name', 'description', 'archived', 'sort_order'],
  },
  /** One product inside a package. `part_id` is what is in it. */
  productPart: {
    table: 'product_parts',
    fields: ['workspace_id', 'product_id', 'part_id', 'quantity', 'sort_order'],
  },
  promotion: {
    table: 'promotions',
    fields: [
      'workspace_id', 'name', 'description', 'kind', 'value', 'starts_on', 'ends_on',
      'products', 'groups', 'spend', 'uplift_bps', 'status', 'owner_id', 'currency', 'sort_order',
    ],
    json: ['products', 'groups'],
  },
  /** A what-if over the catalogue. Never edits a price; see `simulate`. */
  productScenario: {
    table: 'product_scenarios',
    fields: ['workspace_id', 'product_id', 'name', 'description', 'assumptions', 'sort_order'],
    json: ['assumptions'],
  },
  /**
   * A piece of work that is part of a product. No `sort_order`: a product's
   * links are read in the order of what they point at — a milestone by its
   * date, a task by its project — and a second order beside that one would be
   * a second answer to "what comes next". See `ProductLink` in `types.ts`.
   */
  productLink: {
    table: 'product_links',
    fields: ['workspace_id', 'product_id', 'subject_kind', 'subject_id'],
  },
  /**
   * A way of looking at the roadmap, saved by name — "what sales may sell", "my
   * products", "late this quarter". `config` is the whole view, read through
   * `readRoadmapView` on every device, which is what lets a newer build add a
   * column without an older one choking on it.
   *
   * Its own table rather than a `view` row: those are views of *tasks*, with a
   * task's filters, layouts and grouping in columns of their own, and a roadmap
   * view put there would need a column to say which kind it is — a column on a
   * table every device has already synced, which is the trap in `CLAUDE.md`.
   *
   * A private one reaches the other devices in the workspace as a husk — its
   * name and its filters blank (`ownerOnlyUnlessShared`) — so that making a
   * view private takes it off the devices that had it while it was shared.
   */
  /**
   * What somebody keeps on their dashboard, in their order: one row per person
   * per workspace, under an id both derive (`dashboardId`), so two devices
   * setting it up at once make one row rather than two that disagree.
   *
   * Only ids of tiles: what a tile *is* lives in the build that draws it, and
   * an id this build does not know is kept and skipped rather than thrown
   * away — a newer phone's choice must survive an older laptop saving.
   */
  dashboard: {
    table: 'dashboards',
    fields: ['workspace_id', 'tiles', 'options'],
    serverOnly: ['user_id'],
    json: ['tiles', 'options'],
    private: true,
    // What a guest keeps an eye on is about them and read by nobody else.
    guestWritable: true,
  },
  roadmapView: {
    table: 'roadmap_views',
    fields: ['workspace_id', 'name', 'owner_id', 'shared', 'config', 'sort_order'],
    json: ['config'],
    ownerOnlyUnlessShared: { owner: 'owner_id', shared: 'shared', fields: ['name', 'config'] },
  },
  /**
   * A link that lets somebody outside the workspace read one thing.
   *
   * The token is the whole of the authorisation, so it is generated by the
   * server and never accepted from a client — a share whose secret the caller
   * chose is a share somebody else can guess.
   */
  share: {
    table: 'shares',
    fields: [
      'workspace_id', 'project_id', 'kind', 'page_id', 'view_id',
      'name', 'expires_at', 'include_done', 'allow_comments', 'created_by',
    ],
    serverOnly: ['token', 'views', 'last_seen_at'],
  },
  relation: {
    table: 'task_relations',
    fields: ['workspace_id', 'task_id', 'related_task_id', 'kind', 'lag'],
  },
  /**
   * A sprint. `project_id` set is one project's own; `project_id` null with an
   * empty `projects` is every project in the workspace; `projects` non-empty is
   * exactly those. See `coversProject` in `cycles.ts` — the empty list meaning
   * *everything* is the same rule `channel.members` follows.
   */
  cycle: {
    table: 'cycles',
    fields: ['workspace_id', 'project_id', 'projects', 'name', 'description', 'start_date', 'end_date', 'status'],
    json: ['projects'],
  },
  /**
   * A milestone. Scoped exactly as a cycle is: `project_id` set is one
   * project's own, `project_id` null with an empty `projects` is every project
   * in the workspace, and `projects` non-empty is exactly those. See
   * `coversProject` in `scope.ts`.
   */
  /**
   * A number somebody watches. The definition only — the measurements and the
   * targets are rows of their own, for the reason `budgetLine` is a row: two
   * people recording two readings from two devices should merge, not overwrite.
   */
  kpi: {
    table: 'kpis',
    fields: [
      'workspace_id', 'project_id', 'projects', 'name', 'description', 'unit', 'unit_label',
      'decimals', 'direction', 'baseline', 'cadence', 'owner_id', 'archived', 'sort_order',
    ],
    json: ['projects'],
  },
  /** What it has to reach, and by when. `module_id` set means "by that milestone". */
  kpiTarget: {
    table: 'kpi_targets',
    fields: ['workspace_id', 'kpi_id', 'module_id', 'due_on', 'value', 'note', 'sort_order'],
  },
  /** One measurement. */
  kpiReading: {
    table: 'kpi_readings',
    fields: ['workspace_id', 'kpi_id', 'measured_on', 'value', 'source', 'note'],
  },
  /**
   * A question with options on it.
   *
   * `voters` is `serverOnly` for the reason `budgetActual.recorded_by` is: it
   * is the write path's own count of the rows underneath, and a client that
   * could set it could report a turnout that never happened. The same goes for
   * `created_by` — who asked the question is the one line of provenance a
   * ballot has.
   */
  decision: {
    table: 'decisions',
    fields: [
      'workspace_id', 'project_id', 'task_id', 'question', 'description',
      'mode', 'visibility', 'status', 'closes_at', 'sort_order',
    ],
    serverOnly: ['created_by', 'voters', 'announced_at'],
  },
  /** One thing that can be chosen. `tally` is counted by the write path. */
  decisionOption: {
    table: 'decision_options',
    fields: ['workspace_id', 'decision_id', 'label', 'description', 'sort_order'],
    serverOnly: ['tally'],
  },
  /**
   * One person's vote for one option.
   *
   * `voter_id` never comes off the wire: it is whoever the write arrived as,
   * the way `channelRead.user_id` is. A vote a client could file under somebody
   * else's name is not a vote, and the id is derived from it — see `voteId` —
   * so letting one through would also let a client overwrite a row that is not
   * theirs.
   */
  decisionVote: {
    table: 'decision_votes',
    fields: ['workspace_id', 'decision_id', 'option_id'],
    serverOnly: ['voter_id'],
  },
  /**
   * A meeting. `created_by` is the write path's, as a ballot's asker is.
   *
   * `minutes_page_id` is an ordinary field rather than a server-only one: the
   * screen files the minutes as a page itself, offline included, and then says
   * where it put them. The reference is checked like any other — see
   * `SCOPED_REFERENCES` in the write path.
   */
  meeting: {
    table: 'meetings',
    fields: [
      'workspace_id', 'title', 'description', 'starts_at', 'location', 'attendees',
      'status', 'repeats', 'minutes_page_id',
    ],
    serverOnly: ['created_by'],
    json: ['attendees'],
  },
  /**
   * One point on an agenda.
   *
   * `notes_body` is merged rather than replaced — the same arrangement as a
   * page's `body`, for the same reason: the minutes are written by several
   * people at once, during the meeting, and last-writer-wins would keep one of
   * them. `notes` is what the merged state reads as and is derived by the
   * write path; see `settleCrdtText`.
   */
  agendaItem: {
    table: 'agenda_items',
    fields: [
      'workspace_id', 'meeting_id', 'title', 'description', 'projects', 'assignees', 'status',
      'notes', 'notes_body', 'carried_from', 'sort_order',
    ],
    serverOnly: ['created_by'],
    json: ['projects', 'assignees', 'notes_body'],
    crdt: ['notes_body'],
  },
  /** Something that can break, as the people affected would name it. See `Application`. */
  application: {
    table: 'applications',
    fields: ['workspace_id', 'name', 'description', 'owner_id', 'criticality', 'component_id', 'archived', 'sort_order'],
  },
  /**
   * Something that stopped working.
   *
   * `number` and `identifier` are the write path's, as a task's are: a client
   * offline cannot know which number is next, and two devices that both guessed
   * would mint the same `INC-7` twice. `resolved_at` and `closed_at` are stamped
   * when the status says so, and `announced_at` is the marker that stops a P1
   * from telling the workspace twice — none of them a client's to claim.
   */
  incident: {
    table: 'incidents',
    fields: [
      'workspace_id', 'summary', 'description', 'status', 'priority', 'impact', 'urgency', 'category',
      'major', 'applications', 'manager_id', 'responders', 'reported_by',
      'started_at', 'detected_at', 'ended_at', 'financial_impact', 'currency', 'affected_users',
      'resolution_code', 'resolution', 'root_cause', 'pages', 'tasks',
    ],
    serverOnly: ['number', 'identifier', 'resolved_at', 'closed_at', 'created_by', 'announced_at'],
    json: ['applications', 'responders', 'pages', 'tasks'],
  },
  /**
   * One line on an incident's timeline. `author_id` is whoever the write
   * arrived as — the vote's rule — and a `change` line is only ever the
   * server's: see the incident rules.
   */
  incidentUpdate: {
    table: 'incident_updates',
    fields: ['workspace_id', 'incident_id', 'kind', 'body', 'occurred_at', 'field', 'old_value', 'new_value'],
    serverOnly: ['author_id'],
  },
  module: {
    table: 'modules',
    fields: [
      'workspace_id', 'project_id', 'projects', 'name', 'description', 'lead_id',
      'start_date', 'target_date', 'status', 'sort_order',
    ],
    json: ['projects'],
  },
  /**
   * How finished a page is, in a workspace's own words.
   *
   * Workspace-scoped where `state` is project-scoped, because a wiki crosses
   * projects: the handbook belongs to nobody and still has to be somewhere on
   * the ladder. `kind` travels beside `name` so that renaming a rung does not
   * take its meaning with it — the export marker and the tidy screen ask the
   * kind, never the word.
   */
  pageStatus: {
    table: 'page_statuses',
    fields: ['workspace_id', 'name', 'kind', 'color', 'sort_order'],
  },
  /** What kind of document a page is, in a workspace's own words. See `PageType`. */
  pageType: {
    table: 'page_types',
    fields: ['workspace_id', 'name', 'icon', 'color', 'sort_order'],
  },
  page: {
    table: 'pages',
    fields: [
      'workspace_id', 'project_id', 'parent_id', 'title', 'icon', 'content', 'format', 'body',
      'sort_order', 'archived', 'access', 'labels', 'watchers', 'is_template', 'public_knowledge', 'public_url',
      'created_by', 'cover_url', 'status_id', 'type_id', 'pinned', 'superseded_by', 'series', 'layout',
    ],
    /*
     * What "Final" was said about, and whether the text has moved since. The
     * server's to write: the version it names lives in a table no device
     * holds, so a client could only ever claim it.
     */
    serverOnly: ['settled_version_id', 'settled_drift'],
    json: ['labels', 'watchers', 'body'],
    /**
     * `body` is the page text as a CRDT and `content` is what it reads as.
     * Keeping both means every other thing that touches a page — search, export,
     * the share document, the markdown renderer, the API — carries on reading
     * plain text and knows nothing about any of this.
     */
    crdt: ['body'],
  },
  /**
   * One board on a canvas page: a whole HTML document, drawn at a place on the
   * page, or a sticky note beside the boards.
   *
   * A row per board rather than one document per canvas, and the reason is the
   * grain of the edits. Moving a board is `x` and `y`, and per-field
   * last-writer-wins is exactly right for that — two people moving two boards
   * never touch the same field, and two people dragging one board end with it
   * where the later one let go. A canvas kept as one merged text would send
   * every board on every drag, and merge a coordinate as characters.
   *
   * The board's HTML is `body` as a CRDT and `content` as what it reads as, the
   * arrangement a page's text has, so two people editing one board both keep
   * their changes and everything else reads plain text. It is rendered only in
   * a sandboxed frame — see `docs/canvas.md` — never into the app itself.
   */
  artboard: {
    table: 'artboards',
    fields: [
      'workspace_id', 'page_id', 'title', 'kind', 'x', 'y', 'w', 'h', 'color', 'sort_order',
      'content', 'body',
    ],
    serverOnly: ['created_by'],
    json: ['body'],
    crdt: ['body'],
  },
  /**
   * A credential the team keeps somewhere better than a page.
   *
   * The `secret: ['value']` below is the whole storage design in one line, and
   * the pun is unavoidable: the column holding the secret is the one field of
   * this entity that never leaves the server. It is not in `fields`, so no
   * client can write it and `serialize` cannot emit it; it is sealed with the
   * instance key on the way in, and the only way back out is one deliberate
   * route that writes an audit row. A device therefore mirrors *what exists* —
   * which is what makes the list work on a train — and never a value.
   *
   * `access` is the page vocabulary, deliberately: the question "who is this
   * for" has one answer in this product, and teaching a second one for
   * credentials would be teaching it at the worst possible moment.
   */
  secret: {
    table: 'secrets',
    fields: [
      'workspace_id', 'project_id', 'name', 'description', 'kind', 'access',
      'created_by', 'environment_id', 'rotate_after_days', 'archived',
    ],
    // Written only by the routes that seal and reveal, so a client cannot
    // backdate a rotation or claim a secret was used.
    serverOnly: ['rotated_at', 'last_used_at', 'last_used_by'],
    secret: ['value'],
  },
  /**
   * One environment a value can differ in: `production`, `staging`, and
   * whatever else a workspace decides it runs.
   *
   * A row rather than a column, and the reason is the one CAP-5 asks about
   * last: *rename and delete semantics for an environment that still holds
   * secrets*. With a row, a rename is free — everything points at the id — and
   * a delete is a refusal listing what still points there. With a string on
   * every secret, both are a migration somebody runs by hand at the moment
   * they are least careful.
   *
   * The four a workspace starts with are `ENVIRONMENTS`, which is not a new
   * vocabulary: the infrastructure register has spelled an environment those
   * four ways since it was written, and a product where a component is in
   * `production` while a credential is in `prod` has taught its users two
   * words for one thing. Those rows are ordinary once seeded — rename them,
   * delete them, add `qa` beside them.
   *
   * `min_role` is the per-environment access control, and it is a *second*
   * axis rather than a fourth value of `access`. `access` answers who a secret
   * is for; the environment answers which value this is; `min_role` answers
   * which rank may read that environment at all. A reader has to pass both,
   * which is the conservative direction: an admin-only `production` does not
   * widen a private secret, and a private secret does not narrow production
   * for anybody else.
   */
  environment: {
    table: 'environments',
    fields: ['workspace_id', 'name', 'color', 'min_role', 'sort_order', 'archived'],
  },
  comment: {
    table: 'comments',
    fields: [
      'workspace_id', 'task_id', 'page_id', 'parent_id', 'body', 'author_id', 'guest_name', 'reactions', 'anchor',
      'suggestion', 'resolution',
    ],
    /**
     * `edited_at` is the server's to write, and it took a test to make that
     * true. Both this and `message.edited_at` sat in `fields`, which is
     * last-writer-wins and therefore the client's — so a `PATCH` carrying
     * nothing but `edited_at` stamped a comment nobody had edited, and one
     * carrying a date in the past buried a real rewrite. The rule the two
     * docblocks in `work.ts` and `chat.ts` had always claimed is this line.
     */
    serverOnly: ['edited_at', 'resolved_by', 'resolved_at', 'rule_name'],
    json: ['reactions', 'anchor'],
  },
  /**
   * A file, and the one thing it hangs on.
   *
   * Five columns say that one thing and exactly one of them is set:
   * `task_id`, `page_id` and `comment_id` for the three that have always had
   * their own, and `subject_kind` / `subject_id` for everything else a file may
   * be attached to. `attachments.ts` in this directory is the only code that
   * picks between the two spellings, and says why both exist.
   */
  attachment: {
    table: 'attachments',
    fields: [
      'workspace_id', 'task_id', 'page_id', 'comment_id', 'subject_kind', 'subject_id',
      'name', 'mime', 'size', 'url', 'thumb_url', 'width', 'height', 'uploaded_by',
    ],
  },
  view: {
    table: 'views',
    fields: [
      'workspace_id', 'project_id', 'team_id', 'name', 'icon', 'layout',
      'filters', 'group_by', 'order_by', 'show_done', 'shared', 'owner_id', 'sort_order',
    ],
    json: ['filters'],
  },
  /**
   * What an hour is worth, from a date. Never edited in place — a new rate is
   * a new row, so what last quarter cost stays what last quarter cost.
   *
   * The one entity in this registry that does not reach every member: a rate
   * is close enough to somebody's pay that it goes only to owners and admins,
   * and so does every figure derived from it. See `filterFor` in `sync.ts`.
   */
  rate: {
    table: 'rates',
    fields: [
      'workspace_id', 'user_id', 'project_id', 'kind', 'amount', 'currency', 'starts_on', 'note',
    ],
  },
  /** Somebody you buy from. A component names one; the register groups by it. */
  vendor: {
    table: 'vendors',
    fields: [
      'workspace_id', 'name', 'kind', 'website', 'contact',
      'contract_start', 'contract_end', 'notice_days', 'note', 'archived',
    ],
  },
  /**
   * One thing in the estate, nested through `parent_id` so a server holds its
   * instances. Which components make up the landscape on a day is not stored —
   * it falls out of `live_from` and `live_until`. See `landscape.ts`.
   */
  component: {
    table: 'components',
    fields: [
      'workspace_id', 'vendor_id', 'parent_id', 'name', 'kind', 'environment', 'status',
      'live_from', 'live_until', 'location', 'reference', 'amount', 'recurrence', 'currency',
      'line_id', 'owner_id', 'projects', 'note', 'sort_order',
    ],
    json: ['projects'],
  },
  /** A documented step between two landscapes: what goes, what arrives. */
  move: {
    table: 'moves',
    fields: [
      'workspace_id', 'name', 'description', 'status', 'leaving', 'arriving',
      'target_date', 'owner_id', 'project_id', 'sort_order',
    ],
    json: ['leaving', 'arriving'],
  },
  timeEntry: {
    table: 'time_entries',
    fields: [
      'workspace_id', 'project_id', 'task_id', 'user_id', 'minutes', 'spent_on',
      'note', 'started_at', 'billable',
    ],
  },
  template: {
    table: 'templates',
    fields: [
      'workspace_id', 'project_id', 'name', 'kind', 'icon', 'title', 'description',
      'priority', 'labels', 'assignees', 'estimate', 'subtasks', 'target_project_id',
      'due_in_days', 'as_subtasks', 'archived', 'sort_order',
    ],
    serverOnly: ['created_by'],
    json: ['labels', 'assignees', 'subtasks'],
    /** A template for everybody may file into a project that is not everybody's. */
    opensProject: ['target_project_id'],
  },
  automation: {
    table: 'automations',
    /** Where a template files, what it says and where a connection leads: not everybody's who reads the rule. */
    unsaid: { definition: { list: 'then', keys: ['target', 'says', 'leads'] } },
    fields: [
      'workspace_id', 'project_id', 'name', 'enabled', 'trigger_kind', 'trigger_state_id',
      'trigger_days', 'action_kind', 'action_patch',
      'trigger_group', 'template_id', 'recipients', 'fan_out', 'exclude_actor',
      'link_kind', 'apply_to_generated', 'once', 'sort_order',
    ],
    /**
     * The definition is the server's to write, through its own route: merged
     * field by field like everything else, two people's edits would become a
     * rule neither of them wrote. The other five say who did and what became
     * of it.
     */
    serverOnly: ['definition', 'created_by', 'saved_by', 'saved_at', 'paused_reason'],
    json: ['recipients', 'action_patch', 'definition'],
  },
  webhook: {
    table: 'webhooks',
    fields: ['workspace_id', 'project_id', 'name', 'url', 'events', 'enabled', 'direction', 'format'],
    /** The delivery result is worth showing; it is just not the client's to set. */
    serverOnly: ['last_status', 'last_error', 'last_sent_at', 'last_received_at', 'last_result', 'auth_header'],
    json: ['last_result'],
    /**
     * The signing secret is the receiver's and this server's. Nobody else's.
     * The key is the one the receiver asks for, sealed: `auth_header` says that
     * there is one, and no door says what it is.
     */
    secret: ['secret', 'auth_value'],
    /** For a chat service or an n8n flow the address *is* the credential. A failure can repeat it: "after a redirect to …". */
    addressForAdmins: { field: 'url', quotedIn: ['last_error'] },
  },
  notification: {
    table: 'notifications',
    fields: ['workspace_id', 'user_id', 'kind', 'title', 'body', 'task_id', 'page_id', 'project_id', 'channel_id', 'decision_id', 'meeting_id', 'conversation_id', 'incident_id', 'product_id', 'link', 'actor_id', 'read_at', 'archived_at'],
    serverOnly: ['workspace_id', 'user_id', 'kind', 'title', 'body', 'task_id', 'page_id', 'channel_id', 'decision_id', 'meeting_id', 'conversation_id', 'incident_id', 'product_id', 'link', 'actor_id'],
    private: true,
    // A notification about a direct message has no workspace either: it has to
    // reach somebody who may not be in the one it was written from.
    crossWorkspace: true,
  },
  /**
   * A conversation. Either a named channel or the direct one between two
   * people — see `chat.ts` for why a direct channel's id is derived from its
   * members rather than invented.
   *
   * `members` empty means *the workspace*, not nobody: an open channel is
   * open, and writing every member into every channel would mean keeping that
   * list correct as people join and leave.
   */
  channel: {
    table: 'channels',
    fields: [
      'workspace_id', 'project_id', 'kind', 'name', 'topic', 'is_private', 'members',
      'invite_policy', 'archived_at', 'created_by',
    ],
    json: ['members'],
    crossWorkspace: true,
  },
  message: {
    table: 'messages',
    fields: ['workspace_id', 'channel_id', 'author_id', 'body', 'reply_to', 'reactions'],
    /** The server's, for the reason `comment.edited_at` above is. */
    serverOnly: ['edited_at'],
    json: ['reactions'],
    crossWorkspace: true,
  },
  /**
   * How far somebody has read, and what they want to hear about. One row per
   * person per conversation, private to them: where you have got to in a
   * channel is nobody else's business, and a read receipt is a feature this
   * has deliberately not got.
   */
  channelRead: {
    table: 'channel_reads',
    fields: ['workspace_id', 'channel_id', 'user_id', 'last_read_at', 'notify'],
    serverOnly: ['user_id'],
    private: true,
    guestWritable: true,
    crossWorkspace: true,
  },
  activity: {
    table: 'activities',
    fields: ['workspace_id', 'project_id', 'task_id', 'page_id', 'product_id', 'actor_id', 'verb', 'field', 'old_value', 'new_value', 'via', 'cause_id', 'cause_name'],
    readOnly: true,
  },
  /**
   * Something reported from outside, before anybody has decided it is work.
   *
   * Written by an anonymous form and never by a client, so `readOnly`: the
   * things a member does to one — accept it, decline it — go through their own
   * route, because accepting is a task being created and that is not a field.
   */
  intake: {
    table: 'intakes',
    fields: [
      'workspace_id', 'project_id', 'share_id', 'reporter', 'email',
      'title', 'body', 'status', 'task_id', 'handled_by', 'handled_at', 'locale', 'answers',
    ],
    json: ['answers'],
    readOnly: true,
  },
  /**
   * A mail account this workspace has connected, not a folder inside one.
   *
   * `support@calendoora.de` with a host, a login and a password, so that three
   * people can search one inbox without any of them holding its credentials.
   * The messages are deliberately **not** entities: a mailbox has forty
   * thousand of them, and syncing that into every device's mirror to make an
   * assistant's search work would be paying the largest storage cost in the
   * product for the one reader that is not a browser. They live in server-only
   * tables and are reached over the API and MCP — the shape `email_queue` and
   * `webhook_deliveries` already use.
   *
   * `access` and `members` are the channel rule rather than the project rule,
   * because an inbox is entrusted rather than joined — see `canReadMailbox`,
   * which is the one place that decides, and note that an empty `members` on a
   * restricted mailbox means nobody.
   *
   * The password is `secret`: the settings screen shows whether one is set and
   * never what it is, the sync feed omits the column entirely, and a copied
   * database is not a copied inbox — it is sealed with the instance key the
   * same way an SMTP password in `instance_settings` is.
   */
  mailbox: {
    table: 'mailboxes',
    fields: [
      'workspace_id', 'address', 'name', 'host', 'port', 'encryption', 'username',
      'folders', 'access', 'members', 'enabled', 'sync_days', 'created_by',
    ],
    /** What the poller found out. Worth showing; not the client's to claim. */
    serverOnly: ['last_sync_at', 'last_error', 'last_status', 'message_count'],
    secret: ['password'],
    json: ['members', 'folders'],
  },
  /**
   * A tombstone that has itself been thrown away.
   *
   * Deleting a row here means stamping `deleted_at` and letting the tombstone
   * keep syncing — that is the only way two devices ever agree something is
   * gone. So emptying the trash cannot simply drop the row: a device that has
   * it would show it in *its* trash forever and could put it back.
   *
   * This is the marker that says the tombstone is finished with. It syncs like
   * anything else, and a client that receives one deletes its copy of the row
   * it names. Tiny, and kept: it is the only record that the thing ever existed.
   */
  purge: {
    table: 'purges',
    fields: ['workspace_id', 'entity', 'row_id', 'reason'],
    readOnly: true,
  },
  /**
   * A chat window on somebody else's site. The signing secret is the host
   * site's and this server's, so it never syncs — the webhook's rule.
   */
  widget: {
    table: 'widgets',
    fields: [
      'workspace_id', 'project_id', 'name', 'origins', 'identity', 'greeting', 'color', 'agents', 'enabled', 'reply_to',
      'assistant', 'knowledge', 'knowledge_subpages', 'assistant_budget', 'context_fields', 'assistant_style', 'app_screens', 'app_actions',
      'terms', 'questions', 'show_team', 'hours', 'created_by',
      'test_questions',
    ],
    secret: ['secret'],
    json: ['origins', 'agents', 'knowledge', 'context_fields', 'app_screens', 'app_actions', 'terms', 'questions', 'test_questions'],
  },
  /**
   * Opened by a visitor, never by a client: the public routes create it as a
   * system write. Members may only assign it, resolve it and mark it read.
   * `pending_mail` is the queued email a reply waits behind, which is nobody's
   * business on a device. `visitor_context` is what the host's token said about
   * a signed-in visitor — their plan, their status — for the model: a copy of
   * another system's data, kept off every device the team syncs to.
   */
  conversation: {
    table: 'conversations',
    fields: ['workspace_id', 'status', 'assignee_id', 'agent_read_at'],
    serverOnly: [
      'project_id', 'widget_id', 'visitor_id', 'visitor_name', 'visitor_email', 'verified',
      'task_id', 'last_message_at', 'last_author', 'visitor_read_at', 'handover_at', 'handover_by', 'waiting_since', 'resolved_by',
      'handover_note', 'notes',
    ],
    secret: ['pending_mail', 'visitor_context'],
    json: ['notes'],
  },
  /** Who wrote it is decided by the server: a member through sync, a visitor through the widget. */
  conversationMessage: {
    table: 'conversation_messages',
    fields: ['workspace_id', 'conversation_id', 'body', 'files'],
    serverOnly: ['author', 'author_id', 'sources', 'source_ids', 'links', 'handover', 'suggestions', 'rating', 'page', 'action', 'confirmed_by'],
    json: ['files', 'sources', 'source_ids', 'links', 'suggestions', 'action'],
  },
  /** Plain-language testing brief for a task (AI-, MCP-, or human-authored). */
  testBrief: {
    table: 'test_briefs',
    fields: [
      'workspace_id', 'project_id', 'task_id', 'readiness', 'summary', 'where_to_test',
      'preconditions', 'steps', 'risks', 'open_questions', 'source_kind', 'model',
      'source_fingerprint', 'authored_by',
    ],
    json: ['preconditions', 'steps', 'risks', 'open_questions'],
  },
  /** A single QA/UAT execution round for a task. */
  testRun: {
    table: 'test_runs',
    fields: [
      'workspace_id', 'project_id', 'task_id', 'brief_id', 'round', 'tester_id',
      'verdict', 'environment', 'environment_url', 'commit_sha', 'pr_number',
      'step_results', 'notes', 'started_at', 'finished_at',
    ],
    json: ['step_results'],
  },
  /** Linked PR, commit, CI status, and preview deployment from GitHub/GitLab webhooks. */
  codeRef: {
    table: 'code_refs',
    fields: [
      'workspace_id', 'project_id', 'task_id', 'provider', 'kind', 'external_id',
      'repo', 'number', 'title', 'url', 'branch', 'author', 'state', 'head_sha',
      'review_state', 'ci_status', 'ci_url', 'preview_url', 'deploy_env',
      'deploy_state', 'summary',
    ],
  },
} as const satisfies Record<EntityName, EntityDef>;

export const ENTITY_NAMES = Object.keys(ENTITIES) as EntityName[];

/** What somebody with the guest role may still write. See `guestWritable`. */
export const GUEST_WRITABLE: readonly EntityName[] = ENTITY_NAMES.filter(
  (name) => (ENTITIES[name] as { guestWritable?: boolean }).guestWritable === true,
);

export const isGuestWritable = (entity: EntityName): boolean => GUEST_WRITABLE.includes(entity);

/** Entities whose rows may sit outside any workspace. See `crossWorkspace`. */
export const CROSS_WORKSPACE: readonly EntityName[] = ENTITY_NAMES.filter(
  (name) => (ENTITIES[name] as { crossWorkspace?: boolean }).crossWorkspace === true,
);

export const isCrossWorkspace = (entity: EntityName): boolean => CROSS_WORKSPACE.includes(entity);

/** Columns present on every syncable table. */
export const SYSTEM_FIELDS = ['id', 'created_at', 'updated_at', 'deleted_at', 'seq', 'clocks'] as const;

export function entityDef(name: string): EntityDef | undefined {
  return (ENTITIES as Record<string, EntityDef>)[name];
}

export function tableFor(name: EntityName): string {
  return ENTITIES[name].table;
}

/**
 * The URL segment each entity is served under.
 *
 * Here rather than in the server's routes because the client needs it too: when
 * the server rejects a mutation, the client has to re-read the row it was wrong
 * about, and it can only do that if both sides agree on the word.
 */
export const COLLECTIONS: Record<EntityName, string> = {
  user: 'users',
  member: 'members',
  team: 'teams',
  teamMember: 'team-members',
  project: 'projects',
  projectMember: 'project-members',
  state: 'states',
  field: 'fields',
  fieldValue: 'field-values',
  baseline: 'baselines',
  budget: 'budgets',
  budgetLine: 'budget-lines',
  budgetActual: 'budget-actuals',
  budgetScenario: 'budget-scenarios',
  product: 'products',
  productGroup: 'product-groups',
  productPrice: 'product-prices',
  productCost: 'product-costs',
  productContributor: 'product-contributors',
  productCapability: 'product-capabilities',
  productPart: 'product-parts',
  promotion: 'promotions',
  productScenario: 'product-scenarios',
  productLink: 'product-links',
  roadmapView: 'roadmap-views',
  dashboard: 'dashboards',
  rate: 'rates',
  vendor: 'vendors',
  component: 'components',
  move: 'moves',
  share: 'shares',
  label: 'labels',
  task: 'tasks',
  relation: 'relations',
  cycle: 'cycles',
  kpi: 'kpis',
  kpiTarget: 'kpi-targets',
  kpiReading: 'kpi-readings',
  decision: 'decisions',
  decisionOption: 'decision-options',
  decisionVote: 'decision-votes',
  meeting: 'meetings',
  agendaItem: 'agenda-items',
  application: 'applications',
  incident: 'incidents',
  incidentUpdate: 'incident-updates',
  module: 'modules',
  pageStatus: 'page-statuses',
  pageType: 'page-types',
  page: 'pages',
  artboard: 'artboards',
  comment: 'comments',
  attachment: 'attachments',
  view: 'views',
  timeEntry: 'time-entries',
  template: 'templates',
  automation: 'automations',
  webhook: 'webhooks',
  notification: 'notifications',
  channel: 'channels',
  message: 'messages',
  channelRead: 'channel-reads',
  mailbox: 'mailboxes',
  secret: 'secrets',
  environment: 'environments',
  activity: 'activities',
  intake: 'intakes',
  purge: 'purges',
  widget: 'widgets',
  conversation: 'conversations',
  conversationMessage: 'conversation-messages',
  testBrief: 'test-briefs',
  testRun: 'test-runs',
  codeRef: 'code-refs',
};

/**
 * URL segment -> entity, for the five routes every entity gets.
 *
 * Derived from `COLLECTIONS` rather than written out again, so a new entity is
 * one line in one file and it appears in the REST surface. Three are left out
 * because they are read through their own routes: `user` and `member` come back
 * shaped by who is asking, and `activity` is a log rather than a collection.
 *
 * It lives here beside the map it filters, not beside the routes that use it,
 * because it is a fact about the registry — and because the OpenAPI generator
 * has to be able to ask which collections exist without starting a server.
 */
export const REST_ENTITIES: Record<string, EntityName> = Object.fromEntries(
  (Object.entries(COLLECTIONS) as [EntityName, string][])
    .filter(([entity]) => entity !== 'user' && entity !== 'member' && entity !== 'activity')
    .map(([entity, segment]) => [segment, entity]),
);

-- Kolibri schema. Every syncable table carries the same six system columns:
--   id, workspace_id, created_at, updated_at, deleted_at, seq, clocks
-- `seq` is a globally monotonic cursor used by the sync engine, `clocks` holds
-- the per-field HLC stamps used for last-writer-wins merging.

CREATE TABLE IF NOT EXISTS counters (
  name  TEXT PRIMARY KEY,
  value INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT,
  avatar_url    TEXT,
  timezone      TEXT,
  locale        TEXT,
  bio           TEXT,
  is_admin      INTEGER NOT NULL DEFAULT 0,
  last_seen_at  INTEGER,
  digest        TEXT NOT NULL DEFAULT 'off',
  -- Second factor. `totp_secret` is set the moment somebody starts setting one
  -- up; `totp_confirmed_at` only once they have typed a code that worked, so an
  -- abandoned setup never locks anybody out.
  totp_secret   TEXT,
  totp_confirmed_at INTEGER,
  recovery_codes TEXT NOT NULL DEFAULT '[]',
  -- Telegram. `telegram_chat_id` is set once the person has started the bot
  -- themselves; until then there is nowhere to send to and the channel is off
  -- regardless of the preference.
  telegram_chat_id TEXT,
  telegram_prefs TEXT NOT NULL DEFAULT 'all',
  -- The secret in a calendar feed URL. Null until somebody asks for the URL,
  -- because a subscribable link that exists before anybody wanted one is a
  -- link that can leak before anybody knew it was there. Revoking is writing
  -- a new one; the old URL then answers 404 like any other wrong token.
  calendar_token TEXT UNIQUE,
  telegram_linked_at INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  deleted_at    INTEGER,
  seq           INTEGER NOT NULL DEFAULT 0,
  clocks        TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS users_seq ON users (seq);

CREATE TABLE IF NOT EXISTS workspaces (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  slug       TEXT NOT NULL UNIQUE,
  logo_url   TEXT,
  owner_id   TEXT NOT NULL,
  settings   TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS workspace_members (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  role         TEXT NOT NULL DEFAULT 'member',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}',
  UNIQUE (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS members_seq ON workspace_members (workspace_id, seq);

CREATE TABLE IF NOT EXISTS sessions (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  user_agent   TEXT,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);

CREATE TABLE IF NOT EXISTS api_tokens (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  workspace_id TEXT,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  prefix       TEXT NOT NULL,
  scopes       TEXT NOT NULL DEFAULT 'read,write',
  -- Whether `workspace_id` above is a boundary or only a default. It has always
  -- been a default: a call naming another workspace is answered for that one,
  -- and the settings screen says so. Off keeps every token that predates this
  -- reaching exactly what it did; on cuts the membership map down to that one
  -- workspace, which is what every gate in the server reads.
  confined     INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER,
  expires_at   INTEGER,
  revoked_at   INTEGER
);
CREATE INDEX IF NOT EXISTS tokens_user ON api_tokens (user_id);

-- OAuth clients that registered themselves (RFC 7591).
--
-- Registration is open, and it has to be: a remote assistant has no way to
-- exist here before somebody pastes this instance's URL into it, and there is
-- no admin standing by to approve an app nobody has heard of yet. Registering
-- grants nothing — a client is a name and a set of redirect URIs. What grants
-- anything is a person signing in and pressing Allow, which is the step this
-- whole table exists to lead up to.
CREATE TABLE IF NOT EXISTS oauth_clients (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL DEFAULT '',
  redirect_uris TEXT NOT NULL DEFAULT '[]',
  uri           TEXT,
  created_at    INTEGER NOT NULL,
  last_used_at  INTEGER
);

-- One authorization code, in flight. Single use and short-lived: it is handed
-- back through a browser redirect, which means through the address bar, the
-- history and possibly a referrer header.
CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash    TEXT PRIMARY KEY,
  client_id    TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  workspace_id TEXT,
  redirect_uri TEXT NOT NULL,
  -- PKCE, S256 only. A public client cannot keep a secret, so the proof that
  -- the caller redeeming the code is the one that asked for it is this.
  challenge    TEXT NOT NULL,
  scopes       TEXT NOT NULL DEFAULT 'read,write',
  resource     TEXT,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS invites (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  email        TEXT,
  role         TEXT NOT NULL DEFAULT 'member',
  code         TEXT NOT NULL UNIQUE,
  created_by   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER,
  accepted_at  INTEGER,
  accepted_by  TEXT
);

CREATE TABLE IF NOT EXISTS teams (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name         TEXT NOT NULL,
  key          TEXT NOT NULL,
  description  TEXT,
  icon         TEXT,
  color        TEXT,
  archived     INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS teams_seq ON teams (workspace_id, seq);

CREATE TABLE IF NOT EXISTS team_members (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  team_id      TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  role         TEXT NOT NULL DEFAULT 'member',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS team_members_seq ON team_members (workspace_id, seq);
CREATE UNIQUE INDEX IF NOT EXISTS team_members_unique ON team_members (team_id, user_id);

CREATE TABLE IF NOT EXISTS projects (
  id               TEXT PRIMARY KEY,
  workspace_id     TEXT NOT NULL,
  team_id          TEXT,
  -- A project under another one. Nesting is a way of reading the list, not a
  -- permission boundary: a sub-project keeps its own members and visibility.
  parent_id        TEXT,
  name             TEXT NOT NULL,
  key              TEXT NOT NULL,
  description      TEXT,
  icon             TEXT,
  color            TEXT,
  lead_id          TEXT,
  start_date       TEXT,
  target_date      TEXT,
  status           TEXT NOT NULL DEFAULT 'in_progress',
  visibility       TEXT NOT NULL DEFAULT 'public',
  archived         INTEGER NOT NULL DEFAULT 0,
  -- A project that only holds other projects: no board, no task button, and
  -- out of every "which project?" picker. See `Project.is_container`.
  is_container     INTEGER NOT NULL DEFAULT 0,
  default_state_id TEXT,
  default_view_id  TEXT,
  -- Where work moved in from another project lands. Null: the column that
  -- means the same as the one it left.
  arrival_state_id TEXT,
  -- Where the messages of this project's rules go, as a list of channels; null
  -- until somebody decides. And the workspace rules a private project lets in,
  -- each with the version that was read — kept here, on the row only this
  -- project's people receive, so nobody else learns it exists.
  rule_channels    TEXT,
  rules_let_in     TEXT NOT NULL DEFAULT '[]',
  sort_order       TEXT NOT NULL DEFAULT 'V',
  next_number      INTEGER NOT NULL DEFAULT 1,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  deleted_at       INTEGER,
  seq              INTEGER NOT NULL DEFAULT 0,
  clocks           TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS projects_seq ON projects (workspace_id, seq);

CREATE TABLE IF NOT EXISTS project_members (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  role         TEXT NOT NULL DEFAULT 'member',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS project_members_seq ON project_members (workspace_id, seq);
CREATE UNIQUE INDEX IF NOT EXISTS project_members_unique ON project_members (project_id, user_id);

CREATE TABLE IF NOT EXISTS states (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT NOT NULL,
  name         TEXT NOT NULL,
  group_key    TEXT NOT NULL DEFAULT 'backlog',
  color        TEXT NOT NULL DEFAULT '#94a3b8',
  sort_order   TEXT NOT NULL DEFAULT 'V',
  -- How many tasks may sit in this column at once; 0 means no limit.
  wip_limit    INTEGER NOT NULL DEFAULT 0,
  -- Workspace roles allowed to move a task *into* it. Empty means anybody.
  allowed_roles TEXT NOT NULL DEFAULT '[]',
  -- What a task has to have before it comes in here, as a list out of
  -- `COLUMN_NEEDS`, and whether one without it is let in with a word ('warn')
  -- or not at all ('refuse'). Empty means nothing is asked.
  needs        TEXT NOT NULL DEFAULT '[]',
  needs_mode   TEXT NOT NULL DEFAULT 'warn',
  -- Whether moving a task into this column puts it in the Testing queue.
  is_testing   INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS states_seq ON states (workspace_id, seq);


-- A field a project adds to its tasks. Every task in the project is asked; the
-- questions belong to the project, not to a kind of task.
--
-- Scoped the way a cycle is: an owner and an empty list is one project's own,
-- no owner and an empty list is every project, a list is exactly those. One
-- "Impact" asked in five projects is one field, not five that drift apart and
-- lose their answers whenever a task changes projects (KOL-15). See
-- `coversProject` in `@kolibri/shared`.
CREATE TABLE IF NOT EXISTS custom_fields (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL,
  project_id    TEXT,
  projects      TEXT NOT NULL DEFAULT '[]',
  name          TEXT NOT NULL DEFAULT '',
  kind          TEXT NOT NULL DEFAULT 'text',
  options       TEXT NOT NULL DEFAULT '[]',
  help          TEXT,
  required      INTEGER NOT NULL DEFAULT 0,
  show_in_table INTEGER NOT NULL DEFAULT 0,
  archived      INTEGER NOT NULL DEFAULT 0,
  sort_order    TEXT NOT NULL DEFAULT 'V',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  deleted_at    INTEGER,
  seq           INTEGER NOT NULL DEFAULT 0,
  clocks        TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS custom_fields_seq ON custom_fields (workspace_id, seq);
CREATE INDEX IF NOT EXISTS custom_fields_project ON custom_fields (project_id);

-- One task's answer to one field. A row of its own rather than a map on the
-- task, so two people filling in two different fields on the same task merge
-- instead of overwriting each other.
CREATE TABLE IF NOT EXISTS field_values (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT NOT NULL,
  task_id      TEXT NOT NULL,
  field_id     TEXT NOT NULL,
  value        TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS field_values_seq ON field_values (workspace_id, seq);
CREATE INDEX IF NOT EXISTS field_values_task ON field_values (task_id);

-- A plan as it stood on one day, so the timeline can draw what was promised
-- behind what is happening. Whole snapshots rather than per-task history: a
-- baseline is a thing somebody *took*, and it is read all at once.
CREATE TABLE IF NOT EXISTS baselines (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT NOT NULL,
  name         TEXT NOT NULL DEFAULT '',
  taken_at     INTEGER NOT NULL DEFAULT 0,
  entries      TEXT NOT NULL DEFAULT '{}',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS baselines_seq ON baselines (workspace_id, seq);
CREATE INDEX IF NOT EXISTS baselines_project ON baselines (project_id);

-- ---------------------------------------------------------------- budgets --
--
-- Every amount below is an INTEGER of minor units — 1250 is €12.50 — and never
-- a REAL. SQLite would store a float happily and the error would not show up
-- until a column of them was added two different ways and came out a cent
-- apart, months later, in front of somebody's finance team. See `Minor` in
-- `@kolibri/shared`.

-- An envelope of money over a period. Scoped exactly as a cycle is: an owner
-- and an empty list is that project's own; no owner and an empty list is the
-- whole workspace; a list is exactly those projects. See `coversProject`.
CREATE TABLE IF NOT EXISTS budgets (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT,
  projects     TEXT NOT NULL DEFAULT '[]',
  name         TEXT NOT NULL,
  description  TEXT,
  -- ISO 4217. One per budget, and nothing anywhere converts between two: a
  -- rate is a fact about a day, and a report that quietly picks today's to add
  -- up last year's is worse than one that shows two totals.
  currency     TEXT NOT NULL DEFAULT 'EUR',
  -- What was signed off. 0 means nobody has, which is different from an
  -- approved budget of nothing.
  approved     INTEGER NOT NULL DEFAULT 0,
  period_start TEXT,
  period_end   TEXT,
  status       TEXT NOT NULL DEFAULT 'draft',
  owner_id     TEXT,
  archived     INTEGER NOT NULL DEFAULT 0,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  -- Within its limit or over it when it was last looked at, so that crossing
  -- it is news once. Server-only; null until somebody has looked. And when it
  -- was last said: see `mayBeSaid` in `modules/notifications/audience.ts`.
  standing     TEXT,
  standing_told_at INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS budgets_seq ON budgets (workspace_id, seq);
CREATE INDEX IF NOT EXISTS budgets_project ON budgets (project_id);

-- One planned cost. The plan is the sum of these; no total is stored anywhere,
-- because a stored total is stale the moment somebody edits a line offline.
CREATE TABLE IF NOT EXISTS budget_lines (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  budget_id    TEXT NOT NULL,
  name         TEXT NOT NULL,
  category     TEXT NOT NULL DEFAULT 'other',
  kind         TEXT NOT NULL DEFAULT 'opex',
  -- Per occurrence, not for the window. Twelve months of hosting is one row
  -- with `recurrence = 'monthly'`, not twelve rows somebody has to keep aligned.
  amount       INTEGER NOT NULL DEFAULT 0,
  recurrence   TEXT NOT NULL DEFAULT 'once',
  starts_on    TEXT,
  ends_on      TEXT,
  vendor       TEXT,
  confidence   TEXT NOT NULL DEFAULT 'likely',
  -- `[{project_id, share}]`, shares in basis points summing to 10000. Empty is
  -- unallocated, which is a real state and not a mistake.
  allocations  TEXT NOT NULL DEFAULT '[]',
  note         TEXT,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS budget_lines_seq ON budget_lines (workspace_id, seq);
CREATE INDEX IF NOT EXISTS budget_lines_budget ON budget_lines (budget_id);

-- Money that actually moved. `line_id` is nullable on purpose: an invoice
-- nobody planned for is the most interesting row in the system, and a model
-- that forced every actual to name a plan line would have people filing it
-- under whichever line was closest.
CREATE TABLE IF NOT EXISTS budget_actuals (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  budget_id    TEXT NOT NULL,
  line_id      TEXT,
  description  TEXT NOT NULL DEFAULT '',
  category     TEXT NOT NULL DEFAULT 'other',
  amount       INTEGER NOT NULL DEFAULT 0,
  spent_on     TEXT NOT NULL,
  -- committed | invoiced | paid. Committed is the one that ruins a month: a
  -- purchase order is money already gone, and a report counting only paid
  -- invoices says a budget is healthy right up until they arrive.
  stage        TEXT NOT NULL DEFAULT 'paid',
  vendor       TEXT,
  reference    TEXT,
  -- Empty inherits the line's split. See `allocationsFor`.
  allocations  TEXT NOT NULL DEFAULT '[]',
  note         TEXT,
  recorded_by  TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS budget_actuals_seq ON budget_actuals (workspace_id, seq);
CREATE INDEX IF NOT EXISTS budget_actuals_budget ON budget_actuals (budget_id, spent_on);
CREATE INDEX IF NOT EXISTS budget_actuals_line ON budget_actuals (line_id);

-- A what-if. Never edits a line: it is a list of adjustments applied on the way
-- to a total, so the plan the team is working to survives the meeting.
CREATE TABLE IF NOT EXISTS budget_scenarios (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  budget_id    TEXT NOT NULL,
  name         TEXT NOT NULL,
  description  TEXT,
  adjustments  TEXT NOT NULL DEFAULT '[]',
  -- How much of an unsigned cost this scenario carries, per confidence level,
  -- in basis points. Null is "all of it" — the plan as written.
  weights      TEXT,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS budget_scenarios_seq ON budget_scenarios (workspace_id, seq);
CREATE INDEX IF NOT EXISTS budget_scenarios_budget ON budget_scenarios (budget_id);

-- --------------------------------------------------------------- products --
-- The catalogue. Workspace-scoped throughout and with no `project_id`
-- anywhere: what a company sells is the same fact for everybody in it, and a
-- price list that reads differently depending on which projects somebody is on
-- is the worst possible property for the document three departments argue
-- from. The feature switch is the control instead.
CREATE TABLE IF NOT EXISTS products (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  group_id     TEXT,
  name         TEXT NOT NULL,
  -- Short, spoken, and deliberately not unique: two products may share one
  -- while somebody is reorganising, and refusing the second write loses it.
  code         TEXT,
  description  TEXT,
  -- single | bundle. A package is a product that contains other products, so
  -- every screen and every total works on it without asking which it holds.
  kind         TEXT NOT NULL DEFAULT 'single',
  -- draft | active | retired. Retired is not deleted: it was still sold.
  status       TEXT NOT NULL DEFAULT 'draft',
  owner_id     TEXT,
  currency     TEXT NOT NULL DEFAULT 'EUR',
  unit_label   TEXT,
  -- The Umfang, as a number and a word: two days, twelve months, forty hours.
  -- A number rather than a sentence because this is what products are compared
  -- by, and a sentence cannot be sorted.
  scope_amount INTEGER NOT NULL DEFAULT 0,
  scope_unit   TEXT,
  -- Units one delivery can take. NULL is no ceiling, which is honest — a very
  -- large number standing in for "does not apply" is not.
  capacity     INTEGER,
  -- How often the customer is charged is deliberately NOT here: it is on the
  -- price, because the same product is sold monthly, yearly and two-yearly at
  -- once and a column here would force one answer to a question with several.
  -- Retention, in four columns and no more. `term_months` is a floor — inside
  -- it a customer cannot leave, so the churn does not get to say they did. See
  -- `TODO.md` for the customer register that is deliberately not here.
  term_months  INTEGER NOT NULL DEFAULT 0,
  renewal      TEXT NOT NULL DEFAULT 'none',
  -- Basis points a month. An assumption, always: nothing here counts customers.
  churn_bps    INTEGER NOT NULL DEFAULT 0,
  -- Paid once, before any revenue, which is why it is not a `unit` cost.
  acquisition_cost INTEGER NOT NULL DEFAULT 0,
  -- Ids into `product_capabilities`. Ids that no longer resolve are ignored on
  -- read rather than cleaned up on write — see `capabilitiesOf`.
  capabilities TEXT NOT NULL DEFAULT '[]',
  archived     INTEGER NOT NULL DEFAULT 0,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  -- The roadmap. `stage` is one rung of `PRODUCT_STAGES`, and NULL is "nobody
  -- has said" — not `idea`, and not guessed from `status`, which answers a
  -- different question (is it offered) and is allowed to disagree. Added after
  -- the table had synced, so the upgrade list carries all five as well.
  stage        TEXT,
  target_stage TEXT,
  target_date  TEXT,
  audience     TEXT,
  limitations  TEXT,
  -- When `stage` last changed, stamped by the write path: "pilot since when"
  -- answered on the card, offline, without reading the activity trail.
  stage_changed_at INTEGER,
  -- How much of the linked work there is and how much is done, over *all* of
  -- it — counted by the server, which can see the private projects a reader
  -- may not. See `recountWork`: a total, never which tasks.
  work_total   INTEGER NOT NULL DEFAULT 0,
  work_done    INTEGER NOT NULL DEFAULT 0,
  -- Who is told when it moves up or down the ladder, besides its owner.
  watchers     TEXT NOT NULL DEFAULT '[]',
  -- Off the roadmap, and why: done | out_of_scope | on_hold | other. NULL is on
  -- it. Not `archived` and not `retired`: a product that is done is still sold.
  roadmap_hidden      TEXT,
  roadmap_hidden_note TEXT,
  roadmap_hidden_at   INTEGER,
  -- 1 when the workspace's rule took it off rather than a person, so it can say
  -- "automatically" instead of putting somebody's name to it.
  roadmap_hidden_auto INTEGER NOT NULL DEFAULT 0,
  -- When somebody last put it back. The rule never takes a product off again
  -- that somebody brought back on the same rung: see `dueForAutoHide`.
  roadmap_shown_at    INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS products_seq ON products (workspace_id, seq);
CREATE INDEX IF NOT EXISTS products_group ON products (group_id);

-- A family of products. Flat by design: a tree is what a catalogue grows into
-- over five years and what nobody can navigate after three.
CREATE TABLE IF NOT EXISTS product_groups (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name         TEXT NOT NULL,
  description  TEXT,
  owner_id     TEXT,
  archived     INTEGER NOT NULL DEFAULT 0,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS product_groups_seq ON product_groups (workspace_id, seq);

-- One price a product can be sold at. Its own row for the reason a budget line
-- is: a product has several and two devices edit two of them.
CREATE TABLE IF NOT EXISTS product_prices (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  product_id   TEXT NOT NULL,
  name         TEXT NOT NULL DEFAULT '',
  -- list | volume | partner | internal. `internal` never counts as revenue:
  -- a transfer price is not a discount.
  kind         TEXT NOT NULL DEFAULT 'list',
  amount       INTEGER NOT NULL DEFAULT 0,
  -- What makes a volume price computable rather than a note saying "ask sales".
  min_quantity INTEGER NOT NULL DEFAULT 1,
  recurrence   TEXT NOT NULL DEFAULT 'once',
  -- What the customer commits to for THIS price, in months. NULL is "whatever
  -- the product says" and is the ordinary case; a number overrides it, because
  -- the same product is sold at three terms at once and the product can only
  -- hold one. See `priceLane`.
  term_months  INTEGER,
  valid_from   TEXT,
  valid_to     TEXT,
  note         TEXT,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS product_prices_seq ON product_prices (workspace_id, seq);
CREATE INDEX IF NOT EXISTS product_prices_product ON product_prices (product_id);

-- What the product costs. `category` is the budget's vocabulary on purpose;
-- `basis` is the column a break-even is made of — period, delivery or unit.
CREATE TABLE IF NOT EXISTS product_costs (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  product_id   TEXT NOT NULL,
  name         TEXT NOT NULL,
  category     TEXT NOT NULL DEFAULT 'other',
  basis        TEXT NOT NULL DEFAULT 'unit',
  amount       INTEGER NOT NULL DEFAULT 0,
  vendor       TEXT,
  note         TEXT,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS product_costs_seq ON product_costs (workspace_id, seq);
CREATE INDEX IF NOT EXISTS product_costs_product ON product_costs (product_id);

-- An external speaker or subcontractor. A row rather than a cost line named
-- after them: a person has to be asked whether they are free in March, and
-- folding them into the figures loses that the first time somebody tidies up.
CREATE TABLE IF NOT EXISTS product_contributors (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  product_id   TEXT NOT NULL,
  name         TEXT NOT NULL,
  role         TEXT,
  organisation TEXT,
  email        TEXT,
  fee          INTEGER NOT NULL DEFAULT 0,
  -- The same enum a cost uses, so `unitEconomics` counts both from one place.
  fee_basis    TEXT NOT NULL DEFAULT 'delivery',
  note         TEXT,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS product_contributors_seq ON product_contributors (workspace_id, seq);
CREATE INDEX IF NOT EXISTS product_contributors_product ON product_contributors (product_id);

-- One thing a product can do, named once for the whole workspace. A catalogue
-- rather than free text for the reason a cost category is a fixed list: "SSO",
-- "Single Sign-On" and "sso" are three rows in every comparison table.
CREATE TABLE IF NOT EXISTS product_capabilities (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name         TEXT NOT NULL,
  description  TEXT,
  archived     INTEGER NOT NULL DEFAULT 0,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS product_capabilities_seq ON product_capabilities (workspace_id, seq);

-- One product inside a package. `quantity` is what makes the package's list
-- value computable and therefore its discount visible.
CREATE TABLE IF NOT EXISTS product_parts (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  product_id   TEXT NOT NULL,
  part_id      TEXT NOT NULL,
  quantity     INTEGER NOT NULL DEFAULT 1,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS product_parts_seq ON product_parts (workspace_id, seq);
CREATE INDEX IF NOT EXISTS product_parts_product ON product_parts (product_id);

-- A campaign. Not a fourth price with dates: it applies to sets, and it has
-- two figures a price does not — what running it costs, and what it is
-- expected to do to volume. Without those a promotion can only be announced.
CREATE TABLE IF NOT EXISTS promotions (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name         TEXT NOT NULL,
  description  TEXT,
  -- percent | amount | price. Three, because people mean three different
  -- things and converting at entry loses the intent.
  kind         TEXT NOT NULL DEFAULT 'percent',
  value        INTEGER NOT NULL DEFAULT 0,
  starts_on    TEXT,
  ends_on      TEXT,
  -- Both empty is the whole catalogue, the way an empty `projects` list means
  -- every project. Both filled is a union.
  products     TEXT NOT NULL DEFAULT '[]',
  groups       TEXT NOT NULL DEFAULT '[]',
  spend        INTEGER NOT NULL DEFAULT 0,
  uplift_bps   INTEGER NOT NULL DEFAULT 0,
  -- draft | live | cancelled. Whether it is running today is derived from the
  -- dates — see `promotionPhase` — because a stored phase is wrong by morning.
  status       TEXT NOT NULL DEFAULT 'draft',
  owner_id     TEXT,
  currency     TEXT NOT NULL DEFAULT 'EUR',
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS promotions_seq ON promotions (workspace_id, seq);

-- A what-if over a product. Nothing here edits a price: it is a set of
-- assumptions applied on the way to a projection.
CREATE TABLE IF NOT EXISTS product_scenarios (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  -- NULL is the whole catalogue.
  product_id   TEXT,
  name         TEXT NOT NULL,
  description  TEXT,
  assumptions  TEXT NOT NULL DEFAULT '{}',
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS product_scenarios_seq ON product_scenarios (workspace_id, seq);
CREATE INDEX IF NOT EXISTS product_scenarios_product ON product_scenarios (product_id);

-- A piece of work that is part of a product: a project, a milestone, a cycle,
-- a task or a page. A row per link because it is many to many and two people
-- link two things from two devices; a table rather than a column on the work
-- because `tasks` has synced and a new column reaches no device's old rows.
-- The id is `product.kind.subject`, so the same link made twice offline is one
-- row. No visibility of its own: it reaches whoever may see what it points at.
CREATE TABLE IF NOT EXISTS product_links (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  product_id   TEXT NOT NULL,
  -- project | module | cycle | task | page. See `PRODUCT_LINK_KINDS`.
  subject_kind TEXT NOT NULL,
  subject_id   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS product_links_seq ON product_links (workspace_id, seq);
CREATE INDEX IF NOT EXISTS product_links_product ON product_links (product_id);
-- A saved way of looking at the roadmap: filters, grouping, layout, what shows.
-- `config` is JSON read through `readRoadmapView`, so a newer build can add to
-- it without an older one refusing the row. Synced to the whole workspace,
-- private ones included — the menu hides those; see `roadmapViewRules`.
CREATE TABLE IF NOT EXISTS roadmap_views (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name         TEXT NOT NULL,
  owner_id     TEXT NOT NULL,
  shared       INTEGER NOT NULL DEFAULT 0,
  config       TEXT NOT NULL DEFAULT '{}',
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS roadmap_views_seq ON roadmap_views (workspace_id, seq);
-- Somebody's dashboard in a workspace: the tiles they chose, in their order.
-- One row per person per workspace, under an id both sides derive; it reaches
-- only its owner's devices. See `dashboard` in the registry.
CREATE TABLE IF NOT EXISTS dashboards (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  tiles        TEXT NOT NULL DEFAULT '[]',
  -- What is set on each tile, by id: width, rows, a project. `readTileOptions`.
  options      TEXT NOT NULL DEFAULT '{}',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS dashboards_seq ON dashboards (workspace_id, seq);
CREATE INDEX IF NOT EXISTS product_links_subject ON product_links (subject_kind, subject_id);

-- Read-only links to one page or one filtered task list. The token is the whole
-- of the authorisation, so it is generated here and never taken from a client.
CREATE TABLE IF NOT EXISTS shares (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT,
  kind         TEXT NOT NULL DEFAULT 'page',
  page_id      TEXT,
  view_id      TEXT,
  name         TEXT NOT NULL DEFAULT '',
  token        TEXT NOT NULL DEFAULT '',
  expires_at   INTEGER,
  include_done INTEGER NOT NULL DEFAULT 1,
  -- Whether strangers may leave a note. Off by default: an unauthenticated
  -- write is something somebody opts into.
  allow_comments INTEGER NOT NULL DEFAULT 0,
  views        INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER,
  created_by   TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX IF NOT EXISTS shares_token ON shares (token);
CREATE INDEX IF NOT EXISTS shares_seq ON shares (workspace_id, seq);

CREATE TABLE IF NOT EXISTS labels (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT,
  name         TEXT NOT NULL,
  color        TEXT NOT NULL DEFAULT '#6366f1',
  description  TEXT,
  -- What the label may be put on: 'all', 'tasks' or 'pages'. A page about the
  -- pricing model and a regression drew from one list until this existed.
  applies_to   TEXT NOT NULL DEFAULT 'all',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS labels_seq ON labels (workspace_id, seq);

-- What a merge of labels changed, so that it can be taken back. Server-side
-- bookkeeping: `snapshot` names the tasks and rules it touched and what each
-- held, some of which not every member may open.
CREATE TABLE IF NOT EXISTS label_merges (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  actor_id     TEXT NOT NULL,
  snapshot     TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  undone_at    INTEGER
);
CREATE INDEX IF NOT EXISTS label_merges_recent ON label_merges (workspace_id, created_at);

-- What deleting a column moved, pointed elsewhere and switched off, so that all
-- of it can be taken back. Server-side bookkeeping, like the one above.
CREATE TABLE IF NOT EXISTS column_removals (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  actor_id     TEXT NOT NULL,
  snapshot     TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  undone_at    INTEGER
);
CREATE INDEX IF NOT EXISTS column_removals_recent ON column_removals (workspace_id, created_at);

CREATE TABLE IF NOT EXISTS cycles (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  -- Null means this cycle is not one project's. Together with `projects` it
  -- says which projects run it: an owner and an empty list is that project's
  -- own cycle; no owner and an empty list is every project; a list is exactly
  -- those. See `cycleCovers` in `@kolibri/shared`.
  project_id   TEXT,
  -- Empty means *every* project, not none — the same rule `channels.members`
  -- follows, and for the same reason: writing every project into every shared
  -- cycle would mean keeping that list correct forever, for no gain.
  projects     TEXT NOT NULL DEFAULT '[]',
  name         TEXT NOT NULL,
  description  TEXT,
  start_date   TEXT,
  end_date     TEXT,
  status       TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS cycles_seq ON cycles (workspace_id, seq);

CREATE TABLE IF NOT EXISTS modules (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  -- Null means this module is not one project's. Together with `projects` it
  -- says which run it: an owner and an empty list is that project's own; no
  -- owner and an empty list is every project; a list is exactly those. The
  -- same three states a cycle has, answered by the same `coversProject`.
  project_id   TEXT,
  -- Empty means *every* project, not none. See the note on `cycles.projects`.
  projects     TEXT NOT NULL DEFAULT '[]',
  name         TEXT NOT NULL,
  description  TEXT,
  lead_id      TEXT,
  start_date   TEXT,
  target_date  TEXT,
  status       TEXT NOT NULL DEFAULT 'planned',
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS modules_seq ON modules (workspace_id, seq);

-- A number somebody has undertaken to watch.
--
-- Not a query over the rows in this database: the figures a PMO reports on —
-- uptime, churn, NPS, lead time out of a system that is not this one — are
-- typed in or posted over MCP, and a KPI feature that could only measure what
-- happened to be stored here would cover almost none of them. So this is the
-- definition, and the measurements and targets are rows against it.
CREATE TABLE IF NOT EXISTS kpis (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  -- Scoped exactly as a cycle, a module and a budget are. See `coversProject`.
  project_id   TEXT,
  projects     TEXT NOT NULL DEFAULT '[]',
  name         TEXT NOT NULL,
  description  TEXT,
  -- How to render it, not what it means. There is no `currency` member: money
  -- already has a system in here, and a second half-built one whose totals
  -- cannot be added to the first is worse than a link to a budget.
  unit         TEXT NOT NULL DEFAULT 'number',
  unit_label   TEXT,
  -- Where the decimal point goes. Values are integers scaled by 10^decimals,
  -- for the reason money is minor units: 99.95 as a float, averaged over twelve
  -- readings, is not 99.95, and this figure gets compared against a target.
  decimals     INTEGER NOT NULL DEFAULT 0,
  -- 'up' or 'down'. A band needs a second bound on every target and is written
  -- down as a limit rather than half-built; see docs/kpi.md.
  direction    TEXT NOT NULL DEFAULT 'up',
  -- Where it stood before anybody started, if that is known. NULL is honest and
  -- common: most KPIs are defined halfway through, and progress then runs from
  -- the first reading instead.
  baseline     INTEGER,
  -- How often somebody has undertaken to measure it. This is what makes
  -- staleness answerable, which is the one thing a KPI cannot say for itself.
  cadence      TEXT NOT NULL DEFAULT 'monthly',
  owner_id     TEXT,
  archived     INTEGER NOT NULL DEFAULT 0,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  -- On its way or behind its target when it was last looked at — what a
  -- budget's `standing` is, for the same reason, and when that was last said.
  -- Server-only.
  standing     TEXT,
  standing_told_at INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS kpis_seq ON kpis (workspace_id, seq);
CREATE INDEX IF NOT EXISTS kpis_project ON kpis (project_id);

-- What it has to reach, and by when. Its own row because a target is rarely one
-- number: "85% by June, 90% by December" is the ordinary case.
CREATE TABLE IF NOT EXISTS kpi_targets (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  kpi_id       TEXT NOT NULL,
  -- The milestone it is due by. A link rather than a copied date on purpose:
  -- the sentence was "90% by the time we ship", so a milestone that slips drags
  -- its targets with it. Copying the date would turn every slip into a miss.
  module_id    TEXT,
  due_on       TEXT,
  value        INTEGER NOT NULL DEFAULT 0,
  note         TEXT,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS kpi_targets_seq ON kpi_targets (workspace_id, seq);
CREATE INDEX IF NOT EXISTS kpi_targets_kpi ON kpi_targets (kpi_id);
CREATE INDEX IF NOT EXISTS kpi_targets_module ON kpi_targets (module_id);

-- One measurement. `source` is where the number came from, and saying so is
-- most of what makes a KPI worth arguing with.
CREATE TABLE IF NOT EXISTS kpi_readings (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  kpi_id       TEXT NOT NULL,
  measured_on  TEXT NOT NULL,
  value        INTEGER NOT NULL DEFAULT 0,
  source       TEXT,
  note         TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS kpi_readings_seq ON kpi_readings (workspace_id, seq);
CREATE INDEX IF NOT EXISTS kpi_readings_kpi ON kpi_readings (kpi_id, measured_on);

-- A question the team is being asked. `status` is what somebody set and
-- `closes_at` is what they promised; nothing runs when the second passes, and
-- `isOpen` in @kolibri/shared is the only place that combines them.
--
-- `voters` is the count of people with at least one live vote, recounted inside
-- the transaction that changes one. It is the denominator of every share, and
-- the one figure a secret ballot cannot be read without: a device holding only
-- its own vote would otherwise report a turnout of one.
CREATE TABLE IF NOT EXISTS decisions (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT,
  task_id      TEXT,
  question     TEXT NOT NULL DEFAULT '',
  description  TEXT,
  mode         TEXT NOT NULL DEFAULT 'single',
  visibility   TEXT NOT NULL DEFAULT 'open',
  status       TEXT NOT NULL DEFAULT 'open',
  closes_at    INTEGER,
  created_by   TEXT,
  -- When the workspace was told this ballot exists. A marker rather than a date
  -- anybody reads: what it prevents is a second announcement when a third
  -- option is added. Null until the question is answerable — see `announce` in
  -- `notifications/effects.ts` for why it is not stamped on creation.
  announced_at INTEGER,
  -- 'open' or 'closed' when it was last looked at, so that a deadline passing is
  -- noticed once. Server-only; null until somebody has looked.
  standing     TEXT,
  voters       INTEGER NOT NULL DEFAULT 0,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS decisions_seq ON decisions (workspace_id, seq);
CREATE INDEX IF NOT EXISTS decisions_project ON decisions (project_id);
CREATE INDEX IF NOT EXISTS decisions_task ON decisions (task_id);

-- One thing that can be chosen. `tally` is its live votes, counted by the write
-- path for the reason `decisions.voters` is.
CREATE TABLE IF NOT EXISTS decision_options (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  decision_id  TEXT NOT NULL,
  label        TEXT NOT NULL DEFAULT '',
  description  TEXT,
  tally        INTEGER NOT NULL DEFAULT 0,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS decision_options_seq ON decision_options (workspace_id, seq);
CREATE INDEX IF NOT EXISTS decision_options_decision ON decision_options (decision_id);

-- One person's vote for one option. The id is `decision.option.voter` — see
-- `voteId` — so the same vote cast from two devices is one row rather than two
-- that both count. Withdrawing is a tombstone on that same id.
CREATE TABLE IF NOT EXISTS decision_votes (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  decision_id  TEXT NOT NULL,
  option_id    TEXT NOT NULL,
  voter_id     TEXT NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS decision_votes_seq ON decision_votes (workspace_id, seq);
CREATE INDEX IF NOT EXISTS decision_votes_decision ON decision_votes (decision_id, option_id);
CREATE INDEX IF NOT EXISTS decision_votes_voter ON decision_votes (decision_id, voter_id);

-- A meeting. Workspace-wide and for members — see the sync filter. `status` is
-- what somebody said, never what the clock says: a meeting whose hour has gone
-- and that nobody closed is still open. `minutes_page_id` points at the page
-- the minutes were filed as, once they have been.
CREATE TABLE IF NOT EXISTS meetings (
  id              TEXT PRIMARY KEY,
  workspace_id    TEXT NOT NULL,
  title           TEXT NOT NULL DEFAULT '',
  description     TEXT,
  starts_at       INTEGER,
  location        TEXT,
  attendees       TEXT NOT NULL DEFAULT '[]',
  status          TEXT NOT NULL DEFAULT 'planned',
  repeats         TEXT,
  minutes_page_id TEXT,
  created_by      TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted_at      INTEGER,
  seq             INTEGER NOT NULL DEFAULT 0,
  clocks          TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS meetings_seq ON meetings (workspace_id, seq);
CREATE INDEX IF NOT EXISTS meetings_starts ON meetings (workspace_id, starts_at);

-- One point on a meeting's agenda. `notes_body` is a text CRDT and `notes` is
-- what it reads as, the arrangement `pages.body` and `pages.content` have. A
-- point carried over from an earlier meeting has an id derived from the two —
-- see `carriedItemId` — and names the point it continues in `carried_from`.
CREATE TABLE IF NOT EXISTS agenda_items (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  meeting_id   TEXT NOT NULL,
  title        TEXT NOT NULL DEFAULT '',
  description  TEXT,
  projects     TEXT NOT NULL DEFAULT '[]',
  -- Who is responsible for the point. Not who brought it — that is `created_by`.
  assignees    TEXT NOT NULL DEFAULT '[]',
  status       TEXT NOT NULL DEFAULT 'open',
  notes        TEXT,
  notes_body   TEXT,
  created_by   TEXT,
  carried_from TEXT,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS agenda_items_seq ON agenda_items (workspace_id, seq);
CREATE INDEX IF NOT EXISTS agenda_items_meeting ON agenda_items (meeting_id);

-- Something that can break, as the people affected would name it: the CRM,
-- the shop, the VPN. The dropdown an incident's affected applications are
-- chosen from. `component_id` is the infrastructure register's row for it,
-- where a workspace keeps one.
CREATE TABLE IF NOT EXISTS applications (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name         TEXT NOT NULL DEFAULT '',
  description  TEXT,
  owner_id     TEXT,
  criticality  TEXT NOT NULL DEFAULT 'medium',
  component_id TEXT,
  archived     INTEGER NOT NULL DEFAULT 0,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS applications_seq ON applications (workspace_id, seq);

-- Something that stopped working. `number` is counted per workspace by the
-- write path and never reused — a tombstone keeps its number — so the maximum
-- over this table, tombstones included, is the whole counter. `identifier` is
-- `INC-<number>`. Money is integer minor units, as in budgets; null is
-- "nobody costed it", which a report counts apart from zero.
CREATE TABLE IF NOT EXISTS incidents (
  id               TEXT PRIMARY KEY,
  workspace_id     TEXT NOT NULL,
  number           INTEGER NOT NULL DEFAULT 0,
  identifier       TEXT NOT NULL DEFAULT '',
  summary          TEXT NOT NULL DEFAULT '',
  description      TEXT,
  status           TEXT NOT NULL DEFAULT 'new',
  priority         TEXT NOT NULL DEFAULT 'p3',
  impact           TEXT NOT NULL DEFAULT 'medium',
  urgency          TEXT NOT NULL DEFAULT 'medium',
  category         TEXT NOT NULL DEFAULT 'other',
  major            INTEGER NOT NULL DEFAULT 0,
  applications     TEXT NOT NULL DEFAULT '[]',
  manager_id       TEXT,
  responders       TEXT NOT NULL DEFAULT '[]',
  reported_by      TEXT,
  started_at       INTEGER,
  detected_at      INTEGER,
  ended_at         INTEGER,
  resolved_at      INTEGER,
  closed_at        INTEGER,
  financial_impact INTEGER,
  currency         TEXT NOT NULL DEFAULT 'EUR',
  affected_users   INTEGER,
  resolution_code  TEXT,
  resolution       TEXT,
  root_cause       TEXT,
  pages            TEXT NOT NULL DEFAULT '[]',
  tasks            TEXT NOT NULL DEFAULT '[]',
  created_by       TEXT,
  -- When the workspace was told about a P1. A marker, not a date anybody
  -- reads: what it prevents is telling everybody a second time.
  announced_at     INTEGER,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  deleted_at       INTEGER,
  seq              INTEGER NOT NULL DEFAULT 0,
  clocks           TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS incidents_seq ON incidents (workspace_id, seq);
CREATE INDEX IF NOT EXISTS incidents_number ON incidents (workspace_id, number);

-- One line on an incident's timeline: an update, a working note, or a change
-- the server wrote down because the status, priority or manager moved.
-- `occurred_at` is when it happened, which a timeline put together afterwards
-- sets to something earlier than `created_at`.
CREATE TABLE IF NOT EXISTS incident_updates (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  incident_id  TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'update',
  body         TEXT,
  occurred_at  INTEGER NOT NULL DEFAULT 0,
  field        TEXT,
  old_value    TEXT,
  new_value    TEXT,
  author_id    TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS incident_updates_seq ON incident_updates (workspace_id, seq);
CREATE INDEX IF NOT EXISTS incident_updates_incident ON incident_updates (incident_id);

CREATE TABLE IF NOT EXISTS tasks (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT NOT NULL,
  number       INTEGER NOT NULL DEFAULT 0,
  identifier   TEXT NOT NULL DEFAULT '',
  title        TEXT NOT NULL DEFAULT '',
  description  TEXT,
  state_id     TEXT,
  -- How this task repeats, if it does: 'daily' | 'weekly' | 'monthly' with an
  -- interval, e.g. `weekly:2`. Empty means it happens once.
  recurrence   TEXT,
  -- Set on the copy so the chain can be followed back.
  recurred_from TEXT,
  -- The agenda point this task came out of, when it came out of a meeting.
  agenda_item_id TEXT,
  -- The template this task came from, when instantiated via a template/automation.
  template_id  TEXT,
  priority     TEXT NOT NULL DEFAULT 'none',
  assignees    TEXT NOT NULL DEFAULT '[]',
  labels       TEXT NOT NULL DEFAULT '[]',
  subscribers  TEXT NOT NULL DEFAULT '[]',
  parent_id    TEXT,
  cycle_id     TEXT,
  module_id    TEXT,
  estimate     REAL,
  start_date   TEXT,
  due_date     TEXT,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  completed_at INTEGER,
  archived     INTEGER NOT NULL DEFAULT 0,
  -- Who is asked to look at it. One person: said to three it is said to nobody.
  reviewer_id  TEXT,
  -- When it came to its present column, and when a person last touched it.
  -- Columns rather than a look at `clocks` or `updated_at`: a stamp in `clocks`
  -- is the last write *to* a field and is missing where the server chose the
  -- column, and every recount moves `updated_at`.
  state_since  INTEGER,
  touched_at   INTEGER,
  -- The rule that filed it. Kept on the task because the rule's log is pruned
  -- and a rule must go on knowing its own work.
  rule_id      TEXT,
  created_by   TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS tasks_seq ON tasks (workspace_id, seq);
CREATE INDEX IF NOT EXISTS tasks_project ON tasks (project_id, deleted_at);
CREATE INDEX IF NOT EXISTS tasks_state ON tasks (state_id);
CREATE INDEX IF NOT EXISTS tasks_cycle ON tasks (cycle_id);
CREATE INDEX IF NOT EXISTS tasks_parent ON tasks (parent_id);
CREATE UNIQUE INDEX IF NOT EXISTS tasks_identifier ON tasks (workspace_id, identifier);

CREATE TABLE IF NOT EXISTS task_relations (
  id              TEXT PRIMARY KEY,
  workspace_id    TEXT NOT NULL,
  task_id         TEXT NOT NULL,
  related_task_id TEXT NOT NULL,
  kind            TEXT NOT NULL DEFAULT 'relates_to',
  -- Working days of breathing room on a `blocks` link. Never negative.
  lag             INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted_at      INTEGER,
  seq             INTEGER NOT NULL DEFAULT 0,
  clocks          TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS relations_seq ON task_relations (workspace_id, seq);
CREATE INDEX IF NOT EXISTS relations_task ON task_relations (task_id);

-- How finished a page is, in a workspace's own words. The workspace's and not
-- a project's, because a wiki crosses projects: the handbook belongs to nobody
-- and still has to stand somewhere on the ladder. `kind` travels beside `name`
-- so renaming a rung does not take its meaning with it — the export marker and
-- the tidy screen ask the kind, never the word.
CREATE TABLE IF NOT EXISTS page_statuses (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'draft',
  color        TEXT NOT NULL DEFAULT '#94a3b8',
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS page_statuses_seq ON page_statuses (workspace_id, seq);

-- What kind of document a page is, in a workspace's own words: a concept, the
-- minutes of a meeting, a runbook. One per page — labels say what a page is
-- about, and a menu that held both answered neither. Workspace-wide for the
-- reason `page_statuses` is.
CREATE TABLE IF NOT EXISTS page_types (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name         TEXT NOT NULL,
  icon         TEXT,
  color        TEXT NOT NULL DEFAULT '#64748b',
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS page_types_seq ON page_types (workspace_id, seq);


CREATE TABLE IF NOT EXISTS pages (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT,
  parent_id    TEXT,
  title        TEXT NOT NULL DEFAULT 'Untitled',
  icon         TEXT,
  -- What the page says. Derived from `body` when there is one, so that search,
  -- export, sharing and the API all carry on reading plain text.
  content      TEXT NOT NULL DEFAULT '',
  -- Which of the two languages `content` is in: 'markdown' or 'html'. Stored
  -- rather than sniffed, so a page cannot render one way here and the other way
  -- in the editor.
  format       TEXT NOT NULL DEFAULT 'markdown',
  -- The same text as a CRDT. Merged rather than replaced on write, which is
  -- what makes two people typing at once a merge instead of a race.
  body         TEXT,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  archived     INTEGER NOT NULL DEFAULT 0,
  access       TEXT NOT NULL DEFAULT 'workspace',
  labels       TEXT NOT NULL DEFAULT '[]',
  -- Who asked to hear about changes. A page has no assignees, so this is the
  -- only way somebody can follow one they did not write.
  watchers     TEXT NOT NULL DEFAULT '[]',
  is_template  INTEGER NOT NULL DEFAULT 0,
  -- Written for people outside the workspace. Only a page marked so can be a
  -- support assistant's knowledge.
  public_knowledge INTEGER NOT NULL DEFAULT 0,
  -- Where a visitor can read the page themselves — a help centre's article.
  -- What a support answer's source links to, and an address it may link.
  public_url   TEXT,
  created_by   TEXT,
  cover_url    TEXT,
  -- How finished the page is: a row in `page_statuses`. NULL on every page
  -- written before there were any, and read as the workspace's draft — see
  -- `statusOf`. Not a word, so renaming a rung does not rewrite the wiki.
  status_id    TEXT,
  -- What kind of document it is: a row in `page_types`, or none.
  type_id      TEXT,
  -- A reference page, pinned to the top of the wiki as *the* page on its subject.
  pinned       INTEGER NOT NULL DEFAULT 0,
  -- The page that replaced this one; see `isSuperseded`.
  superseded_by TEXT,
  -- Whether the sub-pages are dated entries of one recurring document.
  series       INTEGER NOT NULL DEFAULT 0,
  -- How the page shows what is under it: 'chapters' reads its sub-pages as
  -- chapters of itself, 'space' gives a top of the wiki a landing page of its
  -- sections. NULL is a page and a list of sub-pages, as it always was.
  layout       TEXT,
  -- The version cut when the page last reached a `final` rung, and whether the
  -- text has moved since. Server-written: the version is in `page_versions`.
  settled_version_id TEXT,
  settled_drift INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS pages_seq ON pages (workspace_id, seq);
CREATE INDEX IF NOT EXISTS pages_parent ON pages (parent_id);

-- One board on a canvas page: a whole HTML document at a place on the page, or
-- a sticky note beside the boards. A row per board so that moving one is two
-- last-writer-wins fields, not a merge of the whole canvas.
CREATE TABLE IF NOT EXISTS artboards (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  page_id      TEXT NOT NULL,
  title        TEXT NOT NULL DEFAULT '',
  -- 'html' for a board, 'note' for a sticky note.
  kind         TEXT NOT NULL DEFAULT 'html',
  x            REAL NOT NULL DEFAULT 0,
  y            REAL NOT NULL DEFAULT 0,
  w            REAL NOT NULL DEFAULT 960,
  h            REAL NOT NULL DEFAULT 640,
  color        TEXT,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  -- What the board says: its HTML, or a note's text. Derived from `body` when
  -- there is one, the way a page's `content` is.
  content      TEXT NOT NULL DEFAULT '',
  -- The same as a text CRDT, merged rather than replaced on write.
  body         TEXT,
  created_by   TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS artboards_seq ON artboards (workspace_id, seq);
CREATE INDEX IF NOT EXISTS artboards_page ON artboards (page_id);

-- A credential the team keeps somewhere better than a page.
--
-- `value` is the one column in this database that is encrypted rather than
-- stored: AES-256-GCM under a key derived from the instance secret, which lives
-- in `.secret` beside this file and not in it. That buys exactly one thing and
-- it is worth being precise about it — a copied database is not a copied set of
-- credentials. It buys nothing at all against an operator who has the whole
-- data directory, which is the honest shape of self-hosting.
--
-- It is also absent from every row a client is sent: `ENTITIES.secret` lists it
-- under `secret`, so `serialize` cannot emit it, sync never carries it, and the
-- only way out is one route that writes an audit row on the way.
CREATE TABLE IF NOT EXISTS secrets (
  id                TEXT PRIMARY KEY,
  workspace_id      TEXT NOT NULL,
  project_id        TEXT,
  name              TEXT NOT NULL,
  description       TEXT,
  kind              TEXT NOT NULL DEFAULT 'password',
  -- Sealed. Never selected into anything a client can see.
  value             TEXT NOT NULL DEFAULT '',
  -- 'workspace', 'project' or 'private' — the same three words a page uses.
  access            TEXT NOT NULL DEFAULT 'workspace',
  created_by        TEXT,
  -- 0 means nobody has undertaken to rotate it, which is a state and not a fault.
  rotate_after_days INTEGER NOT NULL DEFAULT 0,
  rotated_at        INTEGER,
  last_used_at      INTEGER,
  last_used_by      TEXT,
  archived          INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  deleted_at        INTEGER,
  seq               INTEGER NOT NULL DEFAULT 0,
  clocks            TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS secrets_seq ON secrets (workspace_id, seq);

-- One environment a value can differ in. A row rather than a string on every
-- secret, so a rename is free and a delete can refuse while something still
-- points here. `min_role` is a floor on reading, not on seeing that it exists.
CREATE TABLE IF NOT EXISTS environments (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name         TEXT NOT NULL,
  color        TEXT,
  -- 'member', 'admin' or 'owner'. 'member' is no restriction: a guest is
  -- refused the vault before this is ever asked.
  min_role     TEXT NOT NULL DEFAULT 'member',
  sort_order   TEXT,
  archived     INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS environments_seq ON environments (workspace_id, seq);

CREATE TABLE IF NOT EXISTS page_versions (
  id         TEXT PRIMARY KEY,
  page_id    TEXT NOT NULL,
  content    TEXT NOT NULL,
  title      TEXT NOT NULL,
  author_id  TEXT,
  created_at INTEGER NOT NULL,
  -- A version somebody named — "V5", "as approved" — rather than one the
  -- server kept on its own. Named versions are never folded into the next
  -- edit and never fall off the end of the list. NULL on every automatic one.
  name       TEXT,
  note       TEXT
);
CREATE INDEX IF NOT EXISTS page_versions_page ON page_versions (page_id, created_at);

-- What a board said before each change, for its history. Server-side only,
-- like page_versions: read through the API, never synced.
CREATE TABLE IF NOT EXISTS artboard_versions (
  id          TEXT PRIMARY KEY,
  artboard_id TEXT NOT NULL,
  content     TEXT NOT NULL,
  title       TEXT NOT NULL,
  author_id   TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS artboard_versions_board ON artboard_versions (artboard_id, created_at);

CREATE TABLE IF NOT EXISTS comments (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  task_id      TEXT,
  page_id      TEXT,
  parent_id    TEXT,
  body         TEXT NOT NULL DEFAULT '',
  author_id    TEXT,
  -- Who said it, when nobody here said it: a name typed into a public share
  -- link's comment box. Never verified, and shown as unverified.
  guest_name   TEXT,
  -- The rule that wrote it, by name. `author_id` is whoever set the rule off.
  rule_name    TEXT,
  reactions    TEXT NOT NULL DEFAULT '{}',
  -- The passage a comment is about, when it was made on a selection: the quote
  -- plus its surroundings, so it can be found again after an edit.
  anchor       TEXT,
  -- When the body was last rewritten, stamped by the server. `updated_at` is
  -- not this: a reaction moves that too, and "edited" has to mean the words.
  edited_at    INTEGER,
  -- A suggestion: what the anchored passage should say instead. NULL on an
  -- ordinary comment.
  suggestion   TEXT,
  -- How the comment was settled: 'resolved', or for a suggestion 'accepted' or
  -- 'rejected'. NULL while it is open. Who and when are the server's to stamp.
  resolution   TEXT,
  resolved_by  TEXT,
  resolved_at  INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS comments_seq ON comments (workspace_id, seq);
CREATE INDEX IF NOT EXISTS comments_task ON comments (task_id);

-- A file, and the one thing it hangs on.
--
-- Three of the five link columns are named — `task_id`, `page_id`,
-- `comment_id` — and the fourth and fifth are the pair that says everything
-- else: a decision, a budget, a component, whatever `ATTACHMENT_SUBJECTS` in
-- `@kolibri/shared` lists. The alternative was a sixth named column, and then a
-- seventh, each one a fresh copy of the rule about who may see the row in the
-- pull filter, the REST guard, `canSeeFile` and MCP. Four copies of one
-- question is the shape every access bug here has had.
--
-- Exactly one of the five is ever set, and a generic spelling of one of the
-- three named kinds is moved back onto its column on the way in, so no reader
-- has to decide which field wins. `registry/attachments.ts` is where both of
-- those promises are kept.
CREATE TABLE IF NOT EXISTS attachments (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  task_id      TEXT,
  page_id      TEXT,
  comment_id   TEXT,
  subject_kind TEXT,
  subject_id   TEXT,
  name         TEXT NOT NULL,
  mime         TEXT NOT NULL DEFAULT 'application/octet-stream',
  size         INTEGER NOT NULL DEFAULT 0,
  url          TEXT NOT NULL,
  thumb_url    TEXT,
  width        INTEGER,
  height       INTEGER,
  checksum     TEXT,
  uploaded_by  TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS attachments_seq ON attachments (workspace_id, seq);
CREATE INDEX IF NOT EXISTS attachments_task ON attachments (task_id);
CREATE INDEX IF NOT EXISTS attachments_page ON attachments (page_id);
-- The index over (subject_kind, subject_id) is in `db/index.ts` and not here,
-- because this file runs before the columns are added to an existing database.
-- That is not a style choice; it is the difference between an upgrade that
-- boots and one that dies at import with `no such column`.

-- Time actually spent, as opposed to `tasks.estimate`, which is time guessed.
-- One row per stretch of work. A row with `started_at` set and no minutes yet
-- is a timer that is still running; stopping it fills the minutes in.
CREATE TABLE IF NOT EXISTS time_entries (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT,
  task_id      TEXT,
  user_id      TEXT NOT NULL,
  minutes      INTEGER NOT NULL DEFAULT 0,
  spent_on     TEXT NOT NULL,
  note         TEXT,
  started_at   INTEGER,
  billable     INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS time_entries_seq ON time_entries (workspace_id, seq);
CREATE INDEX IF NOT EXISTS time_entries_task ON time_entries (task_id);
CREATE INDEX IF NOT EXISTS time_entries_user ON time_entries (user_id, spent_on);

-- What an hour is worth, from a day. Amounts are INTEGER minor units, as
-- everywhere money is stored here.
--
-- Never edited in place: raising a rate is inserting a row with a later
-- `starts_on`, so what last quarter cost stays what last quarter cost. There is
-- no end date — the next row's start is the end.
--
-- The one table here that does not reach every member. A rate is close enough
-- to somebody's pay that it goes to owners and admins only, and so does
-- everything computed from it: a total is a rate anybody can divide back out.
CREATE TABLE IF NOT EXISTS rates (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  -- Null is anybody's; null project is everywhere. Most specific wins — see
  -- `resolveRate` in @kolibri/shared.
  user_id      TEXT,
  project_id   TEXT,
  -- cost | billable. What the hour costs, and what it is charged at.
  kind         TEXT NOT NULL DEFAULT 'cost',
  amount       INTEGER NOT NULL DEFAULT 0,
  currency     TEXT NOT NULL DEFAULT 'EUR',
  starts_on    TEXT NOT NULL,
  note         TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS rates_seq ON rates (workspace_id, seq);
CREATE INDEX IF NOT EXISTS rates_lookup ON rates (workspace_id, kind, starts_on);

-- ------------------------------------------------------------ landscape --
--
-- The estate: who you buy from, what runs where, and the documented steps from
-- one shape of it to the next.
--
-- There is deliberately no "landscape" table. Which components make up the
-- estate on a given day falls out of `live_from` and `live_until`, so current
-- and future are the same query with two dates rather than two sets of rows
-- somebody has to keep in step by hand. See `landscape.ts`.

CREATE TABLE IF NOT EXISTS vendors (
  id             TEXT PRIMARY KEY,
  workspace_id   TEXT NOT NULL,
  name           TEXT NOT NULL,
  kind           TEXT NOT NULL DEFAULT 'other',
  website        TEXT,
  contact        TEXT,
  contract_start TEXT,
  contract_end   TEXT,
  -- Days of notice before `contract_end`. Its own column because it is the one
  -- thing about a contract with a deadline attached — the day you stop being
  -- able to leave — and nothing can compute that from a note.
  notice_days    INTEGER NOT NULL DEFAULT 0,
  note           TEXT,
  archived       INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  deleted_at     INTEGER,
  seq            INTEGER NOT NULL DEFAULT 0,
  clocks         TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS vendors_seq ON vendors (workspace_id, seq);

-- One thing in the estate. `parent_id` nests it: a machine holds its instances,
-- an account holds its seats. Amounts are INTEGER minor units, as everywhere.
CREATE TABLE IF NOT EXISTS components (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  vendor_id    TEXT,
  parent_id    TEXT,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'server',
  environment  TEXT NOT NULL DEFAULT 'production',
  -- A label. The dates below are what actually decide whether this is in the
  -- landscape on a day; this answers only where a date is missing.
  status       TEXT NOT NULL DEFAULT 'live',
  live_from    TEXT,
  live_until   TEXT,
  location     TEXT,
  reference    TEXT,
  -- Per occurrence, speaking the same vocabulary a budget line does, so the two
  -- figures can be compared without one of them being converted first.
  amount       INTEGER NOT NULL DEFAULT 0,
  recurrence   TEXT NOT NULL DEFAULT 'monthly',
  currency     TEXT NOT NULL DEFAULT 'EUR',
  -- The plan line this is charged to. Null is a cost nobody has budgeted.
  line_id      TEXT,
  owner_id     TEXT,
  -- Projects that depend on this. A dependency, not a cost split — the split
  -- lives on the budget line.
  projects     TEXT NOT NULL DEFAULT '[]',
  note         TEXT,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS components_seq ON components (workspace_id, seq);
CREATE INDEX IF NOT EXISTS components_vendor ON components (vendor_id);
CREATE INDEX IF NOT EXISTS components_parent ON components (parent_id);
CREATE INDEX IF NOT EXISTS components_line ON components (line_id);

-- A documented step from one landscape to the next: what goes, what arrives.
-- Two lists rather than prose, so the same thing that makes it readable makes
-- it checkable against the register — see `moveProgress`.
CREATE TABLE IF NOT EXISTS moves (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name         TEXT NOT NULL,
  description  TEXT,
  status       TEXT NOT NULL DEFAULT 'proposed',
  leaving      TEXT NOT NULL DEFAULT '[]',
  arriving     TEXT NOT NULL DEFAULT '[]',
  target_date  TEXT,
  owner_id     TEXT,
  project_id   TEXT,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS moves_seq ON moves (workspace_id, seq);

CREATE TABLE IF NOT EXISTS views (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT,
  team_id      TEXT,
  name         TEXT NOT NULL,
  icon         TEXT,
  layout       TEXT NOT NULL DEFAULT 'list',
  filters      TEXT NOT NULL DEFAULT '{}',
  group_by     TEXT NOT NULL DEFAULT 'state',
  order_by     TEXT NOT NULL DEFAULT 'manual',
  show_done    INTEGER NOT NULL DEFAULT 1,
  shared       INTEGER NOT NULL DEFAULT 1,
  owner_id     TEXT,
  sort_order   TEXT NOT NULL DEFAULT 'V',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS views_seq ON views (workspace_id, seq);

-- A task, pre-written. Usable by hand and by the automations below.
CREATE TABLE IF NOT EXISTS templates (
  id                TEXT PRIMARY KEY,
  workspace_id      TEXT NOT NULL,
  project_id        TEXT,
  name              TEXT NOT NULL,
  kind              TEXT NOT NULL DEFAULT 'task',
  icon              TEXT,
  title             TEXT NOT NULL,
  description       TEXT,
  priority          TEXT NOT NULL DEFAULT 'none',
  labels            TEXT NOT NULL DEFAULT '[]',
  assignees         TEXT NOT NULL DEFAULT '[]',
  estimate          REAL,
  subtasks          TEXT NOT NULL DEFAULT '[]',
  target_project_id TEXT,
  due_in_days       INTEGER,
  -- Whether the checklist becomes tasks of its own or lines to tick in the
  -- description. Lines are the default for a new one: a sub-task is work with
  -- somebody on it, and three questions about a review are not.
  as_subtasks       INTEGER NOT NULL DEFAULT 1,
  created_by        TEXT,
  archived          INTEGER NOT NULL DEFAULT 0,
  sort_order        TEXT NOT NULL DEFAULT 'V',
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  deleted_at        INTEGER,
  seq               INTEGER NOT NULL DEFAULT 0,
  clocks            TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS templates_seq ON templates (workspace_id, seq);

-- When something happens to a task, make a task from a template.
-- What the scheduler has already done. Not synced: it is bookkeeping, and the
-- effect it guards (a notification, a task) is the thing people see.
-- Outgoing webhooks. Rules act inwards; this is the way out.
CREATE TABLE IF NOT EXISTS webhooks (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT,
  name         TEXT NOT NULL DEFAULT '',
  url          TEXT NOT NULL,
  -- Comma-separated. The list of names is `WEBHOOK_EVENTS` in @kolibri/shared,
  -- which is where the screen offering the checkboxes reads it from too.
  events       TEXT NOT NULL DEFAULT 'task.created,task.updated',
  -- Signs the body so the receiver can tell it came from here.
  secret       TEXT NOT NULL DEFAULT '',
  enabled      INTEGER NOT NULL DEFAULT 1,
  -- 'out' posts to somebody else; 'in' gives another service a URL to post to.
  direction    TEXT NOT NULL DEFAULT 'out',
  -- The message shape: 'kolibri' is the signed JSON; 'slack' and 'discord' are
  -- what those two will actually render.
  format       TEXT NOT NULL DEFAULT 'kolibri',
  created_by   TEXT,
  last_status  INTEGER,
  last_error   TEXT,
  last_sent_at INTEGER,
  -- The incoming half: when something last arrived, and what came of it as the
  -- JSON of `HookResult` — a card that says "never" about a hook that hears a
  -- push a day sends people looking for a fault at the sender.
  last_received_at INTEGER,
  last_result  TEXT,
  -- The receiver's own key, sent on every call where it asks for one: the
  -- header's name, which devices are told, and the value, sealed under a key
  -- that is not in the database and handed out by nothing.
  auth_header  TEXT,
  auth_value   TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS webhooks_seq ON webhooks (workspace_id, seq);

CREATE TABLE IF NOT EXISTS reminders (
  marker     TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (marker, user_id)
);

CREATE TABLE IF NOT EXISTS automations (
  id                 TEXT PRIMARY KEY,
  workspace_id       TEXT NOT NULL,
  project_id         TEXT,
  name               TEXT NOT NULL,
  enabled            INTEGER NOT NULL DEFAULT 1,
  trigger_kind       TEXT NOT NULL DEFAULT 'state_entered',
  trigger_state_id   TEXT,
  trigger_group      TEXT,
  -- For `due_in`: how many days before the due date it fires.
  trigger_days       INTEGER NOT NULL DEFAULT 1,
  -- What it does: file a template, or set fields on the task that triggered it.
  action_kind        TEXT NOT NULL DEFAULT 'file_template',
  -- For `set_fields`: a JSON patch, e.g. {"priority":"urgent"}.
  action_patch       TEXT NOT NULL DEFAULT '{}',
  -- `template_id` is only required for `file_template`.
  template_id        TEXT NOT NULL DEFAULT '',
  recipients         TEXT NOT NULL DEFAULT '[]',
  fan_out            TEXT NOT NULL DEFAULT 'single',
  exclude_actor      INTEGER NOT NULL DEFAULT 1,
  link_kind          TEXT NOT NULL DEFAULT 'relates_to',
  apply_to_generated INTEGER NOT NULL DEFAULT 0,
  once               INTEGER NOT NULL DEFAULT 0,
  -- The last day a `due_in` rule swept. Kept for a server that is rolled back;
  -- `rule_marks` says what was handled now, per task rather than per day.
  last_run_day       TEXT,
  -- The whole of the rule, as `RuleDefinition` in shared describes it. Null
  -- for a rule nobody has saved since definitions existed: the columns above
  -- are read as one then. Only the server writes it, so two people editing at
  -- once cannot merge into a rule neither of them wrote.
  definition         TEXT,
  -- Who wrote it, who saved it last and when, and the role they had. The last
  -- one is what the rule may do from then on, whoever has left since.
  created_by         TEXT,
  saved_by           TEXT,
  saved_at           INTEGER,
  saved_role         TEXT,
  -- Failures in a row, and why it was switched off when nobody did.
  failures           INTEGER NOT NULL DEFAULT 0,
  paused_reason      TEXT,
  sort_order         TEXT NOT NULL DEFAULT 'V',
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  deleted_at         INTEGER,
  seq                INTEGER NOT NULL DEFAULT 0,
  clocks             TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS automations_seq ON automations (workspace_id, seq);

-- What a rule actually did, including when it decided to do nothing. Server-side
-- bookkeeping: not synced, but readable so a rule that never fires is not a
-- mystery. `skipped` holds the reason, empty when a task was created.
CREATE TABLE IF NOT EXISTS automation_runs (
  id              TEXT PRIMARY KEY,
  workspace_id    TEXT NOT NULL,
  automation_id   TEXT NOT NULL,
  task_id         TEXT NOT NULL,
  created_task_id TEXT,
  actor_id        TEXT,
  skipped         TEXT NOT NULL DEFAULT '',
  -- Where it ran, for whoever may only read some projects' work.
  project_id      TEXT,
  page_id         TEXT,
  -- The run of rules it was part of, and what it did: fields with their old
  -- and new values, tasks filed, people told, the condition that did not hold.
  chain_id        TEXT,
  detail          TEXT,
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS automation_runs_rule ON automation_runs (automation_id, created_at);
CREATE INDEX IF NOT EXISTS automation_runs_task ON automation_runs (task_id);
CREATE INDEX IF NOT EXISTS automation_runs_created ON automation_runs (created_task_id);
CREATE INDEX IF NOT EXISTS automation_runs_recent ON automation_runs (workspace_id, created_at);

-- What a rule has already dealt with, for as long as the rule exists.
--
-- Apart from the log on purpose. "At most once for any one task" and "this
-- deadline has been handled" used to be read out of the log, and a log is
-- pruned: ninety days later the rule would have started again on old work.
CREATE TABLE IF NOT EXISTS rule_marks (
  rule_id    TEXT NOT NULL,
  mark       TEXT NOT NULL,
  -- The task a call's key was filed as, so the next call about it finds it.
  ref        TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (rule_id, mark)
);

-- A rule waiting for a quiet moment: a page is edited a letter at a time, and
-- one sitting is one edit.
CREATE TABLE IF NOT EXISTS rule_waits (
  rule_id    TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  actor_id   TEXT,
  due_at     INTEGER NOT NULL,
  PRIMARY KEY (rule_id, subject_id)
);

-- What a rule said, each time somebody changed it. Server-side like the log:
-- a history to look at and go back to, not state a device needs.
CREATE TABLE IF NOT EXISTS rule_versions (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  rule_id      TEXT NOT NULL,
  -- 'saved' | 'on' | 'off' | 'moved' | 'deleted' | 'restored'
  what         TEXT NOT NULL,
  actor_id     TEXT,
  via          TEXT,
  snapshot     TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rule_versions_rule ON rule_versions (rule_id, created_at);

CREATE TABLE IF NOT EXISTS notifications (
  id           TEXT PRIMARY KEY,
  -- Null when the row belongs to no workspace at all. That is a direct
  -- conversation and everything about it: two people may share no workspace,
  -- or several, and filing their conversation under one of them would make it
  -- vanish when either switched. See `crossWorkspace` in the entity registry.
  workspace_id TEXT,
  user_id      TEXT NOT NULL,
  kind         TEXT NOT NULL,
  title        TEXT NOT NULL,
  body         TEXT,
  task_id      TEXT,
  page_id      TEXT,
  -- Where to go when the notification is not about one task or one page. A
  -- report from outside is about a project's queue, not a row; a message is
  -- about a conversation.
  project_id   TEXT,
  channel_id   TEXT,
  -- ...or about a ballot, which is neither. Note that a notification carrying
  -- this must be read *before* `project_id` by whatever turns one into a link:
  -- a decision has a project too, and the project branch would take somebody to
  -- an intake queue instead of to the question they were asked.
  decision_id  TEXT,
  -- ...or about a meeting: somebody was made responsible for a point on it.
  -- Read before `project_id` for the reason `decision_id` is.
  meeting_id   TEXT,
  -- ...or about a support conversation: a visitor wrote through a widget.
  -- Read before `project_id` too: the widget's project is a board, and the
  -- person was asked to answer somebody, not to look at one.
  conversation_id TEXT,
  -- ...or about an incident: somebody was put on one, or a P1 was opened. Read
  -- before `project_id` for the reason the three above are.
  incident_id  TEXT,
  -- ...or about something with no column here: a path in the app, `/kpis/…` or
  -- `/budgets/…`. Written by the server only, and read before `project_id` too.
  link         TEXT,
  -- Where this one may be carried, when its sender decided: a JSON list. Null
  -- leaves it to each person's own settings, as every other kind does.
  channels     TEXT,
  actor_id     TEXT,
  read_at      INTEGER,
  archived_at  INTEGER,
  -- Telegram delivery, tracked on the notification rather than in a second
  -- queue: the row already exists, already belongs to one recipient, and is
  -- the thing being delivered. `telegram_sent_at` null with attempts below the
  -- limit is what the retry sweep looks for.
  telegram_sent_at INTEGER,
  telegram_attempts INTEGER NOT NULL DEFAULT 0,
  telegram_error TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications (user_id, seq);
-- What has been said about a task since a moment: a move that is taken back asks
-- for each card, see `modules/notifications/withdraw.ts`.
CREATE INDEX IF NOT EXISTS notifications_task ON notifications (task_id, created_at);

-- A tombstone that was itself thrown away. Emptying the trash removes the row
-- and leaves one of these, because a device holding the tombstone would
-- otherwise keep it in its own trash and be able to put it back.
-- Something reported from outside the workspace. Deliberately not a task:
-- letting an anonymous form write into the backlog points a stranger's keyboard
-- at the thing the team reads every morning. It becomes a task when somebody
-- accepts it.
CREATE TABLE IF NOT EXISTS intakes (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT NOT NULL,
  share_id     TEXT,
  reporter     TEXT,
  email        TEXT,
  title        TEXT NOT NULL,
  body         TEXT,
  status       TEXT NOT NULL DEFAULT 'new',
  task_id      TEXT,
  handled_by   TEXT,
  handled_at   INTEGER,
  -- The language the form was in when it was filled in.
  locale       TEXT,
  -- What the reporter has been written back, as a list: when, by whom, what.
  answers      TEXT NOT NULL DEFAULT '[]',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_intakes_workspace ON intakes(workspace_id, seq);
CREATE INDEX IF NOT EXISTS idx_intakes_project ON intakes(project_id, status);

CREATE TABLE IF NOT EXISTS purges (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  entity       TEXT NOT NULL,
  row_id       TEXT NOT NULL,
  reason       TEXT NOT NULL DEFAULT 'manual',
  -- The row that stands for the same thing now, for a device that has not heard
  -- yet and changes it under the old id. See `onlyOne` in `planning/rules/people.ts`.
  replaced_by  TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_purges_workspace ON purges(workspace_id, seq);
-- Every new row asks whether one with its id was ever thrown away.
CREATE INDEX IF NOT EXISTS idx_purges_row ON purges(row_id);

-- Whom a thing was closed to, and when: a project they were taken out of, a task
-- carried into another one, a page that is its author's alone now. One person, or
-- '' for everybody, where everybody had it. The row is still there, and what hangs
-- on it. A pull that passes `seq` tells whoever may not see it any more to drop
-- it; see `kernel/sync/by-place.ts`. It says itself who and what is meant, because
-- the row that made it so may be emptied out of the trash before a device is back.
CREATE TABLE IF NOT EXISTS closed_to (
  entity       TEXT NOT NULL,
  row_id       TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  seq          INTEGER NOT NULL,
  PRIMARY KEY (entity, row_id, user_id)
);
CREATE INDEX IF NOT EXISTS closed_to_workspace ON closed_to (workspace_id, seq);

-- What was opened to one person alone, who was let into it. The rows in it do not
-- move, because everybody else has them. So it says which of them were there: those
-- with a `seq` behind `after` and up to `until`, a page of them to a line.
CREATE TABLE IF NOT EXISTS opened_to (
  user_id      TEXT NOT NULL,
  entity       TEXT NOT NULL,
  row_id       TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  after        INTEGER NOT NULL,
  until        INTEGER NOT NULL,
  seq          INTEGER NOT NULL,
  PRIMARY KEY (user_id, entity, row_id, after)
);
CREATE INDEX IF NOT EXISTS opened_to_person ON opened_to (user_id, workspace_id, seq);

CREATE TABLE IF NOT EXISTS activities (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT,
  task_id      TEXT,
  page_id      TEXT,
  -- A product's or a topic's own trail: its rung, its target, its kind.
  product_id   TEXT,
  -- Which secret was read, set, rotated. The only entry kind that records a
  -- *read*: everything else here is a write, and for a credential the read is
  -- the event worth keeping.
  secret_id    TEXT,
  actor_id     TEXT,
  verb         TEXT NOT NULL,
  field        TEXT,
  old_value    TEXT,
  new_value    TEXT,
  -- How it came about, when it was not the actor at a screen: 'assistant',
  -- 'rule', 'hook' and the rest of `DOORS` in write-path/repo.ts. Which rule or
  -- hook, and what it was called, because the row may be gone by the time
  -- somebody asks who changed the priority.
  via          TEXT,
  cause_id     TEXT,
  cause_name   TEXT,
  -- What the change wrote over on a task: since when it had been in its column
  -- and when it was last touched. The way back out of a slip puts both back,
  -- see kernel/write-path/takeback.ts. No client is sent them.
  was_since    INTEGER,
  was_touched  INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS activities_seq ON activities (workspace_id, seq);
CREATE INDEX IF NOT EXISTS activities_task ON activities (task_id, created_at);
CREATE INDEX IF NOT EXISTS activities_audit ON activities (workspace_id, created_at);

-- Conversations. A named channel, or the direct one between two people.
--
-- A direct channel's id is derived from its members (`dm.<a>.<b>`, sorted), so
-- two people opening a conversation with each other while both are offline end
-- up in one conversation rather than two holding half the history each. See
-- packages/shared/src/chat.ts.
--
-- `members` empty means the workspace rather than nobody: an open channel is
-- open, and the alternative is writing every member into every channel and then
-- keeping that list right as people join and leave.
CREATE TABLE IF NOT EXISTS channels (
  id           TEXT PRIMARY KEY,
  -- Null when the row belongs to no workspace at all. That is a direct
  -- conversation and everything about it: two people may share no workspace,
  -- or several, and filing their conversation under one of them would make it
  -- vanish when either switched. See `crossWorkspace` in the entity registry.
  workspace_id TEXT,
  -- A channel can belong to a project, and then it is only visible to people
  -- who can see that project. Null is a workspace-wide channel.
  project_id   TEXT,
  kind         TEXT NOT NULL DEFAULT 'channel',
  name         TEXT NOT NULL DEFAULT '',
  topic        TEXT,
  is_private   INTEGER NOT NULL DEFAULT 0,
  members      TEXT NOT NULL DEFAULT '[]',
  -- Who may add and remove people here: 'members' (anybody already in it) or
  -- 'admins' (whoever opened it, plus a workspace owner or admin). Per channel
  -- rather than per instance, because a team channel and a channel a client
  -- can see want different answers and both exist in the same workspace.
  invite_policy TEXT NOT NULL DEFAULT 'members',
  archived_at  INTEGER,
  created_by   TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS channels_seq ON channels (workspace_id, seq);

CREATE TABLE IF NOT EXISTS messages (
  id           TEXT PRIMARY KEY,
  -- Null when the row belongs to no workspace at all. That is a direct
  -- conversation and everything about it: two people may share no workspace,
  -- or several, and filing their conversation under one of them would make it
  -- vanish when either switched. See `crossWorkspace` in the entity registry.
  workspace_id TEXT,
  channel_id   TEXT NOT NULL,
  author_id    TEXT,
  body         TEXT NOT NULL DEFAULT '',
  -- The message this one answers, for a short thread inside the stream. Not a
  -- separate thread view: a conversation that needs one is a page.
  reply_to     TEXT,
  -- { "👍": [userId, …] }, the same shape comments have used since the first
  -- release. Counting is the point; who reacted is a tooltip.
  reactions    TEXT NOT NULL DEFAULT '{}',
  edited_at    INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS messages_seq ON messages (workspace_id, seq);
CREATE INDEX IF NOT EXISTS messages_channel ON messages (channel_id, created_at);

-- How far one person has read one conversation, and what they want told to
-- them about it. Private: where somebody has got to is nobody else's business,
-- and a read receipt is deliberately not a feature here.
--
-- The id is `<channel>::<user>` so two devices marking the same conversation
-- read converge on one row instead of racing to create two.
CREATE TABLE IF NOT EXISTS channel_reads (
  id           TEXT PRIMARY KEY,
  -- Null when the row belongs to no workspace at all. That is a direct
  -- conversation and everything about it: two people may share no workspace,
  -- or several, and filing their conversation under one of them would make it
  -- vanish when either switched. See `crossWorkspace` in the entity registry.
  workspace_id TEXT,
  channel_id   TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  last_read_at INTEGER NOT NULL DEFAULT 0,
  -- 'all' | 'mentions' | 'none'. The default is 'mentions' for a channel and
  -- 'all' for a direct conversation — being written to directly is the case
  -- where silence would be wrong.
  notify       TEXT NOT NULL DEFAULT 'mentions',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS channel_reads_seq ON channel_reads (workspace_id, seq);
CREATE INDEX IF NOT EXISTS channel_reads_user ON channel_reads (user_id, channel_id);

CREATE TABLE IF NOT EXISTS applied_mutations (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  applied_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS applied_mutations_at ON applied_mutations (applied_at);

CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5 (
  kind UNINDEXED,
  ref_id UNINDEXED,
  workspace_id UNINDEXED,
  project_id UNINDEXED,
  title,
  body,
  tokenize = 'unicode61 remove_diacritics 2'
);
-- Which index row holds which subject: `kind` and `ref_id` are UNINDEXED, so a
-- delete by them scanned every workspace's entries on every write.
CREATE TABLE IF NOT EXISTS search_refs (
  kind   TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  doc    INTEGER NOT NULL,
  PRIMARY KEY (kind, ref_id)
);

-- Content-addressed blob store. Uploading the same image twice costs one row.
-- One blob, one row per workspace that holds it.
--
-- Uploads are content-addressed, so two workspaces sending identical bytes
-- share the stored object. They must not share the *row*: it carries the
-- workspace, and with `hash` alone as the key the second uploader got no row
-- at all — and then a 403 reading back the file they had just sent.
CREATE TABLE IF NOT EXISTS files (
  hash         TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  name         TEXT NOT NULL,
  mime         TEXT NOT NULL,
  size         INTEGER NOT NULL,
  width        INTEGER,
  height       INTEGER,
  created_by   TEXT,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (hash, workspace_id)
);
CREATE INDEX IF NOT EXISTS files_workspace ON files (workspace_id);

-- Outgoing mail. Queued rather than sent inline so a slow or broken relay can
-- never block a request, and a failed send can be retried with backoff.
-- Devices that asked to be woken. A subscription is a URL the push service
-- gave the browser; it is not a secret of ours, and it is thrown away the
-- moment that service says it is gone.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  endpoint     TEXT NOT NULL UNIQUE,
  p256dh       TEXT,
  auth         TEXT,
  failures     INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT,
  last_sent_at INTEGER,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user ON push_subscriptions (user_id);

-- Phones running the packaged app that asked to be woken. The token is what
-- Apple or Google issued to the app; it is sent to the push relay and nowhere
-- else, with nothing about the notification beside it. Tied to the session
-- that registered it, so signing out — or revoking that session from another
-- device — stops the waking with it, rather than leaving a phone that is signed
-- out, or signed in to somebody else's account, buzzing for this one.
CREATE TABLE IF NOT EXISTS app_push_tokens (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  session_id   TEXT NOT NULL,
  platform     TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
  token        TEXT NOT NULL UNIQUE,
  last_sent_at INTEGER,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS app_push_tokens_user ON app_push_tokens (user_id);

-- Addresses that must not be written to again: a hard bounce or a complaint.
-- Keyed by address rather than by user, because an invite goes to somebody who
-- has no account yet and bounces just the same.
CREATE TABLE IF NOT EXISTS email_suppressions (
  email      TEXT PRIMARY KEY,
  reason     TEXT NOT NULL DEFAULT 'bounce',
  detail     TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS email_queue (
  id           TEXT PRIMARY KEY,
  user_id      TEXT,
  workspace_id TEXT,
  to_email     TEXT NOT NULL,
  subject      TEXT NOT NULL,
  body_text    TEXT NOT NULL,
  body_html    TEXT,
  headers      TEXT NOT NULL DEFAULT '{}',
  kind         TEXT NOT NULL DEFAULT 'notification',
  send_after   INTEGER NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT,
  sent_at      INTEGER,
  failed_at    INTEGER,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS email_queue_pending ON email_queue (sent_at, failed_at, send_after);

-- One call out, and what became of it.
--
-- The webhook row used to carry one slot — the last status, the last error —
-- which answers "is this endpoint alive" and nothing else. A workflow that
-- files an invoice needs the other question answered: did *that* event arrive.
--
-- So a delivery is a row, in the shape `email_queue` already proved: due when
-- `send_after` passes, finished when `sent_at` or `failed_at` is stamped. The
-- body is stored rather than rebuilt, because a replay has to be the same call
-- — a body rebuilt an hour later would carry the task as it is now, signed as
-- though it were what happened then.
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  webhook_id   TEXT NOT NULL,
  event        TEXT NOT NULL,
  body         TEXT NOT NULL,
  -- What it was about, in words, for the log — and the ids behind the words,
  -- because the log is read by administrators who may not be in that project.
  subject      TEXT,
  about        TEXT,
  -- The run of rules it is part of, sent as `x-kolibri-chain`, so a receiver
  -- that calls back can say what it is answering.
  chain_id     TEXT,
  status       INTEGER,
  attempts     INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT,
  send_after   INTEGER NOT NULL,
  sent_at      INTEGER,
  failed_at    INTEGER,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS webhook_deliveries_pending ON webhook_deliveries (sent_at, failed_at, send_after);
CREATE INDEX IF NOT EXISTS webhook_deliveries_hook ON webhook_deliveries (webhook_id, created_at);

-- What an incoming hook has already acted on, so the same delivery sent again
-- — a retry, a click on "Redeliver" — has one effect. Only the ones that had
-- an effect: one that did nothing the first time may be tried again freely.
CREATE TABLE IF NOT EXISTS webhook_arrivals (
  webhook_id   TEXT NOT NULL,
  delivery     TEXT NOT NULL,
  arrived_at   INTEGER NOT NULL,
  PRIMARY KEY (webhook_id, delivery)
);

-- What arrived at an incoming hook and what came of it, for a fortnight:
-- also when nothing did, because "it arrived and no rule was waiting" and "it
-- never arrived" are two different afternoons. `body` is on the newest one
-- only, for picking fields out of.
CREATE TABLE IF NOT EXISTS webhook_calls (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  webhook_id   TEXT NOT NULL,
  received_at  INTEGER NOT NULL,
  -- What the sender calls it: 'push', 'pull_request closed', 'firing'.
  event        TEXT,
  result       TEXT NOT NULL,
  body         TEXT
);
CREATE INDEX IF NOT EXISTS webhook_calls_hook ON webhook_calls (webhook_id, received_at);

-- One-time codes that connect a Kolibri account to a Telegram chat.
--
-- The account holder starts the conversation from their own Telegram, which is
-- the only way round that works: the server cannot message a chat it has never
-- heard of, and asking somebody to paste a numeric chat id is asking them to
-- find something Telegram does not show. So Kolibri hands out a code, the
-- person taps a link that sends `/start <code>` to the bot, and the update
-- carries the chat id with it.
--
-- Short-lived and single-use. A code that survived would be a way to point
-- somebody else's notifications at your own chat.
CREATE TABLE IF NOT EXISTS telegram_links (
  code       TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS telegram_links_user ON telegram_links (user_id);

-- Where the long poll got to. One row, id 1: `getUpdates` is a cursor, and
-- losing it would replay every update the bot ever received.
CREATE TABLE IF NOT EXISTS telegram_cursor (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  offset    INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

-- Settings an admin typed into the app, which win over the environment.
--
-- The key is the environment variable's own name — `KOLIBRI_SMTP_HOST` and the
-- rest — because there is no second vocabulary to learn and the documentation
-- already names them. A row here is an override; deleting it hands the setting
-- back to whatever the container was started with.
--
-- `secret` marks a value that is stored sealed rather than in the clear: an
-- SMTP password, a bot token, a model key. The seal is AES-256-GCM under a key
-- derived from the instance secret, which lives in a file next to this
-- database rather than inside it — so a stolen database alone is not a stolen
-- relay. See `lib/settings.ts`.
CREATE TABLE IF NOT EXISTS instance_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  secret     INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);

-- The last time a backup was sent somewhere other than the backup directory,
-- one row per place: a bucket, an address. A snapshot that went to a bucket or
-- an inbox leaves nothing on this disk to list, so without this the only
-- evidence that last night's arrived anywhere would be a log line — and the
-- commonest backup failure is the one nobody looked at the log for.
--
-- `snapshot` and `ok` are the latest attempt; `delivered` is the latest that
-- arrived, kept apart so a failure tonight does not hide when it last worked.
CREATE TABLE IF NOT EXISTS backup_deliveries (
  destination  TEXT PRIMARY KEY,
  snapshot     TEXT NOT NULL,
  attempted_at INTEGER NOT NULL,
  ok           INTEGER NOT NULL,
  detail       TEXT NOT NULL DEFAULT '',
  delivered    TEXT,
  delivered_at INTEGER
);

-- A mail account this workspace has connected. Syncable, so the settings
-- screen and the client's mailbox list come down the same pull as everything
-- else — but note what is *not* here: the password. That lives in
-- `mailbox_credentials`, sealed, and is never selected into a sync feed.
CREATE TABLE IF NOT EXISTS mailboxes (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  address      TEXT NOT NULL,
  name         TEXT NOT NULL DEFAULT '',
  host         TEXT NOT NULL DEFAULT '',
  port         INTEGER NOT NULL DEFAULT 993,
  encryption   TEXT NOT NULL DEFAULT 'tls',
  username     TEXT NOT NULL DEFAULT '',
  -- Which folders to read. Empty means INBOX alone, which is what almost every
  -- shared inbox wants: Sent and Archive double the storage and are usually
  -- the same conversations seen from the other end.
  folders      TEXT NOT NULL DEFAULT '[]',
  -- 'workspace' or 'members'. See `canReadMailbox`, which is the one place the
  -- question is answered, and note that an empty `members` list on a
  -- restricted mailbox means nobody rather than everybody.
  access       TEXT NOT NULL DEFAULT 'workspace',
  members      TEXT NOT NULL DEFAULT '[]',
  enabled      INTEGER NOT NULL DEFAULT 1,
  -- How far back the first pass reaches. 0 is everything, which on a ten-year
  -- inbox is a long first night and exactly what somebody hunting for old tax
  -- documents asked for.
  sync_days    INTEGER NOT NULL DEFAULT 365,
  created_by   TEXT,
  last_sync_at INTEGER,
  last_error   TEXT,
  last_status  TEXT NOT NULL DEFAULT 'never',
  message_count INTEGER NOT NULL DEFAULT 0,
  -- For each folder, from when on a mail in it is news to a rule: a folder that
  -- is added later is full of old ones. Server-only; see `newsSince` in
  -- `modules/mail/poll.ts`.
  folders_since TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS mailboxes_seq ON mailboxes (workspace_id, seq);
CREATE UNIQUE INDEX IF NOT EXISTS mailboxes_address ON mailboxes (workspace_id, address) WHERE deleted_at IS NULL;

-- The password, in its own table and sealed.
--
-- Its own table rather than a column on `mailboxes` because of what the sync
-- feed does: it selects whole rows. `serialize` drops `secret` fields on the
-- way out and that is a real guard, but it is one line standing between a
-- credential and every device in the workspace, and the credential is for
-- somebody else's mail server. A column that is never selected is a stronger
-- statement than a column that is selected and then deleted — and the day a
-- new read path forgets, this one has nothing to forget.
--
-- The seal is the same one `instance_settings` uses: AES-256-GCM under a key
-- derived from the instance secret, which lives beside the database rather
-- than inside it, so a copied backup is not a copied inbox.
CREATE TABLE IF NOT EXISTS mailbox_credentials (
  mailbox_id TEXT PRIMARY KEY,
  -- The long-lived credential, sealed: a password, or an OAuth refresh token.
  -- One column for both because they are the same thing to everything that
  -- touches this row — the secret that outlives a session and must never be
  -- read back out — and `kind` is what tells them apart where it matters.
  secret     TEXT NOT NULL,
  -- 'password' or 'oauth'.
  kind       TEXT NOT NULL DEFAULT 'password',
  -- Which provider minted it, for the refresh. Empty for a password.
  provider   TEXT NOT NULL DEFAULT '',
  -- The short-lived half, sealed too. Cached rather than fetched per poll: a
  -- token endpoint hit every five minutes per mailbox is a rate limit waiting
  -- to happen, and the provider already told us when it expires.
  --
  -- Named `access_token` and not `access`, which is what it was called for
  -- about an hour: `mailboxes.access` two tables away means who is allowed to
  -- read the inbox, and two columns with one name meaning two things is a join
  -- somebody writes wrong later without either side looking odd.
  access_token TEXT,
  expires_at INTEGER,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);

-- One message, as it was found in a mailbox.
--
-- Not an entity, and the reason is worth stating where the rows are: a mailbox
-- has tens of thousands of these, and syncing them into every device's mirror
-- to make an assistant's search work would be the largest storage cost in the
-- product paid for the one reader that is not a browser. They are read over the
-- API and MCP, both of which check `canReadMailbox` first.
--
-- `uid` is the mailbox's own number for the message within a folder, and
-- `(mailbox_id, folder, uid)` is what makes a re-poll idempotent: IMAP promises
-- a UID is stable and never reused while `uidvalidity` holds, so the poller
-- fetches "everything above the highest UID I have" and a restart mid-fetch
-- costs a duplicate of nothing.
CREATE TABLE IF NOT EXISTS mail_messages (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  mailbox_id   TEXT NOT NULL,
  folder       TEXT NOT NULL DEFAULT 'INBOX',
  uid          INTEGER NOT NULL,
  -- The `Message-ID` header. Not unique here on purpose: the same message
  -- arrives in `support@` and in `info@` when somebody was in Cc, and both
  -- copies are real — a search for it should say it went to both.
  message_id   TEXT NOT NULL DEFAULT '',
  -- What ties a reply to what it answers: the first id in `References`, or the
  -- message's own when it started the conversation.
  thread_key   TEXT NOT NULL DEFAULT '',
  subject      TEXT NOT NULL DEFAULT '',
  from_name    TEXT NOT NULL DEFAULT '',
  from_address TEXT NOT NULL DEFAULT '',
  to_addresses TEXT NOT NULL DEFAULT '[]',
  cc_addresses TEXT NOT NULL DEFAULT '[]',
  sent_at      INTEGER NOT NULL,
  seen         INTEGER NOT NULL DEFAULT 0,
  has_attachments INTEGER NOT NULL DEFAULT 0,
  size         INTEGER NOT NULL DEFAULT 0,
  -- The first couple of hundred characters, so a result list needs no second
  -- query and a hundred hits do not drag a hundred bodies into memory.
  snippet      TEXT NOT NULL DEFAULT '',
  body         TEXT NOT NULL DEFAULT '',
  fetched_at   INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS mail_messages_uid ON mail_messages (mailbox_id, folder, uid);
CREATE INDEX IF NOT EXISTS mail_messages_sent ON mail_messages (mailbox_id, sent_at);
CREATE INDEX IF NOT EXISTS mail_messages_from ON mail_messages (workspace_id, from_address);
CREATE INDEX IF NOT EXISTS mail_messages_thread ON mail_messages (workspace_id, thread_key);

-- What was attached, without the bytes.
--
-- The bytes are fetched from the mail server on demand rather than copied here,
-- which is the one place this differs from how attachments on a task work. Two
-- reasons: a mailbox is somebody else's store and already holds them, and an
-- invoice PDF that has been copied into this database is a second copy to keep,
-- to back up and to delete on request. `part` is the MIME section number, which
-- is all IMAP needs to hand back one part of one message.
CREATE TABLE IF NOT EXISTS mail_attachments (
  id         TEXT PRIMARY KEY,
  message_id TEXT NOT NULL,
  mailbox_id TEXT NOT NULL,
  filename   TEXT NOT NULL DEFAULT '',
  mime       TEXT NOT NULL DEFAULT 'application/octet-stream',
  size       INTEGER NOT NULL DEFAULT 0,
  part       TEXT NOT NULL DEFAULT '1'
);
CREATE INDEX IF NOT EXISTS mail_attachments_message ON mail_attachments (message_id);
CREATE INDEX IF NOT EXISTS mail_attachments_name ON mail_attachments (mailbox_id, filename);

-- Mail has its own index rather than a corner of `search_index`.
--
-- Not a workaround for the visibility rule — that one is answered the same way
-- either side. It is that the two corpora want different queries: everything in
-- `search_index` is found by words, and mail is found by words *and* by who
-- sent it, when, and whether it had a PDF attached. Folding those filters into
-- a table whose other rows have no sender would mean four unindexed columns on
-- every task and page ever written.
--
-- The filename is indexed with the body, which is what makes the search this
-- exists for work at all: `Rechnung_2024_08.pdf` is a stronger claim about a
-- message than anything in its subject line.
CREATE VIRTUAL TABLE IF NOT EXISTS mail_index USING fts5 (
  message_id UNINDEXED,
  mailbox_id UNINDEXED,
  workspace_id UNINDEXED,
  subject,
  correspondents,
  body,
  filenames,
  tokenize = 'unicode61 remove_diacritics 2'
);

-- Support: a chat window on somebody else's site, the conversations it opens,
-- and what is said in them. See `docs/support.md`.
--
-- `secret` signs the token a host site hands its visitors. It never syncs —
-- the registry lists it as `secret`, the way a webhook's is.
CREATE TABLE IF NOT EXISTS widgets (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT NOT NULL,
  name         TEXT NOT NULL DEFAULT '',
  -- JSON list of exact origins allowed to frame it.
  origins      TEXT NOT NULL DEFAULT '[]',
  identity     TEXT NOT NULL DEFAULT 'signed',
  greeting     TEXT,
  color        TEXT,
  -- JSON list of members told about a new message; empty means the project's.
  agents       TEXT NOT NULL DEFAULT '[]',
  enabled      INTEGER NOT NULL DEFAULT 1,
  -- The key a host signs its visitors' tokens with, sealed with the instance
  -- secret (`seal`, purpose 'widget'). Server-only.
  secret       TEXT NOT NULL DEFAULT '',
  -- The address a support email's Reply-To names. See the upgrade list.
  reply_to     TEXT,
  -- 'off' | 'suggest' | 'answer': the model drafts for the team, or answers first.
  assistant    TEXT NOT NULL DEFAULT 'off',
  -- JSON list of page ids the model may read, and nothing else.
  knowledge    TEXT NOT NULL DEFAULT '[]',
  -- 1: the pages under each of those are read too, on the same terms.
  knowledge_subpages INTEGER NOT NULL DEFAULT 0,
  -- Answers a day the model may give from this widget.
  assistant_budget INTEGER NOT NULL DEFAULT 50,
  -- JSON list of {key, label}: the facts a host's token may carry in `ctx`.
  context_fields TEXT NOT NULL DEFAULT '[]',
  -- How the model writes for this business — the form of address, the names
  -- it keeps untranslated — in the admin's words. Below Kolibri's own rules.
  assistant_style TEXT,
  -- JSON list of {name, path}: screens of the host's app the model may link a
  -- visitor to, on the host's own origin and only where the host lets it.
  app_screens  TEXT NOT NULL DEFAULT '[]',
  -- What the host's app can do when a visitor agrees to it: JSON list of
  -- { name, label, saves, fields: [{ key, label }] }.
  app_actions     TEXT NOT NULL DEFAULT '[]',
  -- JSON object per language: what the host's app calls a name the knowledge
  -- writes, e.g. {"de": {"Add Staff": "Mitarbeiter hinzufügen"}}.
  terms        TEXT NOT NULL DEFAULT '{}',
  -- JSON list of what the window's start page offers to ask.
  questions    TEXT NOT NULL DEFAULT '[]',
  -- 1: the start page says who is here and how long an answer usually takes.
  show_team    INTEGER NOT NULL DEFAULT 0,
  -- When the team is there, in the admin's words.
  hours        TEXT,
  -- JSON list of lines, "How much is the Team plan? = 49": what the assistant
  -- is asked to see whether its answers still hold. No visitor sees them.
  test_questions TEXT NOT NULL DEFAULT '[]',
  created_by   TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER,
  seq          INTEGER NOT NULL DEFAULT 0,
  clocks       TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS widgets_seq ON widgets (workspace_id, seq);

-- A visitor's conversations with one widget, found by the id their own site
-- gave them; a session opens the newest. `project_id` is copied from the widget
-- so a pull can scope it the way it scopes a task.
CREATE TABLE IF NOT EXISTS conversations (
  id              TEXT PRIMARY KEY,
  workspace_id    TEXT NOT NULL,
  project_id      TEXT NOT NULL,
  widget_id       TEXT NOT NULL,
  visitor_id      TEXT NOT NULL,
  visitor_name    TEXT,
  visitor_email   TEXT,
  verified        INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'open',
  assignee_id     TEXT,
  task_id         TEXT,
  last_message_at INTEGER,
  last_author     TEXT,
  agent_read_at   INTEGER,
  visitor_read_at INTEGER,
  -- When the model handed over, or a person took the conversation.
  handover_at     INTEGER,
  -- Who asked for a person: 'model' (it was unsure, and keeps answering what
  -- its pages cover until a person writes), 'visitor' (they asked, or were
  -- upset: it keeps answering too) or 'member' (a person answered: quiet,
  -- until the conversation is given back or reopened by its visitor). Null
  -- on a conversation handed over before it, which stays as quiet as it was.
  handover_by     TEXT,
  -- Since when somebody of the team is waited for: the visitor's first line
  -- nobody has answered, or their asking for a person. Null while nobody is,
  -- but kept where it is resolved, in case that is taken back.
  waiting_since   INTEGER,
  -- Who closed it: 'visitor' | 'member' | 'silence'. Null while it is open, and
  -- on one closed before the column.
  resolved_by     TEXT,
  -- What the visitor wants and what was tried, in two lines for whoever picks
  -- it up: the model's, written when it went to the team.
  handover_note   TEXT,
  -- JSON list of { by, at, body }: what the team says to itself about it. Never
  -- a line of the conversation, so no query for the visitor can meet one.
  notes           TEXT NOT NULL DEFAULT '[]',
  -- The queued email a reply is waiting behind, withdrawn if the visitor reads
  -- the reply first. Server-only.
  pending_mail    TEXT,
  -- JSON object: what the host's token said about a signed-in visitor, kept to
  -- the widget's fields. Server-only, overwritten by every token.
  visitor_context TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted_at      INTEGER,
  seq             INTEGER NOT NULL DEFAULT 0,
  clocks          TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS conversations_seq ON conversations (workspace_id, seq);
-- Every task that is finished asks whether a chat is waiting to hear of it.
CREATE INDEX IF NOT EXISTS conversations_task ON conversations (task_id);
-- Not unique: a visitor may start a new chat. Their newest is the one a session opens.
CREATE INDEX IF NOT EXISTS conversations_visitor_newest ON conversations (widget_id, visitor_id, created_at);

CREATE TABLE IF NOT EXISTS conversation_messages (
  id              TEXT PRIMARY KEY,
  workspace_id    TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  -- 'visitor' | 'agent' | 'bot'
  author          TEXT NOT NULL DEFAULT 'agent',
  author_id       TEXT,
  body            TEXT NOT NULL DEFAULT '',
  -- JSON list of { hash, name, type, size, width, height }.
  files           TEXT NOT NULL DEFAULT '[]',
  -- The knowledge pages a model's answer rests on, by title.
  sources         TEXT NOT NULL DEFAULT '[]',
  -- The same pages by id, in the same order: a title is renamed, an id is not.
  source_ids      TEXT NOT NULL DEFAULT '[]',
  -- The addresses a model's line may link to, checked by the server against
  -- the pages it was given. A link to any other is drawn as its words.
  links           TEXT NOT NULL DEFAULT '[]',
  -- Why this went to the team: 'unsure' | 'asked' | 'budget' | 'failed'. On the
  -- model's line that handed over, and on each line of the visitor's it was
  -- the answer to. Null on everything else.
  handover        TEXT,
  -- JSON list: what the visitor can tap under a model's line — questions to go
  -- on with, or the answers to one it asked back.
  suggestions     TEXT NOT NULL DEFAULT '[]',
  -- What became of a model's answer: 'helped' | 'wrong' | 'incomplete' |
  -- 'beside' as the visitor said, 'again' where they had to ask once more.
  rating          TEXT,
  -- The screen of the site a visitor's line was written on, as the page said.
  page            TEXT,
  -- JSON object: something the host's app can do that a model's line proposes,
  -- with the values for it, and what came of it once the visitor pressed.
  action          TEXT,
  -- The member whose word an answer of the model's rests on, where one gave it a fact.
  confirmed_by    TEXT,
  -- When a visitor's question that had gone to the team was answered from a fact. The server's own, like `pending_mail`: no device reads it.
  answered_at     INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  deleted_at      INTEGER,
  seq             INTEGER NOT NULL DEFAULT 0,
  clocks          TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS conversation_messages_seq ON conversation_messages (workspace_id, seq);
CREATE INDEX IF NOT EXISTS conversation_messages_thread ON conversation_messages (conversation_id, created_at);

-- How many times a widget's model was asked today, server time. The widget's
-- `assistant_budget` is a ceiling on this, and it counts the asking rather than
-- the answers: a call that ends in a silent hand-over costs the operator's key
-- as much as one that answers, and counting answers let those through for free.
-- Reserved before the call goes out, so six visitors at once cannot all fit
-- under a budget of two. Server-only; never synced.
CREATE TABLE IF NOT EXISTS assistant_calls (
  widget_id TEXT NOT NULL,
  -- YYYY-MM-DD in the server's own time zone, which is what "a day" means here.
  day       TEXT NOT NULL,
  calls     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (widget_id, day)
);

-- What a widget's model used, a day at a time and by what it was asked for:
-- 'answer' to a visitor, 'draft' for a member, 'try' a test question. Tokens
-- in the split they are billed in, so the share read from the cache — which is
-- most of what an answer costs or saves — is a count rather than an estimate.
-- `calls` are the calls a provider answered with a count; `priced` the ones it
-- also said a price for (OpenRouter does, Anthropic and Google do not), and
-- `cost_micro_usd` is the sum of those prices only. Server-only; never synced.
CREATE TABLE IF NOT EXISTS assistant_usage (
  widget_id          TEXT NOT NULL,
  day                TEXT NOT NULL,
  kind               TEXT NOT NULL,
  calls              INTEGER NOT NULL DEFAULT 0,
  input_tokens       INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens      INTEGER NOT NULL DEFAULT 0,
  priced             INTEGER NOT NULL DEFAULT 0,
  cost_micro_usd     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (widget_id, day, kind)
);

-- The same count for what a workspace asks the model itself, outside any
-- widget: 'review' a task read back, 'board' a board drawn or redrawn. The
-- widgets were counted first, and a workspace's boards — minutes of HTML, the
-- most expensive single thing the model is asked for — spent the key where no
-- screen showed it. Kept thirty days. Server-only; never synced.
CREATE TABLE IF NOT EXISTS ai_usage (
  workspace_id       TEXT NOT NULL,
  day                TEXT NOT NULL,
  kind               TEXT NOT NULL,
  calls              INTEGER NOT NULL DEFAULT 0,
  input_tokens       INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens      INTEGER NOT NULL DEFAULT 0,
  priced             INTEGER NOT NULL DEFAULT 0,
  cost_micro_usd     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, day, kind)
);

CREATE TABLE IF NOT EXISTS test_briefs (
  id                 TEXT PRIMARY KEY,
  workspace_id       TEXT NOT NULL,
  project_id         TEXT NOT NULL,
  task_id            TEXT NOT NULL,
  readiness          TEXT NOT NULL DEFAULT 'draft',
  summary            TEXT NOT NULL DEFAULT '',
  where_to_test      TEXT,
  preconditions      TEXT NOT NULL DEFAULT '[]',
  steps              TEXT NOT NULL DEFAULT '[]',
  risks              TEXT NOT NULL DEFAULT '[]',
  open_questions     TEXT NOT NULL DEFAULT '[]',
  source_kind        TEXT NOT NULL DEFAULT 'human',
  model              TEXT,
  source_fingerprint TEXT NOT NULL DEFAULT '',
  authored_by        TEXT,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  deleted_at         INTEGER,
  seq                INTEGER NOT NULL DEFAULT 0,
  clocks             TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS test_briefs_seq ON test_briefs (workspace_id, seq);
CREATE INDEX IF NOT EXISTS test_briefs_task ON test_briefs (task_id);

CREATE TABLE IF NOT EXISTS test_runs (
  id                 TEXT PRIMARY KEY,
  workspace_id       TEXT NOT NULL,
  project_id         TEXT NOT NULL,
  task_id            TEXT NOT NULL,
  brief_id           TEXT,
  round              INTEGER NOT NULL DEFAULT 1,
  tester_id          TEXT,
  verdict            TEXT NOT NULL DEFAULT 'in_progress',
  environment        TEXT NOT NULL DEFAULT 'preview',
  environment_url    TEXT,
  commit_sha         TEXT,
  pr_number          INTEGER,
  step_results       TEXT NOT NULL DEFAULT '[]',
  notes              TEXT,
  started_at         INTEGER NOT NULL,
  finished_at        INTEGER,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  deleted_at         INTEGER,
  seq                INTEGER NOT NULL DEFAULT 0,
  clocks             TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS test_runs_seq ON test_runs (workspace_id, seq);
CREATE INDEX IF NOT EXISTS test_runs_task ON test_runs (task_id);

CREATE TABLE IF NOT EXISTS code_refs (
  id                 TEXT PRIMARY KEY,
  workspace_id       TEXT NOT NULL,
  project_id         TEXT NOT NULL,
  task_id            TEXT NOT NULL,
  provider           TEXT NOT NULL DEFAULT 'github',
  kind               TEXT NOT NULL DEFAULT 'pr',
  external_id        TEXT NOT NULL,
  repo               TEXT NOT NULL DEFAULT '',
  number             INTEGER,
  title              TEXT NOT NULL DEFAULT '',
  url                TEXT NOT NULL DEFAULT '',
  branch             TEXT,
  author             TEXT,
  state              TEXT NOT NULL DEFAULT 'open',
  head_sha           TEXT,
  review_state       TEXT,
  ci_status          TEXT,
  ci_url             TEXT,
  preview_url        TEXT,
  deploy_env         TEXT,
  deploy_state       TEXT,
  summary            TEXT,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  deleted_at         INTEGER,
  seq                INTEGER NOT NULL DEFAULT 0,
  clocks             TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS code_refs_seq ON code_refs (workspace_id, seq);
CREATE INDEX IF NOT EXISTS code_refs_task ON code_refs (task_id);

CREATE TABLE IF NOT EXISTS code_ref_checks (
  code_ref_id TEXT NOT NULL,
  head_sha    TEXT NOT NULL,
  source_key  TEXT NOT NULL,
  status      TEXT NOT NULL,
  url         TEXT,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (code_ref_id, head_sha, source_key)
);

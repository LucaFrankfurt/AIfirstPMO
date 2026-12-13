import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../env.ts';

const here = dirname(fileURLToPath(import.meta.url));

export type Row = Record<string, any>;

export const db = new DatabaseSync(env.dbFile);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  PRAGMA temp_store = MEMORY;
`);

db.exec(readFileSync(join(here, 'schema.sql'), 'utf8'));

/**
 * Columns added after the first release. `CREATE TABLE IF NOT EXISTS` cannot
 * add them to a database that already exists, so they are applied here — an
 * upgrade stays a restart.
 */
for (const [table, column, definition] of [
  // Which projects run this cycle, when it is not one project's own. Added
  // before the rebuild below rather than after: that rebuild copies whatever
  // `PRAGMA table_info` reports, so a column added afterwards would be added
  // to a table that is about to be replaced by one without it.
  ['cycles', 'projects', `TEXT NOT NULL DEFAULT '[]'`],
  ['modules', 'projects', `TEXT NOT NULL DEFAULT '[]'`],
  // Which projects ask a field, when it is not one project's own (KOL-15).
  // Before the rebuild for the same reason as the two above. Read defensively
  // on the screens, since the table has synced.
  ['custom_fields', 'projects', `TEXT NOT NULL DEFAULT '[]'`],
  ['users', 'email_prefs', `TEXT NOT NULL DEFAULT 'important'`],
  ['users', 'email_verified_at', 'INTEGER'],
  ['users', 'locale', 'TEXT'],
  ['notifications', 'emailed_at', 'INTEGER'],
  ['files', 'storage', `TEXT NOT NULL DEFAULT 'disk'`],
  ['views', 'show_done', 'INTEGER NOT NULL DEFAULT 1'],
  ['tasks', 'recurrence', 'TEXT'],
  ['tasks', 'recurred_from', 'TEXT'],
  ['users', 'digest', `TEXT NOT NULL DEFAULT 'off'`],
  ['users', 'totp_secret', 'TEXT'],
  ['users', 'totp_confirmed_at', 'INTEGER'],
  ['users', 'recovery_codes', `TEXT NOT NULL DEFAULT '[]'`],
  ['automations', 'trigger_days', 'INTEGER NOT NULL DEFAULT 1'],
  ['automations', 'action_kind', `TEXT NOT NULL DEFAULT 'file_template'`],
  ['automations', 'action_patch', `TEXT NOT NULL DEFAULT '{}'`],
  ['automations', 'last_run_day', 'TEXT'],
  ['automations', 'definition', 'TEXT'],
  ['automations', 'created_by', 'TEXT'],
  ['automations', 'saved_by', 'TEXT'],
  ['automations', 'saved_at', 'INTEGER'],
  ['automations', 'saved_role', 'TEXT'],
  ['automations', 'failures', 'INTEGER NOT NULL DEFAULT 0'],
  ['automations', 'paused_reason', 'TEXT'],
  ['automation_runs', 'project_id', 'TEXT'],
  ['automation_runs', 'page_id', 'TEXT'],
  ['automation_runs', 'chain_id', 'TEXT'],
  ['automation_runs', 'detail', 'TEXT'],
  ['templates', 'as_subtasks', 'INTEGER NOT NULL DEFAULT 1'],
  ['templates', 'created_by', 'TEXT'],
  ['tasks', 'reviewer_id', 'TEXT'],
  ['tasks', 'state_since', 'INTEGER'],
  ['tasks', 'touched_at', 'INTEGER'],
  ['tasks', 'rule_id', 'TEXT'],
  ['projects', 'arrival_state_id', 'TEXT'],
  ['projects', 'rule_channels', 'TEXT'],
  ['projects', 'rules_let_in', `TEXT NOT NULL DEFAULT '[]'`],
  ['comments', 'rule_name', 'TEXT'],
  ['notifications', 'channels', 'TEXT'],
  ['users', 'rule_prefs', `TEXT NOT NULL DEFAULT 'project'`],
  ['pages', 'labels', `TEXT NOT NULL DEFAULT '[]'`],
  ['pages', 'watchers', `TEXT NOT NULL DEFAULT '[]'`],
  ['pages', 'is_template', 'INTEGER NOT NULL DEFAULT 0'],
  ['pages', 'format', `TEXT NOT NULL DEFAULT 'markdown'`],
  ['activities', 'secret_id', 'TEXT'],
  ['activities', 'via', 'TEXT'],
  ['activities', 'cause_id', 'TEXT'],
  ['activities', 'cause_name', 'TEXT'],
  ['activities', 'was_since', 'INTEGER'],
  ['activities', 'was_touched', 'INTEGER'],
  ['secrets', 'environment_id', 'TEXT'],
  ['projects', 'parent_id', 'TEXT'],
  ['states', 'wip_limit', 'INTEGER NOT NULL DEFAULT 0'],
  ['states', 'allowed_roles', `TEXT NOT NULL DEFAULT '[]'`],
  ['comments', 'anchor', 'TEXT'],
  ['webhooks', 'direction', `TEXT NOT NULL DEFAULT 'out'`],
  ['webhooks', 'format', `TEXT NOT NULL DEFAULT 'kolibri'`],
  ['webhooks', 'created_by', 'TEXT'],
  ['webhooks', 'last_received_at', 'INTEGER'],
  ['webhooks', 'last_result', 'TEXT'],
  ['webhook_deliveries', 'subject', 'TEXT'],
  ['webhook_deliveries', 'about', 'TEXT'],
  ['webhook_deliveries', 'chain_id', 'TEXT'],
  // No key on any hook before it, and a device whose row lacks the header reads that as none.
  ['webhooks', 'auth_header', 'TEXT'],
  ['webhooks', 'auth_value', 'TEXT'],
  ['projects', 'default_view_id', 'TEXT'],
  ['notifications', 'project_id', 'TEXT'],
  ['task_relations', 'lag', 'INTEGER NOT NULL DEFAULT 0'],
  ['comments', 'guest_name', 'TEXT'],
  ['shares', 'allow_comments', 'INTEGER NOT NULL DEFAULT 0'],
  ['pages', 'body', 'TEXT'],
  ['projects', 'working_days', `TEXT NOT NULL DEFAULT '[1,2,3,4,5]'`],
  ['users', 'telegram_chat_id', 'TEXT'],
  ['users', 'telegram_prefs', `TEXT NOT NULL DEFAULT 'all'`],
  ['users', 'telegram_linked_at', 'INTEGER'],
  ['notifications', 'telegram_sent_at', 'INTEGER'],
  ['notifications', 'telegram_attempts', 'INTEGER NOT NULL DEFAULT 0'],
  ['notifications', 'telegram_error', 'TEXT'],
  ['notifications', 'channel_id', 'TEXT'],
  ['channels', 'invite_policy', `TEXT NOT NULL DEFAULT 'members'`],
  ['messages', 'reactions', `TEXT NOT NULL DEFAULT '{}'`],
  // An access token granted through OAuth is an API token like any other, so it
  // lives in the same table — which means it appears in Settings beside the
  // rest and the same Revoke button stops it. These two columns are what a
  // hand-made token does not have: who it was granted to, and the refresh token
  // that mints the next one.
  ['api_tokens', 'client_id', 'TEXT'],
  ['api_tokens', 'refresh_hash', 'TEXT'],
  // Whether this token's `workspace_id` binds it or merely points it. Defaulting
  // to 0 is the whole migration story: every token that predates the column goes
  // on reaching what it always reached, and only a token asked to be confined is
  // confined. See `confine` in `identity/auth.ts`.
  ['api_tokens', 'confined', 'INTEGER NOT NULL DEFAULT 0'],
  // Added without UNIQUE, because SQLite cannot add a unique column to a table
  // that already has rows. The index below is the constraint instead, and it
  // is the same constraint — it is how SQLite implements UNIQUE anyway.
  ['users', 'calendar_token', 'TEXT'],
  ['projects', 'is_container', 'INTEGER NOT NULL DEFAULT 0'],
  // A mailbox credential that is a token rather than a password. Added rather
  // than a new table because it is the same row: one mailbox, one way in.
  ['mailbox_credentials', 'kind', `TEXT NOT NULL DEFAULT 'password'`],
  ['mailbox_credentials', 'provider', `TEXT NOT NULL DEFAULT ''`],
  ['mailbox_credentials', 'access_token', 'TEXT'],
  ['mailbox_credentials', 'expires_at', 'INTEGER'],
  /*
   * The two columns decisions added, and the reason they are worth a comment.
   *
   * Both were written into `schema.sql` and nowhere else, which is correct for
   * a fresh database and does nothing at all for one that already exists — the
   * note at the top of this list says so, and it was still missed. What that
   * cost is worth recording: `notifications.decision_id` is written by the
   * announcement that fires when a ballot becomes answerable, which is the
   * moment its *second* option lands. So on every upgraded instance the second
   * option's write threw inside its own transaction, the push rejected it, and
   * the client — correctly, for a row the server 404s — forgot it. Every ballot
   * came out with exactly one option and nothing said why.
   *
   * `decisions.announced_at` is the same class one step less obvious: the table
   * was created by one commit and the column added by the next, so only an
   * instance that deployed between the two is missing it.
   */
  ['notifications', 'decision_id', 'TEXT'],
  ['decisions', 'announced_at', 'INTEGER'],
  /*
   * A price's own minimum term, which the product could not hold.
   *
   * `products.term_months` is one number, and the first real catalogue modelled
   * here sells one module at three terms at once — 64 EUR monthly, 59 EUR on a
   * year, 54 EUR on two — all billed monthly. Those are three offers, not a
   * price falling twice, and with the term only on the product they landed in
   * one `priceLane` and were reported as an overlap. NULL keeps every price
   * that predates the column answering to the product, which is what they all
   * meant.
   */
  ['product_prices', 'term_months', 'INTEGER'],
  // A comment can be rewritten by its author now, so it has to be able to say
  // that it was. NULL on every comment that predates the column is right: none
  // of them was ever edited, because nothing could edit one.
  ['comments', 'edited_at', 'INTEGER'],
  /*
   * How finished a page is.
   *
   * NULL rather than a default pointing at a row, and that is the whole
   * migration: there is no id to default to here — the statuses are per
   * workspace and are seeded by `backfillPageStatuses`, which runs later and
   * in the write path. A page that predates the feature therefore keeps NULL,
   * and `statusOf` reads NULL as the workspace's draft. Writing a real id into
   * every existing page would have claimed an editorial decision nobody made,
   * and would have had to pick one per workspace from inside a pragma loop.
   */
  ['pages', 'status_id', 'TEXT'],
  /*
   * What a file hangs on, when it is not a task, a page or a comment.
   *
   * NULL on everything that predates the pair, and that is exactly right: every
   * attachment written before it had one of the three named columns set, and
   * `attachmentSubject` reads those first. So an upgraded database needs no
   * backfill at all — there is nothing to move, and nothing that was loose
   * becomes attached.
   */
  ['attachments', 'subject_kind', 'TEXT'],
  ['attachments', 'subject_id', 'TEXT'],
  /*
   * The agenda point a task came out of. NULL on every task that predates
   * meetings, which is exactly what each of them is: not from one.
   */
  ['tasks', 'agenda_item_id', 'TEXT'],
  // Who is responsible for a point. The table shipped a day before the column
  // did, which is exactly the case this list is for: `[]` on every point that
  // already exists, which is what each of them had — nobody named.
  ['agenda_items', 'assignees', `TEXT NOT NULL DEFAULT '[]'`],
  // Where a notification about a meeting points. `decision_id` above is the
  // reason this one went into the list in the same commit as the code that
  // writes it: a column the INSERT names and an upgraded database lacks throws
  // inside the write that triggered it.
  ['notifications', 'meeting_id', 'TEXT'],
  // A comment that proposes a change, and whether any comment has been settled.
  // On a device that synced before these existed the four are simply missing
  // from old rows, which every reader takes as "an open, ordinary comment".
  ['comments', 'suggestion', 'TEXT'],
  ['comments', 'resolution', 'TEXT'],
  ['comments', 'resolved_by', 'TEXT'],
  ['comments', 'resolved_at', 'INTEGER'],
  // Where a visitor's answer to a support email goes: an inbox the workspace
  // has connected, so the answer reaches the conversation. Null is the
  // instance's own Reply-To, which reaches nobody's conversation.
  ['widgets', 'reply_to', 'TEXT'],
  // The model in a support widget: whether it suggests replies to the team or
  // answers first, which pages it may read, and how many answers a day it may
  // give. Off, nothing and fifty on every widget that predates it.
  ['widgets', 'assistant', `TEXT NOT NULL DEFAULT 'off'`],
  ['widgets', 'knowledge', `TEXT NOT NULL DEFAULT '[]'`],
  ['widgets', 'assistant_budget', 'INTEGER NOT NULL DEFAULT 50'],
  // When the model handed a conversation to a person, or a person took it.
  ['conversations', 'handover_at', 'INTEGER'],
  // The knowledge pages a model's answer rests on, by title.
  ['conversation_messages', 'sources', `TEXT NOT NULL DEFAULT '[]'`],
  // How often a meeting comes round; null, as every meeting before it was, is once.
  ['meetings', 'repeats', 'TEXT'],
  // The membership that took the place of another one for the same person.
  ['purges', 'replaced_by', 'TEXT'],
  // A page written for people outside the workspace. Nothing is marked on the
  // way in: a page a widget already reads stops being read until somebody says
  // it is fit for a visitor, which is the question the mark exists to ask.
  ['pages', 'public_knowledge', 'INTEGER NOT NULL DEFAULT 0'],
  // The facts a host's token may carry about a signed-in visitor, and what it
  // last said. None on every widget and conversation before them.
  ['widgets', 'context_fields', `TEXT NOT NULL DEFAULT '[]'`],
  ['conversations', 'visitor_context', 'TEXT'],
  /*
   * What a wiki needed beyond its tree, measured on the first real one: 56 of
   * 77 pages at the top level, version numbers and dates typed into titles,
   * and a hand-kept list of which page was current on each subject.
   *
   * Every one of these lands on a table that has already synced, so a device
   * keeps its old rows without them until each is next edited — the trap in
   * CLAUDE.md. The defaults are what every existing row already was: no type,
   * not pinned, replaced by nothing, not a series, nothing settled, and a
   * label that applies to everything.
   */
  ['pages', 'type_id', 'TEXT'],
  ['pages', 'pinned', 'INTEGER NOT NULL DEFAULT 0'],
  ['pages', 'superseded_by', 'TEXT'],
  ['pages', 'series', 'INTEGER NOT NULL DEFAULT 0'],
  // How a page shows what is under it — chapters, or a space's landing page.
  // NULL on every page before it, which is the list of sub-pages they had; read
  // defensively on the device, where rows synced before it have no such field.
  ['pages', 'layout', 'TEXT'],
  ['pages', 'settled_version_id', 'TEXT'],
  ['pages', 'settled_drift', 'INTEGER NOT NULL DEFAULT 0'],
  ['labels', 'applies_to', `TEXT NOT NULL DEFAULT 'all'`],
  // The support conversation a notification is about, so pressing it opens
  // that conversation rather than the widget's project board. A notification
  // is written once and never edited, so an old row simply has none and opens
  // the inbox, as every support notification did before.
  ['notifications', 'conversation_id', 'TEXT'],
  // Server-side only, like the table: never synced, so no device holds old rows.
  ['page_versions', 'name', 'TEXT'],
  ['page_versions', 'note', 'TEXT'],
  // The incident a notification is about — somebody was put on it, or a P1 was
  // opened. In the list in the same commit as the code that writes it, for the
  // reason `decision_id` gives above: an INSERT naming a column an upgraded
  // database lacks throws inside the write that set the manager, and takes the
  // incident's edit down with it.
  ['notifications', 'incident_id', 'TEXT'],
  // How a widget's model writes, in the admin's words. It lived on a knowledge
  // page before ("How the chat speaks"), where the reading budget cut it off
  // mid-sentence and a visitor could be shown it as a source. Null on every
  // widget before it, and read defensively on the screen: widgets have synced.
  ['widgets', 'assistant_style', 'TEXT'],
  // Whether a widget reads the pages under the ones it names. Off on every
  // widget before it, so none reads a page more than it did: a knowledge base
  // of 77 pages was read 6 at a time, and saying "all of it" is the admin's.
  ['widgets', 'knowledge_subpages', 'INTEGER NOT NULL DEFAULT 0'],
  // Where a visitor can read a knowledge page, and which pages and addresses
  // a model's line rests on and may link to. None on any row before them: a
  // page has no public address until somebody gives it one, and a line the
  // model wrote before its links were checked links nowhere — read
  // defensively on the screens, since both tables have synced.
  ['pages', 'public_url', 'TEXT'],
  ['conversation_messages', 'source_ids', `TEXT NOT NULL DEFAULT '[]'`],
  ['conversation_messages', 'links', `TEXT NOT NULL DEFAULT '[]'`],
  // Who asked for a person. Null on every conversation handed over before it,
  // and read as the quiet it always was: only a hand-over the model made from
  // now on lets it go on answering what its pages cover.
  ['conversations', 'handover_by', 'TEXT'],
  // The screens of the host's app a widget's model may link to. None on every
  // widget before it: the model sent nobody anywhere until somebody said where.
  ['widgets', 'app_screens', `TEXT NOT NULL DEFAULT '[]'`],
  // What the host's app calls the knowledge's names, per language. None on
  // every widget before it: names stayed as the knowledge writes them.
  ['widgets', 'terms', `TEXT NOT NULL DEFAULT '{}'`],
  /*
   * The roadmap's five, on a table that has synced. NULL on every product
   * before them, and NULL is the migration: a product nobody has put on the
   * ladder is *not assessed*, which is true, rather than `available` because
   * the catalogue happened to offer it — that would be a claim on the screen
   * sales reads that nobody in delivery ever made. Read through `stageOf` and
   * `targetOf` on the device, which holds old rows without the fields at all.
   */
  ['products', 'stage', 'TEXT'],
  ['products', 'target_stage', 'TEXT'],
  ['products', 'target_date', 'TEXT'],
  ['products', 'audience', 'TEXT'],
  ['products', 'limitations', 'TEXT'],
  /*
   * What the roadmap learned to keep after its first day on `main`, on the same
   * synced table, so read defensively on the device for the same reason. NULL
   * and nothing is the honest start for each: nobody knows when an existing
   * rung was set, `recountWork` fills the totals at the next boot, and nobody
   * was watching anything.
   */
  ['products', 'stage_changed_at', 'INTEGER'],
  ['products', 'work_total', 'INTEGER NOT NULL DEFAULT 0'],
  ['products', 'work_done', 'INTEGER NOT NULL DEFAULT 0'],
  ['products', 'watchers', `TEXT NOT NULL DEFAULT '[]'`],
  // Off the roadmap, and why. NULL on every product before it, which is what
  // each of them was: on the roadmap. Read defensively, as the rest here.
  ['products', 'roadmap_hidden', 'TEXT'],
  ['products', 'roadmap_hidden_note', 'TEXT'],
  ['products', 'roadmap_hidden_at', 'INTEGER'],
  // Who took it off — the rule or a person — and when it last came back. Zero
  // and NULL are the truth for every row before them: nothing was automatic,
  // and nobody had brought anything back.
  ['products', 'roadmap_hidden_auto', 'INTEGER NOT NULL DEFAULT 0'],
  ['products', 'roadmap_shown_at', 'INTEGER'],
  // A dashboard's tile options, a release after the table. `{}` is what every
  // row before it meant: no tile set to anything.
  ['dashboards', 'options', `TEXT NOT NULL DEFAULT '{}'`],
  // A product's trail, and the product a notification is about. In the same
  // commit as the code that writes them — `decision_id` above says why.
  ['activities', 'product_id', 'TEXT'],
  ['notifications', 'product_id', 'TEXT'],
  /*
   * The start page of a chat window: what it offers to ask, whether it says who
   * is here, and when that is. Nothing on every widget before them — the window
   * opens on its greeting and a field, and no colleague's name is on it until
   * an admin says so. Widgets have synced, so the screen reads them defensively.
   */
  ['widgets', 'questions', `TEXT NOT NULL DEFAULT '[]'`],
  ['widgets', 'show_team', 'INTEGER NOT NULL DEFAULT 0'],
  ['widgets', 'hours', 'TEXT'],
  // Where a notification leads when no column above names the thing it is about.
  ['notifications', 'link', 'TEXT'],
  // Whether a KPI was behind and a budget over when last looked at. Null on
  // every one before it, which the first sweep fills in without a word: an
  // upgrade is not the day every miss of the last two years happened.
  ['kpis', 'standing', 'TEXT'],
  ['budgets', 'standing', 'TEXT'],
  // The language of the form, and what the reporter was written back.
  ['intakes', 'locale', 'TEXT'],
  ['intakes', 'answers', `TEXT NOT NULL DEFAULT '[]'`],
  // What a column asks of a task before it comes in. Nothing, on every column
  // before it, and read defensively on the device: columns have synced.
  ['states', 'needs', `TEXT NOT NULL DEFAULT '[]'`],
  ['states', 'needs_mode', `TEXT NOT NULL DEFAULT 'warn'`],
  // From when on a mail in each folder is news. Null on every mailbox before
  // it, which the next poll fills in.
  ['mailboxes', 'folders_since', 'TEXT'],
  // When the owner last heard that it is behind, or over. Null is "not lately".
  ['kpis', 'standing_told_at', 'INTEGER'],
  ['budgets', 'standing_told_at', 'INTEGER'],
  // Whether a ballot was open when last looked at. Null on every one before it,
  // which the first sweep fills in without a word, as with `kpis.standing`.
  ['decisions', 'standing', 'TEXT'],
  // Why a line of the support assistant's handed over, and which questions went
  // to the team with it. Null on every line before it: one Kolibri wrote is
  // still known by its words, and one the model wrote then reads as the
  // ordinary line it was stored as.
  ['conversation_messages', 'handover', 'TEXT'],
  // Since when a visitor waits for the team. Null on every conversation before
  // it, which is read by the times it does have (`waitingSince`).
  ['conversations', 'waiting_since', 'INTEGER'],
  // What a visitor can tap under an answer, and what they made of it.
  ['conversation_messages', 'suggestions', `TEXT NOT NULL DEFAULT '[]'`],
  ['conversation_messages', 'rating', 'TEXT'],
  ['conversations', 'resolved_by', 'TEXT'],
  // Where a visitor's line was written, and what an answer offers to do.
  ['conversation_messages', 'page', 'TEXT'],
  ['conversation_messages', 'action', 'TEXT'],
  ['conversation_messages', 'confirmed_by', 'TEXT'],
  ['conversation_messages', 'answered_at', 'INTEGER'],
  ['conversations', 'handover_note', 'TEXT'],
  ['conversations', 'notes', `TEXT NOT NULL DEFAULT '[]'`],
  ['widgets', 'app_actions', `TEXT NOT NULL DEFAULT '[]'`],
  ['widgets', 'test_questions', `TEXT NOT NULL DEFAULT '[]'`],
  // Testing Management: mark which project columns are Testing columns.
  ['states', 'is_testing', 'INTEGER NOT NULL DEFAULT 0'],
  // Record which template spawned a task so Testing can recognise feedback/review tickets.
  ['tasks', 'template_id', 'TEXT'],
] as const) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!columns.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS users_calendar_token ON users (calendar_token) WHERE calendar_token IS NOT NULL`);

// A visitor may have several conversations with one widget — "start a new
// chat" — so the index that allowed one is dropped where it was ever made.
// `schema.sql` declares the plain lookup index in its place.
db.exec('DROP INDEX IF EXISTS conversations_visitor');

/*
 * Here rather than in `schema.sql`, and the difference is an upgrade that boots.
 *
 * `schema.sql` runs first and its `CREATE TABLE IF NOT EXISTS` is a no-op on a
 * database that already has the table — so an index over a column added by the
 * loop above cannot live there: on a fresh database it works, and on every
 * existing one the index runs before the column exists and the server dies at
 * import time with `no such column`. Which is exactly what happened, and was
 * only visible because a test reused a process id and found yesterday's
 * database.
 */
db.exec(`CREATE INDEX IF NOT EXISTS activities_secret ON activities (secret_id, created_at)`);
// The same reason, for the pair that says what a file hangs on when it is not a
// task, a page or a comment. Both columns, because every reader names both: a
// decision's Files section asks for one kind and one id, never a kind alone.
db.exec(`CREATE INDEX IF NOT EXISTS attachments_subject ON attachments (subject_kind, subject_id)`);
// After the list, because `product_id` reaches an existing database there.
db.exec(`CREATE INDEX IF NOT EXISTS activities_product ON activities (product_id, created_at)`);
// The same reason again: an agenda point lists the tasks that came out of it,
// and the column it asks by is one the loop above may just have added.
db.exec(`CREATE INDEX IF NOT EXISTS tasks_agenda_item ON tasks (agenda_item_id)`);
// And again: the hourly sweep asks every finished repeating task for its next occurrence by this column.
db.exec(`CREATE INDEX IF NOT EXISTS tasks_recurred_from ON tasks (recurred_from)`);
// Which rules have already acted in a chain, asked for each call that continues one.
db.exec(`CREATE INDEX IF NOT EXISTS automation_runs_chain ON automation_runs (chain_id)`);
// Look up tasks instantiated from a given template.
db.exec(`CREATE INDEX IF NOT EXISTS tasks_template ON tasks (template_id)`);
db.exec(`
  UPDATE tasks
     SET template_id = (
       SELECT a.template_id FROM automation_runs r
         JOIN automations a ON a.id = r.automation_id
        WHERE r.created_task_id = tasks.id AND a.template_id IS NOT NULL
        ORDER BY r.created_at DESC LIMIT 1
     )
   WHERE template_id IS NULL
     AND EXISTS (SELECT 1 FROM automation_runs r WHERE r.created_task_id = tasks.id)
`);
// An index written before `search_refs` existed: map its rows once.
db.exec(`
  INSERT OR IGNORE INTO search_refs (kind, ref_id, doc)
  SELECT kind, ref_id, rowid FROM search_index
   WHERE NOT EXISTS (SELECT 1 FROM search_refs) AND EXISTS (SELECT 1 FROM search_index)`);

db.exec(`CREATE INDEX IF NOT EXISTS attachments_checksum ON attachments (checksum)`);

/**
 * `files` was keyed by hash alone, and a hash is not a row.
 *
 * Uploads are content-addressed, so two workspaces sending identical bytes
 * share the stored object — and with `hash` as the whole primary key they also
 * shared the one row, which belongs to whoever uploaded first. The second
 * uploader got no row, and then a 403 reading back the file they had just
 * sent. The key is `(hash, workspace_id)` now; the blob is still stored once.
 *
 * Detected by asking whether `hash` is still the sole key, so a restart on an
 * already-migrated database costs one pragma.
 */
{
  const info = db.prepare(`PRAGMA table_info(files)`).all() as { name: string; pk: number }[];
  const keyed = info.filter((c) => c.pk > 0).map((c) => c.name);
  if (keyed.length === 1 && keyed[0] === 'hash') {
    const columns = info.map((c) => c.name).join(', ');
    db.exec('BEGIN IMMEDIATE');
    try {
      const create = (db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'files'`).get() as { sql: string }).sql;
      db.exec(create
        .replace(/\bfiles\b/, 'files__rekeying')
        .replace(/hash\s+TEXT\s+PRIMARY KEY/i, 'hash TEXT NOT NULL')
        .replace(/\)\s*$/, ', PRIMARY KEY (hash, workspace_id))'));
      db.exec(`INSERT INTO files__rekeying (${columns}) SELECT ${columns} FROM files`);
      db.exec('DROP TABLE files');
      db.exec('ALTER TABLE files__rekeying RENAME TO files');
      db.exec('CREATE INDEX IF NOT EXISTS files_workspace ON files (workspace_id)');
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

/**
 * Columns that were `NOT NULL` and should not have been.
 *
 * SQLite cannot relax a constraint in place, so the table is rebuilt — the
 * standard copy, drop, rename — and only when `PRAGMA table_info` still shows
 * the old one, so a restart on an already-migrated database costs one pragma
 * and nothing else.
 *
 * The first case is chat. A direct conversation belongs to no workspace, and
 * neither do the messages in it or the notifications about them: two people may
 * share no workspace, or several, and filing their conversation under one of
 * them would make it disappear the moment either switched. See `crossWorkspace`
 * in the entity registry.
 *
 * The second is a cycle. A fortnight that three projects run together was three
 * cycle rows with the same name and separately drifting dates, and a burn-up
 * per project of a thing nobody planned per project. Null now means every
 * project, exactly as it already does on a label — so the rule is one somebody
 * has met rather than a second one to learn. Existing cycles keep their project
 * and behave as they always did; nothing is rewritten by this migration.
 *
 * The third is a module, for the same reason and by the same rule. A milestone
 * that spans projects — one launch the API, the app and the website are all
 * working towards — was as unsayable as a shared fortnight was, and answering
 * "how far along is the launch" meant adding up three progress bars by hand.
 *
 * The fourth is a custom field, by the same rule again. "Impact", "Urgency" and
 * "T-shirt size" were typed into every project that wanted them, as separate
 * fields with separately drifting choices, and a task moved between two of
 * them arrived without its answers (KOL-15). Existing fields keep their
 * project; nothing is rewritten here either.
 */
let rebuilt = false;
for (const [table, column] of [
  ['channels', 'workspace_id'],
  ['messages', 'workspace_id'],
  ['channel_reads', 'workspace_id'],
  ['notifications', 'workspace_id'],
  ['cycles', 'project_id'],
  ['modules', 'project_id'],
  ['custom_fields', 'project_id'],
] as const) {
  const info = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; notnull: number }[];
  if (!info.some((c) => c.name === column && c.notnull)) continue;
  const create = (db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table) as { sql: string }).sql;
  const columns = info.map((c) => c.name).join(', ');
  const relaxed = create
    .replace(new RegExp(`^(\\s*${column}\\s+\\w+)\\s+NOT NULL`, 'im'), '$1')
    .replace(new RegExp(`\\b${table}\\b`), `${table}__relaxing`);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(relaxed);
    db.exec(`INSERT INTO ${table}__relaxing (${columns}) SELECT ${columns} FROM ${table}`);
    db.exec(`DROP TABLE ${table}`);
    db.exec(`ALTER TABLE ${table}__relaxing RENAME TO ${table}`);
    db.exec('COMMIT');
    rebuilt = true;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
if (rebuilt) {
  // Dropping a table takes its indexes with it. The schema is `IF NOT EXISTS`
  // throughout, so running it again puts those back and changes nothing else.
  db.exec(readFileSync(join(here, 'schema.sql'), 'utf8'));
}

/**
 * What rows written by an older version are missing, beyond a column.
 *
 * A function rather than statements that run once here, because a restore puts
 * rows from an older version into a process that has long since started: it asks
 * for this again. Idempotent, and nothing on a database that has had it.
 *
 * `attachments.checksum`, for the rows that pre-date it being used. The column
 * has existed since the table was written and nothing ever wrote it.
 * `canSeeFile` now joins on it to decide who may fetch a blob, so an
 * instance whose attachments all carry `NULL` would answer that question with
 * "nobody has attached this" for every file it already holds — which is the
 * old, open behaviour, silently.
 *
 * `url` is the source because on every row this can apply to it was written by
 * `storeFile` as `/files/<hash>/<name>`, and the sixty-four hex characters
 * between the two slashes *are* the checksum. The pattern is deliberately
 * exact: a row whose URL is anything else — a hand-written one, an import —
 * keeps `NULL` and grants nothing, which is the safe direction to be wrong in.
 *
 * `substr` rather than a regex because SQLite has no regex; the `GLOB` fixes
 * the shape and the length fixes the rest.
 *
 * And a conversation written before a direct one belonged to nobody's workspace
 * belongs outside one now, along with what was said in it — otherwise the same
 * instance would hold two kinds of direct message and only the new ones would
 * work.
 *
 * And a project used to take the list of its people to the trash with it, which
 * left a private one to nobody who could put it back. They are on it again.
 * Whoever was taken out by hand since has a line in `closed_to` that says so.
 */
export function settleOldRows(): void {
  db.exec(`
    UPDATE attachments
       SET checksum = substr(url, 8, 64)
     WHERE checksum IS NULL
       AND url GLOB '/files/[0-9a-f]*'
       AND substr(url, 72, 1) = '/'
       AND substr(url, 8, 64) GLOB '[0-9a-f][0-9a-f]*'
       AND length(replace(substr(url, 8, 64), '/', '')) = 64;
    UPDATE channels SET workspace_id = NULL WHERE kind = 'direct' AND workspace_id IS NOT NULL;
    UPDATE messages SET workspace_id = NULL
     WHERE workspace_id IS NOT NULL
       AND channel_id IN (SELECT id FROM channels WHERE kind = 'direct');
    UPDATE channel_reads SET workspace_id = NULL
     WHERE workspace_id IS NOT NULL
       AND channel_id IN (SELECT id FROM channels WHERE kind = 'direct');
    UPDATE project_members SET deleted_at = NULL
     WHERE deleted_at >= (SELECT p.deleted_at FROM projects p WHERE p.id = project_members.project_id)
       AND NOT EXISTS (SELECT 1 FROM closed_to c
                        WHERE c.entity = 'project' AND c.row_id = project_members.project_id AND c.user_id = project_members.user_id);
  `);
}
settleOldRows();

/**
 * Work item types, removed.
 *
 * A task used to carry both a type — exactly one of Bug / Feature / Chore — and
 * any number of labels, and the two answered the same question in two shapes.
 * One of them had to go and labels won: a label can say everything a type could
 * say, and a type could never say two things at once.
 *
 * The rows go with it, on instruction rather than by default. `DROP COLUMN` and
 * `DROP TABLE` are the whole migration, guarded by `PRAGMA table_info` so a
 * restart on an already-migrated database costs three pragmas and nothing else.
 * There is no reverse: what a task's type was is not recoverable afterwards,
 * which is what "delete" means and why it was asked before it was done.
 */
{
  const has = (table: string, column: string): boolean =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);
  const exists = (table: string): boolean =>
    !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table);

  if (has('tasks', 'type_id') || has('custom_fields', 'type_ids') || exists('task_types')) {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (has('tasks', 'type_id')) db.exec('ALTER TABLE tasks DROP COLUMN type_id');
      if (has('custom_fields', 'type_ids')) db.exec('ALTER TABLE custom_fields DROP COLUMN type_ids');
      db.exec('DROP TABLE IF EXISTS task_types');
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

/**
 * Whether this is the database refusing the request rather than failing.
 *
 * A `NOT NULL`, `UNIQUE` or `CHECK` violation is a bad request wearing an
 * exception: no amount of retrying fixes a body that left out a column the
 * schema requires. It reached the client as `500 internal_error`, which is the
 * most expensive thing an error can be misread as — a client with a retry
 * budget spends all of it, and one that files reports for a living either
 * spends it or throws the report away.
 *
 * The test is the low byte and not the extended code. SQLite's constraint
 * codes are `19 | (n << 8)` — 1299 for `NOT NULL`, 1555 for `UNIQUE`, 275 for
 * `CHECK`, measured under this Node — so masking catches the next one somebody
 * adds a constraint for, where a list of three would quietly not.
 *
 * `errcode 1` is deliberately outside it: `no such column` is the server
 * asking for something that is not there, which is a bug here and has to stay
 * a 500. That is the half worth a test.
 */
const SQLITE_CONSTRAINT = 19;

export function constraintFailure(err: unknown): string | null {
  const error = err as { code?: string; errcode?: number; message?: string };
  if (error?.code !== 'ERR_SQLITE_ERROR' || typeof error.errcode !== 'number') return null;
  if ((error.errcode & 0xff) !== SQLITE_CONSTRAINT) return null;
  /*
   * SQLite names the column — "NOT NULL constraint failed: attachments.url" —
   * and that is handed on rather than swallowed. It is the difference between
   * a client that can fix its request and one that can only guess, and it
   * discloses nothing: every table and column name in here is already in
   * `docs/openapi.json`, which this server serves unauthenticated on purpose.
   */
  return error.message ?? 'The database refused this row';
}

// Bounded, least recently used out first: a write's SQL varies with the set of columns its patch names.
const STATEMENT_CACHE = 1000;
const stmtCache = new Map<string, StatementSync>();

function prepare(sql: string): StatementSync {
  let stmt = stmtCache.get(sql);
  if (stmt) {
    stmtCache.delete(sql);
  } else {
    stmt = db.prepare(sql);
    if (stmtCache.size >= STATEMENT_CACHE) stmtCache.delete(stmtCache.keys().next().value!);
  }
  stmtCache.set(sql, stmt);
  return stmt;
}

/** How many prepared statements are held. */
export const statementCount = (): number => stmtCache.size;

/** SQLite only speaks null/number/string/bigint/buffer — normalise the rest. */
type SqlValue = null | number | bigint | string | Uint8Array;

function coerce(value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'object' && !(value instanceof Uint8Array)) return JSON.stringify(value);
  return value as SqlValue;
}

const args = (params: unknown[]): SqlValue[] => params.map(coerce);

export const all = <T = Row>(sql: string, ...params: unknown[]): T[] =>
  prepare(sql).all(...args(params)) as T[];

/**
 * The rows one at a time, for a caller that decides in JavaScript when it has
 * enough: `all` would build every row first. Statements are shared by their
 * SQL, so the same query may not be started again before this one is finished.
 */
export const each = <T = Row>(sql: string, ...params: unknown[]): Iterable<T> =>
  prepare(sql).iterate(...args(params)) as Iterable<T>;

export const get = <T = Row>(sql: string, ...params: unknown[]): T | undefined =>
  prepare(sql).get(...args(params)) as T | undefined;

export const run = (sql: string, ...params: unknown[]) => prepare(sql).run(...args(params));

/** A caller's LIMIT as an integer in 1..cap: SQLite reads a negative LIMIT as none. */
export function limitOf(raw: unknown, fallback: number, cap: number): number {
  return Math.min(Math.max(Math.trunc(Number(raw) || fallback), 1), cap);
}

export const pluck = <T = unknown>(sql: string, ...params: unknown[]): T | undefined => {
  const row = get<Row>(sql, ...params);
  return row ? (Object.values(row)[0] as T) : undefined;
};

let depth = 0;
let points = 0;
/** What the open transaction will do once it can no longer be taken back. */
let due: (() => void)[] = [];
/** What it will look at once, when everything is written, by what it is about. */
let closing = new Map<string, () => void>();

/**
 * Do this once the transaction has committed — or now, when none is open.
 *
 * For whatever leaves the process: a push, a webhook, a live nudge. The list
 * belongs to the transaction rather than to whoever wrote the row, because the
 * two disagreed: an effect fired at the end of one write while an outer
 * transaction was still open, and a later failure rolled back a row somebody's
 * phone had already rung for. The live stream was the quieter half of it — a
 * write that rolled back had published its sequence number, and a stream that
 * has seen 318 drops every nudge until the counter gets there again.
 */
export function afterCommit(fn: () => void): void {
  if (depth === 0) fn();
  else due.push(fn);
}

/**
 * Do this at the end of the transaction, still inside it, and once for each `key`
 * — or now, when none is open.
 *
 * For a question about many rows that every one of them raises: whether a budget
 * is over its limit is read off all its invoices, and a thousand invoices in one
 * transaction are one question and not a thousand. The last to ask is the one
 * who is answered; `yields` leaves the place to whoever asked before. One that
 * fails is taken back alone and logged, and what was written stands.
 */
export function beforeCommit(key: string, fn: () => void, yields = false): void {
  if (depth === 0) fn();
  else if (!yields || !closing.has(key)) closing.set(key, fn);
}

function lookOnce(): void {
  // Until there is none: what one of them writes may raise the next question.
  while (closing.size) {
    const looks = [...closing.values()];
    closing = new Map();
    for (const look of looks) {
      try { savepoint(look); } catch (error) { console.error('[before commit]', error); }
    }
  }
}

/** Runs `fn` in a transaction; nested calls join the outer transaction. */
export function tx<T>(fn: () => T): T {
  if (depth > 0) return fn();
  depth++;
  due = [];
  closing = new Map();
  let result: T;
  db.exec('BEGIN IMMEDIATE');
  try {
    result = fn();
    lookOnce();
    db.exec('COMMIT');
  } catch (err) {
    due = [];
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  } finally {
    depth--;
  }
  // Outside the transaction, in the order they were asked for. One that fails
  // is logged and stepped over: the write is done and says so, and there is
  // nothing left to refuse.
  const effects = due;
  due = [];
  for (const effect of effects) {
    try { effect(); } catch (error) { console.error('[after commit]', error); }
  }
  return result;
}

/**
 * A part of a transaction that may fail alone.
 *
 * Nested `tx` joins the outer transaction, so a throw anywhere inside takes
 * the whole of it back — right for "every task or none", and wrong for a rule
 * somebody else wrote, whose failure used to refuse the card a person was
 * moving. What this rolls back is its own rows and its own queued effects; the
 * rest of the transaction never knows.
 */
export function savepoint<T>(fn: () => T): T {
  if (depth === 0) return tx(fn);
  const name = `part_${++points}`;
  const held = due.length;
  const asked = new Map(closing);
  db.exec(`SAVEPOINT ${name}`);
  try {
    const result = fn();
    db.exec(`RELEASE ${name}`);
    return result;
  } catch (err) {
    db.exec(`ROLLBACK TO ${name}`);
    db.exec(`RELEASE ${name}`);
    due.length = held;
    closing = asked;
    throw err;
  } finally {
    points--;
  }
}

/**
 * Global monotonic change counter. Sync cursors are values of this counter, so
 * "give me everything after X" is a single indexed range scan per table.
 */
export function nextSeq(): number {
  run(`INSERT INTO counters (name, value) VALUES ('seq', 1)
       ON CONFLICT (name) DO UPDATE SET value = value + 1`);
  return Number(pluck<number>(`SELECT value FROM counters WHERE name = 'seq'`) ?? 1);
}

/** That many of them in a row, for rows that are moved together. Answers with the first. */
export function nextSeqs(count: number): number {
  const first = nextSeq();
  run(`UPDATE counters SET value = value + ? WHERE name = 'seq'`, count - 1);
  return first;
}

export const currentSeq = (): number => Number(pluck<number>(`SELECT value FROM counters WHERE name = 'seq'`) ?? 0);

/** Idempotent column addition, so upgrades never need a migration runner. */
export function ensureColumn(table: string, column: string, definition: string): void {
  const cols = all<{ name: string }>(`PRAGMA table_info(${table})`);
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function columnsOf(table: string): string[] {
  return all<{ name: string }>(`PRAGMA table_info(${table})`).map((c) => c.name);
}

export function close(): void {
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
  db.close();
}

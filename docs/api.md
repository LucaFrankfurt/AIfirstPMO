# REST API

Base URL is your instance, e.g. `https://kolibri.example.com`. All responses are JSON; errors look
like `{ "error": "forbidden", "message": "Project is private" }` with a matching HTTP status.

Every JSON response also carries `x-kolibri-now`: this server's own clock, in milliseconds. Every
timestamp in every payload was stamped by that clock, so a client that renders them as "3 minutes
ago" should measure against it rather than against its own — see
[`sync.md`](sync.md#one-clock-and-it-is-the-servers). It is exposed to the packaged app's origins
(`capacitor://localhost`, `https://localhost`), so that client can read it too. No other origin is
granted CORS: a browser page elsewhere cannot read an answer, with or without the session cookie.

## The document

The instance hands out its own description, unauthenticated:

```bash
curl $URL/openapi.json          # OpenAPI 3.1, generated from the registry and the routes
```

Point a client generator at that rather than at this page — it carries every path, a real schema for
every entity, and no prose to go stale:

```bash
npx @openapitools/openapi-generator-cli generate \
  -i $URL/openapi.json -g typescript-fetch -o ./kolibri-client
```

It needs no credentials on purpose. It names no secrets — a `secret` field is left out of it — and it
describes a surface where every route asks for a token anyway; the people who need it most are the
ones who do not have one yet.

## Authentication

Two options, both accepted everywhere:

```bash
# 1. Session cookie (what the web app uses)
curl -c jar -X POST $URL/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"ada@example.com","password":"…"}'
curl -b jar $URL/api/session

# 2. API token (what scripts and MCP use)
curl -H "Authorization: Bearer kol_…" $URL/api/session
```

Create tokens in **Settings → API & MCP** or via `POST /api/tokens`
(`{ name, workspaceId?, scopes?: "read" | "read,write", expiresInDays?, confined? }`). The plaintext
value is returned exactly once — only its hash is stored. A `read` token is rejected on every write.
`workspaceId` alone only pins the default workspace; the token still reaches every workspace the
account is in. `confined: true` (which needs a `workspaceId`) makes that workspace the only one it
reaches: the others answer as though the account were not a member, and a confined token cannot
create tokens, use the calendar feed or act as an instance admin. Tokens issued to a connector
through OAuth are always confined to the workspace chosen on the consent screen.

## Entities

Every entity in the registry gets the same five routes, and the list is derived from `REST_ENTITIES`
in `packages/shared/src/kernel/registry/entities.ts` rather than written out here — a new entity is
one line in one file and it appears in all five.

Which collections those are is not repeated in this paragraph any more. It was, and it said
twenty-eight while the server had been answering on forty for some time: nobody lied, somebody added
an entity, and the sentence describing the entities was not the thing that changed. **`docs/openapi.json`**
lists them, with the real shape of every row — generated from the registry and the route files, and
compared against the tree on every build. Point a client generator at that rather than at this page.

```
GET    /api/workspaces/:ws/:collection      list, filterable by any field
POST   /api/workspaces/:ws/:collection      create
GET    /api/:collection/:id                 read
PATCH  /api/:collection/:id                 update (partial)
DELETE /api/:collection/:id                 soft delete
```

Query parameters on list: any field name (`?project_id=…&priority=urgent`, `?cycle_id=null`),
plus `limit` (≤1000), `offset`, `order_by`, `order=asc|desc`, `include_deleted=1`. A list answers
with a bare JSON array of rows, not an object wrapping one.

```bash
# The open, urgent work in a project
curl -H "Authorization: Bearer $TOKEN" \
  "$URL/api/workspaces/$WS/tasks?project_id=$PROJECT&priority=urgent&order_by=due_date"

# File a task
curl -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"project_id":"'$PROJECT'","title":"Rate-limit the public API","priority":"high"}' \
  "$URL/api/workspaces/$WS/tasks"
```

Creating a **project** is special-cased: it also creates the default workflow states, the default
labels and the creator's membership, in one transaction.

### Integrations

**Outgoing.** A webhook posts when something happens. `format` decides the body:
`kolibri` (the signed envelope), `slack` (also Mattermost) or `discord`. The transport is the same
either way — only the shape changes.

```bash
curl -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"Slack","url":"https://hooks.slack.com/services/…","format":"slack",
       "events":"task.created,task.completed"}' \
  "$URL/api/workspaces/$WS/webhooks"
```

The address is an admin's to read, because for a chat service it is all anybody needs to post.
`GET /api/workspaces/:ws/webhooks` and `GET /api/webhooks/:id` answer a member with its host —
`"url": "https://hooks.slack.com/…"` — and that shortened form is refused if it is written back.

The signing secret is generated by the server and never synced. An admin reads it once:

```
GET /api/webhooks/:id/secret   → { "secret": "…", "url": null }
```

Verify a delivery with `x-kolibri-signature: sha256=<hex>`, an HMAC-SHA256 of the raw body.
`POST /api/webhooks/:id/renew` replaces the secret; from then on calls are signed with the new one.

**A receiver that asks for a key of its own**, an API or an n8n webhook behind a header, gets it with
every call:

```
PUT    /api/webhooks/:id/key   { "header": "Authorization", "value": "Bearer …" }
DELETE /api/webhooks/:id/key
```

One per hook, set by an admin and stored sealed. Nothing answers with it again: the row's
`auth_header` says that there is one and which header it goes in. It belongs to the server it was
entered for, so changing the address to another host removes it.

**What you can subscribe to.** The list is `WEBHOOK_EVENTS` in `@kolibri/shared`, which is also what
the checkboxes in *Settings → Automation* are built from:

| Event | Fires when | Worth knowing |
|---|---|---|
| `task.created` · `task.updated` · `task.completed` | a task is filed, changed, or reaches a Done column | one of the three, on every write |
| `task.moved` | its state changed | *also* fires, alongside whichever of the three above did. Carries `from` and `to`, each with the state's `id`, `name` and `group` |
| `task.deleted` | a task is deleted | the only event whose row cannot be read back afterwards. **Not** fired for a task the cascade below took |
| `project.deleted` | a project is deleted | one message per project, nested ones included, with `deleted: { tasks, pages }` — the counts that deletion took |
| `comment.created` | somebody comments | body trimmed at 500 characters, with the task's `identifier` and `title`, or the page's `title` |
| `page.created` · `page.updated` | a page is written or its text changes | moving a page in the tree is not an update |
| `cycle.created` · `cycle.updated` · `module.created` · `module.updated` | a sprint or a milestone | `changed` lists which fields did |
| `time.logged` | a time entry is written | minutes, the day, whether it is billable |
| `intake.created` | somebody submits a public form | no email address in it |
| `budget.created` · `budget.updated` · `budget.spent` | a budget, and money recorded against it | amounts are whole cents, with `currency` beside them; `budget.spent` names its budget |
| `budget.exceeded` | what is spent or promised goes over what was approved, or planned where nothing was | once a day at most |
| `kpi.missed` | a KPI falls behind its target | once a day at most |
| `support.opened` · `support.assigned` · `support.resolved` | a visitor writes their first line, a chat is given to somebody, a chat is resolved | not for one that closed by itself, after three days of silence |
| `incident.opened` · `incident.resolved` | an incident is opened, and over | not for one that is cancelled |
| `decision.closed` | a vote is closed by somebody, or its deadline has passed | `details` is what came first, "SQLite (5/8)". A deadline is noticed within the hour |
| `mail.arrived` | a mail begins a conversation in a mailbox every member may read | what does not count is in [`automation.md`](automation.md#when) |
| `page.status_changed` | a page is given another status | `details` is the new status; not for a private page |

The last seven rows are the moments a rule can wait for, over the same port: there is none a rule
hears and a receiver cannot (`event` in `MOMENTS`, `modules/automation/vocabulary.ts`; a report through the
public form is `intake.created`). They share one shape, `id`, `title`, `details`, `url`, `project_id` and
`project_ids`, `actor` and `actor_id`, `cause`, and what else there is to know is read by the `id`. Figures in
`details` are written in the language of whoever set the hook up. An
incident and a mail belong to no project, so only a hook without one hears them.

A task payload carries the state's name beside its group, the project's name, labels by name, the
dates, the estimate, the cycle and the module — enough to build a report without calling back. Names
of people are not in it: `assignee_ids` and `actor_id` resolve through
`GET /api/workspaces/:id/members`.

**Every payload says how it came about.** `cause` is `{ "door": "…", "name": "…" }`. The door is
`person` for somebody at a screen, `assistant` for one working over MCP, `api` for a token over REST,
`rule` and `hook` for a rule and an incoming hook — `name` is then what it is called — and `form`,
`visitor`, `recurrence`, `import` or `cascade` for the rest. `clock` is for what nobody did: a deadline
passed, or a day went by. `actor` alone cannot tell you: a rule and
an assistant both act under somebody's name. A receiver that writes back filters on it, or it answers
its own changes.

A payload names nothing the administrator who set the hook up could not open. Where a private project's rule
or connection was behind a change `cause.name` is null, `project_ids` leaves that project out, and `from` of
`task.moved` is null where the column was one of its own.

**A hook with a `project_id`** hears what happens in that project and nothing else. A comment belongs
to its task's or its page's project, spending to its budget's. A budget, a cycle or a module may cover
several projects: then `project_id` is null, `project_ids` names them, and a hook of any of them hears
it. One that covers the whole workspace is no project's news and goes to hooks without a project.

**A rule can send as well.** Its step *Send it to another system* goes to the one hook it names, whichever
events that hook has ticked, as `rule.sent`:

```json
{ "event": "rule.sent", "at": 1767225600000, "instance": "https://kolibri.example.com",
  "data": { "rule": { "id": "…", "name": "Urgent goes to ops" }, "text": "…",
            "task": { "identifier": "WEB-42", "…": "…" }, "vars": { "title": "…" } } }
```

`task` has the shape it has in every event, or is null for a rule that is about none. In Slack and
Discord it is the rule's text, or the task's key and title with its link when the rule has none.

**`x-kolibri-chain`** is on every call a rule brought about, its own and the events of what it changed.
It names the run of rules the call is from. A receiver that calls back passes it on; see *Incoming*.

**In Slack and Discord** the message is a sentence rather than the envelope: what happened, to what, by
whom, then the part that matters — from which column to which, the comment's words, the amount — and a
link. It is written in the language of whoever set the hook up. Nothing in it can ring the channel: an
`@channel` somebody typed arrives as text.

**If you mirror tasks, subscribe to `project.deleted` as well as `task.deleted`.** Deleting a
project takes its tasks and pages with it, and none of them fire an event of their own: the cascade
writes as the server rather than as a person, and the write path stops before the outgoing effects
for that kind of write. A receiver hearing only `task.deleted` therefore keeps every task of a
deleted project forever. `project.deleted` is what says otherwise, one message per project — nested
ones each get their own, so a hook scoped to a sub-project hears about itself — and the `deleted`
counts are there so you can reconcile what you drop against what the server says went, rather than
trusting your own bookkeeping.

**Deliveries.** Every call out is a row, retried five times over about half an hour when the far end
has a bad moment — 429, 5xx, a timeout, a name that does not resolve — and given up on immediately when
the request itself is the problem or the address is one this server does not call.
Receivers get `x-kolibri-delivery`, which is stable across the attempts of one delivery and is what
makes retrying safe to act on. Admins can read the log and send one again:

```
GET  /api/webhooks/:id/deliveries?limit=20
POST /api/webhooks/:id/deliveries/:delivery/replay
POST /api/webhooks/:id/test                          → { ok, detail } | 400 with the reason
```

A replay sends the body as it was recorded — the event, not the row as it has since become. Each line
has a `subject`, the task or whatever else it was about, and `last_error` when it did not arrive; the
subject is null for an admin who is not in the project it came from. Of the calls that arrived the
hundred newest per hook are kept, one that failed is kept for two weeks, and one that is still waiting
is never cleared away.

**Incoming.** A hook with `"direction":"in"` gets a URL to be posted *to*. The same endpoint hands
back the URL, and the token in it is the whole of the authorisation:

```
GET /api/webhooks/:id/secret   → { "secret": "…", "url": "https://…/api/hooks/<token>" }
POST /api/webhooks/:id/renew   → the same, with a new address; the old one stops at once
POST /api/hooks/<token>        ← JSON from GitHub, GitLab, a monitor, a flow
                               → { "ok": true, "linked": 1, "closed": 0, "held": 1, "rules": 2 }
```

Two things happen to what arrives: its commits are read, with nothing to set up, and the rules that
wait for this address are told. `rules` counts the runs that did something. A payload with no commits
that no rule wanted is answered `200` with `"ignored": true`.

Commit messages are read for task identifiers. A mention adds a comment linking the commit;
`fixes SRV-12`, `closes`, `resolves` (or `behebt`, `erledigt`) also moves the task to the project's
first Done column — **when the push is on the repository's default branch**. On any other branch it only
leaves the comment, and `held` counts the tasks that would have been finished. A sender that does not
say which branch is the default is taken at its word and closes. A hook scoped to a project cannot
touch tasks outside it, and one push leaves one comment per task however often a commit names it.

**Rules on what arrives.** Two triggers wait for a hook, and both are an administrator's to set up:

- **A pull request** is opened, merged or closed without a merge: `pull_request` from GitHub, Gitea or
  Forgejo, `merge_request` from GitLab. The rule runs for every task named in its title, its branch or
  its description, and `{pull_request}` in a text is the link. A merge counts once per task, however
  often it is delivered. Because anybody may be able to open one, *opened* can only file a task, comment,
  tell somebody or send.
- **Another system calls**, with JSON of any shape. The rule names fields by their path,
  `alerts.0.labels.severity`: which must have which value (`match`), which name tasks (`tasks_in`),
  which says what the call is about (`key`), and which says that it is over (`done`).

A rule with a `key` keeps one task for each value of it. The first call files the task; the same value
again brings the title and the description up to date for as long as nobody has rewritten them; the
call that says it is over moves the task to the project's first Done column with a comment, and the
next one opens a new task. So does the next one after somebody finished or deleted it. When the key
goes through a list, as in `alerts.0.fingerprint`, the rule runs once for every entry, fifty at most.

**When two systems answer each other**, the caller sends the `x-kolibri-chain` it was called with. The
call then continues that run, and a rule that has done its part in it does not run again. Without the
header a rule stops after ten runs for one task or one key within ten minutes, or sixty when it has
neither, and whoever saved it is told.

**What arrived** is listed for administrators for fourteen days, every call with what each rule made of
it. (A hook that is called more than a thousand times in them keeps the newest thousand.) The body of the
last call alone is kept, up to 64 KB and for the same fourteen days, to build a rule from:

```
GET /api/webhooks/:id/calls    → { "calls": [{ "received_at", "event", "result", "answers" }] }
GET /api/webhooks/:id/sample   → { "sample": { "id", "received_at", "body" } | null }
```

What it writes is news like anybody's: the trail says it came through the hook, the people on the task
are told, and rules and outgoing hooks hear it with `cause.door` set to `hook`.

The same delivery sent twice has one effect. It is recognised by `X-GitHub-Delivery`,
`X-Gitlab-Event-UUID`, `webhook-id` or `Idempotency-Key`, and without any of them by an identical body
within ten minutes; the second answer says `"repeat": true`. A rule with a `key` does hear an identical
body again, because the same monitor may be down for the second time. Both content types GitHub offers are read:
JSON, and a form with the JSON in a field called `payload`. When something last arrived and what came
of it is on the hook's card, and on its row as `last_received_at` and `last_result`.

**GitHub Tier 1 testing events** share the same incoming hook URL (if `x-hub-signature-256` is
sent and does not match the URL token HMAC, a warning is logged while keeping compatibility with
existing hooks that use a separate sender-side secret): `pull_request`, `pull_request_review`,
`check_suite` / `workflow_run` / `status` (aggregated per source on each commit SHA so one passing
suite cannot mask another suite's failure), and `deployment_status` payloads link PRs to referenced
task identifiers and update review state, CI status, commit SHA, and preview URLs in `code_refs`.
See [`testing.md`](testing.md).

**n8n, Make, and anything else with a webhook node.** Both directions work with no vendor-specific
code, and the recipes — signature check, the report workflow, the MCP node — are in
[`n8n.md`](n8n.md).

### Conversations

`channels`, `messages` and `channel-reads` are ordinary collections, with the rules described in
[`chat.md`](chat.md) enforced on every write. The ones that will surprise an API client:

- A **direct** conversation's id is derived, not invented: `dm.<a>.<b>` with the two user ids
  sorted. Creating one is the same call as finding it, and the server reads the members back out of
  the id — whatever you send in `members` is overwritten.
- `author_id` on a message is **the session**, never the payload.
- A message cannot change channel, and only its author may change its body. Anybody in the
  conversation may write `reactions`, and only `reactions` — sent alongside anything else it is an
  edit, and refused with `403`.
- A read marker's id is `<channel>::<user>`; an id naming somebody else is refused rather than
  quietly rewritten.

```bash
# Say something in a channel
curl -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"channel_id":"'$CHANNEL'","body":"Deploying in ten minutes."}' \
  "$URL/api/workspaces/$WS/messages"

# Open (or find) the direct conversation with somebody
DM="dm.$(printf '%s\n%s' "$ME" "$THEM" | sort | paste -sd.)"
curl -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"id":"'$DM'","kind":"direct"}' "$URL/api/workspaces/$WS/channels"
```

A private conversation is invisible to anybody not in it through **every** route — list, read by id,
sync pull and search alike.

### Telegram

Per account, not per instance: the operator configures a bot token and each person connects their
own chat. See [`notifications.md`](notifications.md) for why it works this way round.

```
GET  /api/telegram/status     { enabled, linked, linkedAt, preference }
POST /api/telegram/link       → { url, code, expiresAt } — open the url, tap Start
POST /api/telegram/unlink
POST /api/telegram/test
```

`PATCH /api/me` takes `telegram_prefs` (`all` | `important` | `none`) alongside `email_prefs`. The
bot token never appears in any response.

### Custom fields

A project can add fields of its own. Every task in the project is asked them — the questions belong
to the project, not to a kind of task.

```bash
curl -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"project_id":"'$PROJECT'","name":"Severity","kind":"select",
       "options":["Minor","Major","Critical"]}' \
  "$URL/api/workspaces/$WS/fields"
```

Kinds: `text`, `long_text`, `number`, `select`, `multi_select`, `date`, `checkbox`, `url`, `person`.

A field can also be asked in several projects, scoped the way a cycle or a budget is: `project_id`
for one project's own, `"projects": [a, b]` for exactly those, and neither for every project in the
workspace. A list of one is stored as `project_id`, and a list of two or more clears it, so there is
one spelling of each. `GET …/fields?project_id=X` answers every field X asks — its own, the ones
listing it and the ones every project shares — not only the ones X owns.

A task moved to another project takes its answers with it. Each answer row is re-filed under the
destination; an answer to a field the destination does not ask is copied into the destination's own
field of the same name and kind if it has one (adding a choice that field lacks), and otherwise the
field is widened to cover the destination. That holds for a `PATCH` of `project_id`, `update_task`
over MCP and a drag on the board alike, because the rule is one function both ends share.

An answer is a row in `field-values`, and **its id is `<task_id>.<field_id>`**. Send that id when
creating one:

```bash
curl -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"id":"'$TASK.$FIELD'","project_id":"'$PROJECT'","task_id":"'$TASK'",
       "field_id":"'$FIELD'","value":"Major"}' \
  "$URL/api/workspaces/$WS/field-values"
```

That is not a convention for tidiness: it is what makes two devices answering the same field while
offline write one row and merge, rather than two rows and a question. `value` is always text —
`multi_select` holds a JSON array, `checkbox` holds `"true"` or nothing, and a cleared field is
`null` rather than an empty string. Deleting a field tombstones its answers.

A saved view can filter and group by one. In a view's `filters`, `field` maps a field's id to the
answers that pass — several on one field are an OR, two fields are an AND, like every other filter:

```json
{"field": {"<severity_id>": ["Major", "Critical"], "<steps_id>": [""]}}
```

Two answers are reserved, so a filter can ask something of a field that has no list of options.
`""` is **no answer** — safe because a blank answer is deleted rather than stored — and `"*"` is
**any answer**, safe for a happier reason: a field whose answer is literally an asterisk does have
one. `group_by` takes `field:<field_id>` alongside the usual `state`, `type` and so on; only
`select`, `multi_select`, `checkbox` and `person` are offered, because grouping by a note is one
heading per task.

### Labels, once

| | |
|---|---|
| `POST /api/workspaces/:ws/labels/merge` | labels of the same name, case and accents aside, become one for the whole workspace. **Looks by default**: `{ groups, last }`, with the labels and projects of each group and how many tasks, pages, rules, saved views and templates use it. `{ "names": ["bug"], "dry_run": false }` (or `ids`) does it |
| `POST /api/workspaces/:ws/labels/merge/:id/undo` | takes one back, within 30 days, by whoever merged or an administrator |

Tasks, pages, saved views, templates, rules and buttons get the one id. Nobody is notified, no rule
or webhook runs, and no task counts as changed. Only labels of projects the caller can open are merged,
and no other project is named.

### Page bodies

A page carries both `content` — plain text, which is what to read and what to write — and `body`,
the same text as a CRDT. **An API caller wants `content`**, and writing it replaces the CRDT:
somebody sending a whole document means the whole document.

`body` exists for editors that merge rather than replace. It is the one field in the system that is
*merged* on write instead of following last-writer-wins, which is what lets two people type in one
page at the same time and keep both changes. `content` is always kept saying whatever the merged
state reads as, so nothing else has to know. See [`sync.md`](sync.md).

### Scheduling

A `blocks` relation carries a `lag` — working days of breathing room between the blocker finishing
and the next thing starting. Never negative: a lead time would mean a task may start before what
blocks it has finished, and that is the one rule the scheduler exists to keep.

A project carries `working_days`, a JSON array of `Date.getUTCDay()` numbers (Monday to Friday by
default, `[]` or all seven for a team that works every day).

Setting a date through the API moves everything waiting on that task, exactly as dragging a bar in
the timeline does — the rule and the arithmetic live in `@kolibri/shared` so there is one of each. A
pushed task keeps its length in *working* days rather than being stretched across a weekend, and
lands on a day its own project works. Nothing is ever pulled earlier. The cascade is written as the
server rather than as you, so it triggers no rules and no webhooks. It does leave one line in each
moved task's trail — `via: "cascade"`, with the blocker in `cause_id` and `cause_name` — and tells
the people on it. A trail and the change log say to everybody that a rule, a button or a connection did it,
and name it, and the project a task was in, only to somebody who may open that project.

### Task extras

```
GET  /api/tasks/:id/activity                 field-level change history, with `via` — how each
                                             change came about when not a person at a screen
GET  /api/tasks/:id/children                 sub-tasks
GET  /api/workspaces/:ws/by-identifier/WEB-42
POST /api/workspaces/:ws/tasks/bulk          { ids, patch }  or  { ids, op: "delete" }
POST /api/tasks/:id/test-brief/draft         generate or refresh AI testing brief
POST /api/tasks/:id/test-runs/:runId/complete  record verdict (passed | failed | blocked)
POST /api/templates/:id/apply                { project_id, assignees?, source_task_id? }
```

### Rules and buttons

Reading, switching, naming, ordering and deleting a rule are the ordinary routes of the collection
`automations`. What a rule *says* is saved whole, through a route of its own, and never merged:

```
POST /api/workspaces/:ws/rules               { name, project_id, definition, enabled?, include_present? }
PUT  /api/rules/:id                          the same, and `base`: the `saved_at` it was edited from. `enabled` switches it with the save
POST /api/workspaces/:ws/rules/try           { definition, project_id, id?, task_id?, answers? }  changes nothing
POST /api/rules/:id/press                    { task_ids, answers, id? }  a button, as the person who asks
```

`definition` is `RuleDefinition` in `packages/shared/src/kernel/registry/rules.ts`: `{ v: 1, when, if,
then, options }`, with ids and never names. A press with an `id` of your own is done once for each task,
however often it is sent. One that cannot work is a 400 whose `problems` name each part
and what is wrong with it, by code. A `base` that is no longer the rule's `saved_at` is a 409
`rule_changed` with the `rule` as it is now. For a rule about time, `include_present` takes the tasks that
fit already as well; without it, it starts from now on, and one that is on and asks what it asked before goes
on where it was. A trial answers with what would happen and, in
`outcome.texts`, with the texts that would be written; `id` names the rule it is a draft of, whose tasks taken
once are then remembered.

```
GET  /api/automations/:id/runs               what one rule did, and why it did nothing
GET  /api/workspaces/:ws/rule-runs           every rule's, newest first; ?problems=1 for what went wrong
GET  /api/tasks/:id/rule-runs                every rule that looked at this task
GET  /api/rules/:id/versions                 what it said before, and who changed it
POST /api/rules/:id/versions/:version/restore  put it back; `enabled: 0` and a `paused_reason` where something it needs has gone
GET  /api/workspaces/:ws/rules/deleted       the ones deleted lately
GET  /api/projects/:id/let-in                a private project: which rules for every project run in it
POST /api/projects/:id/let-in                { rule_id, allow, saved_at }  `saved_at` is the version that was read; needed to allow
GET  /api/workspaces/:ws/rules/unowned       rules from before their author was recorded, for an admin
POST /api/workspaces/:ws/rules/unowned       looked over and kept
POST /api/templates/:id/apply                { project_id?, assignees?, source_task_id? }  file a template by hand; `title`, `description`, `priority`, `labels`, `due_date`, `state_id`, `cycle_id` and `recurrence` where they are said already
```

A run about work the caller cannot open says that it happened and nothing else, with `hidden: true`. Where
a project's rules send their messages is its `rule_channels`, a list out of `inbox`, `telegram`, `push` and
`email`; somebody's own say over it is `rule_prefs` in `PATCH /api/me`: `project`, `inbox` or `off`.
What a rule is and why it is the way it is: [`automation.md`](automation.md).

### Testing notes

`complete` accepts a task UUID or identifier (e.g. `WEB-42`), is idempotent per `runId`, optionally
closes open linked feedback tickets (`close_feedback_tickets` for the caller's own, plus
`close_all_feedback_tickets` for all linked feedback tickets, posting a reference comment on each
closed feedback ticket), moves the task to `Done` on `passed` (or `In Progress` on `failed`) by
default, and returns `409 Conflict` if a fresh `passed` run is sent against a task already in a
completed/cancelled state. See [`testing.md`](testing.md).

### Pages

```
GET  /api/pages/:id/versions
GET  /api/pages/:id/versions/:versionId
POST /api/pages/:id/versions   { "restore": "<versionId>" }
GET  /api/pages/:id/activity                 renames, moves, archiving, labels, visibility
```

A page's record is in two halves. A new **revision** is stored whenever the body changes, collapsing
edits by the same author within ten minutes so a typing session does not produce hundreds of
versions — that is `/versions`, and it is the half you can compare and restore. Everything else that
happens to a page writes an **activity** row instead: `/activity` returns those, newest first, the
same shape `/api/tasks/:id/activity` returns. The page's own text is deliberately not among them,
because a revision already carries it.

All four refuse a page the caller cannot open — a page in a private project, or one whose `access`
is `private` and whose author is somebody else. So does `GET /api/pages/:id` itself.

## Workspaces, members, invites

```
POST   /api/workspaces                      { name }
PATCH  /api/workspaces/:id                  { name, logo_url }      admin+
GET    /api/workspaces/:id/members
PATCH  /api/workspaces/:id/members/:userId  { role }                admin+
DELETE /api/workspaces/:id/members/:userId  (or yourself, to leave)
GET    /api/workspaces/:id/invites                                   admin+
POST   /api/workspaces/:id/invites          { role, expiresInDays } admin+
GET    /api/invites/:code                   public preview
POST   /api/invites/:code/accept
GET    /api/workspaces/:id/roadmap-rule     { hide_available_after_days, decided_at, decided_by }
PATCH  /api/workspaces/:id/roadmap-rule     { hide_available_after_days, decided_at? } admin+; days or null for never
```

The roadmap rule is the one setting of the roadmap: how long a product has to be *available* before
it leaves the roadmap as done. A change applies at once and answers `hidden_now`, how many it took
off. `decided_at` is for a change made offline and sent later: a decision older than the one standing
is refused with 409 `roadmap_rule_newer`, and one from the future is read as now. See
`docs/products.md`, *Off the roadmap*.

Saved ways of looking at the roadmap are ordinary entities, `roadmap-views`, with `name`, `shared`
and `config` — the view as JSON, stored as `readRoadmapView` reads it. Only the owner may change one;
a shared one may also be deleted by an admin. A private one is sent to anybody but its owner with
`name` and `config` blank.

```
GET    /api/workspaces/:id/roadmap-default  { view_id }
PUT    /api/workspaces/:id/roadmap-default  { view_id } admin+; a shared view, or null for none
```

The view everybody opens the roadmap on until they choose another. One since made private or
deleted reads as null.

A person's dashboard is the entity `dashboards`: one row per person per workspace, under the id
`dashboardId(workspace, user)`, holding `tiles`, a list of tile ids in order, and `options`, what is
set on each tile by id — `{ "wide": true, "rows": 3 | 6 | 12, "project": "<id>" }`, the project only
on the task tiles. Only its owner reads or writes it; a guest may keep one. Both fields are read
through `readTileIds` and `readTileOptions` on the way in, so what is stored is something every
device can draw. The tiles there are, and which area each needs switched on, are `DASHBOARD_TILES`
in shared.

```
GET    /api/workspaces/:id/dashboard-default  { tiles, options, decided_at, decided_by }  tiles null when none is set
PUT    /api/workspaces/:id/dashboard-default  { tiles, options, decided_at? }  admin+; tiles null removes it
```

What somebody's dashboard shows until they arrange their own. It is a setting of the workspace, not
anybody's row, so a member changing their dashboard never changes it. `decided_at` is for a change
made offline and sent later, as with the roadmap rule: a decision older than the one standing is
refused with 409 `dashboard_default_newer`, a removal counts as a decision, and a moment from the
future is read as now.

Roles: `owner` > `admin` > `member` > `guest`. Guests read but cannot write. A workspace always
keeps at least one owner.

Who is in a private project is the collection `project-members`: `POST` with `project_id` and `user_id`
puts somebody in, `DELETE` takes them out, and both are for whoever is in it and may write. There is one
row for each person in a project, so putting in somebody who is there, or was, answers with a new row in
place of the old one. A device that still knows the old one and pushes a change to it changes the new one,
and over REST the old id is a 404. Whoever is put in is told, unless they did it themselves. The last one who can
invite others cannot be taken out (409 `project_last_person`), nor can its lead (409
`project_lead_stays`). Naming a lead who is not in it puts them in, and so does setting `visibility` to
`private`, for the lead and for whoever sets it. An open project asks nobody whether they are on this list.

### Notes on a shared page

A `page` share with `allow_comments: 1` puts a box at the bottom of the document. `POST /s/:token`
with `note` and an optional `who` writes an ordinary comment on the page — `author_id` null,
`guest_name` set — and tells the people a page comment always tells. Off by default: an
unauthenticated write is something somebody opts into.

Nothing of the existing thread is rendered to the visitor. A page's discussion is usually internal,
and a tickbox is not consent to publish it.

### Intake

A share of kind `intake` is a link to a **form**, not a document — one of the two places in the
app an anonymous request can write (the other is an anonymous support widget, below):

```bash
curl -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"kind":"intake","project_id":"'$PROJECT'","name":"Report a problem"}' \
  "$URL/api/workspaces/$WS/shares"
```

`GET /s/:token` renders the form and `POST /s/:token` takes a submission — `title` (required),
`body`, `reporter`, `email`, as an ordinary `application/x-www-form-urlencoded` post, because
somebody reporting a problem with your product is exactly the person whose browser may be doing
something unusual.

What it writes is an `intake` row, never a task. That is the whole defence: a tight bucket per
address, a honeypot field and length caps are worth having, but the reason spam cannot reach the
board is that *nothing* reaches the board until a member accepts it. Neither the name nor the email
address is verified, and both are shown as unverified wherever they appear.

The form is in the first language of the reader's browser that Kolibri speaks, and the report keeps it
(`locale`). The address stays with the report, which only the team on its project can read: a guest is
sent no report and gets a **403** for one, and accepting does not copy the address into the task. Of a new report
the project's lead is told, or without one the administrators, and in both cases only somebody who may read it: no
guest, and nobody who is not in a private project. Where none of them may, its own members are.

### Support widgets

A `widget` is an ordinary entity (`/api/workspaces/:ws/widgets`), written by an owner or admin of a
workspace with `support` switched on. `context_fields` is a list of `{ key, label }` — the facts a
signed visitor's token may carry in `ctx`, with `long: true` on a field that may hold a long text —
or the same as `key: Label` lines, `[long]` at the end of a long one. `app_actions` is a list of
`{ name, label, saves, fields: [{ key, label }] }`, what the host's page can do once a visitor presses
for it, and `test_questions` a list of lines, `"How much is the Team plan? = 49"`; both are explained in
[`support.md`](support.md). Its signing secret is never in the row, and is stored sealed:

```
GET  /api/widgets/:id/secret              admin, write scope; the secret a host signs its visitors' tokens with
POST /api/widgets/:id/secret              admin, write scope; a new one — every token signed with the old one stops
GET  /api/widgets/:id/usage               admin; what its model used today and over 30 days, by kind (answer, draft, try)
GET  /api/workspaces/:id/ai-usage         admin; what the workspace's own asking used today and over 30 days, by kind (review, board)
POST /api/widgets/:id/check               { line } admin, write scope; one of the widget's saved test questions, asked and judged: { ok, why, answer, sources, handover }
GET  /api/workspaces/:id/knowledge-coverage admin; over 30 days: how many support answers named each page, the questions the model handed over, and outcomes: { conversations, solved, handed, given_up, no_signal, unrecorded }
POST /api/conversations/:id/task          a task in the widget's project, the transcript as its description
POST /api/conversations/:id/suggest       a draft from the widget's assistant: { answer, sources, source_ids, handover }, with nothing_open where no question waits
POST /api/conversations/:id/give-back     back to the widget's assistant, which answers the visitor's last line if nobody has
POST /api/conversations/:id/fact          { fact } the assistant answers the open question from it and goes on; 502 and nothing written where it cannot
POST /api/conversations/:id/notes         { body } a word to the team, which the visitor never sees; an @name in it is told
POST /api/conversations/:id/article       { question } admin; a page drafted for a question of knowledge-coverage's list, not public knowledge yet
GET  /api/conversations/:id/typing        { visitor: boolean }
POST /api/conversations/:id/typing        { typing: boolean }, from a member
```

`conversation` rows are opened only by visitors; members may set `status`, `assignee_id` and
`agent_read_at`. A member answers by creating a `conversationMessage` with `conversation_id` and
`body` (and `files`, references to uploads already in the workspace); `author` and `author_id` are
set by the server. So are, on a conversation, `resolved_by` (`visitor`, `member`, `silence`),
`handover_note` and `notes`, and on a line `page`, `suggestions`, `rating`, `action`, `confirmed_by`.

What a visitor's browser talks to, all on this origin and reached from the iframe — no CORS, no
cookie. Every route but the first two wants the session in `x-widget-session` (the stream reads
`?session=`, because `EventSource` cannot set a header):

```
GET  /widget.js                           the loader a site embeds
GET  /w/:widget                           the iframe page, framed only by the widget's origins
GET  /w/:widget/config                    name, greeting, colour, identity, questions, hours; team: { here, reply_minutes } where the widget says so, else null; assistant: { answers }
POST /w/:widget/session                   { token } signed, or {} anonymous (name and email are taken if sent) → { session, expiresAt }
POST /w/:widget/contact                   { email, name? } anonymous only: where an answer goes once they have left
GET  /w/:widget/messages                  the thread, and assistant: { answers, sees } — whether an AI answers first, the labels of the facts it is given
POST /w/:widget/messages                  { body, files, page } page: the screen of the site it was written on, as the site calls it
POST /w/:widget/rate                      { message, rating } what the visitor made of an answer: helped, wrong, incomplete or beside
POST /w/:widget/action                    { message, outcome } done or failed: what came of an action they pressed, as the site's page said
POST /w/:widget/context                   { token } signed only: a fresh token's ctx for this conversation, sent before each line; 403 if it names another visitor
POST /w/:widget/read                      the visitor has seen it; withdraws a pending email
POST /w/:widget/handover                  "talk to a person": the team is told, and of each later line; the assistant answers on until a member writes
POST /w/:widget/resolve                   the visitor is done; writing again reopens it
POST /w/:widget/conversations             a new chat: resolves this one → { session, expiresAt, conversation }
GET  /w/:widget/conversations             the visitor's own chats with this widget, newest first, with unread
POST /w/:widget/conversations/:id/open    back into one of those → { session, expiresAt, conversation }
POST /w/:widget/typing                    { typing }
GET  /w/:widget/stream                    server-sent events: message, draft, gone, read, status, typing (with what the assistant is at), handover, elsewhere, end
POST /w/:widget/files                     a picture, raw body, as the app's own uploads
GET  /w/:widget/files/:hash               a file used in this conversation, and no other
```

The host's token is an HS256 JWT with `sub`, `name`, `email`, `exp` (at most a day away) and,
optionally, `ctx` — facts about the visitor, kept only as far as the widget's `context_fields`
allow. See [`support.md`](support.md) for the whole of it.

## Files

Uploads are raw bodies, not multipart — one request, one blob, trivially retryable:

```bash
curl -X POST "$URL/api/workspaces/$WS/files?task_id=$TASK" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: image/png' \
  -H 'x-filename: screenshot.png' \
  --data-binary @screenshot.png
# → { "url": "/files/<sha256>/screenshot.png", "width": 1280, "height": 720, "attachment": {…} }
```

Content is addressed by SHA-256, so uploading the same file twice costs one row and no extra bytes.

### What a file hangs on

Naming something in the query string also creates the attachment record that shows up in the UI;
without it you just get a URL to embed in markdown. Three spellings, and a request may use only one
of them — naming two is a **400**, because filing the file under the first and reporting success is
the worst of the available answers:

| query | what it attaches to |
|---|---|
| `task_id=…` | a task |
| `page_id=…` | a page |
| `comment_id=…` | a comment |
| `subject=<kind>&subject_id=…` | anything else: `project`, `decision`, `cycle`, `module`, `kpi`, `budget`, `product`, `component` |

The three named ones are columns on `attachments` and the pair is one column each for the kind and
the id — two spellings of one link, because a fourth, fifth and sixth named column would have meant
a fourth, fifth and sixth copy of the rule about who may see the row. `subject=task` is accepted and
written as `task_id`, so a row never carries both.

An upload against something you cannot see is a **403**, and so is a `POST /api/workspaces/:ws/attachments`
or a `PATCH` that moves one there: an attachment has no visibility of its own, it inherits whatever
it hangs on, and that rule is one function on the server rather than one per door.

`DELETE /api/attachments/:id` detaches a file. It is soft — the row goes to the trash and a `PATCH`
with `deleted_at: null` brings it back — and it never deletes the stored bytes: storage is
content-addressed, so the same screenshot on two things is one blob with two rows, and removing the
blob would take the file out from under the other one. Sweeping blobs nothing points at any more is
a separate job.

Downloads (`GET /files/:hash/:name`) require a session or token and membership in the owning
workspace, **and** that you may see something the bytes are attached to. With `?page=<id>` the file
must also be attached to that page, which you may see: that is how the app asks for a board's
pictures, so a board cannot name another file of yours and send it on. Only a safe list of types is
served inline; everything else downloads with `Content-Disposition: attachment` and
`X-Content-Type-Options: nosniff`.

The browser client downscales images to 2000px WebP before upload, so a phone photo does not push
12 MB through a mobile connection.

## Export and import

Everything here is an ordinary authenticated request; nothing mints a link. The formats, what they
leave out and why, are in [`export.md`](export.md).

| | |
|---|---|
| `GET /api/workspaces/:ws/export` | the workspace as one JSON document. `?format=zip` streams the same document with the uploaded files beside it |
| `GET /api/workspaces/:ws/export/preview` | counts and total file bytes, so a caller can decide before waiting |
| `GET /api/workspaces/:ws/export/tasks.csv` | `?project_id=` `?cycle_id=` `?state_id=` `?assignee=` `?delimiter=;` `?archived=1` |
| `GET /api/workspaces/:ws/projects/:id/export` | one project as JSON |
| `GET /api/workspaces/:ws/projects/:id/export.zip` | one project, with its files |
| `GET /api/me/export` | everything held about the caller. `?download=1` for a file |
| `POST /api/import/workspace` | `{ document, name?, match_people? }` → a **new** workspace |
| `POST /api/import/archive` | a `.zip` as the raw body, `content-type: application/zip`. `?workspace=` is required for a project archive; `?project_id=` merges into that project; `?name=` overrides the name |
| `POST /api/workspaces/:ws/import/json` | `{ document, name?, key?, project_id?, match_people? }` — a Kolibri project document, or an export from one of the six tools it recognises |
| `POST /api/workspaces/:ws/import/json/inspect` | what a document is, without writing anything |
| `POST /api/workspaces/:ws/import` | CSV: `{ csv, project_id, mapping?, delimiter?, dry_run? }`. With no `mapping` the headers are guessed |

The whole-workspace export needs the **admin** role in it, since it includes the private projects.
Everything else needs membership and the ordinary project visibility rules.

```bash
curl -sS "$URL/api/workspaces/$WS/export?format=zip" \
  -H "Authorization: Bearer $TOKEN" -o workspace.zip

curl -X POST "$URL/api/import/archive?workspace=$WS" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/zip' \
  --data-binary @project.zip
```

An import reports what did *not* land as well as what did: `unmatched` names people with no account
here, and `missingFiles` names files whose bytes are nowhere on this instance. A merge also reports
`updated` — how many tasks landed on one the project already had. `off` lists the rules that arrived
switched off, as `{ rule, kind, name }`: what kind of thing each one misses here and what it was
called, or `rights`, `incomplete` or `unreadable` where the rule itself is the reason. A project copy
(`POST /api/workspaces/:ws/projects/:id/copy`) answers with the same list.

### Snapshots

For an **instance** administrator, not an administrator of one workspace: a snapshot covers every
workspace. See [`deployment.md`](deployment.md#backups).

| | |
|---|---|
| `GET /api/admin/backups` | the schedule, what is in the directory, and where else they go with how the last attempt there went |
| `GET /api/admin/backups/bucket` | what the backup bucket holds — asked separately, since it waits on the store |
| `POST /api/admin/backups` | take one now, check it, apply the retention, send it to the bucket and the address. Works with no directory: `kept: false` |
| `POST /api/admin/backups/:name/verify` | open it and run an integrity check |
| `POST /api/admin/backups/:name/offsite` | send one from the directory to the bucket and the address again |
| `GET /api/admin/backups/:name/download` | the snapshot as a `.zip`, streamed |
| `DELETE /api/admin/backups/:name` | remove one |
| `POST /api/admin/backups/:name/inspect` | what the snapshot holds, and what this instance holds now |
| `POST /api/admin/backups/:name/restore` | put it back, in place, without stopping the server |
| `POST /api/admin/backups/bucket/:name/restore` | the same for one in the backup bucket, files included |
| `POST /api/admin/restore` | the same from an uploaded `.zip` body, `content-type: application/zip` |

A restore replaces the contents of every table in one transaction rather than swapping the database
file, which is what lets it run against a live process. It verifies the snapshot first, takes a
snapshot of what it is about to replace — into the directory where `KOLIBRI_BACKUP_DIR` is set, or
the bucket where only a bucket is — fetches uploads the snapshot does not carry from the backup
bucket when there is one, and copies rows through the columns both databases have in common so an
older snapshot still restores. Afterwards every session is gone — `sessions` was one of the tables
replaced — so the response to this call is the last one the caller's cookie is accepted for.

`kolibri restore` is still there for the instance that will not start, and still replaces the file
itself against a stopped server. See [`deployment.md`](deployment.md#restoring).

## Search

```
GET /api/workspaces/:ws/search?q=cookie+banner&kind=task,page&limit=20
```

SQLite FTS5 over tasks, pages, comments, projects, cycles and modules. `kind` is part of the query
rather than a sieve over its answer, so asking for pages returns the twenty best pages rather than
whichever pages happened to rank inside the best twenty of everything. Results are filtered by
project visibility, and ranked with the title weighted above the body — a page *named* "Rechnungen"
beats one that says the word four times in a paragraph.

`q` is prose. What it makes of it:

| written | means |
|---|---|
| `des rev` | each word as a prefix term, so this already finds *Design review* |
| `"design review"` | those words, adjacent and in that order — and nothing looser |
| `"rechnung"` | one word in quotes is the whole word: not *Rechnungsprüfung* |
| `-intern` | and not that. A query of nothing but exclusions returns nothing |
| `WEB-12` | that task, first in the list, above whatever the words turned up |

An identifier is only a short cut if a task answers to it: `COVID-19` is the same shape and finds no
task, so it stays two words. The same rule the `@` of a name follows on the screen.

Archived rows are not in the index. Every list in the interface hides what is archived, the local
instant search included, so an index that kept them made the same query answer differently depending
on which half got there first. Unarchiving puts the row straight back — the row never left its
table, only the index. The identifier short cut skips archived work for the same reason.

There is no *filter* language beyond that: no field names, no `state:`, no boolean grouping. The
`@`, `#` and `+` the search screen offers are read in the browser against the names it already
holds, and what reaches the server is the prose that was left over.

## Sync

```
GET  /api/sync/pull?workspace=:id&since=:cursor
POST /api/sync/push      { workspaceId, clientId, mutations: [...] }
GET  /api/sync/stream?workspace=:id&client=:clientId     (Server-Sent Events)
```

See [`sync.md`](sync.md) for the protocol. `EventSource` cannot set headers, so the stream also
accepts `?access_token=` for token clients.

The stream carries three kinds of frame:

| Event | Payload | Meaning |
|---|---|---|
| `hello` | `{ cursor, userId }` | the connection is up, and here is where the workspace is |
| `change` | `{ cursor, kind }` | something moved to this cursor — pull the delta |
| `presence` | `{ people: [{ userId, online, typing }] }` | who is here, and what they are typing in |

The first `presence` frame after `open` is the whole picture and replaces what the client had; every
later one is a single change. It carries **no cursor** and never affects one, so a client that
ignores the event entirely syncs exactly as correctly as one that reads it.

```
POST /api/presence   { typing?: string | null }
```

The heartbeat behind that. Send it every 25 seconds while the tab is visible; an omitted `typing`
means "just a heartbeat, leave it alone", `null` means "I stopped", and a channel id means "I am
writing in here". Online expires after 45 seconds and typing after 8. None of it is stored — see
[`chat.md`](chat.md) for why.

## Misc

```
POST /api/intakes/:id/accept            create the task; body may override title and state_id
POST /api/intakes/:id/decline           mark it dealt with, keep the row
GET  /api/intakes/:id/answer            the mail to the reporter as it would be sent; sends nothing
POST /api/intakes/:id/answer            { text, seen? } send it, to the address stored with the report
```

Accepting is a route rather than a field somebody sets, because it *creates* a task — numbered,
defaulted and announced — and none of that is a patch on an intake row. A report can only be dealt
with once, so two people triaging the same morning do not make two tasks out of one report.

Answering is two steps because somebody reads it over in between, and takes a session: an API token
is refused with a **403**. `seen` is how many `answers` there were in the prepared one; where a
colleague has written since, the send is refused with a **409**, `answered_meanwhile`. One report can be
answered three times an hour, and one person can send thirty; after that it is a **429**. The subject, the text and the language come prepared; `about` says what
there is to tell (`accepted`, `finished`, `dropped`, or null while nothing is decided). What was sent
is kept on the report as `answers`, and the task's trail gets a line. With mail off, no usable
address, or one that has bounced, the answer is a **400** with the code `mail_off`, `no_address` or
`address_refused`.

```
POST /api/workspaces/:ws/mail/:id/task  { project_id, title?, assignees? } a mail becomes a task
```

### What a column asks for

A state carries `needs`, a list out of `assignee`, `due_date`, `estimate`, `subtasks`, `unblocked` and
`reviewer`, and `needs_mode`: `warn` (the default) lets a task in and leaves saying so to the screen,
`refuse` answers a write that would bring it in without them with a **409**, code `column_needs`, and
`needs` naming what is missing. The question is asked of the task as the write leaves it, so
one call may bring the column and what it asks for. It is not asked of a task that goes back into a
column the same person took it out of in the last ten minutes, and neither is `allowed_roles`, the roles
a column is kept to: an undo is an ordinary write, and the server knows one by its own trail. Only the
project's lead and the workspace's owners and admins may change the two fields.

### Deleting a column

```
POST /api/states/:id/remove                 { tasks_to?, rules_to? }   → { id, tasks, rules, left }
POST /api/states/:id/remove/:removal/undo                              → { tasks }
```

`DELETE /api/states/:id` deletes the row and leaves what is in the column where it is, on no board.
`remove` is what the app does: the tasks go to `tasks_to`, the rules, buttons and views that name the column use
`rules_to` from then on, the project's columns for new and for arriving work follow the tasks, and the column
goes, all of it or nothing. Without `rules_to` the rules that need the column are switched off. A column
with tasks in it and no `tasks_to` is a **400**. A `tasks_to` that asks for something one of them lacks is a **409**
with the code `column_needs`, and one this person may not move work into a **403**. What lies in the trash goes
along, and only where it could have been moved: a task the column would not take, or a column that is not this
person's to fill, and it waits in the column for new work instead.

Nobody moved those tasks. No rule runs for them, nobody is told, no webhook is called, and `updated_at` and
`touched_at` stay as they are; each task's trail says where it went. `left` names the rules that are somebody else's
to change. `undo` works for a day, once, for whoever deleted the column and for administrators, and puts back what
is still as the deletion left it. A rule that says what it said before is let in again by the private projects that had let it in, and one
that misses something else by now stays off and says what.

```
GET  /api/workspaces/:ws/trash          what is waiting to go; ?days=N asks of an age
POST /api/workspaces/:ws/trash/empty    remove it for good — admins only
```

Emptying is not reversible and is not a local change: the server removes the rows and writes a
**purge marker** in each one's place, which is how every other device learns to forget the same
things. See [`sync.md`](sync.md).

```
GET /api/health     { status, seq, uptime }
GET /api/config     { allowSignup, hasUsers, maxUploadBytes, version }
GET /api/session    the signed-in user and their workspaces
PATCH /api/me       { name, avatar_url, timezone, bio, rule_prefs }
POST /api/me/password  { current, next }   signs other devices out
```

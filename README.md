<div align="center">

<img src="packages/web/public/icon-192.png" width="72" height="72" alt="" />

# Kolibri

**Open source projects, tasks and pages. Offline-first, self-hosted, MCP-native.**

[![CI](https://github.com/LucaFrankfurt/AIfirstPMO/actions/workflows/ci.yml/badge.svg)](https://github.com/LucaFrankfurt/AIfirstPMO/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2022.18-5FA04E.svg)](https://nodejs.org)

[Live demo](https://demo.kolibri.day) · [Manual](https://docs.kolibri.day) · [Quick start](#quick-start) · [Architecture](docs/architecture.md)

</div>

---

Kolibri is a project and work management tool in the spirit of OpenProject and Plane, built around
three convictions:

1. **The interface should never wait for the network.** Every screen reads from a local copy of the
   workspace, so it is instant on a train, on a plane and on hotel wifi. Changes queue up and merge
   field by field when you come back.
2. **Self-hosting should be boring.** One command brings up a complete, self-configuring stack; the
   app itself is one Node process and a SQLite file you can copy — no Postgres, no Redis, no worker
   queue. Strip it down to a single container when that is all you want.
3. **An assistant is a first-class user.** Kolibri speaks the Model Context Protocol natively, so an
   AI can read the backlog, file issues, move them through the workflow and write documentation with
   exactly the permissions you grant it.

<table>
  <tr>
    <td width="50%"><img src="docs/images/board.png" alt="Kanban board" /></td>
    <td width="50%"><img src="docs/images/task-dark.png" alt="Task detail in dark mode" /></td>
  </tr>
  <tr>
    <td><img src="docs/images/pages.png" alt="Wiki page" /></td>
    <td align="center"><img src="docs/images/mobile.png" alt="Mobile layout" width="55%" /></td>
  </tr>
</table>

## Contents

[Quick start](#quick-start) · [Features](#features) · [Connect an assistant](#connect-an-assistant-mcp) ·
[How offline sync works](#how-offline-sync-works) · [Documentation](#documentation) ·
[Development](#development) · [Project layout](#project-layout) · [Contributing](#contributing)

## Quick start

Or try it first: **[demo.kolibri.day](https://demo.kolibri.day)** is a real instance with a workspace
already in it, wiped back to its starting state on a schedule.

**Requirements** — Docker with Compose v2, or Node 22.18+ for a source install. Nothing else: SQLite
is built into Node, and the server runs TypeScript directly.

```bash
git clone https://github.com/LucaFrankfurt/AIfirstPMO.git kolibri
cd kolibri
docker compose up -d --build
open http://localhost:4000
```

That is the whole installation. It brings up the app and an S3-compatible object store for uploads,
**already wired to each other** — the bucket is created on first boot and nothing has to be
configured afterwards.

| | |
|---|---|
| App | <http://localhost:4000> |
| Object store console | <http://localhost:9001> — login is `KOLIBRI_S3_ACCESS_KEY` / `KOLIBRI_S3_SECRET_KEY`, bound to localhost |

### Claiming the instance

The first account created in the browser owns the instance. To skip that step, set the owner in
`.env` before the first start and the account exists the moment the stack is up:

```bash
cp .env.example .env
# KOLIBRI_ADMIN_EMAIL=you@example.com
# KOLIBRI_ADMIN_PASSWORD=something long
# KOLIBRI_SEED_DEMO=true      ← optional demo workspace to look around in
docker compose up -d --build
```

Either way, set `KOLIBRI_ALLOW_SIGNUP=false` afterwards and invite the rest of the team from
**Settings → Members**.

### Email

Email is **off** until `KOLIBRI_SMTP_URL` points at a relay you control — notifications live in the
in-app inbox either way. To try delivery locally, add the dev overlay, which runs a capture inbox
(Mailpit on <http://localhost:8025>) and wires the app to it:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build
```

Kolibri recognises a capture inbox and labels it as such in the log, in `/api/health` and in the
settings screen, so it can never be mistaken for real delivery.

### Variants

```bash
docker compose -f docker-compose.lite.yml up -d --build   # single container, uploads on the volume
docker compose --profile tls up -d                        # + Caddy, automatic HTTPS for KOLIBRI_DOMAIN
```

Put `COMPOSE_FILE=docker-compose.yml:docker-compose.dev.yml` in `.env` and plain `docker compose up -d`
picks up the overlay every time.

Deploying on **Coolify** or a similar PaaS? Use the Docker Compose build pack with
`docker-compose.coolify.yml` — it drops the host port mappings, fixed container names and the bundled
TLS proxy, because the platform provides all three. See
[`docs/deployment.md`](docs/deployment.md#coolify-and-other-paas).

### From source

```bash
npm install
npm run build          # bundles the web app into packages/web/dist
npm run seed           # optional demo workspace (ada@kolibri.dev / kolibri-demo)
npm start              # http://localhost:4000
```

## Features

Each line links to the long version. The manual for *using* Kolibri is
[docs.kolibri.day](https://docs.kolibri.day) and the guide inside the app; the files under `docs/`
are the manual for running and extending it.

| | |
|---|---|
| **Work tracking** | A whole task typed on one line — `Redraw the empty state !high @ada #WEB *design due:friday` — with sub-tasks, relations, priorities, estimates, labels, due dates and custom fields in nine kinds. Archiving, CSV import with a preview before anything is written, readers for Jira, Linear, Plane, OpenProject, Trello and Todoist exports, and a JSON round trip that moves a whole project to another Kolibri. [Syntax](docs/query.md) · [Import](docs/import.md) |
| **Getting it back out** | A whole workspace as one readable document — every project, the teams, the pages, the saved views, and the wiring between projects a per-project export cannot hold — or as a `.zip` with the uploaded files beside it. Tasks as CSV in the columns the importer reads back. "Download my data" for one person, with none of their secrets in it. And an import that goes into a new project or merges into one you already have. [Export](docs/export.md) |
| **Moving house** | Snapshots taken nightly, verified before the older ones are pruned, and sent where you say — an S3 bucket of their own, files included, or an email address, set up in the app with nothing mounted — and put back **from the app**, while it is running: deploy a Kolibri somewhere new, give it the same bucket (or upload the snapshot), sign in with your old password, and it *is* the old instance. Accounts, workspaces, files and settings included. It replaces the tables in one transaction rather than swapping the file, so an older snapshot still restores and what it replaces is snapshotted first. [Backups](docs/deployment.md#backups) |
| **Planning** | Cycles (sprints) for one project, a chosen set of them, or all — one fortnight several teams run together rather than a copy in each. Modules (milestones) scoped the same way, a timeline where dragging a task moves everything blocked by it — counted in working days, with an optional wait per dependency, and applied on the server too. Baselines, WIP limits, projects that nest (including **containers** that hold only other projects), teams, project templates, time tracking, per-project insights, a portfolio roadmap and a team planner where dragging a task between rows hands it over. [Insights](docs/insights.md) · [Time](docs/time.md) |
| **Rates, cost and a timesheet** | A week of logged time laid out day by day, per person or per project, and what it cost. Hourly rates are **dated rather than current** — raising one in April does not restate March, because an hour is costed at whatever was in force the day the work happened — and the most specific of them wins: this person on this project, then this person anywhere, then anybody on this project, then the workspace's own. Two kinds, what an hour costs and what it is charged at, so cost, revenue, margin and billable share are all answerable. Hours no rate covers are reported as **unrated**, never as free. Rates and every figure derived from one are owners' and admins' only — a total is a rate anybody can divide back out. [Time and rates](docs/time.md) |
| **Infrastructure and vendors** | Servers, the instances on them, SaaS subscriptions and who you buy them from — and **a landscape is a date rather than a document**: every component says when it joined and when it leaves, so "what runs today" and "what runs next March" are the same screen asked twice, and the future never goes stale. Pick two dates and get what is gone, what has arrived, and what the difference costs a year. Documented moves between one landscape and the next name what they retire and what they bring in, so progress is read from the register rather than from a status — a move claimed done with a server still running is flagged. Contracts carry a notice period, because the day you stop being able to leave is the one people miss. A component charged to a budget line puts what the register says beside what was planned. [The register](docs/infrastructure.md) |
| **Budgets** | What things cost, planned against what has actually gone. Infrastructure, investments, licences, people and the rest, each planned once — a monthly hosting bill is one line, not twelve — and **split across the projects that pay for it**, so a shared cluster charges 60% to one team and 40% to another and both figures are right. Committed spend counts as gone, because a purchase order is money you no longer have. Closing a month is one press per line — the actuals screen offers what the plan says is due, at the line's own day of the month, and refuses to offer a line twice. A forecast that takes closed months as they happened and the plan for the rest, a run-rate second opinion beside it, and scenarios that never touch the plan: slip an investment a quarter, cut a category by a third, or carry only the money somebody has signed for. Money is stored in whole minor units and one currency per budget — nothing here invents an exchange rate. Off by default; switched on per workspace. [Budgets](docs/budgets.md) |
| **Products** | What the organisation sells, and whether selling it is worth doing. A product carries its Umfang — two days, twelve months, forty hours — the capacities it can be delivered at, the capabilities it gives a customer, and the **external speakers and subcontractors** who are part of it, as people with a fee rather than as a cost line named after them. Several prices at once, and which one applies is worked out from the order size and the day: list, a volume tier, a partner price, and an internal transfer price that never counts as revenue. **A package is a product**, so every screen and every total works on it unchanged — and what it would cost bought part by part is computed beside what it actually costs, so the discount is visible and a premium is too. Costs are split by what they vary with, which is the only distinction a break-even is made of, and the break-even says when there *is no answer*: nobody has priced it, every unit loses money, or the arithmetic wants more seats than the room holds. Campaigns are a price that is different for a while, with what running it costs and what it is expected to sell, and whether one is running today is worked out from the dates rather than stored. Simulations project a product forward month by month — capacity is a ceiling rather than a suggestion, acquisition is charged in the month the customer arrives, and a subscription keeps paying and keeps churning. Retention is three fields and no customer register: what a customer is worth net of winning them, and how long until that is back. Off by default; switched on per workspace. [Products](docs/products.md) |
| **KPIs** | Numbers somebody has undertaken to watch — uptime, churn, lead time — with what they have to reach and **by which milestone**: a target hung on a milestone takes that milestone's date live, so a slipped release moves the deadline rather than turning it into a miss. Values are whole numbers at a scale you set, like money, because they get averaged and compared. "On track" means past a straight line from the baseline to the target, not near the target — and the three states a dashboard usually paints green by omission are counted as themselves: nothing measured, nothing promised, and **a reading too old to stand for today**. Off by default; switched on per workspace. [KPIs](docs/kpi.md) |
| **Decisions** | A question with options on it: one choice or several, until Friday or until somebody closes it, and a record of what the team picked once it is over. **A secret ballot is secret at the pull** rather than on the screen — nobody's device receives anybody else's vote, so the count comes off counters the write path keeps instead of out of rows a browser could read. Every share is of the *people who voted* rather than of the ticks, which is the same figure in a single-choice vote and the only readable one when several may be picked, and a tie is reported as both options because that is the moment somebody has to talk. Nothing runs when a deadline passes: a vote past it reads as **expired** rather than closed, which is a different sentence. Attach one to a task and it stays when the task goes. **Opening one tells everybody who can answer it** — once the question is actually answerable, never the author, never a guest, and never somebody who cannot see the project it was taken in. Off by default; switched on per workspace. [Decisions](docs/decisions.md) |
| **Meetings** | A time, the people expected, and an agenda **everybody in the workspace can add topics to**, each with an optional description, the projects it is about and the people responsible for it. **The notes in a topic are written together** — the same text CRDT the pages use, so two people typing at once both keep their sentences, and everybody else sees who is writing. Tasks are filed straight from a topic and remember the meeting they came from; what was not discussed is carried to the next meeting in one click, and pressing it twice does not carry anything twice; the minutes are filed as a page and rewritten in place, naming only what everybody who reads the wiki may see. For members — a guest's device never receives an agenda. Off by default; switched on per workspace. [Meetings](docs/meetings.md) |
| **Incidents** | What stopped working, numbered `INC-1`, `INC-2` … by the server and never reused. A summary, a description, **impact × urgency suggesting a priority** (P1–P4, ServiceNow's matrix, overridable), a category, the **affected applications from a workspace's own list**, an **incident manager** and responders, three times kept apart — impact started, detected, impact ended — and a **financial impact** that is *not costed* rather than zero when nobody put a figure on it. **The timeline writes itself**: moving the status, the priority or the manager adds a line, beside the updates and working notes people post; a line can be backdated so a timeline can be put together afterwards. Resolving stamps the time and asks how it ended; the root cause, the follow-up tasks and the linked runbooks and knowledge-base pages hang off the record, and **the post-incident review is filed as a page** with everything the record knows already in it. **Active incidents are on everybody's start page.** A P1 or a major incident tells every member once; being made manager or responder tells you. For members — a guest's device never receives an incident. Off by default; switched on per workspace. [Incidents](docs/incidents.md) |
| **Connected mailboxes** | Shared inboxes — `support@`, `info@`, `admin@` — connected once and searchable from one place *and from an assistant*, which is the query a mail client cannot run because it is pointed at one account at a time. **Read-only by construction, not by promise**: the IMAP session selects with `EXAMINE`, so the server itself refuses to mark, move or delete anything. Words match subjects, bodies and **attachment names**, in a small German-and-English dialect — `von:stripe seit:2024-01 rechnung`. A document hunt ranks messages by how likely each is to carry an invoice, a receipt or a statement and returns **the evidence rather than only a score**, because what counts as tax-relevant is a judgement about a business and a filter that quietly drops an invoice is worse than none. Numbers over the whole estate of inboxes: volume by mailbox and month, top senders and domains, reply times — each carrying the window the copy actually covers. Per mailbox, either the whole workspace or exactly the people named, where an **empty list means nobody** rather than everybody. Sign in with a password, or with **OAuth** where an app password is awkward or forbidden by policy — Google and Microsoft 365, the token refreshed on its own and stored where the password would have been. Found by the one search box over everything too, by registering as a corpus rather than by the kernel learning what a mailbox is. The credential is not on the row and never on the wire. Off by default; switched on per workspace. [Mailboxes](docs/mail.md) |
| **Views** | List, Kanban, sortable table and calendar; group by state, assignee, cycle, project or a custom field, where dropping a card writes the answer. Filter with the menus or **as text** — `assignee = me AND priority in (urgent, high) AND state != Done` — which prints back from whatever the menus did. Select several tasks and change them together. Save, pin and share a view. [Filter language](docs/query.md) |
| **Pages** | A nested markdown wiki two people can edit at once: bodies are text CRDTs, so both sets of changes survive. Drag a page onto another to nest it or between two to reorder — or move it up, down, in and out from the keyboard. History is one list: the text revisions you can compare and restore, interleaved with the renames, moves and visibility changes around them. Cover images, templates, labels, watching, per-page visibility, read-only share links, drag & drop images, export as a markdown bundle or PDF, and inline comments that survive the text being edited around them. Archiving a page puts it in an archive you can open and restore from, rather than losing it. Once a wiki has spaces it opens as a library — spaces, what is in the chosen one filtered by labels named `Group: Value`, and the chosen page's card — and a page can read its sub-pages as chapters of itself. Every file in the workspace is on one screen, a file can be an entry of the wiki on its own page, a page found by title says where it hangs, and the public knowledge base says how often each page carried a support answer and what visitors asked that none answered. |
| **Chat** | Channels and direct messages made of the same synced rows as everything else, so a message sends from a train and arrives when the tunnel ends — no socket to reconnect. Private channels with their own membership rules, pasted screenshots, reactions, replies, per-conversation mention settings, and presence held in memory rather than in a row. [Details](docs/chat.md) |
| **Offline & sync** | A full IndexedDB mirror, an outbox with retry, and hybrid-logical-clock last-writer-wins **per field**, so two people editing one task offline both keep their change. Deletes are tombstones and can be restored. Installable PWA. [Protocol](docs/sync.md) |
| **On a phone** | The same bundle inside a Capacitor shell, for the App Store and Google Play — one client, so a screen fixed once is fixed in three places. A packaged app loads from its own origin rather than the server's, so it asks once which Kolibri it belongs to and carries a bearer token instead of a cookie; a browser keeps its `HttpOnly` cookie and is never asked. Notifications reach the phone through a relay that is told a phone's token and a language, and never what happened. [Building one](docs/mobile.md) |
| **Automation** | Rules that say *when*, *only if* and *then*: move a task on, put somebody on it, tell the reviewer after three days. The same steps behind a button a workspace builds itself, task templates, and repeating tasks. People are named by what they are (the lead, whoever is on it, a team), so a rule keeps meaning the right ones. Try a rule on a task before it runs, read in its log why it did nothing, and bring back what it said before. An assistant can draft one, and a person switches it on. [Details](docs/automation.md) |
| **Notifications** | In-app inbox; optional email batched into one message per person, with digests, reminders, per-user preferences, signed one-click unsubscribe, retry on failure and automatic suppression of hard bounces; native push sent with no payload; and Telegram, where each person connects their own chat and nothing ever learns a phone number. [Details](docs/notifications.md) |
| **Collaboration** | Comments with markdown, attachments and reactions on tasks *and* pages; `@mentions` with autocomplete; following; a per-task activity trail; invite links; roles (owner / admin / member / guest); private projects. One markdown dialect across every box you can write in, escaped before anything is rendered rather than sanitised afterwards. [Syntax](docs/markdown.md) |
| **Intake** | A link that is a form, for people who have no account and should not need one — no session, no script, works on any phone. What arrives waits in a queue and becomes a task only when somebody accepts it. |
| **Support chat** | Chat widgets for other websites — one per audience, each on its own sites — answered live from an inbox here. A widget for signed-in customers believes only a token the host site signed on its own server; one for anyone takes a name and an email as typed and says so. The button makes no request until somebody clicks it; an answer nobody read in the window follows the visitor by email; a conversation becomes a task with its transcript. An optional AI assistant drafts replies or answers first from pages in the public knowledge base — and, for a signed-in visitor, from the facts the host's token carries about them — says it is an AI, and hands over when unsure. Off by default; switched on per workspace. [Support](docs/support.md) |
| **Search** | One box that takes ordinary words: instant matches from the local copy, then SQLite FTS5 full text across tasks, pages, comments, projects, cycles and chat messages. `@` offers the people, `#` the labels and `+` the projects, so narrowing a search is picked from a list rather than remembered as syntax — and a name nobody has stays prose and is searched for as text. A private conversation is checked against its membership before the page of results is trimmed, so it cannot even push a readable hit off the end. |
| **Files** | Content-addressed uploads with de-duplication, client-side image downscaling and offline caching; on the data volume by default, or in any S3-compatible bucket (MinIO, Ceph, R2, AWS) with pre-signed downloads. [Storage](docs/storage.md) |
| **The vault** | Credentials kept somewhere better than a page: per person or per workspace, sealed with a key that lives beside the database rather than in it. A copied database, a backup, a workspace export, a synced device and an over-broad API token all come away with labels and no values — the value leaves the server through exactly one route, which writes an audit row naming who read what. A rotation cadence per secret, and the list says which have gone stale. An assistant gets the labels and never a value. The operator of your own server can read everything, which is what self-hosting means and is said on the screen too. [The vault](docs/secrets.md) |
| **Calendar** | A subscribable `.ics` link per person or per saved view — Google, Apple, Outlook, Thunderbird, DAVx5. The link does not exist until you ask for it, and one button makes every copy of the old one stop working. [Details](docs/calendar.md) |
| **Integration** | A REST API for every entity, scoped API tokens, signed outgoing webhooks with a delivery log, retries and a replay button (Slack and Discord shapes too) and incoming ones that link a commit to the task it names or set off a rule for a merged pull request, an alert or any other call, plus an MCP server over HTTP and stdio with 179 tools, 6 prompts and page resources. [API](docs/api.md) · [OpenAPI](docs/openapi.json) · [MCP](docs/mcp.md) · [n8n](docs/n8n.md) |
| **Spec reviews** | Optional, manual and off by default: a button (*Check ticket clarity*) asks a model to read a task back and suggest clearer wording, with the replacement already written and applied only by a click; hides automatically once a task enters Testing or Done. Anthropic, Gemini or OpenRouter, chosen by an environment variable. [What leaves the instance](docs/ai.md) |
| **Testing management** | A dedicated `/testing` queue and focused QA/UAT runner where both technical QA and business reviewers read plain-language testing briefs (generated via MCP coding agents, AI auto-drafting on entering a Testing column, or manual edits), check off test steps, inspect linked GitHub PR/CI/preview links, coordinate feedback review tickets, and record **Approve & Done** or **Report issue** verdicts (including screenshots sent back from `@kolibri-day/feedback`). Off by default; switched on per workspace. [Testing](docs/testing.md) |
| **Languages** | English, German and French throughout — interface, notifications and emails, each in the recipient's own language. French is machine-written and says so under the language picker, because an unchecked translation is worth having and worth admitting to. [Adding one](docs/i18n.md) |
| **Learning it** | A first-run tour that sets the instance up as it goes, a checklist ticked from your actual data, and a guide with animated, narrated diagrams of each area. A screen with nothing on it yet links to the card explaining what goes there. Press `?`. |
| **Deployment** | One command brings up app and object store, self-configuring: bucket created on boot, owner account and demo data from the environment, optional automatic HTTPS, and a dev overlay with a mail capture inbox. [TLS, backups, upgrades](docs/deployment.md) |
| **Configuring it afterwards** | The relay, the Telegram bot token and the model key are settable in *Settings → Server* as well as in the environment — by the account that holds the instance, with a button beside each that actually tries it: a message through the relay, `getMe` against the token, one question to the model. What is typed there wins over what the container was started with, says so on screen, takes effect without a restart, and clearing a field hands the setting back. Secrets are sealed with a key that lives beside the database rather than in it. [Running it](docs/deployment.md) |
| **Hardening** | Rate limits on sign-in, registration and invite lookup, per account as well as per address. A CSP with no inline script, two-factor authentication with recovery codes, a revocable device list, OpenID Connect SSO with roles mapped from directory groups, per-column rules for who may move work where, and a workspace audit log. [Threat model](docs/security.md) |

## Connect an assistant (MCP)

Create a token under **Settings → API & MCP**, then point a client at the instance. Anything that
speaks streamable HTTP needs nothing installed — the tools are in the server:

```bash
claude mcp add --transport http kolibri https://kolibri.example.com/mcp \
  --header "Authorization: Bearer kol_…"
```

A client that only speaks stdio runs the bridge in `packages/mcp`, which pipes JSON-RPC to that same
endpoint. And **Claude on the web** takes neither: add the instance URL as a custom connector and
sign in when it asks — the instance is an OAuth authorization server for exactly that case, and what
it grants is an ordinary token you can revoke in Settings.

A read-only token (`scopes: "read"`) is refused for every write tool, so you can hand an assistant a
view of the backlog without handing it a pen.

**179 tools**, in these groups:

| | |
|---|---|
| Workspace | `list_workspaces`, `list_projects`, `create_project`, `update_project`, `list_members`, `search` |
| Tasks | `list_tasks`, `get_task`, `create_task`, `create_tasks_batch`, `update_task`, `delete_task`, `comment_task`, `create_task_relation`, `my_work` |
| Attachments | `upload_attachment`, `list_attachments`, `get_attachment`, `delete_attachment` |
| Planning | `list_cycles`, `create_cycle`, `update_cycle`, `delete_cycle`, `list_modules`, `create_module`, `update_module`, `delete_module`, `log_time`, `list_time`, `list_templates`, `apply_template` |
| Rules *(drafted, never switched on)* | `list_rules`, `get_rule`, `rule_vocabulary`, `draft_rule`, `test_rule`, `update_rule`, `press_button` |
| Configuration | `list_states`, `create_state`, `update_state`, `list_labels`, `create_label`, `update_label` |
| Pages | `list_pages`, `get_page`, `create_page`, `update_page`, `list_page_statuses`, `list_page_types`, `list_page_versions`, `save_page_version`, `new_series_entry`, `list_page_templates`, `create_page_from_template`, `comment_page`, `list_page_comments`, `suggest_page_edit`, `resolve_comment`, `assigned_lines`, `assign_lines` |
| Canvas | `get_artboard`, `add_artboard`, `update_artboard`, `delete_artboard` |
| KPIs | `list_kpis`, `kpi_status`, `create_kpi`, `record_measurement`, `set_kpi_target` |
| Decisions | `list_decisions`, `decision_result`, `create_decision`, `cast_vote`, `close_decision` |
| Meetings | `list_meetings`, `get_meeting`, `create_meeting`, `update_meeting`, `add_agenda_item`, `update_agenda_item`, `create_task_from_agenda_item`, `carry_over_agenda`, `file_meeting_minutes` |
| Incidents | `list_incidents`, `get_incident`, `create_incident`, `update_incident`, `add_incident_update`, `resolve_incident`, `link_to_incident`, `create_incident_follow_up`, `write_incident_review`, `incident_report`, `list_applications`, `create_application` |
| Budgets | `list_budgets`, `budget_status`, `create_budget`, `add_budget_line`, `record_spend`, `confirm_planned`, `project_costs` |
| Rates and cost | `list_rates`, `set_rate`, `time_cost`, `utilisation` |
| Infrastructure | `list_components`, `landscape`, `record_component`, `plan_move`, `list_moves`, `list_vendors` |
| Support | `list_conversations`, `get_conversation`, `reply_to_conversation`, `update_conversation`, `create_task_from_conversation`, `list_widgets`, `update_widget`, `try_assistant` |
| Mail *(read-only but two)* | `list_mailboxes`, `search_mail`, `get_mail`, `mail_thread`, `find_documents`, `list_mail_attachments`, `mail_stats`, `sync_mailbox`, `file_mail_as_task` |
| Testing | `list_testing_queue`, `get_test_brief`, `upsert_test_brief`, `list_test_runs`, `record_test_run` |
| Reports *(read-only)* | `project_status`, `changes_since`, `deadlines_at_risk`, `workload`, `blocked_tasks`, `stale_tasks`, `cycle_review`, `prepare_meeting` |
| Vault *(read-only)* | `list_secrets` — labels only: what exists, who each is for, what is overdue. Never a value |

The six reports answer for the **whole workspace** unless narrowed to a project, because who is
overloaded is a question about a person and a person works in several. Each answers with a *reason*
rather than a list: "overdue" is a fact anybody can compute, and "due Thursday, still in Backlog,
nobody on it" is the sentence somebody acts on.

`prepare_meeting` is those six as one agenda, in the order a meeting runs — it calls the other
tools rather than repeating their queries, so a number in the agenda is the number the tool gives.

Every budget figure a tool returns comes out of the same `rollUp` the dashboard draws with, and
comes back twice — `variance` in minor units to compute with, `variance_text` already formatted to
quote — because a model asked for a figure will otherwise pick whichever it sees first, and one of
the two readings is out by a factor of a hundred. `project_costs` runs the other way: not what a
budget totals, but what lands on one project out of every budget that charges it.

**7 prompts**: `weekly_review`, `meeting_notes`, `standup`, `sprint_planning`, `triage` — the list a
client offers under "add from Kolibri", which is not the tool list. Every tool, prompt and resource
with examples: [`docs/mcp.md`](docs/mcp.md).

## How offline sync works

```
 browser                                  server
┌──────────────────────────┐             ┌───────────────────────────────┐
│ UI reads from IndexedDB  │             │ SQLite, one row per entity    │
│           ▲              │  POST push  │ + per-field HLC stamps        │
│  writes ──┼──► outbox ───┼────────────►│ last-writer-wins per field    │
│           │              │             │ + monotonic `seq` counter     │
│  applyChanges ◄──────────┼─ GET pull ──┤ "everything after seq N"      │
│           ▲              │             │                               │
│           └──── SSE ─────┼─────────────┤ "workspace moved to seq N"    │
└──────────────────────────┘             └───────────────────────────────┘
```

Each mutation carries a hybrid logical clock stamp and a client-generated id. The server keeps a
stamp **per field**, so two people editing the same task offline — one the title, one the priority —
both keep their change instead of one silently winning. Replayed pushes are ignored by mutation id,
so a flaky connection cannot duplicate a task. Details and trade-offs:
[`docs/sync.md`](docs/sync.md).

## Documentation

**Using it** — the guide inside the app (press `?`) is the manual, and
**[docs.kolibri.day](https://docs.kolibri.day)** is the same manual as a website, written out at
length. Source in [`sites/docs`](sites/docs).

**Running it**

| | |
|---|---|
| [`deployment.md`](docs/deployment.md) | TLS, backups, upgrades, environment variables |
| [`storage.md`](docs/storage.md) | Disk vs. S3/MinIO, pre-signed downloads, migrating |
| [`security.md`](docs/security.md) | The threat model, what is checked and where, what has been reviewed and what has not |
| [`notifications.md`](docs/notifications.md) | In-app, email, Web Push and Telegram delivery, batching, mentions |
| [`i18n.md`](docs/i18n.md) | How a language is picked, and how to add one |
| [`import.md`](docs/import.md) | Bringing a backlog in from a CSV or another tool's export, and what it does with a row it cannot read |
| [`export.md`](docs/export.md) | Taking a workspace, a project or your own data out — and the difference between an export and a backup |
| [`ai.md`](docs/ai.md) | The optional task review: what leaves the instance, the two switches, and the one function that trusts a model |

**Building on it**

| | |
|---|---|
| [`architecture.md`](docs/architecture.md) | How the pieces fit together, including [why there is no Redis or Postgres](docs/architecture.md#why-no-redis-or-postgres--and-why-s3-and-email-are-optional) |
| [`modules.md`](docs/modules.md) | Where one capability lives, the kernel/capability/adapter rings, and the seven rules `npm run check:modules` enforces |
| [`sync.md`](docs/sync.md) | The offline protocol, conflict rules and failure modes |
| [`mobile.md`](docs/mobile.md) | The iOS and Android shells: building one, why the app asks for a server address, and what is not done |
| [`api.md`](docs/api.md) | REST endpoints, auth, uploads |
| [`openapi.json`](docs/openapi.json) | the same surface for a machine — generated, and served by every instance at `/openapi.json` |
| [`mcp.md`](docs/mcp.md) | Every tool, prompt and resource with examples |
| [`query.md`](docs/query.md) | The two small languages: a task on one line, and a filter as text |
| [`markdown.md`](docs/markdown.md) | The one dialect every box that takes writing accepts, what it deliberately leaves out, and why there is no sanitiser |
| [`automation.md`](docs/automation.md) | Rules, buttons and templates: what one can say, why rules may move tasks, who may do what, and why one did nothing |
| [`chat.md`](docs/chat.md) | Channels and direct messages, why a direct conversation has no id of its own, and what is deliberately not in it |
| [`time.md`](docs/time.md) | Logging time, what a running timer actually is, hourly rates and why they are dated, and who can see money |
| [`infrastructure.md`](docs/infrastructure.md) | The estate, why a landscape is a date rather than a document, and how a move is checked against the register |
| [`kpi.md`](docs/kpi.md) | Numbers you have undertaken to watch: the one rule behind "on track", why staleness is a state of its own, and what a target due by a milestone does when the milestone moves |
| [`decisions.md`](docs/decisions.md) | A question with options on it: why a secret ballot is a clause in the sync filter rather than a hidden column, why the share is of the people rather than of the ticks, and why nothing runs when a deadline passes |
| [`meetings.md`](docs/meetings.md) | An agenda everybody adds to: why the notes are a CRDT and the title is not, why a meeting is for members rather than scoped by project, how carrying topics forward stays idempotent, and what the minutes leave out |
| [`incidents.md`](docs/incidents.md) | Something that stopped working: why the number is the server's, why priority is suggested rather than computed, why three times and not one, why the timeline writes itself, why an unpriced incident is not a free one, and who is told |
| [`mail.md`](docs/mail.md) | Connected inboxes: what is copied and what is not, why read-only is a property of the session rather than a rule, the one place an empty member list means nobody, and how the document hunt ranks without deciding |
| [`budgets.md`](docs/budgets.md) | Planned against actual money, why an amount is an integer, how a cost is split across projects, and the one rule the forecast follows |
| [`products.md`](docs/products.md) | What is sold: why a package is a product, which of several prices applies, the three ways a break-even has no answer, and what retention is honestly claiming |
| [`calendar.md`](docs/calendar.md) | The `.ics` feed, what a subscription is worth, and why the URL is a password |
| [`insights.md`](docs/insights.md) | Throughput, burn-up and cycle time, and the rules the charts follow |
| [`testing.md`](docs/testing.md) | The QA/UAT testing queue, plain-language testing briefs, feedback ticket coordination, GitHub webhooks and preview widget capture |
| [`design.md`](docs/design.md) | The tokens, the type scale, the ten rules that are not about looks, and the order to port a screen in |

**Where it stands**

| | |
|---|---|
| [`TODO.md`](TODO.md) | What is missing, what is unverified, what was deferred on purpose |
| [`comparison.md`](docs/comparison.md) | An honest gap analysis against Jira, Confluence, Plane, Vikunja and OpenProject, and the order those gaps are worth closing in |

## Development

Run the API and the Vite dev server side by side:

```bash
npm run dev:server     # :4000
npm run dev:web        # :5173, proxies /api to :4000
```

### Tests

```bash
npm test              # API, sync merge, permissions, uploads, injection, MCP, SMTP, S3, translations
npm run typecheck     # every package, plus the client test project
npm run check:compose # every setting the server reads is reachable from a deployment
npm run check:tokens  # every font size, radius and shadow in the client is a step of the scale
```

The mail tests run against a real SMTP server implemented in the test, and the storage tests against
a fake S3 that verifies the request signature — so both protocols are exercised, not mocked.
`check:compose` catches the failure no compiler can: a variable documented in `.env.example` that no
compose file passes into the container, which is silent in the worst way — the feature simply stays
off and nothing reports an error.

### In a real browser

A walkthrough, and four checks that measure the interface rather than asserting about the source —
because "it has an `aria-label` somewhere" and "the grey is fine" are both claims that have been
wrong here. Each needs Playwright and a seeded instance on `KOLIBRI_URL` (default
`http://localhost:4400`):

```bash
node scripts/smoke.mjs                    # walkthrough incl. mobile + offline
KOLIBRI_LOCALE=de node scripts/smoke.mjs  # the same walk through the German interface
KOLIBRI_LOCALE=fr node scripts/smoke.mjs  # and the French one

npm run check:openapi     # docs/openapi.json, against the registry and every route file
npm run check:css         # every class the source uses is actually defined — no build needed
npm run check:responsive  # 58 screens, 340px to 1600px in 20px steps, looking for overflow
npm run check:contrast    # WCAG ratios for every element that renders text, light and dark
npm run check:a11y        # names, keyboard reach, focus rings, landmarks, 24px targets
npm run check:packaged    # the iOS/Android way in: bundle on its own origin, server elsewhere
npm run test:checks       # the checks above, against a broken copy of the tree
```

They are not decoration. `check:contrast` found twenty unreadable places on its first run,
`check:responsive` found a layout that came apart between 880 and 940 pixels, and `check:a11y` found
forty-four problems including the checkbox in front of every task.

The two websites carry the same questions in one script, because the same claims were wrong there
too — it found a `git clone` line holding a column open at 562px inside a 300px phone:

```bash
node sites/check.mjs sites/docs/dist                         # links
node sites/check.mjs sites/docs/dist http://127.0.0.1:4300   # + widths and contrast
node sites/check-redirects.mjs                               # nginx, behind a proxy
```

The last one is separate because it is the one thing the others cannot see: they run against
`serve`, and what is deployed is nginx. A 301 that names the container's own port sends every
visitor who omits a trailing slash to an address nothing answers on.

Everything above runs in [CI](.github/workflows/ci.yml) on every pull request, along with a job that
brings up the full Docker stack and checks that it provisions itself.

## Project layout

```
packages/
  shared/   types, entity registry, hybrid logical clock, fractional indexing
  server/   HTTP API, sync engine, MCP server, SQLite schema — zero runtime dependencies
  web/      React PWA: local store, sync engine, views, editor
  mcp/      stdio ⇄ HTTP bridge for MCP clients that cannot speak HTTP
sites/
  docs/     docs.kolibri.day — the manual for using Kolibri (Astro + Starlight)
  demo/     demo.kolibri.day — the page in front of the live demo (Astro)
```

`sites/*` are deliberately **not** npm workspaces of this project. They carry their own
`package.json` and lockfile, so `npm ci` at the root still installs only what the app needs and
neither the test job nor a contributor's first clone pays for a documentation toolchain. Both are
built and served by one `sites/Dockerfile`; see
[`docs/deployment.md`](docs/deployment.md#the-two-websites-and-the-public-demo).

## Contributing

Issues and pull requests are welcome.

- Run `npm test && npm run typecheck` before opening one.
- If the change touches the interface, run the browser checks above as well — CI runs them, and they
  fail on things a unit test cannot see.
- The server has **zero runtime dependencies** and the client keeps them few on purpose. Please keep
  new ones to a minimum and say in the pull request why one is needed.
- [`TODO.md`](TODO.md) and [`docs/comparison.md`](docs/comparison.md) are the honest list of what is
  missing; both are good places to find something worth doing.

## Security

The threat model, what is checked and where, and what has *not* been reviewed are written down in
[`docs/security.md`](docs/security.md). Please report a vulnerability privately through
[GitHub's advisory form](https://github.com/LucaFrankfurt/AIfirstPMO/security/advisories/new) rather
than in a public issue.

## Licence

MIT — see [LICENSE](LICENSE).

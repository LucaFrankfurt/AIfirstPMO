# MCP server

Kolibri implements the [Model Context Protocol](https://modelcontextprotocol.io) so an assistant can
work the board the way a teammate would: read the backlog, file issues, move them, comment, write
pages. It is a first-class client, not a scraping target.

Protocol version `2025-06-18`. Two transports and two ways to sign in, one implementation:

- **Streamable HTTP** — `POST /mcp` with `Authorization: Bearer kol_…`
- **stdio** — `packages/mcp`, a small bridge that pipes JSON-RPC to that same endpoint

Authentication is an API token in a header, or OAuth for clients that cannot hold one — which is
what Claude on the web needs. See [Signing in](#signing-in-for-clients-that-cannot-hold-a-header).

## Setup

1. **Settings → API & MCP → Create token.** Pin it to a workspace so tools do not need a
   `workspace_id` argument — a pin is only the default, so tick *confined* as well if the token must
   not reach the account's other workspaces. Use scope `read` for an assistant that should only look.
2. Point your client at the instance. Which of the two transports you want depends only on what the
   client speaks — the tools are the same either way, because they are the same implementation.

**A client that speaks HTTP** needs nothing installed. Claude Code, for example:

```bash
claude mcp add --transport http kolibri https://kolibri.example.com/mcp \
  --header "Authorization: Bearer kol_…"
```

**A client that only speaks stdio** runs the bridge, which pipes JSON-RPC to that same endpoint:

```jsonc
{
  "mcpServers": {
    "kolibri": {
      "command": "node",
      "args": ["/path/to/kolibri/packages/mcp/src/index.ts"],
      "env": {
        "KOLIBRI_URL": "https://kolibri.example.com",
        "KOLIBRI_TOKEN": "kol_…"
      }
    }
  }
}
```

A path into a checkout, and not `npx @kolibri/mcp`, because **the bridge is not published to npm
yet** — this said otherwise for a while and the instruction simply failed with a 404. It needs Node
22.18 or newer, which is what runs the server too; nothing is built or installed.

**Claude on the web** takes neither: a connector added at claude.ai has nowhere to put a header and
signs in instead. Paste the instance URL — `https://kolibri.example.com` — as a custom connector and
press Connect. See the next section for what happens then.

## Signing in, for clients that cannot hold a header

A token in a header is the whole story for Claude Code, an editor, a script. It is no story at all
for a connector on the web, which has one text box for a URL and no way to carry a secret. So the
instance is an OAuth 2.1 authorization server as well as a resource server, and everything the
client needs has to be reachable from that one URL.

| | |
|---|---|
| `GET /.well-known/oauth-protected-resource` | what guards `/mcp`, and which server authorises it |
| `GET /.well-known/oauth-authorization-server` | where to send somebody, and where to redeem the code |
| `POST /oauth/register` | a client registers itself (RFC 7591) |
| `GET`/`POST /oauth/authorize` | the consent screen, and the decision |
| `POST /oauth/token` | code → token, and refresh → token |
| `POST /oauth/revoke` | give one back |

A `401` from `/mcp` carries `WWW-Authenticate: Bearer resource_metadata="…"`, so a client that
arrives with nothing still finds the first of those.

Four things are worth stating plainly, because each is a decision rather than an implementation
detail:

- **Registration is open, and grants nothing.** A remote assistant cannot exist here before somebody
  pastes the URL into it, and there is no admin standing by to approve an app nobody has heard of.
  Registering yields a name and a set of redirect URIs. What grants access is a person signing in
  and pressing Allow.
- **PKCE with S256, or nothing.** These clients are public and cannot keep a secret, so the proof
  that whoever redeems a code is whoever asked for it is the verifier. `plain` is not offered.
- **A code is single use and lives for a minute.** It travels through a browser redirect, which
  means through an address bar and a history. Redeeming it — successfully or not — burns it.
- **A refresh token rotates.** Using one revokes it and issues the next, so a leaked copy is worth
  one race and then nothing. **Google is the one exception**: its connected apps, Gemini among them,
  ask for "the exact same Refresh Token" back, because an answer lost on the way would otherwise end
  the connection for good. A client that registered one of Google's callback hosts therefore keeps
  its refresh token until somebody presses Revoke, and only the access token changes.

What comes out is an **ordinary API token**. It appears in *Settings → API & MCP* beside the
hand-made ones with the connector's name on it, and the same Revoke button stops it. One place to
look, one thing to press.

The consent screen is server-rendered rather than part of the app, because it has to work inside a
popup the client opened, with no router in the way. It names the client, names the account, says
whether write access was asked for, and lets somebody pick which workspace — the granted token is
**confined** to it, and its refreshes are too: every other workspace answers as though the account
were not in it, even one the account is a member of.

One detail that cost an afternoon, twice, and is worth remembering: the instance sends
`form-action 'self'` on every response, and Chrome applies that to **every redirect** that follows a
form, not just to where it posts. The consent page therefore carries no `form-action`; the rest of
the policy stays. It used to name the origin of the client's registered redirect URI, which is
enough for a callback that answers by itself, as Claude's does. Google's for Gemini,
`oauth-redirect.googleusercontent.com`, is a relay, and a callback that forwards the browser to
another origin is refused at that second hop: the log showed `POST /oauth/authorize → 302` for every press of Allow, the
page did not move, and no `POST /oauth/token` ever followed. No server-side test can see that, which
is why the walkthrough presses the button in a real browser, once for each kind of callback.

What decides who may receive a code is the redirect URI, compared whole against what the client
registered. That is unchanged.

Verify from a shell:

```bash
curl -s -X POST $URL/mcp -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | jq '.result.tools[].name'
```

### The address in the metadata has to be the address you typed

Every value in both discovery documents comes from one place, and `issuer` is checked by the client
against the URL it fetched the document from — RFC 8414 §3.3 makes that a MUST. A mismatch is a hard
refusal, and it happens before any request the server could log.

That is what a proxy forwarding the host but not the scheme produces: `http://your-real-domain` as
the issuer of a document served over https. The symptom is precise and misleading — a connector
reads all three documents, gets `200` for each, never calls the registration endpoint, and reports
*"registration failed"*.

Set **`KOLIBRI_PUBLIC_URL`** and the question does not arise. Without it the scheme is inferred:
`x-forwarded-proto`, then the socket, then a guess — a bare hostname reached this process through
something that terminated TLS, while a host carrying a port is somebody's laptop.

```bash
curl -s https://your-host/.well-known/oauth-authorization-server | jq '.issuer, .registration_endpoint'
```

Both must start with the `https://your-host` you typed. If either says `http://`, that is the bug,
and no amount of work on the endpoints behind them will help.

### Registration is not a login

`POST /oauth/register` is dynamic client registration (RFC 7591) — anyone may call it, which is the
point: it is how a connector added at claude.ai gets a `client_id` from nothing but a URL.

It used to be rate-limited like a sign-up form: five per two minutes, per address, with a refused
attempt costing a token of its own. Both halves were wrong here, and together they made the
connector unusable:

- **Claude on the web registers a fresh client for every connection** — its own dialog says so — and
  every one of those arrives from a handful of shared egress addresses. Five per two minutes is not
  a safeguard for an instance, it is a queue that the fourth person never gets out of.
- **A refusal that costs a token is right for a password form** and wrong for a program that is
  merely being paced. Told to wait 120 seconds, a client waits, retries, is refused again and now
  owes more than before. With a burst of five that turns a two-minute pause into twenty — so trying
  again, which is the obvious thing to do, was the one thing that made it worse.

The endpoint now allows 30 in a burst and one every 10 seconds, and a refusal costs nothing: the
`Retry-After` it sends is the truth.

What bounds registration instead is **rows, not requests**. A registration that was never used to
get a token is worth nothing to anybody, so only the newest 200 of those are kept and the rest are
dropped oldest-first on the next registration. A client that has actually signed somebody in is
never pruned, however old it is.

The response hands back **the client's registered metadata**, not just an id — RFC 7591 §3.2.1 asks
for it, and the reason it matters is `scope`. A client that asks for a scope and is told nothing
about scope has not been told yes, and a strict one reads the silence as a refusal. Values this
server substitutes rather than accepts (`scope`, `token_endpoint_auth_method`, the grant types) come
back as what was registered, so the client can see which of the two happened. The descriptive fields
— `client_uri`, `logo_uri`, `policy_uri`, `tos_uri`, `software_id` — are echoed exactly; they are
how a client names itself on the consent screen and mean nothing else here.

Errors carry RFC 7591's own codes — `invalid_redirect_uri` rather than a generic one — so a client
can say which field it got wrong instead of reporting *"registration failed"*.

### When a connector fails and the client is on somebody else's servers

`/oauth/*`, `/mcp` and the `.well-known` documents each log a line — method, path, status, user
agent. Nothing else does: those are the only paths quiet enough for it, and they are the only ones
whose failures nobody can watch from outside.

```
INFO  POST /oauth/register → 201  (Claude-User/1.0)
WARN  POST /oauth/register → 400  (Claude-User/1.0)
```

That answers the first question, which is not *why* it failed but **whether the request arrived at
all**. A connector that reports "registration failed" with nothing in the log never reached this
server, and the fault is in the metadata it read or the network in front — not in this endpoint.

```bash
curl -s -X POST $URL/oauth/register -H 'content-type: application/json' \
  -d '{"client_name":"probe","redirect_uris":["https://example.com/cb"]}' | jq .client_id
```

### The half of the transport that is not a POST

Every answer this server gives is the response to a POST. It keeps no session and has nothing to
push, so the two other verbs the transport defines both answer **405 with `Allow: POST`**:

| | |
|---|---|
| `GET /mcp` with `Accept: text/event-stream` | the optional server-to-client stream, which this server does not open |
| `DELETE /mcp` | session teardown, for a transport with no sessions |

That is the transport's own answer for a stateless server, and getting it wrong is subtle in a way
worth writing down. This endpoint used to answer that GET with `200` and a JSON description of
itself. **Claude Code worked and Claude on the web did not**: Code never opens the stream, the web
client does, and what it got was a document that ended at its content length — a stream that closed
the moment it opened, reported as *"your connection was interrupted"*. Everything else about the
connector — discovery, OAuth, the token — was fine, which is what made it hard to see.

A plain `GET /mcp` with no `Accept: text/event-stream` still answers `200` with the protocol
version, the transport and the tool list. That is for people and scripts, and it is a more useful
reply than a 405 to someone typing the URL.

The auth check runs **before** the 405. An unauthenticated probe must still receive the `401` that
carries `WWW-Authenticate`, because that header is the whole of how a connector added at claude.ai
finds the sign-in from nothing but a URL — answering 405 first would hide it.

```bash
curl -is $URL/mcp -H "Authorization: Bearer $TOKEN" -H 'Accept: text/event-stream' | head -2
# HTTP/1.1 405 Method Not Allowed
# allow: POST
```

### A tool added by an upgrade needs the client to reconnect

The same statelessness has one consequence a person meets rather than a program, and it is worth
knowing before it costs an afternoon. `initialize` declares `tools.listChanged: false`, which is
honest: that flag promises to *send* `notifications/tools/list_changed`, sending anything unprompted
needs the server-to-client stream, and this server does not open one.

So **a client fetches the tool list once, when it connects, and keeps it.** Upgrade the server, and
a client that was already connected goes on offering exactly the tools it learned about — a tool
added by the upgrade is simply not there, on a server that has had it since the deploy. Nothing is
broken and nothing says anything; the tools that were already there keep working, which is what
makes it confusing.

Reconnecting is the whole remedy: a new session, or disconnecting and re-adding the connector.
`GET /mcp` answers with the names the server really has, so the question can be settled rather than
guessed at:

```bash
curl -s $URL/mcp -H "Authorization: Bearer $TOKEN" | jq -r '.tools[]' | grep get_attachment
```

**An argument added by an upgrade arrives as text.** The same holds for an argument a tool gained:
the client never learnt its type, so it sends the value it is given as a string. Measured on 12
December 2026: a session connected before `update_widget` took `terms` sent `{"de": {...}}` as text
and was refused — "`terms` must be an object, not a string" — and was refused again after the
connector had been removed and added back, because the running session kept the list it started
with. So the server reads such text as the type the schema wants before it checks the arguments
(`readTextAsTyped`): JSON for an object or a list, a plain number for a number, `true` or `false`
for a yes or no — only where the schema does not take text itself, and only text that is that
type whole. Anything else is refused as before: `kinds: "task"` is still not a list, and
`archived: "no"` is still not a yes or a no.

Two things keep this small. The list is fixed at build time — it changes when somebody deploys and
never on its own — and re-fetching `tools/list` on a timer is something a client may do whenever it
likes, with or without a notification. This is a property of the transport rather than a bug in it;
`TODO.md` says what closing it would cost.

## Tools

Tasks are addressed by id or by the identifier humans use (`WEB-42`). Projects accept id, key or
name. Users accept id, email or name — so an assistant can pass what it read in the conversation.

**An argument a tool does not have is refused, not dropped.** It used to be dropped, on the ground
that an unknown key cannot do damage — true, and beside the point: a caller who passes one believes
something happened. Twelve package prices went into a live catalogue as `once` because the call said
`billing: 'monthly'` to `set_product_price`, which calls that field `recurrence`; the value was
dropped, the create snapped the absent field to its default, and nothing anywhere said so. Ten call
sites in this repository's own tests had been doing the same for as long as they existed and stayed
green, because the amounts come out the same either way. Keys beginning with `_` are the protocol's
own and pass through.

The same check reads the rest of the input schema before the tool runs: a `required` argument that is
missing, or a value of the wrong basic type (`kinds: 12345` where a list is declared), is refused by
name. It applies at every depth, so an entry of `create_tasks_batch` carrying `assignee` or `due` is
refused like a `create_task` call would be. A `null` on an optional argument is left to the tool,
which reads it as "clear" or "not given".

**A refused call is a tool result, not a JSON-RPC error.** Every refusal — a bad argument, a task that
is not there, a feature switched off — answers `{ content: [{ type: "text", text }], isError: true }`,
which is what a client hands back to the model so it can correct itself. JSON-RPC errors are kept for
faults in the protocol itself: an unknown method or tool, or `arguments` that is not an object.

`create_product` now takes `recurrence` for the billing period, which is what every other tool has
always called it. `billing` still works and is documented as the older spelling.

### Reading

| Tool | Returns |
|---|---|
| `list_workspaces` | workspaces this token can reach, with the caller's role |
| `list_projects` | projects with open/done task counts |
| `list_tasks` | filter by `project`, `state` (name or group), `assignee` (`"me"` works), `priority`, `label`, `cycle` (`"current"` works), `module`, `due_before`. `query` is a line in the app's filter language ([query.md](./query.md)): plain words search, `created_by = me AND quiet > 14` asks, and a filter word that does not exist is refused with the one that was probably meant. `list` is one of the ready lists of open work (`unassigned`, `stuck`, `blocked`, `review`, `overdue`), the same rows as the tab on *All work* and its dashboard tile. Without a `project`, here or in the `query`, archived projects are left out. With one, `cycle` is looked up among the cycles that cover it; without one, every cycle of that name — or every one running, for `"current"` — counts |
| `get_task` | one task with description, reviewer, sub-tasks, relations in both directions (only to tasks the caller can see), comments, attachments and recent activity. `pull_request` says what to write into a pull request so that it finds this task, and whether merging it moves the task |
| `search` | full text across tasks, pages, projects, comments, cycles, modules — and connected mailboxes, which answer for themselves. Words match as prefixes, `"quoted words"` as a phrase, `-word` excludes, and `WEB-12` puts that task first |
| `list_cycles` | sprints with `total`/`done` counts |
| `list_modules` | milestones with `total`/`done` counts, ordered by target date. Given a project: its own plus the shared ones it works on |
| `prepare_meeting` | **all six reports as one agenda**, in the order a meeting runs, with a `headline` of the numbers that decide whether it is a short one |
| `list_page_templates` | the pages marked as templates — meeting notes, a decision record, a runbook |
| `list_page_types` | the kinds of document the workspace files pages as — a concept, meeting notes, a runbook — in its own words and order. One per page; labels say what a page is about |
| `list_page_versions` | a page's history, newest first: every named version — including the one cut when the page reached a final rung, marked `settled` — and the most recent automatic snapshots. `changed_since_settled` says whether the text has moved since it was set to final |
| `list_pages` / `get_page` | wiki pages, markdown included. `parent` walks the tree one level at a time (`root` for the top), in the tree's order. `list_pages` says where each page stands the way the app does — a page that never had a status stands on the draft, not on nothing — with its `type`, whether it is `pinned`, a `series`, or `superseded`. `get_page` also answers `links_to`, `linked_from` and `links_unwritten` — the `[[…]]` web around the page, minus anything the token may not read — and, on a canvas or a board page, its `artboards` without their HTML. Never `body`, the text again as a CRDT — `content` is the text. Templates are left out unless `include_templates` asks for them; `public_knowledge: true` lists only the public knowledge base |
| `get_artboard` | one board on a canvas or a board page, with its whole HTML |
| `assigned_lines` | lines of pages that belong to somebody — `{@handle}` at the end of the line. With `page`, every owned line on it and who holds it; without, the lines `person` holds across the workspace (the token owner when left out). Each answers its `line` (from 0, over the body `get_page` returns), its words, its `people`, every `handle` written on it — one nobody answers to included, since that is a typo to fix — and `done`, a checklist line's box. `open_only` leaves ticked ones out |
| `list_page_comments` | a page's discussion, oldest first — with the quoted passage on a text page, or the board a comment is pinned to on a canvas, whether it is still open, and for a suggestion what it `suggests` |
| `list_templates` | pre-written tasks, with the checklist each one carries |
| `list_rules` | the rules and buttons a workspace built: what each says as a sentence, in the language the app says it to the token's owner, whether it is on, why it is paused when nobody switched it off, why one that is on can no longer do everything it says, and the last thing that went wrong. With a `project`, what runs there: its own and the ones for every project |
| `get_rule` | one rule in full: its definition, what the ids in it are called, its last runs with what each did or why it did nothing, and the `saved_at` that `update_rule` asks for |
| `rule_vocabulary` | every trigger, condition and step a rule can have here, each with an example and what it means, which steps may follow which trigger, and the `{names}` a text may use |
| `test_rule` | what a rule or button would do to one task, condition by condition and step by step, with the texts it would write. It is run for real and taken back, so nothing changes; a read-only token may ask |
| `list_time` | logged time, narrowed by task, project, date range or `mine`, with the total |
| `list_members` | people with role and open task count |
| `list_labels` | labels with the count of open tasks carrying each; `project` narrows to that project's own plus the workspace-wide ones |
| `list_states` | a project's workflow states in board order, each with its `group`, colour, task count, which one is the default, `takes_arrivals` on the one the project has named for work moved in, and `needs` where a column asks for something before a task comes in |
| `list_page_statuses` | how finished a page may be, in the workspace's own words and order. The names belong to the workspace; `kind` — `draft`, `review`, `final` or `superseded` — is what the product reads, so an assistant told "mark it final" has a word to resolve against |
| `list_attachments` | files on a task, a page, a decision or anything else with a Files section, with the URL to fetch each |
| `get_attachment` | the file itself — **an image comes back as an image**, so a screenshot on a task can actually be looked at |
| `project_status` | counts by state group and priority, overdue list, unassigned count, active cycle, recent activity |
| `my_work` | the token owner's open tasks, split into overdue / today / upcoming / unscheduled, soonest due first and then the more urgent (`byDueDate`). `project` narrows to one project, `only` returns one of the lists, `flat` returns the four as one list in that order. A fifth list, `review`, is what others have asked them to look at and what waits for them now, longest waiting first, each with `waiting_since`. The tie-break used to be `ORDER BY priority`, which sorted the word and put `urgent` after `none` |
| `list_budgets` | budgets with approved, planned, actual, forecast, variance and whether each is on track. `worst_first` orders them over, tight, healthy, then those with no envelope — the dashboard's order (`byBudgetHealth`) |
| `budget_status` | one budget in full: plan against actual, forecast, variance, broken down by category, project and month. Optionally under a saved scenario, and optionally as it stood on an earlier date |
| `list_products` | the catalogue with the four figures it is read for: the price, what one unit costs, the margin, and how much has to be sold to break even. A product nobody has priced comes back with `price: null` rather than zero — a model reading `0` would say the product is free. `terms` appears when the same offer is sold on more than one commitment: `periods` says how often it is billed, which for three subscription prices is "monthly" three times over, and the figures beside it quote the shortest term — the dearest of them |
| `product_status` | one product in full: every price with the one that applies today marked, every cost by what it varies with, the external contributors and their fees, the capabilities, the parts if it is a package, and what the package would cost bought part by part |
| `list_promotions` | campaigns with the phase worked out from today's date rather than read off a column, so it is never a day out |
| `simulate_product` | a product projected month by month. Nothing is written. Capacity is a ceiling, so `turned_away` counts what the business could not have delivered; a saved `scenario` is the floor and the other arguments are laid over it |
| `retention_outlook` | what a customer is worth net of winning them, and how long until that is back. `missing` names why a figure is null — nobody priced it, or nobody recorded a churn — because a bare null is a null somebody guesses at |
| `product_roadmap` | where every product — and every topic, which is on the roadmap without being sold (`kind: "topic"`, `offered: null`) — stands for sales and delivery at once: its rung on the ladder, what sales may do with it (`sales.demo`, `sales.sell`), the target and whether it is late, who it is for and what it does not do yet, the linked work with `work.percent` — `null`, not 0, when nothing the caller can see is linked — the next milestone, and `signals` such as `offered_not_ready`, where the catalogue offers what delivery says is not even a pilot. What is off the roadmap — taken off as done, out of scope or on hold, retired or archived — is left out unless `include_hidden` asks, and then `hidden` says why, with `automatic` true where the workspace's rule took it off; `hide_available_after_days` is that rule, null for never. Given a saved `view`, it answers in that view's filters and order, with its `groups`. `stage_since` is when the rung last moved; `work_all` is the server's count over all the linked work, private projects included, and `work_not_visible` how much of it the caller cannot see — numbers, never which tasks. Counted from what the caller may see, the same rule the screen follows, so a private project's work adds nothing to a member's answer who is not on it. `overview` returns one of the overview's lists instead — `sellable`, `upcoming`, `attention` or `moved` — through `roadmapOverview`, the function the roadmap screen and the dashboard draw them with |
| `get_dashboard` | the caller's dashboard as tiles in their order, each with what is set on it (`wide`, `rows`, a `project`) and `call`: the tool, the arguments that carry those settings and how many lines of its answer (`first`) make up exactly what the tile shows. The tiles are drawn on a device from its mirror, and this server does not compute them a second time — a second answer is one that can disagree with the screen; the tools sort with the same shared comparators the tiles do instead. `source` says whose arrangement it is: the caller's own, the `workspace_default` an admin set, or the `standard` tiles; `offered` is every tile the workspace's switched-on areas give |
| `list_kpis` | every KPI with where it stands, worst first. The three states that are not judgements — nothing measured, nothing promised, a reading too old to stand for today — are counted as themselves rather than as green |
| `kpi_status` | one KPI in full: readings, targets, and both `achieved_pct` and `expected_pct`, so the judgement can be quoted rather than asserted |
| `list_decisions` | what is being asked, with `state` — open, closed, or **expired**, which is a deadline nobody wrote up rather than a decision nobody made. `you_voted` says whether the caller has had their say — theirs to know even on a secret ballot — and `closing_first` puts the one closing soonest first, the dashboard's order |
| `decision_result` | one decision in full: counts, shares of the people who voted, and who is leading. `voters` on an option is `null` rather than empty on a secret ballot — a fact you may not have, not an option nobody wanted |
| `list_meetings` | still open first, soonest first, then the closed ones. `unclosed` is a meeting whose day is over and that nobody closed — it happened, and nobody wrote down what came of it. `mine` keeps the caller's — expected at or called by them (`isMeetingOf`, the calendar feed's question too) — and `upcoming` what is still ahead, soonest first |
| `get_meeting` | the agenda in order: each point's state, projects, who is responsible, who brought it, its notes and the tasks filed from it. A title several meetings share — a weekly — means the next one still open. A task or a project the caller cannot see is left out, not shown as an id |
| `list_conversations` | the support inbox, newest first: `unread` (the team has not seen the newest line), `awaiting_reply` (somebody of the team is waited for: a question nobody answered and the assistant is not answering this moment, or a person asked for who has not written) with `waiting_since`, by status or widget; `awaiting` lists only those, the longest wait first |
| `get_conversation` | one support conversation and its thread, oldest first: `visitor`, `member` or `assistant` per line, pictures by name, the `sources` an assistant's line named, `handover` on what went to the team — the question and the assistant's line — and why (`unsure`, `asked`, `budget`, `failed`), whether the model is still answering, and `handed_over_by` — who asked for a person: `model` (it was unsure of a question, and still answers what its pages cover until a person writes), `visitor` or `member`. A line may carry `rating` (what became of an answer: `helped`, `wrong`, `incomplete`, `beside`, or `again` where the visitor had to ask once more), `page` (the screen of the site it was written on) and `action` (what an answer offered to do in the site's app, with what came of it); the conversation `handover_note` (what the visitor wants and what was tried), the team's own `notes`, and `resolved_by` (`visitor`, `member`, or `silence` after three days without a word) |
| `list_unanswered_questions` | what the knowledge base is missing: the questions of the last thirty days that no page answered, so that the assistant handed them to the team — newest first, at most 50, each with its conversation, and `can_draft`. A question stays listed those thirty days whatever became of it, so look for a page first. The knowledge screen's *Asked, and handed over*, from projects the caller can see. Owners and admins |
| `list_widgets` | the chat widgets: who may write, sites, live, what the start page says (`greeting`, `questions`, `hours`, `show_team`), the `snippet` for the host's page (null where `KOLIBRI_PUBLIC_URL` is not set), the model's setting and the `model` it asks, answers today, `include_subpages` and `knowledge_mode` (`whole` while the pages fit, `chosen` per question once they do not), every knowledge page with `read`, `chars`, `chars_read`, `sub_page_of` and why one is `skipped` — a page the caller may not open without its name: `title` is null, and `sub_page_of` its id —, the `customer_fields` a signed visitor's token may carry, the `app_screens` and `app_actions` of the host's app, the `test_questions`, and `usage_today` / `usage_30_days`: the tokens the provider counted, by `answer`, `draft` and `try` — full-rate input, cache read and written, output, the share read from the cache, and the price where the provider said one |
| `try_assistant` | what a widget's model would answer a visitor's question, from the pages it reads now — with `customer_data`, as a signed-in visitor whose token carried that `ctx`; with `model`, asked of another model of the same provider (an administrator of the instance only); with `earlier`, after what was said before it, a line that handed over marked `handed_over`. Nothing is written and nothing counts against the day's answers; the call's `usage` comes back with the answer and is added to the widget's `try` usage, `pages_read` says which pages the question was given, and `links` which addresses the answer kept as links — only ones those pages hold. `suggestions` are what a visitor could tap next, `action` what the answer offers to do in the host's app, `pictures` the ones of those pages it would show. Owners and admins; one model call |
| `project_costs` | one project's share of every budget that charges it — the other direction from `budget_status` |
| `list_rates` | every hourly rate, newest first — and the history behind each, since a rate is never edited in place |
| `time_cost` | cost, revenue and margin over logged time, by project and by person, with the hours no rate covered reported separately |
| `utilisation` | billable share per person or per project; `target_hours` adds the billable-over-available ratio |
| `list_components` | the estate — servers, instances, subscriptions — optionally only what is running on a given day |
| `landscape` | one day against another: what is gone by then, what has arrived, what the difference costs a year |
| `list_moves` | the documented steps between landscapes, with how far the register says each really got |
| `list_vendors` | suppliers, what each costs a year, and the day notice has to be given |
| `list_mailboxes` | the connected mail accounts this token may read, with how fresh each copy is |
| `search_mail` | one search across every readable mailbox at once |
| `get_mail` | one message in full, with its recipients and what was attached |
| `mail_thread` | the whole conversation, across every mailbox it touched |
| `find_documents` | messages ranked by how likely they are to carry an invoice, receipt or statement, each with the evidence behind it |
| `list_mail_attachments` | files across the mailboxes as one flat list — "every PDF from the Steuerberater in 2024" in one call |
| `mail_stats` | volume by mailbox, month and weekday, top senders and domains, and reply times — with the window the copy actually covers |
| `list_secrets` | the vault as labels: what credentials exist, who each is for, and which are overdue for rotation. Never a value and never a mask — see below |
| `sync_mailbox` | poll one mailbox now rather than waiting for the next round, and say what it brought in |

### The vault, and the one thing it will answer

`list_secrets` is the only tool that touches the vault, it is read-only, and what it returns is
labels: a name, a kind, who each is for, when it was last rotated, and whether that is overdue.
Overdue first, with a count, because the order is the answer — *which of our credentials has
nobody rotated since the contractor left* is the question a vault exists for, and it is the one
question no screen answers for somebody who is not looking at a screen.

Narrow it with `project`, `kind`, `access`, `environment` or `rotation` (`overdue`, `due`, `stale`
for both, `fresh`, `unset`). A private secret is listed to the person who kept it and to nobody
else, on the same rule the REST listing uses. A guest is refused rather than shown an empty vault,
because they are *in* the workspace and an empty list would read as a fact about it.

**Environments are not enumerated in the schema**, because a workspace names its own. Every answer
carries `by_environment` — a count per environment including the ones holding nothing — which is
both the list of what exists and the answer to "is staging empty or is there no staging". A name
that matches none of them is an error rather than an empty result: `list_secrets --environment prod`
in a workspace whose environment is `production` would otherwise report an empty vault, and an
assistant would repeat that as a fact. There is **no fallback** between environments, so a secret
kept only in `development` does not answer a question about `production`; one with no environment
answers for all of them. An environment whose floor this token's owner does not meet is not in the
answer at all.

**A value never comes back — not from this tool, not from any other, and not from an argument.**
The query does not select the column, so the sealed bytes are not read out of the database at all.
Neither does the four-character mask the interface shows beside a name: four characters of a
credential in a transcript is four characters of a credential in a transcript. There is no tool
that rotates, sets or reveals one; that lives on the screen the credential is kept on, behind a
route that writes an audit row for every read. See [the vault](secrets.md).


### Reports

Six aggregations that were answerable before only by pulling the backlog and doing the arithmetic
in the model. All are read-only, so a `scopes: "read"` token may call every one.

**They are workspace tools, and `project` narrows them.** That is the default because the questions
are: *who is overloaded* is a question about a person, and a person works in several projects;
*what is going to slip this fortnight* is a question about a fortnight, not about a board. Passing a
`project` — a key or a name — scopes the answer to it. Every reply says which it gave you:

```json
{ "scope": "workspace", "project": null, "projects": ["API", "MOB", "WEB"] }
{ "scope": "project",   "project": "WEB", "projects": ["WEB"] }
```

Every row names the project it is in, and every workspace-wide answer carries a `by_project` count
beside the list — so *which project is on fire* is answered rather than left to be re-aggregated.
Do not read the project off the front of `WEB-42`: an identifier is a label, and the field is there
on both paths.

Each returns a **reason**, not just a list. That is the whole point of them: *overdue* is a fact
anybody can compute from a due date, and *"due Thursday, still in Backlog, nobody on it"* is the
sentence somebody acts on.

| Tool | Answers | Without a `project` |
|---|---|---|
| `changes_since` | What happened in a window — `days`, default 7. Grouped by person and by kind of change, with what was finished, what was filed, and the ten tasks that moved most | The whole workspace, plus workspace-level activity that belongs to no project |
| `deadlines_at_risk` | Dated work unlikely to land inside `days` (default 14), each tagged `overdue`, `blocked`, `not_started` or `unassigned`, with the blockers named and a `severity` to sort on | Every project at once — which is the only way to see a person's real week |
| `workload` | Open work per person: count, overdue, due this week, unestimated, points, and their most urgent item. Unassigned work is a bucket of its own rather than hidden | Each person's load **split by project**: eight tasks in one project and eight across five are different weeks |
| `blocked_tasks` | What is waiting on what — and, separately, `stale_links`: relations whose blocker is already finished, which nobody remembers to remove | Cross-project blockers included, each flagged `in_another_project` |
| `stale_tasks` | Tasks in an in-progress state untouched for `days` (default 14), with how long each has been quiet | Every project |
| `cycle_review` | A cycle's outcome: planned against completed, what carried over, what was cancelled, and what was **added after the start date** — the thing a burn-down hides and a retro needs | **Every cycle running right now**, one review each and a workspace total. A `cycle` name matches across projects, which is what a team running one shared fortnight wants |

A note on `cycle_review`, because it is the one that differs in kind. It always answers
`{ cycles: [...], totals: {...} }`, one entry per cycle, whether you named a project or not — a
workspace review is several reviews and a sum.

A cycle covers **one project, a chosen few, or all of them** — one fortnight several teams share
rather than a copy of it in each. `create_cycle` says which with two arguments:

| Arguments | Scope |
|---|---|
| `project: "WEB"` | WEB's own cycle. The usual one |
| `projects: ["WEB", "MOB"]` | Exactly those two run it. A list of one is the line above, and stored that way |
| neither | Every project in the workspace, including ones made later — as `create_label` does |

Passing both is refused rather than resolved — a caller who sent each of them meant one, and
which one is not the server's to guess.

**A module is scoped the same way**, by the same two arguments on `create_module`, and for the same
reason: a launch is routinely three projects working towards one date. `list_modules` narrows the
same way `list_cycles` does — a project's own plus the shared ones it works on.

`update_cycle` takes the same two and will re-scope a running cycle. It never moves the work:
narrowing a cycle that Mobile has tasks in returns `stranded_tasks` naming them, still in the
cycle, for you to move or widen rather than discover missing later. That list holds only the work
your token can see, for the same reason the reports do — a private project's identifiers are not
in it, and its tasks are not moved either.

The interface does this too now, and the same way: its cycle sheet names the tasks that would be
left behind *while the scope is being chosen*, rather than reporting them after the save, and
nothing is moved either. Its toggle used to render only while a cycle was being made, which made
this tool the only way to widen a fortnight to a second project — so an answer worth knowing if you
read an older transcript: "use `update_cycle`, the app cannot" is no longer true.

Each review says which kind it is:

| Field | Means |
|---|---|
| `cycle_scope` | `project`, `projects` or `workspace` |
| `project` | The owning project's key, or `null` when more than one runs it |
| `cycle_projects` | The projects it is *for*, when it names some. A project in a cycle that contributed nothing is still in it |
| `projects_involved` | The projects that actually put work in it — the answer a shared cycle's own row cannot give |

A cycle that several projects run appears in each of their reviews as well as the workspace's,
**narrowed to the projects in scope**: asked about `WEB`, "how did the shared fortnight go" means WEB's half of it;
asked about the workspace, all of it. The progress bar in the interface is the other way round and
deliberately so — a shared cycle shows the shared total on every project's tab, because the same
cycle showing different numbers depending on where you opened it would be worse than either.

### `prepare_meeting`, which is the other five plus an order

A weekly is not six reports, it is what happened, then what is about to go wrong, then what is
stuck, then who is carrying it. `prepare_meeting` returns exactly that: a `headline` of seven
numbers, then an `agenda` of six sections, each naming the report it came from and carrying that
report's own answer.

It **calls those tools rather than repeating their queries**, so there is one source of truth per
number and the agenda cannot drift from the tool it claims to be showing — asserted directly, by
comparing each section against the tool called on its own.

The one place it differs from its parts: `cycle_review` refuses a project with no cycle running,
because there the caller named something specific and got nothing. Nobody named a cycle here — the
agenda asked for whatever is running — so a quiet week is an empty section with a note, not an
error that takes the other five sections down with it.

It is also the only one that can refuse. Naming a project with no cycle running is an error,
because the caller asked for something specific and got nothing; a workspace with no cycle running
anywhere is an ordinary Tuesday, and the honest reply is an empty list.

Three more details worth knowing before you trust a number:

- **A private project the token cannot see is absent from every one of them**, including from the
  aggregate counts and from `projects`. A total that moved when a private task changed would say
  something about that task, so the projects are resolved once, in one place, rather than per tool.
  Asking for one by name is refused rather than answered emptily.
- **`changes_since` counts finished and filed work from the tasks, not from the activity log.** A
  task completed offline syncs carrying the moment it was completed; counting log rows would date
  it to when the connection came back. It also means the two lists are right on a workspace that
  was imported or seeded, where there is no activity log to read.
- **`workload` counts a task with two people on it for both of them**, the way the app's own
  per-person chart does, so the totals exceed the task count. That is the honest answer to "how
  much is on you". It also flags anyone still holding work who has left the workspace.

```json
{ "name": "deadlines_at_risk", "arguments": { "days": 7 } }
```

```json
{
  "horizon_days": 7,
  "scope": "workspace",
  "project": null,
  "projects": ["API", "MOB", "WEB"],
  "counts": { "overdue": 3, "not_started": 7 },
  "by_project": { "WEB": 4, "API": 3, "MOB": 3 },
  "at_risk": [
    {
      "identifier": "WEB-3",
      "title": "Ship dark mode across the marketing site",
      "project": "WEB",
      "state": "Todo",
      "assignee_names": ["Grace Hopper"],
      "due_date": "2026-08-24",
      "days_until_due": -1,
      "reasons": ["overdue"],
      "blocked_by": [],
      "severity": 101
    }
  ]
}
```

### Mail, and the two things it will not do

Nine tools over the connected mailboxes — see [mail.md](mail.md) for the whole feature. Two
properties are worth knowing before calling any of them, because both shape what an answer can say.

**Nothing writes to a mail server.** There is no send, no reply, no delete and no mark-as-read, and
the IMAP session selects a folder with `EXAMINE`, so the *server* refuses them too. The one write in
the group is `file_mail_as_task`, which writes to Kolibri: the message becomes work, in a project,
with its sender, date and text carried across.

**The copy is as old as the last poll.** Every tool answers from what has been fetched, not from the
mailbox. `list_mailboxes` reports `last_sync_at` and `status` per mailbox for exactly this reason,
and it is worth calling first — an empty 2019 is as likely to mean "not fetched" as "nothing there",
and only that tool can tell them apart. `sync_mailbox` is the fix when the answer has to be current:
it polls one mailbox on demand. It takes a write scope despite writing nothing, because it makes the
instance open a connection to somebody else's server.

Every tool resolves which mailboxes the token's account may read and constrains on that list. A
restricted mailbox is invisible to everybody not named on it, workspace admins included. Naming a
mailbox the caller cannot see drops it from the search rather than refusing — refusing would answer
a question nobody asked, which is whether it exists — and `searched` comes back with every result so
"nothing found" and "you cannot see that inbox" stay distinguishable.

`find_documents` **ranks and does not decide**. It returns a score and, more usefully, `why`: the
evidence in prose. What counts as tax-relevant is a judgement about a business, so nothing filters
on the score and the answer is expected to read the top candidates with `get_mail` rather than trust
the order.

The filters are shared by `search_mail`, `find_documents`, `list_mail_attachments` and `mail_stats`:
`from`, `to`, `subject`, `since`, `until`, `filename`, `has_attachment`, `unread`, `mailboxes`, and
`query` — which takes the search box's own dialect, German prefixes included, so a person's typed
words can be passed straight through. `since` and `until` accept a bare year or month, and `until`
is inclusive to the end of the day it names.

### Writing

| Tool | Notes |
|---|---|
| `create_task` | project + title required — unless `quick_add` carries both; **labels that do not exist yet are created**, which is why `list_labels` is worth calling first. A `cycle` (`"current"` works) is looked up among the cycles that cover the task's project, and one that matches none is refused rather than dropped. When nobody is assigned the answer carries a `note` saying so and naming the project's lead, so the assistant can ask who takes it |
| `update_task` | any field, including `state`, `assignees`, `reviewer`, `cycle`, `module`, `due_date`, `archived` — and `project`, which **files the task under another project**: it lands in the column the project has named for arrivals, or else in the one that means the same there (the one by the same name, where several do), keeps the workspace's labels and any the destination has by the same word, keeps a cycle or module that covers the destination and loses one that does not, its sub-tasks follow it, and its identifier does not change. Anything else in the same call is read against the project it is moving *to*, so `{project: "API", state: "Doing"}` means the destination's column. A container is refused out loud, because it holds projects rather than tasks. A `cycle` is looked up among the cycles that cover the task's project, and a cycle or assignee it cannot find, or `assignees`, `labels` or `archived` of the wrong type, is refused rather than cleared |
| `create_tasks_batch` | up to 100 tasks in one call, as **one transaction** — a rejected entry takes the whole batch with it, so a retry cannot double what already went in. One `note` for the batch when some of them have nobody on them |
| `create_task_relation` | `blocks`, `blocked_by`, `relates_to`, `duplicates`, `duplicated_by` — written once, in the direction given |
| `upload_attachment` | base64 bytes onto a task, a page or anything else with a Files section |
| `delete_attachment` | detaches a file; soft, and the shared bytes stay put |
| `create_state` / `update_state` | add a board column, or change its name, colour, group or WIP limit |
| `update_cycle` / `delete_cycle` | edit a sprint's dates, name and which projects run it; deleting is soft and keeps the tasks |
| `create_label` / `update_label` | a label made on purpose, with a colour — refused if one by that name is already usable in scope. `applies_to` keeps it to `tasks` or `pages` (`all` when left out); a label kept for pages is never matched when a task is labelled by name, and naming one by id there is refused |
| `update_project` | name, icon, description, status, lead, dates, archived, and `arrival_state`, the column work moved in from another project starts in (null: the one that matches) — **not** the key. The lead is changed by the current one or by an admin; a project without one is anybody's to take |
| `delete_task` | soft delete, flagged `destructiveHint` for clients that confirm — as is every tool that loses something, which is a flag on the tool now rather than one tool's name |
| `comment_task` | markdown; notifies assignees and subscribers |
| `create_project` | includes the default workflow states and labels |
| `create_cycle` | sprint with start/end dates, for one project, several, or all |
| `create_module` | a milestone with a lead and a target date, for one project, several, or all |
| `create_page_from_template` | copies a template into a new page — the same thing the interface's button does, and a copy rather than a link. In the template's format; a canvas or board page template gives the new page copies of its boards (answered as `artboards`), without their comments or history |
| `add_artboard` / `update_artboard` / `delete_artboard` | a board on a canvas page: a whole, self-contained HTML document — inline styles and scripts run, nothing is fetched, and a picture is uploaded with `upload_attachment` and named by its `/files/…` url — or a sticky note with `kind: "note"`. Placed to the right of the others unless given `x`/`y`. `update_artboard` replaces the HTML whole, so read it first: people restyle boards by hand. See [`canvas.md`](canvas.md) |
| `comment_page` | markdown on a page's discussion; on a canvas, `artboard` (and `x`, `y`) pins it to a board |
| `suggest_page_edit` | proposes replacing a quoted passage of a page — or of a board's HTML — instead of changing it; a person accepts or rejects it. The quote has to appear exactly once |
| `assign_lines` | gives lines of a markdown page to people by writing `{@handle}` at the end of each — the markers a person sets by selecting lines and choosing *Assign*. By number (`lines`) or by text (`match`, case ignored, code left out). `people` sets exactly those owners (`[]`: nobody), `add` adds behind the ones there, `remove` takes some off — applied in that order; `person` is `people` with one name, `""` for nobody. A handle is spelt so it names exactly one person: two Richards get `{@richardroe}` and `{@richardmiles}`, and somebody already on a line under another spelling is not written twice. Answers each line with its owners after the write. A blank line, code, a table's row of dashes or a number past the end cannot be owned and comes back in `not_ownable`. A person newly given a line is notified, if they may open the page |
| `resolve_comment` | settles a comment: `resolved`, `accepted` (writes a suggestion in, refused if its passage has changed since), `rejected`, or `open` again |
| `update_module` / `delete_module` | edit a milestone's dates, lead, status and which projects work on it; deleting is soft and keeps the tasks |
| `create_page` / `update_page` | `update_page` takes `content` (replace) or `append`, and `parent` to move it in the tree (`root` for the top level) — a page offered its own subtree is refused. A `title` change carries the `[[links]]` that pointed at the old one and answers `links_followed` with how many pages moved. Both take `format`: `markdown` (the default) or `html`, which is rendered through an allowlist — a `<script>` in it is dropped at render rather than stored and refused — or `canvas`, a page of boards added with `add_artboard`, or `board`, one board shown as a page — `create_page` takes its HTML as `content` (and its size as `w`, `h`) and answers the `artboard` it made; change it afterwards with `update_artboard`, and `add_artboard` on one refuses and says so. A canvas becomes a board page only while it has one board and no notes. `update_page` changes the flag and does **not** convert the body, so send `content` in the new language in the same call. Both take `status` — a rung's name, its id, or one of `draft`, `review`, `final`; left out, a new page starts on the workspace's draft. Both take `public_knowledge` — in the public knowledge base, the only pages a support widget's model reads — and `public_url`, where a visitor can read the page themselves (`https://…`; one that is no web address is refused, `""` clears it), which a support answer's source links to. Both take `type` (a name from `list_page_types`), `pinned` (the reference page on its subject), `series` (its sub-pages are dated entries), `layout` (`chapters`: its sub-pages are read as chapters of it and the tree shows them as a count; `space`: a top of the wiki with a landing page of its sections, and once a workspace has one, `/pages` opens as the library), `labels` (the whole list, by name or id — a label named `Group: Value` is a property the library filters by; one for tasks only is refused by name) and `replaced_by` — the page that replaced it, which moves it to the superseded rung, keeps it from the support assistant and marks it on a share link; `""` clears it and puts it back on the draft. `create_page` takes `parent` by id or exact title, refuses one that names nothing, and puts a sub-page in its parent's project unless told otherwise. Where another page already has the title, both answer `same_title` — each such page's `id`, its `path`, and `links_lead_here`, whether a `[[link]]` to the title reaches this page or the other: a link reaches the oldest page of a title, and on the first real instance three empty pages drew 43 links away from the ones meant |
| `delete_page` | moves a page to the trash, as the app's *Delete* does. By id, or by exact title only while no other page has that title — two pages of one title are refused by name with both ids, since a title would as likely find the wrong one (an empty page made from a link before the real one existed has the same title). A page with sub-pages is refused until they are moved or deleted. Links to it stay as written, and lead to whichever page has the title next |
| `save_page_version` | keeps what a page says now as a named version — "V5", "as approved" — instead of a copy with a version number in its title, so links keep landing on the one page. A named version is never folded into the next edit and never drops off the history |
| `new_series_entry` | the next dated entry under a series page, titled `<series> · YYYY-MM-DD` in one format, in the series' project with its type and labels; from a template, from `content`, or empty. A title already in use gets a counter rather than a duplicate |
| `apply_template` | files a real task from a template, checklist and all — the same path the automations use |
| `draft_rule` | a new rule or button, saved switched **off**. Takes `when`, `if`, `then` and `options`, or a whole `definition` as `get_rule` shows it, with names wherever an id goes. Answers with the sentence, the tasks it would fit already, and where a person switches it on |
| `update_rule` | changes what a rule says; parts that are left out stay. A rule whose content changes is switched off by it, one that only gets a new name is not. Needs `saved_at`, and one that is out of date is told what the rule says now |
| `press_button` | presses one of the workspace's own buttons on up to a hundred tasks, as the token's owner and with their rights. What the button asks goes into `answers` |
| `log_time` | records time spent; takes `90`, `1h30`, `1.5h` or `1:30`, defaults to today and to the token owner |
| `create_budget` | an envelope of money over a period, scoped like a cycle: one project's, several, or the workspace |
| `add_budget_line` | a planned cost. `amount` is **per occurrence**, so twelve months of hosting is one monthly line; `allocations` splits it between projects in percent |
| `record_spend` | money that has gone, or is committed and will. `line` attaches it to a plan line; leaving it off records unplanned spend, which the reports count separately |
| `confirm_planned` | closes a month: records that month's planned costs as actuals at the amounts the plan says. A line with anything already recorded that month is skipped and reported, not booked twice. `dry_run` shows the list without writing it |
| `create_product` | something the organisation sells, with its list price in the same call. `scope_amount` and `scope_unit` are the Umfang; `capacity` is what stops a simulation forecasting seats a room does not have |
| `set_product_price` | one of several. A volume price applies from `min_quantity` upward, a partner price to partners, and an internal transfer price never counts as revenue |
| `add_product_cost` | `basis` is the field a break-even is made of: `period` every month, `delivery` every run, `unit` per unit sold — only the last comes off the price |
| `add_product_contributor` | an external speaker or subcontractor, as a person with a fee. The fee counts as a cost of its own basis, so it is in the margin without being entered twice |
| `add_product_part` | put a product in a package, which is what makes it one. A package cannot contain itself at any depth; that is refused rather than corrected |
| `create_promotion` | a campaign: what it takes off, what it applies to, what running it costs and what it should sell. A product or group it cannot resolve is an error, never a silently narrower campaign |
| `update_product` | anything about a product that is not a price, a cost, a person or a part — the roadmap's `stage`, `target_stage`, `target_date`, `audience` and `limitations` included, and `roadmap_hidden` with its note to take it off the roadmap with a reason (`null` puts it back) — refused unless the caller owns the product or runs the workspace, where `stage` is how ready it is and `status` whether it is offered. Only the fields named are touched, and a product still holding parts is refused back to `single`: `unitCosts` recurses through them whatever `kind` says. `currency` is refused unless it is three capitals — the write path would otherwise snap it to EUR and restate every amount — and a change to it names the packages now summing two currencies under one symbol |
| `update_product_price` | **corrects** a price in place, losing what it said. Changing what something costs from a date onward is `change_product_price`, which keeps the old amount as history — the description says which is which, because a model picking the wrong one destroys a price history quietly. `packages_affected` names what else moved: `bundleValue` reads each part's applicable price, so an amount, a window or a threshold changed here changes what every package holding it is worth |
| `update_product_cost` | the one this group was missing. Moving a cost between bases moves money between the margin and the break-even, so the answer carries the new unit cost, per-delivery cost, contribution and margin rather than only the row — and `packages_affected`, because `unitCosts` recurses into parts and a module's cost is a package's cost |
| `update_product_contributor` | what an outside contributor is paid, or on what basis. A fee is a cost on exactly its basis, so the answer names the packages it moved too |
| `update_product_part` | how many of a product a package holds, or which product it is. A package may not end up inside itself at any depth — `refuseCycle` runs on updates too, falling back to the existing row for whichever side the patch does not name. A package may hold the same product twice, so a name matching two rows is a question, asked rather than guessed |
| `update_promotion` | a campaign's discount, window, coverage, spend, uplift or status. `value` is read against the kind the campaign *will* have, not the one it had, because the field means three things: basis points for `percent`, what comes off for `amount`, what it becomes for `price`. A `kind` moved without a `value` is refused for that reason — the stored number would survive and mean something else |
| `delete_product` | soft-deletes it and everything that goes with it, and says what the packages holding it lost. Counted before the write, because the cascade runs in the same transaction. Saved simulations are *not* in the cascade, so the answer names the ones now pointing at nothing |
| `delete_product_price` | for a price that should never have existed. The answer says what applies now, because removing the row that applied today leaves a product reading "unpriced" everywhere — and which packages just lost its value, since `bundleValue` counts an unpriced part as worth nothing rather than as missing |
| `delete_product_cost`, `delete_product_contributor` | take one off. The answer carries the health that is left — `no_costs` means nobody has costed it, not that it is free |
| `remove_product_part` | take a product out of a package. The package keeps its price and its kind; the answer says how many are left, so an empty one is visible rather than discovered. A name matching two of the same part is refused, because which row is destroyed is not ours to guess |
| `create_product` with `kind: "topic"` | a roadmap topic: something that is not sold — a feature, an initiative — and stays out of the catalogue. Every tool that prices, costs, packages or simulates refuses a topic by name rather than as "no product", and `update_product` with `kind: "single"` turns it into a product with its id, rung, target and links. Back to `topic` is refused while it has prices, costs, people, parts, scenarios or a campaign |
| `link_product_work` | say that a project, a module, a cycle, a task or a page is part of a product, so the roadmap counts it. The work is found the way every other tool finds it — a task by `WEB-12`, the rest by id or name — and refused as not found where the caller cannot see it. Linking the same thing twice is one link (`already: true`), because the id is derived from the pair |
| `unlink_product_work` | take it back. The work is not touched — only the claim that it is part of the product |
| `set_roadmap_rule` | how long *available* lasts before a product counts as done and leaves the roadmap on its own — `hide_available_after_days`, or `null` for never. Owners and admins only, the same rank the screen asks for. Applied at once, with `hidden_now` saying how many it took off; the current rule is in `product_roadmap` |
| `list_roadmap_views` | the saved ways of looking at the roadmap the caller can open — their own and the shared ones — each with its layout, grouping, order, filters and what it shows, and which one is the workspace default. A private view of somebody else's is not listed, not even as a husk |
| `save_roadmap_view` | saves a view by name or changes one of the caller's own: only what is given changes, and the result is read through `readRoadmapView`, so what is stored is a view every device can draw. `make_default` (owners and admins, shared views only) makes it the view everybody opens on, and is refused before anything is written |
| `delete_roadmap_view` | one of the caller's views, or — for an owner or admin — one shared with the team |
| `set_dashboard` | the caller's own tiles and their order, by id, and optionally what is set on each. An id no area offers is refused by name, with the list, rather than stored and silently not drawn. The row is the caller's alone and reaches only their devices; the workspace default is a screen setting for admins, not a tool |
| `delete_promotion` | every price it touched goes back to what it was. To stop a campaign without losing the record, set its status to `ended` instead |
| `create_kpi` | define a number to watch. `decimals` fixes the scale for every value on it; `cadence` is what lets a reading be reported as stale rather than quoted as current |
| `record_measurement` | what a KPI reads today, or on a given day. `source` is where the number came from, and a measurement nobody can trace is one nobody can defend |
| `set_kpi_target` | what it has to reach. Give `milestone` instead of `due_on` and the deadline moves when that milestone moves |
| `create_decision` | a question with at least two options. `visibility: anonymous` is a promise about where the rows go and cannot be taken back once anybody has voted |
| `cast_vote` | vote, or withdraw by voting for what you already hold. A closed or expired ballot refuses rather than quietly dropping it — including a withdrawal |
| `close_decision` | turn a ballot into a record, or take it up again. Reopening one the clock closed clears the deadline, or it reopens for as long as it takes to read the answer back |
| `create_meeting` | a time, a place, who is expected and optionally the first topics. `starts_at` is an ISO date-time with its offset; an attendee who matches nobody is left off rather than invented. `repeats` makes it a series |
| `update_meeting` | move, rename, change who is expected, make it a series (`repeats`, `"none"` to end one), or close it with `status: "done"` — which, in a series, calls the next one |
| `add_agenda_item` | a topic at the end of the agenda, filed under whoever the token belongs to. `projects` takes keys, ids or names — a project that is not there is refused, not dropped. `assignees` names who is responsible, by id, email or name; somebody who matches nobody, or a guest, is refused by name rather than left off |
| `update_agenda_item` | a point's state, title, description, projects, who is responsible, or its notes. `assignees` replaces the list, and an empty one clears it. `append_notes` adds a paragraph and is the one to use while people may be typing in the same point — see below |
| `create_task_from_agenda_item` | a task that remembers the point it came out of. `project` defaults to the point's first; otherwise it takes what `create_task` takes, in one write |
| `carry_over_agenda` | what was not discussed goes onto the next meeting, open, and what was still open is marked deferred. No next meeting calls a follow-up a week later. The ids are derived, so running it twice — or after somebody pressed the button — carries nothing twice |
| `file_meeting_minutes` | the meeting as a wiki page, linked from the meeting; filed again, the same page is rewritten and the previous text stays in its history. Names only the tasks and projects everybody who reads the wiki may see. A first filing is a dated entry under one series page per meeting — found through where the meeting's earlier minutes went, then by title, and made at the top level if there is neither — and is always readable by the whole workspace |
| `reply_to_conversation` | a line to a support visitor, as the token's owner — live in the widget, by email if they have left; reopens a resolved conversation and takes over from the model |
| `answer_with_fact` | gives the assistant the one fact it was missing, and it answers the visitor with it **at once**, in their language, under the caller's name as who confirmed it — there is no draft to look at first. One fact answers one question. Refused where no question waits, and where a member has taken the conversation over |
| `update_conversation` | resolve or reopen a support conversation, or assign it to a member who can see its project; `""` unassigns. `assistant_answering: true` gives one a member took back to the assistant |
| `create_task_from_conversation` | a support conversation as a task in the widget's project, as the inbox's button makes it. Once, unless that task has been deleted since |
| `draft_article_from_conversation` | the help article a question of `list_unanswered_questions` was missing, written by the model from what the team answered: a page by the caller, **not** public knowledge, with what nobody said left in square brackets. Owners and admins |
| `create_widget` | a chat widget in a project: `who_may_write` (`signed`, the default, or `anonymous`), `sites`, and everything `update_widget` takes. Answers with the widget and its `snippet` — never the signing secret, which an admin copies from Settings → Widgets. A second widget of the same name is refused. Owners and admins |
| `update_widget` | a widget's name, who may write in (changing it ends every open visitor session), its `sites` (the whole list; one that is no site is refused by name), `live`, greeting, model setting, answers a day, its knowledge pages — the whole list, in reading order, each in the public knowledge base or refused by name — and with `include_subpages` the pages under them, its `customer_fields` (`{key, label, long}`, signed widgets only), its `style` — how the model writes for this business, below Kolibri's rules (longer than the limit is refused, not cut) — its `app_screens`, the screens of the host's app the model may link a visitor to (`{name, path}`, a path on the host's own site; one that is not is refused by name), its `app_actions` — what the host's page can do once the visitor presses for it (`{name, label, saves, fields: [{key, label}]}`, `saves` where it changes something at once and does not only open a form; the page registers a function under each name; at most 20) — its `test_questions`, lines like `How much is the Team plan? = 49` an admin asks again after a change (`= ?`: it has to go to the team; nothing after the question: the pages have to answer it; at most 60), or its `terms` — per language, what the visitor's screen says for a name the knowledge writes (`{"de": {"Add Staff": "Mitarbeiter hinzufügen"}}`; each language given replaces its list, `{}` removes it, the others are kept; at most 2,000 names, 60 characters a side, an empty or longer one refused by name). `list_widgets` says how many names each language has. Owners and admins |
| `set_rate` | what an hour is worth from a date. Adds a rate rather than editing one, so what last quarter cost stays what last quarter cost |
| `record_component` | add a server, an instance, a subscription. `parent` puts it on a machine; `line` charges it to a budget |
| `sync_mailbox` | fetch new mail for one mailbox now. Writes nothing; needs a write scope because it reaches out |
| `list_testing_queue` | tasks waiting for testing (or assigned via feedback tickets), brief readiness, staleness, PR/CI refs and latest run (requires `features.testing`) |
| `get_test_brief` | full `test_briefs` record, staleness flag, `code_refs`, run history and linked feedback tickets for a task |
| `list_test_runs` | recent test runs filtered by task, project, verdict or environment |
| `file_mail_as_task` | turn a connected mailbox's message into a task, carrying its sender, date and text |
| `plan_move` | document a step from one landscape to the next: what it retires, what it brings in |
| `create_incident` | open an incident; the server assigns `INC-n`. Priority is suggested from `impact` × `urgency` when left out, `detected_at` defaults to now, applications named that the list lacks are added to it. A P1 or a major incident tells every member once |
| `update_incident` | change only what is passed. A status, priority or manager move writes its own timeline line; resolving stamps `resolved_at` and ends the impact if nobody said when |
| `add_incident_update` | a line on the timeline — `update` for whoever is waiting, `note` among the people fixing it — optionally backdated with `occurred_at` and optionally moving the status in the same call |
| `resolve_incident` | resolved, or closed with `close: true`, with how it ended, what was done and the root cause if known |
| `link_to_incident` | link a page (runbook, knowledge-base article, review) or a task (a follow-up), or unlink with `remove: true` |
| `create_incident_follow_up` | file a task in a project that names the incident, and link it |
| `write_incident_review` | the post-incident review as a page, linked from the incident: what the record knows filled in, what only a person can write left under its heading. Called again, the same page is rewritten |
| `create_application` | add something that can break to the list incidents are filed against; matched without case |
| `upsert_test_brief` | author or update a plain-language `mcp` test brief (`summary`, `where_to_test`, `preconditions`, `steps`, `risks`, `open_questions`) from codebase/diff context |
| `record_test_run` | record a completed `passed`, `failed` or `blocked` run, close caller feedback tickets and move to `Done` / `In Progress` (refuses duplicate `passed` runs on already completed tasks) |

Writes are attributed to the token owner and appear in the activity trail and everyone's live sync
like any other change. A read-only token gets `This token is read-only` from every write tool.

### Meetings, and the notes people are typing into

An agenda point's notes are a text CRDT, written by everybody in the meeting at once — the same
merge a page body has. A tool cannot send a CRDT, so it sends text, and text is a *replacement*: the
write path turns it into the smallest edit that reaches the new text. That is why
`update_agenda_item` has two fields for one column. `notes` replaces what is there, which is right
for rewriting a point's minutes after the meeting. `append_notes` reads what is there, adds a
paragraph and sends the result, so the edit is an insertion at the end — a sentence somebody is
halfway through above it survives, which is the case an assistant taking minutes *during* a meeting
is in.

Meetings are for members. A guest's token is refused by every tool here, read-only ones included,
for the reason the sync filter keeps the agenda off a guest's device: a guest is on a project, not
in the room where the projects are compared. See [`meetings.md`](meetings.md).

### Incidents, and the record nobody may claim

`list_incidents`, `get_incident`, `incident_report` and `list_applications` read; the tools in the
table above write. Every one takes an incident as `INC-12`, `12`, `#12` or its id.

Three things on an incident are the server's and no tool can set them: the number, the moments it
was resolved and closed, and the `change` lines on the timeline. A tool that moves the status gets
the line for free; none of them can backdate a resolution. `incident_report` counts an incident
nobody put a cost on as `unpriced` rather than as free, and gives the mean times to detect and to
resolve over the incidents that have both ends — never one guessed from when the record was opened.

`write_incident_review` leaves the impact in words and the lessons for a person. Do not fill them in.

Incidents are for members, like meetings: a guest's token is refused by every tool here. See
[`incidents.md`](incidents.md).

### Testing briefs and test runs

When a coding agent finishes a task, calling `upsert_test_brief` publishes plain-language QA steps
directly from codebase and git diff context with `source_kind: "mcp"`. Automatic AI drafting when
entering a Testing column never overwrites an existing MCP brief, so testers always read the agent's
first-hand knowledge unless a person explicitly asks to refresh it.

`record_test_run` records a verdict from automated checks or an interactive verification session:
passing closes any open feedback ticket assigned to the caller and moves the task to `Done` by
default, failing moves it back to development (`In Progress`) with a summary comment, and passing an
already-completed task is rejected. See [`testing.md`](testing.md).

### Support conversations

- Needs *Support chat* switched on for the workspace.
- A conversation is visible to whoever can see its widget's project — the inbox's rule.
- `reply_to_conversation` is the same write as the inbox's: told to the visitor live, emailed after a
  few minutes unread, reopens, takes over from the model. `update_conversation` with
  `assistant_answering: true` gives it back.
- `list_conversations` with `awaiting: true` is who waits for somebody of the team, the longest first.
- `answer_with_fact` writes to the visitor when it is called, as its button does: the fact is told as true,
  so it is one somebody of the team has decided, and nothing internal. `draft_article_from_conversation`
  tells nobody anything: a person reads the page, finishes it and marks it. Both have the rights of their
  buttons, and share the buttons' allowance of model calls.
- The team's `notes` are read and not written here, and are not to be told to the visitor. Nor is there a
  tool for running the test questions: that is a button in the app.
- The widget renders the team's and the assistant's lines as markdown — tables, ` ```chart ` blocks and ` ```draft ` texts to copy, no images in a line, links only in a member's line and where a page the assistant read holds the address (`docs/markdown.md#charts`). A visitor's own line is shown as typed.
- Knowledge pages: only pages in the public knowledge base (`public_knowledge` on `create_page`,
  `update_page`, `list_pages`). `update_widget` refuses any other.
- `try_assistant` before switching a widget to `answer`: same pages, same rules, no conversation.
- The signing secret of a signed widget is never in a tool's answer: it signs any visitor in as anybody,
  and an answer ends up in a transcript. An admin copies it from Settings → Widgets.
- See [`support.md`](support.md).

### The landscape, and the question it will not answer

`landscape` takes two dates because a landscape here **is** a date. There is no
"current" document and no "target" document to fetch: every component carries
`live_from` and `live_until`, and both answers are computed from those. Ask for
today against today to describe the estate now; ask for today against next March
to get what is gone, what has arrived, and what the difference costs a year.

What it will not do is guess. A component planned with **no start date** is in
neither answer, and rather than being dropped it comes back in `undated`. Quote
that list: a caller summarising "the future landscape" without it is describing
a plan that is missing the parts nobody has scheduled.

`list_moves` returns `disagrees_with_the_register` on every move, not only the
broken ones. Progress there is read from the components rather than from the
move's own status, so a move marked done while something it named is still
running comes back flagged — and a caller can say "and all of them agree"
rather than inferring it from an absence.

A vendor named on `record_component` that does not exist yet is **created**
rather than refused. It is the one place in this file that makes a row nobody
asked for by name, and it is deliberate: an assistant writing down an estate
should not have to create eleven suppliers first.

### Rates, and the two things that are not negotiable

All four rate tools refuse anybody below **admin**, with
`Rates and cost are visible to owners and admins`. Not a preference: a rate is
close enough to somebody's pay to keep it with the people who set it, and a
project total is a rate anybody can divide back out — one person on a project
and the division is exact. The pull applies the same rule in SQL, so a member's
device holds no rates at all.

And `set_rate` **adds** rather than edits. There is no `update_rate`, on
purpose: an hour is costed at whatever was in force on the day it was worked, so
changing a rate is starting a new one on a day. A tool that overwrote the old
figure would make every previously exported report disagree with the screen,
silently.

Hours nothing costed come back as `unrated_hours` rather than being counted at
zero — the same decision `unallocated` makes in budgets, and worth passing on
when quoting a total.

### Budgets, and the figure a model will misread

Every budget tool is refused with `Budgets is switched off in this workspace` until an admin turns
them on, for the reason `log_time` is: a tool that records money into a workspace where no screen
will ever show it has done something worse than refusing.

Amounts go **in** as text and are read the way a person writes them — `4500`, `4.500,00`,
`4,500.00`, `€4 500` are one amount. They come **out** twice:

```json
{ "variance": 11584950, "variance_text": "€115,849.50" }
```

Minor units to compute with, formatted to quote. Both, because a model asked for "the variance"
quotes whichever it sees first and one of the two readings is out by a factor of a hundred, in a
sentence that will sound equally confident either way.

`allocations` is `{"WEB": 60, "OPS": 40}` — project keys or names, percentages. A key that names no
project is an **error**, not a dropped entry: a split that quietly loses one of its halves charges
the whole cost to the other, which is a wrong number nobody would think to question.

`budget_status` takes `scenario` by name. An unknown one is refused rather than silently answered
from the plan — "what does it look like if the migration slips" answered with the plan is the worst
possible failure of that question.

Every figure comes from the same function the dashboard draws with, so a number quoted here is the
number on somebody's screen. The rules behind them — what `committed` means, why the forecast takes
closed months as they happened, how a cost splits without losing a cent —
are in [`budgets.md`](budgets.md).

### The catalogue, and the two nulls in it

Every product tool answers with the **derived** figures rather than with the rows, because an
assistant handed four price rows and eleven cost rows will do the arithmetic itself and get a
different answer from the screen. The arithmetic is one function in `@kolibri/shared` and both
sides call it.

Two fields come back `null` where a number would be easier to read, and both are on purpose:

- **`price: null` is not `price: 0`.** A product nobody has priced and a product that is free look
  identical as a number and are not the same claim, and everything derived from a price — the
  margin, the contribution, the break-even — is null with it. `retention_outlook` goes one step
  further and names *why* in `missing`, because a bare null is a null somebody guesses at.
- **`break_even.units: null` with a `blocked` reason.** Three ways there is no answer: nobody has
  priced it, every unit loses money — no volume fixes that, and `Infinity` rendered as a large
  number reads as merely ambitious — or the arithmetic wants more seats than a delivery can take.
  The last is the one a spreadsheet never catches, because a spreadsheet does not know about rooms.

Every proportion crossing this surface is a **percentage** and every one stored is basis points,
converted in one place. A tool that takes `5` beside a tool that takes `500` for the same 5% is a
schema nobody can read.

`simulate_product` writes nothing, and `scenario` is the floor rather than the whole answer: the
arguments are laid over it, so "run the summer scenario but with eight deliveries" is one call.
The rules behind the figures — what a `delivery` cost is, why acquisition lands in one month, why a
non-renewing product lives exactly as long as its term — are in
[`products.md`](products.md).

### Labels, and the trap in them

`create_task` and `update_task` take label **names** and create the ones they do not recognise. That
is deliberate — a label is cheap to invent, and refusing an unknown one would mean an assistant
cannot label anything it did not already know about. The cost is that an assistant with no idea what
exists files things under `bugs` beside the `bug` that was already there. Case is forgiven; a plural
is not.

So **call `list_labels` first.** It returns each label with how many open tasks carry it, which is
the number that separates a label the team actually uses from one somebody invented in March.
`project` narrows it to that project's own labels plus the workspace-wide ones — the same set
`create_task` will match against.

### States, and the two ways an unknown one goes wrong

`create_task` and `update_task` both take a state by **name**, and they treat one they do not
recognise differently. `update_task` refuses with an error — a failed move is at least a visible
one. `create_task` falls back silently to the project's default column, so a misspelled state files
the task somewhere unintended and reports success. Both are avoided the same way: read the list
first.

**`list_states` is the answer to that.** It returns a project's columns in board order, and the field
worth reading is `group` rather than `name`. Names are per project; the group is the fixed vocabulary
underneath — `backlog`, `unstarted`, `started`, `completed`, `cancelled` — and it is what every count
and filter in Kolibri is actually computed from. Match on the name when it is an exact hit, and on
the group when it is not.

### Editing the board itself

`create_state` appends a column; `update_state` changes its name, colour, group or WIP limit. Two
things are worth knowing before either.

**`cancelled` has two Ls.** Every "what is finished" count in Kolibri — the board, the project
digest, the cycle burn-down, `list_tasks`, the label counts — is `group_key IN ('completed',
'cancelled')`. A state stored as `canceled` would look perfectly right in the settings screen and be
silently missing from all of them. The American spelling is therefore accepted and normalised rather
than stored, here and in `update_project`'s status.

**There are five groups, not four**: `backlog`, `unstarted`, `started`, `completed`, `cancelled`.
`backlog` is the group the default first column belongs to, so leaving it out would make the one
kind of column MCP could not create the commonest one.

Changing a state's **group** is the consequential edit. It moves no task, but it changes what every
count in the app says about the tasks already sitting in that column — dragging a column from
`started` to `completed` marks that work finished everywhere at once.

### Rules, and the switch that is not there

The order is in the descriptions, because a model reads those and not this page: `list_rules`, since
the rule may exist already; `rule_vocabulary`; `draft_rule`; `test_rule` on a real task; and then ask
the person to switch it on.

**There is no tool that switches a rule on, and none is missing.** A rule goes on acting under its
author's name long after the conversation it came out of. The least somebody can have done is read the
sentence it makes, and the switch in the app is where they do that. So everything saved over MCP is off,
a rule that was running included, and the list in the app says who is waiting: *Drafted by an assistant,
not on yet*. It is decided in `saveRule` by the door the save came through, not in the tools.

**Names go where ids go.** `"states": ["In Review"]`, `"who": ["lead", "Lin", "team:Design"]`. They are
looked up among what the token's owner may open, and what they may not open is answered like what does
not exist, word for word. A step that moves a task takes a kind of column as well, `"group": "completed"`,
which is what a rule for every project should say where the projects name their columns differently.

**What cannot work is refused whole, with all of it said at once**: a field the trigger does not have, a
step that cannot follow it, a name in a text nothing fills, a column that is not there with the ones that
are. Nothing is stored half.

`rule_vocabulary` is made from the lists the editor and the engine use. The line about each field is
typed against the definition itself (`adapters/mcp/rule-words.ts`), so a trigger or a field added there
does not compile until somebody has said here what it is for.

A button pressed over MCP is pressed as the token's owner, and a message it sends to *whoever set it off*
does reach them: they have not seen it happen.

### Cycles, and a status nothing reads yet

`update_cycle` and `delete_cycle` complete the set. Two honest caveats:

**`status` is recorded, not acted on.** The column is in the model and this writes it, but nothing in
Kolibri reads it: which cycle is *current* is worked out from the dates
(`start_date <= today <= end_date`), and that is what `cycle: "current"` resolves through, what the
burn-down uses and what the project digest reports. Setting a status records an intention. **The
dates are the part with teeth.** It round-trips through `list_cycles` so at least it is observable.

**Deleting is soft**, the same delete the interface does: the cycle goes to the trash and can be
restored for `KOLIBRI_TRASH_DAYS`. Tasks in it are kept — they simply lose their cycle — and the
answer reports how many, so nobody has to guess what a sprint deletion just did.

`update_cycle` also accepts `"current"` as the cycle, so "extend the current sprint" needs no lookup.

### A batch is one transaction

`create_tasks_batch` takes up to 100 tasks and files them **all or none**. The reason is not the
round trips. Twenty separate `create_task` calls can fail on the eleventh and leave ten tasks behind
that nobody asked for on their own; an assistant that then retries the list makes ten more. With one
transaction a failed batch leaves nothing, so retrying it is safe and needs no counting. That
includes the effects a database rollback cannot reach: webhooks and push notifications for a batch
are held until it commits, so a failed batch announces nothing and a retried one announces things
once.

Entries land on the board **in the order given** — the batch sits as one block at the top, first
entry first.

Each entry takes exactly what `create_task` takes, through the same code — `quick_add` included — so
a batch cannot quietly follow different rules from a single call. `project` names the project once
and any entry may override it, which is how one call files a feature into `WEB` and its
infrastructure work into `OPS`. An error names the entry: `tasks[7]: Which project?`.

### Relations are written once, in one direction

`create_task_relation` writes a single row. The other task shows the mirror image automatically —
`WEB-1 blocks WEB-2` reads as "blocked by WEB-1" on WEB-2 — so there is no second call to make, and
asking for the mirror image of a link that already exists returns the existing one with
`already: true` rather than drawing it twice.

The five kinds are `blocks`, `blocked_by`, `relates_to`, `duplicates` and `duplicated_by`.
(`duplicate` is understood as `duplicates`, since it is the obvious thing to reach for.)
`blocked_by` is stored as the equivalent `blocks` row — the same statement, in the direction the
planner, the Gantt chart and the scheduling cascade actually read, and the direction that lets a
`lag` mean something.

`blocks` is load-bearing beyond the task detail: the planner and the Gantt chart schedule from it,
and `lag` — whole working days, 0–365 — is the breathing room between a blocker finishing and its
dependant starting. **A cycle of blockers is refused**, because nothing in such a ring can ever
start. Nothing else in the server checks this, since until now the only way to build one was by hand
in the interface, one link at a time, looking at both tasks. An assistant working from a list can
build a ten-task ring without ever seeing it.

### Attachments

`upload_attachment` puts bytes on a task, a page, a decision — anything with a Files section — where
they appear beside the work rather than somewhere only an assistant knows about. It closes a real
gap: an assistant could already write, comment and move tasks, but anything it *produced* — a CSV, a
generated report, an image — had nowhere to go except pasted into a comment as text.

Where it goes has three spellings, and a call may use one of them: `task`, `page`, or `subject` with
`subject_id`. `subject` is one of `project`, `decision`, `cycle`, `module`, `kpi`, `budget`,
`product`, `component` — and it takes an **id**, not a reference. That is the one place this tool
group is less forgiving than the rest of the surface: `find_task` takes `WEB-12` and `find_budget`
takes a name, and there is no such spelling for nine kinds at once. Writing a finder per kind would
have been nine more copies of "may this token see one of these", which is the mistake the rest of
these tools are a correction of. Every listing hands out ids, so a caller always has one.

Content is base64, because MCP carries JSON. That is a genuine cost — the encoding adds a third
again, and the whole thing is a string in memory at both ends — so the upload limit
(`KOLIBRI_MAX_UPLOAD_MB`, 25 MB by default) is enforced against the **decoded** size and checked
before decoding, rather than after allocating the very buffer the limit exists to prevent.

`mime` is optional and guessed from the file name. Input that is not base64 is refused rather than
stored: `Buffer.from(x, 'base64')` skips what it cannot read instead of failing, so raw text handed
to it becomes a short buffer of nonsense — stored, attached, and downloaded later as a corrupt file
with nothing anywhere saying so.

### Attachments, listed and removed

`list_attachments` takes the same three spellings, one at a time — the interface hangs files off all
of them, and a tool that could see half of them would send an assistant looking for a file that is
plainly there. The URLs it returns need the same authorisation as the call; they are not public
links, and on an object-store deployment they become short-lived signed URLs at the moment they are
followed.

`delete_attachment` removes the attachment — the row that puts the file on the thing — and **not the
bytes**. Storage is content-addressed and shared: the same file uploaded to two workspaces is one
blob with two rows, so deleting the blob would take it out from under somebody else. Sweeping blobs
that nothing points at any more is a separate job. It is soft, like every other delete here: the row
goes to the trash and can be restored.

### Attachments, read back

`get_attachment` is the half that was missing for a long time. An assistant could put a file on a
task and could list what was there, and everything it got back for a screenshot was a name and a
URL it has no way to follow — the URL needs the same credentials as the MCP call, and the stdio
bridge forwards JSON-RPC rather than proxying HTTP. So an image on a task was visible to every
person in the workspace and to nothing on this surface: *"look at the mockup on WEB-12"* was a
request Kolibri could not answer.

**An image comes back as MCP's own `image` block**, not as base64 inside the JSON. That is the whole
point of the tool rather than a detail of it: base64 in a text block is a string a model reads, and
an `image` block is a picture a model sees. Text files come back as text — a CSV `upload_attachment`
wrote should be readable by the assistant that wrote it. Everything else is refused **with its URL**,
which is a real answer rather than a shrug: a zip in a tool answer helps nobody, and the file is
still there for a person to open.

The types that come back as a picture are `png`, `jpeg`, `gif` and `webp`, which is narrower than
what Kolibri stores and narrower than what a browser renders. AVIF and SVG are images to the
interface and are not images to a model, so handing one over as an `image` block would produce an
error in the client rather than a picture; SVG is also the type `mime.ts` refuses to render in place,
because a document that can carry script is a document whether or not it admits to being one.

An answer carries at most **5 MB**, and that limit is a constant rather than a setting.
`KOLIBRI_MAX_UPLOAD_MB` says what an operator is willing to *store*, and 25 MB of screenshot is a
perfectly reasonable thing to keep; it is not a reasonable thing to put in a model's context, and
the ceiling that actually applies belongs to the client rather than to the deployment. An operator
raising a number in their environment cannot make their assistant read a 20 MB photograph, and a
setting that looks like it might is worse than no setting at all.

Two ways to name one file. `attachment` is the id `list_attachments` and `get_task` hand out.
`file` is the `/files/<hash>/<name>` URL that an image pasted into a task's description points at —
which is the thing being asked about when somebody says "the diagram in the description", and making
the caller map it back through a listing to find the id of a row whose URL it already has would be
a request whose only purpose is to work around the argument.

Neither is a capability, and the two doors give the same answer. The `attachment` branch asks
`canSeeSubject` about the one row named; the `file` branch asks it about every attachment carrying
those bytes, because a URL is a hash with a name on the end and one tool saying "no" to the id and
"here you are" to the URL would be worse than either rule alone.

`canSeeSubject` is also what `GET /files/:hash/*`, the pull filter and plain REST ask, so there is
one rule rather than four — which is the correction, not a tidying. Three of those four doors had
been written separately, each ending in a `return true` for a case its author had not thought of; two
of those fall-throughs were disclosures and are recorded in `TODO.md`. A hash with no attachment row
at all is still the workspace's, which is the case that must not get stricter: an avatar, a workspace
logo and an image pasted into a chat message are stored with no row, and requiring one would make
every avatar a refusal.

### Labels and project metadata

`create_label` is the deliberate counterpart to the accidental path. `create_task` invents a label it
does not recognise — that is what puts `bugs` next to `bug` — and this one is **refused** when a label
by that name is already usable in scope, which is exactly the collision the accidental path cannot
see. Scope counts: a workspace-wide `bug` and a project-local `bug` look identical on a task, so both
are checked.

`update_label` will widen a project label to the whole workspace but not the reverse: narrowing one
would strip it from the tasks in every *other* project that already carry it, and deleting a label is
a different act that should not happen by implication.

`update_project` takes name, icon, description, status, lead, dates, archived and the column for arrivals. It does **not** take
the key, deliberately. A key is the prefix of every identifier the project has ever minted, so
changing it does not rename `WEB-42` — it leaves that task named after a prefix the project no longer
has. The settings screen allows it because a person doing it is looking at the project; that is not
the position an assistant is in, and the server settles a rejected key silently through `forced`
rather than throwing, so a refusal would not even reach the caller as an error.

### Quick-add syntax, when a person typed the line

`create_task` also takes `quick_add`, a whole task on one line:

```json
{ "quick_add": "Redraw the empty state !high @ada #WEB *design due:friday" }
```

It sets the title, priority, assignees, project, labels, due date and repeat from what it recognises,
and `project` is not needed when `#KEY` names one. The syntax is in [`query.md`](query.md).

**`title` is never parsed, and that is the point.** A tool with a schema should mean what the schema
says: an assistant writing *"Discuss with @ada"* as a title means those words, and a parser that
quietly removed them and assigned the task would be a surprise nobody asked for. `quick_add` is for
the other case — relaying a line a person actually typed, sigils and all.

### Example

```json
{
  "jsonrpc": "2.0", "id": 2, "method": "tools/call",
  "params": {
    "name": "create_task",
    "arguments": {
      "project": "WEB",
      "title": "Cut largest-contentful-paint below 1.5s",
      "priority": "urgent",
      "assignees": ["grace@kolibri.dev"],
      "labels": ["performance"],
      "due_date": "2026-09-01"
    }
  }
}
```

```json
{
  "content": [{ "type": "text", "text": "{ … }" }],
  "structuredContent": {
    "id": "0b8a…", "identifier": "WEB-12", "title": "Cut largest-contentful-paint below 1.5s",
    "state": "Backlog", "priority": "urgent", "url": "https://kolibri.example.com/t/0b8a…"
  }
}
```

Every tool returns both a text block (for models that read text) and `structuredContent` (for
clients that parse), so no client has to guess.

## Prompts

`prompts/list` exposes six workflows that chain the tools sensibly. This is the list a client
shows under "add from Kolibri" — it is **not** the tool list, so a client showing only these and
your wiki pages there is showing you that menu rather than everything the server has.

- **`weekly_review`** *(project?, days?)* — the agenda for a weekly, read out from `prepare_meeting`
- **`meeting_notes`** *(template?, project?)* — start a page from a notes template and fill its own
  sections in from the agenda, keeping its headings rather than inventing content
- **`standup`** *(project?)* — what moved, what is in flight, what is overdue, the top risk
- **`sprint_planning`** *(project?, capacity?)* — propose the next cycle's scope from the backlog
- **`triage`** *(project?)* — propose priority, owner and label for untriaged work, table first
- **`tax_documents`** *(year?, mailbox?)* — comb every connected mailbox for invoices, receipts and
  statements in a period, grouped by supplier, closing with what looks *missing*. It calls
  `list_mailboxes` first on purpose, so the answer can say whether an empty month means nothing was
  sent or nothing was fetched

**`project` is optional on every one.** It used to be required, which meant none of them could
answer for a workspace — "what do we talk about on Monday" is not a question about one project, and
somebody in four of them ran the same prompt four times and added it up. That is the same thing the
report tools were changed for; this is the half that was left behind.

They deliberately ask for confirmation before writing anything.

## Resources

`resources/list` returns wiki pages as `kolibri://page/<id>` with `mimeType: text/markdown`;
`resources/read` returns the markdown. Tasks are readable the same way via `kolibri://task/<id>`.
This lets a client attach a handbook page as context without a tool call.

**Across every workspace the token can reach**, and each entry says which one it came from when
there is more than one. Unlike a tool, this call takes no arguments — so whatever it leaves out is
unreachable from the client's "add from Kolibri" menu, and listing one workspace meant somebody in
two saw half of what they had. A token pinned to a workspace lists only that one's pages, because
the pin is where its owner pointed it; the boundary, for resources as for tools, is `confined`.

Note that this is a different list from the tools. Modules, cycles and everything else are **tools**
and appear wherever your client shows those; resources are pages, and prompts are the three named
below. A client that shows only prompts and pages under "add from Kolibri" is showing you that
menu, not the tool list.

## Permissions

The token owner's permissions apply, always:

- private projects they are not a member of are invisible to every tool,
- guests cannot write,
- a token **confined** to a workspace cannot reach another one, even if the account is a member —
  that includes every token a connector gets through OAuth,
- a token that is only **pinned** uses the pin as the default for a call that names no
  `workspace_id`; a call that names another workspace the account is in reaches it.

Revoke a token in **Settings → API & MCP**; it stops working immediately. A connector authorised on
the web is listed there under its own name and is revoked the same way — the OAuth flow issues an
ordinary token, so there is one list and one button rather than two of each.

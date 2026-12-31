# Security

What this instance defends against, where each defence actually lives, and — the part most such
documents leave out — what has never been looked at.

Nothing here is a certification. Kolibri has not been audited by anybody outside this repository.
What it has had is three reviews written down as they happened, each of which found something real;
the findings are named below rather than summarised away, because a list of controls with no
failures in it is a list nobody tested.

## The threat model, in one paragraph

A self-hosted instance where **anybody may sign up** unless the operator turns that off, and where
signing up gets you a workspace of your own and the admin role inside it. That is the assumption
every rule below is written against. "An admin" is therefore not a trusted person — on an open
instance it is a stranger with a form — and a control that only protects one workspace from another
must hold even when the attacker owns a workspace.

The operator is trusted. Environment variables, the data volume and the container are outside this
model; if they are compromised, so is everything.

## Who may see what

Three questions, asked in this order, in `lib/auth.ts` and `lib/repo.ts`:

1. **Is there a session or a token?** Cookie sessions are `HttpOnly`, `SameSite=Lax`, and `Secure`
   whenever the request arrived over TLS — decided by `lib/origin.ts`, which is the single place
   that knows whether this instance is behind a proxy and what its public address is.
2. **Is this person a member of this workspace, at this role?** `requireWorkspace(ctx, id, role)`.
   Membership is checked before visibility, which sounds obvious and was the first review's finding:
   a "public" project is public *to that workspace*, and `canSeeProject` used to answer the
   visibility question without asking the membership one. A *private* project is its own people's and
   nobody else's: an administrator of the workspace who is not in it cannot open it, and nobody can
   let themselves in. Whoever is in it may invite and take out others, except a guest, who changes
   nothing anywhere. `modules/planning/rules/people.ts` keeps it from ending up with nobody: the last
   one who can invite stays, the lead stays until somebody else leads, and closing an open project
   puts in whoever closed it, and its lead. Taking that last person out of the *workspace* is not
   stopped: nobody can open the project then, and only an export of the whole workspace still has it.
3. **Does the token carry the scope?** API and MCP tokens are `read` or `read,write`. A read-only
   token is refused by every write path, including all 107 writing MCP tools.
4. **Does the row answer for itself?** Most do not — they follow their project, and that is the
   whole of it. Two do: a **secret**, and a **page**, which can be `access: 'private'` inside a
   project everybody can see. `pageIsVisible` in `lib/repo.ts` asks both halves, and it is one
   function rather than five because the fifth spelling of it did not have the second half: the
   bytes behind a private page's screenshot were served to any member of the workspace holding the
   hash, and the filenames mirrored to every device. A hash is a checksum, not a secret — it is in
   the page body, in a browser cache and in an access log — so nothing may rest on nobody having it.
   `GET /files/:hash/*`, the pull filter and MCP all defer to that one function now.

A comment's body is its author's. It was not: `body` was an ordinary synced field with no rule on
it, so `PATCH /api/comments/:id` rewrote a colleague's sentence under the colleague's name and
`DELETE` removed it, for any member who could see the task. The matching rule for a chat message had
been in `chat/rules/chat.ts` since messages became editable; comments were the half nobody had asked
about, because no screen offered the pencil and the screens were not the only way in. A reaction
stays allowed, and is the reason the carve-out needed checking too: comments were also the half of
the pair whose `reactions` map was not reconciled, so a doctored map could clear everybody else's
reactions off a comment while the identical write was refused on a message. One function in
`shared/modules/work/reactions.ts` answers for both now. A note left through a public share link has
no account behind it, so "only the author" names nobody — it is rewritable by no one and deletable by
an admin or owner, who can also revoke the link.

`edited_at` was the client's to claim, on comments and messages both, which is the quieter half of
the same finding. The docblock had said "stamped here rather than trusted" for as long as the stamp
existed; the column sat in the entity's `fields`, which is last-writer-wins and therefore the
client's, so the server's stamp was applied *in addition to* whatever arrived. A `PATCH` carrying
nothing but `edited_at` marked a message nobody had edited, and one carrying a date in the past
buried a real edit. It is `serverOnly` on both now.

A comment is whatever it hangs on, and three doors had only half of that. The pull filter has always
asked a comment's task *and* its page; the REST read of one comment, the comments listing and search
asked only the task half, or only the project, so a comment on a colleague's private page answered
`GET /api/comments/:id` with its text for every member of the workspace — measured on a seeded
instance, against a page that answered 403 — and search returned both the private page and what was
said on it. Leaving a new comment on a page you cannot see was accepted too, because the guard only
looked at comments that already existed. Found while adding pinned comments to canvases, which are
page comments; `page-comments-scope.test.ts` asks every door. A board on a canvas has no access of its
own at all: it is its page's, in the pull, on REST and in MCP (`artboards.test.ts`).

A row may only reference rows in its own workspace. `parent_id`, `project_id`, `state_id` and the
rest are checked at the write in `guardReferences` — not because a dangling reference is dangerous
in itself, but because a shared page renders its children, and without the check anybody with an
account and a page id could publish their own text on a stranger's public share link, under the
stranger's workspace name.

And only rows its writer may read. What a row points at is changed by it: a sub-task keeps its parent out
of a column, a link moves the dates at its other end, a field is asked on every task of its project, an
hour or an invoice is added up where it is filed. So `guardReferences` asks who may see the row for every
column that names one, and for each entry of a list of them (`projects`, `allocations`, an incident's
`tasks` and `pages`), and answers 404 as for one that does not exist. Five things are let through. What
the row named before the write stays editable by somebody who cannot see it. A task somebody has made in
the last ten minutes may still be given its parts and links after a rule has taken it elsewhere. A point
carried into the next meeting names the projects the one it goes on from names, which every member reads
there already. What is left of a button pressed without a connection still names the task it was pressed on,
which a rule may have taken elsewhere by then, for the ten minutes such a press may take. And a row out
of a device's queue is written without what it names in passing, a parent or a sprint, where that has gone
out of its writer's reach meanwhile; it is refused where that is what it is about. The other row hears of it as little as it would of a refusal. See [`sync.md`](sync.md#failure-handling).
`labels` are not asked: a label changes nothing but the row that wears it. A link
between two tasks can have its kind or its lag changed only by somebody who can open both.

**The address of an outgoing webhook is the administrators'.** For Slack, Discord and n8n it is the
whole credential, so owners and admins are sent it and everybody else is sent where it leads:
`https://hooks.slack.com/…`. The registry says so (`addressForAdmins`) and `serializeFor` applies it,
which is the function the pull, the REST list and the REST row all answer through; a delivery error
that quotes the address is shortened with it. No project export contains hooks. When somebody becomes
an admin, or stops being one, the workspace's hooks are sent out again (`webhooks/resend.ts`), so the
device ends up holding what its owner may read. What the server cannot do is take back an address a
person already knows: when an admin leaves, renew it at the service it belongs to. The address of an
*incoming* hook, and the secret an outgoing one signs with, are renewed here, on the hook's card; the
old one stops with that request.

**A key for the receiver is written and never read back.** A hook can carry one header of its own for
an API that asks for it. The value is sealed (`webhooks/key.ts`), it is not on the sync stream or in any
answer, and a receiver's reply that repeats it is shown without it. It is removed when the hook's address
changes to another host, so nobody who may edit the address can send the key to themselves.

**What another system sends is somebody else's data.** An incoming hook lists the calls of the last fourteen
days and keeps the body of the newest alone, at most 64 KB and no longer than that. Both are for administrators who
can also see the project the hook belongs to, and a task or a rule of a private project they are not in
is left out of the list by name. A rule reads a call by dotted paths and nothing in it is ever evaluated.

**A rule has the rights of whoever saved it last.** An automation rule goes on acting when nobody is
looking, so what it may do is settled when it is saved and asked of that person: every project, column and
template it names (`guardDefinition`), with a project they cannot open answered like one that does not
exist. Who happens to set it off later adds nothing and takes nothing away. A colleague who changes a rule
takes it over with their own rights, and cannot save it with a step in it they could not have written. A
rule for every project runs in the projects open to the whole workspace; a private one lets a rule in by
name, for the version somebody in it has read. What sets a rule off is ranked as well: something a stranger
can cause, a public form, a mail, a pull request somebody only opened, can have a task filed and a member
told, and never changes a task that is there. An assistant can write a rule and not switch it on. See
[`automation.md`](automation.md).

**A permission is only worth who may change it.** A column can name the roles that may move work into
it, and that list is the project lead's and the admins' to change — set, clear, or bring along on a new
column — in the write path, so at every door. Leading a project therefore carries a right, and
`lead_id` follows: the current lead or an admin hands it over, and a project with no lead, or whose
lead has left the workspace or is a guest, is anybody's to take. `maySetColumnRoles` and `mayNameLead` in
`shared/modules/planning/schedule.ts` are the rule for the server and for the settings screen.

## What reaches the outside

Two features hand this server a URL that somebody else chose: an **outgoing webhook**, whose address
a workspace admin types in, and a **Web Push subscription**, whose endpoint the browser supplies.
Both are also the classic way to make a server reach what the person asking cannot — the container
beside it, the database on the private network, the metadata service on `169.254.169.254`.

`adapters/webhooks/outbound.ts` is the only way out:

- scheme restricted to `http`/`https`; a URL with credentials in it is refused;
- the name is resolved **before** the connection and *every* address it answers with is checked. A
  name that does not resolve is a bad moment and tried again; a forbidden address is refused for good;
- the socket is then **pinned** to the addresses that passed. Without pinning a name can answer
  publicly for the check and privately a moment later for the connection, and the check was theatre;
- redirects are followed by hand, three at most, re-checked at each hop and **without the original
  headers**, so a public URL that `302`s to the metadata service does not carry the signature or
  the VAPID token with it;
- loopback, RFC 1918, link-local, carrier-grade NAT, benchmarking, multicast and reserved ranges are
  refused, along with every way IPv6 has of spelling an IPv4 address — `::ffff:127.0.0.1`, NAT64,
  6to4.

A **mailbox** is the third: its IMAP host is typed in by a workspace admin as well, and without a
check a mail server that answers "refused", "timed out" or a stranger's greeting is a port scanner
for the network behind the server. `adapters/imap` resolves the host through the same check and
connects to the address that passed, and every refusal reads the same — a name that does not
resolve and one that resolves somewhere private get one sentence — so the screen maps nothing.
`mail-parsing.test.ts` asks loopback, `localhost`, `::1` and the metadata service.

`KOLIBRI_ALLOW_PRIVATE_WEBHOOKS=1` turns off the check for private addresses, for the instance that
genuinely posts to `http://n8n:5678` on its own docker network or reads mail from a server on it. The
scheme, the credentials, the redirects and the pinning stay as they are. Off by default.

**A chat message quotes people.** A hook that posts to Slack or Discord carries a comment's words and
the title of a report a stranger typed into a public form, so nothing in it may address the channel:
Slack's control characters are escaped, `@channel` and its relatives are broken up, and Discord is told
to ring nobody.

**The delivery log names tasks**, and running a workspace is not being in every project of it. An admin
sees that a call went out and how it ended; what it was about only when they could open it.

**A model.** Four features send a workspace's own words to whichever provider the operator
configured, and every one is gated twice — a model on the server *and* *AI assistance* switched on
for the workspace by an admin:

| feature | sent | when |
|---|---|---|
| spec review (`docs/ai.md`) | project name, column, labels, title and description of one task | a person clicks |
| testing brief (`docs/testing.md`) | project name, title, description, sub-tasks, linked feedback checklist criteria, PR metadata (`code_refs`) | a task enters a Testing column (unless an MCP/human brief already exists), or a person clicks |
| board on a canvas | the description typed, the canvas's title, the board being changed, up to two other boards with *match the look* | a person clicks |
| support assistant, *Suggests* (`docs/support.md`) | the conversation, the widget's public knowledge pages, the visitor's allowed facts | a member clicks *Suggest a reply* |
| support assistant, *Answers first* | the same | **a visitor writes** — no member is involved, until a member writes or the widget's answers a day are spent; and the conversation alone once more where a question goes to the team, for its summary |
| support assistant, *Draft an article* | a question no page answered, what the team wrote after it, both without the visitor's name and address, the other open questions, the titles of the public knowledge base | an admin clicks *Draft an article* |

The first two are refused for guests and read-only tokens and rate-limited per person. Assignees,
dates, estimates, comments and attachments are not sent. Nothing about a review is stored; what
survives is whatever somebody chose to apply, as an ordinary edit under their own name. The support
assistant's answers are conversation lines like any other; what it may read is set per widget,
and a visitor is told in the window that an AI answers first and which of their own facts it sees.

The provider URL comes from the environment rather than from a user, which is why it goes out
through plain `fetch` rather than `adapters/webhooks/outbound.ts`: those checks exist for an address somebody
typed into the app, and applying them here would refuse a gateway on the instance's own network,
which is a supported way to run this.

**A board, through a share link.** A shared page is a server-rendered document with no script in
it; a shared canvas or board page is that document framing each board, and each board is served on
its own at `/s/:token/boards/:id` under the board frame's policy (`buildFrameCsp`): `sandbox`, so its
origin is opaque and it can read neither cookies nor storage of this origin, no requests of its own
(`connect-src 'none'`, though it can navigate itself away — see below), framed only by this origin.
The share's variant adds `allow-popups` and
`allow-popups-to-escape-sandbox`, so a link in a board opens in a new tab as on any page — there is
no app around it to open links for it. A board is served only while the link is live and only if it
is on the shared page or a page the share brings. Its pictures are inlined by the server, and only
pictures attached to the board's own page: naming another page's file in a board leaves it a broken
image rather than publishing it. `test/board-shares.test.ts` asks each of these, and fails on each
with its check taken out.

**A saved view, outside the app.** A public link to a view and a view's calendar feed are read as
somebody: the link's maker, the feed token's holder. `tasksMatching` takes that reader as a required
argument and looks only into the projects they may open *now*, so a link made by somebody who has
since left a project no longer shows it. What the view holds is decided by the function the task
list filters with (`viewFilter`), one task at a time; the SQL in front of it only narrows. A link
whose view has been deleted answers *gone* rather than falling back to the project.
`test/viewquery.test.ts` compares the two over several hundred generated filters.

## What comes back in

**HTML.** `renderMarkdown` escapes everything before generating any markup and emits a fixed set of
tags, so there is no sanitiser to get wrong and no parser to confuse. `javascript:`, `data:` and
protocol-relative URLs are refused; external links carry `rel="noopener noreferrer"`. The
Content-Security-Policy (`lib/csp.ts`) is the second lock rather than the first: `default-src 'self'`,
no inline or `eval`'d script, `frame-ancestors 'none'`. It is computed rather than constant, because
a pre-signed download redirects the browser to the object store and that origin has to be named.
One page is framed on purpose: a support widget's `/w/:widget`, served with the same policy except
`frame-ancestors 'self'` and the origins the widget lists (exact, or every subdomain of one domain as `*.example.com`) — see [`support.md`](support.md).

**Artboards — somebody's code, on purpose.** A board on a canvas page is a whole HTML document with
its scripts, so it is the one place this app runs code it did not write. It never runs in the app: it
is drawn in `artboard.html`, inside an iframe with `sandbox="allow-scripts"` and nothing else, served
under its own policy (`buildFrameCsp`): `sandbox allow-scripts`, `connect-src 'none'`, pictures and
fonts from `data:` and `blob:` only, `frame-ancestors 'self'`. The sandbox gives the document an
opaque origin, so it can read neither the session cookie nor the IndexedDB holding the workspace's
offline copy, nor reach into the page that holds it; the policy stops every request it makes.
Measured in Chromium, with a board that tries each: cookie, `localStorage`, IndexedDB,
`parent.document`, `fetch` to this server and to the internet, an image beacon and a popup are all
refused, while its own inline scripts, handlers and `eval` run. What the policy does **not** stop is
the frame navigating itself: `location.href = 'https://elsewhere/?' + what it shows` was measured
reaching the other server. So whatever a board is handed, it can send on — to its author, or to
anybody. What the frame says back is checked for
shape and dropped when it is about an older render (`readMessage`), and the only thing it can make
the app do outside the editor is open an `http(s)` or `mailto` link in a new tab. A board's script can
post an edit message while somebody has that board open in the editor — which changes that board,
which anybody able to post it could already edit. Every render is a fresh frame, so nothing a board's
script left behind survives into the next one. Pictures from this server are fetched by the app,
with the session, and handed in as `data:` URLs — and, because of the navigation above, only those
hung on the board's own page, as in a share. The app asks `/files/…?page=<id>` and the server
answers only for a file whose attachment on that page it recorded itself (`checksum`, which no
client can write), so a board naming another file the viewer may read draws a broken picture
instead of handing it to its author; `page-files.test.ts` asks it with a forged attachment row. Not
measured: Safari, Firefox and the packaged app. See [`canvas.md`](canvas.md).

**Settling a comment.** Anybody who can read a comment may resolve it, or accept or reject it when it
is a suggestion, exactly as they may react to it; its words stay its author's. Who settled it and when
are stamped by the server. Accepting writes into the page or board through the ordinary write path,
as the person accepting, so it is refused wherever they could not have made the edit by hand.

**SMTP.** An address with a carriage return in it is not a badly-typed address, it is a second
command to the relay. `lib/address.ts` refuses control characters, and it is called at the socket —
in `smtp.ts`, where `MAIL FROM` and `RCPT TO` are written — as well as at the form, because an
address can reach the queue from a form, an identity provider, a restored backup or an environment
variable and only one of those is a form. Header *names* are validated as well as their values.

**SQL.** Every value is a bound parameter. Table and column names *are* interpolated — and every one
of those interpolations reads a compile-time constant out of the `ENTITIES` registry, never a
request. `resolve()` in `routes/entities.ts` refuses any entity name not in `REST_ENTITIES`, so the
registry is the only vocabulary a URL can reach. Full-text search is
`WHERE search_index MATCH ? AND (workspace_id = ? OR workspace_id IS NULL)`.

**Uploads.** Auth, membership and write scope on the way in; membership on the way out. The filename
is stripped of `\r`, `\n`, `"`, `\` and `..`; the body is aborted at `KOLIBRI_MAX_UPLOAD_MB` while
streaming rather than after. Only a short list of types is served with its own content type and
`inline` — no SVG, no HTML — and `x-content-type-options: nosniff` is always set. On S3 the same
list decides the pre-signed URL's `response-content-type` and `response-content-disposition`, so an
uploaded SVG downloads from the bucket exactly as it downloads from disk.

## Rate limits

On the routes where guessing is the attack: signing in, registering, looking up an invite code,
opening a share link, posting to an intake form, opening or writing in a support widget, dynamic client registration, the calendar feed, an
incoming webhook's address that nobody issued, the bounce endpoint, and the two places a session is asked to re-confirm its
password. Token buckets in memory; a refusal costs a token too, so hammering after a `429` does not
reset the clock.

Signing in is limited **per account as well as per address** — an address-only limit is blind to one
account being tried from a thousand machines. A code from an authenticator is checked inside that
same request, so it inherits the same allowance rather than needing one of its own.

Because `KOLIBRI_TRUST_PROXY` is on by default, the socket address is charged as well against a much
wider bucket, so an instance published without a proxy cannot have a client invent a fresh allowance
per request. That wider bucket carries every setting of the one it stands behind, including whether
refusals deepen.

**A service with the right webhook address is paced, not kept out.** It has a bucket per hook — 120 posts
at once, then two a second — and a refusal does not deepen it: an alert storm that waits as told gets
through. The strict limit is for tokens nobody issued, per address, and the two do not share: a guesser
cannot use up what a real hook may have. What makes guessing hopeless is the token, 24 random bytes; the
limit keeps the attempt from being noise.

**Changing a password and turning two-factor off** are limited per account. Both re-ask for the
current password, which is the point of them — and that check is a guessing surface the sign-in
form's limit does not cover: whoever holds a borrowed session cookie would otherwise work through a
list at whatever rate the machine allows, with two-factor going off as the reward. It is also the
one unbounded way to spend the process's CPU, because each check is scrypt on the single thread that
serves everybody.

The number of buckets is capped. An address is free to invent, so a flood from a new one each time
would otherwise grow that map until the process died — a limiter that answers a denial-of-service
attempt by exhausting its own memory has chosen the wrong loser. Buckets that have refilled to full
are dropped first, since they are indistinguishable from buckets that were never made; only if that
is not enough does anything still holding somebody back go, closest-to-full first, so an attacker's
own empty bucket is the last thing evicted rather than the first. Eviction is never a way out.

## Accounts

Passwords are scrypt with a per-user salt. TOTP is written against RFC 6238's published vectors, so
it agrees with the phone rather than with itself; recovery codes are stored hashed and are one use
each. Every secret is compared with `secretEquals`, which does not return early at the first
differing byte — `!==` answers "how much of this did you get right", which is a way to learn a
secret one byte at a time. Session and API tokens are 24 random bytes stored hashed, so there is
nothing there to guess at rather than a limit standing in front of the guessing. Sessions are listed in Settings and revocable one at a time.

A browser is authenticated by a cookie, and the cookie is `HttpOnly` so script cannot read it. A
packaged app cannot use that cookie at all: it loads from its own origin — `capacitor://localhost`
on iOS — so nothing the server sets for its own origin is ever sent back. It carries the session
token as a bearer instead, which `authenticate` has always accepted because server-sent events
cannot set a header either. What is new is that a client can now *ask* for that token, by sending
`x-kolibri-client: native` when it signs in, signs up, or changes a password.

It is opt-in for one reason. Putting the token in a response body puts it where script can read it,
which is the whole of what `HttpOnly` buys. A browser never sends the header, so a browser never
gets one, and cross-site scripting on the web client is no better off than it was. What an app gets
in exchange is a credential it has to store itself, on a device whose storage it does not control —
which is a worse place than an `HttpOnly` cookie and the best available on that platform. Signing
out in the app ends that session on the server: `/api/auth/logout` reads the bearer when there is no
cookie, which it did not at first — the phone forgot its token and the session lived on until it
expired. Images inside the app carry the same token in their query, because an `<img>` cannot send
a header; a link that *opens* a file never does, and goes to the share sheet instead. See
[`mobile.md`](mobile.md#uploaded-files) for what that costs. OIDC is authorization-code with
PKCE and nothing else — no implicit flow, no refresh tokens held here — and an address is taken from
the provider only when the provider marks it verified.

The MCP endpoint is an OAuth 2.1 authorization server: RFC 9728 protected-resource metadata, RFC
8414 authorization-server metadata whose `issuer` must match the URL it was fetched from, RFC 7591
dynamic client registration that returns every registered field, PKCE S256, rotating refresh tokens —
except for clients called back on Google's hosts, which ask to keep theirs: a leaked one is good
until it is revoked, and [`mcp.md`](mcp.md) says why that was the better half of the bargain.

## What the reviews found

Written down because the findings are the evidence, and because each one is a shape worth
recognising again.

| Review | Finding | Shape |
|---|---|---|
| Authentication & authorization | `canSeeProject` answered the visibility question without asking the membership one — cross-workspace read, write and delete | A check that is correct in isolation, in the wrong order |
| Authentication & authorization | The session cookie was missing `Secure` behind a TLS-terminating proxy | One signal (is this connection secure) derived in two places |
| Uploads | `files` keyed by hash alone, so the second workspace to upload identical bytes got no row — and a 403 reading back its own file | Content-addressing that forgot content is not ownership |
| Uploads | `presignGet` always asked for `inline` with the uploader's content type, defeating the allowlist on S3 only | A rule enforced on one of two paths |
| Injection | Registration's email pattern allowed a trailing newline (`$` without `m`), and the invite form validated nothing — SMTP command injection through the instance's relay | A regex that reads as strict and is not |
| Injection | A row could reference a row in another workspace, and a public share published it | A missing check found by asking what a *public* surface renders |
| Injection | Outgoing webhooks and push endpoints went straight to `fetch` | SSRF, in the two places a URL is user-supplied |
| Injection | An address written inside an image's address was read by the next Markdown rule, whose `<a href="` ended the `src` — attributes of the author's own on the image, a script among them in a page exported as HTML | Escaping that covered what the author typed and not what the renderer had written |
| Request parsing | A malformed escape in a path parameter or a path for the web build, or a `Host` of `[`, ended the process — one request, signed in or not | A `catch` that began after the first line that could throw |
| Deploy | The address validator refused `kolibri@localhost` — this project's own default sender | Validation that drifted from "is this safe" into "is this tidy" |
| Feature work | A comment's `body` had no rule on it, so any member who could see the task could rewrite or delete somebody else's words; `edited_at` was writable by the client that was meant to be unable to claim it | A rule written for one of two entities that store the same shape — and a docblock describing a guarantee nothing enforced |

Nine of those came out of a review; the last came out of putting a pencil on a comment, which is
worth its own line: the rule was missing for as long as nothing in the interface asked for it, and
the thing that found it was somebody finally asking.

The deploy one is the most useful of the ten. It was introduced *by* a security fix, it broke a
working deployment, and the test suite stayed green because every test used an address invented for
the test rather than the one the project ships. There are now two guards against exactly that: the
SMTP suite runs against the shipped default, and a check reads the `KOLIBRI_MAIL_FROM` fallback out
of `env.ts` and out of every compose file and asserts the validator accepts each one.

**A validator is only as good as the values it is pointed at, and the values most likely to be
missed are the ones nobody types.**

## What has not been looked at

Stated plainly, because the sections above could otherwise read as a claim of completeness.

- **No external audit.** Nobody outside this repository has reviewed any of it.
- **No BITV or WCAG certification.** `check:a11y` and `check:contrast` measure specific things well;
  neither is an accreditation, and neither has been run past a person using a screen reader daily.
- **Denial of service beyond the rate-limited routes.** A large sync push, a deeply nested page tree
  or a pathological filter are bounded by nothing but the process.
- **The client's own storage.** The IndexedDB mirror is a full copy of the workspace on the device.
  Signing out clears it; a stolen unlocked laptop is outside this model.
- **Supply chain.** `npm audit` reports zero vulnerabilities across the tree, and the server has
  exactly one dependency (a workspace link), but nothing here pins by hash or verifies provenance.
  No package count here on purpose: it changes on every `npm install`, so a number would be stale
  before you read it — `npm audit` is the thing to run rather than a figure to trust.
- **Multi-tenancy at scale.** The isolation tests cover two workspaces and one attacker. They do not
  cover an instance with a thousand of each.

## Reporting something

Report it privately through [GitHub's advisory
form](https://github.com/LucaFrankfurt/AIfirstPMO/security/advisories/new), which is a channel that
is not a public tracker and does not need one to be invented in the title of an issue. If you would
rather open an issue, say in the title that it is exploitable and leave the details out of the body.

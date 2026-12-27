# The vault: credentials, per person and per workspace

**Secrets** in the sidebar, once a workspace admin has switched it on in
*Settings → Workspace*. A place to keep the API keys, passwords and connection
strings that otherwise end up pasted into a page or a chat message — where
everybody has them for ever, and nobody can answer who read them.

Off by default, and that switch is a promise rather than a preference: a
half-adopted vault, three keys in it and eleven still in the handbook, is worse
than none, because it makes people believe the handbook has been cleaned up.

## What it protects, exactly

This is the part to read before deciding anything.

A value is encrypted with **AES-256-GCM** under a key derived from the
instance secret, which lives in `.secret` in the data directory and **not in
the database**. It is the same `seal.ts` the SMTP password, a mailbox
credential, a support widget's signing key and the key an outgoing webhook
sends its receiver already use, under a purpose of
its own so that a ciphertext lifted out of one table cannot be opened as a
value from another.

| | |
|---|---|
| A copied **database** | carries no values |
| A **backup**, or a stolen snapshot | carries no values |
| A **workspace export** | carries no secrets at all — the collection is not in it |
| A **synced device**, or its IndexedDB | carries labels and never a value |
| An **API token**, however broad | reaches values only through one route, which logs every use |
| The **search index** | never sees a value, and never a name |
| **MCP** | carries labels and nothing else — no value, no mask, and no tool that asks for one |
| An **environment** a member may not open | is not mirrored, not listed and not revealed to them, at any of the five doors |
| The **operator** of this server | **can read everything.** They have the database and the key file beside it |

That last row is the honest one and it is on the screen too, not only here.
Self-hosting means the person running the server can read what is on the
server; a vault that implied otherwise would be worse than a page, because a
page at least looks like what it is. If you need a secret your own operator
cannot read, it does not belong on your own server — it belongs in a hardware
token or in somebody else's hosted vault, and this feature is honest about not
being either.

What it *does* buy is the thing that actually goes wrong: a credential in a
page is in every export, every device mirror, every search result and every
backup, readable by anybody who can read the page, for ever, with no record.
None of that is true here.

## Who can read one

The same three words a page uses, because it is the same question and learning
a second vocabulary at the moment you are filing a production key is the worst
possible time:

| | |
|---|---|
| **Everyone in the workspace** | every member can reveal it |
| **The project it belongs to** | only people who can see that project |
| **Only me** | its author, and nobody else — including an owner |

`Only me` has no override and is not going to get one. An admin who needs a
colleague's key asks the colleague. The one place this is visible is the audit
log: a reveal of a private secret is recorded as having happened, without its
name, so anomalies are still visible and the name is still nobody's business.

A secret set to *the project it belongs to* with no project chosen falls back
to **Only me** on the way in, on every path — the interface, the API, an
import. `project` on a secret in no project reads as "the project it is in",
there is none, and the fallback that felt natural would have put it in front
of the whole workspace.

## Reading one leaves a mark

That is the difference from a page, and it is the point.

`POST /api/secrets/:id/reveal` returns the value and writes an audit row: who,
when, which secret. **⋯ → Who has read it** on any row answers it in a line;
the full record is in the workspace audit log, where an admin already looks.
The row itself carries `last_used_at`, which syncs — so a secret nobody has
touched in a year is visible in the list without asking anybody anything.

A reveal is a `POST` rather than a `GET` on purpose. A GET is a thing browsers
prefetch, proxies cache and servers write into an access log with its full
path; a reveal is an act with a consequence and should look like one on the
wire. It also writes, and a GET that writes is worse than a POST that reads.

On screen the value appears for **45 seconds** and then goes. That is not a
security property — anybody looking at the screen has already read it — it is
for the tab left open on a shared machine and the screen share started two
minutes after somebody copied a key.

## Rotation

A secret can carry a cadence: *rotate every N days*. With one, the list says
when it is due and shouts when it is late; with `0`, nothing is said at all.

This is deliberately the loudest thing on the screen, because it is the actual
risk in a shared vault. The encryption is arithmetic and it works. The
contractor's database password from two years ago is what gets somebody in.

## What it is made of

| | |
|---|---|
| `packages/shared/src/modules/secrets/secret.ts` | the kinds, the rotation arithmetic, the mask — everything about the *label* |
| `packages/server/src/modules/secrets/rules/secrets.ts` | the invariants, and `canSeeSecret` |
| `packages/server/src/modules/secrets/routes/secrets.ts` | the three routes a value has |
| `packages/web/src/modules/secrets/routes/secrets.tsx` | the screen |
| `packages/server/test/secrets.test.ts` | the six absences, one test each |

The **label** is an ordinary entity. It syncs, it merges per field, it works
offline, it appears in the audit log, it has the five REST routes every entity
gets. Only the value is special, and it is special in one way: it is listed
under `secret` in the registry, so `serialize` cannot emit it and no client can
write it. Everything else follows from that one line.

## The API

```
POST   /api/workspaces/:ws/secrets     the row and its value, in one call
PUT    /api/secrets/:id/value          rotate it
POST   /api/secrets/:id/reveal         read it once, and be recorded
GET    /api/secrets/:id/history        who has read it
PATCH  /api/secrets/:id                the label — an ordinary entity route
```

**Creating one needs the network**, and it is the only row in this application
of which that is true. Everything else is written optimistically on the device
and synced afterwards; a secret's value has to be sealed with a key the browser
does not have, so it cannot be. The first version did create the row locally
and then ask the server to seal a value for it — which asked the server about a
row it had never heard of, answered `Secret not found`, and left a fresh orphan
row behind on every retry. One request that either happens or does not is the
honest shape.

Everything *after* birth is ordinary: renaming it, moving it, changing who it
is for and deleting it are optimistic writes that merge per field and work with
no network, like any other row.

## Environments

The same key holds a different value in production than in development, and
that is a row rather than a string on every secret. A workspace starts with
four — `production`, `staging`, `development`, `shared` — which are not a new
vocabulary: the infrastructure register has spelled an environment those four
ways since it was written, and a product where a component sits in `production`
while its credential sits in `prod` has taught two words for one thing. They
are ordinary rows once seeded: rename them, delete them, put `qa` beside them.

Stored untranslated, unlike everything else a workspace is seeded with. An
environment is a word a machine will be handed — a deploy script asking for
`--env production` — and a German workspace whose environment is called
`Produktion` is a workspace whose deploy script does not run. The interface
translates the four it knows for display; the row keeps the machine word.

### There is no fallback, and that is the point

A secret asked for in `production` that exists only in `development` is **not
found**. The other design — a base environment, overridden per environment —
reads as convenience and fails as a development process holding the production
Stripe key, because the value that was right was the one nobody remembered to
override. A "not found" is a deploy that stops; a silent fallback is a deploy
that succeeds against the wrong database.

A secret meant for every environment has **no** environment, which is a
different statement and is spelled differently. `null` is not a wildcard: it
neither matches a filter for `production` nor collides with a secret that has
one.

### Names are unique per project and environment

`STRIPE_KEY` can exist once in production, once in development and once with no
environment at all. A second one in the same place is refused, because a
machine asking for a name should get an answer rather than a choice.

Enforced in the write path rather than by a `UNIQUE` index: the index cannot
express "among the rows nobody has deleted", and it would fail the migration on
any database that already holds a pair. Rows that already collide are left
alone until somebody writes to one.

### Who may open one

Each environment carries a floor — everyone in the workspace, administrators,
or the owner. It is a **second axis**, not a fourth value of `access`:

| | asks |
|---|---|
| `access` | who this secret is for — the workspace, a project, or its author alone |
| the environment | which environment's value this is |
| `min_role` | which rank may open that environment at all |

A reader has to pass all three, which is the conservative direction: an
admin-only `production` does not hand anybody somebody else's private secret,
and a private secret does not open production to its author. The floor is
applied at every door — the single-row read, the listing, the reveal route, the
sync filter and `list_secrets` — from one function and one SQL clause that
mirror each other. An environment a member may not open is not mirrored to
their device at all, so its names are not on their laptop.

Setting one up is an administrator's, and the sharp reason is not creation but
`min_role`: lowering `production` from owner to member opens every credential
in it at once, and a member who could do that has an admin's power spelled as
an ordinary row edit.

### Deleting one

Refused while it still holds anything, with a count. The alternative is a
secret in an environment that no longer exists: invisible in every filter and
refused by every reader, which is a vault quietly losing rows rather than
warning about them. Renaming is free — everything points at the id.


## What an assistant is told

This section said *no MCP surface, not even a list of names* — an assistant
that can name your secrets is an assistant whose transcript names your secrets,
easy to relax later and impossible to un-leak. That was the right default to
ship and it is not the right permanent answer, because the question a vault
exists for is one no screen can answer for somebody who is not looking at a
screen: **which of our credentials has nobody rotated since the contractor
left.**

So there is exactly one tool. `list_secrets` returns labels — a name, a kind,
who each is for, when it was last rotated and whether that is overdue — sorted
with what is late first, and counted. It takes the same `canSeeSecret` the REST
listing takes, so a private secret reaches its author and nobody else, and it
refuses a guest with the same sentence rather than showing them an empty vault.

What it does not return is the interesting half:

- **No value.** The query does not select the column, so the sealed bytes are
  not read out of SQLite at all. The seal is the second line of defence here
  and the missing column is the first.
- **No mask.** `maskSecret` shows the last four characters, which is how a
  provider's console lets you tell four keys apart. The REST listing does not
  carry it either — only the two write routes echo it, to the person who has
  just typed the value in.
- **No writing.** Rotating a credential from a chat window should require the
  screen it is kept on.

### The surface that was there while the paragraph said there was none

Worth writing down, because absent tools were not enough. The vault records
every set and every reveal in `activities`, which is an ordinary table, and two
report tools were reading it without knowing whose rows they were:
`changes_since` answered "what did we get done last week" with
`revealed:secret: 2`, counted against the person who did it, and
`project_status`, for a secret kept under a project, listed its **name** among
the project's last twenty changes. No value in either, and still exactly the
thing the document promised there was no way to ask for.

Both queries now skip rows carrying a `secret_id`. The test beside them asks
*every* read-only tool the same question and names `list_secrets` as the one
exception — so the third tool to join that table fails a case rather than a
promise.

## What is deliberately not here

- **No sharing outside the workspace.** A share link renders a page for a
  stranger; there is no version of that for a credential.
- **No value over MCP, and no mask either.** There is one vault tool,
  `list_secrets`, it is read-only, and what it returns is labels — see below.
  A value has no tool, no argument and no route; `maskSecret`'s last four
  characters are four characters of a credential and do not go into a
  transcript either.
- **No end-to-end encryption.** It would mean a key derived from a password,
  which means losing every secret when somebody resets one, and it would still
  not protect against an operator who serves the JavaScript. The honest version
  of that promise needs a client this project does not ship.
- **No generated passwords.** A generator is one line and belongs where the
  password is used, and every browser and every operating system now has one.
- **No files.** 64 KB is the ceiling, which fits a certificate and not a
  keystore. Files have a place in this application already, with thumbnails and
  a storage backend, and it is not this one.

# Offline and sync

The promise: **you can work with no connection for as long as you like, and when you come back
nobody's changes get lost.** This is how that is implemented, and where the edges are.

## Data flow

```
write in the UI
   │
   ├─► store map (instant re-render)
   ├─► IndexedDB (survives a reload)
   └─► outbox  ──► POST /api/sync/push ──► SQLite
                                             │
       IndexedDB ◄── GET /api/sync/pull ◄────┤ seq > cursor
                                             │
       "pull again" ◄──── SSE /api/sync/stream
```

## Stamps: hybrid logical clocks

Every mutation carries an HLC stamp: `<millis>-<counter>-<clientId>`, base36, zero-padded so plain
string comparison is the correct ordering.

```
0mfk2p8x1c-0000-a3f9d201
└ wall clock ┘ └ tick ┘ └ node ┘
```

The counter breaks ties inside the same millisecond; the node id breaks ties between clients whose
clocks agree exactly. Observing a remote stamp advances a local clock that is *behind*, so such a
device converges after the first exchange — but nothing walks back one that is *ahead*, and a
browser five minutes fast would win every merge for as long as its clock stayed wrong. Which is why
the wall clock in a stamp is not the browser's own; see below.

## One clock, and it is the server's

Every instant Kolibri stores is stamped by the server: `created_at`, `updated_at`, an activity line,
a notification. The browser used to render them against its own clock, and where the two machines
disagreed the difference appeared on every relative time in the interface at once — with a server
five minutes behind, a task saved a second ago read "vor 5 Minuten", and so did the comment under it
and the page beside it. It was reported as a formatting bug, and no amount of rounding could have
fixed it: two clocks were being subtracted from each other.

So the client measures the difference rather than assuming it away:

- every JSON response carries the server's own `Date.now()` in `x-kolibri-now` — `send()` in
  `kernel/platform/http.ts`, exposed to other origins so the packaged app can read it too;
- `api.ts` hands it to `kernel/sync/clock.ts` along with the moments the request left and its answer
  came back. The server read its clock somewhere between the two, so the midpoint is the estimate
  and half the round trip is the error — milliseconds, against labels that speak in minutes. The
  requests that carry a file are left out, being the only ones whose round trip is the transfer;
- `now()` is that corrected clock. Everything that asks *how long ago* reads it, everything this
  device stamps optimistically is written on it — `updated_at` in the store, `created_at`,
  `started_at` on a running timer — and so is the HLC above;
- absolute times deliberately do not. "14:32" and "Tuesday" are read off the wall behind the person
  reading them, and that wall is the device's own clock.

The offset is remembered in `localStorage`, because an app that starts offline has no response to
measure and the device clock is the one in question. The first response replaces it.

Which of the two clocks is *wrong* is not decidable from either end and does not have to be: the
rows are stamped on the server's, so that is the one they are read on. A server whose clock is
actually wrong is still worth fixing — it is in the logs, the sessions and the certificates as well
— so the sync pill says what the difference is, once it is a minute or more. On the pill rather than
in the instance settings because it is a fact about *that device*: the admin reading those settings
would be shown their own laptop's error as if it were the server's.

### An age has to keep being true

The other half of a relative time, and it was wrong for a plainer reason: it is worked out once,
while the component renders, and never again. It is right when it is drawn and starts lying
immediately afterwards — a notification list opened before lunch still says "vor 2 Minuten" when
somebody comes back to it, and nothing about that looks broken enough to report.

`kernel/design-system/minute.ts` is one interval for the whole app. A component that renders an age
calls `useMinute()` once at the top and ignores the value; the subscription re-renders it every
minute, and the timer only exists while something is subscribed. A backgrounded tab gets a tick of
its own when it comes back, because every browser throttles timers in one — which is exactly the tab
whose ages are furthest out of date and about to be read.

`packages/web/test/stale-labels.test.ts` holds every file that renders an age to it. That is worth a
test rather than a convention because the failure is invisible while anybody is looking at it:
nothing throws, nothing is misaligned, and no review catches it, because reviewing a screen means
looking at it for a minute rather than leaving it open for an hour.

## Merging: last writer wins, per field

Each row stores a `clocks` JSON column mapping field name → stamp of the write that produced it.
When a mutation arrives, `writeEntity` compares stamp by stamp:

```ts
for (const [field, value] of Object.entries(patch)) {
  if (!hlcGreater(mutation.hlc, clocks[field])) continue; // stale, drop this field only
  values[field] = value;
  clocks[field] = mutation.hlc;
}
```

Consequences worth knowing:

- Alice renames a task offline while Bob changes its priority offline. Both survive — they touched
  different fields.
- Alice and Bob both retitle the same task offline. The later stamp wins; the earlier title is gone
  from the row but visible in the task's activity trail.
- Deletion is a field too (`__deleted`). An edit stamped *after* a delete resurrects the row, which
  is what people expect when someone deletes a task while a colleague is still working on it.

Rows are soft-deleted (`deleted_at`), so a delete syncs like any other change instead of leaving
peers with a row they can never learn about.

### Rules are saved whole

One thing is not merged field by field: what an automation rule says. A rule is one thought, and half of
one person's joined to half of another's is a rule neither of them wrote. So `definition` is
`serverOnly` in the registry and has a door of its own, `POST /api/workspaces/:ws/rules` and
`PUT /api/rules/:id`, which takes all of it and the `saved_at` it was edited from. A save that is out of
date is a 409 with what the rule says now. Switching a rule, naming it, ordering and deleting it are
ordinary writes and go through the outbox like any other, so those work offline and saving a rule does not.

**An app has to say that it can read them.** One from before rules were definitions would draw such a rule
as an empty form and, if somebody saved it, write the old columns over it. So the pull takes
`knows=rules`, and without it a rule with a definition is sent as one that was deleted, which every
version knows how to show. A newer app says it, and starts from cursor `0` once when it begins to, because
the rules it was not sent are behind the cursor it has. What a client knows is kept beside the cursor for
that comparison. The next change old apps cannot survive has a word to add there.

The mirror is the browser's and not the tab's. On the day of an update a tab that still runs the old app
writes into the one the new app reads, and what it writes there for a rule is the deleted row it was sent. So
a mirror that holds a rule which says it is a definition and has none is read from `0` as well.

## Cursors: one monotonic counter

Every write bumps a global counter and stamps the row with it. A pull is then a range scan:

```
GET /api/sync/pull?workspace=<id>&since=<cursor>
→ { changes: { task: [...], page: [...] }, cursor: 4711, hasMore: false }
```

Clients persist the cursor next to the data. A fresh client starts at `0` and receives the whole
workspace; a client that was offline for a week receives exactly what changed. If one entity has
more than 2000 rows to send, the server truncates the whole response at the last fully-covered
sequence and the client immediately asks again — so a page boundary can never hide a row. A page
never ends inside a sequence either: rows written in one go may share one, and since the client goes
on behind it, all of them travel together, however many they are.

`hasMore` is **stated, not inferred**. The server asks for one row more than a page and so knows
for certain whether it truncated; a client guessing from "was any page exactly full" is right until
a workspace has exactly one page of changes, and being wrong there means it stops syncing without
saying so.

Permission filtering happens inside the pull query: private projects a user is not a member of are
excluded there, not in the UI.

One entity is not scoped to a workspace at all, and one may be scoped to none: a `user` is not owned
by an organisation, and neither is a direct conversation — it is between two people who may share no
workspace, so it carries none and comes down whichever workspace the device has open. The entities
allowed to do that are marked `crossWorkspace` in the registry. What keeps it safe is the row-level
filter beside it: such a channel is always private and its two members are read out of its id, so
having no workspace widens *where* it is delivered and never *to whom*.

That filter has a consequence worth stating, because it is not obvious and it cost a real bug:
**widening what somebody may see does not, by itself, send it to them.** A row that was invisible
while a device walked past its sequence stays invisible for ever, because the range scan will never
reach back for it. Whatever grants the access has to restamp the rows it just revealed. The case
that found this was somebody joining a workspace they had already had an account on: the membership
row was new and arrived, and their `user` row was old and did not — so they turned up on everybody
else's screen as a raw id with no name behind it. `addMember` restamps the user now. Anything else
that widens visibility owes the same. So does anything that *narrows* what is in a row: a webhook's
address is sent whole to admins and as its host to everybody else, and a change of role restamps the
workspace's hooks, or a former admin's device would keep the address it had.

Some rows reach a device because of a role: rates go to administrators, and meetings, incidents, reports
from outside and the vault's labels to members and not to guests. A change of role restamps all of them,
and so does another floor on an environment the labels in it. To somebody a restamped row is no longer
for, it goes out as a `purge` with the reason `role`, which names the row and says nothing else, and the
device drops its copy. `BY_ROLE` in `kernel/sync/by-role.ts` is the list, and what a new kind of row
with a role in its pull filter has to be added to.

Everything else reaches a device because of the place it is in, and `kernel/sync/by-place.ts` does the same for
those places: a project that is opened or closed, somebody who is let into one, taken out or let back in, a task
that is carried into another project, a page that becomes its author's alone, a budget, a KPI, a sprint or a
milestone whose projects change, a private conversation whose people do. Where more people may see it than before,
it and everything that hangs on it gets a new sequence, once at the end of the transaction, and comes down as if it
had just been written.

Where it is one person who was let in, into a private project or a private conversation, the rows stay where they are,
because everybody else has them. `opened_to` says who it was, what they were let into and which rows were there, a line
for every page of them, and only that person's pull brings them.

Where fewer may see it, `closed_to` says who is meant and what: a line for each person who had it and does not have it
any more, or one for everybody where everybody had it. A pull that passes such a line tells its reader which rows in
there they may not see now, as `purge` with the reason `place`, and nobody else hears that there is anything. What was
somebody's own in there, a private page or a vote in a secret ballot, is not told of either. The rows are asked with
the pull's own filter as they are at that moment, so what came back, or is in sight by another way, is left alone, and
a device that was away through several of these gets the outcome. The line needs no other row, so it holds when the
trash is emptied before the device is back; and what is carried out of a place takes the lines of those who had lost
that place with it. Told are ids and nothing else, also of what has come in there since.

A device that begins with nothing has nothing to give back. It says `fresh` with every page of its first pull, the
`upto` of the first answer, and is spared what was opened and closed before that.

What hangs on what is `ABOVE` in that file, and a new kind of row whose filter asks about another row has to be added
to it; what a row asks besides its place is `ITS_OWN`. What somebody had changed in there and not sent yet is refused
when it arrives, and stays in the list of changes that were not saved with the name of the task. What
somebody was still writing on a task stays in its pane, to be copied, and a new task stays on its sheet until
another project is chosen.

## Push: idempotent by construction

Mutations have client-generated UUIDs. The server records applied ids in `applied_mutations` and
ignores repeats, so a push that succeeded but whose response was lost cannot duplicate anything on
retry. Ids older than 30 days are swept.

The response carries `patched`: fields the server decided (task identifiers such as `WEB-42`,
default states, `completed_at`). The client shows an optimistic `WEB-?` placeholder until that
comes back.

The outbox coalesces: a queued write to a row is dropped when a newer one rewrites every field it
carries, so a page saved two hundred times offline is one CRDT state to push, not two hundred. A
partial overlap is left alone, and so is the first queued write to a row the server has not sent
yet, which may be its create. So is everything before a write that stays, because that one may rest on
it: a move into a column that asks for somebody is refused when the assignee written before it has been
folded into one written after. A push carries at most 200 mutations and 4 MiB, half the server's
body limit.

**One act is one announcement.** A change to a selection is one write per task, and `together` in
`kernel/sync/store.ts` holds back everything that follows from a write until the last of them: the screen
is redrawn once, the queue and the rows are saved in one IndexedDB transaction, and the status is said
once. Each write can be read right after it all the same.

**What the server will decide is shown before it has.** `touched_at` and `state_since` are the server's
to write, and an undo puts them back by its own trail. The device does the same to its copy, without
queueing it, so the lists to clear up from are right on a train too; the answer, when it comes, replaces
the guess.

**One kind of entry is no edit.** A button pressed without a connection changes the task on the device,
and what only the server can do, a message, a new task, a call, stands behind those edits as a mutation
with a `press` and an empty `patch`: the button, the task, the steps that are left, the answers, and in
`after` the ids of the edits it belongs to. The server carries it out in the same transaction that
remembers its id, so it happens once like everything else here. It is refused with the edit it belongs
to, and when the button has been changed or switched off since. Whether the button is for the task is asked when
the first edit of the press arrives, before it is written, because the press itself may take the task out of what
the button is for. Nothing the device says takes the place of that. The same answer holds where a rule has handed the
task on by then to people the writer is not among: with a connection the rule hears of a press when all of it is done,
so the comment and the message still go out, for the ten minutes a press may take on its way and for nothing but what
the button does. The task itself is not changed again. What it files and whom it tells as the lead go by the project the
press left the task in, also where a rule has carried it on to another one since. The app sends the same id with a press it
hands over directly, so one whose answer was lost on the way can be queued without being done twice.
A comment said with the button names the same edits in an `after` of its own and is refused with them.
An edit a press waits for is not coalesced away. An undo takes the press out of the queue first and then
writes the way back, so the edit is folded into that and the server never hears of it; a comment said with
the button goes the same way while it has not left. What has been sent without an answer counts as out until one
names it: a server may have done all of it and only the answer got lost, also of what a page sends off as it is left.
Then an undo says that the message may be on its way, and the comment is deleted there and not forgotten here.
Deleting a row the server has never heard of is no error. See [`automation.md`](automation.md#buttons).

## Failure handling

| Situation | Behaviour |
|---|---|
| Offline | Status pill switches to *Offline · N queued*; writes keep working |
| Back online | `online` event triggers flush → pull → reconnect SSE |
| Server error / 5xx | Exponential backoff 1s → 30s, outbox untouched; one retry is pending however many requests failed |
| No answer (a half-open connection) | Every sync request has a timeout (`ANSWER_WITHIN` in `sync.ts`) and then fails into the same backoff; one push is on the wire at a time, and a flush asked for meanwhile follows it |
| Session expired (401) | Mirror and outbox are kept, a sign-in prompt appears, the outbox flushes after the same person signs in again. Every mirror on the device downloads again from cursor 0 on its next start, because restoring a snapshot signs everybody out and an older cursor would skip rows |
| Signing out on purpose | Deletes this person's mirrors and outboxes on the device, after one last flush; if anything is still queued, a confirmation says how many changes would be lost |
| Workspace switch, or a second tab | Each person and workspace has its own IndexedDB (`kolibri:<user>:<workspace>`), so nothing is cleared. A pull or push still on the network for the previous workspace is dropped when it answers |
| Mutation rejected (e.g. permission) | Reported in `rejected[]` with the status the error would have had, and the rule's `code` where it has one. A refusal leaves the outbox and its row is re-read, but the change is kept on the device with its reason, and the status pill counts it until it is copied or dismissed. The list names the row the change was made to when the change itself carries no words, a button is one line with every task it was pressed on, and a code the client has words for (`refusalText`) is said in the reader's language; any other reason is the server's own sentence. A 5xx (a locked database, say) is not a refusal: it stays queued and is retried with backoff |
| A new task in a column that does not take it (any more) | Filed where the project's new tasks start, with everything else it says. `rejected[]` names it with the code `filed_at_start`, and the device keeps the column as the one change that was not saved |
| A row names something that is out of this person's reach by now | What the row is about decides. A comment on such a task, a line in such a budget or anything filed in such a project is refused. What a row names beside that is left out of it: the parent, the sprint and the milestone of a task, the page above a page, the task an hour was spent on, one of several projects, a reviewer who cannot open the project any more. A new row then has nothing there, an edited one what it had, `patched` says which, and the rest is written. `BESIDE` in `repo.ts` is the list. An edit that was about nothing else is refused |
| Push refused as a whole (403) | Not a member any more, or a read-only token: the outbox is kept and not resent until the next start; the status pill says why |
| Push too large (413) | The batch is halved until it fits, which also finds a proxy's lower limit. One mutation too large on its own is dropped like a rejection and reported, instead of blocking the queue behind it |
| Tab in background | Polls every 60s; pulls immediately when it becomes visible again |
| News while a pull is on the wire | One more pull follows it: what the news is about may have happened after the server answered |

## Deletion, and the end of it

A delete stamps `deleted_at` and the row keeps syncing. That is not squeamishness — it is the only
way two devices ever *agree* something is gone. A row that simply vanished from the server would
still be sitting in every client's IndexedDB, with nothing to tell them otherwise.

Which means emptying the trash cannot just drop the row either: every device holding the tombstone
would keep showing it in its own trash, with a button offering to put it back. So a purge writes a
**`purge` marker** in its place — `{ entity, row_id, reason }` — and that marker syncs like anything
else. A client applying one deletes its copy of the row the marker names, from the store and from
IndexedDB, and does not keep the marker.

The markers are small and are kept. They are the only remaining record that the thing was ever here,
and dropping them would bring the original problem back one level up.
One goes only when the thing is there again: a file that is read in a second time gives a task the id it
had, and a marker beside the row would have every device drop it, new ones as well.

What this does not fix, and does not claim to: a device that has been offline since before the purge
still holds its copy. It drops it the moment it syncs. Until then the bytes are on that device —
which is true of anything anybody has ever had a copy of.

### What a project takes with it

A task's `project_id` is `NOT NULL`, so a task whose project is gone is not a
task with a missing field — it is structurally an orphan. Deleting a project
therefore tombstones everything that points at it: tasks, pages, cycles,
modules, states, labels, views, budgets, KPIs, secrets, share links, and a
child project, which in turn takes its own. The list is read from the registry
rather than written out, so an entity added later is carried without anybody
remembering to come back for it.

`activity` is left behind, deliberately: the log is the record that any of it
existed and who did what. A deletion that erased its own history would be the
one kind nobody could audit afterwards.

So are its people. Who is on the list of a private project is who may open it,
and in the trash that is who may put it back: its last person finds it there,
on their device and over REST, and nobody else hears of it. The list goes when
the project is emptied out of the trash, and with it whatever hangs on a row
that goes for good without having been deleted itself, like what was said in a
conversation or under a page.

**Nobody deletes work in a project they cannot open.** A sub-task somebody has
moved into a private project, or a private project below another one, stays when
the thing above it is deleted by somebody outside. Nothing is written into it:
it still names what is above it, is listed as a task of its own as long as that
is in the trash, and is back in its place when that is back. Deleted by somebody
who is in both, it goes along and comes back with it, whoever does the restoring.
The same holds for moving a task, whose sub-tasks elsewhere follow only where
whoever moves it can see them.

None of this cascaded until it was measured, and the visible half was merely
odd — a task stayed in every list, in every report and on every device while
`list_projects` and every project-scoped call refused the project it named.
The half that mattered was invisible: `purgeable()` collects rows carrying a
`deleted_at`, and those rows had none, so **emptying the trash removed the
project and left its contents behind permanently** — unreachable, unrestorable
and un-purgeable, in every workspace where a project had ever been deleted.

**Restoring takes back exactly what that deletion took.** The cascade stamps
its rows in the same transaction as the project, so restoring un-deletes what
carries a `deleted_at` at or after the project's own — and a task somebody
binned last week, being older, stays binned. The one case it reads wrong is a
row deleted in the same millisecond as the project, which comes back with it:
a bounded and harmless mistake, next to keeping a separate list of what was
taken and having to keep *that* in sync too.

Two consequences worth stating rather than discovering.

**A cascade is silent to webhooks, and this paragraph said the opposite until
it was measured.** It claimed that deleting a large project fires a burst of
`task.deleted` calls, "and that is the honest signal". It fires none. The
cascade writes with `system: true`, so the server's own deletions are not
refused by guards written for people, and `afterWrite` returns before the
committed listeners on a system write — the reading that produced the wrong
sentence stopped at `fireWebhooks` and never reached that line. Deleting a
project with two tasks, a page and a nested project produces exactly one event.
So a receiver that mirrors tasks must subscribe to **`project.deleted`**, which
carries the counts for that reason; `task.deleted` will not tell it. See
[`api.md`](api.md#integrations).

**Rows orphaned by a deletion from before the cascade existed are still
orphaned.** Nothing sweeps them up on upgrade, because a migration that
silently mass-deleted historical content is worse than the inconsistency it
tidies.


## Testing it

`packages/server/test/api.test.ts` covers the parts that are easy to get wrong:

- a replayed push does not create a second task,
- concurrent field-level edits merge as described above,
- a delta pull returns only what changed,
- private projects never appear in another member's pull.

`packages/web/test/outbox.test.ts` covers what stays on the device: the outbox across a 401, a
workspace switch and a pull answering late, coalescing, and pushes refused as too large or forbidden.

`scripts/smoke.mjs` drives a real browser: it creates a task, switches the context offline and
verifies the app still renders from IndexedDB.

## Page bodies: the one field that is not last-writer-wins

Everything above is per-field LWW, and for a title or a due date that is the right answer: the field
has one value and the newer one is it. A page body does not work like that. Two people typing at
once both have something to contribute, and picking one of them files the other in history — nothing
is *lost*, but somebody's paragraph disappears from the page they were looking at, which is a merge
in name only.

So `pages.body` carries a **text CRDT**, and the write path merges it instead of replacing it. The
registry says so — `crdt: ['body']` on the page entity — and both the server and the client store
honour it, though not in quite the same way. The server always merges: a body arriving from a
device is one of several contributions and none of them is the loser. A device merges only while
it is holding something the server has not seen, because the merge is there to protect an unsent
paragraph and there is nothing else it can protect — with an empty outbox the row that arrived is
simply what the page is. See *A copy that has gone wrong*, below, for the day that distinction was
not being drawn.

**Why a state-based one.** This engine syncs *rows*, and every row reaches every device exactly once
in any order. That is an unusually good fit for a state-based CRDT, where merging two states is a
pure function of the two: the whole document lives in one column, the merge replaces LWW for that
one column, and none of the rest of this document changes. The alternative — an operation per
keystroke as its own row — grows without bound and needs a compaction scheme nobody can make safe,
because "every device has certainly seen this" is not knowable offline-first.

**The model** is RGA, stored as runs. Every character has an identity `(agent, clock)` that never
changes and remembers the character that was to its left when it was typed. The document order is
then a deterministic function of the character *set*: walk the origin tree, and among characters
sharing an origin the causally newer one comes first — a Lamport clock, with the agent id breaking
ties. A deterministic function of a set converges no matter how the rows arrived, and that is the
whole proof. An agent is one loaded tab, not one browser: two tabs share the client id a push
carries, and as one agent they minted the same identities for different letters.

`pages.content` stays, as what the CRDT reads as. Everything else that touches a page — search,
export, the share document, the markdown renderer, the REST API, MCP — carries on reading plain
text and knows nothing about any of this. A `content` written on its own, by the API or an import,
*replaces* the CRDT: whoever sent a whole document meant the whole document.

A replacement is written as an **edit of the state that is there**, never as a fresh one. The
distinction is invisible on the server and was a bug everywhere else: a fresh state mints the
identities `server:0, server:1, …` every time, so two rebuilds of one page named the same
characters and disagreed about which letters they were — and a merge keeps the identity it already
holds, since an id it has seen is by definition not news. Editing instead tombstones what went and
gives what arrived clocks nobody has used, which is what makes the replacement survive the merge on
the other side.

### A copy that has gone wrong

The server never stores a page whose `body` and `content` disagree; it derives one from the other
on every write. A device can still end up holding one, and did: for as long as a replacement was
written as a fresh state, a page rewritten twice over MCP or the API left every device that had
seen the first version *rendering* the second and *editing* the first. Only the editor reads the
CRDT, so nothing else on the screen looked wrong.

Such a copy cannot be merged back into line — merging a sound state into a broken one keeps the
broken one, and the tombstones that arrive land on whichever letters this device happens to have
under those ids. A delta pull will not mention the page again either, because the server did not
change it. So the editor checks the two halves when it opens a page, and a disagreement with
nothing queued means `resync`: read the row back and take it whole. That is the only repair there
is, and it is the reason the client's merge is conditional.

### What it does not do

- **Two people typing at the same instant at the same position** can interleave at run boundaries.
  RGA keeps each person's run together far better than a position-key scheme does — in practice two
  people typing a word into the same spot get the two words side by side, not their letters shuffled
  — but Fugue and Peritext handle the remaining cases properly and this does not. It converges and
  never loses a character; that is the promise.
- **It is not per-keystroke.** Typing settles for about seven hundred milliseconds, then becomes a
  state and a synced row. Somebody else's paragraph appears in your editor a second or so after they
  stop typing, with your caret kept where the writing is. There is no cursor presence.
- **Tombstones accumulate.** Every deleted character is kept, because that is what lets a device
  that was away for a week merge without resurrecting text. `kolibri doctor --fix` folds away the
  ones nothing still points at — deliberately not on a schedule, since "everybody has seen this
  delete" is not knowable and a person running it knows who has been away.
- **Cost is linear in the document per merge**, not per keystroke. Fine for a wiki page; this is not
  the CRDT for a 200 MB log.

## What this is not

It is not multiplayer *presence* **in a page**: no cursors, no avatars in the margin, no "Ada is
typing" over a paragraph. The merging is the part that matters and the part that is hard to add
later; the decoration is not. Chat does carry a dot and a typing line, and it carries them on the
same connection without touching the cursor — see [`chat.md`](chat.md), which explains why that is
not a hole in the rule above.

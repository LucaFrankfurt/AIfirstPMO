# Notifications

Four channels, one source of truth: everything lands in the **in-app inbox**, and email, Web Push
and Telegram are optional deliveries of the same events. Nothing is ever delivery-only, so turning
every channel off never means missing something — it just means you have to look.

## What triggers a notification

| Kind | When | Counts as "important" |
|---|---|---|
| `assigned` | Someone assigns a task to you (on creation or later) | yes |
| `mention` | Your `@handle` appears in a comment, a task description, a page or a note to the team in a support chat | yes |
| `comment` | A comment on a task you are assigned to, subscribed to, or created | no |
| `comment` | A comment on a page you wrote, or on one you have already commented on | no |
| `finished` | A task you are on, filed, or asked to hear about was finished | no |
| `dropped` | …or was dropped | no |
| `sent_back` | A task you are on went back a step: from *In Review* to *In Progress*, or out of *Done* again — not when somebody takes back their own move of a moment ago | yes |
| `put_back` | Somebody took back their own move of a moment ago, and you had read by then that the task was finished, dropped or sent back: *"WEB-12 was moved back to In Progress"* | no |
| `review_requested` | Somebody asks you to look at a task, or one you were already asked about reaches the review column | yes |
| `unblocked` | The last open task yours was waiting for is finished or dropped — told to the project's lead when nobody is on it | yes |
| `support_task` | The task made from a support chat you look after is finished or dropped: *"WEB-12 from the chat with X is finished. Tell them?"* — it opens the chat, and nothing is sent to the visitor by itself | yes |
| `kpi_missed` | A KPI you own falls behind its target — once, and again only after it was back on its line | yes |
| `budget_over` | What is spent or promised on a budget you own goes over what was approved, or planned where nothing was approved — once, and again only after it was within it | yes |
| `date_moved` | The schedule moved the date of a task you are on, because a task it waits for got later | no |
| `due_soon` | A task you are on is due within two days, or is already past due | yes |
| `invite` | You were invited to a workspace (email only — you have no account yet), or put in a private project. Taken back when you are taken out of it again | yes |
| `message` | Somebody wrote to you directly, or named you in a channel | instant channels only |
| `rule` | A rule or a button names you in a message | the project decides, see below |
| `rule_problem` | A rule you saved last failed, was switched off after failing five times in a row, lost something it needs, or can no longer do everything it says: its people have left, its connection is switched off, its project is closed. That is said once and not each time it runs. Also a rule for every project that a private project of yours had let in, when it is changed, and once after an update the ones that used to run there: they wait to be let in | yes |
| `decision` | A ballot was opened that you can vote in | no |
| `agenda` | Somebody made you responsible for a point on a meeting's agenda — not again when the point is carried to the next meeting | yes |
| `incident` | Somebody made you the manager of an incident, or put you on it as a responder — not for one that is already over | yes |
| `incident_major` | A P1 or a major incident was opened, or an active one was escalated to one — once per incident, to every member who was not put on it in the same moment | instant channels only |
| `incident_over` | An incident is resolved or cancelled — to everybody who was sent one of the two above, and to whoever opened it | instant channels only |

"Important" is what a channel falls back to when somebody chooses "only what needs me". The in-app
inbox always gets everything — it is the source of truth, not a channel.

Some kinds split: a **chat message is important for the instant channels** (Telegram, Web Push) and
deliberately not for email. Email here is batched into a digest on purpose, and a chat message that
arrives in a two-hour summary is one answered too late to matter. A **critical incident** splits the
same way: an outage announced in tomorrow morning's digest is announced after it is over, and its all-clear follows
it. Both answers come from a single
definition in `packages/shared/src/modules/chat/chat.ts`, so the two cannot quietly drift apart — which they had,
under a comment claiming they matched.

A **review** is asked of one named person, the task's *Reviewer*, and only they are told. How it is
said depends on where the task is: *"Ada asks you to look at WEB-12"* where it waits already, *"Yours
to review once it is ready"* while it is still being worked on, and *"Waiting for your review"* each
time it reaches the review column after that. Whoever puts themselves down for it hears nothing. When
the reviewer sends it back, their sentence is written as a comment and the people on the task get one
notice, `sent_back`, with the sentence in it, instead of a comment and a move one after the other.
Where the move is refused, because the column has become somebody else's to fill, they hear of the comment.
Everybody else who follows the task hears of the comment as usual.

**What a rule says goes where its project wants it**, and "important" is not asked. That list knows a
deadline from a comment and nothing about what somebody will write in a rule. A project names the
channels in its settings, the inbox always among them; until somebody does it is the inbox and
Telegram. A reader has the last word under *Messages from rules*: as the project decides, inbox only,
or nothing. See [`automation.md`](automation.md#where-messages-go).

No other change of column is a notice. A team moves cards a dozen times a day, and a bell that rang
for each would be one nobody looks at; these are the moves that end something somebody else is
waiting for, or hand it back. "Back" is read off the project's own columns — by group first, then by
their order inside it — and is defined once, in `packages/shared/src/modules/work/state-news.ts`.

**A slip that is taken back is taken back from the lists too.** Somebody who puts a card on Done by mistake
and presses *Undo*, or drags it back within ten minutes, has sent nothing back: nobody is told so, and what
was told about the first half goes, as far as nobody has read it. That is the finish, what it had set free, whom
it had asked to review and whom it had put on the task, and a comment that is deleted takes its own notice along. What
somebody has read stays, and what a phone or a chat has shown is out. Whoever has read where the card had gone
hears once where it is again (`put_back`), and whoever has not hears nothing. What a rule
made of the move is out as well: the log says that it was said. Pressing *Send back* is an answer, whoever had put the card there, and a card that
somebody else moves back is sent back as before. The server knows a way back by its own trail
(`kernel/write-path/takeback.ts`), so it is the same for an undo and for a card that is dragged.

## Whoever did it is not told — and an assistant is not them

Nobody needs telling what they have just done. That was asked as "is this the actor?", and the actor
is whose *authority* a write has: an assistant files and finishes under its owner's token, a commit
closes a task as whoever set the hook up, a rule writes as whoever set it off. Their owners heard
nothing about any of it.

Every write records the door it came through, so the question is about that now, and it is asked in
one place (`modules/notifications/audience.ts`). Through an assistant, an API token, a hook or a
rule you did **not** do it yourself, and you are told: about a task finished, dropped, sent back,
free to start or moved, about being assigned one (or a page's lines, a point on a meeting, an
incident), and about your name being written. The notice says how it came about — *"Ada, through an
assistant"* — and wears nobody's face when the face would be your own.

One thing your own assistant does stays quiet: a plain comment. It usually says what the assistant
has just done, and that has a notice already; a comment that names you is a mention and reaches you.
Everybody else on the task hears both, as they always did.

**One act of a program is one notice**, however many rows it writes (`modules/notifications/one-act.ts`).
A commit that finishes a task leaves a comment on it and moves it: whoever is on the task hears that it is
finished, with the commit's message under it. The same goes for a call that says "it is over" and for a
rule that moves a task and comments on it, also where the clock set the rule off. A rule or a button that
finishes a task's sub-tasks tells somebody who has a hand in several of them once: *"Finished: 12 sub-tasks
of WEB-1 …"*. Nobody loses words by that. What was said is left out as a notice of its own only for
somebody who reads it under the finish: what does not fit there, and what was said on parts that are told
as one, comes as a comment. And whoever is put on an
incident that is a P1 from the start hears that it is theirs, and not a second time that it is there.

An import, a repeating task coming round again and the schedule's own writes tell nobody. A date the
schedule moved is told once per task by the notice above, and not to whoever moved the blocker at a
screen: they watched it happen.

A KPI and a budget are weighed after every write that can move them and once an hour, because a day
that goes by moves a target's line without anybody writing anything. The last answer is kept beside
the row (`standing`), so the news is the difference and not the state: still behind is not news, and a
server that starts telling people about them does not begin with every miss of the last two years.
A KPI owner hears at the first step below the line, `at_risk`, and not again at `off_track`.

A figure that is measured every few minutes and sits on its line crosses it all day, so it is said once a
day at most, to the owner and to the rules that wait for it. A turn that falls into that day is not
lost: where the figure is still behind once the day is over, it is said then. And a change is weighed when
all of it is written. Deleting a planned line lets go of its invoices, and what that adds up to is said
once, as the doing of whoever deleted the line.

Mentions accept what people actually type: `@ada`, `@adalovelace`, `@ada@example.com`. Unknown
handles are left alone, and mentioning yourself does nothing.

Only what is written here mentions anybody. A report that is accepted, a mail or a support chat that becomes
a task, a commit that names one, and whatever a rule fills into its texts keep their words, and a handle in
them reaches nobody: it was never meant for a colleague who happens to have that first name.

Only a **newly added** handle notifies. A page saves itself while you type, so a rule of "notify
whoever is named" would ping the same person once a second for a name they were told about at the
first keystroke; editing the paragraph around a mention says nothing new.

A page has no assignees, so its audience is the people who have shown up: whoever wrote it, and
whoever has commented on it. Everyone who *can* see a page is the whole workspace, and notifying
them all would teach people to ignore the bell.

A **ballot is the one thing here that does tell the whole workspace**, and the paragraph above is
not being ignored. It is about a page: something that changes many times a day, where telling
everybody about each change is what teaches people to ignore the bell. A ballot happens once, it is
a question addressed to the room by construction, and a vote nobody was told about collects no
votes — silence there is not restraint, it is a broken feature.

Three things narrow it, and each is a rule rather than a preference:

- **Once it can be answered**, not once it exists. A decision and its options arrive in separate
  writes — the form does it that way and so does `create_decision` — so announcing on creation would
  send everybody to a question with nothing under it. The test is the state: open, not past its
  deadline, and with at least two options. `decisions.announced_at` is what stops a third option
  announcing it again.
- **Only people who could open it.** A ballot taken in a private project reaches the people on that
  project and nobody else, or its question would appear in the inbox of people who cannot see what
  it is about.
- **Not guests.** A guest cannot vote at all, and asking somebody for an answer they are not allowed
  to give is worse than saying nothing.

It counts as *not* important, so somebody on "only what needs me" finds it in their inbox and is not
pushed or emailed about it. That is one entry in `IMPORTANT_KINDS` away from the other answer, and
it is written this way round because a ballot goes to everybody — the shape that makes a phone worth
silencing.

A due-date reminder is sent **once per task per due date**. Moving a deadline is a new deadline and
earns a new reminder; missing one does not earn a daily repeat of the same sentence.

Notifications are ordinary synced rows, so the inbox works offline and marking something read on
your phone marks it read on your laptop.

**Mark as read** puts the notification away and touches nothing else. On a due-date reminder or an
assignment whose task is still open there is a second button, **Finish task**: it moves the task to
the project's first column that counts as finished and marks the notification read, and *Undo* takes
both back.

## A summary instead of each one

**Settings → Notifications → A summary instead of each one**: off, daily or weekly. It widens the
batching window for that person only. Mentions, assignments and requests for a review still go out on
the normal window — a digest that swallows those is a digest people turn off.

## Email

Email is **off** until `KOLIBRI_SMTP_URL` — or the relay fields in *Settings → Server*, which win
over it — points at a relay you control. That is deliberate: a
default that accepted every message and quietly dropped it would look identical, from inside the
app, to one that delivers — same green ticks, same "sent" in the queue, no recipient. Notifications
are not lost in the meantime; they are in the in-app inbox, which is the source of truth.

Delivery follows three rules:

**1. Queued, never inline.** A notification writes a row; a worker sends it. A slow or broken relay
can never make a request hang, and a failed send is retried with exponential backoff (1, 2, 4, 8…
minutes) until `KOLIBRI_MAIL_MAX_ATTEMPTS` is reached.

**2. Batched.** Notifications wait `KOLIBRI_MAIL_BATCH_SECONDS` (default two minutes) and are then
collapsed into **one** message per person. An afternoon of activity is one email with five lines,
not five emails. Anything you have already read in the app by then is skipped entirely.

**3. Unsubscribable.** Every message carries a `List-Unsubscribe` header and a footer link, signed
with the instance secret so it works straight from an inbox without a session.

**4. In the recipient's language.** Notification titles are rendered when the row is written — a
notification belongs to exactly one person, so it is stored in that person's language and never
needs translating again. Emails are rendered the same way at send time. Ada working in English
produces a German notification for Lin. An invitation is the exception: the invitee has no account
yet, so it goes out in the inviter's language. See [`i18n.md`](i18n.md).

Each person chooses their level under **Settings → Notifications**:

- **Everything** — assignments, mentions, comments, and what becomes of work you follow
- **Only what needs me** (default) — what the table above counts as important
- **Nothing** — in-app inbox only

### Configuring a relay

```bash
KOLIBRI_SMTP_URL=smtp://user:pass@smtp.example.com:587    # STARTTLS, the usual case
KOLIBRI_SMTP_URL=smtps://user:pass@smtp.example.com:465   # implicit TLS
KOLIBRI_MAIL_FROM=kolibri@example.com
KOLIBRI_MAIL_FROM_NAME=Kolibri
KOLIBRI_PUBLIC_URL=https://kolibri.example.com            # links in the mail need this
```

Or set the pieces separately, which is the shape most providers hand you:

```bash
KOLIBRI_SMTP_HOST=smtp.example.com
KOLIBRI_SMTP_PORT=587
KOLIBRI_SMTP_ENCRYPTION=starttls    # starttls | tls | none
KOLIBRI_SMTP_USER=…
KOLIBRI_SMTP_PASS=…
```

For an internal relay with a self-signed certificate, `KOLIBRI_SMTP_INSECURE=true`.

#### On `KOLIBRI_SMTP_ENCRYPTION`

Unset, it follows the port: `465` means TLS from the first byte, anything else means a plaintext
connection upgraded with STARTTLS before a word is said. So the common case needs nothing.

What it does **not** do is fall back. `starttls` means the relay has to offer STARTTLS or the
message is not sent, and that is a change from how this used to work:

> Until this was written, `secure=false` meant "use STARTTLS *if the relay offers it*". A relay that
> did not — because it was misconfigured that morning, or because somebody in the middle had
> stripped the capability out of its greeting — got a plaintext connection instead. The next thing
> Kolibri did was `AUTH PLAIN`, which is the account's password in base64: readable by anyone on the
> path. Nothing failed and nothing was logged, because the mail went through. That is the whole
> problem with opportunistic TLS, and it is why the setting now names a guarantee rather than an
> attempt.

`none` sends in the clear and is only ever right for a capture inbox on the same machine. If
credentials are also set, Kolibri refuses to open the connection at all rather than hand them over
unprotected — and the settings screen marks such a relay **not encrypted** next to its address.

### Sending through Scaleway instead of SMTP

Scaleway's [Transactional Email](https://www.scaleway.com/en/docs/transactional-email/) is supported
directly over its HTTP API, which is worth having for a reason that has nothing to do with Scaleway:
a great many hosts block outbound 25, 465 and 587 outright, and a request to 443 is the one thing
that always gets out.

```bash
KOLIBRI_SCALEWAY_SECRET_KEY=…        # an API key with TransactionalEmailFullAccess
KOLIBRI_SCALEWAY_PROJECT_ID=…
KOLIBRI_MAIL_FROM=info@example.com   # must be a verified sender on a verified domain
KOLIBRI_MAIL_FROM_NAME=Kolibri
```

The `SCW_SECRET_KEY_EMAIL`, `SCW_PROJECT_ID`, `SCW_EMAIL_API_URL`, `EMAIL_FROM_INFO` and
`EMAIL_FROM_NAME` names are read as well, because they are what Scaleway's own tooling uses and what
tends to be sitting in a `.env` already. Kolibri's own names win where both are set.

With both a Scaleway key and an SMTP host configured, Scaleway is used —
`KOLIBRI_MAIL_TRANSPORT=smtp` or `=scaleway` settles it explicitly.

Everything else is unchanged: the same queue, the same batching window, the same backoff, the same
suppression list. Two of Scaleway's documented limits are worth knowing before you extend this —
**ten recipients per call** and **2 MB per message including attachments**. Kolibri sends one
recipient at a time and attaches nothing, so today both are headroom.

One asymmetry the code is careful about, and which is easy to get backwards: over SMTP a `5xx` reply
is final and `4xx` means try later, while over HTTP `4xx` is the request being wrong and `5xx` is the
provider having a bad minute. The queue turns "final" into an entry on the suppression list, so
reading HTTP `500` as a hard bounce would walk an entire user list off the mailing list during an
outage — one address at a time, with nobody to notice. Each transport therefore states what its own
failure means rather than leaving it to be guessed from the message text.

It states a second thing too: **whose failure it is.** "Final" is not the same as "this address is
dead". A rejected password (SMTP `535`), a From address the relay will not relay for, a relay that
turns the connection away, a missing STARTTLS, and Scaleway's `401`, `403` and `404` are all final
for the message and say nothing about the person it was for — they are about the key, the
permission, the project or the relay. Those end the message without retrying and leave the address
alone, so the next message reaches it once the configuration is fixed. Only a refusal of the
address itself — `RCPT TO` answering `5xx`, a `5xx` after the body, the rest of Scaleway's `4xx` —
puts it on the suppression list.

This used to be one flag, and a wrong Scaleway key suppressed every recipient the queue touched,
starting with the admin who pressed "Send a test". On upgrade the server releases, once, every
address that was suppressed for a failure that was the sender's; a real bounce, a complaint and an
address somebody suppressed by hand stay where they are.

A failed SMTP command is named by its verb and never by its line. It used to be the line's first
word, and for `AUTH LOGIN` that line is the user name or the password in base64 — a relay answering
`535` put the password into the queue, the suppression list, the test button's answer and the log.
The same upgrade rewrites any stored error that still carries one.

### Trying it without a mail provider

The dev overlay adds **Mailpit**, a capture inbox, and wires the app to it in one command:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build
open http://localhost:8025      # everything the app "sent" is here
```

Mailpit accepts every message and delivers none of them. Kolibri detects that shape of relay
(`mailpit`, `localhost`, `127.0.0.1`, and the usual capture tools) and says so in three places, so
it can never be mistaken for working delivery:

- a warning in the log on every boot,
- `"mail": "test-inbox"` from `GET /api/health` instead of a plain `true`,
- a banner in **Settings → Notifications**.

Then hit **Send a test email** in Settings → Notifications. It reports the relay's own error
message if something is wrong, which is usually enough to diagnose it (wrong port, bad credentials,
sender not allowed).

### Deliverability

Kolibri talks to a relay; it is not a mail server. If mail lands in spam, the fix is at the relay:

- Send from a domain you control and set **SPF**, **DKIM** and **DMARC** for it.
- Use a `From` address on that domain — not `kolibri@localhost`.
- Prefer a transactional provider (Postmark, SES, Mailgun, your own Postfix) over sending directly
  from a residential or cloud IP, which most receivers reject on sight.

The queue is visible in Settings → Notifications (`pending`), and every attempt records the relay's
error in `email_queue.last_error`.

## Push

Settings → Notifications turns on a banner for **this device**. Permission belongs to a browser, and
somebody who wants banners on their phone rarely wants them on the machine the app is already open
on all day. Permission is only asked for when the switch is pressed: a site that asks on load is a
site people block, and a blocked permission cannot be asked for a second time.

The push itself **carries nothing**. The usual way to send one encrypts a payload, which means ECDH
against the browser's key, HKDF, AES-128-GCM and a padding scheme — several hundred lines of
cryptography to deliver a sentence the app can ask for itself. So Kolibri sends an empty push, which
the specification allows, and the service worker fetches `/api/notifications/latest` over the same
origin and the same session. Same notification, none of the crypto, and nothing of yours sitting
encrypted on a push service's disk.

What is still needed is VAPID: a signed claim that this server is the one that asked to be allowed
to push. The key pair is generated into the data directory on first use.

| Variable | Meaning |
|---|---|
| `KOLIBRI_PUSH` | `false` turns push off entirely |
| `KOLIBRI_VAPID_PUBLIC` / `KOLIBRI_VAPID_PRIVATE` | Set them to keep subscriptions across a restore into a fresh data directory. Otherwise generated and stored in `vapid.json` |
| `KOLIBRI_VAPID_SUBJECT` | `mailto:` or a URL, for a push service that wants to complain to somebody |
| `KOLIBRI_PUSH_RELAY` | Where the iOS and Android app's pushes go — the relay holding the app publisher's credentials, default `https://push.kolibri.day`. It receives a phone's token, its platform and a language, never the notification. Empty turns the app's pushes off. See [`mobile.md`](mobile.md#push) |

A subscription that answers `404` or `410` is deleted: that is how a push service says the browser
threw it away.

## Telegram

The bell only works while the app is open, email is slow on purpose, and Web Push needs a browser
that asked for permission. Telegram is the one that reaches a phone in a second without any of
that — which is also why it needs a limit, and has one: an "important only" setting, the same set
of kinds email uses.

An operator configures **one thing**, a bot token from [@BotFather](https://t.me/botfather):

```
KOLIBRI_TELEGRAM_BOT_TOKEN=123456:AA...
```

Or in *Settings → Server*, which is the same setting without a redeploy — the poller picks up a
token that changed while the server was running, and the button beside the field asks the Bot API
`getMe` and tells you which bot answered.

Everything else is per person, in Settings → Notifications → Telegram. **Connect** asks the server
for a single-use code and opens `https://t.me/<yourbot>?start=<code>`; tapping *Start* there sends
the code to the bot, and the update it arrives in carries the chat id. The page notices within a few
seconds.

That order is not decoration. A bot **cannot message a chat that has never written to it**, so
there is no version of this where an admin points somebody else's notifications anywhere. Kolibri
never learns a phone number, and the code lasts fifteen minutes and works once — a stolen one would
only connect the thief's own chat to the account it was issued for, and only inside that window.

Disconnecting works from either end: the button in Settings, or `/stop` in the chat. An account that
blocks the bot is disconnected automatically — Telegram answers `403`, and retrying that forever is
how a queue fills with something that will never succeed.

### Long polling, not a webhook

Updates are collected with `getUpdates`, held open for `KOLIBRI_TELEGRAM_POLL_SECONDS` (25 by
default). A webhook would be fewer moving parts and is the wrong shape here: it needs a public HTTPS
URL, which a self-hosted instance behind NAT does not have. Long polling needs only an outbound
request, which is what this app already makes for object storage and SMTP.

One consequence worth knowing: `getUpdates` has a single consumer. **Two instances sharing one bot
token will steal each other's updates** — give each instance its own bot.

| Variable | Default | Meaning |
|---|---|---|
| `KOLIBRI_TELEGRAM_BOT_TOKEN` | — | The bot. Empty turns the channel off entirely |
| `KOLIBRI_TELEGRAM_POLL_SECONDS` | `25` | How long one long-poll waits. Telegram allows up to 50 |
| `KOLIBRI_TELEGRAM_MAX_ATTEMPTS` | `5` | Failed sends are retried on the hourly sweep until this |
| `KOLIBRI_TELEGRAM_API` | `https://api.telegram.org` | Overridable, which is how the tests point it at a local stand-in |

Delivery is recorded on the notification row itself — `telegram_sent_at`, an attempt count and the
last error — rather than in a second queue. The row already exists and already belongs to one
recipient, so it is the thing being delivered.

Sends are **not awaited** by the write that caused them. Somebody else's chat service must never sit
in the path of somebody's edit.

## When an address stops working

A `5xx` from the relay is final — retrying it five more times only tells the receiving domain that
nobody here is listening — so the address is **suppressed** and nothing is queued for it again.

Providers can report the rest. Set `KOLIBRI_BOUNCE_TOKEN` and point the provider's webhook at:

```
POST /api/mail/bounces
Authorization: Bearer <KOLIBRI_BOUNCE_TOKEN>
```

It reads Postmark's shape, Amazon SES over SNS, and an obvious generic one (`{"email":…,
"type":"bounce"}`). A shared secret rather than a per-provider signature, because every provider
signs differently and this endpoint does exactly one thing.

Only **permanent** bounces and complaints suppress. A full mailbox or a greylisting is a bad
afternoon, and cutting somebody off for one is worse than the retry. Suppressed addresses are listed
in Settings → Notifications and can be cleared — the person it happened to is the one who knows it
is fixed.

## What is deliberately not here

- **No email-to-task inbound.** Receiving mail means running an MTA, which is a much bigger
  commitment than sending. A commit *can* reach a task — see the incoming hooks in
  [`api.md`](api.md).

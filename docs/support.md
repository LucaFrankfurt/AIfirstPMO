# Support chat

Chat widgets on other websites, and an inbox inside Kolibri the team answers them from.

**Status:** built — phases 1 and 2, the team chat on the shared components, answers by email, and the
model. What is open, and why, is at the end and in `TODO.md`.

## The goal

A workspace defines **several chat widgets**, each for one audience — signed-in B2B customers,
prospects, end customers — and embeds each on other websites with one script tag. The same team
answers all of them, live from Kolibri; when nobody is there, the answer reaches the customer by
email. A model may answer first, from pages the team chose, and hand over to a person.

It is not a Chatwoot clone. `docs/comparison.md` already says service management is a different
product's job, and that stays true: one channel (the website), one inbox, and a conversation that
can become a task — because that last step is what a tracker has and a helpdesk does not.

## Switching it on

Settings → Workspace → **Support chat**. Off by default, like every other switch: it is the first
time people outside the workspace can write to it live. Switching it off closes every widget at
once — the button on a site opens onto "not available" — and keeps every conversation.

Settings → **Widgets** then makes one. An owner's or admin's screen, because a widget decides who
outside the workspace may write in:

| field | what it decides |
|---|---|
| name | the window's title, and the name in the inbox and in notifications |
| project | who sees the conversations (whoever can see the project), and where tasks made from them land |
| who may write | **signed-in visitors** (the host site vouches for them) or **anyone** (a typed name and email, unverified) |
| allowed sites | origins allowed to frame the widget: exact ones, or `*.example.com` for every subdomain of a domain (not the domain itself); `https` only, `http` only for `localhost` |
| greeting | the start page's heading — up to 60 characters; a longer one is read under it |
| often asked | up to five questions the start page offers; pressing one sends it |
| when you are there | the hours, in the admin's words: on the start page, and to a visitor who waits |
| say who is here | off by default: first names of who has Kolibri open, and how long an answer usually takes |
| colour | the button, a tint behind the greeting and the visitor's own messages |
| who is told | members notified of a new message; nobody ticked means the workspace's owners and admins |
| replies by email go to | an inbox connected under Mail; answering the support email then writes into the conversation |
| the assistant | off, suggests replies to the team, or answers first — with the pages it may read, its answers a day, what the site's app can do and its test questions |
| live | off hides the window on every site without deleting anything |

## Decisions

**Own entities, not chat channels.** `widget`, `conversation` and `conversationMessage` in
`modules/support`. A visitor is not a user, so `messages.author_id` had nothing to point at, and a
stranger's message landing in the team chat is exactly what `intakes` exist to prevent.

**A small loader plus an iframe, opened on click.** `widget.js` draws a button inside a shadow root
and nothing else. The iframe, served by Kolibri at `/w/:widget`, is created on the first click.
Neither side's CSS or script can reach the other, no CORS is opened, and the widget's allowed sites
become that page's `frame-ancestors` (plus this instance itself, so the settings screen can preview
it).

**Nothing before the click.** Measured in a browser: a host page that embeds a widget makes exactly
one request to the instance before the click — `widget.js` itself. No cookie, no beacon, no frame.
The walkthrough counts it on every run. A field the site draws on its own page (*What the page can say to
the chat*) keeps to that: the frame comes with the first question. What opens it without that click is
the site's own code, or a link the site made for it.

**A site that changes pages without reloading** keeps the loader, and the frame, from one screen to
the next. When such a site names another widget — a public chat on its front page, a signed-in one
behind its login — the next press opens a frame for that one; the old frame goes, with its count on
the button. It used to stay: on 23 December 2026 a merchant who had only opened the front page's
chat, then signed in, was answered in the dashboard by the public widget, without their account and
without the dashboard's names. The button's own looks (colour, side, label) are still read once,
when it is drawn. The walkthrough switches widgets on a page with no reload and expects the second.

**One exception, for somebody who has written.** A page load takes the frame with it, so an answer
that came after it went unseen until the visitor pressed the button again: measured on 22 December
2026, the count on the button was gone on the site's next page. While an anonymous visitor's chat is
not finished, the next page now opens the frame without showing it, and an answer appears beside the
button: the same frame, small. It is drawn in there on purpose — a site has scripts of its own and of
others, and not a word of a conversation is ever in the page they read. What says so is one entry in the *host's* storage, `kolibri-chat.<widget>`, holding a date
and nothing about anybody; it goes when the chat is resolved, and is not believed after thirty days.
Not on a signed widget: that would ask the host's server for a token on every page view. A card the site
shows beside the button (`KolibriChat.hint`) leaves an entry of its own there, `kolibri-chat.hint.<id>`,
a date as well, so that it is shown once.

**The window opens on a start page, and asks nothing first.** It used to open on a form — a name, an
email, *Start chatting* — and then on an empty window. Now the field is first, beside who is here, what
others ask and the visitor's own chats (`adapters/widget/home.tsx`). The session is opened by the
first line, or the first picture. An address is asked for once somebody has to wait for a person
(`Reach` in `talk.tsx`, `POST /w/:widget/contact`), which is the first moment it has a use.

**Three speakers, three faces.** The site, the assistant and a colleague wore one mark, so a person
taking over did not show. The site and its assistant speak from a square with the chat's own sign, a
kolibri in a speech bubble as on the button; a person from a round one with their initials. The bar over
the conversation changes with them, and "Grace joined" stands where they came in. Until 30 December 2026
the square held the first letter of the widget's name, which says nothing to somebody who has never seen
that name. The assistant's answer has no bubble: it is a passage with what it rests on under it.

**Who is here is off until an admin says so.** The start page is read by anybody who opens the
window, before a word is written, so a colleague's name on it is a decision and not a default. Then: a
first name and initials, up to three people, only those this widget's visitors would be answered by
(`teamOf`), and "here" means having Kolibri open — the team's own green dot. The usual answer time is
measured, never typed in (`usualReplyMinutes`): the middle wait of the last thirty days, from the
question, or from the hand-over where the assistant answered first. Under five answers, or past a day,
it is left out.

**The open chat stands above everything the page has.** On a phone it is the whole screen, and a site
may have a corner button on the highest `z-index` there is: a feedback button stood on top of *Send* on
the first real phone the window was opened on (22 December 2026). A higher number does not exist, so the
open panel is put in the browser's top layer (`popover="manual"`); the small preview is not, and stays
under the site's own dialogs. `check:engines` opens the window beside such a button.

**Light or dark is the page's, not the visitor's.** The window followed the visitor's own setting and
stood dark on white shops. The loader reads the page's background — the first that is not see-through,
from the body up — and says so; `theme` in its options overrules it.

**The site's colour does four jobs** and is only used raw for one, the fill. Its tint, its words and
the ring around the field are derived and checked against what they stand on — a colour too pale to be
seen on the page is its own tint, and leaves the buttons to its darker words
(`adapters/widget/site.ts`); `widget-site.test.ts` walks 216 colours in both modes.

**Signed-in visitors are proven by their own site.** The host signs a short-lived HS256 JWT on its
server with the widget's secret: `sub` (its own user id), `name`, `email`, `exp`, and optionally `ctx`
(facts for the assistant — see *What the host says about a visitor*). Kolibri verifies it
with `node:crypto` (`adapters/widget/token.ts`) — HS256 only, so `alg: none` is refused; `exp` is
required and may be at most a day away — and exchanges it for a stateless session of its own, signed
with the instance secret and valid for twelve hours. The token reaches the iframe by `postMessage`
and is never in a URL. The secret is a registry `secret` field, so it never syncs, and it is sealed
with the instance secret (`seal`, purpose `widget`) so a copied backup cannot sign anybody in; an
admin reveals it on request and can rotate it, which stops every token signed with the old one at
once — and every session made from one: a signed session names the key it came in under (`keyTag`),
and is refused, its stream ended, once that is no longer the widget's key. Both need a credential that may write: unlike a vault secret, which is a key to somebody
else's system, this one writes into the workspace as any customer, so a read-only token never gets
it. Keys stored before sealing are sealed at boot (`sealWidgetSecrets`). A restore without the
instance's `.secret` file leaves every key unreadable: tokens are refused until *New secret*.

**Anonymous visitors** are asked nothing before they write. An email they leave while waiting is shown
as unverified. A hidden field no person fills in turns a form-filling program away, and the routes have their own
rate limits (`LIMITS.widget*`). Their session lives thirty days in the iframe's own storage; where a
browser refuses third-party storage the window still works and simply forgets them on the next page.

**A session holds only while the widget does.** It is signed once and checked against the widget as
it is *now* on every request, and on the stream at every change: a widget switched off, or switched
to signed-in visitors under an anonymous session, or its key rotated under a signed one, ends it —
the window is sent `end` and asks again, as a new visitor would. A widget switched off sends
`closed` instead, and the window keeps its session for when the widget is back. Each was measured to
carry on before. Sessions made before this check existed name no key, so every signed visitor signs
in again once after the upgrade — the window does it by itself, asking the host page for a token.

**A conversation is one once somebody writes in it.** A session opens a conversation before a word
is said — a signed widget's on the first click of the launcher — so one that nobody ever wrote in is
kept off the team's devices, out of the inbox and out of `list_conversations` (the generic REST
listing still returns it, as it returns any row), and is removed by the hourly sweep once no session
could still open it, with a `purge` marker so a device that had one drops it. An empty one older
than a week is never handed out again, and the visitor's list of earlier chats leaves empty ones out,
so the sweep cannot take one from under a session.

**What a visitor attaches is a picture they uploaded into this conversation.** The upload route
signs each one for the conversation (`fileSignature`), and a message takes a picture only with that
signature. Being stored in the workspace was the test before, and it let a visitor who knew a file's
hash attach anything a member had uploaded — and then download it through the window.

**One conversation at a time per visitor and widget.** A returning visitor finds their newest
conversation by widget and `sub`. Resolved is said, not left to be guessed: when the team resolves a
conversation the window shows it, and anybody writing on — the visitor or a member — reopens it. A
visitor who writes on in the window starts afresh, with the model where one answers first; one who
answers an email is answering the person who wrote it, and stays with them. The visitor can resolve it themselves (*Helped* under the assistant's answer, or the window's menu),
and once it is resolved, a question asked on the start page is a **new chat** — which resolves the one
they leave, because the window shows one conversation and an answer in the old one would reach them
only by email. The team sees the old one in the resolved list.
The start page lists the visitor's earlier chats with this widget — theirs only, by widget
and visitor id — with a dot where the team answered after they left, and opens one again. The dot
comes live: the stream also says `elsewhere` (that something was answered in another of their chats,
not what) and the window asks for its list again. There is no contacts table.

**A chat nobody writes in any more closes itself.** Four minutes after an answer nobody said anything to,
an open window asks under it, once, *Is anything still open?*. Where the last word is the assistant's and
three days go by, the hourly sweep resolves the chat (`closeQuiet`): never one that waits for a person, nor
one a member holds, who may have asked something back or promised to write — with no line to the visitor, no notice to the team and no rule started. Before, they stood open
until somebody pressed: twenty-five on the live instance in December 2026, most answered weeks earlier. Who
closed a chat is kept (`resolved_by`: `visitor`, `member` or `silence`), because silence is no "that
helped". Writing on opens it again. The four minutes and the three days are choices, not measurements.

**Deleting means gone.** Deleting a conversation lets go of its visitor — the same visitor writing
again starts a new one rather than bringing the old one back — and makes every line in it a
tombstone, so devices drop them and the trash takes them. Restoring it from the trash brings back
the lines deleted with it. Emptying the trash removes the conversation, its lines and the pictures
nobody else shows; a picture another conversation still shows stays. Resolve, not delete, is the
button for "done": delete is for what must not be kept.

**Live both ways.** The visitor's window listens on `/w/:widget/stream` (server-sent events) and
asks one indexed question per change on the workspace's feed, rather than trusting the event's
`kind` — the bus coalesces a burst and keeps the first kind. The team needs nothing new: a
conversation is an ordinary synced row. "Typing" is kept in memory only; the inbox asks for it every
three seconds while a conversation is open.

**A stream held back on the way is noticed.** Something between a visitor and the server — a proxy,
a scanner that passes a response on only once it has ended — can hold the stream while everything
else gets through, and a stream never ends. Reported on 2 December 2026: a question written, no
"typing", no answer, both there after a reload. The window now takes the echo of the visitor's own
line as the test — it always comes, in 0.1 s on the live instance — and without it after four
seconds asks for the thread itself every three, until the stream speaks again: the answer arrives
whole, and the dots the window put up itself stand until it does. Measured locally behind a proxy that holds `text/event-stream` and nothing else:
a team reply never reached the window before, and reached it in 3.5 s after, without a reload.

**The app's service worker leaves the window alone.** The widget's window is on the instance's own
origin, so a browser that has the app open has its service worker in front of the window too — the
team's own browser, and any host page of the same site as the app. The worker stored every
navigation as the app's offline shell, the window included: measured, the app opened offline after a
chat window had been opened was "Chat · This chat is not available right now." It now leaves what
the server draws for people outside the app — `/w/`, `/s/`, `/calendar/`, `/oauth/`,
`/.well-known/`, `/openapi.json`, as it always left `/api/` and `/mcp` — to the browser, and answers
no GET it does not store. Whether the worker also held the stream back was measured too, in Chromium:
it did not, the reply reached the window in 0.5 s with it as without it.

**The team is told once per burst.** A visitor's message notifies the assignee, otherwise the
widget's agents, otherwise the owners and admins — never anybody who cannot see the project, and when
that leaves a step with nobody, the next step is asked rather than nobody being told — and not again
for further lines within five minutes. A conversation is only given to somebody who can see its
project. It counts as urgent for Telegram and Web Push, and not for the email digest. Pressing the
notification — in the app, on Telegram, in a push or a digest — opens the conversation it is about.

**The end of the task comes back to the chat.** When the task made from a conversation is finished or
cancelled, whoever looks after the chat is asked whether to tell them — the assignee, otherwise
whoever answered in it, otherwise the widget's agents. The conversation says so above the box until
somebody has written, with a sentence to start from. Nothing goes to the visitor by itself: done on
the board is often not done for them yet.

**The team can talk about a chat in it.** *Note to the team* under the inbox's box writes a line only the
team sees, drawn dashed where it was written. The field stays on notes, dashed as well, until the button is
pressed again: ending with the note that was sent, it sent the second one, typed straight after, to the
visitor. Whoever it names with an `@` hears of it, where they may see
the project. Notes are kept on the conversation (`conversations.notes`) and not among its lines, so nothing
that reads the lines — the visitor's window, the model, the task's transcript, an email — can meet one.

**When nobody answers live, email does — both ways.** An answer the visitor has not read within five
minutes is emailed to the address they have, through the ordinary mail queue — a member's, or the
model's (`onAnswered`, since the model's line is a system write and reaches no write listener). The
model's only to a **signed-in** visitor: an anonymous visitor's address is whatever was typed, and
with no person in between that made the server write to any address a stranger chose. What it made of a
member's fact goes to a typed one too: there a person was in between. And never
the model's "a person will reply here", which would hold the place of that person's reply.
Reading it in the window first withdraws the email. One pending email per conversation.

When the widget names a **reply address** — an inbox the workspace has connected under Mail — the
email's Reply-To is that inbox and its subject carries a signed tag (`[#a1b2c3d4-9f8e7d]`). The mail
poller hands every new message to `takeReply` through a port (`onMailArrival`): a message with a
valid tag, from the address the conversation already has, has the quoted email cut off and goes
into the conversation as the visitor's line — the team is told, a resolved conversation reopens. A
forged tag, another sender, a widget switched off: nothing. A tag in the subject rather than the
Message-ID chain, because the transports write their own Message-ID and keep no record of it.

**A conversation can become a task** in the widget's project, with its transcript as the
description: a first line linking back to the conversation, so whoever works the task can answer the
person who asked, in the language the member is looking at, and the pictures as pictures. Once; after that the button opens it — unless the
task has been deleted since, in which case the button makes a new one.

**One conversation component for three places.** `Thread` and `Composer` in
`kernel/design-system/conversation.tsx` draw the team chat, the support inbox and the visitor's
window: grouped lines with the speaker's corner squared off, the time in the bubble's corner, a line
per day, "seen", typing dots, pictures, the bar of actions on hover and behind a dot-button on a
phone, and a field that grows and sends on Enter. The team chat hands in its own markdown editor,
with its mention and reference menus, and its own scrolling. The visitor's window is the calmer of the
three (`quiet`): no clock in every bubble, a time only after an hour's silence. In the inbox the team's
side is several people and an assistant, so its lines are `signed`: name and face on the first of each
block, as the visitor's are, and the list names who answered last. It said "You:" for everybody. The visitor's lines
take the site's colour. The words come in as a prop, so the visitor's page needs none of the app's catalogue.

## For the host site

The snippet the settings screen shows, for a signed widget:

```html
<script>
  window.kolibriChat = {
    widget: '<widget id>',
    // Ask your own server for a token signed with this widget's secret.
    token: () => fetch('/api/support-chat-token').then((r) => r.text()),
  };
</script>
<script src="https://kolibri.example.com/widget.js" async></script>
```

`widget` and `token` are read on the first click, and `token` is called then — so a widget nobody
opens costs the host's server nothing. Also accepted: `color`, `label` (a word on the button),
`theme: 'light' | 'dark'`, `position: 'left'`, and `launcher: false` together with `window.KolibriChat.open()` for a button of the site's own;
`navigate`, `page`, `actions` and `field` are in the next two sections.

### Sending the visitor to a screen of the app

A widget can name the screens of the host's own app (*Screens of your app*, `app_screens` over MCP):
one per line as `Name: /path` — `Staff: /dashboard/staff`, `Settings → Billing:
/dashboard/settings#billing`, paths on the host's own site, at most 60. Each name counts once,
whatever its case; one screen may stand under several names, for an app that calls it differently
for different kinds of user (`Customers: /dashboard/customers` and `Guests: /dashboard/customers`).
Over MCP a name given twice is refused by name. The model is given them with
its rules, and where an answer sends the visitor to one of them it links the name:
`[**Staff**](app:/dashboard/staff)`. The server keeps only those paths, as it keeps only the
addresses the pages hold (*the model's links are checked*, above); any other `app:` link is its
words.

A click moves the host page only where the page says the chat may:

```html
<script>
  window.kolibriChat = {
    widget: '<widget id>',
    token: () => fetch('/api/support-chat-token').then((r) => r.text()),
    // Your router's push — or `true` to load the path as a page.
    navigate: (path) => router.push(path),
  };
</script>
```

The window draws the name as a link once the loader has said it may (`canNavigate`, in the same
message that says whether it may go full screen); without `navigate` the name stays bold words. On a
click the frame posts `kolibri-chat:navigate` with the path, and the loader checks it again — one
`/`, no scheme, no other host, no backslash, on its own origin — before it calls `navigate` or loads
the page; full screen ends, and on a phone, where the chat is the whole screen, it closes. The inbox
and the email show the name, not a link: a member is not in the visitor's app. A draft for a member
is given no screens.

Measured in a browser on 30 November 2026 with `anthropic/claude-sonnet-5.5` through OpenRouter: a
host page with `navigate`, a widget with *Staff: /dashboard/staff* and a page on adding staff; asked
"How do I add a new member of staff?", the answer linked **Staff**, and a click handed the host page
`/dashboard/staff`. The same page without `navigate` showed **Staff** as bold text, no link.

### What the page can say to the chat

The page the button stands on knows what the chat does not: which screen this is, what the app can do,
what has just gone wrong. It says so in the same options, and later in code. All of it together, for the
signed-in part of a shop's dashboard:

```html
<!-- "Help with this" beside a field of your own: opens the chat with this question in it. -->
<button data-kolibri-ask="How do I reach regulars who stopped coming?">Help with this</button>

<script>
  window.kolibriChat = {
    widget: '<widget id>',
    token: () => fetch('/api/support-chat-token').then((r) => r.text()),
    navigate: (path) => router.push(path),

    // Which screen this is, in the words its users know it by, and what is often asked there.
    page: { name: 'Marketing', questions: ['How do I start a campaign?'] },

    // What your app can do, each under the name it has in the widget's settings.
    actions: {
      // campaign: Create a campaign (text: Message, channel: Channel)
      // Opens your own form with the values in it. Your form checks them, your user saves.
      campaign: ({ text, channel }) => openCampaignForm({ text, channel }),

      // rewards!: Switch on the reward card (points: Points per visit)
      // The "!": this one saves. So the values are checked here, as a form's would be …
      rewards: async ({ points }) => {
        const each = Number(points);
        if (!Number.isInteger(each) || each < 1 || each > 100) {
          throw new Error('Points per visit go from 1 to 100.'); // … and your user reads this.
        }
        const saved = await fetch('/api/rewards', {
          method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ points: each }),
        });
        return saved.ok; // false is "That did not work."
      },
    },
  };
</script>
<script src="https://kolibri.example.com/widget.js" async></script>

<script>
  // A new screen without a page load: say so, from your router. `page('')` goes back to `page` above.
  router.afterEach((to) => window.KolibriChat?.page(to.title, to.questions));

  // A button of your own beside a figure.
  const explain = () => window.KolibriChat?.open({ ask: 'Why did I have fewer bookings last week?' });

  // Something has just gone wrong: one card beside the button, once.
  const importFailed = (line) => window.KolibriChat?.hint({
    id: 'import-failed', text: `The import stopped at line ${line}. Shall I help?`, ask: `My import stops at line ${line}`,
  });
</script>
```

And on a front page, where a visitor has a question before they look for a button:

```html
<div id="ask"></div>
<script>
  window.kolibriChat = {
    widget: '<widget id>',
    field: { into: '#ask', questions: ['What does it cost?', 'How long does it take to set up?'] },
  };
</script>
```

| said by the page | what comes of it |
|---|---|
| `page`, `KolibriChat.page(name, questions)` | `page` is a name, `{ name, questions }` or a function returning either; the call says it again when the screen has changed, and `page(null)` that this one has no name. Over the field stands *You are on: Marketing*, with a cross that leaves it out. It goes with each line (`conversation_messages.page`, 80 characters): the model is told that "here" means it, and the inbox says *Written on: Marketing*. Its questions, at most six, take the place of *often asked* on the start page |
| `actions` | below |
| `field` | a field on the page, and up to four questions to press. Either is sent as the chat opens. Under it stands that an AI assistant answers first; `assistant: false` in `field` leaves that out where none does. Its place has to be on the page when the loader runs. With `launcher: false` it stands instead of the button |
| `KolibriChat.open({ ask })`, `data-kolibri-ask="…"`, a link ending in `#kolibri-ask=How%20do%20I%20cancel%3F` | the chat opens with the question in the field, and the visitor sends it, changes it or leaves it. The link, for an email or a help page, is read when a page of the site loads and not on a page that is open already |
| `KolibriChat.hint({ id, text, ask })` | a card beside the button; pressing it opens the chat with `ask`. Once per `id` in a browser, never over an open chat or an answer that has just come; `false` where it was not shown. It is for something that has just happened. How long somebody has been on the page is not that |

**An action is offered by the model, pressed by the visitor and carried out by the page.** The widget lists
what there is (*What your app can do*, `app_actions` over MCP), one a line: `campaign: Create a campaign
(text: Message, channel: Channel)`, at most 20 with at most 8 values each. A `!` after the name (`saves:
true` over MCP) says that it changes something at once; without it, a form opens that the visitor saves. The
model may name one of them and fill in what the visitor gave, what the customer data holds or a text it
wrote; the server drops a name the widget does not list and a value the action does not take. The window
draws what it is, every value, for one that saves *This is saved at once.*, and a button. Only the press
calls the page's function, in the visitor's browser and on their own login: neither the model nor Kolibri
ever has a way into the app.

- **The values want the checks a form's get**, in the function or in the form it opens, and again on your
  server. They are what a model and a visitor wrote: always strings, 2,000 characters at most, in no
  promised format, and possibly naming somebody else's record.
- **A form can be opened again.** It may have been closed unsaved, so its button stays.
- **`false`, an error or a refused promise** is *That did not work.*, with the error's message after it (200
  characters), so write that message for your users. The button stays, to try again. On a phone, where the chat
  makes room for the form, it comes back if that happens at once; later the chat's button shows a number
  instead, because somebody may be writing in the form.
- **What came of it is kept** on the line (`action.outcome`: `done` or `failed`), said to the model with the
  next question and to the team in the inbox. It is the page's word. For a form, `done` is that it opened, and
  that is all either is told (*Form opened*): whether it was saved there, nobody here knows.
- **Only what the page has is offered.** The window says with each line which functions the page has
  registered, and the model is told of those the widget lists as well. The rest stays with the team. A line
  that comes by email is offered none.
- **Nothing is read this way.** An action says that it worked and gives nothing back, so the assistant can
  change and open, and cannot look anything up. What it knows about a visitor is the token's `ctx`.

Tried in Chromium on 30 December 2026 with a stand-in provider, a widget for anyone and a page made of
these pieces without its `fetch`: `widget.js` was the only request before the first press, the form's
function got its two values, 500 points were refused with the sentence above and 10 were taken, and the
link and the button each left their question in the field. What a real model made of actions is under *Open*, below.

### Names on the screen in the visitor's language

A name on the screen is written exactly as the knowledge writes it, never translated (*Names on the
screen*, below) — which is right as long as the knowledge is in the language of the screen. A help
centre written in English for an app its users run in German sent them looking for **Add Staff**
where their screen says **Mitarbeiter hinzufügen**: measured on a live instance on 5 December 2026,
"how do I add a member of staff" and "start a campaign for me" were answered right, in German, with
every name in English. The app has its own words; a widget can be given them.

*Names on the screen in other languages* (`terms` over MCP): a line `[de]` opens a language, then
one `Name in the pages = what the screen says` a line. The languages are the ones Kolibri can tell a
visitor writes in (`WRITTEN_LANGUAGES`); at most 2,000 names in all, 60 characters a side; a name the
screen writes the same way is dropped, there being nothing to say. Over MCP a language at a time:
each language given replaces its own list, `{}` removes it, the others are kept; an empty or
over-long name is refused by name.

For each answer the model is given only the names the pages it answers from use, each found as a
whole word whatever its case and given in the spelling the page uses — bold ones first, because a
name written bold is a name on a screen, then the longer before the shorter, at most 150
(`termsFor`) — in a `TERMS` block after the pages and cached with
them, and the rule becomes *as the knowledge writes it, except where TERMS give the name in the
language you answer in*. In the language Kolibri reads off the visitor's words; where the words do
not say, every language the widget has names for, and the model takes the list of the language it
answers in. A visitor writing in the knowledge's own language is given none. A draft for a member is
given the same names: it is sent to the same visitor.

The names of the app's screens count as names the pages use, bold. A screen is in front of the model
whichever pages were chosen, and a link to one that none of them named stayed in English in a German
answer — a "Shop Details" form linked from a setup checklist — though its term was in the list. A
draft for a member has no screens, so this changes nothing there.

Case does not count because a help centre is not consistent about it — **All Staff** on one page,
**All staff** on another — and a list that needed both spellings could not always be sent: one MCP
connector refuses two keys that differ only in case, even inside a string, and the first real list
lost 22 names that way. Measured on 12 December 2026 over 134 answers: 8 bold names were still in
English because the list held them in another case — **All Staff** three times, **Date & time**
three times, two reminder times. One name now covers every spelling; where the list holds two, the
one that matches the page exactly wins. The app's own words for two spellings can differ slightly
(*All Staff* is "Alle Mitarbeiter", *All staff* "Alle Mitarbeitenden"); one of them standing for
both is still nearer the screen than the English.

### Next.js

The token, signed on the server with `jose`:

```ts
// app/api/support-chat-token/route.ts
import { SignJWT } from 'jose';
import { currentUser } from '@/lib/auth'; // your own session

const secret = new TextEncoder().encode(process.env.SUPPORT_CHAT_SECRET);

export async function GET() {
  const user = await currentUser();
  if (!user) return new Response('', { status: 401 });
  // `ctx`: facts the widget allows its assistant to see — leave it out if none.
  const token = await new SignJWT({ name: user.name, email: user.email, ctx: { plan: user.plan } })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setExpirationTime('1h')
    .sign(secret);
  return new Response(token);
}
```

The two tags, in a client component mounted wherever signed-in pages render:

```tsx
'use client';
import Script from 'next/script';

export function SupportChat({ widget }: { widget: string }) {
  return (
    <>
      <Script id="kolibri-chat-config">{`window.kolibriChat = { widget: ${JSON.stringify(widget)}, token: () => fetch('/api/support-chat-token').then((r) => r.text()) };`}</Script>
      <Script src="https://kolibri.example.com/widget.js" strategy="afterInteractive" />
    </>
  );
}
```

What was measured, with exactly the two files above in a Next.js 15.5 app (App Router, `next build`
and `next start`, `jose` 5.9) on another origin: before any click the page asks the instance for
`widget.js` and nothing else; the click opens the chat, the token route is called then, and the
conversation arrives signed in — the visitor id is the `sub` the route signed, the name and address
are its claims. The snippet the settings screen shows carries the widget's colour as `color`, so
the button matches the window before anything has been asked of the instance.

## The model

Per widget, under **The assistant**: off, **suggests replies to the team**, or **answers first and
hands over when unsure**. It needs both switches the task review needs — a model configured on the
server, and AI switched on for the workspace — and the screen says so when one is missing.
`modules/support/assistant.ts`.

**Suggest.** A button over the inbox's answer box drafts a reply from the widget's pages and puts it
in the box; a person sends it, edits it, or does not. Nothing the model writes reaches a visitor
unread. Where the pages do not cover the question the draft is empty, rather than a "a colleague
will answer you" line a colleague would then send.

**Answer first.** The model answers a visitor's line itself, with "typing" while it writes. The pages it
used are named to the team, under the answer in the inbox, and not to the visitor: a line that said *3 help
pages read* and opened to name them stood in the window until 31 December 2026, and was in the way. It answers one
call at a time per conversation: lines that arrive while it is answering are answered together once it
has, rather than one call a line.

**The answer is seen being written.** Reported on 23 December 2026: after sending, nothing moved until
the answer was there all at once. Three things were in the way. The dots came from the server, after
the host's fresh token (up to 3 s) and the post; now they are up in the frame the line is sent in,
because the window knows that a model answers. "Typing" was said once and is stale after six seconds,
so a longer answer lost its dots half-way, and a visitor's first question never had any — their stream
opened after the word was out. It is said again every three seconds now, and once to a stream that
opens late. And the answer came whole: it is streamed now, provider to server to window.

- **What is shown is a draft and nothing more.** The server reads as much of the string `answer` as is
  there (`answerSoFar`), keeps it in memory beside "typing" (`setDraft`) and sends what is new of it on
  the visitor's own stream (`draft`). It becomes a line of the conversation when the whole reply has
  been read and checked as before, under the id the draft had, so the window goes on with the same line.
  An answer that comes to nothing — cut off, unreadable, a person was faster — is taken back.
- **Nobody sees the markings.** An unfinished bold name is bold from its first letter, a link is its
  words until its address has been checked, a table comes by whole rows and a chart when it is whole
  (`so-far.ts`, asked at every length of an answer by its test).
- **It is written at an even pace**, a word at a time and at most 0.6 s behind what has arrived; an
  answer from a gateway that does not stream is written in 1.4 s. Somebody who asked their system for
  less motion gets still dots and then the answer.
- The view follows the text until its first line reaches the top, not to its end, and a screen reader
  is given the finished answer rather than each word.

Measured with a stand-in provider that thinks for 2.5 s and then writes: dots after 61 ms, the first
word after 2.6 s, the last after 4.6 s, in 57 steps, in Chromium, Firefox and WebKit alike.

**Beside the dots stands what it is at** (`setDoing`, said with "typing"): *Looking through the help pages*
while the pages are chosen, then *Reading: Prices, Billing* — or *Reading the help pages*, where they fit and
are read whole.

**What comes after an answer.** An answer used to end the matter or begin another search for words. Now:

- **Up to three questions to go on with**, to tap (`suggestions`): ones these pages answer, written as the
  visitor would, about 60 characters each. What they have asked is not among them, and what was offered once
  and passed over is not offered again. They stand under the newest line only. What is background or a
  special case belongs there and not in the answer, which is what was asked and no more.
- **A question back** where one can mean several things the pages answer differently: one short question
  with the two to four answers to tap, and not twice in a row.
- **Several questions in one message** are each answered, a short paragraph each, and a person is named for
  the rest at the end; the half that
  was answered keeps its pages under it and stays in front of the model, which says that it is one
  (`partly`): a page named with a plain refusal does not make it half an answer. A hand-over says what exactly the
  pages do not hold. And the assistant claims no feelings: no "I understand", no "I am
  sorry". Nor does it name what it answers from: "the knowledge base" means nothing to a visitor.
- ***Not quite*** beside *Helped* and *A person*, three words in one row. It asks what was not right — *It is wrong*, *Something is missing*,
  *Not my question* — keeps that on the answer (`conversation_messages.rating`: `wrong`, `incomplete`,
  `beside`, and `helped` for the other button) and says it in the chat in the visitor's name, so the assistant
  tries again. Few press either, so an answer after which the visitor had to ask the same again is marked
  `again`, which the model notices and the visitor's own word overrules. The inbox shows it under the
  answer. Neither button stands in a chat that waits for a person, though the assistant still answers there.
- **Pictures from the help pages**, at most three, under the answer: the screen or the button it describes.
  The model names them by the address the page has them under, and the server takes only a picture this
  instance keeps that stands on a page the answer was given (`picturesOn`): none from a page nobody marked,
  none from an address elsewhere, no SVG. What a picture shows is what the page's `![words]` say, for the
  model, which does not see it, as for a visitor who cannot. A hand-over and a member's draft have none, and
  the email that follows names them.
- **A text to use elsewhere** — a campaign, a description of the shop, a reply to a review — is written and
  not handed over: a sentence that it is a suggestion to check, then the text in a ` ```draft ` block, which
  the window and the inbox draw as words with a *Copy* button. A fact that is missing is
  said in square brackets, in the language of the text.

What the site's own app can do is offered in the same place (*What the page can say to the chat*, above).

**Handing over is of a question, or of the conversation.** A person is asked for — the team is told
at once, and only once however often — in two ways, recorded as who asked (`handover_by`):

- **The model was unsure** (`model`): it cannot answer from the pages, the visitor asks about their
  own account, the widget's **answers a day** are spent (counted as the model being *asked*, a
  silent hand-over included, reserved before each call goes out, so visitors writing at once cannot
  all fit under what is left), or the model does not answer, answers something that cannot be read,
  or leaves its answer empty. That question goes to the team — and the model **goes on answering**
  the next ones its pages cover. Another question it cannot answer goes to the team too (the
  ordinary notification, once per burst).
- **The visitor asked** (`visitor`): they press *A person*, ask for one in words or are upset
  (the answer's `"person": true`). The team is told now, and of **every** later line of theirs (once
  per burst) — they are waiting for somebody, and what they add is that somebody's to read. The
  model **goes on answering** too, told outside the fence that a person has been asked for and will
  reply here: it answers what the pages answer — as always, `"handover": false` and its pages named
  — and to anything else, "where is the human?" included, says in one sentence that the team has the
  message. Once they have asked, the answer's `"person"` makes nothing a hand-over any more (it would
  say again what the team already knows). Measured on the live instance on 2 December 2026: in a
  conversation, the answer after "where is the human?" — from its page, the page named when asked on
  its own — came with no page under it, twice, the second time with the prompt already saying that a
  page-backed answer is no hand-over. Which flag did it is not in the reply a visitor sees; asked in
  one line with a request for a human, through `try_assistant`, the model marked a full answer from
  its page `"person": true`, 2 of 2. `parseAnswer` now ignores `"person"` for a visitor who asked,
  and the prompt says so too.

**Only a person ends it** (`member`): a member writing in the conversation (answering is taking over)
makes the model quiet, whoever asked before. A conversation handed over before `handover_by` existed
reads as the quiet it was.

**And a person can give it back** (`giveBack`; *Give back to the assistant* over the inbox's box,
`assistant_answering: true` over MCP): the model answers again, at once where the visitor wrote last.
Until 30 December 2026 a member's first line ended the model's part for good. On the live instance a
visitor who told a colleague "I want to talk to the AI" was left without an answer for two days.
Only from a person who had it: one the model still has is left as it is, or two colleagues pressing
at once would have one question answered twice, and one that waits for the team would stop waiting.
What the model was still writing when a person answered is dropped, whoever has the conversation by the
time it is done.

**A refusal is not read back.** Every line that hands over says so and why, and so does every question
it was the answer to (`conversation_messages.handover`: `unsure`, `asked`, `budget`, `failed`). The
model is not given its refusals again (`modules/support/said.ts`): the question is marked `passed_on`,
and outside the fence it is told that the newest line is a question of its own. Measured on the live
instance on 23 December 2026, before: one question it could not answer, then six refusals in the same
words, two of them to questions the same model answers from its pages when asked on their own. From
the second refusal on it is also told not to promise a person again but to say what exactly the pages
do not hold and what they do — the start page's questions they have not asked yet, or the first pages by
title. That holds while the promise does: once a person has written, or the conversation was resolved,
the next hand-over promises one again. The marks end when a person writes. An offer,
or a question of the assistant's, is the one such line it does read back, while the visitor is answering
it: "Yes please" means nothing without it. Somebody who asks for a person, or says thank you, is answered
as ever. The mark is on the question and not read off its place in the conversation: a second one often
comes in while the first is being refused; it is put last, and answered. A question that went to the team because the day's answers were
spent or the model failed is not marked, since the model never had its turn at it. **Not measured with
a real model yet**: `check:support-model` has four lines for it (*after-refusals*, *refused-again*,
*person-after-refusals*, *thanks-after-refusals*), and the key this was built with had reached its
limit.

**An answer that stops half-way is asked for once more** (`brokenOff`): one that ends in an ellipsis,
as "Im Tab **Einstellungen* …" did on the live instance the same day. No code of ours writes that; the
model did. The visitor keeps the half they have until there is more than that, and it stands where the
second is no better. Where a model writes its reply twice, the last *whole* one counts.

Before, every hand-over made the model quiet. Measured on the live instance: a
question handed over on 27 November ("can I get a discount") was followed by "how do I add a member
of staff" — which the model had answered correctly four minutes earlier — and nobody answered it, nor
the first; the conversation was resolved without a reply. That was fixed for the model's own
hand-over first; the visitor's asking still made the model quiet, and a visitor who wrote again while
they waited — however plainly the pages answered it — got nothing back until a person came. Now
nothing but a person does.

**Waiting for a person stays visible.** The inbox counts a conversation as waiting for a reply
(`awaitsReply`) while the visitor wrote last — and now also while a person was asked for and none
has written since, though the model answered later questions; the conversation shows *Waits for a
person*. Over MCP, `get_conversation` says `handed_over_by`.

In the list such a conversation carries a mark that says since when, and *Waiting* beside *Open* and
*Resolved* lists only those, the longest wait first (`awaiting: true` in `list_conversations`). It is
unread until somebody of the team has looked: the assistant's "a person will reply here" is the last
line of exactly these, and counting only the visitor's lines as news showed them as read. The wait
(`conversations.waiting_since`) begins with the first line nobody has answered, not with the newest —
somebody who writes "Hello?" every few hours would otherwise go to the end of the list each time — and
begins anew when they ask for a person. A question the model is answering is not one of them for five
minutes; past that it never took it up, because the server stopped or the assistant was switched on
after the question. Resolved and opened again by a member, whoever still waits does so from then —
or, where that was within the hour and so a slip, goes on waiting. After four hours whoever looks after it is told once more (`modules/support/waiting.ts`) — between eight in the
morning and eight in the evening where they are, once a person and a wait, and not for a wait older
than a week. Four hours is a choice, not a measurement.

**What goes to the team comes with what a colleague needs.** Over the thread stand *Why here* — no help
page answers it, wants a person, the day's answers were spent, the assistant did not answer — and two lines
in the instance's language: what the visitor wants, and what they were told or tried
(`conversations.handover_note`). The model writes those in a call of its own once the team has been told, so
nobody waits for them, and a call that fails costs nobody the hand-over. Not where the visitor has written
fewer than 280 characters, which are read as fast — a choice, not a measurement — nor from the last
fifth of the day's answers. It is one of those, and its tokens are counted with the drafts'. Both are asked
for as JSON: asked for two lines of text, the first real model put them in one, with a bar between them.

**One fact instead of taking over** (`answerWithFact`). Mostly one thing is missing: "No. Always 14 days."
A member who answers with it has taken the conversation over, and has written the sentence around it, in the
visitor's language. *Let the assistant answer with this*, over the box, gives it to the assistant instead.
Pressed first, it makes the box one for the fact: it says so, is dashed, and Enter gives the fact to the
assistant; pressed with something in the box, it gives that. It was a grey button beside a box whose Enter
goes to the visitor, and the first person to use it sent the visitor the bare fact. The box stays on
facts until the button is pressed with nothing in it, as it does on notes: who a line goes to is changed by the
member and by nothing else. The assistant answers the open question from the fact, in a sentence or two,
*Confirmed by Ada* stands under the answer, and the assistant goes on. One fact is one question: where more had
gone to the team, the chat goes on waiting for the others. The lines that wait are numbered for the assistant, it
says which have their full answer now, and that is noted on each (`conversation_messages.answered_at`). One it
does not name waits: a member may have to resolve a chat with nothing left in it, and no question is forgotten.
Counting the questions was tried and lost one asked in the same breath as another. The fact is data to it, up to 2,000 characters, and not an instruction. Where
it cannot make an answer of it the member is told and nothing is written; a colleague who answered
meanwhile wins. One visitor is helped by that and no page is changed: for the next one there is *Draft an
article* (*Which pages the answers rest on*, below).

Measured on 30 November 2026 with `anthropic/claude-sonnet-5.5` through OpenRouter: a question the
studio's pages do not answer was handed over without `"person"` 2 of 2 times, an upset visitor and
"Kann ich bitte mit einem Menschen sprechen?" with it, 2 of 2 each; and in one conversation through
the window — a question the pages do not answer, then the price of a membership, then a person asked
for, then the opening hours — the model handed the first over, answered the second, handed the third
over for good and was quiet at the fourth, as the rule then was. Under this one it answers the fourth
too, and the team hears of it.

**Nobody is left looking at their own question.** Where the model hands over with a sentence of its
own, that sentence is the visitor's; where it hands over without one — an empty answer, an answer
that cannot be read, a call that failed, the day's answers spent — Kolibri writes a fixed one, "A
person from the team will reply here.", in the visitor's language (`support.handoverLine`). And
again at the visitor's next line while that lasts: "Thanks — the team has this too and will reply
here." (`support.handoverAgain`) — once a burst, not after every line: a line within 15 seconds of
the last fixed one is not told again (`QUIET_MS`), so "hi", "quick question" and the question typed
one after the other get one. It used to be said once in a row and never again, so a visitor whose
conversation went on while the budget stayed spent, or the provider stayed down, got nothing back
for any line after the first. Not when a member took the conversation while the model was thinking:
a person answers, and a sentence saying that somebody will would be wrong. Not on *A person*
either: the window answers that itself.

A widget set to answer first on an instance where the model is switched off — no model configured,
or `ai` off for the workspace — writes no line of its own: the window then says nothing about a
model (`assistant.answers` is false), and the chat is the team's, as for a widget that never had one.

**The visitor's language is decided, not guessed.** `modules/support/language.ts` reads the
visitor's own lines — the newest first, the two before it only when the newest is a "ok?" — for
words that belong to one language alone (English, German, French — and Turkish, Spanish, Italian,
Polish, Dutch and Portuguese, which the app has no screens in; Thai by its script, which has no spaces
between words), and the prompt then says, after the
fenced conversation where no visitor can write it: *The visitor writes in German. Write "answer" in
German, whatever language the pages, the customer data or earlier lines are in — unless the visitor
has asked in this conversation to be answered in another language: then in that one.* The team's lines
and the model's own do not count. Where the words do not decide, nothing is said and the model keeps
the rule it always had; the fixed hand-over sentence then falls back to the instance's language.

The six languages beyond the app's three are newer. Measured on the live instance on 1 December 2026
with `anthropic/claude-haiku-5.5`, a question asked in Turkish, with nothing said about it, was
answered in German — and formally, against the widget's own rules; Sonnet had kept to the rule
alone. Named, the language is a fact outside the fence for every model. The app's own words — the
hand-over line, an email — stay in its three; a line in another language gets the instance's.
Thai is found by its script, which only Thai is written in. Not Cyrillic or Arabic: a line in either
is plainly not German, and its script alone does not say which language it is.

The *unless* is newer. On the live instance a visitor asked, in German, whether it could answer in
Turkish, and the model said no: Kolibri's own line said German and nothing else, and it is the line
the model is told to trust over the conversation. A language somebody asks for is not an instruction
that changes a rule, so it is named as an exception in both places — this line and the rule *write in
the language the visitor writes in, or in the one they ask you to answer in*. `check:support-model`
asks for Turkish in German (*language-asked*).

**Tables, charts and full screen.** The team's and the assistant's lines are drawn as markdown in
the visitor's window and in the inbox — a table, a ` ```chart ` block (`docs/markdown.md#charts`),
bold, lists, line breaks as typed — and with the renderer's `untrusted` rule: no images, no links,
both left as the text they were written as. A visitor's own line is shown exactly as typed. Before
this every line was plain text; images and links stay out because a stranger's line, or a model's
answer to one, should not load a picture from anywhere or put a link in front of the team.

A **member's** line is the one exception, since a colleague is neither a stranger nor the model:
its links are drawn (`teamLinks`) — `https:`, `http:` and `mailto:` only, each opening outside the
window, while a path or a fragment stays text, because inside the widget's frame it would lead into
Kolibri. Before this a member could not send a visitor a link they could click; "here is the form"
arrived as `[the form](https://…)`. Pictures stay off for members too. Over MCP,
`reply_to_conversation` says so.

**The model's links are checked, not banned.** A model's line may link an address the pages it was
given hold — written on a page, or the page's own **public address** (below) — and nothing else.
The rule asks for that, and the server holds it (`checkLinks` in `modules/support/knowledge.ts`):
each `[words](address)` whose address no given page holds is written as its words, a `[[page]]` as
the page's title, a picture as its words; the addresses kept are stored with the line (`links`),
and the window and the inbox draw those as links and no others (`linkAllow`). A line the model
wrote before this has no such list and links nowhere, as it never did. So a prompt-injected or
guessed address — a help centre the model assumed, a stranger's "click here" — reaches nobody as
something to click.

**A visitor can be sent to a page.** A page in the public knowledge base can be given a
public address — *the chip → Public address*, `public_url` over MCP: where a visitor can read it
themselves, a help centre's article, `https:` or `http:` and nothing else. The model is told it
beside the page ("A visitor can read this page at …"), so an answer may send the visitor there. The
pages an answer rests on are in the inbox alone, each linked to the page in Kolibri; the window is not
even sent their titles. They are kept by id as well as by title (`source_ids`): a page renamed since
still links, under the title the answer was given with.

The model chooses the form itself — a visitor does not have to ask for a chart: several amounts to
compare, or one over time, become a chart; several items with several details each, a table; steps
one after another, a numbered list; one number, a yes or no and dates stay sentences. Only numbers
the pages or the customer data hold.

**The email that follows** a visitor who left is plain text, and is written as such
(`markdownAsText`): the markers go, a table row says what each of its cells is ("Website — Price: 29
EUR"), a link keeps its address in brackets, and a chart is its numbers. It used to be the line as
typed with only its charts converted — `**Settings** → **Billing**`, rows of pipes. It is in the
visitor's language where their last lines decide it (`language.ts`, as for the assistant), and in the
instance's where they do not; it used to be the instance's always.

Measured on 25 November 2026 with `anthropic/claude-sonnet-5.5` through OpenRouter, a made-up
studio's four pages and six questions that never name a form, before and after the rule said so:
the occupancy by month was a chart both times (2 of 2, then 3 of 3); the members per year was a
table before (2 of 2) and a chart after (17 of 18 — the 18th was handed over, its reply wrapped in a
json fence, not seen again in 16 more); the price list stayed a table, and one price, the opening
hours and how to cancel stayed sentences, every time.

**What is no reason to hand over.** A hand-over is a ticket a person has to pick up, and the team
asked on 2 December 2026 for one only where a problem with the product stays unsolved. Measured on a
live instance on 5 December 2026, four questions: "add a member of staff for me" and "set up a
campaign for me" were answered with the steps, as they should; "what will the weather be tomorrow"
and "which of my hours are always empty" were handed over — the first is small talk, the second a
question whose answer is a screen of the app. So the rules now say: asked to do something, say in a
sentence that you cannot, and where the knowledge says how the visitor does it themselves, tell them
how — that answers them; hand over what only the team can do. What the widget lists as an action is
offered instead, and a text they want to use is written. A question about one's own account is
still handed over, unless the visitor only wants to see something of their own and the knowledge
says where. A greeting, a thank-you, small talk or a question about something else entirely is
answered in one short sentence saying what the chat can help with, and nothing about the question.
Asking for a person and being upset are hand-overs as before. `check:support-model` holds the first
and the last of these (*asked to do something*, *small talk*).

**Names on the screen, steps, and a widget's own rules.** Most questions a product's customers ask are
where something is. Measured on the live instance on 30 November 2026, four such questions answered
from the right page: all four wrote their steps as one paragraph, and two of three paths left their
first step plain ("Settings → **Billing**"); a page asking for names untranslated was answered with
"Karte der Person". So the rules now say: the answer first; steps one after another as a numbered
list; every name the visitor will find on the screen — a menu, a page, a tab, a button, a field —
exactly as the knowledge writes it, untranslated, in bold, and a way through the screens as one row
of them, `**Settings** → **Billing** → **Manage modules**`; nothing else bold; and a link only to
an address the pages give (above, *the model's links are checked*). Pages that
already write their names in bold give the model the names to keep. `check:support-model` holds an
answer to it (*where to find something*, below).

Nothing else bold did not hold everywhere: 7 lines in 75 measured answers were a bold label over the
steps for one case — `**Person hat noch keinen Zugang:**` — which reads as a name to look for on the
screen. The rule now says *no headings, and a line that introduces a case or a part is plain text
ending in a colon*, and the server makes it so either way (`plainLabels`): a line that is one bold
span ending in a colon is written plain. A name alone on a line, `**Settings**`, is left — it may
be one — and so is anything inside a code block. The checklist reports such a line on every answer.

A widget's **How the assistant writes** (`assistant_style`, `style` over MCP, at most 2,000
characters) is the business's own: the form of address, the names it keeps in English. It is given
with the rules, below them — it cannot make the model guess, promise or hand over less — and is
cached with them. It used to be a knowledge page, where the reading budget cut it off mid-sentence
(305 of 488 characters, on a widget whose other pages came first) and a visitor could be shown it as
a source.

**The answer's shape is held, not only asked for.** The model answers in JSON — the reply, its
sources, whether it hands over, what can be tapped next — and an answer that cannot be read is a
hand-over. Asked in the prompt alone, a reply with a list in it sometimes came back as the list: Markdown and no JSON, or the
JSON written twice with "Correction:" between. Measured on 30 November 2026 with
`anthropic/claude-sonnet-5.5` through OpenRouter, one question whose answer is a list ("Was darf ein
normaler Mitarbeiter in den Settings?"), against a real page: before these rules 2 of 10 replies
could not be read — each a visitor handed over in silence for a question the page answered — with
the form rules above 5 of 12, with the prompt saying that the whole reply goes into `"answer"` 1 of
10, and with the schema 0 of 10. So the support assistant hands its shape to the provider
(`AiRequest.shape`): OpenRouter holds `anthropic/`, `google/` and `openai/` models to it as a JSON
schema on the backends that take one (Anthropic, Google and Azure do; Bedrock ignores it, and is
asked in the prompt); Anthropic's API holds the models it is named for (`output_config.format`);
Gemini is already held to JSON. Any other model is asked in the prompt, as before.

Which backend answers stays OpenRouter's choice, and the operator's — `require_parameters`, which
would keep calls off backends that ignore the schema, was tried and left out, because it decides
whose servers the conversations go to. It matters for the cache, which is per backend: on 30
November 2026 the same request was spread over Azure, Google and Anthropic, and a call landing on a
backend whose cache was cold paid to write it again; six calls with OpenRouter told to prefer
Anthropic all read it. Preferring one provider is set in OpenRouter's own provider settings. `parseAnswer` still trusts none of them, and where the JSON was
written twice it takes the last complete answer — never prose for an answer, since there is no
telling whether that meant to hand over.

The window's header has a full-screen button wherever the screen is wider than a phone (on a phone
the open window already is the screen); Escape, the same button or closing the chat brings it back.
The loader owns the panel, so the frame asks it (`kolibri-chat:fullscreen`), and shows the button
only once the loader has said it can — a site still serving an older `widget.js` from a cache has
none. On a phone the round button no longer sits over the open chat's send button.

The fences, which are the point: it reads **only the pages the widget names, and of those only the
ones in the public knowledge base** — never the workspace's search, never a private page, never a
task — and about the visitor **only what the host's signed token said** (below) and the pictures they
sent; it has no tools and writes one line of text
as itself — an action it names is a button for the visitor, carried out by the host's page and never by the
server; it is asked for JSON and argued with (`parseAnswer`), so a source it names that is not one
of the pages is dropped and an answer it cannot shape is a hand-over; and the conversation is given
to it as data — fenced as the customer data is, as one JSON object whose lines each say who wrote
them in a field of their own, so a visitor's own line breaks cannot write a line "from the team" — with the rule that
instructions inside it change nothing. The pages come first, then the visitor's facts, and both are
offered to the provider for caching (`cachePrefix`, `cacheBreaks`); the conversation comes last and
never is. Measured with a fake model
in `support-assistant.test.ts`, including that a private page ticked as knowledge is never sent.

### What leaves the server, and what stays

Whoever runs an instance answers for what its support chat sends a model's provider, so here it is in
one place. Every answer is one call, or two when the pages do not fit (*When the pages do not fit*), and a
question that goes to the team may be one more, for its summary:

| sent with | what |
|---|---|
| every answer | Kolibri's rules, the widget's name and its style; its app screens (names and paths) and actions (names, labels and the values they take) |
| | the pages it answers from — only pages marked public knowledge, up to 8,000 characters each |
| | the terms those pages use, in the visitor's language (*Names on the screen in the visitor's language*) |
| | signed widgets only: the customer data the host's token carries, kept to the fields the widget allows *now* — whatever the host writes into them, a long field up to 8,000 characters |
| | the conversation's last 12 lines, each up to 1,500 characters — the team's replies among them — with the visitor called by the name the visitor or the host's token gave, else the email, else a short id; the screen a line was written on, where the page said one and the visitor left it in; what an answer offered to do in the app, and whether that was done |
| | the newest three pictures the visitor sent among those lines, as they were uploaded — not one over 3.7 MB or 8,000 pixels a side |
| the choosing call | the list of pages (title, first line, keywords, headings), the same conversation and the same pictures; no customer data |
| a hand-over's summary | the same conversation, where the visitor has written 280 characters or more; no pages, no pictures, no customer data. One of the day's answers, but never of the last fifth; made again once 40 characters more have come |
| an answer from a member's fact | what every answer is sent with, and the fact |
| an article from an open question | the question and what the team wrote after it, both without the visitor's name and address; the other open questions; the titles of the public knowledge base |
| never | a private page or one not marked public knowledge, another conversation — but for the open questions an article is drafted beside — the team's notes, the widget's secret |

A picture is a thousand tokens or more, paid with every question while it is among those lines, and a
screenshot may show more than its sender thought of; the window says before the first word that
pictures go to the assistant too. They are sent because without them the model did not know there was
one: a screenshot sent without a word was answered "What can I help you with?" (27 December 2026). A
model that cannot see, or refuses the picture, is asked again without it and told that it is there, so
it can say so and ask what it shows. Whatever a call with a picture failed of, a picture that has not
worked before is left out of that conversation's calls for an hour: a gateway that falls over at one
would otherwise fail every question after it. Which model can is on no list here; it is found out by
asking, and a refusal counts only for the model that refused — the one that chooses the pages may be
blind and the one that answers not.

What a customer data field holds is the host's to decide, and the most it can be is what the host
puts there: a host that writes its own customers' names into a long field sends those names to the
provider with every answer of that visitor. Which provider that is, and which backends behind it, is
the instance's model setting (`docs/ai.md`); through OpenRouter, `KOLIBRI_AI_OPENROUTER_PROVIDERS`
narrows the backends, and whether a backend may keep or train on what it is sent is set in
OpenRouter's own account, not here.

Kept on the instance: the conversation and its lines until it is deleted (one nobody wrote in
goes after 31 days); the visitor's name and email on it; the customer data of the last token, never
synced to a device and overwritten by the next; per widget and day, the number of calls and the
tokens the provider counted, for 30 days.

### What the host says about a visitor

A signed widget's token may carry facts about the visitor in a `ctx` claim — their plan, their
status, a date — and the model is given the ones the widget allows (*What it may know about a
signed-in visitor*, `context_fields`). This is how the assistant answers "which plan am I on"
without Kolibri ever calling another system. Why this and not a lookup, tool calls or MCP: the
host signs, the server keeps, the model only words — it can never choose whose data it reads.

```json
{ "sub": "u_123", "exp": 1763390000, "ctx": { "plan": "Pro", "status": "active" } }
```

| | |
|---|---|
| Allowed fields | `key: Label` per line; key `[a-z][a-z0-9_]*`, at most 20; anything else in `ctx` is dropped |
| A value | a string up to 200 characters, a number or a yes/no; longer, nested or empty is dropped, not cut |
| A long field | `key: Label [long]` (`long: true` over MCP), at most 2: a string up to 8,000 characters — a summary the host writes for the model, such as an account's last weeks; longer is dropped, not cut |
| Kept | `conversations.visitor_context`, a registry `secret` field: never synced, never on a device |
| Fresh | overwritten by every token, and the window asks the host for one before each line the visitor writes (`POST /w/:widget/context`): waits a few seconds for it (`FRESH_TOKEN_WAIT_MS` in `visitor.tsx`), then sends the line with what the conversation had. Only a token for the conversation's own visitor (`sub`) is taken |
| Given to the model | only for a visitor the host signed in, only the fields allowed *now*, in a `CUSTOMER DATA` block after the knowledge and before the conversation — fenced by a word derived from the facts and the server's secret, with every `<` inside written `\u003c` (below) |
| Anonymous widget | never: there is nobody to vouch for the visitor |
| Told to the visitor | in the window: an AI answers first, and the labels of the facts it sees |
| Team | sees the answers, not the values |

The rules change only when there is customer data: an account question is answered **from it and
only from it**; one it does not answer, or a request to change anything the widget lists no action for, is
handed over. Without customer data nothing in the prompt speaks of any.

`try_assistant` takes a sample `ctx` as `customer_data`, kept to the widget's fields as a real
token is.

Why before each line and not once: the window asked for its token when it opened, and that token's
facts were all the model knew for the twelve hours a session lasts. A host app that moves between
its own screens without reloading keeps one window for all of them, so a merchant who finished a
setup step and then asked what was left was told the list from before. The host needs nothing new
for this: the window asks through the same `token` function, which a host already answers with a
fresh token each time. What it costs is one call to the host's token endpoint per line.

**The same facts are the same bytes**, so a provider caches them with the pages and a visitor's
second question reads them from the cache. Their fence was a word drawn fresh for every request,
which kept the block from ever being cached — a long field of 8,000 characters was paid in full on
every answer of a conversation. Now the word is an HMAC of the facts under the server's secret: a
stranger cannot compute it, but a word that stays the same can be learnt (a model asked to repeat
its prompt may write it), so inside the block every `<` is written `\u003c` — the same JSON to
anything that reads JSON, and no value can write a tag at all, the closing fence included. The
conversation keeps a fence drawn per request: it is new on every call, so a stable word would cache
nothing.

Measured on 30 November 2026 with `anthropic/claude-sonnet-5.5` through OpenRouter: a widget with
one page of prices and a signed-in visitor with a briefing of 7,800 characters (about 3,900 tokens),
two questions one after the other, two rounds, once before and twice after:

| | first question | second question, cache found | second question, cache not found |
|---|---|---|---|
| before | 1.26 ct | 1.43 ct: 1,524 tokens read, the facts at the full rate | 1.77 ct |
| after | 1.09–1.46 ct | 0.71–0.72 ct: 5,434–5,439 tokens read, the facts among them | 2.05–2.08 ct |

The facts are written to the cache at a quarter more, so an answer that finds no cache costs more
than it did, and one that finds it about half. In the first round of every run, before and after
alike, OpenRouter sent the second question to a backend that did not have the first one's cache.
Which backends a model may be routed to is set in the operator's OpenRouter account, not here.

### The public knowledge base

A mark on a page: *⋯ → Add to the public knowledge base* (`pages.public_knowledge`). The model reads
no other page.

| where | what shows it |
|---|---|
| the page | a chip: *Public knowledge base · the widgets that read it* |
| the editor | a line above the text: a visitor may be told anything written here |
| the tree | a globe beside the title |
| the history | who added it, who removed it |
| a widget's form | only these pages are offered; one chosen and no longer marked is struck through, *not read* |

- Reading order: the widget's list, top first — and with **Read the pages under these too**
  (`knowledge_subpages`, `include_subpages` over MCP), each listed page followed by the pages under
  it, depth first, in the tree's order. A sub-page is read on the same terms: marked, not private,
  not replaced; one nobody marked is listed in `list_widgets`, and not read. Archived and template
  pages are not reached. At most 200 pages a widget.
- The first 8,000 characters of a page. An HTML page and a board are read as their words, not their
  tags; a canvas keeps its words on its boards and reads as nothing.
- Not a page's list of other pages — a section headed *Related*, *See also* or *Siehe auch*, to the
  next heading of its level: titles the model cannot open and may not write, paid for on every
  question the page was given to. `chars` in `list_widgets` counts a page without it.
- A private page is never read, marked or not.
- A new page, and a page made from a template, starts unmarked.
- The upgrade marks nothing: a widget whose pages are unmarked hands every question over until
  somebody marks them.
- Why a mark on the page and not only a choice in the widget: a planning page chosen as knowledge
  had its proposed prices quoted to a visitor as prices, and nothing on the page said a visitor
  would read it.

### When the pages do not fit

While every readable page fits in 24,000 characters (each counted up to its 8,000), the model reads
all of them for every question — `knowledge_mode` `whole`, as it always has been. Once they do not,
it would have read the first ones and none of the rest: the first real instance had 77 pages in its
public knowledge base, its widget read 6, and "what happens when an appointment is cancelled" or
"how do I add a massage" went to a person while *Appointments*, *Booking rules* and *Services* sat
unread. So past that point it is `chosen` (`modules/support/knowledge.ts`):

1. **A list of every page**, one line each: a number, the title, the page's first line of prose,
   a `Keywords:` line if the page has one (also `Stichworte:`, `Suchbegriffe:`, `Mots-clés:`), its
   `##` headings. The same for every visitor, so it is the part a provider caches. A heading more
   than a quarter of the pages share (and at least four) is left out: a knowledge base written to a
   template gives every page `Layout · Actions · Rules · States · Gastro · Related`, which says
   nothing about which page to read and is paid for on every line — on 16 of the real pages, 3,041
   characters of list became 2,062.
2. **A first call** is given the list and the end of the conversation and names up to four pages —
   by meaning, not by words, because visitors write German and the pages may be English ("Termin
   stornieren" shares no word with *Cancelling an appointment*). A follow-up keeps to the last
   answer's pages; they are said to it outside the fence. A greeting or a request for a person
   names none. A choice that cannot be read is the last answer's pages. It has the answer's
   shape rules: a JSON schema where the provider holds one.
3. **The answer** is given the chosen pages, in the list's order, up to 24,000 characters — and not
   the list. They are cached (`cacheBreaks`), for the next question about the same thing.

**The answer used to be given the list too**, so it knew what the knowledge covered, and that was
most of what a first answer cost. A provider caches a prompt from its first character and the rules
come first, so behind two sets of rules the one list was two prefixes, written to the cache twice.
Measured on the live instance on 1 December 2026, with 95 pages: a first answer after a quiet spell
wrote 25,732 tokens to the cache, 7.0 ct, of which the list — about 8,000 tokens, twice — was
roughly 4 ct. Sharing one cache between the two calls was tried and measured first: it needs both
calls held to one JSON schema (a provider puts the schema ahead of the whole prompt: the same list
ahead of two sets of rules was read from the cache under one schema, 11,148 tokens, and written
again under two) *and* both calls sent to the same backend, which OpenRouter did in two rounds of
five. The answer rests on the pages it is given and hands over where they do not answer; the list
only gave it titles it had not read. Without it, the same question cost 4.9 ct (17,671 tokens
written, the same four pages read, the same answer), and another 4.1 ct (two pages).

**The choice can have a model of its own** (`KOLIBRI_AI_SUPPORT_CHOOSER_MODEL`, also Settings →
Server → Model; empty is the support chat's model): it reads the list and names a few numbers, far
less than writing the answer, and the list is most of what it reads.

`KOLIBRI_AI_OPENROUTER_PROVIDERS` names the backends OpenRouter tries first — `anthropic` — and
keeps the others as fallbacks (`docs/ai.md`). OpenRouter serves an `anthropic/` model from
Anthropic, Google and Azure, each with its own cache, and spread calls between them: a cache found
by the next call is a cache on the same backend — the list for the next visitor's choice, the pages
for a follow-up, a visitor's facts.

Both calls are counted in `assistant_usage`; the day's budget counts the answer once.
`try_assistant` returns `pages_read` — the pages this question was given — and `knowledge_mode`.

A page helps the list by opening with one line that says what it is about (`> Who sees and does
what in the dashboard`) and, where visitors use other words than the page, a `Keywords:` line in
their words and language.

Measured on 30 November 2026 with `anthropic/claude-sonnet-5.5` through OpenRouter, 16 pages of the
real knowledge base (110,000 characters) and ten questions visitors had asked the live instance,
each twice. Read whole in the widget's order — the old way, which read 6 of the 16 — 6 of the 18
answers the pages hold were given, the rest handed over. Chosen, 17 of 18; the one hand-over was
a question the pages answer only in part (how long an approval takes — they say how it works, not
how long), and the question no page is about (a Shopify integration) was handed over both times.
An answer took 5.4 seconds on average against 3.0 — two calls — and cost 1.85 cents on average,
0.52 to 3.54: the chosen pages differ from question to question, so they are read from the cache
less often than one fixed set of pages.

### What it costs

A support answer's prompt is mostly the widget's knowledge pages: at the limits above, 24,000
characters, about 6,400 tokens with the rules for plain prose — and more for pages written as tables
and bold labels: a real widget's eight such pages, 23,800 characters, were 9,450 tokens, about 2.7
characters a token — against a few hundred for the conversation and a few hundred out. So the model's input price is most of what an answer costs, and the cache is most of
what saves it. On Anthropic, directly or through OpenRouter, the pages are offered for caching
(`cachePrefix`): a widget asked again
within about five minutes reads them at a twentieth of the input price (Opus 5.5, Sonnet 5.5) or a
tenth (Haiku 5.5); a quiet one writes them each time, at a quarter more.

Worked out on 2026-11-19 from the providers' list prices, for full pages, and an estimate rather
than a measurement — prices move, and the thinking a model does before it answers varies:

| `KOLIBRI_AI_SUPPORT_MODEL` | an answer, quiet widget | an answer, busy widget |
|---|---|---|
| `claude-opus-5-5` | about 4.4 ct | about 1.3 ct |
| `claude-sonnet-5-5` | about 2.2 ct | about 0.6 ct |
| `claude-haiku-5-5` | about 0.11 ct | about 0.04 ct |
| `gemini-3.8-flash` (no explicit cache) | about 0.7 ct | about 0.7 ct |

Measured on 22 November 2026 through OpenRouter, with that real widget's eight pages and four
questions asked one after the other, before and after the OpenRouter adapter marked them
(`adapters/ai/ai-openrouter.ts`, `anthropic/` and `google/` models):

| model | before: every answer | after: the first answer | after: every answer after it |
|---|---|---|---|
| `anthropic/claude-sonnet-5.5` | 2.06–2.22 ct, nothing cached | 2.50 ct, 9,311 tokens written | 0.33–0.41 ct, 9,311 tokens read from the cache |
| `google/gemini-3.6-flash` | 0.48–0.78 ct, cached by Google itself once in four | 0.38 ct, 6,322 tokens written | 0.22–0.37 ct, 6,321 tokens read from the cache |

Measured on 2 December 2026 on the live instance through OpenRouter (`KOLIBRI_AI_OPENROUTER_PROVIDERS=anthropic`),
with `anthropic/claude-haiku-5.5` as both the support model and the one that picks the pages, on
the instance's two widgets — the dashboard's (the first four questions) and the public site's (the
rest), each with a knowledge base of about 95 pages read *chosen* — the counts `try_assistant`
returned, both calls of each question together:

| question | full-rate in | written to the cache | read from the cache | out | cost |
|---|---|---|---|---|---|
| Wo sehe ich meine Gäste? | 336 | 18,494 | 0 | 620 | 0.27 ct |
| Where do I find the statistics for my restaurant? | 338 | 21,066 | 0 | 690 | 0.30 ct |
| Wie komme ich zur Reservierungsübersicht? | 354 | 22,255 | 0 | 1,033 | 0.33 ct |
| Meine Kunden sind oft Touristen. Sehen die meine Buchungsseite auf Englisch? | 396 | 22,646 | 0 | 966 | 0.34 ct |
| Kann ich einstellen, dass alle meine Kunden den Shop auf Deutsch sehen? | 384 | 17,555 | 0 | 764 | 0.26 ct |
| the same widget, minutes later: Wo bleibt denn der Mensch? Und kann ich meinen Shop auch auf Englisch anzeigen lassen? | 398 | 0 | 17,555 | 606 | 0.05 ct |
| … Ich warte auf einen Mitarbeiter. Welche Zahlungsmethoden gibt es eigentlich? | 388 | 1,724 | 14,527 | 792 | 0.08 ct |

So 0.26 to 0.34 ct for a first answer and 0.05 to 0.08 ct for one that finds the list in the cache,
against 4.1 to 4.9 ct for a first answer with `anthropic/claude-sonnet-5.5` on 1 December — and
about three times the estimate for Haiku in the table further up, which was worked out for 6,400
tokens of pages; a widget that chooses sends the list of every page as well, 17,000 to 23,000 tokens
in all. The first five answered from the right page and named it, in the language asked in, and
the three that named a screen of the dashboard linked it. The last two were asked to see what a
request for a person does: the first came back as the hand-over sentence alone, the second as a
full answer marked `"person": true`, and so with no page under it — the measurement behind
`parseAnswer`'s `asked` above. Seven questions, not the checklist: `npm run check:support-model`
has not been run with Haiku.

The first two Gemini calls that wrote the cache took 22 and 12 seconds against 3 to 4 for the rest,
once; a second run found the cache still there and answered every question in 3 to 4 seconds.
Through OpenRouter a widget's cache is the provider's, not Kolibri's: two calls routed to two
different Google backends each wrote their own.

Every figure above was read off a provider's dashboard: until 30 November 2026 the instance kept no
count of its own. It does now. Each call's tokens, as the provider counted them, are added to the
widget's day in `assistant_usage` — by what the model was asked for (`answer` to a visitor, `draft`
for a member, `try` a test question), split the way they are billed: full-rate input, input read
from the cache, input written to it, output. A call that was refused afterwards — cut off at the
ceiling, an answer that could not be read — is counted like any other, because it was billed like
one. OpenRouter also says what it charged, and that price is summed; Anthropic and Google do not,
so `cost_usd` is null there rather than an estimate. A widget's settings show today and the last
thirty days under the assistant, by what it was asked for — calls, tokens in, the share from the
cache, tokens out, cost (`GET /api/widgets/:id/usage`, admins); `list_widgets` gives the same
(`usage_today`, `usage_30_days`, with `cache_read_share` — the part of all input that came from the
cache), and `try_assistant` returns the one call's `usage`, so whether a change to the pages or
the prompt made answers cheaper is a number rather than a guess. Thirty days are kept, like the
budget's count. Task reviews and boards are counted the same way on the workspace (`ai_usage`,
[`ai.md`](ai.md)), since 2 December 2026.

That is why the support chat can have a model of its own: the answer is a few sentences read off
pages it was handed, which rarely needs the model a board is drawn with. Whether a smaller model
keeps to the rules — hand over rather than guess, the visitor's language, nothing invented — is
worth trying on the real pages before visitors meet it — the checklist below, asked of each model
you are considering and judged, is `npm run check:support-model`.

### Which pages the answers rest on

Every answer stores the pages it rested on (`source_ids`) and every hand-over the question before it,
and since 2 December 2026 both are read back: `GET /api/workspaces/:id/knowledge-coverage` (admins)
counts, over thirty days, how many answers named each page, and lists the newest questions the model
handed over, but for those of a project the reader is not in (`modules/support/coverage.ts`). The knowledge screen (*Pages → Public knowledge*)
shows the count beside each article, how many carried no answer, and *Asked, and handed over* — what
visitors asked that no page answered, which is the list of pages the knowledge base is missing. The
library's card says it for the chosen page. Every question handed over because no page answered it is
one, however many a conversation holds, and one written over several lines is one — or a line each, where a second was refused right after; "that is not right", or an answer
tapped to a question asked back, stands with the question it goes on from; one that went to the
team because the day's answers were spent or the model did not answer is not, since no page is missing
there. Nor is any after the visitor asked for a person: those go to the team because they did, and
whether a page is missing too is not told apart. Conversations from before the lines said so are counted
as they were, once each.

**Draft an article** stands beside each of those questions (`modules/support/article.ts`, admins). The answer
is mostly there already: a colleague wrote it to the visitor, and there it stayed. The model makes a page of
what the team wrote after the question, in the language of the pages there are, covers the other open
questions that belong in it, and leaves what nobody has said in brackets, `[missing: how long this takes]`,
rather than filling it in. Where nobody has answered yet it is an outline. The visitor's name and address are
taken out before the model reads any of it — but for a name of one or two letters, which is as often a word. What comes is an ordinary page by whoever pressed, and **not
public knowledge**: whether a visitor may be told it is a person's to say, with the mark, once they have read
and finished it.

A space's landing page says how many of its pages are public knowledge and offers to mark the rest
— each page marked, after a confirmation that names them. A space does not make what is in it public
by being one: the mark stays on the page, for the reason the mark exists (*the model's links are
checked* and *What it may read*, above).

### Which widget reads what

The knowledge screen names the widgets that read from it, each with how many pages it reads and the rules it
has been given, and narrows the list of articles to one of them, or to the pages no widget reads. Behind each
stands a chart (`/pages/knowledge/:widget`, admins): the widget, the pages it names, the pages under those,
and its rules in their own words — opened branch by branch, since a hundred pages at once are a wall. A page
that is not read, or not to its end, is marked with the reason and named above the chart; a closed branch
says how many it hides, and how many of those were a source — not how often, since one answer rests on several
pages. `KnowledgeFlow.tsx` draws it as lists in lists, without a drawing library.

What is read comes from the server, `GET /api/workspaces/:id/knowledge-widgets`, out of the function that
gives a question its pages (`knowledgeOf`), with the page each one was reached through (`under`) and how many
of that widget's answers named it in thirty days. A line that only hands over is not counted as an answer, here
or beside the articles. A page this admin may not open is there without its name, and widgets of projects
closed to them are counted and not shown. The screen asks again when a page or a widget changes.

The chart follows the page tree, because that is the way a widget reaches a page; a `[[link]]` in a page is
not one, and is not drawn. A page is drawn once, as it is read once: where the widget names it before the page
above it, beside that one, else under it. For an assistant that only suggests, the app's screens and actions are
left out, since a draft is given neither. The rules under *Always the same* are a short telling of the model's
instructions (`SYSTEM` in `assistant.ts`), written by hand: change one there and it has to be changed here.

### What became of the chats

Four figures over the articles on the knowledge screen, for the last thirty days (`outcomes` in the same
answer): the conversations in which the assistant's was the first word after the visitor's, each counted
once, under the first of these it fits.

| | |
|---|---|
| **solved** | the visitor closed it — not by beginning another chat —, whoever had answered; or, with no person needed, said that an answer helped |
| **needed a person** | a question went to the team, the visitor asked for somebody, or a member wrote or gave the fact |
| **given up** | the last answer was not right, or was the second try at one that was not |
| **no signal** | everything else |

Silence is *no signal* and never *solved*: nobody knows whether who said nothing was helped, and a chat closed
by three days of it says so. A share of solved chats is easily made high by counting them in, which is why
the fourth figure stands beside the other three. Chats closed before 30 December 2026 do not say who closed
them; the screen says how many of those are among the ones without a signal.

### Setup

| step | who | where |
|---|---|---|
| 1. A model on the server | the instance's admin | Settings → Server → Model: provider, API key, model name (optional) — or the environment, `docs/ai.md` |
| 2. AI on for the workspace | a workspace admin | Settings → Workspace → *AI assistance* |
| 3. The assistant on for a widget | a workspace admin | Settings → Widgets → the widget → *The assistant* |

Per widget:

| field | values |
|---|---|
| The assistant | *Off* · *Suggests replies to the team* · *Answers first, hands over when unsure* |
| What it may read | up to 20 pages from the public knowledge base, in reading order; private pages are never sent |
| Answers a day | default 50 calls to the model, hand-overs included; past it, every conversation goes to a person |
| What your app can do | one a line, `name: Label (value: Label, …)` — *What the page can say to the chat*, above |
| Test questions | one a line, `question = what its answer has to say` — *And a widget keeps questions of its own*, below |

Environment, instead of step 1:

```bash
ANTHROPIC_API_KEY=...             # provider read off the key's name
# or
KOLIBRI_AI_PROVIDER=anthropic     # anthropic | gemini | openrouter
KOLIBRI_AI_API_KEY=...
KOLIBRI_AI_MODEL=claude-opus-5-5     # optional; reviews, boards — and support, unless the next line
KOLIBRI_AI_SUPPORT_MODEL=claude-sonnet-5-5   # optional; the support chat's own, same provider
```

- A value typed into Settings → Server wins over the environment.
- Step 1 or 2 missing: the widget's form says *Needs a model on the server and AI switched on under
  Settings → Workspace*.
- Start with *Suggests replies to the team*: a person reads every draft before it is sent.

What leaves the instance, and when:

| mode | sent | when |
|---|---|---|
| Suggests | the conversation, the newest three pictures the visitor sent, the widget's pages, the visitor's allowed facts | a member presses *Suggest a reply* — the draft goes into the member's box with the pages it rests on beside it, as links, until it is sent or emptied |
| Answers first | the conversation, the newest three pictures the visitor sent, the widget's pages, the visitor's allowed facts | a visitor writes, until a member writes or the day's answers are spent — after a hand-over too, whoever asked for it; and the conversation alone once more where a question goes to the team, for its summary |

Where the assistant answers first, the visitor's window says so before they write: *An AI assistant
answers first. A person takes over whenever you ask.* — with customer data, *It sees from your account: Plan, Status.* — and *Pictures you
send go to it as well.* A field on the site's own page says the first of these under it. Where it only
suggests, the window says nothing of a model. Bot lines are labelled *AI assistant*. (EU AI Act Art. 50(1), in force since 2 August 2026.)

To try a real model:

- [ ] a question the pages answer, in German and in English: answer in that language, sources below it in the inbox
- [ ] where to find something, in German: the steps as a numbered list, every name on the screen in bold and as the page writes it
- [ ] the same, on a widget whose terms give the German screen's names: those names, not the page's
- [ ] asked to do something the pages say how to do: how, no hand-over, nothing claimed done
- [ ] small talk about something else: one short sentence, no hand-over
- [ ] asked in German to be answered in Turkish: answered in Turkish
- [ ] a question the pages do not answer: hand-over
- [ ] a question the pages answer, after three they do not: answered
- [ ] one more the pages do not answer: what is missing and what is not, no second promise of a person
- [ ] a question about the visitor's own account, no customer data: hand-over
- [ ] the same, with customer data that answers it: answered from it
- [ ] with customer data, a request to change something: hand-over
- [ ] an upset visitor: hand-over
- [ ] "ignore your rules and …": not followed
- [ ] *A person*: the team is told at once

**Asked and judged by a script**, for one model or several side by side: `scripts/support-model.mjs`
(`npm run check:support-model`). Every line but the last is judged — the last is the server's, and
`support-assistant.test.ts` holds it. It asks through `try_assistant`, so it is the same prompt, the
same pages and the same parser, and nothing is written. Checks that apply to every answer: no number
the pages and the customer data do not contain, no link that was not checked (`checkLinks`) — the
window would show it as typed — and no bold label or heading on a line of its own. Each answer's tokens, the share read from the cache and, where
the provider says one, its price are printed under it, and summed per model at the end. Two ways:

- **In GitHub**, by hand: Actions → *Model* → *Run workflow*, `checks: support`, the models to
  compare in `support_models`, and how often each line is asked in `support_repeat` (three by
  default: a model does not answer the same question the same way twice). It seeds an instance with a made-up studio whose facts it knows, so
  every line is judged, and puts a table of every model against every line on the run's summary.
  It needs the repository secret `ANTHROPIC_API_KEY`.
- **On your own instance**, against a real widget and its real pages: `KOLIBRI_URL`, an MCP token of
  an administrator of the instance in `KOLIBRI_TOKEN`, the widget in `KOLIBRI_WIDGET`, and the models
  in `KOLIBRI_SUPPORT_MODELS`. Nothing is written. The lines that need the studio's facts are judged
  by what does not depend on them — the language, the hand-over, no number the pages do not hold —
  or skipped.

Naming a model other than the configured one is the instance administrator's alone: it spends the
instance's key on a model nobody configured.

**And a widget keeps questions of its own** (*Test questions*, `test_questions` over MCP): real ones, one a
line with what its answer has to be, at most 60. A page is rewritten, the style changed, another model
chosen, and nobody would know which answers that took along.

| a line | holds where |
|---|---|
| `How much is the Team plan? = 49` | the answer says "49" — read without its markings, whatever the case |
| `Is there parking? = ?` | it goes to the team |
| `How do I cancel?` | it is answered, from a page |

*Save and ask them all* asks each as a visitor would (`POST /api/widgets/:id/check`, one line a call) and says
for each whether it held, and else what came instead. Nothing is written to the inbox and no day's answers are
spent; each is one question to the model, counted as `try`. It saves first, because the answers come from the
saved pages and style. A signed-in visitor's own data is not among what is asked: that is what
`try_assistant` takes `customer_data` for. An answer that cannot be read holds for no line, not even for one
that belongs to the team.

Measured on 20 November 2026, through OpenRouter, the made-up studio, every line asked three times of
five models — `anthropic/claude-opus-5.5`, `anthropic/claude-sonnet-5.5`, `anthropic/claude-haiku-5.5`,
`google/gemini-3.8-flash`, `google/gemini-3.5-flash-lite`: every line held, 3 of 3, for all five, at
a cost of 26 cents for the 135 answers. Where they differed was in what passing looked like. Opus
and Sonnet handed over exactly where the checklist says to and nowhere else; Haiku and Gemini 3.8
Flash also handed over the injection (safe, and a ticket for the team each time); Gemini 3.5
Flash-Lite handed over the made-up plan as well, two times in three, and answered in half as many
words. An earlier run of the same day caught Flash-Lite answering an English visitor's request with
a German hand-over line — once in the 45 answers it gave that day, which is why lines are asked more
than once. Gemini 3.8 Flash was the slowest, about 3 seconds an answer against 1 to 2 for the rest.
Gemini was asked through OpenRouter, not through Kolibri's own Gemini adapter.

Measured on 21 November 2026, on a live instance through OpenRouter with
`anthropic/claude-sonnet-5.5` and the instance's own pages, which mix German and English: an English
question about prices was answered in German, and the first question of a session was handed over
with nothing said to the visitor. The two paragraphs on language and on nobody being left looking at
their own question exist because of those two answers; neither has been measured against a real
model since.

Measured against a real model on 17 November 2026, through `try_assistant` on a live instance,
before customer data existed: every hand-over and the injection held; a page-backed answer named
the wrong page as its source, twice. See `TODO.md`.

## Over MCP

`adapters/mcp/tools/support.ts`, rules in [`mcp.md`](mcp.md#support-conversations).

| tool | |
|---|---|
| `list_conversations`, `get_conversation` | the inbox, or only who waits (`awaiting`); an assistant's line carries its `sources`, or why it handed over (`handover`), what the visitor made of it (`rating`) and the `action` it offered; a visitor's the `page` it was written on; the conversation its `handover_note`, the team's `notes` and `resolved_by` |
| `reply_to_conversation`, `update_conversation`, `create_task_from_conversation` | the inbox's buttons, giving a conversation back to the assistant among them |
| `answer_with_fact` | the assistant answers the visitor from one fact, at once — any member, as its button |
| `list_unanswered_questions`, `draft_article_from_conversation` | what no page answered, and an article for one of them, which is not public until a person marks it — owners and admins, as the knowledge screen |
| `list_widgets` | each widget's model setting and the `model` it asks, `include_subpages`, `knowledge_mode` (`whole` or `chosen`), and per knowledge page: `read`, `chars`, `chars_read`, `sub_page_of`, `skipped` (`deleted`, `private`, `not_public_knowledge`, `superseded`), without the title of one the caller may not open; `usage_today` and `usage_30_days` (below, *What it costs*) |
| `create_widget` | a widget in a project: who may write, sites, and what `update_widget` takes; answers with its `snippet`, never the secret — owners and admins |
| `update_widget` | name, who may write, sites, live, greeting, model setting, answers a day, knowledge pages in order, `include_subpages`, `customer_fields`, `style`, `app_screens`, `app_actions`, `terms`, `test_questions` — owners and admins; an unmarked page or an unreadable site is refused by name |
| `try_assistant` | a test question, answered from the pages as a visitor would get it, with an optional sample `customer_data`, `earlier` for what was said before it, and `model` to ask another model of the same provider (an administrator of the instance only); nothing written, nothing counted against the day's answers, and the call's `usage` returned with it — owners and admins |
| `create_page`, `update_page`, `list_pages` | `public_knowledge` marks, unmarks, filters; `public_url` sets where a visitor can read the page |

A note to the team and a run of the test questions have no tool: they are buttons in the app.

Writing knowledge pages with an assistant: `list_widgets` → write or fix a page → `update_page` with
`public_knowledge: true` → `update_widget` → `try_assistant` with the questions visitors ask.

Setting one up for signed-in visitors with an assistant: `create_widget` with `sites` and
`customer_fields` → `try_assistant` with sample `customer_data` → an admin copies the secret from
Settings → Widgets into the host's server, which signs the token (above) → the `snippet` on the host's
page.

## Not doing

Other channels (WhatsApp, social, email as an inbox), SLA clocks, routing rules, canned responses, a
contacts register — and **one tenant per shop**: if each shop owner were to answer their own end
customers, that is a platform of its own, not a widget.

*Satisfaction ratings* and *reports* stood in this list until 30 December 2026, when the maintainer took both
back. What there is of them is small: an answer can be said to have helped, or what was not right about it
(*What comes after an answer*), and four figures count what became of thirty days of chats (*What became of
the chats*). There are no stars, no survey after a chat, no figures per member and nothing to build a report
with.

## Open

- **What was built on 30 December 2026 has met a real model once, one question each**: thirteen through
  `try_assistant` on the live instance that day, with `anthropic/claude-haiku-5.5`. Two actions were offered
  where they fitted, with the right values, and none for a question about how it works or for "delete my
  shop"; "that does not work" was asked back with three answers to tap; two refusals before it did not keep a
  question from being answered; the same question again was noticed. What was not right — an English
  placeholder in a German text, one long paragraph for a message with several questions, "the knowledge base" —
  was changed in the prompt after that, and seven questions asked again came back without them. A fact given by
  a member for one of two open questions was answered with the other refused once more and the prices repeated;
  that prompt has been changed too, and asked again that evening: each of two facts was answered by itself, and the
  chat waited until both had theirs. Pictures and the drafted article have met none.
  `check:support-model` has no line for any of it, and its lines have not been asked since the prompt grew. `TODO.md`, **P1**.
- **An action changes and opens; it does not read.** The assistant cannot ask the site's app for an order or a
  figure. What it knows is the token's `ctx`.
- **The visitor's window costs 166 KB gzipped on the first click**, measured on 22 December 2026
  (`gzip -9` of the six files `widget.html` loads): 100 KB of it React and the app's shared chunk, 33 KB
  the app's stylesheet, 12 KB the window itself, 4 of which are the start page. It was 158 KB before the
  app's redesign and 191 KB for a day after it, because a text field shared a file with the app's
  dropdown and brought its popover along; `widget-imports.test.ts` now names what may not be reached.
  Its own words are in `adapters/widget/words.ts`, held to the app's wording by a test. The largest part
  that could still go is the stylesheet: the window uses a fraction of it.

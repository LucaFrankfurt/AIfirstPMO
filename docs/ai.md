# Task reviews and canvas boards

Kolibri can ask a model two things here: to read a task back to whoever wrote it and suggest clearer
wording, and to draw a board on a canvas or change one. Both are off until two different people
switch them on, and both only ever run when somebody clicks a button.

The third use, the support assistant, can run without a click — on a visitor's message, when a widget
is set to answer first. It is described in [`support.md`](support.md#the-model); the table of what
leaves the instance for all three is in [`security.md`](security.md).

Sending a workspace's own words to a company is what everything below is shaped by.

## Reviewing a task (Spec review)

Before work enters Testing or reaches Done/Cancelled, a task sheet grows a **Spec review** section
under the description. Clicking *Check ticket clarity* sends the task to whichever model is
configured and shows what came back:

- a one-sentence verdict;
- **findings**, each one a problem in a sentence plus the finished replacement text — a title that
  names an outcome instead of a component, a description somebody outside the conversation could act
  on, acceptance criteria you could actually check, or "this is three tasks";
- **questions**, which are the things only a person knows.

Every finding that offers to rewrite something comes with the text already written. *Use this*
applies it as an ordinary edit: it syncs, it merges, and it shows up in the activity tab under the
name of whoever accepted it, because that is who decided. Nothing else changes.

The questions have one button, *Ask in a comment*, which posts them as a comment on the task. A
model that cannot tell which export is meant is told to ask rather than guess, and a question with
nowhere to go is a dead end — this puts it in front of the person who can settle it, through the
normal comment and notification path.

### What leaves the instance

The project name, the column, the labels, the title and the description. Long descriptions are
trimmed at 6000 characters.

Not the assignees, not the dates, not the estimate, not the comments, not the attachments. None of
them makes a task easier to understand and every one of them is somebody's information.

Nothing is stored. The review lives as long as the panel does; what survives is whatever was
applied, which is a normal edit. There is no new table and nothing new in sync. Once a ticket enters
a Testing column or Done/Cancelled, Spec review hides automatically so the **Testing** section takes
its place.

## Testing briefs

When a workspace enables both **Testing** (`features.testing`) and **AI assistance**
(`features.ai`), moving a non-feedback task into a Testing column auto-drafts a plain-language
`test_briefs` entry (`maybeAutoDraftBrief` in `modules/testing/effects.ts`), and clicking
*Generate with AI* / *Refresh with AI* on `/testing` triggers the same pipeline on demand.

To protect rich briefs written by coding agents via MCP (`source_kind: 'mcp'`) or edited manually by
a person (`source_kind: 'human'`), the automatic column trigger never overwrites either. `parseTestBrief`
validates structured JSON into `summary`, `where_to_test`, `preconditions`, `steps`, `risks`, and
`open_questions`, coercing readiness to `needs_info` when a ticket is too sparse for reliable test
steps so testers ask developers before guessing.

### What leaves the instance

The project name, task title and description, sub-tasks, review checklist criteria from linked
feedback tickets, and linked PR metadata (repo, PR title, branch, changed files). Assignees,
attachments, and discussion comments are not sent. See [`testing.md`](testing.md).

## Boards on a canvas

A canvas's *Add board* menu grows **Describe it to Claude…**, and a board's editor grows **Ask
Claude** — each named after the model the server is configured with, so a Gemini instance says
Gemini, and one behind a gateway says "the model". The first draws a new board from a sentence; the
second changes the open board as asked. See [`canvas.md`](canvas.md#where-a-board-comes-from).

The model is told two sets of rules (`BOARD_SYSTEM` in `modules/ai-review/board.ts`). The first
decides whether the board works at all: a board is drawn in a sandbox that reaches no network, so a
page that loads Tailwind or Chart.js from a CDN — the first thing a model reaches for — would draw an
empty box. The rules forbid fetching anything and name what to use instead: system fonts, inline
SVG, CSS. The second decides whether people can keep working on it: the visual editor restyles an
element through its `style` attribute, so the look is asked for there, not in a stylesheet nobody
can recolour without writing CSS. And the board is read on phones: it is asked to reflow at about
390px — grids as `repeat(auto-fit, minmax(…))`, rows that wrap, wide tables in a scrolling box —
because what the app can do for a board that was not (`fitBoard`, in `canvas.md`) is a repair, and
a layout by absolute position it cannot repair at all. The
same rule is in the MCP tools' descriptions, which is what an assistant writing boards reads.
*Make it fit phones*, on a board page too wide for the screen, asks for exactly that of an existing
board.

Whether a model does what those words ask is not something a unit test can keep, so
`npm run check:model` asks the configured one, through the same route, and measures the answers in
a browser at a phone's width — see [`canvas.md`](canvas.md#not-done) for what it checks. It runs
against an instance that has a key, and in CI only by hand (`model.yml`, with the repository's
`ANTHROPIC_API_KEY`), because every run spends tokens.

An answer is read leniently and checked strictly. A document wrapped in a code fence or a sentence
is cut out of it; markup without a document around it gets one; a reply with no page in it is an
error, and nothing is put anywhere.

### What leaves the instance

- the description typed into the dialog;
- the canvas's title, which is usually what its boards are about;
- the frame's size;
- for a change, the board's current HTML, whole;
- for a new board with *Match the look* ticked (the default when there are boards already), up to
  two other boards' HTML, each cut at 6000 characters.

Not the comments, not the notes, not who is on the canvas. Untick *Match the look* and no board's
content is sent at all. The dialog says so before anybody clicks.

Nothing is stored beside the board. The answer is written by the person who asked, through the
ordinary write path — it syncs, it merges, it is in the board's history, and in the editor it is one
step of *Undo*.

**What it costs.** A board is an answer of thousands of tokens — a 20,000-character page is roughly
6,000 — where a review is under 1k, so think of one board as ten reviews or more. That is an
estimate from the size of pages, not a measurement against a bill. The ceiling is 16,000 tokens,
thinking included, at `effort: medium`: a page is design work, which is worth more thought than a
review's JSON.

**How long it takes.** A minute or two, and the dialog says so. The request waits for the whole
board, with at least five minutes before the server gives up — a longer `KOLIBRI_AI_TIMEOUT_MS`
still wins. Nothing else on the way cuts it: the server has no request timeout, and the nginx
configuration in `deployment.md` waits an hour. A proxy of your own with a shorter read timeout
would end the request before the board arrives.

## Switching it on

Two switches, because two different people are deciding.

**The operator** puts a key in the environment. That is what makes a model reachable at all, and it
is reported on `/api/health` as `ai` beside `mail`.

**A workspace admin** turns on *AI assistance* under Settings → Workspace. Until
then neither button exists, on an instance with a key and everything. When no key is configured the
row says so instead of offering a switch that would do nothing.

- The key can also be typed into Settings → Server → Model, which wins over the environment.
- The same key and the same switch power the support chat's assistant — set up per widget, see
  [`support.md`](support.md#setup).

Then: members and above, with a writing token. Guests are refused — they could not apply a word of
it, and this is the only click in the app that spends money. A board is drawn only for somebody who
can see its canvas; anybody else is told there is no such page, and the model is never asked.

## Configuration

```bash
# Whose model. Leave unset and it is read off whichever vendor key is present,
# Anthropic first. Naming a provider with no key switches the feature off rather
# than quietly falling through to a different company.
KOLIBRI_AI_PROVIDER=            # anthropic | gemini | openrouter

# The key. The vendor's own variable name is read too, so a .env that already
# has ANTHROPIC_API_KEY in it needs no second copy of the same secret.
KOLIBRI_AI_API_KEY=             # or ANTHROPIC_API_KEY / GEMINI_API_KEY / OPENROUTER_API_KEY

# Which model. Each provider has a default; this is the cost lever.
KOLIBRI_AI_MODEL=

# Testing brief drafting (Generate / Refresh with AI and auto-draft on entering
# a Testing column). Empty: the model above.
KOLIBRI_AI_TESTING_MODEL=

# The support chat's assistant, when it should not be the model above — same
# provider and key, so a model that provider has. Empty: the model above.
KOLIBRI_AI_SUPPORT_MODEL=

# The model that picks which knowledge pages a support answer is given, where
# they are too many to give all. Empty: the support chat's model.
KOLIBRI_AI_SUPPORT_CHOOSER_MODEL=

# A gateway, a proxy, or a model on the same docker network. An OpenAI-shaped
# gateway works through the OpenRouter adapter.
KOLIBRI_AI_BASE_URL=

# OpenRouter only: the backends to send a model's calls to first, in order,
# comma-separated (anthropic, google-vertex, …); the others stay as fallbacks.
KOLIBRI_AI_OPENROUTER_PROVIDERS=

# A review's. A board waits at least five minutes, or this if it is longer.
KOLIBRI_AI_TIMEOUT_MS=20000
# Requests one person may make: a burst of this many, one back every N seconds.
# Counted separately for reviews and for boards. A refused request costs
# nothing, so the wait a 429 names is the wait.
KOLIBRI_AI_BURST=10
KOLIBRI_AI_EVERY_SECONDS=20
```

Defaults per provider:

| `KOLIBRI_AI_PROVIDER` | Default model | Endpoint |
|---|---|---|
| `anthropic` | `claude-opus-5-5` | `POST /v1/messages` |
| `gemini` | `gemini-2.5-flash` | `POST /v1beta/models/{model}:generateContent` |
| `openrouter` | `anthropic/claude-opus-4.5` | `POST /v1/chat/completions` |

**What it costs.** A review is roughly 1.5k tokens in and under 1k out — a few cents on a large
model, a fraction of a cent on a small one. `KOLIBRI_AI_MODEL` is there so that is your decision.

**What it used, counted.** Every review and every board adds the provider's own count — full-rate
input, cache read and written, output, and the price where the provider says one (OpenRouter does)
— to the workspace's day (`ai_usage`, kept thirty days). Admins see today and thirty days under
Settings → Workspace, below the AI switch; `GET /api/workspaces/:id/ai-usage` is the same. A reply
that was refused — no page in it, cut off — is counted, because it was billed. Until 2 December 2026
only a support widget's calls were counted, on the widget (`support.md`), and a workspace's boards —
the most expensive single thing the model is asked for — were on no screen.

**One model, or two.** Reviews, boards and the support chat ask the same model unless
`KOLIBRI_AI_SUPPORT_MODEL` names another for the support chat — also under Settings → Server →
Model, where an empty field shows the model it borrows. They want different things: a board is
design work a large model earns its price on, and a support answer is a few sentences read off the
pages it was handed. The prompt for a support answer is mostly those pages, so the model's input
price is most of its cost — see [`support.md`](support.md#what-it-costs).

**Settings → Server → Model, *Send a test*** asks every model the server is set to ask — its own,
the support chat's and the one that picks the support chat's pages, where they are set — each by its
name, and says which one failed and what the provider said. It asked the server's model alone, and a
support model saved with a full stop at the end (`anthropic/claude-haiku-5.5.`) passed the test while
the provider refused every answer of the chat. A model name is now refused when it has a space or
ends in a full stop.

**Models that think.** Every current model does, and every adapter here asks it to stop: `effort:
low` on Anthropic, `thinkingLevel: LOW` on Gemini 3 and later. Reviewing a task is not what deep
reasoning is for, and it is billed by the token. A board asks Anthropic for `effort: medium`; the
other adapters have no such setting to pass.

The one that is not a preference is the budget. A model spends its output ceiling thinking first and
answering second, so a ceiling sized for the answer alone is spent before the answer starts — and
what comes back is an empty response, or half a JSON object that reads downstream as a model talking
nonsense. So the Gemini adapter adds its room to think on top of the room to answer, and all three
adapters say *ran out of tokens* when that is what happened rather than blaming the model for the
truncation. Unused room is not billed. The support assistant's ceiling is sized that way too: at 700
tokens a model that thought first was cut off, and a question the pages answered went to a person.
It is given at least a minute as well, whatever `KOLIBRI_AI_TIMEOUT_MS` says, because a reply cut
off by the clock is the same hand-over.

**An answer somebody is waiting for is streamed.** A caller that passes `onText` is told what the model
has written so far, each time there is more; only the support chat's answers do. The three adapters
read their provider's server-sent events (`streamed` in `ai.ts`) and put them back together in the
shape a whole reply has, so what decides about an answer — declined, cut off, empty, what it cost — is
the same code either way. A gateway behind `KOLIBRI_AI_BASE_URL` that answers whole although it was
asked to stream is read as before. The timeout is for the whole reply, not for its first word.

**A declined request is passed on, not lost.** On a model that takes it — the current Fable, Opus
and Sonnet, named in `ai-anthropic.ts` rather than guessed from a prefix — the Anthropic adapter asks
for the API's own fallback (`fallbacks: 'default'`, beta `server-side-fallback-2026-07-01`): a request
a safety classifier declines is answered by a model suited to it, inside the same call, at that
model's rates. Any other model is sent neither, because it would refuse the field. A gateway behind
`KOLIBRI_AI_BASE_URL` that refuses fields or betas it does not know would refuse every call to those
models; naming a model outside the list in `KOLIBRI_AI_MODEL` turns it off.

**What every call shares is offered for caching.** A caller may say how much of the start of its
prompt is the same every time (`cachePrefix`); the Anthropic adapter sends that part as a block of
its own marked for caching, and so does the OpenRouter adapter for `anthropic/` and `google/`
models — the two whose models cache through OpenRouter only when told what to. Every other model is
sent the plain string, so a local gateway speaking the same shape is never asked to understand the
mark. The support assistant marks its knowledge pages, so from a widget's
second visitor on they are read at the cached rate. A caller may name more places inside that
prefix to cache up to (`cacheBreaks`, at most four marks in all): where a widget's pages do not fit,
the pages chosen for a question are cached, and a signed-in visitor's facts after them
(`docs/support.md`). The system prompt and a schema (`shape`, below) come ahead of all of it: two
calls with different rules, or held to two schemas, share no cache, however alike their questions
begin — measured on 30 November 2026, one list ahead of two sets of rules was read from the cache
under one schema and written again under two.

**OpenRouter's backends.** OpenRouter serves one model from several backends — an `anthropic/`
model from Anthropic, Google and Azure — and a cache belongs to one of them. Left to itself it spread
two calls with the same start over them, and the second found the first one's cache only when both
had gone to the same one (two rounds in five, 1 December 2026). `KOLIBRI_AI_OPENROUTER_PROVIDERS`
names the backends to send to first, in order (`provider.order`, the others kept as fallbacks);
empty leaves the choice to OpenRouter. A prefix below the provider's minimum is simply not cached.

**And what the answer must be.** A caller with a JSON shape for the answer says so (`shape`): the
Anthropic adapter holds the models that take one to it (`output_config.format`), the OpenRouter
adapter its `anthropic/`, `google/` and `openai/` models (`response_format` `json_schema`), and every
other model is asked in the prompt as before. **And what a call used**: each adapter reports the
provider's own count through `onUsage` — input at the full rate, read from the cache, written to it,
output, and OpenRouter's price.

`thinkingLevel` is a Gemini 3 field and sending it to 2.5 is an error, so the major version is read
out of the model name. A name that is not a recognisable `gemini-N` — your own gateway, named
however you named it — is sent no thinking config at all.

## For the person who has an assistant already

Kolibri is MCP-native, so anyone driving it from an agent can already ask their own model to read a
task, with their own key and their own data path — `docs/mcp.md`. This feature exists for everybody
else, which is most people.

## How it is built

Server paths are under `packages/server/src/`, client paths under `packages/web/src/`.

| File | What it is |
|---|---|
| `modules/ai-review/model.ts` | The port: what a request is, one error class that carries whether retrying could help |
| `adapters/ai/ai.ts` | The one `fetch` every adapter goes through, and its clock |
| `adapters/ai/ai-anthropic.ts`, `ai-gemini.ts`, `ai-openrouter.ts` | One adapter each — the URL, the auth header, and where the answer sits |
| `modules/ai-review/review.ts` | A review's prompt, and `parseReview` |
| `modules/ai-review/board.ts` | A board's rules, what is sent, and `htmlFromReply` |
| `modules/ai-review/routes/ai.ts` | `POST /api/tasks/:id/review`, `POST /api/pages/:id/boards/draft`, and their gates |
| `modules/testing/brief.ts` | Plain-language testing brief prompt builder and `parseTestBrief` |
| `modules/testing/effects.ts` | `maybeAutoDraftBrief` when a task enters a Testing column |
| `modules/testing/routes/testing.ts` | `POST /api/tasks/:id/test-brief/draft` and `POST /api/tasks/:id/test-runs/:runId/complete` |
| `modules/ai-review/task-review.tsx` (web) | The review panel |
| `modules/ai-review/board-ai.ts` (web) | What a canvas is handed: the model's name and a way to ask it, or nothing |
| `modules/pages/canvas-dialogs.tsx` (web) | The describe and import dialogs |

Plain `fetch`, like the Scaleway and Telegram clients, because the server has no runtime
dependencies and is not about to grow one. A provider URL comes from the environment, so it does not
go through the SSRF checks in `adapters/webhooks/outbound.ts` — those exist for URLs a *user* supplies, and
routing through them would break a perfectly reasonable gateway on `http://ollama:11434`.

The canvas does not import the model. `ai-review` already leans on pages — a review reads a task, a
board draft reads a canvas — so the page route hands the canvas a `CanvasAi` from `board-ai.ts`, and
the arrow between the two modules keeps pointing one way.

**`parseReview` is the only code in the system that trusts a model.** A model asked for JSON will
sometimes send prose, sometimes JSON wearing a code fence, and sometimes valid JSON offering to
rewrite a field this app does not let a review touch. So it strips fences, finds the object, and
argues with every field: an unknown `kind` becomes `other`, a finding naming a field that is not
`title` or `description` keeps its sentence and loses its button, a replacement identical to what is
already there is dropped, and a verdict of "clear" alongside four findings is overruled by the
findings. Anything it cannot read at all is an error, not a half-built review — a panel showing
three fields of a five-field answer is a bug that looks like a model being terse.

The prompt's most important rule is not about style: **never invent a fact the task does not
contain.** A confident rewrite naming the wrong export is worse than no review, because a click puts
it in the description under somebody else's name.

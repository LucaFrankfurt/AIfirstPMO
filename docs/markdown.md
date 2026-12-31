# Writing: the markdown Kolibri accepts

Every box in Kolibri you can write more than a line into takes the same markdown, rendered by the
same function in [`packages/shared/src/modules/pages/markdown.ts`](../packages/shared/src/modules/pages/markdown.ts). There is
one dialect, not one per screen, and this is it.

It is **not CommonMark** and does not try to be. What it is instead: small enough to read in one
sitting, safe by construction rather than by a sanitiser bolted on afterwards, and identical on the
client and the server so a page looks the same whether the browser drew it or a share link did.

## Contents

[Where you can write it](#where-you-can-write-it) · [Text](#text) · [Blocks](#blocks) ·
[Lists and checklists](#lists-and-checklists) · [Tables](#tables) · [Links, images and files](#links-images-and-files) ·
[Code and diagrams](#code-and-diagrams) · [Kolibri's own additions](#kolibris-own-additions) ·
[What the editor does while you type](#what-the-editor-does-while-you-type) ·
[What is deliberately missing](#what-is-deliberately-missing) · [Why it is safe](#why-it-is-safe) ·
[When a page is HTML instead](#when-a-page-is-html-instead)

---

## Where you can write it

| Surface | Field | Notes |
|---|---|---|
| **Page body** | `pages.content` | The big one. Also a text CRDT, so two people can type at once |
| **Task description** | `tasks.description` | The only place checkboxes can be ticked where they are rendered |
| **Comments** | `comments.body` | On tasks and on pages, including a comment anchored to a passage |
| **Chat messages** | `messages.body` | Same renderer; a message is not a lesser citizen |
| **Project descriptions** | `projects.description` | Written in the create form and in project settings |
| **Cycle goals** | `cycles.description` | Written in the cycle form, rendered above the cycle's tasks |
| **Module descriptions** | `modules.description` | Edited on the module's own screen, rendered above its tasks |
| **Automation rule bodies** | template `description` | What a rule writes into the task it files, so it arrives rendered |
| **Task review suggestions** | — | A model's proposed replacement is rendered before you accept it |
| **Support chat** | `conversation_messages.body` | The team's and the assistant's lines, in the inbox and in the visitor's window — with no images, and links only where [`support.md`](support.md) says (see [Charts](#charts) and [Texts to copy](#texts-to-copy)). A visitor's own line is never rendered: it is shown as typed |

Everything above is stored as **markdown text**, never as HTML. That is the point of the plain
`<textarea>`: what is in the database is what you typed, so it exports, diffs, greps and outlives
this application.

The **one exception is a page**, which may be written in HTML instead — one column, `pages.format`,
and the page says which it is. `[[Onboarding]]` still works there; nothing else of this dialect does. Everything else on the list has no such switch and never will: a
chat message is a sentence, and a sentence does not need a `<table>`. See
[When a page is HTML instead](#when-a-page-is-html-instead).

### Where a description is a line rather than a document

A project's description appears in places that are not the same shape. At the top of the project's
own screen it is a document, rendered. In the **card** on the projects list, and in a **search
result's** snippet, it is one truncated line — so it goes through `excerpt()` first, which takes the
markup out and leaves the sentence. A heading or a bulleted list dropped into a one-line card would
break the row rather than say anything, and raw `**asterisks**` there would be worse still.

The one place it is not drawn at all is above a **board**, which is sized as the whole rest of the
window: anything added above it pushes the bottom of every column off the screen. A board is the
screen it is on. Switch that project to a list, a table or a calendar and the description is there.

That is the general rule wherever this comes up: **rendered where there is room, stripped where
there is not.** The pages list does the same thing with a page body.

---

## Text

| You type | You get |
|---|---|
| `**bold**` or `__bold__` | **bold** |
| `*italic*` or `_italic_` | *italic* |
| `~~struck~~` | ~~struck~~ |
| `` `code` `` | `code` |
| `**bold *and* italic**` | Nesting works in both directions |

Two rules worth knowing, because both were bugs once:

- **Underscores need a word boundary.** `snake_case_name` stays `snake_case_name`; only `_this_`
  with a non-word character on each side becomes italic. Asterisks have no such rule, so
  `*this*` works anywhere.
- **A code span wins.** `` `*not bold*` `` renders the asterisks, because code spans are taken out
  before any other inline rule runs and put back at the end.

### Line breaks

A single newline inside a paragraph is a **soft wrap** and renders as a space — so you can hard-wrap
your source at 80 characters and the paragraph still flows. To force a break, end the line with
**two spaces** or a **backslash**. A blank line starts a new paragraph.

Emphasis may open on one line and close on the next: the paragraph is rendered as one string.

---

## Blocks

| You type | You get |
|---|---|
| `# Heading` … `###### Heading` | `<h1>` to `<h6>`. A space after the hashes is required |
| `## Heading ##` | Trailing hashes are decoration and come off |
| `Title` then `===` | An `<h1>`, the underlined way |
| `Title` then `---` | An `<h2>` |
| `---`, `***`, `___` | A horizontal rule |
| `> quoted` | A blockquote |

`---` is both a rule and a heading underline, and which one it is depends on what is above it: under
a paragraph it underlines that paragraph, on its own it is a rule. Every markdown you have used
agrees on this, so Kolibri does too.

A blockquote can hold anything a document can — a list, a fence, a table, another blockquote — and
`> > b` nests. The one thing inside a quote that behaves differently is a checkbox; see below.

---

## Lists and checklists

```markdown
- a bullet          * and this      + and this
1. numbered         1) or this

- outer
  - nested, at two spaces
    - and deeper
```

**Nesting is two spaces per level.** A tab counts as four spaces. That number is not arbitrary: it
is what the editor's Tab key inserts, so indenting with the keyboard and indenting by hand produce
the same tree.

An ordered list that starts at `5.` renders starting at 5. Changing marker at the same depth —
a bullet where a number was — starts a *new* list rather than continuing the old one with the wrong
shape.

### Checklists

```markdown
- [ ] not done yet
- [x] done
```

Every checklist renders. Whether it can be **ticked in place** depends on where you are:

| Where | Tickable? | Why |
|---|---|---|
| Task description | **Yes** | It is your checklist and ticking it should not require opening an editor |
| The editor's own preview | **Yes** | You are already editing |
| Page body | **Yes**, with write access | The body is a CRDT, so the tick goes through the same `crdt.edit` a keystroke does |
| A page on a share link | No | A stranger on a URL is reading, not working |
| An HTML page | No | There a checkbox is a picture of a state: the allowlist draws it disabled, and the way back would be a rewrite of the markup rather than of one character |
| Comments, chat | No | The one thing you may do to somebody else's words here is react to them |

**How a page's tick works, and why it is worth a sentence.** A page body is also a text CRDT, and
the only way to write that field used to be to replace it whole — which for one character means
tombstoning the entire document, and losing whatever somebody else was typing at that moment. So the
box was drawn inert and the answer was "open the editor". It is now an edit of the merged state, the
same call the editor makes when typing settles: two people with the page open keep both the tick and
the paragraph. `packages/web/test/sync.test.ts` holds that minute from both sides — once done the
way the code does it, and once as a replacement, to show what it would have cost.

A checkbox inside a blockquote is drawn **inert everywhere**. Ticking one rewrites the source by
counting boxes from the top, and that counter cannot see past a `>` — so rather than let a click
land on the wrong box, a quoted box is not counted by either side. Boxes inside fenced code are
skipped by both, which is why `- [ ]` in an example is safe to write.

---

## Tables

```markdown
| Column | Aligned | Right |
|:-------|:-------:|------:|
| left   | centre  | 12.00 |
```

- The **delimiter row is what makes it a table** — a row of dashes with at least one pipe. Without
  it the lines are a paragraph.
- Leading and trailing pipes are optional. `a | b` over `--- | ---` is a table.
- `:---`, `:-:` and `---:` set the alignment of that column.
- A row shorter than the header is **padded**; a longer one loses the extra. Every row ends up the
  shape the header promised.
- `\|` is a literal pipe in a cell.
- A table may interrupt a paragraph, the way GitHub allows.
- Cells are split **before** inline rules run, so `` `a | b` `` is two cells, not one — again,
  because that is what GitHub does, and matching the tool people learned this in beats being clever.

---

## Links, images and files

| You type | You get |
|---|---|
| `[label](https://example.com)` | A link, opening in a new tab |
| `[label](/pages/abc)` | A link inside this Kolibri |
| `[label](#section)` | A jump within the document |
| `[label](mailto:a@b.com)` | A mail link |
| `[label](/x "a title")` | The same link; the title is accepted and discarded |
| `https://example.com` | Bare URLs are linked as they stand |
| `![alt text](/files/…)` | An image, lazily loaded |
| `[label](https://example.com/Kiel_(city))` | An address may hold a pair of brackets of its own |

**Only four kinds of URL survive**: `http:`, `https:`, `mailto:`, and a same-origin path starting
with a single `/` (or a `#` anchor). Everything else — `javascript:`, `data:`, a protocol-relative
`//host` — is left as the literal text you typed. It does not become a link, and it never reaches an
attribute.

Images are usually not typed at all. **Paste or drop one into any editor** and it is downscaled in
the browser, uploaded, and the `![…](…)` written for you — which is what keeps a phone photo from
pushing 12 MB through a mobile connection. Non-image files land as an ordinary link.

---

## Code and diagrams

````markdown
```js
const x = 1;
```
````

Fences take backticks or tildes, and a fence closes only on **its own marker, at least as long as
the one that opened it** — so a block containing ``` is written with ````. A language after the
opening fence becomes a `language-…` class. A fence that is never closed runs to the end of the
document rather than swallowing the rest as prose.

A fence indented inside a list has that indentation stripped from every line, so the code arrives
without the list baked into it.

### Diagrams

A ` ```mermaid ` fence is drawn as a diagram in the app. Everywhere without the app's scripts — a
shared page carries none, on purpose — it stays readable as its own source text, which is the right
failure: a diagram nobody can render should still be a diagram somebody can read.

### Charts

A ` ```chart ` fence holding a little JSON is drawn as a bar or line chart — in a page, a chat
message, a shared page and the support chat alike, because it is drawn by the renderer itself, as
HTML, with no script (`modules/pages/chart.ts`):

````markdown
```chart
{"type": "bar", "title": "Bookings", "unit": "€",
 "labels": ["Sep", "Oct", "Nov"],
 "series": [{"name": "2026", "values": [112, 131, 149]}, {"name": "2025", "values": [98, 104, 120]}]}
```
````

| Key | | |
|---|---|---|
| `type` | `bar` (the default) or `line` | |
| `labels` | the categories along the bottom | 1 to 24 |
| `series` | `{name, values}`, one number per label | 1 to 3 |
| `title`, `unit` | optional | the unit is written after every number |

Every chart carries its numbers as a table underneath (*The same numbers as a table*), and a
legend for two or three series. Three series because three colours stay apart for every kind of
colour vision, on both themes — checked with the data-viz palette script; the third is
`--chart-3`. A block that is not a chart this understands — bad JSON, a fourth series, a value that
is not a number — stays as the code it is, rather than becoming a chart of what it might have meant.
Where nothing draws, the support chat's follow-up email, a chart is written out as its numbers — and
the rest of the line as plain words: no markers, a table row as what each cell is, a link with its
address in brackets (`markdownAsText`, `docs/support.md`).

A page turned into an HTML page keeps a chart's table and loses its drawing: the HTML allowlist has
no `<figure>` of this kind.

### Texts to copy

A ` ```draft ` fence holds a text somebody is to use elsewhere, a campaign's or a description's, as the
support chat's assistant writes one (`docs/support.md`). It is drawn as words in a box and not as code, with
its line breaks and with nothing in it read as markdown. In the support chat a *Copy* button stands under it;
elsewhere there is the box alone.

---

## Kolibri's own additions

These are the six things that are not in any other markdown, and each exists because it is what
people write anyway.

| You type | It becomes | Where |
|---|---|---|
| `WEB-42` | A link to that task | Anywhere `WEB` is a real project key in this workspace |
| `#WEB` | A link to that project | Same |
| `#anything-else` | A tag, styled but not linked | Everywhere |
| `@ada` | Notifies that person, and is drawn as them | Comments, chat, page bodies, task descriptions |
| `{48%}` | A progress bar | Everywhere |
| `{@richard}` | This line is Richard's | Page bodies |

**A reference is only linked when the key is real.** The pattern is not `[A-Z]+-\d+`, because that
also matches `UTF-8`, `COVID-19` and `ISO-8601` — and a sentence about an encoding standard should
not sprout a broken link to a task nobody has. The renderer is told which project keys exist and
links only those. `NOPE-1` in a workspace with no `NOPE` project stays as plain text.

The list of keys comes from the local synced copy, so a reference resolves on a train like
everything else here. On a **public share link** no keys are passed at all: a stranger has no
workspace to be sent into, so `WEB-42` renders as text.

### Mentions

`@` in an editor opens a picker. Somebody answers to their email address, the part before the `@`,
their name without spaces, and their first name — so `@ada`, `@ada.lovelace` and
`@ada@example.com` all reach the same person. A single character is never a handle, or `@a` in a
sentence would be a mention.

Only handles that are **newly added** notify. A page autosaves as you type, and re-notifying
everybody named in it on every keystroke is the fastest way to make people turn notifications off.
Only somebody who may open what the mention is written in is told: a mention on a private page, or
in a task of a project somebody is not on, sends them nothing — the notification carries the words.

**A mention is drawn as whom it reaches.** In a page, a task, a comment or a chat line, `@Elvir` is
shown as a mention when it reaches somebody, and as the plain text it is when it reaches nobody — a
typo should look like one. The words stay the author's; who they reach is one hover, focus or tap
away, on a card with the person's name, address, role and the handle that reaches exactly them.
The same card answers for a line's owner, a comment's or a chat line's author, and every face the
app draws — except in a menu or a list of people to pick from, where the row already says who, and
for a visitor in the support inbox, who has no account to describe. It exists because a display name
is whatever its owner typed: on the first real workspace `@Elvir` reached the account called
"elvirsin", and nothing on the screen said so.

Three rules make what is drawn the truth about who was told, because the drawing and the
notification read the same function (`answering`, in `kernel/identity/handles.ts`):

- **Tier by tier.** The address first, then its local part, then the name without spaces, then
  the first name; the first tier anybody answers in decides.
- **A shared handle reaches everybody who shares it.** Two Richards and `@richard` tells both, and
  the mention is drawn underlined in amber, saying so — write `@richardroe` to reach one. It used to
  reach whoever came first in a list, which was not the same person on the server as on the screen.
- **The full stop is not part of the handle.** `… ask @Elvir.` reaches Elvir. A handle may contain
  a dot, for `@ada.lovelace`, and for as long as that was all the pattern knew, a mention at the end
  of a sentence — where people put them — reached nobody.

Not a mention: an address written in prose (`ada@example.com`), anything in code or in a link, and
`{@ada}`, which is a line's owner (below).

### Whose line it is

```markdown
## Code audit

- [ ] **F-01** SQL injection in `users.ts` {@richard}
- [ ] **F-02** secrets written to the log {@ada} {@elvir}

| Finding | Severity |
|---|---|
| F-03 open redirect | high {@richard} |
```

A marker at the end of a line gives the line to somebody: the finding is theirs. Two markers give it
to two people. On the page each is drawn as a chip with their name — the reader's own in the accent
colour, so *which of these twenty are mine* is answered by looking. Nobody has to type it: **select
one or more lines in the reading view and choose Assign**, then tick people on or off — the list
stays open, each person with their address under their name, and a person who holds only some of
the selected lines shows a dash until they are given the rest. Pressing a chip opens the same list
for that line. Over MCP, `assign_lines` writes it (`people`, `add`, `remove`) and `assigned_lines`
reads it back.

What it does once it is written:

- **The person is told** — once per line, as an assignment rather than a mention, and only if they
  may open the page. Fixing a typo in a line they already hold tells them nothing: the server counts
  lines per person before and after each write, and only a count that went up is news. A page
  autosaves while it is typed in; a notification per keystroke would be a notification for nothing.
- **It is in their "My work"**, under *Yours in pages*, with the page it is on. Pressing one opens the
  page at that line (`/pages/<id>#L12`) and flashes it. A checklist line that is ticked is finished
  and leaves the list; it is counted beside the heading instead.

Five decisions are behind it, and each one was a choice between two reasonable things.

- **It is written into the text, not kept beside it.** An audit with an owner on each finding is a
  document with an owner column, and the owner belongs where the finding is: in the export, in the
  page's history, in `git diff`, in what an assistant reads with `get_page` — and *on the line*, so
  that moving the finding moves its owner. A row beside the page would have to be found again after
  every edit, the way an anchored comment is, and would be missing from every copy that left the app.
  The cost is that a line of prose has no state but who holds it; "done" is a checkbox, which is what
  a list of findings usually is anyway.
- **It is a line, not a passage.** The reading view writes each block's source line onto it
  (`data-line`), so a selection becomes line numbers by looking them up rather than by searching the
  source for what it reads. That is what lets ``**F-01** SQL injection in `users.ts` `` be selected
  whole: a comment's anchor is a quote, and a quote that crosses a bold word or a code span is not in
  the source to be found. A paragraph is numbered by its last line, which is where its marker goes.
- **As many owners as the line needs, one tick at a time.** A finding two people fix is two names on
  one line, so ticking Elvir adds him behind Richard rather than instead of him, and unticking
  Richard leaves Elvir where he is. A person is matched by whom a handle names, not by its spelling:
  `{@ada}` written by the list and `{@adalovelace}` typed by hand are the same owner, and are never
  both written. A line whose owners do not change is not touched — a marker typed in the
  middle of a sentence stays there until somebody changes who holds the line. (This was one owner
  per line at first, the way *assign* means it on a task; the first real audit wanted two.)
- **A handle names exactly one person, or nobody.** `{@richard}` is read the way a mention is — the
  address, its part before the `@`, the name without spaces, the first name — but tier by tier, and
  two people answering at the same tier is no answer. A mention would go to whoever was listed first;
  an owner cannot. The picker never writes an ambiguous handle: with two Richards it writes
  `{@richardroe}`. A handle nobody answers to stays as typed, which is how a typo shows.
- **Pages only.** A line of a chat message or a comment does not belong to anybody — there is no
  list it would appear on and nobody would be told — so elsewhere `{@richard}` is the text it was
  written as. `{@richard}` contains `@richard`, and it is never also read as a mention of him.

Where it goes on a line, so that the line still renders as what it was: at the end of a list item, a
paragraph or a heading; inside a table row's last cell, before the closing pipe; before a heading's
closing `##`; and before the two spaces or the backslash that ask for a break. Code, blank lines, a
table's row of dashes and a heading's underline belong to nobody. A card, a search snippet and a
plain-text copy read it as `@richard`.

### Progress bars

| You type | You get |
|---|---|
| `{48%}` | A bar at 48%, with `48%` beside it |
| `{3/8}` | The same bar at 37.5%, labelled `3/8` |
| `{48,5%}` | A decimal comma is a decimal point |
| `{92% ok}` | Green |
| `{60% warn}` | Amber |
| `{12% danger}` | Red |

It is **inline**, which is the point: a status column in a table is where most of these get written,
and a block-level bar could not go there.

```markdown
| Thema    | Stand       |
|----------|-------------|
| Rollout  | {48%}       |
| Budget   | {83% warn}  |
| Migration| {3/8}       |
```

Four things it deliberately does not do:

- **It never picks the colour for you.** No threshold anywhere reads the number, because there is no
  honest one to pick: 20% of a long project is not in trouble and 90% of a budget is not a success.
  The three words are the author's judgement, written down.
- **Past 100% the bar is full and the number is not.** `{120%}` draws a full bar and says `120%`. A
  clamped bar that also clamped its label would be the renderer deciding what is true.
- **A number without a unit is not a bar.** `{48}` and `{todo}` stay as you typed them — those are
  what a template or a formula looks like — and `{3/0}` has no share to draw.
- **A URL keeps its braces.** `https://e.com/a{1/2}b` stays one link: anchors and images are held
  aside before the rule runs, the same way a task reference is kept out of them.

The number is beside the bar rather than inside it, and that is what makes the syntax survive where
nothing renders it: in an export, in a mail, in `git diff`, `{48%}` still says 48%. A card or a
search snippet shows `48%` too, because `excerpt` reads the braces rather than stripping them into
visible punctuation.

**Why this exists at all**: the obvious workaround is blocked, and will stay blocked. An external
image service — `![](https://geps.dev/progress/48)` — is refused by the Content-Security-Policy,
whose `img-src` is `'self' data: blob:`. That is not an oversight to file around: a self-hosted work
OS that fetches a third party's picture of your numbers has told that third party what your numbers
are, and shows an empty box on a train. A bar is three `<span>`s and a width, so it is three
`<span>`s and a width.

---

## What the editor does while you type

The editor is a plain `<textarea>`. Every convenience below is a small rewrite of the string —
pure, testable, and doing nothing at all unless the line asks for it.

| Key | What happens |
|---|---|
| **Enter** in a list | Continues it: next bullet, next number, another empty `[ ]`, same indent |
| **Enter** on an empty item | Ends the list — which is how every editor that does this lets you stop |
| **Enter** in a quote | Continues the `>`, and an empty one ends it |
| **Tab** / **Shift-Tab** in a list | Two spaces on or off every line the selection touches |
| **Tab** outside a list | An ordinary indent, which is what somebody writing code wants |
| Paste or drop an image | Downscaled, uploaded, and written in as `![…](…)` |
| **`/`** at the start of a line | A menu of blocks: heading, list, checklist, quote, code, table, divider, progress bar, diagram, page embed |
| Paste a **document** | A copy out of a browser, a mail or a word processor arrives as markdown — headings, lists, links and tables kept |

The last one is worth a sentence. Every clipboard carries two flavours of what was copied, and the
plain-text one a web page hands over is the *rendering*: headings flattened, links reduced to their
words, a table become four lines of prose. The structure was in the clipboard all along; pasting it
in as markdown is reading the flavour that has it. Cmd/Ctrl+Shift+V is unaffected — that hands over
text only, and there is nothing to convert.

There is a toolbar for **bold**, *italic*, `code`, a heading, a bullet, a checkbox and a quote, and a
**Preview** toggle that renders exactly what will be stored. In chat the toolbar is collapsed until
you ask for it, because a one-line message rarely needs it.

---

## What is deliberately missing

Each of these is an omission rather than an unfinished job.

| Not supported | Why |
|---|---|
| **Raw HTML** | Everything is escaped before any markup is produced. `<b>bold</b>` renders as text, and `<script>` cannot exist. This is the whole safety model, not a limitation on top of one — and where a document really is HTML, the answer is [a page that says so](#when-a-page-is-html-instead) rather than a hole in this one |
| **HTML entities** | `&copy;` stays `&copy;`. It follows from escaping first, and the alternative is a second decoder to keep safe |
| **Four-space indented code** | Fences do this job. Indented code cannot be told from a nested list without the checkbox counter becoming a second parser, and a checkbox that ticks the wrong line is worse than a missing shorthand |
| **Reference-style links** `[a][ref]` | Rarely written by hand, and a second pass over the document to collect definitions |
| **Footnotes** | Same |
| **`www.` without a protocol** | A bare `www.` is as often prose as a URL |
| **Emoji shortcodes** `:tada:` | Type the emoji. Every keyboard has a picker now |
| **Headings without a space** | `#NoSpace` is a tag, and tags are common enough in this app that the ambiguity is settled in their favour |

If something here turns out to matter, the renderer is one file and one test file
([`markdown.test.ts`](../packages/web/test/markdown.test.ts),
[`markdown-blocks.test.ts`](../packages/web/test/markdown-blocks.test.ts)) — but the bar is that it
earns its place against the two properties above: readable in one sitting, safe by construction.

---

## Why it is safe

The order is the argument:

1. **Escape everything first.** `&`, `<`, `>`, `"` and `'` become entities before a single rule
   runs. Nothing after that point can produce a tag the renderer did not write itself.
2. **Produce a fixed set of tags.** Paragraphs, headings, lists, tables, quotes, `pre`/`code`,
   `a`, `img`, `input[type=checkbox]`, `strong`/`em`/`del`, `span`, `hr`, `br`. That is the whole
   vocabulary.
3. **Check every URL against a four-scheme allowlist** before it reaches an `href` or a `src`.
4. **Put attributes in from a fixed set of values.** Table alignment is one of three words chosen
   three lines above where it is written, not something copied out of the document. The one rule
   that writes a `style` is the progress bar, and what it writes is a percentage the renderer
   divided out — the pattern behind it admits digits, a separator and `%` or `/`, so there is no
   path from the document into the attribute.
5. **Set what stands inside a tag aside until the end.** Each rule reads the line as text, and an
   address already in a `src` was text to the ones after it: a second address written inside it
   became an `<a href="…">` whose quote ended the `src`, and the rest of it stood as attributes.
   Escaping first does not stop that, because the quote is the renderer's own. Found on
   31 December 2026; `markdown-dialect.test.ts` looks at every tag twenty thousand random lines draw.

That is why there is no sanitiser in the dependency list: there is nothing to sanitise, because
nothing dangerous is ever constructed. External links additionally carry `rel="noopener
noreferrer"` and open in a new tab; internal ones do not, so navigating within the app stays a
single-page navigation.

The rendering is the same function on both sides. A shared page is rendered by the server with no
project keys and no interactive checkboxes, and is otherwise byte-for-byte the page you wrote.

---

## When a page is HTML instead

A page carries a `format`: `markdown` (the default, and what everything above describes) or `html`.
It is a stored column rather than something sniffed per render, because a document that renders as
markdown on one screen and as HTML on the next is a document nobody can edit with confidence.

**Why it exists.** Not so that people can write HTML — almost nobody wants to. It exists for
documents that arrive already written: a supplier's specification, a page saved out of a browser,
an export from another wiki, a table with a `colspan` in it that markdown has no way to spell.
The alternative was what every one of those used to become here, which is a page of angle brackets.

### The safety argument, restated

Markdown's argument is *escape first, so nothing dangerous is ever constructed.* That argument
cannot be made about a page whose whole content is markup, so this one is different and has to be
stated in full. It is an **allowlist**, in
[`packages/shared/src/modules/pages/html.ts`](../packages/shared/src/modules/pages/html.ts):

1. **Parse into a tree**, tolerantly — unclosed tags close themselves, a `<p>` ends at the next
   block, a `<` that starts nothing is a `<`.
2. **Write it back out through a fixed list of tags.** Anything unknown is *unwrapped* — a `<font>`
   or Word's `<o:p>` goes and the sentence inside it stays. `script`, `style`, `iframe`, `object`,
   `form`, `head` and their relatives are dropped **with their content**, because what is inside
   them is not prose that lost its wrapper.
3. **Name every attribute that may survive**, per tag. Everything else goes, which is why no rule
   about `onclick` is needed: there is no rule admitting it.
4. **Check every URL** with the same four-scheme allowlist markdown uses. `javascript:` and `data:`
   are refused, and the link keeps its words rather than losing the sentence with the href.
5. **Two attributes are narrowed further than "allowed".** `style` may say `text-align`, or how
   full a progress bar is — a percentage, rewritten out of the number rather than copied — and
   nothing else. `class` may only be a code block's `language-…` or the renderer's own `md-…`: the app's
   stylesheet is on the same document, so `class="fixed inset-0 z-50"` on a `<div>` is a page
   painting itself over the interface with no script involved — the attack every sanitiser that
   thinks only about scripts lets straight through.

Sanitising happens **at render, on every path** — the reader's screen, the editor's preview, a
downloaded HTML file, a shared link rendered by the server — and never on write. The page stores
exactly what was typed, for two reasons: `content` has to keep saying what the CRDT says, so a
rewrite on write would put them permanently out of step; and an editor that silently eats the tag
you are halfway through typing is an editor people fight.

### Writing one

Two views, one toggle:

| View | What it is |
|---|---|
| **Visual** | A rich-text surface. Bold, italic, headings, lists, quotes, code, a table, links, images. Ctrl/Cmd+B and +I work as usual |
| **HTML** | The markup itself, in a monospace box, with a **Tidy** button that re-indents it and drops whatever the allowlist would drop anyway |

A paste into the visual view is cleaned **as it lands** rather than afterwards, so what appears is
what stays — no watching your paste rearrange itself a moment later.

### Changing a page's mind

**⋯ → Written in → Markdown / HTML** converts the page rather than only flipping the flag. Markdown
becomes HTML by being rendered once; HTML becomes markdown by the same converter a paste uses.
Going to markdown is lossy and says so before it runs — and the page's history holds the version
from before, so it is one **Restore** away either way.

### What the rest of Kolibri does about it

| | |
|---|---|
| **Search** | Indexes what the page *says*. Indexed raw, one imported page would make the workspace answer searches for `div` |
| **The outline** | `htmlOutline` reads the `<h1…h3>`, and the renderer gives them the same slugs a markdown page's headings get — so the control is the same control |
| **A card or a search snippet** | `pageExcerpt` takes the tags out, the way `excerpt` takes the markup out of markdown — on the card, in a search result and in the command palette, which for a while all read the raw markup and matched on `div` |
| **`[[Onboarding]]`** | resolves inside an HTML page too, in text runs only — never inside `<a>`, `<code>` or `<pre>`. It has to: `linkGraph` reads those links out of any page's text, so one that rendered as four literal brackets was a link the wiki counted and the reader could not follow |
| **`![[Onboarding]]`** | embedding an HTML page draws the page, through the allowlist. Read as markdown it drew a wall of escaped tags |
| **`{48%}`** | survives the trip to an HTML page and back: the bar is three spans the allowlist keeps, including the width — without that a converted page had an empty track beside a number that still said 48% |
| **Export as markdown** | An HTML page is converted on the way out, so a markdown bundle is markdown all the way through |
| **A share link** | The server renders it through the same allowlist. A stranger on a URL is the one audience that cannot be assumed to be a colleague |
| **MCP** | `create_page` and `update_page` take `format`. `update_page` changes the flag and does **not** convert the text — an assistant that means to change the language should send the body in it |

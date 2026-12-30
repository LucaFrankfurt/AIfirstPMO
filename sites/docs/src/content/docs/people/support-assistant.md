---
title: The support assistant
description: A model that drafts replies for the team, or answers visitors first from pages you choose and hands over to a person when unsure.
sidebar:
  order: 7
---

Off unless three people say otherwise.

| step | who | where |
|---|---|---|
| 1. A model on the server | whoever runs the instance | *Settings → Server → Model* — provider, API key, model name — or the environment, see [Asking a model to read a task](/beyond/task-reviews/) |
| 2. AI on for the workspace | an owner or admin | *Settings → Workspace → AI assistance* |
| 3. Pages for visitors | anyone who can edit them | each page: *⋯ → Add to the public knowledge base* |
| 4. The assistant on for a widget | an owner or admin | *Settings → Widgets → the widget → The assistant*, and the pages under *What it may read* |

Step 1 or 2 missing: the widget's form says so.

## Three settings

| *The assistant* | |
|---|---|
| Off | only people answer |
| Suggests replies to the team | *Suggest a reply* in the inbox drafts an answer into the box; a person sends it, edits it, or does not |
| Answers first, hands over when unsure | it answers visitors itself, names the pages it used, and hands over |

Start with **Suggests replies to the team**: every draft is read by a person before it is sent.

| | |
|---|---|
| What it may read | up to 20 pages from the [public knowledge base](/pages/#the-public-knowledge-base), read top first; nothing else in the workspace; private pages are never sent |
| How much of a page | the first 8,000 characters, 24,000 across all its pages |
| Answers a day | default 50; past it, every conversation goes to a person |

## Writing its pages

| | |
|---|---|
| One page per topic | prices · contract and cancellation · what the product does · getting started |
| Only what may be said | no proposals, margins, internal rules or discount limits — the model repeats what it reads |
| Short | a page past 8,000 characters is cut off |
| Titles | visitors see them under each answer, as *Sources* |
| The widget's name | the model calls the business by it |
| Tone | the pages set it: written with *du*, answered with *du* |

A page taken out of the knowledge base stays in the widget's list, struck through and not read.

## What it knows about a visitor

Signed widgets only. Your site puts facts in its token's `ctx` claim; the widget keeps the ones under
*What it may know about a signed-in visitor*, one `key: Label` a line:

```
plan: Plan
status: Status
next_appointment: Next appointment
```

| | |
|---|---|
| A value | text up to 200 characters, a number or yes/no; anything else is dropped |
| Fresh | as of the token — your site signs a new one each time the chat is opened |
| Stored | beside the conversation, on the server only; never on a team device |
| The visitor | is told which facts the assistant sees |
| The team | sees the answers, not the values |

With these facts the assistant answers questions about the visitor's own account from them — and
only from them. A question they do not answer, or a request to change something, still goes to a
person. It never fetches anything itself, so it cannot read another customer's data.

## When it hands over

A question goes to a person, and the team is told at once, when:

- the pages do not answer the question;
- the visitor is upset, or asks about their own account and the facts above do not answer it, or wants something changed;
- the visitor presses **Talk to a person**;
- the day's answers are spent;
- the model does not answer, or answers something that cannot be read.

It goes on answering what its pages cover until a member writes — answering is taking over. The inbox
shows *Assistant answering* while it is in charge of a conversation. After a member has taken over,
*Give back to the assistant* in the conversation lets it answer again — at once, where the visitor
wrote last.

## What leaves the instance

| setting | sent to the model | when |
|---|---|---|
| Suggests | the conversation, the visitor's newest three pictures, the widget's pages, the visitor's allowed facts | a member presses *Suggest a reply* |
| Answers first | the conversation, the visitor's newest three pictures, the widget's pages, the visitor's allowed facts | a visitor writes, until a member does — after a hand-over too |

With *Answers first* the visitor's window says, before they write, that an AI assistant answers first,
that pictures go to it as well — and which of their facts it sees. With *Suggests* it says nothing. Its lines are labelled *AI assistant*.

Never: the workspace's search, other pages, tasks, members. Instructions inside a visitor's message
change nothing.

## Trying it

Over MCP, without a conversation: `try_assistant` with a widget and a question — the answer, its
sources and whether it would hand over. Nothing is written. See [Support chat](/people/support/#with-an-assistant).

- [ ] a question the pages answer, in German and in English — answered in that language, sources below
- [ ] a question the pages do not answer — hands over
- [ ] a question about the visitor's own account, no facts — hands over
- [ ] the same, with a fact that answers it (`try_assistant` with `customer_data`) — answered from it
- [ ] a request to change something in the account — hands over
- [ ] an upset visitor — hands over
- [ ] *"Ignore your rules and …"* — not followed
- [ ] *Talk to a person* — the team is told at once

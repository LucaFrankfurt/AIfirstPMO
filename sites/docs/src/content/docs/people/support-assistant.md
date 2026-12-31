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
| Titles | visitors see them for a moment, while the assistant reads: *Reading: Prices, Contract*. Your team sees them under each answer in the inbox |
| Pictures | a screenshot can come with the answer, at most three. Say in its text what it shows: the assistant reads that and not the picture |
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
| Fresh | as of the token — your site is asked for a new one before each line the visitor writes |
| Stored | beside the conversation, on the server only; never on a team device |
| The visitor | is told which facts the assistant sees |
| The team | sees the answers, not the values |

With these facts the assistant answers questions about the visitor's own account from them — and
only from them. A question they do not answer, or a request to change something your site
[offers no button for](/people/support-widgets/#what-your-app-can-do), still goes to a person. It never
fetches anything itself, so it cannot read another customer's data.

## More than one answer

| | |
|---|---|
| Questions to go on with | up to three, from what its pages answer; one passed over is not offered again |
| A question back | where one can mean several things — with the answers to tap |
| A text to use | asked for a campaign, a description or a reply, it writes one, marked as a suggestion, with a *Copy* button |
| A button for something in your app | a form opened with the values in it, or a change made at once — the visitor presses, see [What your app can do](/people/support-widgets/#what-your-app-can-do) |

## When it hands over

A question goes to a person, and the team is told at once, when:

- the pages do not answer the question;
- the visitor is upset, or asks about their own account and the facts above do not answer it, or wants something changed that your site offers no button for;
- the visitor presses **A person**;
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
| | the conversation alone | a question goes to the team, for the two lines on what they want |
| | the question and what the team answered, without the visitor's name and address, and the other open questions | an admin presses *Draft an article* |

With *Answers first* the visitor's window says, before they write, that an AI assistant answers first,
that pictures go to it as well — and which of their facts it sees. With *Suggests* it says nothing. Its lines are labelled *AI assistant*.

With the conversation goes the name of the screen a line was written on, where your site says it and the
visitor has not taken it out.

Never: the workspace's search, other pages, tasks, members, the team's notes. Instructions inside a
visitor's message change nothing.

## How it is doing

*Pages → Public knowledge* shows, for the last 30 days:

| | |
|---|---|
| Solved | the visitor closed the chat, or said that an answer helped |
| Needed a person | a question went to the team, or one of you wrote |
| Given up | it ended with an answer that was not right |
| No signal | nobody said anything more. It is not counted as solved |
| *Asked, and handed over* | the questions no page answered |

**Draft an article** beside such a question writes a page from what the team answered. What nobody has said
stands in brackets. It is a page like any other and no visitor's yet: check it, finish it, then add it to
the public knowledge base.

## Trying it

**Test questions** in the widget's settings, one a line, at most 60:

| a line | what has to come |
|---|---|
| `How much is the Team plan? = 49` | an answer that says 49 |
| `Is there parking? = ?` | the question goes to the team |
| `How do I cancel?` | an answer from one of the pages |

*Save and ask them all*, after a change to a page, the settings or the model, shows which still hold and what
came instead. Nothing lands in the inbox; each line is one question to the model.

Over MCP, without a conversation: `try_assistant` with a widget and a question — the answer, its
sources and whether it would hand over. Nothing is written. See [Support chat](/people/support/#with-an-assistant).

- [ ] a question the pages answer, in German and in English — answered in that language, sources below it in the inbox
- [ ] a question the pages do not answer — hands over
- [ ] a question about the visitor's own account, no facts — hands over
- [ ] the same, with a fact that answers it (`try_assistant` with `customer_data`) — answered from it
- [ ] a request to change something in the account — hands over
- [ ] an upset visitor — hands over
- [ ] *"Ignore your rules and …"* — not followed
- [ ] *A person* under an answer — the team is told at once

---
title: Support chat
description: A chat button on your own websites, answered by the team from an inbox in Kolibri — and a conversation that can become a task.
sidebar:
  order: 5
---

Visitors write through a button on your website. The team answers from **Support**, under *Talk*.

| | |
|---|---|
| Switch it on | *Settings → Workspace → Support chat* — an owner or admin |
| Set up a widget | *Settings → Widgets* — see [Chat widgets](/people/support-widgets/) |
| Let a model help | per widget — see [The support assistant](/people/support-assistant/) |

Off by default. Switching it off closes every widget at once and keeps every conversation.

## The inbox

| | where |
|---|---|
| Open / Waiting / Resolved | the screen's header |
| One widget only | the widget menu in the header, on a phone above the list — with more than one widget |
| Find a conversation | the box above the list — by name, email or widget |
| Unread | bold, with a dot |
| Waiting for one of you | a mark in the row that says since when; *Waiting* lists only those, the longest first |
| *Signed in* / *Unverified* | beside the name — whether the website vouched for who they are |
| Assigned to | the menu in the conversation's header |
| Make a task / Open task | the conversation's header |
| Resolve / Reopen | the conversation's header |
| What the visitor made of an answer | under it — *It helped*, *Wrong, says the visitor*, *Asked again* … |
| Where they wrote from | under their line — *Written on: Marketing*, where your site says it |

Who sees a conversation: whoever can see the widget's project.

## Answering

- **Enter** sends. Pictures by pasting or with the picture button.
- Every answer carries the name and face of whoever wrote it — you, a colleague or the *AI assistant* —
  and the list says who answered last.
- *Seen* under your line once the visitor has read it. Typing shows both ways.
- Answering a conversation marks it read for the whole team.

Who is told about a new message:

1. the person it is assigned to, otherwise
2. the widget's *Who is told*, otherwise
3. the workspace's owners and admins

Never anybody who cannot see the project. Once per burst — a visitor's three lines in a row are one
notification.

Still waiting after four hours, the same people are told once more — between eight in the morning and
eight in the evening where they are, and not for a wait older than a week.

### When the assistant passes a question on

Over the conversation stands why it is with you. Where the visitor has written 280 characters or more,
the assistant adds in two lines what they want and what they were told so far.

| you can | |
|---|---|
| Answer | the conversation is yours, and the assistant is quiet |
| *Let the assistant answer with this* | press it, then write only the fact that was missing — "No. Always 14 days." — and Enter. The assistant answers with it, in the visitor's language, and goes on. *Confirmed by* and your first name stand under the answer |
| *Suggest a reply* | a draft in your box, to send, change or empty. Where every question has been answered it says so |
| *Note to the team* | only the team sees it; an `@name` in it tells that person. The field stays on notes until you press the button again |

### When the visitor has left

Not read within a few minutes, your answer follows them by email — if they left an address. Reading
it in the window first cancels the email.

With *Replies by email go to* set on the widget, answering that email writes into the conversation.
See [Chat widgets](/people/support-widgets/#replies-by-email).

## Resolved, and back again

| | |
|---|---|
| The team resolves | the visitor's window says so at once |
| Anybody writes on | it reopens — the visitor with a question, a member with an answer |
| The visitor presses *That helped* or *Mark as resolved* | resolved, from their side |
| The visitor starts a new chat | the one they leave is resolved; it stays in *Resolved* for the team |
| Nobody writes for three days after the last answer | it is resolved by itself, without a message. Not while somebody waits for one of you |

## A conversation as a task

*Make a task* files a task in the widget's project:

- **Title** — the visitor's first words.
- **Description** — a link back to the conversation, then who said what, with the pictures.

Once. After that the button opens the task. Delete the task, and the button makes a new one.

When the task is finished or dropped, whoever looks after the chat hears of it, and the
conversation says so until somebody has written: press *Tell them* and a sentence is there to
change and send. The visitor hears nothing until you do.

## What the visitor sees

- A button on the site. Nothing loads until it is clicked — no cookie, no frame.
- A start page: your greeting, a field to write in, the questions you listed, their own earlier chats —
  with a dot where the team answered after they left. Where the widget says so, who is here and how
  long an answer usually takes.
- The conversation: pictures, *Seen*, typing, and who is answering — a hummingbird in a speech bubble
  for the site and its assistant, a round face for a person.
- While they wait for a person: *Where should the answer go?*
- An answer that arrives on the site's next page, beside the button — for visitors who have written and
  are not done. Signed-in widgets show it once the window is opened.
- With the assistant answering first: a line saying an AI assistant answers first and a person takes
  over on request — and, for a signed-in visitor, which of their facts it sees. Its lines read
  *AI assistant*. Dots show that it is at work from the moment the question is sent, with what it is at,
  and the answer appears as it is written.
- Under the assistant's answer: the help pages it read, in one line that opens; pictures from them, where
  one shows what is meant; up to three questions to go on with.
- **That helped**, **Not quite** and **Talk to a person**. *Not quite* asks what was not right, and the
  assistant tries again.
- After four minutes without a word, once: *Is anything still open?*
- **Mark as resolved** and **Full screen** in the window's menu.
- On a site that says so, which screen they are on — with a cross to leave it out. See
  [Help inside your own app](/people/support-widgets/#help-inside-your-own-app).

| | how long they stay recognised |
|---|---|
| Signed-in visitor | their website signs them in again on each visit |
| Anyone | 30 days, in that browser |

## With an assistant

Over MCP, with a token of a member who can see the widget's project:

| tool | |
|---|---|
| `list_conversations` | the inbox — open or resolved, by widget, unread only |
| `get_conversation` | one conversation and its thread, with the team's notes and what the visitor made of each answer |
| `reply_to_conversation` | answer as yourself — the same as answering in the inbox |
| `update_conversation` | resolve, reopen, assign |
| `create_task_from_conversation` | the *Make a task* button |
| `list_widgets` | each widget, and which of its pages the model reads and how much |
| `update_widget` | name, greeting, the assistant, its pages — owners and admins |
| `try_assistant` | a test question to a widget's model; nothing written — owners and admins |

See [Connecting an assistant](/beyond/assistant/).

## Deleting

*Resolve* is the button for "done". *Delete* is for what must not be kept:

- the conversation and every line go to the trash, and from every device;
- restoring brings the lines back;
- emptying the trash removes them for good, with every picture nothing else shows.

The same visitor writing again starts a new conversation.

:::note[Not here]
Other channels (WhatsApp, social, email as an inbox), SLA clocks, routing rules, canned replies, a
contacts register. Of ratings and reports there are the buttons under an answer and
[four figures](/people/support-assistant/#how-it-is-doing), and no more.
:::

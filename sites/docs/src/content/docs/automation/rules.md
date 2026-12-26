---
title: Rules and buttons
description: The small steps nobody should have to remember, done by themselves when something happens, or in one press when you decide.
sidebar:
  order: 3
---

*Settings → Automation*, or the settings of a project.

A **rule** does something by itself when something happens. A **button** does the same when somebody
presses it. Every member can write both.

## Starting one

Press *New rule* and take a suggestion. It is filled in with your own columns, and you change what does
not fit. Every rule has the same three parts:

| | |
|---|---|
| **When** | One thing that happens: a task enters a column, somebody is put on it, it has waited three days, its date is near or past |
| **Only if** | Which tasks it is about: urgent ones, the ones nobody is on, the ones with a label. Leave it out and it counts for all of them |
| **Then** | The steps, in order: move it, put somebody on it, set a date, add a label, tell somebody, write a comment, create another task |

Under the form stands the whole rule as a sentence. **Read it before you save.** The list shows the same
sentence afterwards.

*Try it on a task* shows which conditions fit and what would happen. Nothing is changed and nobody is
told.

## Some that earn their place

- **Review waiting.** After three days in review, tell the reviewer, or the project lead if there is none.
- **Whoever starts it is on it.** When a task goes into progress and nobody is on it, it gets whoever
  moved it.
- **Two days overdue.** Tell whoever is on it and the project lead.
- **[Bug] in the title becomes a label**, so a filter finds it.

A new workspace starts with one for all its projects: when a task enters review and nobody is named as
its reviewer, the project lead is asked for feedback with a task of their own. Switch it off if you do
not need it.

## Who

Name people by what they are to the task: whoever is on it, the project lead, the reviewer, a team. The
rule goes on meaning the right person after somebody changes jobs, and a name does not.

*Whoever is on it, otherwise the project lead* is the one to reach for. A lot of open work has nobody on
it, and that is the work that needs somebody told.

Anybody who cannot open the project is left out. If that leaves nobody, the rule does nothing and its log
says so.

## Buttons

*New button.* It appears on the tasks its conditions fit, and does all its steps in one press.

A button can ask something first. *Accept* asks who takes it, moves the task to where it gets built and
puts them on it. *Reject* asks for the reason, writes it down as a comment and closes the task.

With a task open, ⌘K and the button's name presses it as well.

You are the one who presses it, so it can do what you can do and no more. What it changes on the task can
be undone, and works without a connection. A message or a new task then waits on your device and goes out
once you are back. A message it has sent cannot be taken back.

## Names in a text

A message, a comment or a [template](/automation/templates/) can name what it is about. The editor offers
the names under the text, and these are the ones for a task:

| | |
|---|---|
| `{identifier}` | `WEB-42` |
| `{title}` | Its title |
| `{project}` | Its project |
| `{state}` | The column it is in |
| `{actor}` | Who set it off |
| `{url}` | A link straight to it |
| `{days}` | For a rule about time: how many |

## When a rule does nothing

Open **Log** in its menu. Every run is there, also the ones that did nothing, with the reason:

| It says | It means |
|---|---|
| *did not fit: only if …* | The task did not meet a condition: what was asked for, and what the task had |
| *nobody to give it to* | Nobody it names is there, or can open the project |
| *once per task, and it had run before* | *Only once for each task* is on |
| *a rule created this task* | This rule creates tasks, and leaves alone the ones a rule created |
| *another rule had already moved it* | The first of the two in the list did |

If a rule fails five times in a row it is switched off, and whoever saved it last is told. Whoever
deletes a column, a label or a template a rule needs is asked what the rule should use instead, and
without an answer it is switched off as well. What you were doing when it failed is not affected: your
card moves.

## When it does too much

Rules can set each other off, and that ends by itself. For one change of yours, a rule runs once on a task,
a task is moved once, and the first rule in the list is the one that moves it. Change the order in the
rule's menu.

*What it said before*, in the same menu, brings back an earlier version. *Deleted lately*, at the bottom of
the page, brings back a rule somebody deleted.

## Rules about time

*Two days before it is due*, *three days in review*, *untouched for two weeks*. The server looks once an
hour.

When you save one, it counts the tasks that fit already and asks whether to take them as well. It starts
from now on unless you say so, or a new rule about overdue work would write to everybody about last spring.

## For every project

A rule can apply to one project or to all of them. For all of them, a column means the column of that name
in each project, and a project that has none is left alone. The editor names those projects. To mean the
same thing everywhere, choose the column by its kind instead: *the first column that counts as finished*. Such a rule is changed by whoever wrote it, or
by an administrator.

A **private project** is left out until somebody in it lets the rule in, in the project's settings. When the
rule is changed, it needs a new yes.

## From another system

An administrator can let other systems set a rule off, and send something out from one.

- **A pull request** that names a task, `WEB-42` in its title, its text or its branch, is about that task.
  *When it is merged, move it to Done* is the usual one.
- **A call.** Under **Settings → Automation**, below the rules, make an incoming address and give it to the other system. When its
  first call has arrived, start a rule with *Another system sends a call*. The editor shows what came in; point at
  the fields that matter, and say which one tells what it is about. An alert then files one task, brings it
  up to date while it goes on, and finishes it when it is over.
- **Sending** is a step like any other: *send it to another system*, to Slack, Discord or an address of
  your own.

*Calls*, on the address's card in the settings, lists what came in and what each rule made of it.

## Where the messages go

To the inbox, and from there to Telegram, phones and email as the project decides in its settings. What
reaches you is yours to say: *Settings → Notifications → Messages from rules*.

## From an assistant

[An assistant](/beyond/assistant/) can write a rule for you, and it is saved switched off. The list says
*Drafted by an assistant, not on yet*. Read the sentence, and switch it on if it is what you meant.

:::note[Rules run on the server]
A change you make offline sets its rules off when your device syncs, so what they do appears a moment
later. A button works on the train.
:::

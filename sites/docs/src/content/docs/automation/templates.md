---
title: Task templates
description: A task written in advance, with its title, description, people and a checklist.
sidebar:
  order: 1
---

*Settings → Templates & rules.* A template is a task you wrote once and file repeatedly.

## What it holds

| | |
|---|---|
| **Title** and **description** | Both may name the task that led to it, when a rule files it: see [names in a text](/automation/rules/#names-in-a-text) |
| **Priority**, **labels**, **estimate**, **days until it is due** | The usual fields |
| **People** | Always on it, beside whoever a rule names |
| **A checklist** | Lines to tick in the description, or **real sub-tasks** if you ask for them |
| **A kind** | Feedback, review, task, bug or checklist. Only affects the icon and how templates are grouped |

The checklist is the reason to use a template rather than copying a task. Lines to tick are enough for
one person working through a list. *As sub-tasks* makes each line a task of its own, with a number and a
place on the board, which is what "did we actually do the release steps" needs when several people do
them. They belong to whoever the task goes to.

## Three ways to file one

**By hand** — from *Settings → Templates & rules*, or from the template picker in the quick-add
sheet.

**By a rule** — see [rules and buttons](/automation/rules/). The step *Create a task from a template*
files it for whoever the rule names, in one task or in one for each of them.

**By an assistant** — `list_templates` returns the templates a token can reach, with each
checklist, and `apply_template` files one. Both go through the same code as the button, so an
assistant asked to *open a feedback ticket for WEB-42* produces exactly what a person would.

## What a new workspace starts with

The first project of a workspace brings one template and one rule for **all** of its projects, in
the creator's language:

- A **Feedback request** template — title `Feedback: {identifier} {title}`, with three checklist
  questions.
- A rule that files it **when a task enters review**, giving it to the project lead.

It is switched on and cannot fire until somebody moves a task into review, by which point the
project is being worked in. One switch turns it off, and deleting it is fine — nothing else
depends on it, and no later project brings it back. The rule finds the review column by its name,
so a project without one is left alone. A private project gets a rule of its own, because a rule
for the whole workspace stops at its door.

Workspaces from before had one rule per project. Where several of them say exactly the same,
*Settings → Templates & rules* offers an administrator to replace them with one. It shows what the
one says and which projects it leaves out, and it switches nothing on that was off.

## Filed by hand, placeholders stay visible

A template's placeholders refer to *the task that triggered the rule*. Applied by hand there is
no such task, so only `{project}` and `{actor}` are filled and the rest stay in the text as
themselves — visibly unfilled rather than silently blanked, so you can see what to replace.

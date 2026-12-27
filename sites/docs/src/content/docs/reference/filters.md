---
title: Filter language
description: The complete grammar for writing a view's filter as text — fields, operators, and the four things it deliberately cannot express.
sidebar:
  order: 3
---

The **Query** button beside the filter menu. It opens with the current filter already written
out, because a query language you have to learn before it shows you anything is one nobody
learns.

```text
assignee = me AND state != Done
priority in (urgent, high) AND due = overdue
project = WEB AND label in (design, ops)
is: open AND cycle = none
```

## Fields

| Field | Also spelled | Values |
|---|---|---|
| `state` | `status` | A state's name |
| `is` | `group` | `backlog` `unstarted` `started` `completed` `cancelled`, or `done` / `open`. `open` is everything nobody has finished: the first three |
| `priority` | `p` | `urgent` `high` `medium` `low` `none` |
| `assignee` | `assigned` | A name, an email address, or `me` |
| `reviewer` | | Whoever is asked to look at it: a name, an email address, or `me` |
| `created_by` | `creator`, `author` | The same, and it can only be asked for: *not created by* is not something a view holds |
| `label` | `tag` | A label's name |
| `cycle` | `sprint` | A cycle's name |
| `module` | `milestone` | A module's name |
| `project` | | A key or a name |
| `due` | | `overdue` `today` `week` `none` |
| `blocked` | | `yes` or `no`: whether something unfinished stands in front of it. `is: blocked` works too |
| `in_review` | | `yes` or `no`: whether it is in a column for reviews, by the column's name. `is: review` works too |
| `quiet` | `untouched` | Whole days since somebody last touched it: `quiet > 14` |
| `waiting` | | Whole days in the column it is in: `waiting > 3` |
| `subtasks` | | `open` or `none`: whether a part of it is still open |
| `text` | `title`, `summary` | Anything |

## Operators

| | |
|---|---|
| `=` `:` | is |
| `!=` | is not. For `created_by`, `due` and `text` it is refused; a word is left out with a minus, `-draft` |
| `in (a, b)` | is one of |
| `not in (a, b)` | is none of |
| `~` | contains — text only |
| `>` | at least so many whole days — `quiet` and `waiting` only |

An operator a filter does not take is an error that says what to write instead: `priority >= high`
answers with `priority in (urgent, high)`.

## Joining clauses

Clauses join with `AND`, and **writing it is optional**: `state = Todo priority = urgent` works.

A **bare word with no operator is a text search**, which is what somebody typing into a filter
box means nine times in ten.

`none` — or `empty`, or `nobody` — is the empty answer. `assignee = none` is the unassigned ones. A
label that is really called *None* goes in quotes: `label = "None"`.

A name means everything that is called that, in every project. Capitals and accents make no
difference.

**Finished work is a switch of the view**, not part of the filter. On *All work* it is off, so
`is: done` there shows an empty list that says how many finished tasks were left out and offers to
show them.

## What it deliberately cannot do

A filter is a conjunction of *is one of* and *is not one of*. That is what a saved view stores,
what the board reads, what a share link resolves and what the calendar feed queries — so the
language is exactly that and no more.

**`OR` between two different fields.** `assignee = me OR priority = urgent` cannot be a saved
view. The error says so and suggests the form that works: several answers to *one* field,
`priority in (urgent, high)`.

**A date comparison.** `due < 2026-09-01` is not one of the four buckets a view holds.
`due < today` and `due <= 7d` are accepted as ways of writing `overdue` and `week`, because those
are what people type meaning them. `due <= today` is two buckets, and refused.

**Sorting.** `ORDER BY` is a separate control on the view.

**Custom fields.** They are named by an id, and `field.7f3a… = x` is text nobody can read or
retype. A filter containing them keeps them untouched and the box says so, rather than pretending
the query you can see is the whole picture. Use the menus for those.

## Errors are the feature

A query language whose failure mode is *returns nothing* is one people stare at for five minutes.
So an unresolvable name is an **error with the word in it** — *No state here is called "Dnoe"* —
and **the clauses that did parse are still applied**.

The unresolved clause is kept rather than dropped, because a filter that quietly widens is worse
than one that matches nothing and says which word is wrong.

**A filter word that does not exist is an error too**, not a search: `priorty = high` answers
*Unknown filter: priorty. Did you mean priority?* To search for something that looks like a
filter, put it in quotes.

## It prints back

Whatever the dropdowns did prints into the box, and whatever you type comes back out as the same
dropdown state. The two can never disagree.

The printed form is **canonical**: the same filter always prints the same text regardless of the
order it was built in — which is what makes one of these worth pasting into a page, and worth
diffing against last week's.

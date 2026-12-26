---
title: Changing many at once
description: Select several tasks and edit, move, archive or delete them together — and what to do when the change is bigger than a selection.
sidebar:
  order: 5
---

Click the checkbox in front of a task, or hold <kbd>Shift</kbd> and click a second one to take
the range. A bar appears at the foot of the screen with what you can do to the lot. From the keyboard
<kbd>A</kbd> goes to the bar and <kbd>Esc</kbd> back to the row. Guests, who may only read, have no
checkboxes.

## What you can change together

| | |
|---|---|
| State | Moves them all to one column. With tasks from several projects, to the column of that name in each |
| Priority | |
| Assignee | Adds, replaces or clears |
| Reviewer | *Ask for a review*, behind the three dots. Offers the people who can open every project in the selection |
| Labels | Adds or removes, rather than replacing — so a bulk *add* does not wipe what each already had |
| Cycle | Including out of one, which is how you clean up at the end of a sprint |
| Module | |
| Project | Files them all under another one, sub-tasks included. Identifiers stay; the line that confirms it names what could not come along |
| Archive | |
| Delete | To the trash, which means it is undoable |

Each of these can be taken back from the line that confirms it: **Undo** puts back what every task
had before.

On [All work](/planning/portfolio/#all-work) the tasks can come from several projects. Columns,
labels and cycles are then matched by name. One that only some of the projects have says how many
of the tasks it is for, *2 of 5*, and the others stay as they are.

Selection survives scrolling and re-grouping, so you can select four things on a board, regroup
by assignee and still have them.

## Dragging instead of selecting

On a board, dragging a card between columns sets its state. If the board is grouped by something
else, dragging writes *that* instead — group by assignee and a drag reassigns; group by a
*Select* custom field and a drag writes the answer to that field. The column you drop into is
always the value being written, whatever the grouping happens to be.

That is worth remembering the first time you regroup a board and drag out of habit.

## When the change is bigger than a selection

**A whole backlog arriving** — [import it](/beyond/import/). The preview is a real run with the
writing switched off, so what it promises and what lands cannot differ.

**Undoing an import** — there is no undo button, but an import is ordinary tasks: filter to
them, select them all and delete them together. And if you delete one too many,
*Settings → Data* has it.

**Moving a project to another instance** — *Project → Settings → Export as JSON* writes a round
trip that another Kolibri reads, including comments, which the CSV path cannot carry. It is not a
backup: `kolibri backup` copies the database, which has to be exact.

**Asking an assistant** — an MCP client can do this too, and `create_tasks_batch` is one
transaction: the whole batch lands or none of it does. "Move everything labelled `legacy` that
is still open into the icebox cycle" is a sentence, and something that speaks
[MCP](/beyond/assistant/) can carry it out against the same permissions you have.

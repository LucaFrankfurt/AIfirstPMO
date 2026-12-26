# Rules, buttons and templates

The small steps nobody should have to remember: put somebody on a task, move it on, say something
when it has waited too long.

- A **rule** does them by itself, when something happens.
- A **button** does them when somebody presses it, on one task or on everything they have selected.
- A **template** is a task written once. A rule can file one, and so can a person.

All three are under **Settings → Templates & rules**; a project's own are in its settings too, and the
search palette (⌘K) finds each of them by name. Every member can write them. A button and a
rule are the same thing with a different beginning, so nearly everything below is about both.

## What a rule says

**When** something happens, **only if** the task fits, **then** these steps in this order. That is one
definition, `RuleDefinition` in `packages/shared/src/kernel/registry/rules.ts`, and the editor, the
server and the assistants' tools read it through the same functions. It is saved whole and it is plain
data: every value came out of a picker, and nothing in it is ever run as code.

It used to be a row of flat columns, one trigger and one action, where every further thing anybody
wanted to say was a column, a migration and a story about old devices. A page trigger could be paired
with a step that changes a task, because the two menus did not know about each other, and saving any
page in that project then failed. A pair that cannot work is offered to nobody now and refused at
every door, by the one table in `modules/automation/vocabulary.ts`.

The sentence in the list is written from the definition by `sayRule`, in the reader's language. It is
what to read before switching a rule on, and it is the same sentence in the editor, in the log and in
what an assistant is told.

### When

| | |
|---|---|
| **Status** | a task enters a column, or is created in it · is sent back to an earlier one · a field changes, to anything or to a value you name |
| **People** | somebody is put on it · nobody is left on it · somebody comments |
| **New work** | a task is created · arrives from another project |
| **Neighbours** | the last thing blocking it is finished · its last open sub-task is |
| **Time** | *n* days before or after the due date · *n* days in one column · *n* days touched by nobody |
| **Pages** | a page was edited, ten minutes after the last change to it |
| **By hand** | somebody presses the button |
| **Other areas** | a report comes in, a page changes its status, an incident opens, a budget is overspent … |
| **Other systems** | a pull request that names a task · a call on an incoming connection |

*Enters a column* can name columns or a kind of column, "anything that counts as in progress". Named by
kind it fires only when the kind changes, so going from one in-progress column to the next is not
starting a second time.

In a rule for every project a column stands for its name. "To Be Reviewed" was picked in one project
and means the column called the same in the next; a project without one is left alone. The definition
keeps the names it was saved with, so that still holds after the project it was picked in is gone.

A page waits ten minutes because the editor saves whenever typing pauses, and a rule that ran on each
of those filed a ticket per pause.

### Only if

The task list's own filters, read by the task list's own function: a rule and a saved view that both
say "urgent, and nobody on it" mean one thing. Inside one alternative everything has to hold; there may
be several alternatives, and any one of them is enough. Leave it out and the rule counts for every task.

Conditions are asked of a task, so a rule about a page or another area's moment has none; which calls a
rule is for is said in its *when*.

### Then

| | |
|---|---|
| **Change the task** | move it to a column, to another project, or both · set the priority · set or clear the due date · add or remove labels · turn a `[Bug]` at the start of the title into the label · finish its sub-tasks · archive it |
| **People** | put somebody on it, as well as, instead of, or only if nobody is · ask for a review · tell somebody |
| **Write** | a comment · a new task from a template · a new task written in the rule |
| **Other systems** | send it out over a connection |

Steps run in order and each sees what the one before it did. One that comes to nothing, because the
column does not exist there or somebody is on it already, is skipped and says so in the log; the others
go on.

*Ask for a review* takes the first of the people named who did not do the work.

## Who

People are named by what they are to the task wherever possible. "The project lead" goes on meaning
that after the lead changes, and a stored name does not.

| | |
|---|---|
| a person | exactly them |
| whoever is on it | the task's assignees |
| **whoever is on it, otherwise the project lead** | for work that nobody has taken, which in a real team is most of the open work |
| **the reviewer, otherwise the project lead** | the person named to look at it |
| whoever created it · whoever set it off | |
| the project lead · a team · everyone with a role | |
| whoever is chosen | the answer to a button's question |

They combine, and nobody is counted twice. *Leave out whoever set it off* is for reviews, since you
rarely review your own work. Naming that person outright wins over it, and somebody whose assistant did
the thing is still told, because they have not seen it happen.

Anybody who cannot open the project is left out. If that leaves nobody, nothing is filed: a ticket
nobody is on is a ticket nobody reads, and the log says "nobody to give it to".

## What a text can name

`{identifier}` `{title}` `{project}` `{state}` `{actor}` `{url}` and `{days}` for a task; a page has
its title, project, link and who edited it. A button's answers go by the name of the question, a pull
request is `{pull_request}`, and a field of a call is `{body.alerts.0.labels.severity}`. A name nothing
fills is refused when the rule is saved. In a template, which does not know what will file it, such a
name stays as it is written, so a gap is visible rather than a hole.

## Buttons

A button appears on every task its conditions fit, and over a selection when it fits all of it. It can
ask up to three things first, a person, a day or a line of text, and its steps
use the answers.

Pressing one is **somebody deciding**. It acts as that person, with their rights and every check in
force, where a rule acts on its own authority. And what it does to the task itself is ordinary local
editing: the browser plans it with the same `planSteps` the server would use, so it is on the screen at
once, works on a train, and can be undone. Only a button that does something a browser cannot, tell
somebody, file a task, send something out, goes to the server and needs a connection. The button says
so when there is none.

## Why rules may move tasks

They were not allowed to for a long time. A rule that moves a task can set off one that moves it back,
and two rules editing one row was called a merge problem rather than a feature. That was true of an
engine that wrote as a person, merged field by field, and had a depth counter as its only brake.

What changed is that everything one change sets off is now one **chain**, and the chain has rules of its
own:

- **A rule runs once per task in it.** Whatever its neighbours do, it is not asked again.
- **A task changes its column once in it.** When two rules would move the same task, the first one in the
  list does and the second one writes down that it had been moved already. That is why the list has an
  order.
- **A rule that creates tasks does not run on tasks a rule created**, sub-tasks included, unless you ask
  for exactly that. The task carries which rule filed it from the moment it exists.
- **It writes so many rows and no more** (`MAX_WRITES`). At the limit it stops, and the log says so. A
  depth of three used to be the only bound, and three generations of one checklist were eighty-five
  tasks.

The editor says when two rules would push a task back and forth, while somebody is still looking at
them.

**A rule fails alone.** Each runs in a savepoint inside the save that set it off. If a step cannot be
done, everything the rule did is put back and written down, and the card somebody was moving moves. It
used to take their change down with it, with an error about a project they had never opened. After five
failures in a row the rule is switched off, and whoever saved it last is told, with the reason.

What starts no rule: an import, and a date that moved because the task before it did. The first is old
data arriving, the second is not anybody's decision about that task. A comment a rule wrote is not
somebody commenting.

## Rules about time

Nothing happens to a task when a date arrives, so once an hour the server looks.

- **"n days or more", not "exactly n".** Asking for the one day meant a deadline pulled forward in the
  afternoon was never seen and a server that was off that day never caught up.
- **One mark per task and date.** Move the due date and it is a new deadline; leave it and nobody hears
  about it twice, however often the server restarts.
- **From now on.** Switching on "two days overdue" does not set it off for everything that has been
  overdue since spring. The editor counts the tasks that fit already and asks whether to take them as
  well; the switch in the list never does.
- **Nobody did it.** *Leave out whoever set it off* has nobody to leave out, and `{actor}` is empty.

"Touched by nobody" counts people. A rule's own change does not make a task look looked after.

A day is the task's own: its first assignee's time zone, otherwise its creator's, otherwise the
server's.

## Who may do what

| | |
|---|---|
| read what a rule says and did | everybody who can open its project; for a rule for every project, the whole workspace |
| write, change, switch, delete a project's rules | every member who can open the project |
| the same for a rule for every project | whoever wrote it, and the administrators |
| use a connection in a rule, in or out | administrators |
| guests | read, and press nothing |

A team shares its rules the way it shares its board. The history below is what makes that safe.

**A rule can do no more than whoever saved it last could.** That is checked when it is saved, for
everything it names: a project they cannot open, a column their role may not move work into, a template
that files into either. It is not asked again of whoever happens to set the rule off, and it does not
stop when its author leaves. A colleague who changes a rule takes it over with their own rights, so one
who cannot open the project it files into cannot save it with that step still in. A project you cannot
open and a project that does not exist are refused in the same words.

## Private projects

A rule for every project runs in the projects that are open to the whole workspace. A private one lets a
rule in by name, in its own settings, and anybody in the project may decide that: they are who it is
private to. The yes is for the version they read. A rule that is changed afterwards needs a new one,
because a harmless rule could otherwise become one that copies titles somewhere public.

A project's own rules need no letting in, and neither do buttons, which are somebody in the project
pressing something.

## From outside

A trigger says how far it can be trusted, and a step how much trust it needs.

- **Somebody here** — every change in the workspace, and the clock — may cause anything.
- **A service with a secret address** — a call, a merged pull request — may change a task it names, and
  not archive it.
- **Anybody at all** — the public form, a support chat, a mail, a pull request that was only *opened* —
  can have a task filed, a comment left and somebody told. It never changes a task that is there.
  A merged pull request proves that somebody with the right to merge acted; an opened one proves that
  somebody can type a task's number into a title.

Connections are an administrator's to use. Where they are set up, and what a call looks like, is in
[`api.md`](api.md#integrations).

## Where messages go

What a rule says goes to the inbox, always, and from there to Telegram, to phones and to mail as the
project decides in its settings. Until somebody decides it is the inbox and Telegram. It is not each
reader's own list of important things that decides, because that list knows a mention from a deadline
and nothing about what an author will write in a rule.

Everybody has the last word for themselves: under **Settings → Notifications**, as the project decides,
inbox only, or nothing at all.

## The log

Every run is written down with what it changed, filed and said, or with why it did nothing. This is the
first place to look when a rule seems quiet. It is under **Log** in the rule's menu, and above the list
for all of them; `GET /api/tasks/:id/rule-runs` answers for one task.

| It says | Because |
|---|---|
| the conditions did not fit | the one that did not is named |
| nobody to give it to | everyone it names is nobody here, or cannot open the project |
| once per task, and it had run before | *Only once for each task* is on |
| a rule created this task | and this rule creates tasks too |
| it had already run on this task in the same moment | a chain asked twice |
| another rule had already moved it | as a step that came to nothing |
| stopped: one change had set off too many others | the limit above |
| it failed | with the error, and everything it had done put back |

A line about work the reader cannot open says that the rule ran and nothing about what it ran on. The
log is kept for ninety days, and the last twenty lines of a quiet rule for longer. "Only once for each
task" does not depend on it: that is remembered for as long as the rule exists. `automation_runs` is not
synced, because every rule's history on every device would be a lot of history.

The task says it as well: a change a rule made stands in its trail under the rule's name, a comment
carries it, and a webhook has it in `cause`.

## History

Every save, switch and deletion is kept with who did it and what the rule said. *What it said before* in
a rule's menu brings an earlier version back, and *Deleted lately* a rule that is gone. Bringing one back
is saving it, so it is checked against the rights of whoever does.

Two people editing one rule are not merged, which everything else here is. A rule is one thought, and
half of one joined to half of another is a rule neither of them wrote. A save says which version it
started from, and one that is out of date is told what the rule says now.

When something a rule needs is deleted, a column, a label, a template, the rule is switched off, says
why in the list, and whoever saved it is told. It is not pointed at another column on its own account:
that would be a rule nobody wrote.

## Trying one

*Try it on a task* shows which conditions hold and everything that would happen. It is the engine itself,
run for real in a transaction that is always taken back, so it cannot disagree with what the rule does
later. Nothing that waits for a commit leaves: no message, no call.

## Templates

A task written in advance: title, description, priority, labels, people, an estimate, days until it is
due, and a checklist. The checklist becomes lines to tick in the description, or real sub-tasks if the
template asks for them, and then they belong to whoever the task goes to. *Use* files one by hand,
quick-add offers them, `apply_template` does it for an assistant, and a rule files one with *Create a
task from a template*: always the same code, so what you get from the button is what the rule makes.

A rule files for the people it names, in one task or in one each, linked back to the task it is about.
The people in the template itself come on top.

## What every new project starts with

One template and one rule, in the language of whoever creates it. **Feedback request** is titled
`Feedback: {identifier} {title}` and has three questions; the rule files it for the project lead when a
task enters review, leaving out whoever moved it. It is switched on, because a rule nobody finds is a
rule nobody uses, and it cannot fire until somebody moves a task into review. On a one-person workspace
it does nothing at all, correctly, and the log explains it.

## Assistants

An assistant can read rules, try them, press buttons, and **draft** a rule. It cannot switch one on.
Whatever it saves is off, the list says *Drafted by an assistant, not on yet*, and the switch is a
person's. A rule goes on acting under its author's name long after the conversation it came out of, and
the least somebody can have done is read the sentence. The same holds for a rule that was running: once
an assistant has changed what it says, it is off until somebody switches it on again. A new name alone
changes nothing.

That is decided in `saveRule`, by the door a save came through, and not in the tools. The tools and the
order to use them in are in [`mcp.md`](mcp.md#rules-and-the-switch-that-is-not-there).

## Older apps, older rules

A rule from before definitions is read as one each time it runs, and becomes one the first time somebody
saves it. There was no migration day, and nobody's rule changed because the server was updated.

An app from before cannot read the new form. It would draw an empty one, and saving that would write the
old columns over the rule. So such an app is sent new rules as deleted ones, which it knows how to show,
and a write to the old columns of a new rule is refused with a sentence asking to update. A newer app
says that it understands them when it syncs; see [`sync.md`](sync.md#rules-are-saved-whole).

## What is deliberately not possible

- **A mail to an address out of a message.** A server that mails whoever a form names is a server that
  mails strangers on request. *Tell somebody* reaches members.
- **Code, or an expression.** `{names}` are filled in and that is all. A rule is something a colleague
  who does not program reads and trusts, and a language somebody has to learn is not that.
- **A rule that runs in the browser.** Rules run on the server, inside the save. A change made offline
  sets its rule off when the device syncs, so the feedback task appears a moment later. Buttons are the
  exception, for the reason above.
- **A branch.** *If this, do that, otherwise something else* is two rules, and the list shows both. One
  rule with two halves is a rule whose sentence nobody reads to the end.
- **A rule on every keystroke**, and one that waits a chosen number of minutes. Time is looked at once an
  hour and counted in days.

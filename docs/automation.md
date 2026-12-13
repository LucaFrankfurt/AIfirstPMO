# Rules, buttons and templates

The small steps nobody should have to remember: put somebody on a task, move it on, say something
when it has waited too long.

- A **rule** does them by itself, when something happens.
- A **button** does them when somebody presses it, on one task or on everything they have selected.
- A **template** is a task written once. A rule can file one, and so can a person.

All three are under **Settings → Automation**, with the webhooks a rule is set off by or sends out on
below them; a project's own are in its settings too. The search palette (⌘K) finds each of them by name,
and with a task open or some selected it presses a button on those. Every member can write them. A button and a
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
what to read before switching a rule on, and it is the same sentence in the list, in the editor, in the
rule's history and in what an assistant is told. `rule-sentences.test.ts` says every one there can be, in
the three languages, and holds the mistakes out that come of putting clauses together.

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
| **Other areas** | a report comes in · a support chat opens, is given to somebody or resolved by somebody (not by three days of silence) · an incident opens or is over · a KPI falls behind its target · a budget goes over its limit · a mail arrives · a page changes its status · a vote on a decision is closed |
| **Other systems** | a pull request that names a task · a call on an incoming connection |

*Enters a column* can name columns or a kind of column, "anything that counts as in progress". Named by
kind it fires only when the kind changes, so going from one in-progress column to the next is not
starting a second time.

*A field changes* to a value you name counts a task that is created with it as well, as entering a column
does: a bug filed as urgent has become urgent, whether by hand, from a template, by another rule or as the
next round of a repeating task. So does a label, a cycle or a module it is created with. Without a value it is about
tasks that were there before, and "no priority" is not something a new task has become. The editor says
which of the two it is under the field.

*Is sent back* means by somebody: whoever takes back their own move of the last ten minutes, with *Undo* or by
hand, sets no such rule off.

In a rule for every project a column stands for its name. "To Be Reviewed" was picked in one project
and means the column called the same in the next; a project without one is left alone. The definition
keeps the names it was saved with, so that still holds after the project it was picked in is gone.

A step that moves a task can name a kind of column too: *the first column for finished work*, whatever
each project calls it. Projects name their columns in the language of whoever made them, so "Done" is
soon beside "Erledigt", and what is suggested for every project says it this way. Where a step names a
column that some projects do not have, the editor says which. And a project's own settings say it beside a
rule for every project that waits for a column this project has none of, or moves work into one.

The moments of other areas carry `{title}`, `{url}`, `{actor}` and `{details}`, which is the new status
for a page, for a budget or a KPI the two figures, written as whoever saved the rule writes them, and what
came first in a vote. A vote is over when somebody closes it or when its deadline
has passed; the second is noticed by the hourly look. Whatever is in this row, an outgoing webhook can
subscribe to as well ([`api.md`](api.md)). What belongs to one project is heard by its rules and by the workspace's that reach it. An
incident and a shared mailbox belong to none, so a project's rule may wait for them and files in its own
project. Of pages, none that is private.

Of mail only what begins a conversation in a mailbox every member may read. Not the past: neither what
was there when the mailbox was connected nor what is in a folder somebody adds later. Not an answer to
a thread that is here already. And not what a program wrote back — an out-of-office reply, a bounce, a
read receipt — because a rule that tells somebody by mail would answer it for ever. A mail a program
sends of its own accord, from a contact form or a monitor, does count.

A page waits ten minutes because the editor saves whenever typing pauses, and a rule that ran on each
of those filed a ticket per pause.

### Only if

The task list's own filters, read by the task list's own function: a rule and a saved view that both
say "urgent, and nobody on it" mean one thing. Inside one alternative everything has to hold; there may
be several alternatives, and any one of them is enough. Leave it out and the rule counts for every task.
What such a filter can ask is in [query.md](./query.md).

One question a list of tasks has no use for and a rule does: **who did it**. A person, an assistant, a rule,
or another system, which is an API token, a webhook, a form or a visitor. An assistant and a script work
under somebody's name and still count as what they are. A button counts as whoever pressed it, and a
repeating task that comes round counts as a rule. It can be asked wherever somebody's change to a task sets
the rule off, also when that change was to the task in the way; not of the clock and not of a button.

Conditions are asked of a task, so a rule about a page or another area's moment has none; which calls a
rule is for is said in its *when*.

### Then

| | |
|---|---|
| **Change the task** | move it to a column, to another project, or both · set the priority · set or clear the due date · add or remove labels · turn a `[Bug]` at the start of the title into the label · finish its sub-tasks, the ones directly under it · archive it |
| **People** | put somebody on it, as well as, instead of, or only if nobody is · ask for a review · tell somebody |
| **Write** | a comment · a new task from a template · a new task written in the rule |
| **Other systems** | send it out over a connection |

A move into another project lands in the column the step names, or the first of the kind it names;
without either, in the column that project has set for its arrivals; without that, in the one that
matches the column it left. Sub-tasks that go
with it always go to the matching column.

A column can ask for something before a task comes in, somebody on it, a due date, an estimate, and
refuse one without. It refuses a rule as well: the step is skipped, names what was missing, and the
others go on. A rule that brings what is asked for in the same run gets in, in whatever order its steps
stand, and that includes one that finishes the sub-tasks.

*Turn a `[Bug]` into the label* goes by the labels there are: a word nobody has a label for stays in the
title. The editor names the ones open titles begin with and offers to create them, in the rule's project, or in the
one a step before it moves the task to; for a rule about every project an administrator can create one for
all of them. Nothing is created without a click.

Steps run in order and each sees what the one before it did. One that comes to nothing, because the
column does not exist there or somebody is on it already, is skipped and says so in the log; the others
go on. A run that did less than it was there for has a mark of its own in the log, neither the one for
done nor the one for nothing, and a button says it right after the press. *If nobody is on it*, on a task
somebody has, is not less: that is the step as it was written.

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

A call may come without a field the text names. A line that has words of its own then says "not given" in
its place, "Severity: not given", and a line that is nothing but the field is left out.

In a comment or a description `@ada` in the rule's own words tells Ada, and so does one in a button's
answer. A handle inside a value that is filled in, a title, a mail, a field of a call, is quoted and tells
nobody: whoever wrote it was not talking to anybody here.

## Buttons

A button appears on every task its conditions fit, and over a selection when it fits all of it. It can
ask up to three things first, a person, a day or a line of text, and its steps
use the answers. A question somebody may leave open and does is written as "not said", so the sentence
around it stays one, and a day is written out in the language of whoever pressed: "14 March 2027".

Pressing one is **somebody deciding**. It acts as that person, with their rights and every check in
force, where a rule acts on its own authority. And what it does to the task itself is ordinary local
editing: the browser plans it with the same `planSteps` the server would use, so it is on the screen at
once, works on a train, and can be undone. A button that also does something a browser cannot, tell
somebody, file a task, send something out, goes to the server whole while there is a connection.

Without one it is parted. What it does to the task happens at once, and the rest stands in the queue
behind it as one entry, which the server carries out **once** when the device is back, however often it
is sent. The buttons say so while the connection is away, and the line after the press says it again.
Until then *Undo* takes both back. The rest is not done when the change it belongs to is refused, when
somebody has changed the button or switched it off in the meantime, or when the button was no longer for that
task by the time the press arrived, because somebody else had moved it on: then it is listed with the changes
that were not saved, and why. The server asks all of that itself, and does each step once.

## Why rules may move tasks

They were not allowed to for a long time. A rule that moves a task can set off one that moves it back,
and two rules editing one row was called a merge problem rather than a feature. That was true of an
engine that wrote as a person, merged field by field, and had a depth counter as its only brake.

What changed is that everything one change sets off is now one **chain**, and the chain has rules of its
own:

- **A rule runs once per task in it.** Whatever its neighbours do, it is not asked again.
- **A task changes its column once in it.** When two rules would move the same task, the first one in the
  list does and the second one writes down that it had been moved already. That is why the list has an
  order. Every rule waiting for the change is asked, from the top of the list down, and only then the
  ones they set off, so a rule further down cannot get ahead because an earlier one set it off. (A call from
  another system is taken rule by rule, each with what it sets off: it may be about fifty things.) A button
  is somebody moving the task: the rules may still answer that once, as they do any other move.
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

**A rule that cannot do its work any more says so.** Some things end a step for good without anything being
deleted: the people it names have left, or their team is empty; a connection it sends on or waits for is
switched off, or the area it listens to; the project it puts work into is archived, or private by now; its template or its connection
is not what it was read with; it turns to the project's lead, and there is none. Whoever saved the rule is
told once, and the row in the list says it for as long as it is so. The rule stays on, because most of
this comes right by itself: once the connection is on again, the mark goes, at once and not at the next look. So it does
when the person is let into the project or the project has a lead, and when the rule has done its work again. It is looked
at whenever a step comes to nothing and once an hour, so it is mostly noticed before anything has been missed. A step that
comes to nothing because of one task, nobody is on it, somebody had moved it already or whoever is on it did it
themselves, is no news and stands in the log. One place decides which is which, `idle.ts`.

One change can be news to several tasks: what finishes frees everything that waited only for it, and the
rule runs for each of them.

What starts no rule: an import, a copied project, and a date that moved because the task before it did. The first two are old
work arriving, the third is not anybody's decision about that task. A comment a rule wrote is not
somebody commenting.

## Rules about time

Nothing happens to a task when a date arrives, so once an hour the server looks, one rule after the other,
and answers whoever is waiting for it in between.

- **"n days or more", not "exactly n".** Asking for the one day meant a deadline pulled forward in the
  afternoon was never seen and a server that was off that day never caught up.
- **One mark per task and date.** Move the due date and it is a new deadline; leave it and nobody hears
  about it twice, however often the server restarts. *Three days in this column* speaks once for each stay
  in it, and *touched by nobody* once until somebody touches it. The editor says so under the days.
- **From now on.** Switching on "two days overdue" does not set it off for everything that has been
  overdue since spring. The editor counts the tasks that fit already and asks whether to take them as
  well, and so does the switch in the list, for a draft of an assistant's or a rule that had been off. What
  the rule has dealt with before does not count. Without a connection, and in every other way to switch one on, it starts from now on. A rule that is on and is saved with another message goes on where
  it was. The same goes for old work that comes to a rule: a copied
  project, a file or a table read in, a private project that lets the rule in or is opened to everybody.
- **Nobody did it.** *Leave out whoever set it off* has nobody to leave out, and `{actor}` is empty.
- **`{days}` is the real number.** A rule that says "2 days overdue" finds a task that is forty days late as
  well, and its message says forty.

"Touched by nobody" counts people. A rule's own change does not make a task look looked after.

A day is the task's own: its first assignee's time zone, otherwise its creator's, otherwise the
server's.

## Who may do what

| | |
|---|---|
| read what a rule says and did | everybody who can open its project; for a rule for every project, the whole workspace |
| write, change, switch, delete a project's rules | every member who can open the project |
| the same for a rule for every project | whoever wrote it, and the administrators |
| use a connection in a rule, in or out, and switch such a rule on | administrators |
| guests | read what a rule says, not its log, and press nothing |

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
because a harmless rule could otherwise become one that copies titles somewhere public. One that says again,
word for word, what they had read does not: a change that was taken back, an earlier version brought back.
The people of the project are told when a rule they had let in has been changed, once and with what it says
now, and the same when its template or its connection has.

A project's own rules and buttons need no letting in. A button for every project does, like a rule:
whoever presses it sees its name and not that it copies the title somewhere else since yesterday.

What was agreed to is also where it goes, and what the template says there. A template that is pointed at
another project afterwards, or gets another title, description or checklist while its tasks leave the
private project, and a connection that gets another address stop a rule in a private project until somebody
has read the rule and saved it again. So does a connection that carried the rule's sentence to a chat and is
set to send the whole task; the other way round it goes on. A project's own templates are its own to word.
Copying the project, or reading it out of a file, is not reading its rules: one that has stopped has stopped in
the copy as well. A KPI and a budget can cover several projects: then every one of them has agreed, and each is asked after.

What is not held is who may read the project a rule files into. Its members let people in and may open it to
the workspace, and then what was filed there is read by more people than on the day of the yes.

What a private project calls its rules is said to nobody outside it. A task that one of them has sent on, a
message it writes and a comment it leaves say that it was a rule, and not which one.

The first project of a workspace brings a review rule for every project. Whoever deletes it is not given it
again with the next project, and neither is a workspace whose projects each had their own once those are deleted.

A private project starts with a review rule of its own, because the one for every project does not come in.
Once the project is opened to everybody it does, and then a rule of the project that does exactly the same
is switched off and says which one stands in for it. It goes on by itself, without doing again what
the other has done, once nothing does the same there any more: the project is closed again, or the one for
every project is deleted, switched off or saved with something else in it. And it rests again when that is back.
A project that comes out of the trash is asked the same about its own rules.

## From outside

A trigger says how far it can be trusted, and a step how much trust it needs.

- **Somebody here** — every change in the workspace, and the clock — may cause anything.
- **A service with a secret address** — a call, a merged pull request — may change a task it names, and
  not archive it.
- **Anybody at all** — the public form, a support chat, a mail, a pull request that was only *opened* —
  can have a task filed, a comment left and somebody told. It never changes a task that is there.
  A merged pull request proves that somebody with the right to merge acted; an opened one proves that
  somebody can type a task's number into a title.

**It stays in the rule's project.** A rule of one project that a call, a pull request, the form, a chat or a
mail sets off creates and moves tasks in that project only. One that names another project is refused when it
is saved, a template that files into another one included, and a rule from before steps over such a step and
says so in the log. A rule for every project names the project it means, where everybody can read it.

Connections are an administrator's to use. Where they are set up, and what a call looks like, is in
[`api.md`](api.md#integrations).

**A pull request** is about the tasks it names, by key, in its title, its text or its branch. A merge
counts once for each of them, however often the service repeats itself. GitHub, Gitea, Forgejo and GitLab
are read; a task asked for over MCP says what to write into a pull request so that it is found.

**A call** is about nothing here until the rule says where in it to look. The editor shows the last one
that arrived, and somebody points at its fields and gives each a job:

| The field | |
|---|---|
| has to say this | the rule is only for calls where it does |
| names the task | the rule is then about that task |
| says which one it is about | an alert's fingerprint, an order's number |
| says that it is over | and with which word |

With *which one it is about* a call becomes a conversation. The first files a task, the same value again
brings that task up to date instead of filing another, and *it is over* finishes it with a comment and
lets go; the next call opens a new one. Without it every alert that repeats every five minutes is a task
every five minutes. Where a call carries a list, the rule runs once for each entry, for fifty of them at
most.

**Sending** goes to one outgoing connection, which needs no events ticked for it. Slack and Discord get
the text of the step, anything else the task and the text; the shapes are in `api.md`.

**Two systems that answer each other** are stopped twice. Whatever a rule sends carries
`x-kolibri-chain`, and a call that brings it back continues the same chain, in which a rule that has
acted does not act again. A system that drops the header is stopped by count: ten runs for one task in
ten minutes, sixty where there is no task to count by. The log says so and whoever saved the rule is told
once a day. The numbers are a first guess and not a measurement. A mail, a support chat and the public form
are counted the same way: anybody can write to them, a script included. But none of those is left out. Eighty
mails after a weekend without a connection are no loop, so what comes after the sixtieth waits, and the rule
takes it up ten minutes later, sixty at a time and in the order it came. A report somebody has dealt with by
then is not taken up, and neither is a chat that is over.

The editor says about the last call what the server would: both read it with `readEntry`, the key first,
then what it has to say, then the task it names.

*Calls* on a connection's card lists those of the last fourteen days with what every rule made of each. That is the place
to look when nothing happened.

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
| did not fit: only if … | a condition did not hold: what it asked for, and what the task had instead |
| nobody to give it to | everyone it names is nobody here, or cannot open the project |
| once per task, and it had run before | *Only once for each task* is on |
| a rule created this task | and this rule creates tasks too |
| it had already run on this task in the same moment | a chain asked twice |
| another rule had already moved it | as a step that came to nothing |
| stopped: one change had set off too many others | the limit above |
| held back: 10 times in ten minutes | the limit for what comes from outside |
| stopped: it had already done its part in this round between two systems | the call came back from something this rule had sent itself |
| it failed | with the reason, and everything it had done put back |

A line about work the reader cannot open says that the rule ran and nothing about what it ran on. The
log is kept for ninety days, and the last twenty lines of a quiet rule for longer. "Only once for each
task" does not depend on it: that is remembered for as long as the rule exists. `automation_runs` is not
synced, because every rule's history on every device would be a lot of history.

The task says it as well: a change a rule made stands in its trail under the rule's name, a comment
carries it, and a webhook has it in `cause`. The trail and the message also name whoever set the rule off.
Nobody is named where nobody did: the clock, a call, a commit, a repeating task that comes round again.

## History

Every save, switch and deletion is kept with who did it and what the rule said, and so is a new place in
the list, because the place decides which of two rules moves a task. A save that switches the rule on or off
as well is two lines. *What it said before* in a rule's menu brings an earlier version back, its place
included, and *Deleted lately* a rule that is gone. Bringing one back is saving it, so it is checked against
the rights of whoever does. Columns and labels are found again by their names. A rule that needs something
that is gone for good comes back switched off and says what is missing.

Two people editing one rule are not merged, which everything else here is. A rule is one thought, and
half of one joined to half of another is a rule neither of them wrote. A save says which version it
started from, and one that is out of date is told what the rule says now.

When something a rule needs is deleted, a column, a label, a template, the dialog that deletes it names
the rules and offers another one to use instead. A rule for every project that goes on with
the column of that name elsewhere is named as well, because it finds none here from then on. Without an answer the rule is switched off, says why in
the list, and whoever saved it is told. It is not pointed at another column on its own account: that
would be a rule nobody wrote. Merging labels of the same name rewrites the rules that use them and runs
none of them. Taking the merge back rewrites them again, the ones changed or written since included.
Deleting a column runs none either, for the tasks that go to another one: with a connection the tasks,
the rules and the column are one request. Without one the tasks are moved one by one like any other, rules
can run for them, and the dialog says so.

A column and a label belong to a project, and a rule for one project is refused with another's: no task
there is ever in that column. When *Applies to* is changed in the editor they go along by name, and what the
other project does not have is said beside the step. In a rule for every project they stand for their names,
so it goes on when the project they were picked in is deleted, as long as another one has a column or label
called that.

## Trying one

*Try it on a task* shows which conditions hold and everything that would happen. It is the engine itself,
run for real in a transaction that is always taken back, so it cannot disagree with what the rule does
later. Nothing that waits for a commit leaves: no message, no call.

The words are shown as they would go out, with every name filled in: a message, a comment, a new task with its
description, what is sent. The log keeps what a rule did and not what it wrote. A rule that is there already
is tried as itself: one that runs only once for each task says when it has had this one, one that has filed
this alert shows what a second call about it does, and one that has stopped until somebody saves it again says
that. Whoever tries it counts as who did it.

## Templates

A task written in advance: title, description, priority, labels, people, an estimate, days until it is
due, and a checklist. The checklist becomes lines to tick in the description, or real sub-tasks if the
template asks for them, and then they belong to whoever the task goes to, who is told about the task and
not about each of its parts. *Use* files one by hand, and asks for the project where the template names
none; quick-add offers them, `apply_template` does it for an assistant, and a rule files one with *Create a
task from a template*: always the same code, so what you get from the button is what the rule makes.

Quick add lets you pick one with the line half written. What you have said stands: the title, the priority,
the date, the column, the project. The template fills in the rest, its people and labels are on the task as
well as yours, and its text stands under what you wrote. Where the template goes to another project than the one
on the sheet, the message says which. If you have named somebody who cannot open that one, you are told first and
nothing is filed.

A rule files for the people it names, in one task or in one each, linked back to the task it is about.
The people in the template itself come on top.

## What a new workspace starts with

One template and one rule for all its projects, in the language of whoever creates it. **Feedback
request** is titled `Feedback: {identifier} {title}` and has three questions; the rule files it for the
project lead when a task enters review, leaving out whoever moved it. Only if nobody is named as the
task's reviewer: where somebody is, they are asked on the task itself. It is switched on, because a rule nobody finds is a
rule nobody uses, and it cannot fire until somebody moves a task into review. On a one-person workspace
it does nothing at all, correctly, and the log explains it.

It goes by the name the column had when the rule was saved, so a project made later needs none of its own,
also when the first project calls that column something else by then. A private project gets one,
because a rule for every project stays out of it. Deleted, it is not brought back. A workspace from
before has one such rule per project, and administrators find a note above the list that offers to
replace the ones that say the same with a single one. The preview names the projects where nothing like
it runs today, and those are left out. The replaced rules are in *Deleted lately*. Taking the replacement
back returns each on its own: one whose project has lost the column meanwhile comes back switched off, and
the others as they were.

## Copies and files

Copying a project, exporting it or a whole workspace, and reading either back take the rules, buttons,
templates and saved views along, with every column, label, person and project they name found again on
the other side. A copied rule belongs to whoever copied it and is asked what one they had written would
be asked. What names something that did not come along, or something they may not use, arrives switched
off and says which of the two it is, and the copy ends with a list of them.

A file read into the project it came from brings no rule a second time. One that says the same is left out,
and so is one of the same name that somebody has changed since: the one in the project stays as it is.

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
saves it. There was no migration day, and an update sets no rule off: what a due-date rule had dealt with,
and what was late long before, is taken as read. Such a rule goes on doing what it did, down to its
options. *Also for tasks another rule created*, switched off, keeps every old rule from those tasks; in a
new one it is asked only where the rule creates something itself. Four things are different on purpose:

- **Assign to** puts people on a task beside whoever is there. It used to replace them.
- A task **created** in a column has entered it.
- A **page** waits ten minutes, as above.
- A rule for every project stays out of a **private project** until somebody lets it in. Where one had
  been working in a private project before the update, the people in it are told once.

Restoring an older backup is an update too, and the same holds for it. So does going back to the older
version for a week and forward again: a rule about due dates writes down which day it has been through
where the older version looks, so neither says again what the other has said.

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

## With Testing Management

When `features.testing` is on, tickets produced by `feedback`-kind templates (`tasks.template_id`)
stay integrated without cluttering the Testing queue:

- Linked feedback tickets are kept out of the main `/testing` queue and never trigger AI briefs of
  their own.
- Their checklist criteria are fed into the parent task's AI brief prompt (`describeTaskForTesting`)
  and shown inside the parent runner's **Feedback reviews** card (`Sign off`, `Reopen`, `Claim`,
  `Note`), or requested manually via `+ Request review` (`POST /api/templates/:id/apply` with
  `source_task_id`).
- Recording **Approve & Done** or **Report issue** on the parent task automatically closes any open
  feedback ticket(s) assigned to the tester and moves the parent task to `Done` or `In Progress` by
  default. See [`testing.md`](testing.md).

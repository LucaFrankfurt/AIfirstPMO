---
title: Members and roles
description: Four roles, invite links, private projects, and the account settings worth changing on day two.
sidebar:
  order: 4
---

*Settings → Members.*

## The four roles

| Role | May |
|---|---|
| **Owner** | Everything, including deleting the workspace and changing other owners. The last owner cannot be demoted |
| **Admin** | Manage members, projects, teams, workspace settings, the trash and the audit log |
| **Member** | The ordinary role: create and change projects, tasks and pages |
| **Guest** | Read what everybody can read, and the private projects they are in. Change nothing |

Guest is the role for a client, a contractor or anybody who should look and not touch. A guest reads
the work, and not the [reports from outside](/people/intake/): those carry somebody's name and address.
Every project that is open to the workspace is open to its guests too, so one they should not know of
has to be [private](#private-projects).

## Inviting

**Invite** creates a link, optionally tied to an email address and a role. Following it creates
the account and drops the person into the workspace.

Invite lookup is rate limited, per address as well as per requester, because an invite endpoint
that answers quickly is a way to find out which addresses have accounts.

If the instance also allows open signup, turn that off once your team is in —
`KOLIBRI_ALLOW_SIGNUP=false`, set by whoever runs it. Invites keep working.

## Private projects

A project can be private, in which case only its members see it — it is not in the *Projects* panel, not
in search, not in the portfolio, and not reachable by URL for anybody else. That includes the
administrators of the workspace who are not in it.

*Project → Settings → People* says who is in it, and has **Invite somebody**. Anybody in the project can
invite others and take them out, except a guest. Whoever is invited finds a notice in their inbox with a
link to the project. The last person who can invite others stays, and so does whoever leads it, until
somebody else does.

Somebody who leaves the workspace stays on the list, marked as no longer in the workspace, and is back in
the project if they return. Take them out if they should not be. If they were the only one, nobody can open
the project any more, so have it handed over first.

Closing a project that was open asks first and says who will still be in it: whoever closes it, its lead,
and everybody who was put on its list before. In a private project only its own people are offered as
lead, assignee or reviewer. The last row of those lists is **Invite somebody**, which opens the same place.

Two consequences that catch people out:

- **A [rule](/automation/rules/) cannot file into a private project for somebody who is not in
  it.** Recipients who cannot see the project are dropped, and the rule's log says so. A rule for every
  project does not run in a private one until somebody in it [lets it in](/automation/rules/#for-every-project).
- **A [shared view](/views/saved/#sharing-one) resolves as the person who shared it.** If your
  view spans a private project, the link shares that project's tasks.

## Who may move work where

Per-column rules on a board: a workflow state can be restricted so that only certain roles may
move a task into it. That is how *Done* stops being something anybody can click on a Friday
afternoon.

The other half is what a task has to have. A column can ask for somebody on it, a due date, an
estimate, every sub-task finished, nothing blocking it, or a reviewer. When something is missing it
either lets the task in and says what, with *Undo*, or does not let it in at all — for people,
assistants and scripts alike. A rule that would move it there leaves it where it is and says why in
its log. The column where new tasks start always takes a new one, so that something can be written
down before it is complete, and an import is let through.

Both are set in the project's settings, by its lead or by an admin of the workspace. The same
two can hand the project to a new lead; one that has no lead is anybody's to take.

## The audit log

*Settings → Workspace → Audit log.* Who changed permissions, who invited whom, who emptied the
trash, who revoked what. It is a record, not a feed — nothing writes to it but the system.

## Your own account

*Settings → Profile.* Three things are worth doing on day two:

**Two-factor authentication.** With recovery codes. Put them somewhere that is not the laptop
you are sitting at.

**Look at your devices.** Every session that has signed in as you, with what and when. Anything
you do not recognise, revoke — it signs that device out immediately.

**Set your language.** English, German or French, and it applies to the interface *and* to the
emails you receive, each written in your own language rather than the sender's.

:::note[Single sign-on]
If your organisation uses OpenID Connect, whoever runs the instance can wire it up, including
mapping directory groups to Kolibri roles. Then there is no password here to manage and this
section is somebody else's problem.
:::

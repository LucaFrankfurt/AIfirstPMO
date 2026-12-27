# Taking it with you

Three different questions, three different files, and the difference between
them matters more than any of them:

| | What it is | Where |
|---|---|---|
| **An export** | A readable document of a workspace or a project. Survives a schema that has moved on. Imports into any Kolibri. | Settings → Data, and Project → Settings |
| **A snapshot** | The database, copied exactly. Restores this instance to this moment and nothing else — and is how an instance moves to another machine. | `kolibri backup`, and Settings → Data for an instance admin |
| **Your own data** | Everything this instance holds about one person, as a file they can read. Nothing reads it back. | Settings → Data |

A snapshot is the one to restore from. An export is the one to move with, to
read, and to hand to somebody who is leaving. Using either for the other's job
is the mistake this page exists to prevent.

## A workspace as one file

**Settings → Data → Export this workspace.** Two formats, and the choice is only
about the uploaded files:

- **JSON** — the whole workspace as one document you can open in a text editor.
  Every project, its tasks, sub-tasks, relations, comments, pages, custom fields
  and their answers, templates, rules, buttons and logged time; plus what sits above the
  projects — the teams, who is in them, the saved views, the rules and templates of the
  whole workspace, the pages that belong to no project — and what runs *between* them: the project tree, a cycle three
  projects share, a task in one blocking a task in another. Meetings travel too, with
  their agenda, the notes as text, and the link from each task to the topic it came from.
- **`.zip`** — the same document, plus the files it refers to. Attachments, the
  pictures pasted into descriptions, the images dropped into pages, the covers.
  Named by the SHA-256 of their own contents, which is also how the document
  refers to them.

Exporting the whole workspace is for an **admin** of it, because it includes the
private projects. Anybody can export a project they can see, from that project's
own settings.

### What it does not carry, and why

Each of these is left out for the same reason: an export is a document somebody
emails, and these are either secrets or somebody else's.

- **Passwords, sessions, API tokens, two-factor secrets.** People are matched by
  email on the way in. Nobody is created and nobody is invited — that is a
  decision with an email attached to it, and reading a file is not the moment to
  make it.
- **Share links.** The token *is* the authorisation. Carrying one would publish
  a page on the far instance that nobody there agreed to publish.
- **Private and direct conversations.** Being able to read the export is not
  being in the room. Open channels travel; private ones do not.
- **Notifications, read markers, push subscriptions.** One person's state about
  a workspace, not the workspace.
- **Intake reports**, which carry the email addresses of people outside the
  workspace who filled in a form.
- **Support widgets and their conversations**, for the same reason: a conversation
  is a stranger's name, address and words. A widget's signing secret never leaves
  the server anyway, so on the far side the widgets are made again and each site's
  snippet is pointed at the new instance.

## Reading one back

**Settings → Data → Import a workspace**, or `POST /api/import/archive`.

It always arrives as a **new** workspace. Merging two workspaces is not an
import — it is a migration with a hundred decisions in it, and none of them
belong to a file. A new workspace is the one outcome that cannot damage
anything already here, which is what makes it safe to try.

People are matched **by email address**, the only identifier that means the same
thing on two instances. Anybody with no account here is named in the report and
their work arrives unassigned. Whoever imported the file owns what they
imported: a role recorded in the file is a claim about a different instance.

A project archive can go into a workspace you already have — see
[`import.md`](import.md), which also covers importing into a project that
already exists.

## Tasks as a spreadsheet

**Project → Settings → Export tasks as CSV**, or the whole workspace from
Settings → Data.

The columns are **the ones the importer reads**, under the header names it
recognises, so a list exported and imported again lands where it started:

```
Key, Title, Description, State, Priority, Assignee, Labels,
Start date, Due date, Estimate, Parent, Blocks, Blocked by,
Project, Cycle, Module, Created, Completed, Archived
```

Everything from `Project` on is context and is ignored on the way back in.

- **`?delimiter=;`** for the Excel that only splits on semicolons. A byte-order
  mark is always written, because without one Excel reads UTF-8 as the local
  code page and every umlaut arrives as nonsense.
- **A cell beginning `=`, `+`, `-` or `@` is prefixed with an apostrophe.** A
  spreadsheet reads those as formulas, and a task titled `=HYPERLINK(...)`
  should be a task title rather than a link somebody clicks. The apostrophe
  shows the value exactly as typed and never runs it.
- **Both assignees.** A task can be on several people, and the importer reads a
  list back — which is the whole reason the export writes one.

## Your own data

**Settings → Data → Download my data.** One person's account, the tasks they are
on and the ones they made, what they have written, the time they have logged,
their own messages, their saved views, their notifications, and the devices
they are signed in on.

Their password, tokens, two-factor secret, recovery codes and calendar feed
token are **not** in it. The *existence* of each is, with its dates: knowing you
have four devices signed in is the useful half, and it is the half that is not a
credential. Handing back the other half would make a copy nobody could revoke.

There is no `:userId` on that route. An administrator who needs somebody else's
data has the database.

## Moving an instance to another machine

This is the case the export above is *not* for. An export moves a workspace and
survives a schema that has moved on; moving a whole instance — every account,
every workspace, the settings, the files — is a **snapshot**, because the point
there is to be exact.

1. On the old instance: **Settings → Data → Backups → Download** (or use a
   snapshot already in `KOLIBRI_BACKUP_DIR`, or the `.zip` the nightly email
   brought).
2. Deploy the new one and claim it — the first account to register administers
   the instance.
3. **Settings → Data → Restore from a file**, and upload the `.zip`.
4. Sign in with your password from the old instance.

If the old instance sent its backups to a bucket, step 1 is not needed: give the
new one the same bucket in **Settings → Server → Backups**, and **Settings →
Data** lists what is in it, each with a Restore button. The files come out of
the bucket too — and so do those of an emailed snapshot, which carries none of
its own, on an instance with that bucket configured.

The account that deployed it is replaced along with everything else, which is
correct: after the restore, the instance *is* the old one.

Set `KOLIBRI_SECRET` to the old instance's value if you want existing sessions
and API tokens to keep working. Passwords work either way — a password hash
carries its own salt and depends on nothing outside the row.

Restoring is transactional, checks the snapshot before replacing anything, and
takes a snapshot of whatever it is about to replace — into the backup directory,
or into the bucket where there is only a bucket. See
[`deployment.md`](deployment.md#restoring) for what it does and why it does not
need the server stopped.

## A page, and everything under it

**A page → ⋯ → Download.** Three, and the difference is what you are going to do
with it:

| | What comes out |
|---|---|
| **Markdown** | The page and every page nested under it, as one `.md` file. Plain text: opens in anything, survives this product, needs no library. A page written in HTML is converted on the way out, so the bundle is markdown all the way through |
| **HTML** | One self-contained `.html` file — stylesheet inline, a table of contents when there is more than one page, pictures linked where they live. Opens by double-clicking |
| **Print** | The same document handed to the browser's own print dialogue, which is how you get a PDF without this project carrying a PDF engine |

The markdown one is the one that matters. An export exists so that writing here
is not a decision you cannot reverse.

## Snapshots

The exact copy. See [`deployment.md`](deployment.md#backups) — how to schedule
them, where they can go (a bucket, an email address, a directory), how many are
kept, and how to put one back.

## The archive format

A plain ZIP, written by hand rather than by a dependency:

```
kolibri.json          the document, exactly as the JSON export writes it
files/<hash>.<ext>    the blobs it refers to, named by their own checksum
README.txt            what this is, for whoever opens it in three years
```

- **Deflate, unless that makes it bigger.** A JPEG deflates to slightly more
  than a JPEG; both are tried and the smaller kept.
- **UTF-8 names**, flagged the way every unpacker has honoured for fifteen
  years — without it a German filename arrives as mojibake on Windows.
- **Written as it goes**, one blob at a time, so exporting a workspace with a
  gigabyte of attachments costs one attachment of memory.
- **No Zip64.** An archive over 4 GB, or with more than 65 535 files in it, is
  refused by name rather than written as a file only some unpackers can read.
  Export project by project if you hit it.

On the way back in, **every entry is checked against the hash it is filed
under**. That is not belt-and-braces: storage is content-addressed, so accepting
bytes under somebody else's hash would replace *their* file with these. An entry
that fails is listed in the report and dropped. An entry that unpacks to more
than the archive's directory says is refused outright, and so is an archive
whose document and files together unpack to more than `KOLIBRI_MAX_IMPORT_MB`:
both are read into memory, so the limit on the upload has to hold for what it
unpacks to as well.

An attachment whose bytes are nowhere — a JSON-only export, or an archive that
lost a file — is **dropped and named in the report** rather than written as a
paperclip that opens onto a 404.

## From a shell

```bash
kolibri export acme                    # → acme-2026-08-26.kolibri.zip
kolibri export acme /tmp/acme.zip
```

The same document the app hands out, by the same function — an operator's export
and somebody's download cannot drift apart if they are the same code.

## Over the API

| | |
|---|---|
| `GET /api/workspaces/:ws/export` | the workspace as JSON. `?format=zip` for the archive |
| `GET /api/workspaces/:ws/export/preview` | what an export would contain, before waiting for one |
| `GET /api/workspaces/:ws/export/tasks.csv` | `?project_id=` `?cycle_id=` `?state_id=` `?assignee=` `?delimiter=;` `?archived=1` |
| `GET /api/workspaces/:ws/projects/:id/export` | one project as JSON |
| `GET /api/workspaces/:ws/projects/:id/export.zip` | one project, with its files |
| `GET /api/me/export` | your own data |
| `POST /api/import/workspace` | `{ document }` → a new workspace |
| `POST /api/import/archive` | a `.zip` body. `?workspace=` for a project archive, `?project_id=` to merge |
| `POST /api/workspaces/:ws/import/json` | `{ document, project_id? }` — see [`import.md`](import.md) |
| `POST /api/admin/backups/:name/inspect` | what a snapshot holds, and what is here now |
| `POST /api/admin/backups/:name/restore` | put a snapshot on this server back, in place |
| `POST /api/admin/backups/bucket/:name/restore` | the same for one in the backup bucket |
| `POST /api/admin/restore` | the same from an uploaded `.zip` |

Every download is an ordinary authenticated request. Nothing here mints a link.

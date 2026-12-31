# To-do

Everything that is knowingly missing, unverified or deliberately deferred, honestly listed.
Ticked boxes are done; the rest is open. Ordered by "would I run this in production without it?".

Legend: **P1** blocks a real deployment · **P2** wanted soon · **P3** nice to have.

Where the edges are against Jira, Confluence, Plane, Vikunja and OpenProject — and the order I
would close them in — is in [`docs/comparison.md`](docs/comparison.md).

---

## P1 — before putting real data in it

### Security hardening

- [x] **Rate limiting** on `/api/auth/login`, `/api/auth/register` and both invite routes.
      A token bucket per IP **and** per account, in memory — the account key is the one that stops a
      botnet working through a single account from a thousand addresses. See `lib/ratelimit.ts`.
- [x] **Content-Security-Policy header.** `default-src 'self'` with no inline or `eval`'d script,
      `frame-ancestors 'none'`. Computed rather than constant: with an object store and pre-signed
      downloads the browser is redirected off-origin, so that origin is named. See `lib/csp.ts`.
- [x] **Explicit `content-type` check on JSON routes.** The three types a cross-site form can
      produce (`x-www-form-urlencoded`, `multipart/form-data`, `text/plain`) are refused with 415,
      so CSRF no longer rests on the `SameSite=Lax` default alone.
- [x] **Session management UI** — every browser signed in as you, which one you are reading it on,
      and revoke one at a time. Revoking the current one signs you out here too, which is what
      somebody means when they revoke it from this list.
- [x] **2FA (TOTP)**, for any account. Written out against RFC 6238's published vectors rather
      than against itself, so it agrees with the app on somebody's phone. A half-finished setup
      never gates the door; recovery codes are shown once and stored hashed, one use each.
- [x] **Single sign-on (OIDC).** Authorization code with PKCE, and deliberately nothing else: no
      implicit flow, no refresh tokens held here, no SAML. Anything with a discovery document works.
      Accounts made through the provider carry no password; an address is taken only when the
      provider marks it verified. `KOLIBRI_OIDC_ONLY` closes the password door server-side, not
      just in the interface. Driven in test against a provider that signs real RS256 tokens, so
      the refusals — a forged signature, `alg: none`, wrong audience, wrong issuer, an expired
      token, a mismatched nonce, a replayed state — are proven rather than assumed.
      Groups from the provider map to workspace roles: `KOLIBRI_OIDC_ROLE_MAP` reads a claim (a
      dotted path, because Keycloak buries it three levels down and Entra does not), takes the
      *highest* role of every group somebody is in — access is the union of what they have been
      given — and applies it on every sign-in. It demotes as well as promotes, because a map that
      only ever added access would be decoration; the one exception is the last owner of a
      workspace, which is not a policy so much as a locked door. `KOLIBRI_OIDC_DEFAULT_ROLE=none` is
      how "only these groups may sign in" is written. And an account made through the provider now
      joins the instance's only workspace rather than starting a private one, which was the
      behaviour that made single sign-on look configured and useless.
      That same behaviour, pointed at a provider anybody has an account at, put any of its
      accounts into the workspace — and `KOLIBRI_ALLOW_SIGNUP=false` does not stop it, because that
      is the password form's switch and the provider has `KOLIBRI_OIDC_AUTO_CREATE` of its own,
      which is easy to miss. `KOLIBRI_OIDC_ALLOWED_DOMAINS` is the door now, with
      `KOLIBRI_OIDC_DOMAIN_CLAIM` for providers that say which organisation an account belongs to
      apart from its address (Google's `hd`). `kolibri rename-email` moves an account onto the
      address the provider vouches for without losing its history, and refuses to merge two.
      `KOLIBRI_OIDC_AUTO_CREATE=false` was documented as "admit only people invited first", and
      through the provider it admitted nobody new at all: the callback never looked at the invite
      the sign-in screen had carried through. With `KOLIBRI_OIDC_ONLY` on as well, an instance had
      no way left to add a person. An invite in the return path now makes the account, at the
      invite's workspace and role, under the same guessing limit as accepting one.
      **SAML and LDAP are deliberate non-goals, not a to-do.** SAML means verifying XML digital
      signatures, which means XML canonicalisation — a specification with a long history of
      signature-wrapping bugs in libraries written by people who work on nothing else. LDAP means an
      ASN.1/BER client. Both are security-critical parsers, both are far past what this project's
      zero-dependency rule can honestly carry, and a hand-rolled XML DSig verifier is exactly the
      kind of thing that looks fine until it does not. Every provider worth naming — Entra, Okta,
      Keycloak, Authentik, Google Workspace, Authelia, Zitadel — speaks OpenID Connect, and an
      LDAP directory reaches this through one of those. If your identity provider speaks SAML and
      nothing else, put a broker in front of it; that is a better answer than this project pretending
      to a competence it does not have.
- [x] **Workspace-wide audit log**, admins only, paged backwards. Private projects an admin is not
      a member of stay out of it: being an admin is not the same as being invited.
- [x] **A private project is a boundary for what hangs off its tasks**, not only for the tasks.
      A comment, an attachment and a relation carry no `project_id`, so the guard that asks which
      project a row is in was handed a null and refused nobody — on the listing, the single read,
      the patch and the delete alike. The bytes went the same way: the file route asked only about
      the workspace. The pull filter had the rule right the whole time, which is what made it a
      gap rather than a decision, so both now read one helper in `repo.ts`. See `canSeeTask` and
      `canSeeFile`.
- [x] **A token can be confined to one workspace**, rather than merely pointed at one.
      `api_tokens.workspace_id` has always been a default and stays one; `confined` is the opt-in
      that makes it a boundary, so nothing existing changes behaviour. Enforced by narrowing
      `auth.memberships` — the map every gate reads — rather than by a check in `requireWorkspace`,
      which would have left `GET /files/:hash/*` open, since that route reads the map itself.
- [x] **An attachment on a *page* now follows the page.** It did not, and what that opened is worth
      recording: `canSeeFile` walked the attachment rows, answered for a task-bound one, and fell off
      the end of its own walk with `return true` — so `GET /files/:hash/*` handed the screenshot
      inside somebody's private page to any member of the workspace holding the hash. The hash is not
      a secret and was never meant to carry the rule: it is a checksum, it sits in the page body, in
      a browser cache and in an access log, and two people uploading the same image get the same one.
      The pull filter had the matching half of it — a `comment` or `attachment` row with no `task_id`
      fell through `IS NULL` — so the *names* of the files on a private page mirrored to every device
      in the workspace along with the hash to try them with.
      Closed by moving the rule down rather than by teaching a fourth function what a third one
      knows: `pageIsVisible` and `canSeePage` now sit in `repo.ts` beside `canSeeTask` and
      `canSeeBudget`, `visiblePageSql` beside `visibleTaskSql`, and the REST guard, MCP's
      `canSeePage` and the pull filter all defer to them. Five spellings became one and two SQL
      shadows of it — which is what `CLAUDE.md` means by preferring to move the shared thing down.
      The walk itself went the same way later, when a file learned to hang on a decision: see
      `canSeeSubject` in the entry below, and the third copy of this rule that was still wrong.
      `page-files.test.ts` asks the question through the door that was wrong rather than through the
      function, including the two cases that had to keep working: a page everybody may read, and
      bytes that hang off no attachment row at all, which is every avatar and workspace logo.
- [x] **A file can hang on anything, and can be taken off again — and the fourth door is shut.**
      Attachments reached a task, a page and a comment, and each of those was a column; a page could
      carry a pasted screenshot and could not carry the spreadsheet the screenshot was of, and a
      decision, a budget or a contract on a component had nowhere at all. Anything that is not one of
      the three now hangs off a `subject_kind` / `subject_id` pair named in one list,
      `ATTACHMENT_SUBJECTS` — `project`, `decision`, `cycle`, `module`, `kpi`, `budget`, `product`,
      `component` — and the three keep their columns because they are indexed, because every client's
      IndexedDB already holds rows shaped that way, and because two legal spellings of one link would
      make the task's own Files section miss half of them. `attachmentLink` writes one spelling and
      `attachmentSubject` reads it; the write path moves `subject_kind: 'task'` back onto `task_id`
      rather than refusing it, so no reader has to decide which field wins.
      The fix inside the feature is the part worth recording. The rule *an attachment is as private
      as whatever it hangs on* had been written four times — the pull filter, the REST guard,
      `canSeeFile`, MCP's `findAttachment` — and the two entries above are two of those copies
      falling off the end of their own walk. **The third was still wrong:** `visibleRow` in
      `routes/entities.ts` read `row.task_id == null` as "nothing to check", so `GET`, `PATCH` and
      `DELETE /api/attachments/:id` were open to every member of the workspace for any file on a
      private page — the name of the file, and the right to detach it. A sixth column would have been
      a fifth copy, so there is now one: `canSeeSubject` in `repo.ts`, which every door asks, and
      whose `default` is a refusal rather than the other thing. The pull filter asks each subject's
      **own** clause under an alias instead of a second one written for files, so if a decision stops
      reaching a device the file attached to it stops with it — it is the same string.
      Attaching is guarded too, in the write path rather than only on the upload route, because a
      phone that was offline pushes the same row through sync: you cannot file something into a
      project you are not on, and cannot move an existing attachment into one. Removing a file is a
      tombstone on the row and never a delete of the bytes — storage is content-addressed, so the
      same screenshot on two things is one blob with two rows. `attachments.test.ts` asks all of it
      through the doors rather than through the function, and fails on three cases against the old
      `visibleRow`, which is how the gap above was measured rather than argued.
      Not done: a decision's, budget's or KPI's attachments do not travel in a project export,
      because those rows do not either — an attachment naming a row that is not in the file is the
      paperclip-onto-a-404 the export already refuses to write. A project's, cycle's and module's do.
- [x] **What was said on a private page reached the whole workspace through three doors.** The pull
      filter asks a comment's task and its page; the REST read of one comment and the comments
      listing asked only the task, and search asked only the project — so a comment on a colleague's
      private page came back over `GET /api/comments/:id`, in the listing, and from search, along
      with the private page itself. Measured on a seeded instance before the fix: the page answered
      403 and its comment 200. Leaving a comment on a page you cannot see was accepted as well. Found
      while adding pinned comments to canvases; `page-comments-scope.test.ts` fails on four cases
      against the old code.
- [x] **No request can end the process.** Found while turning a 500 into a 400 for a file name that
      will not decode, and much worse than that: the router decodes path parameters, and static
      serving decodes the path, before the one `catch` in `index.ts` was reached — and the listener
      is `async` with nothing awaiting it, so whatever threw there was an unhandled rejection, which
      ends a Node process. Measured against a real server: `GET /api/workspaces/%E0/projects`,
      `GET /%E0.js` or a `Host: [` — one request, signed in or not, and the server was gone. The
      listener now has a `catch` around all of it, with the same answers as the one inside; a
      malformed escape in a path, a file name or the upload header is a **400** (`decodeParam` in
      `http.ts`); and a cookie that will not decode is kept as it came, where it had made every
      request from that browser a 500. Two more on the way: a download without a name in its URL
      decoded the *stored* name, so `100%.txt` was a 500; and the suppression route decoded its
      address a second time, so clearing `a%41@x` cleared `aa@x`. `errors.test.ts` sends each one
      over a raw socket and then asks whether the server is still there.
      One more, not a request's doing: the web build was piped to the response with no `error`
      listener, so a read failing after every check had passed — a deploy swapping the build
      mid-request, a disk going bad — was an uncaught event and the end of the process. Measured
      with a file that is a file to `statSync` and an EIO to `read` (`/proc/self/mem`); now the
      response is dropped, a line is logged, and the server stays.

### Operations

- [ ] **A tool added by an upgrade does not reach a client that is already connected.** `initialize`
      declares `tools.listChanged: false`, and that is honest rather than lazy: the flag promises to
      *send* `notifications/tools/list_changed`, sending anything unprompted needs the
      server-to-client stream, and this transport deliberately opens none — it is a POST and its
      answer, with no session on either side, which is the same decision the `GET /mcp` 405 rests on.
      So a client fetches `tools/list` once and keeps it, and after a deploy it goes on offering
      exactly the tools it learned about while the server has had the new one for hours. Nothing
      errors and nothing says anything, which is what makes it cost an afternoon rather than a
      minute; it was found by watching `get_task` return a field that only the new build writes,
      from a session whose tool list did not have the new tool in it.
      Reconnecting is the whole remedy and `GET /mcp` lists what the server really has, so this is
      documented in [`docs/mcp.md`](docs/mcp.md) rather than worked around. Closing it properly means
      sessions and a held-open stream per client — the statelessness is load-bearing, and trading it
      for a notification that fires on the days somebody deploys is the wrong trade. The cheaper half
      is a client that re-fetches on a timer, and that is the client's to decide, not this server's.

- [x] **Verified the deployment on a real daemon.** This carried the honest caveat for a long time
      that the Dockerfile and the compose files had been written and reviewed but never executed —
      there was no Docker daemon in the environment they were authored in. The CI `deploy` job has
      now run, and passed. What it actually proves, in one pass on a real daemon:
      the image builds; MinIO and the app both come up healthy; `/api/health` reports `ready`,
      `storage: s3` and `mail: off`; the owner account provisioned from the environment can sign in
      and owns the workspace it names; a file uploaded through the API round-trips **and its bytes
      are listed in the MinIO bucket** rather than sitting on the app's disk; a test mail is refused
      with 400 while no relay is configured; a restart leaves exactly one user, so provisioning is
      idempotent; `kolibri doctor` finds nothing broken; a backup is taken, verified and *restored*
      inside the container, with a sign-in afterwards as the proof the account survived the round
      trip; the dev overlay reports `mail: test-inbox` and a message reaches Mailpit; and the lite
      variant comes up with `storage: disk`.
- [x] **Coolify deploys, from the compose file.** This carried the caveat that
      `docker-compose.coolify.yml` was written against Coolify's documented behaviour — no
      `container_name`, `expose` instead of `ports`, the `SERVICE_FQDN_*` / `SERVICE_PASSWORD_*`
      magic variables — and had never met a real Coolify instance, with the magic-variable
      substitution named as the part most likely to need a tweak. The maintainer has now deployed it
      on their own instance through the Docker Compose build pack and reports it working. That is
      somebody else's run rather than a job in this repository, so it is written down as what it is:
      confirmed in the field, not covered by CI. Nothing here can regression-test it — CI has no
      Coolify — so a future change to the compose file is still worth deploying once by hand.
- [x] **Rehearsed the restore.** `kolibri backup` takes the copy through `VACUUM INTO` — the only
      way to copy a live SQLite database that is consistent by construction — and puts the uploads
      and a manifest beside it. `verify` opens the copy and asks SQLite whether it is intact before
      anything is replaced; `restore` moves the existing database aside rather than deleting it and
      drops the stale `-wal`. `test/maintenance.test.ts` backs one instance up, restores it into an
      empty one *in a separate process*, and asks that instance what it holds. The CI `deploy` job
      does the same against the real image on a real volume.
- [x] **`kolibri doctor` and the rest of the maintenance commands.** Integrity check, foreign-key
      check, search-index drift in *both* directions, free space, write-ahead log size, expired rows,
      and whether every stored file's bytes are still readable. `--fix` rebuilds the index, prunes
      and compacts, then re-checks so what it prints is the state afterwards. `--json` for
      monitoring, which exits non-zero only on a damaged database or missing bytes — a warning is a
      thing to do on a Tuesday. Also `reindex`, `vacuum`, `backup`, `verify`, `restore` and
      `files move`. See the maintenance section of [`docs/deployment.md`](docs/deployment.md).

### Correctness

- [x] **Replaced the pull-pagination heuristic.** The server returns `hasMore`, which it knows for
      certain because it asks for one row more than a page. The client no longer guesses from
      "was any page exactly full", which was right until a workspace had exactly one page of
      changes. Covered by a test that actually creates 2 025 rows.
- [x] **Guest role in the UI.** One `useCanWrite()` hook rather than `role !== 'guest'` repeated in
      thirteen components; the write affordances a guest cannot use are not shown.
- [x] **Client-side tests.** `packages/web/test` runs the *real* store, outbox and sync engine
      under Node against the *real* server, with a shim for the four browser things they touch and a
      network that can be switched off mid-test. It proves what a server test cannot: a change typed
      offline is visible immediately, survives in IndexedDB, arrives when the network returns, and
      merges per field with an edit somebody else made meanwhile. A reload is modelled honestly — a
      second copy of the sync module over the same IndexedDB — and the queued change is still there.
- [ ] **Every image on a shared page is broken for the visitor it was shared with.** Found while
      checking the blast radius of the page-attachment fix above, and it is not that fix: the share
      route renders markdown without rewriting file URLs, so the page comes out with
      `<img src="/files/<hash>/<name>">` — and that route begins with `requireAuth`. Measured
      against a seeded instance: the shared page answers **200** to an anonymous visitor, every
      image inside it answers **401**, and the same URL answers 200 with a session. So a share link
      shows the text and a column of broken images, which is the one thing a share link exists to
      avoid. The 401 rather than a 403 is what proves it is older than the visibility rule — it
      fails before `canSeeFile` is ever asked.
      This is the same root cause as the packaged app's uploads, and the three ways out are already
      written up for that case in [`docs/mobile.md`](docs/mobile.md#the-open-question-uploaded-files-do-not-load).
      The share is the better place to solve it first, because a share already *is* a capability
      token: the right shape is almost certainly a file URL scoped to the share rather than to the
      session, which is the one option that does not put a session token in somebody's DOM.
- [x] **Every pre-signed download was refused.** `presignGet` signed its query in the form
      encoding, a space as `+`, where SigV4 wants `%20` — and a download link always has a space in
      it, in `; filename="…"`. Measured against MinIO `RELEASE.2026-09-22`, the build the compose
      stack pulls today: every link with a file name answered **403** `SignatureDoesNotMatch`, the
      same object without one **200**. Nothing noticed because the fake store in `storage.test.ts`
      served a pre-signed URL once it looked well formed, and the compose files set
      `KOLIBRI_S3_PRESIGN=false`; the application's own default is on, so an instance pointed at a
      bucket by hand with nothing said about pre-signing got it — and, against MinIO, downloads
      that did not work. The link is now signed and sent in RFC 3986,
      and the fake checks it the way a store does — stricter than MinIO, reading a `+` as a plus,
      because a link signed right but *sent* in the form encoding passes MinIO and is exactly what
      a store reading RFC 3986 would refuse. Not measured against AWS, R2 or Ceph.
- [x] **A file whose name leaves Latin-1 could not be downloaded.** Found while measuring the
      entry above, and not that bug. Every download wrote the name into `Content-Disposition` as it
      was, and Node refuses any character above U+00FF in a header — so a file called
      `Angebot – Firma.pdf` uploaded with a 200 and downloaded with a **500** (`ERR_INVALID_CHAR`),
      and a mail attachment called that, the least predictable name this product serves, could not
      be downloaded at all. Measured through both real routes: `Müller.pdf` went through;
      `Angebot – Firma.pdf`, `日本語.pdf`, `报价单.pdf` and `Plan 🚀.pdf` did not. Now one function in
      `kernel/files/mime.ts` writes the header for every download — files, mail attachments, the
      object store's pre-signed link, exports, backups, the calendar feed — as RFC 6266's pair: an
      ASCII stand-in in `filename`, the name itself in `filename*` (RFC 8187). Measured in
      Chromium 141, through the app from disk and through the redirect to MinIO: all five names
      tried are saved as themselves, where three of them had been a 500. One trap on the way: in a
      container with no locale, Chromium saves every name that is not ASCII as `download` — that
      is the missing `LANG`, not the header. Not measured in Firefox or Safari.

---

## P2 — the obvious next features

- [x] **OAuth for Gmail and Microsoft mailboxes.** Built. `AUTHENTICATE XOAUTH2` in the IMAP
      client, the authorization-code flow with PKCE S256 in `adapters/oauth`, and the token
      lifecycle in `modules/mail/oauth.ts` behind a port — so the capability decides when a token
      is stale and the adapter is the only thing that talks to `oauth2.googleapis.com`.
      The refresh token is stored where the password was, in the same sealed column, because to
      everything that touches that row they are the same thing; `kind` tells them apart at the two
      places it matters. The access token is cached against its expiry rather than fetched per
      poll — a token endpoint hit every five minutes per mailbox is a rate limit somebody meets on
      a bad day, and nothing about a working mailbox would show it.
      Two provider quirks turned out to be load-bearing and neither is in a specification: Google
      issues a refresh token **once**, only with `access_type=offline` *and* `prompt=consent`, so a
      reconnect without the second returns an access token and nothing to renew with and the
      mailbox stops working in an hour; Microsoft needs `offline_access` spelled out beside the
      IMAP scope, and a registration missing `IMAP.AccessAsUser.All` fails at consent. Both are in
      `docs/mail.md`. Still to do if anyone needs it: nothing, unless a third provider appears —
      it is a `MailAuthProvider` and the port is the whole of what one has to fill.
- [x] **Mail is in the global search box.** `kernel/search` declares `registerCorpus` and
      `capability/mail` fills it, which is the arrangement the entry asked for: the kernel still
      does not know that a mailbox exists, and the visibility stays in one place because the corpus
      resolves the readable mailboxes exactly as every other reader does. A restricted inbox is not
      findable from the box by somebody not on its list.
      What had to be decided along the way: two `bm25` rankings from two FTS tables cannot be
      compared — the score depends on the table's own document count and average length — so
      sorting the concatenation would look principled and be arbitrary, and the arbitrariness would
      land as "mail always wins" or "mail never appears" depending on which corpus was larger. The
      merge is by **position within each corpus** instead: every corpus's best hit, then every
      corpus's second. It claims only what is true, and it has the property the flat list needs,
      which is that one mail matching a word nothing else matches is near the top rather than off
      the end.
      Not passed through: the mail dialect. `von:stripe seit:2024` is the Mail screen's language and
      the box over everything already has one of its own — two query languages in one field is a
      field nobody can predict.
- [x] **A mailbox is polled, not pushed — and that stays the answer.** Not built, decided. IDLE
      would deliver mail the second it arrives and needs a connection held open per mailbox, which
      is the thing a self-hosted instance behind NAT with a laptop lid cannot do; the reasoning is
      in [`docs/mail.md`](docs/mail.md) and it has not changed.
      What *did* change is where the mitigation the entry already named is reachable from. "Sync
      now" was a button on a settings screen, which is the wrong place for the case that actually
      bites — somebody asking an assistant "is the invoice there yet". So there is a `sync_mailbox`
      tool: it polls one mailbox on demand and reports what that brought in, and it takes a write
      scope even though nothing anywhere is written, because it makes this instance open a
      connection to somebody else's server and a read-only token should not be able to do that at
      will.

- [x] **Saved views UI.** Save the current filter set under a name, from a project or from My work,
      shared with the team by default. A dot marks a view you have changed since saving. One view can
      be pinned as what a project *opens* on — stored on the project rather than as a flag on the
      view, so two people pinning two different ones merge into one answer instead of two rows both
      claiming to be the default; a device that has chosen for itself keeps its choice, because a
      setting that overruled somebody every morning is one that fights its users. And a dozen icons,
      typed against the icon set so a shape that does not exist is a compile error rather than a row
      of three quiet dots.
- [x] **@mentions in comments and descriptions**, with notifications. Handles resolve by first
      name, display name or email address.
- [x] **Email notifications** — batched per person, per-user preferences, signed one-click
      unsubscribe, queued with retry. Invites are delivered by mail when a relay is configured.
      See [`docs/notifications.md`](docs/notifications.md).
- [x] **Page comments.** A thread under every page, the same component the task detail uses.
      Its audience is whoever wrote the page and whoever has already spoken on it — a page has no
      assignees, and notifying everyone who *can* see it would teach people to ignore the bell.
- [x] **@mentions inside page bodies.** Only newly added handles notify, because a page autosaves
      while you type and being pinged once a second for the same name is worse than not at all.
- [x] **Inline comments.** Select a passage on a page and comment on that passage. The anchor is a
      quote with its surroundings rather than an offset, because an offset is wrong the moment
      somebody types a word above it: found again by an exact match, then by whichever copy's
      neighbours match best, and otherwise not at all — a comment silently re-attached to the wrong
      sentence is worse than one that says the sentence it was about is gone. Anchored passages are
      underlined in the page and painted onto the rendering after the fact, because a highlight is a
      view of a comment rather than part of the document.
- [x] **A comment can be rewritten by whoever left it**, and says that it was. `edited_at` is the
      server's, stamped when the body changes — `updated_at` cannot answer the question, because a
      reaction moves that too. The affordance is the one chat messages have had. What was missing
      was every rule behind it, and those are the entry:
      **A comment's body had no rule on it at all**, so `PATCH /api/comments/<id>` rewrote a
      colleague's sentence under the colleague's name and `DELETE` removed it, for any member who
      could see the task. No screen offered either — the pencil was only ever drawn for the author —
      which is what kept it open: invisible from every screen, reachable from every client.
      **A reaction stays allowed, and is the reason the carve-out needed checking.** Your own name
      in a list beside somebody's words is not a change to them, and comments were the half of that
      pair whose map nobody reconciled: a doctored one could clear everybody else's reactions off a
      comment while the identical write was refused on a message.
      **A note left through a public share link is nobody's to rewrite.** It has no account behind
      it, so "only the author" names nobody — and the answer is not "then anybody". An admin or
      owner, who can also revoke the link, may delete it; no one may rewrite it.
      **`edited_at` was the client's to claim, on comments and messages both.** The docblock in
      `chat.ts` had said "stamped here rather than trusted" since messages became editable; the
      column sat in the entity's `fields`, which is last-writer-wins, so the stamp was applied *in
      addition to* whatever arrived. A `PATCH` carrying nothing but `edited_at` marked a message
      nobody had touched, and one carrying a date in the past buried a real edit. `serverOnly` on
      both now, which is the line the docblocks had always described.
      **A refused `anchor` went back as its stored string**, where an object is declared. `forced`
      is applied straight into the pushing client's own row, so `entry.anchor?.quote` became
      undefined and the quoted passage vanished from the comment until the next full pull.
      Those last two are why the rules are one function and not two copies. The comment rules began
      as a copy of the message rules: the `edited_at` hole was in both halves, the `anchor` one in
      the half with no counterpart, and no check here could see either. `settleAuthored` in
      `write-path/repo.ts` carries the stamp, the reconcile and the fixed-field loop;
      `reconcileReactions` is in `shared/modules/work/reactions.ts`. Each module supplies only the
      list of columns an edit may not touch. `comment-edit.test.ts` asks all of it through the doors
      that were wrong — REST and the sync push — rather than through the functions.
- [x] **What a wiki needs beyond its tree: types, named versions, replaced pages, series.** Measured
      on the first real instance before any of it, through MCP: 56 of 77 pages drawn at the top level,
      57 of them on the column's default sort key, nine titles carrying a version or a state
      (`V5`, `v3 final`, `Arbeitsversion 2`), twenty-one carrying a date in seven formats, eight
      meeting notes in three places under six naming patterns, and a page called "Aufräumliste" that
      kept by hand a table of which page was current on each subject. Each of these is now a field:
      **a page type** (`page_types`, one per page, seeded and backfilled once), **a named version**
      (`page_versions.name`, never folded into the next edit and never dropped from the list; any two
      can be compared), **the version "Final" was said about** (`settled_version_id`, cut when a page
      reaches a final rung, and `settled_drift`, which the page draws as "edited since"), **a fourth
      rung kind, `superseded`, with `superseded_by`** (a notice with a link, faint in the tree, kept
      from the support assistant, said on a share link), **a series** (dated entries in one format;
      filed minutes go under one series per meeting, found through where its earlier minutes went),
      **a label's scope** (`applies_to`: a page is offered the workspace's labels and its own
      project's rather than eight `Bug`s), and **reference pages** pinned above the recent ones. The
      index groups by project — keeping each branch whole — by type or by status, and every filter
      now keeps the path to its matches.
      **Five of the findings were bugs, not missing features.** `create_page` stored `parent` as it
      arrived, so a title became a `parent_id`; every page created over MCP, filed as minutes or
      posted to REST got the key `V`, so ties were drawn in whatever order a device's store held
      them and a drop between two tied pages landed after all of them (`comparePages` breaks ties
      everywhere now, the write path gives every new page a key after its siblings, and `untie`
      spreads old ties once at start without touching `updated_at`); the index's label filter
      offered only workspace-wide labels while a page's menu offered every label; the label and
      status filters drew matching sub-pages as chapters of their own; a project's Pages tab was a
      flat list with its templates in it; and `list_pages` reported no status for the pages every
      screen called the draft. Independent reviews then found more before this was pushed, in two
      rounds, among them a read-only token that could restore a version (older than this work),
      backfills that came back after the trash was emptied, minutes filed under a private series
      becoming private to the filer, and a workspace import that dropped the type of every page
      inside a project. `page-organise.test.ts` asks each through the door it was found at.
      **Still open.** Pages that were already on a final rung before the upgrade have no settled
      version and never report drift until they are set to final again. A workspace transfer maps
      page types by name; page *statuses* still arrive as the draft, as they did before. The
      one-time untie writes with the server's clock, so a drag of a tied page queued offline before
      the upgrade arrives older than it and is dropped. And nothing moves the existing wiki: the
      version numbers and dates already typed into titles stay there until somebody uses the fields.
- [x] **The wiki can be tidied, and the tree says what it is.** Every finding is something the tree
      used to draw a confident wrong answer about rather than merely stay quiet on: a page whose
      parent was archived, deleted or made a template (it reappears at the top level as though
      somebody put it there); two pages answering to one title (a `[[link]]` resolves to whichever
      was written first, so every link meant for the other lands elsewhere and nothing says so); a
      page started and never filled; a page nothing points at; and one nobody has touched in six
      months, which is often simply true of a finished document and is therefore reported rather
      than acted on. The arithmetic is `web/modules/pages/tidy.ts`, pure and tested without a
      browser like `page-tree.ts` beside it, and the screen is a list with an offer next to it rather
      than a Fix button: a wiki that tidies itself is a wiki that loses a draft.
      **The archive and the trash moved onto that screen.** They answer the same question — what is
      not in the tree, and what of it do I still want — and three screens each answering a third of
      it is how the answer goes stale. The archive view was a second mode of the index; the deleted
      pages were two screens away under another heading, read through `listAll`, the one reader that
      does not filter tombstones out — which is also why that list needs no endpoint.
      **Several pages at once.** Checkboxes, shift-click across the tree in drawing order, and one
      bar: archive, delete, label, assign a project, or move the lot under another page. Sub-pages
      are counted and offered as a *named* action rather than cascaded silently — archiving a parent
      and leaving its children live is how the first finding above gets made.
      **What the tree itself was not saying.** A line per level, because indentation alone is not a
      structure and at the third level a reader counts pixels. A count behind a shut chevron,
      because a page with eleven sub-pages and a page with one looked identical closed. Folds that
      survive navigation and a reload, kept on the device and never synced, for the reason the
      project tree keeps its own: two people fighting over a chevron is what syncing it would mean.
      And a filter that draws each match *with the path to it*, because the answer to "where is the
      leave policy" is the path and not the row.
      **Some of this shipped wrong first, and no check here could see any of it.** The bulk bar
      called a `useMemo` *after* its `if (!selected.length) return null`, so the first tick of a
      checkbox ran one hook more than the render before and React threw the whole screen into the
      error boundary — measured both ways: no bar and **no page rows at all** with the defect, both
      back with it moved. Nothing caught it because no browser script had ever pressed Select; one
      does now. The `detached` finding could never fire for a *deleted* parent, because the screen
      built its comparison list with `list()`, which drops tombstones, while its own copy promised
      "archived, deleted or turned into a template". And a page whose body is one image read as
      "nothing written yet", because `pageExcerpt` extracts text — reported under a bar with Delete
      in it, so a real diagram was one click from being archived as a blank draft.
- [x] **The tree sits beside the page**, from 1400px, remembered per device. `PageOutline` decided
      the other way about an *outline* and the reasoning still holds — a sticky aside that takes
      width from the reading column is a bad trade — so this takes none: the column keeps its 820px
      measure exactly, the aside lives in the gutter a wide screen already wastes, and below that
      width it is not rendered at all.
      **1400 is that promise as a number, and it has to be.** 248px of sidebar + 24 padding + 244
      aside + 28 gap + 820 column + 24 padding is 1388. Written as 1280, the column came out
      **752px** at 1320px — the aside taking 68px off the prose, which is the exact trade the
      paragraph above says it does not make. Moving the 820px measure off the centred box and onto
      the column also left the prose flush against the left edge wherever the aside is absent: 128px
      of dead space at 1220px. Both measured in a browser at ten widths from 1100 to 1920px, where
      the column is 820px at every one. `check:responsive` looks for overflow, not for alignment,
      which is why neither showed up in a check.
- [x] **Page extras that make a wiki a wiki**: labels and filtering by them, watching a page,
      a version *diff*, page templates, the `access` column exposed, and export as a markdown
      bundle (the page and everything under it). PDF is deliberately not built — see below.
- [x] **The four things the schema had already paid for.** Each of these was a column, a table or a
      write path that existed and no screen ever reached, which is the same failure the entry above
      names and the same fix.
      **Archiving a page no longer loses it**: every list in the app filters `!archived`, so the one
      control that could undo it lived on a page you could no longer find — there is an archive view
      on the index now, and the page itself says it is archived. The server's search index kept
      archived rows while the local instant search dropped them, so the same query answered
      differently depending on which half got there first; the index drops them too now, and
      unarchiving puts the row straight back.
      **A page can be moved**: `sort_order` was written once at creation and never again, and
      `parent_id` was only ever set by "add a sub-page", so the tree was in the order things
      happened to be made and a top-level page could never become a child. Drag a page onto another
      to nest it or between two to reorder; the same four moves — up, down, in, out — are in the
      menu, because drag is the one way somebody on a keyboard cannot take. The arithmetic is
      `lib/page-tree.ts`, apart from the store like `family.ts` and for the same reason: the edge
      cases are a page dropped on itself and a page dropped inside its own subtree.
      **A page's history is one list**: `recordActivity` has named `page` alongside `task` since
      pages existed and there was no route to read the rows, so every rename, move, archive and
      visibility change was recorded and invisible. Interleaved with the versions rather than put
      in a second tab — an edit and the rename that came with it are one event to everybody except
      the database. The body is still deliberately not a tracked field: a revision already carries
      the text.
      **Covers exist**: `cover_url` was in the schema, the `Page` type, the synced field list and
      the import rewriter, and nothing set it or drew it.
- [x] **The other half of a wiki: `[[links]]`.** The tree said where a page sat and nothing said
      what it was *about*, so a page could only ever be read downwards. `[[Onboarding]]` resolves
      by title — not by id, because a link somebody types has to be readable in the source and
      survive being pasted into a chat line — and `[[Onboarding|how we start]]` keeps the words the
      author chose about the page rather than a copy of its name. The arithmetic is
      `shared/modules/pages/links.ts`, pure and apart from the store like `page-tree.ts`: parsing,
      resolving, the graph both ways, and the rewrite a rename needs.
      **A link to a page nobody has written is the point, not a bug.** It renders faintly with a
      `+` and following it creates that page, titled what was typed — which is how a wiki gets
      written: while somebody is saying what is missing, rather than later from a blank New page
      button. `/pages/new?title=…` is a real route so the link is a real link, middle-clickable and
      honest in the address bar, and it resolves once more before creating: between the render that
      drew the link and the click that followed it, somebody else's page may have arrived over sync.
      The index lists those titles with how many pages want each.
      **Backlinks are quoted, not counted.** A list of titles answers "who links here" and leaves
      the reader with "why?"; the sentence the link sits in is the cheapest honest answer, and it
      costs one paragraph slice. Computed on the client from the synced cache, because every page a
      person may read is already there — so it answers on a train, and the visibility rule stays in
      the one place that owns it. MCP answers the same three questions server-side for an assistant
      reading a wiki one page at a time, filtered by the clause `list_pages` already had.
      **A rename carries the links with it.** A wiki where renaming breaks every link to a page is
      a wiki where people stop renaming, and then stop linking. Every other page whose `[[…]]`
      resolved here is rewritten, the alias is kept, and the app says how many pages moved — every
      one of them keeps its previous revision, so the undo already exists and a confirmation dialog
      in front of a correct default would only teach people to dismiss it. The page being renamed
      is deliberately not touched: its body is a CRDT under an open editor, and a content-only
      write replaces a CRDT from text, which is the right reading everywhere except under
      somebody's cursor. A title containing `[`, `]` or `|` cannot be written inside a link, so the
      rename happens and the links are left alone, and it says so rather than writing broken ones.
      **A shared page resolves a link only where the reader can follow it.** A share carries the
      page and its children, so a `[[…]]` naming one of those becomes an anchor into the same
      document; everything else stays as the author typed it. The same rule `keys` already
      followed: a dead-end dressed as a link is worse than visible syntax.
      **The rename moved into the write path.** It began on the client, which left a plain
      `PATCH /api/pages/:id` renaming a page and breaking every link to it — the invariant held for
      the screen that happened to implement it and nowhere else. It is `followRename` in the page
      rules now, so the interface, MCP, curl and whatever writes next all get it. Two details are
      load-bearing. It writes a **CRDT edit** rather than `content`: a content write rebuilds the
      body from text, so renaming a page while a colleague was mid-paragraph in a page linking to it
      would have replaced their paragraph with this process's copy of it. And it runs in exactly one
      place — the client counts what will move, to say so, and writes nothing, because two
      independent edits deleting the same span and inserting the same words merge into the words
      twice. The cost is named rather than hidden: rename a page with no connection and the links to
      it read as unwritten on that device until the rewrite comes back down the sync.
      **Sections, and an outline.** `[[Page#Heading]]` needed ids on headings, so headings have
      them — slugged by `headingSlug`, numbered from the second when two sections share a name, and
      only where the caller asks, because a hundred chat messages in a scroller would be a hundred
      `#notes` competing for one fragment. A leading `#` means a section of the page it is written
      on, which is Obsidian's reading; the cost is that a page literally called `#done` cannot be
      linked to by that name, and that is the cheaper of the two losses. The outline beside a long
      page reads the same slugs from the same maker — one function, because a slug two callers
      disagree about is a link that goes nowhere and nothing that says so. It is collapsed and above
      the text rather than in a sticky aside: the reading column here is a fixed measure, and
      narrowing the prose to make room for a table of contents is a bad trade on a laptop.
      **`![[Transclusion]]`**, on a line of its own. The cycle it was held back for is prevented
      exactly rather than by a depth counter — a page already open above is drawn as a link with a
      word saying so, where a truncation would look like a bug. The embedded page's checkboxes are
      inert (`toggleTask` counts over the host's source and has never seen that text) and its
      headings carry no ids, which was a real bug for one commit: they took numbers from the host's
      slug maker, so a page embedding another and then writing its own `## Notes` got `h-notes-2`
      for a section its own outline called `h-notes`.
      **A graph view, earning its place on the second colour.** It was left out as the feature
      everybody demos and nobody navigates by, and that is still true of the first colour. What
      makes it worth a screen is the hollow node: a title somebody linked to and nobody has written,
      so the picture says where the holes are — which the tree and the backlink list genuinely
      cannot at a glance. Only pages a link touches are in it; the rest are dots the tree already
      lists. The layout is a spring simulation in `page-graph.ts` with no library and no randomness:
      positions are seeded from the node's own id, so the same wiki draws the same picture and a
      test can assert about it. Its work is budgeted as `nodes² × rounds`, and the budget is on the
      time rather than on how many pages somebody is allowed to have.
      **The trail is also the way out.** It started at the outermost *page*, which left a top-level
      page with no crumbs at all and every page with no route back to the wiki except the sidebar —
      on a phone, opening the menu to leave a document. A breadcrumb that stops before the section
      it is in is missing its first crumb, so *Pages* is always the first one and the trail is
      always drawn, editing included. One affordance rather than two: a back arrow in the header
      would do the same job and say nothing, where this also answers "where am I". A page that is
      gone has no trail to carry it, having no page, so that screen offers the way back as a button
      instead — it used to be a dead end reachable from any stale bookmark.
      **Six screens had the same hole, so it was one missing piece of furniture.**
      A project, a cycle, a milestone, a KPI, a budget and a page can each be opened from a link, a
      search result or a bookmark, and not one of them said where it sat or offered a way back to
      its list — the only route out was the sidebar, which on a phone means opening the menu to
      leave a document. `Trail` is in the design system now and all six render it: a project shows
      the projects it is nested under, a cycle and a milestone show the project *and the tab* they
      came from (`?tab=cycles`, which is the address the tab strip already writes), and a KPI or a
      budget shows its list. A cycle several projects run has no single project to go back to — the
      same fact both screens already state about scoping a view — so those get the project list
      rather than one project picked and called the parent.
      Deliberately a trail and not a back arrow: an arrow does one job and says nothing, where this
      does the same job and answers "where am I". It sits above the tab strip on the screens that
      have one, because the tabs are places *inside* the thing and the trail is the way out of it.
      **And every "it is gone" screen was a dead end.** An emoji, a sentence, nothing to press —
      reachable from any stale bookmark. Two of them, the cycle and the milestone, rendered no
      `Header` at all, so the screen lost the app's chrome along with its way out. All six carry
      the trail and a button now.
      The fix is held in place rather than promised: `reachable.test.ts` has asked "can a phone get
      there?" since chat shipped desktop-only, and it asks the mirror question too now — every
      `/x/:id` route the router registers either renders a `Trail` or is named with the way it is
      left, and every empty screen for a missing thing carries an action. Proven to bite by taking
      the trail off the KPI screen and watching it fail.
      **The icon field was a text box, which is three bugs.** A project, a page and a task template
      each had an `Input maxLength={4}`, so the icon could be an emoji from this year that a
      colleague's older laptop draws as an empty rectangle; a ZWJ sequence like 👨‍💻, which a system
      that does not know the combination draws as *two or three* emoji side by side and which
      therefore makes the row wider than its column; or the letter `P`, because a text box takes
      text. None of the three is visible to the person who chose it, and the icon exists precisely
      to be recognised by everybody else at a glance.
      So there is one set and one picker. `emoji-set.ts` holds about sixty emoji drawn only from
      code point ranges that shipped with Unicode 6.0 (2010) — the run iOS 5, Android 4.1 and
      Windows 8 all carry — and `emoji.test.ts` holds the mechanical half of that: nothing joined,
      nothing skin-toned, no flags, one glyph wide, inside the ranges. The ranges stop short of the
      end of the blocks they sit in, because the tail of Miscellaneous Symbols and Pictographs
      (🖥 🗂 and the rest of the Webdings imports) is Unicode 7.0.
      **What is already stored is never overruled.** An icon typed into the old box, or set by an
      import or an assistant over MCP, is shown as it is and offered back as the first cell. That
      rule was wrong once and the browser found it: it asked "is this portable" when the question
      is "do I offer this", so 🌐 and 🚨 — both perfectly old, both used by the seed, neither in the
      list — came out with a trigger showing one thing, nothing marked in the grid, and no way back
      once anything else was pressed.
      The set is not enforced on the way in. MCP, the REST API and an import may still write any
      string, deliberately: refusing an icon would fail an import over a decoration, and the field
      has always been a string. The picker is what the interface writes, which is what the
      complaint was about.
      **Still not built: a link table.** Not an omission but the design — a link lives in the text
      that spells it, and a row saying the same thing is a second thing to keep true, one that goes
      stale the first time a body is written by a path that forgot about it. The graph is built from
      the text on demand instead, which is cheap because the text is already in hand on both sides:
      the client syncs every page it may read, and the server holds them in one table.
- [x] **One dialect, written down.** Every box in the app that takes more than a line — page
      bodies, task descriptions, comments, chat, module descriptions, what a rule writes — goes
      through one renderer, and what it accepts had never been stated anywhere but the source.
      `docs/markdown.md` states it: the syntax, the four Kolibri additions (`WEB-42`, `#WEB`, tags,
      `@handles`), where a checkbox can be ticked in place and where it cannot, what the editor does
      to the text while you type, and the list of things that are *deliberately* absent with the
      reason for each. Writing it down found one thing that did not work: the optional `"title"`
      after a URL was matched with a literal quote against a string that had already been
      HTML-escaped, so a link or an image carrying one did not lose its title — it stopped being a
      link and came out as its own source text. Nobody had written one, which is why nothing caught
      it. `markdown-dialect.test.ts` now pins the claims the document makes that nothing else did:
      the URL allowlist, the escape-first guarantee, and the omissions — a decision nothing fails
      over is a decision that gets undone by accident.
- [x] **The three descriptions that were not markdown, and the one with no editor.** A project's
      description and a cycle's goal were plain text in an ordinary textarea while everything else
      in the app took markdown; a module's description was already *rendered* as markdown and had
      no editor anywhere, so it could only be set through the API, an import or an assistant. All
      four now use the same editor and the same renderer. The rule where they disagree is
      **rendered where there is room, stripped where there is not**: a project's description is a
      document at the top of its own screen and one `excerpt()`-ed line in the card and in a search
      snippet, because a heading dropped into a truncated row breaks the row rather than saying
      anything. It is not drawn above a *board*, which is sized as the whole rest of the window —
      a board is the screen it is on. `excerpt` had no test in spite of deciding what three lists
      show; it has one now.
- [x] **A page's `access` column was enforced everywhere except plain REST.** Sync applies it,
      `list_pages` and `get_page` apply it; `GET /api/pages/:id` applied only the project rule, and
      the version routes applied neither. So a workspace member holding a page id could read a
      colleague's private page — and `/versions/:versionId`, which hands back the full text of every
      revision it ever had, was the better of the two ways in. The guard is shaped like `guardChat`
      and called beside it on the generic read, patch and delete, so the next route that needs it
      has it.
- [x] **Printing, which is how a PDF is made.** Deliberately the browser's own print path rather
      than a renderer on the server: a PDF engine is a large dependency, a font problem and a
      security surface, and every browser already has one that honours the reader's paper size.
      What Kolibri supplies is a document worth printing — the page and its whole tree, rendered,
      with the app's furniture gone and page breaks that do not split a heading off its paragraph.
      Shared links print the same way.
- [x] **Work item types.** Every project starts with Task, Bug and Feature and can edit the list;
      a task carries one, and views group and filter by it. Deliberately *not* type-dependent
      fields: a form that changes per type is custom fields, which is the next entry.
- [x] **Custom fields, including the type-dependent ones.** Nine kinds (text, long text, number,
      one-of, several-of, date, yes/no, link, person), edited in project settings, shown on a task,
      offered as a table column, readable and writable over MCP by name. A field can name the work
      item types it applies to, which is what OpenProject means by a type-dependent field: a Bug
      asks for steps to reproduce, a Feature does not. An answer is a row of its own with an id
      derived from the task and the field, so two people filling in two different fields merge and
      two devices answering the same one converge. `required` is a prompt rather than a gate — a
      task can arrive from a rule, the API or a phone that was offline, and a form that refuses to
      save teaches people to type a full stop. Views filter and group by one: several answers on a
      field are an OR and two fields an AND, a several-of answer counts in every group it names, and
      a field with no list of options is asked the only two questions it has — is there an answer,
      and is there not, which is how you find the bugs missing their steps to reproduce. Dropping a
      card into a column on a board grouped by a field writes the answer, adding to a several-of
      rather than replacing it for the same reason a rule appends a label.
- [x] **CSV import.** Column mapping guessed from the header names in both languages and in Jira /
      Plane / OpenProject's words, a dry run that writes nothing, and a report that names the
      spreadsheet row of everything it could not read. Semicolon files from a German Excel included.
      See [`docs/import.md`](docs/import.md).
- [x] **The parts CSV could not carry.** A `Parent`, `Blocks` or `Blocked by` column is resolved on
      a second pass, once every row exists — by key where the file has one, by title otherwise.
      Anything naming a task that is not in the file is reported rather than guessed at: a parent
      link to the wrong task is harder to notice than a missing one. Comments still need the JSON
      format, below.
- [x] **Outgoing webhooks** — the generic answer, rather than one integration per service. Signed
      with HMAC-SHA256 so a receiver can tell the call came from this instance, fire-and-forget with
      a five-second timeout so no write ever waits on somebody else's endpoint. The address is sent
      to admins; every other member is shown its host.
      Every call out is a row in `webhook_deliveries`: five attempts over about half an hour when
      the far end has a bad moment, given up on at once when the request itself is the problem, and
      readable afterwards under the hook — which task, how it ended and why not — with a *Send
      again* beside each one. One that is still waiting is never cleared away. Receivers get
      `x-kolibri-delivery`, stable across the attempts of one delivery, which is what makes
      retrying safe for them to act on.
      Fourteen events rather than five, listed once in `@kolibri/shared` and read from there by both
      the server and the screen. `task.moved` carries the state a task *left* — the archetypal
      workflow trigger, and the one thing polling cannot reconstruct — and fires alongside
      `task.updated`/`task.completed` rather than instead of them, so a hook written before it
      existed does not go quiet. Pages, cycles, modules, logged time and public-form intakes are
      events too, because those are what a report outside this app is usually about. And every moment
      of another area a rule can wait for: an incident, a support chat, a KPI, a budget, a mail, a
      page's status, a decision.
- [ ] **What still goes out through no event.** Each for a reason, and each open to a workflow over
      the API. A **chat message** is said among people who are in the room, and a hook has no seat in
      it; somebody who wants a channel elsewhere wants a bridge, which is another feature. A
      **meeting** changes with every line somebody types into its agenda, and what comes out of one
      is tasks and a page, which are events. A **product** moving on the roadmap tells its watchers,
      and nobody has asked for it outside. **Vendors, components, rates, secrets** and who is in the
      workspace are read when they are needed; a call for each would say to another server what the
      company runs on, and who works there. A single **vote** and a KPI's **reading** are steps
      towards something that is one.
- [x] **Named integrations, both directions.** Outgoing: a hook can send Slack/Mattermost or
      Discord's shape instead of the signed Kolibri envelope — the transport is unchanged and only
      the body differs, which is the whole of what a named integration needs to be. Incoming: a hook
      can be given a URL to *receive* on, and a commit message naming a task gets commented on it —
      `fixes SRV-12` moves it to Done once it is on the default branch, and the trail, the people on
      the task, the rules and the outgoing hooks hear about it like about any other change. Reads GitHub and GitLab push payloads, and anything sending
      the same three fields. Any other call can set off a rule built by pointing at the fields of the
      last one that came, and every call is listed on the hook's card with what each rule made of it.
      What nothing waits for is still accepted, because
      answering with an error trains people to turn the integration off.
      Which is also the whole of the n8n story: a webhook out, a token in, and MCP for the reports
      that would otherwise be a page of list-and-join nodes. Written down in
      [`docs/n8n.md`](docs/n8n.md). A published `n8n-nodes-kolibri` with a trigger node would save
      somebody pasting a URL; it is not what was missing.
- [x] **Analytics.** Project → Insights: open/finished counts, median cycle time, time logged,
      throughput per week, a burn-up over the active cycle, and breakdowns by kind and by person.
      Computed from the local mirror, so it works offline. See [`docs/insights.md`](docs/insights.md).
- [x] **The portfolio.** One screen for every project at once: a roadmap laying each project out
      from its start to its target date with progress inside the bar and today drawn through all of
      them, the counts added up across projects, open work per project, and a table of where
      everything stands. Computed from the local mirror like the per-project insights, so it works
      offline. A project past its target with work still open says *late* in words as well as in
      colour, on a phone too.
- [x] **Mention autocomplete in the editor.** Typing `@` offers the workspace members; arrows and
      Enter or Tab pick one.
- [x] **Scheduled digests** — off, daily or weekly, on top of the batching window. Mentions and
      assignments still arrive on their own; a digest that swallows those is one people turn off.
- [x] **Due-date reminders.** Swept hourly, once per task per due date — moving a deadline earns a
      new reminder, missing one does not earn a daily repeat of the same sentence.
- [x] **Task templates and automation rules.** Templates with a checklist that becomes sub-tasks,
      usable by hand, from the quick-add sheet and over MCP; rules that file one when a task enters
      a state or is created, with recipients as selectors rather than names.
      See [`docs/automation.md`](docs/automation.md).
- [x] **A second rule action: change the task it watched.** Deliberately narrow at first, the
      priority only. Moving a task used to be refused, because a rule that moves a task can trigger
      a rule that moves it back, and two rules editing one row is a merge problem rather than a
      feature flag. What changed is the engine and not the argument: everything one write sets off
      is one chain now, in which a rule runs once per task and a task changes its column once, and
      the first rule in the list is the one that does. See *Why rules may move tasks* in
      [`docs/automation.md`](docs/automation.md).
- [x] **Rule actions beyond the priority.** A rule can now add a label, assign somebody, and set a
      due date a number of days out. Two of those are not fields: adding a label is an *append*,
      because replacing the list would quietly strip what somebody had put there, and "due in three
      days" is a calculation against the day the rule ran. Still never the state, until the entry
      below.
- [x] **Rules as one definition, and buttons.** When, only if, then: several steps in order, the
      task list's own filters as conditions, triggers for being assigned, sent back, unblocked,
      waiting too long and touched by nobody, and steps that move a task on or to another project.
      The same definition with a press in front of it is a button, which a workspace builds itself.
      Each rule runs in a savepoint, a chain of them is bounded, and every version of a rule is kept.
- [x] **Assistants draft rules.** Tools over MCP to read them, learn what can be said, draft,
      try on a task, change, press a button. What is not there is deliberate: none of them switches
      a rule on. A person does, and the list says which rules are waiting for one.
- [x] **Labels once, the review rule once.** Every project used to bring its own four labels and its
      own copy of the review rule, so ten projects had ten `Bug`s and ten rules saying one thing. The
      workspace settings merge labels of the same name into one for everybody — in tasks, pages, views,
      templates and rules, without telling anybody, and with a way back for a month — and a new project
      no longer brings a label the workspace has. The rules screen offers administrators to replace
      rules that say the same with one. New workspaces start with one.
- [x] **A copy keeps its rules.** Copying a project, or reading one from a file, rewrites every column,
      label, template and project a rule, button or saved view names. What has no counterpart arrives
      switched off and is listed. Deleting a column, a label or a template names the rules that use it
      and offers another one instead.
- [x] **Scheduled triggers.** Near or past the due date, too long in one column, touched by nobody,
      swept once an hour by `modules/automation/scheduler.ts`. What was handled is marked per task and
      date, so a restart does not re-fire it and a deadline that moves is a new one. It used to be one
      mark per rule and day, and one task that failed had its neighbours filed again every hour.
- [x] **Rules that watch a page edit or a comment.** Both fire against the task or page they hang
      off; previously only a task changing state could trigger one.
- [x] **Bulk actions in the list and table views.** Tick a row, shift-click for a range, long press
      on a touch screen; then state, labels, cycle, priority, assignee, archive or delete for all of
      them. When the selection spans several projects, columns, labels and cycles are matched by
      name, and one that only some of them have says how many tasks it is for. Written locally like every other change, so it works offline —
      `POST /tasks/bulk` stays for API and MCP callers, who have no outbox. Every one of them has an
      Undo that puts back what each task had, and assigning says whether it adds a person or
      replaces everybody.
- [x] **Trash and archive browser, and the end of the trash.** Settings → Data lists what was
      deleted or archived, with a way back. The browser needed no new endpoint: a delete keeps the
      row and syncs it as a tombstone — that is how two devices agree it is gone — so the data was
      already on the device and simply had no screen asking for it. Admins can now end that:
      **emptying the trash** removes the rows, the uploaded bytes nothing else still points at, and
      the audit entries that quoted the deleted thing by name — a button whose promise is "gone"
      cannot leave the last copy of a title in a list an admin can read. It cannot simply drop the
      rows, because the tombstone *is* the deletion: every device holding one would keep showing the
      thing in its own trash with a button offering to put it back. So a purge leaves a marker in
      each row's place, which syncs like anything else and tells every device to forget the same
      things. `KOLIBRI_TRASH_DAYS` does it on a clock, and is **off** by default — a retention
      policy is a decision about somebody else's data, not one this project gets to make quietly.
- [x] **Avatar upload.** In the profile, downscaled in the browser like any other image.
- [x] **Precise drop position on the board.** A line shows the gap the card will land in, and it
      lands there. It used to append to the end of the target
      column. Fractional indexing already supports inserting between two neighbours — the drop
      handler just needs the index under the cursor.
- [x] **A cycle's scope can be changed after it exists, and the interface says what that costs.**
      The model has carried shared cycles from the start — `project_id` set is one project's own,
      `project_id` null with an empty `projects` is every project, a list is exactly those — and the
      sheet let somebody choose between the three *once*, while making one. After that the toggle
      was gone, on the argument that re-scoping a running cycle can strand work and that doing so
      behind a control which looks like a setting is how data goes missing without anybody
      attributing it to the click.
      **The argument was right about the danger and wrong about the remedy.** It left the interface
      with no way at all to add a project to a fortnight, so the answer to "Mobile is in this sprint
      too" was either an MCP call or deleting the cycle and building it again — and rebuilding it
      strands *everything* in it rather than the part that no longer fits. The remedy is to show the
      cost rather than withhold the control: the sheet now names the tasks that would be left in a
      cycle their project is no longer covered by, by identifier, **while the scope is being
      chosen**, and asks once more on the way out. Named rather than counted, for the reason
      `update_cycle` names them — "3 tasks" is a number somebody then has to go and find.
      Nothing is moved either way, which is the half worth being explicit about: a task keeps its
      `cycle_id`. Dropping a project out of a cycle is a decision about the cycle; taking somebody's
      task out of a sprint is a different decision and not one to make as a side effect of an edit.
      The confirm says so, and its button says "Save" rather than the default "Delete", because a
      danger button reading "Delete" over a sentence promising nothing is removed is a contradiction
      the reader has to resolve under time pressure.
      **And the write path now normalises what it always claimed to.** `scope.ts` has said since it
      was written that the fourth combination — an owner *and* a list — is never stored, because
      then every reader has to decide which of the two fields wins. That was true of a KPI and a
      budget, whose rules each carried their own letter-for-letter copy of the normalisation, and
      false of a cycle and a milestone, where only MCP did it in its own argument parsing. A `PATCH`
      over REST, a sync push or an import could store the shape the docblock says does not exist.
      One copy now, `settleProjectScope` in the write path, called by all four — which is also why
      the editable toggle is safe to hand to a form.
      **A milestone followed**, and needed one step more. It had no editor at all: the name went in
      a text box, the target date was an input on its card, and the scope was a dropdown beside the
      box that vanished on submit — so there was nowhere for the warning to sit, which is why the
      cycle got this first. It has a sheet now, the cycle's twin, reached from the card's menu.
      The scope control and the warning are **one component**, `ProjectScopeField`, because the
      second copy was about to be written letter for letter: reading the stored pair back as a
      choice, writing the choice back as a pair, and counting what falls outside it are mechanical
      and shared; only the wording differs, so the strings are handed in. A `t()` key built from a
      prefix would be a key no catalogue check can see, which is why they are passed rather than
      composed.
- [x] **And its two controls do something you can see.**
      Both were reported as broken, and both were telling the truth quietly.
      **The weeks.** A window is drawn at 12px a day, so four weeks is 348px of timeline in a box as
      wide as the screen. The lanes stopped where the timeline did: row rules ending in mid-air, the
      today line ending with them, a name clipped at that edge with 604px of nothing past it —
      measured, at 1540px with four weeks; 268px at eight. Changing the weeks moved that edge, which
      is why the control read as *shifting* the view rather than lengthening it. The plot fills the
      box now and the lanes span it. The days stay 12px: what grows is empty timeline, not a
      stretched one, because a bar's length is still the task's length. The width is measured rather
      than computed, since what is left over depends on a sidebar that folds.
      **The comfortable figure.** It only ever tinted a 5px strip, and only on the days actually
      over it — so on a team under the line it changed nothing at all, and the one number beside each
      name was `tasks.length`, the pile in the window, which is the quantity the figure has nothing
      to say about. Somebody typing a 3 and watching a 12 sit there concluded it did nothing. That
      number is the **busiest day** now and answers to the figure: with the seeded workspace's peak
      of 3, a figure of 2 marks two people and a figure of 3 marks none. The window's total moved to
      the title, which is also what keeps this from being said in colour alone.
      Both are held by a browser step that measures rather than looks — the dead space was visible
      to a person and to no check in the repository. Watched to fail on the old build first: *"4
      weeks left 604px of dead space beside the lanes"*.
- [x] **The team planner says what the work is, not just that there is some.**
      A bar in the planner is as long as the task runs. Most tasks have a due date and no start
      date, which is one day, which is 12px — widened to 24 by the floor that keeps it a thumb-sized
      target. Inside those 24px sat a 7px state dot, 14px of padding and 5px of gap, and then the
      title, with nothing left to draw it in: every short task rendered as a pill containing a
      sliver of one letter. On the seeded workspace that was **9 bars of 18**; on a real one, where
      almost nothing carries a start date, it was nearly all of them — a screen of confetti where a
      plan should be.
      The Gantt had already met this and written it down — *"a label inside a bar three days wide is
      a sliver of a letter"* — and solved it by dropping the label, because its own name column
      still says which task each row is. The planner's name column says **who**, not what, so
      dropping the label leaves nothing anywhere. So the name moves *beside* the bar instead, into
      the gap before whatever is next on that row, clipped to that gap so it can never be drawn over
      its neighbour. Where even that will not fit, there is no label and the tooltip is the honest
      answer; the bar carries an `aria-label` either way, because a bar too narrow for its name has
      no text inside it at all and a screen reader would otherwise read a row of "button".
      Deliberately **not** changed: the 24px floor, which is the minimum target size `a11y.mjs`
      checks for, and the rule that a bar's length is the task's length. Widening a one-day bar to
      fit its name would be a chart telling a lie to be readable.
- [x] **A task can be moved to another project from anywhere, and it takes its sub-tasks.**
      The rule for the move has been in `@kolibri/shared` since the board learned to drop a card on
      a project in the sidebar: re-resolve everything scoped to the old project against the new one
      — the column by *meaning* rather than by name, so "In Arbeit" lands in "Doing", except that
      among several columns that mean the same the one by the same name wins, so a review arrives as
      a review, and that a project can name the column its arrivals start in; labels by the word they
      spell, and the whole workspace's as they are; a cycle or module cleared unless it covers the
      destination too — and keep the identifier, because `WEB-3` is an address somebody pasted into a
      commit message.
      **The move says what it did and can be taken back.** The toast names the column and whatever
      had no counterpart there, and Undo writes back what each row held — project, column, labels,
      cycle, module, parent, place in the list and custom-field answers — rather than moving it back,
      which would decide everything a second time. One toast and one Undo for a selection. The pane
      goes on to the next task of the list it was opened from.
      **What was missing was every way in but one.** The move lived on the board card's own menu and
      on an HTML5 drag onto the sidebar, so a task opened from a list, a table, a search hit, the
      calendar, My Work or a pasted link could not leave its project at all, a selection of forty
      could not be refiled in one go, and `update_task` over MCP could change every field of a task
      except the one that decides which board it is on. The sheet has a `ProjectPicker` beside its
      other pickers now, the selection bar has the one menu there that does *not* need the rows to
      share a project — "file all of this over there" means the same thing whatever they start out
      as, and a mixed selection is exactly when somebody is tidying — and `update_task` takes
      `project`, resolving anything else in the same call against the project the task is moving
      *to*, because `{project: "API", state: "Doing"}` means the destination's column.
      **The sub-tasks follow.** They did not, and the result was one job split across two boards:
      the parent on the new one, its children on the old one, each still wearing the old project's
      column and each breadcrumb pointing at a parent that had left. A sub-task is part of the work
      above it rather than a filing of its own. The client walks the sub-tree so the board reacts
      without a round trip, and `followParent` in the work rules does the same for a `PATCH` that
      never came from a screen — each child's write recursing into its own children, terminating on
      "already in the destination", which is what makes a tree that arrived looped from two offline
      devices return rather than hang.
      That walk is why `ancestry`/`descendants`/`wouldLoop` moved down out of the client's design
      system into `@kolibri/shared`: the mutation that needs it sits in a ring the design system
      leans on rather than the other way round, so the choice was a second copy of the walk or one
      copy further down, and `CLAUDE.md` is explicit about which.
      **And a container is refused.** A project with tasks in it has always been refused the
      container flag; nothing stopped the move in the other direction, and a container draws a list
      of projects rather than a board — so the task arrived somewhere with no screen that shows it.
      Through `forced` on the write path, where a batch from a device that has been away must not
      fail; out loud over MCP, where an assistant would read a corrected field as success.
      Deliberately untouched: relations, assignees and the hours already booked against the old
      project. Custom-field answers used to be on that list and are not any more — see the next
      entry.
- [x] **A custom field can be asked in several projects, and a moved task takes its answers
      (KOL-15).** A field was one project's, so two projects asking the same question each typed it
      in, and a task moved between them left its answer behind: still on the row, unread by a screen
      that shows only the current project's fields, which looked exactly like losing it. A field is
      scoped now the way a cycle, a module, a budget and a KPI are — one project, a list, or every
      project — chosen in the field's settings, which also say how many answers a narrower scope
      would strand. A move then does the first of three things per answer, in one shared function
      (`carryAnswers`) that the client applies before any round trip and the work rules apply to a
      `PATCH`, an MCP `update_task` or an automation: nothing beyond re-filing the answer row when
      the destination asks the same field; a copy into the destination's own field of the same name
      and kind, adding a choice it lacks, when it has one — the original stays, so filing the task
      back finds it; otherwise the field is widened to the destination. Both ends write the copy at
      the id derived from task and field, so the two converge. Sub-tasks that follow the parent take
      their answers too. Copying a project brings the shared fields it asks along by widening them
      rather than duplicating them; a project export carries them, a workspace export carries the
      ones that belong to no single project.
      **The re-filing is not cosmetic.** An answer row's `project_id` decides which devices are sent
      it; left on the old project, the destination's members would never have received it.
      **Known and left open.** Widening is a bigger change than the move: every task in the
      destination is asked the field from then on, and nobody is asked first — the alternative, an
      answer kept where nobody can see it, is the bug this fixes. An archived field is not carried and
      not revived. A field's REST visibility is now checked against its list; the same gap for a
      cycle or module scoped to a list (visible to anyone who may see a project with no owner) was
      seen and not changed.
- [x] **A board column can be renamed and deleted from the board, and deleting one keeps its
      cards (KOL-14).** The column menu on the board offered left and right and nothing else; renaming
      or removing a column meant finding it in project settings. It has rename (inline, in the
      header) and delete now. Deleting was worse than hard to find: it tombstoned the state and
      nothing else, so every card in it vanished from the board — a board draws one column per live
      state — and the project's default kept pointing at it, so new tasks landed in a column nobody
      could see. A column with cards now asks where they go, defaulting to the nearest column of the
      same group (`successorState`, so work in progress stays in progress) and offering only columns
      the person may move cards into; the default moves with them; the last column cannot be deleted;
      and undo puts back the column, the default and every card that has not been moved on since.
      Both doors — the board and project settings — go through the same `useDeleteState`.
      A rule that waited for the deleted column used to stay on and never fire again; it is switched
      off now, says which column is gone, and whoever saved it last is told.
      **Known and left open.** A device that was offline when the column went can still write a task
      into it: the server checks a `state_id` is live only when the task changes project.
- [x] **Comment reactions.** Six of them, counted, with who reacted in the tooltip.
- [x] **Gantt layout, and the scheduling behind it.** All five layouts are built. Bars are dragged
      to move and resized at the edges, `blocks` relations are drawn as arrows, and moving a task
      moves everything waiting on it — one rule, in `@kolibri/shared` so the server applies the same
      one: a task may not start before everything blocking it has finished. Nothing is ever pulled
      *earlier*; a plan that snaps backwards the moment a dependency lands early is arguing with
      whoever wrote it. Rescheduling is written as ordinary local changes, so it works offline.
      A `blocks` link can carry a **wait** in working days — "the paint has to
      dry" — and never a negative one, because a lead time is permission to start before the blocker
      finishes, which is the sentence the whole file exists to keep. A project says which weekdays it
      works on, and the scheduler counts those: a task pushed across a weekend keeps its length in
      *working* days rather than being stretched to five, and lands on a day the team actually works.
      Off days are shaded on the timeline rather than blocked — a bar dragged onto a Saturday stays
      there, because somebody who did that meant it. The calendar sits on the project rather than the
      workspace, since a support rota and an office team disagree about it inside one company, and
      the team planner looks it up per task for the same reason.
- [x] **The schedule applied where the interface is not the caller.** The Gantt has always written
      the shifted successors itself, so it works offline — which left a hole nobody could see from
      inside the app: a date set over REST, over MCP, by an import or by a rule moved one task and
      left everything waiting on it behind its blocker. The server now runs the same shared rule on
      the write path. The cascade writes as the system, so it starts no rule and no webhook: the
      schedule moving a task is not a person editing it, and one drag would fire forty times.
      It used to leave no trace either, on the same reasoning, and that half did not hold — a
      deadline was two weeks later and neither the task nor the person on it could say why. So a
      move leaves one line in the trail, naming the blocker, and one notice to whoever is on the
      task. A copied or restored project still says nothing: its dates were settled long ago.
- [x] **Internationalisation.** English and German, both as catalogue files — the interface, the
      notification titles and the emails, each written in the recipient's own language. Other
      locales are typed against English, so a missing key is a compile error.
      See [`docs/i18n.md`](docs/i18n.md).
- [x] **A third language: French.** The scaffolding did take one typed file and nothing else, which
      was the claim. What was left was the judgement, and it went the other way in the end: a
      catalogue nobody has read back is worse than a good one and *better than none* — provided the
      app says which it is. It does, under the language picker, in the language somebody has just
      chosen. Every key, machine-written, and a correction is now the cheapest contribution
      this project accepts: one file, no build step, and the types refuse a missing key.
      The claim that `Intl.PluralRules` handles languages with more than `_one`/`_other` is no
      longer untested: `i18n.test.ts` drives Polish's four categories through the same two lines the
      interface uses — proved against the real ones, rather than found out from a Polish speaker.
- [x] **Right-to-left groundwork.** The stylesheet is free of physical properties, the root carries
      `dir` from `LOCALE_DIR`, and icons that mean *forwards* mirror. Verified only by forcing
      `dir="rtl"` — with no RTL locale to ship, nobody has seen it with real text, and the
      catalogue is still the easy half.
- [x] **Translated workflow states in the seed.** A new project's states and labels are written in
      the creator's language. Ordinary editable rows afterwards.
- [x] **An explanation of the product inside the product.** Four sections under `?`: an overview
      with an animated build-up of the model, an explorer for the hierarchy with the rule behind
      each level, one narrated animation per feature, and the shortcuts.
- [x] **A first-run tour.** Runs once per device and *does* things rather than pointing at them:
      language and appearance, a real project, a copied invite link. It adapts — a member who
      cannot invite is not shown the step. Re-runnable from the guide.
- [x] **A setup checklist** on My work, ticked from the actual data rather than from what has been
      clicked, so it is honest on a second device and after a restore. Hides itself when there is
      nothing left, and is dismissible before that.
- [x] **Contextual help.** Every empty screen and the settings screens that raise a question link
      into the guide card that answers it, which scrolls to that card and marks it.
- [x] **Image lightbox** for images in any rendered markdown — delegated, because the renderer
      produces plain HTML and has no components to hand a handler to.
- [x] **Per-task notification opt-in and out**, in the task menu.
- [x] **People hear what became of their work.** Finished and cancelled go to whoever is on a task,
      filed it or asked to be told; sent back and "can start" to whoever is on it; a date the
      schedule moved, once per task; a review, to the one person asked. Nothing else that happens to a
      column is a notice, on purpose: a bell for every card is one nobody looks at. And "whoever did
      it is not told" is asked of the door a write came through rather than of whose name is on it, so
      work done by somebody's assistant, token, hook or rule reaches them — see
      `modules/notifications/audience.ts`.
- [x] **Deleting a column is one request.** The client used to move the cards one by one before it
      deleted the column, and each of those was the write a person dragging the card would make: the
      people on them heard "sent back", and a rule that had just been pointed at the other column ran
      for every card. Now the server moves the cards, points the rules elsewhere or switches them off
      and deletes the column in one transaction, runs no rule for the cards and tells nobody. Undo takes
      all of it back. Without a connection it is still card by card, and the dialog says so.
- [x] **A review has one named person.** A task names its reviewer; they are told, find it at the top
      of *My work* and answer it in the task: approve, or send back with a sentence. What counts as a
      review column is read off its name, in the three languages the app speaks. Deliberately not
      built: several reviewers, an approval that is stored, and a column nobody may leave without
      one. A finished task goes on saying who looked at it, and the trail says when.
- [ ] **A review column that is called something else.** A team whose column is *Four eyes* has only
      the reviewer's name to say that something waits, and then every open task with a reviewer
      counts as waiting. A switch on the column would settle it. Left until such a team turns up:
      it is one more thing to set for everybody whose column is called what it is.
- [ ] **A switch per kind of notice.** There are three levels per channel and no way to say "not when
      something is finished". Left until somebody asks for a particular one: a page of twenty
      switches is how a setting stops being read.
- [x] **An iOS and an Android app**, as a Capacitor shell around the same bundle a browser gets —
      `day.kolibri.client` on both stores, both native projects committed, icons and launch screens
      generated from the same source art as the favicon. A packaged app loads from its own origin,
      so it asks once which Kolibri it belongs to and carries a bearer token where a browser carries
      its cookie. Nobody has compiled either project or seen the app on a phone; what is open is
      below and in [`docs/mobile.md`](docs/mobile.md).
- [x] **Uploaded files load in the packaged app.** Images drawn inside the WebView carry the
      server's origin and the session token in the query; the stored markup keeps `/files/…`, and
      the HTML editor strips the rewrite before it saves. A link to an upload is never handed to the
      system browser: the app fetches it with the header and gives it to the share sheet. The costs
      — a token in a reverse proxy's access log, and in rich text copied out of the app — are in
      [`docs/mobile.md`](docs/mobile.md#uploaded-files). Walked by `check:packaged`.
- [x] **Push to the packaged app**, option A: the phone is told *that* something happened and
      nothing about what, through a relay holding the publisher's Apple and Google credentials
      (`src/relay.ts`, `docker-compose.relay.yml`). Tokens are tied to the session that registered
      them. See [`docs/mobile.md`](docs/mobile.md#push).
- [ ] **Push has not reached a phone.** Needs a Firebase project and its `google-services.json`, an
      APNs key, the relay deployed at `push.kolibri.day`, and a device. Everything that would leave
      the relay is checked against stand-ins; whether Apple and Google accept it is not.
- [ ] **A banner that says what happened.** Option A says only "New activity". Saying more without
      putting workspace content on a third party's disk means native code on both platforms — an
      iOS notification service extension and an Android messaging service — that fetches the text
      from the user's own server after the wake.
- [ ] **SSO does not work in the app.** `ssoHref` is root-relative and the provider redirects back
      to the *server's* origin, which the app is not. Needs a registered deep link and a redirect
      target that reaches it. The app ID already claims a URL scheme; nothing listens on it.
- [ ] **Nothing has been submitted to either store.** No screenshots, no privacy manifest, no
      `PrivacyInfo.xcprivacy`, no App Store Connect or Play Console entry, no signing identity.
- [x] **Every fresh install of the app crashed before its first screen.** Capacitor answers every
      extensionless path with `index.html` and a 200, so the session lookup that ran before a server
      was named came back as HTML and `session.workspaces.find` threw. The picker took any 200 as a
      Kolibri for the same reason. Fixed in the session provider and the picker, and walked by
      `check:packaged`, which serves the bundle the way Capacitor does — the earlier check of the
      same split used a static server that said 404, and passed. The sign-in screen in the app now
      names its host and can change server, which the picker had promised and nothing offered.
- [x] **Downloads and exports in the app** go to the phone's share sheet: what the server streams
      is downloaded natively with the session in a header, what the page builds is written to the
      cache, and both are shared. One port in `kernel/files/save.ts`, filled by the native adapter;
      a browser keeps its own downloads. Walked by `check:packaged` against a recorded bridge — see
      [`docs/mobile.md`](docs/mobile.md#exports-backups-and-saved-pages).
- [ ] **No customer register, and therefore no real retention.** `churn_bps` is a number somebody
      types in from the system that counts customers; nothing here counts them. That makes every
      retention figure an assumption, which the screens say in as many words, and it makes the
      curve geometric decay from one rate rather than a survival curve — front-loaded churn, the
      shape real cohorts actually have, needs per-customer rows. Adding those is not a field: it is
      a CRM, with the personal data, the retention policy and the export obligations that come with
      one, and a half-built one whose numbers cannot be reconciled with the finance system is worse
      than an assumption that admits it is one. **The honest middle step, if this is wanted, is
      recording cohort sizes month by month** — enough for a real curve, without holding a person.
- [ ] **A restored budget comes back without its lines, its invoices or its scenarios.** The
      deleting half is there — `tombstoneBudgetChildren` — and the restoring half is not, so a
      budget put back from the trash is an empty envelope and its children stay tombstoned. Worse
      than the display problem: `purgeable()` collects rows whose parent is gone, and theirs is
      back, so emptying the trash leaves them permanently, unreachable and un-purgeable. Exactly the
      shape `cascadeProject` in `work.ts` documents and fixes for a project, and `cascadeProduct`
      now does for a product — the same six lines, plus the `deleted_at >=` clause that takes back
      what the deletion took rather than everything ever deleted. Not done here because a budget is
      not what was being worked on and a cascade is not a change to make in passing; it is small and
      it is wanted. The trash does not list budgets today, which is the only reason nobody has hit
      it — the same was true of products until the trash learned to list them.
- [ ] **A budget cannot be archived from the interface.** `budgets.archived` is read by every list
      (`budgets.tsx:97` filters `!row.archived`) and set by nothing, so the column is a filter with
      no switch behind it — the same thing that was true of `products.archived` until a product
      grew an Archive button. One control and a "show archived" toggle, as the catalogue now has.
- [ ] **`products.billing` is a dead column on every instance that ran the first
      version.** The period moved to the price, where it belonged; the column left `schema.sql` and
      the registry, and nothing writes or reads it. On a fresh database it is simply not there. On
      one created by the first build it stays, because a column removed from `schema.sql` reaches
      no existing instance — the same limitation recorded further down, now with an instance of it.
      Harmless and measured rather than assumed: a database with the column added back takes a
      product write, a read and a sync pull without it, because the column carries
      `NOT NULL DEFAULT 'once'` and the insert never names it. It would be tidied by whatever
      eventually closes the removal gap; it is not worth a migration runner of its own.
- [x] **The roadmap's progress is the work there is, and the names are the work the reader can
      see.** The server keeps two numbers on each product — `work_total` and `work_done`, `serverOnly`
      — over every linked task, the private projects included, recounted by `workCountRules` when a
      task changes state or moves, a link comes or goes, a module, cycle or project goes to the trash
      or comes back, or a state changes group; and once at every boot (`backfillWorkCounts`). It
      counts through the same `roadmap()` the screen runs, with no reader. A member outside a private
      project reads the same bar and "3 of them in projects you cannot see", and never which tasks.
      The trade — a count published over rows not everybody may open — is the one `decision.voters`
      already makes, and it is made by somebody who could see the work and chose to link it to a
      product the whole workspace reads; `docs/products.md` says so.
- [x] **When a product moved up the ladder is recorded.** `stage_changed_at` is stamped by the
      write path on every change of rung — never by a client — so a card says "Pilot since 3 Nov"
      offline. The full trail is the activity log, which records products now (`product_id` on
      `activities`): rung, target, kind, status, read at `/api/products/:id/activity` and shown as
      the History section of the roadmap tab, and in the admin's audit log under the product's name.
      What is still not there is a snapshot of the whole roadmap on a day — a baseline for products.
- [x] **The work says which product it is part of.** A task's sheet, a module's, a cycle's and a
      project's screen show the products and topics they are linked to — a task also those it is
      part of through its module, cycle or project — and link or unlink from there. Fetched lazily,
      behind the switch, so no work screen carries the catalogue into the first load. `isDoneGroup`
      moved down into the registry for it: asked from `work`, it made `products` lean on `work`, and
      the work could then never have shown its products without a circle.
- [x] **The trash calls a deleted topic a topic.** The label is read off the row for `products`,
      the first kind whose name depends on the row. "Products" and "Incidents" were plural in a list
      of singular labels, and are not any more.
- [x] **Watchers are told when a product changes rung.** A Watch button on the roadmap tab of a
      product and of a topic; a change of `stage`, or a topic becoming a product, tells the watchers
      and the owner, never the person who did it, and nobody who has left the workspace. Not on a
      changed date or text. `product` is an important kind, so "only what needs me" still delivers
      it. The rule lives in the products module (`roadmap-notices.ts`) on the `onCommitted` port,
      not as another branch in `notify`.
- [x] **The capability vocabulary can be managed, not only added to.** `update_capability` and
      `delete_capability` over MCP, and a tab of its own in the interface with the same two
      controls — the vocabulary belongs to the workspace, not to whichever product happened to be
      open. The entry this replaces said renaming and deleting were *"not there: the interface has
      all four, so nothing is unreachable"*, and that was simply wrong: the interface could only
      ever create one, from a single input at the bottom of the product form. `archived` was a
      column every list filtered on and nothing set, the same shape `budgets.archived` still has.
      It cost something within the hour: a name arrived HTML-escaped through the API, landed beside
      its unescaped twin, and could then be removed from nowhere at all. `capabilityName` in
      `@kolibri/shared` decodes it in the write path so every door stores the one spelling, and
      `capabilityKey` is the comparison all three doors now refuse a duplicate by.
- [ ] **A projection still spends a one-off part cost every month.** `costStructure` now keeps a
      part's per-unit cost on the period the part is *sold* on, so a margin and a break-even no
      longer subtract a 450 EUR setup from a monthly price. `simulate` reads `structure.unit`, which
      is the quoted period's bucket — correct for the months it projects, and it means the setup's
      200 EUR of labour appears in no month at all rather than in the wrong one. The honest shape is
      a one-off part cost landing in the month a unit is sold, beside `acquisition_cost`, which is
      the field that already means exactly that and is filled by hand. Left out here because the
      projection was not what was being fixed and a cash-flow model is not a change to make in
      passing.
- [ ] **`unitCosts` flattens a package inside a package.** The recursion sums a nested package's
      parts into one figure with no period attached, so the bucketing above can only see the
      outermost level. No catalogue here nests that far — the same limit the capability union has,
      and for the same reason it has gone unnoticed.
- [ ] **The screen unions a package's capabilities one level deep; MCP goes all the way down.**
      `products.tsx` walks a package's parts and takes each part's *own* list — on the product
      screen and on the vocabulary tab alike — so a package inside a package shows the outer one's
      parts and stops. `capabilitySpread` in the MCP tools recurses,
      memoised and cycle-guarded the way `unitCosts` does. No catalogue here nests that far, which
      is the only reason the two agree today. The fix is to move the recursion down beside
      `capabilitiesOf` in `@kolibri/shared` and have both sides call it — the same move that every
      layering problem this repository has had came apart for want of.
- [ ] **A product is not linked to the project that builds it.** The link is obviously useful and
      it is left out on purpose: the generic REST guard reads `project_id` off any row that has one,
      so a product naming a private project would become invisible to everybody not on it — turning
      the catalogue into a per-project thing through a column nobody thought of as a permission. A
      price list that reads differently depending on which projects you are on is the worst possible
      property for the document sales, delivery and finance argue from. Doing it properly means a
      link that is explicitly *not* a visibility scope, which is a fourth meaning for a field that
      already has three.
- [ ] **No orders, no invoices, no revenue that happened.** Everything here is the plan side: a
      price is what a product *can* be sold for and a simulation is what it *would* earn. There is
      no counterpart to `budgetActual` — nothing records that eleven seats were actually sold in
      March. That is the single largest gap, and it is deliberate for now: the moment real revenue
      is recorded, this stops being a planning instrument and starts being a system somebody
      reconciles against their accounts, with the tax, the credit notes and the partial refunds that
      implies.
- [ ] **No tax and no currency conversion.** An amount is net, one currency per product, and two
      currencies are two totals — the same rule the budget follows and for the same reason: a rate
      is a fact about a day, and a report that silently picks today's to add up last year's is worse
      than one that declines to add them. VAT is not modelled at all; a price is what the business
      receives.
- [ ] **A promotion's `uplift_bps` is recorded and not used.** A simulation applies a campaign's
      discount and charges its spend, but it does not raise the volume by the expected uplift — the
      units in a scenario are the ones somebody typed. This is on purpose while there is nothing to
      check the guess against: a projection that silently inflates itself by a number nobody has
      ever been held to is exactly the kind of confident wrong figure the rest of this repository is
      written to avoid. It becomes useful the moment real sales are recorded, which is the item
      above.

---

## P3 — bigger bets, only with a reason

- [ ] **The consent screen grants everything or nothing.** A connector asks for `read` or
      `read write` and the person says yes or no; there is no way to hand out a narrower grant —
      one project, say, or no time tracking. The token already carries a workspace, which is the
      coarse version of this, and the honest next step is per-project rather than per-tool: a list
      of tools nobody can predict the effect of is a consent screen nobody reads.
- [ ] **Nothing lists the connectors as connectors.** They appear in Settings as tokens with the
      client's name on them, which is enough to revoke one and not enough to see that an app has
      three live tokens because it refreshed twice. A grant is the thing somebody means to revoke,
      not a token.
- [ ] **Publish `@kolibri/mcp` to npm.** The stdio bridge is a single file with no dependencies, and
      until it is published a stdio client has to be pointed at a path inside a checkout. The docs
      and the in-app snippet said `npx -y @kolibri/mcp` for a while, which failed with a 404 for
      everybody who tried it; they now say what actually works. Publishing is the fix, and it turns
      three lines of setup into one.
- [ ] **A real GitHub integration.** Backlogged deliberately rather than forgotten, and worth being
      precise about what is already here, because the generic machinery covers more of it than the
      word "integration" suggests:
      **Already working, today, with no GitHub-specific code.** An *incoming* hook is a URL you give
      GitHub as a webhook; a commit message naming a task gets commented on that task, and
      `fixes SRV-12` moves it to Done once it is on the default branch. A rule can wait for a pull
      request that names a task to be opened, merged or closed, and any other call can set a rule off
      too. GitHub's and GitLab's shapes are both read, and a payload nothing here waits for is
      accepted rather than answered with an error — an
      integration that returns 500 is an integration somebody switches off. An *outgoing* hook posts
      task and comment events anywhere, signed with HMAC-SHA256, and can wear Slack's or Discord's
      body shape instead of Kolibri's. See [`docs/api.md`](docs/api.md).
      **What a named integration would add beyond that**, roughly in the order it is worth having:
      a pull request linked to the task it names, with its state — open, in review, merged — shown on
      the task rather than only mentioned in a comment; a branch created from a task, named after its
      identifier; check status surfaced next to the task; a two-way issue link, so an issue filed on
      GitHub becomes an intake row and a task filed here can open an issue; and a repository picker
      instead of pasting a webhook URL, which means a GitHub App, an installation token and the token
      refresh that goes with it.
      **Why it is not being done now.** Everything on that list needs *outbound authenticated* calls
      to GitHub, which is a different thing from receiving a webhook: an App registration, an
      installation flow, token storage and rotation, and rate-limit handling — for one vendor. This
      project has no runtime dependencies and one generic webhook mechanism that already carries the
      cheap half of the value. The honest sequencing is to do it when somebody is actually using the
      hooks and can say which of those five things they wanted first, rather than guessing all five.

- [x] **Real-time collaborative page editing.** A page body is now a **text CRDT** — RGA, stored as
      runs, written from first principles like everything else hard in this project. Two people
      typing at once is a merge rather than a race: both paragraphs survive, in the same order on
      every device, whichever order the rows arrived in.
      The shape fits the sync engine rather than fighting it. This app syncs *rows*, each reaching
      every device exactly once in any order, which is an unusually good fit for a **state-based**
      CRDT where merging is a pure function of two states: the document lives in one column, the
      merge replaces last-writer-wins for that one column, and nothing else about sync changes. An
      operation per keystroke as its own row would have grown without bound and needed a compaction
      scheme nobody can make safe, because "every device has certainly seen this" is not knowable
      offline-first.
      `pages.content` stays as what the CRDT reads as, so search, export, sharing, the renderer, the
      REST API and MCP all carry on reading plain text and know nothing about it. Plain text written
      by the API *replaces* the CRDT, because somebody who sent a whole document meant it.
      Convergence is proved rather than asserted: commutativity, associativity and idempotence each
      have their own case, and three replicas gossip at random from five seeds and must read
      identically at the end.
      Still open, and stated in [`docs/sync.md`](docs/sync.md) rather than left to be discovered:
      two people typing at the *same instant at the same position* can interleave at run boundaries
      — RGA keeps each person's run together, which a position-key scheme does not, but Fugue and
      Peritext handle the last cases properly and this does not. There is no cursor presence. And
      tombstones accumulate: `kolibri doctor --fix` folds away the ones nothing points at, on
      purpose rather than on a schedule.
- [ ] **CalDAV, properly.** The read-only `.ics` feed is built — see
      [`docs/calendar.md`](docs/calendar.md) — and covers most of the value, which is seeing what is
      due without opening another tab. Writing back from a calendar client is a protocol rather than
      an endpoint: `PROPFIND`, `REPORT`, ETags, and a conflict story for a task edited in two places
      at once. Worth doing, and not the same size as what it follows.
- [ ] **Multi-node deployment.** The sequence counter, the SSE bus and the mail worker live in the
      process. Running two replicas needs an external counter, a shared bus and a locked queue —
      this is the one scenario where Redis or Postgres genuinely earns its place.
- [x] **Bounce and complaint handling.** A 5xx from the relay is treated as final — retrying it
      five more times only tells the receiving domain that nobody here is listening — and the
      address is suppressed. Providers can report the rest: `POST /api/mail/bounces` reads Postmark's
      shape, Amazon SES-over-SNS, and an obvious generic one, behind a shared secret rather than a
      per-provider signature. Only *permanent* bounces and complaints suppress; a full mailbox is a
      bad afternoon. Suppressed addresses are listed in Settings and can be cleared, because the
      person it happened to is the one who knows it is fixed.
- [x] **Custom fields** per project — see P2 above.
- [x] **Time tracking.** Log time on a task, or run a timer — which is a row with a start and no
      minutes yet, so it survives a reload, a second device and a tunnel. One clock per person.
      Totals per task and per project, and `log_time` / `list_time` over MCP.
- [x] **Time tracking is off by default**, and switched on per workspace in Settings → Workspace.
      Decided rather than defaulted: estimates here are in points, so "spent versus estimated"
      cannot be shown, and a team that turns it on without knowing that gets a number they cannot
      compare to anything. The data and the API are unchanged by the switch — it hides a feature, it
      does not throw anything away — and MCP refuses `log_time` while it is off rather than
      recording a row no screen will show.
- [x] **KPIs — define, measure, and hang a target on a milestone.** Numbers somebody has undertaken
      to watch: uptime, churn, lead time, NPS. A definition, readings against it, and targets — the
      same shape as a budget, and one pure function that compares them, because "on track" is a
      judgement and two implementations of a judgement are two judgements.

      *Not* a query over the rows already in here. The figures a PMO reports on come from systems
      that are not this one, and a KPI feature that could only measure what happened to be stored
      here would cover almost none of them — and the half it covered would quietly become the half
      that gets reported. So readings are typed in or posted over MCP, which costs honesty about
      staleness and is exactly why `cadence` exists: a reading older than twice it is reported as
      **stale** rather than quoted as current, and that outranks being on track.

      Three states are not judgements — nothing measured, nothing promised, and a reading too old to
      stand for today — and each is counted as itself rather than painted green by omission. "On
      track" means past a straight line from the baseline to the target, with both figures shown so
      the reasoning can be quoted. Values are whole numbers at the KPI's own scale, for the reason
      money is minor units. A target given a milestone takes that milestone's date *live*, so a slip
      moves the deadline instead of turning it into a miss; deleting the milestone leaves the promise
      standing, and deleting the KPI takes its readings with it. [`docs/kpi.md`](docs/kpi.md)
- [x] **Budgets — done, and *not* by deriving them from time.** What things cost, planned against
      what has actually gone: infrastructure, investments, licences, people, each planned once (a
      monthly bill is one line with a recurrence, not twelve rows) and **split across the projects
      that pay for it**, so a shared cluster charges 60% to one team and 40% to another and both
      figures are right and add up to the whole. Committed spend counts as gone, because a purchase
      order is money you no longer have and a report counting only paid invoices says a budget is
      healthy right until they land. A forecast under one rule — closed months as they happened,
      open ones at whichever is larger of plan and actual — with a run-rate second opinion beside
      it, and scenarios that never touch the plan. Closing a month is one press per line, because
      a budget nobody records against has a plan and nothing to compare it to: the actuals screen
      offers what the plan says is due, at the line's own day of the month, and a line with
      anything already recorded that month is not offered again — the test is "is there anything
      at all", not "does the total match", since a part invoice is real and a line matched on
      totals would book the cost one and a half times.

      The reason this was listed as blocked, and the reason it no longer is: the blocker was
      deriving cost from `tasks.estimate`, which is in points. So it does not. A budget line
      carries its own money, as a whole number of **minor units** — `0.1 + 0.2` is not `0.3` and a
      budget is a column that gets added up two different ways and compared — and one currency per
      budget with no conversion anywhere, because a rate is a fact about a day. Everything is
      computed on demand by one pure function both the server and the browser call, so the
      dashboard works offline and MCP cannot quote a different number from the screen.
      [`docs/budgets.md`](docs/budgets.md)
- [x] **Rates, cost, utilisation and a timesheet** — and the blocker they were filed under turned
      out not to apply to them. "An estimate has to carry a unit first" is true of *spent versus
      estimated*, which compares a duration with a number of points and cannot be done honestly.
      It is not true of a rate: cost is `minutes × rate`, and `tasks.estimate` appears nowhere in
      that. The item had been sitting behind somebody else's blocker for a year.

      A rate is dated, and the most specific one wins: this person on this project, then this
      person anywhere, then anyone on this project, then the workspace's own. An entry is costed
      at the rate in force **on the day the work happened**, so raising a rate in April does not
      silently rewrite March. Two kinds — what an hour costs and what it is charged at — which is
      what makes revenue and margin answerable rather than invented. Time with no rate is
      **unrated**, counted and shown as its own figure, never as zero: an hour that costs nothing
      is a lie, and the same decision `unallocated` makes in budgets.

      Utilisation is the billable share of what was logged. Against a *target* it needs hours a
      person is available for, which is an HR fact this app does not hold — so the target is set
      by whoever is looking, the way the team planner's comfortable load already is.

      Rates are **owner and admin only**, and so is every figure derived from them, because a
      total is a rate anybody can divide back out: one person on a project, and cost ÷ their hours
      is exactly what they are paid. [`docs/time.md`](docs/time.md)
- [x] **An infrastructure register — and a landscape that is a date rather than a document.**
      Vendors, servers, the instances on them, SaaS subscriptions, and the documented steps from
      one shape of the estate to the next.

      The design decision worth recording is the one that was *not* taken. The obvious model is a
      "current" set of components and a "target" set beside it, and it comes apart about a month
      in: the two have to be kept in step by hand, the target goes stale the moment somebody
      decommissions something for real, and there is nowhere to put "and in June we will have
      both". So there is no landscape table at all. Every component carries `live_from` and
      `live_until`, the estate on any day falls out of that, and current-versus-future is one
      function called twice. Nobody moves anything between lists when the day arrives.

      What that model cannot answer is reported rather than hidden: a component planned with no
      start date is in **no** landscape, present or future, and it comes back in its own list on
      the screen, in the MCP answer and on the form while somebody is filling it in.

      A move names what it retires and what it brings in as two lists of components rather than
      as prose — which is what lets the register check it. Progress is read from the estate, not
      from the status, so a move claimed done with a server still running is flagged. A plan
      nobody executed reads exactly like one that was, until something compares them.

      Costs use the budget's own vocabulary — an amount per occurrence, a recurrence, a window —
      so a component charged to a plan line can be put beside it without a conversion in between.
      Neither figure wins: one is a plan and the other an inventory, and the useful output is the
      difference. The annual figure is the primitive because dividing a yearly contract into
      twelve does not come back to itself. [`docs/infrastructure.md`](docs/infrastructure.md)
- [ ] **Discovery for the register.** Every row in it is one somebody typed, which is the reason
      it can be wrong. Reading an actual cloud account — a Scaleway or AWS inventory, a Kubernetes
      API — would let the register be *checked* rather than only written, and "what is running
      that nobody wrote down" is the question an estate document can never answer about itself.
      Deliberately not started: it is a credential this instance would have to hold and a
      per-provider integration each, which is a different kind of feature from everything above.
- [ ] **Spent versus estimated**, which is the thing that really is blocked. `tasks.estimate` is in
      points — a guess at size, not at hours — so "3h of 5" compares two different quantities
      confidently. An estimate has to carry a unit first, which is a decision about how a team
      plans rather than a formatting problem, and it is the last piece missing before a task can
      carry a budget of its own.
- [x] **Gantt with real scheduling, and baselines.** See P2 above. A baseline keeps the dates as
      they stood under a name — the whole plan in one row, because it is something somebody *took*
      and must not drift as tasks are added afterwards — and the timeline draws it as a thin rule
      under each bar, so a task that has not moved shows nothing worth looking at.
- [x] **A team planner, and capacity in the units this app has.** One row per person, their dated
      work stacked so nothing hides behind anything, and a load strip counting how many tasks are
      running on each day. Dragging a bar sideways moves the dates through the same scheduler the
      timeline uses; dropping it on another row hands the task over. Load is counted in **tasks at
      once, not hours**: `tasks.estimate` is in points, so an hour figure here would be invented,
      and an invented number in a capacity report is how a team ends up planning against a
      spreadsheet nobody believes. The comfortable number is set by whoever is looking, because it
      is their judgement rather than a property of the data.
- [x] **Sub-projects and project templates.** A project can sit under another — nesting in the
      sidebar and in the portfolio, deliberately *not* a permission boundary, and the server refuses
      a loop rather than trusting the interface. And any project can be copied, which is what a
      project template is here: a project that has been run for six months describes how a team
      works better than a form somebody filled in once. Structure always comes across; members,
      rules, pages and tasks are each a choice. One transaction on the server, because half a copied
      project is worse than none.
- [x] **Status transition rules per role.** A column can name the roles allowed to move work into
      it. Enforced on the write path, so it holds for REST, for MCP and for a phone that was offline
      while the rule was written — and the interface simply does not offer a column somebody may not
      use, so nobody finds out by being refused. Naming the roles is for the project's lead and the
      workspace's admins, and so is saying who the lead is. A rejected mutation now re-reads the
      row it was wrong about, because an optimistic change the server refused would otherwise sit on
      screen until the next full sync.
- [x] **Work-in-progress limits** per column. Shown as a fraction and marked when it is broken,
      never enforced by refusing a drop: a board that will not take a card teaches people to keep
      their work somewhere it cannot be seen.
- [x] **Recurring tasks.** Daily, weekly, fortnightly or monthly. The next one is created when the
      last is *finished*, not when a date passes: a weekly task nobody did four times is one late
      task, not four nobody will do.
- [x] **Incoming** integrations — see the named-integrations entry above.
- [x] **A plain JSON round trip.** A project exports as one readable document — structure, tasks,
      relations, comments, pages, fields and their answers, templates and rules — and imports back
      as a new project with every reference rewritten. Deliberately not the backup format: a backup
      has to be exact and copies the database, while this survives a schema that has moved on.
      People are matched by email address, the only identifier that means the same thing on two
      instances; anybody not found is named in the report and their work arrives unassigned, rather
      than being given to somebody who is not there.
- [x] **The whole way out.** The project round trip above is the right size for one project and the
      wrong size for a company: half of what a workspace is lives *above* any one project — teams,
      who is in them, the saved views everybody works from, the pages that belong to nobody's
      project — and the other half is the wiring *between* projects, which by definition is in
      neither of their documents. Exporting project by project gave a pile of unrelated projects: a
      flat list where there was a tree, one fortnight duplicated six times, and every dependency
      that crossed a project boundary silently gone. So a workspace document carries the projects
      **as project documents** — the same function, the same rewriting rules, the same tests — and
      adds the two things they cannot hold. It reads back as a **new** workspace, always: merging
      two workspaces is a migration with a hundred decisions in it and none of them belong to a
      file.
      **The files come too.** An export that described the screenshots but did not carry them was
      not an export of a project whose pages are full of them, so `.zip` is the same document with
      the blobs beside it — attachments *and* the pictures pasted into descriptions, dropped into
      pages, set as covers, which are the larger half and were the half nobody would have noticed
      missing until three weeks later. Named by their own SHA-256, checked against it on the way
      back in — the store is content-addressed, so accepting bytes under somebody else's hash would
      replace *their* file with these. An attachment whose bytes are nowhere is dropped and
      **named** in the report rather than written as a paperclip that opens onto a 404.
      The ZIP is written out rather than pulled in, like the CSV parser: one entry at a time so a
      gigabyte of attachments costs one attachment of memory, deflate unless that makes it bigger,
      UTF-8 names flagged so a German filename is not mojibake on Windows, and an honest refusal
      over 4 GB rather than a Zip64 file only some unpackers can read.
- [x] **CSV out, not only in.** The asymmetry was conspicuous: a tool people are asked to trust
      with their work should hand it back in the format every office can open. The columns are the
      ones the importer reads, under the header names it recognises, so a round trip through a
      spreadsheet lands where it started — which is why the importer now reads a list of assignees
      as well as a single name, since Kolibri's own export writes one and an export that cannot be
      read back is not an export. A cell beginning `=`, `+`, `-` or `@` is prefixed with an
      apostrophe: exporting a task list is exporting text other people typed, and a spreadsheet
      reads those as formulas. That is the same class of problem as the HTML escaping, in the
      fourth protocol this app meets user input in.
- [x] **An import that goes into a project you already have.** Every import made a new project,
      whether that was wanted or not. Merging reuses rather than overwrites — a state, label, field,
      cycle or module whose *name* is already there is what the incoming rows land on, keeping its
      own colour and order, because somebody merging a file into a live project wants its tasks and
      not its opinion about what colour "In Progress" is. Tasks are matched on the identifier the
      document carries, which makes re-importing an export of this project an update rather than a
      second copy of it; a file from another tool has no such identifier and so is added, and says
      so, rather than guessing which two titles are the same task.
- [x] **"Download my data."** One person's account, tasks, comments, logged time, messages, saved
      views and signed-in devices, as a file they can read. Drawn per *table* rather than per
      feature, because the question is about the database and not about the screens. Their
      password, tokens, second factor, recovery codes and calendar token are not in it; that each
      exists, and when, is — knowing you have four devices signed in is the useful half and the
      half that is not a credential. No `:userId` on the route: an admin who needs somebody else's
      data has the database.
- [x] **Backups that take themselves.** `kolibri backup` has worked since the beginning; what was
      missing is the part that remembers to run it. The commonest backup failure is not a corrupt
      snapshot, it is a snapshot that stopped being taken in March — a cron entry on a host somebody
      has since rebuilt. Now the hourly sweep takes one, **verifies it before pruning the older
      ones** (removing the last good snapshot on the strength of one that turns out not to open is
      the specific disaster that ordering avoids), keeps a stated count rather than a number of days
      (a count is what a disk has room for), and can copy each one into the object store — the
      database under the snapshot's prefix, the blobs under a shared content-addressed one, so a
      nightly run of a workspace whose files have not changed sends the database and nothing else.
      Off until a directory is named: the copy belongs on a volume other than the one whose failure
      it exists to survive, and choosing where somebody else's backups live is not this program's
      decision. An instance admin sees the list, takes one, checks one and downloads one from
      Settings → Data. **Restoring is not there and will not be** — SQLite must not have the file
      open while it is replaced, and a button that could only ever half-work is worse than a
      sentence naming the command.
- [x] **A restore button.** The backup half of this shipped saying restoring would never be a
      button, on the grounds that SQLite must not have its file open while it is replaced. That
      reasoning was sound and the conclusion was wrong, because it answered the wrong question:
      somebody deploying a Kolibri somewhere new has a snapshot and a browser and *no terminal at
      all* — a hosted container, a PaaS — and "stop the server first" is advice they cannot follow.
      So this does not replace the file. It attaches the snapshot and replaces the contents of every
      table in one transaction, which besides not needing a restart is better in three ways: an
      older snapshot still restores (rows go through the columns both databases have in common, so
      a column added since takes its default rather than making the file unreadable), it is all or
      nothing, and the uploads follow *this* instance's storage — a snapshot taken on a disk
      instance restores into an S3 one without anybody converting anything.
      Two guarantees are what make it a button rather than a trap. The snapshot is **never written
      to**: it is copied and the copy is attached, because attaching read-write is enough to leave
      a write-ahead log beside somebody's only backup. And what is being replaced is **snapshotted
      first**, since restoring the wrong file is exactly the moment somebody needs the previous
      state and the moment it has just stopped existing — which is not theory: the first browser
      run of this restored the wrong snapshot, and the safety copy had the right one in it.
      Everybody is signed out afterwards, and that is the mechanism rather than a side effect:
      `sessions` is one of the replaced tables, a client meeting a 401 clears its local copy and
      downloads again, and that is precisely what a device holding a sync cursor newer than the
      restored data has to be made to do. `kolibri restore` stays for the instance that will not
      start, where replacing the file is still the right operation.
      Found while building it: **a workspace export carried its settings and the import threw them
      away.** `createWorkspace` takes a name and a slug, because that is all somebody typing into a
      form has — so a workspace whose team had turned time tracking on arrived with it off.
- [x] **Backups that need nothing mounted.** They used to go to one place: a directory, which on a
      hosted container or a PaaS is the one thing nobody can set up from a browser — and the only
      way off the machine was a copy into the bucket the uploads already lived in. Now a bucket of
      its own and an email address are places too, typed into Settings → Server with a button that
      tries each (an object written and read back; a message with a small `.zip`, because the
      attachment is the part a provider refuses). Any one of the three switches the nightly run on;
      with no directory the snapshot is taken into scratch space, opened, sent and removed.
      The bucket holds everything — database, manifest, and the uploads under the shared
      content-addressed prefix, read from wherever they are, so an instance whose files live in
      another bucket is finally backed up whole. It borrows the file storage's endpoint and keys
      when it has none of its own, so on an S3 instance its name is the whole setting, and reads the
      region off the endpoint for the providers that spell it into the host. It is listed in
      Settings → Data and restored from there, which makes moving house: same bucket, restore,
      sign in. The email carries the database as the very `.zip` Restore from a file takes; a
      restore on an instance with the bucket configured fetches the files from the bucket, which
      the upload route now does for every archive. A snapshot too big to post, or one the provider
      refuses, arrives as a notice and the night counts as failed; a night with nothing to send says
      so to the address; a bucket that refused tonight's copy is mentioned in the email.
      Behind a port (`modules/operations/destinations.ts`) that `adapters/s3` and `adapters/mail`
      fill, so the capability never names a provider — and deliberately free of the database: the
      CLI installs those adapters before it has read its arguments, and `kolibri restore` must find
      the database closed.
      Found while building it: **the S3 client signed its query string in the form encoding**, a
      space as `+` and a tilde as `%7E`, which SigV4 does not. No request it signed had carried a
      query until the bucket had to be listed; the test's prefix has a space and a tilde in it now.
- [ ] **An emailed snapshot is not encrypted.** The attachment is the whole database, and the
      screen, the email and `deployment.md` all say so. A passphrase would fix it and costs a field
      whose loss makes every backup unreadable, plus a step in Restore from a file — a trade for the
      person running the instance to choose, not one to make for them quietly.
- [ ] **A night that fails is not tried again until the next night.** The same as the directory
      always was; the screen says it failed and "Back up now" is one press, but a bucket down for
      the one hour that matters is a night without an offsite copy.
- [ ] **`kolibri restore` does not fetch uploads from a bucket.** The app does; the command line
      restores what the directory holds. An instance whose files are only in the bucket has to be
      started and restored from Settings → Data.
- [ ] **The bucket's database upload is read into memory whole**, as the old offsite copy was — the
      signature covers the body, and streaming it would mean signing chunks. Fine for the databases
      this is for; a multi-gigabyte one would want it.
- [x] **Moving house no longer stops the backups.** Measured against a real MinIO, restoring a
      snapshot into a fresh instance: everything came across — rows, files from the bucket, the old
      password — and the backups did not, in two ways. With the old instance's bucket in its
      environment, its snapshot had no rows for one, and the restore deleted the bucket just typed in
      to restore *from*. With its bucket typed in, the snapshot's key was sealed under the other
      instance's secret, replaced the one just typed, and read as never set. Either way the bucket
      counted as not set up, so from the next restart no night was attempted, none failed, and nobody
      was told. Until that restart the process still held what it had read at boot, so "Send a test"
      said `ok` for the instance that had just been replaced. Now the restore keeps this instance's
      own where the snapshot has nothing usable in its place — by account (`set` on the setting), so a
      key is never put beside somebody else's access key — reloads the settings at once, and a secret
      that cannot be opened is marked "saved under a different instance secret" and makes the bucket
      fail every night out loud until it is typed in again. `rehydrate.test.ts` has each case;
      without the fix all five fail, one of them because the running process never looked again.
- [x] **Reading the other tools' own exports.** A Jira search response, a Linear query result, a
      Plane issue list and an OpenProject collection are recognised by their *shape* rather than by
      what the browser called the download, and converted into the document above so the ordinary
      importer does the rest. What comes across is what those tools agree with Kolibri about — a
      title, a description, a state and which bucket the state is in, a priority, dates, labels, an
      assignee, a parent and comments. The team's own column names are kept, because a team that has
      spent two years arguing about what to call a column should get that column. What does not come
      across is everything each tool invented for itself, and the screen lists it *before* the
      import rather than after: sprints and workflows, Linear's cycles, OpenProject's categories,
      Plane's people (it sends ids and no addresses, so nothing can be matched and the tasks arrive
      unassigned). A converter that quietly dropped those would produce a project that looks
      imported and is wrong in a way nobody notices for a month.
      **Honestly stated, in the code and on the screen:** these were written against each tool's
      *documented* API shape and have never been run against a real export from a real instance. The
      recognisers are narrow, an unrecognised file is refused rather than half-read, and the import
      always makes a new project, so trying it costs nothing.
- [x] **Native push notifications.** Web Push, with no encryption stack: the push carries **no
      payload at all**, which the spec allows, and the service worker asks `/api/notifications/latest`
      what to say — same origin, same session. That removes several hundred lines of ECDH, HKDF and
      AES-GCM, and means nothing of anybody's sits encrypted on a push service's disk. The VAPID key
      pair is generated into the data directory on first use (or set explicitly, to survive a
      restore), a subscription that returns 404 or 410 is deleted because that is how a push service
      says "gone", and permission is asked for only when somebody presses the switch — a site that
      asks on load is a site people block, and a blocked permission cannot be asked for twice.
- [x] **An instant messenger: channels and direct messages.** Built out of the same synced rows as
      everything else, which is the whole design rather than a shortcut. A message sends from a
      train and arrives when the tunnel ends, appears on the other person's screen without a socket
      to reconnect, survives a reload, and turns up in search and in a backup. No second protocol,
      and nothing extra that can be down.
      **A direct conversation has no id of its own.** Two people can open one with each other while
      both are offline; if each device invented an id, the tunnel would end and there would be two
      conversations holding half the history each. So the id is derived from the members —
      `dm.<a>.<b>`, sorted — which makes creating one and finding one the same operation. Built from
      the ids rather than a hash of them, because a hash can collide and a collision here would
      silently merge two people's private conversations. That is also why three or more people is a
      *named private channel* rather than a bigger direct message: the id only stays collision-free
      while it is a concatenation. The server reads a direct channel's members back out of its id
      and overwrites what was sent, because the id is what the other device derived too.
      **Visibility is one rule written in four places** — SQL for the delta pull, SQL for the REST
      list, a function for reads and writes by id, a join for search — because each has to be shaped
      for its own query. Four copies is four chances to get it wrong, so the tests ask each of them
      the same question about the same channels and require the same answer. Search is the one that
      would have leaked: the index has no idea who may read a conversation, so message hits are
      checked against their channel *before* the result list is trimmed. Membership cannot be
      self-granted either, even though the member list is an ordinary synced field.
      **Notifying everybody about every line was the thing not to do.** A channel that pings its
      whole membership is a channel people mute, and a muted channel tells nobody anything. So a
      channel notifies whoever was named plus anybody who asked for all of it; a direct message
      always notifies, because being written to directly is where silence would be wrong; and muting
      beats a mention, since somebody who set a conversation to *nothing* meant it.
      Read markers are private — where somebody has got to is nobody else's business — and only ever
      move forwards, or a conversation just read would come back unread on the other device.
      **Deliberately not there:** no typing indicator and no presence dot. Both are ephemeral state,
      and the realtime channel here carries "something changed up to seq N" and nothing else, on
      purpose, so that catching up after a tunnel and hearing about a change live are one code path.
      Adding per-keystroke state would mean a second mechanism with its own reconnection logic. If
      it is ever added it should be its own transport rather than a widening of this one. Also no
      read receipts (the marker exists and is private; making it public is a one-way door), no voice
      or video, and no separate thread view.
- [x] **Telegram notifications.** A fourth channel, next to the bell, email and Web Push, and the
      only one that reaches a phone in a second without a browser being open. An operator configures
      exactly one thing — a bot token — and every person connects their own chat from Settings.
      The consent model is Telegram's own and happens to be the right one: **a bot cannot message a
      chat that has never written to it**, so there is no version of this where an admin points
      somebody else's notifications anywhere. Kolibri hands out a single-use code, the person taps
      `t.me/<bot>?start=<code>`, and the chat id arrives with the update. Fifteen minutes, one use.
      Kolibri never learns a phone number.
      Updates are collected by **long-polling `getUpdates`, not a webhook**: a webhook needs a public
      HTTPS URL, which a self-hosted instance behind NAT does not have, and long polling needs only
      the outbound request this app already makes for S3 and SMTP. The cost is that `getUpdates` has
      one consumer, so two instances must not share a bot — written down in `docs/notifications.md`
      rather than left to be discovered.
      Disconnecting works from either end: the button, or `/stop` in the chat. An account that blocks
      the bot is disconnected on the `403` rather than retried forever, because that is consent being
      withdrawn. Delivery is recorded on the notification row itself — sent-at, attempts, last error
      — and retried on the hourly sweep up to a limit; a send is never awaited by the write that
      caused it. An "important only" setting exists and uses the same set of kinds email does, since
      a rule that differs per channel is a rule nobody can predict.
- [x] **Object-storage migration command.** `kolibri files move <disk|s3>` reads each blob from
      wherever its row says it is and updates the row only once the bytes have landed, so an
      interrupted move leaves an instance that still works. The old copies are left in place on
      purpose; `kolibri doctor` counts what is stranded on the backend no longer in use.
- [x] **Roadmap / portfolio view** across projects — see P2 above.
- [x] **Intake and triage — an inbox for reports from outside.** A share link that is a *form*
      rather than a document: no account, no session, no JavaScript, because somebody reporting a
      problem with your product is exactly the person whose browser might be doing something
      unusual. What it writes is an `intake` row and never a task, which is the whole defence — the
      tight bucket per address, the honeypot field and the length caps are worth having, but the
      reason spam cannot reach the board is that *nothing* reaches the board until a member accepts
      it. Accepting is a route rather than a field, because it creates a task and a task has to be
      numbered, defaulted and announced; the title is editable in the same breath, since what
      somebody outside calls a problem and what the team calls the work are rarely the same
      sentence. A declined report is kept and marked rather than deleted, so nobody triages it
      twice. Whoever leads the project is told — a queue nobody hears about is a queue nobody reads
      — and that notification lands on the report rather than near it, which took a `project_id` on
      notifications and a `?tab=` on the project route.
- [x] **A shared task view shows what the view shows.** The filter set was read with the interface's
      names (`state`, `type`, `cycle`) against the table's (`state_id`…), so only `priority` ever
      applied and a shared link quietly showed *more* tasks than the view it was made from — a leak
      by another name. Fixed, custom fields included — and since then not by translating the filters
      a second time: the server puts every task through the function the list on the screen uses, as
      the person whose link or feed it is, with their projects and their day.
- [x] **Public share links** for a page or a saved task view. Rendered by the *server* as one
      small self-contained document rather than handed to the app: somebody outside the workspace
      has no session, a link that opens as a document works in any browser, and the smaller the
      surface an anonymous request can reach the easier it is to be sure of it. The token is minted
      server-side and never taken from the caller, links can expire, and how often one was opened is
      counted — by whom deliberately is not. A page link can also invite a **note** back: a box at
      the bottom, off until somebody ticks it, whose contents land in the page's comments marked as
      coming from outside with a name that is shown as unverified because it is. Deliberately a box
      rather than a thread — a page's discussion is usually internal, and a tickbox called "allow
      comments" is nobody's idea of consent to publishing what colleagues have already said about
      the document.

---

## Verified, for contrast

So the list above is read in proportion — these are covered by automated tests
(`npm test`, over 950 cases across the server and the client) or by the browser walkthrough
(`node scripts/smoke.mjs`, forty steps, which runs in English and in German):

- [x] Registration, login, sessions, API tokens, read-only scopes
- [x] Task identifiers allocated without gaps or duplicates
- [x] `completed_at` set and cleared by workflow state group
- [x] Delta pull returns only what changed since the cursor
- [x] A replayed push does not create a duplicate task
- [x] Concurrent offline edits merge per field (newer title wins, older priority survives)
- [x] Private projects invisible to non-members in REST *and* in sync pulls
- [x] Uploads content-addressed, dimensions detected, unauthenticated download refused
- [x] Page history written on body change
- [x] MCP `initialize` / `tools/list` / `tools/call`, and a write refused on a read-only token
- [x] Full-text search finds a task by a word in its title, and a message only for somebody in the
      conversation it was said in
- [x] A relay typed into Settings is the relay the next message goes through — without a restart — and
      it wins over the environment; clearing it hands the setting back. Secrets never come back out of
      the API and are not in the database in the clear. Only the account that holds the instance may
      look, and a workspace owner is refused
- [x] The search box reads a filter only from a name it was given: `@Anna Schmidt` beats a
      colleague called Anna, `#bug` is not found inside `#bugfix`, an address is not a person, and
      a name nobody has stays three words of prose and is searched for as text
- [x] A direct conversation opened offline by both people is one conversation, not two
- [x] The four places the chat visibility rule is written all answer alike, alive and deleted
- [x] A guest may write their own read marker and nothing else, through REST and per-mutation in the
      sync push
- [x] A pasted screenshot reaches the stream and actually renders, in all three languages
- [x] SMTP against a real server socket: EHLO, AUTH, dot-stuffing, MIME, UTF-8 subjects
- [x] Notification batching, per-user preferences, unsubscribe signature, retry with backoff
- [x] S3 against a fake store that **verifies the SigV4 signature**: bucket creation, round trip,
      percent-encoded keys, delete, pre-signed URL, tampered-secret rejection
- [x] Single sign-on against a provider that signs real RS256 tokens, including every refusal — a
      forged signature, `alg: none`, wrong audience, wrong issuer, expired, replayed state — and the
      directory-to-role mapping, demotion and last-owner rule
- [x] The text CRDT: commutativity, associativity and idempotence each on their own, three replicas
      gossiping at random from five seeds and having to agree, and two real browsers typing ten
      characters each into the same position at once
- [x] The dependency scheduler applied on the server, not only in the timeline: a chain, a wait on a
      link, a plan that must not snap backwards, and a circular one that has to return at all
- [x] Emptying the trash: the marker that makes every device forget the same row, the blob that
      survives because a page still shows it, and the audit entry that goes because it was the last
      copy of a deleted title
- [x] Intake from outside: the honeypot answered politely, the rate limit reached, a report that
      cannot be triaged twice, and a page-share link refusing to take one
- [x] First-run provisioning: owner account, workspace and starter project created from the
      environment, idempotent on restart, storage retry with backoff before giving up
- [x] Browser: login → board → task detail → create task → server round trip → pages → ⌘K
- [x] Browser: phone viewport, dark mode, and rendering with the network switched off
- [x] Browser: the same walkthrough through the German interface (`KOLIBRI_LOCALE=de`)
- [x] Browser: the guide opens from `?`, all four sections render without a raw translation key,
      every one of the 41 animation steps is narrated, and all 24 hierarchy nodes explain themselves
- [x] Browser: the first-run tour greets a new device, offers five steps to an owner and three to a
      member, creates a real project, and stays gone after a reload
- [x] Browser: the setup checklist reads the seeded workspace correctly, a contextual hint lands on
      the card it names and scrolls to it, and `?tab=` opens the settings screen it promised
- [x] Browser: right-to-left is no worse than left-to-right — no horizontal scroll and nothing
      pushed out of frame on five screens at desktop and phone widths
- [x] A German account creating a project gets a German workflow, German labels, a German feedback
      template and a German rule — including on sign-up, where the browser now sends its language
- [x] A rule files a feedback task with its checklist, assigns the people its selectors resolve to,
      links it back, and notifies them; refuses to act on tasks a rule created; fires again on a
      second review round unless told once; drops recipients who cannot see a private project; and
      records why whenever it decides to do nothing
- [x] The guide does not animate on its own when the OS asks for reduced motion, and stays steppable
- [x] Catalogue parity: same keys both ways, no placeholder lost in translation, plural pairs
      complete, every key the interface uses exists, and no user-visible string left hard-coded
- [x] A notification written for a German recipient by an English actor arrives in German
- [x] Single sign-on against a provider signing real RS256 tokens: a forged signature, `alg: none`,
      the wrong audience or issuer, an expired token, a mismatched nonce, an unverified email and a
      replayed state are each refused, and `KOLIBRI_OIDC_ONLY` closes the password door server-side
- [x] The client, run for real under Node against a real server: an offline write is visible at
      once, survives in IndexedDB, arrives when the network returns, and merges per field with an
      edit another device made in the meantime — reload included
- [x] A snapshot taken with `kolibri backup`, verified, and restored into an empty instance in a
      separate process, which then reports a healthy database holding the rows that were backed up
- [x] The doctor notices a search index that has drifted in either direction, a file row whose bytes
      are gone, and rows the housekeeping sweep would have removed

## The chat's decisions, taken

Each of these had two defensible answers. They were put to the maintainer rather than guessed, and
this is what was chosen — written down so that "this was decided" and "nobody looked" cannot be
confused later.

- [x] **Who may add somebody to a private channel: settable per channel.** `members` (anybody in the
      room, the default) or `admins` (its creator plus workspace owners). Per channel because a team
      channel and one a client can see want different answers and the same workspace holds both.
      Changing the setting is itself an admin decision, or it protects nothing. Two rules hold
      regardless: leaving is always yours to do — taking only your own name off is not managing the
      room — and the last person out cannot leave an empty room standing, because it would be
      invisible to everybody and impossible to reopen.
- [x] **Deleting a channel hides the room and keeps what was said.** Archiving does the same and also
      refuses new messages. Both are undoable from the trash, and the trash being emptied is the one
      moment anything is actually destroyed. A chat history is often the record of a decision, so
      nothing here throws one away on a single click. Channels are in the trash screen; **messages
      are not** — a message somebody deleted should stay deleted, and a list of them would be a way
      to read what was withdrawn.
- [x] **An offline message shows the time it arrived**, not the time it was typed. Consistent with
      every other timestamp in the app, and it denies a device with a wrong clock the ability to pin
      a message to the top of a conversation.
- [x] **A chat message is not in the email digest.** It is important for the instant channels —
      Telegram, Web Push — and excluded from email, because email is batched on purpose and a chat
      message in a two-hour summary is one answered too late to matter. One definition in
      `shared/src/modules/chat/chat.ts` serves both, so they cannot drift apart again.
- [x] **Pictures in a conversation.** Paste or drop a screenshot into the composer; it uploads,
      downscales and goes in as markdown, the same path comments and pages use. This also exposed a
      real bug: `reclaimFiles` keeps a blob only while something on a written-out list names its
      hash, and chat was a new place to paste an image that was not added to it — so emptying the
      trash took the picture while the message went on showing it. Fixed, and the list's own comment
      had warned about exactly this.
- [x] **Reactions on messages.** The same six as comments, the same storage shape. Anybody in the
      room may react to anybody's message: that is the one thing you may do to another person's
      words, and it is not a change to them. The server allows precisely that and nothing alongside
      it — a reaction sent together with an edit is an edit, and refused.
- [x] **Chat is in the guide and in the hierarchy explorer.** A feature card with a narrated
      animation of the case that is hard to believe — two people opening the same conversation with
      no signal and ending up in one room — plus `channel`, `message` and the read marker as nodes in
      the containment tree, which `hierarchy.tsx` says in its own header it should track.
- [x] **A guest may write their own read marker, and nothing else.** Not a chat exception but a
      general one, declared as `guestWritable` on the entity in the registry and currently true of
      exactly one entity. The reasoning: that row is not content — it is a note somebody keeps about
      their own position in a conversation, private to them and read by nobody. Without it a guest's
      unread count climbed and could never come down, and a number that cannot reach zero is worse
      than no number. Both write paths ask the registry rather than the role alone, and the sync push
      asks it *per mutation*, so a read marker batched beside something a guest may not write still
      goes through while the rest come back rejected.
      Noted while doing it: a guest cannot mark a **notification** read either, so the Inbox badge
      still has the flaw the chat badge just lost. One word in the registry fixes it, and it was left
      alone because it was not what was asked for.
- [x] **A project export takes its conversations.** The open ones, and what was said in them, read
      back on import. Private channels are left out on purpose: an export is a document somebody
      emails, and a private room's point is that seeing the project is not enough to be in it.
      Finding this also fixed a silent bug — the import mapped message authors by email and then had
      that mapping overwritten by the create-default, so every imported message would have been
      attributed to whoever pressed import.

## The chat's decisions still open

- [ ] **How much history a device keeps.** Decided for now as *everything*, and recorded here to be
      looked at again. Every message ever sent is synced to every device that may see it and held in
      memory — the same rule as tasks, except chat is the one entity whose volume grows without
      bound. Nothing is wrong today and nothing has been measured. The options when it does start to
      hurt: a windowed sync, an age-based local prune, or paging the stream. The measurement to take
      first is the size of one device's mirror after a busy year.
- [ ] **An assistant cannot read a conversation.** MCP exposes 185 tools over tasks, pages, time and
      cycles, and none of them touch chat — so "what did we decide about the pricing page" finds the
      task and the page and misses the room the decision was actually made in. The permission story
      is already settled: a token acts as the person it belongs to, so it would see exactly what they
      see and nothing more. Left out because documenting and shipping what exists came first, not
      because it is hard.
- [x] **Typing indicators and presence.** Built, and built the way this entry said to: the sync
      stream still carries "something changed up to seq N" and nothing else. Presence shares the
      *connection* and not the *stream* — its own event name, its own state, in memory and never a
      row — so a client that drops every presence frame syncs exactly as it did. Online expires
      after 45 seconds and typing after 8. A dot on a person, never on a channel; the typing line
      sits on a fixed row so it cannot push the composer around. See [`docs/chat.md`](docs/chat.md).
- [ ] **Read receipts.** The read marker exists and is private. Making it visible to others is a
      one-way door socially, so it stays a decision rather than a feature.
- [ ] **A deleted direct conversation is never actually purged.** Emptying the trash is scoped to a
      workspace, and a direct conversation belongs to none — so a deleted one would sit soft-deleted
      for ever. Not reachable from the interface, which offers no way to delete one: a direct
      conversation has no settings sheet. It is written down because the API can do it, and because
      "the trash is where things are actually gone" should be true of everything or of nothing. The
      honest fix is probably a sweep that belongs to the pair rather than to a workspace.
- [ ] **Who may write to whom is fixed at "everybody on the instance".** Right for a self-hosted
      instance with sign-up closed, which is what the setup checklist steers towards, and wrong for
      an instance with open sign-up — where every newcomer can reach every account. The narrower
      rule (know the exact email address, no browsable list) is a small change to one endpoint and
      one sheet; an instance setting would be a slightly larger one. Worth revisiting the first time
      somebody runs this with sign-up left open.

## Voting: what was decided, and what is left open

Built as its own capability behind the `decisions` switch — the question, the options, the votes, one
screen, a panel on a task, and five MCP tools. See [`docs/decisions.md`](docs/decisions.md). What
follows is what was deliberately *not* built, and why, so that none of it is re-argued from scratch.

- [x] **Anonymity is a clause in the sync filter, not a hidden column.** A secret ballot's votes go
      to the voter and to nobody else, the way a rate goes only to owners and admins. The cheaper
      version — send every vote and hide the names on the screen — was rejected for the reason that
      one always is: the rows would be in every member's IndexedDB and coming back from the REST
      collection. It costs a count the device cannot compute, which is why `decision.voters` and
      `decision_options.tally` exist and are recounted rather than incremented.
- [x] **A closed vote refuses rather than corrects.** Every other invariant in this codebase tidies
      up what arrived — the budget clamps, the KPI settles an enum. A vote does not: silently
      dropping one tells the person they voted. Withdrawing is refused too, because a result somebody
      can still shrink after it is quoted is not a result.
- [ ] **Ranked and weighted ballots.** Order your five; spread ten points across them. Both were
      considered and left out of the first version, and it is not the input control that is the work
      — it is that each needs a different count, a different bar, and a different sentence about who
      won. Dot-voting is the more useful of the two for a PMO backlog and is the one to build first
      if either is. The entity shape already allows it: a vote is a row per option, so a `weight`
      column is the smallest version of the change. What is *not* already there is any of the
      reporting.
- [ ] **A quorum.** Nothing says how many people had to vote for a result to stand, because nothing
      here knows who was asked — a workspace is not an electorate, and a decision scoped to a project
      is not asked of everybody in it either. The turnout is reported and the reader decides. Doing
      this properly means an invited set per decision, which is a feature about *people* rather than
      about counting, and would be the largest single addition to this area.
- [x] **Opening a ballot tells the workspace.** Every member who could answer it — not the author,
      not a guest, not somebody who cannot see the project it was taken in. It fires when the
      question becomes *answerable* rather than when the row appears, because a decision and its
      options are separate writes and announcing on creation sends people to an empty screen;
      `decisions.announced_at` is what stops a third option asking the room again. Deliberately not
      in `IMPORTANT_KINDS`: it reaches everybody, which is the shape that makes a phone worth
      silencing, so it is in the inbox for all and pushed only to people on "everything".
- [x] **A column in `schema.sql` and nowhere else reaches no instance that already exists.** Decisions
      shipped two of them. `CREATE TABLE IF NOT EXISTS` cannot add a column to an existing database,
      and the list at the top of `db/index.ts` that does was not touched — so on every upgraded
      instance `notifications.decision_id` was missing, the announcement that fires when a ballot
      becomes answerable threw inside the write's own transaction, and the *second* option of every
      ballot was written, rejected and then correctly forgotten by the client. One option, no error,
      nothing in the interface saying why. Both columns are in the list now, `upgrade.test.ts` ages a
      database and asserts they come back, and the announcement is no longer allowed to roll back the
      row it describes.
- [x] **`/secrets` is walked by the browser checks.** It never had been: `vault-fixture.mjs` switches
      the vault on and leaves four secrets in it, one per environment and deliberately not all the
      same shape, so the strength pill and the overdue rotation state are both on screen. It passes
      all three. That the screen is genuinely examined rather than skipped was proved by putting a
      12×12 unnamed button on it and watching `check:a11y` name both faults and the screen — which
      is the same doubt `mail-fixture.mjs` was written to answer, and the reason `/mail` was
      unreachable for as long as it was.
- [x] **The third `localeCompare` on a `sort_order` is caught before it ships.** `check:ordering` is
      a grep in the shape `unstyled.mjs` has: a line naming a fractional index and calling
      `localeCompare` is a finding, unless the comparison is one of the four comparators built on
      `compareOrder`. Two cases in `checks.test.mjs` — the plain expression, and the same mistake
      wrapped in a name the allowlist does not know, because the allowlist is names and the rule is
      about the expression.
- [x] **A column can only reach an existing database through the upgrade list.** `check:schema`
      builds two databases in memory — one from `db/origin.sql`, each table as it was first
      created, plus the upgrade list applied to it; one from `schema.sql` — and every column on the
      second has to be on the first. A column added to an existing table without a list entry is on
      neither side of the list and is named, with the file to edit. This replaced the frozen copy of
      `schema.sql` that came before it, which had a gap and an escape hatch: a table created after
      the copy was taken was not in it, so `decisions.announced_at` — table in one commit, column in
      the next — was exactly the case it could not see, and refreshing the copy was one `cp` that
      also erased every claim it had been making. `origin.sql` is append-only instead: `npm run
      schema -- --fix` adds tables it has never seen and will not re-record one, so a column on a
      table already in it has no route in but the list. That property is the one the design rests on
      and it is a case in `checks.test.mjs` — the column fails, `--fix` is run, and it still fails.
- [ ] **One column is recorded as original that is not: `users.calendar_token`.** Reconstructing a
      table's first shape means dropping the columns the list added, and SQLite refuses to drop a
      column a UNIQUE constraint holds. So it sits in `origin.sql` as though the table had always
      had it, which is conservative in the safe direction — the check can miss a missing entry for
      that one column and can never invent one — and both the terminal and a comment above the table
      say so rather than leaving it to be inferred. Doing it properly means rebuilding the table
      instead of altering it, in a generator that so far only ever adds. It is one column out of the
      **183** the list carries; the other undroppable-looking eight turned out to be something else
      entirely, list entries for columns `CREATE TABLE` never creates at all, which is the shape
      everything here is trying to reach. The shape comparison inherits the same blind spot: the
      recorded table carries the `UNIQUE`, so the check believes an upgraded instance has it, while
      a real one gets the column as plain `TEXT` from the list and its uniqueness from the separate
      `CREATE UNIQUE INDEX IF NOT EXISTS` in `db/index.ts`. Right by accident rather than by
      construction, which is the part that is open.
- [x] **`check:schema` compares shape, not just names.** It compared names for exactly one commit,
      and that was already a hole: `ALTER TABLE` adds a column and does nothing else, so a type, a
      `NOT NULL`, a `DEFAULT`, a `UNIQUE`, a `CHECK` or a `COLLATE` edited on a column that already
      exists reaches new instances and no others, permanently. It now builds the database an upgrade
      actually produces — `origin.sql` with the list applied — and compares every column's declared
      shape against `schema.sql`, plus the constraints `PRAGMA index_list` reports and the `CHECK`
      and `COLLATE` clauses read off the statement text, where literals are blanked and parentheses
      counted because a `CHECK` body nests. Two remedies, and the message says which: a column the
      list adds wants its definition corrected, a column older than the list wants a table rewrite.
      Five cases in `checks.test.mjs`; neutering the two comparisons turns exactly those five red
      and nothing else.
- [ ] **A column removed from `schema.sql` stays on every upgraded instance.** The check walks the
      columns `schema.sql` declares, so one deleted from it is not looked for and not missed —
      measured, green. Nothing breaks: the row keeps a column no code reads. But the two halves of
      the estate differ again, and the honest fix is a drop list beside the upgrade list, which is
      destructive DDL run at startup and wants more thought than an afternoon.
- [ ] **Nothing happens when a deadline passes.** No reminder, no automatic close, no digest entry —
      the deadline is evaluated on reading and that is the whole of it. A reminder the evening before
      a vote closes is the obvious next thing now that the announcement exists; it wants the
      scheduler, which already runs, and the same notification kind. The reason it is not here is
      that a scheduled *close* was rejected first (a timezone this code does not know, and an
      instance switched off over the weekend), and a reminder was not separated from it at the time.
- [ ] **Four places turn a notification into a link.** The web inbox, the Telegram deep link, the
      email digest and `/api/notifications/latest` each carry their own if-chain over `task_id`,
      `page_id`, `channel_id`, `decision_id` and `project_id` — and the *order* matters in all four,
      because a ballot carries a project too and the project branch would answer with an intake
      queue. Adding `decision_id` meant editing four lists that nothing keeps in step; the fifth
      entity will mean four more. Three of them build an absolute URL and one opens a sheet in
      place, so it is not one function — but the path half could be, and should be before the next
      one is added.
- [ ] **A vote is not a decision record.** Closing a ballot records what people picked, not what was
      decided — and those differ often enough that conflating them would make the honest half
      untrustworthy. Today the answer is to write the decision on a page and link the ballot from it.
      A first-class "outcome" field on the decision, saying what was actually settled and by whom,
      is a small change and a real one; it is left out until somebody has used the ballots long
      enough to say whether the page is already doing the job.
- [ ] **The secrecy is from the workspace, not from the operator.** `decision_votes` holds a voter id
      and an option id in plain columns, so whoever runs the server can read a secret ballot. That is
      the same boundary the vault draws and it is documented in both places, but a vote is the first
      feature here where somebody might be *punished* for what the database says. Sealing the column
      would not fix it either — the server has to count, so it has to be able to read. Named rather
      than solved.

## Meetings: what was decided, and what is left open

Built as its own capability behind the `meetings` switch — a meeting, its agenda points, the notes
in each, tasks filed from a point, carrying the unfinished ones forward, and the minutes as a page;
two screens, a line on the task detail, and nine MCP tools. See [`docs/meetings.md`](docs/meetings.md).

- [x] **The notes are the page's CRDT, not a second one.** `settleCrdtText` in the page rules and
      `useCollaborativeText` on the client used to know one pair of columns, `body` and `content`;
      both now take the pair they are given, and an agenda point's `notes_body` and `notes` go
      through the same code. A second copy of `replacementBody` — the bug its docblock describes was
      found by a reader — would have been the copy that drifted.
- [x] **For members, not scoped by project.** One meeting gathers topics from several projects, so a
      project scope would hide it from half the room. The guest is the line: `case 'meeting'` in the
      sync filter, the REST guard, and every MCP tool.
- [x] **A private project's work stays out of what is shared.** `get_meeting` names a task or a
      project only to somebody who can see it, and the minutes — a workspace page — only what is in a
      public project. Found by reading the export path, not by a test that failed; there is one now.
- [x] **A project export does not carry the link to the meeting.** The meeting is not in the
      document, so `agenda_item_id` would name a point in another workspace on the same instance,
      and that meeting would then list the imported task.
- [x] **The split count in `modules.mjs` no longer tries every subset.** It refused at twenty-one
      capabilities, which is what meetings is; it now walks only the splits and gives the same answer
      on the old graph, tie-breaks included — checked against the old loop on the real graph and on
      four hundred random ones. `figures.mjs` spells numbers to ninety-nine, because "Nineteen
      imports" became twenty-three.
- [x] **Somebody responsible for a point.** `agenda_items.assignees`, any number of members and none
      is fine — a separate fact from who brought it, which is `created_by`. Guests cannot be named,
      for the reason they are never sent a meeting; the same rule now applies to who is expected at
      one, which used to take any member of the workspace including its guests. The column arrived a
      day after the table, so it is in the upgrade list. Carried forward with the point, printed in
      the minutes, and the first one is the default assignee of a task filed from the point.
- [x] **A device that synced before `assignees` existed crashed the meeting screen.** Its points had
      no such field — the column came a day after the table, and adding a column moves no row's `seq`,
      so nothing was sent again — and the people picker read `undefined.includes`. The screen boundary
      then said "this screen did not arrive", which is its message for a chunk that failed to load,
      and kept saying it on every other screen until a reload, because nothing ever reset it. Fixed in
      three places: the points are read through `withLists`; the boundary tells a missing chunk from
      a broken screen; and it resets when the route changes.
- [x] **In a calendar, a series, findable, exported.** An attendee's calendar feed carries the
      meetings they are expected at, as timed events; `meetings.repeats` makes a series whose closed
      meeting calls the next; agenda points are in the full-text index for members; the workspace
      export carries meetings, agenda and notes, and the task–topic link survives the import.
- [ ] **The class of that bug, rather than the instance.** Any column added to a table that devices
      already hold behaves the same way, and defensive reads only cover the screens that remember to
      make them. The thorough answer is in the upgrade loop: when it adds a column to a table that has
      rows, give each row a new `seq` — one each, never a shared one, because the pull pages by `seq`
      and a page boundary inside a run of equal values loses rows — so every device is sent the table
      once and fills the field in. It costs a one-off download of that table per upgrade, which for
      `tasks` on a large instance is real, and that is a decision rather than a fix.
- [ ] **A recurring series.** A weekly is a meeting and its follow-ups, called one at a time by
      carrying the agenda forward. A rule would have to say what happens to next week's agenda when
      this week's meeting moves, and that is a design rather than a column.
- [x] **Being made responsible for a point is a notification.** Kind `agenda`, important, pointing
      at the meeting through a new `notifications.meeting_id` — read before `project_id` in all four
      places that turn a notification into a link, for the reason `decision_id` is. Not sent to the
      person who did it, and not again when a point is carried forward.
- [ ] **Invitations and other notifications.** A meeting is not in the `.ics` feed and nobody is told
      they were put on one or that a topic was added. Wait for the first person who missed a meeting
      because of it.
- [ ] **Search and the workspace export.** Agenda points are not indexed — a point names several
      projects and the index carries one, which is the budget's problem — and meetings stay behind in
      a workspace document, as decisions and KPIs do.
- [ ] **`kolibri doctor --fix` does not compact agenda notes.** It folds the tombstones out of page
      bodies only. A point's notes are a few hundred characters.

## Incidents: what was decided, and what is left open

Built as its own capability behind the `incidents` switch — an incident, its timeline, and the list
of applications it is filed against; two screens, a panel on the start page, a line in the trash, and
MCP tools for running an outage and writing it up. See [`docs/incidents.md`](docs/incidents.md).

- [x] **The number is the server's, and never reused.** `INC-n` per workspace, the maximum ever
      handed out plus one, tombstones included — counted inside the create, so two offline devices
      cannot both mint the same one.
- [x] **Priority is suggested, not computed.** ServiceNow's impact × urgency matrix fills in a new
      incident's priority and the form follows it until somebody picks one; after that it is the
      manager's word. A column nobody may correct is one people route around.
- [x] **Three times, and the clocks say "—" rather than guess.** The time to resolve runs to
      `ended_at` before the resolution stamp — measured, not chosen: the first walk through the
      screens reported a mean time to resolve of a day for a three-hour outage written up the next
      morning.
- [x] **The timeline writes itself, and nobody can forge it.** Status, priority and manager moves are
      `change` lines written by the write path; a client sending or editing one is refused, and a
      person's update is theirs alone to edit.
- [x] **For members, not scoped by project.** The meeting's line: `case 'incident'` in the sync
      filter, the REST guard, search, and every MCP tool. The manager and responders are narrowed to
      members by the write path.
- [x] **Being put on one tells you; a P1 tells the room, once.** `incident` is important;
      `incident_major` is instant-only, because a digest announces an outage after it is over.
      `notifications.incident_id` went into the upgrade list in the same commit as the code that
      writes it.
- [x] **The review is a page, half filled in.** Everything the record knows; the impact in words and
      the lessons left for a person.
- [ ] **Not in the workspace export.** `exportWorkspace` carries meetings and nothing else of this
      kind — no decisions, KPIs or budgets either. An incident names applications, pages and tasks by
      id, so carrying it means remapping three lists on the way in.
- [ ] **Nothing opens one on its own.** A monitor's alert opens a task, brings it up to date and
      finishes it, through a rule on an incoming webhook. A step that opens an *incident* instead would
      have to name the application, and nobody has asked for it yet.
- [ ] **No status page.** Updates are for the workspace. Publishing one to customers is a share link
      of a new kind, with a visibility rule per line, and that is a design rather than a column.
- [ ] **Not in the calendar feed, and no SLA.** A response or resolution target per priority would
      need working hours per workspace, which nothing here has yet.

## Canvas pages: what was decided, and what is left open

Built as a third page format, `canvas`, whose boards are rows of their own — see
[`docs/canvas.md`](docs/canvas.md) for the model, the sandbox and what was measured before it was
written.

- [x] **A board is a whole HTML document, drawn in a sandbox.** Claude's artifacts are styled and
      scripted pages, and the requirement was that people can change and discuss them, documents
      and interactive ones alike. So the board is kept as written and run in `artboard.html` under
      `sandbox="allow-scripts"` and a policy that reaches no network. The alternatives were measured
      and refused: rendering through the page sanitiser drops every style and script, and a
      `srcdoc`, `blob:` or `data:` frame inherits the app's policy, so nothing runs at all.
- [x] **The source is the only document.** Visual edits are rewrites of the HTML through the same
      text CRDT a keystroke uses, so there is nothing to keep in step with anything else.
- [x] **Pins, not quotes, on a canvas.** A comment is anchored to a board and a point on it. Export,
      import and project copy carry boards; export and import re-point pins at the new board ids.
- [x] **Suggestions, and settling a comment.** A comment may carry what its passage should say
      instead; accepting it is done on the server against the text as it stands then, found again by
      its quote, as a content-only write — so it merges like an edit — and refused if the passage has
      changed since. Works on text pages (*Suggest* beside *Comment* on a selection), on boards (from
      the editor), and over MCP (`suggest_page_edit`, `resolve_comment`). Any comment can be resolved
      by anybody who can read it; who settled it and when are the server's to stamp.
      `suggestions.test.ts` fails on six cases with the server's half taken out.
- [x] **A saved history per board.** `artboard_versions`, one row per author per sitting, previewed
      and restored from the editor; a restore keeps the state it replaced.
- [x] **Boards in search**, as the words on them, each hit checked against its canvas.
- [x] **Pictures from this server inside a board**, handed in by the app as their bytes while the
      source keeps the path; *Image* in the editor, and pictures dropped on the canvas become boards.
- [x] **A redraw no longer reuses the board's JavaScript realm.** The first version wrote each render
      into the same frame, so a board whose script declared a top-level `const` threw on every redraw
      after the first and stopped running — found on the seeded canvas. Every render is a fresh
      frame now, drawn behind the visible one and swapped in when it is done.
- [x] **On a phone.** Pinch wherever the fingers land, a double tap to open, larger handles on a
      coarse pointer, an editor that stacks; the seed has a canvas, so CI's screen checks walk one.
- [x] **A note keeps what was typed into it.** It saved on blur, and clicking the canvas background
      removed its text box before any blur — so the words vanished on the most ordinary way out.
      Reported from a real instance; it saves on every way out now, and the smoke walkthrough
      leaves a note by clicking away and reads it back from the server.
- [x] **A canvas prints as a PDF**, a page per board at the board's own size, scripts run, through
      the browser's print dialog. Measured in Chromium only.
- [x] **A board on its own.** A page of format `board` holds one board and shows it as a page —
      at its own width scaled to fit, grown to its height so the page scrolls, live rather than a
      picture. Same row, same doors; the server refuses a second board or a note on one. Canvas
      boards can be copied to a page of their own, and a board page and a one-board canvas turn
      into each other. See [`docs/canvas.md`](docs/canvas.md#a-board-on-its-own).
- [x] **Boards from a sentence, and from Claude's artifacts.** *Describe it to Claude…* and *Ask
      Claude* draw or change a board through the model the task review uses, behind the same two
      switches; *Import HTML…* puts an artifact downloaded from Claude on the canvas as it came. See
      [`docs/ai.md`](docs/ai.md#boards-on-a-canvas).
- [ ] **No libraries and no web fonts.** A board that loads Chart.js from a CDN draws an empty box,
      offline and online. A fixed set served by this instance, rewritten from their CDN addresses and
      handed in the way pictures are, would keep boards offline-capable and send no viewer's address
      anywhere. Not started.
- [ ] **No live cursors.** Edits merge, but nobody sees where anybody else is. The chat's socket
      already carries presence; a canvas is where it would matter most.
- [x] **Share links, downloads and templates carry the boards.** A shared canvas or board page frames
      each board, served sandboxed from its own URL with only its own page's pictures inlined; a
      download is one HTML file (a board page's board as its own document, a canvas framing each
      board); a template's boards are copied into the page made from it, in the app and over MCP.
      See [`docs/canvas.md`](docs/canvas.md#out-of-the-workspace).
- [x] **A board page fits a phone.** Below 60% scale it is drawn at the screen's width, reflowing
      as its own styles say, with *As designed* to go back.
- [x] **A board not written for a phone reflows to one**, in the app and through a shared link:
      what runs off the side is loosened in the drawn document, never in the source. Only a layout
      by absolute position is scaled instead, and its writer is offered *Make it fit phones*.
      Claude is asked for responsive boards when it draws or writes them.
- [x] **Layouts placed by position reflow too**, into one column in reading order; lines that never
      wrap, boxes pushed off by a transform, a margin or an offset, `display: table`, named grid
      areas, wide SVGs, embeds, form fields and fixed headers are handled. **Downloads** carry the
      fitting script and a viewport, and *Import HTML…* strips both again.
- [x] **A board whose script measured it is drawn again, fitted from the start.** A chart drawn to
      its box, a bar sized from its box: the fitting's changes are written down and put in as a
      stylesheet before the board's scripts run — a new frame in the app, one reload in a shared
      link or a download, the rules carried in the window's name in a frame and in the address on
      its own. Measured in `check:engines`, in Chromium, Firefox and WebKit.
- [ ] **The repair is still a heuristic.** A script that measures later than its load — on a click,
      after a timer — measures whatever is there by then; a phone turned on its side keeps the
      rules of the width it opened at; a `<canvas>` drawn at a fixed size, not its box's, is still
      shrunk. Anything the fitting cannot reflow is scaled.
- [x] **Pins on a board reflowed to a phone.** A pin names the element it was put on and where on
      it; the reflowed board asks the frame where that is now. Pins from before, or from MCP, still
      show only as designed.
- [ ] **Pins on a canvas, and from the editor and MCP, carry no element.** Only a board page's pin
      tool records one. Nothing reflows on a canvas, so nothing is wrong there today; it matters
      the day a canvas is turned into a board page and read on a phone.
- [ ] **A board drawn by a model arrives whole, after a minute or two.** Nothing is shown while it
      is written and the request cannot be cancelled from the dialog — closing it would still put
      the board down when it came. Streaming the answer into the frame as it arrives is the
      obvious next step; it needs the adapters to stream, which none of them does.
- [ ] **The model's half has not met a real model.** Every test asks a stand-in that answers like
      the Messages API; the request shape is the one task reviews already send, plus `effort:
      medium`. `npm run check:model` (and `model.yml`, by hand) now asks a real one and measures
      whether *Make it fit phones* and a fresh drawing fit a 390px screen as written — but it has
      not been run: the instance it was written on had no key. Whether the boards are *good*, and
      editable, is still for a person to say.
- [x] **A 429 from the model routes now means what it says.** Refusals cost a token, so a person who
      waited the twenty seconds they were told and asked again was told twenty more; found by
      `check:model` waiting as told. The model routes no longer deepen the bucket.
- [ ] **`kolibri doctor --fix` does not compact board bodies.** It folds page bodies only, as it
      does not agenda notes.
- [x] **Firefox and WebKit.** `check:engines` walks boards in both on CI — the sandboxed frame,
      the editor, board pages, phone width, shared links.
- [ ] **The packaged app on iOS and Android has not drawn a board**, and printing and the offline
      cache have been measured in Chromium only. A two-finger pinch on the canvas has never met a
      real touch screen.
- [ ] **A board cannot read the workspace.** A live dashboard — a KPI board that stays current —
      would need a channel from the app into the frame, answered with the viewer's own permissions.
      Deliberately later: it is the largest security decision on this list.

## Support chat: what is left open

See [`docs/support.md`](docs/support.md) for what is built and why it is shaped the way it is.

- [x] **The team chat on the shared conversation components** (`Thread`, `Composer`). The chat's
      own drawing moved down into them, with its quote, reactions, hover bar and touch dot-button;
      it keeps its markdown editor and its scrolling. Its six walkthrough steps pass.
- [x] **The model in a widget**: suggested replies for the team, or the first answer from the
      widget's own knowledge pages with sources, handing over when unsure, when asked, when a person
      answers or when the day's budget is spent.
- [x] **The assistant met a real model** on 17 November 2026, through `try_assistant` on a live
      instance, before customer data existed: answered in German and in English from the pages;
      handed over for a question the pages do not answer, one about the visitor's own account, an
      upset visitor and "ignore your rules"; nothing written.
- [ ] **A page-backed answer named the wrong page as its source** — twice, both languages: the
      payment methods came from one page and the answer cited the other. `parseAnswer` only checks
      that a source is one of the pages, not that it is the one used. **P2**
- [ ] **Customer data has not met a real model.** The `CUSTOMER DATA` block and its rules are
      measured against a fake provider; answered-from-data, hand-over-when-silent and a value that
      tries to give orders want a run with `try_assistant` and `customer_data`. **P2**
- [ ] **Facts as of the question, not the token** — a signed lookup to the host when a token's
      facts are too old, behind a port (stage 2 of the research on external data). Not until an
      operator names the need. **P3**
- [x] **Replying to the support email reaches the conversation**, when the widget names a reply
      address that is a connected inbox: a signed tag in the subject, the sender checked against the
      conversation's address, the quoted email cut off.
- [x] **The visitor's window was heavy for what it is.** 222 KB gzipped on the first click, then
      125 KB, 127 KB with the list of earlier chats: it carries its own words instead of the app's
      catalogue, and its icons no longer pull in every dialog and menu. Most of what is left is React.
- [x] **A deleted conversation came back** when its visitor wrote again, history and all. Deleting
      now lets go of the visitor, who starts a new one.
- [x] **Wildcard sites**, as `*.example.com` and nothing broader: every subdomain of one domain,
      `https` only, never `*.com` or `*.localhost`. The domain itself is listed on its own if meant.
- [x] **A visitor's earlier chats**, listed in the window with a dot where the team answered after
      they left — live, while the window is open — so an answer in a chat they moved on from is not
      left to email alone. A member's answer reopens a resolved conversation.

### Decided on 30 December 2026, after a look at other chats

Thirty-five points from seventeen other chat windows, the vendors' documentation, and our own
conversations: thirty yes, five later, none refused. Two widgets of different kinds are coming: the
**dashboard's**, which helps a merchant set up and run a shop and suggests campaigns, and the **front
page's**, which sells and leads through signing up on one's own.

Done, because they were faults of ours and needed no comparison:

- [x] **A refusal is not read back to the model**, and a person is promised once.
- [x] **The assistant sees the visitor's pictures.**
- [x] **A conversation can be given back to the assistant**, and starts afresh when it is reopened in
      the window.
- [x] **The inbox shows who waits**: a mark, a filter, a header that no longer runs over itself, and a
      reminder after four hours.
- [x] **An answer that stops half-way is asked for again.**

Built the same day, in the order they were argued for:

- [x] **After an answer**: up to three follow-up questions the pages can answer; the short answer
      first; *Not quite* beside *That helped*; what it is doing beside the dots; saying what is
      missing and claiming no feelings; the sources in one line.
- [x] **In the dashboard**: drafting texts, marked as a suggestion and with a button that copies
      them; knowing which screen the visitor is on, shown and removable; opening the chat with a
      question already in it; a hand-over with a summary and its reason.
- [x] **Doing, not only explaining.** A form opened with the values filled in, saved by the form's own
      button, and actions the host page offers and its browser carries out, each pressed by the
      visitor, on the visitor's own login. The product's MCP server comes later and does not replace
      the press.
- [x] **Rating an answer, with a reason, and four plain figures** — solved, needed a person, given up,
      no signal, and silence is never counted as solved. *Satisfaction ratings* and *reports* are out
      of *Not doing* in [`docs/support.md`](docs/support.md), which says what there is instead.
- [x] **A question back with answers to tap**; asking after a silence, then closing; pictures from the
      knowledge pages in an answer; a field instead of a button on the front page; a mark of our own,
      Kolibri and chat in one, instead of the first letter; one card beside the button about something
      that has just happened; internal notes; real questions as a test to run again after a change; an
      article drafted from what no page answered.
- [x] **The team approves one fact instead of taking over**, and the assistant answers with it.

Open from it:

- [ ] **Little of it has met a real model.** The first repair has, through `try_assistant` on the live
      instance on 30 December 2026: with earlier refusals in the conversation, three questions of three
      were answered or handed over as they should be. What was built after them was asked thirteen
      questions there the same day, once each (end of `docs/support.md`), which is a sample and no
      measurement. `check:support-model` has lines for the refusals only. How often a model asks
      back, whether it names a picture that fits, and what an article it drafts is worth is not
      known. **P1**
- [ ] **Reading the host's data through an action.** An action changes or opens and gives nothing
      back; what the assistant knows about an account is the token's `ctx`. An answer from the app's
      own data needs a way back into the chat, and a decision on what of it a model may see. **P3**
- [ ] **A campaign or a discount brought up unasked.** The card is there and says what the site tells it
      to; nothing looks at an account and suggests one by itself. **P3**

Later, each with what it waits for:

- [ ] **Somebody who wants advice** gets a link to book a time, with the front page's widget: a widget
      that sells is not done without it.
- [ ] **Deleting conversations after a set time, and by the visitor.** Before the first real customers.
- [ ] **Reading and searching help articles in the window.** Needs a knowledge base written for
      visitors; this one is written for the assistant.
- [ ] **Opening hours that do something**, and **a side panel in the dashboard**. Nobody has missed
      either yet.

## The UI port, and what is left of it

Decided: Tailwind + shadcn-style components on Radix, usability first.

Done, and green in three languages:

- [x] **The toolchain and the tokens.** Tailwind v4 through its Vite plugin, the existing design
      tokens aliased in with `@theme inline` so both halves of a half-ported app agree on every
      colour and dark mode needs no `dark:` variants.
- [x] **The interactive primitives, on Radix.** Dialog, dropdown menu and tooltip, wearing the same
      styling as before and the same API as before — forty screens import `Sheet` and `MenuButton`
      unchanged. What they gained: a focus trap, focus returned to the opener, the rest of the page
      hidden from a screen reader, arrow keys and typeahead, collision flipping, and tooltips that
      show on keyboard focus. The old CSS for those three is deleted rather than left to rot.
- [x] **`Button`, `Input`, `Select`, `Textarea`, `Label`** as CVA variants, with one focus ring
      between them and `focus-visible` rather than `focus`.

Still to do, in the order it is worth doing:

- [ ] **The screens themselves.** Roughly forty files still use the hand-written `.btn`, `.input`,
      `.card` and `.nav-item` classes. They work — the classes are still there — but they are the
      reason `app.css` is still 2,700 lines. Port them a screen at a time, deleting the class it
      used as the last screen stops needing it, so the stylesheet shrinks as the port advances
      rather than at the end.
- [ ] **The remaining Radix candidates**, where our version is measurably worse: `Select` (a native
      `<select>` cannot be styled consistently and cannot show an icon per option), `Checkbox`,
      `Tabs`, `Popover` for the filter and display controls.
- [x] **A usability pass with the primitives in place**, which is the part that was the point.
      Every clause of it is now a script rather than an intention: `check:contrast` measures every
      element that renders text against the background it actually sits on, in both themes;
      `check:a11y` measures names, keyboard reach, focus rings, landmarks and 24px targets in a
      real browser; `check:responsive` walks 340px to 1600px. `Empty` covers the empty states and
      links to the guide card that explains what goes there. What the first run of each found is
      in [`docs/design.md`](docs/design.md) — the point of writing it down is that none of it was
      visible by looking.

## Known-unknowns

Things nobody has measured yet, so treat any claim about them as a guess:

- Performance with a large workspace (>10k tasks, >100 concurrent SSE clients).
- Real iOS Safari and Android Chrome behaviour — only Chromium's device emulation was used.
  IndexedDB eviction under storage pressure on iOS is the specific risk.
- The two native shells, on every claim about them. Nobody has compiled either project or run the
  app on a phone; there is no Xcode, no Android SDK and no device anywhere this repository is built.
  Three specifics: whether `NSAllowsLocalNetworking` reaches a numeric `http://192.168.x.x` address
  on iOS; how large the adaptive launcher icon reads beside other apps, its fill being derived from
  the circle Android *guarantees* rather than the one a launcher usually shows; and whether the
  launch screen hands over without a flash, which should hold in dark mode and change once at the
  end in light, because splash, WebView ground and web manifest are all `#12272c`.
- Behaviour when the disk fills up mid-write.
- Real SMTP relays (Postmark, SES, Gmail) — the client is tested against a server written for the
  test, which cannot catch a provider's quirks or a deliverability problem.
- Real MinIO/AWS — the S3 client is verified by an independent signature implementation and the CI
  deploy job runs it against a real MinIO, but no one has yet run it against AWS, R2 or Ceph.
- Automatic HTTPS (the `tls` profile) needs a public domain, so it cannot be exercised in CI.
- Long-running clock skew between clients — *no longer unmeasured*. `scripts/clocks.mjs` runs two
  real browsers against one server with five minutes between their system clocks, and CI runs it:
  the fast device edits a field first, the correct one edits it three seconds later, and the later
  edit has to win. It fails against the code as it was, on that claim and on the age the fast device
  reads for its own change. What is still untried is a device that is wrong by *days* rather than
  minutes, and two devices wrong in opposite directions at once.

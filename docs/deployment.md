# Deployment

```bash
docker compose up -d --build
```

That is the deployment. Everything below is detail.

## What comes up

| Service | Published on | Purpose |
|---|---|---|
| `kolibri` | `127.0.0.1:4000` — `KOLIBRI_BIND` to widen | the app |
| `minio` | `127.0.0.1:9000`, console `127.0.0.1:9001` | uploads; the bucket is created by the app on boot |
| `caddy` | `:80`, `:443` — profile `tls` | automatic HTTPS for `KOLIBRI_DOMAIN` |
| `mailpit` | `127.0.0.1:8025` — dev overlay only | a capture inbox for trying email out |

The app waits for the object store instead of crash-looping if MinIO is slow to start, creates the
bucket itself, and — if `KOLIBRI_ADMIN_EMAIL`/`KOLIBRI_ADMIN_PASSWORD` are set — creates the owner
account and its first workspace. All of that is idempotent, so restarts and redeploys converge
rather than duplicate. `GET /api/health` reports `"ready": true` once it is done.

Two things to set before this is more than a local experiment:

1. `KOLIBRI_S3_SECRET_KEY` — it is also the MinIO console password.
2. `KOLIBRI_SMTP_URL` — email is off until it points at a relay. Notifications still work; they
   live in the in-app inbox. See [`notifications.md`](notifications.md).

To try email locally, add the dev overlay — it runs a capture inbox and points the app at it:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build   # inbox on :8025
```

A capture inbox is never presented as working delivery: the log warns on boot, `/api/health`
reports `"mail": "test-inbox"`, and the settings screen shows a banner.

For the smallest possible install — one container, uploads on the volume, no mail —
`docker compose -f docker-compose.lite.yml up -d --build`.

## Environment

### Or from inside the app

Everything in the **Email**, **Telegram** and **Model** sections below can also
be set in *Settings → Server*, by the account that holds the instance — the
first to sign up, or the one `KOLIBRI_ADMIN_EMAIL` created — and so can where
the [backups](#backups) go: a bucket, an address, the hour. Each group has a
button that tries it: a test message through the relay, `getMe` against the bot
token, one question to the model, an object written to the backup bucket and a
message sent to the backup address — with an attachment, unless that address
only hears about failures. The backup test answers for each place on its own line.

Two rules, both visible on the screen:

* **What is typed there wins over the environment**, and every field says where
  its current value came from. Clearing a field hands the setting back to
  whatever the container was started with.
* **A change takes effect immediately.** The mail worker and the Telegram poller
  are restarted with it; nothing waits for a redeploy.

The field names are the variables' own — `KOLIBRI_SMTP_HOST` is printed beside
the label — so moving a setting from a compose file to the screen, or back, is
the same name in both places. Secrets typed there are stored encrypted under the
instance secret, which lives in `.secret` beside the database rather than in it,
and are never sent back to the browser.

That makes the environment the right place for a deployment you build from a
file, and the screen the right place for the relay somebody needs on a Sunday.

### First-run provisioning

| Variable | Default | Meaning |
|---|---|---|
| `KOLIBRI_ADMIN_EMAIL` | empty | Creates the owner account on an empty database. Without it, the first person to sign up owns the instance. |
| `KOLIBRI_ADMIN_PASSWORD` | empty | Required with the above; at least 8 characters or the bootstrap is skipped with a warning. |
| `KOLIBRI_ADMIN_NAME` | `Owner` | Display name for that account |
| `KOLIBRI_WORKSPACE_NAME` | `Kolibri` | Name of the workspace created with it |
| `KOLIBRI_SEED_DEMO` | `false` | Fill an empty database with the demo workspace |

### Core

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `4000` | Listen port inside the container |
| `KOLIBRI_SECRET` | generated | Signs sessions and API tokens. Generated once and stored in the data volume if unset. **Changing it signs everyone out.** |
| `KOLIBRI_PUBLIC_URL` | empty (also in both compose files) | Absolute base URL. Invite links, email links, and **every address in the OAuth metadata**. Set it — see below |
| `KOLIBRI_ALLOW_SIGNUP` | `true` | Set to `false` once the team has accounts; invites still work |
| `KOLIBRI_MAX_UPLOAD_MB` | `25` | Per-file upload ceiling |
| `KOLIBRI_SESSION_DAYS` | `60` | Browser session lifetime |
| `KOLIBRI_DATA_DIR` | `/data` | SQLite file, uploads, generated secret |
| `KOLIBRI_LOG_LEVEL` | `info` | `debug` `info` `warn` `error` |
| `KOLIBRI_DEFAULT_LOCALE` | `en` | Language for notifications and emails to someone who has not picked one (`en`, `de`). See [`i18n.md`](i18n.md). |
| `KOLIBRI_TRUST_PROXY` | `true` (`false` in the lite stack) | Read the client address from `x-forwarded-for`. Correct behind the bundled Caddy or a PaaS proxy; **wrong if the container is published directly**, where every client can then pick its own address. `docker-compose.lite.yml` publishes port 4000 itself with nothing in front, so it defaults the other way. See below. |
| `KOLIBRI_ALLOW_PRIVATE_WEBHOOKS` | `false` | Let outgoing webhooks and push endpoints reach private addresses (loopback, RFC 1918, link-local). Off by default; see [below](#what-the-server-does-to-protect-itself). |
| `TZ` | `UTC` | Affects date rendering on the server side |

### Email (optional — see [`notifications.md`](notifications.md))

| Variable | Default | Meaning |
|---|---|---|
| `KOLIBRI_SMTP_URL` | empty | `smtp://user:pass@host:587` or `smtps://…:465`. Empty means in-app notifications only. |
| `KOLIBRI_MAIL_FROM` | `kolibri@localhost` | Envelope and header sender — use a domain you control |
| `KOLIBRI_MAIL_FROM_NAME` | `Kolibri` | Display name |
| `KOLIBRI_MAIL_REPLY_TO` | empty | Optional `Reply-To` |
| `KOLIBRI_MAIL_BATCH_SECONDS` | `120` | How long notifications are collected before one summary mail goes out |
| `KOLIBRI_MAIL_MAX_ATTEMPTS` | `6` | Retries before a message is marked failed |
| `KOLIBRI_SMTP_INSECURE` | `false` | Accept a self-signed certificate on an internal relay |
| `KOLIBRI_SMTP_ENCRYPTION` | from the port | `starttls` \| `tls` \| `none`. Required, not attempted — a relay that does not offer STARTTLS gets no message rather than a plaintext one |
| `KOLIBRI_SMTP_HOST` / `_PORT` / `_USER` / `_PASS` | empty / `587` | The same relay set piece by piece instead of as a URL |
| `KOLIBRI_SCALEWAY_SECRET_KEY` | empty | Send over Scaleway's Transactional Email API instead of SMTP — for hosts that block outbound SMTP ports |
| `KOLIBRI_SCALEWAY_PROJECT_ID` | empty | The Scaleway project the key belongs to |
| `KOLIBRI_SCALEWAY_EMAIL_URL` | fr-par endpoint | The regional API endpoint; `fr-par` is the only region the service runs in |
| `KOLIBRI_MAIL_TRANSPORT` | whichever is configured | `smtp` \| `scaleway`, when both are |

`KOLIBRI_PUBLIC_URL` must be set for the links in those emails to point anywhere useful.

### Set `KOLIBRI_PUBLIC_URL`, and check what it produced

Not only for links. **Three things** are built from it, and all three go quiet rather than loud when
it is wrong:

- **`issuer` in the OAuth metadata.** A client is *required* to reject metadata whose issuer does not
  match the URL it fetched the document from (RFC 8414 §3.3). A connector then reads all three
  documents, refuses them, never calls the registration endpoint, and reports that registration
  failed — with nothing in the server log to look at, because from the server's side nothing broke.
- **`Secure` on the session cookie.** Without it a browser will send the session token over plain
  HTTP.
- **`Strict-Transport-Security`.** Only sent where there is TLS to insist on, so a laptop is never
  locked to https by a header it cannot honour.

Without it, the scheme is inferred: `x-forwarded-proto` from the proxy if it sends one, then the
socket, and failing both a bare hostname is assumed to be TLS while a host with a port is assumed to
be somebody's laptop. That inference is right in the common cases and it is still an inference.

A value is believed over any inference, so an `http://` one behind a proxy that forwards `https`
gets all three wrong. The server logs a warning on the first request where the two disagree, and
another if a proxy forwards `https` while the variable is empty.

One command says whether it is right on your instance:

```bash
curl -s https://your-host/.well-known/oauth-authorization-server | jq .issuer
# "https://your-host"   ← must be exactly the URL you just typed, https and all

curl -sI https://your-host/api/health | grep -i strict-transport
# strict-transport-security: max-age=15552000
```

Both come from one function, so if one is right the other is.

### Single sign-on (optional)

Kolibri speaks OpenID Connect — the authorization-code flow with PKCE, and
nothing else: no implicit flow, no SAML, no refresh tokens held on the server.

SAML and LDAP are not on the list. SAML means verifying XML digital signatures,
which means XML canonicalisation — a specification with a long history of
signature-wrapping bugs in libraries maintained by people who work on nothing
else; LDAP means an ASN.1/BER client. Both are security-critical parsers well
past what a project with no runtime dependencies can honestly carry. Every
provider named below speaks OIDC, and an LDAP directory reaches Kolibri through
one of them. If yours speaks SAML and nothing else, put a broker in front of
it — that is a better answer than a hand-rolled signature verifier here.
Anything with a discovery document works — Keycloak, Authentik, Authelia,
Zitadel, Entra ID, Google Workspace, Okta.

Register Kolibri at your provider as a **confidential web application** with the
redirect URI `https://your-domain/api/auth/oidc/callback`, then:

| Variable | Default | Meaning |
|---|---|---|
| `KOLIBRI_OIDC_ISSUER` | empty | Issuer URL, e.g. `https://id.example.com/realms/main`. Empty disables single sign-on entirely. |
| `KOLIBRI_OIDC_CLIENT_ID` | empty | Client ID from the provider |
| `KOLIBRI_OIDC_CLIENT_SECRET` | empty | Client secret; keep it out of the compose file and in the secret store |
| `KOLIBRI_OIDC_SCOPE` | `openid email profile` | Scopes requested. `email` is required — it is how an account is matched. |
| `KOLIBRI_OIDC_LABEL` | `Single sign-on` | What the button on the sign-in screen says |
| `KOLIBRI_OIDC_AUTO_CREATE` | `true` | Create an account for anybody the provider vouches for. Set `false` to admit only people invited first. |
| `KOLIBRI_OIDC_ONLY` | `false` | Hide the password form, and refuse password sign-in and sign-up server-side |
| `KOLIBRI_OIDC_ALLOWED_DOMAINS` | empty | Email domains that may sign in through the provider, comma-separated and matched exactly. Empty admits whoever the provider vouches for. |
| `KOLIBRI_OIDC_DOMAIN_CLAIM` | empty | A claim that must also name one of those domains — the organisation the account belongs to, as opposed to its address. Google's is `hd`. |
| `KOLIBRI_OIDC_PROMPT` | empty | Passed to the provider as OpenID Connect's `prompt`. `select_account` lets somebody signed into a private account choose the work one. |

`KOLIBRI_PUBLIC_URL` should be set: the redirect URI is built from it, and a
provider will refuse a redirect URI it does not recognise.

Accounts created this way carry no password, so they can only be signed into
through the provider. An address is accepted only if the provider marks it
verified — otherwise anyone who can type their own address at the provider could
claim an existing Kolibri account. Turning `KOLIBRI_OIDC_ONLY` on closes the
password door for accounts that still carry one from before the switch, so make
sure the provider can actually let you back in before you set it.

An invite link works through the provider too. Somebody without an account who
opens one and continues with the provider gets an account from the invite —
its workspace and its role — whether or not `KOLIBRI_OIDC_AUTO_CREATE` is on,
and lands in the app with the invite already accepted. That is how people are
added once `KOLIBRI_OIDC_ONLY` has closed the form that used to take the invite.
The domain list and the group gate still apply: an invite does not let in an
address the provider path would otherwise refuse. Somebody who already has an
account is taken on to the invite and joins by pressing *Join*, as before.

#### A provider anybody has an account at

A company directory only holds the company, so "whoever the provider vouches
for" means colleagues. Google, Microsoft and the like hold everybody: with
`KOLIBRI_OIDC_AUTO_CREATE` on and nothing else set, any of their accounts gets
one here — and on an instance with a single workspace, joins it. Name the
domains that may sign in. For Google Workspace:

```bash
KOLIBRI_OIDC_ISSUER=https://accounts.google.com
KOLIBRI_OIDC_LABEL=Google
KOLIBRI_OIDC_ALLOWED_DOMAINS=example.com
KOLIBRI_OIDC_DOMAIN_CLAIM=hd           # the account belongs to the Workspace, not only its address
KOLIBRI_OIDC_PROMPT=select_account     # people are often signed into a private account too
```

`hd` matters because an address is not an organisation: a private Google
account can be registered under a work address, and its token carries the
address but no `hd`. Marking the OAuth consent screen *Internal* in the Google
Cloud console refuses those at Google's end as well; the list here is what
still holds if somebody switches it to *External* later.

#### Moving an account to another address

Everything an account has done — its tasks, comments, time, messages, roles and
sessions — hangs off the account, not its address, so moving somebody from a
private address to the one the provider vouches for keeps all of it:

```bash
docker compose exec kolibri kolibri rename-email ada@private.example ada@example.com
```

The password still works, under the new address. Devices show the new address
on their next sync. Do it **before** that person first signs in through the
provider: with `KOLIBRI_OIDC_AUTO_CREATE` on, that sign-in makes a second,
empty account for the new address, and the command then refuses — it will not
merge two accounts. Setting `KOLIBRI_OIDC_AUTO_CREATE=false` until everybody
has been moved closes that gap.

#### Which workspace, and which role

By default an account made through the provider joins the instance's **only**
workspace, because a company directory pointed at a one-workspace instance means
that workspace — not one empty workspace per colleague. With several and nothing
configured it gets its own, exactly like signing up; name one to be sure:

| Variable | Default | Meaning |
|---|---|---|
| `KOLIBRI_OIDC_WORKSPACE` | empty | Slug or id of the workspace new accounts join. Empty: the only workspace, if there is exactly one. |
| `KOLIBRI_OIDC_GROUPS_CLAIM` | `groups` | Where the groups are in the token. A dotted path — Keycloak puts them at `resource_access.<client>.roles`. |
| `KOLIBRI_OIDC_ROLE_MAP` | empty | `group=role` pairs, comma-separated. Empty leaves roles alone. |
| `KOLIBRI_OIDC_DEFAULT_ROLE` | `member` | The role for somebody in no mapped group. `none` refuses the sign-in. |

```bash
KOLIBRI_OIDC_ROLE_MAP="kolibri-admins=admin, kolibri-users=member, contractors=guest"
KOLIBRI_OIDC_DEFAULT_ROLE=none      # only those three groups may sign in at all
```

The **highest** matching role wins: somebody in both `kolibri-users` and
`kolibri-admins` is an admin, because a person's access is the union of what they
have been given and taking the lowest would make adding a group able to quietly
remove access.

Two things worth knowing before you set a map:

- **It is applied on every sign-in, and it demotes.** Once the directory is the
  authority on roles it has to be the authority both ways, or the map is
  decoration — so a role changed inside Kolibri is overwritten the next time that
  person signs in. Leave `KOLIBRI_OIDC_ROLE_MAP` empty if you would rather manage
  roles here.
- **The last owner of a workspace is never demoted.** A misspelt group name
  should cost somebody an afternoon, not the instance.

Groups are read from the ID token. If your provider only puts them in the
userinfo response, add the claim to the token — every provider named above can.

### Object storage (optional — see [`storage.md`](storage.md))

| Variable | Default | Meaning |
|---|---|---|
| `KOLIBRI_STORAGE` | `disk` | `disk` keeps uploads in the volume, `s3` puts them in a bucket |
| `KOLIBRI_S3_ENDPOINT` | `http://minio:9000` | Object store endpoint |
| `KOLIBRI_S3_BUCKET` | `kolibri` | Created on start if missing |
| `KOLIBRI_S3_REGION` | `us-east-1` | `auto` for R2 |
| `KOLIBRI_S3_ACCESS_KEY` / `KOLIBRI_S3_SECRET_KEY` | empty | Credentials; scope them to this one bucket |
| `KOLIBRI_S3_PATH_STYLE` | `true` | `true` for MinIO/Ceph, `false` for AWS/R2 |
| `KOLIBRI_S3_PRESIGN` | `true` | Serve downloads by redirect to a signed URL instead of proxying |
| `KOLIBRI_S3_PRESIGN_SECONDS` | `300` | Lifetime of those URLs |

The first account created owns the instance. Turn signup off afterwards.

## Coolify (and other PaaS)

Use the **Docker Compose** build pack with `docker-compose.coolify.yml`, not the Dockerfile one:
the app needs MinIO next to it, and Compose keeps both in a single resource that deploys, restarts
and backs up together. The Dockerfile pack would mean running MinIO as a second resource and wiring
the two by hand.

Coolify → *Add Resource* → *Docker Compose* → this repository → compose file
`docker-compose.coolify.yml`. Then, in the UI:

1. give the `kolibri` service a domain pointing at port **4000**,
2. set `KOLIBRI_ADMIN_EMAIL` and `KOLIBRI_ADMIN_PASSWORD` so the owner account exists on the first
   deploy,
3. set `KOLIBRI_SMTP_URL` if you want email,
4. check that `KOLIBRI_PUBLIC_URL` really resolved to your `https://` domain — invite and email
   links are built from it.

### Which file, and why not the others

`docker-compose.coolify.yml` is the one to point Coolify at. The other three are wrong here for
concrete reasons, not stylistic ones:

| File | On Coolify |
|---|---|
| `docker-compose.coolify.yml` | **Use this.** |
| `docker-compose.yml` | Publishes ports on the host, which on Coolify **bypasses the proxy entirely** — the app would answer on `:4000` with no TLS beside the domain that has it. It also fixes `container_name`, so a second deployment or a preview environment collides with the first. |
| `docker-compose.lite.yml` | Same port problem, and it defaults `KOLIBRI_TRUST_PROXY=false` — behind Coolify's proxy that makes every request look like it came from the proxy's address, so one client's rate limit is shared by everybody. |
| `docker-compose.dev.yml` | An overlay, not a stack. It wires mail to a capture inbox that delivers nothing. |

The Coolify file differs from `docker-compose.yml` only where the platform owns the host:

| | `docker-compose.yml` | `docker-compose.coolify.yml` |
|---|---|---|
| Container names | fixed (`kolibri`, `kolibri-minio`) | none — Coolify suffixes with a UUID so deployments cannot collide |
| Networking | `ports:` published on the host | no published ports; the domain you assign is what routes |
| TLS | optional Caddy (`--profile tls`) | Coolify's proxy |
| Client address | `KOLIBRI_TRUST_PROXY=true` for the bundled Caddy | `true` — Coolify's proxy is the only thing that reaches the container |
| Object storage credentials | defaults in the file | `SERVICE_USER_MINIO` / `SERVICE_PASSWORD_MINIO`, generated and stored by Coolify |

### Three things about Coolify worth knowing before you debug something

**`expose:` does not route anything.** As in plain Docker it is documentation. What creates the
route is the domain you assign to the service, or the `SERVICE_FQDN_KOLIBRI_4000` line that asks
Coolify for one — the name after `SERVICE_FQDN_` has to match the compose service name or you get
no domain at all. Do not add a `ports:` mapping to get at the app: on Coolify that publishes on the
host *outside* the proxy, TLS and all.

**`SERVICE_URL_*`, not `SERVICE_FQDN_*`, for `KOLIBRI_PUBLIC_URL`.** Coolify fills the FQDN form
with a bare host and no scheme. Absolute links are built by concatenation, so an FQDN there makes
every invite and email link read `host/t/abc` rather than `https://host/t/abc`. The URL form
carries the scheme and drops the port, which is what that setting wants.

**Variables you add in the Coolify UI reach the container even if this file never mentions them.**
Coolify writes one `.env` for the whole resource and attaches it to *every* service with `env_file`.
Handy, and worth knowing twice over: a secret set for one service is visible in all of them, and
this file still names each setting explicitly so the field appears in the UI, so a missing one is
visible, and so nothing depends on that behaviour staying as it is.

**Named volumes are renamed.** `kolibri-data` becomes `<app-uuid>_kolibri-data` on the host, and the
UUID changes if you delete and recreate the resource. Take snapshots with `kolibri backup` (see
below) rather than by copying a volume you found by name — or, better, give the instance a bucket in
Settings → Server → Backups: on a platform that owns the host it is the place for backups that needs
nothing mounted.

The same shape works on any PaaS that consumes a compose file. On one that only takes a Dockerfile
(Fly, Railway's simple mode, a plain container host), deploy the image on its own with
`KOLIBRI_STORAGE=disk` and a persistent volume at `/data` — that is `docker-compose.lite.yml`
without the compose part, and it needs no second service.

## The two websites, and the public demo

Three things live beside the app and are deployed the same way. None of them is part of an
ordinary Kolibri install — skip this section entirely if you are running an instance for your own
team.

| | What it is | Compose file |
|---|---|---|
| `docs.kolibri.day` | The manual for **using** Kolibri, built from `sites/docs` | `docker-compose.sites.coolify.yml` |
| `demo.kolibri.day` | The page in front of the demo, built from `sites/demo` | the same file |
| `app.demo.kolibri.day` | A real Kolibri, seeded and wiped on a schedule | `docker-compose.demo.yml` |

Both sites are Astro projects that render to static files and are served by nginx from
`sites/Dockerfile` — one Dockerfile, one nginx config, `--build-arg SITE=docs` or `SITE=demo`. They
carry their own `package.json` and lockfile and are **not** npm workspaces of the root project, so
`npm ci` at the root still installs only what the app needs and CI is not slowed down by a docs
toolchain.

### The sites

```bash
cd sites/docs && npm install && npm run build     # → sites/docs/dist
cd sites/demo && npm install && npm run build     # → sites/demo/dist
```

On Coolify: *Add Resource → Docker Compose →* this repository, compose file
`docker-compose.sites.coolify.yml`. Give the `docs` service a domain on port **8080** and the
`demo` service its own, also on 8080.

### The `:8080` in the domain field is not a public port

Coolify writes the domain as `https://docs.kolibri.day:8080`, and that is correct: the port after
the host names the **container port to route to**, not a port anybody types. The app's entry says
`:4000` in exactly the same way. Visitors reach both on 443, and adding a `ports:` mapping to
"expose" 8080 would publish it beside the proxy rather than behind it — no TLS, no domain.

So if a *visitor* ever sees `:8080`, something else put it there. Until it was fixed, that
something was nginx. Both sites are built with `trailingSlash: 'always'`, so every page is a
directory; a link that arrives without the slash is answered with a 301, and nginx builds that
`Location` header from the host it was asked for and **the port it is listening on**. Behind a
proxy that terminates TLS, the visitor was handed
`http://docs.kolibri.day:8080/planning/cycles/` — the container's private port, and `http` for a
site only served over `https`.

`absolute_redirect off` in `sites/nginx.conf` is the fix, and the only one that needs nothing from
the proxy: the header becomes `Location: /planning/cycles/`, and the browser keeps the scheme, host
and port it already had — which is the only party that knows them.

The browser checks could not have caught this. They run against `serve`, and what is deployed is
nginx, so the bug lived entirely in the configuration between them. `node sites/check-redirects.mjs`
now asserts it: the directive always, and the served behaviour wherever there is an nginx to ask.

Where the buttons point is decided **at build time**, because a static site has no server to ask.
Each is a build argument in the compose file:

| Argument | Default | Where it shows |
|---|---|---|
| `PUBLIC_APP_URL` | `https://app.demo.kolibri.day` | The demo page's "Open the demo" buttons |
| `PUBLIC_DOCS_URL` | `https://docs.kolibri.day` | The demo page's "Read the manual" |
| `PUBLIC_DEMO_URL` | `https://demo.kolibri.day` | The docs site's header "Live demo" |
| `PUBLIC_REPO_URL` | this repository | Both, in the footer and the source links |
| `PUBLIC_DEMO_EMAIL` / `PUBLIC_DEMO_PASSWORD` | `ada@kolibri.dev` / `kolibri-demo` | Printed on the demo page |
| `PUBLIC_RESET_EVERY` | `every night` | The sentence promising the reset |

Changing one needs a rebuild, not a restart. None of them may ever hold a secret: `PUBLIC_` is
Astro's prefix for a value that is **inlined into the output**, and the demo credentials are in
that list precisely because they are meant to be read.

`PUBLIC_RESET_EVERY` is prose and `KOLIBRI_DEMO_RESET_SECONDS` is the schedule. Nothing keeps them
in step, so change them together — a page that promises a nightly reset on an instance that never
resets is worse than one that promises nothing.

**If a deploy fails with `non-string key in services.<name>.environment: 0`**, the `environment:`
block has been written as a *list* somewhere. Coolify rewrites the compose file before it builds,
and its rewriter turns a list of `KEY=value` strings into a map — a bare entry with no `=`, which
is how Coolify's own documentation spells `SERVICE_FQDN_`, has no key to convert to, so the array
index survives as one. Compose then refuses the whole file. Every compose file meant for Coolify —
`docker-compose.coolify.yml`, `docker-compose.sites.coolify.yml` and `docker-compose.demo.yml` —
therefore writes `environment:` as a mapping, which no rewriter can index-key. A key with nothing
after the colon is null, which is what the bare entry meant: pass the value through rather than
set it, so Coolify still fills in the domain it generates.

`docker compose config -f <file>` reproduces the error without a daemon and is the fastest way to
check a change to any of them — diff its output against the same command on the previous revision
and a conversion that changed nothing shows an empty diff.

### Two checks before you deploy either site

```bash
node sites/check.mjs sites/docs/dist                              # links only
node sites/check.mjs sites/docs/dist http://127.0.0.1:4300        # + widths and contrast
```

It asks the three questions the app's own `check:*` scripts ask, for the same reason: every one of
them has been wrong here before, and none can be settled by reading the source.

1. **Links.** Every internal href resolves to a file that exists.
2. **Widths.** 340px to 1600px in 20px steps, looking for a page that scrolls sideways. This
   caught a `git clone` line holding a column open at 562px inside a 300px phone.
3. **Contrast.** Every element that renders text, in both themes, against the background it really
   lands on — walked up through transparency and blended. Floor 4.5:1, or 3:1 for large text.

The browser checks need the built directory served somewhere and Playwright installed.

### The demo instance

*Add Resource → Docker Compose →* `docker-compose.demo.yml`, and a domain for the `app` service on
port **4000**.

It is a separate hostname from the landing page rather than a path under it, because Kolibri's
client is a single-page app served from the root of its origin. There is no base path to mount it
under.

**If this is the one stack that will not deploy**, there are two things it does that the others do
not, and both bite only here.

*It used to mount files from the checkout.* The reset loop and the script that seeds the
conversation were bind-mounted in from `./scripts`. A bind mount needs a path on the machine that
runs the container, and a platform handed a repository URL decides for itself where — or whether —
that checkout exists when the container starts; where it does not, Docker creates a *directory* at
the target and the entrypoint dies on it before anything is logged. Both scripts are in the image
now, root-owned and read-only, which is stricter than the `:ro` mount was. `npm run check:compose`
refuses a host bind mount in any stack meant to be deployed, so this cannot come back.

*Its hostname is three levels deep.* `app.demo.kolibri.day` is not covered by a wildcard
certificate for `*.kolibri.day` — a wildcard matches one label, so it covers `demo.kolibri.day` and
stops there. Per-domain issuance, which is what Coolify does by default, handles it as long as the
name resolves to the server; a wildcard set up for the other two does not extend to it. If the
deploy succeeds and the domain is what fails, this is the first thing to check.

**How the reset works.** `scripts/demo-entrypoint.sh` — carried in the image, and inert in every
other stack because nothing else names it — replaces the image's command and owns the process:
wipe `/data`, seed, start the server, wait `KOLIBRI_DEMO_RESET_SECONDS`, stop it, repeat.
The reset owns the process rather than the other way round because `kolibri restore` deliberately
refuses to run against a live database — putting a snapshot under a running server is how you get
a half-restored one. A sidecar that restarted its neighbour would need the Docker socket, and
handing a container the socket to keep a demo tidy is handing it the host.

The cost is a few seconds of downtime per reset, on an instance whose whole purpose is being
disposable. The health check is set to tolerate it (`retries: 5`); a shorter one restarts a
container that is doing exactly what it was told to.

After each seed it runs `scripts/demo-extras.mjs`, which writes the one thing the seed cannot: a
`#general` channel with four people talking in it, and a direct conversation. That runs over the
public REST API as ordinary signed-in people, so every row it writes is one somebody could have
written by hand — there is no special case in the server for it. It is idempotent by name, so a
failure mid-run is fixed by running it again.

**What the demo turns off**, and why each one:

| | |
|---|---|
| `KOLIBRI_ALLOW_SIGNUP=false` | Everybody uses the seeded account. Otherwise a public URL is a public sign-up form |
| `KOLIBRI_SMTP_URL=` | A demo that can send mail can be *used* to send mail, and nobody would notice |
| `KOLIBRI_PUSH=false`, no Telegram token | Same reasoning, other channels |
| No `ANTHROPIC_API_KEY` and friends | The task-review button does not appear, so nothing typed into a public instance can leave it for a model |
| `KOLIBRI_MAX_UPLOAD_MB=5` | A public upload box is a public upload box |
| `KOLIBRI_SESSION_DAYS=1` | Everyone is the same person; a sixty-day cookie on a shared account is a sixty-day shared cookie |
| `KOLIBRI_DEMO=true` | The seed does not make the shared account the instance's administrator. Otherwise anybody could set the relay, a backup address that receives every night's database, a model key or the Telegram bot in Settings → Server — which wins over the environment — or restore a snapshot over the demo |

`KOLIBRI_DEMO` does that one thing and nothing else: it is not a read-only mode. The demo's
protection is the reset and the switches above.

## TLS

Kolibri speaks plain HTTP and expects a reverse proxy for TLS. Caddy is two lines
(see the commented service in `docker-compose.yml`). With nginx, the only thing to get right is
Server-Sent Events:

```nginx
location / {
    proxy_pass http://127.0.0.1:4000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;

    # The change stream is a long-lived response: do not buffer it, do not time it out.
    proxy_buffering off;
    proxy_read_timeout 1h;
    client_max_body_size 30m;   # keep above KOLIBRI_MAX_UPLOAD_MB
}
```

Set `KOLIBRI_PUBLIC_URL=https://…` so invite links point at the right host. `docker-compose.yml`
publishes the app on `127.0.0.1:4000` only, so a proxy on the same host reaches it and nothing else
does; keep it that way. Compose cannot tie the binding to the `tls` profile, so it is loopback for
every profile, and `KOLIBRI_BIND=0.0.0.0` is the one way to publish the app directly — together with
`KOLIBRI_TRUST_PROXY=false`. The lite stack has no proxy and publishes on every address.

## Backups

Everything is in the data volume: `kolibri.sqlite`, `uploads/`, `.secret`. (With `KOLIBRI_STORAGE=s3`
the uploads live in the bucket instead — back that up with the object store's own tooling, and note
that the database still holds the metadata that makes those objects findable.)

Do not `cp` the database while the container is running: SQLite may be halfway through a write, and
the copy restores into a corrupt file. `kolibri backup` takes the copy through SQLite instead, which
is consistent by construction, and puts the uploads beside it:

```bash
docker compose exec kolibri kolibri backup /data/backups/$(date +%F)
docker compose cp kolibri:/data/backups/$(date +%F) ./kolibri-$(date +%F)
tar czf kolibri-$(date +%F).tar.gz kolibri-$(date +%F)
```

The snapshot is a directory holding `kolibri.sqlite`, `uploads/` and a `manifest.json` saying when it
was taken and what is in it. Check it before you trust it — this reads the copy and asks SQLite
whether it is intact:

```bash
docker compose exec kolibri kolibri verify /data/backups/2026-08-19
```

Outside a container the same commands are `npm run kolibri -- <command>` from the repository, with
`KOLIBRI_DATA_DIR` pointing at the instance.

### Taking them without being asked

The commonest backup failure is not a corrupt snapshot. It is a snapshot that stopped being taken in
March — a cron entry somebody wrote once, on a host somebody has since rebuilt, running a command
nobody has verified since.

Say where they go and this instance takes one itself, every night. There are three places, and any
one of them is enough:

| | A bucket | An address | A directory |
|---|---|---|---|
| Set in | Settings → Server → Backups, or `KOLIBRI_BACKUP_S3_*` | Settings → Server → Backups, or `KOLIBRI_BACKUP_EMAIL` | `KOLIBRI_BACKUP_DIR`, with a volume mounted there |
| Holds | the database **and every uploaded file** | the database, as a `.zip` attachment — no uploads | the database, and the uploads on disk storage |
| Keeps | every snapshot, until the bucket's own lifecycle rules say otherwise | whatever the mailbox keeps | the newest `KOLIBRI_BACKUP_KEEP` |
| Restored from | the list in Settings → Data, on any instance given the same bucket | Restore from a file, with the attachment | the list in Settings → Data, or `kolibri restore` |
| Needs | any S3-compatible store | a working mail transport | a volume from somewhere other than the data volume |

The bucket is the complete one and the one to reach for; the address is the one with nothing to set
up beyond the relay mail already uses. Together they are a good pair: the bucket holds everything,
and the mailbox receives the database every night — with a line saying so on a night the bucket did
not take its copy. The directory is the only one that needs a volume mounted, which is the one thing a
hosted container or a PaaS often cannot do from a browser.

```yaml
environment:
  KOLIBRI_BACKUP_HOUR: "3"                  # local hour, 0–23, in the server's time zone
  # any one of these is enough:
  KOLIBRI_BACKUP_S3_BUCKET: kolibri-backups
  KOLIBRI_BACKUP_EMAIL: ops@example.com
  KOLIBRI_BACKUP_DIR: /backups              # a volume other than the database's
```

Off until one of them is set, because choosing where somebody else's backups live is not this
program's decision to make. With no directory, the snapshot is written to scratch space, opened,
sent and removed again — nothing accumulates on the disk whose failure it exists to survive.

Each snapshot is named for the day it covers, so a restart, a double tick or a clock jump costs
nothing — and a night that was taken but never sent, because the server restarted between the two, is
sent as soon as it is back, if that is within the same hour. It is **verified before anything older is pruned**: removing the last good
snapshot on the strength of one that turns out not to open is the specific disaster that ordering
avoids. `KEEP` is a count rather than a number of days, because a count is what a disk has room for,
and an instance that was off for a fortnight should still have seven snapshots rather than none. It
applies to the directory only; see below for the bucket.

```bash
docker compose exec kolibri kolibri backups        # what is there, where they go, when one last arrived
docker compose exec kolibri kolibri backup         # take one now, and send it where the nightly one goes
```

An instance administrator sees the same in **Settings → Data**: each place, when a copy last
arrived there, and — when the last attempt failed — what it said. From there they can take one now,
check one, download one as a `.zip`, and restore one. Every attempt is one attempt: a night that fails
is not retried until the next one, and says so on that screen and in the log rather than quietly.

### A bucket

**Settings → Server → Backups** takes a bucket's name, an endpoint and a key pair, and **Send a
test** writes an object, reads it back and deletes it again. Everything else is worked out:

- **The region** is read off the endpoint for the providers that spell it into the host — AWS,
  Scaleway (`s3.fr-par.scw.cloud` is `fr-par`), Backblaze, Wasabi, OVH, Hetzner, and Cloudflare R2's
  `auto` — and is `us-east-1` otherwise, which is what MinIO answers to. Type one where that is wrong.
- **The endpoint** is the store's address, `https://s3.fr-par.scw.cloud`. The bucket's own,
  `https://kolibri-backups.s3.fr-par.scw.cloud`, works as well: its name is taken off again. An
  address that belongs to some other bucket, or that Kolibri does not recognise as one, fails the test
  and the night with a sentence saying so, since nothing sent there could be listed.
- **Addressing** is by subdomain on AWS, which stopped taking the other kind for new buckets in 2020,
  and by path everywhere else. `KOLIBRI_BACKUP_S3_PATH_STYLE` overrides it.
- **On an instance whose uploads are already in S3**, leave the endpoint empty: the bucket is then on
  the same store, signed with the same keys, and its name is the whole of the setting. A key of its
  own still wins where one is typed — one allowed to write backups and nothing else is the careful
  arrangement. (The default stack's MinIO runs on the same machine: a bucket there survives a
  damaged database, not a lost machine.)
- **The bucket is made** at the first write if it is not there yet.

What goes where:

```
backups/2026-09-24/kolibri.sqlite
backups/2026-09-24/manifest.json
backups/blobs/ab/cd/<hash>.png        shared by every snapshot
```

The uploads go under a **shared**, content-addressed prefix, read from wherever they actually are —
the disk, or the object store the uploads use — so a nightly run of a workspace whose files have not
changed sends the database and nothing else. That is the difference between an offsite copy somebody
keeps switched on and one they turn off in week three. They are written first, then the database,
then the manifest: an interrupted night leaves a folder whose database already has its files.

**Nothing is ever deleted from the bucket.** The blobs are shared by every snapshot, so "delete the
ones this snapshot used" is wrong for any snapshot older than it; and a server that can delete its
own offsite copies is a server whose compromise takes them with it. Keep the bucket in check with its
own lifecycle rules instead — every snapshot's folder starts with its year, so a rule on the prefix
`backups/2` expiring objects after 90 days removes old snapshots and leaves the blobs alone.

A key that may write but not list or read still works for the nightly copy, at the price of sending
every file every night, since it cannot ask which are already there. Restoring from the bucket needs
to read, which is why the test reads back what it wrote.

`KOLIBRI_BACKUP_OFFSITE=1` is the older way to a bucket: the uploads' own, under the prefix, with
`KOLIBRI_STORAGE=s3`. It still means that, a bucket named for backups wins over it, and the blobs
already in that bucket are not copied into it a second time.

### An address

`KOLIBRI_BACKUP_EMAIL`, or the same field in Settings → Server, is sent the database every night as
`kolibri-<date>.zip`, through whichever transport mail already uses, with a note saying what is in it
and how to put it back. The attachment is exactly the file **Restore from a file** takes. The uploads
are not in it — they are what makes a snapshot too big to post — and a restore on an instance with
the backup bucket configured fetches them from the bucket.

It has to fit. `KOLIBRI_BACKUP_EMAIL_MAX_MB` is the largest attachment it will send (10 by default,
fractions allowed); Scaleway's API takes 2 MB for a whole message whatever that says, and attaches a
`.zip` only on its Scale plan, while Scaleway's SMTP relay takes 50 MB. For a sense of scale: the
seeded demo instance, a 1.4 MB database, is a 65 KB attachment; a real instance's grows with its
pages, comments and history. **Send a test** sends a small `.zip`, so a provider that refuses the file
says so then rather than at three in the morning.

A snapshot over the limit, or one the provider refuses, arrives as a notice saying so and where the
snapshot is instead — and the night counts as failed. If there was nothing to send at all, because
the backup itself failed, the address is told that too. Sent directly rather than through the mail
queue, since the queue is a table and an attachment in it would ride along in the next night's backup.

**Or only when a backup fails.** `KOLIBRI_BACKUP_EMAIL_ONLY_FAILURES`, a switch under the address in
Settings → Server, sends it no snapshots and attaches nothing. It is written to when a bucket did not
take its copy, when the snapshot could not be taken or did not open, and when there is nowhere left for
one to go — at most once a night, and also for a failed *Back up now* or `kolibri backup`. That is the
arrangement for a provider that refuses a `.zip`: with the attachment, every night would bring a
refusal, and the one that mattered would look like all the others. The address is then no place for
backups, so a bucket or a directory has to be. What no message can report is a server that is not
running, or whose mail does not leave: silence means "no failure" only while both work.

**The attachment is the whole database, unencrypted**, and the mailbox becomes exactly as sensitive
as the server. Sessions, API tokens and recovery codes are stored hashed, and the vault's values and
the secrets typed into Settings → Server are sealed with the instance secret, which is not in the
snapshot — but every workspace's content, every password hash and every second-factor secret is
readable by whoever can read that mailbox. Use an address whose mailbox you would trust with the
server itself.

Nothing here encrypts a snapshot. It is exactly as readable as the database it came from; where that
matters it is the volume or the bucket that should be encrypted, by somebody who knows where the key
lives.

### Restoring

Two ways, and which one you want depends on whether the instance is running.

#### From the app, while it is running

**Settings → Data → Backups → Restore**, on a snapshot on the server or in the bucket — or **Restore
from a file**, for a `.zip` downloaded from an instance that no longer exists, or the one an email
brought. This is how a Kolibri deployed somewhere new becomes the old one: deploy it, claim it, give
it the old bucket in Settings → Server (or upload the snapshot), restore, sign in with your old
password. Accounts, workspaces, projects, pages, files and settings all come across.

It does not swap the database file. It **attaches** the snapshot and replaces the contents of every
table in one transaction, which is what makes it possible at all while the process holds the file
open — and which turns out to be better in three ways besides:

- **An older snapshot still restores.** Rows are copied through the columns the two databases have
  in common, so a column added since takes its default instead of making the file unreadable. Then the
  rows are given what the start of a newer server gives an older database, in the same transaction: when
  each task came to its column, what each rule has already dealt with. No rule runs because of a restore.
- **It is all or nothing.** A transaction lands or rolls back; there is no half-copied state.
- **The uploads follow this instance's storage.** A snapshot taken on a disk instance restores into
  an S3 one, because the blobs are put through the storage layer rather than copied into a directory.
  A file the snapshot does not carry is fetched from the backup bucket, when there is one.

Two guarantees make it safe enough to be a button:

- **The snapshot is never written to.** It is copied to a temporary file and *that* is attached —
  attaching read-write is enough to leave a write-ahead log beside somebody's only backup.
- **What is replaced is snapshotted first** — into the directory where `KOLIBRI_BACKUP_DIR` is set,
  and into the bucket where only a bucket is. Restoring the wrong file is exactly the moment somebody
  needs the previous state, and the moment it has just stopped existing. The report names the copy
  it took. An instance nobody has worked in yet is not copied into the bucket, since a snapshot of
  nothing would become the newest name there.

Afterwards **everybody is signed out**, including whoever pressed the button — `sessions` is one of
the tables that was replaced. That is the mechanism rather than a side effect: a client that meets a
401 downloads its copy again from the beginning once somebody signs in, which is precisely what a
device holding a sync cursor newer than the restored data has to be made to do. Changes it had not
sent yet are kept, and pushed once the same person signs in again. Sign in with the password from the
restored instance; passwords are self-contained, while sessions and API tokens only survive if this
instance has the same `KOLIBRI_SECRET` as the one the snapshot came from.

**Settings → Server** comes across too, with two exceptions that are what make moving house work.
Where the snapshot says nothing about a setting — the old instance had its bucket in its environment
— this instance keeps its own. And where the snapshot holds a secret sealed under the old instance's
secret, which cannot be opened here, this instance keeps the one typed into it, provided every other
field of that account that both have set says the same — bucket, endpoint and access key for a backup
key; host, port and user for a relay password. So the bucket you typed in to restore *from* is still
the bucket backups go to
afterwards. A secret that cannot be kept that way stays in place and is marked in the screen as
**saved under a different instance secret**, to be typed in again — and until it is, the bucket reports that as a
failure every night rather than counting as not set up. Everything the snapshot does say and this
instance can read, wins. The running server picks all of it up at once; nothing needs a restart.

The button is for whoever administers the **instance**, not for an administrator of one workspace in
it — a snapshot covers every workspace.

#### From the command line, with the server stopped

Still the right answer when the instance will not start, when there is no browser to reach it
through, or when you want the file itself put back rather than its contents copied in.

With the server **stopped**, and `KOLIBRI_DATA_DIR` pointing at the instance being restored into:

```bash
docker compose stop kolibri
docker compose run --rm --entrypoint kolibri kolibri restore /data/backups/2026-08-19 --force
docker compose start kolibri
```

The snapshot is verified before anything is replaced, and a database that was already there is moved
aside rather than deleted (`kolibri.sqlite.replaced-<timestamp>`) — the moment somebody restores the
wrong snapshot is the moment they want the old one back. Stale `-wal`/`-shm` files are removed, since
a write-ahead log belonging to the previous database would otherwise be replayed into the new one.
Uploads are merged rather than replaced: they are content-addressed, so a name that exists in both
holds the same bytes.

A snapshot in a bucket restores this way too: download `backups/<date>/kolibri.sqlite` and its
`manifest.json` into a directory and point `restore` at it. The command line does not fetch uploads
from the bucket, though — for an instance whose files are only there, start it and restore from the
app, which does.

Keep `.secret` with the backup (or set `KOLIBRI_SECRET` explicitly) — without it, existing sessions
and API tokens are void, and every sealed value reads as unset: settings typed in *Settings → Server*,
mailbox passwords, vault values and support widgets' signing keys (each widget then needs *New
secret*, and its sites the new one). It is deliberately *not* in the snapshot: a copy of the database and the key
that signs its sessions, in one tarball, is a worse trade than an operator remembering one file.

This procedure is rehearsed by `packages/server/test/maintenance.test.ts`, which backs one instance
up, restores it into an empty one in a separate process, and asks that instance what it holds.

## Maintenance

```bash
docker compose exec kolibri kolibri doctor
```

Checks the database's internal consistency, that every foreign key points at something, that the
full-text index matches the tables, how much of the file is free space, the size of the write-ahead
log, expired rows nobody swept, and whether every stored file's bytes are still readable.

| Command | What it does |
|---|---|
| `doctor` | Reports. `--json` for monitoring; exits non-zero only on a *damaged* database or missing bytes, not on a warning |
| `doctor --fix` | Rebuilds the search index, removes expired sessions and old replay records, folds away deleted text in page bodies (see [`sync.md`](sync.md)), then compacts the file — and re-checks, so what it prints is the state afterwards |
| `reindex` | Rebuilds the full-text index alone. This is the supported way back if the index ever drifts |
| `vacuum` | Checkpoints the write-ahead log and returns free pages to the disk |
| `backup [dir]` | Above. With no directory, or with `--send`, it behaves like the nightly run: named for the day, verified, pruned, and sent to the bucket and the address. Exits non-zero when a place did not take it |
| `backups` | Lists the snapshots, where they go and when a copy last arrived at each. `--json` for monitoring |
| `verify <dir>` / `restore <dir>` | Above |
| `export <workspace> [file]` | Writes a workspace out as a `.zip` — see [`export.md`](export.md) |
| `files move <disk\|s3>` | Moves stored blobs onto the other backend — see [`storage.md`](storage.md) |
| `rename-email <old> <new>` | Moves an account to another address, keeping everything it has done. Refuses an address that already has an account — see *Moving an account to another address* above |

`doctor --json` is the one to put on a schedule; a `status` of `fail` is the only thing that should
page anybody.

### The trash, and how long it keeps

A delete is reversible: the row is marked and kept, which is what lets two devices agree it is gone,
and **Settings → Data** lists everything deleted or archived with a way back.

Admins can end that with **Empty the trash**. It removes the rows, the uploaded bytes nothing else
points at, and the audit entries that quoted the deleted thing by name — a button whose promise is
"gone" cannot leave the last copy of a title in a list. Every other device forgets the same things on
its next sync, through the purge markers described in [`sync.md`](sync.md).

`KOLIBRI_TRASH_DAYS` does the same thing on a clock:

```bash
KOLIBRI_TRASH_DAYS=90    # deleted things are removed for good after ninety days
```

It is **off by default** (`0`). A default that quietly destroyed things after a month would be a
retention policy this project has no business choosing for somebody else's data — and it is the sort
of default nobody discovers until the thing they wanted back is not there.

## Upgrades

```bash
git pull
docker compose up -d --build
```

The schema is applied with `CREATE TABLE IF NOT EXISTS` on every boot and new columns are added
idempotently, so upgrading is a restart. Take a backup first anyway.

Clients update themselves: the service worker fetches the new shell on the next navigation, and the
sync protocol is version-tolerant — an old tab keeps working until it reloads.

## Health and monitoring

```
GET /api/health → { "status": "ok", "seq": 1832, "uptime": 90421 }
```

`seq` is the workspace change counter; if it never moves, nothing is being written. The container
ships a `HEALTHCHECK` using this endpoint, so `docker compose ps` reports real health.

Logs go to stdout as single lines with a timestamp and level — `docker compose logs -f kolibri`.

## Scale expectations

A single Node process with SQLite in WAL mode comfortably serves a team of dozens: reads are served
from memory-mapped pages, writes are short transactions, and each client only pulls deltas.

The limits worth knowing:

- **One node.** The sequence counter and the SSE bus are in-process, so running two replicas behind
  a load balancer is not supported today.
- **Uploads on the volume by default.** Switch to `KOLIBRI_STORAGE=s3` for an object store, or
  point `KOLIBRI_UPLOAD_DIR` at a network mount.
- **One mail worker.** Email is sent by a single polling loop inside the app process. Fine for a
  team's volume; it is not a bulk sender.
- **One instance per host process.** Multiple containers must not share the same SQLite file.

## What the server does to protect itself

Four things. Three are on by default and not configurable — there is no setting
to get wrong — and the fourth has one switch, because a self-hosted instance can
have a good reason to turn it off.

**Rate limits** on the routes where guessing is the attack: signing in,
registering, and looking up an invite code. Each is a token bucket, in memory,
and a refusal costs a token too, so hammering after a `429` does not reset the
clock. The response says how many seconds to wait.

Signing in is limited **per account as well as per address**. An address-only
limit is blind to the case that actually takes accounts over: one account, a
thousand machines, ten attempts each.

The address a request claims is not necessarily where it came from. When
`KOLIBRI_TRUST_PROXY` is on — the default, because the bundled Caddy needs it —
`x-forwarded-for` is believed, so an instance published *without* a proxy would
let a client invent a fresh address, and a fresh allowance, per request. The
socket address is therefore charged as well, against a much wider bucket: wide
enough that everybody behind one proxy never meets it, finite enough that
inventing addresses buys a bounded number of attempts. Setting
`KOLIBRI_TRUST_PROXY=false` when nothing is in front is still the right answer;
this is what happens if you forget.

**A Content-Security-Policy** on every response: `default-src 'self'`, no inline
script and no `eval`, `frame-ancestors 'none'`. Markdown is escaped before it is
rendered, so this is the second lock rather than the first — it turns a future
injection bug into a console message instead of a stolen session.

The policy is computed, not fixed. With `KOLIBRI_S3_PRESIGN` on, a download
redirects the browser to MinIO or S3, so that origin is named in `img-src`,
`media-src` and `connect-src` — otherwise attachments would arrive and be
discarded. Nothing widens `script-src`, ever.

**Where the server is willing to connect.** Two features hand it a URL: an
outgoing webhook, whose address a workspace admin types in, and a Web Push
subscription, whose endpoint the browser supplies. Both are also the classic way
to make a server reach what the person asking cannot — the container beside it,
the database on the private network, the cloud metadata service on
`169.254.169.254` that hands out credentials to anything asking from inside.

So the address is resolved **before** the connection rather than during it,
every address the name answers with is checked, and the socket is then pinned to
the addresses that passed. Pinning is the part that matters: without it a name can
answer publicly for the check and privately a moment later for the connection.
Redirects are followed by hand, three at most, with the same check each time and
without the original headers — a public URL that `302`s to the metadata service
is the same attack wearing a hat. Loopback, the RFC 1918 ranges, link-local,
carrier-grade NAT, multicast, and every way IPv6 has of spelling an IPv4 address
(`::ffff:127.0.0.1`, NAT64, 6to4) are all refused, and so is any scheme that is
not `http` or `https`.

`KOLIBRI_ALLOW_PRIVATE_WEBHOOKS=1` turns the check for private addresses off and
leaves the rest as it is. Set it when posting to
`http://n8n:5678` on your own docker network is the point — that is a normal
thing to want. It is not a safe default for the instance that has not thought
about it, particularly one where anybody may sign up and make a workspace of
their own.

**Addresses are refused at the socket, not only at the form.** An email address
with a carriage return in it is not a typo, it is a second SMTP command; a
header name with one in it writes a header nobody asked for. Both are refused
where the message is built, so an address that reached the queue from a form, an
identity provider, a restored backup or an environment variable meets the same
check.

**A row may only point at rows in its own workspace.** `parent_id`,
`project_id`, `state_id` and the rest are checked against the workspace the
write arrived in, so a page cannot be hung off a page somebody else owns — which
a public share link would then have published, under their name.

## Hardening checklist

- [ ] `KOLIBRI_ALLOW_SIGNUP=false` after your team has signed up
- [ ] `KOLIBRI_ALLOW_PRIVATE_WEBHOOKS` left unset unless webhooks genuinely need to reach your own network
- [ ] `KOLIBRI_TRUST_PROXY=false` if nothing terminates TLS in front of the container
- [ ] `KOLIBRI_BIND` left at `127.0.0.1` when a proxy is in front, so the app cannot be reached around it
- [ ] `KOLIBRI_SECRET` set explicitly and stored in your secret manager
- [ ] TLS terminated in front, `KOLIBRI_PUBLIC_URL` set to the https URL
- [ ] Volume backed up on a schedule, restore tested once
- [ ] API tokens scoped to `read` where write access is not needed, and expiring
- [ ] If email is on: SPF/DKIM/DMARC set for the sending domain, and a test mail sent from
      Settings → Notifications
- [ ] If S3 is on: the bucket is **private**, and the credentials are limited to it
- [ ] Container runs as the non-root `node` user (it does by default — keep it that way)

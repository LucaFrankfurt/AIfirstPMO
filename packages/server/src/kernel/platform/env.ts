import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEncryption, parseSmtpUrl, type SmtpEncryption } from '../mail/relay.ts';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The directory the workspace lives in — found, not counted.
 *
 * It was `resolve(here, '../../..')`, which was right for as long as this file
 * sat at `packages/server/src/env.ts` and wrong the moment it moved two
 * directories deeper. Nothing said so: `ROOT` only feeds defaults that a
 * deployment overrides anyway, so the typechecker was happy, every test passed,
 * and the first thing that noticed was the browser walkthrough finding no web
 * build. A path that counts `..` is a path that breaks silently when a file is
 * moved, so this looks for the marker instead.
 */
function workspaceRoot(from: string): string {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'packages'))) return dir;
    if (dirname(dir) === dir) return from;
  }
}
export const ROOT = resolve(workspaceRoot(here));

const int = (v: string | undefined, fallback: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : fallback);
/**
 * A variable that is present but empty is not set.
 *
 * `??` alone reads `FOO=""` as a value, and docker-compose writes exactly that
 * for every `${FOO:-}` it interpolates — so a compose file listing an optional
 * setting is enough to blank whatever default the code had.
 */
const text = (...values: (string | undefined)[]): string | undefined =>
  values.find((value) => value !== undefined && value.trim() !== '');
const bool = (v: string | undefined, fallback: boolean) =>
  v === undefined ? fallback : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());

/**
 * Settings an admin typed into the app, which win over the environment.
 *
 * A relay, a bot token or a model key is the kind of thing somebody finds out
 * they need *after* the container is running, and until now the only way to
 * supply one was to edit a compose file and restart. The same settings are now
 * writable in Settings → Server, stored in the database, and read here.
 *
 * A function rather than a value, and installed rather than imported: the
 * store lives in the database, the database module reads `env.dbFile` to open
 * itself, and an import in this direction would be a cycle. `lib/settings.ts`
 * hands it over once the database is there — before that, and in every test
 * that only wants the environment, this reads nothing and behaves exactly as
 * it did.
 *
 * Names are the environment's own, because there is no second vocabulary to
 * learn: what the documentation calls `KOLIBRI_SMTP_HOST` is what the field
 * writes.
 */
let stored: () => Partial<Record<string, string>> = () => ({});
/** Names stored as secrets this instance cannot open — see `settings.ts`. */
let sealedElsewhere: () => ReadonlySet<string> = () => new Set();

export function useSettingsSource(
  source: () => Partial<Record<string, string>>,
  unreadable: () => ReadonlySet<string> = () => new Set(),
): void {
  stored = source;
  sealedElsewhere = unreadable;
  refreshEnv();
}

/** What an admin stored for one of these names, if anything. */
const saved = (...names: string[]): string | undefined => {
  const overrides = stored();
  return text(...names.map((name) => overrides[name]));
};

/** The stored value, then the environment. The general case. */
const setting = (...names: string[]): string | undefined =>
  saved(...names) ?? text(...names.map((name) => process.env[name]));

export const DATA_DIR = resolve(process.env.KOLIBRI_DATA_DIR ?? join(ROOT, 'data'));
mkdirSync(DATA_DIR, { recursive: true });

export const UPLOAD_DIR = resolve(process.env.KOLIBRI_UPLOAD_DIR ?? join(DATA_DIR, 'uploads'));
mkdirSync(UPLOAD_DIR, { recursive: true });

/**
 * A stable secret is required to keep sessions alive across restarts. If the
 * operator did not supply one we generate it once and persist it next to the
 * database, so a bare `docker run` still behaves sanely.
 */
function resolveSecret(): string {
  if (process.env.KOLIBRI_SECRET) return process.env.KOLIBRI_SECRET;
  const file = join(DATA_DIR, '.secret');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const secret = randomBytes(32).toString('hex');
  writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

/** `disk` keeps uploads on the volume; `s3` puts them in an object store. */
const storageKind = (process.env.KOLIBRI_STORAGE ?? 'disk').toLowerCase() === 's3' ? 's3' : 'disk';

const storage = {
  kind: storageKind as 'disk' | 's3',
  s3: {
    endpoint: process.env.KOLIBRI_S3_ENDPOINT ?? 'http://minio:9000',
    bucket: process.env.KOLIBRI_S3_BUCKET ?? 'kolibri',
    region: process.env.KOLIBRI_S3_REGION ?? 'us-east-1',
    accessKeyId: process.env.KOLIBRI_S3_ACCESS_KEY ?? '',
    secretAccessKey: process.env.KOLIBRI_S3_SECRET_KEY ?? '',
    // MinIO and Ceph address buckets by path; AWS and R2 by subdomain.
    forcePathStyle: bool(process.env.KOLIBRI_S3_PATH_STYLE, true),
  },
  /**
   * The endpoint a browser can reach, when it differs from the one the server
   * uses (`http://minio:9000` inside a compose network is not resolvable from
   * a laptop). Pre-signed URLs are signed for this host.
   */
  publicEndpoint: process.env.KOLIBRI_S3_PUBLIC_ENDPOINT ?? '',
  /** Serve downloads via a short-lived pre-signed URL instead of proxying bytes. */
  presign: bool(process.env.KOLIBRI_S3_PRESIGN, true),
  presignSeconds: int(process.env.KOLIBRI_S3_PRESIGN_SECONDS, 300),
};

/**
 * Mail is optional: with neither an SMTP host nor a Scaleway key Kolibri simply
 * keeps notifications in-app, and every queued message is marked as skipped
 * rather than retried.
 */
const smtpFromUrl = () => {
  const url = setting('KOLIBRI_SMTP_URL');
  return url ? parseSmtpUrl(url) : null;
};

/**
 * How the SMTP connection is protected — see `SmtpEncryption`.
 *
 * Unset, it follows the port, because the two ports have meant these two things
 * for twenty years: 465 is TLS from the first byte, everything else is a
 * plaintext connection upgraded with STARTTLS. Turning encryption off is never
 * inferred; `none` has to be typed.
 *
 * `KOLIBRI_SMTP_SECURE=true` still means implicit TLS, so an existing
 * deployment keeps working. What changed underneath is the other half of that
 * boolean: `false` used to mean "STARTTLS if the relay happens to offer it",
 * and now means STARTTLS or nothing.
 */
const smtpEncryption = (): SmtpEncryption => {
  const asked = setting('KOLIBRI_SMTP_ENCRYPTION')?.trim().toLowerCase();
  if (isEncryption(asked)) return asked;
  const url = smtpFromUrl();
  if (url) return url.encryption;
  if (bool(setting('KOLIBRI_SMTP_SECURE'), false)) return 'tls';
  return smtpPort() === 465 ? 'tls' : 'starttls';
};

/**
 * The port, which the encryption above has to know before the rest is read.
 *
 * A stored port wins over the URL for the same reason every other stored value
 * does: it was typed into this instance, by somebody looking at it, after the
 * environment was written.
 */
const smtpPort = (): number => {
  const asked = saved('KOLIBRI_SMTP_PORT');
  if (asked) return int(asked, 587);
  return smtpFromUrl()?.port ?? int(process.env.KOLIBRI_SMTP_PORT, 587);
};

/**
 * Scaleway Transactional Email, as an alternative to an SMTP relay.
 *
 * The `SCW_*` names are read as well as Kolibri's own. They are the names
 * Scaleway's own tooling uses and the ones people already have in a `.env`
 * next to this one, and refusing to look at them would buy consistency at the
 * cost of a silent "mail is off" for somebody whose configuration is sitting
 * right there. Kolibri's own names win where both are set.
 */
const computeScaleway = () => ({
  secretKey: setting('KOLIBRI_SCALEWAY_SECRET_KEY', 'SCW_SECRET_KEY_EMAIL') ?? '',
  projectId: setting('KOLIBRI_SCALEWAY_PROJECT_ID', 'SCW_PROJECT_ID') ?? '',
  // `fr-par` is the only region the service runs in, so the whole URL is the
  // setting rather than a region name with one legal value.
  url: setting('KOLIBRI_SCALEWAY_EMAIL_URL', 'SCW_EMAIL_API_URL')
    ?? 'https://api.scaleway.com/transactional-email/v1alpha1/regions/fr-par/emails',
});

/**
 * The five fields of a relay, and where each is allowed to come from.
 *
 * Stored first, then `KOLIBRI_SMTP_URL`, then the discrete variable — which is
 * the environment's own order with one rule in front of it: a value somebody
 * typed into this instance wins over anything the container was started with.
 * Without that a deployment with a URL in its compose file could never be
 * corrected from the app, which is the whole point of the screen.
 */
const computeMail = () => {
  const url = smtpFromUrl();
  return {
    host: saved('KOLIBRI_SMTP_HOST') ?? url?.host ?? text(process.env.KOLIBRI_SMTP_HOST) ?? '',
    port: smtpPort(),
    encryption: smtpEncryption(),
    user: saved('KOLIBRI_SMTP_USER') ?? url?.user ?? text(process.env.KOLIBRI_SMTP_USER),
    pass: saved('KOLIBRI_SMTP_PASS') ?? url?.pass ?? text(process.env.KOLIBRI_SMTP_PASS),
    allowInvalidCerts: saved('KOLIBRI_SMTP_INSECURE') !== undefined
      ? bool(saved('KOLIBRI_SMTP_INSECURE'), false)
      : url?.allowInvalidCerts ?? bool(process.env.KOLIBRI_SMTP_INSECURE, false),
    // `EMAIL_FROM_INFO` / `EMAIL_FROM_NAME` for the same reason as the `SCW_*`
    // names above: they travel with a Scaleway setup.
    from: setting('KOLIBRI_MAIL_FROM', 'EMAIL_FROM_INFO') ?? 'kolibri@localhost',
    fromName: setting('KOLIBRI_MAIL_FROM_NAME', 'EMAIL_FROM_NAME') ?? 'Kolibri',
    replyTo: setting('KOLIBRI_MAIL_REPLY_TO'),
    scaleway: computeScaleway(),
    /** Wait this long before emailing, so a burst of activity becomes one message. */
    batchSeconds: int(process.env.KOLIBRI_MAIL_BATCH_SECONDS, 120),
    pollSeconds: int(process.env.KOLIBRI_MAIL_POLL_SECONDS, 20),
    maxAttempts: int(process.env.KOLIBRI_MAIL_MAX_ATTEMPTS, 6),
  };
};

/**
 * Read once at start-up and then *in place* whenever a setting changes.
 *
 * In place, rather than behind a getter that rebuilds them: `env.mail` and
 * `env.ai` are read in seventy-odd places and handed around as objects, and a
 * getter that returned a new one each time would break the identity every one
 * of those already relies on.
 */
const mail = computeMail();

/**
 * Optional first-run provisioning, so an automated deployment comes up ready
 * to use instead of waiting for a human to claim the instance in a browser.
 */
/**
 * The model that reviews a task, and which company's it is.
 *
 * Three providers, one key each, and the vendor's own variable name read
 * alongside Kolibri's for the same reason the `SCW_*` names are read above: a
 * `.env` that already has `ANTHROPIC_API_KEY` in it should not need a second
 * copy of the same secret under a different name.
 *
 * Every default lives here rather than in the adapters, so `docs/ai.md` and
 * this block are the only two places that have to agree.
 */
const computeAi = () => ({
  key: setting(
    'KOLIBRI_AI_API_KEY',
    'ANTHROPIC_API_KEY',
    'GEMINI_API_KEY',
    'OPENROUTER_API_KEY',
  ) ?? '',
  model: setting('KOLIBRI_AI_MODEL') ?? '',
  /**
   * The model a support widget's assistant asks, when it should not be the one
   * above. Empty is that one.
   *
   * One model served everything, and the three things it serves want different
   * ones: a board is design work a large model earns its price on, while a
   * support answer is a few sentences read off pages it was handed — a quarter
   * of the price, or a fortieth, for the same answer. Same provider and key; only
   * the name differs, so it has to be a model that provider has.
   */
  supportModel: setting('KOLIBRI_AI_SUPPORT_MODEL') ?? '',
  /**
   * The model that chooses which knowledge pages a support answer is given,
   * where they are too many to give all — empty is the support model above.
   * It reads a list of every page and names a few numbers: far less work than
   * the answer, and the list is most of what it reads. Same provider and key.
   */
  chooserModel: setting('KOLIBRI_AI_SUPPORT_CHOOSER_MODEL') ?? '',
  /**
   * The model that turns a ticket + PR context into a plain-language test brief.
   * Empty falls back to `KOLIBRI_AI_MODEL`.
   */
  testingModel: setting('KOLIBRI_AI_TESTING_MODEL') ?? '',
  /** For a gateway, a proxy, or a model running on the same docker network. */
  baseUrl: setting('KOLIBRI_AI_BASE_URL')?.replace(/\/$/, '') ?? '',
  /**
   * OpenRouter only: the backends it sends a model's calls to first, in order
   * (its `provider.order`), the others kept as fallbacks. Empty leaves the
   * choice to OpenRouter, as it always was.
   *
   * A prompt is cached per backend, and OpenRouter spreads one model's calls
   * over several: measured on 1 December 2026, two calls starting with the same
   * list of pages went to the same backend in two of five rounds — Anthropic,
   * Google and Azure all serve `anthropic/` models — and only then did the
   * second read the first one's cache.
   */
  openrouterProviders: (setting('KOLIBRI_AI_OPENROUTER_PROVIDERS') ?? '').split(',').map((one) => one.trim().toLowerCase()).filter(Boolean),
  timeoutMs: int(process.env.KOLIBRI_AI_TIMEOUT_MS, 20_000),
  /**
   * How many reviews one person may ask for. A review is the first thing in
   * this app that costs money per click, so the bucket is small and the window
   * is long — nobody reviewing tasks by hand notices it, and a loop does.
   */
  burst: int(process.env.KOLIBRI_AI_BURST, 10),
  everySeconds: int(process.env.KOLIBRI_AI_EVERY_SECONDS, 20),
});

const ai = computeAi();

const computeTelegram = () => ({
  botToken: setting('KOLIBRI_TELEGRAM_BOT_TOKEN') ?? '',
  /** Overridable so a test can point at a local stand-in. */
  apiBase: (setting('KOLIBRI_TELEGRAM_API') ?? 'https://api.telegram.org').replace(/\/$/, ''),
  /** How long one long-poll waits. Telegram allows up to 50. */
  pollSeconds: Math.min(50, Math.max(1, int(process.env.KOLIBRI_TELEGRAM_POLL_SECONDS, 25))),
  /** Give up on one notification after this many failed sends. */
  maxAttempts: int(process.env.KOLIBRI_TELEGRAM_MAX_ATTEMPTS, 5),
});

const telegram = computeTelegram();

/**
 * Client credentials for signing in to somebody else's mailbox.
 *
 * Per instance rather than per workspace, because they identify *this
 * deployment* to Google and Microsoft — an app registration carrying this
 * server's callback URL — and because whoever can create one is whoever runs
 * the server. A workspace admin connects a mailbox with them; they do not
 * supply their own.
 *
 * Through `setting` like the relay and the bot token, so an admin who discovers
 * they need OAuth after the container is running types it into Settings rather
 * than editing a compose file. Empty means the provider is not offered at all,
 * which is the right shape for an instance whose owner never wanted Gmail.
 */
const computeMailOAuth = () => ({
  google: {
    clientId: setting('KOLIBRI_MAIL_OAUTH_GOOGLE_CLIENT_ID') ?? '',
    clientSecret: setting('KOLIBRI_MAIL_OAUTH_GOOGLE_CLIENT_SECRET') ?? '',
  },
  microsoft: {
    clientId: setting('KOLIBRI_MAIL_OAUTH_MICROSOFT_CLIENT_ID') ?? '',
    clientSecret: setting('KOLIBRI_MAIL_OAUTH_MICROSOFT_CLIENT_SECRET') ?? '',
    /** `common` works for most; a single-tenant registration needs its own id. */
    tenant: setting('KOLIBRI_MAIL_OAUTH_MICROSOFT_TENANT') ?? 'common',
  },
});

const mailOAuth = computeMailOAuth();

/**
 * The region an endpoint names, for the providers that spell it into the host.
 *
 * SigV4 signs the region into every request, so a wrong one is refused with a
 * signature error that says nothing about regions — and most providers put it
 * in the host anyway: `s3.fr-par.scw.cloud`, `s3.eu-central-1.amazonaws.com`,
 * `s3.eu-central-003.backblazeb2.com`, `fsn1.your-objectstorage.com`. Asking
 * somebody to type again what they have just pasted is how a backup setting
 * gets left half-finished. Anything that does not match is `us-east-1`, which
 * is what MinIO answers to; a typed region always wins over this.
 */
export function regionOf(endpoint: string): string {
  let host: string;
  try {
    host = new URL(endpoint).hostname.toLowerCase();
  } catch {
    return 'us-east-1';
  }
  // Cloudflare signs for a region called `auto`; Hetzner puts it first.
  if (host.endsWith('.r2.cloudflarestorage.com')) return 'auto';
  const first = host.match(/^([a-z]{2,}\d+)\.your-objectstorage\.com$/);
  if (first) return first[1];
  const labelled = host.match(/^s3[.-]([a-z0-9-]+)\./);
  // `s3.amazonaws.com` is the global endpoint, not a region called amazonaws.
  if (labelled && !['amazonaws', 'dualstack', 'accesspoint'].includes(labelled[1])) return labelled[1];
  return 'us-east-1';
}

/**
 * The store's own address, given a bucket's.
 *
 * A bucket has an address of its own at most providers —
 * `https://kolibri-backups.s3.fr-par.scw.cloud` — and that is an easy thing to
 * paste into a field called Endpoint. The name was then put in the path as well, so
 * every object went to `kolibri-backups/backups/…` *inside* the bucket: the
 * test passed, every night was green, and the listing a restore starts from
 * found nothing. With the region left empty it at least failed, as a wrong
 * region.
 *
 * Only a host that opens with this very bucket's name, and only where what is
 * left is still recognisably a store: `minio.example.com` with a bucket called
 * `minio` is an endpoint, and taking the name off would break it. What this
 * does not recognise is caught by what the store answers — see `misplaced` in
 * `adapters/s3/backup.ts`.
 */
function storeOf(endpoint: string, bucket: string): string {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return endpoint;
  }
  const name = `${bucket.toLowerCase()}.`;
  if (!bucket || !url.hostname.startsWith(name)) return endpoint;
  const rest = url.hostname.slice(name.length);
  if (!/^s3[.-]/.test(rest) && regionOf(`https://${rest}`) === 'us-east-1') return endpoint;
  url.hostname = rest;
  return url.toString().replace(/\/+$/, '');
}

/**
 * Backups, and the places one can go.
 *
 * Three of them, and any one is enough to switch the nightly run on:
 *
 *   - **A directory** (`KOLIBRI_BACKUP_DIR`), mounted from somewhere other than
 *     the data volume. The only one that keeps snapshots on this machine, and
 *     the only one that is environment-only — a path is worth nothing until a
 *     volume is mounted at it, and mounting one is a deployment's decision.
 *   - **A bucket** of its own (`KOLIBRI_BACKUP_S3_*`), independent of where the
 *     uploads live. Typed into Settings → Server like the relay is, because a
 *     bucket is the kind of thing somebody sets up after the container runs.
 *   - **An address** (`KOLIBRI_BACKUP_EMAIL`), sent the database as an
 *     attachment through whichever transport mail already uses. With
 *     `KOLIBRI_BACKUP_EMAIL_ONLY_FAILURES` it is none of the three: it is
 *     written to when a backup fails, and something else has to hold them.
 *
 * The bucket borrows what it is not given. With no endpoint of its own and the
 * uploads already in S3, it is on the same provider and signed with the same
 * keys — so on such an instance a bucket name is the whole of the setting, and
 * a key of its own (one allowed to write backups and nothing else) still wins
 * where one is typed. With an endpoint of its own, nothing is borrowed: those
 * keys belong to somebody else's store.
 *
 * `KOLIBRI_BACKUP_OFFSITE` is what this was before it had a bucket of its own:
 * the storage bucket, under the prefix. It still means that, and a named
 * bucket wins over it.
 */
const computeBackup = () => {
  const offsite = bool(process.env.KOLIBRI_BACKUP_OFFSITE, false);
  const bucket = setting('KOLIBRI_BACKUP_S3_BUCKET') ?? (offsite && storage.kind === 's3' ? storage.s3.bucket : '');
  const typed = setting('KOLIBRI_BACKUP_S3_ENDPOINT')?.replace(/\/+$/, '');
  const own = typed && storeOf(typed, bucket);
  const borrowed = !own && storage.kind === 's3';
  // Borrowed exactly as the uploads have it, a bucket's own address included:
  // that is where they are, and correcting it here would look for them elsewhere.
  const endpoint = own || (borrowed ? storage.s3.endpoint : '');
  // Through `text`, not `bool`: compose writes an empty string for an unset
  // `${…:-}`, and `bool('')` is a firm "no" rather than "work it out".
  const pathStyle = text(process.env.KOLIBRI_BACKUP_S3_PATH_STYLE);
  // A fraction is allowed — half a megabyte is a real relay's limit — and
  // anything that is not a positive number is the default rather than "never".
  const emailMb = Number(text(process.env.KOLIBRI_BACKUP_EMAIL_MAX_MB) ?? 10);
  let host = '';
  try { host = endpoint ? new URL(endpoint).hostname.toLowerCase() : ''; } catch { /* the check says so */ }
  return {
    dir: (process.env.KOLIBRI_BACKUP_DIR ?? '').trim(),
    /** Local hour to take it, 0–23. Three in the morning by default. */
    hour: Math.min(23, Math.max(0, int(setting('KOLIBRI_BACKUP_HOUR'), 3))),
    /** How many to keep. `0` keeps every one, and fills the disk in a year. */
    keep: Math.max(0, int(setting('KOLIBRI_BACKUP_KEEP'), 7)),
    /** Copy each snapshot into the storage bucket — the older spelling of a bucket. */
    offsite,
    /** Where in the bucket. Content-addressed blobs share `<prefix>/blobs`. */
    prefix: (text(process.env.KOLIBRI_BACKUP_PREFIX) ?? 'backups').replace(/^\/+|\/+$/g, '') || 'backups',
    s3: {
      endpoint,
      bucket,
      region: setting('KOLIBRI_BACKUP_S3_REGION') ?? (borrowed ? storage.s3.region : regionOf(endpoint)),
      accessKeyId: setting('KOLIBRI_BACKUP_S3_ACCESS_KEY') ?? (borrowed ? storage.s3.accessKeyId : ''),
      secretAccessKey: setting('KOLIBRI_BACKUP_S3_SECRET_KEY') ?? (borrowed ? storage.s3.secretAccessKey : ''),
      // AWS stopped addressing new buckets by path in 2020; MinIO, Scaleway,
      // R2 and Backblaze all take it, and MinIO takes nothing else.
      forcePathStyle: pathStyle !== undefined ? bool(pathStyle, true)
        : borrowed ? storage.s3.forcePathStyle : !host.endsWith('amazonaws.com'),
      /** Endpoint and keys are the storage's, because none were given. */
      borrowed,
      /**
       * A secret key is stored and cannot be opened here — typed under another
       * instance secret, arrived with a restore — and the environment offers
       * none instead. Said as a problem rather than read as "no key", which is
       * what quietly stopped the nightly copy; and not made up for with the
       * storage's key, which would sit beside an access key it never matched.
       */
      unreadable: sealedElsewhere().has('KOLIBRI_BACKUP_S3_SECRET_KEY')
        && text(process.env.KOLIBRI_BACKUP_S3_SECRET_KEY) === undefined,
      /** The very bucket the uploads live in — where their blobs already are. */
      shared: borrowed && bucket === storage.s3.bucket,
    },
    email: {
      to: setting('KOLIBRI_BACKUP_EMAIL') ?? '',
      /** Send it a word when a backup fails, and no copies of any. */
      onlyFailures: bool(setting('KOLIBRI_BACKUP_EMAIL_ONLY_FAILURES'), false),
      /**
       * The largest attachment it will send. Ten megabytes because that is
       * where the strictest common relays stop; Scaleway's API stops at two,
       * which the sender knows for itself.
       */
      maxBytes: Math.floor((emailMb > 0 ? emailMb : 10) * 1024 * 1024),
    },
  };
};

const backup = computeBackup();

/**
 * Read the environment and the stored settings again.
 *
 * Called when a setting is written, so a relay typed into Settings is the
 * relay the next message goes through — without a restart, which is the whole
 * difference between a screen and a compose file.
 */
export function refreshEnv(): void {
  Object.assign(mail, computeMail());
  Object.assign(mailOAuth, computeMailOAuth());
  Object.assign(ai, computeAi());
  Object.assign(telegram, computeTelegram());
  Object.assign(backup, computeBackup());
}

const admin = {
  email: process.env.KOLIBRI_ADMIN_EMAIL ?? '',
  password: process.env.KOLIBRI_ADMIN_PASSWORD ?? '',
  name: process.env.KOLIBRI_ADMIN_NAME ?? 'Owner',
  workspace: process.env.KOLIBRI_WORKSPACE_NAME ?? 'Kolibri',
};

export const env = {
  port: int(process.env.PORT, 4000),
  host: process.env.HOST ?? '0.0.0.0',
  dbFile: process.env.KOLIBRI_DB ?? join(DATA_DIR, 'kolibri.sqlite'),
  uploadDir: UPLOAD_DIR,
  secret: resolveSecret(),
  webDir: resolve(process.env.KOLIBRI_WEB_DIR ?? join(ROOT, 'packages/web/dist')),
  /** Public base URL, used for absolute links in notifications and MCP output. */
  publicUrl: (process.env.KOLIBRI_PUBLIC_URL ?? '').replace(/\/$/, ''),
  /** Turn off to lock the instance down to invited users only. */
  allowSignup: bool(process.env.KOLIBRI_ALLOW_SIGNUP, true),
  maxUploadBytes: int(process.env.KOLIBRI_MAX_UPLOAD_MB, 25) * 1024 * 1024,
  /**
   * The largest import this will read.
   *
   * Bigger than an upload because it is a whole workspace rather than one
   * file, and finite because an archive is read into memory to be read at all
   * — a ZIP can only be opened from its end. An export too big for this is a
   * per-project export, which is the honest answer rather than a server that
   * falls over at four in the morning.
   */
  maxImportBytes: int(process.env.KOLIBRI_MAX_IMPORT_MB, 200) * 1024 * 1024,
  sessionDays: int(process.env.KOLIBRI_SESSION_DAYS, 60),
  logLevel: process.env.KOLIBRI_LOG_LEVEL ?? 'info',
  /** Language for notifications and emails when a recipient has not chosen one. */
  defaultLocale: (process.env.KOLIBRI_DEFAULT_LOCALE ?? 'en').toLowerCase().split('-')[0],
  trustProxy: bool(process.env.KOLIBRI_TRUST_PROXY, true),
  /**
   * Single sign-on. Off unless an issuer and a client are configured; the
   * password form stays available either way unless `oidcOnly` is set.
   */
  oidc: {
    issuer: (process.env.KOLIBRI_OIDC_ISSUER ?? '').replace(/\/$/, ''),
    clientId: process.env.KOLIBRI_OIDC_CLIENT_ID ?? '',
    clientSecret: process.env.KOLIBRI_OIDC_CLIENT_SECRET ?? '',
    scope: process.env.KOLIBRI_OIDC_SCOPE ?? 'openid email profile',
    /** What to call the button. */
    label: process.env.KOLIBRI_OIDC_LABEL ?? 'Single sign-on',
    /** Create an account for anybody the provider vouches for. */
    autoCreate: bool(process.env.KOLIBRI_OIDC_AUTO_CREATE, true),
    /** Hide the password form entirely. */
    only: bool(process.env.KOLIBRI_OIDC_ONLY, false),
    /**
     * Where the groups live in the token. A dotted path, because Keycloak puts
     * them at `resource_access.kolibri.roles` and Entra at `groups`, and
     * neither is going to change for us.
     */
    groupsClaim: process.env.KOLIBRI_OIDC_GROUPS_CLAIM ?? 'groups',
    /** `group=role, group=role` — see `oidc.ts`. Empty leaves roles alone. */
    roleMap: process.env.KOLIBRI_OIDC_ROLE_MAP ?? '',
    /**
     * The role somebody in none of the mapped groups gets. `none` refuses the
     * sign-in, which is how "only these groups may in" is written.
     */
    defaultRole: (process.env.KOLIBRI_OIDC_DEFAULT_ROLE ?? 'member').trim().toLowerCase(),
    /**
     * The workspace an account made through the provider joins, by slug or id.
     * Without it, a lone workspace on the instance is joined and anything else
     * gets its own — see `joinWorkspace` in `auth.ts`.
     */
    workspace: process.env.KOLIBRI_OIDC_WORKSPACE ?? '',
    /**
     * The email domains that may sign in through the provider, exactly as
     * written: `example.com` does not admit `eu.example.com`. Empty admits
     * whoever the provider vouches for, which is right for a company directory
     * and wrong for a provider anybody can have an account at — see
     * `domainAllowed` in `oidc.ts`.
     */
    allowedDomains: (process.env.KOLIBRI_OIDC_ALLOWED_DOMAINS ?? '')
      .split(',').map((domain) => domain.trim().toLowerCase().replace(/^@/, '')).filter(Boolean),
    /**
     * A claim that has to name one of those domains as well, for a provider
     * that says which organisation an account belongs to separately from its
     * address. Google's is `hd`. Empty checks the address alone.
     */
    domainClaim: (process.env.KOLIBRI_OIDC_DOMAIN_CLAIM ?? '').trim(),
    /** OpenID Connect's `prompt`, passed through: `select_account`, `login`, `consent`. */
    prompt: (process.env.KOLIBRI_OIDC_PROMPT ?? '').trim(),
  },
  /**
   * Web Push. On by default: the key pair is generated into the data directory
   * on first use, and a browser that never asks for permission never hears
   * about it. Set the pair explicitly to keep subscriptions across a restore.
   */
  push: {
    enabled: bool(process.env.KOLIBRI_PUSH, true),
    publicKey: process.env.KOLIBRI_VAPID_PUBLIC ?? '',
    privateKey: (process.env.KOLIBRI_VAPID_PRIVATE ?? '').replace(/\\n/g, '\n'),
    /** Who a push service should complain to. */
    subject: process.env.KOLIBRI_VAPID_SUBJECT ?? '',
    /**
     * Where the packaged app's pushes go: the relay that holds the publisher's
     * APNs key and Firebase account, which a self-hosted server cannot have —
     * see `adapters/push/app.ts`. What it is sent is a phone's token, which
     * platform, and a language; never what happened. Empty turns the app's
     * pushes off and leaves web push alone. Only somebody running their own
     * build of the app, with their own credentials, has a reason to change it.
     */
    relay: process.env.KOLIBRI_PUSH_RELAY ?? 'https://push.kolibri.day',
  },
  /**
   * Telegram. A third way to be told, next to the bell, email and Web Push.
   *
   * Off without a bot token, and the token is the only thing that has to be
   * configured: the link between an account and a chat is made by the person
   * themselves, from their own Telegram. Updates are collected by long-polling
   * `getUpdates` rather than by a webhook, because a self-hosted instance
   * behind NAT has no public URL to give Telegram — and the ones that do have
   * one still should not need to expose an endpoint for this.
   */
  telegram,
  /**
   * Where this server is willing to connect when a *feature* names an address:
   * an outgoing webhook's URL, a Web Push endpoint.
   *
   * By default, nowhere private. A webhook URL is typed in by a person with an
   * admin role in some workspace, and on an instance where anybody can sign up
   * and make a workspace that is anybody — so the address is checked, the name
   * is resolved before the connection rather than during it, and loopback, the
   * RFC 1918 ranges and the cloud metadata service are all refused.
   *
   * Set `KOLIBRI_ALLOW_PRIVATE_WEBHOOKS=1` on an instance where posting to
   * `http://n8n:5678` on its own docker network is the point. That is a real
   * thing to want; it is just not a safe default for the instance that has not
   * thought about it.
   */
  outbound: {
    allowPrivate: bool(process.env.KOLIBRI_ALLOW_PRIVATE_WEBHOOKS, false),
  },
  /** A shared secret a mail provider posts bounce reports with. Empty disables it. */
  bounceToken: process.env.KOLIBRI_BOUNCE_TOKEN ?? '',
  /**
   * Days a deleted thing stays in the trash before it goes for good. `0` — the
   * default — keeps it until somebody empties the trash themselves. A default
   * that quietly destroyed things after a month would be a policy this project
   * has no business choosing for somebody else's data.
   */
  trashDays: Math.max(0, Number(process.env.KOLIBRI_TRASH_DAYS ?? 0) || 0),
  /**
   * Backups that take themselves.
   *
   * Off until somebody says where they go — a directory, a bucket or an
   * address, see `computeBackup` — because where somebody else's backups
   * belong is not this program's decision, and a default of "next to the
   * database" would put the copy on the disk whose failure it is meant to
   * survive.
   *
   * `KEEP` is a count and not a number of days: a count is what a disk has
   * room for, and an instance that was off for a fortnight should still have
   * seven snapshots rather than none. It governs the directory only; nothing
   * here deletes from a bucket or an inbox.
   */
  backup,
  demo: bool(process.env.KOLIBRI_DEMO, false),
  storage,
  mail,
  mailOAuth,
  admin,
  /** Fill an empty database with the demo workspace on first start. */
  seedDemo: bool(process.env.KOLIBRI_SEED_DEMO, false),
  /**
   * `test-inbox` means the relay is a local capture tool (Mailpit and friends):
   * messages are delivered and then go nowhere. Worth saying out loud, because
   * every other signal in the app looks identical to real delivery.
   */
  get mailMode(): 'off' | 'relay' | 'scaleway' | 'test-inbox' {
    if (this.mailTransport === 'scaleway') return 'scaleway';
    if (!mail.host) return 'off';
    return /^(mailpit|mailhog|maildev|localhost|127\.0\.0\.1|::1)$/i.test(mail.host) ? 'test-inbox' : 'relay';
  },
  /**
   * Which way mail leaves, when there is more than one way it could.
   *
   * `KOLIBRI_MAIL_TRANSPORT` settles it outright. Otherwise a Scaleway key
   * wins, on the grounds that nobody sets an API key for a provider they did
   * not mean to send through — and a deployment that has both configured
   * usually has the SMTP block left over from the arrangement it replaced.
   */
  get mailTransport(): 'off' | 'smtp' | 'scaleway' {
    const asked = setting('KOLIBRI_MAIL_TRANSPORT')?.trim().toLowerCase();
    const { scaleway } = mail;
    if (asked === 'smtp') return mail.host ? 'smtp' : 'off';
    if (asked === 'scaleway') return scaleway.secretKey && scaleway.projectId ? 'scaleway' : 'off';
    if (scaleway.secretKey && scaleway.projectId) return 'scaleway';
    return mail.host ? 'smtp' : 'off';
  },
  /** Mail is configured; with no transport nothing is ever sent. */
  get mailEnabled(): boolean {
    return this.mailTransport !== 'off';
  },
  /** A bot token is the whole of the Telegram configuration. */
  get telegramEnabled(): boolean {
    return !!this.telegram.botToken;
  },
  ai,
  /**
   * Whose model answers, when a key is present at all.
   *
   * `KOLIBRI_AI_PROVIDER` settles it outright, and downgrades to `off` when the
   * provider it names has no key — the same refusal to silently fall through to
   * a different provider that `mailTransport` makes, and for a stronger reason
   * here: the fallback would send the workspace's words to a company nobody
   * chose.
   *
   * Otherwise the provider is read off whichever vendor variable is set, with
   * Anthropic first where several are. A key under `KOLIBRI_AI_API_KEY` alone
   * says nothing about whose it is, so that case needs the provider named.
   */
  get aiProvider(): 'off' | 'anthropic' | 'gemini' | 'openrouter' {
    const asked = setting('KOLIBRI_AI_PROVIDER')?.trim().toLowerCase();
    if (asked === 'anthropic' || asked === 'gemini' || asked === 'openrouter') {
      return ai.key ? asked : 'off';
    }
    if (asked) return 'off';
    if (setting('ANTHROPIC_API_KEY')) return 'anthropic';
    if (setting('GEMINI_API_KEY')) return 'gemini';
    if (setting('OPENROUTER_API_KEY')) return 'openrouter';
    return 'off';
  },
  /** A model is reachable. The workspace switch decides whether it is asked. */
  get aiEnabled(): boolean {
    return this.aiProvider !== 'off';
  },
};

export type Env = typeof env;

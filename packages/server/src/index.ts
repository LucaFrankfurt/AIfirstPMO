import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { CLOCK_HEADER } from '@kolibri/shared';
import { close, constraintFailure, currentSeq, run } from './kernel/platform/db/index.ts';
import { ROOT, env } from './kernel/platform/env.ts';
import { authenticate } from './kernel/identity/auth.ts';
import { startMailWorker, stopMailWorker } from './adapters/mail/mail.ts';
import { startMailPoller, stopMailPoller } from './modules/mail/poll.ts';
import { startScheduler, stopScheduler } from './modules/automation/scheduler.ts';
import { startTelegram, stopTelegram } from './adapters/telegram/telegram.ts';
import { provision } from './modules/operations/provision.ts';
import { installSettings } from './kernel/platform/settings.ts';
import { installEffects } from './wiring.ts';
import { buildCsp, buildFrameCsp, FRAME_FILE } from './kernel/platform/csp.ts';
import { HttpError, Router, badRequest, decodeParam, send, type Ctx } from './kernel/platform/http.ts';
import { overTls, publicOrigin } from './kernel/platform/origin.ts';
import { registerAiRoutes } from './modules/ai-review/routes/ai.ts';
import { registerTestingRoutes } from './modules/testing/routes/testing.ts';
import { registerAuthRoutes } from './kernel/identity/routes/auth.ts';
import { registerWorkspaceRoutes } from './kernel/identity/routes/workspaces.ts';
import { registerMailRoutes } from './adapters/mail/routes/mail.ts';
import { registerMailboxRoutes } from './modules/mail/routes/mail.ts';
import { registerTelegramRoutes } from './adapters/telegram/routes/telegram.ts';
import { registerPushRoutes } from './adapters/push/routes/push.ts';
import { registerEntityRoutes } from './kernel/write-path/routes/entities.ts';
import { registerExportRoutes } from './adapters/transfer/routes/export.ts';
import { registerSecretRoutes } from './modules/secrets/routes/secrets.ts';
import { registerFileRoutes } from './kernel/files/routes/files.ts';
import { registerMcpRoutes } from './adapters/mcp/routes/mcp.ts';
import { registerOAuthRoutes } from './adapters/oauth/routes/oauth.ts';
import { registerSearchRoutes } from './kernel/search/routes/search.ts';
import { registerSettingsRoutes } from './kernel/platform/routes/settings.ts';
import { registerInboundRoutes } from './adapters/webhooks/routes/inbound.ts';
import { registerCalendarRoutes } from './adapters/calendar/routes/calendar.ts';
import { registerShareRoutes } from './adapters/share/routes/share.ts';
import { registerReporterRoutes } from './adapters/share/routes/reporter.ts';
import { registerSyncRoutes } from './kernel/sync/routes/sync.ts';
import { registerSupportRoutes } from './modules/support/routes/support.ts';
import { registerRuleRoutes } from './modules/automation/routes/rules.ts';
import { registerRuleTidyRoutes } from './modules/automation/routes/tidy.ts';
import { registerColumnRoutes } from './modules/work/routes/columns.ts';
import { registerLabelRoutes } from './modules/planning/routes/labels.ts';
import { registerRoadmapRoutes } from './modules/products/routes/roadmap.ts';
import { registerDashboardRoutes } from './kernel/identity/routes/dashboard.ts';
import { registerWidgetRoutes } from './adapters/widget/routes/widget.ts';

// Before any route reads a setting: what an admin stored in the database wins
// over the environment, and `env` has been reading nothing until now.
installSettings();

// And before any route can write one: `repo` offers a hook rather than calling
// the rules engine by name, so somebody has to take it up. See `lib/wiring.ts`.
installEffects();

const router = new Router();

// Order matters: specific paths must be registered before the generic
// `/api/workspaces/:ws/:collection` CRUD routes.
registerAuthRoutes(router);
registerWorkspaceRoutes(router);
registerMailRoutes(router);
// Before the generic routes: `/api/workspaces/:ws/mail` is a search over
// messages, which are not entities and have no collection — see the registry's
// note on `mailbox` for why they are not.
registerMailboxRoutes(router);
registerTelegramRoutes(router);
registerPushRoutes(router);
// Before `registerEntityRoutes`, which owns the generic `/api/:collection/:id`
// and would otherwise answer `DELETE /api/me/calendar` with "unknown
// collection me". Specific before generic, the way the auth routes above are.
registerCalendarRoutes(router);
// Also before the generic routes, for the same reason: `/api/instance/...` is
// not a collection called `instance`.
registerSettingsRoutes(router);
registerSyncRoutes(router);
registerSearchRoutes(router);
// Also before the generic routes: `/api/tasks/:id/review` is a thing that
// happens to a task, not a collection called `tasks` with a member `review`.
registerAiRoutes(router);
registerTestingRoutes(router);
registerFileRoutes(router);
// Before the generic routes as well: `/api/secrets/:id/reveal` is something
// that happens to a secret, not a row in a collection called `reveal`. The
// label's own five routes are the generic ones — only the value has its own.
registerSecretRoutes(router);
// Before the generic routes too: `/api/workspaces/:ws/export` is not a
// collection called "export", and `/api/import/archive` is not a row in one
// called "import".
registerExportRoutes(router);
registerOAuthRoutes(router);
registerMcpRoutes(router);
// Before the generic routes: `/api/widgets/:id/secret` is something handed
// over, not a row in a collection called `secret`.
registerSupportRoutes(router);
// Before the generic routes: `/api/workspaces/:ws/roadmap-rule` is a setting,
// not a collection called `roadmap-rule`.
registerRoadmapRoutes(router);
registerRuleRoutes(router);
registerRuleTidyRoutes(router);
registerLabelRoutes(router);
// `/api/states/:id/remove` is a deletion with its cards, not a row.
registerColumnRoutes(router);
// Before the generic routes as well: `/api/workspaces/:ws/dashboard-default` is
// a setting, not a collection called `dashboard-default`.
registerDashboardRoutes(router);
// Before the generic routes: `/api/intakes/:id/answer` is a mail, and the verbs
// a report has there are accept and decline.
registerReporterRoutes(router);
registerEntityRoutes(router);
registerShareRoutes(router);
registerInboundRoutes(router);
registerWidgetRoutes(router);

/**
 * `ready` turns true once provisioning finished (bucket reachable, owner
 * account created). The container is "healthy" as soon as it can answer, so a
 * slow object store shows up here rather than in a restart loop.
 */
let ready = false;

router.get('/api/health', () => ({
  status: 'ok',
  ready,
  seq: currentSeq(),
  uptime: Math.round(process.uptime()),
  storage: env.storage.kind,
  // 'off' | 'relay' | 'test-inbox' — a boolean would call a capture tool
  // "working", which is the confusion this avoids.
  mail: env.mailMode,
  // Named rather than a boolean, for the same reason `mail` is: which company
  // answers is the part an operator wants to see confirmed.
  ai: env.aiProvider,
}));

/**
 * The API, as a machine reads it.
 *
 * Unauthenticated on purpose. It contains no secrets — a `secret` field is left
 * out of it entirely — and it describes a surface whose every route asks for
 * credentials anyway. The people who need it most are the ones who do not have
 * a token yet: a client generator is pointed at this before anybody has signed
 * in, and putting it behind auth would mostly mean pasting the file around.
 *
 * Read once and kept. It ships with the image and cannot change under a running
 * process, so re-reading 600KB per request would buy nothing.
 *
 * The Dockerfile copies this one file deliberately — `docs/` is otherwise not
 * in the runtime image at all, which is the failure this would have had: green
 * on a checkout, 404 on every instance anybody actually runs. `paths.test.ts`
 * pins both halves.
 */
const SPEC = join(ROOT, 'docs/openapi.json');
let spec: string | null = null;

router.get('/openapi.json', (ctx: Ctx) => {
  if (spec === null) spec = existsSync(SPEC) ? readFileSync(SPEC, 'utf8') : '';
  if (!spec) throw new HttpError(404, 'This build carries no API document', 'not_found');
  ctx.res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(spec)),
    // Generated at build time and constant for the life of the process, but a
    // deploy replaces it — so revalidate rather than cache hard.
    'cache-control': 'no-cache',
  });
  ctx.res.end(spec);
  return undefined;
});

/* ------------------------------------------------------------ static files */

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(pathname: string, res: ServerResponse): boolean {
  if (!existsSync(env.webDir)) return false;
  const relative = normalize(decodeParam(pathname, 'The path')).replace(/^([/\\.]+)/, '');
  const candidate = resolve(join(env.webDir, relative));
  const isFile = candidate.startsWith(env.webDir) && existsSync(candidate) && statSync(candidate).isFile();
  const file = isFile ? candidate : join(env.webDir, 'index.html');
  if (!existsSync(file)) return false;

  const ext = extname(file);
  // Vite fingerprints assets, so everything under /assets can be cached hard.
  const immutable = isFile && relative.startsWith('assets/');
  /*
   * The artboard frame is the one file served under a different policy — see
   * `buildFrameCsp`. Cached hard as well, and that is not a nicety: the service
   * worker is never asked for a sandboxed frame, so the browser's own cache is
   * the only thing that can draw a canvas offline. The app asks for it with its
   * hash in the query, so a new build is a new address.
   */
  const frame = isFile && relative === FRAME_FILE;
  if (frame) {
    res.setHeader('content-security-policy', FRAME_CSP);
    res.removeHeader('x-frame-options');
  }
  res.writeHead(200, {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': immutable || frame ? 'public, max-age=31536000, immutable' : 'no-cache',
    'content-length': String(statSync(file).size),
  });
  createReadStream(file)
    // A read that fails once the checks above have passed — the build swapped
    // out by a deploy mid-request, a disk going bad — is this response's
    // problem, not the process's. With no listener it was an uncaught `error`
    // event, which ends the process: measured with a file that is a file to
    // `statSync` and an EIO to `read`. The files route has always had this.
    .on('error', (err) => {
      log('warn', `serving ${relative} failed: ${err.message}`);
      res.destroy();
    })
    .pipe(res);
  return true;
}

/* -------------------------------------------------------------- the server */

const CSP = buildCsp(env.storage);
const FRAME_CSP = buildFrameCsp();

function securityHeaders(res: ServerResponse, secure: boolean): void {
  res.setHeader('content-security-policy', CSP);
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'same-origin');
  res.setHeader('x-frame-options', 'DENY');
  // Only where there is TLS to insist on. Sent to a browser reaching a laptop
  // over http, this would lock that hostname to https for six months — which
  // for `localhost` is somebody's afternoon gone.
  //
  // No `includeSubDomains` and no `preload`: both are the operator's decision
  // about hosts this process knows nothing about, and both are hard to undo.
  if (secure) res.setHeader('strict-transport-security', 'max-age=15552000');
}

/**
 * What a request that threw is answered with, decided in one place.
 *
 * An `HttpError` carries its own status. A constraint the database refused is
 * a bad request that happens to arrive as an exception — see
 * `constraintFailure` — and is logged all the same, because a constraint
 * failing on a path that should never produce one is still worth seeing; it is
 * the *status* that was wrong. Everything else is a 500, and a line in the log.
 */
function failed(req: IncomingMessage, res: ServerResponse, err: unknown, pathname: string): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (err instanceof HttpError) {
    send(res, err.status, { error: err.code ?? 'error', message: err.message, ...(err.details ?? {}) });
    return;
  }
  const refused = constraintFailure(err);
  if (refused) {
    log('warn', `${req.method} ${pathname} refused by the database: ${refused}`);
    send(res, 400, { error: 'bad_request', message: refused });
    return;
  }
  log('error', `${req.method} ${pathname} failed`, err);
  send(res, 500, { error: 'internal_error', message: 'Something went wrong' });
}

/** The request's URL — which a `Host` of `[` cannot make, and which used to end the process. */
function requestUrl(req: IncomingMessage): URL {
  try {
    return new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  } catch {
    throw badRequest('The request line and the Host header do not make a URL');
  }
}

/**
 * Nothing a request does may end the process.
 *
 * The one `catch` below used to begin after the route was matched, and the
 * listener is `async` with nothing awaiting it — so whatever threw before
 * that point was an unhandled rejection, and Node ends the process on one.
 * Measured, before this: a single request with `%E0` in a path parameter, in a
 * path for the web build, or `[` as its Host, and the server was gone, signed
 * in or not. This catches everything the listener lets through, to the same
 * answers as the `catch` inside it.
 */
const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  handle(req, res).catch((err) => failed(req, res, err, (req.url ?? '/').split('?')[0]));
});

/** The packaged app's origins (see `capacitor.config.ts`); no other site is granted CORS. */
const NATIVE_ORIGINS = new Set(['capacitor://localhost', 'https://localhost']);

function trustedOrigin(origin: string, ctx: Ctx): boolean {
  if (NATIVE_ORIGINS.has(origin)) return true;
  try {
    return origin === new URL(publicOrigin(ctx)).origin;
  } catch {
    return false;
  }
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = requestUrl(req);
  const early: Ctx = { req, res, url, params: {}, query: url.searchParams, method: req.method ?? 'GET' };
  securityHeaders(res, overTls(early));
  const origin = req.headers.origin;
  if (origin) res.setHeader('vary', 'Origin');
  if (origin && trustedOrigin(origin, early)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('access-control-allow-credentials', 'true');
    // A response header a cross-origin caller may not read might as well not
    // have been sent: the packaged app loads from `capacitor://localhost`, so
    // without this the clock `send` puts on every answer is invisible to
    // exactly the clients most likely to have a wrong one of their own.
    res.setHeader('access-control-expose-headers', CLOCK_HEADER);
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
      // `x-kolibri-client` is what a packaged app sends to be given a session
      // token; a preflight that does not list it fails the sign-in before it
      // is made, which is a CORS error in a WebView and no server log at all.
      'access-control-allow-headers': 'content-type,authorization,x-filename,x-kolibri-client,mcp-protocol-version',
      'access-control-max-age': '86400',
    });
    res.end();
    return;
  }

  const match = router.match(req.method ?? 'GET', url.pathname);

  if (!match) {
    if (req.method === 'GET' && !url.pathname.startsWith('/api/') && serveStatic(url.pathname, res)) return;
    send(res, 404, { error: 'not_found', message: `No route for ${req.method} ${url.pathname}` });
    return;
  }

  const ctx: Ctx = {
    req, res, url,
    params: match.params,
    query: url.searchParams,
    method: req.method ?? 'GET',
  };

  // The connector flow, and only that, leaves a trail. When a client on somebody
  // else's servers says "registration failed" there is otherwise nothing to look
  // at: the request either never arrived, or arrived and was refused for a
  // reason only this process knows. One line per step turns a guess into a fact,
  // and these are the only paths quiet enough to log every hit.
  if (TRACED.test(url.pathname)) traceStart(ctx);

  try {
    ctx.auth = authenticate(ctx) ?? undefined;
    const result = await match.handler(ctx);
    if (res.writableEnded || res.headersSent) return; // handler streamed its own response
    send(res, result === undefined ? 204 : 200, result ?? null);
  } catch (err) {
    failed(req, res, err, url.pathname);
  }
}

/**
 * The OAuth and MCP endpoints, which are the ones a stranger's software talks
 * to and the ones nobody can watch from the outside.
 */
const TRACED = /^\/(oauth\/|mcp$|\.well-known\/oauth)/;

/**
 * Log how it ended, once, whatever ends it.
 *
 * `finish` fires for a normal response, a streamed one and a connection that
 * died mid-flight, which is exactly the set of outcomes worth knowing about.
 * The user agent is included because "which client was this" is the first
 * question every time, and the response's `error` code is not visible here —
 * the status and the path have to carry it.
 */
function traceStart(ctx: Ctx): void {
  const agent = String(ctx.req.headers['user-agent'] ?? '').slice(0, 60);
  ctx.res.on('finish', () => {
    const status = ctx.res.statusCode;
    log(status >= 400 ? 'warn' : 'info', `${ctx.method} ${ctx.url.pathname} → ${status}${agent ? `  (${agent})` : ''}`);
  });
}

server.keepAliveTimeout = 65_000;
server.headersTimeout = 70_000;
// SSE connections stay open for as long as the tab does.
server.requestTimeout = 0;

const LEVELS = ['debug', 'info', 'warn', 'error'];
function log(level: string, message: string, extra?: unknown): void {
  if (LEVELS.indexOf(level) < LEVELS.indexOf(env.logLevel)) return;
  const line = `${new Date().toISOString()} ${level.toUpperCase()} ${message}`;
  if (level === 'error') console.error(line, extra ?? '');
  else console.log(line);
}

/** Housekeeping: expired sessions and the replay-protection log. */
function sweep(): void {
  const now = Date.now();
  run(`DELETE FROM sessions WHERE expires_at < ?`, now);
  run(`DELETE FROM applied_mutations WHERE applied_at < ?`, now - 30 * 86_400_000);
  run(`DELETE FROM email_queue WHERE sent_at IS NOT NULL AND sent_at < ?`, now - 30 * 86_400_000);
}

if (process.env.NODE_ENV !== 'test') {
  server.listen(env.port, env.host, () => {
    log('info', `Kolibri listening on http://${env.host}:${env.port}`);
    log('info', `Database: ${env.dbFile}`);
    if (!existsSync(env.webDir)) log('warn', `Web build not found at ${env.webDir} — run "npm run build"`);
  });

  // Provisioning runs alongside the server: the object store may still be
  // starting in the same compose stack, and waiting for it should not make the
  // container look dead to an orchestrator.
  provision(log)
    .then(() => {
      ready = true;
      startMailWorker();
      startMailPoller();
      startScheduler();
      startTelegram();
    })
    .catch(() => {
      log('error', 'Provisioning failed — exiting so the restart policy can try again');
      process.exit(1);
    });

  sweep();
  setInterval(sweep, 6 * 3600_000).unref();

  // A background write that loses a lock race is logged; by default Node would end the process on it.
  process.on('unhandledRejection', (reason) => log('error', 'Unhandled rejection in background work', reason));
}

const shutdown = (signal: string) => {
  log('info', `${signal} received, shutting down`);
  stopMailWorker();
  stopMailPoller();
  stopScheduler();
  stopTelegram();
  server.close(() => {
    close();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

export { server, router };

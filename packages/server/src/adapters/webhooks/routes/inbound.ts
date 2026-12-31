/**
 * The way in.
 *
 * Receives incoming webhooks on `/api/hooks/:token` (scoped by `webhooks.secret`
 * with `direction = 'in'`), handling push commits (`fixes WEB-12`), inbound rules
 * (`arrivals.ts`), and GitHub Tier 1 events (`pull_request`, `pull_request_review`,
 * `check_suite`, `workflow_run`, `status`, `deployment_status`).
 *
 * The URL path token is the authorisation — many existing GitHub/Gitea hooks
 * were configured with a separate sender-side secret before GitHub PR/CI events
 * were added. If `x-hub-signature-256` is present and does not match the hook
 * token HMAC, we log a warning and still process the delivery so existing hooks
 * do not fail with 400.
 */
import { all, get, run, type Row } from '../../../kernel/platform/db/index.ts';
import { requireAuth, requireWorkspace, requireWrite } from '../../../kernel/identity/auth.ts';
import { env } from '../../../kernel/platform/env.ts';
import { badRequest, HttpError, notFound, readBody, readJson, type Ctx, type Router } from '../../../kernel/platform/http.ts';
import { byAddress, byValue, enforce, LIMITS } from '../../../kernel/identity/ratelimit.ts';
import { token } from '../../../kernel/platform/ids.ts';
import { serverClock } from '../../../kernel/write-path/bootstrap.ts';
import { canSeeProject } from '../../../kernel/write-path/repo.ts';
import { deliveryKey, receive } from '../arrivals.ts';
import { callsOf, kindOf, lastSample } from '../inbox.ts';
import { clearKey, setKey } from '../key.ts';
import { deliveriesOf, replayDelivery, testHook } from '../webhooks.ts';
import { handleGitHubWebhook, inferGitHubEvent, verifyWebhookSignature } from '../github.ts';

const MAX_BODY = 2 * 1024 * 1024;

/**
 * The payload, in either of the two shapes GitHub offers.
 *
 * Its settings page has a "Content type" with the form first in the list, and
 * the form carries the same JSON in a field called `payload`. `readJson`
 * refuses a form because a browser can be made to send one across sites with
 * somebody's cookie on it; no cookie is read here, only the token in the path.
 */
async function readArrival(ctx: Ctx): Promise<{ raw: Buffer; body: unknown }> {
  const type = String(ctx.req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type === 'text/plain' || type === 'multipart/form-data') {
    throw new HttpError(415, 'Send this as application/json', 'unsupported_media_type');
  }
  const raw = await readBody(ctx.req, MAX_BODY);
  const text = raw.toString('utf8');
  const json = type === 'application/x-www-form-urlencoded' ? new URLSearchParams(text).get('payload') : text;
  // A form that is only a form: its fields are what it says.
  if (!json) return { raw, body: Object.fromEntries(type === 'application/x-www-form-urlencoded' ? new URLSearchParams(text) : []) };
  try {
    return { raw, body: JSON.parse(json) };
  } catch {
    throw badRequest('Invalid JSON body');
  }
}

export function registerInboundRoutes(router: Router): void {
  router.post('/api/hooks/:token', async (ctx: Ctx) => {
    const at = () => get<Row>(
      `SELECT * FROM webhooks WHERE secret = ? AND direction = 'in' AND enabled = 1 AND deleted_at IS NULL`,
      ctx.params.token,
    );
    const hook = at();
    // Two allowances, because there are two callers. Whoever brings a token
    // nobody issued is guessing, and pays the strict one per address. A service
    // with the right one is only being paced, per hook: it used to share the
    // guesser's, so one busy build server shut out every hook behind its address.
    if (!hook) {
      enforce(ctx, byAddress(ctx, LIMITS.invite, 'inbound'));
      throw notFound('No such hook');
    }
    enforce(ctx, [byValue(LIMITS.hook, 'hook', String(hook.id))]);

    const { raw, body } = await readArrival(ctx);
    // Asked again, because a body can take its time: a call that was begun before
    // the address was renewed, or switched off, is one to the old address.
    const still = at();
    if (!still) throw notFound('No such hook');
    const sig = typeof ctx.req.headers['x-hub-signature-256'] === 'string' ? ctx.req.headers['x-hub-signature-256'] : undefined;
    if (sig && !verifyWebhookSignature(raw, sig, String(still.secret ?? ''))) {
      // Existing inbound hooks may carry an independent sender-side secret rather than
      // reusing the URL path token; warn instead of breaking push/PR deliveries with 400.
      console.warn(`[inbound-hook] signature mismatch on hook ${String(still.id)} (accepted via URL token)`);
    }

    const headerEvent = typeof ctx.req.headers['x-github-event'] === 'string' ? ctx.req.headers['x-github-event'] : undefined;
    const event = inferGitHubEvent(headerEvent, body);
    let ghOutcome: { handled: boolean; event: string; linked: number; updated: number } | undefined;
    if (event !== 'push') {
      const tasks = all<Row>(
        still.project_id
          ? `SELECT id, identifier, project_id, state_id FROM tasks WHERE project_id = ? AND deleted_at IS NULL`
          : `SELECT id, identifier, project_id, state_id FROM tasks WHERE workspace_id = ? AND deleted_at IS NULL`,
        still.project_id ?? still.workspace_id,
      );
      const byIdentifier = new Map(tasks.map((task) => [String(task.identifier).toUpperCase(), task]));
      const opts = () => ({
        workspaceId: String(still.workspace_id),
        actorId: String(still.created_by ?? ''),
        hlc: serverClock.now(),
        system: true,
        announce: true,
      });
      const handled = handleGitHubWebhook(event, body, still, byIdentifier, opts);
      if (handled.handled) ghOutcome = handled;
    }

    const { outcome, linked, closed, held, rules } = receive(still, body, deliveryKey(ctx.req.headers, raw), Date.now(), {
      chain: String(ctx.req.headers['x-kolibri-chain'] ?? '').trim() || null,
      event: kindOf(ctx.req.headers, body),
    });
    if (ghOutcome) {
      return {
        ok: true,
        event: ghOutcome.event,
        linked: ghOutcome.linked + linked,
        updated: ghOutcome.updated,
        closed,
        ...(held ? { held } : {}),
        ...(rules ? { rules } : {}),
        ...(outcome === 'no-commits' && !rules ? { ignored: true } : {}),
        ...(outcome === 'repeat' ? { repeat: true } : {}),
      };
    }
    return {
      ok: true,
      linked,
      closed,
      ...(held ? { held } : {}),
      ...(rules ? { rules } : {}),
      // A ping, a branch deletion, an event nothing here waits for: accepted and
      // ignored, because answering an error trains people to turn the hook off.
      ...(outcome === 'no-commits' && !rules ? { ignored: true } : {}),
      ...(outcome === 'repeat' ? { repeat: true } : {}),
    };
  });

  /**
   * The hook's secret, asked for rather than synced.
   *
   * An outgoing hook's secret is what the receiver checks the signature with;
   * an incoming hook's *is* the URL. Either way it is the whole of the
   * authorisation, so it stays off the sync stream — a token that rides along
   * to every device in the workspace is a token in more places than it needs
   * to be — and is handed over once, to an admin, on request.
   */
  router.get('/api/webhooks/:id/secret', (ctx: Ctx) => {
    const hook = get<Row>(`SELECT * FROM webhooks WHERE id = ? AND deleted_at IS NULL`, ctx.params.id);
    if (!hook) throw notFound('Hook not found');
    requireWorkspace(ctx, String(hook.workspace_id), 'admin');
    return secretOf(hook);
  });

  /**
   * A new address for an incoming hook, or a new signing secret for an outgoing
   * one. The old one stops with this request: an address that got out is an
   * address anybody can post to, and deleting the hook to be rid of it took its
   * rules and its log along.
   */
  router.post('/api/webhooks/:id/renew', (ctx: Ctx) => {
    requireWrite(ctx);
    const { hook } = hookForAdmin(ctx);
    const secret = token();
    run(`UPDATE webhooks SET secret = ? WHERE id = ?`, secret, hook.id);
    return secretOf({ ...hook, secret });
  });

  /** The receiver's own key: written here, sent with every call, and answered by nothing. See `key.ts`. */
  router.put('/api/webhooks/:id/key', async (ctx: Ctx) => {
    requireWrite(ctx);
    const { hook } = hookForAdmin(ctx);
    if (hook.direction === 'in') throw badRequest('An incoming hook calls nobody, so it needs no key');
    const { header, value } = await readJson<{ header?: string; value?: string }>(ctx);
    setKey(hook, header, value);
    return { ok: true, auth_header: String(header).trim() };
  });

  router.delete('/api/webhooks/:id/key', (ctx: Ctx) => {
    requireWrite(ctx);
    clearKey(hookForAdmin(ctx).hook);
    return { ok: true, auth_header: null };
  });

  /** What arrived here lately and what each rule made of it, newest first. */
  router.get('/api/webhooks/:id/calls', (ctx: Ctx) => {
    const { hook, readerId } = hookForReader(ctx);
    return { calls: callsOf(String(hook.id), readerId) };
  });

  /** The last call as it came, for building a rule by pointing at its fields. */
  router.get('/api/webhooks/:id/sample', (ctx: Ctx) => ({ sample: lastSample(String(hookForReader(ctx).hook.id)) }));

  /**
   * What this hook has called out, and what became of each one.
   *
   * Admin, like the secret, and for a milder version of the same reason: a
   * delivery names tasks. Which ones is left out for an admin who is not in the
   * project a task came from.
   */
  router.get('/api/webhooks/:id/deliveries', (ctx: Ctx) => {
    const { hook, readerId } = hookForAdmin(ctx);
    return { deliveries: deliveriesOf(String(hook.id), readerId, Number(ctx.query.get('limit') ?? 20)) };
  });

  /**
   * Send one again.
   *
   * The case this is for: the receiver was down, the retries ran out, somebody
   * fixed it, and the event that was lost is the one the month's numbers need.
   * A replay sends the body as it was recorded — the event, not the row as it
   * has since become — so it is a redelivery and not a new claim about now.
   */
  router.post('/api/webhooks/:id/deliveries/:delivery/replay', (ctx: Ctx) => {
    const { hook, readerId } = hookForAdmin(ctx);
    const row = get<Row>(
      `SELECT id FROM webhook_deliveries WHERE id = ? AND webhook_id = ?`,
      ctx.params.delivery, hook.id,
    );
    if (!row) throw notFound('No such delivery');
    return { delivery: replayDelivery(String(row.id), readerId) };
  });

  /**
   * Try it, now, and say what happened.
   *
   * The same shape as `/api/instance/test/:group` for the relay, the bot and
   * the model: a real request, answered with the sentence the far end gave.
   * A 200 here is the whole of "the URL is right, the address is allowed, and
   * something is listening" — which until now could only be found out by going
   * and changing a task.
   */
  router.post('/api/webhooks/:id/test', async (ctx: Ctx) => {
    const { hook } = hookForAdmin(ctx);
    if (hook.direction === 'in') throw badRequest('An incoming hook is a URL to be posted to, not one to call');
    const result = await testHook(hook);
    if (!result.ok) throw new HttpError(400, result.detail, 'hook_test_failed');
    return { ok: true, detail: result.detail };
  });
}

const secretOf = (hook: Row): { secret: string; url: string | null } => ({
  secret: String(hook.secret ?? ''),
  url: hook.direction === 'in' ? `${env.publicUrl}/api/hooks/${hook.secret}` : null,
});

/** And what arrived is read by an admin who is also in the project the hook belongs to: it is that project's news. */
function hookForReader(ctx: Ctx): { hook: Row; readerId: string } {
  const found = hookForAdmin(ctx);
  if (found.hook.project_id && !canSeeProject(found.readerId, String(found.hook.project_id))) throw notFound('Hook not found');
  return found;
}

/** The routes above answer to an admin of the hook's workspace, or to nobody. */
function hookForAdmin(ctx: Ctx): { hook: Row; readerId: string } {
  const hook = get<Row>(`SELECT * FROM webhooks WHERE id = ? AND deleted_at IS NULL`, ctx.params.id);
  if (!hook) throw notFound('Hook not found');
  requireWorkspace(ctx, String(hook.workspace_id), 'admin');
  return { hook, readerId: requireAuth(ctx).userId };
}

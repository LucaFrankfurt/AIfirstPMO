/**
 * Signing in, and everything about the account you signed in as.
 *
 * Seventeen endpoints: registration, password and single sign-on, the session
 * cookie, two-factor, the device list, the profile, and API tokens. It was
 * forty-one, because eight concerns had collected in one file — workspaces and
 * invites are `workspaces.ts` now, and mail, Telegram and push are route files
 * of their own beside the adapters they belong to.
 *
 * What is left is one concern with one thread through it: proving who somebody
 * is, and letting them change what that proof is.
 */
import { all, get, run, tx, type Row } from '../../platform/db/index.ts';
import { env } from '../../platform/env.ts';
import { overTls } from '../../platform/origin.ts';
import { leave } from '../../../modules/chat/presence.ts';
import {
  createSession, destroySession, hashPassword, hashToken, requireAuth, requireWorkspace, requireWrite,
  secretEquals, sessionInfo, SESSION_COOKIE, verifyPassword,
} from '../auth.ts';
import { acceptInvite, openInvite } from './workspaces.ts';
import { addMember, createProject, createWorkspace, serverClock } from '../../write-path/bootstrap.ts';
import { generateRecoveryCodes, generateSecret, otpauthUri, verifyCode } from '../totp.ts';
import {
  authorizeUrl, discover, domainAllowed, emailFrom, enabled as oidcEnabled, exchangeCode, groupsFrom, nameFrom,
  parseRoleMap, roleFor, startFlow, verifyIdToken,
} from '../../../adapters/oauth/oidc.ts';
import {
  HttpError, badRequest, conflict, cookie, forbidden, notFound, parseCookies, readJson, unauthorized, type Ctx, type Router } from '../../platform/http.ts';
import { token, uid } from '../../platform/ids.ts';
import { isEmailAddress } from '../../mail/address.ts';
import { byAddress, byValue, enforce, LIMITS } from '../ratelimit.ts';
import { defaultLocale, isLocale, translate } from '../../i18n/i18n.ts';
import { writeEntity } from '../../write-path/repo.ts';
import { isPreference as isTelegramPreference } from '../../../adapters/telegram/telegram.ts';



// A token confined to one workspace has no business with the account behind it.
const unconfined = <T extends { confinedTo: string | null }>(auth: T): T => {
  if (auth.confinedTo) throw forbidden('A workspace-confined token cannot reach the account');
  return auth;
};

/** Recovery codes are stored hashed, as a JSON array. */
function readCodes(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value ?? '[]'));
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function setSessionCookie(ctx: Ctx, raw: string): void {
  // `overTls` rather than `x-forwarded-proto` directly: a proxy that forwards
  // the host and not the scheme used to leave this `false`, and a session
  // cookie without `Secure` is one a browser will send over plain HTTP. It is
  // the same question the OAuth metadata asks, so it is now the same answer.
  ctx.res.setHeader('set-cookie', cookie(SESSION_COOKIE, raw, { maxAge: env.sessionDays * 86_400, secure: overTls(ctx) }));
}

/**
 * Start a session, and hand the token back only to a client that cannot hold a
 * cookie.
 *
 * A packaged app loads from its own origin — `capacitor://localhost` on iOS —
 * so the session cookie set for the server's origin is never sent with its
 * requests. `authenticate` has always accepted a session token as a bearer,
 * which is what SSE needs; what was missing was a way for the client to *get*
 * one. This is that way, and it is opt-in for one reason: the browser's cookie
 * is `HttpOnly`, so script cannot read it, and putting the same token in a
 * response body would hand cross-site scripting the thing the flag exists to
 * protect. A browser never asks, so a browser never gets one.
 *
 * The header rather than a field in the body because all three ways in — sign
 * up, sign in, finish two-factor — would otherwise each need the flag threaded
 * through a different shape.
 */
function startSession(ctx: Ctx, userId: string): { token?: string } {
  const raw = createSession(userId, ctx.req.headers['user-agent']);
  setSessionCookie(ctx, raw);
  return ctx.req.headers['x-kolibri-client'] === 'native' ? { token: raw } : {};
}

/**
 * Make an account, with its first workspace or against an invite.
 *
 * Shared by the sign-up form and by single sign-on so the two cannot drift:
 * an account made through a provider gets the same starter project, in the
 * same language, as one made with a password.
 */
/**
 * The workspace accounts made through the provider join.
 *
 * Named explicitly if somebody said so; otherwise the instance's *only*
 * workspace, because on a self-hosted instance with one workspace and a company
 * directory pointed at it, "join the one that is here" is the only thing
 * anybody means. With several and no setting, the account gets its own — the
 * same as signing up — rather than this guessing which company you meant.
 */
function ssoWorkspace(): string | null {
  const asked = env.oidc.workspace.trim();
  if (asked) {
    const row = get<Row>(
      `SELECT id FROM workspaces WHERE (id = ? OR slug = ?) AND deleted_at IS NULL`, asked, asked,
    );
    return row ? String(row.id) : null;
  }
  const all_ = all<Row>(`SELECT id FROM workspaces WHERE deleted_at IS NULL LIMIT 2`);
  return all_.length === 1 ? String(all_[0].id) : null;
}

/**
 * Put somebody's workspace role where the directory says it should be.
 *
 * Only when a role map is configured — otherwise the provider has said nothing
 * about roles and Kolibri's own answer stands. When it *is* configured the
 * directory is the authority, which means this demotes as well as promotes:
 * losing a group has to mean losing the access, or the map is decoration.
 *
 * With one exception, and it is not a policy so much as a locked door: the last
 * owner of a workspace is never demoted. A misspelt group name should cost
 * somebody an afternoon, not the instance.
 */
function applyProviderRole(userId: string, role: string, mapped: boolean): void {
  if (!mapped) return;
  for (const membership of all<Row>(
    `SELECT id, workspace_id, role FROM workspace_members WHERE user_id = ? AND deleted_at IS NULL`, userId,
  )) {
    if (membership.role === role) continue;
    if (membership.role === 'owner') {
      const owners = all<Row>(
        `SELECT id FROM workspace_members WHERE workspace_id = ? AND role = 'owner' AND deleted_at IS NULL`,
        membership.workspace_id,
      ).length;
      if (owners <= 1) continue;
    }
    writeEntity('member', String(membership.id), { role }, {
      workspaceId: String(membership.workspace_id), actorId: userId, hlc: serverClock.now(), system: true,
    });
  }
}

function createAccount(input: {
  email: string;
  name: string;
  /** Null for an account that can only ever sign in through a provider. */
  password: string | null;
  locale: string | null;
  invite?: string;
  workspace?: string;
  /** Join this workspace instead of getting one of your own. */
  joinWorkspace?: string;
  joinAs?: string;
}): Row {
  const firstUser = !get(`SELECT id FROM users LIMIT 1`);
  return tx(() => {
    const id = uid();
    const now = Date.now();
    // The language goes in with the row, not after it: the starter project's
    // workflow, labels and templates are seeded a few lines below, and they
    // read the creator's locale. Setting it afterwards would be too late.
    const locale = isLocale(input.locale) ? input.locale : null;
    run(
      `INSERT INTO users (id, email, name, password_hash, locale, is_admin, created_at, updated_at, seq, clocks)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, '{}')`,
      id, input.email, input.name, input.password === null ? null : hashPassword(input.password),
      locale, firstUser ? 1 : 0, now, now,
    );
    writeEntity('user', id, { name: input.name, email: input.email, locale },
      { workspaceId: '', actorId: id, hlc: serverClock.now(), system: true, silent: true });

    if (input.invite) {
      acceptInvite(input.invite, id);
    } else if (input.joinWorkspace) {
      // No starter project: this workspace already has whatever it has, and a
      // "Getting started" project per new colleague is noise in a shared one.
      addMember(input.joinWorkspace, id, input.joinAs ?? 'member');
    } else {
      const workspace = createWorkspace(input.workspace?.trim() || `${input.name}'s workspace`, id);
      createProject(workspace.id, id, { name: translate(locale ?? defaultLocale(), 'seed.starterProject'), key: 'GET', icon: '👋' });
    }
    return get<Row>(`SELECT * FROM users WHERE id = ?`, id)!;
  });
}

/**
 * The invite code in the return path the sign-in screen gives the provider —
 * `/invite/<code>`, which is where an invite link opens. Codes are lower-case
 * letters and digits (`shortCode`), so anything else is not one.
 */
const inviteIn = (path: string): string | null => /^\/invite\/([0-9a-z]+)$/.exec(path)?.[1] ?? null;

/** Password sign-in is off when the instance is configured for SSO only. */
const ssoOnly = (): boolean => oidcEnabled() && env.oidc.only;

/** Checked against when there is no account, so a refusal costs the same scrypt either way. */
let decoyHash: string | null = null;

/** Holds the pending state, so only the browser that started a sign-in can finish it. */
const OIDC_COOKIE = 'kolibri_oidc';

export function registerAuthRoutes(router: Router): void {
  router.get('/api/config', () => ({
    allowSignup: env.allowSignup,
    hasUsers: !!get(`SELECT id FROM users LIMIT 1`),
    maxUploadBytes: env.maxUploadBytes,
    mailEnabled: env.mailEnabled,
    // Half of what the review button needs: a model exists on this server. The
    // other half is the workspace's own switch, which travels with the
    // workspace rather than with the instance.
    ai: env.aiEnabled ? { provider: env.aiProvider } : null,
    storage: env.storage.kind,
    sso: oidcEnabled() ? { label: env.oidc.label, only: env.oidc.only } : null,
    version: '0.1.0',
  }));

  router.post('/api/auth/register', async (ctx) => {
    if (ssoOnly()) throw forbidden('This instance signs in through single sign-on');
    enforce(ctx, byAddress(ctx, LIMITS.register, 'register'));
    const body = await readJson<{
      email?: string; name?: string; password?: string; workspace?: string; invite?: string; locale?: string;
    }>(ctx);
    const email = (body.email ?? '').trim().toLowerCase();
    const name = (body.name ?? '').trim() || email.split('@')[0];
    const password = body.password ?? '';
    if (!isEmailAddress(email)) throw badRequest('A valid email address is required');
    if (password.length < 8) throw badRequest('Password must be at least 8 characters');

    const firstUser = !get(`SELECT id FROM users LIMIT 1`);
    if (!firstUser && !env.allowSignup && !body.invite) throw forbidden('Sign-up is disabled on this instance');
    if (get(`SELECT id FROM users WHERE email = ?`, email)) throw conflict('That email is already registered');

    const user = createAccount({ email, name, password, locale: body.locale ?? null, invite: body.invite, workspace: body.workspace });

    return { ...sessionInfo(user.id), ...startSession(ctx, user.id) };
  });

  router.post('/api/auth/login', async (ctx) => {
    // On a single sign-on only instance a password is not a way in — not even
    // for accounts that still carry one from before the switch.
    if (ssoOnly()) throw forbidden('This instance signs in through single sign-on');
    const body = await readJson<{ email?: string; password?: string; code?: string }>(ctx);
    const email = (body.email ?? '').trim().toLowerCase();
    // Two buckets: one machine working through a password list, and a thousand
    // machines working through one account. An IP limit alone is blind to the
    // second, which is the one that gets accounts taken over.
    enforce(ctx, [...byAddress(ctx, LIMITS.login, 'login'), byValue(LIMITS.login, 'login-user', email)]);

    const user = get<Row>(`SELECT * FROM users WHERE email = ? AND deleted_at IS NULL`, email);
    const stored = user?.password_hash ? String(user.password_hash) : (decoyHash ??= hashPassword(token()));
    const matches = verifyPassword(body.password ?? '', stored);
    if (!user || !matches) {
      throw unauthorized('Email or password is incorrect');
    }

    // Only a *confirmed* second factor gates the door. A half-finished setup
    // must never be able to lock somebody out of their own account.
    if (user.totp_confirmed_at && user.totp_secret) {
      const code = String(body.code ?? '').trim();
      if (!code) throw new HttpError(401, 'A code from your authenticator is needed', 'totp_required');
      if (!verifyCode(String(user.totp_secret), code)) {
        // A recovery code is one use: it is removed whether or not the rest of
        // the sign-in succeeds, because it has been said out loud by then.
        const codes = readCodes(user.recovery_codes);
        const index = codes.indexOf(hashToken(code.toLowerCase().replace(/\s/g, '')));
        if (index === -1) throw unauthorized('That code is not right');
        codes.splice(index, 1);
        run(`UPDATE users SET recovery_codes = ? WHERE id = ?`, JSON.stringify(codes), user.id);
      }
    }

    return { ...sessionInfo(user.id), ...startSession(ctx, user.id) };
  });

  /* ------------------------------------------------------ single sign-on */

  /**
   * Pending sign-ins, in memory.
   *
   * They live for ten minutes and are used once. In memory because Kolibri is
   * one process by design, and because a half-finished sign-in surviving a
   * restart is not a property worth a table.
   */
  const pending = new Map<string, ReturnType<typeof startFlow>>();
  const PENDING_TTL = 10 * 60_000;

  const redirectUri = (ctx: Ctx): string => {
    const base = env.publicUrl || `http://${ctx.req.headers.host ?? 'localhost'}`;
    return `${base}/api/auth/oidc/callback`;
  };

  router.get('/api/auth/oidc/start', async (ctx) => {
    if (!oidcEnabled()) throw notFound('Single sign-on is not configured');
    enforce(ctx, byAddress(ctx, LIMITS.login, 'oidc'));

    const flow = startFlow(ctx.query.get('next') ?? '/');
    for (const [key, value] of pending) if (Date.now() - value.created_at > PENDING_TTL) pending.delete(key);
    pending.set(flow.state, flow);

    const document = await discover();
    ctx.res.writeHead(302, {
      location: authorizeUrl(document, flow, redirectUri(ctx)),
      'set-cookie': cookie(OIDC_COOKIE, flow.state, { maxAge: PENDING_TTL / 1000, secure: overTls(ctx) }),
    });
    ctx.res.end();
    return undefined;
  });

  router.get('/api/auth/oidc/callback', async (ctx) => {
    if (!oidcEnabled()) throw notFound('Single sign-on is not configured');

    const fail = (message: string) => {
      // Back to the sign-in screen with something readable rather than a bare
      // 400 in a tab the person cannot get out of.
      ctx.res.writeHead(302, { location: `/?sso_error=${encodeURIComponent(message)}` });
      ctx.res.end();
      return undefined;
    };

    const error = ctx.query.get('error');
    if (error) return fail(ctx.query.get('error_description') ?? error);

    const state = ctx.query.get('state') ?? '';
    const flow = pending.get(state);
    // One use, whatever happens next: a state that can be replayed is a state
    // worth stealing.
    pending.delete(state);
    if (!flow || Date.now() - flow.created_at > PENDING_TTL) return fail('That sign-in took too long — try again');
    if (!secretEquals(parseCookies(ctx.req)[OIDC_COOKIE] ?? '', state)) {
      return fail('That sign-in was started in another browser — try again');
    }

    try {
      const document = await discover();
      const tokens = await exchangeCode(document, ctx.query.get('code') ?? '', flow.verifier, redirectUri(ctx));
      const claims = await verifyIdToken(document, tokens.id_token, flow.nonce);
      const email = emailFrom(claims);
      // Before the account is looked up, not only before one is made: an
      // existing account whose address is outside the list is not let in
      // through the provider either, or the list would only bind newcomers.
      if (!domainAllowed(email, claims, env.oidc.allowedDomains, env.oidc.domainClaim)) {
        return fail(`${email} is not an address this instance signs in through ${env.oidc.label}`);
      }

      const groups = groupsFrom(claims, env.oidc.groupsClaim);
      const map = parseRoleMap(env.oidc.roleMap);
      const asked = roleFor(groups, map);
      // "Only these groups may sign in", written as a default of `none`.
      if (map.size && !asked && env.oidc.defaultRole === 'none') {
        return fail('Your account is not in a group that may use this instance');
      }
      const role = asked ?? (map.size ? env.oidc.defaultRole : 'member');

      let user = get<Row>(`SELECT * FROM users WHERE email = ? AND deleted_at IS NULL`, email);
      let next = flow.next;
      // No password on either account made here: it can only ever be signed
      // into through the provider, which is the point.
      const invite = user ? null : inviteIn(flow.next);
      if (!user && invite) {
        /*
         * Somebody who arrives from an invite link is let in by the invite,
         * exactly as the password form lets them in — whether or not the
         * provider may make accounts on its own. Without this, an instance with
         * `KOLIBRI_OIDC_ONLY` on and auto-creation off had no way to add anybody
         * at all: the form that takes an invite was closed, and the provider
         * turned away everybody it had no account for. The invite decides the
         * workspace and the role, as it does from the form; the domain list
         * and the group gate above have already had their say.
         *
         * The guessing limit is the one accepting an invite pays, so this is
         * not a cheaper way to try codes.
         */
        enforce(ctx, byAddress(ctx, LIMITS.invite, 'invite'));
        openInvite(invite);
        user = createAccount({ email, name: nameFrom(claims), password: null, locale: null, invite });
        // Accepted on the way in; the page the link names would only say so.
        next = '/';
      } else if (!user) {
        if (!env.oidc.autoCreate) return fail('There is no account for that address here');
        user = createAccount({
          email, name: nameFrom(claims), password: null, locale: null,
          joinWorkspace: ssoWorkspace() ?? undefined,
          joinAs: role,
        });
      }
      applyProviderRole(String(user.id), role, map.size > 0);

      setSessionCookie(ctx, createSession(user.id, ctx.req.headers['user-agent']));
      ctx.res.writeHead(302, { location: next });
      ctx.res.end();
      return undefined;
    } catch (problem) {
      return fail(problem instanceof Error ? problem.message : 'Single sign-on failed');
    }
  });

  router.post('/api/auth/logout', (ctx) => {
    // The cookie in a browser; the bearer in the packaged app, which has no
    // cookie to send. Reading only the cookie, signing out in the app threw
    // the token away on the phone and left the session alive on the server for
    // the rest of its days — a sign-out in name only, and the one case where
    // somebody who had copied the token would want it to be.
    const header = ctx.req.headers.authorization;
    const raw = parseCookies(ctx.req)[SESSION_COOKIE]
      ?? (header?.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : undefined);
    // Read who it was before the session is gone, so signing out drops the
    // green dot immediately instead of leaving it lit for another minute.
    const who = raw ? destroySession(raw) : null;
    if (who) leave(who);
    ctx.res.setHeader('set-cookie', cookie(SESSION_COOKIE, '', { maxAge: 0 }));
    return { ok: true };
  });

  router.get('/api/session', (ctx) => {
    const auth = requireAuth(ctx);
    return sessionInfo(auth.userId, auth.confinedTo);
  });

  /**
   * The devices signed in as you.
   *
   * The token itself is never returned — only its hash is stored — so the
   * current session is marked by comparing hashes rather than by handing one
   * back and asking the client to match it.
   */
  /**
   * Start setting up a second factor. Returns the secret and the URI to scan;
   * nothing is enforced until a code has been typed back.
   */
  router.post('/api/me/2fa', (ctx) => {
    const auth = unconfined(requireWrite(ctx));
    const user = get<Row>(`SELECT email, totp_confirmed_at FROM users WHERE id = ?`, auth.userId)!;
    if (user.totp_confirmed_at) throw badRequest('Two-factor is already on');

    const secret = generateSecret();
    run(`UPDATE users SET totp_secret = ? WHERE id = ?`, secret, auth.userId);
    return { secret, uri: otpauthUri(secret, String(user.email)) };
  });

  /** Confirm it by typing a code, and get the recovery codes once. */
  router.post('/api/me/2fa/confirm', async (ctx) => {
    const auth = unconfined(requireWrite(ctx));
    const body = await readJson<{ code?: string }>(ctx);
    const user = get<Row>(`SELECT totp_secret, totp_confirmed_at FROM users WHERE id = ?`, auth.userId)!;
    if (!user.totp_secret) throw badRequest('Start the setup first');
    if (user.totp_confirmed_at) throw badRequest('Two-factor is already on');
    if (!verifyCode(String(user.totp_secret), String(body.code ?? ''))) throw badRequest('That code is not right');

    // Shown once, stored hashed like any other credential.
    const codes = generateRecoveryCodes();
    run(
      `UPDATE users SET totp_confirmed_at = ?, recovery_codes = ? WHERE id = ?`,
      Date.now(), JSON.stringify(codes.map(hashToken)), auth.userId,
    );
    return { recovery_codes: codes };
  });

  /** Turn it off. The current password is required, not just the session. */
  router.post('/api/me/2fa/off', async (ctx) => {
    const auth = unconfined(requireWrite(ctx));
    /* Keyed to the account and not the address: whoever is guessing here is
       already holding this person's session, so the address tells us nothing
       and charging it would only catch an office behind one NAT. The account
       is the thing being attacked, and the thing worth bounding. */
    enforce(ctx, [byValue(LIMITS.password, 'password-user', auth.userId)]);
    const body = await readJson<{ password?: string }>(ctx);
    const user = get<Row>(`SELECT password_hash FROM users WHERE id = ?`, auth.userId)!;
    if (!verifyPassword(body.password ?? '', user.password_hash)) throw unauthorized('That password is not right');
    run(
      `UPDATE users SET totp_secret = NULL, totp_confirmed_at = NULL, recovery_codes = '[]' WHERE id = ?`,
      auth.userId,
    );
    return { ok: true };
  });

  router.get('/api/sessions', (ctx) => {
    const auth = unconfined(requireAuth(ctx));
    const raw = parseCookies(ctx.req)[SESSION_COOKIE];
    const mine = raw ? hashToken(raw) : '';
    return all<Row>(
      `SELECT id, user_agent, created_at, expires_at, last_used_at, token_hash
         FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_used_at DESC`,
      auth.userId, Date.now(),
    ).map(({ token_hash, ...row }) => ({ ...row, current: token_hash === mine }));
  });

  router.delete('/api/sessions/:id', (ctx) => {
    const auth = unconfined(requireWrite(ctx));
    const raw = parseCookies(ctx.req)[SESSION_COOKIE];
    const session = get<Row>(`SELECT * FROM sessions WHERE id = ? AND user_id = ?`, ctx.params.id, auth.userId);
    if (!session) throw notFound('Session not found');

    run(`DELETE FROM sessions WHERE id = ?`, ctx.params.id);
    // Revoking the one you are using signs you out here too, which is what
    // somebody means when they revoke it from this list.
    if (raw && session.token_hash === hashToken(raw)) {
      ctx.res.setHeader('set-cookie', cookie(SESSION_COOKIE, '', { maxAge: 0 }));
    }
    return { ok: true };
  });

  router.patch('/api/me', async (ctx) => {
    const auth = unconfined(requireWrite(ctx));
    const body = await readJson<Record<string, unknown>>(ctx);
    const patch: Record<string, unknown> = {};
    for (const field of ['name', 'avatar_url', 'timezone', 'bio'] as const) {
      if (body[field] !== undefined) patch[field] = body[field];
    }
    // An unknown locale would silently disable translation, so it is rejected
    // rather than stored: the interface only ever sends one it knows.
    if (body.locale !== undefined) {
      if (body.locale !== null && !isLocale(body.locale)) throw badRequest('Unsupported locale');
      patch.locale = body.locale;
    }
    if (Object.keys(patch).length) {
      writeEntity('user', auth.userId, patch, { workspaceId: '', actorId: auth.userId, hlc: serverClock.now(), system: true });
    }
    // Email preference is not part of the synced profile: it is private to the
    // account and lives only on the server.
    if (typeof body.digest === 'string' && ['off', 'daily', 'weekly'].includes(body.digest)) {
      run(`UPDATE users SET digest = ? WHERE id = ?`, body.digest, auth.userId);
    }
    if (typeof body.email_prefs === 'string' && ['all', 'important', 'none'].includes(body.email_prefs)) {
      run(`UPDATE users SET email_prefs = ? WHERE id = ?`, body.email_prefs, auth.userId);
    }
    if (typeof body.rule_prefs === 'string' && ['project', 'inbox', 'off'].includes(body.rule_prefs)) {
      run(`UPDATE users SET rule_prefs = ? WHERE id = ?`, body.rule_prefs, auth.userId);
    }
    if (isTelegramPreference(body.telegram_prefs)) {
      run(`UPDATE users SET telegram_prefs = ? WHERE id = ?`, body.telegram_prefs, auth.userId);
    }
    return sessionInfo(auth.userId);
  });

  router.post('/api/me/password', async (ctx) => {
    const auth = unconfined(requireWrite(ctx));
    // The same guessing surface as `2fa/off`, and the bigger prize: getting the
    // current password right here signs every other device out.
    enforce(ctx, [byValue(LIMITS.password, 'password-user', auth.userId)]);
    const body = await readJson<{ current?: string; next?: string }>(ctx);
    const user = get<Row>(`SELECT * FROM users WHERE id = ?`, auth.userId)!;
    if (!verifyPassword(body.current ?? '', user.password_hash)) throw unauthorized('Current password is incorrect');
    if ((body.next ?? '').length < 8) throw badRequest('New password must be at least 8 characters');
    run(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`, hashPassword(body.next!), Date.now(), auth.userId);
    run(`DELETE FROM sessions WHERE user_id = ?`, auth.userId); // sign other devices out
    // Including this caller's, whose bearer token has just been deleted with
    // the rest: a browser gets a fresh cookie and never notices, and a client
    // holding a token would be signed out by its own password change.
    return { ok: true, ...startSession(ctx, auth.userId) };
  });

  /* ------------------------------------------------------------ API tokens */

  router.get('/api/tokens', (ctx) => {
    const auth = unconfined(requireAuth(ctx));
    return all<Row>(
      `SELECT id, name, prefix, scopes, workspace_id, confined, created_at, last_used_at, expires_at, revoked_at
         FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC`,
      auth.userId,
    );
  });

  /**
   * Mint one. The plaintext is returned exactly once — we only store its hash.
   *
   * Minting is a write, and it used to ask only for a session. So a `read`
   * token could hand itself a `read,write` one, which made "read-only" a note
   * about intent rather than a limit — measured, not theorised. Two lines close
   * it: this is `requireWrite` now, and the scopes asked for are cut down to the
   * scopes the caller actually holds. A credential can copy itself; it cannot
   * promote itself.
   *
   * A confined token mints nothing at all. Anything else is a rule about what
   * the new token may carry, and the honest version of that rule is that a
   * credential bounded to one workspace should not be in the business of
   * issuing credentials.
   */
  router.post('/api/tokens', async (ctx) => {
    const auth = requireWrite(ctx);
    if (auth.confinedTo) throw forbidden('A workspace-confined token cannot create tokens');
    const body = await readJson<{
      name?: string; workspaceId?: string; scopes?: string | string[]; expiresInDays?: number; confined?: boolean;
    }>(ctx);
    if (body.workspaceId) requireWorkspace(ctx, body.workspaceId);
    // Confinement without a workspace to be confined to is not a stricter
    // token, it is a token with an empty membership map — refused rather than
    // silently made useless.
    if (body.confined && !body.workspaceId) throw badRequest('`confined` needs a `workspaceId` to confine to');

    /*
     * A string or a list. Both have always arrived here: the column is a
     * comma-separated string and the documented field is one, but callers pass
     * `['read']` too, and the old line stored whatever it was given — an array
     * came out as the literal `["read"]`, which then matched no scope at all
     * and was read-only by accident. Reading both properly is the same length
     * as reading one and stops that being load-bearing.
     */
    const asked = body.scopes ?? 'read,write';
    const wanted = (Array.isArray(asked) ? asked : String(asked).split(','))
      .map((scope) => String(scope).trim()).filter(Boolean);
    const granted = wanted.filter((scope) => scope === 'read' || auth.scopes.has(scope));
    const raw = `kol_${token(24)}`;
    const id = uid();
    run(
      `INSERT INTO api_tokens (id, user_id, workspace_id, confined, name, token_hash, prefix, scopes, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, auth.userId, body.workspaceId ?? null, body.confined ? 1 : 0,
      body.name?.trim() || 'API token', hashToken(raw), raw.slice(0, 12),
      granted.join(','), Date.now(),
      body.expiresInDays ? Date.now() + body.expiresInDays * 86_400_000 : null,
    );
    return { id, token: raw, name: body.name ?? 'API token', scopes: granted.join(','), confined: !!body.confined };
  });

  router.delete('/api/tokens/:id', (ctx) => {
    const auth = unconfined(requireWrite(ctx));
    run(`UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ?`, Date.now(), ctx.params.id, auth.userId);
    return { ok: true };
  });
}

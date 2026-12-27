import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { all, get, run, type Row } from '../platform/db/index.ts';
import { env } from '../platform/env.ts';
import { forbidden, unauthorized, type Ctx, parseCookies } from '../platform/http.ts';
import { featuresOf } from '../platform/features.ts';
import { serialize, withCause, type Cause } from '../write-path/repo.ts';
import { token, uid } from '../platform/ids.ts';
import type { SessionInfo, WorkspaceRole } from '@kolibri/shared';

export const SESSION_COOKIE = 'kolibri_session';

/* --------------------------------------------------------------- passwords */

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, SCRYPT.keylen, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const [scheme, saltB64, keyB64] = stored.split('$');
  if (scheme !== 'scrypt' || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, 'base64');
  const actual = scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, SCRYPT);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** Tokens are stored hashed so a database leak does not hand out sessions. */
export const hashToken = (value: string): string =>
  createHash('sha256').update(`${value}${env.secret}`).digest('hex');

/**
 * Compare two secrets without leaking where they first differ.
 *
 * `a !== b` returns at the first differing byte, which is a measurable answer
 * to "how much of this did I get right" and therefore a way to learn a secret
 * one byte at a time. The window is small over a network and the fix is one
 * line, so there is no case for the version that only usually works.
 *
 * Lives here rather than beside any one caller because there were two of these
 * already — in `oauth.ts` and in `mail.ts` — and a third route compared with
 * `!==`, which is exactly what happens to a helper nobody can find.
 */
export function secretEquals(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/* ---------------------------------------------------------------- sessions */

export function createSession(userId: string, userAgent?: string): string {
  const raw = token(32);
  const now = Date.now();
  run(
    `INSERT INTO sessions (id, user_id, token_hash, user_agent, created_at, expires_at, last_used_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    uid(), userId, hashToken(raw), userAgent?.slice(0, 200) ?? null,
    now, now + env.sessionDays * 86_400_000, now,
  );
  return raw;
}

/** Returns whose session it was, so callers can act on the departure. */
export function destroySession(raw: string): string | null {
  const hash = hashToken(raw);
  const row = get<Row>(`SELECT user_id FROM sessions WHERE token_hash = ?`, hash);
  run(`DELETE FROM sessions WHERE token_hash = ?`, hash);
  return row ? String(row.user_id) : null;
}

/* -------------------------------------------------------------------- auth */

export interface Auth {
  userId: string;
  isAdmin: boolean;
  /** Present for API-token requests. */
  tokenId?: string;
  /**
   * The session this request arrived on, when it arrived on one — a cookie or
   * a session token as a bearer. Absent for an API token.
   *
   * Read by what has to end with the session rather than with the account: a
   * phone that asked to be woken stops being woken when it signs out, or when
   * somebody revokes that session from another device.
   */
  sessionId?: string;
  /**
   * The one workspace this credential may touch, or null for all of them.
   *
   * Set only by an API token created with `confined`. It is not itself a gate
   * — `memberships` below is already cut down to match, which is what makes
   * every gate honour it — but the routes that answer about the *account*
   * rather than about a workspace have to read it, because they never look at
   * the map at all. See `confine`.
   */
  confinedTo: string | null;
  scopes: Set<string>;
  memberships: Map<string, WorkspaceRole>;
}

export function loadMemberships(userId: string): Map<string, WorkspaceRole> {
  const rows = all<{ workspace_id: string; role: WorkspaceRole }>(
    `SELECT workspace_id, role FROM workspace_members WHERE user_id = ? AND deleted_at IS NULL`,
    userId,
  );
  return new Map(rows.map((r) => [r.workspace_id, r.role]));
}

/** The user as anybody may see them — the registry decides which fields that is. */
const publicUser = (row: Row | undefined) => (row ? serialize('user', row) : null);

/**
 * Everything the client needs to know about who it is talking as.
 *
 * Here rather than in `routes/auth.ts` because two route files answer with it —
 * signing in, and creating or joining a workspace, which changes the list below
 * and therefore has to hand back the new one.
 */
export function sessionInfo(userId: string, confinedTo: string | null = null): SessionInfo {
  const user = get<Row>(`SELECT * FROM users WHERE id = ?`, userId);
  if (!user) throw unauthorized();
  const memberships = loadMemberships(userId);
  /*
   * The one place that asks the database instead of the map, which is why the
   * confinement has to be passed in rather than inherited. Left out, a confined
   * token still listed every workspace its owner belongs to: no way into their
   * contents, but their names, and a client reading this list to report "this
   * token reaches more than one workspace" would have reported the opposite of
   * the truth.
   */
  const workspaces = all<Row>(
    `SELECT w.* FROM workspaces w
      JOIN workspace_members m ON m.workspace_id = w.id
     WHERE m.user_id = ?1 AND m.deleted_at IS NULL AND w.deleted_at IS NULL
       AND (?2 IS NULL OR w.id = ?2)
     ORDER BY w.created_at`,
    userId, confinedTo,
  ).map((w) => ({
    id: w.id, name: w.name, slug: w.slug, logo_url: w.logo_url ?? null, created_at: w.created_at,
    features: featuresOf(w),
    role: (memberships.get(w.id) ?? 'member') as WorkspaceRole,
  }));
  return {
    // `two_factor` rather than the secret: the registry keeps `totp_secret` and
    // the recovery codes out of the serialised user, and they stay out.
    user: { ...(publicUser(user) as SessionInfo['user']), two_factor: !!user.totp_confirmed_at },
    workspaces,
    instanceAdmin: !!user.is_admin,
  };
}

function bearer(ctx: Ctx): string | null {
  const header = ctx.req.headers.authorization;
  if (header?.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  // EventSource cannot set headers, so SSE passes the token as a query param.
  return ctx.query.get('access_token');
}

export function authenticate(ctx: Ctx): Auth | null {
  const raw = bearer(ctx);
  if (raw) {
    const hash = hashToken(raw);
    const now = Date.now();
    const apiToken = get<{
      id: string; user_id: string; scopes: string; workspace_id: string | null;
      confined: number; expires_at: number | null; revoked_at: number | null;
    }>(
      `SELECT id, user_id, scopes, workspace_id, confined, expires_at, revoked_at
         FROM api_tokens WHERE token_hash = ?`, hash,
    );
    if (apiToken && !apiToken.revoked_at && (!apiToken.expires_at || apiToken.expires_at > now)) {
      run(`UPDATE api_tokens SET last_used_at = ? WHERE id = ?`, now, apiToken.id);
      // `workspace_id` alone has always been a default and stays one — see
      // `tokenScope` on the client. Only `confined` turns it into a boundary,
      // so a token created before this existed reaches exactly what it did.
      const confinedTo = apiToken.confined ? apiToken.workspace_id ?? null : null;
      return build(apiToken.user_id, apiToken.scopes.split(','), apiToken.id, confinedTo);
    }
    const session = get<{ id: string; user_id: string; expires_at: number }>(
      `SELECT id, user_id, expires_at FROM sessions WHERE token_hash = ?`, hash,
    );
    if (session && session.expires_at > now) {
      run(`UPDATE sessions SET last_used_at = ? WHERE id = ?`, now, session.id);
      return withSession(build(session.user_id, ['read', 'write']), session.id);
    }
    return null;
  }

  const cookieValue = parseCookies(ctx.req)[SESSION_COOKIE];
  if (!cookieValue) return null;
  const session = get<{ id: string; user_id: string; expires_at: number }>(
    `SELECT id, user_id, expires_at FROM sessions WHERE token_hash = ?`, hashToken(cookieValue),
  );
  if (!session || session.expires_at <= Date.now()) return null;
  return withSession(build(session.user_id, ['read', 'write']), session.id);
}

const withSession = (auth: Auth | null, sessionId: string): Auth | null => (auth ? { ...auth, sessionId } : null);

/**
 * The map, cut down to the one workspace a confined token may touch.
 *
 * Cutting the *map* rather than adding a check to `requireWorkspace` is the
 * whole design. `memberships` is not one gate — it is what every gate reads,
 * and twelve of them read it: the REST guard, the file route that hands out
 * the bytes, five MCP call sites, the mail routes. A check inside
 * `requireWorkspace` would have left `files/routes/files.ts` open, because
 * that route asks the map directly, and it is precisely the route that serves
 * the screenshots. One narrowing here is fail-closed at all twelve.
 *
 * A membership that has since been withdrawn leaves an empty map, never the
 * full one. "Confined to a workspace this account is no longer in" means no
 * access, not all access; a fallback would make revoking somebody's membership
 * *widen* their token.
 */
const confine = (
  memberships: Map<string, WorkspaceRole>, workspaceId: string,
): Map<string, WorkspaceRole> => {
  const role = memberships.get(workspaceId);
  return role ? new Map([[workspaceId, role]]) : new Map();
};

function build(userId: string, scopes: string[], tokenId?: string, confinedTo: string | null = null): Auth | null {
  const user = get<{ id: string; is_admin: number; deleted_at: number | null }>(
    `SELECT id, is_admin, deleted_at FROM users WHERE id = ?`, userId,
  );
  if (!user || user.deleted_at) return null;
  run(`UPDATE users SET last_seen_at = ? WHERE id = ?`, Date.now(), userId);
  const memberships = loadMemberships(userId);
  return {
    userId,
    // Instance administration is about the server — the relay, the bot token,
    // the model key — and a credential that was handed one workspace has no
    // business there. Nothing breaks by being strict: `confined` is new, so no
    // existing token loses anything.
    isAdmin: !!user.is_admin && !confinedTo,
    tokenId,
    confinedTo,
    scopes: new Set(scopes.map((s) => s.trim()).filter(Boolean)),
    memberships: confinedTo ? confine(memberships, confinedTo) : memberships,
  };
}

/**
 * A token is a program acting under somebody's name; a session is the person.
 *
 * Said by every door that writes for somebody, into the options of the write or
 * around the whole of it: a rule can ask who did it, a receiver tells its own
 * changes by it, and the person whose name it is has not seen it happen.
 */
export const doorOf = (auth: Auth): { cause?: Cause } => (auth.tokenId ? { cause: { door: 'api' } } : {});

/** `doorOf` around something that writes with options of its own. */
export const throughDoor = <T>(auth: Auth, work: () => T): T => (auth.tokenId ? withCause({ door: 'api' }, work) : work());

export function requireAuth(ctx: Ctx): Auth {
  if (!ctx.auth) throw unauthorized();
  return ctx.auth;
}

export function requireWorkspace(ctx: Ctx, workspaceId: string, minRole: WorkspaceRole = 'guest'): WorkspaceRole {
  const auth = requireAuth(ctx);
  const role = auth.memberships.get(workspaceId);
  if (!role) throw forbidden('You are not a member of this workspace');
  if (!hasRole(role, minRole)) throw forbidden(`Requires ${minRole} role`);
  return role;
}

const RANK: Record<WorkspaceRole, number> = { guest: 0, member: 1, admin: 2, owner: 3 };
export const hasRole = (role: WorkspaceRole, min: WorkspaceRole): boolean => RANK[role] >= RANK[min];

export function requireWrite(ctx: Ctx): Auth {
  const auth = requireAuth(ctx);
  if (!auth.scopes.has('write')) throw forbidden('Token is read-only');
  return auth;
}

/**
 * Whoever holds the instance, rather than whoever runs a workspace inside it.
 *
 * `is_admin` is the account that claimed the server — the first to sign up, or
 * the one the provisioning variables named. A workspace owner is not that: on
 * an instance where anybody may sign up, everybody is an owner of something,
 * and the relay every workspace sends through is not theirs to point somewhere
 * else.
 */
export function requireInstanceAdmin(ctx: Ctx): Auth {
  const auth = requireWrite(ctx);
  if (!auth.isAdmin) throw forbidden('Only an administrator of this instance may change this');
  return auth;
}

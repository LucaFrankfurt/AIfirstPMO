import {
  CLOCK_HEADER, type ImportResult, type SessionInfo, type Task, type TaskReview,
  type TestBrief, type TestEnvironment, type TestRun, type TestRunVerdict, type TestStepResult,
} from '@kolibri/shared';
import { currentLocale, translate, type Locale, type TranslationKey } from '../i18n/i18n';
import { observeServerTime } from './clock';
import { authHeaders, clientHeaders, serverUrl, useSessionToken } from './server';

export class ApiError extends Error {
  status: number;
  code: string;
  /** The server's own words, in English; `message` is what the reader is shown. */
  detail: string;
  /** The whole answer, for a refusal that says more than one sentence — a test of several things at once. */
  body: unknown;

  constructor(status: number, message: string, code = 'error', detail = message, body: unknown = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.body = body;
  }
}

const BY_STATUS: Partial<Record<number, TranslationKey>> = {
  401: 'error.unauthorized',
  403: 'error.forbidden',
  404: 'error.notFound',
  413: 'error.tooLarge',
  429: 'error.rateLimited',
  500: 'common.somethingWentWrong',
};

/**
 * Refusals with words of their own, by the code the server gave them.
 *
 * A status says how a request failed; a code says which rule refused it, and
 * for the few rules a person can run into without having been looking at the
 * screen — a change made offline and refused on the way back — "you are not
 * allowed to do that" leaves them guessing what "that" was.
 */
const BY_CODE: Partial<Record<string, TranslationKey>> = {
  totp_required: 'error.totpRequired',
  roadmap_hide_forbidden: 'error.roadmapHideForbidden',
  column_roles_forbidden: 'error.columnRolesForbidden',
  project_lead_forbidden: 'error.projectLeadForbidden',
  project_last_person: 'error.projectLastPerson',
  project_lead_stays: 'error.projectLeadStays',
  reviewer_outside: 'error.reviewerOutside',
  column_needs: 'error.columnNeeds',
  column_needs_forbidden: 'error.columnNeedsForbidden',
  filed_at_start: 'error.filedAtStart',
  address_refused: 'error.addressRefused',
  answered_meanwhile: 'error.answeredMeanwhile',
  press_off: 'error.pressOff',
  press_changed: 'error.pressChanged',
  press_refused: 'error.pressRefused',
  press_unfit: 'error.pressUnfit',
  out_of_reach: 'error.outOfReach',
  project_closed: 'error.projectClosed',
};

/** What a failed request says in the reader's language; the server writes English, so an English reader gets its words. */
export function errorText(locale: Locale, status: number, code: string, detail: string): string {
  if (status === 0 || code === 'offline') return translate(locale, 'common.networkUnavailable');
  if (locale === 'en' && detail) return detail;
  if (code === 'ai_failed' && detail) return translate(locale, 'error.aiFailed', { detail });
  const key = BY_CODE[code] ?? BY_STATUS[status];
  if (key) return translate(locale, key);
  if (status >= 500) return translate(locale, 'error.unavailable');
  return detail ? translate(locale, 'error.refused', { detail }) : translate(locale, 'common.somethingWentWrong');
}

/**
 * Why a change pushed from this device was refused, in the reader's language
 * where the refusal has words of its own, and in the server's otherwise.
 *
 * Not `errorText`, which turns every other 403 into "you are not allowed to do
 * that": a refused change is listed with its content until somebody dismisses
 * it, and there the server's specific sentence, even in English, says more
 * than a translated generic one. "Not found" is none: the change was written
 * to something that was there.
 */
export function refusalText(locale: Locale, refusal: { reason: string; code?: string }): string {
  const key = refusal.code ? BY_CODE[refusal.code === 'not_found' ? 'out_of_reach' : refusal.code] : undefined;
  return key ? translate(locale, key) : refusal.reason;
}

export const isOffline = (err: unknown): boolean => err instanceof TypeError || (err instanceof ApiError && err.status === 0);

/**
 * The endpoints that hand back a session token, named rather than sniffed.
 *
 * A packaged app has to keep whatever the server issues, and the three that
 * issue one do not share a response shape: sign-in and sign-up return a
 * session, changing a password returns `{ ok: true }`. Looking for a `token`
 * field anywhere instead would have caught `/api/tokens`, whose `token` is an
 * API token for somebody else's script — storing that as the session would
 * swap this client's identity for one with different scopes.
 */
const ISSUES_SESSION = new Set(['/api/auth/login', '/api/auth/register', '/api/me/password']);

/**
 * A request that carries a file is not a clock reading.
 *
 * The offset is guessed from the middle of the round trip, so the guess is only
 * as good as the round trip is short — and half of a thirty-second upload is
 * not a measurement of anything. Deciding it from the body rather than from a
 * flag at the two call sites means the next thing that streams a blob is left
 * out by itself.
 */
const carriesFile = (body: BodyInit | null | undefined): boolean =>
  body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body);

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  const sentAt = Date.now();
  try {
    response = await fetch(serverUrl(path), {
      credentials: 'include',
      ...init,
      headers: {
        ...(init.body && typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}),
        // Both are empty in a browser, where the cookie above is the credential
        // and the page's own origin is the server. See `server.ts`.
        ...authHeaders(),
        ...clientHeaders(),
        ...init.headers,
      },
    });
  } catch (err) {
    // fetch only ever throws a TypeError whose text is the browser's, in the browser's language.
    throw new ApiError(0, errorText(currentLocale(), 0, 'offline', ''), 'offline', err instanceof Error ? err.message : '');
  }

  // Here rather than after the body, and before the status is looked at. The
  // headers have arrived by now and the body may not have, so this is the
  // shortest round trip the reading can be taken over; and a 401 is as good a
  // reading as a 200, on a screen somebody reaches before signing in.
  if (!carriesFile(init.body)) {
    const stamp = Number(response.headers.get(CLOCK_HEADER));
    if (stamp) observeServerTime(stamp, sentAt, Date.now());
  }

  const text = await response.text();
  const payload = text ? safeParse(text) : null;
  if (!response.ok) {
    const detail = String(payload?.message ?? response.statusText);
    const code = String(payload?.error ?? 'error');
    throw new ApiError(response.status, errorText(currentLocale(), response.status, code, detail), code, detail, payload);
  }
  if (ISSUES_SESSION.has(path) && typeof payload?.token === 'string') useSessionToken(payload.token);
  return payload as T;
}

const safeParse = (text: string): any => {
  try {
    return JSON.parse(text);
  } catch {
    return { message: text.slice(0, 200) };
  }
};

const json = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export const api = {
  get: <T>(path: string, init?: RequestInit) => request<T>(path, init),
  post: <T>(path: string, body?: unknown, init?: RequestInit) => request<T>(path, { ...json(body ?? {}), ...init }),
  patch: <T>(path: string, body: unknown) => request<T>(path, { method: 'PATCH', body: JSON.stringify(body) }),
  put: <T>(path: string, body: unknown) => request<T>(path, { method: 'PUT', body: JSON.stringify(body) }),
  delete: <T>(path: string) => request<T>(path, { method: 'DELETE' }),

  config: () => request<{
    allowSignup: boolean; hasUsers: boolean; maxUploadBytes: number; version: string; mailEnabled: boolean;
    sso: { label: string; only: boolean } | null;
    /** Null when no model is configured on this server. */
    ai: { provider: string } | null;
  }>('/api/config'),
  session: () => request<SessionInfo>('/api/session'),
  login: (email: string, password: string) => request<SessionInfo>('/api/auth/login', json({ email, password })),
  register: (body: { email: string; name: string; password: string; workspace?: string; invite?: string }) =>
    // The language goes with the sign-up so the starter project's workflow,
    // labels and templates are seeded in it rather than in English.
    request<SessionInfo>('/api/auth/register', json({ ...body, locale: currentLocale() })),
  logout: async () => {
    // Ordered so a failed sign-out does not leave a client holding a token the
    // server has already forgotten: the server first, then this side.
    const done = await request<{ ok: boolean }>('/api/auth/logout', json({}));
    useSessionToken(null);
    return done;
  },

  /**
   * Uploads go up as a raw body with the filename in a header — no multipart
   * boilerplate, and the browser can stream a large file straight through.
   */
  upload: async (
    workspaceId: string,
    file: Blob,
    name: string,
    /**
     * What to hang it on, already in the endpoint's own spelling.
     *
     * A flat bag of query parameters rather than a subject, because that is all
     * this function does with it — and because `uploadLink` in `kernel/files`
     * is the one place that knows a task is `task_id` and a decision is
     * `subject` plus `subject_id`. Two places knowing it is how they come to
     * disagree.
     */
    link?: Record<string, string | undefined>,
  ) => {
    const query = new URLSearchParams(Object.entries(link ?? {}).filter(([, v]) => !!v) as [string, string][]);
    return request<{ url: string; hash: string; name: string; mime: string; size: number; width?: number; height?: number; attachment?: any }>(
      `/api/workspaces/${workspaceId}/files?${query}`,
      {
        method: 'POST',
        body: file,
        headers: { 'content-type': file.type || 'application/octet-stream', 'x-filename': encodeURIComponent(name) },
      },
    );
  },

  /**
   * An export archive, up as a raw body — the same shape an upload takes, and
   * for the same reason: the file is already one blob and multipart would only
   * wrap it in a second copy of itself.
   */
  postArchive: <T>(path: string, archive: ArrayBuffer) =>
    request<T>(path, { method: 'POST', body: archive, headers: { 'content-type': 'application/zip' } }),

  search: (workspaceId: string, query: string, kind?: string) =>
    request<{ results: { kind: string; id: string; title: string; snippet: string; project_id: string | null }[] }>(
      `/api/workspaces/${workspaceId}/search?q=${encodeURIComponent(query)}${kind ? `&kind=${kind}` : ''}`,
    ),

  activity: (taskId: string) => request<any[]>(`/api/tasks/${taskId}/activity`),
  /** The same trail for a page: renames, moves, archiving, labels, visibility. */
  pageActivity: (pageId: string) => request<any[]>(`/api/pages/${pageId}/activity`),
  /** A product's or topic's trail: its rung, target and kind over time. History, never mirrored. */
  productActivity: (productId: string) => request<any[]>(`/api/products/${productId}/activity`),
  /**
   * Ask a model to read a task back.
   *
   * Slower than everything else in here — a model takes seconds, not
   * milliseconds — and nothing is written by it: what comes back is a
   * suggestion the person decides about. See `docs/ai.md`.
   */
  review: (taskId: string) => request<TaskReview>(`/api/tasks/${taskId}/review`, json({})),
  /** Generate or refresh a plain-language QA/UAT testing brief for a task. */
  draftTestBrief: (taskId: string) => request<{ brief: TestBrief }>(`/api/tasks/${taskId}/test-brief/draft`, json({})),
  /** Finalize a test run (pass / fail / blocked) with optional state transition & comment. */
  completeTestRun: (
    taskId: string,
    runId: string,
    body: {
      verdict: Exclude<TestRunVerdict, 'in_progress'>;
      brief_id?: string | null;
      step_results?: TestStepResult[];
      notes?: string | null;
      environment?: TestEnvironment;
      environment_url?: string | null;
      commit_sha?: string | null;
      pr_number?: number | null;
      move_task?: boolean;
      post_comment?: boolean;
      close_feedback_tickets?: boolean;
      close_all_feedback_tickets?: boolean;
    },
  ) => request<{
    run: TestRun;
    moved_to: { id: string; name: string } | null;
    closed_feedback?: { id: string; identifier: string }[];
    remaining_feedback_count?: number;
    warning?: string;
  }>(
    `/api/tasks/${taskId}/test-runs/${runId}/complete`,
    json(body),
  ),
  /** A board drawn — or redrawn — by the configured model. Nothing is written; see `ai-review/board.ts`. */
  draftBoard: (pageId: string, body: { instruction: string; board?: string; w?: number; h?: number; match?: boolean }) =>
    request<{ title: string; html: string; model: string }>(`/api/pages/${pageId}/boards/draft`, json(body)),
  import: (workspaceId: string, body: {
    csv: string; project_id: string; mapping: Record<string, string>; delimiter?: string; dry_run: boolean;
  }) => request<ImportResult>(`/api/workspaces/${workspaceId}/import`, json(body)),
  members: (workspaceId: string) => request<any[]>(`/api/workspaces/${workspaceId}/members`),
  tokens: () => request<any[]>('/api/tokens'),
  calendar: () => request<{ url: string | null }>('/api/me/calendar'),
  calendarOn: () => request<{ url: string }>('/api/me/calendar', json({})),
  calendarRotate: () => request<{ url: string }>('/api/me/calendar/rotate', json({})),
  calendarOff: () => request<{ url: null }>('/api/me/calendar', { method: 'DELETE' }),
  sessions: () => request<any[]>('/api/sessions'),
  revokeSession: (id: string) => request<{ ok: boolean }>(`/api/sessions/${id}`, { method: 'DELETE' }),
  audit: (workspaceId: string, before?: { at: number; id: string }) =>
    request<{ entries: any[]; oldest: number | null; oldest_id: string | null }>(
      `/api/workspaces/${workspaceId}/audit${before ? `?before=${before.at}&before_id=${encodeURIComponent(before.id)}` : ''}`,
    ),
  startTwoFactor: () => request<{ secret: string; uri: string }>('/api/me/2fa', json({})),
  confirmTwoFactor: (code: string) => request<{ recovery_codes: string[] }>('/api/me/2fa/confirm', json({ code })),
  disableTwoFactor: (password: string) => request<{ ok: boolean }>('/api/me/2fa/off', json({ password })),
  createToken: (body: { name: string; workspaceId?: string; scopes?: string; confined?: boolean }) =>
    request<{ token: string; id: string }>('/api/tokens', json(body)),
  revokeToken: (id: string) => request<{ ok: boolean }>(`/api/tokens/${id}`, { method: 'DELETE' }),
  invites: (workspaceId: string) => request<any[]>(`/api/workspaces/${workspaceId}/invites`),
  createInvite: (workspaceId: string, role: string) => request<{ code: string; url: string }>(`/api/workspaces/${workspaceId}/invites`, json({ role })),
  acceptInvite: (code: string) => request<{ workspaceId: string; session: SessionInfo }>(`/api/invites/${code}/accept`, json({})),
  automationRuns: (id: string) => request<any[]>(`/api/automations/${id}/runs`),
  /** What the template does not have to fill in goes along: see `fromTemplate`. */
  applyTemplate: (id: string, body: Partial<Task> & { source_task_id?: string }) =>
    request<any>(`/api/templates/${id}/apply`, json(body)),
  pageVersions: (pageId: string) => request<any[]>(`/api/pages/${pageId}/versions`),
  pageVersion: (pageId: string, versionId: string) => request<any>(`/api/pages/${pageId}/versions/${versionId}`),
  restoreVersion: (pageId: string, versionId: string) => request<any>(`/api/pages/${pageId}/versions`, json({ restore: versionId })),
  /** Keep what the page says now under a name — see `nameVersion` on the server. */
  saveVersion: (pageId: string, name: string, note: string | null) =>
    request<any>(`/api/pages/${pageId}/versions`, json({ name, note })),
  /** Name a version after the fact, or take its name away with an empty one. */
  nameVersion: (pageId: string, versionId: string, body: { name?: string | null; note?: string | null }) =>
    request<any>(`/api/pages/${pageId}/versions/${versionId}`, { ...json(body), method: 'PATCH' }),
  boardVersions: (boardId: string) => request<any[]>(`/api/artboards/${boardId}/versions`),
  boardVersion: (boardId: string, versionId: string) => request<any>(`/api/artboards/${boardId}/versions/${versionId}`),
  restoreBoardVersion: (boardId: string, versionId: string) =>
    request<any>(`/api/artboards/${boardId}/versions`, json({ restore: versionId })),

  /*
   * The three calls a value takes, and the reason they are here rather than in
   * the store: a secret's value is the one thing in this application that is
   * never mirrored. The store holds rows; this holds requests.
   */
  /*
   * Creating one is a server call rather than an optimistic write, and it is
   * the only entity here for which that is true. A value has to be sealed with
   * a key the browser does not have, so a secret cannot be born offline — and
   * the version that created the row locally and then asked the server to seal
   * a value for it asked about a row the server had never seen.
   */
  createSecret: (workspaceId: string, body: Record<string, unknown>) =>
    request<{ id: string; preview: string }>(`/api/workspaces/${workspaceId}/secrets`, json(body)),
  secretValue: (id: string, value: string) =>
    request<{ preview: string; rotated_at: number }>(`/api/secrets/${id}/value`, { method: 'PUT', body: JSON.stringify({ value }) }),
  revealSecret: (id: string) => request<{ value: string }>(`/api/secrets/${id}/reveal`, json({})),
  secretHistory: (id: string) =>
    request<{ entries: { id: string; verb: string; actor_name: string | null; created_at: number }[] }>(`/api/secrets/${id}/history`),
};

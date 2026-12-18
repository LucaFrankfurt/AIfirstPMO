// The browser half of the wire protocol whose server half is
// `@kolibri-day/feedback/server` (readFeedbackForm): one multipart POST with the fields
// `kind`, `message`, `clientContext` (JSON) and an optional `screenshot` file.
//
// Multipart rather than JSON + base64: the screenshot is the bulk of the request, and
// base64 would inflate it by a third for nothing. (In Next.js this also means a route
// handler, not a server action — server actions cap bodies at 1 MB by default.)
import type {
  FeedbackClientContext,
  FeedbackTestEnvironment,
  FeedbackTestingTarget,
} from '../../kernel/feedback/types.ts';
import { screenshotFilename } from '../../kernel/feedback/files.ts';

export const TESTING_QUERY_PARAM = 'kolibri_task';
export const TESTING_ENV_PARAM = 'kolibri_env';
export const TESTING_STEP_PARAM = 'kolibri_step';
export const TESTING_STORAGE_KEY = 'kolibri:testing-context';
export const TESTING_CONTEXT_TTL_MS = 2 * 60 * 60 * 1000;

const TESTING_ENVS = new Set<FeedbackTestEnvironment>(['preview', 'staging', 'production', 'local']);

type SimpleStorage = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

interface StoredTestingContext extends FeedbackTestingTarget {
  savedAt?: number;
}

function defaultStorage(): SimpleStorage | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

/**
 * Extract Testing Management context launched from Kolibri (`?kolibri_task=…`)
 * and persist it across preview navigations in `sessionStorage`, or fall back
 * to previously stored context on subsequent routes in the same tab.
 */
export function readTestingContextFromUrl(
  url?: string,
  storage: SimpleStorage | null = defaultStorage(),
  options: { now?: number; ttlMs?: number } = {},
): FeedbackTestingTarget | null {
  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? TESTING_CONTEXT_TTL_MS;
  const targetUrl = url ?? (typeof window !== 'undefined' ? window.location.href : '');
  if (targetUrl) {
    try {
      const parsed = new URL(targetUrl, 'http://localhost');
      const taskId = parsed.searchParams.get(TESTING_QUERY_PARAM)?.trim().slice(0, 64) ?? '';
      if (taskId && !/[\s/?#]/.test(taskId)) {
        const ctx: FeedbackTestingTarget = { taskId };
        const envParam = parsed.searchParams.get(TESTING_ENV_PARAM)?.trim();
        if (envParam && TESTING_ENVS.has(envParam as FeedbackTestEnvironment)) {
          ctx.environment = envParam as FeedbackTestEnvironment;
        }
        const stepParam = parsed.searchParams.get(TESTING_STEP_PARAM)?.trim().slice(0, 64);
        if (stepParam) ctx.stepId = stepParam;
        try {
          storage?.setItem(TESTING_STORAGE_KEY, JSON.stringify({ ...ctx, savedAt: now }));
        } catch { /* ignore quota or private-mode storage errors */ }
        return ctx;
      }
    } catch { /* fall through to stored context */ }
  }

  try {
    const saved = storage?.getItem(TESTING_STORAGE_KEY);
    if (!saved) return null;
    const parsed = JSON.parse(saved) as Partial<StoredTestingContext> | null;
    const expired = typeof parsed?.savedAt !== 'number' || now - parsed.savedAt > ttlMs;
    if (expired) {
      try { storage?.removeItem(TESTING_STORAGE_KEY); } catch { /* ignore */ }
      return null;
    }
    if (parsed && typeof parsed.taskId === 'string' && parsed.taskId.trim()) {
      return {
        taskId: parsed.taskId.trim().slice(0, 64),
        ...(typeof parsed.environment === 'string' && TESTING_ENVS.has(parsed.environment as FeedbackTestEnvironment)
          ? { environment: parsed.environment as FeedbackTestEnvironment }
          : {}),
        ...(typeof parsed.stepId === 'string' && parsed.stepId.trim() ? { stepId: parsed.stepId.trim().slice(0, 64) } : {}),
      };
    }
  } catch { /* ignore malformed storage */ }
  return null;
}

export function clearTestingContext(storage: Pick<SimpleStorage, 'removeItem'> | null = defaultStorage()): void {
  try {
    storage?.removeItem(TESTING_STORAGE_KEY);
  } catch { /* ignore storage errors */ }
}

export interface FeedbackSubmitInput {
  kind: string;
  message: string;
  clientContext?: FeedbackClientContext;
  /** The capture's blob, or null/undefined for a text-only report. */
  screenshot?: Blob | null;
  /** Optional Testing Management target so the report attaches to an active TestRun. */
  testing?: FeedbackTestingTarget | null;
}

/** Build the multipart body. Identity is deliberately not a field — the server takes it from the session. */
export function buildFeedbackForm(input: FeedbackSubmitInput): FormData {
  const form = new FormData();
  form.set('kind', input.kind);
  form.set('message', input.message);
  form.set('clientContext', JSON.stringify(input.clientContext ?? {}));
  if (input.screenshot) form.set('screenshot', input.screenshot, screenshotFilename(input.screenshot.type));
  if (input.testing?.taskId) {
    const wireTesting: FeedbackTestingTarget = {
      taskId: input.testing.taskId,
      ...(input.testing.environment ? { environment: input.testing.environment } : {}),
      ...(input.testing.stepId ? { stepId: input.testing.stepId } : {}),
    };
    form.set('testing', JSON.stringify(wireTesting));
  }
  return form;
}

export type FeedbackSubmitResult =
  | { ok: true; id: string | null }
  | {
      ok: false;
      status: number;
      /** The server's message for the reporter, when it sent one (`{ "error": "…" }`). */
      error: string | null;
    };

/**
 * POST the report. Resolves with the server's verdict; REJECTS only when the request
 * never got an answer (offline, DNS, CORS) — the caller words that case differently
 * ("network error, try again") from a refusal.
 *
 * Success means the server ACCEPTED the report — with the durable pipeline, that it is
 * stored, not that it reached the tracker. Word the confirmation accordingly.
 */
export async function submitFeedback(
  endpoint: string,
  input: FeedbackSubmitInput,
  options: {
    fetch?: typeof fetch;
    storage?: Pick<SimpleStorage, 'removeItem'> | null;
    keepTestingContext?: boolean;
  } = {},
): Promise<FeedbackSubmitResult> {
  const doFetch = options.fetch ?? fetch;
  const res = await doFetch(endpoint, { method: 'POST', body: buildFeedbackForm(input) });
  const body = (await res.json().catch(() => null)) as { id?: unknown; error?: unknown } | null;
  if (!res.ok) {
    return { ok: false, status: res.status, error: typeof body?.error === 'string' ? body.error : null };
  }
  if (input.testing?.taskId && !options.keepTestingContext) {
    clearTestingContext(options.storage);
  }
  return { ok: true, id: typeof body?.id === 'string' ? body.id : null };
}

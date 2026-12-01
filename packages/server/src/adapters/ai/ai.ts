/**
 * Asking a model something, without knowing whose model it is.
 *
 * Three companies answer the same question three different ways, and the
 * difference between them is four things: the URL, the header the key goes in,
 * where the prompt sits in the request, and where the answer sits in the
 * reply. Everything else — what to ask, how to read the answer, who is allowed
 * to ask, what it costs — is written once, above this line, and does not care.
 *
 * This is `lib/delivery.ts` again, one floor up. That file learned the lesson
 * this one inherits: a failure carries whether it is worth trying again rather
 * than having it read back out of the message later.
 */
import { env } from '../../kernel/platform/env.ts';
import { AiError, type AiRequest } from '../../modules/ai-review/model.ts';

export { AiError, type AiRequest, type AiUsage, type Reviewer } from '../../modules/ai-review/model.ts';

/**
 * Where to cut the user's turn into parts, each but the last marked for
 * caching: every break the caller asked for, in order, once, inside the text.
 * Empty where nothing is to be cached, or everything would be.
 */
export function cacheCuts(request: AiRequest): number[] {
  const length = request.user.length;
  return [...new Set([...(request.cacheBreaks ?? []), request.cachePrefix ?? 0])]
    .filter((cut) => cut > 0 && cut < length)
    .sort((a, b) => a - b)
    // Anthropic takes four marks a request, one of them the preface's where
    // there is one; the earliest go, as a part that short would hardly be
    // cached anyway.
    .slice(request.preface ? -3 : -4);
}

type Part = { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } };

/**
 * The system prompt with the caller's preface ahead of it, as a part of its
 * own marked for caching. The plain string where there is no preface, so a
 * call without one is sent exactly as it was.
 */
export function systemParts(request: AiRequest): string | Part[] {
  if (!request.preface) return request.system;
  return [
    { type: 'text', text: request.preface, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: request.system },
  ];
}

/** Preface and instructions as one text, for a provider that caches a prefix without being told where. */
export const systemText = (request: AiRequest): string =>
  request.preface ? `${request.preface}\n\n${request.system}` : request.system;

/** The user's turn as parts cut at `cacheCuts`, each but the last marked for caching. */
export function cachedParts(request: AiRequest, cuts: number[]): Part[] {
  const edges = [0, ...cuts, request.user.length];
  return edges.slice(1).map((end, at) => ({
    type: 'text' as const,
    text: request.user.slice(edges[at], end),
    ...(at < cuts.length ? { cache_control: { type: 'ephemeral' as const } } : {}),
  }));
}

/** A token count as a provider wrote it: a whole number, never negative, zero when missing. */
export const tokens = (value: unknown): number => Math.max(0, Math.round(Number(value) || 0));

/**
 * Which failures are worth trying again, in HTTP's terms.
 *
 * 401 and 403 are the key; 400 is the request; 404 is usually a model name
 * that does not exist. None of those improve on a second attempt. 429 is the
 * provider asking for a moment and 5xx is the provider having one.
 */
export const permanentStatus = (status: number): boolean =>
  status >= 400 && status < 500 && status !== 429;

/**
 * The body of a failed response, short enough to show a person.
 *
 * Providers put the useful sentence in different places and some return HTML,
 * so this takes the first 300 characters of whatever came back rather than
 * trying to find a field that might not be there.
 */
export async function detailOf(response: Response): Promise<string> {
  const body = await response.text().catch(() => '');
  return body.trim().slice(0, 300);
}

/** One fetch, one timeout, one classification of not-getting-there. */
export async function askProvider(
  url: string,
  init: RequestInit,
  who: string,
  timeoutMs: number = env.ai.timeoutMs,
): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    // A timeout, a refused connection, DNS. Nothing about the request is known
    // to be wrong, so this is a bad moment rather than a bad question.
    const why = error instanceof Error && error.name === 'TimeoutError'
      ? `did not answer within ${Math.round(timeoutMs / 1000)}s`
      : `could not be reached: ${error instanceof Error ? error.message : String(error)}`;
    throw new AiError(`${who} ${why}`, false);
  }
}

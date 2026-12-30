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
    // Anthropic takes four marks a request, and a part this short would not be cached anyway.
    .slice(-4);
}

/** The user's turn as parts cut at `cacheCuts`, each but the last marked for caching. */
export function cachedParts(request: AiRequest, cuts: number[]): { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }[] {
  const edges = [0, ...cuts, request.user.length];
  return edges.slice(1).map((end, at) => ({
    type: 'text' as const,
    text: request.user.slice(edges[at], end),
    ...(at < cuts.length ? { cache_control: { type: 'ephemeral' as const } } : {}),
  }));
}

/** What a picture is called in the request, which is what the text before it calls it too. */
export const pictureName = (at: number): string => `Picture ${at + 1}:`;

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

/** A call that did not finish in its time, or did not get there: a bad moment rather than a bad question. */
function notThere(error: unknown, who: string, timeoutMs: number): AiError {
  const why = error instanceof Error && error.name === 'TimeoutError'
    ? `did not answer within ${Math.round(timeoutMs / 1000)}s`
    : `could not be reached: ${error instanceof Error ? error.message : String(error)}`;
  return new AiError(`${who} ${why}`, false);
}

/** Whether the reply is a stream. One that was asked for may not be: a gateway may answer whole all the same. */
export const isStream = (response: Response): boolean =>
  /\btext\/event-stream\b/i.test(response.headers.get('content-type') ?? '');

/**
 * A reply as it is written: every `data:` of a server-sent stream, parsed.
 *
 * All three providers stream this way, and each names its events in the data
 * as well, so the `event:` line is not needed. A comment is a provider saying
 * "still here" (OpenRouter sends one while a model thinks), `[DONE]` is
 * OpenAI's way of ending, and a line that is no JSON is passed over rather
 * than taking the answer with it. The timeout given to `askProvider` runs on
 * while this is read: it is the time for the whole reply.
 */
export async function* streamed(
  response: Response, who: string, timeoutMs: number = env.ai.timeoutMs,
): AsyncGenerator<Record<string, unknown>> {
  const decoder = new TextDecoder();
  let rest = '';
  const read = function* (block: string): Generator<Record<string, unknown>> {
    const data = block.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('\n');
    if (!data || data === '[DONE]') return;
    try {
      const said = JSON.parse(data) as unknown;
      if (said && typeof said === 'object') yield said as Record<string, unknown>;
    } catch { /* not for us */ }
  };
  try {
    // Node's body is one of these; the types are a browser's, where it is not everywhere.
    for await (const chunk of (response.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
      rest += decoder.decode(chunk, { stream: true });
      const blocks = rest.split(/\r?\n\r?\n/);
      rest = blocks.pop() ?? '';
      for (const block of blocks) yield* read(block);
    }
  } catch (error) {
    throw notThere(error, who, timeoutMs);
  }
  yield* read(rest);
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
    // A timeout, a refused connection, DNS.
    throw notThere(error, who, timeoutMs);
  }
}

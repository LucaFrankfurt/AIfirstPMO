/**
 * Claude, over the Messages API.
 *
 * Two details here are not obvious from the shape of the request and cost an
 * afternoon each if they are missed.
 *
 * The reply is a list of blocks, not a string, and on a model that thinks the
 * first block is the thinking rather than the answer. Reading `content[0]`
 * works on the model you tried it with and returns an empty string on the next
 * one, so the text is *found* rather than indexed.
 *
 * And thinking is on by default on the current models. For a short piece of
 * JSON that is latency and tokens spent on nothing, so effort is asked down to
 * `low` — which is the documented way to make it cheap. Turning thinking off
 * outright is not: it has failure modes of its own, and it is not what this
 * needs.
 */
import { env } from '../../kernel/platform/env.ts';
import { AiError, askProvider, cacheCuts, cachedParts, detailOf, isStream, permanentStatus, pictureName, streamed, tokens, type AiRequest } from './ai.ts';

const DEFAULT_URL = 'https://api.anthropic.com';
export const DEFAULT_MODEL = 'claude-opus-5-5';

/**
 * Models that may hand a declined request to another model inside the same
 * call, and the beta that asks them to.
 *
 * A support visitor whose question a safety classifier declines got nothing
 * back but a hand-over, and a review got an error; with `fallbacks: 'default'`
 * the API itself routes a decline to a model suited to it, and bills that
 * model's rates for what it writes. Named, not inferred from a prefix: a model
 * outside this list answers the field with a 400, and `KOLIBRI_AI_MODEL` can
 * name any model there is.
 */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const FALLS_BACK = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

/**
 * Models that take a JSON schema for their answer (`output_config.format`),
 * named for the same reason as the list above: one that does not answers the
 * field with a 400, and a 400 on every call is a support widget that hands
 * every visitor over. A model outside it is asked for JSON in the prompt, as
 * every model was before. Fable is left out on purpose: an organisation with
 * its own encryption keys gets no structured outputs from it.
 */
const HOLDS_SCHEMA = new Set([
  'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6',
  'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-sonnet-4-6', 'claude-haiku-5-5', 'claude-haiku-4-5',
]);

/**
 * The prompt as the Messages API takes it: one string, or — when the caller
 * says how much of it is the same every time — that part as a block of its own
 * marked for caching, so a support widget's knowledge pages are read at the
 * cached rate from the second visitor on. A prefix shorter than the provider's
 * minimum is simply not cached; nothing fails. Pictures follow the text, each
 * under its name, so what is cached stays the start of the prompt.
 */
function contentOf(request: AiRequest): string | Part[] {
  const cuts = cacheCuts(request);
  if (!cuts.length && !request.images?.length) return request.user;
  return [
    ...cachedParts(request, cuts),
    ...(request.images ?? []).flatMap(({ type, data }, at): Part[] => [
      { type: 'text', text: pictureName(at) },
      { type: 'image', source: { type: 'base64', media_type: type, data } },
    ]),
  ];
}

type Part =
  | { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };

interface Block { type: string; text?: string }
interface Usage {
  /** The input billed at the full rate: what was neither read from the cache nor written to it. */
  input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
  output_tokens?: number;
}
interface Reply { content?: Block[]; stop_reason?: string; model?: string; usage?: Usage }

/**
 * A streamed reply, put back together in the shape a whole one has.
 *
 * Its text is every text block, joined: with fallbacks on, a model that
 * declines half-way closes its block and the next one goes on from there, on
 * the same stream — where a whole reply leaves the first half out. The input
 * is counted when the message starts and the output when it ends.
 */
async function assembled(response: Response, request: AiRequest): Promise<Reply> {
  const reply: Reply = {};
  let text = '';
  for await (const chunk of streamed(response, 'Anthropic', request.timeoutMs)) {
    const { type, message, delta, usage, error } = chunk as {
      type?: string; message?: Reply; delta?: { type?: string; text?: string; stop_reason?: string | null }; usage?: Usage; error?: { message?: string };
    };
    if (type === 'error') throw new AiError(`Anthropic failed while it was answering${error?.message ? `: ${error.message}` : ''}`, false);
    if (type === 'message_start') reply.usage = message?.usage;
    if (type === 'message_delta') {
      reply.usage = { ...reply.usage, ...usage };
      reply.stop_reason = delta?.stop_reason ?? reply.stop_reason;
    }
    if (type === 'content_block_delta' && delta?.type === 'text_delta' && delta.text) {
      text += delta.text;
      request.onText?.(text);
    }
  }
  return { ...reply, content: [{ type: 'text', text }] };
}

export async function reviewWithAnthropic(request: AiRequest): Promise<string> {
  const base = env.ai.baseUrl || DEFAULT_URL;
  const model = request.model || env.ai.model || DEFAULT_MODEL;
  const fallsBack = FALLS_BACK.has(model);
  const response = await askProvider(`${base}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': env.ai.key,
      'anthropic-version': '2023-06-01',
      ...(fallsBack ? { 'anthropic-beta': FALLBACK_BETA } : {}),
    },
    body: JSON.stringify({
      model,
      max_tokens: request.maxTokens,
      ...(request.onText ? { stream: true } : {}),
      system: request.system,
      output_config: {
        effort: request.effort ?? 'low',
        ...(request.shape && HOLDS_SCHEMA.has(model) ? { format: { type: 'json_schema', schema: request.shape.schema } } : {}),
      },
      messages: [{ role: 'user', content: contentOf(request) }],
      ...(fallsBack ? { fallbacks: 'default' } : {}),
    }),
  }, 'Anthropic', request.timeoutMs);

  if (!response.ok) {
    const detail = await detailOf(response);
    throw new AiError(
      `Anthropic refused the request (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
      permanentStatus(response.status),
    );
  }

  const reply = isStream(response) ? await assembled(response, request) : await response.json().catch(() => null) as Reply | null;
  // Counted before the reply is judged: a refusal or a reply cut off at the
  // ceiling was billed like any other. The Messages API bills no price of its
  // own, so the cost is left to whoever knows the rates.
  if (reply?.usage) {
    request.onUsage?.({
      input: tokens(reply.usage.input_tokens),
      cacheRead: tokens(reply.usage.cache_read_input_tokens),
      cacheWrite: tokens(reply.usage.cache_creation_input_tokens),
      output: tokens(reply.usage.output_tokens),
      costUsd: null,
    });
  }
  // A safety refusal is a 200 with nothing in it worth reading. Saying so is
  // better than handing the parser an empty string and reporting bad JSON.
  // With fallbacks on, this is the whole chain having declined.
  if (reply?.stop_reason === 'refusal') {
    throw new AiError('Anthropic declined to answer for this task', true);
  }
  // Cut off at `max_tokens`. Whatever text came back is half a JSON object,
  // and handing that to the parser reports a model talking nonsense when the
  // truth is a ceiling — one that will be there again on the next click, which
  // is what makes this permanent rather than a bad moment.
  if (reply?.stop_reason === 'max_tokens') {
    throw new AiError('Anthropic ran out of tokens before it finished the answer', true);
  }
  const text = (reply?.content ?? []).find((block) => block.type === 'text')?.text ?? '';
  if (!text.trim()) throw new AiError('Anthropic answered with nothing', false);
  return text;
}

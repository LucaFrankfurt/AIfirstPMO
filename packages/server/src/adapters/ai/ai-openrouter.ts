/**
 * OpenRouter, and through it whatever model somebody points it at.
 *
 * The request is the shape half the industry copied from OpenAI, which is also
 * what a local gateway in front of a model on the same machine tends to speak
 * — so `KOLIBRI_AI_BASE_URL` plus this adapter is the way to a self-hosted
 * model without a fourth file.
 *
 * `KOLIBRI_AI_MODEL` has no default worth having here: OpenRouter routes to
 * hundreds of models and picking one for somebody is picking their bill.
 */
import { env } from '../../kernel/platform/env.ts';
import { AiError, askProvider, cacheCuts, cachedParts, detailOf, isStream, permanentStatus, pictureName, streamed, tokens, type AiRequest } from './ai.ts';

const DEFAULT_URL = 'https://openrouter.ai/api';
export const DEFAULT_MODEL = 'anthropic/claude-opus-4.5';

/**
 * Gateways whose models are told what to cache, rather than deciding it.
 *
 * Anthropic's models cache nothing through OpenRouter unless a part of the
 * prompt is marked, and the mark is Anthropic's own `cache_control`, which
 * OpenRouter passes on; Google's take the same mark. Measured on 22 November
 * 2026: a support widget's eight pages, about 9,450 tokens, were billed in full
 * on every call through OpenRouter — 2.1 cents a call with Sonnet — while the
 * same request straight to Anthropic was cached from the second call on.
 *
 * By the model's namespace, which on OpenRouter names who serves it. Anything
 * else is sent the plain string it always was: a model that caches by itself
 * needs no mark, and a gateway on this machine that speaks the same shape is
 * not asked to understand one.
 */
const MARKS_CACHE = ['anthropic/', 'google/'];

/**
 * Namespaces whose models OpenRouter can hold to a JSON schema, on the
 * backends that take one. Listed on 30 November 2026 for
 * `anthropic/claude-sonnet-5.5`: Anthropic, Google and Azure take
 * `structured_outputs`, Bedrock does not — and a backend that does not ignores
 * the schema, so the answer is asked for in the prompt there as everywhere.
 *
 * The route is left alone. `require_parameters` would keep a call off the
 * backends that ignore the schema, and was tried: it is a choice of whose
 * servers a widget's conversations go to, which is the operator's, not this
 * file's (OpenRouter's own provider settings are where it is made). Measured
 * the same day, five calls without it all landed on backends that held the
 * schema, and six pinned to Anthropic all read the pages from the cache —
 * a cache being per backend, the fewer backends, the more often it is warm.
 * Anything outside this list is asked for JSON the old way: a gateway on this
 * machine is not asked to understand a schema.
 */
const HOLDS_SCHEMA = ['anthropic/', 'google/', 'openai/'];

type Part =
  | { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }
  | { type: 'image_url'; image_url: { url: string } };

/** JSON, and the schema too where the caller has one and the model's backends can be held to it. */
function formatOf(request: AiRequest, model: string): Record<string, unknown> {
  if (!request.shape || !HOLDS_SCHEMA.some((prefix) => model.startsWith(prefix))) {
    return { response_format: { type: 'json_object' } };
  }
  return {
    response_format: { type: 'json_schema', json_schema: { name: request.shape.name, strict: true, schema: request.shape.schema } },
  };
}

/**
 * The user's turn: one string, or the part that is the same every time marked
 * for caching, then the pictures — as `data:` addresses, which is how this
 * shape carries one, so no picture has to be put where a provider can fetch it.
 */
function contentOf(request: AiRequest, model: string): string | Part[] {
  const cuts = MARKS_CACHE.some((prefix) => model.startsWith(prefix)) ? cacheCuts(request) : [];
  if (!cuts.length && !request.images?.length) return request.user;
  return [
    ...cachedParts(request, cuts),
    ...(request.images ?? []).flatMap(({ type, data }, at): Part[] => [
      { type: 'text', text: pictureName(at) },
      { type: 'image_url', image_url: { url: `data:${type};base64,${data}` } },
    ]),
  ];
}

/**
 * OpenAI's shape, which counts every token of the prompt in `prompt_tokens` —
 * the cached and the newly cached included — and says how many of them were
 * which underneath. `cost` is OpenRouter's own: what it billed, in dollars.
 * Read off a real reply on 30 November 2026: a widget's page written to the
 * cache (`cache_write_tokens` 2,546 of 2,567) and, asked again, read from it
 * (`cached_tokens` 2,546), at 0.69 and then 0.08 cents.
 */
interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  cost?: number;
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
}

interface Reply {
  choices?: { message?: { content?: string }; finish_reason?: string }[];
  error?: { message?: string; code?: number | string };
  usage?: Usage;
}

/**
 * A streamed reply, put back together in the shape a whole one has, so that
 * what is judged below is judged once. The count comes in a chunk of its own
 * at the end; a failure half-way is a chunk with an `error` in it, the status
 * having long been 200.
 */
async function assembled(response: Response, request: AiRequest): Promise<Reply> {
  const reply: Reply = {};
  let text = '';
  let finish: string | undefined;
  for await (const chunk of streamed(response, 'OpenRouter', request.timeoutMs)) {
    const { choices, error, usage } = chunk as {
      choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[]; error?: Reply['error']; usage?: Usage | null;
    };
    if (error) reply.error = { ...error, message: error.message || 'the model failed while it was answering' };
    if (usage) reply.usage = usage;
    finish = choices?.[0]?.finish_reason ?? finish;
    const more = choices?.[0]?.delta?.content;
    if (typeof more === 'string' && more) {
      text += more;
      request.onText?.(text);
    }
  }
  return { ...reply, choices: [{ message: { content: text }, finish_reason: finish }] };
}

export async function reviewWithOpenRouter(request: AiRequest): Promise<string> {
  const base = env.ai.baseUrl || DEFAULT_URL;
  const model = request.model || env.ai.model || DEFAULT_MODEL;
  const response = await askProvider(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${env.ai.key}`,
      // Both are optional and both are courtesies: they are what OpenRouter
      // shows in its own dashboard next to the spend.
      'x-title': 'Kolibri',
      ...(env.publicUrl ? { 'http-referer': env.publicUrl } : {}),
    },
    body: JSON.stringify({
      model,
      max_tokens: request.maxTokens,
      // `include_usage` is OpenAI's: without it a gateway of that shape streams an answer and no count.
      ...(request.onText ? { stream: true, stream_options: { include_usage: true } } : {}),
      ...formatOf(request, model),
      // The operator's order, others as fallbacks: a cache is a backend's own,
      // so calls spread over several each write their own (env.ts).
      ...(env.ai.openrouterProviders.length ? { provider: { order: env.ai.openrouterProviders, allow_fallbacks: true } } : {}),
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: contentOf(request, model) },
      ],
    }),
  }, 'OpenRouter', request.timeoutMs);

  if (!response.ok) {
    const detail = await detailOf(response);
    throw new AiError(
      `OpenRouter refused the request (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
      permanentStatus(response.status),
    );
  }

  const reply = isStream(response) ? await assembled(response, request) : await response.json().catch(() => null) as Reply | null;
  if (reply?.usage) {
    const read = tokens(reply.usage.prompt_tokens_details?.cached_tokens);
    const written = tokens(reply.usage.prompt_tokens_details?.cache_write_tokens);
    const cost = reply.usage.cost;
    request.onUsage?.({
      input: Math.max(0, tokens(reply.usage.prompt_tokens) - read - written),
      cacheRead: read,
      cacheWrite: written,
      output: tokens(reply.usage.completion_tokens),
      costUsd: typeof cost === 'number' && Number.isFinite(cost) ? cost : null,
    });
  }
  // A 200 carrying an error object. OpenRouter answers this way when the model
  // behind it failed rather than the gateway, and the status says nothing — the
  // code inside does, where there is one: a picture the model cannot open is a
  // 400 in here, and no better the second time.
  if (reply?.error?.message) throw new AiError(`OpenRouter: ${reply.error.message}`, permanentStatus(Number(reply.error.code) || 0));
  // `length` is OpenAI's word for the token ceiling, and every gateway that
  // copied the shape copied it too. The answer is truncated JSON, so say so
  // here rather than letting `parseReview` blame the model for it.
  if (reply?.choices?.[0]?.finish_reason === 'length') {
    throw new AiError('OpenRouter ran out of tokens before the answer was finished', true);
  }
  const text = reply?.choices?.[0]?.message?.content ?? '';
  if (!text.trim()) throw new AiError('OpenRouter answered with nothing', false);
  return text;
}

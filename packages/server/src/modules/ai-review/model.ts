/**
 * What this capability needs from a model, and nothing about whose it is.
 *
 * `review.ts` used to import all three provider files and switch on the name in
 * the configuration, which meant a capability knew every adapter that existed —
 * add a fourth provider and a capability had to be edited to learn about it.
 * This is the port instead: the shape of the question, the shape of a failure,
 * and a place for a provider to say it can answer. `adapters/ai/providers.ts`
 * fills it in and `wiring.ts` installs it.
 */
/** A picture for a model that can see, as its bytes in base64. */
export interface AiImage {
  /** `image/png`, `image/jpeg`, `image/webp` or `image/gif`. */
  type: string;
  data: string;
}

export interface AiRequest {
  /** The standing instructions. Identical on every call, so it caches well. */
  system: string;
  /** The task, as text. Everything that differs between two calls is here. */
  user: string;
  /**
   * How many characters at the start of `user` are the same on every call of
   * this kind, or for a while — a support widget's knowledge pages, then the
   * facts about one visitor. A provider that can cache a prompt's prefix may
   * cache up to here; the rest never is. Leave it out and nothing of `user` is
   * offered for caching.
   */
  cachePrefix?: number;
  /**
   * More places inside that prefix to cache up to, for a prompt whose parts
   * live for different times: a support widget's pages, the same for every
   * visitor, then, up to `cachePrefix`, one visitor's facts, the same for each
   * of their questions. Each is a character count from the start of `user`,
   * below `cachePrefix`.
   */
  cacheBreaks?: number[];
  /**
   * Pictures that go with the question, after `user` and in this order. `user`
   * is what names them: each is sent under "Picture 1", "Picture 2" and so on.
   *
   * After the text rather than before it, where models read them a little
   * better, because a provider caches from the first character: a picture in
   * front of a widget's pages would make them new on every call.
   *
   * A model that cannot see refuses the request, which arrives as a permanent
   * `AiError`; the caller decides what to ask without them.
   */
  images?: AiImage[];
  /** A ceiling, not a target. A review that hits it was going wrong anyway. */
  maxTokens: number;
  /**
   * How long to wait, when it is not the configured default. A review is a
   * paragraph of JSON and the default suits it; a whole board of HTML is
   * minutes of writing, and cutting it off at the review's limit fails it
   * every time.
   */
  timeoutMs?: number;
  /**
   * Which model to ask, when the caller has one of its own — the support
   * assistant's `KOLIBRI_AI_SUPPORT_MODEL`. Left out, the configured model
   * answers, as it always has. Same provider and key either way.
   */
  model?: string;
  /** How hard the model should think, where the provider has the dial. Low unless asked. */
  effort?: 'low' | 'medium' | 'high';
  /**
   * The JSON the answer must be, for a provider that can be held to a schema
   * rather than asked in the prompt. One that cannot is asked in the prompt
   * as before, and the caller's parser still trusts neither.
   *
   * Asked in the prompt alone, a support answer with a list in it came back
   * as the list — Markdown, no JSON around it — in 2 of 10 calls on 30
   * November 2026, each one a visitor handed over in silence.
   */
  shape?: { name: string; schema: Record<string, unknown> };
  /**
   * Told what the call used, once the provider has answered — before the
   * answer is judged, because a reply cut off at the ceiling or declined was
   * billed all the same. A provider whose reply carries no count says nothing.
   *
   * A callback rather than a second return value so that a caller with no use
   * for the count — a task review, a board — is not changed by it.
   */
  onUsage?: (usage: AiUsage) => void;
  /**
   * Told what the model has written so far, all of it, each time there is
   * more — for a caller with somebody waiting. A provider asked this way
   * streams; one that cannot, or a gateway in front of it that will not, says
   * nothing, and the answer comes whole as it always did.
   *
   * Not the answer. That is what the call returns, and only that has been
   * judged: a model can be cut off, or decline, after half a page.
   */
  onText?: (soFar: string) => void;
}

/**
 * What one call used, in the provider's own tokens, split the way it is billed.
 *
 * The split is the point: a support widget's prompt is mostly the same pages
 * every time, so what an answer costs depends on how much of it came from the
 * cache, and a single "input tokens" figure hides exactly that. Every cost in
 * `docs/support.md` was measured from outside — a provider's dashboard —
 * because the instance kept no count of its own.
 */
export interface AiUsage {
  /** Input billed at the full rate: neither read from a cache nor written to one. */
  input: number;
  /** Input read from the provider's cache, at a fraction of the rate. */
  cacheRead: number;
  /** Input written to the cache on this call, at a little more than the rate. */
  cacheWrite: number;
  /** Everything the model wrote, thinking included. */
  output: number;
  /** What the provider says it billed, in US dollars — null where it does not say. */
  costUsd: number | null;
}

/** Answers with the model's text, or throws `AiError`. */
export type Reviewer = (request: AiRequest) => Promise<string>;

/**
 * A model that did not answer, and whether asking again could help.
 *
 * `permanent` is the same idea as `DeliveryError.permanent` and is classified
 * the same way — in HTTP's terms, where 4xx is a request that will never work
 * and 5xx is a bad moment. Nothing retries here, because a person is waiting;
 * what it decides is whether the sentence they read says "try again" or
 * "somebody has to fix the configuration".
 */
export class AiError extends Error {
  readonly permanent: boolean;

  constructor(message: string, permanent: boolean) {
    super(message);
    this.name = 'AiError';
    this.permanent = permanent;
  }
}

/** A provider, under the name the configuration calls it by. */
export interface Model {
  ask: Reviewer;
  /** The model actually used, which the review is stamped with. */
  model: string;
}

const providers = new Map<string, () => Model>();

/**
 * Offer to answer, under a configuration name.
 *
 * A thunk rather than a `Model`, because the model name is read from the
 * configuration at the moment of asking — a provider registered at startup must
 * not freeze what `KOLIBRI_AI_MODEL` said then.
 */
/** @port a model that can answer, under a configuration name */
export function provideModel(name: string, make: () => Model): void {
  providers.set(name, make);
}

/** Whose model answers, and under what name. Null when none is configured. */
export const modelFor = (name: string): Model | null => providers.get(name)?.() ?? null;

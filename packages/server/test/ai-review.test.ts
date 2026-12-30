/**
 * Reviewing a task: the three ways out, and the one place a model is trusted.
 *
 * Two questions here, and the second is the one that keeps somebody's Tuesday.
 *
 * Does each adapter send what its provider expects and read the answer back
 * out of the right place — including the case that is easy to get away with in
 * a first draft, where the answer is the *second* block because the first one
 * is the model thinking.
 *
 * And does `parseReview` refuse everything a model can plausibly send that is
 * not a review: prose, JSON in a fence, valid JSON offering to rewrite a field
 * this app will not let it touch, a replacement identical to what is already
 * there. Everything downstream of that function acts on what it returns, so a
 * bug there ends with a click writing an empty title over somebody's task.
 */
process.env.NODE_ENV = 'test';
process.env.KOLIBRI_DATA_DIR = `/tmp/kolibri-ai-${process.pid}`;

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { rmSync } from 'node:fs';
import { after, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';

import { AiError, permanentStatus } from '../src/adapters/ai/ai.ts';
import { reviewWithAnthropic } from '../src/adapters/ai/ai-anthropic.ts';
import { reviewWithGemini } from '../src/adapters/ai/ai-gemini.ts';
import { reviewWithOpenRouter } from '../src/adapters/ai/ai-openrouter.ts';
import { parseReview } from '../src/modules/ai-review/review.ts';
import type { Row } from '../src/kernel/platform/db/index.ts';

/** A task to review, and the thing a replacement is compared against. */
const task = {
  id: 't1',
  title: 'Export',
  description: 'It is slow.',
  updated_at: 1700000000000,
} as unknown as Row;

const ask = { system: 'You review tasks.', user: 'Title: Export', maxTokens: 500 };

/* ------------------------------------------------------------- a provider */

interface Fake {
  server: Server;
  /** Every request the adapter made: its path, headers and parsed body. */
  seen: { path: string; headers: Record<string, string>; body: any }[];
}

/** A provider that answers however the test tells it to. */
async function fakeProvider(reply: (body: any) => { status?: number; json?: unknown; text?: string }): Promise<Fake> {
  const seen: Fake['seen'] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      seen.push({ path: req.url ?? '', headers: req.headers as Record<string, string>, body });
      const answer = reply(body);
      res.writeHead(answer.status ?? 200, { 'content-type': 'application/json' });
      res.end(answer.text ?? JSON.stringify(answer.json ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, seen };
}

const urlOf = (fake: Fake): string => `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;

/** The adapters read `env` at call time, so a test sets it and puts it back. */
async function withProvider(fake: Fake, config: Record<string, string>, run: () => Promise<void>): Promise<void> {
  const { env } = await import('../src/kernel/platform/env.ts');
  const before = { ...env.ai };
  Object.assign(env.ai, { key: 'k', model: '', baseUrl: urlOf(fake), timeoutMs: 4000, ...config });
  try {
    await run();
  } finally {
    Object.assign(env.ai, before);
    fake.server.close();
  }
}

/* ------------------------------------------------------------------ Claude */

describe('the Anthropic adapter', () => {
  it('sends the key in a header and finds the text among the blocks', async () => {
    const fake = await fakeProvider(() => ({
      json: {
        // Thinking first, deliberately. `content[0].text` is undefined here,
        // which is exactly the bug this case exists to fail on.
        content: [
          { type: 'thinking', thinking: 'weighing it up' },
          { type: 'text', text: '{"verdict":"clear"}' },
        ],
      },
    }));
    await withProvider(fake, { model: 'claude-opus-5' }, async () => {
      const text = await reviewWithAnthropic(ask);
      assert.equal(text, '{"verdict":"clear"}');
      const [call] = fake.seen;
      assert.equal(call.path, '/v1/messages');
      assert.equal(call.headers['x-api-key'], 'k');
      assert.equal(call.headers['anthropic-version'], '2023-06-01');
      assert.equal(call.body.model, 'claude-opus-5');
      assert.equal(call.body.system, ask.system);
      assert.equal(call.body.messages[0].content, ask.user);
      // Thinking costs latency a short piece of JSON has no use for.
      assert.equal(call.body.output_config.effort, 'low');
    });
  });

  it('calls a refusal a refusal rather than bad JSON', async () => {
    const fake = await fakeProvider(() => ({ json: { stop_reason: 'refusal', content: [] } }));
    await withProvider(fake, {}, async () => {
      await assert.rejects(reviewWithAnthropic(ask), (error: AiError) => {
        assert.match(error.message, /declined/);
        assert.equal(error.permanent, true);
        return true;
      });
    });
  });

  it('calls a truncated answer a ceiling rather than a bad review', async () => {
    const fake = await fakeProvider(() => ({
      json: { stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"verdict":"needs-' }] },
    }));
    await withProvider(fake, {}, async () => {
      await assert.rejects(reviewWithAnthropic(ask), (error: AiError) => {
        assert.match(error.message, /ran out of tokens/);
        assert.equal(error.permanent, true);
        return true;
      });
    });
  });

  it('says a bad key is permanent and a bad moment is not', async () => {
    const refused = await fakeProvider(() => ({ status: 401, text: 'invalid x-api-key' }));
    await withProvider(refused, {}, async () => {
      await assert.rejects(reviewWithAnthropic(ask), (error: AiError) => {
        assert.equal(error.permanent, true);
        assert.match(error.message, /invalid x-api-key/);
        return true;
      });
    });

    const busy = await fakeProvider(() => ({ status: 529, text: 'overloaded' }));
    await withProvider(busy, {}, async () => {
      await assert.rejects(reviewWithAnthropic(ask), (error: AiError) => {
        assert.equal(error.permanent, false);
        return true;
      });
    });
  });
});

/* ------------------------------------------------------------------ Gemini */

describe('the Anthropic adapter, for a support widget', () => {
  const reply = () => ({ json: { content: [{ type: 'text', text: '{"answer":"ok"}' }] } });

  it('offers the part every call shares for caching, and nothing after it', async () => {
    const fake = await fakeProvider(reply);
    const shared = 'KNOWLEDGE:\n### Prices\n29 EUR\n\n';
    await withProvider(fake, { model: 'claude-opus-5-5' }, async () => {
      await reviewWithAnthropic({ ...ask, user: `${shared}CONVERSATION: price?`, cachePrefix: shared.length });
      const [cached, rest] = fake.seen[0].body.messages[0].content;
      assert.equal(cached.text, shared);
      assert.deepEqual(cached.cache_control, { type: 'ephemeral' });
      assert.equal(rest.text, 'CONVERSATION: price?');
      assert.equal(rest.cache_control, undefined, 'what differs per visitor is never cached');
    });
  });

  it('caches the list of pages on its own and the chosen pages after it, where the caller says so', async () => {
    const fake = await fakeProvider(reply);
    const list = 'PAGES:\n[1] Prices\n[2] Hours\n\n';
    const pages = 'KNOWLEDGE:\n### Prices\n29 EUR\n\n';
    await withProvider(fake, { model: 'claude-opus-5-5' }, async () => {
      const user = `${list}${pages}CONVERSATION: price?`;
      await reviewWithAnthropic({ ...ask, user, cachePrefix: list.length + pages.length, cacheBreaks: [list.length] });
      assert.deepEqual(fake.seen[0].body.messages[0].content, [
        { type: 'text', text: list, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: pages, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: 'CONVERSATION: price?' },
      ]);
      // A break at the end, or past it, or twice, is no break: nothing is left to split off.
      await reviewWithAnthropic({ ...ask, user, cachePrefix: user.length, cacheBreaks: [list.length, list.length, 0, user.length + 5] });
      assert.deepEqual(fake.seen[1].body.messages[0].content.map((part: any) => part.text), [list, `${pages}CONVERSATION: price?`]);
    });
  });

  it('asks for a fallback on a model that takes one, and never on one that does not', async () => {
    const taking = await fakeProvider(reply);
    await withProvider(taking, { model: 'claude-opus-5-5' }, async () => {
      await reviewWithAnthropic(ask);
      assert.equal(taking.seen[0].body.fallbacks, 'default');
      assert.equal(taking.seen[0].headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
    });
    const other = await fakeProvider(reply);
    await withProvider(other, { model: 'claude-haiku-4-5' }, async () => {
      await reviewWithAnthropic(ask);
      assert.equal('fallbacks' in other.seen[0].body, false, 'a model outside the list would answer it with a 400');
      assert.equal(other.seen[0].headers['anthropic-beta'], undefined);
      assert.equal(other.seen[0].body.messages[0].content, ask.user, 'no prefix asked for, one string as before');
    });
  });

  it('defaults to the current Opus', async () => {
    const fake = await fakeProvider(reply);
    await withProvider(fake, {}, async () => {
      await reviewWithAnthropic(ask);
      assert.equal(fake.seen[0].body.model, 'claude-opus-5-5');
    });
  });

  it('holds the answer to its shape on a model that takes one, and only asks on any other', async () => {
    const fake = await fakeProvider(reply);
    const shape = { name: 'support_answer', schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false } };
    await withProvider(fake, {}, async () => {
      await reviewWithAnthropic({ ...ask, shape, model: 'claude-sonnet-5-5' });
      assert.deepEqual(fake.seen.at(-1)!.body.output_config, { effort: 'low', format: { type: 'json_schema', schema: shape.schema } });
      await reviewWithAnthropic({ ...ask, shape, model: 'claude-3-5-haiku-latest' });
      assert.deepEqual(fake.seen.at(-1)!.body.output_config, { effort: 'low' }, 'a model outside the list would answer the field with a 400');
      await reviewWithAnthropic({ ...ask, model: 'claude-sonnet-5-5' });
      assert.deepEqual(fake.seen.at(-1)!.body.output_config, { effort: 'low' }, 'a task review has no shape to hold');
    });
  });
});

describe('pictures', () => {
  const list = 'KNOWLEDGE: a page.\n\n';
  const shown = { ...ask, user: `${list}CONVERSATION`, cachePrefix: list.length, images: [{ type: 'image/png', data: 'QUJD' }, { type: 'image/jpeg', data: 'REVG' }] };
  const said = { json: { content: [{ type: 'text', text: '{}' }], choices: [{ message: { content: '{}' } }], candidates: [{ content: { parts: [{ text: '{}' }] } }] } };

  it('go after the text, each under its name, so what is cached stays the start of the prompt', async () => {
    const fake = await fakeProvider(() => said);
    await withProvider(fake, {}, async () => {
      await reviewWithAnthropic({ ...shown, model: 'claude-haiku-5-5' });
      await reviewWithOpenRouter({ ...shown, model: 'anthropic/claude-haiku-5.5' });
      await reviewWithOpenRouter({ ...shown, model: 'mistralai/pixtral' });
      await reviewWithGemini({ ...shown, model: 'gemini-3.8-flash' });
    });
    const [claude, router, other, gemini] = fake.seen.map((one) => one.body);
    const text = [{ type: 'text', text: list, cache_control: { type: 'ephemeral' } }, { type: 'text', text: 'CONVERSATION' }];
    assert.deepEqual(claude.messages[0].content, [
      ...text,
      { type: 'text', text: 'Picture 1:' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
      { type: 'text', text: 'Picture 2:' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'REVG' } },
    ]);
    const urls = [
      { type: 'text', text: 'Picture 1:' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
      { type: 'text', text: 'Picture 2:' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,REVG' } },
    ];
    assert.deepEqual(router.messages[1].content, [...text, ...urls]);
    assert.deepEqual(other.messages[1].content, [{ type: 'text', text: `${list}CONVERSATION` }, ...urls], 'no mark for a model that is not told what to cache');
    assert.deepEqual(gemini.contents[0].parts, [
      { text: `${list}CONVERSATION` },
      { text: 'Picture 1:' }, { inlineData: { mimeType: 'image/png', data: 'QUJD' } },
      { text: 'Picture 2:' }, { inlineData: { mimeType: 'image/jpeg', data: 'REVG' } },
    ]);
  });
});

describe('a model the caller names', () => {
  const reply = () => ({ json: { content: [{ type: 'text', text: '{"answer":"ok"}' }] } });

  it('is asked over the configured one, and decides the fallback by itself', async () => {
    const smaller = await fakeProvider(reply);
    await withProvider(smaller, { model: 'claude-opus-5-5' }, async () => {
      await reviewWithAnthropic({ ...ask, model: 'claude-haiku-5-5' });
      assert.equal(smaller.seen[0].body.model, 'claude-haiku-5-5');
      assert.equal('fallbacks' in smaller.seen[0].body, false, 'the model asked takes no fallback, whatever the server\'s does');
    });
    const listed = await fakeProvider(reply);
    await withProvider(listed, { model: 'claude-haiku-4-5' }, async () => {
      await reviewWithAnthropic({ ...ask, model: 'claude-sonnet-5-5' });
      assert.equal(listed.seen[0].body.model, 'claude-sonnet-5-5');
      assert.equal(listed.seen[0].body.fallbacks, 'default');
    });
  });

  it('reaches Gemini and OpenRouter too', async () => {
    const gemini = await fakeProvider(() => ({ json: { candidates: [{ content: { parts: [{ text: '{}' }] } }] } }));
    await withProvider(gemini, { model: 'gemini-2.5-flash' }, async () => {
      await reviewWithGemini({ ...ask, model: 'gemini-3.5-flash-lite' });
      assert.equal(gemini.seen[0].path, '/v1beta/models/gemini-3.5-flash-lite:generateContent');
    });
    const router = await fakeProvider(() => ({ json: { choices: [{ message: { content: '{}' } }] } }));
    await withProvider(router, { model: 'anthropic/claude-opus-4.5' }, async () => {
      await reviewWithOpenRouter({ ...ask, model: 'anthropic/claude-haiku-4.5' });
      assert.equal(router.seen[0].body.model, 'anthropic/claude-haiku-4.5');
    });
  });
});

describe('the Gemini adapter', () => {
  it('puts the key in a header and the system prompt in its own field', async () => {
    const fake = await fakeProvider(() => ({
      json: { candidates: [{ content: { parts: [{ text: '{"verdict":' }, { text: '"clear"}' }] } }] },
    }));
    await withProvider(fake, { model: 'gemini-2.5-flash' }, async () => {
      const text = await reviewWithGemini(ask);
      // Parts are joined rather than [0] taken: a long answer arrives split.
      assert.equal(text, '{"verdict":"clear"}');
      const [call] = fake.seen;
      assert.equal(call.path, '/v1beta/models/gemini-2.5-flash:generateContent');
      assert.equal(call.headers['x-goog-api-key'], 'k');
      // Never the query string: a URL ends up in logs and proxies.
      assert.ok(!call.path.includes('k'), 'the key must not be in the URL');
      assert.equal(call.body.systemInstruction.parts[0].text, ask.system);
      assert.equal(call.body.generationConfig.responseMimeType, 'application/json');
      // 2.5 has no `thinkingLevel`, and sending it there is an error rather
      // than a field that gets ignored.
      assert.equal(call.body.generationConfig.thinkingConfig, undefined);
    });
  });

  it('asks a Gemini 3 model to think as little as it is allowed to', async () => {
    const fake = await fakeProvider(() => ({
      json: { candidates: [{ content: { parts: [{ text: '{"verdict":"clear"}' }] } }] },
    }));
    await withProvider(fake, { model: 'gemini-3.6-flash' }, async () => {
      await reviewWithGemini(ask);
      assert.equal(fake.seen[0].body.generationConfig.thinkingConfig.thinkingLevel, 'LOW');
    });
  });

  it('leaves a name it does not recognise alone', async () => {
    const fake = await fakeProvider(() => ({
      json: { candidates: [{ content: { parts: [{ text: '{"verdict":"clear"}' }] } }] },
    }));
    // A gateway on the same network, named however its operator named it. A
    // `thinkingConfig` sent to a model that has no thinking in it is an error.
    await withProvider(fake, { model: 'house-model-v2' }, async () => {
      await reviewWithGemini(ask);
      assert.equal(fake.seen[0].body.generationConfig.thinkingConfig, undefined);
    });
  });

  it('leaves room for the thinking on top of the room for the answer', async () => {
    const fake = await fakeProvider(() => ({
      json: { candidates: [{ content: { parts: [{ text: '{"verdict":"clear"}' }] } }] },
    }));
    await withProvider(fake, { model: 'gemini-3.6-flash' }, async () => {
      await reviewWithGemini(ask);
      // The ceiling is one budget spent thinking first and answering second.
      // Sized for the answer alone, it is the answer that gets cut off.
      assert.ok(
        fake.seen[0].body.generationConfig.maxOutputTokens > ask.maxTokens,
        'the ceiling has to hold more than the answer',
      );
    });
  });

  it('reads past the thinking to the answer', async () => {
    const fake = await fakeProvider(() => ({
      json: {
        candidates: [{
          content: {
            parts: [
              // Prose about the answer, with a brace in it. Joined in, this is
              // what `parseReview` would try to read as the review.
              { text: 'Let me draft {something} first.', thought: true },
              { text: '{"verdict":"clear"}' },
            ],
          },
        }],
      },
    }));
    await withProvider(fake, { model: 'gemini-3.6-flash' }, async () => {
      assert.equal(await reviewWithGemini(ask), '{"verdict":"clear"}');
    });
  });

  it('calls a truncated answer a ceiling rather than a bad review', async () => {
    const cut = await fakeProvider(() => ({
      json: { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"verdict":"needs-' }] } }] },
    }));
    await withProvider(cut, { model: 'gemini-3.6-flash' }, async () => {
      await assert.rejects(reviewWithGemini(ask), (error: AiError) => {
        assert.match(error.message, /ran out of tokens/);
        // It will do it again on the next click. Retrying is not the advice.
        assert.equal(error.permanent, true);
        return true;
      });
    });

    // The same ceiling, reached before a word of the answer: a thinking model
    // on a budget that only ever fitted the answer.
    const silent = await fakeProvider(() => ({
      json: { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }] },
    }));
    await withProvider(silent, { model: 'gemini-3.6-flash' }, async () => {
      await assert.rejects(reviewWithGemini(ask), (error: AiError) => {
        assert.match(error.message, /thinking/);
        return true;
      });
    });
  });

  it('carries the reason an empty answer was empty', async () => {
    const fake = await fakeProvider(() => ({
      json: { candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }] },
    }));
    await withProvider(fake, { model: 'gemini-2.5-flash' }, async () => {
      await assert.rejects(reviewWithGemini(ask), (error: AiError) => {
        assert.match(error.message, /SAFETY/);
        return true;
      });
    });
  });
});

/* -------------------------------------------------------------- OpenRouter */

describe('the OpenRouter adapter', () => {
  it('speaks the shape a gateway understands', async () => {
    const fake = await fakeProvider(() => ({
      json: { choices: [{ message: { content: '{"verdict":"clear"}' } }] },
    }));
    await withProvider(fake, { model: 'some/model' }, async () => {
      assert.equal(await reviewWithOpenRouter(ask), '{"verdict":"clear"}');
      const [call] = fake.seen;
      assert.equal(call.path, '/v1/chat/completions');
      assert.equal(call.headers.authorization, 'Bearer k');
      assert.equal(call.body.messages[0].role, 'system');
      assert.equal(call.body.messages[1].content, ask.user);
    });
  });

  it('marks the part that is the same every time for caching, on the models that need telling', async () => {
    const fake = await fakeProvider(() => ({ json: { choices: [{ message: { content: '{}' } }] } }));
    const shared = 'KNOWLEDGE: every page of the widget\n\n';
    const user = `${shared}CONVERSATION: price?`;
    await withProvider(fake, {}, async () => {
      for (const model of ['anthropic/claude-sonnet-5.5', 'google/gemini-3.6-flash']) {
        await reviewWithOpenRouter({ ...ask, user, cachePrefix: shared.length, model });
        const [cached, rest] = fake.seen.at(-1)!.body.messages[1].content;
        assert.deepEqual(cached, { type: 'text', text: shared, cache_control: { type: 'ephemeral' } }, model);
        assert.deepEqual(rest, { type: 'text', text: 'CONVERSATION: price?' }, 'what differs per visitor is never cached');
      }
    });
  });

  it('sends the plain string to every other model, and without a prefix to cache', async () => {
    const fake = await fakeProvider(() => ({ json: { choices: [{ message: { content: '{}' } }] } }));
    const shared = 'KNOWLEDGE: every page\n\n';
    await withProvider(fake, {}, async () => {
      await reviewWithOpenRouter({ ...ask, user: `${shared}rest`, cachePrefix: shared.length, model: 'openai/gpt-6' });
      assert.equal(fake.seen.at(-1)!.body.messages[1].content, `${shared}rest`, 'a model that caches by itself is not asked to');
      await reviewWithOpenRouter({ ...ask, model: 'anthropic/claude-sonnet-5.5' });
      assert.equal(fake.seen.at(-1)!.body.messages[1].content, ask.user, 'a task review says nothing about caching');
      await reviewWithOpenRouter({ ...ask, user: shared, cachePrefix: shared.length, model: 'anthropic/claude-sonnet-5.5' });
      assert.equal(fake.seen.at(-1)!.body.messages[1].content, shared, 'all of it the same is nothing to split');
    });
  });

  it('calls a truncated answer a ceiling rather than a bad review', async () => {
    const fake = await fakeProvider(() => ({
      json: { choices: [{ finish_reason: 'length', message: { content: '{"verdict":"needs-' } }] },
    }));
    await withProvider(fake, {}, async () => {
      await assert.rejects(reviewWithOpenRouter(ask), (error: AiError) => {
        assert.match(error.message, /ran out of tokens/);
        assert.equal(error.permanent, true);
        return true;
      });
    });
  });

  it('holds the answer to its shape where the model\'s backends can be, leaves the route alone, and asks for JSON elsewhere', async () => {
    const fake = await fakeProvider(() => ({ json: { choices: [{ message: { content: '{}' } }] } }));
    const shape = { name: 'support_answer', schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false } };
    await withProvider(fake, {}, async () => {
      await reviewWithOpenRouter({ ...ask, shape, model: 'anthropic/claude-sonnet-5.5' });
      const held = fake.seen.at(-1)!.body;
      assert.deepEqual(held.response_format, { type: 'json_schema', json_schema: { name: 'support_answer', strict: true, schema: shape.schema } });
      assert.equal(held.provider, undefined, 'whose servers answer is the operator\'s to choose, in OpenRouter');
      await reviewWithOpenRouter({ ...ask, shape, model: 'meta-llama/llama-5' });
      assert.deepEqual(fake.seen.at(-1)!.body.response_format, { type: 'json_object' }, 'a gateway is not asked to understand a schema');
      await reviewWithOpenRouter({ ...ask, model: 'anthropic/claude-sonnet-5.5' });
      assert.deepEqual(fake.seen.at(-1)!.body.response_format, { type: 'json_object' }, 'nothing changes for a caller with no shape');
    });
  });

  it('notices an error delivered with a 200', async () => {
    const fake = await fakeProvider(() => ({ json: { error: { message: 'no credits' } } }));
    await withProvider(fake, {}, async () => {
      await assert.rejects(reviewWithOpenRouter(ask), (error: AiError) => {
        assert.match(error.message, /no credits/);
        assert.equal(error.permanent, false, 'no word on why is a bad moment');
        return true;
      });
    });
    const refused = await fakeProvider(() => ({ json: { error: { message: 'Could not process image', code: 400 } } }));
    await withProvider(refused, {}, async () => {
      await assert.rejects(reviewWithOpenRouter(ask), (error: AiError) => error.permanent, 'the code inside says what the status did not');
    });
  });
});

describe('what a call used', () => {
  /** Ask, and keep what the adapter reported; a rejected ask still reports. */
  async function usageOf(asking: (request: typeof ask & { onUsage: (usage: any) => void }) => Promise<string>): Promise<any[]> {
    const reported: any[] = [];
    await asking({ ...ask, onUsage: (usage) => reported.push(usage) }).catch(() => undefined);
    return reported;
  }

  it('reads Anthropic\'s split, and counts a reply cut off at the ceiling', async () => {
    const fake = await fakeProvider(() => ({
      json: {
        stop_reason: 'max_tokens',
        content: [{ type: 'text', text: '{"verdict":"needs-' }],
        usage: { input_tokens: 21, cache_creation_input_tokens: 0, cache_read_input_tokens: 2546, output_tokens: 500 },
      },
    }));
    await withProvider(fake, {}, async () => {
      assert.deepEqual(await usageOf(reviewWithAnthropic), [{ input: 21, cacheRead: 2546, cacheWrite: 0, output: 500, costUsd: null }]);
    });
  });

  it('takes the cache out of OpenRouter\'s prompt count, and keeps the price it billed', async () => {
    // The usage of a real reply through OpenRouter, 30 November 2026, its page written to the cache.
    const fake = await fakeProvider(() => ({
      json: {
        choices: [{ message: { content: '{}' } }],
        usage: {
          prompt_tokens: 2567, completion_tokens: 49, cost: 0.006897,
          prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 2546 },
        },
      },
    }));
    await withProvider(fake, {}, async () => {
      assert.deepEqual(await usageOf(reviewWithOpenRouter), [{ input: 21, cacheRead: 0, cacheWrite: 2546, output: 49, costUsd: 0.006897 }]);
    });
  });

  it('counts Gemini\'s thinking as output, and its cache as read', async () => {
    const fake = await fakeProvider(() => ({
      json: {
        candidates: [{ content: { parts: [{ text: '{}' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 800, candidatesTokenCount: 30, thoughtsTokenCount: 70 },
      },
    }));
    await withProvider(fake, {}, async () => {
      assert.deepEqual(await usageOf(reviewWithGemini), [{ input: 200, cacheRead: 800, cacheWrite: 0, output: 100, costUsd: null }]);
    });
  });

  it('says nothing where the reply carries no count', async () => {
    const fake = await fakeProvider(() => ({ json: { choices: [{ message: { content: '{}' } }] } }));
    await withProvider(fake, {}, async () => {
      assert.deepEqual(await usageOf(reviewWithOpenRouter), []);
    });
  });
});

describe('classifying a status', () => {
  it('treats 4xx as final and 429 and 5xx as a bad moment', () => {
    assert.equal(permanentStatus(400), true);
    assert.equal(permanentStatus(401), true);
    assert.equal(permanentStatus(404), true);
    assert.equal(permanentStatus(429), false);
    assert.equal(permanentStatus(500), false);
    assert.equal(permanentStatus(529), false);
  });
});

/* ------------------------------------------------------ the only trust point */

describe('reading a model’s answer', () => {
  const parse = (text: string) => parseReview(text, 'test-model', task);

  it('takes JSON wearing a code fence, or with a sentence in front of it', () => {
    assert.equal(parse('```json\n{"verdict":"clear","summary":"Fine."}\n```').summary, 'Fine.');
    assert.equal(parse('Sure! Here you go:\n{"verdict":"clear","summary":"Fine."}').summary, 'Fine.');
  });

  it('refuses prose rather than half-reading it', () => {
    assert.throws(() => parse('I think this task could use more detail.'), /not a review/);
    assert.throws(() => parse('{"verdict": nope}'), /not a review/);
    assert.throws(() => parse(''), /not a review/);
  });

  it('drops a finding that would write a field a review may not touch', () => {
    const review = parse(JSON.stringify({
      verdict: 'needs-work',
      summary: 'Two things.',
      findings: [
        { kind: 'title', problem: 'Names a component.', field: 'title', replacement: 'Export times out over 5k tasks' },
        { kind: 'other', problem: 'Nobody owns it.', field: 'assignees', replacement: 'ada' },
      ],
    }));
    assert.equal(review.findings.length, 2);
    assert.equal(review.findings[0].field, 'title');
    // Kept as an observation, stripped of the button that would have written
    // somewhere this app does not let a review write.
    assert.equal(review.findings[1].field, undefined);
    assert.equal(review.findings[1].replacement, undefined);
    assert.equal(review.findings[1].problem, 'Nobody owns it.');
  });

  it('drops a replacement that is what the task already says', () => {
    const review = parse(JSON.stringify({
      verdict: 'needs-work',
      summary: 'Hmm.',
      findings: [{ kind: 'title', problem: 'Could be clearer.', field: 'title', replacement: 'Export' }],
    }));
    assert.equal(review.findings[0].field, undefined);
  });

  it('lets the findings settle the verdict when the model disagrees with itself', () => {
    const review = parse(JSON.stringify({
      verdict: 'clear',
      summary: 'All good.',
      findings: [{ kind: 'scope', problem: 'This is three tasks.' }],
    }));
    assert.equal(review.verdict, 'needs-work');
  });

  it('keeps an unknown kind as “other” rather than failing on it', () => {
    const review = parse(JSON.stringify({
      verdict: 'needs-work',
      summary: 'One thing.',
      findings: [{ kind: 'vibes', problem: 'Reads oddly.' }],
    }));
    assert.equal(review.findings[0].kind, 'other');
  });

  it('carries the questions and remembers which version it read', () => {
    const review = parse(JSON.stringify({
      verdict: 'needs-work',
      summary: 'Needs a fact.',
      findings: [],
      questions: ['Which export — CSV or JSON?', '   ', 42],
    }));
    assert.deepEqual(review.questions, ['Which export — CSV or JSON?']);
    assert.equal(review.reviewed_at, 1700000000000);
    assert.equal(review.model, 'test-model');
  });

  it('answers “clear” with a sentence even when the model sent none', () => {
    const review = parse('{"verdict":"clear","findings":[],"questions":[]}');
    assert.equal(review.verdict, 'clear');
    assert.ok(review.summary.length > 0);
  });
});

after(() => rmSync(`/tmp/kolibri-ai-${process.pid}`, { recursive: true, force: true }));

/* ----------------------------------------------------------- as it writes */

describe('an answer that is watched while it is written', () => {
  /** A provider that streams these events, in lumps that fall wherever they fall. */
  async function streaming(events: unknown[], size: number, { end = '', hang = false } = {}): Promise<Fake> {
    const seen: Fake['seen'] = [];
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', async () => {
        seen.push({ path: req.url ?? '', headers: req.headers as Record<string, string>, body: JSON.parse(raw) });
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        const bytes = Buffer.from(`: still here\n\n${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')}${end}`);
        for (let at = 0; at < bytes.length; at += size) {
          res.write(bytes.subarray(at, at + size));
          await new Promise((done) => setImmediate(done));
        }
        if (!hang) res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { server, seen };
  }

  /** An umlaut and an emoji, so that a lump ends inside a character. */
  const PIECES = ['{"answer":"Grü', 'ße 👋, das ', 'geht so."', ',"handover":false}'];
  const WHOLE = PIECES.join('');
  const PROVIDERS = [
    {
      name: 'OpenRouter', review: reviewWithOpenRouter, path: '/v1/chat/completions', end: 'data: [DONE]\n\n',
      write: (text: string) => ({ choices: [{ delta: { content: text }, finish_reason: null }] }),
      close: (why: string | null) => [
        { choices: [{ delta: { content: '' }, finish_reason: why ?? 'stop' }] },
        { choices: [{ delta: {}, finish_reason: why ?? 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.002, prompt_tokens_details: { cached_tokens: 60 } } },
      ],
      cut: 'length', costUsd: 0.002, fail: { error: { code: 502, message: 'upstream gone' }, choices: [{ delta: { content: '' }, finish_reason: 'error' }] },
    },
    {
      name: 'Anthropic', review: reviewWithAnthropic, path: '/v1/messages', end: '',
      open: { type: 'message_start', message: { content: [], usage: { input_tokens: 40, cache_read_input_tokens: 60, output_tokens: 1 } } },
      write: (text: string) => ({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text } }),
      close: (why: string | null) => [{ type: 'message_delta', delta: { stop_reason: why ?? 'end_turn' }, usage: { output_tokens: 20 } }, { type: 'message_stop' }],
      cut: 'max_tokens', costUsd: null, fail: { type: 'error', error: { type: 'overloaded_error', message: 'upstream gone' } },
    },
    {
      name: 'Gemini', review: reviewWithGemini, path: '/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse', end: '',
      write: (text: string) => ({ candidates: [{ content: { parts: [{ text: 'thinking aloud', thought: true }, { text }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 3 } }),
      close: (why: string | null) => [{ candidates: [{ finishReason: why ?? 'STOP' }], usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 60, candidatesTokenCount: 20 } }],
      cut: 'MAX_TOKENS', costUsd: null, fail: { error: { code: 503, message: 'upstream gone' } },
    },
  ];

  for (const one of PROVIDERS) {
    const events = (last: unknown[]) => [...(one.open ? [one.open] : []), ...PIECES.map((text): unknown => one.write(text)), ...last];

    it(`${one.name} says what there is so far, and returns the whole with its count`, async () => {
      for (const size of [1, 7, 4096]) {
        const fake = await streaming(events(one.close(null)), size, { end: one.end });
        await withProvider(fake, {}, async () => {
          const heard: string[] = [];
          const used: any[] = [];
          assert.equal(await one.review({ ...ask, onText: (text) => heard.push(text), onUsage: (usage) => used.push(usage) }), WHOLE, `in lumps of ${size}`);
          assert.deepEqual(heard, PIECES.map((_, at) => PIECES.slice(0, at + 1).join('')), 'everything so far, each time there is more, and no thinking');
          assert.deepEqual(used, [{ input: 40, cacheRead: 60, cacheWrite: 0, output: 20, costUsd: one.costUsd }]);
          assert.equal(fake.seen[0].path, one.path);
        });
      }
    });

    it(`${one.name} is asked as before by a caller with nobody watching`, async () => {
      const fake = await fakeProvider(() => ({ json: {} }));
      await withProvider(fake, {}, async () => {
        await one.review(ask).catch(() => undefined);
        assert.equal(fake.seen[0].body.stream, undefined);
        assert.doesNotMatch(fake.seen[0].path, /stream/);
      });
    });

    it(`${one.name} cut off, or failing half-way, is no answer, however much of it was seen`, async () => {
      for (const [last, why, permanent] of [[one.close(one.cut), /ran out of tokens/, true], [[one.fail], /upstream gone/, false]] as const) {
        const fake = await streaming(events([...last]), 64);
        await withProvider(fake, {}, async () => {
          let heard = '';
          await assert.rejects(one.review({ ...ask, onText: (text) => { heard = text; } }), (error: AiError) => {
            assert.match(error.message, why);
            assert.equal(error.permanent, permanent);
            return true;
          });
          assert.equal(heard, WHOLE);
        });
      }
    });
  }

  it('is not waited for longer than an answer may take', async () => {
    const fake = await streaming([PROVIDERS[0].write('{"answer":"Gr')], 4096, { hang: true });
    await withProvider(fake, {}, async () => {
      await assert.rejects(reviewWithOpenRouter({ ...ask, timeoutMs: 300, onText: () => undefined }), /did not answer within/);
    });
    fake.server.closeAllConnections();
  });

  it('comes whole from a gateway that does not stream', async () => {
    const fake = await fakeProvider(() => ({ json: { choices: [{ message: { content: WHOLE } }] } }));
    await withProvider(fake, {}, async () => {
      let heard = '';
      assert.equal(await reviewWithOpenRouter({ ...ask, onText: (text) => { heard = text; } }), WHOLE);
      assert.equal(heard, '', 'and nothing is said on the way');
    });
  });
});

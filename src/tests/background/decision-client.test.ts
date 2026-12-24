import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import {
  DecisionApiError,
  callDecisionsApi,
  fetchImageAsInlineBase64,
  inferImageMimeType,
  testApiKey,
} from '@background/decision-client';
import { GEMINI_API_CONFIG } from '@shared/constants';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('background/decision-client', () => {
  it('sends POST /v1beta/decisions with x-goog-api-key and parses noul/choice/score + modality usage', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(GEMINI_API_CONFIG.DECISIONS_ENDPOINT);
      expect(init?.method).toBe('POST');
      const headers = init?.headers as Record<string, string>;
      expect(headers['x-goog-api-key']).toBe('test-gemini-auth-key-001');
      expect(headers['Content-Type']).toBe('application/json');

      return jsonResponse({
        answers: {
          q_noul: { type: 'noul', noul: 0.91, confidence: 0.91 },
          q_choice: {
            type: 'choice',
            choice: 'bot',
            probabilities: { bot: 0.88, human: 0.12 },
            confidence: 0.88,
          },
          q_score: {
            type: 'score',
            score: 1.7,
            probabilities: { '0': 0.1, '1': 0.1, '2': 0.8 },
            legend: { '0': 'low', '1': 'mid', '2': 'high' },
            confidence: 0.8,
          },
        },
        usage: {
          total_input_tokens: 680,
          input_tokens_by_modality: [
            { modality: 'text', tokens: 400 },
            { modality: 'image', tokens: 280 },
          ],
          total_output_tokens: 0,
          total_tokens: 680,
        },
      });
    }) as unknown as typeof fetch;

    const result = await callDecisionsApi({
      apiKey: 'test-gemini-auth-key-001',
      fetchImpl: fetchMock,
      request: {
        model: 'gemini-decision-2',
        input: 'Sample tweet',
        questions: {
          q_noul: { type: 'noul', instructions: 'Is spam?' },
          q_choice: {
            type: 'choice',
            instructions: 'Classify author',
            criteria: { bot: 'Bot', human: 'Human' },
          },
          q_score: {
            type: 'score',
            instructions: 'Rate hype',
            criteria: ['low', 'mid', 'high'],
          },
        },
      },
    });

    expect(result.answers.q_noul).toEqual({ type: 'noul', noul: 0.91, confidence: 0.91 });
    expect(result.answers.q_choice?.type).toBe('choice');
    expect(result.answers.q_score?.type).toBe('score');
    expect(result.usage).toEqual({
      totalInputTokens: 680,
      textInputTokens: 400,
      imageInputTokens: 280,
      totalOutputTokens: 0,
    });
  });

  it('preserves full [0, 1] noul boundary values for gemini-decision-2 without clamping to [0.01, 0.99]', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        answers: {
          exact_zero_default_conf: { type: 'noul', noul: 0 },
          exact_one_explicit_conf: { type: 'noul', noul: 1, confidence: 1 },
          exact_zero_explicit_conf: { type: 'noul', noul: 0, confidence: 0.97 },
          explicit_zero_conf: { type: 'noul', noul: 0.5, confidence: 0 },
          clamped_low: { type: 'noul', noul: -0.2 },
          clamped_high: { type: 'noul', noul: 1.4 },
        },
        usage: { total_input_tokens: 120, total_output_tokens: 0 },
      }),
    ) as unknown as typeof fetch;

    const result = await callDecisionsApi({
      apiKey: 'test-gemini-auth-key-002',
      fetchImpl: fetchMock,
      request: {
        model: 'gemini-decision-2',
        input: 'Boundary calibration check',
        questions: {
          exact_zero_default_conf: { type: 'noul', instructions: 'Q1' },
          exact_one_explicit_conf: { type: 'noul', instructions: 'Q2' },
          exact_zero_explicit_conf: { type: 'noul', instructions: 'Q3' },
          explicit_zero_conf: { type: 'noul', instructions: 'Q4' },
          clamped_low: { type: 'noul', instructions: 'Q5' },
          clamped_high: { type: 'noul', instructions: 'Q6' },
        },
      },
    });

    expect(result.answers.exact_zero_default_conf).toEqual({
      type: 'noul',
      noul: 0,
      confidence: 1,
    });
    expect(result.answers.exact_one_explicit_conf).toEqual({
      type: 'noul',
      noul: 1,
      confidence: 1,
    });
    expect(result.answers.exact_zero_explicit_conf).toEqual({
      type: 'noul',
      noul: 0,
      confidence: 0.97,
    });
    expect(result.answers.explicit_zero_conf).toEqual({
      type: 'noul',
      noul: 0.5,
      confidence: 0,
    });
    expect(result.answers.clamped_low).toEqual({
      type: 'noul',
      noul: 0,
      confidence: 1,
    });
    expect(result.answers.clamped_high).toEqual({
      type: 'noul',
      noul: 1,
      confidence: 1,
    });
  });

  it('infers MIME types from X pbs.twimg.com query params and falls back from image URI to inline base64 on fetch error', async () => {
    expect(inferImageMimeType('https://pbs.twimg.com/media/abc?format=png&name=small')).toBe(
      'image/png',
    );
    expect(inferImageMimeType('https://pbs.twimg.com/media/abc?format=webp&name=medium')).toBe(
      'image/webp',
    );
    expect(inferImageMimeType('https://pbs.twimg.com/media/abc.jpg')).toBe('image/jpeg');

    const seenDecisionBodies: Array<Record<string, unknown>> = [];
    let callCount = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('https://pbs.twimg.com/')) {
        const bytes = new Uint8Array([137, 80, 78, 71]); // mock PNG header
        return new Response(bytes, {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }

      callCount++;
      const parsed = JSON.parse(String(init?.body)) as Record<string, unknown>;
      seenDecisionBodies.push(parsed);

      if (callCount === 1) {
        return jsonResponse(
          {
            error: {
              code: 'invalid_request',
              message: 'Failed to retrieve image from external URI: pbs.twimg.com timeout',
            },
          },
          400,
        );
      }

      return jsonResponse({
        answers: { clickbait_hype: { type: 'noul', noul: 0.84, confidence: 0.84 } },
        usage: {
          total_input_tokens: 480,
          input_tokens_by_modality: [
            { modality: 'text', tokens: 200 },
            { modality: 'image', tokens: 280 },
          ],
          total_output_tokens: 0,
        },
      });
    }) as unknown as typeof fetch;

    const res = await callDecisionsApi({
      apiKey: 'test-gemini-key-002',
      fetchImpl: fetchMock,
      sleepImpl: async () => undefined,
      request: {
        model: 'gemini-decision-2',
        input: [
          { type: 'text', text: 'Tweet text\n' },
          {
            type: 'image',
            uri: 'https://pbs.twimg.com/media/xyz?format=png&name=small',
            mime_type: 'image/png',
            resolution: 'low',
          },
        ],
        questions: {
          clickbait_hype: { type: 'noul', instructions: 'Clickbait?' },
        },
      },
    });

    expect(res.answers.clickbait_hype).toEqual({
      type: 'noul',
      noul: 0.84,
      confidence: 0.84,
    });
    expect(seenDecisionBodies).toHaveLength(2);
    const secondInput = seenDecisionBodies[1]?.input as Array<Record<string, unknown>>;
    expect(secondInput[1]?.uri).toBeUndefined();
    expect(typeof secondInput[1]?.data).toBe('string');
    expect((secondInput[1]?.data as string).length).toBeGreaterThan(0);
    expect(secondInput[1]?.resolution).toBe('low');
  });

  it('detects input safety blocks on both HTTP 400 and HTTP 200 prompt_feedback without retrying', async () => {
    const fetch400 = vi.fn(async () =>
      jsonResponse(
        {
          error: {
            code: 'image_safety',
            message: 'Request blocked due to unsafe image content.',
          },
        },
        400,
      ),
    ) as unknown as typeof fetch;

    await expect(
      callDecisionsApi({
        apiKey: 'key',
        fetchImpl: fetch400,
        sleepImpl: async () => undefined,
        request: {
          model: 'gemini-decision-2',
          input: 'nsfw content',
          questions: { q1: { type: 'noul', instructions: 'Check?' } },
        },
      }),
    ).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof DecisionApiError && e.isSafetyBlock && !e.retryable && e.errorCode === 'image_safety',
    );
    expect(fetch400).toHaveBeenCalledTimes(1);

    const fetch200Blocked = vi.fn(async () =>
      jsonResponse({
        answers: {},
        prompt_feedback: {
          block_reason: 'prohibited_content',
          block_reason_message: 'Blocked by input policy',
        },
      }),
    ) as unknown as typeof fetch;

    await expect(
      callDecisionsApi({
        apiKey: 'key',
        fetchImpl: fetch200Blocked,
        sleepImpl: async () => undefined,
        request: {
          model: 'gemini-decision-2',
          input: 'blocked',
          questions: { q1: { type: 'noul', instructions: 'Check?' } },
        },
      }),
    ).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof DecisionApiError &&
        e.isSafetyBlock &&
        e.errorCode === 'prohibited_content',
    );
  });

  it('retries 429/503 honoring Retry-After and NEVER retries 401/402/403', async () => {
    const slept: number[] = [];
    let attempt = 0;
    const fetch429ThenOk = vi.fn(async () => {
      attempt++;
      if (attempt === 1) {
        return jsonResponse(
          { error: { code: 'rate_limit_exceeded', message: 'Too fast' } },
          429,
          { 'Retry-After': '1' },
        );
      }
      return jsonResponse({
        answers: { q1: { type: 'noul', noul: 0.12, confidence: 0.88 } },
        usage: { total_input_tokens: 90, total_output_tokens: 0 },
      });
    }) as unknown as typeof fetch;

    const res = await callDecisionsApi({
      apiKey: 'key',
      fetchImpl: fetch429ThenOk,
      sleepImpl: async (ms) => {
        slept.push(ms);
      },
      request: {
        model: 'gemini-decision-2',
        input: 'hello',
        questions: { q1: { type: 'noul', instructions: 'Check?' } },
      },
    });
    expect(res.answers.q1).toEqual({ type: 'noul', noul: 0.12, confidence: 0.88 });
    expect(fetch429ThenOk).toHaveBeenCalledTimes(2);
    expect(slept).toEqual([1000]);

    for (const status of [401, 402, 403]) {
      const noRetryFetch = vi.fn(async () =>
        jsonResponse({ error: { code: 'authentication', message: 'denied' } }, status),
      ) as unknown as typeof fetch;

      await expect(
        callDecisionsApi({
          apiKey: 'key',
          fetchImpl: noRetryFetch,
          sleepImpl: async () => undefined,
          request: {
            model: 'gemini-decision-2',
            input: 'hello',
            questions: { q1: { type: 'noul', instructions: 'Check?' } },
          },
        }),
      ).rejects.toBeInstanceOf(DecisionApiError);
      expect(noRetryFetch).toHaveBeenCalledTimes(1);
    }
  });

  it('testApiKey defaults to gemini-decision-2, supports custom model override, and returns 2026 Authorization Key diagnostic on 401', async () => {
    const emptyRes = await testApiKey('   ');
    expect(emptyRes.valid).toBe(false);

    const seenModels: string[] = [];
    const okFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { model?: string };
      seenModels.push(String(body.model ?? ''));
      return jsonResponse({
        answers: { health_check: { type: 'noul', noul: 1, confidence: 1 } },
        usage: { total_input_tokens: 42, total_output_tokens: 0 },
      });
    }) as unknown as typeof fetch;

    const defaultRes = await testApiKey('test-gemini-valid-key', { fetchImpl: okFetch });
    expect(defaultRes.valid).toBe(true);
    expect(defaultRes.latencyMs).toBeGreaterThanOrEqual(1);
    expect(defaultRes.message).toContain('gemini-decision-2');
    expect(defaultRes.message).toContain('42 输入 tokens');

    const v1Res = await testApiKey('test-gemini-valid-key', {
      model: 'gemini-decision-1',
      fetchImpl: okFetch,
    });
    expect(v1Res.valid).toBe(true);
    expect(v1Res.message).toContain('gemini-decision-1');
    expect(seenModels).toEqual(['gemini-decision-2', 'gemini-decision-1']);

    const fail401Fetch = vi.fn(async () =>
      jsonResponse({ error: { code: 'authentication', message: 'API key not valid' } }, 401),
    ) as unknown as typeof fetch;

    const failRes = await testApiKey('test-gemini-unrestricted-key', { fetchImpl: fail401Fetch });
    expect(failRes.valid).toBe(false);
    expect(failRes.message).toContain('Authorization Key');
    expect(failRes.message).toContain('Generative Language API');
  });

  it('binds default globalThis.fetch to WorkerGlobalScope so strict WebIDL brand checks never throw Illegal invocation', async () => {
    const originalFetch = globalThis.fetch;
    let calls = 0;

    // Mimics Chrome MV3 WorkerGlobalScope.prototype.fetch strict `this === globalThis` brand check
    const brandCheckedFetch = function (
      this: unknown,
      input: RequestInfo | URL,
    ): Promise<Response> {
      if (this !== globalThis) {
        throw new TypeError(
          "Failed to execute 'fetch' on 'WorkerGlobalScope': Illegal invocation",
        );
      }
      calls++;
      const url = String(input);
      if (url.startsWith('https://pbs.twimg.com/')) {
        return Promise.resolve(
          new Response(new Uint8Array([137, 80, 78, 71]), {
            status: 200,
            headers: { 'Content-Type': 'image/png' },
          }),
        );
      }
      return Promise.resolve(
        jsonResponse({
          answers: {
            health_check: { type: 'noul', noul: 0.99, confidence: 0.99 },
            q1: { type: 'noul', noul: 0.2, confidence: 0.8 },
          },
          usage: { total_input_tokens: 55, total_output_tokens: 0 },
        }),
      );
    } as unknown as typeof fetch;

    globalThis.fetch = brandCheckedFetch;
    try {
      // 1. testApiKey via default globalThis.fetch path
      const probe = await testApiKey('test-gemini-brand-check-key');
      expect(probe.valid).toBe(true);

      // 2. callDecisionsApi via default globalThis.fetch path
      const decisionRes = await callDecisionsApi({
        apiKey: 'test-gemini-brand-check-key',
        request: {
          model: 'gemini-decision-2',
          input: 'Normal builder post',
          questions: { q1: { type: 'noul', instructions: 'Clickbait?' } },
        },
      });
      expect(decisionRes.answers.q1).toEqual({ type: 'noul', noul: 0.2, confidence: 0.8 });

      // 3. callDecisionsApi when caller explicitly forwards globalThis.fetch
      const explicitRes = await callDecisionsApi({
        apiKey: 'test-gemini-brand-check-key',
        fetchImpl: globalThis.fetch,
        request: {
          model: 'gemini-decision-2',
          input: 'Explicit fetch ref',
          questions: { q1: { type: 'noul', instructions: 'Clickbait?' } },
        },
      });
      expect(explicitRes.answers.q1?.type).toBe('noul');

      // 4. fetchImageAsInlineBase64 via default globalThis.fetch path
      const img = await fetchImageAsInlineBase64('https://pbs.twimg.com/media/test.png');
      expect(img?.mimeType).toBe('image/png');
      expect(img?.data.length).toBeGreaterThan(0);

      expect(calls).toBe(4);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('enforces HTTPS Twitter media host allowlist in fetchImageAsInlineBase64 without fetching disallowed origins', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(new Uint8Array([137, 80, 78, 71]), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    }) as unknown as typeof fetch;

    // Disallowed URLs must return null WITHOUT calling fetch
    const disallowed = [
      'http://pbs.twimg.com/media/insecure.png',
      'https://example.invalid/ssrf.png',
      'https://127.0.0.1/internal.png',
      'https://169.254.169.254/latest/meta-data/',
      'https://pbs.twimg.com.evil.com/spoof.png',
      'https://pbs.twimg.com@evil.com/spoof.png',
      'https://pbs.twimg.com:8443/media/port.png',
      'data:image/png;base64,iVBORw0KGgo=',
    ];
    for (const url of disallowed) {
      const res = await fetchImageAsInlineBase64(url, 5000, fetchMock);
      expect(res).toBeNull();
    }
    expect(fetchMock).not.toHaveBeenCalled();

    // Allowlisted HTTPS Twitter media hosts succeed
    const allowed = [
      'https://pbs.twimg.com/media/ok1.png',
      'https://video.twimg.com/ext_tw_video_thumb/ok2.jpg',
      'https://abs.twimg.com/emoji/v2/72x72/1f525.png',
    ];
    for (const url of allowed) {
      const res = await fetchImageAsInlineBase64(url, 5000, fetchMock);
      expect(res).not.toBeNull();
      expect(res?.data.length).toBeGreaterThan(0);
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('rejects disallowed URLs without issuing any network request (including live loopback server)', async () => {
    let loopbackHits = 0;
    const server = createServer((_req, res) => {
      loopbackHits++;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const { port } = server.address() as AddressInfo;
      const loopbackUrl = `http://127.0.0.1:${port}/healthz`;

      const directLoopback = await fetchImageAsInlineBase64(loopbackUrl, 5000);
      expect(directLoopback).toBeNull();
      expect(loopbackHits).toBe(0);

      const fetchSpy = vi.fn(async () => {
        throw new Error('fetch should not be called for disallowed URLs');
      }) as unknown as typeof fetch;

      const disallowedUrls = [
        loopbackUrl,
        'https://x.com/i/api/graphql/secret',
        'https://example.com/?pbs.twimg.com/media/a.jpg',
        'http://pbs.twimg.com/media/a.jpg',
        'https://user:pass@pbs.twimg.com/media/a.jpg',
        'https://pbs.twimg.com:8443/media/a.jpg',
      ];

      for (const badUrl of disallowedUrls) {
        const res = await fetchImageAsInlineBase64(badUrl, 5000, fetchSpy);
        expect(res).toBeNull();
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });

  it('passes credentials: omit and redirect: error, and rejects redirects and non-image Content-Types before reading body', async () => {
    const validUrl = 'https://pbs.twimg.com/media/test.jpg';
    const seenInits: RequestInit[] = [];

    // 1. Valid image response verifies fetch options
    const okFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init) seenInits.push(init);
      return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg; charset=binary' },
      });
    }) as unknown as typeof fetch;

    const okResult = await fetchImageAsInlineBase64(validUrl, 5000, okFetch);
    expect(okResult?.mimeType).toBe('image/jpeg');
    expect(okResult?.data.length).toBeGreaterThan(0);
    expect(seenInits[0]?.credentials).toBe('omit');
    expect(seenInits[0]?.redirect).toBe('error');

    // 2. Redirect error thrown by fetch (redirect: 'error') -> returns null
    const redirectErrorFetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch: unexpected redirect');
    }) as unknown as typeof fetch;
    expect(await fetchImageAsInlineBase64(validUrl, 5000, redirectErrorFetch)).toBeNull();

    // 3. Synthetic 302 redirect or redirected Response -> returns null
    const status302Fetch = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { Location: 'http://127.0.0.1/secret' },
        }),
    ) as unknown as typeof fetch;
    expect(await fetchImageAsInlineBase64(validUrl, 5000, status302Fetch)).toBeNull();

    const redirectedResponseFetch = vi.fn(async () => {
      const resp = new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
      Object.defineProperty(resp, 'redirected', { value: true });
      return resp;
    }) as unknown as typeof fetch;
    expect(await fetchImageAsInlineBase64(validUrl, 5000, redirectedResponseFetch)).toBeNull();

    // 4. Non-image Content-Type (text/plain, text/html, application/json, missing) rejected BEFORE arrayBuffer()
    for (const contentType of [
      'text/plain',
      'text/html; charset=utf-8',
      'application/json',
      'image/svg+xml',
      null,
    ]) {
      const arrayBufferSpy = vi.fn(async () => new ArrayBuffer(16));
      const nonImageFetch = vi.fn(async () => {
        const headers = new Headers();
        if (contentType !== null) {
          headers.set('Content-Type', contentType);
        }
        return {
          ok: true,
          redirected: false,
          url: validUrl,
          headers,
          arrayBuffer: arrayBufferSpy,
        } as unknown as Response;
      }) as unknown as typeof fetch;

      const res = await fetchImageAsInlineBase64(validUrl, 5000, nonImageFetch);
      expect(res, `expected content-type ${String(contentType)} to be rejected`).toBeNull();
      expect(arrayBufferSpy).not.toHaveBeenCalled();
    }
  });
});

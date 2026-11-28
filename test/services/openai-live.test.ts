import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('../../src/utils/config', async original => ({
  ...(await original<typeof import('../../src/utils/config')>()),
  OPENAI_API_KEY: 'test-key',
}));

import {
  OpenAiLiveError,
  createLiveSession,
  downloadLiveRecording,
} from '../../src/services/openai-live';

const session = {
  model: 'm',
  instructions: 'i',
  input: [],
  audio: {output: {voice: 'marin'}},
  delegation: {type: 'responses' as const, responses: {model: 'd', tools: []}},
  store: false,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('createLiveSession', () => {
  it('sends the webrtc transport and returns id and answer', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          session: {id: 'live_1'},
          transport: {type: 'webrtc', sdp: 'ANSWER'},
        }),
        {status: 201},
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const out = await createLiveSession({session, sdp: 'OFFER'});
    expect(out).toEqual({sessionId: 'live_1', sdp: 'ANSWER'});
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/live/sessions');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer test-key');
    expect(JSON.parse(init.body)).toEqual({
      session,
      transport: {type: 'webrtc', sdp: 'OFFER'},
    });
  });

  it('throws OpenAiLiveError with status on 429', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({error: {code: 'rate_limit'}}), {
          status: 429,
        }),
      ),
    );
    const err = await createLiveSession({session, sdp: 'x'}).catch(e => e);
    expect(err).toBeInstanceOf(OpenAiLiveError);
    expect(err.status).toBe(429);
    expect(err.code).toBe('rate_limit');
  });

  it('maps a network failure to status 0 / network', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('boom')));
    const err = await createLiveSession({session, sdp: 'x'}).catch(e => e);
    expect(err).toBeInstanceOf(OpenAiLiveError);
    expect([err.status, err.code]).toEqual([0, 'network']);
  });

  it('maps an abort to status 0 / timeout', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new DOMException('aborted', 'TimeoutError')),
    );
    const err = await createLiveSession({session, sdp: 'x'}).catch(e => e);
    expect([err.status, err.code]).toEqual([0, 'timeout']);
  });
});

describe('downloadLiveRecording', () => {
  it('returns the bytes', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    vi.stubGlobal('fetch', fetchMock);
    const buf = await downloadLiveRecording('live_1');
    expect([...buf]).toEqual([1, 2, 3]);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.openai.com/v1/live/sessions/live_1/content',
    );
  });

  it('throws OpenAiLiveError on non-2xx', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('{}', {status: 404})),
    );
    const err = await downloadLiveRecording('x').catch(e => e);
    expect(err).toBeInstanceOf(OpenAiLiveError);
    expect(err.status).toBe(404);
    expect(err.code).toBeNull();
  });

  it('times out when the body stalls after headers', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: {signal: AbortSignal}) => {
        const body = new ReadableStream({
          start(controller) {
            init.signal.addEventListener('abort', () =>
              controller.error(new DOMException('aborted', 'AbortError')),
            );
          },
        });
        return Promise.resolve(new Response(body, {status: 200}));
      }),
    );
    const pending = downloadLiveRecording('live_1').catch(e => e);
    await vi.advanceTimersByTimeAsync(60_000);
    const err = await pending;
    expect(err).toBeInstanceOf(OpenAiLiveError);
    expect([err.status, err.code]).toEqual([0, 'timeout']);
  });
});

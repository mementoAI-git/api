import {OPENAI_API_KEY} from '../utils/config';
import type {LiveSessionConfig} from '../module/api/ai/voice/openai-session-config';

const BASE_URL = 'https://api.openai.com';
const SESSION_TIMEOUT_MS = 10_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;

export class OpenAiLiveError extends Error {
  status: number;
  code: string | null;

  constructor(message: string, status: number, code: string | null) {
    super(message);
    this.name = 'OpenAiLiveError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Runs the request and `read` under one timeout, so a server that sends
 * headers and then stalls the body is still cut off.
 */
async function request<T>(
  path: string,
  init: {method: string; body?: string},
  timeoutMs: number,
  read: (res: Response) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      method: init.method,
      body: init.body,
      headers: {
        Authorization: `Bearer ${OPENAI_API_KEY}`,
        ...(init.body ? {'Content-Type': 'application/json'} : {}),
      },
      signal: controller.signal,
    });
    return await read(res);
  } catch (err) {
    if (err instanceof OpenAiLiveError) throw err;
    const name = (err as {name?: string}).name;
    const timedOut =
      controller.signal.aborted ||
      name === 'AbortError' ||
      name === 'TimeoutError';
    throw new OpenAiLiveError(
      timedOut ? 'OpenAI Live request timed out' : 'OpenAI Live request failed',
      0,
      timedOut ? 'timeout' : 'network',
    );
  } finally {
    clearTimeout(timer);
  }
}

async function failure(res: Response): Promise<OpenAiLiveError> {
  let code: string | null = null;
  try {
    const json = (await res.json()) as {error?: {code?: unknown}};
    if (typeof json?.error?.code === 'string') code = json.error.code;
  } catch {
    // Body wasn't JSON; status alone is enough.
  }
  return new OpenAiLiveError(
    `OpenAI Live responded ${res.status}`,
    res.status,
    code,
  );
}

export async function createLiveSession(body: {
  session: LiveSessionConfig;
  sdp: string;
}): Promise<{sessionId: string; sdp: string}> {
  return request(
    '/v1/live/sessions',
    {
      method: 'POST',
      body: JSON.stringify({
        session: body.session,
        transport: {type: 'webrtc', sdp: body.sdp},
      }),
    },
    SESSION_TIMEOUT_MS,
    async res => {
      if (res.status !== 201) throw await failure(res);
      const json = (await res.json()) as {
        session?: {id?: string};
        transport?: {sdp?: string};
      };
      const sessionId = json.session?.id;
      const sdp = json.transport?.sdp;
      if (!sessionId || !sdp) {
        throw new OpenAiLiveError('OpenAI Live response malformed', 201, null);
      }
      return {sessionId, sdp};
    },
  );
}

export async function downloadLiveRecording(
  sessionId: string,
): Promise<Buffer> {
  return request(
    `/v1/live/sessions/${encodeURIComponent(sessionId)}/content`,
    {method: 'GET'},
    DOWNLOAD_TIMEOUT_MS,
    async res => {
      if (!res.ok) throw await failure(res);
      return Buffer.from(await res.arrayBuffer());
    },
  );
}

import {SPEECH_SERVER_TOKEN, SPEECH_SERVER_URL} from '../../utils/config';

/** One spoken word and its time in the recording, with no speaker. */
export type TimedWord = {text: string; start: number; end: number};

/** A long call can take several minutes on the speech server's CPU. */
const TIMEOUT_MS = 30 * 60_000;
/** A dictation clip that takes longer than this is better reported as failed. */
const FAST_TIMEOUT_MS = 60_000;

export function isFluidSpeechConfigured(): boolean {
  return Boolean(SPEECH_SERVER_URL && SPEECH_SERVER_TOKEN);
}

/**
 * Transcribes a recording on our own speech server (Fluid Speech Pro, the
 * open model behind FluidVoice). Words come back timed but without speakers.
 */
export async function transcribeWithFluidSpeech(
  audio: Buffer,
  mimeType: string,
  /** "fast" for short dictation clips, so they don't wait behind recordings. */
  lane: 'fast' | 'normal' = 'normal',
): Promise<TimedWord[]> {
  if (!SPEECH_SERVER_URL || !SPEECH_SERVER_TOKEN) {
    throw new Error('The speech server is not configured');
  }
  const response = await fetch(
    `${SPEECH_SERVER_URL.replace(/\/$/, '')}/v1/transcribe?lane=${lane}`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${SPEECH_SERVER_TOKEN}`,
        'content-type': mimeType,
      },
      body: new Uint8Array(audio),
      signal: AbortSignal.timeout(
        lane === 'fast' ? FAST_TIMEOUT_MS : TIMEOUT_MS,
      ),
    },
  );
  if (!response.ok) {
    throw new Error(`Speech server failed (${response.status})`);
  }
  const body = (await response.json()) as {words?: unknown[]};
  return (body.words ?? []).flatMap(entry => {
    const word = (entry ?? {}) as Record<string, unknown>;
    const text = typeof word.text === 'string' ? word.text.trim() : '';
    const start = Number(word.start);
    const end = Number(word.end);
    if (!text || !Number.isFinite(start) || !Number.isFinite(end)) return [];
    return [{text, start, end: Math.max(start, end)}];
  });
}

import {ELEVENLABS_API_KEY, ELEVENLABS_BASE_URL} from '../../utils/config';

/** One spoken word with its time in the recording and who said it. */
export type ScribeWord = {
  text: string;
  /** Seconds from the start of the recording. */
  start: number;
  end: number;
  /** Diarization label, e.g. "speaker_0". Not tied to a person. */
  speaker: string;
};

const MODEL_ID = 'scribe_v1';
const TIMEOUT_MS = 5 * 60_000;

export function isScribeConfigured(): boolean {
  return Boolean(ELEVENLABS_API_KEY);
}

/**
 * Transcribes a two-person conversation with ElevenLabs Scribe: every word,
 * timed, with a speaker label. Used for recorded voice calls, where the live
 * transcript made during the call is rough.
 */
export async function transcribeConversation(
  audio: Buffer,
  mimeType: string,
  fileName: string,
): Promise<ScribeWord[]> {
  if (!ELEVENLABS_API_KEY) throw new Error('ElevenLabs is not configured');
  const form = new FormData();
  form.append('model_id', MODEL_ID);
  form.append(
    'file',
    new Blob([new Uint8Array(audio)], {type: mimeType}),
    fileName,
  );
  form.append('diarize', 'true');
  form.append('num_speakers', '2');
  form.append('timestamps_granularity', 'word');
  form.append('tag_audio_events', 'false');

  const response = await fetch(
    `${ELEVENLABS_BASE_URL.replace(/\/$/, '')}/speech-to-text`,
    {
      method: 'POST',
      headers: {'xi-api-key': ELEVENLABS_API_KEY},
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    throw new Error(
      `ElevenLabs speech-to-text failed (${response.status}): ${(await response.text()).slice(0, 300)}`,
    );
  }
  const body = (await response.json()) as {words?: unknown[]};
  return (body.words ?? []).flatMap(entry => {
    const word = (entry ?? {}) as Record<string, unknown>;
    if (word.type !== 'word') return [];
    const text = typeof word.text === 'string' ? word.text.trim() : '';
    const start = Number(word.start);
    const end = Number(word.end);
    if (!text || !Number.isFinite(start) || !Number.isFinite(end)) return [];
    return [
      {
        text,
        start,
        end: Math.max(start, end),
        speaker:
          typeof word.speaker_id === 'string' ? word.speaker_id : 'speaker_0',
      },
    ];
  });
}

import type {Readable} from 'stream';
import File, {ITranscriptionSegment} from '../../../database/model/file';
import Memory from '../../../database/model/memory';
import {getFile} from '../../../../services/storage';
import {
  isScribeConfigured,
  ScribeWord,
  transcribeConversation,
} from '../../../../services/asr/elevenlabs-scribe';
import {
  isFluidSpeechConfigured,
  TimedWord,
  transcribeWithFluidSpeech,
} from '../../../../services/asr/fluid-speech';
import logger from '../../../../utils/logger';

type Speaker = 'user' | 'ai';
/** A timed word and who said it. */
type SpokenWord = TimedWord & {speaker: Speaker};
type Engine = 'scribe' | 'fluid';

/** The recording transcript must have at least this share of the live transcript's words, or the live one stays. */
const MIN_WORD_SHARE = 0.6;
/** A sentence ends here once it has at least this many words. */
const MIN_SEGMENT_WORDS = 4;
/** How far around a live line to look for the same words in the recording transcript, in seconds. */
const MATCH_WINDOW_S = 4;
/** A live line of the person's counts as missed when less than this share of its words was heard there. */
const MISSED_SHARE = 0.4;
/** Above this many word pairs, matching words to the live transcript would use too much memory. */
const MAX_ALIGNMENT_CELLS = 40_000_000;

function words(text: string): string[] {
  return text
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function bigrams(tokens: string[]): Set<string> {
  const set = new Set<string>();
  for (let i = 1; i < tokens.length; i += 1)
    set.add(`${tokens[i - 1]} ${tokens[i]}`);
  return set;
}

function overlap(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const item of a) if (b.has(item)) shared += 1;
  return shared;
}

/**
 * Which diarization label is the person and which is Memento: the label whose
 * words best match the live transcript's user lines is the person.
 */
export function mapSpeakers(
  scribe: readonly ScribeWord[],
  live: readonly ITranscriptionSegment[],
): Map<string, Speaker> | null {
  const liveUser = bigrams(
    words(
      live
        .filter(s => s.speaker === 'user')
        .map(s => s.text)
        .join(' '),
    ),
  );
  const liveAi = bigrams(
    words(
      live
        .filter(s => s.speaker === 'ai')
        .map(s => s.text)
        .join(' '),
    ),
  );
  const labels = [...new Set(scribe.map(word => word.speaker))];
  const leaning = labels.map(label => {
    const said = bigrams(
      words(
        scribe
          .filter(w => w.speaker === label)
          .map(w => w.text)
          .join(' '),
      ),
    );
    return {label, score: overlap(said, liveUser) - overlap(said, liveAi)};
  });
  if (!leaning.length) return null;
  leaning.sort((a, b) => b.score - a.score);
  const [user, ai] = leaning;
  // One label only, or no clear difference: we can't say who is who.
  if (!ai || user.score <= ai.score) return null;
  const map = new Map<string, Speaker>([[user.label, 'user']]);
  for (const other of leaning.slice(1)) map.set(other.label, 'ai');
  return map;
}

/**
 * Who said each word, for an engine that doesn't know (the speech server):
 * the words are matched in order against the live transcript, which does
 * know, and a word with no match takes the speaker of the nearest matched
 * word. Null when almost nothing matches.
 */
export function labelWordsFromLive(
  heard: readonly TimedWord[],
  live: readonly ITranscriptionSegment[],
): SpokenWord[] | null {
  const liveTokens = live.flatMap(line =>
    words(line.text).map(token => ({token, speaker: line.speaker ?? 'user'})),
  );
  const heardTokens = heard.map(word => words(word.text)[0] ?? '');
  const n = heardTokens.length;
  const m = liveTokens.length;
  if (!n || !m || n * m > MAX_ALIGNMENT_CELLS) return null;

  // Longest common subsequence, then walk back to pair the matched words.
  const width = m + 1;
  const table = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        heardTokens[i] && heardTokens[i] === liveTokens[j].token
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const matched: (Speaker | null)[] = new Array(n).fill(null);
  let i = 0;
  let j = 0;
  let matches = 0;
  while (i < n && j < m) {
    if (heardTokens[i] && heardTokens[i] === liveTokens[j].token) {
      matched[i] = liveTokens[j].speaker;
      matches += 1;
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i += 1;
    else j += 1;
  }
  if (matches < n * 0.3) return null;

  return heard.map((word, index) => {
    if (matched[index]) return {...word, speaker: matched[index]!};
    let before = index - 1;
    while (before >= 0 && !matched[before]) before -= 1;
    let after = index + 1;
    while (after < n && !matched[after]) after += 1;
    const gapBefore = before >= 0 ? word.start - heard[before].end : Infinity;
    const gapAfter = after < n ? heard[after].start - word.end : Infinity;
    const nearest = gapBefore <= gapAfter ? before : after;
    return {...word, speaker: matched[nearest] ?? 'user'};
  });
}

/** Scribe's words with its speaker labels turned into the person and Memento. */
export function labelScribeWords(
  scribe: readonly ScribeWord[],
  live: readonly ITranscriptionSegment[],
): SpokenWord[] | null {
  const speakers = mapSpeakers(scribe, live);
  if (!speakers) return null;
  return scribe.map(({speaker, ...word}) => ({
    ...word,
    speaker: speakers.get(speaker) ?? 'ai',
  }));
}

/**
 * Turns timed, labelled words into transcript segments: a new segment at each
 * change of speaker and at sentence ends, so the player can follow along.
 * Returns null when the result is not trustworthy enough to replace the live
 * transcript (too few words, or the speakers can't be told apart).
 */
export function segmentsFromWords(
  spoken: readonly SpokenWord[] | null,
  live: readonly ITranscriptionSegment[],
): ITranscriptionSegment[] | null {
  const liveWordCount = words(live.map(s => s.text).join(' ')).length;
  if (!spoken?.length || spoken.length < liveWordCount * MIN_WORD_SHARE)
    return null;
  if (!spoken.some(word => word.speaker === 'user')) return null;

  const segments: ITranscriptionSegment[] = [];
  let current: {
    speaker: Speaker;
    start: number;
    end: number;
    words: string[];
  } | null = null;
  const flush = () => {
    if (current?.words.length) {
      segments.push({
        start: round(current.start),
        end: round(current.end),
        text: current.words.join(' '),
        speaker: current.speaker,
      });
    }
    current = null;
  };
  for (const word of spoken) {
    if (current && current.speaker !== word.speaker) flush();
    if (!current)
      current = {
        speaker: word.speaker,
        start: word.start,
        end: word.end,
        words: [],
      };
    current.words.push(word.text);
    current.end = word.end;
    if (
      /[.!?…]["')\]]*$/.test(word.text) &&
      current.words.length >= MIN_SEGMENT_WORDS
    )
      flush();
  }
  flush();
  return restoreMissedLines(segments, spoken, live);
}

export function segmentsFromScribe(
  scribe: readonly ScribeWord[],
  live: readonly ITranscriptionSegment[],
): ITranscriptionSegment[] | null {
  return segmentsFromWords(labelScribeWords(scribe, live), live);
}

export function segmentsFromFluid(
  heard: readonly TimedWord[],
  live: readonly ITranscriptionSegment[],
): ITranscriptionSegment[] | null {
  return segmentsFromWords(labelWordsFromLive(heard, live), live);
}

/**
 * An engine can drop a person's words where they talk over Memento. A line of
 * theirs from the live transcript with almost nothing from them in the
 * recording transcript around the same time is put back, at its live time.
 */
function restoreMissedLines(
  segments: ITranscriptionSegment[],
  spoken: readonly SpokenWord[],
  live: readonly ITranscriptionSegment[],
): ITranscriptionSegment[] {
  const userWords = spoken.filter(word => word.speaker === 'user');
  const restored = live.flatMap(line => {
    const text = line.text.replace(/^[\s.,;:!?…\-–—]+/, '').trim();
    const said = new Set(words(text));
    if (line.speaker !== 'user' || said.size < 3) return [];
    const heard = new Set(
      userWords
        .filter(
          w =>
            w.end >= line.start - MATCH_WINDOW_S &&
            w.start <= line.end + MATCH_WINDOW_S,
        )
        .flatMap(w => words(w.text)),
    );
    let found = 0;
    for (const word of said) if (heard.has(word)) found += 1;
    return found / said.size < MISSED_SHARE
      ? [{...line, text, speaker: 'user' as const}]
      : [];
  });
  if (!restored.length) return segments;
  return [...segments, ...restored].sort((a, b) => a.start - b.start);
}

function round(seconds: number) {
  return Math.round(seconds * 100) / 100;
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** "You: …" / "Memento: …" lines and a story body, one paragraph per turn. */
export function callTranscriptText(segments: readonly ITranscriptionSegment[]) {
  const turns: {speaker?: Speaker; text: string}[] = [];
  for (const segment of segments) {
    const last = turns[turns.length - 1];
    if (last && last.speaker === segment.speaker)
      last.text = `${last.text} ${segment.text}`;
    else turns.push({speaker: segment.speaker, text: segment.text});
  }
  const label = (speaker?: Speaker) => (speaker === 'ai' ? 'Memento' : 'You');
  return {
    fullText: turns
      .map(turn => `${label(turn.speaker)}: ${turn.text}`)
      .join('\n'),
    html: turns
      .map(
        turn =>
          `<p><strong>${label(turn.speaker)}</strong> ${escapeHtml(turn.text)}</p>`,
      )
      .join('\n'),
  };
}

async function readAudio(
  name: string,
  provider: Parameters<typeof getFile>[2],
  type: string,
) {
  const response = await getFile(name, undefined, provider, type);
  if (!response.Body) throw new Error('Recording not found in storage');
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.Body as Readable)
    chunks.push(chunk as Uint8Array);
  return Buffer.concat(chunks);
}

/**
 * Transcribes the recording with ElevenLabs Scribe, or, when Scribe isn't set
 * up or fails (out of credit, down), with our own speech server.
 */
async function transcribeRecording(
  audio: Buffer,
  type: string,
  name: string,
  live: readonly ITranscriptionSegment[],
): Promise<{engine: Engine; segments: ITranscriptionSegment[] | null} | null> {
  if (isScribeConfigured()) {
    try {
      const scribe = await transcribeConversation(audio, type, name);
      return {engine: 'scribe', segments: segmentsFromScribe(scribe, live)};
    } catch (error) {
      if (!isFluidSpeechConfigured()) throw error;
      logger.warn(
        {reason: String((error as Error)?.message ?? error).slice(0, 200)},
        'Scribe failed; transcribing the call on the speech server instead',
      );
    }
  }
  if (!isFluidSpeechConfigured()) return null;
  const heard = await transcribeWithFluidSpeech(audio, type);
  return {engine: 'fluid', segments: segmentsFromFluid(heard, live)};
}

/**
 * Replaces a saved call's live transcript with a careful one made from the
 * recording. The live transcript is kept on the file as `live_segments`. The
 * story's text is updated too, unless the person has edited it since.
 */
export async function retranscribeCallRecording(input: {
  fileId: string;
  memoryId: string;
  /** The story body as first saved; it is only replaced while unchanged. */
  originalBody: string;
}): Promise<'replaced' | 'kept' | 'skipped'> {
  if (!isScribeConfigured() && !isFluidSpeechConfigured()) return 'skipped';
  const file = await File.findById(input.fileId).lean();
  const live = file?.transcription?.segments ?? [];
  if (!file || file.deleted || !String(file.type).startsWith('audio/'))
    return 'skipped';
  const source = file.transcription?.source;
  if (source === 'scribe' || source === 'fluid') return 'skipped';

  const audio = await readAudio(file.name, file.provider, file.type);
  const result = await transcribeRecording(audio, file.type, file.name, live);
  if (!result) return 'skipped';
  if (!result.segments) {
    logger.warn(
      {fileId: input.fileId, engine: result.engine, liveSegments: live.length},
      'Kept the live call transcript: the recording transcript did not look reliable',
    );
    return 'kept';
  }

  const {fullText, html} = callTranscriptText(result.segments);
  await File.updateOne(
    {_id: input.fileId},
    {
      $set: {
        'transcription.full_text': fullText,
        'transcription.segments': result.segments,
        'transcription.source': result.engine,
        'transcription.live_segments': live,
      },
    },
  );
  await Memory.updateOne(
    {_id: input.memoryId, body: input.originalBody},
    {$set: {body: html}},
  );
  return 'replaced';
}

import type {Readable} from 'stream';
import File, {ITranscriptionSegment} from '../../../database/model/file';
import Memory from '../../../database/model/memory';
import {getFile} from '../../../../services/storage';
import {
  isScribeConfigured,
  ScribeWord,
  transcribeConversation,
} from '../../../../services/asr/elevenlabs-scribe';
import logger from '../../../../utils/logger';

type Speaker = 'user' | 'ai';

/** Scribe must hear at least this share of the live transcript's words, or the live one stays. */
const MIN_WORD_SHARE = 0.6;
/** A sentence ends here once it has at least this many words. */
const MIN_SEGMENT_WORDS = 4;
/** How far around a live line to look for the same words in the recording transcript, in seconds. */
const MATCH_WINDOW_S = 4;
/** A live line of the person's counts as missed when less than this share of its words was heard there. */
const MISSED_SHARE = 0.4;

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
 * Turns Scribe's timed words into transcript segments: a new segment at each
 * change of speaker and at sentence ends, so the player can follow along.
 * Returns null when the result is not trustworthy enough to replace the live
 * transcript (too few words, or the speakers can't be told apart).
 */
export function segmentsFromScribe(
  scribe: readonly ScribeWord[],
  live: readonly ITranscriptionSegment[],
): ITranscriptionSegment[] | null {
  const liveWordCount = words(live.map(s => s.text).join(' ')).length;
  if (!scribe.length || scribe.length < liveWordCount * MIN_WORD_SHARE)
    return null;
  const speakers = mapSpeakers(scribe, live);
  if (!speakers) return null;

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
  for (const word of scribe) {
    const speaker = speakers.get(word.speaker) ?? 'ai';
    if (current && current.speaker !== speaker) flush();
    if (!current)
      current = {speaker, start: word.start, end: word.end, words: []};
    current.words.push(word.text);
    current.end = word.end;
    if (
      /[.!?…]["')\]]*$/.test(word.text) &&
      current.words.length >= MIN_SEGMENT_WORDS
    )
      flush();
  }
  flush();
  return restoreMissedLines(segments, scribe, speakers, live);
}

/**
 * Scribe can drop a person's words where they talk over Memento. A line of
 * theirs from the live transcript with almost nothing from them in the
 * recording transcript around the same time is put back, at its live time.
 */
function restoreMissedLines(
  segments: ITranscriptionSegment[],
  scribe: readonly ScribeWord[],
  speakers: Map<string, Speaker>,
  live: readonly ITranscriptionSegment[],
): ITranscriptionSegment[] {
  const userWords = scribe.filter(
    word => speakers.get(word.speaker) === 'user',
  );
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
  if (!isScribeConfigured()) return 'skipped';
  const file = await File.findById(input.fileId).lean();
  const live = file?.transcription?.segments ?? [];
  if (!file || file.deleted || !String(file.type).startsWith('audio/'))
    return 'skipped';
  if (file.transcription?.source === 'scribe') return 'skipped';

  const audio = await readAudio(file.name, file.provider, file.type);
  const scribe = await transcribeConversation(audio, file.type, file.name);
  const segments = segmentsFromScribe(scribe, live);
  if (!segments) {
    logger.warn(
      {
        fileId: input.fileId,
        scribeWords: scribe.length,
        liveSegments: live.length,
      },
      'Kept the live call transcript: the recording transcript did not look reliable',
    );
    return 'kept';
  }

  const {fullText, html} = callTranscriptText(segments);
  await File.updateOne(
    {_id: input.fileId},
    {
      $set: {
        'transcription.full_text': fullText,
        'transcription.segments': segments,
        'transcription.source': 'scribe',
        'transcription.live_segments': live,
      },
    },
  );
  // A note about missing audio would follow the transcript; there is audio here.
  await Memory.updateOne(
    {_id: input.memoryId, body: input.originalBody},
    {$set: {body: html}},
  );
  return 'replaced';
}

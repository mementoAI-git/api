import type {ITranscriptionSegment} from '../../module/database/model/file';
import {alignWords, plainWords} from './align-words';
import type {TimedWord} from './fluid-speech';

/** A sentence ends here once it has at least this many words. */
const MIN_SENTENCE_WORDS = 4;
/** A pause this long (seconds) also ends a segment. */
const PAUSE_S = 1.5;
/** Segments never grow past this many words, so the highlight keeps moving. */
const MAX_SEGMENT_WORDS = 40;
/** Re-timing needs at least this share of the words found in both transcripts. */
const MIN_MATCHED_SHARE = 0.5;

const round = (seconds: number) => Math.round(seconds * 100) / 100;

/** Timed words -> sentence-sized segments for the transcript player. */
export function sentencesFromWords(
  words: readonly TimedWord[],
): ITranscriptionSegment[] {
  const segments: ITranscriptionSegment[] = [];
  let current: TimedWord[] = [];
  const flush = () => {
    if (current.length) {
      segments.push({
        start: round(current[0].start),
        end: round(current[current.length - 1].end),
        text: current.map(word => word.text).join(' '),
      });
    }
    current = [];
  };
  words.forEach((word, index) => {
    const previous = words[index - 1];
    if (current.length && previous && word.start - previous.end >= PAUSE_S) {
      flush();
    }
    current.push(word);
    const sentenceEnds =
      /[.!?…]["')\]]*$/.test(word.text) && current.length >= MIN_SENTENCE_WORDS;
    if (sentenceEnds || current.length >= MAX_SEGMENT_WORDS) flush();
  });
  flush();
  return segments;
}

/**
 * Gives a transcript's segments the times of the same words as heard by the
 * speech server, which times every word, keeping the segments' own text.
 * A segment none of whose words were matched sits between its neighbours.
 * Returns null when the two transcripts share too few words (another
 * language, or a bad recording), so the old times stay.
 */
export function retimeSegments(
  segments: readonly ITranscriptionSegment[],
  heard: readonly TimedWord[],
): ITranscriptionSegment[] | null {
  const owners: number[] = [];
  const tokens: string[] = [];
  segments.forEach((segment, index) => {
    for (const token of plainWords(segment.text)) {
      owners.push(index);
      tokens.push(token);
    }
  });
  const heardTokens = heard.map(word => plainWords(word.text)[0] ?? '');
  if (!tokens.length || !heardTokens.length) return null;
  const pairs = alignWords(tokens, heardTokens);
  if (!pairs) return null;
  const matched = pairs.filter(pair => pair !== null).length;
  if (matched < tokens.length * MIN_MATCHED_SHARE) return null;

  const spans: ({start: number; end: number} | null)[] = segments.map(
    () => null,
  );
  pairs.forEach((pair, index) => {
    if (pair === null) return;
    const word = heard[pair];
    const span = spans[owners[index]];
    spans[owners[index]] = span
      ? {
          start: Math.min(span.start, word.start),
          end: Math.max(span.end, word.end),
        }
      : {start: word.start, end: word.end};
  });

  return segments.map((segment, index) => {
    const span = spans[index];
    if (span)
      return {...segment, start: round(span.start), end: round(span.end)};
    const before = spans.slice(0, index).reverse().find(Boolean);
    const after = spans.slice(index + 1).find(Boolean);
    const start = before?.end ?? segment.start;
    const end = Math.max(start, after?.start ?? segment.end);
    return {...segment, start: round(start), end: round(end)};
  });
}

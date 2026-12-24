import type {ITranscriptionSegment} from '../../module/database/model/file';

type TranscriptLike =
  | {full_text?: string | null; segments?: readonly {text?: string}[] | null}
  | null
  | undefined;

/** True when a transcript holds any words (an empty one is not worth keeping). */
export function hasTranscriptText(transcript: TranscriptLike): boolean {
  if (!transcript) return false;
  if (transcript.full_text?.trim()) return true;
  return (transcript.segments ?? []).some(segment => segment.text?.trim());
}

/**
 * A plain transcript split into sentence lines with no times yet, for
 * re-timing from the recording. Lines under 4 words join the next one.
 */
export function untimedSentences(text: string): ITranscriptionSegment[] {
  const pieces = text
    .trim()
    .split(/(?<=[.!?…]["')\]]*)\s+/)
    .filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const piece of pieces) {
    current = current ? `${current} ${piece}` : piece;
    if (current.split(/\s+/).length >= 4) {
      lines.push(current);
      current = '';
    }
  }
  if (current) {
    if (lines.length) lines[lines.length - 1] += ` ${current}`;
    else lines.push(current);
  }
  return lines.map(line => ({start: 0, end: 0, text: line}));
}

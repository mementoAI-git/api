import type {ITranscriptionSegment} from '../../module/database/model/file';
import {generateVoiceJson} from '../../module/api/ai/voice/text-generator';
import {isMishearingFix} from '../../module/api/ai/voice/transcript-cleanup';
import {extractJson} from '../../utils/helpers';
import {plainWords} from './align-words';

const MAX_LINE_LENGTH = 2_000;

export function buildCorrectionPrompt(
  segments: readonly ITranscriptionSegment[],
  names: readonly string[],
): string {
  const lines = segments
    .map((segment, index) => `[${index}] ${segment.text}`)
    .join('\n');
  return `You are checking an automatic transcript of a personal voice recording, numbered line by line. The speech recogniser sometimes mishears words, especially names.

For each line, decide:
- If it reads as what was likely said, leave it out of your answer.
- If it has an obvious mishearing and the words around it make the intended words clear, return the corrected line.

Rules:
- Keep the speaker's own words, fillers and grammar. Do not summarize, add details, restyle, translate or fix grammar.
- Never change numbers, dates, or words like "not" and "never".
- Only use a name when it sounds like what was heard.${
    names.length ? `\n- Names the speaker often says: ${names.join(', ')}.` : ''
  }

Return JSON only: {"fixes":[{"index":<line number>,"text":"<corrected line>"}]}
Return {"fixes":[]} if every line is fine.

Transcript:
${lines}`;
}

/**
 * Fixes clear mishearings in a recording transcript, line by line, keeping
 * every segment's timing. A model's fix is only kept when it changes how
 * words were heard, not what was said (see isMishearingFix). Any failure
 * returns the segments unchanged.
 */
export async function correctRecordingTranscript(
  segments: readonly ITranscriptionSegment[],
  names: readonly string[],
  userId: string,
): Promise<ITranscriptionSegment[]> {
  if (!segments.length) return segments.slice();
  const knownNames = new Set(names.flatMap(name => plainWords(name)));
  try {
    const raw = await generateVoiceJson(
      'recording_transcript_cleanup',
      buildCorrectionPrompt(segments, names),
      userId,
      {accept: text => Array.isArray(extractJson(text)?.fixes)},
    );
    const fixes = extractJson(raw)?.fixes;
    if (!Array.isArray(fixes)) return segments.slice();
    const corrected = segments.slice();
    for (const fix of fixes as unknown[]) {
      const {index, text} = (fix ?? {}) as {index?: unknown; text?: unknown};
      if (typeof index !== 'number' || !corrected[index]) continue;
      if (typeof text !== 'string') continue;
      const proposed = text.trim();
      if (!proposed || proposed.length > MAX_LINE_LENGTH) continue;
      if (isMishearingFix(corrected[index].text, proposed, knownNames)) {
        corrected[index] = {...corrected[index], text: proposed};
      }
    }
    return corrected;
  } catch {
    return segments.slice();
  }
}

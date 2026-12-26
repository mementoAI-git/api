import type {ITranscriptionData} from '../../module/database/model/file';
import {tidyDictation} from './dictation-cleanup';
import {transcribeWithFluidSpeech} from './fluid-speech';
import {sentencesFromWords} from './fluid-timing';
import {correctRecordingTranscript} from './recording-correction';

/**
 * Transcribes audio on our own speech server: first choice for chat dictation,
 * and the backup when Gemini can't hear a saved recording. Dictation
 * (`textOnly`) uses the fast lane and, when asked, the usual tidy-up with the
 * person's names; saved recordings get timed sentences and a careful
 * mishearing pass.
 */
export async function transcribeWithFluidFallback(input: {
  audio: Buffer;
  mimeType: string;
  textOnly: boolean;
  cleanup: boolean;
  vocabulary: readonly string[];
  userId?: string;
}): Promise<ITranscriptionData | {full_text: string}> {
  const words = await transcribeWithFluidSpeech(
    input.audio,
    input.mimeType,
    input.textOnly ? 'fast' : 'normal',
  );
  if (input.textOnly) {
    const raw = words.map(word => word.text).join(' ');
    return {
      full_text: input.cleanup
        ? await tidyDictation(raw, input.vocabulary)
        : raw,
    };
  }
  const sentences = sentencesFromWords(words);
  const segments = input.userId
    ? await correctRecordingTranscript(
        sentences,
        input.vocabulary,
        input.userId,
      )
    : sentences;
  return {
    full_text: segments.map(segment => segment.text).join(' '),
    segments,
    source: 'fluid',
  };
}

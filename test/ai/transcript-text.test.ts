import {describe, expect, it} from 'vitest';
import {
  hasTranscriptText,
  untimedSentences,
} from '../../src/services/asr/transcript-text';

describe('transcript text helpers', () => {
  it('treats a transcript without words as empty', () => {
    expect(hasTranscriptText(undefined)).toBe(false);
    expect(hasTranscriptText({full_text: '  ', segments: []})).toBe(false);
    expect(hasTranscriptText({segments: [{text: 'Hi'}]})).toBe(true);
    expect(hasTranscriptText({full_text: 'Hi'})).toBe(true);
  });

  it('splits text into sentence lines, keeping short ones with the next', () => {
    expect(
      untimedSentences('Yes. I remember that day well. We sang all night!').map(
        line => line.text,
      ),
    ).toEqual(['Yes. I remember that day well.', 'We sang all night!']);
  });
});

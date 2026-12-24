import {describe, expect, it} from 'vitest';
import {
  callTranscriptText,
  labelWordsFromLive,
  mapSpeakers,
  segmentsFromFluid,
  segmentsFromScribe,
} from '../../src/module/api/ai/voice/call-retranscribe';
import type {ScribeWord} from '../../src/services/asr/elevenlabs-scribe';

/** Timed words for one speaker, a quarter second each from `start`. */
function say(speaker: string, start: number, text: string): ScribeWord[] {
  return text.split(' ').map((word, index) => ({
    text: word,
    start: start + index * 0.25,
    end: start + index * 0.25 + 0.2,
    speaker,
  }));
}

const live = [
  {
    start: 0,
    end: 3,
    speaker: 'ai' as const,
    text: 'Hello there, how was your trip?',
  },
  {
    start: 4,
    end: 9,
    speaker: 'user' as const,
    text: 'It was good, I went home to see my family',
  },
  {
    start: 10,
    end: 14,
    speaker: 'ai' as const,
    text: 'That sounds lovely. What did you do?',
  },
  {
    start: 15,
    end: 20,
    speaker: 'user' as const,
    text: 'Mostly ate and slept, honestly',
  },
];

const scribe = [
  ...say('speaker_1', 0, 'Hello there, how was your trip?'),
  ...say('speaker_0', 4, 'It was good. I went home to see my family.'),
  ...say('speaker_1', 10, 'That sounds lovely. What did you do?'),
  ...say('speaker_0', 15, 'Mostly ate and slept, honestly.'),
];

describe('mapSpeakers', () => {
  it('matches diarization labels to the person and Memento by what each said', () => {
    expect(mapSpeakers(scribe, live)).toEqual(
      new Map([
        ['speaker_0', 'user'],
        ['speaker_1', 'ai'],
      ]),
    );
  });

  it("gives up when it can't tell the voices apart", () => {
    expect(
      mapSpeakers(say('speaker_0', 0, 'Hello there, how was your trip?'), live),
    ).toBeNull();
  });
});

describe('segmentsFromScribe', () => {
  it('builds timed, labelled sentences from the words', () => {
    const segments = segmentsFromScribe(scribe, live)!;
    expect(segments.map(s => [s.speaker, s.text])).toEqual([
      ['ai', 'Hello there, how was your trip?'],
      // Sentences under four words stay with the next one.
      ['user', 'It was good. I went home to see my family.'],
      ['ai', 'That sounds lovely. What did you do?'],
      ['user', 'Mostly ate and slept, honestly.'],
    ]);
    expect(segments[1].start).toBe(4);
  });

  it('puts back a line of the person that the recording transcript missed', () => {
    const missing = scribe.filter(word => word.start < 15);
    const segments = segmentsFromScribe(missing, live)!;
    expect(segments.at(-1)).toMatchObject({
      speaker: 'user',
      start: 15,
      text: 'Mostly ate and slept, honestly',
    });
  });

  it('keeps the live transcript when the recording transcript heard too little', () => {
    expect(segmentsFromScribe(scribe.slice(0, 8), live)).toBeNull();
    expect(segmentsFromScribe([], live)).toBeNull();
  });
});

describe('callTranscriptText', () => {
  it('writes one labelled line and paragraph per turn', () => {
    const {fullText, html} = callTranscriptText(
      segmentsFromScribe(scribe, live)!,
    );
    expect(fullText.split('\n')).toEqual([
      'Memento: Hello there, how was your trip?',
      'You: It was good. I went home to see my family.',
      'Memento: That sounds lovely. What did you do?',
      'You: Mostly ate and slept, honestly.',
    ]);
    expect(html).toContain(
      '<p><strong>You</strong> It was good. I went home to see my family.</p>',
    );
  });
});

/** Timed words without speakers, as the speech server returns them. */
function heard(start: number, text: string) {
  return say('none', start, text).map(({text, start, end}) => ({
    text,
    start,
    end,
  }));
}

describe('labelWordsFromLive', () => {
  it("takes each word's speaker from the matching live words", () => {
    const words = [
      ...heard(0, 'Hello there, how was your trip?'),
      ...heard(4, 'It was good. I went home to see my family.'),
    ];
    const labelled = labelWordsFromLive(words, live)!;
    expect(labelled.slice(0, 6).every(w => w.speaker === 'ai')).toBe(true);
    expect(labelled.slice(6).every(w => w.speaker === 'user')).toBe(true);
  });

  it('gives a misheard word the speaker of its nearest neighbour', () => {
    const words = heard(4, 'It was good. I went home to sea my family.');
    expect(labelWordsFromLive(words, live)!.map(w => w.speaker)).toEqual(
      new Array(10).fill('user'),
    );
  });

  it('gives up when almost nothing matches', () => {
    expect(
      labelWordsFromLive(heard(0, 'Completely different words here'), live),
    ).toBeNull();
  });
});

describe('segmentsFromFluid', () => {
  it('builds labelled segments from unlabelled words', () => {
    const words = [
      ...heard(0, 'Hello there, how was your trip?'),
      ...heard(4, 'It was good. I went home to see my family.'),
      ...heard(10, 'That sounds lovely. What did you do?'),
      ...heard(15, 'Mostly ate and slept, honestly.'),
    ];
    expect(
      callTranscriptText(segmentsFromFluid(words, live)!).fullText.split('\n'),
    ).toEqual([
      'Memento: Hello there, how was your trip?',
      'You: It was good. I went home to see my family.',
      'Memento: That sounds lovely. What did you do?',
      'You: Mostly ate and slept, honestly.',
    ]);
  });
});

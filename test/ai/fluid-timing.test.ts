import {describe, expect, it} from 'vitest';
import {alignWords, plainWords} from '../../src/services/asr/align-words';
import {
  retimeSegments,
  sentencesFromWords,
} from '../../src/services/asr/fluid-timing';

const timed = (start: number, text: string, step = 0.5) =>
  text.split(' ').map((word, i) => ({
    text: word,
    start: start + i * step,
    end: start + i * step + 0.4,
  }));

describe('plainWords and alignWords', () => {
  it('compares words without case or punctuation', () => {
    expect(plainWords("Hello, World! It's me.")).toEqual([
      'hello',
      'world',
      "it's",
      'me',
    ]);
  });

  it('pairs the shared words in order', () => {
    expect(alignWords(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd'])).toEqual([
      0,
      null,
      2,
      3,
    ]);
  });
});

describe('sentencesFromWords', () => {
  it('splits at sentence ends and long pauses', () => {
    const words = [
      ...timed(0, 'I went to the market.'),
      ...timed(3, 'Then I came home'),
      ...timed(8, 'and slept.'),
    ];
    expect(sentencesFromWords(words).map(segment => segment.text)).toEqual([
      'I went to the market.',
      'Then I came home',
      'and slept.',
    ]);
  });

  it('keeps a short sentence with the next one', () => {
    const words = timed(0, 'Yes. I remember that day well.');
    expect(sentencesFromWords(words)).toHaveLength(1);
  });
});

describe('retimeSegments', () => {
  it('moves segment times to the heard words and keeps the text', () => {
    const segments = [
      {start: 0, end: 2, text: 'My grandmother Adaeze lived in Enugu.'},
      {start: 2, end: 4, text: 'We visited every Christmas.'},
    ];
    const heard = [
      ...timed(1, 'My grandmother Ada Ezé lived in Enugu.'),
      ...timed(6, 'We visited every Christmas.'),
    ];
    const retimed = retimeSegments(segments, heard)!;
    expect(retimed.map(segment => segment.text)).toEqual(
      segments.map(segment => segment.text),
    );
    expect(retimed[0].start).toBe(1);
    expect(retimed[1].start).toBe(6);
    expect(retimed[1].end).toBe(7.9);
  });

  it('places an unmatched segment between its neighbours', () => {
    const segments = [
      {start: 0, end: 1, text: 'We walked to the river.'},
      {start: 1, end: 2, text: 'Hmm.'},
      {start: 2, end: 3, text: 'It was cold that morning.'},
    ];
    const heard = [
      ...timed(0, 'We walked to the river.'),
      ...timed(5, 'It was cold that morning.'),
    ];
    const retimed = retimeSegments(segments, heard)!;
    expect(retimed[1]).toMatchObject({start: 2.4, end: 5});
  });

  it('keeps the old times when the transcripts barely match', () => {
    const segments = [
      {start: 0, end: 2, text: 'Completely different words here.'},
    ];
    expect(
      retimeSegments(segments, timed(0, 'nothing alike at all')),
    ).toBeNull();
  });
});

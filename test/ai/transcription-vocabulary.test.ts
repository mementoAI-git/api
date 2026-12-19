import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import gemini from '../../src/services/gemini';
import {GeminiAsrProvider} from '../../src/services/asr/gemini-provider';
import {GroqAsrProvider} from '../../src/services/asr/groq-provider';
import {
  cleanVocabulary,
  loadTranscriptionVocabulary,
  whisperPrompt,
} from '../../src/services/asr/vocabulary';
import Beneficiary from '../../src/module/database/model/beneficiary';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestDatabase,
} from '../helpers/database';
import {createUserFixture} from '../helpers/factories';

const audio = {inlineData: {mimeType: 'audio/webm', data: 'YXVkaW8='}};

describe('transcription spelling hints', () => {
  afterEach(() => vi.restoreAllMocks());

  it('drops blanks, duplicates and overlong entries', () => {
    expect(
      cleanVocabulary([
        'Siobhan',
        ' siobhan ',
        '',
        null,
        'x'.repeat(61),
        'Nnamdi  Okafor',
      ]),
    ).toEqual(['Siobhan', 'Nnamdi Okafor']);
  });

  it('keeps the Whisper hint short enough for its prompt window', () => {
    const words = Array.from(
      {length: 60},
      (_, i) => `Name${i}-${'a'.repeat(20)}`,
    );
    expect(whisperPrompt(words).length).toBeLessThanOrEqual(701);
    expect(whisperPrompt([])).toBe('');
  });

  it('tells Gemini how to spell the names', async () => {
    const generate = vi
      .spyOn(gemini.models, 'generateContent')
      .mockResolvedValue({text: '{"full_text":"Siobhan called."}'} as never);
    await new GeminiAsrProvider().transcribe({
      transcriptionPrompt: 'Transcribe.',
      processedFilePart: audio,
      textOnly: true,
      vocabulary: ['Siobhan', 'Nnamdi'],
    });
    const contents = JSON.stringify(generate.mock.calls[0][0].contents);
    expect(contents).toContain('Siobhan, Nnamdi');
  });

  it('primes Whisper with the names', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({text: 'Siobhan called.'})),
      );
    await new GroqAsrProvider().transcribe({
      transcriptionPrompt: 'Transcribe.',
      processedFilePart: audio,
      vocabulary: ['Siobhan', 'Nnamdi'],
    });
    const body = fetch.mock.calls[0][1]?.body as FormData;
    expect(body.get('prompt')).toBe('Siobhan, Nnamdi.');
  });
});

describe('loading a member’s spelling hints', () => {
  beforeAll(connectTestDatabase);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  it("uses the member's own name and their people, never someone else's", async () => {
    const member = await createUserFixture({
      first_name: 'Aoife',
      last_name: 'Ní Bhriain',
    });
    const stranger = await createUserFixture();
    await Beneficiary.create({name: 'Siobhan', benefactor: member.id});
    await Beneficiary.create({name: 'Private Person', benefactor: stranger.id});

    const words = await loadTranscriptionVocabulary(member.id);

    expect(words).toEqual(
      expect.arrayContaining(['Aoife', 'Ní Bhriain', 'Siobhan']),
    );
    expect(words).not.toContain('Private Person');
  });

  it('gives no hints without a member', async () => {
    expect(await loadTranscriptionVocabulary(undefined)).toEqual([]);
  });
});

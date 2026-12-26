import {afterEach, describe, expect, it, vi} from 'vitest';

const asr = vi.hoisted(() => ({
  transcribe: vi.fn(),
}));
vi.mock('../../src/services/asr', () => ({
  groq: {providerId: 'groq'},
  shouldRunAsrShadow: () => false,
  transcribeWithConfiguredAsr: asr.transcribe,
  transcribeWithShadowProvider: vi.fn(),
}));
vi.mock('../../src/services/asr/vocabulary', () => ({
  loadTranscriptionVocabulary: async () => [],
}));
vi.mock('../../src/module/database/model/ai-metric', () => ({
  default: {create: vi.fn(async () => ({}))},
}));

import gemini from '../../src/services/gemini';
import {
  createDictationPrompt,
  tidyDictation,
} from '../../src/services/asr/dictation-cleanup';
import {getTranscriptionInput} from '../../src/module/api/ai/transcription-input';
import {transcribeAudio} from '../../src/module/api/ai/service';

const recording = {
  mimetype: 'audio/webm',
  buffer: Buffer.from('audio'),
  size: 5,
} as Express.Multer.File;

describe('dictation cleanup', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is only requested by dictation', () => {
    expect(getTranscriptionInput({cleanup: 'true'}, recording)).toMatchObject({
      cleanup: true,
    });
    expect(getTranscriptionInput({}, recording)).not.toHaveProperty('cleanup');
  });

  it('asks for the final version when the speaker changes their mind', () => {
    const prompt = createDictationPrompt();
    expect(prompt).toMatch(/changes their mind, keep only the final version/);
    expect(prompt).toMatch(/Remove filler words/);
  });

  it('keeps the raw words when the tidy-up fails', async () => {
    vi.spyOn(gemini.models, 'generateContent').mockRejectedValue(
      new Error('quota'),
    );
    expect(await tidyDictation('um so tuesday no wednesday')).toBe(
      'um so tuesday no wednesday',
    );
  });

  it("spells the person's names the way they do", async () => {
    const generate = vi
      .spyOn(gemini.models, 'generateContent')
      .mockResolvedValue({text: '{"full_text":"Call Adaeze."}'} as never);
    expect(await tidyDictation('call ada easy', ['Adaeze'])).toBe(
      'Call Adaeze.',
    );
    expect(JSON.stringify(generate.mock.calls[0][0])).toContain(
      'often uses: Adaeze',
    );
  });

  it('tidies Whisper dictation after transcription', async () => {
    asr.transcribe.mockResolvedValue({
      provider: 'groq',
      model: 'whisper',
      usedFallback: true,
      data: {full_text: 'um meet tuesday, no actually wednesday', segments: []},
    });
    vi.spyOn(gemini.models, 'generateContent').mockResolvedValue({
      text: '{"full_text":"Meet Wednesday."}',
    } as never);
    const result = await transcribeAudio(
      {
        kind: 'recording',
        file: recording,
        mimeType: 'audio/webm',
        cleanup: true,
      },
      'user-id',
    );
    expect(result.data.full_text).toBe('Meet Wednesday.');
    expect(asr.transcribe.mock.calls[0][0].transcriptionPrompt).toBe(
      createDictationPrompt(),
    );
  });

  it('leaves recordings word-for-word unless cleanup is asked for', async () => {
    asr.transcribe.mockResolvedValue({
      provider: 'groq',
      model: 'whisper',
      usedFallback: true,
      data: {full_text: 'um a memory', segments: []},
    });
    const generate = vi.spyOn(gemini.models, 'generateContent');
    const result = await transcribeAudio(
      {kind: 'recording', file: recording, mimeType: 'audio/webm'},
      'user-id',
    );
    expect(result.data.full_text).toBe('um a memory');
    expect(generate).not.toHaveBeenCalled();
  });
});

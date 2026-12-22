import {afterEach, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  fluid: vi.fn(),
  tidy: vi.fn(async (text: string) => `tidy:${text}`),
  correct: vi.fn(async (segments: unknown[]) => segments),
}));
vi.mock('../../src/services/asr/fluid-speech', () => ({
  transcribeWithFluidSpeech: mocks.fluid,
}));
vi.mock('../../src/services/asr/dictation-cleanup', () => ({
  tidyDictation: mocks.tidy,
}));
vi.mock('../../src/services/asr/recording-correction', () => ({
  correctRecordingTranscript: mocks.correct,
}));

import {transcribeWithFluidFallback} from '../../src/services/asr/fluid-fallback';

const heard = [
  {text: 'Remind', start: 0, end: 0.3},
  {text: 'me', start: 0.3, end: 0.5},
  {text: 'tomorrow.', start: 0.5, end: 1},
];
const base = {audio: Buffer.from([1]), mimeType: 'audio/m4a', vocabulary: []};

describe('transcribeWithFluidFallback', () => {
  afterEach(() => vi.clearAllMocks());

  it('uses the fast lane and tidies dictation when asked', async () => {
    mocks.fluid.mockResolvedValue(heard);
    const result = await transcribeWithFluidFallback({
      ...base,
      textOnly: true,
      cleanup: true,
    });
    expect(mocks.fluid).toHaveBeenCalledWith(base.audio, 'audio/m4a', 'fast');
    expect(result).toEqual({full_text: 'tidy:Remind me tomorrow.'});
    expect(mocks.correct).not.toHaveBeenCalled();
  });

  it('gives saved recordings timed segments and the mishearing pass', async () => {
    mocks.fluid.mockResolvedValue(heard);
    const result = await transcribeWithFluidFallback({
      ...base,
      textOnly: false,
      cleanup: false,
      userId: 'u1',
    });
    expect(mocks.fluid).toHaveBeenCalledWith(base.audio, 'audio/m4a', 'normal');
    expect(mocks.correct).toHaveBeenCalledWith(
      [{start: 0, end: 1, text: 'Remind me tomorrow.'}],
      [],
      'u1',
    );
    expect(result).toMatchObject({
      full_text: 'Remind me tomorrow.',
      source: 'fluid',
    });
  });
});

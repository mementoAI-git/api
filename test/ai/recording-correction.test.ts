import {afterEach, describe, expect, it, vi} from 'vitest';

const generator = vi.hoisted(() => ({json: vi.fn()}));
vi.mock('../../src/module/api/ai/voice/text-generator', () => ({
  generateVoiceJson: generator.json,
}));

import {
  buildCorrectionPrompt,
  correctRecordingTranscript,
} from '../../src/services/asr/recording-correction';

const segments = [
  {start: 0, end: 3, text: 'I called Water Court yesterday.'},
  {start: 3, end: 6, text: 'We talked for two hours.'},
];

describe('correctRecordingTranscript', () => {
  afterEach(() => vi.clearAllMocks());

  it('lists the lines and known names in the prompt', () => {
    const prompt = buildCorrectionPrompt(segments, ['Walter Scott']);
    expect(prompt).toContain('[0] I called Water Court yesterday.');
    expect(prompt).toContain('Walter Scott');
  });

  it('keeps a mishearing fix to a known name and its timing', async () => {
    generator.json.mockResolvedValue(
      JSON.stringify({
        fixes: [{index: 0, text: 'I called Walter Scott yesterday.'}],
      }),
    );
    const fixed = await correctRecordingTranscript(
      segments,
      ['Walter Scott'],
      'u1',
    );
    expect(fixed[0]).toEqual({
      start: 0,
      end: 3,
      text: 'I called Walter Scott yesterday.',
    });
    expect(fixed[1]).toBe(segments[1]);
  });

  it('rejects fixes that change what was said', async () => {
    generator.json.mockResolvedValue(
      JSON.stringify({
        fixes: [
          {index: 1, text: 'We talked for three hours.'},
          {index: 0, text: 'I never called anyone.'},
          {index: 9, text: 'Out of range.'},
        ],
      }),
    );
    expect(await correctRecordingTranscript(segments, [], 'u1')).toEqual(
      segments,
    );
  });

  it('returns the transcript unchanged when the model fails', async () => {
    generator.json.mockRejectedValue(new Error('down'));
    expect(await correctRecordingTranscript(segments, [], 'u1')).toEqual(
      segments,
    );
  });
});

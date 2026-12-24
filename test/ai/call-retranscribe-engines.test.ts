import {afterEach, describe, expect, it, vi} from 'vitest';

const engines = vi.hoisted(() => ({
  scribeConfigured: true,
  fluidConfigured: true,
  scribe: vi.fn(),
  fluid: vi.fn(),
  fileUpdate: vi.fn(),
  memoryUpdate: vi.fn(async () => ({modifiedCount: 1})),
  refresh: vi.fn(async () => undefined),
  summarize: vi.fn(async () => undefined),
}));

vi.mock('../../src/services/asr/transcript-follow-up', async () => {
  const actual = await vi.importActual<
    typeof import('../../src/services/asr/transcript-follow-up')
  >('../../src/services/asr/transcript-follow-up');
  return {...actual, refreshAfterTranscriptChange: engines.refresh};
});
vi.mock('../../src/services/queues/summarization', () => ({
  queueSummarization: engines.summarize,
}));

vi.mock('../../src/services/asr/elevenlabs-scribe', () => ({
  isScribeConfigured: () => engines.scribeConfigured,
  transcribeConversation: engines.scribe,
}));
vi.mock('../../src/services/asr/fluid-speech', () => ({
  isFluidSpeechConfigured: () => engines.fluidConfigured,
  transcribeWithFluidSpeech: engines.fluid,
}));
vi.mock('../../src/services/storage', () => ({
  getFile: async () => ({
    Body: (async function* () {
      yield new Uint8Array([1, 2, 3]);
    })(),
  }),
}));
vi.mock('../../src/module/database/model/file', () => ({
  default: {
    findById: () => ({
      lean: async () => ({
        user: 'u1',
        name: 'call.wav',
        type: 'audio/wav',
        provider: 's3',
        transcription: {
          segments: [
            {
              start: 0,
              end: 3,
              speaker: 'ai',
              text: 'Hello there, how was your trip?',
            },
            {
              start: 4,
              end: 9,
              speaker: 'user',
              text: 'It was good, I went home to see my family',
            },
          ],
        },
      }),
    }),
    updateOne: engines.fileUpdate,
  },
}));
vi.mock('../../src/module/database/model/memory', () => ({
  default: {updateOne: engines.memoryUpdate},
}));

import {retranscribeCallRecording} from '../../src/module/api/ai/voice/call-retranscribe';

const words = (start: number, text: string) =>
  text.split(' ').map((word, i) => ({
    text: word,
    start: start + i * 0.25,
    end: start + i * 0.25 + 0.2,
  }));
const input = {fileId: 'f1', memoryId: 'm1', originalBody: '<p>live</p>'};

describe('retranscribeCallRecording engines', () => {
  afterEach(() => {
    vi.clearAllMocks();
    engines.scribeConfigured = true;
    engines.fluidConfigured = true;
  });

  it('uses the speech server when Scribe fails', async () => {
    engines.scribe.mockRejectedValue(new Error('quota_exceeded'));
    engines.fluid.mockResolvedValue([
      ...words(0, 'Hello there, how was your trip?'),
      ...words(4, 'It was good. I went home to see my family.'),
    ]);
    await expect(retranscribeCallRecording(input)).resolves.toBe('replaced');
    expect(engines.fluid).toHaveBeenCalled();
    expect(
      engines.fileUpdate.mock.calls[0][1].$set['transcription.source'],
    ).toBe('fluid');
    expect(engines.memoryUpdate).toHaveBeenCalledWith(
      {_id: 'm1', body: '<p>live</p>'},
      {
        $set: {
          body: expect.stringContaining('<strong>You</strong> It was good.'),
        },
      },
    );
    expect(engines.summarize).toHaveBeenCalledWith('m1', 'story');
    expect(engines.refresh).toHaveBeenCalledWith({
      userId: 'u1',
      fileId: 'f1',
      memoryIds: ['m1'],
    });
  });

  it('uses the speech server when Scribe is not set up', async () => {
    engines.scribeConfigured = false;
    engines.fluid.mockResolvedValue([]);
    await expect(retranscribeCallRecording(input)).resolves.toBe('kept');
    expect(engines.scribe).not.toHaveBeenCalled();
    expect(engines.fileUpdate).not.toHaveBeenCalled();
  });

  it('does nothing when neither engine is set up', async () => {
    engines.scribeConfigured = false;
    engines.fluidConfigured = false;
    await expect(retranscribeCallRecording(input)).resolves.toBe('skipped');
  });
});

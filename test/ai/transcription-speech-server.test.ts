import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  router: vi.fn(),
  fluidConfigured: true,
  fallback: vi.fn(),
  readAudio: vi.fn(async () => Buffer.from([9, 9])),
  retime: vi.fn(async () => undefined),
  refresh: vi.fn(async () => undefined),
}));

vi.mock('../../src/services/asr', async () => {
  const actual = await vi.importActual<typeof import('../../src/services/asr')>(
    '../../src/services/asr',
  );
  return {
    ...actual,
    transcribeWithConfiguredAsr: mocks.router,
    shouldRunAsrShadow: () => false,
  };
});
vi.mock('../../src/services/asr/fluid-speech', () => ({
  isFluidSpeechConfigured: () => mocks.fluidConfigured,
  transcribeWithFluidSpeech: vi.fn(),
}));
vi.mock('../../src/services/asr/fluid-fallback', () => ({
  transcribeWithFluidFallback: mocks.fallback,
}));
vi.mock('../../src/services/asr/transcript-follow-up', () => ({
  readStoredAudio: mocks.readAudio,
  retimeStoredTranscript: mocks.retime,
  refreshAfterTranscriptChange: mocks.refresh,
}));
vi.mock('../../src/module/api/ai/utils', async () => {
  const actual = await vi.importActual<
    typeof import('../../src/module/api/ai/utils')
  >('../../src/module/api/ai/utils');
  return {
    ...actual,
    processFile: async () => ({
      inlineData: {mimeType: 'audio/webm', data: 'YXVkaW8='},
    }),
  };
});

import File from '../../src/module/database/model/file';
import {transcribeAudio} from '../../src/module/api/ai/service';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestDatabase,
} from '../helpers/database';
import {createUserFixture} from '../helpers/factories';

const dictation = {
  kind: 'recording' as const,
  file: {buffer: Buffer.from([1, 2])} as Express.Multer.File,
  mimeType: 'audio/m4a',
  cleanup: true,
};

async function storedRecording(ownerId: string) {
  return File.create({
    user: ownerId,
    name: 'note.webm',
    type: 'audio/webm',
    size: 1024,
    url: 'https://provider.invalid/note.webm',
    provider: 's3',
  });
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20));

describe('transcribeAudio with the speech server', () => {
  beforeAll(connectTestDatabase);
  afterEach(async () => {
    vi.clearAllMocks();
    mocks.fluidConfigured = true;
    await clearTestDatabase();
  });
  afterAll(closeTestDatabase);

  it('hears dictation on the speech server first, with names', async () => {
    mocks.fallback.mockResolvedValue({full_text: 'Remind me tomorrow.'});

    const result = await transcribeAudio(dictation, undefined);

    expect(result.data).toEqual({full_text: 'Remind me tomorrow.'});
    expect(mocks.router).not.toHaveBeenCalled();
    expect(mocks.fallback).toHaveBeenCalledWith(
      expect.objectContaining({
        audio: dictation.file.buffer,
        mimeType: 'audio/m4a',
        textOnly: true,
        cleanup: true,
        vocabulary: expect.any(Array),
      }),
    );
  });

  it('uses Gemini when the speech server fails, without asking it twice', async () => {
    mocks.fallback.mockRejectedValue(new Error('Speech server failed (503)'));
    mocks.router.mockResolvedValue({
      data: {full_text: 'Remind me tomorrow.'},
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      usedFallback: false,
    });

    const result = await transcribeAudio(dictation, undefined);

    expect(result.data).toEqual({full_text: 'Remind me tomorrow.'});
    expect(mocks.fallback).toHaveBeenCalledTimes(1);
  });

  it('uses Gemini when the speech server hears nothing', async () => {
    mocks.fallback.mockResolvedValue({full_text: ''});
    mocks.router.mockResolvedValue({
      data: {full_text: 'Quiet words.'},
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      usedFallback: false,
    });

    const result = await transcribeAudio(dictation, undefined);

    expect(result.data).toEqual({full_text: 'Quiet words.'});
  });

  it('gives up when both the speech server and Gemini fail', async () => {
    mocks.fallback.mockRejectedValue(new Error('Speech server failed (503)'));
    mocks.router.mockRejectedValue(new Error('503 high demand'));
    await expect(transcribeAudio(dictation, undefined)).rejects.toThrow('503');
    expect(mocks.fallback).toHaveBeenCalledTimes(1);
  });

  it('a plain recording still tries Gemini first', async () => {
    mocks.router.mockRejectedValue(new Error('503 high demand'));
    mocks.fallback.mockResolvedValue({full_text: 'Remind me tomorrow.'});

    const result = await transcribeAudio(
      {...dictation, cleanup: false},
      undefined,
    );

    expect(result.data).toEqual({full_text: 'Remind me tomorrow.'});
    expect(mocks.router).toHaveBeenCalledTimes(1);
    expect(mocks.fallback).toHaveBeenCalledTimes(1);
  });

  it('passes the error on when the speech server is not set up', async () => {
    mocks.fluidConfigured = false;
    mocks.router.mockRejectedValue(new Error('503 high demand'));
    await expect(transcribeAudio(dictation, undefined)).rejects.toThrow('503');
    expect(mocks.fallback).not.toHaveBeenCalled();
  });

  it('saves a speech-server transcript for a stored recording and refreshes', async () => {
    const owner = await createUserFixture();
    const file = await storedRecording(owner.id);
    const data = {
      full_text: 'We went to the lake.',
      segments: [{start: 0, end: 2, text: 'We went to the lake.'}],
      source: 'fluid',
    };
    mocks.router.mockRejectedValue(new Error('quota'));
    mocks.fallback.mockResolvedValue(data);

    await transcribeAudio({kind: 'stored', fileId: file.id}, owner.id);
    await settle();

    expect(mocks.fallback).toHaveBeenCalledWith(
      expect.objectContaining({textOnly: false, userId: owner.id}),
    );
    const saved = await File.findById(file.id).lean();
    expect(saved?.transcription).toMatchObject(data);
    expect(mocks.retime).not.toHaveBeenCalled();
    expect(mocks.refresh).toHaveBeenCalledWith({
      userId: owner.id,
      fileId: file.id,
    });
  });

  it('re-times a Gemini transcript of a stored recording', async () => {
    const owner = await createUserFixture();
    const file = await storedRecording(owner.id);
    mocks.router.mockResolvedValue({
      data: {full_text: 'Hi.', segments: [{start: 0, end: 1, text: 'Hi.'}]},
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
      usedFallback: false,
    });

    await transcribeAudio({kind: 'stored', fileId: file.id}, owner.id);
    await settle();

    expect(mocks.fallback).not.toHaveBeenCalled();
    expect(mocks.retime).toHaveBeenCalledWith(file.id);
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it('does not keep an empty transcript, so the next view tries again', async () => {
    const owner = await createUserFixture();
    const file = await storedRecording(owner.id);
    await File.updateOne(
      {_id: file.id},
      {transcription: {full_text: '', segments: []}},
    );
    mocks.router.mockResolvedValue({
      data: {full_text: '', segments: []},
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
      usedFallback: false,
    });

    await transcribeAudio({kind: 'stored', fileId: file.id}, owner.id);
    await settle();

    expect(mocks.router).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).not.toHaveBeenCalled();
    mocks.router.mockResolvedValue({
      data: {full_text: 'Hi.', segments: [{start: 0, end: 1, text: 'Hi.'}]},
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
      usedFallback: false,
    });
    const second = await transcribeAudio(
      {kind: 'stored', fileId: file.id},
      owner.id,
    );
    expect(second.data).toMatchObject({full_text: 'Hi.'});
    expect(mocks.router).toHaveBeenCalledTimes(2);
  });

  it('times a saved text-only transcript in the background', async () => {
    const owner = await createUserFixture();
    const file = await storedRecording(owner.id);
    await File.updateOne(
      {_id: file.id},
      {transcription: {full_text: 'We went to the lake.'}},
    );

    const result = await transcribeAudio(
      {kind: 'stored', fileId: file.id},
      owner.id,
    );
    await settle();

    expect(result.data).toMatchObject({full_text: 'We went to the lake.'});
    expect(mocks.router).not.toHaveBeenCalled();
    expect(mocks.retime).toHaveBeenCalledWith(file.id);
  });
});

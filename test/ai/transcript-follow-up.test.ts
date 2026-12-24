import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  search: vi.fn(async () => undefined),
  forget: vi.fn(async () => undefined),
  fluid: vi.fn(),
}));
vi.mock('../../src/services/queues/memory-search', () => ({
  queueMemorySearch: mocks.search,
}));
vi.mock('../../src/services/user-context-cache', () => ({
  forgetUserContext: mocks.forget,
}));
vi.mock('../../src/services/asr/fluid-speech', () => ({
  isFluidSpeechConfigured: () => true,
  transcribeWithFluidSpeech: mocks.fluid,
}));
vi.mock('../../src/services/storage', () => ({
  getFile: async () => ({
    Body: (async function* () {
      yield new Uint8Array([1, 2, 3]);
    })(),
  }),
}));

import File from '../../src/module/database/model/file';
import Memory from '../../src/module/database/model/memory';
import {
  refreshAfterTranscriptChange,
  retimeStoredTranscript,
} from '../../src/services/asr/transcript-follow-up';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestDatabase,
} from '../helpers/database';
import {createUserFixture} from '../helpers/factories';

const timed = (start: number, text: string) =>
  text.split(' ').map((word, i) => ({
    text: word,
    start: start + i * 0.5,
    end: start + i * 0.5 + 0.4,
  }));

async function recording(ownerId: string, segments: object[]) {
  return File.create({
    user: ownerId,
    name: 'note.webm',
    type: 'audio/webm',
    size: 1024,
    url: 'https://provider.invalid/note.webm',
    provider: 's3',
    transcription: {
      full_text: 'We went to the lake. It was cold.',
      segments,
    },
  });
}

describe('transcript follow-up', () => {
  beforeAll(connectTestDatabase);
  afterEach(async () => {
    vi.clearAllMocks();
    await clearTestDatabase();
  });
  afterAll(closeTestDatabase);

  it('re-indexes the stories holding the recording and forgets the cached context', async () => {
    const owner = await createUserFixture();
    const file = await recording(owner.id, []);
    const story = await Memory.create({
      user: owner.id,
      title: 'The lake',
      body: 'A cold day.',
      type: 'story',
      status: 'save',
      attachments: [file.id],
    });
    const before = (await Memory.findById(story.id).lean())!.updated_at;
    await new Promise(resolve => setTimeout(resolve, 5));

    await refreshAfterTranscriptChange({userId: owner.id, fileId: file.id});

    expect(mocks.search).toHaveBeenCalledWith(owner.id, story.id);
    expect(mocks.forget).toHaveBeenCalledWith(owner.id);
    const after = (await Memory.findById(story.id).lean())!.updated_at;
    expect(new Date(after!).getTime()).toBeGreaterThan(
      new Date(before!).getTime(),
    );
  });

  it("does not touch another member's stories", async () => {
    const owner = await createUserFixture();
    const stranger = await createUserFixture();
    const file = await recording(owner.id, []);
    await Memory.create({
      user: stranger.id,
      title: 'Not theirs',
      body: 'x',
      type: 'story',
      status: 'save',
      attachments: [file.id],
    });
    await refreshAfterTranscriptChange({userId: owner.id, fileId: file.id});
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.forget).toHaveBeenCalledWith(owner.id);
  });

  it('re-times a saved recording from the speech server words', async () => {
    const owner = await createUserFixture();
    const file = await recording(owner.id, [
      {start: 0, end: 1, text: 'We went to the lake.'},
      {start: 1, end: 2, text: 'It was cold.'},
    ]);
    mocks.fluid.mockResolvedValue([
      ...timed(2, 'We went to the lake.'),
      ...timed(9, 'It was cold.'),
    ]);

    await retimeStoredTranscript(file.id);

    const saved = (await File.findById(file.id).lean())!.transcription!;
    expect(saved.timing).toBe('fluid');
    expect(saved.full_text).toBe('We went to the lake. It was cold.');
    expect(saved.segments?.map(s => [s.start, s.text])).toEqual([
      [2, 'We went to the lake.'],
      [9, 'It was cold.'],
    ]);
  });

  it('leaves call transcripts alone', async () => {
    const owner = await createUserFixture();
    const file = await recording(owner.id, [
      {start: 0, end: 1, speaker: 'user', text: 'We went to the lake.'},
    ]);
    await retimeStoredTranscript(file.id);
    expect(mocks.fluid).not.toHaveBeenCalled();
  });

  it('gives a text-only transcript timed lines', async () => {
    const owner = await createUserFixture();
    const file = await recording(owner.id, []);
    mocks.fluid.mockResolvedValue([
      ...timed(2, 'We went to the lake.'),
      ...timed(9, 'It was cold.'),
    ]);

    await retimeStoredTranscript(file.id);

    const saved = (await File.findById(file.id).lean())!.transcription!;
    expect(saved.segments?.map(s => [s.start, s.text])).toEqual([
      [2, 'We went to the lake. It was cold.'],
    ]);
    expect(saved.timing).toBe('fluid');
  });

  it('remembers when the words did not match, so it is not retried', async () => {
    const owner = await createUserFixture();
    const file = await recording(owner.id, []);
    mocks.fluid.mockResolvedValue(timed(0, 'nothing alike at all'));

    await retimeStoredTranscript(file.id);
    await retimeStoredTranscript(file.id);

    const saved = (await File.findById(file.id).lean())!.transcription!;
    expect(saved.timing).toBe('unmatched');
    expect(saved.segments ?? []).toEqual([]);
    expect(mocks.fluid).toHaveBeenCalledTimes(1);
  });
});

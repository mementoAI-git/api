import {Types} from 'mongoose';
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import File from '../../src/module/database/model/file';
import {
  memoryHasVoiceRecording,
  readStoredAudioTranscript,
  transcribeMemoryAudio,
} from '../../src/services/memory-audio-transcripts';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestDatabase,
} from '../helpers/database';

const userId = new Types.ObjectId().toString();

async function createFile(type: string, user = userId) {
  const file = await File.create({
    name: `file-${new Types.ObjectId()}`,
    type,
    size: 10,
    user,
    provider: 's3',
  });
  return file.id as string;
}

describe('memory audio transcripts', () => {
  beforeAll(connectTestDatabase);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  it('transcribes recordings and ignores other attachments', async () => {
    const voice = await createFile('audio/mp4');
    const webm = await createFile('video/webm');
    const photo = await createFile('image/png');
    const transcribe = vi.fn(async ({fileId}: {fileId: string}) => ({
      data: {full_text: fileId === voice ? ' Hello there. ' : 'Second clip.'},
    }));
    const result = await transcribeMemoryAudio(
      userId,
      [voice, webm, photo],
      transcribe,
    );
    expect(transcribe).toHaveBeenCalledTimes(2);
    expect(result.recordings).toBe(2);
    expect(result.text).toContain('Hello there.');
    expect(result.text).toContain('Second clip.');
  });

  it("never touches another member's file", async () => {
    const theirs = await createFile(
      'audio/mp4',
      new Types.ObjectId().toString(),
    );
    const transcribe = vi.fn();
    const result = await transcribeMemoryAudio(userId, [theirs], transcribe);
    expect(transcribe).not.toHaveBeenCalled();
    expect(result).toEqual({text: '', recordings: 0});
  });

  it('still reports the recording when transcription fails', async () => {
    const voice = await createFile('audio/webm');
    const transcribe = vi.fn().mockRejectedValue(new Error('AI down'));
    await expect(
      transcribeMemoryAudio(userId, [voice], transcribe),
    ).resolves.toEqual({text: '', recordings: 1});
  });

  it('accepts populated attachments and detects recordings', async () => {
    const voice = await createFile('audio/mp4');
    const photo = await createFile('image/png');
    expect(await memoryHasVoiceRecording(userId, [{_id: voice}])).toBe(true);
    expect(await memoryHasVoiceRecording(userId, [photo])).toBe(false);
    expect(await memoryHasVoiceRecording(userId, [])).toBe(false);
  });
});

describe('readStoredAudioTranscript', () => {
  beforeAll(connectTestDatabase);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  async function createTranscribedFile(
    transcript: string,
    type = 'audio/mp4',
    user = userId,
  ) {
    const file = await File.create({
      name: `file-${new Types.ObjectId()}`,
      type,
      size: 10,
      user,
      provider: 's3',
      transcription: {full_text: transcript, segments: []},
    });
    return file.id as string;
  }

  it('returns the stored transcript text for an audio file', async () => {
    const fileId = await createTranscribedFile(
      'I went for a walk in the park.',
    );
    const result = await readStoredAudioTranscript(userId, [fileId]);
    expect(result).toBe('I went for a walk in the park.');
  });

  it('returns empty string when no audio attachments are present', async () => {
    expect(await readStoredAudioTranscript(userId, [])).toBe('');
  });

  it('returns empty string for an audio file that has not been transcribed', async () => {
    const fileId = await createFile('audio/mp4');
    expect(await readStoredAudioTranscript(userId, [fileId])).toBe('');
  });

  it('ignores image and video attachments', async () => {
    const photo = await createFile('image/png');
    const doc = await createFile('application/pdf');
    expect(await readStoredAudioTranscript(userId, [photo, doc])).toBe('');
  });

  it("never reads another member's transcript", async () => {
    const theirs = await createTranscribedFile(
      'Secret.',
      'audio/mp4',
      new Types.ObjectId().toString(),
    );
    expect(await readStoredAudioTranscript(userId, [theirs])).toBe('');
  });

  it('truncates to maxChars', async () => {
    const fileId = await createTranscribedFile('a'.repeat(2000));
    const result = await readStoredAudioTranscript(userId, [fileId], {
      maxChars: 10,
    });
    expect(result).toHaveLength(11); // 10 chars + '…'
    expect(result).toMatch(/^a{10}…$/);
  });

  it('joins transcripts from multiple audio files', async () => {
    const first = await createTranscribedFile('First clip.');
    const second = await createTranscribedFile('Second clip.');
    const result = await readStoredAudioTranscript(userId, [first, second]);
    expect(result).toContain('First clip.');
    expect(result).toContain('Second clip.');
  });
});

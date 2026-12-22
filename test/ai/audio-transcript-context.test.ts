/**
 * Tests that the AI's context (memory summaries, search, read_story) correctly
 * surfaces audio transcript content so the digital mind can discuss voice call
 * recordings and uploaded audio stories.
 *
 * Root cause: transcripts of audio recordings (Overview recorder, uploaded audio,
 * voice calls) live on the File document as `transcription.full_text`. Before
 * this fix, none of the AI context paths read that field, so audio-only stories
 * always appeared as "[No text content available]" to the model.
 */
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import {Types} from 'mongoose';
import Memory from '../../src/module/database/model/memory';
import File from '../../src/module/database/model/file';
import {
  buildMemoriesContext,
  getMemorySummaries,
} from '../../src/module/api/ai/memory-context';
import {searchMemoriesForVoice} from '../../src/module/api/ai/voice/memory-search';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestDatabase,
} from '../helpers/database';
import {createUserFixture} from '../helpers/factories';

vi.mock('../../src/services/embeddings/long-term', () => ({
  getLongTermContext: vi.fn().mockResolvedValue(''),
  getLongTermRecall: vi.fn().mockResolvedValue({text: '', memories: []}),
}));

async function createAudioFile(
  userId: string,
  transcript: string,
  type = 'audio/mp4',
) {
  const file = await File.create({
    name: `rec-${new Types.ObjectId()}`,
    type,
    size: 100,
    user: userId,
    provider: 's3',
    transcription: {full_text: transcript, segments: []},
  });
  return String(file._id);
}

describe('audio transcript in memory context (upfront summaries)', () => {
  beforeAll(connectTestDatabase);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  it('includes the File transcript for an audio quick-capture with no body', async () => {
    const user = await createUserFixture();
    const fileId = await createAudioFile(
      user.id,
      'I went for a morning walk by the river.',
    );
    await Memory.create({
      user: user.id,
      type: 'story',
      status: 'save',
      title: 'Morning walk by the river',
      body: '<p></p>',
      capture_source: 'quick',
      attachments: [fileId],
    });

    const entries = await getMemorySummaries(user.id);
    expect(entries).toHaveLength(1);
    expect(entries[0].summary).toContain('morning walk by the river');
  });

  it('shows [No text] for an audio story whose file has no transcript yet', async () => {
    const user = await createUserFixture();
    const file = await File.create({
      name: `notrans-${new Types.ObjectId()}`,
      type: 'audio/mp4',
      size: 100,
      user: user.id,
      provider: 's3',
    });
    await Memory.create({
      user: user.id,
      type: 'story',
      status: 'save',
      title: 'Untranscribed',
      body: '',
      capture_source: 'quick',
      attachments: [String(file._id)],
    });

    const entries = await getMemorySummaries(user.id);
    expect(entries[0].summary).toMatch(/no text.*available/i);
  });

  it('uses the story body for voice call stories (transcript is in body)', async () => {
    const user = await createUserFixture();
    const htmlBody =
      '<p><strong>You</strong> hi memento</p><p><strong>Memento</strong> hello!</p>';
    await Memory.create({
      user: user.id,
      type: 'story',
      status: 'save',
      title: 'Chat about the weekend',
      body: htmlBody,
      capture_source: 'voice_call',
    });

    const entries = await getMemorySummaries(user.id);
    expect(entries[0].summary).toContain('hi memento');
    expect(entries[0].capture_source).toBe('voice_call');
  });

  it('labels voice call recordings and audio recordings in context output', async () => {
    const user = await createUserFixture();
    const fileId = await createAudioFile(user.id, 'Quick thought about Paris.');
    await Memory.create({
      user: user.id,
      type: 'story',
      status: 'save',
      title: 'Quick thought',
      body: '',
      capture_source: 'quick',
      attachments: [fileId],
    });
    await Memory.create({
      user: user.id,
      type: 'story',
      status: 'save',
      title: 'Morning chat',
      body: '<p><strong>You</strong> Good morning</p>',
      capture_source: 'voice_call',
    });

    const entries = await getMemorySummaries(user.id);
    const context = buildMemoriesContext(entries);
    expect(context).toContain('Audio recording "Quick thought"');
    expect(context).toContain('Voice call recording "Morning chat"');
  });

  it('does not fetch File transcripts for stories with written body text', async () => {
    const user = await createUserFixture();
    const fileId = await createAudioFile(user.id, 'Should not appear.');
    await Memory.create({
      user: user.id,
      type: 'story',
      status: 'save',
      title: 'Story with both',
      body: '<p>This is the written body.</p>',
      capture_source: 'quick',
      attachments: [fileId],
    });

    const entries = await getMemorySummaries(user.id);
    expect(entries[0].summary).toContain('written body');
    expect(entries[0].summary).not.toContain('Should not appear');
  });
});

describe('audio transcript in memory search', () => {
  beforeAll(connectTestDatabase);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  it('finds an audio recording by its transcript content', async () => {
    const user = await createUserFixture();
    const fileId = await createAudioFile(
      user.id,
      'I visited grandma in Lagos last weekend.',
    );
    await Memory.create({
      user: user.id,
      type: 'story',
      status: 'save',
      title: 'Weekend trip',
      body: '',
      capture_source: 'quick',
      attachments: [fileId],
    });

    const result = await searchMemoriesForVoice(user.id, 'grandma Lagos');
    expect(result).toContain('Weekend trip');
    expect(result).toContain('[audio recording]');
  });

  it('finds voice call stories when querying by "voice call"', async () => {
    const user = await createUserFixture();
    await Memory.create({
      user: user.id,
      type: 'story',
      status: 'save',
      title: 'Sunday morning stroll',
      body: '<p><strong>You</strong> I went walking</p>',
      capture_source: 'voice_call',
    });

    const result = await searchMemoriesForVoice(user.id, 'voice call');
    expect(result).toContain('Sunday morning stroll');
    expect(result).toContain('[voice call recording]');
  });

  it('finds voice call stories when querying about recordings', async () => {
    const user = await createUserFixture();
    await Memory.create({
      user: user.id,
      type: 'story',
      status: 'save',
      title: 'Chat with Memento about work',
      body: '<p><strong>You</strong> I got promoted</p>',
      capture_source: 'voice_call',
    });

    const result = await searchMemoriesForVoice(user.id, 'my recordings');
    expect(result).toContain('Chat with Memento about work');
  });

  it("does not return another member's audio transcript", async () => {
    const user = await createUserFixture();
    const other = await createUserFixture();
    const theirFile = await createAudioFile(
      other.id,
      'Secret conversation about Paris.',
    );
    await Memory.create({
      user: other.id,
      type: 'story',
      status: 'save',
      title: 'Their story',
      body: '',
      capture_source: 'quick',
      attachments: [String(theirFile)],
    });

    const result = await searchMemoriesForVoice(user.id, 'Paris');
    expect(result).not.toContain('Their story');
    expect(result).not.toContain('Secret conversation');
  });

  it('does not duplicate voice call stories already found by body/title search', async () => {
    const user = await createUserFixture();
    // A voice call whose title or body matches the query normally
    await Memory.create({
      user: user.id,
      type: 'story',
      status: 'save',
      title: 'Morning voice call',
      body: '<p><strong>You</strong> I went for a walk</p>',
      capture_source: 'voice_call',
    });

    const result = await searchMemoriesForVoice(user.id, 'voice call');
    // The story appears once, not twice
    const count = (result.match(/Morning voice call/g) ?? []).length;
    expect(count).toBe(1);
  });
});

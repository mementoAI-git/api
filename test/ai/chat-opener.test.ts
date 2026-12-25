vi.mock('../../src/services/redis', () => ({
  default: null,
  getRedisConnection: () => null,
  getCachedJson: async () => null,
  setCachedJson: async () => {},
  deleteCacheValue: async () => {},
}));
vi.mock('../../src/services/queues/memory-search', () => ({
  queueMemorySearch: vi.fn(async () => false),
}));
vi.mock('../../src/services/ai/critical-chat-stream', async original => ({
  ...(await original<
    typeof import('../../src/services/ai/critical-chat-stream')
  >()),
  streamCriticalChatResponse: vi.fn(async () => ({
    stream: (async function* () {
      yield {text: 'I found a few threads.'};
    })(),
    modelLabel: 'test',
    recordUserMessageInDb: true,
  })),
}));
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import request from 'supertest';
import Memory from '../../src/module/database/model/memory';
import Message from '../../src/module/database/model/message';
import Prompt from '../../src/module/database/model/prompt';
import {
  buildFieldOpener,
  buildStoryOpener,
  OPENER_TURN,
} from '../../src/module/api/ai/opener';
import {
  handleStreaming,
  prompt as sendChatPrompt,
} from '../../src/module/api/ai/service';
import {streamCriticalChatResponse} from '../../src/services/ai/critical-chat-stream';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestDatabase,
} from '../helpers/database';
import {createUserFixture, issueLegacyAccessToken} from '../helpers/factories';
import {createTestApp} from '../helpers/app';

describe('Memento opens the chat', () => {
  beforeAll(connectTestDatabase);
  afterEach(async () => {
    vi.mocked(streamCriticalChatResponse).mockClear();
    await clearTestDatabase();
  });
  afterAll(closeTestDatabase);

  it('briefs a field with its memories and unanswered topic questions', async () => {
    const user = await createUserFixture();
    await Memory.create({
      user: user.id,
      type: 'story',
      status: 'save',
      title: 'Summer at Grandma Ada’s farm',
      body: '<p>We picked plums every morning.</p>',
      dimensions: ['memories_experiences'],
    });
    await Memory.create({
      user: user.id,
      type: 'story',
      status: 'draft',
      title: 'Unsaved draft',
      dimensions: ['memories_experiences'],
    });
    await Prompt.create({
      title: 'What adventure would you take again?',
      category: 'stories-adventures',
      source: 'starter',
    });
    await Prompt.create({
      title: 'What is your favourite song?',
      category: 'things-i-love',
      source: 'starter',
    });

    const brief = await buildFieldOpener(user.id, 'memories_experiences');

    expect(brief).toContain('Summer at Grandma Ada’s farm');
    expect(brief).toContain('We picked plums every morning.');
    expect(brief).not.toContain('Unsaved draft');
    expect(brief).toContain('What adventure would you take again?');
    expect(brief).not.toContain('favourite song');
    expect(brief).toContain('offer 2 to 4 specific threads');
    expect(brief).toContain('little saved here yet');
  });

  it('briefs a story the host owns, and refuses anyone else’s', async () => {
    const user = await createUserFixture();
    const other = await createUserFixture();
    const story = await Memory.create({
      user: user.id,
      type: 'story',
      status: 'save',
      title: 'The night the power went out',
      body: '<p>We told stories by candlelight.</p>',
    });

    const brief = await buildStoryOpener(user.id, story.id);
    expect(brief).toContain('The night the power went out');
    expect(brief).toContain('what stood out to you in this story');
    await expect(buildStoryOpener(other.id, story.id)).rejects.toThrow();
  });

  it('speaks first without saving or sending a host message', async () => {
    const user = await createUserFixture();
    const chat = await Memory.create({
      user: user.id,
      type: 'conversation',
      status: 'save',
    });

    const result = await sendChatPrompt(
      {
        memory: chat.id,
        text: '',
        opener: {kind: 'field', field: 'heritage_roots'},
      },
      user.id,
    );
    const call = vi.mocked(streamCriticalChatResponse).mock.calls.at(-1)?.[0];
    expect(call?.latestUserText).toBe(OPENER_TURN);
    expect(call?.systemInstruction).toContain('OPENING THIS CONVERSATION');
    expect(result.userText).toBe('');
    expect(await result.userMessageSaved).toBe(true);

    const res = {write: () => true, end: () => undefined};
    await handleStreaming(
      user.id,
      chat.id,
      result.stream,
      res as never,
      result.modelLabel,
      {...result, opened: result.opened},
    );
    const saved = await Message.find({memory: chat.id}).lean();
    expect(saved.map(m => [m.role, m.text])).toEqual([
      ['ai', 'I found a few threads.'],
    ]);
    expect((await Memory.findById(chat.id))?.message_count).toBe(1);
  });

  it('accepts an opener without text and rejects a bad one', async () => {
    const user = await createUserFixture();
    const chat = await Memory.create({
      user: user.id,
      type: 'conversation',
      status: 'save',
    });
    const send = (body: object) =>
      request(createTestApp())
        .post('/ai/prompt')
        .set('Authorization', `Bearer ${issueLegacyAccessToken(user)}`)
        .send({memory: chat.id, ...body});

    expect((await send({opener: {kind: 'field', field: 'nope'}})).status).toBe(
      400,
    );
    expect((await send({opener: {kind: 'story', story: 'x'}})).status).toBe(
      400,
    );
    expect((await send({})).status).toBe(400);
    const ok = await send({opener: {kind: 'field', field: 'work_purpose'}});
    expect(ok.status).toBe(200);
    expect(ok.text).toContain('I found a few threads.');
  });
});

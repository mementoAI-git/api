import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';

// No Redis in tests: caches and queues are skipped.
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
// The cards route generates an AI question; the tool only needs its rows and
// the reflection conversation it opens.
vi.mock('../../src/module/api/prompt/service', () => ({
  getPrompts: vi.fn(),
  openReflectionConversation: vi.fn(),
}));

import ActivePrompt from '../../src/module/database/model/active-prompt';
import Memory from '../../src/module/database/model/memory';
import Message from '../../src/module/database/model/message';
import * as prompts from '../../src/module/api/prompt/service';
import {SERVER_TOOL_NAMES} from '../../src/module/api/ai/voice/server-tool-declarations';
import {runVoiceServerTool} from '../../src/module/api/ai/voice/server-tools';
import {
  pickCard,
  reflectionDay,
} from '../../src/module/api/ai/voice/reflection-reply';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestDatabase,
} from '../helpers/database';
import {createUserFixture} from '../helpers/factories';

const STATIC_ID = '64b7f0c2a1b2c3d4e5f60711';
const DAY = '2026-12-03';

function cards(day = DAY) {
  return {
    data: [
      {
        slot_kind: 'ai',
        ai_prompt_text: 'What did you find today that surprised you?',
        reflection_day_key: day,
        answered: false,
        display_label: 'Just for you',
      },
      {
        slot_kind: 'static',
        prompt: {_id: STATIC_ID, title: 'Who taught you to cook?'},
        reflection_day_key: day,
        answered: false,
      },
    ],
  };
}

/** Opens (creates) the reflection the way the prompt service does: a draft conversation. */
function opensDrafts(userId: string) {
  vi.mocked(prompts.openReflectionConversation).mockImplementation(
    async (_user, input) => {
      const data = await Memory.create({
        user: userId,
        type: 'conversation',
        status: 'draft',
        visibility: 'private',
        title: input.prompt_text || 'Who taught you to cook?',
        prompt_type: input.prompt_type,
        reflection_day_key: input.reflection_day_key,
      });
      return {message: 'Reflection ready', data} as never;
    },
  );
}

describe('reply_to_reflection', () => {
  beforeAll(connectTestDatabase);
  afterEach(async () => {
    vi.clearAllMocks();
    await clearTestDatabase();
  });
  afterAll(closeTestDatabase);

  it('is a voice server tool', () => {
    expect(SERVER_TOOL_NAMES).toContain('reply_to_reflection');
  });

  it("saves the host's words as their reply and publishes the reflection", async () => {
    const user = await createUserFixture();
    vi.mocked(prompts.getPrompts).mockResolvedValue(cards() as never);
    opensDrafts(user.id);

    const outcome = await runVoiceServerTool(user.id, 'reply_to_reflection', {
      text: "I found my grandfather's old pocket watch in the barn.",
    });

    expect(prompts.openReflectionConversation).toHaveBeenCalledWith(user.id, {
      prompt_type: 'ai-generated',
      prompt_text: 'What did you find today that surprised you?',
      reflection_day_key: DAY,
    });
    const memory = await Memory.findOne({user: user.id}).lean();
    expect(memory?.status).toBe('save');
    expect(memory?.message_count).toBe(1);
    const messages = await Message.find({memory: memory?._id}).lean();
    expect(messages).toMatchObject([
      {
        role: 'user',
        is_voice: true,
        text: "I found my grandfather's old pocket watch in the barn.",
      },
    ]);
    expect(outcome.result).toContain(
      'reply to the reflection "What did you find today that surprised you?"',
    );
    expect(outcome.result).toContain('this was the first');
    expect(outcome.effects).toEqual([{type: 'refresh', what: 'memories'}]);
    expect(outcome.actionId).toBeDefined();
  });

  it('picks the card the host named', async () => {
    const user = await createUserFixture();
    vi.mocked(prompts.getPrompts).mockResolvedValue(cards() as never);
    opensDrafts(user.id);

    const outcome = await runVoiceServerTool(user.id, 'reply_to_reflection', {
      text: 'My grandmother, in her kitchen in Enugu.',
      card: 'the cooking one',
    });

    expect(prompts.openReflectionConversation).toHaveBeenCalledWith(user.id, {
      prompt_type: 'static',
      prompt_id: STATIC_ID,
      reflection_day_key: DAY,
    });
    expect(outcome.result).not.toContain('this was the first');
  });

  it('saves nothing and lists the cards when none matches', async () => {
    const user = await createUserFixture();
    vi.mocked(prompts.getPrompts).mockResolvedValue(cards() as never);

    const outcome = await runVoiceServerTool(user.id, 'reply_to_reflection', {
      text: 'Something',
      card: 'holidays abroad',
    });

    expect(outcome.result).toContain('Nothing was saved');
    expect(outcome.result).toContain('"Who taught you to cook?"');
    expect(prompts.openReflectionConversation).not.toHaveBeenCalled();
    expect(await Message.countDocuments()).toBe(0);
  });

  it('asks for the words when there are none', async () => {
    const user = await createUserFixture();
    const outcome = await runVoiceServerTool(user.id, 'reply_to_reflection', {
      text: '  ',
    });
    expect(outcome.result).toContain('nothing to reply with');
    expect(prompts.getPrompts).not.toHaveBeenCalled();
  });

  it('undo takes the reply out and puts the reflection back to draft', async () => {
    const user = await createUserFixture();
    vi.mocked(prompts.getPrompts).mockResolvedValue(cards() as never);
    opensDrafts(user.id);
    await runVoiceServerTool(user.id, 'reply_to_reflection', {
      text: 'A watch.',
    });

    const undone = await runVoiceServerTool(user.id, 'undo_last_action', {});

    expect(undone.result).toContain('Undone');
    expect(await Message.countDocuments()).toBe(0);
    const memory = await Memory.findOne({user: user.id}).lean();
    expect(memory?.status).toBe('draft');
    expect(memory?.message_count).toBe(0);
  });

  it('undo leaves an already published reflection published', async () => {
    const user = await createUserFixture();
    vi.mocked(prompts.getPrompts).mockResolvedValue(cards() as never);
    const existing = await Memory.create({
      user: user.id,
      type: 'conversation',
      status: 'save',
      title: 'What did you find today that surprised you?',
      message_count: 2,
    });
    vi.mocked(prompts.openReflectionConversation).mockResolvedValue({
      message: 'Reflection ready',
      data: existing,
    } as never);
    await runVoiceServerTool(user.id, 'reply_to_reflection', {text: 'More.'});

    await runVoiceServerTool(user.id, 'undo_last_action', {});

    const memory = await Memory.findById(existing._id).lean();
    expect(memory?.status).toBe('save');
    expect(memory?.message_count).toBe(2);
  });
});

describe('reflectionDay', () => {
  beforeAll(connectTestDatabase);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  const now = Date.parse('2026-12-03T23:30:00Z');

  it('uses the day the app last asked for when it is within a day', async () => {
    const user = await createUserFixture();
    await ActivePrompt.create({
      user: user.id,
      prompt: STATIC_ID,
      day_key: '2026-12-04',
    });
    expect(await reflectionDay(user.id, now)).toBe('2026-12-04');
  });

  it('falls back to today in UTC when the app has not asked lately', async () => {
    const user = await createUserFixture();
    await ActivePrompt.create({
      user: user.id,
      prompt: STATIC_ID,
      day_key: '2026-11-20',
    });
    expect(await reflectionDay(user.id, now)).toBe('2026-12-03');
    const other = await createUserFixture();
    expect(await reflectionDay(other.id, now)).toBe('2026-12-03');
  });
});

describe('pickCard', () => {
  const list = [
    {question: 'What did you find today that surprised you?'},
    {question: 'Who taught you to cook?'},
  ];

  it('matches on shared words, ignoring short ones', () => {
    expect(pickCard(list, 'cook')).toBe(list[1]);
    expect(pickCard(list, 'the one about what surprised me')).toBe(list[0]);
    expect(pickCard(list, 'to a')).toBeUndefined();
  });
});

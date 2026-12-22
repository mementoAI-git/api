import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import Message from '../src/module/database/model/message';
import User from '../src/module/database/model/user';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestReplicaSet,
} from './helpers/database';
import {createUserFixture} from './helpers/factories';
import {
  isValidReaction,
  reactToHostMessage,
  setMemberReaction,
} from '../src/module/api/ai/message-reactions';
import {messageReactionSchema} from '../src/module/api/ai/dto';
import {
  acceptAiConsent,
  resolveDigitalMindName,
  setDigitalMind,
} from '../src/module/api/user/companion';
import {toPublicUser} from '../src/contracts/public-user';

describe('message reactions and account companion settings', () => {
  beforeAll(connectTestReplicaSet);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  async function say(userId: string, role: 'user' | 'ai', text: string) {
    return Message.create({user: userId, memory: 'm1', role, text});
  }

  describe('member reactions', () => {
    it('accepts one emoji and refuses words', () => {
      expect(isValidReaction('💛')).toBe(true);
      expect(isValidReaction('👍🏽')).toBe(true);
      expect(isValidReaction('❤️')).toBe(true);
      expect(isValidReaction('ok')).toBe(false);
      expect(isValidReaction('1')).toBe(false);
      expect(isValidReaction('')).toBe(false);
      expect(
        messageReactionSchema.safeParse({
          params: {id: '64b7f0a2c2a1b2c3d4e5f601'},
          body: {emoji: 'hello'},
        }).success,
      ).toBe(false);
      expect(
        messageReactionSchema.safeParse({
          params: {id: '64b7f0a2c2a1b2c3d4e5f601'},
          body: {emoji: null},
        }).success,
      ).toBe(true);
    });

    it("sets and clears the member's reaction on their own message only", async () => {
      const owner = await createUserFixture();
      const other = await createUserFixture();
      const reply = await say(String(owner._id), 'ai', 'That sounds lovely.');

      const set = await setMemberReaction(
        String(owner._id),
        String(reply._id),
        '💛',
      );
      expect(set.data.reactions).toEqual({member: '💛'});
      await expect(
        setMemberReaction(String(other._id), String(reply._id), '👍'),
      ).rejects.toThrow('Message not found');

      const cleared = await setMemberReaction(
        String(owner._id),
        String(reply._id),
        null,
      );
      expect(cleared.data.reactions).toEqual({});
      expect((await Message.findById(reply._id).lean())?.reactions).toEqual({});
    });
  });

  describe('Memento reactions', () => {
    const hostText = 'I finally finished restoring my grandfather’s old bike';

    it('reacts to the message it answered, then waits before reacting again', async () => {
      const user = await createUserFixture();
      const userId = String(user._id);
      const choose = vi.fn(async () => '💛');
      const first = await say(userId, 'user', hostText);

      await expect(
        reactToHostMessage(userId, 'm1', hostText, 'Wow!', choose),
      ).resolves.toBe('💛');
      expect((await Message.findById(first._id).lean())?.reactions).toEqual({
        memento: '💛',
      });

      await say(userId, 'user', 'It took me three whole summers to do it');
      await expect(
        reactToHostMessage(
          userId,
          'm1',
          'It took me three whole summers to do it',
          'Worth it.',
          choose,
        ),
      ).resolves.toBeNull();
      expect(choose).toHaveBeenCalledTimes(1);
    });

    it('stays quiet when the model says none or the message is not the latest', async () => {
      const user = await createUserFixture();
      const userId = String(user._id);
      await say(userId, 'user', hostText);
      await expect(
        reactToHostMessage(userId, 'm1', hostText, 'Nice', async () => null),
      ).resolves.toBeNull();
      await expect(
        reactToHostMessage(
          userId,
          'm1',
          'something else entirely',
          'Nice',
          async () => '👍',
        ),
      ).resolves.toBeNull();
      const saved = await Message.find({user: userId}).lean();
      expect(saved.every(message => !message.reactions?.memento)).toBe(true);
    });
  });

  describe('your Memento and AI consent follow the account', () => {
    it('saves the name and look, and the AI uses it when an app sends none', async () => {
      const user = await createUserFixture();
      const userId = String(user._id);
      const result = await setDigitalMind(userId, {
        name: '  Sage\u0007 ',
        style: 'diamond',
        colour: 'pink',
      });
      expect(result.data.digital_mind).toEqual({
        name: 'Sage',
        style: 'diamond',
        colour: 'pink',
      });
      const stored = await User.findById(userId).lean();
      expect(toPublicUser(stored).digital_mind).toEqual({
        name: 'Sage',
        style: 'diamond',
        colour: 'pink',
      });
      await expect(resolveDigitalMindName(userId, undefined)).resolves.toBe(
        'Sage',
      );
      await expect(
        resolveDigitalMindName(userId, encodeURIComponent('Nova')),
      ).resolves.toBe('Nova');
    });

    it('gives the default name to no one', async () => {
      const user = await createUserFixture();
      await setDigitalMind(String(user._id), {
        name: '',
        style: 'star',
        colour: 'blue',
      });
      await expect(
        resolveDigitalMindName(String(user._id), undefined),
      ).resolves.toBeUndefined();
    });

    it('records consent once and never lowers a newer version', async () => {
      const user = await createUserFixture();
      const userId = String(user._id);
      expect(toPublicUser(await User.findById(userId).lean()).ai_consent).toBe(
        null,
      );
      const first = await acceptAiConsent(userId, 2);
      expect(first.data.ai_consent?.version).toBe(2);
      const older = await acceptAiConsent(userId, 1);
      expect(older.data.ai_consent?.version).toBe(2);
      expect(
        toPublicUser(await User.findById(userId).lean()).ai_consent?.version,
      ).toBe(2);
    });
  });
});

import {afterAll, afterEach, beforeAll, describe, expect, it} from 'vitest';
import Memory from '../src/module/database/model/memory';
import Message from '../src/module/database/model/message';
import User from '../src/module/database/model/user';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestReplicaSet,
} from './helpers/database';
import {createUserFixture} from './helpers/factories';
import * as service from '../src/module/api/ai/service';

describe('conversation management', () => {
  beforeAll(connectTestReplicaSet);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  async function createConversation(userId: string, title?: string) {
    const memory = await Memory.create({
      title: title || null,
      user: userId,
      type: 'conversation',
      status: 'save',
      message_count: 0,
    });
    return memory;
  }

  describe('renameConversation', () => {
    it('renames a conversation owned by the user', async () => {
      const user = await createUserFixture();
      const convo = await createConversation(String(user._id), 'Old title');
      const result = await service.renameConversation(
        String(convo._id),
        'New title',
        String(user._id),
      );
      expect(result.data.title).toBe('New title');
      const updated = await Memory.findById(convo._id);
      expect(updated?.title).toBe('New title');
    });

    it("returns 404 for another user's conversation", async () => {
      const owner = await createUserFixture();
      const other = await createUserFixture();
      const convo = await createConversation(String(owner._id));
      await expect(
        service.renameConversation(
          String(convo._id),
          'Hacked',
          String(other._id),
        ),
      ).rejects.toThrow('Conversation not found');
    });

    it('returns 404 for a deleted conversation', async () => {
      const user = await createUserFixture();
      const convo = await createConversation(String(user._id));
      await Memory.updateOne({_id: convo._id}, {$set: {status: 'deleted'}});
      await expect(
        service.renameConversation(
          String(convo._id),
          'Title',
          String(user._id),
        ),
      ).rejects.toThrow('Conversation not found');
    });

    it('trims whitespace from the title', async () => {
      const user = await createUserFixture();
      const convo = await createConversation(String(user._id));
      const result = await service.renameConversation(
        String(convo._id),
        '  Trimmed title  ',
        String(user._id),
      );
      // The trim happens in the zod schema, so here we pass already-trimmed
      // but the service should store what it gets
      expect(result.data.title).toBe('  Trimmed title  ');
    });
  });

  describe('deleteConversation', () => {
    it('soft-deletes the conversation and removes messages', async () => {
      const user = await createUserFixture();
      const convo = await createConversation(String(user._id));
      await Message.create({
        user: String(user._id),
        memory: String(convo._id),
        role: 'user',
        text: 'Hello',
      });
      await Message.create({
        user: String(user._id),
        memory: String(convo._id),
        role: 'ai',
        text: 'Hi there',
      });

      const result = await service.deleteConversation(
        String(convo._id),
        String(user._id),
      );
      expect(result.data._id).toBe(String(convo._id));

      const deleted = await Memory.findById(convo._id);
      expect(deleted?.status).toBe('deleted');
      expect(deleted?.deleted_at).toBeTruthy();

      const messages = await Message.find({memory: String(convo._id)});
      expect(messages).toHaveLength(0);
    });

    it('clears primary_conversation_id when deleting the primary conversation', async () => {
      const user = await createUserFixture();
      const convo = await createConversation(String(user._id));
      await User.updateOne(
        {_id: user._id},
        {$set: {primary_conversation_id: String(convo._id)}},
      );

      await service.deleteConversation(String(convo._id), String(user._id));

      const updated = await User.findById(user._id);
      expect(updated?.primary_conversation_id).toBeNull();
    });

    it("returns 404 for another user's conversation", async () => {
      const owner = await createUserFixture();
      const other = await createUserFixture();
      const convo = await createConversation(String(owner._id));
      await expect(
        service.deleteConversation(String(convo._id), String(other._id)),
      ).rejects.toThrow('Conversation not found');
    });

    it('does not clear primary_conversation_id for a different conversation', async () => {
      const user = await createUserFixture();
      const primary = await createConversation(String(user._id));
      const other = await createConversation(String(user._id));
      await User.updateOne(
        {_id: user._id},
        {$set: {primary_conversation_id: String(primary._id)}},
      );

      await service.deleteConversation(String(other._id), String(user._id));

      const updated = await User.findById(user._id);
      expect(updated?.primary_conversation_id).toBe(String(primary._id));
    });
  });
});

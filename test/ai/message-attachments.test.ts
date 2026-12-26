import {afterAll, afterEach, beforeAll, describe, expect, it} from 'vitest';
import File from '../../src/module/database/model/file';
import Memory from '../../src/module/database/model/memory';
import Message from '../../src/module/database/model/message';
import {
  removeConversationAttachment,
  removeMessageAttachment,
} from '../../src/module/api/ai/message-attachments';
import {messageAttachmentSchema} from '../../src/module/api/ai/dto';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestDatabase,
} from '../helpers/database';
import {createUserFixture} from '../helpers/factories';

describe('removing a photo from a chat message', () => {
  beforeAll(connectTestDatabase);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  async function createFile(userId: string, name: string) {
    // Backed up, so removal marks it deleted instead of calling storage.
    return File.create({
      user: userId,
      name,
      type: 'image/jpeg',
      size: 128,
      provider: 's3',
      backup_at: new Date(),
    });
  }

  it('takes the photo off the message and deletes the file', async () => {
    const owner = await createUserFixture();
    const first = await createFile(owner.id, 'first.jpg');
    const second = await createFile(owner.id, 'second.jpg');
    const message = await Message.create({
      user: owner.id,
      memory: 'c1',
      role: 'user',
      text: 'Look at these',
      attatchments: [first.id, second.id],
    });

    const result = await removeMessageAttachment(
      owner.id,
      message.id,
      first.id,
    );

    expect(result.data).toEqual({
      id: message.id,
      attatchments: [second.id],
      deleted: false,
    });
    expect(
      (await Message.findById(message.id).lean())?.attatchments.map(String),
    ).toEqual([second.id]);
    expect((await File.findById(first.id).lean())?.deleted).toBe(true);
    expect((await File.findById(second.id).lean())?.deleted).toBeFalsy();
  });

  it('deletes a message left with nothing in it', async () => {
    const owner = await createUserFixture();
    const file = await createFile(owner.id, 'only.jpg');
    const message = await Message.create({
      user: owner.id,
      memory: 'c1',
      role: 'user',
      text: '',
      attatchments: [file.id],
    });

    const result = await removeMessageAttachment(owner.id, message.id, file.id);

    expect(result.data.deleted).toBe(true);
    expect(await Message.findById(message.id)).toBeNull();
  });

  it('keeps a file a story still uses', async () => {
    const owner = await createUserFixture();
    const file = await createFile(owner.id, 'in-story.jpg');
    await Memory.create({
      user: owner.id,
      title: 'Story',
      status: 'save',
      attachments: [file.id],
    });
    const message = await Message.create({
      user: owner.id,
      memory: 'c1',
      role: 'user',
      text: 'From my story',
      attatchments: [file.id],
    });

    await removeMessageAttachment(owner.id, message.id, file.id);

    expect(
      (await Message.findById(message.id).lean())?.attatchments,
    ).toHaveLength(0);
    expect((await File.findById(file.id).lean())?.deleted).toBeFalsy();
  });

  it("refuses someone else's message and Memento's replies", async () => {
    const owner = await createUserFixture();
    const other = await createUserFixture();
    const file = await createFile(owner.id, 'private.jpg');
    const mine = await Message.create({
      user: owner.id,
      memory: 'c1',
      role: 'user',
      text: 'Mine',
      attatchments: [file.id],
    });
    const reply = await Message.create({
      user: owner.id,
      memory: 'c1',
      role: 'ai',
      text: 'Reply',
      attatchments: [file.id],
    });

    await expect(
      removeMessageAttachment(other.id, mine.id, file.id),
    ).rejects.toThrow('Attachment not found');
    await expect(
      removeMessageAttachment(owner.id, reply.id, file.id),
    ).rejects.toThrow('Attachment not found');
    expect(
      (await Message.findById(mine.id).lean())?.attatchments.map(String),
    ).toEqual([file.id]);
    expect((await File.findById(file.id).lean())?.deleted).toBeFalsy();
  });

  it('finds the message from the conversation', async () => {
    const owner = await createUserFixture();
    const file = await createFile(owner.id, 'gallery.jpg');
    const message = await Message.create({
      user: owner.id,
      memory: 'c1',
      role: 'user',
      text: 'Shared',
      attatchments: [file.id],
    });

    const result = await removeConversationAttachment(owner.id, 'c1', file.id);

    expect(result.data.id).toBe(message.id);
    expect(
      (await Message.findById(message.id).lean())?.attatchments,
    ).toHaveLength(0);
    await expect(
      removeConversationAttachment(owner.id, 'c2', file.id),
    ).rejects.toThrow('Attachment not found');
  });

  it('only accepts ids', () => {
    const id = '64b7f0a2c2a1b2c3d4e5f601';
    expect(
      messageAttachmentSchema.safeParse({params: {id, fileId: id}}).success,
    ).toBe(true);
    expect(
      messageAttachmentSchema.safeParse({params: {id, fileId: 'x.jpg'}})
        .success,
    ).toBe(false);
  });
});

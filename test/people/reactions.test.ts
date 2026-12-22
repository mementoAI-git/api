import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestDatabase,
} from '../helpers/database';
import {createUserFixture} from '../helpers/factories';
import Beneficiary from '../../src/module/database/model/beneficiary';
import Memory from '../../src/module/database/model/memory';
import Turn from '../../src/module/database/model/people-turn';
import {
  itemReactionSchema,
  turnReactionSchema,
} from '../../src/module/api/people/dto';
import {space} from '../../src/module/api/people/service';
import * as talk from '../../src/module/api/people/talk';
import {
  mementoReacts,
  reactToItem,
  reactToTurn,
  withReactions,
} from '../../src/module/api/people/reactions';

describe('reactions between connections', () => {
  beforeAll(connectTestDatabase);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  async function connect(
    ownerId: string,
    viewer: {id?: string; email: string},
  ) {
    return Beneficiary.create({
      benefactor: ownerId,
      user: viewer.id,
      email: viewer.email,
      status: 'accepted',
      access_scope: 'shared_only',
    });
  }
  async function pair() {
    const owner = await createUserFixture();
    const viewer = await createUserFixture();
    const grant = await connect(owner.id, viewer);
    const memory = await Memory.create({
      user: owner.id,
      title: 'Our trip',
      status: 'save',
      beneficiaries: [grant.id],
    });
    return {owner, viewer, grant, memory};
  }
  async function seen(personId: string, viewerId: string) {
    const data = await space(personId, viewerId, {page: 1, limit: 20});
    return (
      await withReactions(data.shared_space_id, viewerId, data.items)
    ).map(item => item.reactions);
  }
  async function say(
    conversation: string,
    id: string,
    role: 'user' | 'ai',
    created_at = new Date(),
  ) {
    await Turn.create({
      _id: id,
      conversation_id: conversation,
      request_id: id,
      role,
      text: 'Hello',
      created_at,
    });
  }

  it('shows each person whose reaction is whose, then replaces and removes', async () => {
    const {owner, viewer, memory} = await pair();
    await reactToItem(owner.id, viewer.id, memory.id, '💛');
    await reactToItem(viewer.id, owner.id, memory.id, '👍');
    expect(await seen(owner.id, viewer.id)).toEqual([
      {member: '💛', person: '👍'},
    ]);
    expect(await seen(viewer.id, owner.id)).toEqual([
      {member: '👍', person: '💛'},
    ]);
    await reactToItem(owner.id, viewer.id, memory.id, '⚡');
    await reactToItem(viewer.id, owner.id, memory.id, null);
    expect(await seen(owner.id, viewer.id)).toEqual([{member: '⚡'}]);
  });

  it('never shows a reaction to another connection who has the same story', async () => {
    const {owner, viewer, memory} = await pair();
    const other = await createUserFixture();
    const grant = await connect(owner.id, other);
    await memory.updateOne({$addToSet: {beneficiaries: grant.id}});
    await reactToItem(owner.id, viewer.id, memory.id, '💛');
    expect(await seen(owner.id, other.id)).toEqual([{}]);
  });

  it('refuses items that are no longer shared, and strangers', async () => {
    const {owner, viewer, memory} = await pair();
    const stranger = await createUserFixture();
    await expect(
      reactToItem(owner.id, stranger.id, memory.id, '💛'),
    ).rejects.toMatchObject({statusCode: 404});
    await memory.updateOne({$set: {beneficiaries: []}});
    await expect(
      reactToItem(owner.id, viewer.id, memory.id, '💛'),
    ).rejects.toMatchObject({statusCode: 404});
  });

  it('keeps reactions on private replies inside the viewer’s conversation', async () => {
    const {owner, viewer} = await pair();
    await say(talk.conversationId(owner.id, viewer.id), 'reply', 'ai');
    await expect(
      reactToTurn(viewer.id, owner.id, 'reply', '💛'),
    ).rejects.toMatchObject({statusCode: 404});
    expect(
      (await reactToTurn(owner.id, viewer.id, 'reply', '💛')).reactions,
    ).toEqual({member: '💛'});
    expect(
      (await talk.history(owner.id, viewer.id, true)).turns[0].reactions,
    ).toEqual({member: '💛'});
    expect(
      (await reactToTurn(owner.id, viewer.id, 'reply', null)).reactions,
    ).toEqual({});
  });

  it('lets the Memento react to your words, without the quote, now and then', async () => {
    const choose = vi.fn(async () => '💛');
    await say('c', 'first', 'user', new Date(1000));
    const text =
      '[The user is replying to Sarah’s message:\n---\nOld words\n---]\n\nI finally did it';
    await expect(
      mementoReacts('c', 'first', text, 'Wow', choose),
    ).resolves.toBe('💛');
    expect(choose).toHaveBeenCalledWith('I finally did it', 'Wow');
    await say('c', 'second', 'user', new Date(2000));
    await expect(
      mementoReacts('c', 'second', 'Again', 'Wow', choose),
    ).resolves.toBeNull();
    expect(choose).toHaveBeenCalledTimes(1);
  });

  it('accepts one emoji or null', () => {
    const personId = '64b7f0a2c2a1b2c3d4e5f601';
    const item = (emoji: unknown) =>
      itemReactionSchema.safeParse({
        params: {personId, sourceId: personId},
        body: {emoji},
      }).success;
    expect([item('💛'), item(null), item('hello'), item('')]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(
      turnReactionSchema.safeParse({
        params: {
          personId,
          turnId: `${personId}:${personId}:${personId}:voice:${crypto.randomUUID()}:${crypto.randomUUID()}:12`,
        },
        body: {emoji: '👍'},
      }).success,
    ).toBe(true);
  });
});

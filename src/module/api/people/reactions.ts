import Reaction from '../../database/model/people-reaction';
import Turn from '../../database/model/people-turn';
import {NotFoundException} from '../../../utils/service-error';
import logger from '../../../utils/logger';
import {
  chooseMementoReaction,
  MEMENTO_REACTION_SPACING,
} from '../ai/message-reactions';
import {assertConnection} from './connection';
import {detail} from './contributions';
import {conversationId} from './talk';

/** `member` is the viewer's own reaction and `person` the other person's. */
export type ItemReactions = {member?: string; person?: string};

/** Adds both people's reactions to items the viewer may already see. */
export async function withReactions<T extends {source_id: string}>(
  sharedSpaceId: string,
  viewerId: string,
  items: T[],
): Promise<(T & {reactions: ItemReactions})[]> {
  const rows = items.length
    ? await Reaction.find({
        shared_space_id: sharedSpaceId,
        source_id: {$in: items.map(item => item.source_id)},
      }).lean()
    : [];
  return items.map(item => {
    const reactions: ItemReactions = {};
    for (const row of rows)
      if (row.source_id === item.source_id)
        reactions[row.user_id === viewerId ? 'member' : 'person'] = row.emoji;
    return {...item, reactions};
  });
}

/** Reacts to something shared; the other person sees it. Null removes it. */
export async function reactToItem(
  personId: string,
  viewerId: string,
  sourceId: string,
  emoji: string | null,
) {
  // Current sharing decides access, as for reading the item.
  const item = await detail(personId, viewerId, sourceId);
  const {sharedSpaceId} = await assertConnection(personId, viewerId);
  const _id = `${sharedSpaceId}:${sourceId}:${viewerId}`;
  if (emoji)
    await Reaction.updateOne(
      {_id},
      {
        $set: {emoji},
        $setOnInsert: {
          shared_space_id: sharedSpaceId,
          source_id: sourceId,
          user_id: viewerId,
        },
      },
      {upsert: true},
    );
  else await Reaction.deleteOne({_id});
  const [{reactions}] = await withReactions(sharedSpaceId, viewerId, [item]);
  return {id: sourceId, reactions};
}

/** Reacts to a turn in the viewer's own private conversation. Null removes it. */
export async function reactToTurn(
  personId: string,
  viewerId: string,
  turnId: string,
  emoji: string | null,
) {
  await assertConnection(personId, viewerId);
  const turn = await Turn.findOneAndUpdate(
    {_id: turnId, conversation_id: conversationId(personId, viewerId)},
    emoji
      ? {$set: {'reactions.member': emoji}}
      : {$unset: {'reactions.member': 1}},
    {new: true},
  ).lean();
  if (!turn) throw new NotFoundException('Message not found');
  return {id: turnId, reactions: turn.reactions ?? {}};
}

/** The web puts a quoted message before the words; only the words count here. */
const QUOTE = /^\[The user is replying to [^\n]*:\n---\n[\s\S]*?\n---\]\n\n/;

/**
 * After a reply: the Memento may react to the message it answered, now and
 * then, as in the personal chat. Only the viewer sees it. Never throws.
 */
export async function mementoReacts(
  conversation: string,
  turnId: string,
  text: string,
  reply: string,
  choose: typeof chooseMementoReaction = chooseMementoReaction,
): Promise<string | null> {
  try {
    const recent = await Turn.find({
      conversation_id: conversation,
      role: 'user',
    })
      .sort({created_at: -1})
      .limit(MEMENTO_REACTION_SPACING)
      .select('_id reactions')
      .lean();
    if (recent[0]?._id !== turnId) return null;
    if (recent.some(turn => turn.reactions?.memento)) return null;
    const emoji = await choose(text.replace(QUOTE, ''), reply);
    if (!emoji) return null;
    await Turn.updateOne(
      {_id: turnId, 'reactions.memento': {$exists: false}},
      {$set: {'reactions.memento': emoji}},
    );
    return emoji;
  } catch (error) {
    logger.warn({err: error}, 'Connection Memento reaction skipped');
    return null;
  }
}

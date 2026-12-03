import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import ActivePrompt from '../../../database/model/active-prompt';
import Memory from '../../../database/model/memory';
import Message from '../../../database/model/message';
import {queueMemorySearch} from '../../../../services/queues/memory-search';
import * as prompts from '../../prompt/service';
import type {DashboardPromptRow} from '../../prompt/service';
import type {VoiceToolOutcome, VoiceToolRun} from './server-tool-types';
import {failed} from './tool-errors';

dayjs.extend(utc);

/**
 * "Write this as a reply to today's reflection": the host's words go into the
 * reflection's conversation as their reply, in one step, the way the app's
 * Reply does on its first message. Before this, Memento worked the screen
 * (look, press Reply, look, type), which took eight slow steps or gave up.
 *
 * No AI reply is generated: the host is talking to Memento already. The
 * reflection is published (draft to saved), which is what marks its card
 * answered.
 */

export const REFLECTION_REPLY_TOOL_NAME = 'reply_to_reflection';

const MAX_REPLY = 20_000;
const DAY_MS = 24 * 60 * 60 * 1000;

type Card = {
  question: string;
  answered: boolean;
  open: Parameters<typeof prompts.openReflectionConversation>[1];
};

function say(result: string): VoiceToolOutcome {
  return {result, effects: []};
}

/**
 * The day whose cards the host sees. The app asks for cards with the phone's
 * date, which the server cannot know, so use the newest day the app asked
 * for when it is within a day of now; otherwise today in UTC, as the cards
 * route does.
 */
export async function reflectionDay(
  userId: string,
  now = Date.now(),
): Promise<string> {
  const today = dayjs.utc(now).format('YYYY-MM-DD');
  const latest = await ActivePrompt.findOne({
    user: userId,
    day_key: {$type: 'string', $regex: /^\d{4}-\d{2}-\d{2}$/},
  })
    .sort({day_key: -1})
    .select('day_key')
    .lean();
  const day = latest?.day_key;
  if (!day) return today;
  const gap = Math.abs(dayjs.utc(day).diff(dayjs.utc(today)));
  return gap <= DAY_MS ? day : today;
}

function toCard(row: DashboardPromptRow): Card | null {
  if (row.slot_kind === 'ai') {
    const question = row.ai_prompt_text?.trim();
    if (!question) return null;
    return {
      question,
      answered: row.answered,
      open: {
        prompt_type: 'ai-generated',
        prompt_text: question,
        reflection_day_key: row.reflection_day_key,
      },
    };
  }
  const id = row.prompt?._id;
  if (!id || !row.prompt.title) return null;
  return {
    question: row.prompt.title,
    answered: row.answered,
    open: {
      prompt_type: 'static',
      prompt_id: String(id),
      reflection_day_key: row.reflection_day_key,
    },
  };
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(word => word.length > 2);
}

/** Same word, or one starts the other ("cook" and "cooking"). */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  return (
    Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a))
  );
}

/** The card whose question shares the most words with `hint`, if any does. */
export function pickCard<T extends {question: string}>(
  cards: T[],
  hint: string,
): T | undefined {
  const wanted = words(hint);
  let best: T | undefined;
  let bestScore = 0;
  for (const card of cards) {
    const score = new Set(
      words(card.question).filter(w => wanted.some(h => sameWord(w, h))),
    ).size;
    if (score > bestScore) {
      best = card;
      bestScore = score;
    }
  }
  return best;
}

export async function replyToReflection(
  userId: string,
  args: Record<string, unknown>,
): Promise<VoiceToolRun> {
  const text =
    typeof args.text === 'string' ? args.text.trim().slice(0, MAX_REPLY) : '';
  if (!text)
    return say(
      'There is nothing to reply with yet. Ask what they want to say.',
    );
  const hint = typeof args.card === 'string' ? args.card.trim() : '';
  try {
    const day = await reflectionDay(userId);
    const {data: rows} = await prompts.getPrompts(userId, day);
    const cards = (rows as DashboardPromptRow[])
      .map(toCard)
      .filter((card): card is Card => Boolean(card));
    if (!cards.length)
      return say(
        'They have no reflection cards today, so nothing was saved. Tell them, and offer to save it as a story instead.',
      );
    const card = hint ? pickCard(cards, hint) : cards[0];
    if (!card) {
      const list = cards.map(c => `"${c.question}"`).join('; ');
      return say(
        `Nothing was saved: no card matched. Today's cards are: ${list}. Ask which one they mean, then call again with words from its question as card.`,
      );
    }

    const {data: memory} = await prompts.openReflectionConversation(
      userId,
      card.open,
    );
    const memoryId = String((memory as {_id: unknown})._id);
    const message = await Message.create({
      user: userId,
      memory: memoryId,
      role: 'user',
      text,
      is_voice: true,
    });
    // Published like the app's first Reply, which marks the card answered.
    const published = await Memory.updateOne(
      {_id: memoryId, user: userId, status: 'draft'},
      {$set: {status: 'save'}},
    );
    await Memory.updateOne(
      {_id: memoryId, user: userId},
      {$inc: {message_count: 1}, $set: {last_active: new Date()}},
    );
    void queueMemorySearch(userId, memoryId);

    const others =
      !hint && cards.length > 1
        ? ` There are ${cards.length} cards today; this was the first. If they meant another, offer to undo it and reply to that one.`
        : '';
    return {
      result: `Added their words as their reply to the reflection "${card.question}".${others} Tell them in a few words.`,
      effects: [{type: 'refresh', what: 'memories'}],
      undo: {
        kind: 'remove_reflection_reply',
        messageId: String(message._id),
        memoryId,
        published: published.modifiedCount > 0,
      },
      summary: `replied to the reflection "${card.question}"`,
    };
  } catch (error) {
    return failed(error);
  }
}

/** Undo: take the reply back out, and put a reflection it published back to draft. */
export async function removeReflectionReply(
  userId: string,
  undo: {messageId: string; memoryId: string; published: boolean},
): Promise<void> {
  const removed = await Message.deleteOne({
    _id: undo.messageId,
    user: userId,
    memory: undo.memoryId,
  });
  if (!removed.deletedCount) return;
  await Memory.updateOne(
    {_id: undo.memoryId, user: userId, message_count: {$gt: 0}},
    {$inc: {message_count: -1}},
  );
  if (!undo.published) return;
  const stillAnswered = await Message.exists({
    user: userId,
    memory: undo.memoryId,
    role: 'user',
  });
  if (!stillAnswered)
    await Memory.updateOne(
      {_id: undo.memoryId, user: userId, status: 'save'},
      {$set: {status: 'draft'}},
    );
}

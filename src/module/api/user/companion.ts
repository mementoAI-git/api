/**
 * Settings that used to live on one device and now follow the account:
 * your Memento's name and look, and the one-time consent before chat and
 * voice reach the AI service. The apps keep a local copy for speed and
 * sync it here, so every device and web agree.
 */
import User from '../../database/model/user';
import {NotFoundException} from '../../../utils/service-error';
import {digitalMindNameFromHeader} from '../../../utils/ai-prompt/digital-mind';

export const DIGITAL_MIND_STYLES = [
  'identicon',
  'star',
  'square',
  'triangle',
  'diamond',
] as const;
export const DIGITAL_MIND_COLOURS = [
  'orange',
  'blue',
  'green',
  'yellow',
  'pink',
] as const;
export const DEFAULT_DIGITAL_MIND_NAME = 'My Memento';
export const DIGITAL_MIND_NAME_LIMIT = 32;
/** Bump in the apps when the disclosure changes materially. */
export const AI_CONSENT_VERSION = 1;

export type DigitalMind = {
  name: string;
  style: (typeof DIGITAL_MIND_STYLES)[number];
  colour: (typeof DIGITAL_MIND_COLOURS)[number];
};

export function normalizeDigitalMind(value: unknown): DigitalMind {
  const source =
    value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : {};
  const name =
    typeof source.name === 'string'
      ? Array.from(source.name)
          .filter(
            character =>
              character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
          )
          .join('')
          .trim()
          .slice(0, DIGITAL_MIND_NAME_LIMIT)
      : '';
  return {
    name: name || DEFAULT_DIGITAL_MIND_NAME,
    style:
      DIGITAL_MIND_STYLES.find(style => style === source.style) ?? 'identicon',
    colour:
      DIGITAL_MIND_COLOURS.find(colour => colour === source.colour) ?? 'orange',
  };
}

export async function setDigitalMind(userId: string, input: unknown) {
  const digitalMind = normalizeDigitalMind(input);
  const user = await User.findByIdAndUpdate(
    userId,
    {$set: {digital_mind: {...digitalMind, updated_at: new Date()}}},
    {new: true},
  )
    .select('_id')
    .lean();
  if (!user) throw new NotFoundException('User not found');
  return {
    message: 'Your Memento is updated',
    data: {digital_mind: digitalMind},
  };
}

export async function acceptAiConsent(userId: string, version: number) {
  const acceptedAt = new Date();
  // Never lowers a newer acceptance from another device.
  const user = await User.findOneAndUpdate(
    {
      _id: userId,
      $or: [
        {'ai_consent.version': {$exists: false}},
        {'ai_consent.version': {$lt: version}},
      ],
    },
    {$set: {ai_consent: {version, accepted_at: acceptedAt}}},
    {new: true},
  )
    .select('ai_consent')
    .lean();
  if (user) {
    return {
      message: 'Thanks for agreeing',
      data: {ai_consent: user.ai_consent},
    };
  }
  const existing = await User.findById(userId).select('ai_consent').lean();
  if (!existing) throw new NotFoundException('User not found');
  return {
    message: 'Thanks for agreeing',
    data: {ai_consent: existing.ai_consent ?? null},
  };
}

/**
 * The name to give the AI: the one an app sent with the request, or else the
 * one saved on the account (older apps don't send it).
 */
export async function resolveDigitalMindName(
  userId: string,
  header: unknown,
): Promise<string | undefined> {
  const sent = digitalMindNameFromHeader(header);
  if (sent) return sent;
  const user = await User.findById(userId).select('digital_mind').lean();
  const name = user?.digital_mind?.name;
  return name && name !== DEFAULT_DIGITAL_MIND_NAME ? name : undefined;
}

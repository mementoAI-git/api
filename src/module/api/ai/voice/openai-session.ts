import User from '../../../database/model/user';
import {
  OpenAiLiveError,
  createLiveSession,
} from '../../../../services/openai-live';
import logger from '../../../../utils/logger';
import {VOICE_PROVIDER_DEFAULT} from '../../../../utils/config';
import {NotFoundException, ServiceError} from '../../../../utils/service-error';
import {buildVoiceTools} from '../live-session-config';
import {LiveCallAttachment} from './live-attachment';
import {openLiveSessions, registerLiveSession} from './live-registry';
import {resolveGeminiVoiceName} from '../service';
import {buildLiveSessionConfig} from './openai-session-config';
import {openAiVoiceFor} from './openai-voices';
import {toOpenAiFunctionTools} from './openai-tools';
import {voiceSessionContextFor} from './session-context';
import {readVoiceSessionTicket} from './session-ticket';
import {recentVoiceTurns} from './turns';

const OWNER = 'api';

/**
 * Turns the device's WebRTC offer into a GPT-Live session for the call its
 * ticket names, then attaches the server to it. Throws a 403
 * `voice_ticket_invalid` for a bad ticket and a 502
 * `voice_provider_unavailable` when OpenAI refuses or is unreachable.
 */
export async function startOpenAiLiveSession(
  userId: string,
  body: {sdp: string; session_ticket: string},
  digitalMindName?: Parameters<
    typeof voiceSessionContextFor
  >[2]['digitalMindName'],
): Promise<{sdp: string; session_id: string}> {
  const ticket = readVoiceSessionTicket(userId, body.session_ticket);
  if (!ticket) {
    throw new ServiceError(
      'Voice session ticket is invalid or expired',
      403,
      null,
      'failed',
      undefined,
      'voice_ticket_invalid',
    );
  }
  const user = await User.findById(userId);
  if (!user) throw new NotFoundException('User not found');

  const context = await voiceSessionContextFor(
    user,
    ticket.memoryId ?? undefined,
    {
      ...ticket.capabilities,
      timeZone: ticket.timeZone,
      digitalMindName,
      resuming: true,
    },
  );
  const recentTurns = await recentVoiceTurns(
    userId,
    ticket.callId,
    ticket.memoryId,
  );
  const session = buildLiveSessionConfig({
    instructions: context.systemInstruction,
    greetingInstruction: context.greetingInstruction,
    recentTurns,
    tools: toOpenAiFunctionTools(buildVoiceTools(ticket.capabilities)),
    record: ticket.record,
    voice: openAiVoiceFor(
      resolveGeminiVoiceName(
        user.chat_voice ?? undefined,
        user.chat_voice_provider ?? undefined,
      ).voiceName,
    ),
  });

  let created: {sessionId: string; sdp: string};
  try {
    created = await createLiveSession({session, sdp: body.sdp});
  } catch (error) {
    if (error instanceof OpenAiLiveError) {
      logger.error(
        {
          status: error.status,
          code: error.code,
          callId: ticket.callId,
          message: error.message,
        },
        'voice.openai.session_failed',
      );
      throw new ServiceError(
        'Voice is unavailable right now',
        502,
        null,
        'failed',
        undefined,
        'voice_provider_unavailable',
      );
    }
    throw error;
  }

  await registerLiveSession({
    sessionId: created.sessionId,
    ticket,
    owner: OWNER,
  });
  // Not awaited, and never closed here: closing after the session ends would
  // cancel the pending call end.
  new LiveCallAttachment({sessionId: created.sessionId, ticket})
    .start()
    .catch(error => {
      logger.error(
        {err: error, sessionId: created.sessionId, callId: ticket.callId},
        'voice.openai.attach_failed',
      );
    });
  return {sdp: created.sdp, session_id: created.sessionId};
}

/** Held so a re-attached call's attachment (and its timers) is never collected. */
const reattached: LiveCallAttachment[] = [];

/** After a restart, attaches to the GPT-Live sessions still open. Only when OpenAI is the default. */
export async function reattachOpenLiveSessions(): Promise<void> {
  if (VOICE_PROVIDER_DEFAULT !== 'openai') return;
  try {
    for (const {sessionId, ticket} of await openLiveSessions()) {
      const attachment = new LiveCallAttachment({sessionId, ticket});
      reattached.push(attachment);
      attachment.start().catch(error => {
        logger.error(
          {err: error, sessionId, callId: ticket.callId},
          'voice.openai.reattach_failed',
        );
      });
    }
  } catch (error) {
    logger.error({err: error}, 'voice.openai.reattach_failed');
  }
}

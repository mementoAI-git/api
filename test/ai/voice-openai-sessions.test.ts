import request from 'supertest';
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';

const config = vi.hoisted(() => ({providerDefault: 'gemini'}));
vi.mock('../../src/utils/config', async original => {
  const actual = await original<typeof import('../../src/utils/config')>();
  return Object.defineProperty({...actual}, 'VOICE_PROVIDER_DEFAULT', {
    enumerable: true,
    get: () => config.providerDefault,
  });
});
vi.mock('../../src/services/supermemory', () => ({
  getContextForUser: vi.fn().mockResolvedValue({formatedText: ''}),
}));
vi.mock('../../src/services/openai-live', async original => ({
  ...(await original<typeof import('../../src/services/openai-live')>()),
  createLiveSession: vi.fn(),
}));
vi.mock('../../src/module/api/ai/voice/live-attachment', () => {
  const attachments: unknown[][] = [];
  class LiveCallAttachment {
    start = vi.fn().mockResolvedValue(undefined);
    close = vi.fn();
    constructor(...args: unknown[]) {
      attachments.push(args);
    }
  }
  return {LiveCallAttachment: vi.fn(LiveCallAttachment)};
});
vi.mock('../../src/module/api/ai/voice/session-context', async original => ({
  ...(await original<
    typeof import('../../src/module/api/ai/voice/session-context')
  >()),
  voiceSessionContextFor: vi.fn().mockResolvedValue({
    systemInstruction: 'Be the host.',
    greetingInstruction: 'Say hello.',
    reused: false,
  }),
}));

import {
  OpenAiLiveError,
  createLiveSession,
} from '../../src/services/openai-live';
import {LiveCallAttachment} from '../../src/module/api/ai/voice/live-attachment';
import {registerLiveSession} from '../../src/module/api/ai/voice/live-registry';
import {reattachOpenLiveSessions} from '../../src/module/api/ai/voice/openai-session';
import {
  readVoiceSessionTicket,
  signVoiceSessionTicket,
} from '../../src/module/api/ai/voice/session-ticket';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestDatabase,
} from '../helpers/database';
import {createTestApp} from '../helpers/app';
import {createUserFixture, issueLegacyAccessToken} from '../helpers/factories';
import Subscription from '../../src/module/database/model/subscription';
import User from '../../src/module/database/model/user';
import VoiceUsage from '../../src/module/database/model/voice-usage';
import VoiceCall from '../../src/module/database/model/voice-call';
import {
  FREE_VOICE_SECONDS_PER_MONTH,
  voiceUsageMonth,
} from '../../src/module/api/billing/voice-allowance';

const ticketFor = (userId: string, issuedAt = Date.now()) =>
  signVoiceSessionTicket(
    {
      userId,
      callId: 'call-1',
      memoryId: null,
      capabilities: {
        memoryTool: true,
        callActions: false,
        serverTools: true,
        screenControl: false,
        screenFields: false,
      },
      callTicket: 'ct',
      timeZone: 'UTC',
      record: true,
      deviceModel: null,
      callSecondsLeft: null,
      callLimitReason: null,
    },
    issuedAt,
  );

describe('POST /ai/voice/openai/sessions', () => {
  beforeAll(connectTestDatabase);
  afterEach(async () => {
    vi.clearAllMocks();
    await clearTestDatabase();
  });
  afterAll(closeTestDatabase);

  async function pro() {
    const user = await createUserFixture();
    await Subscription.create({
      user_id: user.id,
      tier: 'pro',
      status: 'active',
      payment_provider: 'polar',
      current_period_end: new Date('2099-01-01'),
    });
    return user;
  }

  const open = (
    user: Awaited<ReturnType<typeof createUserFixture>>,
    body: Record<string, unknown>,
  ) =>
    request(createTestApp())
      .post('/ai/voice/openai/sessions')
      .set('Authorization', `Bearer ${issueLegacyAccessToken(user)}`)
      .send(body);

  it('creates the session and returns the answer', async () => {
    const user = await pro();
    vi.mocked(createLiveSession).mockResolvedValue({
      sessionId: 'sess_1',
      sdp: 'answer-sdp',
    });
    const res = await open(user, {
      sdp: 'offer-sdp',
      session_ticket: ticketFor(user.id),
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toEqual({sdp: 'answer-sdp', session_id: 'sess_1'});
    const sent = vi.mocked(createLiveSession).mock.calls[0][0];
    expect(sent.sdp).toBe('offer-sdp');
    expect(sent.session.instructions).toBe('Be the host.');
    expect(sent.session.store).toBe(true);
    // No saved voice: Denver, the default, on its GPT-Live match.
    expect(sent.session.audio.output.voice).toBe('meridian');
    expect(LiveCallAttachment).toHaveBeenCalledWith(
      expect.objectContaining({sessionId: 'sess_1'}),
    );
  });

  it('speaks in the GPT-Live match for the member’s saved voice', async () => {
    const user = await pro();
    await User.updateOne(
      {_id: user.id},
      {chat_voice: 'maya', chat_voice_provider: 'gemini'},
    );
    vi.mocked(createLiveSession).mockResolvedValue({
      sessionId: 'sess_2',
      sdp: 'answer-sdp',
    });
    const res = await open(user, {
      sdp: 'offer-sdp',
      session_ticket: ticketFor(user.id),
    });
    expect(res.status).toBe(201);
    const sent = vi.mocked(createLiveSession).mock.calls.at(-1)![0];
    expect(sent.session.audio.output.voice).toBe('gleam');
  });

  it('403 for a ticket signed for another user, and createLiveSession is not called', async () => {
    const user = await pro();
    const other = await createUserFixture();
    const res = await open(user, {
      sdp: 'offer-sdp',
      session_ticket: ticketFor(other.id),
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('voice_ticket_invalid');
    expect(createLiveSession).not.toHaveBeenCalled();
  });

  it('403 for an expired ticket', async () => {
    const user = await pro();
    const res = await open(user, {
      sdp: 'offer-sdp',
      session_ticket: ticketFor(user.id, Date.now() - 11 * 60 * 1000),
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('voice_ticket_invalid');
    expect(createLiveSession).not.toHaveBeenCalled();
  });

  it('502 voice_provider_unavailable when OpenAI returns 500', async () => {
    const user = await pro();
    vi.mocked(createLiveSession).mockRejectedValue(
      new OpenAiLiveError('OpenAI Live responded 500', 500, 'server_error'),
    );
    const res = await open(user, {
      sdp: 'offer-sdp',
      session_ticket: ticketFor(user.id),
    });
    expect(res.status).toBe(502);
    expect(res.body.code).toBe('voice_provider_unavailable');
    expect(JSON.stringify(res.body)).not.toContain('sk-');
    expect(LiveCallAttachment).not.toHaveBeenCalled();
  });

  it('free member with no minutes left gets the voice paywall', async () => {
    const user = await createUserFixture();
    await VoiceUsage.create({
      user: user.id,
      call_started_at: Date.now() - 86_400_000,
      month: voiceUsageMonth(Date.now()),
      seconds: FREE_VOICE_SECONDS_PER_MONTH,
    });
    const res = await open(user, {
      sdp: 'offer-sdp',
      session_ticket: ticketFor(user.id),
    });
    expect(res.status).toBe(402);
    expect(res.body.details).toMatchObject({feature: 'voice_mode'});
    expect(createLiveSession).not.toHaveBeenCalled();
  });

  it('call status reports ended and story id', async () => {
    const user = await pro();
    const get = (id: string) =>
      request(createTestApp())
        .get(`/ai/voice/calls/${id}`)
        .set('Authorization', `Bearer ${issueLegacyAccessToken(user)}`);
    expect((await get('call-1')).body.data).toEqual({
      ended: false,
      story_memory_id: null,
    });
    await VoiceCall.create({
      user: user.id,
      session_id: 'call-1',
      ended_at: new Date(),
      story_memory: '64b7f0c2a1b2c3d4e5f60718',
    });
    const res = await get('call-1');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      ended: true,
      story_memory_id: '64b7f0c2a1b2c3d4e5f60718',
    });
  });
});

describe('reattachOpenLiveSessions', () => {
  afterEach(() => {
    vi.clearAllMocks();
    config.providerDefault = 'gemini';
  });

  async function openOne() {
    const userId = '64b7f0c2a1b2c3d4e5f60799';
    const ticket = readVoiceSessionTicket(userId, ticketFor(userId))!;
    await registerLiveSession({sessionId: 'sess_re', ticket, owner: 'test'});
  }

  it('does nothing when gemini is the default', async () => {
    await openOne();
    await reattachOpenLiveSessions();
    expect(LiveCallAttachment).not.toHaveBeenCalled();
  });

  it('attaches to each open session when openai is the default', async () => {
    config.providerDefault = 'openai';
    await openOne();
    await reattachOpenLiveSessions();
    expect(LiveCallAttachment).toHaveBeenCalledWith(
      expect.objectContaining({sessionId: 'sess_re'}),
    );
  });
});

import request from 'supertest';
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';

vi.mock('../../src/services/supermemory', () => ({
  getContextForUser: vi.fn().mockResolvedValue({formatedText: ''}),
}));
vi.mock('../../src/module/api/billing/service', async original => ({
  ...(await original<typeof import('../../src/module/api/billing/service')>()),
  assertAccess: vi.fn().mockResolvedValue(undefined),
}));

// The default is read on every request, so each test sets it here.
const config = vi.hoisted(() => ({providerDefault: 'gemini'}));
vi.mock('../../src/utils/config', async original => {
  const actual = await original<typeof import('../../src/utils/config')>();
  return Object.defineProperty({...actual}, 'VOICE_PROVIDER_DEFAULT', {
    enumerable: true,
    get: () => config.providerDefault,
  });
});

import {geminiAuthClient} from '../../src/services/gemini';
import {readVoiceSessionTicket} from '../../src/module/api/ai/voice/session-ticket';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestDatabase,
} from '../helpers/database';
import {createTestApp} from '../helpers/app';
import {createUserFixture, issueLegacyAccessToken} from '../helpers/factories';
import Subscription from '../../src/module/database/model/subscription';

describe('GET /ai/ephemeral-token provider choice', () => {
  beforeAll(connectTestDatabase);
  afterEach(async () => {
    vi.restoreAllMocks();
    config.providerDefault = 'gemini';
    await clearTestDatabase();
  });
  afterAll(closeTestDatabase);

  async function ask(query: Record<string, string>) {
    const user = await createUserFixture();
    await Subscription.create({
      user_id: user.id,
      tier: 'pro',
      status: 'active',
      payment_provider: 'polar',
      current_period_end: new Date('2099-01-01'),
    });
    const res = await request(createTestApp())
      .get('/ai/ephemeral-token')
      .query(query)
      .set('Authorization', `Bearer ${issueLegacyAccessToken(user)}`);
    return {res, user};
  }

  it('returns a gemini token when the default is gemini even with openai_live', async () => {
    const create = vi
      .spyOn(geminiAuthClient.authTokens, 'create')
      .mockResolvedValue({name: 'authTokens/g'} as any);
    const {res} = await ask({capabilities: 'openai_live', call_id: 'call-1'});
    expect(res.status).toBe(200);
    expect(res.body.data.token).toBe('authTokens/g');
    expect(res.body.data.provider).toBe('gemini');
    expect(res.body.data.session_ticket).toBeUndefined();
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('returns a session ticket and no token when openai is chosen', async () => {
    config.providerDefault = 'openai';
    const create = vi.spyOn(geminiAuthClient.authTokens, 'create');
    const {res, user} = await ask({
      capabilities: 'openai_live,search_memories,server_tools',
      call_id: 'call-1',
      record: '1',
      timezone: 'Africa/Lagos',
      device_model: 'Pixel 8',
    });
    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.token).toBeUndefined();
    expect(data.provider).toBe('openai');
    expect(create).not.toHaveBeenCalled();
    expect(data.live.voice).toEqual({
      id: 'meridian',
      name: 'meridian',
      provider: 'openai',
    });
    expect(data.tools).toContain('search_memories');
    expect(data.call_ticket).toBeTruthy();
    const ticket = readVoiceSessionTicket(user.id, data.session_ticket);
    expect(ticket).toMatchObject({
      callId: 'call-1',
      record: true,
      timeZone: 'Africa/Lagos',
      deviceModel: 'Pixel 8',
      memoryId: null,
      callTicket: data.call_ticket,
      callSecondsLeft: null,
      callLimitReason: null,
      capabilities: {memoryTool: true, serverTools: true},
    });
  });

  it('signs the call limit and its reason into the session ticket', async () => {
    config.providerDefault = 'openai';
    const previous = process.env.VOICE_MAX_CALL_MINUTES;
    process.env.VOICE_MAX_CALL_MINUTES = '30';
    try {
      const {res, user} = await ask({
        capabilities: 'openai_live',
        call_id: 'call-limited',
      });
      expect(res.status).toBe(200);
      const ticket = readVoiceSessionTicket(
        user.id,
        res.body.data.session_ticket,
      );
      expect(ticket).toMatchObject({
        callSecondsLeft: 1800,
        callLimitReason: 'call',
      });
    } finally {
      if (previous === undefined) delete process.env.VOICE_MAX_CALL_MINUTES;
      else process.env.VOICE_MAX_CALL_MINUTES = previous;
    }
  });

  it('old builds without openai_live get gemini on an openai server', async () => {
    config.providerDefault = 'openai';
    vi.spyOn(geminiAuthClient.authTokens, 'create').mockResolvedValue({
      name: 'authTokens/old',
    } as any);
    const {res} = await ask({capabilities: 'search_memories'});
    expect(res.status).toBe(200);
    expect(res.body.data.provider).toBe('gemini');
    expect(res.body.data.token).toBe('authTokens/old');
  });

  it('openai without call_id is a 400', async () => {
    config.providerDefault = 'openai';
    const {res} = await ask({capabilities: 'openai_live'});
    expect(res.status).toBe(400);
  });

  it('openai with an oversized call_id is a 400', async () => {
    config.providerDefault = 'openai';
    const {res} = await ask({
      capabilities: 'openai_live',
      call_id: 'x'.repeat(101),
    });
    expect(res.status).toBe(400);
  });
});

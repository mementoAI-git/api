import request from 'supertest';
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import PushDevice from '../../src/module/database/model/push-device';
import {
  connectTestDatabase,
  clearTestDatabase,
  closeTestDatabase,
} from '../helpers/database';
import {createTestApp} from '../helpers/app';
import {createUserFixture, issueLegacyAccessToken} from '../helpers/factories';

// Set VAPID env vars before any module imports so isWebPushConfigured() returns true
process.env.VAPID_PUBLIC_KEY = 'test-vapid-public-key';
process.env.VAPID_PRIVATE_KEY = 'test-vapid-private-key';

// Mock web-push
vi.mock('web-push', () => ({
  default: {
    setVapidDetails: vi.fn(),
    sendNotification: vi.fn().mockResolvedValue({}),
  },
}));

// Mock node-fetch / global fetch for Expo
const mockFetch = vi.fn().mockResolvedValue({ok: true});
vi.stubGlobal('fetch', mockFetch);

const VALID_SUBSCRIPTION = JSON.stringify({
  endpoint: 'https://fcm.googleapis.com/fcm/send/test-token',
  expirationTime: null,
  keys: {
    p256dh: 'BNbxkPBfzHMDgdlhj3H3nqhzCbxYZN0dN_test_key',
    auth: 'test-auth-secret',
  },
});

describe('web push device', () => {
  beforeAll(connectTestDatabase);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  it('GET /push-devices/web-key returns public_key (null when not configured)', async () => {
    const user = await createUserFixture();
    const app = createTestApp();
    const res = await request(app)
      .get('/push-devices/web-key')
      .set('Authorization', `Bearer ${issueLegacyAccessToken(user)}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveProperty('public_key');
  });

  it('registers a valid web subscription', async () => {
    const user = await createUserFixture();
    const app = createTestApp();
    const res = await request(app)
      .put('/push-devices/web-install-1')
      .set('Authorization', `Bearer ${issueLegacyAccessToken(user)}`)
      .send({platform: 'web', push_token: VALID_SUBSCRIPTION});
    expect(res.status).toBe(200);
    expect(res.body.data.platform).toBe('web');
  });

  it('rejects web subscription with http endpoint', async () => {
    const user = await createUserFixture();
    const app = createTestApp();
    const badSub = JSON.stringify({
      endpoint: 'http://insecure.example.com/push',
      expirationTime: null,
      keys: {p256dh: 'key', auth: 'auth'},
    });
    const res = await request(app)
      .put('/push-devices/web-install-2')
      .set('Authorization', `Bearer ${issueLegacyAccessToken(user)}`)
      .send({platform: 'web', push_token: badSub});
    expect(res.status).toBe(422);
  });

  it('rejects web subscription with missing keys', async () => {
    const user = await createUserFixture();
    const app = createTestApp();
    const badSub = JSON.stringify({
      endpoint: 'https://fcm.googleapis.com/push',
      expirationTime: null,
      keys: {p256dh: '', auth: ''},
    });
    const res = await request(app)
      .put('/push-devices/web-install-3')
      .set('Authorization', `Bearer ${issueLegacyAccessToken(user)}`)
      .send({platform: 'web', push_token: badSub});
    expect(res.status).toBe(422);
  });

  it('rejects non-JSON web push_token', async () => {
    const user = await createUserFixture();
    const app = createTestApp();
    const res = await request(app)
      .put('/push-devices/web-install-4')
      .set('Authorization', `Bearer ${issueLegacyAccessToken(user)}`)
      .send({platform: 'web', push_token: 'not-json'});
    expect(res.status).toBe(422);
  });

  it('ios/android devices are not affected by web validation', async () => {
    const user = await createUserFixture();
    const app = createTestApp();
    const res = await request(app)
      .put('/push-devices/ios-install-1')
      .set('Authorization', `Bearer ${issueLegacyAccessToken(user)}`)
      .send({platform: 'ios', push_token: 'ExponentPushToken[abc]'});
    expect(res.status).toBe(200);
  });
});

describe('sendPushToUser split by platform', () => {
  beforeAll(connectTestDatabase);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  it('sends web push and disables on 410', async () => {
    const webPushModule = await import('web-push');
    const webPushDefault = (
      webPushModule as unknown as {
        default: {sendNotification: ReturnType<typeof vi.fn>};
      }
    ).default;
    const err410 = Object.assign(new Error('Gone'), {statusCode: 410});
    webPushDefault.sendNotification.mockRejectedValueOnce(err410);

    const user = await createUserFixture();
    await PushDevice.create({
      user_id: String(user._id),
      installation_id: 'web-device-1',
      platform: 'web',
      push_token: VALID_SUBSCRIPTION,
      enabled: true,
      last_seen_at: new Date(),
    });

    const {sendPushToUser} = await import(
      '../../src/services/push-notifications'
    );
    await sendPushToUser(String(user._id), {title: 'Test', body: 'Test body'});

    const device = await PushDevice.findOne({installation_id: 'web-device-1'});
    expect(device?.enabled).toBe(false);
  });
});

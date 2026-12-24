import request from 'supertest';
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import NotificationPreferences from '../../src/module/database/model/notification-preferences';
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

vi.mock('web-push', () => ({
  default: {
    setVapidDetails: vi.fn(),
    sendNotification: vi.fn().mockResolvedValue({}),
  },
}));

describe('notification preferences', () => {
  beforeAll(connectTestDatabase);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  it('GET returns defaults when no preferences exist', async () => {
    const user = await createUserFixture();
    const app = createTestApp();
    const res = await request(app)
      .get('/notification-preferences')
      .set('Authorization', `Bearer ${issueLegacyAccessToken(user)}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      daily_reminder: {enabled: false, time: '20:30', timezone: 'UTC'},
    });
  });

  it('PUT updates preferences and returns them', async () => {
    const user = await createUserFixture();
    const app = createTestApp();
    const res = await request(app)
      .put('/notification-preferences')
      .set('Authorization', `Bearer ${issueLegacyAccessToken(user)}`)
      .send({
        daily_reminder: {
          enabled: true,
          time: '09:00',
          timezone: 'America/New_York',
        },
      });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      daily_reminder: {
        enabled: true,
        time: '09:00',
        timezone: 'America/New_York',
      },
    });
  });

  it('PUT rejects invalid time format', async () => {
    const user = await createUserFixture();
    const app = createTestApp();
    const res = await request(app)
      .put('/notification-preferences')
      .set('Authorization', `Bearer ${issueLegacyAccessToken(user)}`)
      .send({daily_reminder: {enabled: true, time: '25:00', timezone: 'UTC'}});
    expect(res.status).toBe(422);
  });

  it('PUT rejects invalid IANA timezone', async () => {
    const user = await createUserFixture();
    const app = createTestApp();
    const res = await request(app)
      .put('/notification-preferences')
      .set('Authorization', `Bearer ${issueLegacyAccessToken(user)}`)
      .send({
        daily_reminder: {
          enabled: true,
          time: '09:00',
          timezone: 'Not/ATimezone',
        },
      });
    expect(res.status).toBe(422);
  });

  it('PUT is idempotent', async () => {
    const user = await createUserFixture();
    const app = createTestApp();
    await request(app)
      .put('/notification-preferences')
      .set('Authorization', `Bearer ${issueLegacyAccessToken(user)}`)
      .send({daily_reminder: {enabled: true, time: '08:00', timezone: 'UTC'}});
    const res = await request(app)
      .put('/notification-preferences')
      .set('Authorization', `Bearer ${issueLegacyAccessToken(user)}`)
      .send({
        daily_reminder: {enabled: false, time: '20:30', timezone: 'UTC'},
      });
    expect(res.status).toBe(200);
    expect(res.body.data.daily_reminder.enabled).toBe(false);
    expect(
      await NotificationPreferences.countDocuments({
        user_id: String(user._id),
      }),
    ).toBe(1);
  });
});

describe('daily reminder timing', () => {
  beforeAll(connectTestDatabase);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  async function setupUserWithWebDevice(timezone: string, time: string) {
    const user = await createUserFixture();
    await NotificationPreferences.create({
      user_id: String(user._id),
      daily_reminder: {enabled: true, time, timezone, last_sent_date: null},
    });
    await PushDevice.create({
      user_id: String(user._id),
      installation_id: `web-${String(user._id)}`,
      platform: 'web',
      push_token: JSON.stringify({
        endpoint: 'https://fcm.googleapis.com/push/test',
        expirationTime: null,
        keys: {p256dh: 'key', auth: 'auth'},
      }),
      enabled: true,
      last_seen_at: new Date(),
    });
    return user;
  }

  it('does not send before the reminder time', async () => {
    const webPushModule = await import('web-push');
    const webPushDefault = (
      webPushModule as unknown as {
        default: {sendNotification: ReturnType<typeof vi.fn>};
      }
    ).default;
    webPushDefault.sendNotification.mockClear();

    // Set reminder time to 2 hours from now UTC
    const futureDate = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const hh = String(futureDate.getUTCHours()).padStart(2, '0');
    const mm = String(futureDate.getUTCMinutes()).padStart(2, '0');
    await setupUserWithWebDevice('UTC', `${hh}:${mm}`);

    const {runDailyReminderSweep} = await import(
      '../../src/workers/system/daily-reminder'
    );
    await runDailyReminderSweep();
    expect(webPushDefault.sendNotification).not.toHaveBeenCalled();
  });

  it('sends within the 60-minute window', async () => {
    const webPushModule = await import('web-push');
    const webPushDefault = (
      webPushModule as unknown as {
        default: {sendNotification: ReturnType<typeof vi.fn>};
      }
    ).default;
    webPushDefault.sendNotification.mockClear();
    webPushDefault.sendNotification.mockResolvedValue({});

    // Set reminder time to 30 min ago UTC (within window)
    const pastDate = new Date(Date.now() - 30 * 60 * 1000);
    const hh = String(pastDate.getUTCHours()).padStart(2, '0');
    const mm = String(pastDate.getUTCMinutes()).padStart(2, '0');
    await setupUserWithWebDevice('UTC', `${hh}:${mm}`);

    const {runDailyReminderSweep} = await import(
      '../../src/workers/system/daily-reminder'
    );
    await runDailyReminderSweep();
    expect(webPushDefault.sendNotification).toHaveBeenCalledOnce();
  });

  it('does not send after 60-minute window', async () => {
    const webPushModule = await import('web-push');
    const webPushDefault = (
      webPushModule as unknown as {
        default: {sendNotification: ReturnType<typeof vi.fn>};
      }
    ).default;
    webPushDefault.sendNotification.mockClear();

    // Set reminder time to 90 min ago UTC (past window)
    const pastDate = new Date(Date.now() - 90 * 60 * 1000);
    const hh = String(pastDate.getUTCHours()).padStart(2, '0');
    const mm = String(pastDate.getUTCMinutes()).padStart(2, '0');
    await setupUserWithWebDevice('UTC', `${hh}:${mm}`);

    const {runDailyReminderSweep} = await import(
      '../../src/workers/system/daily-reminder'
    );
    await runDailyReminderSweep();
    expect(webPushDefault.sendNotification).not.toHaveBeenCalled();
  });

  it('does not send if already sent today', async () => {
    const webPushModule = await import('web-push');
    const webPushDefault = (
      webPushModule as unknown as {
        default: {sendNotification: ReturnType<typeof vi.fn>};
      }
    ).default;
    webPushDefault.sendNotification.mockClear();

    // Set reminder time to 30 min ago UTC (within window), but already sent today
    const pastDate = new Date(Date.now() - 30 * 60 * 1000);
    const hh = String(pastDate.getUTCHours()).padStart(2, '0');
    const mm = String(pastDate.getUTCMinutes()).padStart(2, '0');
    const user = await setupUserWithWebDevice('UTC', `${hh}:${mm}`);

    // Mark as already sent today
    const todayUTC = new Date().toISOString().split('T')[0];
    await NotificationPreferences.updateOne(
      {user_id: String(user._id)},
      {$set: {'daily_reminder.last_sent_date': todayUTC}},
    );

    const {runDailyReminderSweep} = await import(
      '../../src/workers/system/daily-reminder'
    );
    await runDailyReminderSweep();
    expect(webPushDefault.sendNotification).not.toHaveBeenCalled();
  });

  it('is idempotent across overlapping runs', async () => {
    const webPushModule = await import('web-push');
    const webPushDefault = (
      webPushModule as unknown as {
        default: {sendNotification: ReturnType<typeof vi.fn>};
      }
    ).default;
    webPushDefault.sendNotification.mockClear();
    webPushDefault.sendNotification.mockResolvedValue({});

    // Set reminder time to 30 min ago UTC (within window)
    const pastDate = new Date(Date.now() - 30 * 60 * 1000);
    const hh = String(pastDate.getUTCHours()).padStart(2, '0');
    const mm = String(pastDate.getUTCMinutes()).padStart(2, '0');
    await setupUserWithWebDevice('UTC', `${hh}:${mm}`);

    const {runDailyReminderSweep} = await import(
      '../../src/workers/system/daily-reminder'
    );
    await runDailyReminderSweep();
    await runDailyReminderSweep(); // second run should be a no-op
    // Should only be called once despite two sweep runs
    expect(webPushDefault.sendNotification).toHaveBeenCalledOnce();
  });
});

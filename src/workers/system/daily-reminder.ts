import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import NotificationPreferences from '../../module/database/model/notification-preferences';
import PushDevice from '../../module/database/model/push-device';
import {sendWebPush} from '../../services/web-push-sender';
import logger from '../../utils/logger';

dayjs.extend(utc);
dayjs.extend(timezone);

function localDateString(tz: string): string {
  return dayjs().tz(tz).format('YYYY-MM-DD');
}

function localMinutes(tz: string): number {
  const now = dayjs().tz(tz);
  return now.hour() * 60 + now.minute();
}

function parseTimeMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

export async function runDailyReminderSweep(): Promise<void> {
  // Find users with daily reminder enabled who have web devices
  const usersWithWebDevices = await PushDevice.distinct('user_id', {
    platform: 'web',
    enabled: true,
  });

  if (!usersWithWebDevices.length) return;

  const prefs = await NotificationPreferences.find({
    user_id: {$in: usersWithWebDevices},
    'daily_reminder.enabled': true,
  }).lean();

  if (!prefs.length) return;

  for (const pref of prefs) {
    const {time, timezone: tz, last_sent_date} = pref.daily_reminder;
    const todayLocal = localDateString(tz);

    // Skip if already sent today
    if (last_sent_date === todayLocal) continue;

    const targetMinutes = parseTimeMinutes(time);
    const currentMinutes = localMinutes(tz);
    const diff = currentMinutes - targetMinutes;

    // Must be within [0, 60) minute window
    if (diff < 0 || diff >= 60) continue;

    // Atomic update: claim this user's send slot
    const updated = await NotificationPreferences.findOneAndUpdate(
      {
        user_id: pref.user_id,
        'daily_reminder.last_sent_date': last_sent_date, // ensures idempotency
      },
      {$set: {'daily_reminder.last_sent_date': todayLocal}},
      {new: false},
    );
    if (!updated) {
      // Another process already sent; skip
      continue;
    }

    // Send to all enabled web devices for this user
    const devices = await PushDevice.find({
      user_id: pref.user_id,
      platform: 'web',
      enabled: true,
    })
      .select('+push_token')
      .lean();

    for (const device of devices) {
      const result = await sendWebPush(device.push_token, {
        title: "Time for today's reflection",
        body: 'Take a minute to save something from your day.',
        url: '/overview',
        tag: 'daily-reflection',
      });
      if (result.expired) {
        await PushDevice.updateOne(
          {_id: device._id},
          {$set: {enabled: false}, $unset: {push_token: 1}},
        );
        logger.info(
          {installationId: device.installation_id},
          'Web push device disabled (expired) during reminder sweep',
        );
      }
    }
  }
}

import NotificationPreferences, {
  INotificationPreferences,
} from '../../database/model/notification-preferences';
import type {
  IUpdateNotificationPreferences,
  NotificationPreferencesDto,
} from './interface';

const DEFAULT_PREFS = {
  enabled: false,
  time: '20:30',
  timezone: 'UTC',
};

function toDto(doc: INotificationPreferences): NotificationPreferencesDto {
  return {
    daily_reminder: {
      enabled: doc.daily_reminder.enabled,
      time: doc.daily_reminder.time,
      timezone: doc.daily_reminder.timezone,
    },
  };
}

export async function getPreferences(userId: string) {
  const doc = await NotificationPreferences.findOne({user_id: userId}).lean();
  if (!doc) {
    return {
      message: 'Notification preferences retrieved',
      data: {daily_reminder: {...DEFAULT_PREFS}},
    };
  }
  return {
    message: 'Notification preferences retrieved',
    data: toDto(doc),
  };
}

export async function updatePreferences(
  userId: string,
  payload: IUpdateNotificationPreferences,
) {
  const doc = await NotificationPreferences.findOneAndUpdate(
    {user_id: userId},
    {
      $set: {
        'daily_reminder.enabled': payload.daily_reminder.enabled,
        'daily_reminder.time': payload.daily_reminder.time,
        'daily_reminder.timezone': payload.daily_reminder.timezone,
      },
    },
    {new: true, upsert: true, setDefaultsOnInsert: true},
  );
  return {
    message: 'Notification preferences updated',
    data: toDto(doc),
  };
}

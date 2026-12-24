import {model, Schema} from 'mongoose';

export interface INotificationPreferences {
  user_id: string;
  daily_reminder: {
    enabled: boolean;
    time: string; // "HH:mm" format
    timezone: string; // IANA timezone
    last_sent_date: string | null; // "YYYY-MM-DD" in user's timezone
  };
  created_at: Date;
  updated_at: Date;
}

const notificationPreferencesSchema = new Schema<INotificationPreferences>(
  {
    user_id: {type: String, required: true, unique: true, index: true},
    daily_reminder: {
      enabled: {type: Boolean, required: true, default: false},
      time: {type: String, required: true, default: '20:30'},
      timezone: {type: String, required: true, default: 'UTC'},
      last_sent_date: {type: String, default: null},
    },
  },
  {timestamps: {createdAt: 'created_at', updatedAt: 'updated_at'}},
);

const NotificationPreferences = model<INotificationPreferences>(
  'notification_preferences',
  notificationPreferencesSchema,
);
export default NotificationPreferences;

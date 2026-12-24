export interface IUpdateNotificationPreferences {
  daily_reminder: {
    enabled: boolean;
    time: string;
    timezone: string;
  };
}

export interface NotificationPreferencesDto {
  daily_reminder: {
    enabled: boolean;
    time: string;
    timezone: string;
  };
}

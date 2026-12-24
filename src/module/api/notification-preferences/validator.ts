import {body} from 'express-validator';

function isValidIANATimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, {timeZone: tz});
    return true;
  } catch {
    return false;
  }
}

export const updatePreferences = [
  body('daily_reminder')
    .isObject()
    .withMessage('daily_reminder must be an object'),
  body('daily_reminder.enabled')
    .isBoolean()
    .withMessage('daily_reminder.enabled must be a boolean'),
  body('daily_reminder.time')
    .isString()
    .matches(/^([01]\d|2[0-3]):([0-5]\d)$/)
    .withMessage('daily_reminder.time must be HH:mm (00:00–23:59)'),
  body('daily_reminder.timezone')
    .isString()
    .custom((value: string) => {
      if (!isValidIANATimezone(value)) {
        throw new Error(
          'daily_reminder.timezone must be a valid IANA timezone',
        );
      }
      return true;
    }),
];

import {body, param} from 'express-validator';

const installationId = param('installationId')
  .isString()
  .trim()
  .isLength({min: 1, max: 200})
  .matches(/^[\x20-\x7e]+$/)
  .withMessage('Installation ID must be printable text');

function isValidWebSubscription(value: string): boolean {
  try {
    const sub = JSON.parse(value) as {
      endpoint?: unknown;
      keys?: {p256dh?: unknown; auth?: unknown};
    };
    if (typeof sub.endpoint !== 'string') return false;
    if (!sub.endpoint.startsWith('https://')) return false;
    if (!sub.keys || typeof sub.keys !== 'object') return false;
    if (typeof sub.keys.p256dh !== 'string' || !sub.keys.p256dh) return false;
    if (typeof sub.keys.auth !== 'string' || !sub.keys.auth) return false;
    return true;
  } catch {
    return false;
  }
}

export const registerPushDevice = [
  installationId,
  body('platform')
    .isIn(['ios', 'android', 'web'])
    .withMessage('Platform must be ios, android, or web'),
  body('push_token')
    .isString()
    .trim()
    .isLength({min: 1, max: 4096})
    .withMessage('Push token is required')
    .custom((value: string, {req}) => {
      if (req.body?.platform === 'web') {
        if (!isValidWebSubscription(value)) {
          throw new Error(
            'Web push_token must be a valid PushSubscription JSON with https endpoint and p256dh/auth keys',
          );
        }
      }
      return true;
    }),
];

export const disablePushDevice = [installationId];

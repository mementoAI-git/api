import webPush from 'web-push';
import {VAPID_SUBJECT} from '../utils/config';
import logger from '../utils/logger';

/** Reads from process.env at call time so tests can inject keys without re-importing. */
export function isWebPushConfigured(): boolean {
  return !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}

let configured = false;
export function ensureWebPushConfigured(): void {
  if (configured) return;
  if (!isWebPushConfigured()) return;
  webPush.setVapidDetails(
    VAPID_SUBJECT ?? 'mailto:noreply@mymemento.io',
    process.env.VAPID_PUBLIC_KEY!,
    process.env.VAPID_PRIVATE_KEY!,
  );
  configured = true;
}

/** Reset the configured state (for tests that set VAPID keys after module load). */
export function resetWebPushConfig(): void {
  configured = false;
}

export interface WebPushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

/** Returns true on success, false on permanent failure (404/410 → caller should disable device). */
export async function sendWebPush(
  subscriptionJson: string,
  payload: WebPushPayload,
): Promise<{ok: boolean; expired: boolean}> {
  ensureWebPushConfigured();
  if (!isWebPushConfigured()) {
    return {ok: false, expired: false};
  }
  let subscription: webPush.PushSubscription;
  try {
    subscription = JSON.parse(subscriptionJson) as webPush.PushSubscription;
  } catch {
    logger.warn({}, 'Web push: failed to parse subscription JSON');
    return {ok: false, expired: false};
  }
  try {
    await webPush.sendNotification(subscription, JSON.stringify(payload));
    return {ok: true, expired: false};
  } catch (err: unknown) {
    const statusCode = (err as {statusCode?: number}).statusCode;
    const expired = statusCode === 404 || statusCode === 410;
    logger.warn({statusCode, tag: payload.tag}, 'Web push delivery failed');
    return {ok: false, expired};
  }
}

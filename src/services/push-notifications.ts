import PushDevice from '../module/database/model/push-device';
import logger from '../utils/logger';
import {sendWebPush} from './web-push-sender';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  data?: Record<string, unknown>;
  /** If set, only send to these platforms. Default: all enabled platforms. */
  platforms?: Array<'ios' | 'android' | 'web'>;
}

export async function sendPushToUser(
  userId: string,
  payload: PushPayload,
): Promise<void> {
  const platforms = payload.platforms;
  const filter: Record<string, unknown> = {user_id: userId, enabled: true};
  if (platforms?.length) filter.platform = {$in: platforms};

  const devices = await PushDevice.find(filter).select('+push_token').lean();
  if (!devices.length) return;

  const mobileDevices = devices.filter(
    d => d.platform === 'ios' || d.platform === 'android',
  );
  const webDevices = devices.filter(d => d.platform === 'web');

  // Mobile via Expo
  if (mobileDevices.length > 0) {
    try {
      const response = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(
          mobileDevices.map(device => ({
            to: device.push_token,
            title: payload.title,
            body: payload.body,
            data: payload.data ?? {},
            sound: 'default',
          })),
        ),
      });
      if (!response.ok) {
        logger.warn(
          {userId, status: response.status},
          'Mobile push notifications were not accepted',
        );
      }
    } catch (error) {
      logger.warn(
        {
          userId,
          errorCode: error instanceof Error ? error.name : 'push_failed',
        },
        'Mobile push notifications failed',
      );
    }
  }

  // Web via web-push
  for (const device of webDevices) {
    const result = await sendWebPush(device.push_token, {
      title: payload.title,
      body: payload.body,
      url: payload.url,
      tag: payload.tag,
    });
    if (result.expired) {
      // Disable the device on 404/410
      await PushDevice.updateOne(
        {_id: device._id},
        {$set: {enabled: false}, $unset: {push_token: 1}},
      );
      logger.info(
        {installationId: device.installation_id},
        'Web push device disabled after expired subscription',
      );
    }
  }
}

export async function sendCapsuleReadyPush(
  userId: string,
  capsuleId: string,
): Promise<void> {
  await sendPushToUser(userId, {
    title: 'A time capsule is ready',
    body: 'Open Memento to see what was saved for you.',
    // The web app has no page for received capsules yet; /capsule/view needs an email token.
    url: '/overview',
    tag: `capsule-${capsuleId}`,
    data: {type: 'capsule_received', capsule_id: capsuleId},
  });
}

import File from '../module/database/model/file';
import logger from '../utils/logger';
import type {PublicUser} from '../contracts/public-user';
import {signFileUrl} from './storage/file-capability';

const DAY_SECONDS = 24 * 60 * 60;

/** Expires at the end of tomorrow (UTC), so the link stays the same all day. */
function secondsUntilEndOfTomorrow(): number {
  const now = Math.floor(Date.now() / 1000);
  return (Math.floor(now / DAY_SECONDS) + 2) * DAY_SECONDS - now;
}

/**
 * Fills in `picture_url` for the member's own profile. `picture` holds either a
 * full URL (Google, generated) or the name of an uploaded file, and uploaded
 * files only open with a signed link.
 */
export async function withPictureUrl(user: PublicUser): Promise<PublicUser> {
  const {picture} = user;
  if (!picture) return user;
  if (/^https?:\/\//i.test(picture)) return {...user, picture_url: picture};
  try {
    const file = await File.findActiveOne({name: picture, user: user._id});
    if (!file) return user;
    const {url} = signFileUrl({
      fileId: file.id,
      objectKey: file.name,
      variant: 'original',
      ttlSeconds: secondsUntilEndOfTomorrow(),
    });
    return {...user, picture_url: url};
  } catch (error) {
    // A missing photo must never stop someone signing in or loading their profile.
    logger.warn({err: error, userId: user._id}, 'Profile photo link failed');
    return user;
  }
}

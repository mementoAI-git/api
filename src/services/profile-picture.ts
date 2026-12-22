import File from '../module/database/model/file';
import logger from '../utils/logger';
import type {PublicUser} from '../contracts/public-user';
import {signFileUrl} from './storage/file-capability';

const DAY_SECONDS = 24 * 60 * 60;
const FULL_URL = /^https?:\/\//i;

/** Expires at the end of tomorrow (UTC), so the link stays the same all day. */
function secondsUntilEndOfTomorrow(): number {
  const now = Math.floor(Date.now() / 1000);
  return (Math.floor(now / DAY_SECONDS) + 2) * DAY_SECONDS - now;
}

/** A member's photo or banner: a full URL, or the name of a file they uploaded. */
export type ProfilePhoto = {user: unknown; picture?: string | null};

/**
 * Links that open these profile photos and banners, in the same order. Uploaded
 * files only open with a signed link, and only the member's own files are
 * linked. Null when there is no photo or its file is gone.
 */
export async function profilePhotoUrls(
  photos: ProfilePhoto[],
): Promise<Array<string | null>> {
  const uploaded = photos.filter(
    ({picture}) => picture && !FULL_URL.test(picture),
  );
  const links = new Map<string, string>();
  if (uploaded.length) {
    try {
      const files = await File.find({
        name: {$in: uploaded.map(({picture}) => picture)},
        user: {$in: uploaded.map(({user}) => String(user))},
        deleted: {$ne: true},
      }).select('name user');
      for (const file of files) {
        const {url} = signFileUrl({
          fileId: file.id,
          objectKey: file.name,
          variant: 'original',
          ttlSeconds: secondsUntilEndOfTomorrow(),
        });
        links.set(`${file.user}/${file.name}`, url);
      }
    } catch (error) {
      // A missing photo must never stop sign-in or a list from loading.
      logger.warn({err: error}, 'Profile photo links failed');
    }
  }
  return photos.map(({user, picture}) => {
    if (!picture) return null;
    if (FULL_URL.test(picture)) return picture;
    return links.get(`${String(user)}/${picture}`) ?? null;
  });
}

/** Fills in the photo and banner links on the member's own profile. */
export async function withPhotoUrls(user: PublicUser): Promise<PublicUser> {
  const [picture, banner] = await profilePhotoUrls([
    {user: user._id, picture: user.picture},
    {user: user._id, picture: user.banner},
  ]);
  return {
    ...user,
    picture_url: picture ?? user.picture_url,
    banner_url: banner ?? user.banner_url,
  };
}

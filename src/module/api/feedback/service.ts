import {BadRequestException} from '../../../utils/service-error';
import Feedback from '../../database/model/feedback';
import mail from '../../mail';
import discord from '../../../services/discord';
import {getProfile} from '../user/service';
import File, {type IFile} from '../../database/model/file';
import * as storage from '../../../services/storage';
import {DEFAULT_STORAGE_PROVIDER} from '../../../utils/constant';
import logger from '../../../utils/logger';
import type {
  FeedbackAttachment,
  INotifyTeamFeedback,
} from '../../mail/interface';
import type {CreateFeedbackBody} from './validator';

/** Discord takes up to 25 MB per message; keep each image well under it. */
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

type ScreenshotFile = Pick<IFile, 'name' | 'type' | 'provider'> & {
  _id: unknown;
};

/** Read each screenshot from storage so the team gets the image itself, not a link that needs signing. */
async function loadAttachments(
  files: ScreenshotFile[],
): Promise<FeedbackAttachment[]> {
  const loaded = await Promise.all(
    files.map(async (file, index) => {
      try {
        const response = await storage.getFile(
          file.name,
          undefined,
          file.provider ?? DEFAULT_STORAGE_PROVIDER,
          file.type,
        );
        if (!response.Body) return null;
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
          size += chunk.length;
          if (size > MAX_ATTACHMENT_BYTES) {
            logger.warn(
              {fileId: String(file._id), size},
              'Feedback screenshot too large to attach',
            );
            return null;
          }
          chunks.push(Buffer.from(chunk));
        }
        const base = file.name.split('/').pop() || `screenshot-${index + 1}`;
        const attachment: FeedbackAttachment = {
          filename: base,
          content: Buffer.concat(chunks),
          contentType: file.type || 'image/jpeg',
        };
        return attachment;
      } catch (error) {
        logger.error(
          {error, fileId: String(file._id)},
          'Could not read feedback screenshot',
        );
        return null;
      }
    }),
  );
  return loaded.filter((item): item is FeedbackAttachment => item !== null);
}

/** Email and post to Discord in the background; the response never waits for them. */
async function notifyTeam(
  payload: Omit<INotifyTeamFeedback, 'attachments'>,
  files: ScreenshotFile[],
) {
  const attachments = await loadAttachments(files);
  await Promise.allSettled([
    mail.notifyTeamFeedback({...payload, attachments}),
    discord.notifyFeedback({...payload, attachments}),
  ]);
}

export async function createFeedback(
  payload: CreateFeedbackBody,
  user_id: string,
) {
  const {
    type,
    email,
    message,
    screenshot: screenshotId,
    screenshots: rawScreenshots,
  } = payload;
  const requestedScreenshots =
    Array.isArray(rawScreenshots) && rawScreenshots.length > 0
      ? rawScreenshots
      : screenshotId
        ? [screenshotId]
        : [];
  const screenshots = [...new Set(requestedScreenshots)];
  const primaryScreenshot = screenshots[0] || screenshotId;
  const {data: user} = await getProfile(user_id);

  const screenshotFiles = screenshots.length
    ? await File.find({
        _id: {$in: screenshots},
        user: user_id,
        deleted: {$ne: true},
        type: /^image\//i,
      })
        .select('_id name type provider')
        .lean()
    : [];

  if (screenshotFiles.length !== screenshots.length) {
    throw new BadRequestException('One or more screenshots are unavailable.');
  }

  const feedback = await Feedback.create({
    type,
    email,
    message,
    screenshot: primaryScreenshot,
    screenshots,
    user: user_id,
  });

  if (!feedback) {
    throw new BadRequestException('Unable to save feedback');
  }

  // Keep the order the screenshots were attached in.
  const orderedFiles = screenshots
    .map(id => screenshotFiles.find(file => String(file._id) === id))
    .filter((file): file is (typeof screenshotFiles)[number] => Boolean(file));

  void mail.sendFeedbackConfirmation({
    name: user?.fullname ?? 'Anonymous',
    email,
    type,
    message,
  });
  void notifyTeam(
    {
      name: user?.fullname ?? 'Anonymous',
      email: email ?? '',
      type,
      message,
      feedbackId: feedback.id,
    },
    orderedFiles,
  );

  return {
    message: 'Feedback Sent Successfully',
    data: feedback,
  };
}

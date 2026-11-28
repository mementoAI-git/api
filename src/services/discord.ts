import {DISCORD_FEEDBACK_WEBHOOK_URL} from '../utils/config';
import logger from '../utils/logger';
import {
  FeedbackAttachment,
  INotifyTeamFeedback,
} from '../module/mail/interface';

const TYPE_COLORS: Record<string, number> = {
  Bug: 0xed4245,
  'Feature Request': 0x5865f2,
  'UI/UX Issue': 0x9c59b6,
  'General Feedback': 0x23a559,
  Other: 0x80848e,
};

function extensionFor(file: FeedbackAttachment): string {
  const fromName = /\.([a-z0-9]{2,5})$/i.exec(file.filename)?.[1];
  if (fromName) return fromName.toLowerCase();
  const fromType = /^image\/([a-z0-9]+)/i.exec(file.contentType)?.[1];
  return fromType === 'jpeg' ? 'jpg' : (fromType ?? 'jpg');
}

class DiscordService {
  async notifyFeedback(payload: INotifyTeamFeedback): Promise<void> {
    if (!DISCORD_FEEDBACK_WEBHOOK_URL) {
      logger.warn(
        'DISCORD_FEEDBACK_WEBHOOK_URL not set — skipping Discord notification',
      );
      return;
    }

    const {type, message, name, email, attachments, feedbackId} = payload;
    const color = TYPE_COLORS[type] ?? 0x80848e;

    // An embed description holds up to 4096 characters.
    const preview =
      message.length > 4000 ? message.substring(0, 3997) + '...' : message;
    // Discord wants unique, simple file names to reference them from embeds.
    const files = attachments.map((file, index) => ({
      ...file,
      filename: `screenshot-${index + 1}.${extensionFor(file)}`,
    }));
    const [first, ...rest] = files;

    const body = {
      username: 'Memento',
      embeds: [
        {
          color,
          title: type,
          description: preview,
          fields: [
            {name: 'From', value: `${name}\n${email}`, inline: true},
            {name: 'Feedback ID', value: `\`${feedbackId}\``, inline: true},
          ],
          image: first ? {url: `attachment://${first.filename}`} : undefined,
          footer: {text: 'Memento Feedback'},
          timestamp: new Date().toISOString(),
        },
        // Each further screenshot shows as its own image under the message.
        ...rest.map(file => ({
          color,
          image: {url: `attachment://${file.filename}`},
        })),
      ],
      attachments: files.map((file, index) => ({
        id: index,
        filename: file.filename,
      })),
    };

    const form = new FormData();
    form.append('payload_json', JSON.stringify(body));
    files.forEach((file, index) => {
      form.append(
        `files[${index}]`,
        new Blob([new Uint8Array(file.content)], {type: file.contentType}),
        file.filename,
      );
    });

    try {
      const res = await fetch(DISCORD_FEEDBACK_WEBHOOK_URL, {
        method: 'POST',
        body: form,
      });

      if (!res.ok) {
        logger.error(
          `Discord webhook error ${res.status}: ${await res.text()}`,
        );
      }
    } catch (error) {
      logger.error(error, 'Failed to send Discord feedback notification');
    }
  }
}

export default new DiscordService();

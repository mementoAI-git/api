import {Readable} from 'stream';
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';

const getFile = vi.hoisted(() => vi.fn());
vi.mock('../../src/services/storage', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/services/storage')>()),
  getFile,
}));
vi.mock('../../src/utils/config', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/utils/config')>()),
  DISCORD_FEEDBACK_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/test',
  SUPPORT_MAILS: ['support@example.com'],
}));
vi.mock('../../src/module/api/user/service', () => ({
  getProfile: vi.fn(async (userId: string) => ({
    message: 'Profile retrieved',
    data: {id: userId, fullname: 'Test User'},
  })),
}));

import mail from '../../src/module/mail';
import discord from '../../src/services/discord';
import {createFeedback} from '../../src/module/api/feedback/service';
import File from '../../src/module/database/model/file';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestReplicaSet,
} from '../helpers/database';
import {createUserFixture} from '../helpers/factories';

const PNG = Buffer.from('fake-png-bytes');

describe('feedback team notifications', () => {
  beforeAll(connectTestReplicaSet);
  afterEach(async () => {
    vi.restoreAllMocks();
    getFile.mockReset();
    await clearTestDatabase();
  });
  afterAll(closeTestDatabase);

  it('emails support plain text with every screenshot attached, and posts them to Discord', async () => {
    const user = await createUserFixture();
    const files = await File.create(
      [1, 2].map(index => ({
        user: user.id,
        name: `feedback/shot-${index}.png`,
        type: 'image/png',
        size: PNG.length,
        access_mode: 'signed_only',
      })),
    );
    getFile.mockImplementation(async () => ({Body: Readable.from([PNG])}));
    const send = vi.spyOn(mail, 'send').mockResolvedValue(true);
    vi.spyOn(mail, 'sendFeedbackConfirmation').mockResolvedValue();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, {status: 204}));

    await createFeedback(
      {
        type: 'Bug',
        email: user.email,
        message: 'The save button does nothing',
        screenshots: files.map(file => String(file._id)),
      },
      user.id,
    );

    await vi.waitFor(() => {
      expect(send).toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalled();
    });

    const email = send.mock.calls[0][0];
    expect(email.html).toBeUndefined();
    expect(email.text).toContain('The save button does nothing');
    expect(email.text).toContain(`From: Test User <${user.email}>`);
    expect(email.attachments).toEqual([
      {filename: 'shot-1.png', content: PNG, contentType: 'image/png'},
      {filename: 'shot-2.png', content: PNG, contentType: 'image/png'},
    ]);

    const [, init] = fetchMock.mock.calls[0];
    const form = init?.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    const body = JSON.parse(String(form.get('payload_json')));
    expect(body.embeds[0].description).toBe('The save button does nothing');
    expect(body.embeds[0].image.url).toBe('attachment://screenshot-1.png');
    expect(body.embeds[1].image.url).toBe('attachment://screenshot-2.png');
    expect((form.get('files[0]') as File | null)?.name).toBe(
      'screenshot-1.png',
    );
    expect(form.get('files[1]')).toBeTruthy();
  });

  it('still notifies the team when a screenshot cannot be read', async () => {
    const user = await createUserFixture();
    const file = await File.create({
      user: user.id,
      name: 'feedback/missing.png',
      type: 'image/png',
      size: 1,
    });
    getFile.mockRejectedValue(new Error('gone'));
    const send = vi.spyOn(mail, 'send').mockResolvedValue(true);
    vi.spyOn(mail, 'sendFeedbackConfirmation').mockResolvedValue();
    const notify = vi.spyOn(discord, 'notifyFeedback').mockResolvedValue();

    await createFeedback(
      {
        type: 'Bug',
        email: user.email,
        message: 'Screenshot went missing',
        screenshots: [String(file._id)],
      },
      user.id,
    );

    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    expect(send.mock.calls[0][0].attachments).toEqual([]);
    await vi.waitFor(() => expect(notify).toHaveBeenCalled());
  });
});

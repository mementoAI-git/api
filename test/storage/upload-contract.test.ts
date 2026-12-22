import {beforeEach, describe, expect, it, vi} from 'vitest';

const {uploadToS3} = vi.hoisted(() => ({
  uploadToS3: vi.fn(async (key: string) => ({
    key,
    location: `https://provider.invalid/${key}`,
  })),
}));

vi.mock('../../src/services/storage/s3', () => ({
  uploadToS3,
}));

import File from '../../src/module/database/model/file';
import sharp from 'sharp';
import {uploadFile} from '../../src/services/storage';

describe('stored file contract', () => {
  beforeEach(() => uploadToS3.mockClear());

  it('keeps legacy records public until the measured backfill', () => {
    const legacy = new File({
      user: '507f1f77bcf86cd799439011',
      name: 'legacy.txt',
      type: 'text/plain',
      size: 4,
    });

    expect(legacy.access_mode).toBe('legacy_public');
    expect(legacy.thumbnail_key).toBeNull();
  });

  it('marks every new upload signed-only and stores object identity', async () => {
    const uploaded = await uploadFile(
      {
        fieldname: 'file',
        originalname: 'note.txt',
        encoding: '7bit',
        mimetype: 'text/plain',
        size: 4,
        buffer: Buffer.from('note'),
        stream: null as never,
        destination: '',
        filename: '',
        path: '',
      },
      '507f1f77bcf86cd799439011',
    );

    expect(uploaded).toMatchObject({
      access_mode: 'signed_only',
      thumbnail_key: null,
      name: expect.any(String),
      provider: 's3',
    });
  });

  // Phones save portraits sideways with an EXIF tag saying how to turn them.
  it.each(['jpeg', 'png', 'webp'] as const)(
    'stores a tagged portrait %s upright, thumbnail included',
    async format => {
      // Stored 60x40, red on its left. Orientation 6 turns it clockwise: red on top.
      const buffer = await sharp({
        create: {width: 60, height: 40, channels: 3, background: '#00f'},
      })
        .composite([
          {
            input: {
              create: {width: 30, height: 40, channels: 3, background: '#f00'},
            },
            left: 0,
            top: 0,
          },
        ])
        .withMetadata({orientation: 6})
        .toFormat(format)
        .toBuffer();
      expect((await sharp(buffer).metadata()).orientation).toBe(6);

      const uploaded = await uploadFile(
        {
          fieldname: 'file',
          originalname: `portrait.${format}`,
          encoding: '7bit',
          mimetype: `image/${format}`,
          size: buffer.length,
          buffer,
          stream: null as never,
          destination: '',
          filename: '',
          path: '',
        },
        '507f1f77bcf86cd799439011',
      );

      expect(uploaded).toMatchObject({width: 40, height: 60});
      const stored = (
        uploadToS3.mock.calls as unknown as [string, Buffer][]
      ).map(([, body]) => body);
      expect(stored).toHaveLength(2);
      for (const body of stored) {
        const {data, info} = await sharp(body)
          .raw()
          .toBuffer({resolveWithObject: true});
        expect([info.width, info.height]).toEqual([40, 60]);
        const top = (5 * info.width + 20) * info.channels;
        const bottom = (55 * info.width + 20) * info.channels;
        expect(data[top]).toBeGreaterThan(200);
        expect(data[bottom]).toBeLessThan(60);
      }
    },
  );
});

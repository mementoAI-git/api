import {afterAll, afterEach, beforeAll, describe, expect, it} from 'vitest';
import dayjs from 'dayjs';
import Beneficiary from '../../src/module/database/model/beneficiary';
import File from '../../src/module/database/model/file';
import PublicProfile from '../../src/module/database/model/public-profile';
import * as beneficiaries from '../../src/module/api/beneficiary/service';
import * as people from '../../src/module/api/people/service';
import {resolveFileRequest} from '../../src/module/api/file/service';
import {
  getPublicProfile,
  publishProfile,
} from '../../src/module/api/public-profile/service';
import {getProfile} from '../../src/module/api/user/service';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestDatabase,
} from '../helpers/database';
import {createUserFixture} from '../helpers/factories';

const upload = (name: string, user: string) =>
  File.create({
    name,
    user,
    type: 'image/jpeg',
    size: 10,
    access_mode: 'signed_only',
  });

/** The link is accepted by the same check the file endpoint uses. */
async function expectOpens(link: unknown, name: string) {
  const url = new URL(String(link));
  expect(decodeURIComponent(url.pathname)).toBe(`/files/${name}`);
  const {file} = await resolveFileRequest(
    name,
    Object.fromEntries(url.searchParams),
  );
  expect(file.name).toBe(name);
}

describe('profile photo and banner links', () => {
  beforeAll(connectTestDatabase);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  it('opens an uploaded banner on the profile', async () => {
    const user = await createUserFixture({banner: 'cover.webp'});
    await upload('cover.webp', user.id);
    const {data} = await getProfile(user.id);
    await expectOpens(data.banner_url, 'cover.webp');
  });

  it("opens a connection's uploaded photo in both people lists", async () => {
    const viewer = await createUserFixture();
    const friend = await createUserFixture({picture: 'friend.jpg'});
    await upload('friend.jpg', friend.id);
    await Beneficiary.create({
      name: 'Friend',
      email: friend.email,
      relationship: 'friend',
      benefactor: viewer.id,
      user: friend.id,
      status: 'accepted',
    });

    const list = await people.list(viewer.id);
    await expectOpens(list.connections[0].avatar_url, 'friend.jpg');

    const {data} = await beneficiaries.list({page: 1, limit: 10}, viewer.id);
    const shown = data.docs[0].user as unknown as {picture_url: string};
    await expectOpens(shown.picture_url, 'friend.jpg');
  });

  it("opens the inviter's uploaded photo on an invite", async () => {
    const inviter = await createUserFixture({picture: 'inviter.jpg'});
    await upload('inviter.jpg', inviter.id);
    const invite = await Beneficiary.create({
      name: 'Guest',
      email: 'guest@example.com',
      relationship: 'friend',
      benefactor: inviter.id,
      status: 'pending',
      due_at: dayjs().add(1, 'day').toDate(),
    });
    const {data} = await beneficiaries.getInvite(invite.id);
    const benefactor = JSON.parse(JSON.stringify(data)).benefactor;
    expect(benefactor.first_name).toBe('Test');
    await expectOpens(benefactor.picture_url, 'inviter.jpg');
  });

  it('opens the uploaded photo on a public profile', async () => {
    const user = await createUserFixture({picture: 'my photo.jpg'});
    await upload('my photo.jpg', user.id);
    const {token} = await publishProfile(user.id);
    // What is stored stays a plain address; the link is signed on each read.
    expect((await PublicProfile.findOne({token}))?.picture_url).not.toContain(
      'sig=',
    );
    await expectOpens(
      (await getPublicProfile(token)).picture_url,
      'my photo.jpg',
    );
  });
});

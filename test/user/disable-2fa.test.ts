/**
 * Tests for the disable2FA service: a valid authenticator code or account
 * password is now required before 2FA can be turned off.
 */
import speakeasy from 'speakeasy';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import redis from '../../src/services/redis';
import {disable2FA} from '../../src/module/api/user/service';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestReplicaSet,
} from '../helpers/database';
import {createUserFixture} from '../helpers/factories';
import {hashPassword} from '../../src/utils/helpers';

function fakeRedis() {
  const store = new Map<string, string>();
  vi.spyOn(redis, 'get').mockImplementation(
    (async (key: string) => store.get(key) ?? null) as never,
  );
  vi.spyOn(redis, 'set').mockImplementation((async (
    key: string,
    value: string,
  ) => {
    store.set(key, String(value));
    return 'OK';
  }) as never);
  vi.spyOn(redis, 'del').mockImplementation((async (
    ...keys: (string | string[])[]
  ) => {
    for (const key of keys.flat()) store.delete(key);
    return 1;
  }) as never);
  vi.spyOn(redis, 'getDel').mockImplementation((async (key: string) => {
    const value = store.get(key) ?? null;
    store.delete(key);
    return value;
  }) as never);
  vi.spyOn(redis, 'incr').mockImplementation((async (key: string) => {
    const next = Number(store.get(key) ?? 0) + 1;
    store.set(key, String(next));
    return next;
  }) as never);
  vi.spyOn(redis, 'expire').mockResolvedValue(1 as never);
}

describe('disable2FA', () => {
  beforeAll(connectTestReplicaSet);
  beforeEach(() => {
    vi.restoreAllMocks();
    fakeRedis();
  });
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  const SECRET = speakeasy.generateSecret().base32;

  async function userWith2FA(overrides: Record<string, unknown> = {}) {
    return createUserFixture({
      two_factor: {enabled: true, secret: SECRET},
      password: await hashPassword('Test!Pass1'),
      ...overrides,
    });
  }

  it('disables 2FA with a valid TOTP code', async () => {
    const user = await userWith2FA();
    const code = speakeasy.totp({secret: SECRET, encoding: 'base32'});
    const result = await disable2FA(String(user._id), {code});
    expect(result.message).toMatch(/disabled/i);
  });

  it('disables 2FA with the correct account password', async () => {
    const user = await userWith2FA();
    const result = await disable2FA(String(user._id), {
      password: 'Test!Pass1',
    });
    expect(result.message).toMatch(/disabled/i);
  });

  it('rejects an incorrect TOTP code', async () => {
    const user = await userWith2FA();
    await expect(
      disable2FA(String(user._id), {code: '000000'}),
    ).rejects.toMatchObject({
      message: expect.stringMatching(/code.*incorrect/i),
    });
  });

  it('rejects a wrong password', async () => {
    const user = await userWith2FA();
    await expect(
      disable2FA(String(user._id), {password: 'WrongPass!1'}),
    ).rejects.toMatchObject({
      message: expect.stringMatching(/incorrect password/i),
    });
  });

  it('rejects when neither code nor password is provided', async () => {
    const user = await userWith2FA();
    await expect(disable2FA(String(user._id), {})).rejects.toMatchObject({
      message: expect.stringMatching(/authenticator code or.*password/i),
    });
  });

  it('rejects password proof for an OAuth-only account (no password set)', async () => {
    const user = await userWith2FA({
      password: '',
      providers: ['google'],
    });
    await expect(
      disable2FA(String(user._id), {password: 'anything'}),
    ).rejects.toMatchObject({
      message: expect.stringMatching(/no password.*authenticator code/i),
    });
  });

  it('rejects when 2FA is not enabled', async () => {
    const user = await createUserFixture({
      two_factor: {enabled: false, secret: null},
    });
    await expect(
      disable2FA(String(user._id), {code: '123456'}),
    ).rejects.toMatchObject({
      message: expect.stringMatching(/not enabled/i),
    });
  });
});

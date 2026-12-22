/**
 * Regressions for bugs found by the live web and mobile feature pass.
 */
import {decode} from 'jsonwebtoken';
import speakeasy from 'speakeasy';
import {validationResult} from 'express-validator';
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
import Beneficiary from '../../src/module/database/model/beneficiary';
import AuthSession from '../../src/module/database/model/auth-session';
import {
  acceptInvite,
  getInvite,
} from '../../src/module/api/beneficiary/service';
import {normalizeCapsuleRecipients} from '../../src/module/api/capsule/recipients';
import {setPassword, setup2FA} from '../../src/module/api/user/service';
import {createSession} from '../../src/module/api/auth/session-service';
import * as auth from '../../src/module/api/auth/service';
import memoryValidators from '../../src/module/api/memory/validator';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestReplicaSet,
} from '../helpers/database';
import {createUserFixture} from '../helpers/factories';
import {hashPassword} from '../../src/utils/helpers';

const context = {
  requestId: 'feature-pass',
  client: 'web',
  version: '1.0.0',
  build: '1',
} as const;

/** Redis is off in unit tests; keep the 2FA keys in memory instead. */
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
  return store;
}

describe('feature pass fixes', () => {
  beforeAll(connectTestReplicaSet);
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  describe('accepting an invitation', () => {
    async function pendingInvite(email: string) {
      const inviter = await createUserFixture();
      return Beneficiary.create({
        name: 'Invited Person',
        email,
        relationship: 'Friend',
        status: 'pending',
        access_scope: 'full_vault',
        benefactor: inviter.id,
      });
    }

    it('refuses when a different account is signed in', async () => {
      const invitee = await createUserFixture();
      const someoneElse = await createUserFixture();
      const invite = await pendingInvite(invitee.email);

      await expect(
        acceptInvite({invite_id: invite.id} as never, someoneElse.id),
      ).rejects.toMatchObject({
        message: expect.stringMatching(/different email/),
      });
      expect((await Beneficiary.findById(invite.id))?.status).toBe('pending');
    });

    it('accepts when the invited account is signed in', async () => {
      const invitee = await createUserFixture();
      const invite = await pendingInvite(invitee.email.toUpperCase());

      await acceptInvite({invite_id: invite.id} as never, invitee.id);

      const saved = await Beneficiary.findById(invite.id);
      expect(saved?.status).toBe('accepted');
      expect(String(saved?.user)).toBe(invitee.id);
    });

    it('says a cancelled invitation is unavailable instead of failing', async () => {
      const invite = await pendingInvite('gone@example.com');
      await invite.deleteOne();

      await expect(getInvite(invite.id)).rejects.toMatchObject({
        message: 'This invitation is no longer available',
      });
      await expect(
        acceptInvite({invite_id: invite.id} as never),
      ).rejects.toMatchObject({
        message: 'This invitation is no longer available',
      });
    });
  });

  it('never links a capsule to an account the client names', async () => {
    const sender = await createUserFixture();
    const victim = await createUserFixture();

    const {snapshots} = await normalizeCapsuleRecipients(
      [{email: 'outside@example.com', linked_user_id: victim.id} as never],
      sender.id,
    );

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].linked_user_id).toBeUndefined();
  });

  it('ends other sign-ins when the password changes', async () => {
    const password = await hashPassword('old-password-1');
    const user = await createUserFixture({password});
    const current = await createSession(user, context);
    await createSession(user, context);
    const sid = (decode(current.access_token) as {sid: string}).sid;

    await setPassword(
      {
        current_password: 'old-password-1',
        new_password: 'new-password-2',
      } as never,
      user.id,
      sid,
    );

    const after = await AuthSession.find({user_id: user.id}).lean();
    const live = after.filter(row => !row.revoked_at);
    expect(after).toHaveLength(2);
    expect(live.map(row => row.session_id)).toEqual([sid]);
  });

  it('will not replace the 2FA secret while 2FA is on', async () => {
    const user = await createUserFixture({
      two_factor: {enabled: true, secret: 'paired-secret'},
    } as never);

    await expect(setup2FA(user.id)).rejects.toMatchObject({
      message: expect.stringMatching(/already on/),
    });
    const fresh = await createUserFixture();
    await expect(setup2FA(fresh.id)).resolves.toBeTruthy();
  });

  describe('signing in with 2FA', () => {
    async function pendingLogin(store: Map<string, string>) {
      const user = await createUserFixture({
        two_factor: {enabled: true, secret: 'totp-secret'},
      } as never);
      store.set(
        '2fa:pending:token-1',
        JSON.stringify({userId: user.id, remember_for_30_days: false}),
      );
      return user;
    }

    it('lets the member retry after a wrong code', async () => {
      const store = fakeRedis();
      await pendingLogin(store);
      const verify = vi.spyOn(speakeasy.totp, 'verify').mockReturnValue(false);

      await expect(
        auth.verify2FALogin({two_fa_token: 'token-1', code: '000000'}),
      ).rejects.toMatchObject({message: 'Invalid 2FA code'});

      verify.mockReturnValue(true);
      const result = await auth.verify2FALogin({
        two_fa_token: 'token-1',
        code: '123456',
      });
      expect(result).toBeTruthy();
      expect(store.has('2fa:pending:token-1')).toBe(false);
    });

    it('ends the attempt after five wrong codes', async () => {
      const store = fakeRedis();
      await pendingLogin(store);
      const verify = vi.spyOn(speakeasy.totp, 'verify').mockReturnValue(false);

      for (let attempt = 1; attempt < 5; attempt += 1) {
        await expect(
          auth.verify2FALogin({two_fa_token: 'token-1', code: '000000'}),
        ).rejects.toMatchObject({message: 'Invalid 2FA code'});
      }
      await expect(
        auth.verify2FALogin({two_fa_token: 'token-1', code: '000000'}),
      ).rejects.toMatchObject({message: expect.stringMatching(/Too many/)});

      verify.mockReturnValue(true);
      await expect(
        auth.verify2FALogin({two_fa_token: 'token-1', code: '123456'}),
      ).rejects.toBeTruthy();
    });
  });

  it('rejects a blank title when a story is edited', async () => {
    async function check(body: Record<string, unknown>) {
      const req = {body, params: {id: '507f1f77bcf86cd799439011'}, query: {}};
      for (const rule of memoryValidators.updateMemory as never as {
        run: (r: unknown) => Promise<unknown>;
      }[]) {
        await rule.run(req);
      }
      return validationResult(req as never)
        .array()
        .map(error => error.msg);
    }

    expect(await check({title: '   '})).toContain('Title is required');
    expect(await check({title: 'Sunday bread'})).not.toContain(
      'Title is required',
    );
    expect(await check({body: 'no title sent'})).not.toContain(
      'Title is required',
    );
  });
});

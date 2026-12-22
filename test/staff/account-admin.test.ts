import express from 'express';
import speakeasy from 'speakeasy';
import request from 'supertest';
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import type {RequestContext} from '../../src/contracts/response';
import errorHandler from '../../src/middleware/error-handler';
import {createSession} from '../../src/module/api/auth/session-service';
import {runAccountAction} from '../../src/module/api/staff/account-actions';
import {
  accountDetail,
  accountsSummary,
  listAccounts,
} from '../../src/module/api/staff/operations-service';
import {provisionStaff} from '../../src/module/api/staff/provision';
import staffRoutes from '../../src/module/api/staff/routes';
import AuthSession from '../../src/module/database/model/auth-session';
import LoginEvent from '../../src/module/database/model/login-event';
import StaffAccount from '../../src/module/database/model/staff-account';
import User from '../../src/module/database/model/user';
import mail from '../../src/module/mail';
import {PasswordRecoveryCodes} from '../../src/services/password-recovery';
import {MIGRATIONS} from '../../src/migrations/definitions';
import mongoose from '../../src/module/database/connection';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestReplicaSet,
} from '../helpers/database';
import {createUserFixture} from '../helpers/factories';

const context: RequestContext = {
  requestId: 'test',
  client: 'web',
  version: '1',
  build: '1',
};
const staff = {id: '6b2a920a0ef91c5ffcd861be'};
const origin = 'http://localhost:5174';
const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

describe('staff account administration', () => {
  beforeAll(async () => {
    process.env.STAFF_ORIGIN = origin;
    process.env.STAFF_TOTP_KEY = 'a'.repeat(64);
    await connectTestReplicaSet();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await clearTestDatabase();
  });
  afterAll(closeTestDatabase);

  it('records each sign-in and shows last sign-in and this month’s count', async () => {
    const user = await createUserFixture();
    await createSession(user, context);
    await createSession(user, context);
    await LoginEvent.create({
      user_id: user.id,
      created_at: new Date('2020-01-01T00:00:00Z'),
    });

    const {items} = await listAccounts('', 1);
    expect(items[0]).toMatchObject({
      status: 'active',
      sign_ins_this_month: 2,
    });
    expect(items[0].last_sign_in_at).toBeInstanceOf(Date);
    const summary = await accountsSummary();
    expect(summary).toMatchObject({
      sign_ins_this_month: 2,
      people_signed_in_this_month: 1,
      accounts: {total: 1, active: 1},
    });
  });

  it('suspends: signs out everywhere, refuses sign-in, and can be undone', async () => {
    const user = await createUserFixture();
    await createSession(user, context);

    await runAccountAction(staff, user.id, 'suspend', 'Spam reports');
    expect(
      await AuthSession.countDocuments({user_id: user.id, revoked_at: null}),
    ).toBe(0);
    const suspended = await User.findById(user.id);
    await expect(createSession(suspended!, context)).rejects.toThrow(
      /suspended/,
    );
    expect((await listAccounts('', 1, 'suspended')).total).toBe(1);
    expect((await listAccounts('', 1, 'active')).total).toBe(0);
    await expect(runAccountAction(staff, user.id, 'suspend')).rejects.toThrow(
      /active account/,
    );

    await runAccountAction(staff, user.id, 'unsuspend');
    const restored = await User.findById(user.id);
    await expect(createSession(restored!, context)).resolves.toBeTruthy();

    const detail = await accountDetail(user.id);
    expect(detail.history.map(entry => entry.action)).toEqual([
      'account.unsuspend',
      'account.suspend',
    ]);
    expect(detail.history[1].reason).toBe('Spam reports');
  });

  it('schedules deletion with the grace period and can cancel it', async () => {
    vi.spyOn(mail, 'sendAccountDeactivated').mockResolvedValue(undefined);
    const user = await createUserFixture();

    expect(
      (await runAccountAction(staff, user.id, 'delete', 'Asked by email'))
        .status,
    ).toBe('deleting');
    const scheduled = (await accountDetail(user.id)).account;
    expect(scheduled.status).toBe('deleting');
    expect(scheduled.deletion_scheduled_for).toBeInstanceOf(Date);
    expect((await listAccounts('', 1, 'deleting')).total).toBe(1);
    await expect(runAccountAction(staff, user.id, 'delete')).rejects.toThrow(
      /already/,
    );

    expect(
      (await runAccountAction(staff, user.id, 'cancel-deletion')).status,
    ).toBe('active');
  });

  it('sends the recovery email only to active accounts', async () => {
    vi.spyOn(PasswordRecoveryCodes.prototype, 'issue').mockResolvedValue(
      '012345',
    );
    const send = vi
      .spyOn(mail, 'sendRecoveryCode')
      .mockResolvedValue(undefined);
    const user = await createUserFixture({email: 'member@example.com'});

    await runAccountAction(staff, user.id, 'send-recovery');
    expect(send).toHaveBeenCalledWith(
      'member@example.com',
      expect.anything(),
      '012345',
    );
    await runAccountAction(staff, user.id, 'suspend');
    await expect(
      runAccountAction(staff, user.id, 'send-recovery'),
    ).rejects.toThrow(/active accounts/);
  });

  it('labels fully erased and legacy deleted accounts as deleted', async () => {
    await createUserFixture({purge_status: 'purged', deleted: true});
    await createUserFixture({deleted: true});
    expect((await listAccounts('', 1, 'deleted')).total).toBe(2);
    expect((await accountsSummary()).accounts).toMatchObject({
      total: 0,
      deleted: 2,
    });
  });

  it('only lets staff with accounts:write take actions', async () => {
    const user = await createUserFixture();
    const code = () => speakeasy.totp({secret, encoding: 'base32'});
    await provisionStaff({
      operation: 'create',
      email: 'reader@example.com',
      password: 'a long test-only staff password',
      totpSecret: secret,
      code: code(),
      permissions: ['accounts:read'],
    });
    await StaffAccount.updateOne({}, {$set: {last_totp_step: -1}});
    const server = express();
    server.use(express.json());
    server.use('/staff', staffRoutes);
    server.use(errorHandler);
    const login = await request(server)
      .post('/staff/login')
      .set('Origin', origin)
      .send({email: 'reader@example.com', code: code()});
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    const act = (action: string) =>
      request(server)
        .post(`/staff/accounts/${user.id}/${action}`)
        .set('Origin', origin)
        .set('Cookie', cookie)
        .send({});
    expect((await act('suspend')).status).toBe(403);

    await provisionStaff({
      operation: 'grant',
      email: 'reader@example.com',
      permissions: ['accounts:write'],
    });
    expect((await act('explode')).status).toBe(400);
    expect((await act('suspend')).status).toBe(200);
    expect(
      (
        await request(server)
          .get('/staff/accounts/summary')
          .set('Cookie', cookie)
      ).body.data.accounts.suspended,
    ).toBe(1);
  });

  it('backfills sign-ins from stored sessions, once', async () => {
    const user = await createUserFixture();
    await createSession(user, context);
    await LoginEvent.deleteMany({});
    const migration = MIGRATIONS.find(
      entry => entry.id === '202612220001_login_events_from_sessions',
    )!;
    await migration.up(mongoose.connection.db!);
    await migration.up(mongoose.connection.db!);
    expect(await LoginEvent.countDocuments({user_id: user.id})).toBe(1);
  });
});

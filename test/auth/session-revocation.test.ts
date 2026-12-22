import express from 'express';
import {decode} from 'jsonwebtoken';
import dayjs from 'dayjs';
import request from 'supertest';
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import requestContext from '../../src/middleware/request-context';
import guard from '../../src/middleware/gaurd';
import errorHandler from '../../src/middleware/error-handler';
import {
  createSession,
  revokeSession,
} from '../../src/module/api/auth/session-service';
import {invalidateSecurityState} from '../../src/module/api/auth/security-state';
import {deleteUser} from '../../src/module/api/user/service';
import AuthSession from '../../src/module/database/model/auth-session';
import User from '../../src/module/database/model/user';
import type {RequestContext} from '../../src/contracts/response';
import type {SessionClaims} from '../../src/contracts/session';
import type {IRequest} from '../../src/utils/interface';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestReplicaSet,
} from '../helpers/database';
import {createUserFixture, issueLegacyAccessToken} from '../helpers/factories';

const context: RequestContext = {
  requestId: 'test-request-id',
  client: 'ios',
  version: '2.4.0',
  build: '312',
};

function protectedApp() {
  const app = express();
  app.use(requestContext);
  app.get('/protected', guard, (req, res) => {
    res.status(200).json({id: (req as IRequest).auth?.id});
  });
  app.use(errorHandler);
  return app;
}

async function protectedRequest(token: string) {
  return request(protectedApp())
    .get('/protected')
    .set('Authorization', `Bearer ${token}`);
}

describe('session revocation enforcement', () => {
  beforeAll(connectTestReplicaSet);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  it('accepts active canonical and legacy sessions', async () => {
    const user = await createUserFixture();
    const canonical = await createSession(user, context);

    expect((await protectedRequest(canonical.access_token)).status).toBe(200);
    expect((await protectedRequest(issueLegacyAccessToken(user))).status).toBe(
      200,
    );
  });

  it('records the day a returning member was last seen', async () => {
    const user = await createUserFixture({last_seen: '2025-01-01'});
    const session = await createSession(user, context);
    const before = await User.findById(user.id).lean();

    expect((await protectedRequest(session.access_token)).status).toBe(200);

    const after = await User.findById(user.id).lean();
    expect(after?.last_seen).toBe(dayjs().format('YYYY-MM-DD'));
    expect(after).toMatchObject({
      updated_at: (before as unknown as {updated_at: Date}).updated_at,
    });
  });

  it('does not record a rejected session as seen', async () => {
    const user = await createUserFixture({last_seen: '2025-01-01'});
    const session = await createSession(user, context);
    const claims = decode(session.access_token) as SessionClaims;
    await revokeSession(user.id, claims.sid!);

    expect((await protectedRequest(session.access_token)).status).toBe(401);
    expect((await User.findById(user.id).lean())?.last_seen).toBe('2025-01-01');
  });

  it('keeps members signed in when last seen cannot be saved', async () => {
    const user = await createUserFixture({last_seen: '2025-01-01'});
    const session = await createSession(user, context);
    const update = vi
      .spyOn(User, 'updateOne')
      .mockRejectedValueOnce(new Error('write failed'));

    try {
      expect((await protectedRequest(session.access_token)).status).toBe(200);
      expect(update).toHaveBeenCalledOnce();
    } finally {
      update.mockRestore();
    }
  });

  it('rejects a refresh token sent as the access token', async () => {
    // Both are signed alike and carry the same session, so only the token
    // type tells them apart: a 30-day refresh token must not open the API.
    const user = await createUserFixture();
    const session = await createSession(user, context);

    const response = await protectedRequest(session.refresh_token);

    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({
      success: false,
      code: 'unauthorized',
    });
    expect((await protectedRequest(session.access_token)).status).toBe(200);
  });

  it.each([
    {deleted: true},
    {disabled: true},
    {purge_status: 'purge_pending' as const},
    {purge_status: 'purged' as const},
  ])('rejects inactive account state %o', async state => {
    const user = await createUserFixture(state);
    const response = await protectedRequest(issueLegacyAccessToken(user));

    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({
      success: false,
      code: 'unauthorized',
    });
  });

  it('rejects version-mismatched and revoked canonical sessions', async () => {
    const user = await createUserFixture({session_version: 4});
    const versioned = await createSession(user, context);
    await user.updateOne({$inc: {session_version: 1}});
    await invalidateSecurityState(user.id);

    expect((await protectedRequest(versioned.access_token)).status).toBe(401);

    const freshUser = await createUserFixture();
    const revoked = await createSession(freshUser, context);
    const sessionId = (decode(revoked.access_token) as SessionClaims).sid!;
    await revokeSession(freshUser.id, sessionId);
    await invalidateSecurityState(freshUser.id);

    expect((await protectedRequest(revoked.access_token)).status).toBe(401);
  });

  it('falls back to MongoDB when Redis is unavailable', async () => {
    const user = await createUserFixture();
    const token = issueLegacyAccessToken(user);

    expect((await protectedRequest(token)).status).toBe(200);
    await user.updateOne({deleted: true});
    await invalidateSecurityState(user.id);
    expect((await protectedRequest(token)).status).toBe(401);
  });

  it('globally revokes access before account deletion returns', async () => {
    const user = await createUserFixture({
      refresh_token: 'legacy-refresh',
      refresh_tokens: ['legacy-refresh'],
    });
    const legacyAccess = issueLegacyAccessToken(user);
    const canonical = await createSession(user, context);

    await deleteUser(user.id);

    expect((await protectedRequest(legacyAccess)).status).toBe(401);
    expect((await protectedRequest(canonical.access_token)).status).toBe(401);
    expect(
      await AuthSession.countDocuments({user_id: user.id, revoked_at: null}),
    ).toBe(0);
    expect(await User.findById(user.id).lean()).toMatchObject({
      deleted: true,
      purge_status: 'purge_pending',
      session_version: 1,
      refresh_token: null,
      refresh_tokens: [],
    });
  });
});

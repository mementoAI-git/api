import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import type {RequestContext} from '../../src/contracts/response';
import type {SessionClaims} from '../../src/contracts/session';
import {decode} from 'jsonwebtoken';
import {assertActiveSecurityState} from '../../src/module/api/auth/security-state';
import {
  createSession,
  rotateSession,
} from '../../src/module/api/auth/session-service';
import {isStagingAccountAllowed} from '../../src/utils/staging-access';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestDatabase,
} from '../helpers/database';
import {createUserFixture} from '../helpers/factories';

const context: RequestContext = {
  requestId: 'test-request-id',
  client: 'web',
  version: '1.0.0',
  build: '1',
};

describe('isStagingAccountAllowed', () => {
  it('allows everyone outside the staging deployment, even with a list set', () => {
    const env = {MEMENTO_ENV: 'prod', STAGING_ALLOWED_EMAILS: 'a@x.com'};
    expect(isStagingAccountAllowed('stranger@x.com', env)).toBe(true);
    expect(isStagingAccountAllowed('stranger@x.com', {})).toBe(true);
  });

  it('allows everyone on staging when the list is unset or blank', () => {
    expect(
      isStagingAccountAllowed('stranger@x.com', {MEMENTO_ENV: 'dev'}),
    ).toBe(true);
    expect(
      isStagingAccountAllowed('stranger@x.com', {
        MEMENTO_ENV: 'dev',
        STAGING_ALLOWED_EMAILS: ' , ',
      }),
    ).toBe(true);
  });

  it('on staging with a list, allows only listed emails, ignoring case and spaces', () => {
    const env = {
      MEMENTO_ENV: 'DEV',
      STAGING_ALLOWED_EMAILS: ' Team.One@Example.com ,two@example.com',
    };
    expect(isStagingAccountAllowed('team.one@example.com', env)).toBe(true);
    expect(isStagingAccountAllowed(' TWO@example.com ', env)).toBe(true);
    expect(isStagingAccountAllowed('stranger@example.com', env)).toBe(false);
    expect(isStagingAccountAllowed('example.com', env)).toBe(false);
    expect(isStagingAccountAllowed(undefined, env)).toBe(false);
    expect(isStagingAccountAllowed(null, env)).toBe(false);
  });
});

describe('staging access on sessions', () => {
  const saved = {
    MEMENTO_ENV: process.env.MEMENTO_ENV,
    STAGING_ALLOWED_EMAILS: process.env.STAGING_ALLOWED_EMAILS,
  };

  beforeAll(connectTestDatabase);
  beforeEach(() => {
    process.env.MEMENTO_ENV = 'dev';
    process.env.STAGING_ALLOWED_EMAILS = 'team@example.com';
  });
  afterEach(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await clearTestDatabase();
  });
  afterAll(closeTestDatabase);

  it('refuses to sign in an account that is not on the staging list', async () => {
    const stranger = await createUserFixture({email: 'stranger@example.com'});
    await expect(createSession(stranger, context)).rejects.toMatchObject({
      statusCode: 403,
      message: expect.stringContaining('Memento team'),
    });
  });

  it('signs in an account on the staging list', async () => {
    const member = await createUserFixture({email: 'Team@Example.com'});
    const payload = await createSession(member, context);
    expect(payload.access_token).toEqual(expect.any(String));
  });

  it('shuts out an existing session once its account is off the list', async () => {
    const member = await createUserFixture({email: 'team@example.com'});
    const payload = await createSession(member, context);
    const claims = decode(payload.access_token) as SessionClaims;
    await expect(assertActiveSecurityState(claims)).resolves.toBeUndefined();

    process.env.STAGING_ALLOWED_EMAILS = 'someone-else@example.com';
    await expect(assertActiveSecurityState(claims)).rejects.toMatchObject({
      statusCode: 401,
    });
    await expect(rotateSession(payload.refresh_token)).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  it('changes nothing in production', async () => {
    process.env.MEMENTO_ENV = 'prod';
    const anyone = await createUserFixture({email: 'stranger@example.com'});
    const payload = await createSession(anyone, context);
    const claims = decode(payload.access_token) as SessionClaims;
    await expect(assertActiveSecurityState(claims)).resolves.toBeUndefined();
  });
});

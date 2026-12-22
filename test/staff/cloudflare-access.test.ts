import {generateKeyPairSync} from 'crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import speakeasy from 'speakeasy';
import request from 'supertest';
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
import staffRoutes from '../../src/module/api/staff/routes';
import errorHandler from '../../src/middleware/error-handler';
import {provisionStaff} from '../../src/module/api/staff/provision';
import {resetAccessCerts} from '../../src/module/api/staff/cloudflare-access';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestDatabase,
} from '../helpers/database';

const origin = 'http://localhost:5174';
const team = 'team.cloudflareaccess.com';
const aud = 'console-aud';
const email = 'owner@example.com';
const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const keys = generateKeyPairSync('rsa', {modulusLength: 2048});
const publicPem = keys.publicKey.export({type: 'spki', format: 'pem'});
const otherKeys = generateKeyPairSync('rsa', {modulusLength: 2048});

function accessToken(
  claims: Record<string, unknown> = {},
  signWith = keys.privateKey,
) {
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign(
    {
      email,
      type: 'app',
      aud,
      iss: `https://${team}`,
      iat: now,
      exp: now + 300,
      ...claims,
    },
    signWith,
    {algorithm: 'RS256', keyid: 'kid-1'},
  );
}
function app() {
  const server = express();
  server.use(express.json());
  server.use('/staff', staffRoutes);
  server.use(errorHandler);
  return server;
}
function cloudflareLogin(token?: string) {
  const call = request(app())
    .post('/staff/login/cloudflare')
    .set('Origin', origin);
  return token ? call.set('Cf-Access-Jwt-Assertion', token) : call;
}

describe('staff sign-in through Cloudflare Access', () => {
  beforeAll(connectTestDatabase);
  beforeEach(async () => {
    process.env.STAFF_ORIGIN = origin;
    process.env.STAFF_TOTP_KEY = 'a'.repeat(64);
    process.env.STAFF_ACCESS_TEAM_DOMAIN = team;
    process.env.STAFF_ACCESS_AUD = aud;
    resetAccessCerts();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        expect(url).toBe(`https://${team}/cdn-cgi/access/certs`);
        return Response.json({public_certs: [{kid: 'kid-1', cert: publicPem}]});
      }),
    );
    await provisionStaff({
      operation: 'create',
      email,
      password: 'a long test-only staff password',
      totpSecret: secret,
      code: speakeasy.totp({secret, encoding: 'base32'}),
      permissions: ['operations:read'],
    });
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    delete process.env.STAFF_ACCESS_TEAM_DOMAIN;
    delete process.env.STAFF_ACCESS_AUD;
    delete process.env.STAFF_PROXY_SECRET;
    await clearTestDatabase();
  });
  afterAll(closeTestDatabase);

  it('opens a staff session for a verified Cloudflare email', async () => {
    const response = await cloudflareLogin(accessToken());
    expect(response.status).toBe(200);
    expect(response.body.data.email).toBe(email);
    expect(response.headers['set-cookie'][0]).toContain('HttpOnly');
  });

  it('accepts a linked Cloudflare email for the same staff account', async () => {
    await provisionStaff({
      operation: 'add-access-email',
      email,
      accessEmail: 'Other@Example.com',
    });
    const response = await cloudflareLogin(
      accessToken({email: 'other@example.com'}),
    );
    expect(response.status).toBe(200);
    expect(response.body.data.email).toBe(email);
  });

  it.each([
    ['no token', undefined],
    ['a forged signature', accessToken({}, otherKeys.privateKey)],
    ['another app', accessToken({aud: 'other-app'})],
    ['an unknown email', accessToken({email: 'stranger@example.com'})],
    [
      'an expired token',
      accessToken({exp: Math.floor(Date.now() / 1000) - 60}),
    ],
  ])('refuses %s', async (_name, token) => {
    expect((await cloudflareLogin(token)).status).toBe(401);
  });

  it('refuses everything when Cloudflare sign-in is not configured', async () => {
    delete process.env.STAFF_ACCESS_AUD;
    expect((await cloudflareLogin(accessToken())).status).toBe(401);
  });

  it('answers only through the console when a proxy secret is set', async () => {
    process.env.STAFF_PROXY_SECRET = 'p'.repeat(40);
    expect((await cloudflareLogin(accessToken())).status).toBe(403);
    expect((await request(app()).get('/staff/session')).status).toBe(403);
    expect(
      (
        await cloudflareLogin(accessToken()).set(
          'X-Staff-Proxy-Secret',
          'p'.repeat(40),
        )
      ).status,
    ).toBe(200);
  });
});

import request from 'supertest';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {
  GATE_COOKIE,
  signGatePass,
  verifyGatePass,
} from '../../src/module/api/staging-gate/service';
import {createTestApp} from '../helpers/app';

const PASSWORD = 'correct horse battery staple';
const saved = {
  MEMENTO_ENV: process.env.MEMENTO_ENV,
  STAGING_GATE_PASSWORD: process.env.STAGING_GATE_PASSWORD,
};

function restoreEnv() {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function cookieFrom(res: request.Response): string {
  const header = res.headers['set-cookie'] as unknown as string[] | undefined;
  const cookie = (header ?? []).find(c => c.startsWith(`${GATE_COOKIE}=`));
  if (!cookie) throw new Error('no gate cookie set');
  return cookie;
}

describe('gate pass', () => {
  it('verifies a pass it signed, until it expires', () => {
    const now = 1_000_000;
    const pass = signGatePass(PASSWORD, now);
    expect(verifyGatePass(pass, PASSWORD, now + 1000)).toBe(true);
    expect(verifyGatePass(pass, PASSWORD, now + 31 * 24 * 3600 * 1000)).toBe(
      false,
    );
  });

  it('rejects a tampered pass, a missing pass, and passes from an old password', () => {
    const now = 1_000_000;
    const pass = signGatePass(PASSWORD, now);
    const [expires, mac] = pass.split('.');
    expect(verifyGatePass(`${Number(expires) + 1}.${mac}`, PASSWORD, now)).toBe(
      false,
    );
    expect(
      verifyGatePass(`${expires}.${mac.slice(0, -2)}xx`, PASSWORD, now),
    ).toBe(false);
    expect(verifyGatePass(undefined, PASSWORD, now)).toBe(false);
    expect(verifyGatePass('garbage', PASSWORD, now)).toBe(false);
    expect(verifyGatePass(pass, 'a new password', now)).toBe(false);
  });
});

describe('staging gate routes', () => {
  beforeEach(() => {
    process.env.MEMENTO_ENV = 'dev';
    process.env.STAGING_GATE_PASSWORD = PASSWORD;
  });
  afterEach(restoreEnv);

  it('check refuses a visitor without a pass', async () => {
    const res = await request(createTestApp()).get('/staging-gate/check');
    expect(res.status).toBe(401);
  });

  it('shows the Memento-styled gate page with the page they asked for', async () => {
    const res = await request(createTestApp())
      .get('/staging-gate')
      .set('X-Original-URI', '/stories/123?tab=photos');
    expect(res.status).toBe(401);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(res.text).toContain('Team password');
    expect(res.text).toContain('action="/api/staging-gate"');
    expect(res.text).toContain('value="/stories/123?tab=photos"');
    expect(res.text).toContain('noindex');
    expect(res.text).not.toContain('<script');
  });

  it('escapes the requested page in the form', async () => {
    const res = await request(createTestApp())
      .get('/staging-gate')
      .set('X-Original-URI', '/"><img src=x onerror=alert(1)>');
    expect(res.text).not.toContain('<img src=x');
  });

  it('a wrong password shows the page again with an error and no pass', async () => {
    const res = await request(createTestApp())
      .post('/staging-gate')
      .type('form')
      .send({password: 'nope', next: '/stories'});
    expect(res.status).toBe(401);
    expect(res.text).toContain('That password didn’t work');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('the right password sets a secure pass and returns to the page they asked for', async () => {
    const app = createTestApp();
    const res = await request(app)
      .post('/staging-gate')
      .type('form')
      .send({password: PASSWORD, next: '/stories/123?tab=photos'});
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/stories/123?tab=photos');
    const cookie = cookieFrom(res);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);

    const check = await request(app)
      .get('/staging-gate/check')
      .set('Cookie', cookie.split(';')[0]);
    expect(check.status).toBe(204);
  });

  it('never redirects off the site', async () => {
    for (const next of [
      'https://evil.example',
      '//evil.example',
      '/\\evil',
      '',
    ]) {
      const res = await request(createTestApp())
        .post('/staging-gate')
        .type('form')
        .send({password: PASSWORD, next});
      expect(res.headers.location).toBe('/');
    }
  });

  it('does not exist outside staging or without a password', async () => {
    process.env.MEMENTO_ENV = 'prod';
    expect(
      (await request(createTestApp()).get('/staging-gate/check')).status,
    ).toBe(404);
    process.env.MEMENTO_ENV = 'dev';
    delete process.env.STAGING_GATE_PASSWORD;
    expect((await request(createTestApp()).get('/staging-gate')).status).toBe(
      404,
    );
  });
});

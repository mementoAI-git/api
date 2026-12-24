import {describe, expect, it, vi} from 'vitest';

vi.mock('../../src/utils/config', () => ({
  WEBAUTHN_RP_ID: 'mymemento.io',
  WEBAUTHN_ORIGINS: [
    'https://app.mymemento.io',
    'https://dev.mymemento.io',
    'http://localhost:5173',
  ],
}));

import {passkeyRpId, passkeyRpIds} from '../../src/module/api/auth/passkey-rp';

describe('passkey relying party', () => {
  it('keeps the configured domain for pages on it, so existing passkeys still work', () => {
    expect(passkeyRpId('https://app.mymemento.io')).toBe('mymemento.io');
    expect(passkeyRpId('https://dev.mymemento.io')).toBe('mymemento.io');
  });

  it('uses localhost for an allowed local web app', () => {
    expect(passkeyRpId('http://localhost:5173')).toBe('localhost');
  });

  it('falls back to the configured domain for unknown or missing origins', () => {
    expect(passkeyRpId('https://evil.example')).toBe('mymemento.io');
    expect(passkeyRpId('http://localhost:3000')).toBe('mymemento.io');
    expect(passkeyRpId(undefined)).toBe('mymemento.io');
  });

  it('accepts responses for each allowed relying party', () => {
    expect(passkeyRpIds()).toEqual(['mymemento.io', 'localhost']);
  });
});

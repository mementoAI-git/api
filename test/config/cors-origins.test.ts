import {describe, expect, it} from 'vitest';
import {corsAllowedOrigins} from '../../src/utils/config';

describe('CORS origins', () => {
  it('allows the staff console once it is configured', () => {
    const env = {CORS_ALLOWED_ORIGINS: 'https://app.example.com'};
    expect(corsAllowedOrigins(env)).toEqual(['https://app.example.com']);
    expect(
      corsAllowedOrigins({...env, STAFF_ORIGIN: 'https://staff.example.com'}),
    ).toEqual(['https://app.example.com', 'https://staff.example.com']);
  });
});

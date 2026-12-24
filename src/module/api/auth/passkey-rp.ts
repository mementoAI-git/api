import {WEBAUTHN_ORIGINS, WEBAUTHN_RP_ID} from '../../../utils/config';

function hostOf(origin: string): string | null {
  try {
    return new URL(origin).hostname;
  } catch {
    return null;
  }
}

/**
 * The relying party for a passkey request. Pages on the configured domain (or under it) keep
 * WEBAUTHN_RP_ID, so existing passkeys stay valid. Any other page in WEBAUTHN_ORIGINS, such as a web
 * app running on localhost against a deployed API, gets its own host: browsers only allow a page to
 * use passkeys for its own domain.
 */
export function passkeyRpId(origin?: string | null): string {
  if (!origin || !WEBAUTHN_ORIGINS.includes(origin)) return WEBAUTHN_RP_ID;
  const host = hostOf(origin);
  if (!host) return WEBAUTHN_RP_ID;
  if (host === WEBAUTHN_RP_ID || host.endsWith(`.${WEBAUTHN_RP_ID}`))
    return WEBAUTHN_RP_ID;
  return host;
}

/** Every relying party a passkey response may carry: the configured one and each allowed origin's. */
export function passkeyRpIds(): string[] {
  return [
    ...new Set([
      WEBAUTHN_RP_ID,
      ...WEBAUTHN_ORIGINS.map(origin => passkeyRpId(origin)),
    ]),
  ];
}

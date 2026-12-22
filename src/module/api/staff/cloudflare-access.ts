import jwt, {type JwtPayload} from 'jsonwebtoken';
import {staffConfig} from '../../../utils/config';
import {UnauthorizedException} from '../../../utils/service-error';

type Certs = {at: number; byKid: Map<string, string>};
let cache: Certs | null = null;
const CACHE_MS = 60 * 60 * 1000;
const REFRESH_MIN_MS = 60 * 1000;

async function loadCerts(teamDomain: string, force: boolean) {
  if (cache && Date.now() - cache.at < (force ? REFRESH_MIN_MS : CACHE_MS))
    return cache.byKid;
  const response = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Access certs HTTP ${response.status}`);
  const body = (await response.json()) as {
    public_certs?: {kid: string; cert: string}[];
  };
  const byKid = new Map(
    (body.public_certs || []).map(entry => [entry.kid, entry.cert]),
  );
  cache = {at: Date.now(), byKid};
  return byKid;
}

/** For tests: forget fetched Cloudflare keys. */
export function resetAccessCerts() {
  cache = null;
}

/**
 * Checks the token Cloudflare Access adds to every request that passed it, and
 * returns the verified email. Signed by Cloudflare for this app only, so it
 * cannot be made up by a visitor.
 */
export async function verifyAccessEmail(token: string): Promise<string> {
  const {accessTeamDomain, accessAud} = staffConfig();
  const denied = () =>
    new UnauthorizedException('Cloudflare sign-in could not be verified');
  if (!accessTeamDomain || !accessAud || !token) throw denied();
  const kid = jwt.decode(token, {complete: true})?.header.kid;
  if (!kid) throw denied();
  try {
    let cert = (await loadCerts(accessTeamDomain, false)).get(kid);
    // Cloudflare rotates its keys; look again for a key we have not seen.
    if (!cert) cert = (await loadCerts(accessTeamDomain, true)).get(kid);
    if (!cert) throw denied();
    const payload = jwt.verify(token, cert, {
      algorithms: ['RS256'],
      audience: accessAud,
      issuer: `https://${accessTeamDomain}`,
    }) as JwtPayload;
    if (typeof payload.email !== 'string' || !payload.email) throw denied();
    return payload.email.trim().toLowerCase();
  } catch {
    throw denied();
  }
}

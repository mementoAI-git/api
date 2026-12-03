import {createHash, createHmac, timingSafeEqual} from 'crypto';

/**
 * The team password gate in front of the staging website (dev.mymemento.io).
 * nginx asks GET /staging-gate/check before serving a page; a visitor without
 * a valid pass gets the gate page instead. A pass is `<expiresAtMs>.<hmac>`,
 * keyed on JWT_SECRET and the gate password, so changing the password signs
 * everyone out.
 */
export const GATE_COOKIE = 'memento_dev_gate';
export const GATE_PASS_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The gate password, or null when the gate is off (outside staging, or unset). */
export function gatePassword(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (env.MEMENTO_ENV?.trim().toLowerCase() !== 'dev') return null;
  const password = env.STAGING_GATE_PASSWORD ?? '';
  return password.length > 0 ? password : null;
}

function passKey(password: string): Buffer {
  const secret = process.env.JWT_SECRET || 'memento-staging-gate';
  return createHash('sha256')
    .update(`staging-gate:${secret}:${password}`)
    .digest();
}

function mac(expiresAt: string, password: string): string {
  return createHmac('sha256', passKey(password))
    .update(expiresAt)
    .digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function passwordMatches(given: unknown, password: string): boolean {
  if (typeof given !== 'string') return false;
  // Compare digests so the comparison never depends on the input's length.
  const digest = (value: string) =>
    createHash('sha256').update(value).digest('hex');
  return safeEqual(digest(given), digest(password));
}

export function signGatePass(password: string, now = Date.now()): string {
  const expiresAt = String(now + GATE_PASS_TTL_MS);
  return `${expiresAt}.${mac(expiresAt, password)}`;
}

export function verifyGatePass(
  pass: string | undefined,
  password: string,
  now = Date.now(),
): boolean {
  if (!pass) return false;
  const [expiresAt, signature, extra] = pass.split('.');
  if (!expiresAt || !signature || extra !== undefined) return false;
  if (!/^\d+$/.test(expiresAt) || Number(expiresAt) <= now) return false;
  return safeEqual(signature, mac(expiresAt, password));
}

export function readCookie(
  header: string | undefined,
  name: string,
): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) {
      return part.slice(index + 1).trim();
    }
  }
  return undefined;
}

/** Only same-site paths: "/x" yes; "//x", "/\x", absolute URLs and blanks become "/". */
export function safeNextPath(next: unknown): string {
  if (typeof next !== 'string') return '/';
  if (
    !next.startsWith('/') ||
    next.startsWith('//') ||
    next.startsWith('/\\')
  ) {
    return '/';
  }
  return /[\r\n]/.test(next) ? '/' : next;
}

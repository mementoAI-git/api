/**
 * Staging (dev.mymemento.io) can be limited to a list of team emails with
 * STAGING_ALLOWED_EMAILS (comma separated). It applies only when MEMENTO_ENV is
 * `dev`; production and local runs ignore it, and an unset or blank list lets
 * everyone in, as before.
 */
type StagingEnv = {
  MEMENTO_ENV?: string;
  STAGING_ALLOWED_EMAILS?: string;
};

export const STAGING_ACCESS_DENIED_MESSAGE =
  'This is Memento’s test server, open to the Memento team only. Please use the Memento app instead.';

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function stagingAllowedEmails(env: StagingEnv): Set<string> | null {
  if (env.MEMENTO_ENV?.trim().toLowerCase() !== 'dev') return null;
  const emails = (env.STAGING_ALLOWED_EMAILS ?? '')
    .split(',')
    .map(normalizeEmail)
    .filter(Boolean);
  return emails.length > 0 ? new Set(emails) : null;
}

export function isStagingAccountAllowed(
  email: string | null | undefined,
  env: StagingEnv = process.env as StagingEnv,
): boolean {
  const allowed = stagingAllowedEmails(env);
  if (!allowed) return true;
  return typeof email === 'string' && allowed.has(normalizeEmail(email));
}

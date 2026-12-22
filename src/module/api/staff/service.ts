import {randomBytes} from 'crypto';
import speakeasy from 'speakeasy';
import StaffAccount from '../../database/model/staff-account';
import StaffSession from '../../database/model/staff-session';
import StaffAudit from '../../database/model/staff-audit';
import {UnauthorizedException} from '../../../utils/service-error';
import {decryptTotp, tokenHash} from './crypto';

export const SESSION_TTL = 30 * 60 * 1000;
const FAILED =
  'Unable to sign in. Check your email and code, or try again later.';

/** Fallback sign-in: email plus a current authenticator code. */
export async function loginStaff(email: string, code: string) {
  const now = new Date();
  // Fixed attempt windows persist across instances, with an atomic reservation per attempt.
  await StaffAccount.updateOne(
    {email, login_window_end: {$lte: now}},
    {
      $set: {
        login_attempts: 0,
        login_window_end: new Date(now.getTime() + 15 * 60 * 1000),
      },
    },
  );
  const staff = await StaffAccount.findOneAndUpdate(
    {email, enabled: true, login_attempts: {$lt: 5}},
    {$inc: {login_attempts: 1}},
    {new: true},
  ).select('+totp_encrypted +last_totp_step');
  if (!staff) throw new UnauthorizedException(FAILED);
  const time = Math.floor(Date.now() / 1000);
  const verified = speakeasy.totp.verifyDelta({
    secret: decryptTotp(staff.totp_encrypted),
    encoding: 'base32',
    token: code,
    window: 1,
    time,
  });
  const step = verified ? Math.floor(time / 30) + verified.delta : -1;
  if (!verified || step <= staff.last_totp_step)
    throw new UnauthorizedException(FAILED);
  const consumed = await StaffAccount.updateOne(
    {
      _id: staff._id,
      enabled: true,
      credential_version: staff.credential_version,
      last_totp_step: {$lt: step},
    },
    {$set: {last_totp_step: step, login_attempts: 0}},
  );
  if (consumed.modifiedCount !== 1) throw new UnauthorizedException(FAILED);
  return startSession(staff, 'login');
}

/** Sign-in for an email Cloudflare Access has already verified. */
export async function loginWithAccessEmail(email: string) {
  const staff = await StaffAccount.findOne({
    enabled: true,
    $or: [{email}, {access_emails: email}],
  });
  if (!staff)
    throw new UnauthorizedException(
      'This Cloudflare sign-in is not linked to a staff account.',
    );
  return startSession(staff, 'login_cloudflare');
}

async function startSession(
  staff: {
    _id: unknown;
    email: string;
    permissions: string[];
    credential_version: number;
  },
  action: string,
) {
  const id = String(staff._id);
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL);
  await StaffSession.create({
    staff_id: staff._id,
    credential_version: staff.credential_version,
    token_hash: tokenHash(token),
    expires_at: expiresAt,
  });
  await StaffAudit.create({
    staff_id: id,
    action,
    actor: `staff:${id}`,
  });
  return {
    token,
    staff: {id, email: staff.email, permissions: staff.permissions},
    expiresAt,
  };
}
export async function logoutStaff(token: string, staffId: string) {
  await StaffSession.deleteOne({token_hash: tokenHash(token)});
  await StaffAudit.create({
    staff_id: staffId,
    action: 'logout',
    actor: `staff:${staffId}`,
  });
}

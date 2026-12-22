import type {NextFunction, Response} from 'express';
import {responsHandler} from '../../../utils/helpers';
import {
  STAFF_COOKIE,
  staffCookieOptions,
  staffToken,
  type StaffRequest,
} from '../../../middleware/staff';
import {
  loginStaff,
  loginWithAccessEmail,
  logoutStaff,
  SESSION_TTL,
} from './service';
import {verifyAccessEmail} from './cloudflare-access';

type SignedIn = Awaited<ReturnType<typeof loginStaff>>;
function signIn(res: Response, result: SignedIn) {
  res.cookie(STAFF_COOKIE, result.token, {
    ...staffCookieOptions(),
    maxAge: SESSION_TTL,
  });
  return responsHandler(res, 200, 'Signed in', {
    ...result.staff,
    expiresAt: result.expiresAt,
  });
}
export async function login(
  req: StaffRequest,
  res: Response,
  next: NextFunction,
) {
  try {
    return signIn(res, await loginStaff(req.body.email, req.body.code));
  } catch (error) {
    next(error);
  }
}
export async function loginWithCloudflare(
  req: StaffRequest,
  res: Response,
  next: NextFunction,
) {
  try {
    const email = await verifyAccessEmail(
      req.get('cf-access-jwt-assertion') || '',
    );
    return signIn(res, await loginWithAccessEmail(email));
  } catch (error) {
    next(error);
  }
}
export function session(req: StaffRequest, res: Response) {
  return responsHandler(res, 200, 'Staff session', req.staff);
}
export async function logout(
  req: StaffRequest,
  res: Response,
  next: NextFunction,
) {
  try {
    await logoutStaff(staffToken(req), req.staff!.id);
    res.clearCookie(STAFF_COOKIE, staffCookieOptions());
    return responsHandler(res, 200, 'Signed out');
  } catch (error) {
    next(error);
  }
}

import dayjs from 'dayjs';
import type {SessionClaims} from '../../../contracts/session';
import {
  deleteCacheValue,
  getCachedJson,
  setCachedJson,
} from '../../../services/redis';
import logger from '../../../utils/logger';
import {UnauthorizedException} from '../../../utils/service-error';
import {isStagingAccountAllowed} from '../../../utils/staging-access';
import AuthSession from '../../database/model/auth-session';
import User from '../../database/model/user';

const CACHE_TTL_SECONDS = 30;

export type SecurityState = {
  deleted: boolean;
  disabled: boolean;
  purge_status: 'active' | 'purge_pending' | 'purged';
  session_version: number;
  email: string | null;
  last_seen?: string | null;
};

function cacheKey(userId: string): string {
  return `auth:security-state:${userId}`;
}

async function loadSecurityState(
  userId: string,
): Promise<SecurityState | null> {
  const cached = await getCachedJson<SecurityState>(cacheKey(userId));
  // Entries cached before `email` was added are re-read.
  if (cached && 'email' in cached) return cached;

  const user = await User.findById(userId)
    .select('deleted disabled purge_status session_version email last_seen')
    .lean();
  if (!user) return null;

  const state: SecurityState = {
    deleted: user.deleted === true,
    disabled: user.disabled === true,
    purge_status: user.purge_status || 'active',
    session_version: user.session_version || 0,
    email: user.email || null,
    last_seen: user.last_seen || null,
  };
  await setCachedJson(cacheKey(userId), state, CACHE_TTL_SECONDS);
  return state;
}

/**
 * Records the day a member last used Memento, writing at most once a day. The
 * filter keeps requests that still hold a cached older date from rewriting it.
 * A failed write must never sign anyone out.
 */
async function recordLastSeen(
  userId: string,
  state: SecurityState,
): Promise<void> {
  const today = dayjs().format('YYYY-MM-DD');
  if (state.last_seen === today) return;
  try {
    await User.updateOne(
      {_id: userId, last_seen: {$ne: today}},
      {$set: {last_seen: today}},
      {timestamps: false},
    );
  } catch (error) {
    logger.warn({err: error}, 'Could not record last seen');
  }
}

export async function invalidateSecurityState(userId: string): Promise<void> {
  await deleteCacheValue(cacheKey(userId));
}

export async function assertActiveSecurityState(
  claims: SessionClaims,
): Promise<void> {
  const state = await loadSecurityState(claims.id);
  if (
    !state ||
    state.deleted ||
    state.disabled ||
    state.purge_status !== 'active' ||
    !isStagingAccountAllowed(state.email)
  ) {
    throw new UnauthorizedException('Session is no longer active');
  }

  if (claims.sv !== undefined && claims.sv !== state.session_version) {
    throw new UnauthorizedException('Session is no longer active');
  }

  if (claims.sid) {
    const activeSession = await AuthSession.exists({
      session_id: claims.sid,
      user_id: claims.id,
      revoked_at: null,
      expires_at: {$gt: new Date()},
    });
    if (!activeSession) {
      throw new UnauthorizedException('Session is no longer active');
    }
  }

  await recordLastSeen(claims.id, state);
}

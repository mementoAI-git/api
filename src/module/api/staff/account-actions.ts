import AuthSession from '../../database/model/auth-session';
import StaffAudit from '../../database/model/staff-audit';
import User from '../../database/model/user';
import {invalidateSecurityState} from '../auth/security-state';
import {sendRecoveryCode} from '../auth/service';
import {deleteUser} from '../user/service';
import {reactivateAccount} from '../../../services/account-purge/account-state';
import {
  ConflictException,
  NotFoundException,
} from '../../../utils/service-error';
import {accountStatus} from './operations-service';

export const ACCOUNT_ACTIONS = [
  'suspend',
  'unsuspend',
  'delete',
  'cancel-deletion',
  'send-recovery',
] as const;
export type AccountAction = (typeof ACCOUNT_ACTIONS)[number];

type Staff = {id: string};

async function findAccount(id: string) {
  const user = await User.findById(id)
    .select('email disabled deleted purge_status')
    .lean();
  if (!user) throw new NotFoundException('Account not found');
  return {...user, status: accountStatus(user)};
}

async function record(
  staff: Staff,
  accountId: string,
  action: string,
  reason?: string,
) {
  await StaffAudit.create({
    staff_id: staff.id,
    actor: `staff:${staff.id}`,
    action: `account.${action}`,
    target_id: accountId,
    reason: reason || undefined,
  });
}

/** Signs the person out everywhere and blocks sign-in until unsuspended. */
async function suspend(id: string) {
  const result = await User.updateOne(
    {
      _id: id,
      disabled: {$ne: true},
      deleted: {$ne: true},
      purge_status: {$nin: ['purge_pending', 'purged']},
    },
    {$set: {disabled: true}, $inc: {session_version: 1}},
  );
  if (result.modifiedCount !== 1)
    throw new ConflictException('Only an active account can be suspended');
  await AuthSession.updateMany(
    {user_id: id, revoked_at: null},
    {$set: {revoked_at: new Date()}},
  );
  await invalidateSecurityState(id);
}

async function unsuspend(id: string) {
  const result = await User.updateOne(
    {_id: id, disabled: true, purge_status: {$ne: 'purged'}},
    {$set: {disabled: false}},
  );
  if (result.modifiedCount !== 1)
    throw new ConflictException('This account is not suspended');
  await invalidateSecurityState(id);
}

export async function runAccountAction(
  staff: Staff,
  id: string,
  action: AccountAction,
  reason?: string,
) {
  const account = await findAccount(id);
  switch (action) {
    case 'suspend':
      await suspend(id);
      break;
    case 'unsuspend':
      await unsuspend(id);
      break;
    case 'delete':
      if (account.status === 'deleting' || account.status === 'deleted')
        throw new ConflictException('This account is already being deleted');
      // Same path as a member deleting their own account: signed out, emailed,
      // and erased after the grace period unless the deletion is cancelled.
      await deleteUser(id, {reason: 'staff', details: reason});
      break;
    case 'cancel-deletion':
      if (account.status !== 'deleting')
        throw new ConflictException('This account is not being deleted');
      if (!(await reactivateAccount(id)))
        throw new ConflictException(
          'Too late to cancel: erasing has started, or the account is suspended',
        );
      await invalidateSecurityState(id);
      break;
    case 'send-recovery':
      if (account.status !== 'active' || !account.email)
        throw new ConflictException(
          'Recovery emails can only go to active accounts',
        );
      await sendRecoveryCode({email: account.email});
      break;
  }
  await record(staff, id, action, reason);
  return {status: (await findAccount(id)).status};
}

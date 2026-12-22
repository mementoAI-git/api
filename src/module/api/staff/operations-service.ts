import User from '../../database/model/user';
import LoginEvent from '../../database/model/login-event';
import StaffAudit from '../../database/model/staff-audit';
import StaffAccount from '../../database/model/staff-account';
import Subscription from '../../database/model/subscription';
import Usage from '../../database/model/usage';
import Memory from '../../database/model/memory';
import File from '../../database/model/file';
import SharedSpace from '../../database/model/shared-space';
import CapsuleDelivery from '../../database/model/capsule-delivery';
import ArchiveExport from '../../database/model/archive-export';
import {resolveEffectiveTier} from '../billing/access';
import {NotFoundException} from '../../../utils/service-error';

const accountFields =
  '_id email first_name last_name nickname verified disabled deleted purge_status onboarding_status created_at last_seen deletion_requested_at deletion_scheduled_for';
const timeout = 5000;

export const ACCOUNT_STATUSES = [
  'active',
  'suspended',
  'deleting',
  'deleted',
] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

const NOT_DELETING = {purge_status: {$nin: ['purge_pending', 'purged']}};
/** Filters matching accountStatus(), most final state first. */
const STATUS_FILTERS: Record<AccountStatus, Record<string, unknown>> = {
  deleted: {
    $or: [
      {purge_status: 'purged'},
      {deleted: true, purge_status: {$ne: 'purge_pending'}},
    ],
  },
  deleting: {purge_status: 'purge_pending'},
  suspended: {disabled: true, deleted: {$ne: true}, ...NOT_DELETING},
  active: {disabled: {$ne: true}, deleted: {$ne: true}, ...NOT_DELETING},
};

type StatusFields = {
  disabled?: boolean;
  deleted?: boolean;
  purge_status?: string;
};
export function accountStatus(account: StatusFields): AccountStatus {
  if (account.purge_status === 'purged') return 'deleted';
  if (account.purge_status === 'purge_pending') return 'deleting';
  if (account.deleted) return 'deleted';
  if (account.disabled) return 'suspended';
  return 'active';
}

const escapeRegex = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function searchFilter(search: string) {
  if (!search) return {};
  if (/^[a-f\d]{24}$/i.test(search)) return {_id: search};
  const pattern = new RegExp(escapeRegex(search.trim()), 'i');
  return {
    $or: [
      {email: pattern},
      {first_name: pattern},
      {last_name: pattern},
      {nickname: pattern},
    ],
  };
}

const monthStart = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
};

/** Last sign-in and sign-ins this calendar month (UTC), per account. */
async function signInStats(ids: string[]) {
  const since = monthStart();
  const rows = await LoginEvent.aggregate<{
    _id: string;
    last: Date;
    month: number;
  }>([
    {$match: {user_id: {$in: ids}}},
    {
      $group: {
        _id: '$user_id',
        last: {$max: '$created_at'},
        month: {$sum: {$cond: [{$gte: ['$created_at', since]}, 1, 0]}},
      },
    },
  ]).option({maxTimeMS: timeout});
  return new Map(rows.map(row => [row._id, row]));
}

export async function listAccounts(
  search: string,
  page: number,
  status?: AccountStatus,
) {
  const filter = {
    ...searchFilter(search),
    ...(status ? STATUS_FILTERS[status] : {}),
  };
  const [items, total] = await Promise.all([
    User.find(filter)
      .select(accountFields)
      .sort({_id: -1})
      .skip((page - 1) * 25)
      .limit(25)
      .maxTimeMS(timeout)
      .lean(),
    User.countDocuments(filter).maxTimeMS(timeout),
  ]);
  const stats = await signInStats(items.map(item => String(item._id)));
  return {
    items: items.map(item => {
      const signIns = stats.get(String(item._id));
      return {
        ...item,
        status: accountStatus(item),
        last_sign_in_at: signIns?.last ?? null,
        sign_ins_this_month: signIns?.month ?? 0,
      };
    }),
    total,
    page,
    limit: 25,
  };
}

/** Headline numbers for the Overview. */
export async function accountsSummary() {
  const day = 24 * 60 * 60 * 1000;
  const ago = (days: number) => new Date(Date.now() - days * day);
  const dayKey = (days: number) => ago(days).toISOString().slice(0, 10);
  const active = STATUS_FILTERS.active;
  const count = (filter: Record<string, unknown>) =>
    User.countDocuments(filter).maxTimeMS(timeout);
  const since = monthStart();
  const [
    activeCount,
    suspended,
    deleting,
    deleted,
    new7,
    new30,
    seen7,
    seen30,
    signIns,
  ] = await Promise.all([
    count(active),
    count(STATUS_FILTERS.suspended),
    count(STATUS_FILTERS.deleting),
    count(STATUS_FILTERS.deleted),
    count({...active, created_at: {$gte: ago(7)}}),
    count({...active, created_at: {$gte: ago(30)}}),
    count({...active, last_seen: {$gte: dayKey(7)}}),
    count({...active, last_seen: {$gte: dayKey(30)}}),
    LoginEvent.aggregate<{total: number; people: number}>([
      {$match: {created_at: {$gte: since}}},
      {$group: {_id: '$user_id', n: {$sum: 1}}},
      {$group: {_id: null, total: {$sum: '$n'}, people: {$sum: 1}}},
    ]).option({maxTimeMS: timeout}),
  ]);
  return {
    collected_at: new Date().toISOString(),
    accounts: {
      total: activeCount + suspended + deleting,
      active: activeCount,
      suspended,
      deleting,
      deleted,
    },
    new_last_7_days: new7,
    new_last_30_days: new30,
    seen_last_7_days: seen7,
    seen_last_30_days: seen30,
    sign_ins_this_month: signIns[0]?.total ?? 0,
    people_signed_in_this_month: signIns[0]?.people ?? 0,
  };
}
export async function accountDetail(id: string) {
  const account = await User.findById(id)
    .select(accountFields)
    .maxTimeMS(timeout)
    .lean();
  if (!account) throw new NotFoundException('Account not found');
  id = String(account._id);
  const [subscription, usage, memories, files, exports] = await Promise.all([
    Subscription.findOne({user_id: id})
      .select(
        'tier status billing_interval payment_provider currency current_period_end trial_ends_at cancel_at_period_end ended_at promo_expires_at',
      )
      .maxTimeMS(timeout)
      .lean(),
    Usage.findOne({user_id: id})
      .select(
        '-_id storage_used_bytes storage_limit_bytes storage_reserved_bytes last_updated',
      )
      .maxTimeMS(timeout)
      .lean(),
    Memory.countDocuments({
      user: id,
      enrichment_status: 'failed',
      status: {$ne: 'deleted'},
    }).maxTimeMS(timeout),
    File.countDocuments({
      user: id,
      status: 'failed',
      deleted: {$ne: true},
    }).maxTimeMS(timeout),
    ArchiveExport.countDocuments({user_id: id, status: 'failed'}).maxTimeMS(
      timeout,
    ),
  ]);
  const [signIns, history] = await Promise.all([
    signInStats([id]),
    staffHistory(id),
  ]);
  const stats = signIns.get(id);
  return {
    account: {
      ...account,
      status: accountStatus(account),
      last_sign_in_at: stats?.last ?? null,
      sign_ins_this_month: stats?.month ?? 0,
    },
    history,
    subscription: subscription
      ? {
          tier: subscription.tier,
          effective_tier: resolveEffectiveTier(subscription),
          status: subscription.status,
          billing_interval: subscription.billing_interval,
          payment_provider: subscription.payment_provider,
          currency: subscription.currency,
          current_period_end: subscription.current_period_end,
          trial_ends_at: subscription.trial_ends_at,
          cancel_at_period_end: subscription.cancel_at_period_end,
        }
      : {tier: null, effective_tier: resolveEffectiveTier(null), status: null},
    usage,
    processing: {
      memory_enrichment_failed: memories,
      files_failed: files,
      exports_failed: exports,
    },
  };
}

export async function operationsSummary() {
  const checks = [
    ['accounts', User.countDocuments({deleted: {$ne: true}})],
    [
      'subscriptions_past_due',
      Subscription.countDocuments({status: 'past_due'}),
    ],
    [
      'subscriptions_paid_records',
      Subscription.countDocuments({tier: {$in: ['pro', 'legacy']}}),
    ],
    [
      'memories_pending',
      Memory.countDocuments({
        enrichment_status: 'pending',
        status: {$ne: 'deleted'},
      }),
    ],
    [
      'memories_failed',
      Memory.countDocuments({
        enrichment_status: 'failed',
        status: {$ne: 'deleted'},
      }),
    ],
    [
      'memories_recoverable',
      // Recovery ships independently; an absent schema is unavailable, not zero.
      Memory.schema.path('delete_after')
        ? Memory.countDocuments({
            status: 'deleted',
            delete_after: {$gt: new Date()},
            purge_requested_at: null,
          })
        : null,
    ],
    [
      'files_processing',
      File.countDocuments({status: 'processing', deleted: {$ne: true}}),
    ],
    [
      'files_failed',
      File.countDocuments({status: 'failed', deleted: {$ne: true}}),
    ],
    ['people_active_spaces', SharedSpace.countDocuments({status: 'active'})],
    ['deliveries_failed', CapsuleDelivery.countDocuments({status: 'failed'})],
    [
      'deliveries_pending',
      CapsuleDelivery.countDocuments({
        status: {$in: ['pending', 'processing']},
      }),
    ],
    [
      'storage_over_limit',
      // Accounts storing more than their plan allows, as of the last usage
      // reconciliation: with enforcement on, these can no longer upload.
      Usage.countDocuments({
        $expr: {$gt: ['$storage_used_bytes', '$storage_limit_bytes']},
      }),
    ],
    ['exports_failed', ArchiveExport.countDocuments({status: 'failed'})],
    [
      'exports_pending',
      ArchiveExport.countDocuments({status: {$in: ['pending', 'processing']}}),
    ],
  ] as const;
  const values = await Promise.allSettled(
    checks.map(([, query]) =>
      query ? query.maxTimeMS(timeout).exec() : Promise.resolve(null),
    ),
  );
  return {
    collected_at: new Date().toISOString(),
    counts: Object.fromEntries(
      checks.map(([key], index) => [
        key,
        values[index].status === 'fulfilled' ? values[index].value : null,
      ]),
    ),
  };
}

/** Support actions staff took on this account, newest first. */
async function staffHistory(accountId: string) {
  const entries = await StaffAudit.find({target_id: accountId})
    .sort({_id: -1})
    .limit(20)
    .maxTimeMS(timeout)
    .lean();
  const staff = await StaffAccount.find({
    _id: {
      $in: [...new Set(entries.map(entry => entry.staff_id))].filter(id =>
        /^[a-f\d]{24}$/i.test(id),
      ),
    },
  })
    .select('email')
    .maxTimeMS(timeout)
    .lean();
  const emails = new Map(staff.map(row => [String(row._id), row.email]));
  return entries.map(entry => ({
    action: entry.action,
    reason: entry.reason ?? null,
    by: emails.get(entry.staff_id) ?? 'Staff',
    at: (entry as {createdAt?: Date}).createdAt ?? null,
  }));
}

import type {ClientSession} from 'mongoose';
import IapSubscriptionChain, {
  type IIapSubscriptionChain,
  type StoreEntitlementStatus,
} from '../../database/model/iap-subscription-chain';
import type {
  ISubscription,
  PolarSubscriptionSnapshot,
} from '../../database/model/subscription';
import {providerIsPaying} from './access';

// A member can pay through Polar on the web and through the App Store or
// Google Play in the app at the same time. Each provider keeps its own record
// (polar_subscriptions on the Subscription, one IapSubscriptionChain per
// store subscription), and the top-level Subscription fields describe the one
// plan that decides access. When the plan shown there stops being paid for,
// another provider's plan still being paid for takes its place.

const time = (value: Date | string | null | undefined) =>
  value ? new Date(value).getTime() : 0;

/**
 * The Polar subscriptions already known for a member. A record written
 * before snapshots were kept describes one subscription at the top level.
 */
export function knownPolarSubscriptions(
  current: ISubscription | null,
): Record<string, PolarSubscriptionSnapshot> {
  if (current?.polar_subscriptions) return {...current.polar_subscriptions};
  if (
    current?.payment_provider !== 'polar' ||
    !current.provider_subscription_id
  ) {
    return {};
  }
  return {
    [current.provider_subscription_id]: {
      tier: current.tier === 'free' ? null : current.tier,
      billing_interval: current.billing_interval ?? null,
      status: current.status as PolarSubscriptionSnapshot['status'],
      cancel_at_period_end: current.cancel_at_period_end === true,
      ended_at: current.ended_at ?? null,
      modified_at: current.provider_modified_at ?? null,
      cancelled_at: current.cancelled_at ?? null,
      current_period_start: current.current_period_start ?? null,
      current_period_end: current.current_period_end ?? null,
      trial_ends_at: current.trial_ends_at ?? null,
      provider_customer_id: current.provider_customer_id ?? null,
    },
  };
}

export function polarSnapshotPays(
  snapshot: PolarSubscriptionSnapshot,
): boolean {
  if (!['active', 'trialing', 'past_due'].includes(snapshot.status)) {
    return false;
  }
  return providerIsPaying({
    ...snapshot,
    tier: snapshot.tier ?? 'pro',
    payment_provider: 'polar',
  } as unknown as ISubscription);
}

/**
 * Which Polar subscription decides access: one still paid for (one that
 * renews before one cancelled at period end, then the latest period end),
 * otherwise the one Polar changed last.
 */
export function decidingPolarSubscription(
  known: Record<string, PolarSubscriptionSnapshot>,
): string | null {
  const entries = Object.entries(known);
  if (!entries.length) return null;
  const paying = entries.filter(([, snapshot]) => polarSnapshotPays(snapshot));
  const pool = paying.length ? paying : entries;
  pool.sort(([, a], [, b]) =>
    paying.length
      ? Number(a.cancel_at_period_end) - Number(b.cancel_at_period_end) ||
        time(b.current_period_end) - time(a.current_period_end)
      : time(b.modified_at) - time(a.modified_at),
  );
  return pool[0][0];
}

/** The top-level fields that describe one Polar subscription. */
export function polarPlanFields(
  id: string | null,
  snapshot: PolarSubscriptionSnapshot,
): Partial<ISubscription> {
  return {
    payment_provider: 'polar',
    ...(snapshot.tier ? {tier: snapshot.tier} : {}),
    ...(snapshot.billing_interval
      ? {billing_interval: snapshot.billing_interval}
      : {}),
    status: snapshot.status,
    cancel_at_period_end: snapshot.cancel_at_period_end,
    ended_at: snapshot.ended_at,
    ...(snapshot.modified_at && {provider_modified_at: snapshot.modified_at}),
    cancelled_at: snapshot.cancelled_at,
    current_period_start: snapshot.current_period_start,
    current_period_end: snapshot.current_period_end,
    trial_ends_at: snapshot.trial_ends_at,
    provider_customer_id: snapshot.provider_customer_id,
    provider_subscription_id: id,
  };
}

/** The Polar subscription still paid for, as top-level fields, if any. */
export function payingPolarPlan(
  current: ISubscription | null,
): Partial<ISubscription> | null {
  const known = knownPolarSubscriptions(current);
  const chosen = decidingPolarSubscription(known);
  if (!chosen || !polarSnapshotPays(known[chosen])) return null;
  return polarPlanFields(chosen, known[chosen]);
}

export function storeSubscriptionStatus(
  entitlementStatus: StoreEntitlementStatus,
  entitlementActive: boolean,
): ISubscription['status'] {
  if (entitlementStatus === 'paused') return 'paused';
  if (entitlementStatus === 'grace_period' || entitlementStatus === 'past_due')
    return 'past_due';
  if (entitlementStatus === 'cancelled_pending_expiry') return 'cancelled';
  return entitlementActive ? 'active' : 'cancelled';
}

function storePlanFields(chain: IIapSubscriptionChain): Partial<ISubscription> {
  return {
    tier: 'pro',
    status: storeSubscriptionStatus(
      chain.entitlement_status,
      chain.entitlement_active,
    ),
    payment_provider: chain.provider,
    billing_interval: chain.billing_interval,
    current_period_start: chain.current_period_start ?? null,
    current_period_end: chain.current_period_end ?? null,
    // The store's own transaction id is only kept hashed.
    provider_subscription_id: chain.latest_transaction_key ?? chain.chain_id,
    provider_modified_at: chain.provider_modified_at ?? null,
    cancel_at_period_end:
      chain.entitlement_status === 'cancelled_pending_expiry' ||
      chain.auto_renew_enabled === false,
    cancelled_at: null,
    trial_ends_at: null,
    ended_at: null,
  };
}

/**
 * An App Store or Google Play subscription still paid for, as top-level
 * fields, if any. The one running longest wins.
 */
export async function payingStorePlan(
  userId: string,
  session: ClientSession,
): Promise<Partial<ISubscription> | null> {
  const chains = await IapSubscriptionChain.find({
    user_id: userId,
    entitlement_active: true,
  })
    .session(session)
    .lean();
  const paying = chains
    .map(chain => storePlanFields(chain))
    .filter(fields => providerIsPaying(fields as ISubscription))
    .sort((a, b) => time(b.current_period_end) - time(a.current_period_end));
  return paying[0] ?? null;
}

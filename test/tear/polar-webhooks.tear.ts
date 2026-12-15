// Model test for Polar subscription webhooks (processPolarWebhook in
// src/module/api/billing/service.ts).
//
// The test plays Polar for one user with up to two subscriptions (A, then B):
// checkout (allowed only when the app's own guard allows it), cancel at period
// end, the period ending, and Polar revoking. Every change emits the webhook
// Polar would send; tear delivers them late, out of order and twice. Checks
// that once every event has been delivered, the user has Pro exactly when
// Polar says they have a paid subscription.
//
// Run: yarn test:tear   (needs Bun on PATH)
import './support/env';
import {choice, expect, host, test, type Choice} from '@anomaly/tear/mbt';
import {connectMongo, freshId, initModels} from './support/mongo';

const PRODUCT = 'prod_tear_pro_monthly';
// Polar's "allow multiple subscriptions" organization setting. Off: Polar
// refuses a second subscription while one is still paid for.
const POLAR_ALLOWS_MULTIPLE = process.env.TEAR_POLAR_MULTIPLE === '1';
process.env.POLAR_PRODUCT_PRO_MONTHLY = PRODUCT;

type Billing = typeof import('../../src/module/api/billing/service');
type Access = typeof import('../../src/module/api/billing/access');
type SubscriptionModel =
  typeof import('../../src/module/database/model/subscription').default;

type SubId = 'A' | 'B';
type Phase = 'none' | 'active' | 'canceling' | 'ended';
interface PolarEvent {
  id: string;
  type: string;
  sub: SubId;
  status: 'active' | 'canceled';
  cancelAtPeriodEnd: boolean;
  ended: boolean;
  at: number; // Polar's logical clock (minutes) when it changed
}
interface State {
  clock: number;
  subs: Record<SubId, {phase: Phase; periodOver: boolean}>;
  pending: PolarEvent[];
  delivered: PolarEvent[];
}

// What the test asks of the app (host).
type HostAct =
  | {op: 'checkout-allowed'}
  // periodOver: whether the subscription's (absolute) period end has passed
  // by the time the event is delivered.
  | {op: 'deliver'; event: PolarEvent; periodOver: boolean}
  | {op: 'period-ends'; sub: SubId}
  | {op: 'none'};
// What tear chooses between (the Polar side lives in the test state).
type Act =
  | {op: 'checkout'; sub: SubId}
  | {op: 'cancel'; sub: SubId}
  | {op: 'period-ends'; sub: SubId}
  | {op: 'revoke'; sub: SubId}
  | {op: 'deliver'; k: number}
  | {op: 'redeliver'};
type Reply = {ok: true; allowed?: boolean} | {error: string};
interface Snap {
  tier: string; // resolveEffectiveTier of the local record
}
interface App {
  userId: string;
  billing: Billing;
  access: Access;
  Subscription: SubscriptionModel;
}

const BASE = Date.UTC(2026, 0, 1);
const at = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString();

let loaded: Promise<Omit<App, 'userId'>> | null = null;
async function boot() {
  const mongoose = await connectMongo();
  const billing = await import('../../src/module/api/billing/service');
  const access = await import('../../src/module/api/billing/access');
  const Subscription = (
    await import('../../src/module/database/model/subscription')
  ).default;
  await initModels(mongoose);
  return {billing, access, Subscription};
}

// Period dates are real dates: the app compares them with the current time.
function payload(userId: string, e: PolarEvent, periodOver: boolean) {
  const day = 86_400_000;
  const periodEnd = periodOver
    ? new Date(Date.now() - 3_600_000)
    : new Date(Date.now() + 30 * day);
  return {
    type: e.type,
    timestamp: at(e.at),
    data: {
      id: `sub_${e.sub}`,
      status: e.status,
      product_id: PRODUCT,
      customer_id: 'cus_tear',
      customer: {external_id: userId},
      cancel_at_period_end: e.cancelAtPeriodEnd,
      current_period_start: new Date(periodEnd.getTime() - 30 * day),
      current_period_end: periodEnd.toISOString(),
      ended_at: e.ended ? at(e.at) : null,
      canceled_at: e.cancelAtPeriodEnd || e.ended ? at(e.at) : null,
      modified_at: at(e.at),
    },
  };
}

const polar = host<App, HostAct, Reply, Snap>({
  async open() {
    loaded ??= boot();
    return {userId: freshId(), ...(await loaded)};
  },
  async act(app, a) {
    try {
      if (a.op === 'checkout-allowed') {
        // The guard in createCheckoutSession, on the local record.
        const existing = await app.Subscription.findOne({
          user_id: app.userId,
        }).lean();
        const blocked = Boolean(
          existing?.provider_subscription_id &&
            ['active', 'trialing', 'past_due'].includes(existing.status) &&
            app.access.providerIsPaying(existing),
        );
        return {ok: true, allowed: !blocked};
      }
      if (a.op === 'deliver') {
        // Polar's event ids are global: scope the test's ids to this user.
        await app.billing.processPolarWebhook(
          payload(app.userId, a.event, a.periodOver),
          `${app.userId}:${a.event.id}`,
        );
      } else if (a.op === 'period-ends') {
        // Time passing: this subscription's stored (absolute) period end is
        // now in the past, wherever the record keeps it.
        const past = new Date(Date.now() - 3_600_000);
        await app.Subscription.updateOne(
          {user_id: app.userId, provider_subscription_id: `sub_${a.sub}`},
          {$set: {current_period_end: past}},
        );
        await app.Subscription.updateOne(
          {
            user_id: app.userId,
            [`polar_subscriptions.sub_${a.sub}`]: {$exists: true},
          },
          {
            $set: {
              [`polar_subscriptions.sub_${a.sub}.current_period_end`]: past,
            },
          },
        );
      }
      return {ok: true};
    } catch (err) {
      return {error: String((err as {message?: string}).message ?? err)};
    }
  },
  async observe(app) {
    const sub = await app.Subscription.findOne({user_id: app.userId}).lean();
    return {tier: app.access.resolveEffectiveTier(sub)};
  },
});

function emit(
  s: State,
  sub: SubId,
  type: string,
  fields: Omit<PolarEvent, 'id' | 'type' | 'sub' | 'at'>,
) {
  s.clock += 1;
  s.pending.push({
    id: `evt_${s.clock}`,
    type,
    sub,
    at: s.clock,
    ...fields,
  });
}

function paying(s: {
  readonly subs: Readonly<
    Record<SubId, {readonly phase: Phase; readonly periodOver: boolean}>
  >;
}): boolean {
  return (['A', 'B'] as const).some(id => {
    const sub = s.subs[id];
    return (
      sub.phase === 'active' || (sub.phase === 'canceling' && !sub.periodOver)
    );
  });
}

export default test<Act, State, {polar: typeof polar}>({
  id: 'polar-webhooks',
  maxSteps: 14,
  hosts: {polar},
  state: () => ({
    clock: 0,
    subs: {
      A: {phase: 'none', periodOver: false},
      B: {phase: 'none', periodOver: false},
    },
    pending: [],
    delivered: [],
  }),
  choices(w): Choice<Act>[] {
    const s = w.state;
    const out: Choice<Act>[] = [];
    for (const sub of ['A', 'B'] as const) {
      const p = s.subs[sub];
      const first = sub === 'A' || s.subs.A.phase !== 'none';
      if (p.phase === 'none' && first)
        out.push(choice<Act>({op: 'checkout', sub}));
      if (p.phase === 'active') out.push(choice<Act>({op: 'cancel', sub}));
      if (p.phase === 'canceling' && !p.periodOver)
        out.push(choice<Act>({op: 'period-ends', sub}));
      if (p.phase === 'canceling' && p.periodOver)
        out.push(choice<Act>({op: 'revoke', sub}));
    }
    s.pending.slice(0, 3).forEach((_, k) => {
      out.push(choice<Act>({op: 'deliver', k}, k === 0 ? 3 : 1));
    });
    if (s.delivered.length) out.push(choice<Act>({op: 'redeliver'}));
    return out;
  },
  act(w, a) {
    const s = w.state;
    if (a.op === 'checkout') {
      w.hosts.polar.send({op: 'checkout-allowed'});
      return;
    }
    if (a.op === 'cancel') {
      s.subs[a.sub].phase = 'canceling';
      emit(s, a.sub, 'subscription.canceled', {
        status: 'active',
        cancelAtPeriodEnd: true,
        ended: false,
      });
    } else if (a.op === 'period-ends') {
      s.subs[a.sub].periodOver = true;
      w.hosts.polar.send({op: 'period-ends', sub: a.sub});
      return;
    } else if (a.op === 'revoke') {
      s.subs[a.sub].phase = 'ended';
      emit(s, a.sub, 'subscription.revoked', {
        status: 'canceled',
        cancelAtPeriodEnd: true,
        ended: true,
      });
    } else if (a.op === 'deliver') {
      const [event] = s.pending.splice(a.k, 1);
      s.delivered.push(event);
      const periodOver = s.subs[event.sub].periodOver;
      w.hosts.polar.send({op: 'deliver', event, periodOver});
      return;
    } else if (a.op === 'redeliver') {
      const event = s.delivered[s.delivered.length - 1];
      const periodOver = s.subs[event.sub].periodOver;
      w.hosts.polar.send({op: 'deliver', event, periodOver});
      return;
    }
    w.hosts.polar.send({op: 'none'});
  },
  reply(w, sent, reply) {
    const a = sent.action as HostAct;
    const r = reply as Reply;
    if (a.op !== 'checkout-allowed' || !('ok' in r) || !r.allowed) return;
    if (!POLAR_ALLOWS_MULTIPLE && paying(w.state)) return;
    // Polar starts the subscription the next checkout pays for.
    const sub: SubId = w.state.subs.A.phase === 'none' ? 'A' : 'B';
    if (w.state.subs[sub].phase !== 'none') return;
    w.state.subs[sub].phase = 'active';
    emit(w.state, sub, 'subscription.created', {
      status: 'active',
      cancelAtPeriodEnd: false,
      ended: false,
    });
    emit(w.state, sub, 'subscription.active', {
      status: 'active',
      cancelAtPeriodEnd: false,
      ended: false,
    });
  },
  check(w) {
    // Webhooks are how the app learns: judge it once it has heard everything,
    // and once Polar has done what it does at a period end (it revokes a
    // subscription cancelled at period end; the record updates on that event).
    if (w.state.pending.length) return;
    const revokeDue = (['A', 'B'] as const).some(
      id =>
        w.state.subs[id].phase === 'canceling' && w.state.subs[id].periodOver,
    );
    if (revokeDue) return;
    expect(w.snapshots.polar.tier, 'entitled-matches-polar').toEqual(
      paying(w.state) ? 'pro' : 'free',
    );
  },
});

// Model test for one member paying through more than one provider: Polar on
// the web and the App Store in the app. Both write the same Subscription
// record (processPolarWebhook in src/module/api/billing/service.ts and
// applyStoreSubscriptionSnapshot in store-entitlement-service.ts).
//
// The test plays Polar and Apple. On Polar the member opens a checkout
// through the app's real createCheckoutSession (Polar's API is stubbed), may
// pay or walk away, cancels at period end, and Polar revokes. In the App
// Store the member buys, turns off auto-renew, and Apple expires the plan.
// Every change emits the notice the provider would send; tear delivers them
// late, out of order and twice. Checks that once every notice has been
// delivered, the member has Pro exactly when some provider is being paid.
//
// Run: yarn test:tear   (needs Bun on PATH)
import './support/env';
import {choice, expect, host, test, type Choice} from '@anomaly/tear/mbt';
import {connectMongo, freshId, initModels} from './support/mongo';

const PRODUCT = 'prod_tear_pro_monthly';
process.env.POLAR_PRODUCT_PRO_MONTHLY = PRODUCT;
process.env.POLAR_ACCESS_TOKEN = 'tear-polar-token';
process.env.POLAR_BASE_URL = 'http://127.0.0.1:9';

type Billing = typeof import('../../src/module/api/billing/service');
type Store =
  typeof import('../../src/module/api/billing/store-entitlement-service');
type Access = typeof import('../../src/module/api/billing/access');
type SubscriptionModel =
  typeof import('../../src/module/database/model/subscription').default;
type UserModel = typeof import('../../src/module/database/model/user').default;
type ChainModel =
  typeof import('../../src/module/database/model/iap-subscription-chain').default;

type Provider = 'polar' | 'apple';
// 'opened': a Polar checkout was started but not paid (yet).
type Phase = 'none' | 'opened' | 'active' | 'canceling' | 'ended';
interface Notice {
  id: string;
  provider: Provider;
  kind: 'active' | 'canceling' | 'ended';
  at: number; // the provider's logical clock (minutes) when it changed
}
interface State {
  clock: number;
  plans: Record<Provider, {phase: Phase; periodOver: boolean}>;
  pending: Notice[];
  delivered: Notice[];
}

type HostAct =
  | {op: 'checkout'}
  | {op: 'deliver'; notice: Notice; periodOver: boolean}
  | {op: 'period-ends'; provider: Provider}
  | {op: 'none'};
type Act =
  | {op: 'checkout'}
  | {op: 'pay'}
  | {op: 'buy-in-app'}
  | {op: 'cancel'; provider: Provider}
  | {op: 'period-ends'; provider: Provider}
  | {op: 'end'; provider: Provider}
  | {op: 'lapse-silently'}
  | {op: 'deliver'; k: number}
  | {op: 'redeliver'};
type Reply = {ok: true; opened?: boolean} | {error: string};
interface Snap {
  tier: string;
}
interface App {
  userId: string;
  billing: Billing;
  store: Store;
  access: Access;
  Subscription: SubscriptionModel;
  Chain: ChainModel;
  User: UserModel;
}

const DAY = 86_400_000;
const BASE = Date.UTC(2026, 0, 1);
const at = (minutes: number) => new Date(BASE + minutes * 60_000);

let loaded: Promise<Omit<App, 'userId'>> | null = null;
async function boot() {
  const mongoose = await connectMongo();
  // Stand in for Polar's checkout API; nothing leaves the machine.
  const axios = (await import('axios')).default;
  axios.post = (async () => ({
    data: {url: 'https://polar.invalid/checkout'},
  })) as unknown as typeof axios.post;
  const billing = await import('../../src/module/api/billing/service');
  const store = await import(
    '../../src/module/api/billing/store-entitlement-service'
  );
  const access = await import('../../src/module/api/billing/access');
  const Subscription = (
    await import('../../src/module/database/model/subscription')
  ).default;
  const Chain = (
    await import('../../src/module/database/model/iap-subscription-chain')
  ).default;
  const User = (await import('../../src/module/database/model/user')).default;
  await initModels(mongoose);
  return {billing, store, access, Subscription, Chain, User};
}

// Period ends are real dates, because the app compares them with now. A
// finished App Store period is past the app's renewal grace (3 days).
function periodEnd(periodOver: boolean) {
  return periodOver
    ? new Date(Date.now() - 4 * DAY)
    : new Date(Date.now() + 30 * DAY);
}

function polarPayload(userId: string, n: Notice, periodOver: boolean) {
  const end = periodEnd(periodOver);
  const ended = n.kind === 'ended';
  return {
    type:
      n.kind === 'active'
        ? 'subscription.active'
        : ended
          ? 'subscription.revoked'
          : 'subscription.canceled',
    timestamp: at(n.at).toISOString(),
    data: {
      id: 'sub_P',
      status: ended ? 'canceled' : 'active',
      product_id: PRODUCT,
      customer_id: 'cus_tear',
      customer: {external_id: userId},
      cancel_at_period_end: n.kind !== 'active',
      current_period_start: new Date(end.getTime() - 30 * DAY).toISOString(),
      current_period_end: end.toISOString(),
      ended_at: ended ? at(n.at).toISOString() : null,
      canceled_at: n.kind !== 'active' ? at(n.at).toISOString() : null,
      modified_at: at(n.at).toISOString(),
    },
  };
}

function appleSnapshot(userId: string, n: Notice, periodOver: boolean) {
  const end = periodEnd(periodOver);
  return {
    provider: 'apple' as const,
    environment: 'Production' as const,
    transactionId: `${userId}:tx_1`,
    chainAliases: [`${userId}:orig_1`],
    productId: 'io.mymemento.app.pro.monthly',
    billingInterval: 'monthly' as const,
    purchaseDate: new Date(end.getTime() - 30 * DAY),
    expiresAt: end,
    entitlementStatus:
      n.kind === 'active'
        ? ('active' as const)
        : n.kind === 'canceling'
          ? ('cancelled_pending_expiry' as const)
          : ('expired' as const),
    entitlementActive: n.kind !== 'ended',
    autoRenewEnabled: n.kind === 'active',
    providerModifiedAt: at(n.at),
    eventType: n.kind,
  };
}

const app = host<App, HostAct, Reply, Snap>({
  async open() {
    loaded ??= boot();
    const booted = await loaded;
    const userId = freshId();
    // Checkout needs the member's email.
    await booted.User.collection.insertOne({
      _id: new (await import('mongoose')).Types.ObjectId(userId),
      email: `${userId}@example.com`,
    });
    return {userId, ...booted};
  },
  async act(a, x) {
    try {
      if (x.op === 'checkout') {
        try {
          await a.billing.createCheckoutSession(a.userId, {
            success_url: 'http://localhost/ok',
            cancel_url: 'http://localhost/no',
          } as Parameters<Billing['createCheckoutSession']>[1]);
          return {ok: true, opened: true};
        } catch (err) {
          const message = String((err as {message?: string}).message);
          // The app's own guard: a plan still paid for blocks a new checkout.
          if (message.includes('Manage plan')) return {ok: true, opened: false};
          throw err;
        }
      }
      if (x.op === 'deliver') {
        const n = x.notice;
        if (n.provider === 'polar') {
          await a.billing.processPolarWebhook(
            polarPayload(a.userId, n, x.periodOver),
            `${a.userId}:${n.id}`,
          );
        } else {
          await a.store.applyStoreSubscriptionSnapshot({
            snapshot: appleSnapshot(a.userId, n, x.periodOver),
            userId: a.userId,
          });
        }
      } else if (x.op === 'period-ends') {
        // Time passing: the stored (absolute) period end is now in the past.
        const past = periodEnd(true);
        if (x.provider === 'polar') {
          await a.Subscription.updateOne(
            {user_id: a.userId, provider_subscription_id: 'sub_P'},
            {$set: {current_period_end: past}},
          );
          await a.Subscription.updateOne(
            {user_id: a.userId, 'polar_subscriptions.sub_P': {$exists: true}},
            {$set: {'polar_subscriptions.sub_P.current_period_end': past}},
          );
        } else {
          // Wherever the record holds the App Store plan, whatever it is
          // labelled as.
          const chains = await a.Chain.find({user_id: a.userId}).lean();
          await a.Subscription.updateOne(
            {
              user_id: a.userId,
              provider_subscription_id: {
                $in: [
                  `${a.userId}:tx_1`,
                  ...chains.map(c => c.latest_transaction_key),
                ],
              },
            },
            {$set: {current_period_end: past}},
          );
          await a.Chain.updateMany(
            {user_id: a.userId},
            {$set: {current_period_end: past}},
          );
        }
      }
      return {ok: true};
    } catch (err) {
      return {error: String((err as {message?: string}).message ?? err)};
    }
  },
  async observe(a) {
    const sub = await a.Subscription.findOne({user_id: a.userId}).lean();
    return {tier: a.access.resolveEffectiveTier(sub)};
  },
});

function emit(s: State, provider: Provider, kind: Notice['kind']) {
  s.clock += 1;
  s.pending.push({id: `evt_${s.clock}`, provider, kind, at: s.clock});
}

type Plans = Readonly<
  Record<Provider, {readonly phase: Phase; readonly periodOver: boolean}>
>;
const pays = (p: {readonly phase: Phase; readonly periodOver: boolean}) =>
  p.phase === 'active' || (p.phase === 'canceling' && !p.periodOver);
const anyPaying = (plans: Plans) => pays(plans.polar) || pays(plans.apple);

export default test<Act, State, {app: typeof app}>({
  id: 'store-vs-polar',
  maxSteps: 16,
  hosts: {app},
  state: () => ({
    clock: 0,
    plans: {
      polar: {phase: 'none', periodOver: false},
      apple: {phase: 'none', periodOver: false},
    },
    pending: [],
    delivered: [],
  }),
  choices(w): Choice<Act>[] {
    const s = w.state;
    const out: Choice<Act>[] = [];
    if (s.plans.polar.phase === 'none') out.push(choice<Act>({op: 'checkout'}));
    if (s.plans.polar.phase === 'opened') out.push(choice<Act>({op: 'pay'}));
    if (s.plans.apple.phase === 'none')
      out.push(choice<Act>({op: 'buy-in-app'}));
    for (const provider of ['polar', 'apple'] as const) {
      const p = s.plans[provider];
      if (p.phase === 'active') out.push(choice<Act>({op: 'cancel', provider}));
      if (p.phase === 'canceling' && !p.periodOver)
        out.push(choice<Act>({op: 'period-ends', provider}));
      if (p.phase === 'canceling' && p.periodOver)
        out.push(choice<Act>({op: 'end', provider}));
    }
    // The member turns off auto-renew in the App Store's settings and no
    // notice ever reaches the app; the plan just runs out.
    if (s.plans.apple.phase === 'active' || s.plans.apple.phase === 'canceling')
      out.push(choice<Act>({op: 'lapse-silently'}));
    s.pending.slice(0, 3).forEach((_, k) => {
      out.push(choice<Act>({op: 'deliver', k}, k === 0 ? 3 : 1));
    });
    if (s.delivered.length) out.push(choice<Act>({op: 'redeliver'}));
    return out;
  },
  act(w, a) {
    const s = w.state;
    if (a.op === 'checkout') {
      w.hosts.app.send({op: 'checkout'});
      return;
    }
    if (a.op === 'pay') {
      s.plans.polar.phase = 'active';
      emit(s, 'polar', 'active');
    } else if (a.op === 'buy-in-app') {
      // The App Store sells regardless of what the member has on the web.
      s.plans.apple.phase = 'active';
      emit(s, 'apple', 'active');
    } else if (a.op === 'cancel') {
      s.plans[a.provider].phase = 'canceling';
      emit(s, a.provider, 'canceling');
    } else if (a.op === 'period-ends') {
      s.plans[a.provider].periodOver = true;
      w.hosts.app.send({op: 'period-ends', provider: a.provider});
      return;
    } else if (a.op === 'lapse-silently') {
      s.plans.apple = {phase: 'ended', periodOver: true};
      w.hosts.app.send({op: 'period-ends', provider: 'apple'});
      return;
    } else if (a.op === 'end') {
      s.plans[a.provider].phase = 'ended';
      emit(s, a.provider, 'ended');
    } else if (a.op === 'deliver' || a.op === 'redeliver') {
      const notice =
        a.op === 'deliver'
          ? s.pending.splice(a.k, 1)[0]
          : s.delivered[s.delivered.length - 1];
      if (a.op === 'deliver') s.delivered.push(notice);
      const periodOver = s.plans[notice.provider].periodOver;
      w.hosts.app.send({op: 'deliver', notice, periodOver});
      return;
    }
    w.hosts.app.send({op: 'none'});
  },
  reply(w, sent, reply) {
    const x = sent.action as HostAct;
    const r = reply as Reply;
    expect('error' in r ? r.error : 'ok', 'host-ok').toEqual('ok');
    if (x.op === 'checkout' && 'ok' in r && r.opened) {
      w.state.plans.polar.phase = 'opened';
    }
  },
  check(w) {
    // Judge once the app has heard everything, and once each provider has
    // done what it does at a period end (ends a plan cancelled at period end).
    if (w.state.pending.length) return;
    const endDue = (['polar', 'apple'] as const).some(
      p =>
        w.state.plans[p].phase === 'canceling' && w.state.plans[p].periodOver,
    );
    if (endDue) return;
    expect(w.snapshots.app.tier, 'entitled-matches-providers').toEqual(
      anyPaying(w.state.plans) ? 'pro' : 'free',
    );
  },
});

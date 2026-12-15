// Model test for time capsules: the sender's create / update / delete, the
// reveal worker, and the linked recipient's received copy.
//
// One free sender, one linked connection (gets an in-app copy) and one
// external email recipient. Mail is a stand-in that records sends. Checks,
// after every step, that both users' usage counters match their capsules,
// that nobody is emailed twice for one capsule, that a capsule already sent
// does not end up a draft again, and that the sender cannot rewrite a
// capsule after it reached its recipients.
//
// Run: yarn test:tear   (needs Bun on PATH)
import './support/env';
import {choice, expect, host, test, type Choice} from '@anomaly/tear/mbt';
import {AsyncLocalStorage} from 'async_hooks';
import {connectMongo, freshId, initModels} from './support/mongo';
import mail from '../../src/module/mail';
import User from '../../src/module/database/model/user';
import Usage from '../../src/module/database/model/usage';
import Beneficiary from '../../src/module/database/model/beneficiary';
import Capsule from '../../src/module/database/model/capsule';
import CapsuleDelivery from '../../src/module/database/model/capsule-delivery';
import {
  createCapsule,
  deleteCapsule,
  updateCapsule,
} from '../../src/module/api/capsule/service';
import {revealCapsules} from '../../src/workers/system/reveal-capsules';

const SLOTS = ['c0', 'c1'] as const;
type Slot = (typeof SLOTS)[number];

type Act =
  | {op: 'create'; c: Slot; scheduled: boolean}
  | {op: 'status'; c: Slot; status: 'draft' | 'pause' | 'scheduled'}
  | {op: 'edit'; c: Slot}
  | {op: 'reveal'; c: Slot}
  | {op: 'delete'; c: Slot}
  | {op: 'recipient-draft'; c: Slot}
  | {op: 'recipient-delete'; c: Slot};
type Reply = {ok: true} | {error: string};

interface Counts {
  timedCounter: number;
  timedReal: number; // capsules in "scheduled"
  capsuleCounter: number;
  capsuleReal: number; // capsules not "received"
}
interface Snap {
  sender: Counts;
  recipient: Counts;
  maxSendsPerRecipient: number;
  // Per slot: the sender's capsule status, whether any recipient was sent
  // it, and whether the sender's body still matches the delivered copy.
  slots: Record<string, {status: string; sent: boolean; bodyMatches: boolean}>;
}
interface State {
  created: Slot[]; // ids stay in the app: they differ between runs
}
interface App {
  sender: string;
  recipient: string; // the linked connection's user id
  recipientEmail: string;
  beneficiaryId: string;
  sends: Map<string, number>; // `${capsuleId}|${email}` -> sends
  ids: Partial<Record<Slot, string>>;
}

// Mail is the external service here: count capsule sends, send nothing.
// Only the reveal worker sends them; it runs inside revealing.run(capsuleId).
const sends = {current: null as Map<string, number> | null};
const revealing = new AsyncLocalStorage<string>();
let patched = false;
function patchMail() {
  if (patched) return;
  patched = true;
  Object.defineProperty(mail, 'sendCapsuleReveal', {
    configurable: true,
    value: async (p: {email: string}) => {
      const key = `${revealing.getStore() ?? 'outside-reveal'}|${p.email}`;
      sends.current?.set(key, (sends.current.get(key) ?? 0) + 1);
      return true;
    },
  });
  Object.defineProperty(mail, 'send', {
    configurable: true,
    value: async () => true,
  });
}

async function makeUser(tag: string) {
  const id = freshId();
  const email = `${tag}-${id}@example.com`;
  await User.create({
    _id: id,
    email,
    first_name: 'Tear',
    last_name: tag,
    nickname: `${tag}-${id}`,
    password: 'not-a-real-password-hash',
    providers: ['password'],
    verified: true,
    deleted: false,
  });
  return {id, email};
}

async function counts(userId: string): Promise<Counts> {
  const usage = await Usage.findOne({user_id: userId}).lean();
  return {
    timedCounter: usage?.timed_message_count ?? 0,
    timedReal: await Capsule.countDocuments({
      user: userId,
      status: 'scheduled',
    }),
    capsuleCounter: usage?.time_capsule_count ?? 0,
    capsuleReal: await Capsule.countDocuments({
      user: userId,
      status: {$ne: 'received'},
    }),
  };
}

function message(err: unknown): string {
  return String((err as {message?: string}).message ?? 'error');
}

const capsules = host<App, Act, Reply, Snap>({
  async open() {
    const mongoose = await connectMongo();
    await initModels(mongoose);
    patchMail();
    const sender = await makeUser('sender');
    const recipient = await makeUser('recipient');
    const [beneficiary] = await Beneficiary.create([
      {
        email: recipient.email,
        name: 'Recipient',
        relationship: 'friend',
        access_scope: 'full_vault',
        status: 'accepted',
        user: recipient.id,
        benefactor: sender.id,
      },
    ]);
    // The connection holds one of the sender's slots, as create() would.
    await Usage.create({user_id: sender.id, beneficiary_count: 1});
    const app: App = {
      sender: sender.id,
      recipient: recipient.id,
      recipientEmail: recipient.email,
      beneficiaryId: String(beneficiary._id),
      sends: new Map(),
      ids: {},
    };
    sends.current = app.sends;
    return app;
  },
  async act(app, a) {
    sends.current = app.sends;
    try {
      if (a.op === 'create') {
        const {data} = await createCapsule(
          {
            title: `Capsule ${a.c}`,
            body: 'original',
            recipients: [app.beneficiaryId, 'outside@example.com'],
            schedule_date: new Date(Date.now() + 86_400_000).toISOString(),
            status: a.scheduled ? 'scheduled' : 'draft',
          } as Parameters<typeof createCapsule>[0],
          app.sender,
        );
        app.ids[a.c] = String(data._id);
        return {ok: true};
      }
      const id = app.ids[a.c];
      if (!id) return {error: 'no-capsule'};
      if (a.op === 'status') {
        await updateCapsule(id, {status: a.status}, app.sender);
      } else if (a.op === 'edit') {
        await updateCapsule(id, {body: 'rewritten'}, app.sender);
      } else if (a.op === 'reveal') {
        await revealing.run(id, () => revealCapsules({data: {capsuleId: id}}));
      } else if (a.op === 'delete') {
        await deleteCapsule(id, app.sender);
      } else {
        const copy = await Capsule.findOne({
          source: id,
          user: app.recipient,
        }).lean();
        if (!copy) return {error: 'no-copy'};
        if (a.op === 'recipient-draft') {
          await updateCapsule(
            String(copy._id),
            {status: 'draft'},
            app.recipient,
          );
        } else {
          await deleteCapsule(String(copy._id), app.recipient);
        }
      }
      return {ok: true};
    } catch (err) {
      return {error: message(err)};
    }
  },
  async observe(app) {
    const slots: Snap['slots'] = {};
    for (const c of SLOTS) {
      const id = app.ids[c];
      if (!id) continue;
      const capsule = await Capsule.findById(id).lean();
      if (!capsule) continue;
      const sent =
        (await CapsuleDelivery.countDocuments({
          capsule_id: id,
          status: {$in: ['sent', 'delivered']},
        })) > 0;
      const copy = await Capsule.findOne({source: id}).lean();
      slots[c] = {
        status: capsule.status,
        sent,
        bodyMatches: !copy || copy.body === capsule.body,
      };
    }
    return {
      sender: await counts(app.sender),
      recipient: await counts(app.recipient),
      maxSendsPerRecipient: Math.max(0, ...app.sends.values()),
      slots,
    };
  },
});

export default test<Act, State, {capsules: typeof capsules}>({
  id: 'time-capsules',
  maxSteps: 10,
  concurrency: 2,
  hosts: {capsules},
  state: () => ({created: []}),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [];
    for (const c of SLOTS) {
      if (!w.state.created.includes(c)) {
        out.push(choice<Act>({op: 'create', c, scheduled: true}, 2));
        out.push(choice<Act>({op: 'create', c, scheduled: false}));
        continue;
      }
      out.push(choice<Act>({op: 'reveal', c}, 2));
      out.push(choice<Act>({op: 'status', c, status: 'draft'}));
      out.push(choice<Act>({op: 'status', c, status: 'pause'}));
      out.push(choice<Act>({op: 'status', c, status: 'scheduled'}));
      out.push(choice<Act>({op: 'edit', c}));
      out.push(choice<Act>({op: 'delete', c}));
      out.push(choice<Act>({op: 'recipient-draft', c}));
      out.push(choice<Act>({op: 'recipient-delete', c}));
    }
    return out;
  },
  act(w, a) {
    w.hosts.capsules.send(a);
  },
  reply(w, sent, reply) {
    const a = sent.action as Act;
    const r = reply as Reply;
    if (a.op === 'create' && 'ok' in r) w.state.created.push(a.c);
  },
  check(w) {
    const s = w.snapshots.capsules;
    expect(s.sender.timedCounter, 'sender-timed-count').toEqual(
      s.sender.timedReal,
    );
    expect(s.sender.capsuleCounter, 'sender-capsule-count').toEqual(
      s.sender.capsuleReal,
    );
    expect(s.recipient.timedCounter, 'recipient-timed-count').toEqual(
      s.recipient.timedReal,
    );
    expect(s.recipient.capsuleCounter, 'recipient-capsule-count').toEqual(
      s.recipient.capsuleReal,
    );
    expect(s.maxSendsPerRecipient <= 1, 'emailed-once').toEqual(true);
    for (const [c, slot] of Object.entries(s.slots)) {
      if (slot.sent) {
        expect(
          ['draft', 'pause'].includes(slot.status),
          `sent-capsule-not-draft:${c}`,
        ).toEqual(false);
      }
      expect(slot.bodyMatches, `delivered-body-frozen:${c}`).toEqual(true);
    }
  },
});

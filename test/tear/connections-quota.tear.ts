// Model test for the free-tier connection limit (2 people).
//
// Drives the real beneficiary create/del, people disconnect and the usage
// reconcile job for one free user and three people, two calls at a time, and
// checks after every step that usage.beneficiary_count matches the people the
// user really has and never lets them past the free limit.
//
// Run: yarn test:tear   (needs Bun on PATH)
import './support/env';
import {choice, expect, host, test, type Choice} from '@anomaly/tear/mbt';
import {connectMongo, freshId, initModels} from './support/mongo';
import User from '../../src/module/database/model/user';
import Usage from '../../src/module/database/model/usage';
import Beneficiary from '../../src/module/database/model/beneficiary';
import {create, del} from '../../src/module/api/beneficiary/service';
import {disconnect} from '../../src/module/api/people/settings';
import {reconcileUsageCounts} from '../../src/module/api/billing/usage-accounting';

const FREE_LIMIT = 2;
const PEOPLE = ['p0', 'p1', 'p2'] as const;
type Person = (typeof PEOPLE)[number];

type Act =
  | {op: 'invite'; p: Person}
  | {op: 'accept'; p: Person}
  | {op: 'disconnect'; p: Person}
  | {op: 'remove'; p: Person}
  | {op: 'reconcile'};
type Reply = {ok: true} | {error: string};
interface Snap {
  counter: number;
  active: number; // connections not removed: what the counter should equal
  statuses: Record<string, string>;
}
interface App {
  owner: string;
  people: Record<Person, {id: string; email: string}>;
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

function message(err: unknown): string {
  const e = err as {message?: string};
  return String(e.message ?? 'error');
}

const people = host<App, Act, Reply, Snap>({
  async open() {
    const mongoose = await connectMongo();
    await initModels(mongoose);
    const owner = (await makeUser('owner')).id;
    const entries = await Promise.all(
      PEOPLE.map(async p => [p, await makeUser(p)] as const),
    );
    return {owner, people: Object.fromEntries(entries) as App['people']};
  },
  async act(app, a) {
    try {
      if (a.op === 'reconcile') {
        await reconcileUsageCounts(app.owner);
        return {ok: true};
      }
      const person = app.people[a.p];
      if (a.op === 'invite') {
        await create(
          {
            email: person.email,
            name: a.p,
            relationship: 'friend',
            access_scope: 'shared_only',
          } as Parameters<typeof create>[0],
          app.owner,
        );
      } else if (a.op === 'accept') {
        // Stands in for the emailed accept flow (OTP), which only flips the
        // invite to accepted and links the person's account.
        await Beneficiary.updateOne(
          {benefactor: app.owner, email: person.email, status: 'pending'},
          {$set: {status: 'accepted', user: person.id}},
        );
      } else if (a.op === 'disconnect') {
        await disconnect(person.id, app.owner, false);
      } else {
        // Deleting by id, as a client holding the id from an earlier list.
        const row = await Beneficiary.findOne({
          benefactor: app.owner,
          email: person.email,
        }).lean();
        if (!row) return {error: 'no-row'};
        await del(String(row._id), app.owner);
      }
      return {ok: true};
    } catch (err) {
      return {error: message(err)};
    }
  },
  async observe(app) {
    const usage = await Usage.findOne({user_id: app.owner}).lean();
    const rows = await Beneficiary.find({benefactor: app.owner}).lean();
    const byEmail = Object.fromEntries(
      PEOPLE.map(p => [app.people[p].email, p]),
    );
    return {
      counter: usage?.beneficiary_count ?? 0,
      active: rows.filter(r => r.status !== 'removed').length,
      statuses: Object.fromEntries(
        rows.map(r => [byEmail[r.email] ?? r.email, r.status]),
      ),
    };
  },
});

export default test<Act, Record<string, never>, {people: typeof people}>({
  id: 'connections-free-limit',
  maxSteps: 12,
  concurrency: 2,
  hosts: {people},
  state: () => ({}),
  choices(): Choice<Act>[] {
    const out: Choice<Act>[] = [choice<Act>({op: 'reconcile'})];
    for (const p of PEOPLE) {
      out.push(choice<Act>({op: 'invite', p}, 2));
      out.push(choice<Act>({op: 'accept', p}));
      out.push(choice<Act>({op: 'disconnect', p}));
      out.push(choice<Act>({op: 'remove', p}));
    }
    return out;
  },
  act(w, a) {
    w.hosts.people.send(a);
  },
  check(w) {
    const s = w.snapshots.people;
    expect(s.counter, 'counter-matches-connections').toEqual(s.active);
    expect(s.active <= FREE_LIMIT, 'within-free-limit').toEqual(true);
  },
});

// Model test for the storage quota ledger (src/module/api/billing/storage-quota.ts).
//
// Drives uploads, stalled uploads, the expiry job, file deletes and the
// billing reconcile job against a real
// in-memory Mongo replica set, two calls at a time, and checks after every
// step that the Usage counters agree with the reservations and the files that
// actually exist, and never exceed the limit.
//
// Run: yarn test:tear   (needs Bun on PATH)
import './support/env';
import {choice, expect, host, test, type Choice} from '@anomaly/tear/mbt';
import {connectMongo, freshId, initModels} from './support/mongo';

// Must be set before src/utils/config is imported (it reads env at load).
const LIMIT = 100;
process.env.STORAGE_LIMIT_FREE_BYTES = String(LIMIT);
process.env.STORAGE_QUOTA_ENFORCEMENT_ENABLED = 'true';

type Quota = typeof import('../../src/module/api/billing/storage-quota');
type Models = {
  mongoose: typeof import('mongoose').default;
  Usage: typeof import('../../src/module/database/model/usage').default;
  StorageReservation: typeof import('../../src/module/database/model/storage-reservation').default;
  File: typeof import('../../src/module/database/model/file').default;
};

const IDS = ['r0', 'r1', 'r2'] as const;

type Act =
  | {op: 'reserve'; id: string; bytes: number}
  | {op: 'upload'; id: string; bytes: number; actual: number}
  | {op: 'finish'; id: string; actual: number}
  | {op: 'age'; id: string}
  | {op: 'expiry-job'}
  | {op: 'delete'; id: string}
  | {op: 'reconcile'};
type Reply = {ok: true; acquired?: boolean} | {error: string};
interface Snap {
  used: number;
  reserved: number;
  fileBytes: number;
  reservations: {
    id: string;
    status: string;
    requested: number;
    committed: number;
  }[];
}
interface App {
  userId: string;
  quota: Quota;
  models: Models;
}

let loaded: Promise<{quota: Quota; models: Models}> | null = null;

async function boot() {
  const mongoose = await connectMongo();
  const quota = await import('../../src/module/api/billing/storage-quota');
  const models: Models = {
    mongoose,
    Usage: (await import('../../src/module/database/model/usage')).default,
    StorageReservation: (
      await import('../../src/module/database/model/storage-reservation')
    ).default,
    File: (await import('../../src/module/database/model/file')).default,
  };
  await initModels(mongoose);
  return {quota, models};
}

function errorCode(err: unknown): string {
  const e = err as {code?: unknown; errorCode?: unknown; message?: string};
  return String(e.errorCode ?? e.code ?? e.message ?? 'error');
}

// persistUploadedFiles (src/module/api/file/service.ts) without the S3 upload:
// reserve, and only if this request acquired the key, create the File row and
// commit the reservation in one transaction; release it if that fails.
async function upload(app: App, rid: string, bytes: number, actual: number) {
  const r = await app.quota.reserveStorage(app.userId, bytes, rid);
  if (!r.acquired) return {error: `not-acquired:${r.status}`};
  return commitUpload(app, rid, actual);
}

// The second half of persistUploadedFiles, once the S3 upload is done.
async function commitUpload(app: App, rid: string, actual: number) {
  const {mongoose, File} = app.models;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const [file] = await File.create(
        [{name: rid, user: app.userId, size: actual, type: 'text/plain'}],
        {session},
      );
      await app.quota.commitStorageReservation(rid, actual, [file.id], session);
    });
  } catch (err) {
    await app.quota.releaseStorageReservation(rid);
    throw err;
  } finally {
    await session.endSession();
  }
  return {ok: true as const};
}

// The tail of removeFile: delete the row, then reconcile the counters.
async function deleteFile(app: App, rid: string) {
  await app.models.File.deleteOne({name: rid, user: app.userId});
  await app.quota.reconcileStorageUsage(app.userId);
}

const ledger = host<App, Act, Reply, Snap>({
  async open() {
    loaded ??= boot();
    const {quota, models} = await loaded;
    // A fresh user per trial keeps trials independent without dropping data.
    return {
      userId: freshId(),
      quota,
      models,
    };
  },
  async act(app, a) {
    try {
      if (a.op === 'reconcile') {
        await app.quota.reconcileStorageUsage(app.userId);
        return {ok: true};
      }
      if (a.op === 'expiry-job') {
        // The billing-usage worker. It scans every user, but trials use
        // fresh users, so only this trial's reservations can be past due.
        await app.quota.releaseExpiredStorageReservations();
        return {ok: true};
      }
      // Reservation ids and file names are global, so scope them to the user.
      const rid = `${app.userId}:${a.id}`;
      if (a.op === 'reserve') {
        const r = await app.quota.reserveStorage(app.userId, a.bytes, rid);
        return {ok: true, acquired: r.acquired};
      }
      if (a.op === 'upload') return await upload(app, rid, a.bytes, a.actual);
      // A stalled upload (an earlier acquired reserve) finally finishing.
      if (a.op === 'finish') return await commitUpload(app, rid, a.actual);
      // Time passing: a held reservation's TTL runs out.
      if (a.op === 'age')
        await app.models.StorageReservation.updateOne(
          {reservation_id: rid, status: 'reserved'},
          {$set: {expires_at: new Date(0)}},
        );
      else await deleteFile(app, rid);
      return {ok: true};
    } catch (err) {
      return {error: errorCode(err)};
    }
  },
  async observe(app) {
    const {Usage, StorageReservation, File} = app.models;
    const usage = await Usage.findOne({user_id: app.userId}).lean();
    const rows = await StorageReservation.find({user_id: app.userId})
      .sort({reservation_id: 1})
      .lean();
    const files = await File.find({user: app.userId, deleted: {$ne: true}})
      .select('size')
      .lean();
    return {
      used: usage?.storage_used_bytes ?? 0,
      reserved: usage?.storage_reserved_bytes ?? 0,
      fileBytes: files.reduce((n, f) => n + (f.size ?? 0), 0),
      reservations: rows.map(r => ({
        id: r.reservation_id.split(':')[1],
        status: r.status,
        requested: r.requested_bytes,
        committed: r.committed_bytes ?? 0,
      })),
    };
  },
});

interface State {
  step: number;
  ops: Act['op'][]; // the ops sent in the current step (one round)
  stalled: string[]; // ids whose reserve acquired and has not finished yet
}

export default test<Act, State, {ledger: typeof ledger}>({
  id: 'storage-quota-ledger',
  maxSteps: 12,
  concurrency: 2,
  hosts: {ledger},
  state: () => ({step: -1, ops: [], stalled: []}),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({op: 'reconcile'}),
      choice<Act>({op: 'expiry-job'}),
    ];
    for (const id of IDS) {
      out.push(choice<Act>({op: 'reserve', id, bytes: 30}));
      out.push(choice<Act>({op: 'reserve', id, bytes: 60}));
      out.push(choice<Act>({op: 'upload', id, bytes: 30, actual: 20}));
      out.push(choice<Act>({op: 'upload', id, bytes: 30, actual: 70}));
      out.push(choice<Act>({op: 'upload', id, bytes: 60, actual: 60}));
      out.push(choice<Act>({op: 'age', id}));
      // Only the request that acquired a reservation goes on to finish it.
      if (w.state.stalled.includes(id)) {
        out.push(choice<Act>({op: 'finish', id, actual: 20}, 2));
        out.push(choice<Act>({op: 'finish', id, actual: 60}, 2));
      }
      out.push(choice<Act>({op: 'delete', id}));
    }
    return out;
  },
  act(w, a) {
    if (w.state.step !== w.step) {
      w.state = {...w.state, step: w.step, ops: []};
    }
    w.state.ops.push(a.op);
    // A request finishes once; the next attempt is a new upload.
    if (a.op === 'finish') {
      w.state.stalled = w.state.stalled.filter(id => id !== a.id);
    }
    w.hosts.ledger.send(a);
  },
  reply(w, sent, reply) {
    const a = sent.action as Act;
    const r = reply as Reply;
    if (
      a.op === 'reserve' &&
      'ok' in r &&
      r.acquired &&
      !w.state.stalled.includes(a.id)
    ) {
      w.state.stalled.push(a.id);
    }
  },
  check(w) {
    const s = w.snapshots.ledger;
    const held = s.reservations
      .filter(r => r.status === 'reserved')
      .reduce((n, r) => n + r.requested, 0);
    expect(s.reserved, 'reserved-matches-ledger').toEqual(held);
    expect(s.used, 'used-matches-files').toEqual(s.fileBytes);
    expect(s.used + s.reserved <= LIMIT, 'within-limit').toEqual(true);
    expect(s.reserved >= 0 && s.used >= 0, 'counters-not-negative').toEqual(
      true,
    );
    // What is really stored or held, not what the counters say.
    expect(s.fileBytes + held <= LIMIT, 'actual-within-limit').toEqual(true);
  },
});

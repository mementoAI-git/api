import type {MongoMemoryReplSet} from 'mongodb-memory-server';
import type {Mongoose} from 'mongoose';

let replSet: MongoMemoryReplSet | null = null;
let booted: Promise<Mongoose> | null = null;

// tear runs model tests in Bun. The bson copy inside mongodb-memory-server
// calls v8.startupSnapshot.isBuildingSnapshot(), which Bun 1.3 throws on.
// We are never building a snapshot, so answer false.
function shimBunSnapshotCheck() {
  const get = process.getBuiltinModule?.bind(process);
  if (!get || !('Bun' in globalThis)) return;
  process.getBuiltinModule = ((id: string) => {
    const mod = get(id);
    if (id !== 'v8' && id !== 'node:v8') return mod;
    return {...mod, startupSnapshot: {isBuildingSnapshot: () => false}};
  }) as typeof process.getBuiltinModule;
}

/**
 * Starts one in-memory single-node replica set per host process (transactions
 * need a replica set) and connects mongoose to it. Trials isolate themselves
 * with fresh user ids rather than dropping data.
 */
export function connectMongo(): Promise<Mongoose> {
  booted ??= (async () => {
    shimBunSnapshotCheck();
    const mongoose = (await import('mongoose')).default;
    const {MongoMemoryReplSet} = await import('mongodb-memory-server');
    replSet = await MongoMemoryReplSet.create({
      replSet: {count: 1, storageEngine: 'wiredTiger'},
    });
    await mongoose.connect(replSet.getUri(), {autoIndex: true});
    return mongoose;
  })();
  return booted;
}

/** Builds every registered model's indexes; call after importing models. */
export async function initModels(mongoose: Mongoose): Promise<void> {
  await Promise.all(Object.values(mongoose.models).map(m => m.init()));
}

/** A fresh 24-hex id, usable as a user id. */
export function freshId(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 24);
}

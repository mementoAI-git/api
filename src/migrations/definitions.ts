import {backfillMemoryRecovery} from '../services/memory-lifecycle';
import type {mongo} from 'mongoose';
import type {DatabaseMigration} from './index';
import {createHash, randomUUID} from 'crypto';
import {runExploreTopicsMigration} from '../module/database/migrations/explore-topics-v2';
import {seedExploreStarterQuestions} from '../module/database/seed/explore-prompts.seed';
import {queueQuickCaptureEnrichment} from '../services/queues/quick-capture';

type Db = mongo.Db;
type ObjectId = mongo.ObjectId;

interface BookmarkDuplicate {
  _id: {memory: string; user: string};
  bookmark_ids: ObjectId[];
}

async function deduplicateBookmarks(db: Db): Promise<void> {
  const bookmarks = db.collection('bookmarks');
  const duplicates = await bookmarks
    .aggregate<BookmarkDuplicate>([
      {$sort: {created_at: 1, _id: 1}},
      {
        $group: {
          _id: {memory: '$memory', user: '$user'},
          bookmark_ids: {$push: '$_id'},
        },
      },
      {$match: {'bookmark_ids.1': {$exists: true}}},
    ])
    .toArray();

  await Promise.all(
    duplicates.map(({bookmark_ids}) =>
      bookmarks.deleteMany({_id: {$in: bookmark_ids.slice(1)}}),
    ),
  );
}

export const MIGRATIONS: readonly DatabaseMigration[] = [
  {
    id: '202608300001_bookmark_dedupe_and_core_query_indexes',
    up: async db => {
      await deduplicateBookmarks(db);

      await Promise.all([
        db
          .collection('bookmarks')
          .createIndex(
            {user: 1, memory: 1},
            {name: 'bookmark_user_memory_lookup'},
          ),
        db
          .collection('memories')
          .createIndex(
            {user: 1, type: 1, created_at: -1},
            {name: 'memory_user_type_created_at_desc'},
          ),
        db
          .collection('messages')
          .createIndex(
            {user: 1, memory: 1, created_at: -1},
            {name: 'message_user_memory_created_at_desc'},
          ),
        db
          .collection('activities')
          .createIndex(
            {user: 1, created_at: -1},
            {name: 'activity_user_created_at_desc'},
          ),
        db.collection('ai_metrics').createIndex(
          {
            event: 1,
            'metadata.client': 1,
            'metadata.version': 1,
            created_at: -1,
          },
          {name: 'metric_event_client_version_created_at_desc'},
        ),
        db
          .collection('archive_exports')
          .createIndex(
            {user_id: 1, created_at: -1},
            {name: 'archive_export_user_created_desc'},
          ),
        db
          .collection('archive_exports')
          .createIndex({expires_at: 1}, {name: 'archive_export_expiry'}),
      ]);
    },
  },
  {
    id: '202609240001_store_billing_identity_and_ownership_indexes',
    up: async db => {
      const subscriptions = db.collection('subscriptions');
      const cursor = subscriptions.find({
        $or: [
          {store_account_token: {$exists: false}},
          {store_account_token: null},
          {store_account_token: ''},
        ],
      });
      for await (const subscription of cursor) {
        await subscriptions.updateOne(
          {_id: subscription._id},
          {$set: {store_account_token: randomUUID()}},
        );
      }

      const transactions = db.collection('iap_transactions');
      const ownershipConflicts = await transactions
        .aggregate([
          {
            $group: {
              _id: {
                provider: '$provider',
                original_transaction_id: '$original_transaction_id',
              },
              users: {$addToSet: {$toString: '$user_id'}},
            },
          },
          {$match: {'users.1': {$exists: true}}},
          {$limit: 1},
        ])
        .toArray();
      if (ownershipConflicts.length > 0) {
        throw new Error(
          'IAP subscription-chain ownership conflict requires manual resolution',
        );
      }
      const transactionCursor = transactions.find({});
      for await (const transaction of transactionCursor) {
        const transactionId = String(transaction.transaction_id || '');
        const originalId = String(
          transaction.original_transaction_id || transactionId,
        );
        if (!transactionId || !originalId || !transaction.provider) continue;
        const transactionKey = createHash('sha256')
          .update(`${transaction.provider}:${transactionId}`)
          .digest('hex');
        const aliasKey = createHash('sha256')
          .update(`${transaction.provider}:${originalId}`)
          .digest('hex');
        const chainId = transaction.chain_id || randomUUID();
        await transactions.updateOne(
          {_id: transaction._id},
          {
            $set: {
              transaction_id: transactionKey,
              transaction_key: transactionKey,
              original_transaction_id: aliasKey,
              chain_id: chainId,
            },
          },
        );
        await db.collection('iap_chain_aliases').updateOne(
          {provider: transaction.provider, alias_key: aliasKey},
          {
            $setOnInsert: {
              provider: transaction.provider,
              alias_key: aliasKey,
              chain_id: chainId,
              user_id: String(transaction.user_id),
              created_at: new Date(),
            },
          },
          {upsert: true},
        );
      }

      await Promise.all([
        subscriptions.createIndex(
          {store_account_token: 1},
          {name: 'subscription_store_account_token_unique', unique: true},
        ),
        db
          .collection('iap_subscription_chains')
          .createIndex(
            {chain_id: 1},
            {name: 'iap_chain_id_unique', unique: true},
          ),
        db
          .collection('iap_subscription_chains')
          .createIndex(
            {provider: 1, user_id: 1},
            {name: 'iap_chain_provider_user'},
          ),
        db
          .collection('iap_chain_aliases')
          .createIndex(
            {provider: 1, alias_key: 1},
            {name: 'iap_chain_alias_unique', unique: true},
          ),
        transactions.createIndex(
          {provider: 1, transaction_key: 1},
          {name: 'iap_transaction_provider_key_unique', unique: true},
        ),
        db
          .collection('store_notification_events')
          .createIndex(
            {provider: 1, event_id: 1},
            {name: 'store_notification_provider_event_unique', unique: true},
          ),
        db
          .collection('store_notification_events')
          .createIndex(
            {status: 1, received_at: 1},
            {name: 'store_notification_status_received'},
          ),
      ]);
    },
  },
  {
    id: '202610030001_explore_topics_starters_and_compatibility',
    up: async () => {
      await runExploreTopicsMigration({apply: true, reverse: false});
      await seedExploreStarterQuestions();
    },
  },
  {
    id: '202610070001_personal_referral_links',
    up: async db => {
      await db
        .collection('users')
        .createIndex(
          {referral_code: 1},
          {unique: true, sparse: true, name: 'referral_code_1'},
        );
      await db
        .collection('users')
        .createIndex({referred_by: 1}, {name: 'referred_by_1'});
    },
  },
  {
    // In-house memory search: one user's vectors are loaded by user; each
    // story piece or message has one embedding.
    id: '202610120001_memory_embedding_indexes',
    up: async db => {
      await db
        .collection('memory_embeddings')
        .createIndex({user: 1}, {name: 'embedding_user'});
      await db
        .collection('memory_embeddings')
        .createIndex(
          {source: 1, source_id: 1, chunk: 1},
          {unique: true, name: 'embedding_source_unique'},
        );
    },
  },
  {
    // Voice actions: "undo that" reads a user's latest; a repeated tool call
    // id runs once; entries expire after a week.
    id: '202610150001_voice_action_indexes',
    up: async db => {
      const actions = db.collection('voice_actions');
      await actions.createIndex(
        {user: 1, created_at: -1},
        {name: 'voice_action_user'},
      );
      await actions.createIndex(
        {user: 1, call_id: 1},
        {
          unique: true,
          name: 'voice_action_call_unique',
          partialFilterExpression: {call_id: {$type: 'string'}},
        },
      );
      await actions.createIndex(
        {created_at: 1},
        {name: 'voice_action_ttl', expireAfterSeconds: 7 * 24 * 60 * 60},
      );
    },
  },
  {
    id: '202610150001_memory_recovery_window',
    up: async db => {
      await backfillMemoryRecovery(db);
      await db.collection('memories').createIndex({status: 1, delete_after: 1});
    },
  },
  {
    id: '202610160001_staff_identity_indexes',
    up: async db => {
      await db
        .collection('staff_accounts')
        .createIndex({email: 1}, {unique: true});
      await db
        .collection('staff_sessions')
        .createIndex({token_hash: 1}, {unique: true});
      await db.collection('staff_sessions').createIndex({staff_id: 1});
      await db
        .collection('staff_sessions')
        .createIndex({expires_at: 1}, {expireAfterSeconds: 0});
      await db.collection('staff_audits').createIndex({staff_id: 1});
    },
  },
  {
    id: '202611050001_insight_batch_indexes',
    up: async db => {
      const batches = db.collection('insight_batches');
      // The unique user index is what limits generation to one reader at a time.
      await batches.createIndex({user: 1}, {unique: true});
      await batches.createIndex({'insights.memories': 1});
    },
  },
  {
    id: '202611060001_insight_evidence_reset',
    up: async db => {
      const batches = db.collection('insight_batches');
      await batches.dropIndex('insights.memories_1').catch(() => undefined);
      await batches.createIndex({'insights.evidence.memory': 1});
      // Batches made under the old rules have no dated evidence to build on.
      await batches.updateMany(
        {},
        {
          $set: {
            insights: [],
            previous_titles: [],
            generated_at: null,
            generating_until: null,
            next_refresh_at: new Date(0),
          },
        },
      );
    },
  },
  {
    id: '202611060002_observation_views',
    up: async db => {
      // The unique user index is what limits curation to one reader at a time.
      await db
        .collection('observation_views')
        .createIndex({user: 1}, {unique: true});
    },
  },
  {
    id: '202611060003_insight_tightened_reset',
    up: async db => {
      // Re-evaluate everyone under the rule against plain descriptions.
      await db.collection('insight_batches').updateMany(
        {},
        {
          $set: {
            insights: [],
            previous_titles: [],
            generated_at: null,
            generating_until: null,
            next_refresh_at: new Date(0),
          },
        },
      );
    },
  },
  {
    id: '202611180001_voice_usage_indexes_and_history',
    up: async db => {
      const usage = db.collection('voice_usages');
      // Production runs with autoIndex off: one record per call, and fast monthly totals.
      await usage.createIndex({user: 1, call_started_at: 1}, {unique: true});
      await usage.createIndex({user: 1, month: 1});
      // Calls made before voice minutes were tracked, so all-time totals include them.
      // Each ended call becomes one record from its saved length; months are UTC
      // (their time zone was never kept). Calls that ended after a member's first
      // tracked call are already counted, so they are skipped. Re-running only
      // raises what is there.
      const firstTracked = new Map<string, number>();
      for await (const row of usage.aggregate<{_id: string; first: number}>([
        {$group: {_id: '$user', first: {$min: '$call_started_at'}}},
      ])) {
        firstTracked.set(String(row._id), row.first);
      }
      const calls = db.collection('voice_calls').find(
        {duration_seconds: {$gt: 0}},
        {
          projection: {
            user: 1,
            duration_seconds: 1,
            ended_at: 1,
            updated_at: 1,
          },
        },
      );
      let batch: mongo.AnyBulkWriteOperation[] = [];
      for await (const call of calls) {
        const endedAt = new Date(call.ended_at ?? call.updated_at).getTime();
        if (!Number.isFinite(endedAt)) continue;
        const tracked = firstTracked.get(String(call.user));
        if (tracked !== undefined && endedAt >= tracked) continue;
        const seconds = Math.min(
          6 * 60 * 60,
          Math.round(call.duration_seconds),
        );
        const startedAt = endedAt - seconds * 1000;
        batch.push({
          updateOne: {
            filter: {user: String(call.user), call_started_at: startedAt},
            update: {
              $max: {seconds},
              $setOnInsert: {
                month: new Date(startedAt).toISOString().slice(0, 7),
                created_at: new Date(),
              },
              $set: {updated_at: new Date()},
            },
            upsert: true,
          },
        });
        if (batch.length >= 500) {
          await usage.bulkWrite(batch, {ordered: false});
          batch = [];
        }
      }
      if (batch.length) await usage.bulkWrite(batch, {ordered: false});
    },
  },
  {
    id: '202611200001_name_saved_voice_calls',
    up: async db => {
      // Voice calls were saved as "Conversation with Memento · <date>" and never named.
      // Queue each one still carrying that title; the worker names it from the
      // transcript and leaves any title a member has since written alone.
      const calls = db.collection('memories').find(
        {
          capture_source: 'voice_call',
          title: {$regex: /^conversation with memento/i},
        },
        {projection: {_id: 1, user: 1}},
      );
      for await (const memory of calls) {
        await queueQuickCaptureEnrichment({
          user_id: String(memory.user),
          memory_id: String(memory._id),
        });
      }
    },
  },
  {
    id: '202612220001_login_events_from_sessions',
    up: async db => {
      // Sign-ins were not recorded before; the sessions still stored (up to
      // 30 days) are the best record of recent ones. Safe to run again.
      const events = db.collection('login_events');
      await events.createIndex(
        {session_id: 1},
        {
          name: 'session_id_1',
          unique: true,
          partialFilterExpression: {session_id: {$type: 'string'}},
        },
      );
      await events.createIndex({user_id: 1, created_at: -1});
      await events.createIndex(
        {created_at: 1},
        {expireAfterSeconds: 400 * 24 * 3600},
      );
      const sessions = db
        .collection('auth_sessions')
        .find(
          {created_at: {$type: 'date'}},
          {projection: {session_id: 1, user_id: 1, client: 1, created_at: 1}},
        );
      for await (const session of sessions) {
        await events.updateOne(
          {session_id: session.session_id},
          {
            $setOnInsert: {
              user_id: session.user_id,
              session_id: session.session_id,
              client: session.client,
              created_at: session.created_at,
            },
          },
          {upsert: true},
        );
      }
    },
  },
];

import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import {
  connectTestDatabase,
  clearTestDatabase,
  closeTestDatabase,
} from '../helpers/database';
import {createUserFixture} from '../helpers/factories';
import Subscription from '../../src/module/database/model/subscription';
import Memory from '../../src/module/database/model/memory';
import File from '../../src/module/database/model/file';
import Usage from '../../src/module/database/model/usage';
import {
  accountDetail,
  listAccounts,
  operationsSummary,
} from '../../src/module/api/staff/operations-service';
import {accountListSchema} from '../../src/module/api/staff/validator';

describe('staff diagnostic projections', () => {
  beforeAll(connectTestDatabase);
  afterEach(async () => {
    vi.restoreAllMocks();
    await clearTestDatabase();
  });
  afterAll(closeTestDatabase);
  it('returns metadata without credentials, private context or billing tokens', async () => {
    const user = await createUserFixture({
      email: 'support@example.com',
      password: 'secret-password',
      private_key: 'secret-private-key',
    });
    const id = String(user._id);
    await Subscription.create({
      user_id: id,
      tier: 'pro',
      status: 'cancelled',
      current_period_end: new Date(0),
      provider_customer_id: 'secret-provider-id',
    });
    await Usage.create({
      user_id: id,
      storage_used_bytes: 1024,
      storage_reserved_bytes: 512,
    });
    const detail = await accountDetail(id.toUpperCase());
    expect(detail.subscription.effective_tier).toBe('free');
    expect(detail.usage?.storage_reserved_bytes).toBe(512);
    expect(JSON.stringify(detail)).not.toMatch(
      /secret-|password|private_key|store_account_token|provider_customer_id/,
    );
    const list = await listAccounts('SUPPORT@example.com', 1);
    expect(list.total).toBe(1);
    expect(JSON.stringify(list)).not.toContain('secret-');
    expect((await listAccounts('.*', 1)).total).toBe(0);
    expect((await listAccounts(id, 1)).total).toBe(1);
  });
  it('distinguishes missing records and zero counts', async () => {
    const user = await createUserFixture();
    const detail = await accountDetail(String(user._id));
    expect(detail.usage).toBeNull();
    expect(detail.subscription.status).toBeNull();
    expect(detail.processing.files_failed).toBe(0);
    expect((await operationsSummary()).counts).toMatchObject({
      accounts: 1,
      files_failed: 0,
      people_active_spaces: 0,
      storage_over_limit: 0,
    });
    await expect(accountDetail('000000000000000000000000')).rejects.toThrow(
      'Account not found',
    );
  });
  it('counts accounts storing more than their plan allows', async () => {
    // Who enforcement would stop uploading, from the last usage reconciliation.
    await Usage.create([
      {user_id: 'a', storage_used_bytes: 300, storage_limit_bytes: 200},
      {user_id: 'b', storage_used_bytes: 200, storage_limit_bytes: 200},
      {user_id: 'c', storage_used_bytes: 10, storage_limit_bytes: 200},
    ]);
    expect((await operationsSummary()).counts.storage_over_limit).toBe(1);
  });

  it('keeps healthy counts when one diagnostic query fails', async () => {
    const query = File.countDocuments({});
    vi.spyOn(query, 'exec').mockRejectedValue(new Error('database timeout'));
    vi.spyOn(File, 'countDocuments').mockReturnValueOnce(query);
    const result = await operationsSummary();
    expect(result.counts.files_processing).toBeNull();
    expect(result.counts.files_failed).toBe(0);
    expect(result.counts.accounts).toBe(0);
  });
  it('does not report zero recovery records when recovery is not deployed', async () => {
    vi.spyOn(Memory.schema, 'path').mockReturnValue(undefined as never);
    expect((await operationsSummary()).counts.memories_recoverable).toBeNull();
  });
  it('bounds pagination and rejects unexpected filters', () => {
    expect(accountListSchema.safeParse({page: 1001}).success).toBe(false);
    expect(accountListSchema.safeParse({search: {$ne: ''}}).success).toBe(
      false,
    );
    expect(accountListSchema.safeParse({limit: 10000}).success).toBe(false);
  });
});

describe('question depth report', () => {
  beforeAll(connectTestDatabase);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  it('counts asked, answered, skipped and not relevant per step', async () => {
    const {default: Prompt} = await import(
      '../../src/module/database/model/prompt'
    );
    const {default: DailyAiPromptCache} = await import(
      '../../src/module/database/model/daily-ai-prompt-cache'
    );
    const {default: ExploreQuestionState} = await import(
      '../../src/module/database/model/explore-question-state'
    );
    const {questionDepthReport} = await import(
      '../../src/module/api/staff/question-depth'
    );
    const user = await createUserFixture();
    const userId = String(user._id);
    const now = new Date();
    const old = new Date(now.getTime() - 40 * 86_400_000);
    const explore = (step: number, generated_at = now) => ({
      stable_id: `personalized:${userId}:test:${Math.random()}`,
      title: `Question step ${step}?`,
      type: 'question',
      category: 'who-i-am',
      source: 'ai-generated',
      owner_user: userId,
      tags: [],
      generation_context: {
        version: 'v2',
        source_ids: [],
        generated_at,
        thread: 'EnHealth rename',
        step,
      },
    });
    const [answered, skipped, ignored, , tooOld] = await Prompt.create([
      explore(1),
      explore(2),
      explore(3),
      explore(1),
      explore(1, old),
    ]);
    await Memory.create({
      user: userId,
      title: 'Answer',
      body: '<p>Because it is shorter.</p>',
      prompt: String(answered._id),
      status: 'published',
    });
    await ExploreQuestionState.create([
      {user: userId, prompt: String(skipped._id), status: 'skipped'},
      {user: userId, prompt: String(ignored._id), status: 'not-relevant'},
      {user: userId, prompt: String(tooOld._id), status: 'skipped'},
    ]);
    await DailyAiPromptCache.create([
      {
        user: userId,
        date_key: '2026-12-23',
        prompt_text: 'What made you pick EnHealth?',
        thread: 'EnHealth rename',
        step: 1,
        generated_at: now,
        expires_at: now,
      },
      {
        user: userId,
        date_key: '2026-12-24',
        prompt_text: 'How has the new name gone down?',
        thread: 'EnHealth rename',
        step: 2,
        generated_at: now,
        expires_at: new Date(now.getTime() + 86_400_000),
      },
    ]);
    // Two stories for the same day's question count as one answer.
    await Memory.create(
      [1, 2].map(n => ({
        user: userId,
        title: `Daily ${n}`,
        body: '<p>Shorter and friendlier.</p>',
        prompt_text: 'What made you pick EnHealth?',
        prompt_type: 'ai-generated',
        prompt_thread: 'EnHealth rename',
        prompt_step: 1,
        reflection_day_key: '2026-12-23',
        status: 'published',
      })),
    );

    const report = await questionDepthReport(now);
    expect(report.days).toBe(30);
    expect(report.explore).toEqual([
      {step: 1, asked: 2, answered: 1, skipped: 0, not_relevant: 0},
      {step: 2, asked: 1, answered: 0, skipped: 1, not_relevant: 0},
      {step: 3, asked: 1, answered: 0, skipped: 0, not_relevant: 1},
    ]);
    expect(report.daily).toEqual([
      {step: 1, asked: 1, answered: 1},
      {step: 2, asked: 1, answered: 0},
    ]);
    expect(JSON.stringify(report)).not.toMatch(/EnHealth|Because/);
  });
});

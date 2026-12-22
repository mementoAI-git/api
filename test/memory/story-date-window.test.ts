import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import {
  connectTestDatabase,
  clearTestDatabase,
  closeTestDatabase,
} from '../helpers/database';
import Memory from '../../src/module/database/model/memory';
import {getStoryMemories} from '../../src/module/api/memory/service';
vi.mock('../../src/services/queues/memory-search', () => ({
  queueMemorySearch: vi.fn(),
}));

const owner = '000000000000000000000001';

describe('stories in a date window', () => {
  beforeAll(connectTestDatabase);
  afterEach(clearTestDatabase);
  afterAll(closeTestDatabase);

  it('returns only stories created inside from (inclusive) and to (exclusive)', async () => {
    const story = (title: string, created_at: string) =>
      Memory.create({
        user: owner,
        status: 'save',
        type: 'story',
        title,
        created_at: new Date(created_at),
      });
    await story('November', '2026-11-30T23:59:00.000Z');
    await story('December start', '2026-12-01T00:00:00.000Z');
    await story('December end', '2026-12-31T23:00:00.000Z');
    await story('January', '2027-01-01T00:00:00.000Z');

    const titles = async (from?: string, to?: string) =>
      (
        await getStoryMemories({page: 1, limit: 25, from, to}, owner)
      ).data.docs.map(doc => (doc as unknown as {title: string}).title);

    expect(
      (
        await titles('2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')
      ).sort(),
    ).toEqual(['December end', 'December start']);
    // A bad value is ignored rather than failing the list.
    expect(await titles('not-a-date')).toHaveLength(4);
  });
});

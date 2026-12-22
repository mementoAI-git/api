import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from 'vitest';
import Beneficiary from '../../src/module/database/model/beneficiary';
import Capsule from '../../src/module/database/model/capsule';
import CapsuleDelivery from '../../src/module/database/model/capsule-delivery';
import Usage from '../../src/module/database/model/usage';
import {
  createCapsule,
  deleteCapsule,
  updateCapsule,
} from '../../src/module/api/capsule/service';
import {revealCapsules} from '../../src/workers/system/reveal-capsules';
import {
  clearTestDatabase,
  closeTestDatabase,
  connectTestReplicaSet,
} from '../helpers/database';
import {createUserFixture} from '../helpers/factories';

vi.mock('../../src/module/mail', () => ({
  default: {sendCapsuleReveal: vi.fn().mockResolvedValue(undefined)},
}));

// Found by the tear model in test/tear/capsules.tear.ts.
describe('capsules after delivery', () => {
  beforeAll(connectTestReplicaSet);
  afterEach(async () => {
    vi.clearAllMocks();
    await clearTestDatabase();
  });
  afterAll(closeTestDatabase);

  async function deliveredCapsule() {
    const sender = await createUserFixture();
    const linked = await createUserFixture();
    const beneficiary = await Beneficiary.create({
      name: 'Linked Person',
      email: linked.email,
      relationship: 'friend',
      status: 'accepted',
      access_scope: 'full_vault',
      user: linked.id,
      benefactor: sender.id,
    });
    const {data} = await createCapsule(
      {
        title: 'For later',
        body: 'original',
        status: 'scheduled',
        schedule_date: new Date(Date.now() + 86_400_000).toISOString(),
        recipients: [beneficiary.id, 'outside@example.com'],
        attachments: [],
        memories: [],
      },
      sender.id,
    );
    const id = String(data._id);
    await revealCapsules({data: {capsuleId: id}});
    const copy = await Capsule.findOne({source: id, user: linked.id});
    return {sender, linked, id, copy: copy!};
  }

  it('refuses to edit, unschedule or reschedule a delivered capsule', async () => {
    const {sender, id} = await deliveredCapsule();
    expect((await Capsule.findById(id))!.status).toBe('delivered');

    for (const change of [
      {body: 'rewritten'},
      {status: 'draft' as const},
      {status: 'scheduled' as const},
    ]) {
      await expect(updateCapsule(id, change, sender.id)).rejects.toThrow(
        'already been delivered',
      );
    }
    const after = await Capsule.findById(id).lean();
    expect(after).toMatchObject({status: 'delivered', body: 'original'});
  });

  it("keeps a received capsule as the sender's message", async () => {
    const {linked, copy} = await deliveredCapsule();

    await expect(
      updateCapsule(copy.id, {status: 'draft'}, linked.id),
    ).rejects.toThrow("can't be changed");
    expect((await Capsule.findById(copy.id))!.status).toBe('received');
  });

  it('does not take a capsule slot back when a received copy is deleted', async () => {
    const {linked, copy} = await deliveredCapsule();
    const own = await createCapsule(
      {
        title: 'Mine',
        body: 'draft',
        status: 'draft',
        recipients: [],
        attachments: [],
        memories: [],
      },
      linked.id,
    );

    await deleteCapsule(copy.id, linked.id);

    const usage = await Usage.findOne({user_id: linked.id}).lean();
    expect(usage?.time_capsule_count).toBe(1);
    expect(own.data.status).toBe('draft');
  });

  it('refuses changes while the capsule is being delivered', async () => {
    const {sender, id} = await deliveredCapsule();
    await Capsule.updateOne(
      {_id: id},
      {$set: {status: 'scheduled', delivery_started_at: new Date()}},
    );

    await expect(
      updateCapsule(id, {status: 'draft'}, sender.id),
    ).rejects.toThrow('being delivered');
    expect(
      await CapsuleDelivery.countDocuments({capsule_id: id, status: 'sent'}),
    ).toBe(1);
  });
});

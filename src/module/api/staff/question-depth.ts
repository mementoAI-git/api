import Memory from '../../database/model/memory';
import Prompt from '../../database/model/prompt';
import DailyAiPromptCache from '../../database/model/daily-ai-prompt-cache';
import ExploreQuestionState from '../../database/model/explore-question-state';
import {keepAnsweredMemories} from '../prompt/answered-memories';

const timeout = 5000;
const DAY_MS = 86_400_000;
export const QUESTION_DEPTH_DAYS = 30;

export interface DailyStepRow {
  step: number;
  asked: number;
  answered: number;
}

export interface ExploreStepRow {
  step: number;
  asked: number;
  answered: number;
  skipped: number;
  not_relevant: number;
}

/**
 * How AI-written questions at each depth step land: asked, answered, skipped,
 * marked not relevant. Counts only; no question or story text leaves here.
 * Covers questions generated in the last QUESTION_DEPTH_DAYS days.
 */
export async function questionDepthReport(now = new Date()) {
  const since = new Date(now.getTime() - QUESTION_DEPTH_DAYS * DAY_MS);
  const [daily, explore] = await Promise.all([
    dailyByStep(since),
    exploreByStep(since),
  ]);
  return {
    days: QUESTION_DEPTH_DAYS,
    collected_at: now.toISOString(),
    daily,
    explore,
  };
}

async function dailyByStep(since: Date): Promise<DailyStepRow[]> {
  const [asked, answered] = await Promise.all([
    DailyAiPromptCache.aggregate<{_id: number; count: number}>([
      {$match: {step: {$in: [1, 2]}, generated_at: {$gte: since}}},
      {$group: {_id: '$step', count: {$sum: 1}}},
    ]).option({maxTimeMS: timeout}),
    // One answer per person per day, however many stories they wrote for it.
    Memory.aggregate<{_id: number; count: number}>([
      {
        $match: {
          prompt_type: 'ai-generated',
          prompt_step: {$in: [1, 2]},
          created_at: {$gte: since},
          status: {$nin: ['draft', 'deleted']},
          purge_requested_at: null,
        },
      },
      {
        $group: {
          _id: {
            step: '$prompt_step',
            user: '$user',
            day: '$reflection_day_key',
          },
        },
      },
      {$group: {_id: '$_id.step', count: {$sum: 1}}},
    ]).option({maxTimeMS: timeout}),
  ]);
  const askedBy = new Map(asked.map(row => [row._id, row.count]));
  const answeredBy = new Map(answered.map(row => [row._id, row.count]));
  return [1, 2].map(step => ({
    step,
    asked: askedBy.get(step) ?? 0,
    answered: answeredBy.get(step) ?? 0,
  }));
}

async function exploreByStep(since: Date): Promise<ExploreStepRow[]> {
  const prompts = await Prompt.find({
    source: 'ai-generated',
    'generation_context.step': {$in: [1, 2, 3]},
    'generation_context.generated_at': {$gte: since},
  })
    .select('_id generation_context.step')
    .maxTimeMS(timeout)
    .lean();
  const stepById = new Map(
    prompts.map(p => [String(p._id), Number(p.generation_context?.step)]),
  );
  const ids = [...stepById.keys()];

  const [candidates, states] = ids.length
    ? await Promise.all([
        Memory.find({
          prompt: {$in: ids},
          status: {$nin: ['draft', 'deleted']},
          purge_requested_at: null,
        })
          .select('prompt body attachments')
          .maxTimeMS(timeout)
          .lean(),
        ExploreQuestionState.find({prompt: {$in: ids}})
          .select('prompt status')
          .maxTimeMS(timeout)
          .lean(),
      ])
    : [[], []];
  const answeredIds = new Set(
    (await keepAnsweredMemories(candidates)).map(m => String(m.prompt)),
  );

  const rows = new Map<number, ExploreStepRow>(
    [1, 2, 3].map(step => [
      step,
      {step, asked: 0, answered: 0, skipped: 0, not_relevant: 0},
    ]),
  );
  for (const [id, step] of stepById) {
    const row = rows.get(step);
    if (!row) continue;
    row.asked += 1;
    if (answeredIds.has(id)) row.answered += 1;
  }
  for (const state of states) {
    const id = String(state.prompt);
    // An answer outranks an earlier skip.
    if (answeredIds.has(id)) continue;
    const row = rows.get(stepById.get(id) ?? 0);
    if (!row) continue;
    if (state.status === 'skipped') row.skipped += 1;
    if (state.status === 'not-relevant') row.not_relevant += 1;
  }
  return [...rows.values()];
}

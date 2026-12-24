/**
 * Question threads: every AI-written reflection question belongs to one
 * subject in the person's life (a "thread") and one step of depth.
 *
 *   1. What happened   facts, who, when, why
 *   2. How it's going  experience so far, surprises, what comes next
 *   3. What it means   reflection on what changed
 *
 * A question may go at most one step past the deepest answered question on its
 * thread. Step 3 also needs the thread to be at least two weeks old. Skips keep
 * the thread where it is; "not relevant" closes it. Threads quiet for months
 * get a light catch-up (step 2 at most).
 */
import Memory from '../../database/model/memory';
import Prompt from '../../database/model/prompt';
import ExploreQuestionState from '../../database/model/explore-question-state';
import {getAnsweredPromptIds, hasAnswerText} from './answered-memories';
import {describeAge} from './question-depth';

export type QuestionStep = 1 | 2 | 3;

const DAY_MS = 86_400_000;
export const STEP_THREE_MIN_AGE_DAYS = 14;
export const QUIET_THREAD_DAYS = 90;
const HISTORY_LIMIT = 15;

export const QUESTION_STEP_RULES = `QUESTION STEPS:
Every question belongs to one thread, meaning one specific subject in the person's life such as "EnHealth rename" or "learning guitar", and one step:
1. What happened: the facts, who was involved, when, why they chose it.
2. How it is going: their experience so far, what surprised them, what was hard, what comes next.
3. What it means: reflection on what changed or what it says about them.

The thread history lists the highest step each thread allows. Never go above it.
A thread that is not in the history is new and allows step 1 only.
When the question is about a subject already in the history, reuse its thread label exactly.
Never ask about a closed thread.
Keep thread labels short: two to four words naming the subject.`;

export const QUESTION_JSON_FORMAT = `Return only a JSON object with this exact shape and nothing else:
{"question": "the question", "thread": "short thread label", "step": 1}`;

export interface ThreadSummary {
  label: string;
  firstSeenAt: Date;
  lastActivityAt: Date;
  deepestAnswered: 0 | QuestionStep;
  answered: number;
  skipped: number;
  waiting: number;
  closed: boolean;
}

export interface ThreadedQuestion {
  question: string;
  thread: string;
  step: QuestionStep;
}

export function normalizeThreadLabel(label: string): string {
  return String(label || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function isStep(value: unknown): value is QuestionStep {
  return value === 1 || value === 2 || value === 3;
}

/** Highest step the next question on this thread may use; 0 means closed. */
export function maxAllowedStep(
  thread: ThreadSummary | undefined,
  cap: QuestionStep,
  now = new Date(),
): 0 | QuestionStep {
  if (!thread) return 1;
  if (thread.closed) return 0;
  let next = Math.min(3, thread.deepestAnswered + 1) as QuestionStep;
  const ageDays = (now.getTime() - thread.firstSeenAt.getTime()) / DAY_MS;
  if (next === 3 && ageDays < STEP_THREE_MIN_AGE_DAYS) next = 2;
  const quietDays = (now.getTime() - thread.lastActivityAt.getTime()) / DAY_MS;
  if (quietDays > QUIET_THREAD_DAYS && next > 2) next = 2;
  return Math.min(next, cap) as QuestionStep;
}

/** Pull {question, thread, step} out of a model reply; null when unusable. */
export function parseThreadedQuestion(raw: string): ThreadedQuestion | null {
  const text = String(raw || '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as Record<
      string,
      unknown
    >;
    const question = String(parsed.question ?? '').trim();
    const thread = String(parsed.thread ?? '').trim();
    const step = Number(parsed.step);
    if (!question || !thread || !isStep(step)) return null;
    return {question, thread: thread.slice(0, 60), step};
  } catch {
    return null;
  }
}

/**
 * Checks a generated question against the thread rules. Returns the question
 * with the thread label snapped to the existing spelling, or a reason it was
 * rejected.
 */
export function checkQuestionStep(
  candidate: ThreadedQuestion,
  threads: ThreadSummary[],
  cap: QuestionStep,
  now = new Date(),
): {ok: true; question: ThreadedQuestion} | {ok: false; reason: string} {
  const key = normalizeThreadLabel(candidate.thread);
  const existing = threads.find(t => normalizeThreadLabel(t.label) === key);
  const allowed = maxAllowedStep(existing, cap, now);
  if (allowed === 0) {
    return {ok: false, reason: `The thread "${candidate.thread}" is closed.`};
  }
  if (candidate.step > allowed) {
    return {
      ok: false,
      reason: `The thread "${candidate.thread}" allows step ${allowed} at most, but the question was step ${candidate.step}.`,
    };
  }
  return {
    ok: true,
    question: {...candidate, thread: existing?.label ?? candidate.thread},
  };
}

export interface ThreadEvent {
  label: string;
  step: QuestionStep;
  at: Date;
  /** `seen` only dates the thread (when a question was first asked). */
  kind: 'answered' | 'skipped' | 'not-relevant' | 'waiting' | 'seen';
}

export function summarizeThreads(events: ThreadEvent[]): ThreadSummary[] {
  const byKey = new Map<string, ThreadSummary>();
  for (const event of events) {
    const key = normalizeThreadLabel(event.label);
    if (!key) continue;
    let thread = byKey.get(key);
    if (!thread) {
      thread = {
        label: event.label,
        firstSeenAt: event.at,
        lastActivityAt: event.at,
        deepestAnswered: 0,
        answered: 0,
        skipped: 0,
        waiting: 0,
        closed: false,
      };
      byKey.set(key, thread);
    }
    if (event.at < thread.firstSeenAt) thread.firstSeenAt = event.at;
    if (event.at > thread.lastActivityAt) thread.lastActivityAt = event.at;
    if (event.kind === 'answered') {
      thread.answered += 1;
      if (event.step > thread.deepestAnswered) {
        thread.deepestAnswered = event.step;
      }
    } else if (event.kind === 'skipped') {
      thread.skipped += 1;
    } else if (event.kind === 'not-relevant') {
      thread.closed = true;
    } else if (event.kind === 'waiting') {
      thread.waiting += 1;
    }
  }
  return [...byKey.values()].sort(
    (a, b) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime(),
  );
}

/** Every threaded question this person was asked, and what they did with it. */
export async function loadQuestionThreads(
  userId: string,
): Promise<ThreadSummary[]> {
  const [explorePrompts, dailyAnswers, states, answeredIds] = await Promise.all(
    [
      Prompt.find({
        owner_user: userId,
        source: 'ai-generated',
        'generation_context.thread': {$exists: true, $ne: null},
      })
        .select('_id generation_context created_at')
        .lean(),
      Memory.find({
        user: userId,
        status: {$nin: ['draft', 'deleted']},
        purge_requested_at: null,
        prompt_thread: {$exists: true, $ne: null},
      })
        .select('prompt_thread prompt_step body attachments created_at')
        .lean(),
      ExploreQuestionState.find({user: userId})
        .select('prompt status updated_at')
        .lean(),
      getAnsweredPromptIds(userId),
    ],
  );

  const answered = new Set(answeredIds.map(String));
  const stateByPrompt = new Map(states.map(s => [String(s.prompt), s]));
  const events: ThreadEvent[] = [];

  for (const prompt of explorePrompts) {
    const ctx = prompt.generation_context;
    if (!ctx?.thread || !isStep(ctx.step)) continue;
    const id = String(prompt._id);
    const state = stateByPrompt.get(id);
    const askedAt = new Date(ctx.generated_at ?? prompt.created_at ?? 0);
    events.push({
      label: ctx.thread,
      step: ctx.step,
      at: state ? new Date(state.updated_at) : askedAt,
      kind: answered.has(id)
        ? 'answered'
        : state?.status === 'not-relevant'
          ? 'not-relevant'
          : state?.status === 'skipped'
            ? 'skipped'
            : 'waiting',
    });
    // The thread began when the question was first asked, not when it was
    // answered or skipped.
    if (state || answered.has(id)) {
      events.push({
        label: ctx.thread,
        step: ctx.step,
        at: askedAt,
        kind: 'seen',
      });
    }
  }

  for (const memory of dailyAnswers) {
    if (!memory.prompt_thread || !isStep(memory.prompt_step)) continue;
    const hasAnswer =
      hasAnswerText(memory.body) || (memory.attachments?.length ?? 0) > 0;
    if (!hasAnswer) continue;
    events.push({
      label: memory.prompt_thread,
      step: memory.prompt_step,
      at: new Date(memory.created_at),
      kind: 'answered',
    });
  }

  return summarizeThreads(events);
}

/** Thread history block shown to the question writer. */
export function formatThreadHistory(
  threads: ThreadSummary[],
  cap: QuestionStep,
  now = new Date(),
): string {
  if (!threads.length) {
    return 'Thread history: none yet. Every thread is new, so use step 1.';
  }
  const lines = threads.slice(0, HISTORY_LIMIT).map(thread => {
    const allowed = maxAllowedStep(thread, cap, now);
    if (allowed === 0) return `- "${thread.label}": closed. Do not ask.`;
    const parts = [
      `first asked ${describeAge(thread.firstSeenAt, now)}`,
      thread.deepestAnswered
        ? `deepest answered step ${thread.deepestAnswered}`
        : 'nothing answered yet',
    ];
    if (thread.skipped) parts.push(`skipped ${thread.skipped}`);
    if (thread.waiting) parts.push(`${thread.waiting} question waiting`);
    return `- "${thread.label}": ${parts.join(', ')}. Allows up to step ${allowed}.`;
  });
  return `Thread history, most recent first:\n${lines.join('\n')}`;
}

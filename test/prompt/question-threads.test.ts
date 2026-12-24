import assert from 'node:assert/strict';
import {test} from 'vitest';
import {
  checkQuestionStep,
  formatThreadHistory,
  maxAllowedStep,
  parseThreadedQuestion,
  summarizeThreads,
  type ThreadEvent,
  type ThreadSummary,
} from '../../src/module/api/prompt/question-threads';

const now = new Date('2026-12-24T12:00:00Z');
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);

function thread(overrides: Partial<ThreadSummary>): ThreadSummary {
  return {
    label: 'EnHealth rename',
    firstSeenAt: daysAgo(0),
    lastActivityAt: daysAgo(0),
    deepestAnswered: 0,
    answered: 0,
    skipped: 0,
    waiting: 0,
    closed: false,
    ...overrides,
  };
}

void test('a new thread starts at step 1', () => {
  assert.equal(maxAllowedStep(undefined, 3, now), 1);
});

void test('goes one step past the deepest answer', () => {
  assert.equal(maxAllowedStep(thread({deepestAnswered: 1}), 3, now), 2);
});

void test('step 3 waits until the thread is two weeks old', () => {
  const young = thread({deepestAnswered: 2, firstSeenAt: daysAgo(3)});
  const settled = thread({deepestAnswered: 2, firstSeenAt: daysAgo(20)});
  assert.equal(maxAllowedStep(young, 3, now), 2);
  assert.equal(maxAllowedStep(settled, 3, now), 3);
});

void test('the daily cap keeps questions at step 2', () => {
  const settled = thread({deepestAnswered: 2, firstSeenAt: daysAgo(40)});
  assert.equal(maxAllowedStep(settled, 2, now), 2);
});

void test('a quiet thread gets a light catch-up', () => {
  const quiet = thread({
    deepestAnswered: 3,
    firstSeenAt: daysAgo(300),
    lastActivityAt: daysAgo(120),
  });
  assert.equal(maxAllowedStep(quiet, 3, now), 2);
});

void test('a closed thread allows nothing', () => {
  assert.equal(maxAllowedStep(thread({closed: true}), 3, now), 0);
});

void test('skips keep the step; not relevant closes the thread', () => {
  const events: ThreadEvent[] = [
    {label: 'EnHealth rename', step: 1, at: daysAgo(5), kind: 'answered'},
    {label: 'enhealth  Rename', step: 2, at: daysAgo(2), kind: 'skipped'},
    {label: 'Guitar lessons', step: 1, at: daysAgo(30), kind: 'seen'},
    {label: 'Guitar lessons', step: 1, at: daysAgo(1), kind: 'not-relevant'},
  ];
  const threads = summarizeThreads(events);
  const enhealth = threads.find(t => t.label === 'EnHealth rename')!;
  const guitar = threads.find(t => t.label === 'Guitar lessons')!;
  assert.equal(enhealth.label, 'EnHealth rename');
  assert.equal(enhealth.deepestAnswered, 1);
  assert.equal(enhealth.skipped, 1);
  assert.equal(enhealth.waiting, 0);
  assert.equal(maxAllowedStep(enhealth, 3, now), 2);
  assert.equal(guitar.closed, true);
  assert.equal(guitar.firstSeenAt.getTime(), daysAgo(30).getTime());
});

void test('reads JSON replies, including fenced ones', () => {
  assert.deepEqual(
    parseThreadedQuestion(
      '```json\n{"question": "What made you pick EnHealth?", "thread": "EnHealth rename", "step": 1}\n```',
    ),
    {
      question: 'What made you pick EnHealth?',
      thread: 'EnHealth rename',
      step: 1,
    },
  );
  assert.equal(parseThreadedQuestion('What made you pick EnHealth?'), null);
  assert.equal(
    parseThreadedQuestion('{"question": "Why?", "thread": "x", "step": 4}'),
    null,
  );
});

void test('rejects the vision question on a story from today', () => {
  const threads = [thread({deepestAnswered: 1})];
  const deep = checkQuestionStep(
    {
      question: 'How did the rename shape your vision for the service?',
      thread: 'EnHealth rename',
      step: 3,
    },
    threads,
    3,
    now,
  );
  assert.ok('reason' in deep);

  const fine = checkQuestionStep(
    {
      question: 'How have people reacted to the new name?',
      thread: 'enhealth rename',
      step: 2,
    },
    threads,
    3,
    now,
  );
  assert.ok(!('reason' in fine));
  if (!('reason' in fine))
    assert.equal(fine.question.thread, 'EnHealth rename');
});

void test('a brand new thread cannot open deeper than step 1', () => {
  const result = checkQuestionStep(
    {question: 'What does running mean to you?', thread: 'Running', step: 2},
    [],
    3,
    now,
  );
  assert.ok('reason' in result);
});

void test('history tells the writer each thread limit', () => {
  const text = formatThreadHistory(
    [thread({deepestAnswered: 1}), thread({label: 'Guitar', closed: true})],
    3,
    now,
  );
  assert.match(
    text,
    /"EnHealth rename": first asked today, deepest answered step 1\. Allows up to step 2\./,
  );
  assert.match(text, /"Guitar": closed/);
  assert.match(formatThreadHistory([], 2, now), /use step 1/);
});

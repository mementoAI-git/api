import {describe, expect, it} from 'vitest';
import {TaskTimeline} from '../../src/module/api/ai/voice/openai-task-timeline';

function clock() {
  let t = 1_000;
  return {now: () => t, advance: (ms: number) => (t += ms)};
}

describe('TaskTimeline', () => {
  it('reports a task once Memento speaks after its answer', () => {
    const c = clock();
    const timeline = new TaskTimeline(c.now);
    timeline.started('d1', 16_200);
    timeline.tool('d1', 'search_memories');
    c.advance(3_000);
    timeline.tool('d1', 'read_story');
    c.advance(2_000);
    timeline.answered('d1');
    c.advance(400);
    expect(timeline.speech('ai')).toEqual([
      {
        delegationId: 'd1',
        offsetMs: 16_200,
        tools: ['search_memories', 'read_story'],
        answeredAfterMs: 5_000,
        spokeAfterMs: 400,
        hostSpokeFirst: false,
      },
    ]);
    // Reported once.
    expect(timeline.speech('ai')).toEqual([]);
  });

  it('marks a task whose answer waited for the host to speak', () => {
    const c = clock();
    const timeline = new TaskTimeline(c.now);
    timeline.started('d1');
    timeline.tool('d1', 'type_text');
    c.advance(1_000);
    timeline.answered('d1');
    c.advance(20_000);
    expect(timeline.speech('user')).toEqual([]);
    c.advance(1_000);
    expect(timeline.speech('ai')).toEqual([
      expect.objectContaining({
        delegationId: 'd1',
        answeredAfterMs: 1_000,
        spokeAfterMs: 21_000,
        hostSpokeFirst: true,
      }),
    ]);
  });

  it('ignores speech while the task is still running', () => {
    const c = clock();
    const timeline = new TaskTimeline(c.now);
    timeline.started('d1');
    c.advance(500);
    expect(timeline.speech('ai')).toEqual([]);
    expect(timeline.speech('user')).toEqual([]);
    c.advance(500);
    timeline.answered('d1');
    c.advance(100);
    expect(timeline.speech('ai')).toEqual([
      expect.objectContaining({hostSpokeFirst: false, spokeAfterMs: 100}),
    ]);
  });

  it('flushes unanswered and unspoken tasks when the call ends', () => {
    const c = clock();
    const timeline = new TaskTimeline(c.now);
    timeline.started('d1');
    timeline.tool('d1', 'quick_note');
    timeline.started('d2');
    c.advance(2_000);
    timeline.answered('d2');
    expect(timeline.flush()).toEqual([
      expect.objectContaining({
        delegationId: 'd1',
        tools: ['quick_note'],
        answeredAfterMs: null,
        spokeAfterMs: null,
      }),
      expect.objectContaining({
        delegationId: 'd2',
        answeredAfterMs: 2_000,
        spokeAfterMs: null,
      }),
    ]);
    expect(timeline.flush()).toEqual([]);
  });

  it('counts tools and answers for a delegation it never saw start', () => {
    const c = clock();
    const timeline = new TaskTimeline(c.now);
    timeline.tool('d9', 'scroll');
    timeline.answered('d9');
    c.advance(50);
    expect(timeline.speech('ai')).toEqual([
      expect.objectContaining({delegationId: 'd9', tools: ['scroll']}),
    ]);
  });
});

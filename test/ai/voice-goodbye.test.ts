import {describe, expect, it} from 'vitest';
import {
  GoodbyeTracker,
  isHostFarewell,
  isMementoFarewell,
} from '../../src/module/api/ai/voice/goodbye';

describe('isHostFarewell', () => {
  it.each([
    'Thanks, that’s all for now. Bye!',
    'Okay, I have to go now. Goodbye, talk to you later.',
    '. Bye',
    'Good night',
    "That's all for today",
    'gotta go',
    "Let's wrap up",
    'Can you end the call?',
    'See you tomorrow',
  ])('spots %j', text => {
    expect(isHostFarewell(text)).toBe(true);
  });

  it.each([
    'I went for a long walk by the river this morning.',
    'My grandmother used to say goodness gracious.',
    'She was a bystander.',
    'I hung up the washing',
  ])('leaves %j alone', text => {
    expect(isHostFarewell(text)).toBe(false);
  });
});

describe('isMementoFarewell', () => {
  it.each([
    'Bye. Take care.',
    'Sure thing. Wrapping up. Bye, take care.',
    'Talk soon!',
  ])('spots %j', text => {
    expect(isMementoFarewell(text)).toBe(true);
  });

  it.each([
    'Mm.',
    'That sounds nice. What was it like out there?',
    'Before you go, do you want to say goodbye to anyone?',
  ])('leaves %j alone', text => {
    expect(isMementoFarewell(text)).toBe(false);
  });
});

describe('GoodbyeTracker', () => {
  it('finishes when Memento answers the host’s goodbye with one', () => {
    const tracker = new GoodbyeTracker();
    expect(tracker.push('user', ' Thanks, that’s all for now')).toBe(false);
    expect(tracker.push('ai', ' Mm.')).toBe(false);
    expect(tracker.push('user', '. Bye')).toBe(false);
    expect(tracker.push('ai', ' Bye.')).toBe(true);
    expect(tracker.push('ai', ' Take care.')).toBe(true);
  });

  it('does not finish on Memento’s goodbye alone', () => {
    const tracker = new GoodbyeTracker();
    tracker.push('user', 'I loved that walk.');
    expect(tracker.push('ai', 'Talk soon about the river!')).toBe(false);
  });

  it('the host speaking again ends the goodbye', () => {
    const tracker = new GoodbyeTracker();
    tracker.push('user', 'Bye!');
    tracker.push('ai', 'Bye, take care.');
    expect(tracker.push('user', 'Oh wait, one more thing')).toBe(false);
    expect(tracker.push('ai', 'Of course, go on.')).toBe(false);
  });

  it('the host’s own goodbye transcribed late keeps the goodbye', () => {
    // Sue's simulator call: the host's "Bye!" was transcribed after Memento
    // had started its goodbye.
    const tracker = new GoodbyeTracker();
    tracker.push('user', ' Thanks. That’s all for now');
    expect(tracker.push('ai', ' Bye. Take')).toBe(true);
    expect(tracker.push('user', '. Bye')).toBe(true);
    expect(tracker.push('ai', ' care.')).toBe(true);
  });

  it('Memento’s goodbye split by the host’s late goodbye still counts', () => {
    // Josef's simulator call: "Take care." arrived around the host's late ". Bye".
    const tracker = new GoodbyeTracker();
    tracker.push('user', ' Thanks, that’s all for now');
    expect(tracker.push('ai', ' Take')).toBe(false);
    expect(tracker.push('user', '. Bye')).toBe(false);
    expect(tracker.push('ai', ' care.')).toBe(true);
  });

  it('the end of the host’s goodbye transcribed inside Memento’s reply still counts', () => {
    // Leo's simulator call: "that's all for" / "Take" / "now" / "care."
    const tracker = new GoodbyeTracker();
    tracker.push('user', ' Thanks, that’s all for');
    expect(tracker.push('ai', ' Take')).toBe(false);
    expect(tracker.push('user', ' now')).toBe(false);
    expect(tracker.push('ai', ' care.')).toBe(true);
  });

  it('a short host remark after Memento’s finished goodbye is a new turn', () => {
    const tracker = new GoodbyeTracker();
    tracker.push('user', 'I have to go');
    expect(tracker.push('ai', 'Take care.')).toBe(true);
    expect(tracker.push('user', 'Actually, wait')).toBe(false);
    expect(tracker.push('ai', ' Sure, tell me.')).toBe(false);
  });

  it('a short host remark that is not a goodbye starts a new reply', () => {
    const tracker = new GoodbyeTracker();
    tracker.push('user', 'Bye!');
    tracker.push('ai', 'Bye, take care.');
    tracker.push('user', 'Oh wait!');
    expect(tracker.push('ai', ' Of course, go on.')).toBe(false);
  });

  it('a blank transcript update from the host keeps the goodbye', () => {
    // Hannah's simulator call.
    const tracker = new GoodbyeTracker();
    tracker.push('user', ' Thanks. That’s all for now. Bye');
    expect(tracker.push('ai', ' Bye. Take')).toBe(true);
    expect(tracker.push('user', ' ')).toBe(true);
  });

  it('the host saying more than a short goodbye after Memento’s ends it', () => {
    const tracker = new GoodbyeTracker();
    tracker.push('user', 'That’s all for now');
    tracker.push('ai', 'Bye, take care.');
    expect(tracker.push('user', 'Bye. Oh wait, actually')).toBe(true);
    expect(tracker.push('user', ' I forgot to tell you something')).toBe(false);
  });

  it('Memento turning it into a question ends the goodbye', () => {
    const tracker = new GoodbyeTracker();
    tracker.push('user', 'I have to go.');
    expect(tracker.push('ai', 'Bye')).toBe(true);
    expect(tracker.push('ai', ', or shall I save this first?')).toBe(false);
  });
});

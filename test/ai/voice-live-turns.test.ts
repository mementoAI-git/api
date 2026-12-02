import assert from 'node:assert/strict';
import test from '../helpers/legacy-test';
import {LiveTurnBuilder} from '../../src/module/api/ai/voice/live-turns';

const user = (delta: string, startMs: number, endMs: number) => ({
  role: 'user' as const,
  delta,
  startMs,
  endMs,
});
const ai = (delta: string, startMs: number, endMs: number) => ({
  role: 'ai' as const,
  delta,
  startMs,
  endMs,
});

test('joins deltas of one speaker into one turn', () => {
  const b = new LiveTurnBuilder({startIndex: 0, gapMs: 1200});
  assert.deepEqual(b.push(user('Hello', 0, 400)), []);
  assert.deepEqual(b.push(user(' there', 450, 800)), []);
  assert.deepEqual(b.flush(), [{index: 0, role: 'user', text: 'Hello there'}]);
});

test('closes the turn when the speaker changes', () => {
  const b = new LiveTurnBuilder({startIndex: 0, gapMs: 1200});
  b.push(user('Hi', 0, 300));
  const closed = b.push(ai('Hello', 400, 700));
  assert.deepEqual(closed, [{index: 0, role: 'user', text: 'Hi'}]);
  assert.equal(b.nextIndex, 1);
});

test('closes the turn after a 1,200 ms gap', () => {
  const b = new LiveTurnBuilder({startIndex: 0, gapMs: 1200});
  b.push(user('One', 0, 500));
  const closed = b.push(user('Two', 1700, 2000));
  assert.deepEqual(closed, [{index: 0, role: 'user', text: 'One'}]);
  assert.deepEqual(b.flush(), [{index: 1, role: 'user', text: 'Two'}]);
});

test('does not close the turn on a gap just under the limit', () => {
  const b = new LiveTurnBuilder({startIndex: 0, gapMs: 1200});
  b.push(user('One', 0, 500));
  assert.deepEqual(b.push(user(' two', 1699, 2000)), []);
});

test('overlapping timestamps stay in the same turn', () => {
  const b = new LiveTurnBuilder({startIndex: 0, gapMs: 1200});
  b.push(user('One', 0, 1000));
  assert.deepEqual(b.push(user(' two', 800, 1200)), []);
  assert.deepEqual(b.flush(), [{index: 0, role: 'user', text: 'One two'}]);
});

test('continues indexes from startIndex after a reconnect', () => {
  const b = new LiveTurnBuilder({startIndex: 7, gapMs: 1200});
  assert.equal(b.nextIndex, 7);
  b.push(user('Back', 0, 300));
  const closed = b.push(ai('Welcome', 400, 800));
  assert.equal(closed[0].index, 7);
  assert.deepEqual(b.flush(), [{index: 8, role: 'ai', text: 'Welcome'}]);
  assert.equal(b.nextIndex, 9);
});

test('drops whitespace-only turns', () => {
  const b = new LiveTurnBuilder({startIndex: 0, gapMs: 1200});
  b.push(user('  ', 0, 100));
  assert.deepEqual(b.push(ai('Hi', 200, 300)), []);
  assert.equal(b.nextIndex, 0);
  assert.deepEqual(b.flush(), [{index: 0, role: 'ai', text: 'Hi'}]);
});

test('flush closes the open turn', () => {
  const b = new LiveTurnBuilder({startIndex: 0, gapMs: 1200});
  b.push(ai(' Open turn ', 0, 300));
  assert.deepEqual(b.flush(), [{index: 0, role: 'ai', text: 'Open turn'}]);
  assert.deepEqual(b.flush(), []);
});

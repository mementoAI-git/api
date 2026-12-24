import assert from 'node:assert/strict';
import {test} from 'vitest';
import {
  EXPLORE_PERSONALIZATION_SYSTEM_INSTRUCTION,
  buildExplorePersonalizationUserPrompt,
} from '../../src/module/api/prompt/explore-personalization';

void test('prohibits unsupported sensitive assumptions and hidden reasoning', () => {
  for (const term of [
    'marriage',
    'children',
    'heartbreak',
    'bereavement',
    'trauma',
    'religion',
    'travel',
    'career success',
    'job loss',
    'illness',
    'major life transitions',
  ]) {
    assert.match(
      EXPLORE_PERSONALIZATION_SYSTEM_INSTRUCTION.toLowerCase(),
      new RegExp(term),
    );
  }
  assert.match(
    EXPLORE_PERSONALIZATION_SYSTEM_INSTRUCTION,
    /exactly one question/i,
  );
  assert.match(EXPLORE_PERSONALIZATION_SYSTEM_INSTRUCTION, /JSON object/i);
  assert.match(EXPLORE_PERSONALIZATION_SYSTEM_INSTRUCTION, /do not reveal/i);
});

void test('builds category-specific context and distinguishes negative feedback strength', () => {
  const prompt = buildExplorePersonalizationUserPrompt({
    categoryTitle: 'Who I Am',
    categoryDescription: 'Personality and identity.',
    sameCategoryAnswers: ['I feel most myself while drawing.'],
    otherContext: ['I have been learning animation.'],
    skippedQuestions: ['When do you feel confident?'],
    notRelevantQuestions: ['How has parenthood changed you?'],
    questionsToAvoid: ['What makes you creative?'],
  });
  assert.match(prompt, /Who I Am/);
  assert.match(prompt, /weak negative signal/i);
  assert.match(prompt, /strong negative signal/i);
  assert.match(prompt, /parenthood/i);
  assert.match(prompt, /drawing/i);
});

void test('keeps questions at the right depth for how recent things are', async () => {
  const {QUESTION_DEPTH_RULES, describeAge} = await import(
    '../../src/module/api/prompt/question-depth'
  );
  assert.ok(
    EXPLORE_PERSONALIZATION_SYSTEM_INSTRUCTION.includes(QUESTION_DEPTH_RULES),
  );
  assert.match(QUESTION_DEPTH_RULES, /last few days/);
  const now = new Date('2026-12-24T12:00:00Z');
  assert.equal(describeAge(new Date('2026-12-24T08:00:00Z'), now), 'today');
  assert.equal(describeAge(new Date('2026-12-23T08:00:00Z'), now), 'yesterday');
  assert.equal(
    describeAge(new Date('2026-12-19T12:00:00Z'), now),
    '5 days ago',
  );
  assert.equal(
    describeAge(new Date('2026-11-24T12:00:00Z'), now),
    '4 weeks ago',
  );
  assert.equal(describeAge(undefined, now), 'date unknown');
});

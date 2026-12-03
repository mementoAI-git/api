import {describe, expect, it} from 'vitest';
import {
  OPENAI_VOICE_FOR_PERSONA,
  openAiVoiceFor,
} from '../../src/module/api/ai/voice/openai-voices';
import {resolveGeminiVoiceName} from '../../src/module/api/ai/service';

describe('openAiVoiceFor', () => {
  it('gives each of the six voices its own GPT-Live voice', () => {
    expect(Object.keys(OPENAI_VOICE_FOR_PERSONA).sort()).toEqual([
      'denver',
      'hannah',
      'josef',
      'leo',
      'maya',
      'sue',
    ]);
    expect(new Set(Object.values(OPENAI_VOICE_FOR_PERSONA)).size).toBe(6);
  });

  it('matches a saved Gemini name through the voice catalogue', () => {
    const {voiceId} = resolveGeminiVoiceName('Leda', 'gemini');
    expect(openAiVoiceFor(voiceId)).toBe('gleam');
  });

  it('falls back to the configured voice for anything else', () => {
    expect(openAiVoiceFor(undefined)).toBe('marin');
    expect(openAiVoiceFor('agent_123')).toBe('marin');
  });
});

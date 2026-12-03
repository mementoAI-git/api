import {describe, expect, it} from 'vitest';
import {
  OPENAI_VOICE_FOR_GEMINI_VOICE,
  openAiVoiceFor,
} from '../../src/module/api/ai/voice/openai-voices';
import {resolveGeminiVoiceName} from '../../src/module/api/ai/service';

describe('openAiVoiceFor', () => {
  it('gives each of the six Gemini voices its own GPT-Live voice', () => {
    expect(Object.keys(OPENAI_VOICE_FOR_GEMINI_VOICE).sort()).toEqual([
      'Aoede',
      'Enceladus',
      'Fenrir',
      'Kore',
      'Leda',
      'Puck',
    ]);
    expect(new Set(Object.values(OPENAI_VOICE_FOR_GEMINI_VOICE)).size).toBe(6);
  });

  it('follows the Gemini voice the app saves, not the server catalogue labels', () => {
    // The app saves Sue as Aoede and Hannah as Kore.
    const sue = resolveGeminiVoiceName('Aoede', 'gemini').voiceName;
    const hannah = resolveGeminiVoiceName('Kore', 'gemini').voiceName;
    expect(openAiVoiceFor(sue)).toBe('marin');
    expect(openAiVoiceFor(hannah)).toBe('halo');
  });

  it('falls back to the configured voice for anything else', () => {
    expect(openAiVoiceFor(undefined)).toBe('marin');
    expect(openAiVoiceFor('agent_123')).toBe('marin');
  });
});

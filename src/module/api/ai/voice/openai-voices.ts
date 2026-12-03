import {OPENAI_LIVE_VOICE} from '../../../../utils/config';

/**
 * The GPT-Live voice for each of the app's six voices (ids from
 * GEMINI_LIVE_VOICE_CATALOG), so a call on OpenAI keeps the person's choice.
 * OpenAI's docs give each voice's accent and presentation, not its tone, so
 * the matches below follow presentation, then a North American accent where
 * one exists, and are tuned by ear. Change them here.
 */
export const OPENAI_VOICE_FOR_PERSONA: Readonly<Record<string, string>> = {
  denver: 'meridian', // grounded, masculine: North American
  sue: 'marin', // warm, feminine: the GPT-Live default
  josef: 'vesper', // steady, masculine: British
  hannah: 'halo', // bright, feminine: British
  maya: 'gleam', // clear, feminine: North American
  leo: 'ripple', // energetic, masculine: Australian
};

/** The GPT-Live voice for a persona id; OPENAI_LIVE_VOICE when there is no match. */
export function openAiVoiceFor(personaId: string | undefined): string {
  return (
    (personaId && OPENAI_VOICE_FOR_PERSONA[personaId]) || OPENAI_LIVE_VOICE
  );
}

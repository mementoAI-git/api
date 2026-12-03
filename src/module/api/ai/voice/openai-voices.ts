import {OPENAI_LIVE_VOICE} from '../../../../utils/config';

/**
 * The GPT-Live voice for each Gemini voice the app offers, so a call on OpenAI
 * keeps the person's choice. Keyed by the Gemini voice name the app saves in
 * `chat_voice` (via resolveGeminiVoiceName), not by GEMINI_LIVE_VOICE_CATALOG's
 * ids: that catalogue has Sue and Hannah the other way round from the app and
 * web, which show Sue for Aoede and Hannah for Kore.
 *
 * OpenAI's docs give each voice's accent and presentation, not its tone, so
 * these follow presentation, then a North American accent where one exists,
 * and are tuned by ear. Change them here.
 */
export const OPENAI_VOICE_FOR_GEMINI_VOICE: Readonly<Record<string, string>> = {
  Fenrir: 'meridian', // app Denver, masculine: North American
  Aoede: 'marin', // app Sue, feminine: the GPT-Live default
  Enceladus: 'vesper', // app Josef, masculine: British
  Kore: 'halo', // app Hannah, feminine: British
  Leda: 'gleam', // app Maya, feminine: North American
  Puck: 'ripple', // app Leo, masculine: Australian
};

/** The GPT-Live voice for a Gemini voice name; OPENAI_LIVE_VOICE when there is no match. */
export function openAiVoiceFor(geminiVoiceName: string | undefined): string {
  return (
    (geminiVoiceName && OPENAI_VOICE_FOR_GEMINI_VOICE[geminiVoiceName]) ||
    OPENAI_LIVE_VOICE
  );
}

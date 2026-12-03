import {
  OPENAI_API_KEY,
  OPENAI_LIVE_DELEGATE_MODEL,
  VOICE_PROVIDER_DEFAULT,
} from '../../../../utils/config';

export type VoiceLiveProvider = 'gemini' | 'openai';

/**
 * OpenAI only when the server default allows it, the client announced the
 * `openai_live` capability, and it is not a connection (person_id) call.
 */
export function chooseVoiceProvider(o: {
  providerDefault: string;
  openaiLive: boolean;
  connectionCall: boolean;
}): VoiceLiveProvider {
  return o.providerDefault === 'openai' && o.openaiLive && !o.connectionCall
    ? 'openai'
    : 'gemini';
}

/** Fails startup when the server defaults to OpenAI but is not configured for it. */
export function assertVoiceProviderConfig(
  providerDefault: string = VOICE_PROVIDER_DEFAULT,
  openaiApiKey: string | undefined = OPENAI_API_KEY,
  delegateModel: string | undefined = OPENAI_LIVE_DELEGATE_MODEL,
): void {
  if (providerDefault !== 'openai') return;
  if (!openaiApiKey) {
    throw new Error(
      'OPENAI_API_KEY is required when VOICE_PROVIDER_DEFAULT=openai',
    );
  }
  if (!delegateModel) {
    throw new Error(
      'OPENAI_LIVE_DELEGATE_MODEL is required when VOICE_PROVIDER_DEFAULT=openai',
    );
  }
}

import {describe, expect, test} from 'vitest';
import {
  assertVoiceProviderConfig,
  chooseVoiceProvider,
} from '../../src/module/api/ai/voice/provider';

describe('chooseVoiceProvider', () => {
  test('openai only when the server default and the client both allow it', () => {
    expect(
      chooseVoiceProvider({
        providerDefault: 'openai',
        openaiLive: true,
        connectionCall: false,
      }),
    ).toBe('openai');
    expect(
      chooseVoiceProvider({
        providerDefault: 'openai',
        openaiLive: false,
        connectionCall: false,
      }),
    ).toBe('gemini');
    expect(
      chooseVoiceProvider({
        providerDefault: 'gemini',
        openaiLive: true,
        connectionCall: false,
      }),
    ).toBe('gemini');
    expect(
      chooseVoiceProvider({
        providerDefault: 'openai',
        openaiLive: true,
        connectionCall: true,
      }),
    ).toBe('gemini');
  });
});

describe('assertVoiceProviderConfig', () => {
  test('throws when openai is the default and the key or delegate model is missing', () => {
    expect(() => assertVoiceProviderConfig('openai', undefined, 'm')).toThrow(
      /OPENAI_API_KEY/,
    );
    expect(() => assertVoiceProviderConfig('openai', 'k', undefined)).toThrow(
      /OPENAI_LIVE_DELEGATE_MODEL/,
    );
    expect(() => assertVoiceProviderConfig('openai', 'k', 'm')).not.toThrow();
  });
  test('does nothing when gemini is the default', () => {
    expect(() =>
      assertVoiceProviderConfig('gemini', undefined, undefined),
    ).not.toThrow();
  });
});

import {describe, expect, it, vi} from 'vitest';

vi.mock('../../src/utils/logger', () => ({
  default: {warn: vi.fn(), info: vi.fn(), error: vi.fn()},
}));

import logger from '../../src/utils/logger';
import {buildLiveSessionConfig} from '../../src/module/api/ai/voice/openai-session-config';

const base = {
  instructions: 'Be kind.',
  greetingInstruction: 'Say hello.',
  recentTurns: [] as {role: 'user' | 'assistant'; text: string}[],
  tools: [],
  record: false,
  voice: 'gleam',
};

const turns = (n: number, text = 'hi') =>
  Array.from({length: n}, (_, i) => ({
    role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    text: `${text} ${i}`,
  }));

describe('buildLiveSessionConfig', () => {
  it('puts the greeting first as a developer message', () => {
    const cfg = buildLiveSessionConfig({
      ...base,
      recentTurns: [
        {role: 'user', text: 'a'},
        {role: 'assistant', text: 'b'},
      ],
    });
    expect(cfg.input[0]).toEqual({
      role: 'developer',
      content: [{type: 'input_text', text: 'Say hello.'}],
    });
    expect(cfg.input[1].content[0].type).toBe('input_text');
    expect(cfg.input[2].content[0].type).toBe('output_text');
    expect(cfg.delegation.type).toBe('responses');
    expect(cfg.audio.output.voice).toBe('gleam');
  });

  it('drops oldest turns past 128 messages', () => {
    const cfg = buildLiveSessionConfig({...base, recentTurns: turns(200)});
    expect(cfg.input.length).toBe(128);
    expect(cfg.input[0].role).toBe('developer');
    expect(cfg.input[127].content[0].text).toBe('hi 199');
  });

  it('drops oldest turns past 8,192 tokens', () => {
    const big = 'x'.repeat(4000); // 1000 tokens each
    const cfg = buildLiveSessionConfig({
      ...base,
      recentTurns: Array.from({length: 20}, (_, i) => ({
        role: 'user' as const,
        text: `${i}:${big}`,
      })),
    });
    const chars = cfg.input.reduce(
      (n, m) => n + m.content.reduce((c, p) => c + p.text.length, 0),
      0,
    );
    expect(Math.ceil(chars / 4)).toBeLessThanOrEqual(8192);
    expect(cfg.input.length).toBeLessThan(21);
    expect(cfg.input[0].role).toBe('developer');
    expect(cfg.input.at(-1)!.content[0].text.startsWith('19:')).toBe(true);
  });

  it('trims instructions over 16,384 tokens', () => {
    const para = 'p'.repeat(1000);
    const instructions = Array.from({length: 100}, () => para).join('\n\n');
    const cfg = buildLiveSessionConfig({...base, instructions});
    expect(Math.ceil(cfg.instructions.length / 4)).toBeLessThanOrEqual(16384);
    expect(cfg.instructions.endsWith('p')).toBe(true);
    expect(cfg.instructions.length).toBeLessThan(instructions.length);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.anything(),
      'voice.openai.instructions_trimmed',
    );
  });

  it('hard-cuts instructions with no paragraph boundary', () => {
    const cfg = buildLiveSessionConfig({
      ...base,
      instructions: 'y'.repeat(100000),
    });
    expect(cfg.instructions.length).toBe(16384 * 4);
  });

  it('store follows record', () => {
    expect(buildLiveSessionConfig({...base, record: true}).store).toBe(true);
    expect(buildLiveSessionConfig({...base, record: false}).store).toBe(false);
  });
});

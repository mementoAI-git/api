import {
  OPENAI_LIVE_DELEGATE_MODEL,
  OPENAI_LIVE_MODEL,
} from '../../../../utils/config';
import logger from '../../../../utils/logger';
import type {OpenAiFunctionTool} from './openai-tools';

const MAX_INPUT_TOKENS = 8192;
const MAX_INPUT_MESSAGES = 128;
const MAX_INSTRUCTION_TOKENS = 16384;

export type LiveInputMessage = {
  role: 'developer' | 'user' | 'assistant';
  content: {type: 'input_text' | 'output_text'; text: string}[];
};

export type LiveSessionConfig = {
  model: string;
  instructions: string;
  input: LiveInputMessage[];
  audio: {output: {voice: string}};
  delegation: {
    type: 'responses';
    responses: {model: string | undefined; tools: OpenAiFunctionTool[]};
  };
  store: boolean;
};

const estimateTokens = (chars: number) => Math.ceil(chars / 4);

const messageChars = (m: LiveInputMessage) =>
  m.content.reduce((n, p) => n + p.text.length, 0);

function trimInstructions(instructions: string): string {
  const maxChars = MAX_INSTRUCTION_TOKENS * 4;
  if (instructions.length <= maxChars) return instructions;
  const window = instructions.slice(0, maxChars);
  const boundary = window.lastIndexOf('\n\n');
  const trimmed = boundary > 0 ? window.slice(0, boundary) : window;
  logger.warn(
    {
      originalTokens: estimateTokens(instructions.length),
      trimmedTokens: estimateTokens(trimmed.length),
    },
    'voice.openai.instructions_trimmed',
  );
  return trimmed;
}

export function buildLiveSessionConfig(o: {
  instructions: string;
  greetingInstruction: string;
  recentTurns: {role: 'user' | 'assistant'; text: string}[];
  tools: OpenAiFunctionTool[];
  record: boolean;
  /** GPT-Live voice name (openAiVoiceFor). Fixed for the session. */
  voice: string;
}): LiveSessionConfig {
  const greeting: LiveInputMessage = {
    role: 'developer',
    content: [{type: 'input_text', text: o.greetingInstruction}],
  };
  const turns: LiveInputMessage[] = o.recentTurns.map(t => ({
    role: t.role,
    content: [
      {
        type: t.role === 'user' ? 'input_text' : 'output_text',
        text: t.text,
      },
    ],
  }));

  let chars =
    messageChars(greeting) + turns.reduce((n, m) => n + messageChars(m), 0);
  let start = 0;
  while (
    start < turns.length &&
    (turns.length - start + 1 > MAX_INPUT_MESSAGES ||
      estimateTokens(chars) > MAX_INPUT_TOKENS)
  ) {
    chars -= messageChars(turns[start]);
    start += 1;
  }

  return {
    model: OPENAI_LIVE_MODEL,
    instructions: trimInstructions(o.instructions),
    input: [greeting, ...turns.slice(start)],
    audio: {output: {voice: o.voice}},
    delegation: {
      type: 'responses',
      responses: {model: OPENAI_LIVE_DELEGATE_MODEL, tools: o.tools},
    },
    store: o.record,
  };
}

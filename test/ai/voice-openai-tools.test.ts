import {describe, expect, it} from 'vitest';
import {Type} from '@google/genai';
import {buildVoiceTools} from '../../src/module/api/ai/live-session-config';
import {
  DEVICE_VOICE_TOOLS,
  isDeviceVoiceTool,
  toOpenAiFunctionTools,
} from '../../src/module/api/ai/voice/openai-tools';

const ALL = {
  memoryTool: true,
  callActions: true,
  serverTools: true,
  screenControl: true,
  screenFields: true,
};

describe('openai voice tools', () => {
  it('converts search_memories with its query and also[] parameters', () => {
    const tools = toOpenAiFunctionTools(buildVoiceTools({memoryTool: true}));
    const tool = tools.find(t => t.name === 'search_memories')!;
    expect(tool.type).toBe('function');
    expect(typeof tool.description).toBe('string');
    expect(tool.parameters.type).toBe('object');
    expect(tool.parameters.properties!.also).toMatchObject({
      type: 'array',
      items: {type: 'string'},
    });
    expect(tool.parameters.required).toEqual(['query']);
  });

  it('converts every declaration buildVoiceTools makes with all flags on, with no Gemini enum values left', () => {
    const gemini = buildVoiceTools(ALL)!;
    const count = gemini.flatMap(t => t.functionDeclarations ?? []).length;
    const result = toOpenAiFunctionTools(gemini);
    expect(result).toHaveLength(count);
    const json = JSON.stringify(result);
    expect(json).not.toMatch(/"(STRING|NUMBER|INTEGER|BOOLEAN|OBJECT|ARRAY)"/);
    expect(json).not.toContain('behavior');
    for (const t of result) {
      expect(typeof t.description).toBe('string');
      expect(t.parameters.type).toBe('object');
    }
  });

  it('handles undefined and parametersJsonSchema declarations', () => {
    expect(toOpenAiFunctionTools(undefined)).toEqual([]);
    const result = toOpenAiFunctionTools([
      {
        functionDeclarations: [
          {name: 'a', parametersJsonSchema: {type: 'object', properties: {}}},
          {name: 'b', parameters: {type: Type.OBJECT}},
        ],
      },
    ]);
    expect(result[0]).toEqual({
      type: 'function',
      name: 'a',
      description: '',
      parameters: {type: 'object', properties: {}},
    });
    expect(result[1].parameters).toEqual({type: 'object'});
  });

  it('device tool set matches the spec list', () => {
    expect([...DEVICE_VOICE_TOOLS].sort()).toEqual(
      [
        'end_call',
        'set_microphone',
        'open_screen',
        'scroll',
        'go_back',
        'press_button',
        'look_at_screen',
        'type_text',
      ].sort(),
    );
    expect(isDeviceVoiceTool('scroll')).toBe(true);
    expect(isDeviceVoiceTool('search_memories')).toBe(false);
  });
});

import type {Schema, Tool} from '@google/genai';

/** Minimal JSON Schema subset the voice tool declarations use. */
export type JsonSchema = {
  type?: string;
  description?: string;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  [key: string]: unknown;
};

export type OpenAiFunctionTool = {
  type: 'function';
  name: string;
  description: string;
  parameters: JsonSchema;
};

/** Tools the device runs itself; every other voice tool runs on the server. */
export const DEVICE_VOICE_TOOLS: ReadonlySet<string> = new Set([
  'end_call',
  'set_microphone',
  'open_screen',
  'scroll',
  'go_back',
  'press_button',
  'look_at_screen',
  'type_text',
]);

export function isDeviceVoiceTool(name: string): boolean {
  return DEVICE_VOICE_TOOLS.has(name);
}

function convertSchema(schema: Schema): JsonSchema {
  const out: JsonSchema = {};
  if (schema.type) out.type = String(schema.type).toLowerCase();
  if (schema.description) out.description = schema.description;
  if (schema.enum) out.enum = schema.enum;
  if (schema.required) out.required = schema.required;
  if (schema.properties) {
    out.properties = {};
    for (const [key, value] of Object.entries(schema.properties)) {
      out.properties[key] = convertSchema(value);
    }
  }
  if (schema.items) out.items = convertSchema(schema.items);
  return out;
}

export function toOpenAiFunctionTools(
  tools: Tool[] | undefined,
): OpenAiFunctionTool[] {
  const result: OpenAiFunctionTool[] = [];
  for (const tool of tools ?? []) {
    for (const declaration of tool.functionDeclarations ?? []) {
      if (!declaration.name) continue;
      const parameters: JsonSchema = declaration.parametersJsonSchema
        ? (declaration.parametersJsonSchema as JsonSchema)
        : declaration.parameters
          ? convertSchema(declaration.parameters)
          : {type: 'object', properties: {}};
      result.push({
        type: 'function',
        name: declaration.name,
        description: declaration.description ?? '',
        parameters,
      });
    }
  }
  return result;
}

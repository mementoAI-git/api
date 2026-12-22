import {createUserContent} from '@google/genai';
import gemini, {GEMINI_MODEL} from '../gemini';
import {extractJson} from '../../utils/helpers';
import {vocabularyInstruction} from './vocabulary';
import {ITranscriptionData} from '../../module/database/model/file';
import {
  AsrProvider,
  AsrTranscriptionInput,
  AsrTranscriptionResult,
} from './types';

export class GeminiAsrProvider implements AsrProvider {
  readonly providerId: string;
  private readonly modelName: string;

  constructor(providerId = 'gemini', modelName = GEMINI_MODEL) {
    this.providerId = providerId;
    this.modelName = modelName;
  }

  async transcribe(
    input: AsrTranscriptionInput,
  ): Promise<AsrTranscriptionResult> {
    const contents = createUserContent([
      input.transcriptionPrompt + vocabularyInstruction(input.vocabulary),
      input.processedFilePart as any,
    ]);
    const response = await gemini.models.generateContent({
      model: this.modelName,
      contents,
      ...(input.textOnly
        ? {
            config: {
              responseMimeType: 'application/json',
              ...(this.modelName.startsWith('gemini-2.5-flash')
                ? {thinkingConfig: {thinkingBudget: 0}}
                : {}),
            },
          }
        : {}),
    });
    const parsed: ITranscriptionData = extractJson(response.text);

    const normalizedData =
      typeof parsed?.full_text === 'string' &&
      (input.textOnly || Array.isArray(parsed?.segments))
        ? parsed
        : {full_text: response.text};

    return {
      data: normalizedData,
      provider: this.providerId,
      model: this.modelName,
      tokenUsage: {
        prompt_tokens: response.usageMetadata?.promptTokenCount,
        completion_tokens: response.usageMetadata?.candidatesTokenCount,
        total_tokens: response.usageMetadata?.totalTokenCount,
      },
    };
  }
}

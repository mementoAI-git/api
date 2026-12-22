import {ITranscriptionData} from '../../module/database/model/file';

export interface AsrTranscriptionInput {
  transcriptionPrompt: string;
  /** Dictation needs only text; stored files still need timed segments. */
  textOnly?: boolean;
  processedFilePart: unknown;
  /** Names the speaker is likely to say, as spelling hints. */
  vocabulary?: string[];
}

export interface AsrTranscriptionResult {
  data: ITranscriptionData | {full_text: string};
  provider: string;
  model: string;
  tokenUsage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

export interface AsrRouterResult extends AsrTranscriptionResult {
  usedFallback: boolean;
}

export interface AsrShadowResult extends AsrTranscriptionResult {
  durationMs: number;
}

export interface AsrProvider {
  readonly providerId: string;
  transcribe(input: AsrTranscriptionInput): Promise<AsrTranscriptionResult>;
}

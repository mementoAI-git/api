import Beneficiary from '../../module/database/model/beneficiary';
import User from '../../module/database/model/user';

/** Enough for anyone's circle while keeping prompts (and Whisper's 224-token hint) small. */
const MAX_WORDS = 60;
const MAX_WORD_LENGTH = 60;
/** Whisper reads only the last 224 tokens of its prompt; this stays safely under that. */
const MAX_WHISPER_PROMPT = 700;

/**
 * Names this member is likely to say: their own and those of their people.
 * Speech models misspell names more than anything else, so they are passed as
 * spelling hints. Never blocks transcription: any failure means no hints.
 */
export async function loadTranscriptionVocabulary(
  userId: string | undefined,
): Promise<string[]> {
  if (!userId) return [];
  try {
    const [user, people] = await Promise.all([
      User.findById(userId).select('first_name last_name nickname').lean(),
      Beneficiary.find({benefactor: userId}).select('name').limit(200).lean(),
    ]);
    return cleanVocabulary([
      user?.first_name,
      user?.last_name,
      user?.nickname,
      ...people.map(person => person.name),
    ]);
  } catch {
    return [];
  }
}

export function cleanVocabulary(words: unknown[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const word of words) {
    if (typeof word !== 'string') continue;
    const value = word.replace(/\s+/g, ' ').trim();
    const key = value.toLowerCase();
    if (!value || value.length > MAX_WORD_LENGTH || seen.has(key)) continue;
    seen.add(key);
    result.push(value);
    if (result.length >= MAX_WORDS) break;
  }
  return result;
}

/** Appended to an LLM transcription prompt. */
export function vocabularyInstruction(words: string[] | undefined): string {
  if (!words?.length) return '';
  return `\n\nSPELLING HINTS: The speaker may mention these names. When you hear one of them, spell it exactly as written here. Never add a name that was not spoken: ${words.join(', ')}.`;
}

/** Whisper's `prompt`: text in the style of the audio that primes its spelling. */
export function whisperPrompt(words: string[] | undefined): string {
  if (!words?.length) return '';
  let prompt = '';
  for (const word of words) {
    const next = prompt ? `${prompt}, ${word}` : word;
    if (next.length > MAX_WHISPER_PROMPT) break;
    prompt = next;
  }
  return `${prompt}.`;
}

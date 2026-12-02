/**
 * What Memento is asked to say as a call's time runs out. Copied word for word
 * from the mobile app (src/features/chat/voice-call-limit.ts), which sends them
 * itself on Gemini calls; on OpenAI calls the server sends them.
 */

/** Asked of Memento when about two minutes remain. */
export const CALL_ENDING_SOON_PROMPT =
  'About two minutes are left in this call. When there is a natural pause, let them know gently, in one short sentence, and offer to pick up again in a new call. Then carry on.';

/** Asked of Memento when the time is up. */
export const CALL_TIME_UP_PROMPT =
  'The time for this call is up. Say a short, warm goodbye in one sentence now, and say they can start a new call any time.';

/** Asked of Memento when about two minutes of the month's free voice minutes remain. */
export const FREE_MINUTES_ENDING_SOON_PROMPT =
  'About two minutes of their free voice minutes for this month are left. When there is a natural pause, let them know gently, in one short sentence. Then carry on.';

/** Asked of Memento when the month's free voice minutes are used up. */
export const FREE_MINUTES_UP_PROMPT =
  'Their free voice minutes for this month are used up. Say a short, warm goodbye in one sentence now, and mention they can upgrade to Pro to keep talking.';

export type CallLimitReason = 'call' | 'free_monthly';

/** The prompts for whichever limit ends the call. */
export function callLimitPrompts(reason: CallLimitReason): {
  endingSoon: string;
  timeUp: string;
} {
  return reason === 'free_monthly'
    ? {
        endingSoon: FREE_MINUTES_ENDING_SOON_PROMPT,
        timeUp: FREE_MINUTES_UP_PROMPT,
      }
    : {endingSoon: CALL_ENDING_SOON_PROMPT, timeUp: CALL_TIME_UP_PROMPT};
}

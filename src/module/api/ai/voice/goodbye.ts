/**
 * Spotting a finished goodbye in a GPT-Live call. GPT-Live's voice model often
 * says goodbye without handing end_call to its delegate, which leaves the call
 * open. The attachment uses these to close the session itself once both sides
 * have said goodbye.
 */

const A = "['’]";

/** The host wants to stop. Matched on the host's latest turn. */
const HOST_FAREWELL = new RegExp(
  [
    'good\\s?bye',
    'bye(?:\\s?bye)?',
    'good\\s?night',
    'see (?:you|ya)',
    '(?:talk|speak) (?:to you )?(?:later|soon|tomorrow)',
    'catch you later',
    '(?:got|have|need) to go',
    'gotta go',
    `that${A}?s all for (?:now|today)`,
    `let${A}?s (?:stop|end|wrap up)`,
    'end (?:the|this) call',
    'hang up',
  ]
    .map(p => `\\b${p}\\b`)
    .join('|'),
  'i',
);

/** Memento's goodbye. Matched on its reply to the host's farewell. */
const MEMENTO_FAREWELL = new RegExp(
  [
    'good\\s?bye',
    'bye',
    'take care',
    'good\\s?night',
    '(?:talk|speak) (?:to you )?(?:soon|later|tomorrow)',
    'see you',
    'until next time',
  ]
    .map(p => `\\b${p}\\b`)
    .join('|'),
  'i',
);

/** A reply that ends in a question is still asking something ("Want to wrap up?"). */
const ENDS_WITH_QUESTION = /\?\s*$/;

export function isHostFarewell(text: string): boolean {
  return HOST_FAREWELL.test(text);
}

export function isMementoFarewell(text: string): boolean {
  const trimmed = text.trim();
  return MEMENTO_FAREWELL.test(trimmed) && !ENDS_WITH_QUESTION.test(trimmed);
}

/**
 * Follows the transcript and says when both sides have said goodbye: the
 * host's latest turn is a farewell and Memento's reply to it is one too.
 */
export class GoodbyeTracker {
  private role: 'user' | 'ai' | null = null;
  private hostText = '';
  private replyText = '';

  /** Adds a transcript delta. Returns true while the call is in a finished goodbye. */
  push(role: 'user' | 'ai', delta: string): boolean {
    if (role !== this.role) {
      if (role === 'user') this.hostText = '';
      else this.replyText = '';
      this.role = role;
    }
    if (role === 'user') this.hostText += delta;
    else this.replyText += delta;
    return this.finished();
  }

  finished(): boolean {
    return (
      this.role === 'ai' &&
      isHostFarewell(this.hostText) &&
      isMementoFarewell(this.replyText)
    );
  }
}

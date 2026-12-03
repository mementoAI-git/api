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

/** At most this many words from the host after Memento's goodbye still count as a goodbye. */
const SHORT_FAREWELL_WORDS = 4;

function isShortHostFarewell(text: string): boolean {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.length <= SHORT_FAREWELL_WORDS && isHostFarewell(text);
}

/**
 * Follows the transcript and says when both sides have said goodbye: the host
 * turn Memento answered was a farewell, and Memento's answer is one too.
 *
 * The host's own words can be transcribed after Memento has started its
 * goodbye (a late ". Bye"). So after Memento's goodbye, a short farewell from
 * the host keeps it finished; anything else from the host ends it.
 */
export class GoodbyeTracker {
  private role: 'user' | 'ai' | null = null;
  /** The host's current turn. */
  private hostText = '';
  /** The host turn Memento's latest reply answers. */
  private answeredText = '';
  private replyText = '';

  /** Adds a transcript delta. Returns true while the call is in a finished goodbye. */
  push(role: 'user' | 'ai', delta: string): boolean {
    // A blank transcript update says nothing; it must not count as the host speaking.
    if (!delta.trim()) return this.finished();
    if (role !== this.role) {
      if (role === 'ai') {
        // Memento carrying on after the host's short goodbye continues the
        // same reply; anything else starts a new one.
        if (!this.finished()) {
          this.answeredText = this.hostText;
          this.replyText = '';
        }
      } else {
        this.hostText = '';
      }
      this.role = role;
    }
    if (role === 'user') this.hostText += delta;
    else this.replyText += delta;
    return this.finished();
  }

  finished(): boolean {
    if (!isHostFarewell(this.answeredText)) return false;
    if (!isMementoFarewell(this.replyText)) return false;
    return this.role === 'ai' || isShortHostFarewell(this.hostText);
  }
}

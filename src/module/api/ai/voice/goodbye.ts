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

function isShort(text: string): boolean {
  return (
    text.trim().split(/\s+/).filter(Boolean).length <= SHORT_FAREWELL_WORDS
  );
}

function isShortHostFarewell(text: string): boolean {
  return isShort(text) && isHostFarewell(text);
}

/** Memento's reply stopped mid-sentence, so what comes next is still part of it. */
function isMidSentence(text: string): boolean {
  return !/[.!?…]["'’”)]*\s*$/.test(text);
}

/**
 * Follows the transcript and says when both sides have said goodbye: the host
 * turn Memento answered was a farewell, and Memento's answer is one too.
 *
 * The host's own words can be transcribed after Memento has started its
 * goodbye (a late ". Bye"), even in the middle of it ("Take" ". Bye" "care.").
 * So a short farewell from the host keeps Memento's reply going and the
 * goodbye finished, and so does any short host fragment that lands while the
 * reply is mid-sentence (the rest of the host's goodbye: "all for" "Take"
 * "now" "care."). Anything else from the host ends it.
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
        const interrupted =
          isShortHostFarewell(this.hostText) ||
          (isShort(this.hostText) && isMidSentence(this.replyText));
        if (this.replyText && interrupted) {
          // The host's short words only interrupted Memento's reply (often a
          // late transcript of what Memento is answering): it is the same
          // reply, answering both.
          this.answeredText += this.hostText;
        } else {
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

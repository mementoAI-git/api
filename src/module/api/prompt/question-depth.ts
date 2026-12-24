/**
 * Shared guidance for every AI-written reflection question (daily prompt and
 * Explore "Just for you"). Keeps questions at the depth a friend would ask,
 * matched to how recently something happened.
 */
export const QUESTION_DEPTH_RULES = `DEPTH AND TIMING:
- Ask the question a curious friend would ask next, not the one an interviewer saves for the end.
- Match depth to how long something has been part of their life. Each memory shows when it was saved.
- If something happened or was decided in the last few days, ask about the plain facts: what happened, why they chose it, how it came about, or how it is going so far.
- Never ask how something recent has shaped, changed, or affected their vision, identity, values, direction, or outlook. They have not had time to know yet.
- The person should be able to answer in a few sentences without first working out a big idea. One layer only.
- Do not use abstract words such as vision, journey, shaped, identity, legacy, transform, or impact unless the person used them first.
- Prefer concrete words: what, why, who, when, how did it go.

Example. Memory saved today: "We renamed our project from EHRMS to EnHealth."
Good: "What made you settle on the name EnHealth?"
Too deep: "How did the decision to rename it shape your vision for the service?"`;

/** "today", "yesterday", "5 days ago", "3 weeks ago", "4 months ago". */
export function describeAge(
  createdAt: Date | string | undefined,
  now = new Date(),
): string {
  if (!createdAt) return 'date unknown';
  const then = new Date(createdAt);
  if (Number.isNaN(then.getTime())) return 'date unknown';
  const days = Math.floor((now.getTime() - then.getTime()) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  if (days < 730) return `${Math.floor(days / 30)} months ago`;
  return `${Math.floor(days / 365)} years ago`;
}

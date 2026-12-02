import {createHmac, timingSafeEqual} from 'crypto';

export type VoiceSessionTicket = {
  userId: string;
  callId: string;
  memoryId: string | null;
  capabilities: {
    memoryTool: boolean;
    callActions: boolean;
    serverTools: boolean;
    screenControl: boolean;
    screenFields: boolean;
  };
  callTicket: string;
  timeZone: string;
  record: boolean;
  deviceModel: string | null;
  callSecondsLeft: number | null;
  /** What ends the call when callSecondsLeft is set; null on tickets issued before this field. */
  callLimitReason: 'call' | 'free_monthly' | null;
  issuedAt: number;
};

const TICKET_LIFETIME_MS = 10 * 60 * 1000;

function signature(payload: string): Buffer {
  const secret = String(process.env.JWT_SECRET || 'memento-voice-call-limit');
  return createHmac('sha256', secret)
    .update(`voice-session:${payload}`)
    .digest();
}

/** Signs what the server decided for a call, so the app can hand it back unchanged. */
export function signVoiceSessionTicket(
  ticket: Omit<VoiceSessionTicket, 'issuedAt'>,
  now = Date.now(),
): string {
  const payload = Buffer.from(
    JSON.stringify({...ticket, issuedAt: now}),
  ).toString('base64url');
  return `${payload}.${signature(payload).toString('base64url')}`;
}

/** The ticket, or null when it is malformed, edited, expired or another member's. */
export function readVoiceSessionTicket(
  userId: string,
  ticket: string,
  now = Date.now(),
): VoiceSessionTicket | null {
  try {
    const parts = String(ticket).split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    const [payload, given] = parts;
    const expected = signature(payload);
    const actual = Buffer.from(given, 'base64url');
    if (
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      return null;
    }
    const data = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    ) as VoiceSessionTicket;
    if (!data || typeof data !== 'object') return null;
    // Tickets issued before callLimitReason existed carry none.
    if (
      data.callLimitReason !== 'call' &&
      data.callLimitReason !== 'free_monthly'
    ) {
      data.callLimitReason = null;
    }
    if (data.userId !== userId) return null;
    if (
      !Number.isFinite(data.issuedAt) ||
      now - data.issuedAt > TICKET_LIFETIME_MS ||
      now < data.issuedAt - TICKET_LIFETIME_MS
    ) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

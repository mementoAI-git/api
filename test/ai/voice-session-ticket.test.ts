import {describe, expect, it} from 'vitest';
import {
  readVoiceSessionTicket,
  signVoiceSessionTicket,
} from '../../src/module/api/ai/voice/session-ticket';

const base = {
  userId: 'user-1',
  callId: 'call-1',
  memoryId: null,
  capabilities: {
    memoryTool: true,
    callActions: true,
    serverTools: false,
    screenControl: false,
    screenFields: false,
  },
  callTicket: '123.sig',
  timeZone: 'Europe/London',
  record: false,
  deviceModel: null,
  callSecondsLeft: 600,
};

describe('voice session ticket', () => {
  it('round-trips for the same user', () => {
    const ticket = signVoiceSessionTicket(base, 1000);
    expect(readVoiceSessionTicket('user-1', ticket, 2000)).toEqual({
      ...base,
      issuedAt: 1000,
    });
  });

  it('returns null for another user', () => {
    const ticket = signVoiceSessionTicket(base, 1000);
    expect(readVoiceSessionTicket('user-2', ticket, 2000)).toBeNull();
  });

  it('returns null after 10 minutes', () => {
    const ticket = signVoiceSessionTicket(base, 1000);
    expect(
      readVoiceSessionTicket('user-1', ticket, 1000 + 600_000),
    ).not.toBeNull();
    expect(readVoiceSessionTicket('user-1', ticket, 1000 + 600_001)).toBeNull();
  });

  it('returns null when the payload is edited', () => {
    const ticket = signVoiceSessionTicket(base, 1000);
    const edited = (ticket[0] === 'A' ? 'B' : 'A') + ticket.slice(1);
    expect(readVoiceSessionTicket('user-1', edited, 2000)).toBeNull();
  });

  it('returns null for malformed input', () => {
    for (const bad of ['', 'nodot', '.', 'a.b', '!!!.???']) {
      expect(readVoiceSessionTicket('user-1', bad, 2000)).toBeNull();
    }
  });
});

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import logger from '../../src/utils/logger';

vi.mock('../../src/module/api/ai/voice/server-tools', () => ({
  runVoiceServerTool: vi.fn(),
}));
vi.mock('../../src/module/api/ai/voice/memory-search', () => ({
  searchMemoriesForVoice: vi.fn(),
}));
vi.mock('../../src/module/api/ai/voice/turns', () => ({
  recordVoiceTurns: vi.fn(),
}));
vi.mock('../../src/module/api/billing/voice-allowance', () => ({
  recordVoiceCallSeconds: vi.fn(),
}));
vi.mock('../../src/module/api/ai/voice/calls', () => ({
  endVoiceCall: vi.fn(),
  saveVoiceCallRecording: vi.fn(),
}));
vi.mock('../../src/services/openai-live', () => ({
  downloadLiveRecording: vi.fn(),
}));
vi.mock('../../src/module/api/file/service', () => ({
  persistUploadedFiles: vi.fn(),
}));

import {
  CALL_END_GRACE_MS,
  GOODBYE_CLOSE_AFTER_MS,
  LiveCallAttachment,
  type SocketLike,
} from '../../src/module/api/ai/voice/live-attachment';
import {claimCallEnd} from '../../src/module/api/ai/voice/live-registry';
import {runVoiceServerTool} from '../../src/module/api/ai/voice/server-tools';
import {searchMemoriesForVoice} from '../../src/module/api/ai/voice/memory-search';
import {recordVoiceTurns} from '../../src/module/api/ai/voice/turns';
import {recordVoiceCallSeconds} from '../../src/module/api/billing/voice-allowance';
import {
  endVoiceCall,
  saveVoiceCallRecording,
} from '../../src/module/api/ai/voice/calls';
import {downloadLiveRecording} from '../../src/services/openai-live';
import {persistUploadedFiles} from '../../src/module/api/file/service';
import {issueCallTicket} from '../../src/module/api/ai/voice/call-limit';
import type {VoiceSessionTicket} from '../../src/module/api/ai/voice/session-ticket';
import {
  CALL_ENDING_SOON_PROMPT,
  CALL_TIME_UP_PROMPT,
  FREE_MINUTES_ENDING_SOON_PROMPT,
  FREE_MINUTES_UP_PROMPT,
} from '../../src/module/api/ai/voice/call-limit-prompts';
import {readWav} from '../../src/module/api/ai/voice/wav-join';

const USER_ID = '64b7f0c2a1b2c3d4e5f60718';
let seq = 0;

class FakeSocket implements SocketLike {
  sent: Array<Record<string, any>> = [];
  closed = false;
  private handlers: Record<string, Array<(...args: any[]) => void>> = {};

  on(event: string, listener: (...args: any[]) => void) {
    (this.handlers[event] ??= []).push(listener);
  }

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }

  close() {
    this.closed = true;
  }

  emit(event: string, ...args: unknown[]) {
    for (const handler of this.handlers[event] ?? []) handler(...args);
  }

  event(payload: Record<string, unknown>) {
    this.emit('message', Buffer.from(JSON.stringify(payload)));
  }
}

function makeTicket(
  over: Partial<VoiceSessionTicket> = {},
): VoiceSessionTicket {
  seq += 1;
  return {
    userId: USER_ID,
    callId: `client-call-${seq}`,
    memoryId: null,
    capabilities: {
      memoryTool: true,
      callActions: true,
      serverTools: true,
      screenControl: true,
      screenFields: true,
    },
    callTicket: issueCallTicket(USER_ID, Date.now()),
    timeZone: 'UTC',
    record: false,
    deviceModel: null,
    callSecondsLeft: null,
    callLimitReason: null,
    issuedAt: Date.now(),
    ...over,
  };
}

async function attach(ticket: VoiceSessionTicket, sessionId = `sess-${++seq}`) {
  const socket = new FakeSocket();
  const connect = vi.fn(() => socket);
  const attachment = new LiveCallAttachment({sessionId, ticket, connect});
  await attachment.start();
  socket.emit('open');
  return {attachment, socket, connect, sessionId};
}

function functionCall(
  eventId: string,
  callId: string,
  name: string,
  args = {},
) {
  return {
    type: 'response.event',
    event_id: eventId,
    event: {
      type: 'response.output_item.done',
      item: {
        type: 'function_call',
        call_id: callId,
        name,
        arguments: JSON.stringify(args),
      },
    },
  };
}

function toolOutputs(socket: FakeSocket) {
  return socket.sent.filter(
    m =>
      m.type === 'response.item.create' &&
      m.item?.type === 'function_call_output',
  );
}

function wav(samples: number[]): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => data.writeInt16LE(s, i * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(4, 24); // 4 Hz mono: 4 samples = 1 second
  header.writeUInt32LE(8, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

describe('LiveCallAttachment', () => {
  beforeEach(() => {
    vi.mocked(recordVoiceTurns).mockResolvedValue(undefined as never);
    vi.mocked(recordVoiceCallSeconds).mockResolvedValue(undefined);
    vi.mocked(endVoiceCall).mockResolvedValue(undefined as never);
    vi.mocked(saveVoiceCallRecording).mockResolvedValue(undefined as never);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects to the attach URL with the server key', async () => {
    const {connect, sessionId} = await attach(makeTicket());
    expect(connect).toHaveBeenCalledWith(
      `wss://api.openai.com/v1/live/sessions/${sessionId}/attach`,
      expect.objectContaining({
        Authorization: expect.stringMatching(/^Bearer /),
      }),
    );
  });

  it('runs a server tool once when the same function call arrives twice', async () => {
    vi.mocked(runVoiceServerTool).mockResolvedValue({
      result: 'Saved.',
      effects: [],
    });
    const ticket = makeTicket();
    const {attachment, socket} = await attach(ticket);

    const event = functionCall('evt-1', 'fc-1', 'update_profile', {
      name: 'Ada',
    });
    socket.event(event);
    socket.event(event);
    await attachment.settled();

    expect(runVoiceServerTool).toHaveBeenCalledTimes(1);
    expect(runVoiceServerTool).toHaveBeenCalledWith(
      USER_ID,
      'update_profile',
      {name: 'Ada'},
      {callId: 'fc-1', sessionId: ticket.callId},
    );
    const outputs = toolOutputs(socket);
    expect(outputs).toHaveLength(1);
    expect(outputs[0].item.call_id).toBe('fc-1');
    expect(JSON.parse(outputs[0].item.output)).toEqual({
      text: 'Saved.',
      effects: [],
    });
    const index = socket.sent.indexOf(outputs[0]);
    expect(socket.sent[index + 1]).toEqual({type: 'response.create'});
  });

  it('runs a server tool once when re-sent with a new event_id but the same call_id', async () => {
    // runVoiceServerTool claims each call_id; a repeat returns the first outcome.
    const claimed = new Map<string, {result: string; effects: []}>();
    let runs = 0;
    vi.mocked(runVoiceServerTool).mockImplementation(
      async (_user, _name, _args, options) => {
        const id = String(options?.callId);
        const first = claimed.get(id);
        if (first) return first;
        runs += 1;
        const outcome = {result: `Run ${runs}`, effects: [] as []};
        claimed.set(id, outcome);
        return outcome;
      },
    );
    const {attachment, socket} = await attach(makeTicket());

    socket.event(functionCall('evt-a', 'fc-same', 'update_profile'));
    await attachment.settled();
    socket.event(functionCall('evt-b', 'fc-same', 'update_profile'));
    await attachment.settled();

    expect(runs).toBe(1);
    for (const call of vi.mocked(runVoiceServerTool).mock.calls) {
      expect(call[3]).toMatchObject({callId: 'fc-same'});
    }
    const outputs = toolOutputs(socket).map(
      o => JSON.parse(o.item.output).text,
    );
    expect(outputs).toEqual(['Run 1', 'Run 1']);
  });

  it('ignores device tools', async () => {
    const {attachment, socket} = await attach(makeTicket());
    socket.event(functionCall('evt-d', 'fc-d', 'end_call'));
    socket.event(
      functionCall('evt-e', 'fc-e', 'open_screen', {screen: 'stories'}),
    );
    await attachment.settled();

    expect(runVoiceServerTool).not.toHaveBeenCalled();
    expect(searchMemoriesForVoice).not.toHaveBeenCalled();
    expect(socket.sent).toEqual([]);
  });

  it('answers search_memories from the memory search', async () => {
    vi.mocked(searchMemoriesForVoice).mockResolvedValue('- A trip to Lagos');
    const ticket = makeTicket();
    const {attachment, socket} = await attach(ticket);
    socket.event(
      functionCall('evt-s', 'fc-s', 'search_memories', {
        query: 'Lagos',
        also: ['trip'],
      }),
    );
    await attachment.settled();

    expect(searchMemoriesForVoice).toHaveBeenCalledWith(USER_ID, 'Lagos', {
      also: ['trip'],
    });
    expect(runVoiceServerTool).not.toHaveBeenCalled();
    expect(JSON.parse(toolOutputs(socket)[0].item.output)).toEqual({
      text: '- A trip to Lagos',
      effects: [],
    });
  });

  it('sends a tool error back as the output', async () => {
    vi.mocked(runVoiceServerTool).mockRejectedValue(
      new Error('Story not found'),
    );
    const {attachment, socket} = await attach(makeTicket());
    socket.event(functionCall('evt-x', 'fc-x', 'open_story', {id: 'nope'}));
    await attachment.settled();

    const outputs = toolOutputs(socket);
    expect(outputs).toHaveLength(1);
    expect(JSON.parse(outputs[0].item.output)).toEqual({
      error: 'Story not found',
    });
    expect(socket.sent.at(-1)).toEqual({type: 'response.create'});
  });

  it('saves turns under the client call id', async () => {
    const ticket = makeTicket();
    const {attachment, socket} = await attach(ticket);

    socket.event({
      type: 'session.input_transcript.delta',
      event_id: 't1',
      delta: 'Hello ',
      start_ms: 0,
      end_ms: 400,
    });
    socket.event({
      type: 'session.input_transcript.delta',
      event_id: 't2',
      delta: 'there',
      start_ms: 450,
      end_ms: 800,
    });
    socket.event({
      type: 'session.output_transcript.delta',
      event_id: 't3',
      delta: 'Hi Ada.',
      start_ms: 1000,
      end_ms: 1800,
    });
    await attachment.settled();

    expect(recordVoiceTurns).toHaveBeenCalledWith(USER_ID, {
      session_id: ticket.callId,
      turns: [{index: 0, role: 'user', text: 'Hello there'}],
    });

    socket.event({
      type: 'session.closed',
      event_id: 'c1',
      usage: {seconds: 12},
    });
    await attachment.settled();

    expect(recordVoiceTurns).toHaveBeenLastCalledWith(USER_ID, {
      session_id: ticket.callId,
      turns: [{index: 1, role: 'ai', text: 'Hi Ada.'}],
    });
  });

  it('continues turn numbering in the next session of the same call', async () => {
    const ticket = makeTicket();
    const first = await attach(ticket);
    first.socket.event({
      type: 'session.input_transcript.delta',
      event_id: 'n1',
      delta: 'One',
      start_ms: 0,
      end_ms: 100,
    });
    first.socket.event({type: 'session.closed', event_id: 'n2'});
    await first.attachment.settled();

    const second = await attach(ticket);
    second.socket.event({
      type: 'session.output_transcript.delta',
      event_id: 'n3',
      delta: 'Two',
      start_ms: 0,
      end_ms: 100,
    });
    second.socket.event({type: 'session.closed', event_id: 'n4'});
    await second.attachment.settled();

    expect(vi.mocked(recordVoiceTurns).mock.calls.map(c => c[1].turns)).toEqual(
      [
        [{index: 0, role: 'user', text: 'One'}],
        [{index: 1, role: 'ai', text: 'Two'}],
      ],
    );
  });

  it('records wall-clock seconds on start, each minute and on close', async () => {
    vi.useFakeTimers({now: 1_700_000_000_000});
    const startedAt = Date.now() - 30_000;
    const ticket = makeTicket({
      callTicket: issueCallTicket(USER_ID, startedAt),
    });
    const {attachment, socket} = await attach(ticket);
    await attachment.settled();
    expect(recordVoiceCallSeconds).toHaveBeenCalledTimes(1);
    expect(recordVoiceCallSeconds).toHaveBeenLastCalledWith(
      USER_ID,
      startedAt,
      {
        now: Date.now(),
        timeZone: 'UTC',
        connected: true,
      },
    );

    await vi.advanceTimersByTimeAsync(60_000);
    expect(recordVoiceCallSeconds).toHaveBeenCalledTimes(2);

    socket.event({
      type: 'session.closed',
      event_id: 'm1',
      usage: {seconds: 80},
    });
    await attachment.settled();
    expect(recordVoiceCallSeconds).toHaveBeenCalledTimes(3);
    expect(endVoiceCall).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(CALL_END_GRACE_MS);
    await attachment.settled();
    expect(recordVoiceCallSeconds).toHaveBeenCalledTimes(3);
    expect(endVoiceCall).toHaveBeenCalledWith(USER_ID, ticket.callId, {
      memory_id: undefined,
      duration_seconds: 90,
    });

    // No more check-ins once the session has closed.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(recordVoiceCallSeconds).toHaveBeenCalledTimes(3);
  });

  function appendedPrompts(socket: FakeSocket) {
    return socket.sent
      .filter(m => m.type === 'session.instructions.append')
      .map(m => m.content);
  }

  it('sends call-limit prompts in GPT-Live’s append shape', async () => {
    vi.useFakeTimers({now: 1_700_000_000_000});
    const {socket} = await attach(
      makeTicket({issuedAt: Date.now(), callSecondsLeft: 150}),
    );
    await vi.advanceTimersByTimeAsync(150_000);
    const appends = socket.sent.filter(
      m => m.type === 'session.instructions.append',
    );
    expect(appends).toHaveLength(2);
    for (const append of appends) {
      // GPT-Live rejects an append without delegation_id
      // (missing_required_parameter); null means session-wide.
      expect(append).toHaveProperty('delegation_id', null);
      expect(typeof append.content).toBe('string');
      expect(append.content.length).toBeGreaterThan(0);
      expect(append).not.toHaveProperty('instructions');
    }
  });

  it('sends ending-soon and time-up from the ticket, not the original call start', async () => {
    vi.useFakeTimers({now: 1_700_000_000_000});
    // A later session of the same call: the call started 100 s ago, and this
    // reconnect's ticket was issued 10 s ago with 200 s left at that moment.
    const ticket = makeTicket({
      callTicket: issueCallTicket(USER_ID, Date.now() - 100_000),
      issuedAt: Date.now() - 10_000,
      callSecondsLeft: 200,
    });
    const {socket} = await attach(ticket);

    // Counting from the call start would end at +100 s; the ticket says +190 s.
    // The warning comes two minutes earlier, at +70 s.
    await vi.advanceTimersByTimeAsync(100_000);
    expect(appendedPrompts(socket)).toEqual([CALL_ENDING_SOON_PROMPT]);
    expect(socket.sent.some(m => m.type === 'session.close')).toBe(false);

    // Time up at issuedAt + 200 s, 190 s after attach.
    await vi.advanceTimersByTimeAsync(89_000);
    expect(appendedPrompts(socket)).toEqual([CALL_ENDING_SOON_PROMPT]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(appendedPrompts(socket)).toEqual([
      CALL_ENDING_SOON_PROMPT,
      CALL_TIME_UP_PROMPT,
    ]);

    // The session closes 15 s after the time-up prompt.
    await vi.advanceTimersByTimeAsync(14_000);
    expect(socket.sent.some(m => m.type === 'session.close')).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(socket.sent.filter(m => m.type === 'session.close')).toHaveLength(1);
  });

  it('warns two minutes before the end', async () => {
    vi.useFakeTimers({now: 1_700_000_000_000});
    const ticket = makeTicket({
      issuedAt: Date.now() - 10_000,
      callSecondsLeft: 200,
    });
    const {socket} = await attach(ticket);

    // End at issuedAt + 200 s = attach + 190 s; warning at attach + 70 s.
    await vi.advanceTimersByTimeAsync(69_000);
    expect(appendedPrompts(socket)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(appendedPrompts(socket)).toEqual([CALL_ENDING_SOON_PROMPT]);
  });

  it('skips the warning when under two minutes are left', async () => {
    vi.useFakeTimers({now: 1_700_000_000_000});
    const {socket} = await attach(makeTicket({callSecondsLeft: 90}));

    await vi.advanceTimersByTimeAsync(89_000);
    expect(appendedPrompts(socket)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(appendedPrompts(socket)).toEqual([CALL_TIME_UP_PROMPT]);
  });

  it('sends the free-minutes prompts for a free_monthly limit', async () => {
    vi.useFakeTimers({now: 1_700_000_000_000});
    const {socket} = await attach(
      makeTicket({callSecondsLeft: 300, callLimitReason: 'free_monthly'}),
    );

    await vi.advanceTimersByTimeAsync(300_000);
    expect(appendedPrompts(socket)).toEqual([
      FREE_MINUTES_ENDING_SOON_PROMPT,
      FREE_MINUTES_UP_PROMPT,
    ]);
  });

  it('ends the call only when the last session for it closes', async () => {
    vi.useFakeTimers({now: 1_700_000_000_000});
    const ticket = makeTicket();
    const first = await attach(ticket);
    const second = await attach(ticket);

    first.socket.event({type: 'session.closed', event_id: 'x1'});
    await first.attachment.settled();
    await vi.advanceTimersByTimeAsync(CALL_END_GRACE_MS);
    await first.attachment.settled();
    expect(endVoiceCall).not.toHaveBeenCalled();

    second.socket.event({type: 'session.closed', event_id: 'x2'});
    await second.attachment.settled();
    // The call is only over once the grace period passes with nothing open.
    await vi.advanceTimersByTimeAsync(CALL_END_GRACE_MS - 1);
    expect(endVoiceCall).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await second.attachment.settled();
    expect(endVoiceCall).toHaveBeenCalledTimes(1);
    expect(endVoiceCall).toHaveBeenCalledWith(
      USER_ID,
      ticket.callId,
      expect.objectContaining({duration_seconds: expect.any(Number)}),
    );
  });

  it('keeps the call going when a reconnect registers within the grace period', async () => {
    vi.useFakeTimers({now: 1_700_000_000_000});
    const ticket = makeTicket({record: true});
    vi.mocked(downloadLiveRecording).mockImplementation(async id =>
      id === 'recon-a' ? wav([1, 2, 3, 4]) : wav([5, 6, 7, 8]),
    );
    vi.mocked(persistUploadedFiles).mockResolvedValue([
      {_id: 'bbbbbbbbbbbbbbbbbbbbbbbb'},
    ] as never);

    // The old session closes before the new one registers.
    const a = await attach(ticket, 'recon-a');
    a.socket.event({type: 'session.closed', event_id: 'g1'});
    await a.attachment.settled();
    await vi.advanceTimersByTimeAsync(5_000);
    const b = await attach(ticket, 'recon-b');

    await vi.advanceTimersByTimeAsync(CALL_END_GRACE_MS);
    await a.attachment.settled();
    expect(endVoiceCall).not.toHaveBeenCalled();
    expect(persistUploadedFiles).not.toHaveBeenCalled();

    b.socket.event({type: 'session.closed', event_id: 'g2'});
    await b.attachment.settled();
    await vi.advanceTimersByTimeAsync(CALL_END_GRACE_MS);
    await b.attachment.settled();

    expect(endVoiceCall).toHaveBeenCalledTimes(1);
    expect(downloadLiveRecording).toHaveBeenCalledWith('recon-a');
    expect(downloadLiveRecording).toHaveBeenCalledWith('recon-b');
    expect(persistUploadedFiles).toHaveBeenCalledTimes(1);
    const [files] = vi.mocked(persistUploadedFiles).mock.calls[0];
    expect(readWav(files[0].buffer).data.length).toBe(16);
    expect(saveVoiceCallRecording).toHaveBeenCalledTimes(1);
  });

  it('still saves the recording when ending the call fails, and frees the end for a retry', async () => {
    vi.useFakeTimers({now: 1_700_000_000_000});
    const ticket = makeTicket({record: true});
    vi.mocked(endVoiceCall).mockRejectedValueOnce(new Error('Mongo blip'));
    vi.mocked(downloadLiveRecording).mockResolvedValue(wav([1, 2, 3, 4]));
    vi.mocked(persistUploadedFiles).mockResolvedValue([
      {_id: 'cccccccccccccccccccccccc'},
    ] as never);

    const {attachment, socket} = await attach(ticket);
    socket.event({type: 'session.closed', event_id: 'f1'});
    await attachment.settled();
    await vi.advanceTimersByTimeAsync(CALL_END_GRACE_MS);
    await attachment.settled();

    expect(endVoiceCall).toHaveBeenCalledTimes(1);
    expect(saveVoiceCallRecording).toHaveBeenCalledWith(
      USER_ID,
      ticket.callId,
      expect.objectContaining({file_id: 'cccccccccccccccccccccccc'}),
    );
    expect(await claimCallEnd(ticket.callId)).toBe(true);
  });

  it('saves one joined recording when the last recorded session closes', async () => {
    vi.useFakeTimers({now: 1_700_000_000_000});
    const ticket = makeTicket({record: true});
    const first = await attach(ticket, 'rec-a');
    const second = await attach(ticket, 'rec-b');
    vi.mocked(downloadLiveRecording).mockImplementation(async id =>
      id === 'rec-a' ? wav([1, 2, 3, 4, 5, 6, 7, 8]) : wav([9, 10, 11, 12]),
    );
    vi.mocked(persistUploadedFiles).mockResolvedValue([
      {_id: 'aaaaaaaaaaaaaaaaaaaaaaaa'},
    ] as never);

    first.socket.event({
      type: 'session.input_transcript.delta',
      event_id: 'r1',
      delta: 'First part',
      start_ms: 0,
      end_ms: 1500,
    });
    first.socket.event({type: 'session.closed', event_id: 'r2'});
    await first.attachment.settled();
    expect(persistUploadedFiles).not.toHaveBeenCalled();

    second.socket.event({
      type: 'session.output_transcript.delta',
      event_id: 'r3',
      delta: 'Second part',
      start_ms: 250,
      end_ms: 750,
    });
    second.socket.event({type: 'session.closed', event_id: 'r4'});
    await second.attachment.settled();
    await vi.advanceTimersByTimeAsync(CALL_END_GRACE_MS);
    await second.attachment.settled();

    expect(downloadLiveRecording).toHaveBeenCalledWith('rec-a');
    expect(downloadLiveRecording).toHaveBeenCalledWith('rec-b');
    expect(persistUploadedFiles).toHaveBeenCalledTimes(1);
    const [files, userId] = vi.mocked(persistUploadedFiles).mock.calls[0];
    expect(userId).toBe(USER_ID);
    expect(files).toHaveLength(1);
    expect(files[0].mimetype).toBe('audio/wav');
    const joined = readWav(files[0].buffer);
    expect(joined.data.length).toBe(24);

    expect(saveVoiceCallRecording).toHaveBeenCalledWith(
      USER_ID,
      ticket.callId,
      {
        file_id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
        duration_seconds: 3,
        segments: [
          {start: 0, end: 1.5, text: 'First part', speaker: 'user'},
          // The second session's audio starts 2 s into the joined file.
          {start: 2.25, end: 2.75, text: 'Second part', speaker: 'ai'},
        ],
      },
    );
  });

  it('logs usage seconds without recording them as minutes', async () => {
    const {attachment, socket} = await attach(makeTicket());
    await attachment.settled();
    const before = vi.mocked(recordVoiceCallSeconds).mock.calls.length;
    socket.event({
      type: 'session.usage.updated',
      event_id: 'u1',
      usage: {seconds: 42},
    });
    await attachment.settled();
    expect(vi.mocked(recordVoiceCallSeconds).mock.calls.length).toBe(before);
  });

  it('logs GPT-Live error events', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const {attachment, socket} = await attach(makeTicket());
    socket.event({
      type: 'error',
      event_id: 'e1',
      error: {
        type: 'invalid_request_error',
        code: 'missing_required_parameter',
        message: "Missing required parameter: 'delegation_id'.",
        param: 'delegation_id',
      },
    });
    await attachment.settled();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'missing_required_parameter',
        param: 'delegation_id',
        message: "Missing required parameter: 'delegation_id'.",
      }),
      'voice.openai.provider_error',
    );
  });

  it('logs each task with when its answer came back and was spoken', async () => {
    vi.useFakeTimers({now: 1_700_000_000_000});
    const info = vi.spyOn(logger, 'info');
    const {attachment, socket} = await attach(makeTicket());
    const inner = (id: string, event: Record<string, unknown>) =>
      socket.event({
        type: 'response.event',
        event_id: id,
        delegation_id: 'd1',
        event,
      });
    socket.event({
      type: 'session.delegation.created',
      event_id: 't1',
      offset_ms: 16_200,
      delegation: {id: 'd1', type: 'delegation', target: 'responses'},
    });
    inner('t2', {
      type: 'response.output_item.done',
      item: {type: 'function_call', call_id: 'c1', name: 'type_text'},
    });
    await vi.advanceTimersByTimeAsync(1_000);
    inner('t3', {type: 'response.output_item.done', item: {type: 'message'}});
    await vi.advanceTimersByTimeAsync(20_000);
    socket.event({
      type: 'session.input_transcript.delta',
      event_id: 't4',
      delta: ' Are you still there?',
    });
    await vi.advanceTimersByTimeAsync(1_000);
    socket.event({
      type: 'session.output_transcript.delta',
      event_id: 't5',
      delta: ' Yeah, done.',
    });
    await attachment.settled();
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        delegationId: 'd1',
        offsetMs: 16_200,
        tools: ['type_text'],
        answeredAfterMs: 1_000,
        spokeAfterMs: 21_000,
        hostSpokeFirst: true,
      }),
      'voice.openai.task',
    );
  });

  describe('goodbye without end_call', () => {
    let n = 0;
    const say = (socket: FakeSocket, role: 'user' | 'ai', delta: string) =>
      socket.event({
        type:
          role === 'user'
            ? 'session.input_transcript.delta'
            : 'session.output_transcript.delta',
        event_id: `g${++n}`,
        delta,
      });
    const closes = (socket: FakeSocket) =>
      socket.sent.filter(m => m.type === 'session.close').length;

    it('closes the session once Memento’s goodbye has finished', async () => {
      vi.useFakeTimers();
      const {socket} = await attach(makeTicket());

      say(socket, 'user', ' Thanks, that’s all for now');
      say(socket, 'ai', ' Mm.');
      say(socket, 'user', '. Bye');
      say(socket, 'ai', ' Bye.');
      await vi.advanceTimersByTimeAsync(1_000);
      say(socket, 'ai', ' Take care.');

      // Each goodbye word pushes the close back.
      await vi.advanceTimersByTimeAsync(GOODBYE_CLOSE_AFTER_MS - 1);
      expect(closes(socket)).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(closes(socket)).toBe(1);
    });

    it('still closes when the host’s goodbye is transcribed after Memento’s', async () => {
      vi.useFakeTimers();
      const {socket} = await attach(makeTicket());

      say(socket, 'user', ' Thanks. That’s all for now');
      say(socket, 'ai', ' Bye. Take');
      say(socket, 'user', '. Bye');
      say(socket, 'ai', ' care.');

      await vi.advanceTimersByTimeAsync(GOODBYE_CLOSE_AFTER_MS);
      expect(closes(socket)).toBe(1);
    });

    it('leaves it to the phone when the model called end_call', async () => {
      vi.useFakeTimers();
      const {socket} = await attach(makeTicket());

      say(socket, 'user', 'Please end the call now');
      socket.event(functionCall('e1', 'fc_end', 'end_call'));
      say(socket, 'ai', 'Sure thing. Bye, take care.');
      await vi.advanceTimersByTimeAsync(GOODBYE_CLOSE_AFTER_MS * 2);

      expect(closes(socket)).toBe(0);
    });

    it('keeps the call going when the host speaks again', async () => {
      vi.useFakeTimers();
      const {socket} = await attach(makeTicket());

      say(socket, 'user', 'I have to go. Bye!');
      say(socket, 'ai', 'Bye, take care.');
      await vi.advanceTimersByTimeAsync(GOODBYE_CLOSE_AFTER_MS - 500);
      say(socket, 'user', 'Oh wait, one more thing');
      await vi.advanceTimersByTimeAsync(GOODBYE_CLOSE_AFTER_MS * 2);

      expect(closes(socket)).toBe(0);
    });

    it('does not close on Memento’s goodbye alone', async () => {
      vi.useFakeTimers();
      const {socket} = await attach(makeTicket());

      say(socket, 'user', 'I went for a walk by the river.');
      say(socket, 'ai', 'Lovely. Talk soon about it!');
      await vi.advanceTimersByTimeAsync(GOODBYE_CLOSE_AFTER_MS * 2);

      expect(closes(socket)).toBe(0);
    });

    it('does not close after the session already closed', async () => {
      vi.useFakeTimers();
      const {attachment, socket} = await attach(makeTicket());

      say(socket, 'user', 'Bye!');
      say(socket, 'ai', 'Bye, take care.');
      socket.event({type: 'session.closed', event_id: 'closed-1'});
      await vi.advanceTimersByTimeAsync(GOODBYE_CLOSE_AFTER_MS * 2);
      await attachment.settled();

      expect(closes(socket)).toBe(0);
    });
  });
});

import {hostname} from 'os';
import WebSocket from 'ws';
import {OPENAI_API_KEY} from '../../../../utils/config';
import logger from '../../../../utils/logger';
import {downloadLiveRecording} from '../../../../services/openai-live';
import {recordVoiceCallSeconds} from '../../billing/voice-allowance';
import {persistUploadedFiles} from '../../file/service';
import {callStartedAt} from './call-limit';
import {callLimitPrompts} from './call-limit-prompts';
import {endVoiceCall, saveVoiceCallRecording} from './calls';
import {GoodbyeTracker} from './goodbye';
import {
  LiveTurnBuilder,
  type ClosedTurn,
  type LiveTurnRole,
} from './live-turns';
import {
  appendLiveSegments,
  claimCallEnd,
  isLiveSessionOpen,
  liveSegments,
  liveSessionsForCall,
  markLiveSessionClosed,
  nextTurnIndex,
  registerLiveSession,
  releaseCallEnd,
  setNextTurnIndex,
  type LiveSegment,
} from './live-registry';
import {searchMemoriesForVoice} from './memory-search';
import {isDeviceVoiceTool} from './openai-tools';
import {runVoiceServerTool} from './server-tools';
import type {VoiceSessionTicket} from './session-ticket';
import {recordVoiceTurns} from './turns';
import {joinWavs, readWav, wavSeconds} from './wav-join';
import {TaskTimeline, type TaskReport} from './openai-task-timeline';

/** The parts of a WebSocket the attachment uses; `ws` provides them. */
export type SocketLike = {
  send(data: string): void;
  close(): void;
  on(event: string, listener: (...args: any[]) => void): unknown;
};

type Connect = (url: string, headers: Record<string, string>) => SocketLike;

type LiveEvent = {
  type?: string;
  event_id?: string;
  delta?: string;
  start_ms?: number;
  end_ms?: number;
  offset_ms?: number;
  usage?: {seconds?: number};
  delegation_id?: string;
  delegation?: {id?: string};
  error?: {type?: string; code?: string; message?: string; param?: string};
  event?: {
    type?: string;
    item?: {
      type?: string;
      call_id?: string;
      name?: string;
      arguments?: string;
    };
  };
};

const ATTACH_BASE = 'wss://api.openai.com/v1/live/sessions';
const SEEN_EVENT_LIMIT = 500;
const USAGE_INTERVAL_MS = 60_000;
/** Matches the mobile app's CALL_LIMIT_WARNING_MS; the prompt says "two minutes". */
const ENDING_SOON_LEAD_MS = 2 * 60_000;
const CLOSE_AFTER_TIME_UP_MS = 15_000;
const DEFAULT_TURN_GAP_MS = 1_200;
/**
 * How long after the last open session of a call closes before the call is
 * treated as over. On a reconnect the old session closes before the new one
 * registers; this wait keeps that from ending the call.
 */
export const CALL_END_GRACE_MS = 20_000;
/**
 * How long after Memento's last goodbye words the server closes the session
 * when the model said goodbye without calling end_call. Long enough for the
 * goodbye audio to finish playing on the phone.
 */
export const GOODBYE_CLOSE_AFTER_MS = 2_500;

/** This process, as the owner of the attach connections it holds. */
const OWNER = `${hostname()}:${process.pid}`;

function turnGapMs(): number {
  const value = Number(process.env.VOICE_TURN_GAP_MS);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_TURN_GAP_MS;
}

const defaultConnect: Connect = (url, headers) =>
  new WebSocket(url, {headers}) as unknown as SocketLike;

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : 'The tool did not work';
}

function parseArgs(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * The server's own connection to a GPT-Live call. The device talks to OpenAI
 * over WebRTC; this side runs the server tools, saves the transcript turns,
 * records voice minutes, enforces the call limit and, when the last session
 * of a call closes, ends the call and stores its recording.
 */
export class LiveCallAttachment {
  private readonly sessionId: string;
  private readonly ticket: VoiceSessionTicket;
  private readonly connect: Connect;
  private readonly now: () => number;

  private socket: SocketLike | null = null;
  private opened = false;
  private outbox: string[] = [];
  private seen = new Set<string>();
  private seenOrder: string[] = [];
  private timers: ReturnType<typeof setTimeout>[] = [];
  private usageTimer: ReturnType<typeof setInterval> | null = null;
  private inFlight = new Set<Promise<unknown>>();
  /** Turn saving and close handling run one after another, in event order. */
  private chain: Promise<unknown> = Promise.resolve();
  private builder: LiveTurnBuilder | null = null;
  private openSegment: LiveSegment | null = null;
  private startedAt = 0;
  private attachedAt = 0;
  private closed = false;
  private goodbye = new GoodbyeTracker();
  private readonly tasks: TaskTimeline;
  private goodbyeTimer: ReturnType<typeof setTimeout> | null = null;
  /** The model called end_call: the phone hangs up after the goodbye itself. */
  private endCallRequested = false;

  constructor(o: {
    sessionId: string;
    ticket: VoiceSessionTicket;
    connect?: Connect;
    now?: () => number;
  }) {
    this.sessionId = o.sessionId;
    this.ticket = o.ticket;
    this.connect = o.connect ?? defaultConnect;
    this.now = o.now ?? Date.now;
    this.tasks = new TaskTimeline(this.now);
  }

  async start(): Promise<void> {
    const {ticket} = this;
    this.attachedAt = this.now();
    this.startedAt = callStartedAt(
      ticket.userId,
      ticket.callTicket,
      this.attachedAt,
    );
    await registerLiveSession({
      sessionId: this.sessionId,
      ticket,
      owner: OWNER,
    });
    this.builder = new LiveTurnBuilder({
      startIndex: await nextTurnIndex(ticket.callId),
      gapMs: turnGapMs(),
    });

    const socket = this.connect(
      `${ATTACH_BASE}/${encodeURIComponent(this.sessionId)}/attach`,
      {Authorization: `Bearer ${OPENAI_API_KEY}`},
    );
    this.socket = socket;
    socket.on('open', () => {
      this.opened = true;
      const queued = this.outbox;
      this.outbox = [];
      for (const message of queued) socket.send(message);
    });
    socket.on('message', (data: unknown) => this.onMessage(data));
    socket.on('error', (error: Error) => {
      logger.warn(
        {err: error, sessionId: this.sessionId, callId: ticket.callId},
        'GPT-Live attach connection error',
      );
    });
    socket.on('close', () => {
      this.opened = false;
      if (!this.closed) {
        logger.warn(
          {sessionId: this.sessionId, callId: ticket.callId},
          'GPT-Live attach connection closed before the session ended',
        );
      }
    });

    this.track(this.recordSeconds());
    this.usageTimer = setInterval(
      () => this.track(this.recordSeconds()),
      USAGE_INTERVAL_MS,
    );
    this.scheduleCallLimit();
  }

  /** Stops timers and drops the attach connection. Saves already started carry on. */
  close(): void {
    this.closed = true;
    this.stopTimers();
    this.socket?.close();
  }

  /** Resolves once everything started so far has finished (for tests and shutdown). */
  async settled(): Promise<void> {
    while (this.inFlight.size) {
      await Promise.allSettled([...this.inFlight]);
    }
  }

  /** Keeps work in view for settled(); failures are logged, never thrown. */
  private track(work: Promise<unknown>): void {
    const tracked = work.catch(error => {
      logger.error(
        {err: error, sessionId: this.sessionId, callId: this.ticket.callId},
        'GPT-Live attach work failed',
      );
    });
    this.inFlight.add(tracked);
    void tracked.finally(() => this.inFlight.delete(tracked));
  }

  /** Runs after everything queued before it, in event order. */
  private queue(work: () => Promise<unknown>) {
    const next = this.chain.then(work);
    this.chain = next.catch(() => {});
    this.track(next);
  }

  private send(message: Record<string, unknown>) {
    const text = JSON.stringify(message);
    if (this.opened && this.socket) this.socket.send(text);
    else this.outbox.push(text);
  }

  private stopTimers() {
    this.cancelGoodbyeClose();
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
    if (this.usageTimer) clearInterval(this.usageTimer);
    this.usageTimer = null;
  }

  private later(ms: number, run: () => void) {
    this.timers.push(setTimeout(run, Math.max(0, ms)));
  }

  private scheduleCallLimit() {
    const left = this.ticket.callSecondsLeft;
    if (left === null || left === undefined) return;
    const prompts = callLimitPrompts(this.ticket.callLimitReason ?? 'call');
    // The seconds left were counted when this ticket was issued; each reconnect
    // gets a fresh ticket, so the end is measured from the ticket, not the call start.
    const endAt = this.ticket.issuedAt + left * 1000;
    const warnAt = endAt - ENDING_SOON_LEAD_MS;
    const now = this.now();
    if (warnAt > now) {
      this.later(warnAt - now, () =>
        this.send({
          type: 'session.instructions.append',
          content: prompts.endingSoon,
          // Required; null means session-wide rather than one delegation.
          delegation_id: null,
        }),
      );
    }
    this.later(endAt - now, () => {
      this.send({
        type: 'session.instructions.append',
        content: prompts.timeUp,
        delegation_id: null,
      });
      this.later(CLOSE_AFTER_TIME_UP_MS, () =>
        this.send({type: 'session.close'}),
      );
    });
  }

  private recordSeconds() {
    return recordVoiceCallSeconds(this.ticket.userId, this.startedAt, {
      now: this.now(),
      timeZone: this.ticket.timeZone,
      connected: true,
    });
  }

  private firstSighting(eventId: unknown): boolean {
    if (typeof eventId !== 'string' || !eventId) return true;
    if (this.seen.has(eventId)) return false;
    this.seen.add(eventId);
    this.seenOrder.push(eventId);
    if (this.seenOrder.length > SEEN_EVENT_LIMIT) {
      this.seen.delete(this.seenOrder.shift()!);
    }
    return true;
  }

  private onMessage(data: unknown) {
    let event: LiveEvent;
    try {
      event = JSON.parse(
        Buffer.isBuffer(data) ? data.toString('utf8') : String(data),
      ) as LiveEvent;
    } catch {
      return;
    }
    if (!event || typeof event !== 'object') return;
    if (!this.firstSighting(event.event_id)) return;

    switch (event.type) {
      case 'session.delegation.created':
        if (event.delegation?.id) {
          this.tasks.started(event.delegation.id, event.offset_ms);
        }
        return;
      case 'error':
        logger.warn(
          {
            sessionId: this.sessionId,
            callId: this.ticket.callId,
            code: event.error?.code,
            errorType: event.error?.type,
            param: event.error?.param,
            message: event.error?.message,
          },
          'voice.openai.provider_error',
        );
        return;
      case 'response.event': {
        const inner = event.event;
        if (
          event.delegation_id &&
          inner?.type === 'response.output_item.done'
        ) {
          if (inner.item?.type === 'function_call' && inner.item.name) {
            this.tasks.tool(event.delegation_id, inner.item.name);
          } else if (inner.item?.type === 'message') {
            this.tasks.answered(event.delegation_id);
          }
        }
        if (
          inner?.type === 'response.output_item.done' &&
          inner.item?.type === 'function_call'
        ) {
          if (inner.item.name === 'end_call') {
            this.endCallRequested = true;
            this.cancelGoodbyeClose();
          }
          this.track(this.runFunctionCall(inner.item));
        }
        return;
      }
      case 'session.input_transcript.delta':
        this.onTranscript('user', event);
        return;
      case 'session.output_transcript.delta':
        this.onTranscript('ai', event);
        return;
      case 'session.usage.updated':
        this.logUsage(event);
        return;
      case 'session.closed':
        this.logUsage(event);
        this.logTasks(this.tasks.flush());
        this.closed = true;
        this.stopTimers();
        this.queue(() => this.onSessionClosed());
        return;
    }
  }

  private logUsage(event: LiveEvent) {
    const seconds = event.usage?.seconds;
    if (typeof seconds !== 'number') return;
    logger.info(
      {
        sessionId: this.sessionId,
        callId: this.ticket.callId,
        usage_seconds: seconds,
        final: event.type === 'session.closed',
      },
      'voice.openai.usage_seconds',
    );
  }

  private async runFunctionCall(item: NonNullable<LiveEvent['event']>['item']) {
    const name = item?.name;
    const callId = item?.call_id;
    if (!name || !callId || isDeviceVoiceTool(name)) return;
    const args = parseArgs(item?.arguments);
    let output: Record<string, unknown>;
    try {
      if (name === 'search_memories') {
        const text = await searchMemoriesForVoice(
          this.ticket.userId,
          typeof args.query === 'string' ? args.query : '',
          {
            also: Array.isArray(args.also)
              ? args.also.filter((v): v is string => typeof v === 'string')
              : undefined,
          },
        );
        output = {text, effects: []};
      } else {
        const outcome = await runVoiceServerTool(
          this.ticket.userId,
          name,
          args,
          {callId, sessionId: this.ticket.callId},
        );
        output = {text: outcome.result, effects: outcome.effects};
      }
    } catch (error) {
      logger.warn(
        {err: error, tool: name, callId: this.ticket.callId},
        'GPT-Live server tool failed',
      );
      output = {error: errorMessage(error)};
    }
    this.send({
      type: 'response.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify(output),
      },
    });
    this.send({type: 'response.create'});
  }

  private logTasks(reports: TaskReport[]) {
    for (const report of reports) {
      logger.info(
        {sessionId: this.sessionId, callId: this.ticket.callId, ...report},
        'voice.openai.task',
      );
    }
  }

  private onTranscript(role: LiveTurnRole, event: LiveEvent) {
    if (typeof event.delta === 'string' && event.delta.trim()) {
      this.logTasks(this.tasks.speech(role));
    }
    if (!this.builder || typeof event.delta !== 'string') return;
    const fallback = this.now() - this.attachedAt;
    const startMs =
      typeof event.start_ms === 'number' ? event.start_ms : fallback;
    const endMs = typeof event.end_ms === 'number' ? event.end_ms : startMs;

    // Mirror the builder's rule so each closed turn keeps its timing.
    const open = this.openSegment;
    const closing =
      open !== null &&
      (open.role !== role || startMs - open.endMs >= turnGapMs());
    const spans: LiveSegment[] = closing && open ? [open] : [];
    if (!open || closing) {
      this.openSegment = {role, text: '', startMs, endMs};
    } else {
      open.endMs = endMs;
    }

    const turns = this.builder.push({role, delta: event.delta, startMs, endMs});
    if (turns.length) this.queue(() => this.saveTurns(turns, spans));

    if (this.goodbye.push(role, event.delta)) this.scheduleGoodbyeClose();
    else this.cancelGoodbyeClose();
  }

  /**
   * Both sides said goodbye but the model did not call end_call: close the
   * session once Memento's goodbye has finished. Every new goodbye word pushes
   * the close back; the host speaking again, or Memento asking a question,
   * cancels it.
   */
  private scheduleGoodbyeClose() {
    if (this.closed || this.endCallRequested) return;
    this.cancelGoodbyeClose();
    this.goodbyeTimer = setTimeout(() => {
      this.goodbyeTimer = null;
      if (this.closed || this.endCallRequested || !this.goodbye.finished()) {
        return;
      }
      logger.info(
        {sessionId: this.sessionId, callId: this.ticket.callId},
        'voice.openai.goodbye_close',
      );
      this.send({type: 'session.close'});
    }, GOODBYE_CLOSE_AFTER_MS);
  }

  private cancelGoodbyeClose() {
    if (this.goodbyeTimer) clearTimeout(this.goodbyeTimer);
    this.goodbyeTimer = null;
  }

  private async saveTurns(turns: ClosedTurn[], spans: LiveSegment[]) {
    const {ticket} = this;
    await recordVoiceTurns(ticket.userId, {
      session_id: ticket.callId,
      ...(ticket.memoryId ? {memory_id: ticket.memoryId} : {}),
      turns,
    });
    if (this.builder) {
      await setNextTurnIndex(ticket.callId, this.builder.nextIndex);
    }
    const segments = turns.map((turn, i) => ({
      role: turn.role,
      text: turn.text,
      startMs: spans[i]?.startMs ?? 0,
      endMs: spans[i]?.endMs ?? spans[i]?.startMs ?? 0,
    }));
    await appendLiveSegments(this.sessionId, segments);
  }

  private async onSessionClosed() {
    const {ticket} = this;
    if (this.builder) {
      const turns = this.builder.flush();
      const span = this.openSegment;
      this.openSegment = null;
      if (turns.length) await this.saveTurns(turns, span ? [span] : []);
      await setNextTurnIndex(ticket.callId, this.builder.nextIndex);
    }
    await this.recordSeconds();
    await markLiveSessionClosed(this.sessionId);
    this.socket?.close();

    if (await this.anotherSessionOpen()) return;
    const closedAt = this.now();
    this.later(CALL_END_GRACE_MS, () =>
      this.track(this.finishCallIfIdle(closedAt)),
    );
  }

  private async anotherSessionOpen(): Promise<boolean> {
    const sessions = await liveSessionsForCall(this.ticket.callId);
    for (const other of sessions) {
      if (other !== this.sessionId && (await isLiveSessionOpen(other))) {
        return true;
      }
    }
    return false;
  }

  /** Ends the call and saves its recording, unless a newer session took it over. */
  private async finishCallIfIdle(closedAt: number) {
    const {ticket} = this;
    if (await this.anotherSessionOpen()) return;
    if (!(await claimCallEnd(ticket.callId))) return;
    const sessions = await liveSessionsForCall(ticket.callId);

    const wallSeconds = Math.max(
      0,
      Math.round((closedAt - this.startedAt) / 1000),
    );
    try {
      await endVoiceCall(ticket.userId, ticket.callId, {
        ...(ticket.memoryId ? {memory_id: ticket.memoryId} : {}),
        duration_seconds: wallSeconds,
      });
    } catch (error) {
      logger.error(
        {err: error, callId: ticket.callId},
        'GPT-Live call end failed; a later close can retry it',
      );
      await releaseCallEnd(ticket.callId);
    }
    if (ticket.record) await this.saveRecording(sessions, wallSeconds);
  }

  /** Joins every session's recording into one file and saves it with the transcript. */
  private async saveRecording(sessions: string[], wallSeconds: number) {
    const {ticket} = this;
    const perSession = await Promise.all(
      sessions.map(async sessionId => ({
        sessionId,
        segments: await liveSegments(sessionId),
      })),
    );

    let fileId: string | null = null;
    let offsets = sessions.map(() => 0);
    let durationSeconds = wallSeconds;
    try {
      const wavs = await Promise.all(
        sessions.map(sessionId => downloadLiveRecording(sessionId)),
      );
      const joined = joinWavs(wavs);
      let at = 0;
      offsets = wavs.map(wav => {
        const offset = at;
        at += wavSeconds(readWav(wav));
        return offset;
      });
      durationSeconds = Math.round(at);
      const [file] = await persistUploadedFiles(
        [
          {
            fieldname: 'file',
            originalname: `voice-call-${ticket.callId}.wav`,
            encoding: '7bit',
            mimetype: 'audio/wav',
            size: joined.length,
            buffer: joined,
          } as Express.Multer.File,
        ],
        ticket.userId,
        durationSeconds,
        `voice-recording:${ticket.callId}`,
      );
      fileId = file ? String(file._id) : null;
    } catch (error) {
      logger.error(
        {err: error, callId: ticket.callId, sessions},
        'GPT-Live call recording could not be stored',
      );
    }

    const segments = perSession.flatMap(({segments: list}, i) =>
      list.map(segment => ({
        start: offsets[i] + segment.startMs / 1000,
        end: offsets[i] + Math.max(segment.endMs, segment.startMs) / 1000,
        text: segment.text,
        speaker: segment.role,
      })),
    );
    if (!fileId && !segments.length) return;
    await saveVoiceCallRecording(ticket.userId, ticket.callId, {
      ...(fileId
        ? {file_id: fileId}
        : {audio_omitted: 'upload_failed' as const}),
      duration_seconds: durationSeconds,
      segments,
    });
  }
}

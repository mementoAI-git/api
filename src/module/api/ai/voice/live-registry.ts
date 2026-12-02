import client from '../../../../services/redis';
import logger from '../../../../utils/logger';
import type {VoiceSessionTicket} from './session-ticket';

/**
 * Where the server keeps track of GPT-Live sessions it is attached to. Each
 * OpenAI session maps to the app's own call id; one call can span several
 * sessions after a lost connection. Kept in Redis so another process (or this
 * one after a restart) can find open sessions; an in-process map stands in
 * when Redis is not connected, as in tests and local runs without Redis.
 */

const TTL_SECONDS = 2 * 60 * 60;

const sessionKey = (sessionId: string) => `voice:openai:session:${sessionId}`;
const callKey = (callId: string) => `voice:openai:call:${callId}`;
const turnKey = (callId: string) => `voice:openai:turn:${callId}`;
const segmentsKey = (sessionId: string) => `voice:openai:segments:${sessionId}`;
const endedKey = (callId: string) => `voice:openai:ended:${callId}`;
const OPEN_KEY = 'voice:openai:open';

type SessionRecord = {
  ticket: VoiceSessionTicket;
  owner: string;
  open: boolean;
};

/** A transcript turn's place in its own session's audio, in milliseconds. */
export type LiveSegment = {
  role: 'user' | 'ai';
  text: string;
  startMs: number;
  endMs: number;
};

const memory = {
  values: new Map<string, {value: string; expiresAt: number}>(),
  lists: new Map<string, string[]>(),
  open: new Set<string>(),
};

function redisReady(): boolean {
  return Boolean(client?.isReady);
}

function memoryGet(key: string): string | null {
  const entry = memory.values.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    memory.values.delete(key);
    return null;
  }
  return entry.value;
}

function memorySet(key: string, value: string) {
  memory.values.set(key, {value, expiresAt: Date.now() + TTL_SECONDS * 1000});
}

async function getValue(key: string): Promise<string | null> {
  if (redisReady()) {
    const value = await client.get(key);
    return typeof value === 'string' ? value : null;
  }
  return memoryGet(key);
}

async function setValue(key: string, value: string): Promise<void> {
  if (redisReady()) {
    await client.set(key, value, {EX: TTL_SECONDS});
    return;
  }
  memorySet(key, value);
}

async function pushValues(key: string, values: string[]): Promise<void> {
  if (!values.length) return;
  if (redisReady()) {
    await client.rPush(key, values);
    await client.expire(key, TTL_SECONDS);
    return;
  }
  memory.lists.set(key, [...(memory.lists.get(key) ?? []), ...values]);
}

async function listValues(key: string): Promise<string[]> {
  if (redisReady()) return client.lRange(key, 0, -1);
  return [...(memory.lists.get(key) ?? [])];
}

async function readSession(sessionId: string): Promise<SessionRecord | null> {
  const raw = await getValue(sessionKey(sessionId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SessionRecord;
  } catch {
    return null;
  }
}

export async function registerLiveSession(o: {
  sessionId: string;
  ticket: VoiceSessionTicket;
  owner: string;
}): Promise<void> {
  const record: SessionRecord = {ticket: o.ticket, owner: o.owner, open: true};
  await setValue(sessionKey(o.sessionId), JSON.stringify(record));
  const existing = await listValues(callKey(o.ticket.callId));
  if (!existing.includes(o.sessionId)) {
    await pushValues(callKey(o.ticket.callId), [o.sessionId]);
  }
  if (redisReady()) {
    await client.sAdd(OPEN_KEY, o.sessionId);
    await client.expire(OPEN_KEY, TTL_SECONDS);
  } else {
    memory.open.add(o.sessionId);
  }
}

/** The OpenAI sessions of one call, oldest first. */
export async function liveSessionsForCall(callId: string): Promise<string[]> {
  return listValues(callKey(callId));
}

export async function isLiveSessionOpen(sessionId: string): Promise<boolean> {
  return Boolean((await readSession(sessionId))?.open);
}

/** Sessions not yet closed, for re-attaching after a restart. */
export async function openLiveSessions(): Promise<
  {sessionId: string; ticket: VoiceSessionTicket}[]
> {
  const ids = redisReady() ? await client.sMembers(OPEN_KEY) : [...memory.open];
  const open: {sessionId: string; ticket: VoiceSessionTicket}[] = [];
  for (const sessionId of ids) {
    const record = await readSession(sessionId);
    if (record?.open) {
      open.push({sessionId, ticket: record.ticket});
    } else if (!record) {
      // Expired: drop it from the open set.
      if (redisReady()) await client.sRem(OPEN_KEY, sessionId);
      else memory.open.delete(sessionId);
    }
  }
  return open;
}

export async function markLiveSessionClosed(sessionId: string): Promise<void> {
  const record = await readSession(sessionId);
  if (record) {
    await setValue(
      sessionKey(sessionId),
      JSON.stringify({...record, open: false}),
    );
  }
  if (redisReady()) await client.sRem(OPEN_KEY, sessionId);
  else memory.open.delete(sessionId);
}

/** The index the call's next saved turn takes. */
export async function nextTurnIndex(callId: string): Promise<number> {
  const raw = await getValue(turnKey(callId));
  const n = Number(raw);
  return raw !== null && Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

export async function setNextTurnIndex(callId: string, n: number) {
  await setValue(turnKey(callId), String(n));
}

/** Keeps a session's closed turns with their timing, for the call recording. */
export async function appendLiveSegments(
  sessionId: string,
  segments: LiveSegment[],
): Promise<void> {
  await pushValues(
    segmentsKey(sessionId),
    segments.map(segment => JSON.stringify(segment)),
  );
}

export async function liveSegments(sessionId: string): Promise<LiveSegment[]> {
  const raw = await listValues(segmentsKey(sessionId));
  return raw.flatMap(item => {
    try {
      return [JSON.parse(item) as LiveSegment];
    } catch {
      logger.warn({sessionId}, 'Unreadable voice segment skipped');
      return [];
    }
  });
}

/**
 * True for the one caller that gets to run a call's end work, so two sessions
 * closing at the same moment don't both end the call.
 */
export async function claimCallEnd(callId: string): Promise<boolean> {
  if (redisReady()) {
    const result = await client.set(endedKey(callId), '1', {
      NX: true,
      EX: TTL_SECONDS,
    });
    return result === 'OK';
  }
  if (memoryGet(endedKey(callId)) !== null) return false;
  memorySet(endedKey(callId), '1');
  return true;
}

/** Gives the end back when the end work failed, so a later close can retry it. */
export async function releaseCallEnd(callId: string): Promise<void> {
  if (redisReady()) {
    await client.del(endedKey(callId));
    return;
  }
  memory.values.delete(endedKey(callId));
}

// Model test for six-digit password reset codes (src/services/otp.ts and the
// reset half of src/module/api/auth/service.ts).
//
// Drives the real verifyEmail (type "reset", the app's "check code" step) and
// setPassword with the right or a wrong code, with or without the address,
// two calls at a time, against a real Redis and an in-memory Mongo. Checks
// that a code resets the password at most once, is gone afterwards, always
// expires, and that the wrong-guess lockout holds.
//
// Needs Redis: yarn tear:redis (a throwaway container on 127.0.0.1:6391).
import './support/env';
import {
  assert,
  choice,
  expect,
  host,
  test,
  type Choice,
} from '@anomaly/tear/mbt';
import {AsyncLocalStorage} from 'async_hooks';
import {connectMongo, freshId, initModels} from './support/mongo';

process.env.REDIS_URL = process.env.TEAR_REDIS_URL || 'redis://127.0.0.1:6391';

const MAX_FAILURES = 5; // MAX_CODE_FAILURES in src/services/otp.ts

type Auth = typeof import('../../src/module/api/auth/service');
type Otp = typeof import('../../src/services/otp').default;
type Redis = typeof import('../../src/services/redis').default;
type UserModel = typeof import('../../src/module/database/model/user').default;

type Which = 'right' | 'wrong';
// lag: Redis round trips to wait before starting, so the two calls of a
// round interleave their Redis commands differently (chosen, so replayable).
type Act =
  | {op: 'check'; code: Which; lag: number}
  | {op: 'set'; code: Which; withEmail: boolean; lag: number};
type Reply = {ok: true} | {error: string};
interface Snap {
  codeExists: boolean;
  codeExpires: boolean; // a TTL is set (TTL -1 means it never expires)
  wrongGuessesEvaluated: number;
}
interface State {
  resets: number; // successful setPassword calls with the right code
}
interface App {
  counter: {wrongGuessesEvaluated: number};
  email: string;
  code: string;
  wrong: string;
  auth: Auth;
  otp: Otp;
  redis: Redis;
}

let loaded: Promise<{
  auth: Auth;
  otp: Otp;
  redis: Redis;
  User: UserModel;
}> | null = null;

// Ties each Redis read to the request that made it, so a wrong guess counts
// only when the app actually looked a code up for it (the lockout let it in).
const guess = new AsyncLocalStorage<{wrongGuessesEvaluated: number} | null>();

async function boot() {
  const mongoose = await connectMongo();
  const redis = (await import('../../src/services/redis')).default;
  if (!redis.isOpen) await redis.connect();
  const get = redis.get.bind(redis);
  Object.defineProperty(redis, 'get', {
    configurable: true,
    value: (key: string) => {
      const counter = guess.getStore();
      if (counter && String(key).startsWith('otp:reset:')) {
        counter.wrongGuessesEvaluated += 1;
      }
      return get(key);
    },
  });
  const auth = await import('../../src/module/api/auth/service');
  const otp = (await import('../../src/services/otp')).default;
  const User = (await import('../../src/module/database/model/user')).default;
  await initModels(mongoose);
  return {auth, otp, redis, User};
}

function message(err: unknown): string {
  return String((err as {message?: string}).message ?? 'error');
}

const reset = host<App, Act, Reply, Snap>({
  async open() {
    loaded ??= boot();
    const {auth, otp, redis, User} = await loaded;
    const id = freshId();
    const email = `reset-${id}@example.com`;
    await User.create({
      _id: id,
      email,
      first_name: 'Tear',
      last_name: 'Reset',
      nickname: `reset-${id}`,
      password: 'not-a-real-password-hash',
      providers: ['password'],
      verified: true,
      deleted: false,
    });
    // What mail.sendLink(email, name, 'reset', 'code') stores.
    const code = await otp.create(email, 'reset', {
      format: 'numeric',
      length: 6,
    });
    const wrong = code === '000000' ? '111111' : '000000';
    return {
      counter: {wrongGuessesEvaluated: 0},
      email,
      code,
      wrong,
      auth,
      otp,
      redis,
    };
  },
  async act(app, a) {
    const token = a.code === 'right' ? app.code : app.wrong;
    // Wrong guesses that carry the address are the ones the lockout limits.
    const limited = a.code === 'wrong' && (a.op === 'check' || a.withEmail);
    return guess.run(limited ? app.counter : null, async () => {
      for (let i = 0; i < a.lag; i++) await app.redis.ping();
      return run(app, a, token);
    });
  },
  async observe(app) {
    const key = `otp:reset:${app.code}`;
    const ttl = await app.redis.ttl(key); // -2 missing, -1 no expiry
    return {
      codeExists: ttl !== -2,
      codeExpires: ttl !== -1,
      wrongGuessesEvaluated: app.counter.wrongGuessesEvaluated,
    };
  },
});

async function run(app: App, a: Act, token: string): Promise<Reply> {
  try {
    if (a.op === 'check') {
      await app.auth.verifyEmail({
        token,
        email: app.email,
        type: 'reset',
      } as Parameters<Auth['verifyEmail']>[0]);
    } else {
      await app.auth.setPassword({
        token,
        password: 'Tear-model-password-1!',
        ...(a.withEmail ? {email: app.email} : {}),
      } as Parameters<Auth['setPassword']>[0]);
    }
    return {ok: true};
  } catch (err) {
    return {error: message(err)};
  }
}

export default test<Act, State, {reset: typeof reset}>({
  id: 'reset-code-single-use',
  maxSteps: 10,
  concurrency: 2,
  hosts: {reset},
  state: () => ({resets: 0}),
  choices(): Choice<Act>[] {
    const out: Choice<Act>[] = [];
    for (const lag of [0, 1, 2, 4]) {
      for (const code of ['right', 'wrong'] as const) {
        const weight = code === 'right' ? 2 : 1;
        out.push(choice<Act>({op: 'check', code, lag}, weight));
        out.push(choice<Act>({op: 'set', code, withEmail: true, lag}));
        out.push(choice<Act>({op: 'set', code, withEmail: false, lag}));
      }
    }
    return out;
  },
  act(w, a) {
    w.hosts.reset.send(a);
  },
  reply(w, sent, reply) {
    const a = sent.action as Act;
    if (a.op === 'set' && a.code === 'right' && 'ok' in (reply as Reply)) {
      w.state.resets += 1;
      assert(
        w.state.resets <= 1,
        'reset-code-works-once',
        `the same reset code reset the password ${w.state.resets} times`,
      );
    }
  },
  check(w) {
    const s = w.snapshots.reset;
    if (w.state.resets > 0) {
      expect(s.codeExists, 'consumed-code-gone').toEqual(false);
    }
    expect(s.codeExpires, 'code-expires').toEqual(true);
    expect(s.wrongGuessesEvaluated <= MAX_FAILURES, 'lockout-holds').toEqual(
      true,
    );
  },
});

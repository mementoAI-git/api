import {model, Schema} from 'mongoose';
import type {MementoClient} from '../../../contracts/response';

/** One successful sign-in, kept for a year so staff can see how often people return. */
export interface ILoginEvent {
  user_id: string;
  session_id?: string;
  client?: MementoClient;
  created_at: Date;
}

const loginEventSchema = new Schema<ILoginEvent>(
  {
    user_id: {type: String, required: true},
    session_id: {type: String},
    client: {type: String},
    created_at: {type: Date, required: true, default: () => new Date()},
  },
  {versionKey: false},
);

loginEventSchema.index({user_id: 1, created_at: -1});
loginEventSchema.index({created_at: 1}, {expireAfterSeconds: 400 * 24 * 3600});
// One event per sign-in session, so the backfill can run more than once.
loginEventSchema.index(
  {session_id: 1},
  {unique: true, partialFilterExpression: {session_id: {$type: 'string'}}},
);

export default model<ILoginEvent>('login_event', loginEventSchema);

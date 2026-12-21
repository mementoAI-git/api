import {model, Schema} from 'mongoose';

/** One person's emoji on something shared with one connection. Both people see it. */
export interface IPeopleReaction {
  _id: string;
  shared_space_id: string;
  source_id: string;
  user_id: string;
  emoji: string;
}

// Kept apart from shared_item, which has no row for stories shared by group or
// Everyone visibility, and from the memory, which other connections can see too.
const schema = new Schema<IPeopleReaction>({
  _id: {type: String, required: true},
  shared_space_id: {type: String, required: true, index: true},
  source_id: {type: String, required: true, index: true},
  user_id: {type: String, required: true, index: true},
  emoji: {type: String, required: true},
});
export default model<IPeopleReaction>('people_reaction', schema);

import {model, Schema} from 'mongoose';
const schema = new Schema(
  {
    staff_id: {type: String, required: true, index: true},
    action: {type: String, required: true},
    actor: {type: String, required: true},
    // Customer account a support action was taken on, and why.
    target_id: {type: String, index: true},
    reason: {type: String, maxlength: 500},
  },
  {timestamps: true},
);
export default model('staff_audit', schema);

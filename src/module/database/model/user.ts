import dayjs from 'dayjs';
import {model, Schema, Types} from 'mongoose';
import {BACKEND_URL} from '../../../utils/config';
import {
  concatStrings,
  generateDefaultAvatarUrl,
  isEmpty,
} from '../../../utils/helpers';
import {FREE_STORAGE_LIMIT_BYTES} from '../../../utils/constant';

// Add to User model
interface IUserPreferences {
  communication_style?: 'formal' | 'casual' | 'friendly' | 'professional';
  topics_of_interest?: string[];
  conversation_tone?: 'upbeat' | 'calm' | 'analytical' | 'creative';
  response_length?: 'short' | 'medium' | 'long';
  age_bracket?: string;
  priority_dimensions?: string[];
  expression_mode?: 'text' | 'voice' | 'mixed';
  chronotype?: string;
  sharing_intent?: string;
}

// TODO: to be remove after thorough test and confirmation
interface IUserContext {
  important_notes?: string[];
  key_preferences?: string[];
  conversation_history_summary?: string;
  emotional_state_trends?: string[];
  goals_and_aspirations?: string[];
  self_description?: string;
  current_priority?: string;
  join_reasons?: string[];
}

export interface IPasskey {
  credential_id: string; // base64url
  public_key: string; // base64url-encoded Uint8Array
  counter: number;
  device_name: string;
  created_at: Date;
}

export interface IUser {
  connection_memento_state?: 'private' | 'ready' | 'active';
  connection_memento?: {
    approved_context: string;
    revision: string;
    updated_at: Date;
  };
  referral_code?: string;
  referred_by?: Types.ObjectId;
  _id?: string;
  email: string;
  first_name: string;
  last_name: string;
  nickname: string;
  gender: string;
  phone_number: string;
  dob: string;
  country: string;
  password: string;
  /** never | skipped | completed */
  onboarding_status?: string;
  onboarding_step_reached?: number;
  /** Set when the welcome email is claimed, so finishing or skipping onboarding sends it once. */
  welcome_email_sent_at?: Date | null;
  skipped_deep_personalization?: boolean;
  providers: string[];
  preferences: IUserPreferences;
  context: IUserContext;
  verified: boolean;
  deleted: boolean;
  disabled?: boolean;
  private_key: string;
  public_key: string;
  refresh_token?: string;
  /** Sign in with Apple refresh token, encrypted; revoked when the account is deleted. */
  apple_refresh_token?: string | null;
  refresh_tokens?: string[];
  session_version?: number;
  purge_status?: 'active' | 'purge_pending' | 'purged';
  /** Set when the owner asks to delete; the purge waits until this date (grace period). */
  deletion_requested_at?: Date | null;
  deletion_scheduled_for?: Date | null;
  deletion_reason?: string | null;
  deletion_details?: string | null;
  two_factor: {
    secret: string;
    enabled: boolean;
  };
  picture: string;
  banner?: string;
  banner_preset?: number;
  banner_position?: {x: number; y: number};
  banner_url?: string | null;
  location?: string;
  age_range?: string;
  picture_url?: string;
  last_seen: string;
  last_task_date?: string;
  streak: number;
  bg_music?: string;
  chat_voice?: string;
  chat_voice_provider?: string;
  /** Your Memento's name and look, shared by every device. */
  digital_mind?: {
    name: string;
    style: string;
    colour: string;
    updated_at?: Date;
  };
  /** One-time consent before chat and voice reach the AI service. */
  ai_consent?: {version: number; accepted_at: Date};
  fullname?: string | null;
  newsletter_subscriber: boolean;
  created_at: string;
  storage_limit: number;
  storage_limit_override_bytes?: number | null;
  primary_conversation_id?: string | null;
  passkeys?: IPasskey[];
}

const user = new Schema<IUser>(
  {
    connection_memento_state: {
      type: String,
      enum: ['private', 'ready', 'active'],
      default: 'private',
    },
    connection_memento: {
      type: new Schema(
        {
          approved_context: {type: String, default: ''},
          revision: String,
          updated_at: Date,
        },
        {_id: false},
      ),
      select: false,
    },
    referral_code: {type: String, unique: true, sparse: true, select: false},
    referred_by: {
      type: Schema.Types.ObjectId,
      ref: 'user',
      immutable: true,
      index: true,
      select: false,
    },
    email: {
      type: String,
      unique: true,
      lowercase: true,
    },
    first_name: String,
    last_name: String,
    nickname: String,
    gender: String,
    dob: Date,
    country: String,
    password: String,
    private_key: String,
    public_key: String,
    refresh_token: String,
    apple_refresh_token: {type: String, default: null, select: false},
    refresh_tokens: {
      type: [String],
      default: [],
    },
    session_version: {
      type: Number,
      default: 0,
    },
    purge_status: {
      type: String,
      enum: ['active', 'purge_pending', 'purged'],
      default: 'active',
    },
    deletion_requested_at: {type: Date, default: null},
    deletion_scheduled_for: {type: Date, default: null},
    deletion_reason: {type: String, default: null},
    deletion_details: {type: String, default: null},
    bg_music: {
      type: String,
      default: null,
    },
    chat_voice: {
      type: String,
      default: null,
    },
    chat_voice_provider: {
      type: String,
      default: 'gemini',
    },
    digital_mind: {
      type: new Schema(
        {name: String, style: String, colour: String, updated_at: Date},
        {_id: false},
      ),
      default: undefined,
    },
    ai_consent: {
      type: new Schema({version: Number, accepted_at: Date}, {_id: false}),
      default: undefined,
    },
    two_factor: {
      secret: {
        type: String,
        default: null,
      },
      enabled: {
        type: Boolean,
        default: false,
      },
    },
    providers: [String],
    phone_number: String,
    onboarding_status: {
      type: String,
      enum: ['never', 'skipped', 'completed', 'in_progress'],
      default: 'never',
    },
    welcome_email_sent_at: {type: Date, default: null},
    verified: {
      type: Boolean,
      default: false,
    },
    deleted: {
      type: Boolean,
      default: false,
    },
    disabled: {
      type: Boolean,
      default: false,
    },
    newsletter_subscriber: {
      type: Boolean,
      default: false,
    },
    picture: String,
    banner: String,
    banner_preset: {type: Number, enum: [0, 1, 2, 3], default: 0},
    banner_position: {
      x: {type: Number, min: 0, max: 100, default: 50},
      y: {type: Number, min: 0, max: 100, default: 100},
    },
    last_seen: {
      type: String,
      default: () => dayjs().format('YYYY-MM-DD'),
    },
    last_task_date: {
      type: String,
      default: null,
    },
    streak: {
      type: Number,
      default: 1,
    },
    location: String,
    age_range: String,
    storage_limit: {
      type: Number,
      default: FREE_STORAGE_LIMIT_BYTES,
    },
    storage_limit_override_bytes: {type: Number, default: null, select: false},
    preferences: {
      communication_style: {
        type: String,
        enum: ['formal', 'casual', 'friendly', 'professional'],
        default: 'friendly',
      },
      topics_of_interest: [String],
      conversation_tone: {
        type: String,
        enum: ['upbeat', 'warm', 'calm', 'analytical', 'creative'],
        default: 'warm',
      },
      response_length: {
        type: String,
        enum: ['short', 'medium', 'long'],
        default: 'medium',
      },
      age_bracket: String,
      priority_dimensions: [String],
      expression_mode: {
        type: String,
        enum: ['text', 'voice', 'mixed'],
        default: 'text',
      },
      chronotype: String,
      sharing_intent: String,
    },
    onboarding_step_reached: {
      type: Number,
      default: null,
    },
    skipped_deep_personalization: {
      type: Boolean,
      default: false,
    },
    primary_conversation_id: {
      type: String,
      default: null,
    },
    passkeys: [
      {
        credential_id: {type: String, required: true},
        public_key: {type: String, required: true},
        counter: {type: Number, default: 0},
        device_name: {type: String, default: 'Unknown device'},
        created_at: {type: Date, default: Date.now},
      },
    ],
  },
  {
    timestamps: {
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
    toJSON: {virtuals: true},
    toObject: {virtuals: true},
  },
);

user.virtual('picture_url').get(function () {
  if (this.picture) {
    if (
      this.picture.startsWith('http://') ||
      this.picture.startsWith('https://')
    ) {
      return this.picture;
    }
    return `${BACKEND_URL}/files/${this.picture}`;
  }
  return generateDefaultAvatarUrl(
    this.email || (this._id ? this._id.toString() : 'memento'),
  );
});
user.virtual('banner_url').get(function () {
  return this.banner ? `${BACKEND_URL}/files/${this.banner}` : null;
});
user.virtual('fullname').get(function () {
  return concatStrings(this.first_name, this.last_name, ' ').trim();
});

const User = model<IUser>('user', user);
export default User;

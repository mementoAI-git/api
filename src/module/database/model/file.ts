import {model, Model, PaginateModel, Schema} from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';
import {BACKEND_URL} from '../../../utils/config';
import {
  DEFAULT_STORAGE_PROVIDER,
  STORAGE_PROVIDERS,
  EXCLUDED_STORAGE_PROVIDER,
} from '../../../utils/constant';
import {
  applyAttachmentContract,
  type AttachmentStatus,
} from '../../../utils/attachment-response';

export interface ITranscriptionSegment {
  start: number; // start time in seconds
  end: number; // end time in seconds
  text: string; // transcript text for this segment
  speaker?: 'user' | 'ai'; // who spoke this segment (voice call recordings)
}

export interface ISpeechSpan {
  start: number; // seconds
  end: number;
}

export interface ITranscriptionData {
  full_text: string;
  segments: ITranscriptionSegment[];
  // When someone was audible in a recorded voice call; the rest is silence.
  speech?: ISpeechSpan[];
  // Voice calls: "live" is the transcript made during the call; "scribe"
  // (ElevenLabs) or "fluid" (our speech server) one made afterwards from the
  // recording.
  source?: 'live' | 'scribe' | 'fluid';
  // The live transcript, kept when a recording transcript replaced it.
  live_segments?: ITranscriptionSegment[];
  // "fluid" once the segments were re-timed from the speech server's words;
  // "unmatched" when that was tried and the words didn't match well enough.
  timing?: 'fluid' | 'unmatched';
}

export type FileStorageProvider = 's3' | 'gcs' | 'cloudinary';
export type FileAccessMode = 'legacy_public' | 'signed_only';

export interface IFile {
  type: string;
  size: number; // bytes
  name: string;
  url: string;
  user: string;
  provider?: FileStorageProvider;
  backup_at?: Date;
  backup_url?: string;
  transcription: ITranscriptionData;
  duration?: number; // duration in seconds for audio/video files
  thumbnail?: string | null; // preview/thumbnail URL for media
  thumbnail_key?: string | null;
  access_mode?: FileAccessMode;
  width?: number;
  height?: number;
  status?: AttachmentStatus;
  deleted?: boolean; // marks file as deleted so it can be cleaned up
  created_at: string;
  updated_at: string;
}

export interface IFileModel extends PaginateModel<IFile> {
  findActiveOne: Model<IFile>['findOne'];
}

const transcriptionSegmentSchema = new Schema(
  {
    start: {type: Number, required: true},
    end: {type: Number, required: true},
    text: {type: String, required: true},
    speaker: {
      type: String,
      enum: ['user', 'ai'],
    },
  },
  {_id: false},
);

const transcriptionDataSchema = new Schema(
  {
    full_text: {type: String, required: true},
    segments: [transcriptionSegmentSchema],
    speech: {
      type: [
        new Schema(
          {
            start: {type: Number, required: true},
            end: {type: Number, required: true},
          },
          {_id: false},
        ),
      ],
      default: undefined,
    },
    source: {type: String, enum: ['live', 'scribe', 'fluid']},
    live_segments: {type: [transcriptionSegmentSchema], default: undefined},
    timing: {type: String, enum: ['fluid', 'unmatched']},
  },
  {_id: false},
);

const file = new Schema<IFile>(
  {
    type: String,
    size: Number,
    name: {
      type: String,
      unique: true,
      index: true,
      trim: true,
    },
    user: String,
    provider: {
      type: String,
      enum: Object.values(STORAGE_PROVIDERS),
      default: DEFAULT_STORAGE_PROVIDER,
    },
    backup_url: {type: String},
    backup_at: {type: Date, select: false},
    transcription: transcriptionDataSchema,
    duration: Number,
    thumbnail: {type: String, default: null},
    thumbnail_key: {type: String, default: null},
    access_mode: {
      type: String,
      enum: ['legacy_public', 'signed_only'],
      default: 'legacy_public',
    },
    width: Number,
    height: Number,
    status: {
      type: String,
      enum: ['processing', 'ready', 'failed'],
      default: 'ready',
    },
    deleted: {
      type: Boolean,
      default: false,
    },
  },
  {
    toJSON: {
      virtuals: true,
      transform: (_doc, ret) => applyAttachmentContract(ret),
    },
    toObject: {
      virtuals: true,
      transform: (_doc, ret) => applyAttachmentContract(ret),
    },
    timestamps: {
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  },
);

file.virtual('url').get(function () {
  if (this.name && BACKEND_URL) {
    const base = BACKEND_URL.replace(/\/$/, '');
    return `${base}/files/${encodeURIComponent(this.name)}`;
  }
  if (this.backup_url) {
    return this.backup_url;
  }
  return '';
});

file.plugin(mongoosePaginate);

file.statics.findActiveOne = function (
  filter = {},
  projection?: unknown,
  options?: unknown,
) {
  return this.findOne(
    {
      $and: [
        {
          deleted: {$ne: true},
          provider: {$ne: EXCLUDED_STORAGE_PROVIDER},
        },
        filter,
      ],
    },
    projection,
    options,
  );
};

const File = model<IFile, IFileModel>('file', file);
export default File;

// https://res.cloudinary.com/dnkhrtksx/video/upload/memento/5c7d4fbd-92a9-4362-ba44-dbeb5901dac6_260212101025.PNG
// https://res.cloudinary.com/dnkhrtksx/image/upload/v1772786824/memento/5c7d4fbd-92a9-4362-ba44-dbeb5901dac6_260306094331.png.png
// https://res.cloudinary.com/dnkhrtksx/image/upload/v1772743084/memento/mrs_mosun_260305203653.png.png
// https://res.cloudinary.com/dnkhrtksx/image/upload/v1771977487/memento/hbe4mlvx0aasf2l_260225005302.jpeg.jpg
// https://res.cloudinary.com/dnkhrtksx/video/upload/v1772533507/memento/ed_sheeran_proves_hard_work_pays_off_480p_260303101944.mp4.mp4

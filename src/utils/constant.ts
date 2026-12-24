import {
  APPLE_ID,
  APPLE_SECRET,
  FRONTEND_URL,
  GOOGLE_ID,
  GOOGLE_SECRET,
  META_ID,
  META_SECRET,
  STORAGE_LIMIT_FREE_BYTES,
} from './config';

const OAUTH_REDIRECT_URL = `${FRONTEND_URL}/oauth/callback`;

// Supported file types for uploads
export const SUPPORTED_FILE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/heic',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-msvideo',
  'audio/webm',
  'audio/mp4', // Safari / MediaRecorder fallback, voice memos
  'audio/m4a', // some clients label M4A this way
  'audio/x-m4a',
  'audio/mpeg', // .mp3
  'audio/wav', // .wav
  'audio/x-wav',
  'audio/wave',
  'audio/opus',
  'audio/ogg', // .ogg
  'audio/aac', // .aac
  'audio/flac', // .flac
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'audio/mpeg',
  'audio/mp3',
  'audio/mpeg3',
  'audio/x-mpeg-3',
] as const;

export const SENSITIVE_FIELDS = [
  'password',
  'code',
  'old_password',
  'new_password',
  'authorization',
  'access_token',
  'token',
  'refresh_token',
];

export const OAUTH_PROVIDERS = {
  google: {
    authoriation_url: `https://accounts.google.com/o/oauth2/auth?client_id=${GOOGLE_ID}&scope=email profile openid`,
    token_url: 'https://oauth2.googleapis.com/token',
    userinfo_url: 'https://www.googleapis.com/oauth2/v2/userinfo',
    client_id: GOOGLE_ID,
    client_secret: GOOGLE_SECRET,
    redirect_uri: `${OAUTH_REDIRECT_URL}/google`,
    fields: ['email', 'given_name', 'family_name'],
  },
  facebook: {
    authoriation_url: `https://www.facebook.com/v19.0/dialog/oauth?client_id=${META_ID}&scope=email,public_profile`,
    token_url: 'https://graph.facebook.com/v19.0/oauth/access_token',
    userinfo_url: 'https://graph.facebook.com/me?fields=id,name,email,picture',
    client_id: META_ID,
    client_secret: META_SECRET,
    redirect_uri: `${OAUTH_REDIRECT_URL}/facebook`,
  },
  apple: {
    authoriation_url: `https://appleid.apple.com/auth/authorize?client_id=${APPLE_ID}&scope=email name`,
    token_url: 'https://appleid.apple.com/auth/token',
    userinfo_url: '',
    client_id: APPLE_ID,
    client_secret: APPLE_SECRET,
    redirect_uri: `${OAUTH_REDIRECT_URL}/apple`,
  },
};

export const queueNames = {
  summarization: {
    id: 'summarization',
    jobs: {
      conversation: 'conversation',
      persona: 'persona',
      story: 'story',
      memories: 'memories',
    },
  },
  system: {
    id: 'system',
    jobs: {
      resetStreak: 'reset-streak',
      backupFiles: 'backup-files',
      processAttachmentThumbnail: 'process-attachment-thumbnail',
      scheduleCapsuleReveals: 'schedule-capsule-reveals',
      recoverStalePending: 'recover-stale-pending',
      purgeDeletedMemories: 'purge-deleted-memories',
      revealCapsules: 'reveal-capsules',
      dispatchAccountPurges: 'dispatch-account-purges',
      accountPurge: 'account-purge',
      expireStorageReservations: 'expire-storage-reservations',
      sweepMemoryEmbeddings: 'sweep-memory-embeddings',
      pruneMemoryEmbeddings: 'prune-memory-embeddings',
      reconcileBillingUsage: 'reconcile-billing-usage',
      dispatchStoreNotifications: 'dispatch-store-notifications',
      processStoreNotification: 'process-store-notification',
      archiveExport: 'archive-export',
      dispatchArchiveExports: 'dispatch-archive-exports',
      dailyReminderSweep: 'daily-reminder-sweep',
    },
  },
};

export const MEMORY_STATUS = {
  DRAFT: 'draft',
  SAVE: 'save',
  QUEUED: 'queued',
  ON_CHAIN: 'on_chain',
  DELETED: 'deleted',
};

/** Story visibility: explicit `everyone` requires client flag; default is private. */
export const MEMORY_VISIBILITY = {
  PRIVATE: 'private',
  EVERYONE: 'everyone',
} as const;

export const PERSONA_INSIGHT_FIELDS = [
  'important_notes',
  'key_preferences',
  'emotional_state_trends',
  'goals_and_aspirations',
] as const;

export const STORAGE_PROVIDERS = {
  s3: 's3',
  gcs: 'gcs',
  cloudinary: 'cloudinary',
} as const;

export const DEFAULT_STORAGE_PROVIDER = STORAGE_PROVIDERS.s3;

export const EXCLUDED_STORAGE_PROVIDER =
  DEFAULT_STORAGE_PROVIDER === STORAGE_PROVIDERS.s3
    ? STORAGE_PROVIDERS.gcs
    : STORAGE_PROVIDERS.s3;

export const FREE_STORAGE_LIMIT_BYTES = STORAGE_LIMIT_FREE_BYTES;

/** Predefined tags for story/memory auto-generation (modal + quick-capture enrichment). Only these; AI returns 2–3. */
export const PREDEFINED_STORY_TAGS = [
  'family',
  'friends',
  'travel',
  'work',
  'health',
  'love',
  'adventure',
  'reflection',
  'milestone',
  'gratitude',
  'learning',
  'creativity',
  'nature',
  'food',
  'music',
  'celebration',
  'childhood',
  'growth',
  'loss',
  'hope',
  'faith',
  'hobby',
  'sport',
  'career',
  'home',
] as const;

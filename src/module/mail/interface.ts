import {FeedbackType} from '../database/model/feedback';

export interface INotifyTeamAccountDeleted {
  name: string;
  email: string;
  reason?: string | null;
  details?: string | null;
  joinedAt?: Date | null;
  scheduledFor: Date;
}

export interface INotifyTeamFeedback {
  type: FeedbackType;
  message: string;
  name: string;
  email: string;
  /** The images attached to the feedback, read from storage. */
  attachments: FeedbackAttachment[];
  feedbackId: string;
}

export interface FeedbackAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

export type SecurityEvent =
  | 'password_changed'
  | 'password_reset'
  | 'two_factor_enabled'
  | 'two_factor_disabled'
  | 'passkey_added'
  | 'passkey_removed';

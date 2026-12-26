import rateLimiter from '../../../middleware/rate-limiter';
import {Router, type IRouter} from 'express';
import fileUploadMiddleware from '../../../middleware/file-upload';
import gaurd from '../../../middleware/gaurd';
import * as ctrl from './controller';
import valid from './validator';
import {idValidator} from '../../../utils/helpers';
import validate from '../../../middleware/validator';
import devOnly from '../../../middleware/dev-only';
import * as dto from './dto';
import {requireFeature} from '../../../middleware/feature-gate';

const router: IRouter = Router();

router.post(
  '/prompt',
  valid.prompt,
  gaurd,
  requireFeature('chat.conversation_stream'),
  ctrl.prompt,
);

//Depericated
router.get('/prompt/messages', gaurd, ctrl.getUserMessages);

router.get(
  '/prompt/messages/:id',
  gaurd,
  idValidator,
  ctrl.getUserMessagesByConversation,
);

router.post(
  '/conversation/new',
  gaurd,
  valid.startConversation,
  ctrl.startConversation,
);

router.post(
  '/generate-tags',
  gaurd,
  validate(dto.generateTagsSchema),
  ctrl.autogenerateTags,
);

router.post(
  '/generate-story-title',
  gaurd,
  validate(dto.generateStoryTitleSchema),
  ctrl.autogenerateStoryTitle,
);

router.post(
  '/transcribe-audio',
  gaurd,
  requireFeature('ai.transcribe_audio'),
  fileUploadMiddleware.single('file'),
  ctrl.transcribeAudio,
);
router.get(
  '/ephemeral-token',
  gaurd,
  requireFeature('ai.live_ephemeral_token'),
  ctrl.getEphemeralToken,
);
router.post(
  '/voice/turns',
  gaurd,
  validate(dto.voiceTurnsSchema),
  ctrl.recordVoiceTurns,
);
router.post(
  '/voice/memory-search',
  gaurd,
  validate(dto.voiceMemorySearchSchema),
  ctrl.searchVoiceMemories,
);
router.post(
  '/chat/undo',
  gaurd,
  validate(dto.chatUndoSchema),
  ctrl.undoChatAction,
);
router.post(
  '/chat/actions/:name',
  gaurd,
  validate(dto.chatActionSchema),
  ctrl.confirmChatAction,
);
router.post(
  '/voice/tools/:name',
  gaurd,
  validate(dto.voiceToolSchema),
  ctrl.runVoiceTool,
);
router.post(
  '/voice/usage',
  gaurd,
  validate(dto.voiceUsageSchema),
  ctrl.recordVoiceUsage,
);
router.get('/voice/usage', gaurd, ctrl.getVoiceUsage);
router.post(
  '/voice/calls/:sessionId/end',
  gaurd,
  validate(dto.voiceCallEndSchema),
  ctrl.endVoiceCall,
);
router.post(
  '/voice/calls/:sessionId/summary',
  gaurd,
  validate(dto.voiceCallSummarySchema),
  ctrl.summarizeVoiceCall,
);
router.post(
  '/voice/calls/:sessionId/recording',
  gaurd,
  validate(dto.voiceCallRecordingSchema),
  ctrl.saveVoiceCallRecording,
);
router.get(
  '/voice/calls/:sessionId',
  gaurd,
  validate(dto.voiceCallStatusSchema),
  ctrl.getVoiceCallStatus,
);
router.post(
  '/voice/openai/sessions',
  gaurd,
  requireFeature('ai.live_ephemeral_token'),
  validate(dto.voiceOpenAiSessionSchema),
  ctrl.createOpenAiVoiceSession,
);
router.post(
  '/spoken-reply',
  gaurd,
  requireFeature('ai.voices'),
  rateLimiter(1, 20, 'rl:spoken-replies:'),
  validate(dto.spokenReplySchema),
  ctrl.getSpokenReply,
);
router.get(
  '/voices',
  gaurd,
  requireFeature('ai.voices'),
  validate(dto.aiVoicesSchema),
  ctrl.getAvailableVoices,
);
router.get(
  '/link-preview',
  gaurd,
  rateLimiter(1, 60, 'rl:link-preview:'),
  validate(dto.linkPreviewSchema),
  ctrl.getLinkPreview,
);
router.post(
  '/voice-preview',
  gaurd,
  requireFeature('ai.voice_preview'),
  validate(dto.aiVoicePreviewSchema),
  ctrl.getVoicePreview,
);
router.get(
  '/metrics/overview',
  gaurd,
  devOnly,
  validate(dto.aiMetricsOverviewSchema),
  ctrl.getAiMetricsOverview,
);
router.get(
  '/metrics/timeseries',
  gaurd,
  devOnly,
  validate(dto.aiMetricsTimeseriesSchema),
  ctrl.getAiMetricsTimeseries,
);
router.get(
  '/prompt-governance/status',
  gaurd,
  devOnly,
  validate(dto.aiPromptGovernanceSchema),
  ctrl.getAiPromptGovernanceStatus,
);

router.put(
  '/prompt/messages/:id/reaction',
  gaurd,
  validate(dto.messageReactionSchema),
  ctrl.setMessageReaction,
);

router.delete(
  '/conversation/:id/attachments/:fileId',
  gaurd,
  validate(dto.messageAttachmentSchema),
  ctrl.removeConversationAttachment,
);

router.delete(
  '/prompt/messages/:id/attachments/:fileId',
  gaurd,
  validate(dto.messageAttachmentSchema),
  ctrl.removeMessageAttachment,
);

router.patch(
  '/conversation/:id/rename',
  gaurd,
  validate(dto.renameConversationSchema),
  ctrl.renameConversation,
);

router.delete(
  '/conversation/:id',
  gaurd,
  validate(dto.deleteConversationSchema),
  ctrl.deleteConversation,
);

export default router;

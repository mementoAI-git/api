import {body} from 'express-validator';
import {isEnrichmentCategory, OPENER_KINDS} from './opener';

export default {
  prompt: [
    body('text')
      .if(body('opener').not().exists())
      .notEmpty()
      .withMessage('Text is reqired'),
    body('opener').optional().isObject().withMessage('Invalid opener'),
    body('opener.kind')
      .if(body('opener').exists())
      .isIn([...OPENER_KINDS])
      .withMessage('Invalid opener'),
    body('opener.field')
      .if(body('opener.kind').equals('field'))
      .custom(isEnrichmentCategory)
      .withMessage('Invalid field'),
    body('opener.story')
      .if(body('opener.kind').equals('story'))
      .isMongoId()
      .withMessage('Invalid story id'),
    body('memory')
      .notEmpty()
      .withMessage('memory is reqired')
      .isMongoId()
      .withMessage('Invalid memory id'),
    body('attachments')
      .optional()
      .isArray()
      .withMessage('Files must be an array'),
    body('attachments.*').optional().isMongoId().withMessage('Invalid file id'),
  ],
  startConversation: [
    body('text').notEmpty().withMessage('Text is reqired'),
    body('prompt_id').optional().isMongoId().withMessage('Invalid prompt id'),
    body('attachments')
      .optional()
      .isArray()
      .withMessage('Files must be an array'),
    body('attachments.*').optional().isMongoId().withMessage('Invalid file id'),
  ],
};

import Message from '../../database/model/message';
import File from '../../database/model/file';
import {NotFoundException} from '../../../utils/service-error';
import logger from '../../../utils/logger';
import {removeFile} from '../file/service';
import {forgetUserContext} from '../../../services/user-context-cache';

/**
 * Removes a photo or file the member sent in a chat, like deleting it in a
 * messaging app. Only the member's own messages qualify, never Memento's
 * replies. The stored file goes too, unless a story or capsule still uses it.
 * A message left with no text and no attachments is deleted.
 */
export async function removeMessageAttachment(
  userId: string,
  messageId: string,
  fileId: string,
): Promise<{
  message: string;
  data: {id: string; attatchments: string[]; deleted: boolean};
}> {
  const message = await Message.findOneAndUpdate(
    {_id: messageId, user: userId, role: 'user', attatchments: fileId},
    {$pull: {attatchments: fileId}},
    {new: true},
  ).lean();
  if (!message) throw new NotFoundException('Attachment not found');

  const remaining = (message.attatchments ?? []).map(String);
  const deleted = !message.text?.trim() && remaining.length === 0;
  if (deleted) await Message.deleteOne({_id: messageId, user: userId});

  const file = await File.findOne({_id: fileId, user: userId})
    .select('name')
    .lean();
  if (file?.name) {
    // Still used by a story or capsule: keep the file, the chat no longer shows it.
    await removeFile(file.name, userId).catch(error =>
      logger.info(
        {fileId, error: (error as Error).message},
        'Kept a chat attachment that is still in use',
      ),
    );
  }
  void forgetUserContext(userId);

  return {
    message: 'Attachment removed',
    data: {id: messageId, attatchments: remaining, deleted},
  };
}

/**
 * The same, for screens that list a chat's files without their messages
 * (Shared media): finds the member's own message in the conversation that
 * holds the file.
 */
export async function removeConversationAttachment(
  userId: string,
  conversationId: string,
  fileId: string,
) {
  const message = await Message.findOne({
    memory: conversationId,
    user: userId,
    role: 'user',
    attatchments: fileId,
  })
    .select('_id')
    .lean();
  if (!message) throw new NotFoundException('Attachment not found');
  return removeMessageAttachment(userId, String(message._id), fileId);
}

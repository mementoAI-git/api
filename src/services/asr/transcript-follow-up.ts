import type {Readable} from 'stream';
import File, {IFile} from '../../module/database/model/file';
import Memory from '../../module/database/model/memory';
import {queueMemorySearch} from '../queues/memory-search';
import {getFile} from '../storage';
import {forgetUserContext} from '../user-context-cache';
import logger from '../../utils/logger';
import {
  isFluidSpeechConfigured,
  transcribeWithFluidSpeech,
} from './fluid-speech';
import {retimeSegments} from './fluid-timing';
import {untimedSentences} from './transcript-text';

/** A stored recording's bytes, straight from storage. */
export async function readStoredAudio(
  file: Pick<IFile, 'name' | 'provider' | 'type'>,
): Promise<Buffer> {
  const response = await getFile(
    file.name,
    undefined,
    file.provider,
    file.type,
  );
  if (!response.Body) throw new Error('Recording not found in storage');
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.Body as Readable) {
    chunks.push(chunk as Uint8Array);
  }
  return Buffer.concat(chunks);
}

/**
 * After a recording's transcript or a story's text changed outside the normal
 * story edit: search re-indexes the stories that hold the file, the long-term
 * memory index picks them up on its next sweep (it re-reads stories whose
 * updated_at moved), and your Memento drops its cached picture of the member.
 */
export async function refreshAfterTranscriptChange(input: {
  userId: string;
  fileId?: string;
  memoryIds?: readonly string[];
}): Promise<void> {
  const ids = new Set(input.memoryIds ?? []);
  if (input.fileId) {
    const holders = await Memory.find({
      user: input.userId,
      attachments: input.fileId,
    })
      .select('_id')
      .lean();
    for (const memory of holders) ids.add(String(memory._id));
  }
  if (ids.size) {
    await Memory.updateMany(
      {_id: {$in: [...ids]}, user: input.userId},
      {$set: {updated_at: new Date()}},
      {timestamps: false},
    );
    for (const id of ids) void queueMemorySearch(input.userId, id);
  }
  await forgetUserContext(input.userId);
}

/**
 * Gives a saved recording's transcript the speech server's word timings, so
 * the player's highlight follows the audio (Gemini only estimates times).
 * The text stays as it is. Skipped for conversations (they have speakers and
 * their own timing), when the transcript changed meanwhile, or when the two
 * transcripts don't match well enough.
 */
export async function retimeStoredTranscript(fileId: string): Promise<void> {
  if (!isFluidSpeechConfigured()) return;
  const file = await File.findById(fileId).lean();
  const transcription = file?.transcription;
  // A transcript with text but no lines gets its lines here, timed from
  // the recording, so the player can show and follow it.
  const segments = transcription?.segments?.length
    ? transcription.segments
    : untimedSentences(transcription?.full_text ?? '');
  if (!file || file.deleted || !segments.length) return;
  if (transcription?.timing || transcription?.source === 'fluid') return;
  if (segments.some(segment => segment.speaker)) return;

  const heard = await transcribeWithFluidSpeech(
    await readStoredAudio(file),
    file.type,
  );
  const retimed = retimeSegments(segments, heard);
  if (!retimed) {
    logger.info(
      {fileId},
      'Kept the recording transcript timing: too few words matched',
    );
    await File.updateOne(
      {_id: fileId, 'transcription.full_text': transcription?.full_text},
      {$set: {'transcription.timing': 'unmatched'}},
    );
    return;
  }
  await File.updateOne(
    {_id: fileId, 'transcription.full_text': transcription?.full_text},
    {
      $set: {
        'transcription.segments': retimed,
        'transcription.timing': 'fluid',
      },
    },
  );
}

import dayjs from 'dayjs';
import Memory from '../../../database/model/memory';
import Message from '../../../database/model/message';
import File from '../../../database/model/file';
import Beneficiary from '../../../database/model/beneficiary';
import {
  getLongTermContext,
  getLongTermRecall,
} from '../../../../services/embeddings/long-term';
import {MEMORY_RETRIEVAL} from '../../../../utils/config';
import {withTimeout} from './with-timeout';

const MAX_QUERY_CHARS = 200;
const MAX_RESULT_CHARS = 1_500;
const MAX_STORED_MATCHES = 5;
const MAX_CANDIDATES = 40;
const MAX_SUMMARY_CHARS = 200;
const EXCERPT_CHARS = 160;
const DEFAULT_LONG_TERM_TIMEOUT_MS = 2_500;
const MAX_CONVERSATION_MATCHES = 3;
const MAX_MESSAGE_CANDIDATES = 60;
/** Conversations to search, newest first. */
const MAX_CONVERSATIONS = 2_000;
/** A conversation search slower than this is skipped, not waited on. */
const CONVERSATION_SEARCH_MAX_MS = 1_500;

export const NO_MEMORY_MATCH_RESULT =
  'Searched all of the host\'s saved stories and conversations: none mention this. Tell them plainly and confidently that they have not saved anything about it yet; do not hedge ("I\'m not seeing…") or offer to double-check. If it fits, offer to talk about it now and help save it as a story.';

/** The question had no words worth searching for, so nothing was searched. */
export const NO_SEARCH_TERMS_RESULT =
  'Nothing specific to search for in that question. Ask the host what they want to find; do not say they have nothing saved.';

export const MEMORY_SEARCH_UNAVAILABLE_RESULT =
  'Memory search is unavailable right now. Continue the conversation without it, and do not tell the host they have nothing saved.';

// Words that appear in almost any question and would otherwise match almost
// every memory, leaving recency to decide the "best" result.
const FILLER_WORDS = new Set([
  'the',
  'and',
  'about',
  'what',
  'when',
  'where',
  'who',
  'why',
  'how',
  'with',
  'that',
  'this',
  'these',
  'those',
  'was',
  'were',
  'did',
  'does',
  'have',
  'has',
  'had',
  'you',
  'your',
  'yours',
  'mine',
  'for',
  'from',
  'are',
  'not',
  'but',
  'her',
  'his',
  'she',
  'him',
  'they',
  'them',
  'their',
  'our',
  'ours',
  'tell',
  'remember',
  'know',
  'something',
  'anything',
  'any',
  'some',
  'there',
  'then',
  'than',
  'just',
  'like',
  'really',
  'very',
  'can',
  'could',
  'would',
  'should',
  'will',
  'into',
  'onto',
  'also',
  'been',
  'being',
  'its',
  'said',
  'say',
  'told',
  'talk',
  'talked',
  'again',
  'time',
  'times',
  'thing',
  'things',
  'one',
]);

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function searchWords(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .map(word => word.replace(/[^\p{L}\p{N}'+-]/gu, ''))
    .filter(word => word.length >= 3 && !FILLER_WORDS.has(word))
    .slice(0, 6);
}

export function stripHtml(value: string): string {
  return value
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A short quote of the host's own words around the first matching word. */
/**
 * A word's stem, so other forms match: "travelling" and "travelled" both
 * become "travell", "stories" becomes "stor". Short words are left alone.
 */
export function stem(word: string): string {
  const stripped = word.replace(/(ing|ed|es|s|ly)$/, '');
  return stripped.length >= 4 ? stripped : word;
}

/** Relationship words, each with the forms people say them in. */
const RELATIONSHIPS: Record<string, string[]> = {
  brother: ['brother', 'brothers', 'bro'],
  sister: ['sister', 'sisters', 'sis'],
  mother: ['mother', 'mum', 'mom', 'mummy', 'mama'],
  father: ['father', 'dad', 'daddy', 'papa'],
  son: ['son', 'sons'],
  daughter: ['daughter', 'daughters'],
  wife: ['wife'],
  husband: ['husband'],
  partner: ['partner', 'boyfriend', 'girlfriend', 'fiance', 'fiancee'],
  grandmother: ['grandmother', 'grandma', 'granny', 'nana'],
  grandfather: ['grandfather', 'grandpa', 'granddad'],
  aunt: ['aunt', 'auntie', 'aunty'],
  uncle: ['uncle'],
  cousin: ['cousin', 'cousins'],
  niece: ['niece'],
  nephew: ['nephew'],
  friend: ['friend', 'friends', 'bestie'],
};

/**
 * Names of the host's people a question refers to by relationship: "my
 * brother" also searches for the beneficiaries and connections they call
 * their brother, so a story about "Emeka" is found.
 */
async function namesForRelationships(
  userId: string,
  query: string,
): Promise<string[]> {
  const said = new Set(query.toLowerCase().match(/[\p{L}]+/gu) ?? []);
  const asked = Object.entries(RELATIONSHIPS)
    .filter(([, forms]) => forms.some(form => said.has(form)))
    .map(([relationship, forms]) => ({relationship, forms}));
  if (!asked.length) return [];
  const pattern = new RegExp(
    asked.flatMap(({forms}) => forms.map(escapeRegex)).join('|'),
    'i',
  );
  const rows = await Beneficiary.find({
    benefactor: userId,
    relationship: pattern,
  })
    .select('name')
    .limit(10)
    .lean();
  return rows
    .map(row =>
      String(row.name || '')
        .trim()
        .split(/\s+/)[0]
        ?.toLowerCase(),
    )
    .filter((name): name is string => Boolean(name));
}

/** Everything to search for: the question's words, Memento's extra phrasings, and named people. */
async function queryWords(
  userId: string,
  query: string,
  also: string[] = [],
): Promise<string[]> {
  const names = await namesForRelationships(userId, query).catch(() => []);
  const words = [
    ...searchWords(query),
    ...also.flatMap(phrase => searchWords(String(phrase))),
    ...names,
  ];
  return [...new Set(words)].slice(0, 10);
}

function excerptAround(text: string, words: string[]): string {
  const lower = text.toLowerCase();
  const at = Math.min(
    ...words.map(word => lower.indexOf(word)).filter(index => index >= 0),
  );
  if (!Number.isFinite(at)) return '';
  const start = Math.max(0, at - EXCERPT_CHARS / 2);
  const slice = text.slice(start, start + EXCERPT_CHARS).trim();
  return `${start > 0 ? '…' : ''}${slice}${start + EXCERPT_CHARS < text.length ? '…' : ''}`;
}

type Candidate = {
  _id?: unknown;
  type?: string;
  visibility?: string;
  title?: string;
  summary?: string;
  body?: string;
  topics?: string[];
  created_at?: Date | string;
  updated_at?: Date | string;
  attachments?: unknown[];
  capture_source?: string;
};

/** Distinct query words matched, weighted: title > topics = own words > summary. */
function relevance(row: Candidate, words: string[]): number {
  const title = String(row.title || '').toLowerCase();
  const topics = (row.topics || []).join(' ').toLowerCase();
  const body = stripHtml(String(row.body || '')).toLowerCase();
  const summary = String(row.summary || '').toLowerCase();
  let score = 0;
  for (const word of words) {
    if (title.includes(word)) score += 3;
    if (topics.includes(word)) score += 2;
    if (body.includes(word)) score += 2;
    if (summary.includes(word)) score += 1;
  }
  return score;
}

/** A story or conversation a search found, for chat's links. */
export type FoundMemory = {
  id: string;
  type: 'story' | 'conversation';
  shareable?: boolean;
};

/** Chat only: results carry links, and what they found is collected. */
type LinkOptions = {found?: Map<string, FoundMemory>};

function linkFor(
  id: string,
  type: 'story' | 'conversation',
  options: LinkOptions,
  shareable?: boolean,
): string {
  if (!options.found) return '';
  options.found.set(id, {id, type, ...(type === 'story' && {shareable})});
  return ` [link: ${type === 'story' ? '/stories/' : '/chat/'}${id}]`;
}

/** Words that identify a query about voice calls or audio recordings. */
const VOICE_QUERY_WORDS = new Set([
  'voice',
  'call',
  'calls',
  'calling',
  'recording',
  'recordings',
  'recorded',
]);

function attachmentIds(attachments: unknown): string[] {
  if (!Array.isArray(attachments)) return [];
  return attachments.map(a =>
    typeof a === 'object' && a !== null && '_id' in a
      ? String((a as {_id: unknown})._id)
      : String(a),
  );
}

async function searchStoredMemories(
  userId: string,
  queryWordsList: string[],
  options: LinkOptions = {},
): Promise<string[]> {
  const words = queryWordsList.map(stem);
  if (!words.length) return [];
  const pattern = new RegExp(words.map(escapeRegex).join('|'), 'i');

  // When the query mentions voice calls or recordings, also include voice call
  // stories that may not contain the meta-word "call" in their body/title.
  const isVoiceQuery = words.some(word => VOICE_QUERY_WORDS.has(word));

  const rows: Candidate[] = await Memory.find({
    user: userId,
    status: {$nin: ['draft', 'deleted']},
    $or: [
      {title: pattern},
      {summary: pattern},
      {topics: pattern},
      {body: pattern},
      ...(isVoiceQuery
        ? [{capture_source: {$in: ['voice_call', 'quick']}}]
        : []),
    ],
  })
    .sort({updated_at: -1})
    .limit(MAX_CANDIDATES)
    .select(
      'title summary body topics created_at updated_at type visibility capture_source attachments',
    )
    .lean();

  return rows
    .map(row => ({row, score: relevance(row, words)}))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_STORED_MATCHES)
    .map(({row}) => {
      // When it was saved; the memory may describe a much earlier time.
      const saved = row.created_at
        ? ` (saved ${dayjs(row.created_at).format('MMMM YYYY')})`
        : '';
      const quote = excerptAround(stripHtml(String(row.body || '')), words);
      const summary = String(row.summary || '').slice(0, MAX_SUMMARY_CHARS);
      const type = row.type === 'story' ? 'story' : 'conversation';
      const link = row._id
        ? linkFor(String(row._id), type, options, row.visibility === 'everyone')
        : '';
      const captureLabel =
        row.capture_source === 'voice_call'
          ? ' [voice call recording]'
          : row.capture_source === 'quick' && (row.attachments?.length ?? 0) > 0
            ? ' [audio recording]'
            : '';
      return [
        `- ${row.title || 'Untitled'}${captureLabel}${saved}${link}`,
        quote ? `  In their words: "${quote}"` : '',
        summary ? `  Summary: ${summary}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    });
}

/**
 * Searches File transcripts for audio-only stories (quick captures, uploaded
 * recordings) whose content was not indexed into the story body. Returns
 * results in the same format as searchStoredMemories.
 */
const MAX_TRANSCRIPT_FILE_MATCHES = 50;

async function searchFileTranscripts(
  userId: string,
  queryWordsList: string[],
  options: LinkOptions = {},
): Promise<string[]> {
  const words = queryWordsList.map(stem);
  if (!words.length) return [];
  const pattern = new RegExp(words.map(escapeRegex).join('|'), 'i');

  // Find audio files belonging to this user whose transcript matches.
  const matchingFiles = await File.find({
    user: userId,
    type: /^audio\//i,
    'transcription.full_text': pattern,
    deleted: {$ne: true},
  })
    .sort({_id: -1})
    // Newest first, capped: a long history of recordings must not load every transcript.
    .limit(MAX_TRANSCRIPT_FILE_MATCHES)
    .select('_id transcription')
    .lean<{_id: unknown; transcription?: {full_text?: string}}[]>();

  if (!matchingFiles.length) return [];

  const fileIds = matchingFiles.map(f => String(f._id));
  const fileTranscripts = new Map(
    matchingFiles.map(f => [
      String(f._id),
      f.transcription?.full_text?.trim() ?? '',
    ]),
  );

  // Find stories that have these files as attachments and have no written body
  // (voice calls already appear via searchStoredMemories body search).
  const rows = await Memory.find({
    user: userId,
    type: 'story',
    status: {$nin: ['draft', 'deleted']},
    capture_source: {$ne: 'voice_call'},
    attachments: {$in: fileIds},
  })
    .sort({updated_at: -1})
    .limit(MAX_STORED_MATCHES)
    .select(
      'title summary created_at type visibility capture_source attachments',
    )
    .lean();

  return rows.map(row => {
    const ids = attachmentIds(row.attachments as unknown[]);
    const transcript = ids
      .map(id => fileTranscripts.get(id) ?? '')
      .filter(Boolean)
      .join(' ');
    const excerpt = excerptAround(transcript, words);
    const saved = row.created_at
      ? ` (saved ${dayjs(row.created_at).format('MMMM YYYY')})`
      : '';
    const link = row._id
      ? linkFor(
          String(row._id),
          'story',
          options,
          row.visibility === 'everyone',
        )
      : '';
    return [
      `- ${row.title || 'Untitled'} [audio recording]${saved}${link}`,
      excerpt ? `  In their recording: "${excerpt}"` : '',
    ]
      .filter(Boolean)
      .join('\n');
  });
}

/**
 * Backs the Gemini Live `search_memories` tool. Returns plain text the model
 * can speak from. Never throws for search failures.
 */
/**
 * What the host said in earlier chats and voice calls, in their own words.
 * Reached through the host's own conversations, which keeps the search on
 * the memory index and scoped to them. Memento's lines are left out: the
 * host's words are the record.
 */
async function searchConversations(
  userId: string,
  queryWordsList: string[],
  options: LinkOptions = {},
): Promise<string[]> {
  const words = queryWordsList.map(stem);
  if (!words.length) return [];
  const conversations = await Memory.find({
    user: userId,
    status: {$ne: 'deleted'},
  })
    .sort({updated_at: -1})
    .limit(MAX_CONVERSATIONS)
    .select('_id')
    .maxTimeMS(CONVERSATION_SEARCH_MAX_MS)
    .lean();
  if (!conversations.length) return [];

  const pattern = new RegExp(words.map(escapeRegex).join('|'), 'i');
  const rows = await Message.find({
    memory: {$in: conversations.map(row => String(row._id))},
    role: 'user',
    text: pattern,
  })
    .sort({created_at: -1})
    .limit(MAX_MESSAGE_CANDIDATES)
    .select('text is_voice created_at memory')
    .maxTimeMS(CONVERSATION_SEARCH_MAX_MS)
    .lean();

  return rows
    .map(row => {
      const text = String(row.text || '').toLowerCase();
      return {row, score: words.filter(word => text.includes(word)).length};
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_CONVERSATION_MATCHES)
    .map(({row}) => {
      const where = row.is_voice ? 'In a voice call' : 'In a chat';
      const when = row.created_at
        ? ` (${dayjs(row.created_at).format('MMMM YYYY')})`
        : '';
      const quote = excerptAround(String(row.text || ''), words);
      const link = row.memory
        ? linkFor(String(row.memory), 'conversation', options)
        : '';
      return `- ${where}${when}: "${quote}"${link}`;
    });
}

export async function searchMemoriesForVoice(
  userId: string,
  query: string,
  options: {longTermTimeoutMs?: number; also?: string[]} = {},
): Promise<string> {
  return searchMemories(userId, query, options);
}

/**
 * The same search for chat: each result carries its in-app link, and the
 * stories and conversations found are returned so the reply may link them.
 */
export async function searchMemoriesForChat(
  userId: string,
  query: string,
  options: {longTermTimeoutMs?: number; also?: string[]} = {},
): Promise<{text: string; found: FoundMemory[]}> {
  const found = new Map<string, FoundMemory>();
  const text = await searchMemories(userId, query, {...options, found});
  return {text, found: [...found.values()]};
}

async function searchMemories(
  userId: string,
  query: string,
  options: {
    longTermTimeoutMs?: number;
    also?: string[];
    found?: Map<string, FoundMemory>;
  },
): Promise<string> {
  const trimmed = query.trim().slice(0, MAX_QUERY_CHARS);
  const words = await queryWords(userId, trimmed, options.also ?? []);
  const links = {found: options.found};
  const [stored, said, transcripts, longTerm] = await Promise.all([
    searchStoredMemories(userId, words, links).catch(() => null),
    searchConversations(userId, words, links).catch(() => []),
    searchFileTranscripts(userId, words, links).catch(() => []),
    withTimeout(
      (options.found
        ? getLongTermRecall(userId, trimmed, {links: true}).then(recall => {
            for (const memory of recall.memories) {
              if (!options.found?.has(memory.id)) {
                options.found?.set(memory.id, memory);
              }
            }
            return recall.text;
          })
        : getLongTermContext(userId, trimmed)
      ).catch(() => ''),
      options.longTermTimeoutMs ?? DEFAULT_LONG_TERM_TIMEOUT_MS,
      '',
    ),
  ]);

  const sections: string[] = [];
  if (stored?.length) {
    sections.push(
      `Matching memories (dates are when each was saved, not when it happened):\n${stored.join('\n')}`,
    );
  }
  if (said.length) {
    sections.push(
      `From past conversations (their own words):\n${said.join('\n')}`,
    );
  }
  // Audio recordings whose content was only indexed on the File, not the story body.
  // De-duplicate: exclude recordings already returned by the stored-memory search.
  const storedIds = new Set(
    (stored ?? []).flatMap(line => {
      const match = line.match(/\[link: \/stories\/([^\]]+)\]/);
      return match ? [match[1]] : [];
    }),
  );
  const newTranscripts = (transcripts ?? []).filter(
    line =>
      !storedIds.has(
        (line.match(/\[link: \/stories\/([^\]]+)\]/) ?? [])[1] ?? '',
      ),
  );
  if (newTranscripts.length) {
    sections.push(
      `Matching audio recordings (transcript content):\n${newTranscripts.join('\n')}`,
    );
  }
  if (longTerm.trim()) {
    // In-house results carry their own heading; Supermemory's are plain facts.
    sections.push(
      MEMORY_RETRIEVAL === 'supermemory'
        ? `Related facts:\n${longTerm.trim()}`
        : longTerm.trim(),
    );
  }
  const result = sections.join('\n\n').slice(0, MAX_RESULT_CHARS);
  if (result) return result;
  if (!words.length) return NO_SEARCH_TERMS_RESULT;
  // The saved-memory search itself failed: that is not the same as nothing
  // being saved, and Memento must not say so.
  return stored === null
    ? MEMORY_SEARCH_UNAVAILABLE_RESULT
    : NO_MEMORY_MATCH_RESULT;
}

#!/usr/bin/env node
/**
 * Memento speech server: keeps Fluid Speech Pro (FluidVoice's open speech
 * model, a Parakeet TDT fine-tune, CC BY 4.0) loaded and transcribes recorded
 * voice calls when ElevenLabs Scribe can't. It returns timed words only; the
 * API works out who said each one.
 *
 * One recording at a time: a long call takes minutes of CPU, and two at once
 * would only make both slower. A few more can wait in line.
 *
 *   POST /v1/transcribe   body: the audio file (any format ffmpeg reads)
 *                         -> {words: [{text, start, end}], duration}
 *   GET  /health          -> {ready, busy, waiting}
 *
 * Every request needs "Authorization: Bearer $SPEECH_SERVER_TOKEN".
 * Never logs audio, text or paths: only sizes and timings.
 *
 * Environment:
 *   SPEECH_MODEL_DIR       absolute path to the model files (see README)
 *   SPEECH_SERVER_TOKEN    shared secret, at least 32 characters
 *   SPEECH_SERVER_HOST     address to listen on (default 127.0.0.1)
 *   SPEECH_SERVER_PORT     default 8791
 *   SPEECH_THREADS         default 4
 *   FFMPEG_PATH            default /usr/bin/ffmpeg
 */
import {spawn} from 'node:child_process';
import {timingSafeEqual} from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import sherpa from 'sherpa-onnx-node';

const SAMPLE_RATE = 16000;
/** Recordings over this are refused; a call is capped well below it. */
const MAX_BODY_BYTES = 300 * 1024 * 1024;
const MAX_WAITING = 4;
/** Silero VAD works on 512-sample windows at 16 kHz. */
const VAD_WINDOW = 512;

const modelDir = process.env.SPEECH_MODEL_DIR || '';
const token = process.env.SPEECH_SERVER_TOKEN || '';
const host = process.env.SPEECH_SERVER_HOST || '127.0.0.1';
const port = Number(process.env.SPEECH_SERVER_PORT || 8791);
const threads = Number(process.env.SPEECH_THREADS || 4);
const ffmpeg = process.env.FFMPEG_PATH || '/usr/bin/ffmpeg';

if (!path.isAbsolute(modelDir)) {
  console.error('SPEECH_MODEL_DIR must be an absolute path');
  process.exit(1);
}
if (token.length < 32) {
  console.error('SPEECH_SERVER_TOKEN must be at least 32 characters');
  process.exit(1);
}

function log(event, fields = {}) {
  console.log(JSON.stringify({at: new Date().toISOString(), event, ...fields}));
}

const file = name => path.join(modelDir, name);
const loadStarted = Date.now();
const recognizer = new sherpa.OfflineRecognizer({
  featConfig: {sampleRate: SAMPLE_RATE, featureDim: 128},
  modelConfig: {
    transducer: {
      encoder: file('encoder-model.int8.onnx'),
      decoder: file('decoder.int8.onnx'),
      joiner: file('joiner.int8.onnx'),
    },
    tokens: file('vocab.txt'),
    modelType: 'nemo_transducer',
    numThreads: threads,
    provider: 'cpu',
    debug: 0,
  },
});
log('engine_ready', {load_ms: Date.now() - loadStarted});

function createVad() {
  return new sherpa.Vad(
    {
      sileroVad: {
        model: file('silero_vad.onnx'),
        threshold: 0.5,
        minSpeechDuration: 0.25,
        minSilenceDuration: 0.5,
        windowSize: VAD_WINDOW,
        maxSpeechDuration: 20,
      },
      sampleRate: SAMPLE_RATE,
      numThreads: 1,
      debug: 0,
    },
    60,
  );
}

/** Any audio file -> 16 kHz mono float samples, through ffmpeg. */
function decodeAudio(audio) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpeg,
      ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'f32le', 'pipe:1'],
      {stdio: ['pipe', 'pipe', 'pipe']},
    );
    const chunks = [];
    let errorText = '';
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.stderr.on('data', chunk => {
      if (errorText.length < 500) errorText += chunk;
    });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) return reject(new Error(`ffmpeg failed (${code}): ${errorText.slice(0, 200)}`));
      const bytes = Buffer.concat(chunks);
      const samples = new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 4));
      resolve(Float32Array.from(samples));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(audio);
  });
}

/**
 * Splits the recording at pauses and transcribes each stretch of speech.
 * Tokens that start with a space begin a new word; each word runs from its
 * first token's start to its last token's end.
 */
function transcribe(samples) {
  const vad = createVad();
  const words = [];
  const drain = () => {
    while (!vad.isEmpty()) {
      const segment = vad.front();
      vad.pop();
      const offset = segment.start / SAMPLE_RATE;
      const stream = recognizer.createStream();
      stream.acceptWaveform({sampleRate: SAMPLE_RATE, samples: segment.samples});
      recognizer.decode(stream);
      const result = recognizer.getResult(stream);
      result.tokens.forEach((piece, index) => {
        const start = offset + (result.timestamps[index] ?? 0);
        const end = start + (result.durations?.[index] ?? 0.08);
        const last = words[words.length - 1];
        if (piece.startsWith(' ') || !last || last.segment !== segment.start) {
          const text = piece.trim();
          if (text) words.push({text, start, end, segment: segment.start});
        } else {
          last.text += piece;
          last.end = end;
        }
      });
    }
  };
  for (let i = 0; i + VAD_WINDOW <= samples.length; i += VAD_WINDOW) {
    vad.acceptWaveform(samples.subarray(i, i + VAD_WINDOW));
    drain();
  }
  vad.flush();
  drain();
  return words.map(({text, start, end}) => ({
    text,
    start: Math.round(start * 100) / 100,
    end: Math.round(end * 100) / 100,
  }));
}

// One job at a time, in arrival order.
let busy = false;
const waiting = [];
function runExclusive(job) {
  return new Promise((resolve, reject) => {
    waiting.push({job, resolve, reject});
    pump();
  });
}
function pump() {
  if (busy || !waiting.length) return;
  const {job, resolve, reject} = waiting.shift();
  busy = true;
  // Let the response for /health and queued requests flush before blocking.
  setImmediate(async () => {
    try {
      resolve(await job());
    } catch (error) {
      reject(error);
    } finally {
      busy = false;
      pump();
    }
  });
}

function authorized(request) {
  const given = Buffer.from(request.headers.authorization || '');
  const expected = Buffer.from(`Bearer ${token}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function send(response, status, body) {
  response.writeHead(status, {'content-type': 'application/json'});
  response.end(JSON.stringify(body));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Recording too large'), {status: 413}));
        request.destroy();
      } else chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

const server = http.createServer(async (request, response) => {
  if (!authorized(request)) return send(response, 401, {error: 'unauthorized'});
  if (request.method === 'GET' && request.url === '/health') {
    return send(response, 200, {ready: true, busy, waiting: waiting.length});
  }
  if (request.method !== 'POST' || request.url !== '/v1/transcribe') {
    return send(response, 404, {error: 'not found'});
  }
  if (waiting.length >= MAX_WAITING) return send(response, 503, {error: 'busy'});
  const started = Date.now();
  try {
    const audio = await readBody(request);
    const {words, duration} = await runExclusive(async () => {
      const samples = await decodeAudio(audio);
      return {words: transcribe(samples), duration: samples.length / SAMPLE_RATE};
    });
    log('transcribed', {bytes: audio.length, audio_s: Math.round(duration), words: words.length, ms: Date.now() - started});
    send(response, 200, {words, duration});
  } catch (error) {
    log('failed', {ms: Date.now() - started, reason: String(error?.message ?? error).slice(0, 200)});
    send(response, error?.status ?? 500, {error: 'transcription failed'});
  }
});
// Long calls take minutes; don't let Node time the request out.
server.requestTimeout = 0;
server.headersTimeout = 60000;
server.listen(port, host, () => log('listening', {host, port}));

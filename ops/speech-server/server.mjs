#!/usr/bin/env node
/**
 * Memento speech server: keeps Fluid Speech Pro (FluidVoice's open speech
 * model, a Parakeet TDT fine-tune, CC BY 4.0) loaded and transcribes recorded
 * audio when the API's usual engines can't: call recordings (after ElevenLabs
 * Scribe), saved recordings and chat dictation (after Gemini). It returns
 * timed words only; the API decides speakers and tidies the text.
 *
 * Two lanes, one recording at a time in each. "fast" is for short dictation
 * clips; "normal" for recordings and calls, which can take minutes. Work runs
 * one stretch of speech at a time and the lanes take turns, so a clip never
 * waits behind a whole call: at most behind one stretch (~20 s of audio).
 *
 *   POST /v1/transcribe?lane=fast|normal   body: the audio (any format ffmpeg reads)
 *                         -> {words: [{text, start, end}], duration}
 *   GET  /health          -> {ready, lanes: {fast, normal}}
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
/** Fast-lane clips are dictation; anything bigger belongs in the normal lane. */
const MAX_FAST_BYTES = 20 * 1024 * 1024;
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

/** Lets the other lane, /health and incoming requests run between stretches. */
const yieldTurn = () => new Promise(resolve => setImmediate(resolve));

/**
 * Splits the recording at pauses and transcribes each stretch of speech.
 * Tokens that start with a space begin a new word; each word runs from its
 * first token's start to its last token's end.
 */
async function transcribe(samples) {
  const vad = createVad();
  const words = [];
  const stretches = [];
  for (let i = 0; i + VAD_WINDOW <= samples.length; i += VAD_WINDOW) {
    vad.acceptWaveform(samples.subarray(i, i + VAD_WINDOW));
    while (!vad.isEmpty()) {
      stretches.push(vad.front());
      vad.pop();
    }
  }
  vad.flush();
  while (!vad.isEmpty()) {
    stretches.push(vad.front());
    vad.pop();
  }
  for (const stretch of stretches) {
    await yieldTurn();
    const offset = stretch.start / SAMPLE_RATE;
    const stream = recognizer.createStream();
    stream.acceptWaveform({sampleRate: SAMPLE_RATE, samples: stretch.samples});
    recognizer.decode(stream);
    const result = recognizer.getResult(stream);
    let first = true;
    result.tokens.forEach((piece, index) => {
      const start = offset + (result.timestamps[index] ?? 0);
      const end = start + (result.durations?.[index] ?? 0.08);
      const last = words[words.length - 1];
      if (first || piece.startsWith(' ') || !last) {
        const text = piece.trim();
        if (text) {
          words.push({text, start, end});
          first = false;
        }
      } else {
        last.text += piece;
        last.end = end;
      }
    });
  }
  return words.map(({text, start, end}) => ({
    text,
    start: Math.round(start * 100) / 100,
    end: Math.round(end * 100) / 100,
  }));
}

/** One job at a time per lane, in arrival order. */
function createLane() {
  const lane = {busy: false, waiting: []};
  const pump = () => {
    if (lane.busy || !lane.waiting.length) return;
    const {job, resolve, reject} = lane.waiting.shift();
    lane.busy = true;
    setImmediate(async () => {
      try {
        resolve(await job());
      } catch (error) {
        reject(error);
      } finally {
        lane.busy = false;
        pump();
      }
    });
  };
  lane.run = job =>
    new Promise((resolve, reject) => {
      lane.waiting.push({job, resolve, reject});
      pump();
    });
  return lane;
}
const lanes = {fast: createLane(), normal: createLane()};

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
  const url = new URL(request.url || '/', 'http://localhost');
  if (request.method === 'GET' && url.pathname === '/health') {
    const state = lane => ({busy: lane.busy, waiting: lane.waiting.length});
    return send(response, 200, {
      ready: true,
      lanes: {fast: state(lanes.fast), normal: state(lanes.normal)},
    });
  }
  if (request.method !== 'POST' || url.pathname !== '/v1/transcribe') {
    return send(response, 404, {error: 'not found'});
  }
  const laneName = url.searchParams.get('lane') === 'fast' ? 'fast' : 'normal';
  const lane = lanes[laneName];
  if (lane.waiting.length >= MAX_WAITING) return send(response, 503, {error: 'busy'});
  const started = Date.now();
  try {
    const audio = await readBody(request);
    if (laneName === 'fast' && audio.length > MAX_FAST_BYTES) {
      return send(response, 413, {error: 'too large for the fast lane'});
    }
    const {words, duration} = await lane.run(async () => {
      const samples = await decodeAudio(audio);
      return {words: await transcribe(samples), duration: samples.length / SAMPLE_RATE};
    });
    log('transcribed', {lane: laneName, bytes: audio.length, audio_s: Math.round(duration), words: words.length, ms: Date.now() - started});
    send(response, 200, {words, duration});
  } catch (error) {
    log('failed', {lane: laneName, ms: Date.now() - started, reason: String(error?.message ?? error).slice(0, 200)});
    send(response, error?.status ?? 500, {error: 'transcription failed'});
  }
});
// Long calls take minutes; don't let Node time the request out.
server.requestTimeout = 0;
server.headersTimeout = 60000;
server.listen(port, host, () => log('listening', {host, port}));

# Speech server

Runs **Fluid Speech Pro**, the open speech model behind FluidVoice, for the
API. It returns timed words; the API decides speakers and tidies the text.

- **Call recordings**: when ElevenLabs Scribe can't (no key, out of credit,
  down). Speakers come from matching the words to the live transcript
  (`src/module/api/ai/voice/call-retranscribe.ts`).
- **Chat dictation**: first choice. The words are tidied with the person's
  names and spellings, and Gemini takes over when this server fails or hears
  nothing. Set `DICTATION_ENGINE=hosted` to put Gemini first again.
- **Saved recordings**: when Gemini can't. They then get a careful
  mishearing pass (`src/services/asr/fluid-fallback.ts`).
- **Timings for saved recordings**: after Gemini transcribes one, its
  sentences are re-timed from this server's word timings, so the player's
  highlight follows the audio (`src/services/asr/fluid-timing.ts`).

Nothing runs on people's phones: the app only uploads the recording, as before.

- Speed: about 4–5× faster than real time on an 8-core CPU, so a 15-minute
  call takes 3–4 minutes.
- Two lanes, one job each at a time and up to 4 waiting: `fast` for dictation
  clips (20 MB max), `normal` for the rest. They take turns one stretch of
  speech at a time, so dictation never waits behind a whole call.
- Memory: about 0.9 GB with the model loaded.
- Inputs pass through in memory only; nothing is logged but sizes and timings.

## Model and licence

- Speech: [FluidVoice-Labs/fluid-speech-pro-onnx](https://huggingface.co/FluidVoice-Labs/fluid-speech-pro-onnx)
  at revision `fa588e9f87f1b9ad0ca2e2d8f7eaf84dc3803581`, int8 files.
  **Licence: CC BY 4.0.** Commercial use is allowed; we must credit
  "Fluid Speech Pro by FluidVoice Labs (CC BY 4.0)" where we list
  third-party licences. Only the model is used, not the FluidVoice app (GPL).
- Speech detection: `silero_vad.onnx` from the
  [sherpa-onnx releases](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models) (MIT).

SHA-256 of the files the server loads:

```
07ad77459bd3bb165c2c53e978ed1dfd64c6e129b18af2ec5ee38343be1d4451  encoder-model.int8.onnx
d2f8bfbb1fa399f207cde85aa3fabee0d67f6730cb31cbf31832c10de69f9c3c  encoder-model.int8.onnx.data
0bd3e225124a8a90373e500f62516270fd85fdf42237aa569489b232d21cac08  decoder.int8.onnx
632c3cbf59d3e52d2f7f4dda3bf8e28c045f7a3bb3dbef0f44529ba63926efaa  decoder.int8.onnx.data
c0e995b659ed5e15fc0c38408ee56cd9a03e6d3329f304c32b9d5017c8cdd381  joiner.int8.onnx
7473427ab99417fae8cf7025ba11507cb5dcc223194bae2f79064dde0936d0af  joiner.int8.onnx.data
d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d  vocab.txt
9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6  silero_vad.onnx
```

## How it is installed now

The dev deploy (`.github/workflows/deploy-dev.yml`, step "Install speech
server") runs `install.sh` on the API box. It prints the box's cores and
memory, installs only when at least 2.5 GB is free (or the server already
runs), downloads and checks the model files once, starts the server under PM2
as `memento-speech` on 127.0.0.1:8791 (two threads), and writes
`SPEECH_SERVER_URL` and `SPEECH_SERVER_TOKEN` into the dev API's `.env`. The
step can fail without failing the deploy. ffmpeg comes from `ffmpeg-static`,
so no system packages or root access are needed.

The production API on the same box gets the same two lines once the prod
deploy has the step too.

The sections below are for running it on a separate machine instead.

## Machine

x86_64 Linux, 4+ cores and 4 GB+ RAM free. It can share the embedding box if
that has room (the two thread settings together should not exceed the core
count), or run on its own. Like the embedding server, port 8791 must be
reachable **only** from the API box (private network or the WireGuard
tunnel), never publicly.

## Install

1. Node 20+ and ffmpeg: `apt install nodejs ffmpeg`.
2. `useradd --system --home /opt/memento-speech --shell /usr/sbin/nologin memento-speech`
3. Copy `server.mjs` and `package.json` to `/opt/memento-speech/`, then
   `cd /opt/memento-speech && npm install --omit=dev`.
4. Download the model files above into `/opt/memento-speech/models/` and
   check them with `sha256sum -c`:

   ```bash
   cd /opt/memento-speech/models
   base=https://huggingface.co/FluidVoice-Labs/fluid-speech-pro-onnx/resolve/fa588e9f87f1b9ad0ca2e2d8f7eaf84dc3803581
   for f in encoder-model.int8.onnx encoder-model.int8.onnx.data decoder.int8.onnx decoder.int8.onnx.data joiner.int8.onnx joiner.int8.onnx.data vocab.txt; do curl -fLO "$base/$f"; done
   curl -fLO https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx
   ```

   Owned by root, readable by `memento-speech`.
5. `/etc/memento-speech.env` (mode 600, root):

   ```dotenv
   SPEECH_MODEL_DIR=/opt/memento-speech/models
   SPEECH_SERVER_TOKEN=<openssl rand -hex 32>
   SPEECH_SERVER_HOST=<this machine's private address>
   SPEECH_SERVER_PORT=8791
   SPEECH_THREADS=4
   ```

6. `cp memento-speech.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now memento-speech`
7. Check: `journalctl -u memento-speech -f` shows `engine_ready`; from the API
   box, `curl -s -H "Authorization: Bearer $TOKEN" http://<private-address>:8791/health`.

## Point the API at it

In the API `.env`, then restart it:

```dotenv
SPEECH_SERVER_URL=http://<private-address>:8791
SPEECH_SERVER_TOKEN=<same token>
```

Without these, calls use Scribe only; without both, they keep the live
transcript.

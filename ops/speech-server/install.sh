#!/usr/bin/env bash
# Installs or updates the speech server on the API box. The deploy runs it
# from the uploaded release:
#
#   install.sh <API .env file>
#
# It prints the machine's cores and memory, and only installs when there is
# room (or the server is already running). It then points the given API .env
# at the server. Any failure leaves the API as it was: calls then keep their
# live transcript or use Scribe.
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
ROOT=/opt/memento/speech-server
API_ENV="$1"
MIN_AVAILABLE_MB=2500
URL=http://127.0.0.1:8791
REVISION=fa588e9f87f1b9ad0ca2e2d8f7eaf84dc3803581
HF="https://huggingface.co/FluidVoice-Labs/fluid-speech-pro-onnx/resolve/$REVISION"
VAD=https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx

echo "Machine: $(nproc) cores"
free -h

running=false
if pm2 describe memento-speech >/dev/null 2>&1; then running=true; fi
available_mb=$(awk '/MemAvailable/ {print int($2 / 1024)}' /proc/meminfo)
echo "Available memory: ${available_mb} MB (speech server running: $running)"
if [ "$running" = false ] && [ "$available_mb" -lt "$MIN_AVAILABLE_MB" ]; then
  echo "::warning::Speech server not installed: ${available_mb} MB available, needs ${MIN_AVAILABLE_MB} MB."
  exit 0
fi

mkdir -p "$ROOT/app" "$ROOT/models"

# Model files, checked against their published checksums.
cd "$ROOT/models"
cp "$SRC/models.sha256" ./models.sha256
if ! sha256sum --quiet -c models.sha256 2>/dev/null; then
  echo "Downloading Fluid Speech Pro…"
  for f in encoder-model.int8.onnx encoder-model.int8.onnx.data decoder.int8.onnx \
    decoder.int8.onnx.data joiner.int8.onnx joiner.int8.onnx.data vocab.txt; do
    sha256sum --quiet -c <(grep " $f\$" models.sha256) 2>/dev/null || curl -fsSL -o "$f" "$HF/$f"
  done
  sha256sum --quiet -c <(grep " silero_vad.onnx\$" models.sha256) 2>/dev/null || curl -fsSL -o silero_vad.onnx "$VAD"
  sha256sum -c models.sha256
fi

# Code and its two dependencies (sherpa-onnx, a static ffmpeg).
cp "$SRC/server.mjs" "$SRC/package.json" "$SRC/ecosystem.config.cjs" "$ROOT/app/"
cd "$ROOT/app"
npm install --omit=dev --no-audit --no-fund --loglevel=error

# A shared secret, made once and kept.
if [ ! -f "$ROOT/.env" ]; then
  umask 077
  echo "SPEECH_SERVER_TOKEN=$(openssl rand -hex 32)" > "$ROOT/.env"
fi
TOKEN="$(sed -n 's/^SPEECH_SERVER_TOKEN=//p' "$ROOT/.env")"

pm2 startOrReload "$ROOT/app/ecosystem.config.cjs" --update-env
pm2 save

for attempt in $(seq 1 30); do
  if curl -fsS -H "Authorization: Bearer $TOKEN" "$URL/health" >/dev/null 2>&1; then
    echo "Speech server healthy."
    break
  fi
  if [ "$attempt" = 30 ]; then
    echo "::warning::Speech server did not become healthy; the API was not pointed at it."
    pm2 logs memento-speech --lines 30 --nostream || true
    exit 0
  fi
  sleep 2
done

# Point the API at it; the API reads this when the release is activated.
TMP="$(mktemp "$API_ENV.XXXXXX")"
trap 'rm -f "$TMP"' EXIT
grep -v -E '^(export )?SPEECH_SERVER_(URL|TOKEN)=' "$API_ENV" > "$TMP" || true
{
  echo "SPEECH_SERVER_URL=$URL"
  echo "SPEECH_SERVER_TOKEN=$TOKEN"
} >> "$TMP"
if cmp -s "$TMP" "$API_ENV"; then
  echo "API already points at the speech server."
else
  chmod --reference="$API_ENV" "$TMP"
  mv -f "$TMP" "$API_ENV"
  trap - EXIT
  echo "API pointed at the speech server."
fi
free -h

// PM2 config for the speech server on the API box (installed by install.sh).
// Settings come from /opt/memento/speech-server/.env; ffmpeg from ffmpeg-static,
// so the box needs no system packages.
const path = require('path');

const ROOT = '/opt/memento/speech-server';

module.exports = {
  apps: [
    {
      name: 'memento-speech',
      script: path.join(ROOT, 'app/server.mjs'),
      cwd: path.join(ROOT, 'app'),
      node_args: `--env-file=${path.join(ROOT, '.env')}`,
      instances: 1,
      exec_mode: 'fork',
      // The model takes about 0.9 GB; a long recording adds a few hundred MB.
      max_memory_restart: '2500M',
      env: {
        FFMPEG_PATH: require(path.join(ROOT, 'app/node_modules/ffmpeg-static')),
        SPEECH_MODEL_DIR: path.join(ROOT, 'models'),
        SPEECH_SERVER_HOST: '127.0.0.1',
        SPEECH_SERVER_PORT: '8791',
        // Two of the box's four cores, so the API keeps the rest.
        SPEECH_THREADS: '2',
      },
      merge_logs: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      max_restarts: 10,
      min_uptime: '10s',
      restart_delay: 4000,
    },
  ],
};

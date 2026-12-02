// Loads .env first; under PM2 the file wins over stale copies (see load-env).
import './utils/load-env';
import logger from './utils/logger';
import {loadAndValidateRuntimeConfig} from './utils/runtime-config';
import {startGrowthAnalytics} from './services/growth-analytics';

async function bootstrap(): Promise<void> {
  try {
    loadAndValidateRuntimeConfig(process.env);
    const [databaseModule, redisModule, queuesModule, mailModule] =
      await Promise.all([
        import('./module/database/connection'),
        import('./services/redis'),
        import('./services/queues'),
        import('./module/mail'),
      ]);

    // Connect to database
    await databaseModule.connectMongodb();
    await redisModule.default.connect();
    await queuesModule.initializeScheduler();
    // GPT-Live calls survive a restart only when OpenAI is the voice default;
    // otherwise nothing is loaded. A failure here never stops the API booting.
    try {
      const {VOICE_PROVIDER_DEFAULT} = await import('./utils/config');
      if (VOICE_PROVIDER_DEFAULT === 'openai') {
        const {reattachOpenLiveSessions} = await import(
          './module/api/ai/voice/openai-session'
        );
        await reattachOpenLiveSessions();
      }
    } catch (error) {
      logger.error({err: error}, 'voice.openai.reattach_failed');
    }

    // Route modules create Redis-backed rate limiters during import. Import the
    // application only after Redis is ready so those stores never receive
    // commands through a closed client.
    const appModule = await import('./app');

    mailModule.transport.verify((error, success) => {
      if (error)
        logger.error(error, 'SMTP transport verification failed at startup');
      else logger.info(success, 'SMTP transport verified successfully');
    });

    process.on('uncaughtException', error => {
      logger.error(error, 'Uncaught Exception');
      process.exit(1); // eslint-disable-line n/no-process-exit
    });

    process.on('unhandledRejection', reason => {
      logger.error(reason, 'Unhandled rejection');
    });

    const stopGrowthAnalytics = startGrowthAnalytics();
    let shuttingDown = false;
    const shutdown = async () => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info('Application shutting down...');
      await stopGrowthAnalytics();
      process.exit(0); // eslint-disable-line n/no-process-exit
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);

    // Create and start server
    const app = appModule.createServer();
    appModule.startServer(app);
  } catch (error) {
    logger.fatal(error, 'Failed to start server');
    process.exit(1); // eslint-disable-line n/no-process-exit
  }
}

void bootstrap();

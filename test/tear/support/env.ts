// Safe environment for tear model tests. Import this before anything that
// reaches src/utils/config.
//
// src/utils/load-env loads api/.env, which holds production credentials
// (database, SMTP, third-party keys). Model tests must never see them: point
// the loader at a file that does not exist, and give mail a closed local port
// so any send fails at once instead of reaching a real inbox.
process.env.DOTENV_CONFIG_PATH = '/nonexistent/tear-model-tests.env';
process.env.NODE_ENV = 'test';
process.env.REDIS_URL = '';
process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-characters';
process.env.MAIL_HOST = '127.0.0.1';
process.env.MAIL_PORT = '9';
process.env.MAIL_USER = 'tear';
process.env.MAIL_PASSWORD = 'tear';
process.env.STAGING_AUTO_PRO = 'false';
process.env.BACKEND_URL = 'http://localhost:5000';
process.env.FRONTEND_URL = 'http://localhost:5173';

export {};

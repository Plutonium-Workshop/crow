'use strict';

const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

module.exports = {
  ROOT,
  PUBLIC_DIR: path.join(ROOT, 'public'),
  PREFIX: '/p/',
  RUNTIME_PREFIX: '/__crow/',
  PORT: Number(process.env.PORT) || 3001,
  // Bind to loopback by default. This is a local tool: do not expose it to the public internet.
  HOST: process.env.HOST || '127.0.0.1',
  MAX_TEXT_BYTES: 32 * 1024 * 1024,
  MAX_BODY_BYTES: 64 * 1024 * 1024,
  FETCH_TIMEOUT_MS: Number(process.env.CROW_TIMEOUT_MS) || 30000,
  SESSION_TTL_MS: 24 * 60 * 60 * 1000,
  MAX_SESSIONS: 5000,
  SESSION_COOKIE: 'crow_sid',
};

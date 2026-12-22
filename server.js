'use strict';
const fs = require('fs');
const path = require('path');
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile) && typeof process.loadEnvFile === 'function') {
  try { process.loadEnvFile(envFile); } catch { /* malformed .env: fall back to real env */ }
}
const { createApp, APP_NAME } = require('./src/app');
const port = Number(process.env.PORT || 3000);

async function main() {
  const { app, db, ready } = createApp();
  await ready; // schema init (Postgres on Neon / SQLite locally) before listening
  app.listen(port, () => console.log(`${APP_NAME} running on http://localhost:${port} (db: ${db.type})`));
}

main().catch(err => {
  console.error('Failed to start:', String(err.message || err).replace(/postgres(ql)?:\/\/\S+/gi, '[redacted]'));
  process.exit(1);
});

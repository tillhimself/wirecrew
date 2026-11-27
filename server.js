'use strict';
const { createApp, APP_VERSION } = require('./src/app');

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '0.0.0.0';
const app = createApp();
app.locals.ready.then(() => {
  const server = app.listen(port, host, () => {
    console.log(`WIRECREW by Picasso Lighting v${APP_VERSION} - listening on http://${host}:${port}`);
  });
  const shutdown = () => {
    server.close(async () => { await app.locals.close(); process.exit(0); });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}).catch((e) => { console.error(e); process.exit(1); });

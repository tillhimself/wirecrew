'use strict';
// Vercel serverless entry point: every /api/* request is handled by the WIRECREW Express app.
// Static files (public/) are served by Vercel's CDN.
const { createApp } = require('../src/app');

module.exports = createApp();

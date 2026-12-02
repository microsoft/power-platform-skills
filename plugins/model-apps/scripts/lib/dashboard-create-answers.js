'use strict';
// The answer rules of a managed attempt's send observer and of a dashboard create receipt (lib/managed-feature-contract.js
// createAttemptSendObserver, which re-exports them): which answers say the service did not carry a request out, which
// request is a receipt's own create and which answer acknowledges it. The rules are plain functions of a request and its
// answer (engine/managed/dashboard-create-answers.js); this file binds them to what the Node route reads bodies and URLs
// with, exactly as before: Node's SHA-256, a Buffer as the only body read as bytes (a plain Uint8Array is not decoded), and
// the WHATWG URL parser for an absolute URL.

const crypto = require('node:crypto');
const { createDashboardCreateAnswers } = require('../../engine/managed/dashboard-create-answers.js');

// A plain, writable exports object, as before: a recorder that wraps a module's exported functions cannot wrap a frozen one.
module.exports = { ...createDashboardCreateAnswers({
  sha256Hex: (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
  isBytes: (value) => Buffer.isBuffer(value),
  bytesText: (bytes) => bytes.toString('utf8'),
  absolutePathname: (url) => new URL(url).pathname,
}) };

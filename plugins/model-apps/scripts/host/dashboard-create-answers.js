'use strict';
// The answer rules of a managed attempt's send observer and of a dashboard create receipt (host/managed-feature-contract.js
// createAttemptSendObserver, which re-exports them): which answers say the service did not carry a request out, which
// request is a receipt's own create and which answer acknowledges it. The rules are plain functions of a request and its
// answer (engine/managed/dashboard-create-answers.js, which also decides which bodies are bytes: any Uint8Array, a Buffer
// included); this file binds them to Node's SHA-256, Node's UTF-8 decoding and the WHATWG URL parser for an absolute URL.

const crypto = require('node:crypto');
const { createDashboardCreateAnswers } = require('../../engine/managed/dashboard-create-answers.js');

const {
  notStartedAnswer, dataverseErrorCode, receiptOwns, createAnswered, receiptRefused, plainGuid, headerOf, jsonObjectOf, canonicalOperationPath,
} = createDashboardCreateAnswers({
  sha256Hex: (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
  // A Buffer view over the same memory: a plain Uint8Array has no utf8 toString of its own, and nothing is copied.
  bytesText: (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8'),
  absolutePathname: (url) => new URL(url).pathname,
});

// A plain, writable exports object, as before: a recorder that wraps a module's exported functions cannot wrap a frozen one. Each
// name is written out, so an ES-module importer finds every one (old-path-esm-exports.test.js).
module.exports = { notStartedAnswer, dataverseErrorCode, receiptOwns, createAnswered, receiptRefused, plainGuid, headerOf, jsonObjectOf, canonicalOperationPath };
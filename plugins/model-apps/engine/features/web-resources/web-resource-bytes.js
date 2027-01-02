'use strict';
// The bytes a build sends for a spec web resource, and the hash a content is known by: in the managed bindings of a declared web resource
// (web-resource-reconcile.js) and in this workspace's record of the web resources its builds wrote (own-web-resource.js).
const { sha256 } = require('../../support/hash.js');
const { decodeBase64 } = require('../../support/base64.js');
const { encodeUtf8 } = require('../../support/utf8.js');
const { bytesView } = require('../../support/bytes.js');

/** The bytes the SDK sends for `options` (webResourceOpts output). */
function wantedBytes(options) {
  return options.contentBase64 !== undefined ? decodeBase64(String(options.contentBase64)) : encodeUtf8(String(options.content == null ? '' : options.content));
}

const BASE64_CODES = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', (c) => c.charCodeAt(0));
const PAD = 0x3d;

/**
 * The hash a content is known by: SHA-256 over the padded base64 TEXT of its bytes, as sha256(buffer.toString('base64')) answered
 * before this module left Node. Managed bindings already on disk hold hashes made that way (intentSha256, publishedSha256), so the
 * hash keeps its definition. The text is never built as a string: its ASCII codes are written straight into a byte array and that
 * is hashed, which is the same message. A 16 MiB resource has 22 MiB of base64; as a string that is a heap object (and the engine's
 * encodeBase64 builds it as a rope that the hash's character reads flatten into a second one), where Buffer#toString answered an
 * external string that cost the heap nothing. A byte array also lives outside the heap, so the hash needs the heap it needed.
 * @param {Uint8Array} bytes
 * @returns {string} lower-case hex
 */
function bytesSha(bytes) {
  const { view, length } = bytesView(bytes, 'the content');
  const text = new Uint8Array(Math.ceil(length / 3) * 4);
  let n = 0;
  let i = 0;
  for (; i + 2 < length; i += 3) {
    const v = (view[i] << 16) | (view[i + 1] << 8) | view[i + 2];
    text[n++] = BASE64_CODES[v >> 18];
    text[n++] = BASE64_CODES[(v >> 12) & 63];
    text[n++] = BASE64_CODES[(v >> 6) & 63];
    text[n++] = BASE64_CODES[v & 63];
  }
  if (length - i === 1) {
    const v = view[i] << 16;
    text[n++] = BASE64_CODES[v >> 18];
    text[n++] = BASE64_CODES[(v >> 12) & 63];
    text[n++] = PAD;
    text[n++] = PAD;
  } else if (length - i === 2) {
    const v = (view[i] << 16) | (view[i + 1] << 8);
    text[n++] = BASE64_CODES[v >> 18];
    text[n++] = BASE64_CODES[(v >> 12) & 63];
    text[n++] = BASE64_CODES[(v >> 6) & 63];
    text[n++] = PAD;
  }
  return sha256(text);
}

/** The hash of what `options` (webResourceOpts output) would be deployed as. */
const contentHashOf = (options) => bytesSha(wantedBytes(options));

module.exports = { wantedBytes, bytesSha, contentHashOf };

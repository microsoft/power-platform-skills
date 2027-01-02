'use strict';
// A self-signed TLS certificate for a loopback test server, made in JavaScript and written to the test's own temp folder.
//
// The repository ships no certificate and the test machines do not all have openssl on PATH, so the certificate is built
// here: an X.509 v3 certificate (RFC 5280) encoded by hand in DER, for the names 127.0.0.1 and localhost (and any DNS names a test adds), valid for one day,
// signed with a fresh P-256 key that never leaves the test process and its temp folder. It is trusted only by a client that
// is handed it as its `ca`; a client that is not refuses the handshake (Node reports DEPTH_ZERO_SELF_SIGNED_CERT), which is
// exactly the failed handshake a test wants to contrast with a good one.
// See https://www.rfc-editor.org/rfc/rfc5280#section-4.1 for the structure and https://www.itu.int/rec/T-REC-X.690 for DER.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./temp-dirs.js');

// DER: a tag byte, the length (short form under 128, else 0x80 | the count of length bytes, then the length big-endian), and
// the content.
function der(tag, content) {
  const length = content.length;
  let head;
  if (length < 0x80) head = Buffer.from([tag, length]);
  else {
    const bytes = [];
    for (let n = length; n > 0; n >>= 8) bytes.unshift(n & 0xff);
    head = Buffer.from([tag, 0x80 | bytes.length, ...bytes]);
  }
  return Buffer.concat([head, content]);
}
const sequence = (...items) => der(0x30, Buffer.concat(items));
const set = (...items) => der(0x31, Buffer.concat(items));
const oid = (hex) => Buffer.from(hex, 'hex');
const utf8 = (text) => der(0x0c, Buffer.from(text, 'utf8'));
// UTCTime is YYMMDDHHMMSSZ (good until 2049, which a one-day certificate never reaches).
const utcTime = (date) => der(0x17, Buffer.from(`${date.toISOString().slice(2, 19).replace(/[-T:]/g, '')}Z`, 'ascii'));

const ECDSA_WITH_SHA256 = sequence(oid('06082a8648ce3d040302'));
const COMMON_NAME = oid('0603550403');
const SUBJECT_ALT_NAME = oid('0603551d11');
const BASIC_CONSTRAINTS = oid('0603551d13');

/**
 * @param {{ dnsNames?: string[] }} [options] more DNS names the certificate is for, beside 127.0.0.1 and localhost: a test that sends
 *   to a service's own host name and routes the connection to a loopback server (scripts/tests/hosts/process-socket.test.js)
 * @returns {{ key: string, cert: string, dir: string }} PEM texts, also written to `dir` as key.pem and cert.pem
 */
function makeTestCertificate({ dnsNames = [] } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const name = sequence(set(sequence(COMMON_NAME, utf8('localhost'))));
  const now = Date.now();
  // A positive serial in minimal DER: the top bit clear (no sign padding needed) and the top byte non-zero (no padding allowed).
  const serial = crypto.randomBytes(8);
  serial[0] = (serial[0] & 0x7f) | 0x40;
  // GeneralNames: [7] iPAddress 127.0.0.1 and [2] dNSName localhost (and each added name), so a client connecting to any verifies.
  const altNames = sequence(der(0x87, Buffer.from([127, 0, 0, 1])), ...['localhost', ...dnsNames].map((n) => der(0x82, Buffer.from(n, 'ascii'))));
  const extensions = der(0xa3, sequence(
    sequence(BASIC_CONSTRAINTS, der(0x04, sequence(der(0x01, Buffer.from([0xff]))))),
    sequence(SUBJECT_ALT_NAME, der(0x04, altNames)),
  ));
  const tbs = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    ECDSA_WITH_SHA256,
    name,
    sequence(utcTime(new Date(now - 3_600_000)), utcTime(new Date(now + 86_400_000))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    extensions,
  );
  const signature = crypto.sign('sha256', tbs, privateKey);
  const certificate = sequence(tbs, ECDSA_WITH_SHA256, der(0x03, Buffer.concat([Buffer.from([0]), signature])));
  const cert = `-----BEGIN CERTIFICATE-----\n${certificate.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  const key = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const dir = makeTempDir('ports-tls-');
  fs.writeFileSync(path.join(dir, 'key.pem'), key);
  fs.writeFileSync(path.join(dir, 'cert.pem'), cert);
  return { key, cert, dir };
}

module.exports = { makeTestCertificate };

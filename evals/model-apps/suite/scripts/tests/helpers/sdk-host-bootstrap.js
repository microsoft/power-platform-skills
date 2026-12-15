'use strict';
// The documented minimal host bootstrap for the vendored SDK core, and a hash check of the core before anything
// evaluates it. Shared by the split test (scripts/tests/vendor-sdk-split.test.js) and the engine's strict SDK check
// (engine/tests/strict-sdk.test.js), so both host the core the same way.

const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const nodeCrypto = require('node:crypto');

const VENDOR = path.resolve(PLUGIN_ROOT, 'scripts', 'vendor');
const CORE = path.join(VENDOR, 'cds-maker-sdk.v2.core.cjs');
const PROVENANCE = path.join(VENDOR, 'cds-maker-sdk.provenance.json');

// A scheduler the test owns, for the bootstrap's timers: no native timer is ever made, so nothing the SDK schedules fires
// between a test's assertions or outlives the test. Handles are integers, as an embedded engine's bridge hands back; a fired or
// cleared handle is forgotten. `advance(ms)` fires what falls due, in order of due time then of scheduling; `dispose()`
// forgets everything still pending and answers how many there were.
function createManualScheduler() {
  let next = 1;
  let now = 0;
  const pending = new Map(); // handle → { at, fn, args }
  return {
    setTimeout(fn, ms, ...args) {
      const id = next++;
      pending.set(id, { at: now + Math.max(0, Number(ms) || 0), fn, args });
      return id;
    },
    clearTimeout(id) { pending.delete(id); },
    pending: () => [...pending].map(([id, t]) => ({ id, at: t.at })),
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...pending].filter(([, t]) => t.at <= until).sort((x, y) => x[1].at - y[1].at || x[0] - y[0])[0];
        if (!due) break;
        pending.delete(due[0]);
        now = due[1].at;
        due[1].fn(...due[1].args);
      }
      now = until;
    },
    dispose() { const left = pending.size; pending.clear(); return left; },
  };
}

// The host bootstrap, written from the SDK's hosting notes and nothing else: its three LOAD obligations (`window`,
// `process`, `setTimeout`) and what it says to install before use (timers that hand back integer handles, as an embedded
// engine's bridge does, Web Crypto, `URL`). V8 itself supplies `console` and the ECMAScript built-ins; there is no
// `require` beyond the CommonJS wiring the bare-context helper gives the one loaded file, which refuses every request.
// `scheduler` (createManualScheduler) replaces Node's timers; without one, the timers are Node's, and a handle is forgotten
// once its timer fires (the map would otherwise keep every fired timer for the life of the context).
function hostBootstrap({ scheduler = null } = {}) {
  let next = 1;
  const timers = new Map();
  const window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    location: { href: 'https://host.local/', origin: 'https://host.local', search: '', pathname: '/' },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    navigator: { language: 'en-US', userAgent: 'bare-host' },
  };
  const nativeTimers = {
    setTimeout: (fn, ms, ...args) => {
      const id = next++;
      timers.set(id, setTimeout(() => { timers.delete(id); fn(...args); }, ms));
      return id;
    },
    clearTimeout: (id) => { clearTimeout(timers.get(id)); timers.delete(id); },
  };
  return {
    window,
    navigator: window.navigator,
    process: { env: {} },
    setTimeout: scheduler ? (fn, ms, ...args) => scheduler.setTimeout(fn, ms, ...args) : nativeTimers.setTimeout,
    clearTimeout: scheduler ? (id) => scheduler.clearTimeout(id) : nativeTimers.clearTimeout,
    crypto: {
      randomUUID: () => nodeCrypto.randomUUID(),
      getRandomValues: (array) => { const bytes = nodeCrypto.randomBytes(array.length); for (let i = 0; i < array.length; i += 1) array[i] = bytes[i]; return array; },
    },
    URL,
    URLSearchParams,
  };
}

// cds-maker-sdk.provenance.json hashes each vendored file with CRLF folded to LF, so a Windows checkout (core.autocrlf) and a Linux
// one record the same value.
function provenanceRecord(file) {
  const normalised = Buffer.from(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), 'utf8');
  return { sha256: nodeCrypto.createHash('sha256').update(normalised).digest('hex'), bytes: normalised.length };
}

// Read the core and refuse it unless it is byte-for-byte the file cds-maker-sdk.provenance.json pins. Returns the text that was
// hashed, so the caller evaluates exactly the bytes that were checked (not a second read of the file).
// `core` and `provenance` are overridable only so a test can show a tampered copy is refused.
function readVerifiedCore({ core = CORE, provenance = PROVENANCE } = {}) {
  const pinned = JSON.parse(fs.readFileSync(provenance, 'utf8')).files['cds-maker-sdk.v2.core.cjs'];
  const text = fs.readFileSync(core, 'utf8').replace(/\r\n/g, '\n');
  const bytes = Buffer.from(text, 'utf8');
  const actual = { sha256: nodeCrypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
  if (!pinned || actual.sha256 !== pinned.sha256 || actual.bytes !== pinned.bytes) {
    throw new Error(`the vendored SDK core does not match cds-maker-sdk.provenance.json: pinned ${JSON.stringify(pinned)}, found ${JSON.stringify(actual)}`);
  }
  return text;
}

module.exports = { CORE, VENDOR, PROVENANCE, hostBootstrap, createManualScheduler, provenanceRecord, readVerifiedCore };

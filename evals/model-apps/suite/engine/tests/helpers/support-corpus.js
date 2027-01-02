'use strict';
// The inputs every engine/support/ test checks against Node: the committed corpus (fixtures/support/corpus.json) and a
// seeded pseudo-random stream, so a failure names an input that can be replayed. Node answers the expected side in each
// test; nothing here is used by the helpers themselves.

const fs = require('node:fs');
const path = require('node:path');
const { loadBare } = require('./bare-vm.js');

const CORPUS = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'support', 'corpus.json'), 'utf8'));

// mulberry32: a 32-bit seeded stream (the same one scripts/tests/engine-core/engine-pages-primitives.test.js uses). Math.random is not
// used so the inputs are the same on every run and every machine.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (next, n) => Math.floor(next() * n);

function randomBytes(next, length) {
  return Uint8Array.from({ length }, () => int(next, 256));
}

// Bytes that mostly form, or nearly form, UTF-8 sequences: leads, continuations and ASCII in equal measure, so invalid
// sequences are common but not the whole sample.
function nearUtf8Bytes(next, length) {
  return Uint8Array.from({ length }, () => {
    const r = next();
    if (r < 0.34) return int(next, 0x80);
    if (r < 0.67) return 0x80 + int(next, 0x40);
    return 0xc0 + int(next, 0x40);
  });
}

// Text with ASCII, two- and three-byte characters, astral pairs and lone surrogates of both halves.
function randomText(next, length) {
  const units = [];
  while (units.length < length) {
    const r = next();
    if (r < 0.4) units.push(0x20 + int(next, 0x5f));
    else if (r < 0.6) units.push(0x80 + int(next, 0x780));
    else if (r < 0.75) units.push(0x800 + int(next, 0xd000));
    else if (r < 0.9) {
      const cp = 0x10000 + int(next, 0x100000);
      units.push(0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 0x3ff));
    } else units.push(0xd800 + int(next, 0x800));
  }
  return String.fromCharCode(...units.slice(0, length));
}

/** The corpus byte strings as Uint8Arrays. */
const corpusBytes = () => CORPUS.bytes.map((b) => Uint8Array.from(b));

/** The hash inputs: every padding-boundary length, as pseudo-random bytes and as ASCII text of that length. */
function hashInputs(seed) {
  const next = seeded(seed);
  const out = [];
  for (const length of CORPUS.hashLengths) {
    out.push(randomBytes(next, length));
    out.push('x'.repeat(length));
  }
  for (const text of CORPUS.texts) out.push(text);
  for (let i = 0; i < CORPUS.randomCount; i += 1) out.push(i % 2 ? randomBytes(next, int(next, 300)) : randomText(next, int(next, 150)));
  return out;
}

/** Loads engine/support/<name>.js into a bare V8 context (no Node global) and returns its exports. */
function bareSupport(name) {
  const { exports, context } = loadBare({ module: `support/${name}.js` });
  return { module: exports.module, context };
}

module.exports = { CORPUS, seeded, int, randomBytes, nearUtf8Bytes, randomText, corpusBytes, hashInputs, bareSupport };

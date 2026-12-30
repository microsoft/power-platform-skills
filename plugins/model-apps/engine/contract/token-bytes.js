'use strict';
// Bytes with a token's needles masked, for the redaction rule of host/output-redaction.js: the needles as UTF-8, read literally (bytes
// are not a text a formatter made), with the text rule's failure tables and its reading of an escape cut at the edge of a write
// (contract/output-redaction.js). Nothing of Node: the masked copy is a plain Uint8Array, which the Node binding hands back as a Buffer.
const { MIN_TOKEN_PART_LENGTH } = require('../support/token-scrub.js');
const { encodeUtf8 } = require('../support/utf8.js');
const { borders, endsAtStart } = require('./output-redaction.js');
const { unfinishedEscape } = require('./token-spellings.js');

// Whether `haystack` holds the run `run` somewhere - Buffer#indexOf(run) >= 0. A Uint8Array's own indexOf looks for one ELEMENT equal
// to its argument, so it would never find a run: hence this. Both are a needle's length at most (a token's), so the plain search is enough.
function holds(haystack, run) {
  outer: for (let at = 0; at + run.length <= haystack.length; at += 1) {
    for (let i = 0; i < run.length; i += 1) if (haystack[at + i] !== run[i]) continue outer;
    return true;
  }
  return false;
}

// What stands in the place of each byte of a token in bytes: one byte for one, so that bytes keep their length - a test runner's frames say how many bytes follow them.
const MASK_BYTE = 0x2a;

// The needles of `prepared` as the bytes they are written as (UTF-8): every one of them, read literally - bytes are not a text a formatter made, so no fold and no escape is read in them. Made the first time bytes are read.
function bytesOf(prepared) {
  if (prepared.bytes !== null) return prepared.bytes;
  const needles = prepared.every.map((needle) => encodeUtf8(needle));
  const firstBytes = new Uint8Array(256);
  const inNeedles = new Uint8Array(256);
  for (const needle of needles) {
    firstBytes[needle[0]] = 1;
    for (const byte of needle) inNeedles[byte] = 1;
  }
  prepared.bytes = {
    needles,
    tables: needles.map((needle) => borders(needle.length, (i) => needle[i])),
    reversed: needles.map((needle) => borders(needle.length, (i) => needle[needle.length - 1 - i])),
    firstBytes,
    inNeedles,
    states: new Int32Array(needles.length),
  };
  return prepared.bytes;
}

// `bytes` with every needle in them - and, with `edges`, a run of MIN_TOKEN_PART_LENGTH bytes or more at their end that begins a needle and at their start that ends one - masked, in a COPY: the bytes given are the
// caller's (a frame it may write again, a pooled buffer); a plain Uint8Array here, which the Node binding hands back as a Buffer. The very bytes when nothing is found. One pass, every needle in lockstep as Knuth-Morris-Pratt does it, the start read for at most each needle's length.
// `again`: the start of a write, read a second way (token-spellings.js finishEscape).
function maskWith(prepared, bytes, edges, from = 0, again = null) {
  const spans = needleSpans(prepared, bytes, edges, from);
  if (again !== null) {
    const found = needleSpans(prepared, bytes, edges, again.at);
    for (let i = 0; i < found.length; i += 2) if (found[i + 1] > again.keep) spans.push(Math.max(found[i], again.keep), found[i + 1]);
  }
  if (spans.length === 0) return bytes;
  const copy = new Uint8Array(bytes);
  for (let i = 0; i < spans.length; i += 2) copy.fill(MASK_BYTE, spans[i], spans[i + 1]);
  return copy;
}

// Where maskWith finds the needles: begin and end of each, one after the other.
function needleSpans(prepared, bytes, edges, from) {
  const { needles, tables, reversed, firstBytes, inNeedles, states } = bytesOf(prepared);
  const to = edges ? unfinishedEscape((i) => bytes[i], from, bytes.length) : bytes.length;
  states.fill(0);
  const spans = [];
  let matching = false;
  for (let i = from; i < to; i += 1) {
    const unit = bytes[i];
    if (!matching && firstBytes[unit] === 0) continue;
    matching = false;
    for (let n = 0; n < needles.length; n += 1) {
      const needle = needles[n];
      let state = states[n];
      while (state > 0 && needle[state] !== unit) state = tables[n][state - 1];
      if (needle[state] === unit) state += 1;
      if (state === needle.length) {
        spans.push(i + 1 - state, i + 1);
        state = tables[n][state - 1];
      }
      states[n] = state;
      if (state > 0) matching = true;
    }
  }
  if (edges) {
    // The start: an end of a needle of MIN_TOKEN_PART_LENGTH bytes or more begins with bytes that stand somewhere in that needle - each of them a byte some needle holds - so only a needle that holds the first ones
    // is matched. The start and the end are those of the write less an escape cut at either of them (see unfinishedEscape).
    let first = to - from >= MIN_TOKEN_PART_LENGTH ? bytes.subarray(from, from + MIN_TOKEN_PART_LENGTH) : null;
    for (let i = 0; first !== null && i < MIN_TOKEN_PART_LENGTH; i += 1) if (inNeedles[bytes[from + i]] === 0) first = null;
    for (let n = 0; n < needles.length; n += 1) {
      const needle = needles[n];
      if (states[n] >= MIN_TOKEN_PART_LENGTH) spans.push(to - states[n], to);
      if (first === null || !holds(needle, first)) continue;
      const length = endsAtStart(needle.length, (i) => needle[i], reversed[n], Math.min(to - from, needle.length), (i) => bytes[from + i]);
      if (length >= MIN_TOKEN_PART_LENGTH) spans.push(from, from + length);
    }
  }
  return spans;
}

module.exports = { maskWith };

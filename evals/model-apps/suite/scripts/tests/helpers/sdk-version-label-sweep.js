'use strict';
// The reader of the SDK version-label sweep (sdk-version-label-sweep.test.js holds the exceptions and the tests). One matcher reads
// every tracked path name and every tracked file's raw bytes - binary, vendored and generated files alike, in any extension -, and
// every occurrence it finds must be admitted by an exception bound to its file, rule, line number, line text and count.
//
// What is a label:
//   - text rules, matched anywhere, every occurrence counted: the versioned core file name, the build's retired switch, the
//     versioned banner, and the identity's runtime label key;
//   - a name: every run of word characters, `$`, dots, @ and dashes, joined by '/' or '\' (an identifier - `$` is an identifier
//     character, as a bundler writes it -, a module specifier with or without an extension, a path written with either separator,
//     a word in a comment or a string), whose words put a version (v1, v2, ...) beside an SDK word. Words split at case changes, at
//     the end of an acronym and before a trailing version, so an acronym run into a version (SDK, V2 written as one) is sdk + v2, and
//     a camel-case name (retired, V1, Identity written as one) is retired + v1 + identity. Prose keeps its words apart ("the retired
//     v1 SDK bundle" is five names, none with both), so it is not a name.
// The bytes are read as latin1 - one character per byte, so a NUL, an invalid UTF-8 sequence or a binary run hides nothing that
// follows it - and nothing is parsed or decoded: an escaped spelling (`\u0076`) or a string computed at run time ('sdk' + 'V2') is
// not read. The sweep catches labels written into the repository by mistake or by an upstream build, not a label disguised on
// purpose. ASSUMPTION: the JavaScript built-ins this reader uses are unmodified.
// This file spells every label through `v()` and LABEL, so it holds none of what it sweeps for.

const v = (n) => `v${n}`;
const LABEL = ['sdk', 'Runtime'].join('');

const TEXT_RULES = [
  [/cds-maker-sdk\.v\d+/g, 'file', 'a versioned SDK file name'],
  [new RegExp(`--${v(2)}\\b`, 'g'), 'switch', `the vendor build's retired --${v(2)} switch`],
  [/SDK \(v\d+\)/g, 'banner', 'a versioned SDK banner'],
  [new RegExp(LABEL, 'g'), 'label', 'the compiler identity\'s runtime label'],
];
const SDK_WORDS = new Set(['sdk', 'bundle', 'core', 'runtime', 'compiler', 'identity', 'retired']);
const NAME_TEXT = /[\w$@.-]+(?:[\\/][\w$@.-]+)*/g;
const sdkWord = (w) => SDK_WORDS.has(w) || w.endsWith('sdk');

/** A name's words, lower case: SDK and V2 written as one -> sdk v2; retired, V1 and Identity written as one -> retired v1 identity; v2 and core written as one -> v2 core. */
function words(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase())
    .flatMap((w) => {
      // A version run into an SDK word with no case change (SDK then V2, core then v1, each written as one) is split off; any other word is kept whole, so the
      // `KV1` inside a token's base64 is not a version.
      const trailing = /^([a-z]+?)(v\d+)$/.exec(w);
      if (trailing && sdkWord(trailing[1])) return [trailing[1], trailing[2]];
      const leading = /^(v\d+)([a-z]+)$/.exec(w);
      return leading && sdkWord(leading[2]) ? [leading[1], leading[2]] : [w];
    });
}
// Where in a name each versioned SDK part starts. A name is read part by part, between its path separators and dots, so a member
// access (`M.identity.uuidV5`) is three names and a path whose file name joins sdk and v1 by a dash has one versioned part. A part that is only a
// version (`name.v2.ext`) is read with the parts beside it in the same file name.
function versionedParts(name) {
  const at = [];
  const parts = [...name.matchAll(/[^\\/.]+/g)];
  for (let i = 0; i < parts.length; i += 1) {
    const w = words(parts[i][0]);
    if (w.some((x) => /^v\d+$/.test(x)) && w.some(sdkWord)) at.push(parts[i].index);
    else if (/^v\d+$/i.test(parts[i][0])) {
      const dotted = (j) => parts[j] && name[Math.max(parts[i].index, parts[j].index) - 1] === '.' && words(parts[j][0]).some(sdkWord);
      if (dotted(i - 1)) at.push(parts[i - 1].index);
      else if (dotted(i + 1)) at.push(parts[i].index);
    }
  }
  return [...new Set(at)];
}

/** The labels in a piece of text, by the text rules and the name rule: `[{ rule, what, text, offset }]`. */
function labelsIn(text) {
  const out = [];
  const ruled = [];
  for (const [rule, kind, what] of TEXT_RULES) {
    for (const m of text.matchAll(rule)) { ruled.push([m.index, m.index + m[0].length]); out.push({ rule: kind, what, text: m[0], offset: m.index }); }
  }
  for (const m of text.matchAll(NAME_TEXT)) {
    for (const part of versionedParts(m[0])) {
      const offset = m.index + part;
      // A part a text rule already found (the versioned core file name) is one finding, not two.
      if (!ruled.some(([from, to]) => from <= offset && offset < to)) out.push({ rule: 'name', what: `the name ${m[0]}`, text: m[0], offset });
    }
  }
  return out;
}

/**
 * Every finding in one tracked file: `{ rule, what, line, text }`. `bytes` is the file's raw bytes (a Buffer). The path is read as a
 * name like any other (`line` 0, `text` the path); the bytes are read as latin1, and a finding's `line` is its 1-based line number
 * and `text` that whole line, less the line feed and one carriage return before it (a CRLF checkout reads as the LF one).
 */
function sweepFile(file, bytes) {
  const out = labelsIn(file).map((label) => ({ rule: label.rule === 'name' ? 'path' : label.rule, what: `${label.what}, in the path`, line: 0, text: file }));
  const text = bytes.toString('latin1');
  const found = labelsIn(text);
  if (!found.length) return out;
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  for (const label of found) {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= label.offset) lo = mid; else hi = mid - 1; }
    const end = text.indexOf('\n', starts[lo]);
    const line = text.slice(starts[lo], end < 0 ? text.length : end).replace(/\r$/, '');
    out.push({ rule: label.rule, what: label.what, line: lo + 1, text: line });
  }
  return out;
}

const sha256 = (bytes) => require('node:crypto').createHash('sha256').update(bytes).digest('hex');

/**
 * The findings in `files` (`[file, bytes]`; bytes null for a tracked file missing on disk) that no exception admits, and each
 * exception whose count is not what it says. An exception `{ file, rule, line, text | textSha256, count, why }`
 * admits the occurrences of its rule on exactly that line of exactly that file, when the line is exactly its text (or, for a long
 * recorded line, hashes to `textSha256`), and exactly `count` of them: one more or one fewer fails, so a line duplicated, moved to
 * another place or edited is reported, both as a finding no exception admits and as an exception that finds fewer than its count.
 * The line number is the reviewed place: a file's digest may decide whether an exception is granted at all (the caller's choice),
 * but never stands in for the line. A file missing on disk is a failure, never a skipped file. With `complete` (the sweep is the whole repository), an exception whose file is not swept is
 * reported too: a file renamed or deleted leaves its exception stale. Without it (a sweep of some files), only exceptions of a
 * swept file are checked.
 */
function sweep(files, exceptions, { complete = false } = {}) {
  const found = [];
  const missing = [];
  const bytesOf = new Map();
  for (const [file, bytes] of files) {
    if (bytes === null) { missing.push(`${file}: tracked, but missing on disk`); continue; }
    bytesOf.set(file, bytes);
    for (const finding of sweepFile(file, bytes)) found.push({ file, ...finding, by: null });
  }
  const counts = [];
  for (const entry of exceptions) {
    const where = `${entry.file}:${entry.line} ${entry.rule}`;
    if (!bytesOf.has(entry.file)) {
      if (complete || files.some(([file]) => file === entry.file)) counts.push(`${where}: the file is not in the sweep, ${entry.count} listed (${entry.why})`);
      continue;
    }
    const mine = found.filter((f) => f.by === null && f.file === entry.file && f.rule === entry.rule && f.line === entry.line
      && ('textSha256' in entry ? sha256(Buffer.from(f.text, 'latin1')) === entry.textSha256 : f.text === entry.text));
    mine.forEach((f) => { f.by = entry; });
    if (mine.length !== entry.count) counts.push(`${where}: ${mine.length} found, ${entry.count} listed (${entry.why})`);
  }
  const findings = [...missing, ...found.filter((f) => f.by === null).map((f) => `${f.file}:${f.line}: ${f.what}: ${f.text.trim().slice(0, 200)}`)];
  return { findings, counts };
}

module.exports = { LABEL, v, words, labelsIn, sweepFile, sweep };

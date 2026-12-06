'use strict';
// Conformance cases for the writer's `files.readText` (engine/ports/writer.js WRITER_PORTS.files), for any host: the text of a file
// read whole and synchronously, as the web resource content reads a spec's `contentPath` (engine/features/web-resources/
// web-resource-content.js) — what the library binding read with fs.readFileSync(file, 'utf8') before.
//
//   registerWriterFilesConformance(label, async () => ({ files, put(name, bytes), folder(), missing() }), testFn = node:test)
//     put(name, bytes) writes those bytes to a fresh file and answers its path; folder() answers a folder that is there; missing() a path
//     that is not there. `testFn` is the test runner to register with (the state ports' contract hands its own).
//
// This is THE description of `readText`, for the writer's files and the state modules' files alike (helpers/state-ports-contract.js
// runs it over every state files port): one, so the hosts cannot drift. The text is Node's fs.readFileSync(file, 'utf8'), whose decode
// follows the WHATWG UTF-8 decoder (https://encoding.spec.whatwg.org/#utf-8-decoder): a leading byte order mark is KEPT as U+FEFF,
// line ends are kept as written (CRLF stays CRLF), NUL and characters beyond the BMP are kept, an empty file is '', and each maximal
// ill-formed subpart becomes one U+FFFD — never a refusal. A file that is not there fails coded ENOENT and a folder coded EISDIR, the
// codes callers branch on, with Node's own messages, which a caller may report. Any other failure of the read (EACCES, EBUSY, …) is
// the host's error, thrown as it is, its code kept — never answered as a text; a host with no such failure (the memory one) has none
// to show.

const test = require('node:test');
const assert = require('node:assert/strict');

const bytes = (...parts) => Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));

function registerWriterFilesConformance(label, makeFixture, testFn = test) {
  const run = (name, body) => testFn(`${label}: files.readText: ${name}`, async () => body(await makeFixture()));

  run('reads a file\'s text whole, synchronously: its byte order mark and its line ends kept', async ({ files, put }) => {
    // "\uFEFFa\r\nb\n\0" then "é€😀" in UTF-8.
    const file = put('kept.js', bytes([0xef, 0xbb, 0xbf], 'a\r\nb\n\0', [0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80]));
    const text = files.readText(file);
    assert.equal(typeof text, 'string');
    assert.equal(text, '\uFEFFa\r\nb\n\0\u00e9\u20ac\u{1F600}');
    assert.equal(files.readText(put('empty.js', bytes())), '');
  });

  run('bytes that are not UTF-8 are replaced, one U+FFFD for each maximal ill-formed subpart, never refused', async ({ files, put }) => {
    // 0xC3 0x28: a lead byte cut short; 0xF0 0x9F 0x98: a 4-byte form cut short (one subpart); 0xFF: never a UTF-8 byte; 0xED 0xA0 0x80:
    // a surrogate (three subparts); 0xC0 0xAF: an overlong form (two); a trailing lone lead byte.
    const file = put('broken.js', bytes('a', [0xc3, 0x28], 'b', [0xf0, 0x9f, 0x98], 'c', [0xff], 'd', [0xed, 0xa0, 0x80], 'e', [0xc0, 0xaf], 'f', [0xe2]));
    assert.equal(files.readText(file), 'a\uFFFD(b\uFFFDc\uFFFDd\uFFFD\uFFFD\uFFFDe\uFFFD\uFFFDf\uFFFD');
  });

  run('a file that is not there fails as Node\'s read does: ENOENT, naming the path it opened', async ({ files, missing }) => {
    const file = missing();
    assert.throws(() => files.readText(file), (e) => e.code === 'ENOENT' && e.message === `ENOENT: no such file or directory, open '${file}'`);
  });

  run('a folder fails as Node\'s read does: EISDIR', async ({ files, folder }) => {
    assert.throws(() => files.readText(folder()), (e) => e.code === 'EISDIR' && e.message === 'EISDIR: illegal operation on a directory, read');
  });
}

module.exports = { registerWriterFilesConformance };

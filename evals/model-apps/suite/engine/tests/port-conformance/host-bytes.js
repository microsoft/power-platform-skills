'use strict';
// Conformance cases for the `hostBytes` port (engine/ports/host-bytes.js), for any host. The host says which values are its bytes,
// so the fixture hands in how to make them:
//
//   registerHostBytesConformance(label, () => ({ port, bytesOf, others }))
//     bytesOf(numbers)  the host's bytes of those byte values (a Buffer on Node, a Uint8Array for the engine's own port)
//     others            values the host does NOT hold as its bytes, beyond the ones every host shares (on Node a plain Uint8Array)

const test = require('node:test');
const assert = require('node:assert/strict');

// Byte values and the text Buffer#toString('utf8') reads them as — the WHATWG UTF-8 decoder's replacement: each maximal ill-formed
// subpart one U+FFFD, a leading byte order mark kept. See: https://encoding.spec.whatwg.org/#utf-8-decoder
const CASES = [
  ['empty', [], ''],
  ['ASCII', [0x7b, 0x7d], '{}'],
  ['a two-byte character', [0xc3, 0xa9], '\u00e9'],
  ['a four-byte character', [0xf0, 0x9f, 0x98, 0x80], '\u{1f600}'],
  ['a byte order mark is kept', [0xef, 0xbb, 0xbf, 0x61], '\ufeffa'],
  ['an invalid byte', [0x7b, 0xff, 0x7d], '{\ufffd}'],
  ['a lone continuation byte and a truncated sequence', [0x80, 0x61, 0xe2, 0x82], '\ufffda\ufffd'],
  ['an overlong encoding', [0xc0, 0xaf, 0x61], '\ufffd\ufffda'],
  ['an encoded surrogate', [0xed, 0xa0, 0x80, 0x61], '\ufffd\ufffd\ufffda'],
  ['past U+10FFFF', [0xf4, 0x90, 0x80, 0x80], '\ufffd\ufffd\ufffd\ufffd'],
];

const NOT_BYTES = [
  ['undefined', undefined], ['null', null], ['text', '{}'], ['a number', 5], ['an object', { length: 2, 0: 0x7b, 1: 0x7d }], ['an array', [0x7b, 0x7d]],
  ['an ArrayBuffer', new Uint8Array([0x7b]).buffer], ['a DataView', new DataView(new ArrayBuffer(1))], ['a Uint16Array', new Uint16Array([0x7b])],
];

function registerHostBytesConformance(label, makeFixture) {
  const run = (name, body) => test(`${label}: hostBytes: ${name}`, () => body(makeFixture()));

  run('the port is a frozen object of three methods, text, owns and adopt', ({ port }) => {
    assert.ok(Object.isFrozen(port));
    assert.deepEqual(Object.keys(port), ['text', 'owns', 'adopt']);
    for (const key of ['text', 'owns', 'adopt']) assert.equal(typeof port[key], 'function', key);
  });

  run('the host\'s bytes are read as UTF-8, each malformed subpart replaced and a byte order mark kept', ({ port, bytesOf }) => {
    for (const [name, numbers, expected] of CASES) assert.equal(port.text(bytesOf(numbers)), expected, name);
    const whole = bytesOf([0x78, 0x7b, 0x7d, 0x78]);
    assert.equal(port.text(whole.subarray(1, 3)), '{}', 'a view over part of the host\'s bytes reads that part only');
  });

  run('a value that is not the host\'s bytes is undefined, never thrown', ({ port, others }) => {
    for (const [name, value] of [...NOT_BYTES, ...others]) assert.equal(port.text(value), undefined, name);
  });

  run('owns says the host\'s bytes are its own, and nothing else, never throwing', ({ port, bytesOf, others }) => {
    assert.equal(port.owns(bytesOf([0x7b, 0x7d])), true);
    assert.equal(port.owns(bytesOf([0x78, 0x7b, 0x7d]).subarray(1)), true, 'a view over part of the host\'s bytes');
    for (const [name, value] of [...NOT_BYTES, ...others]) assert.equal(port.owns(value), false, name);
  });

  run('adopt answers the engine\'s bytes as the host\'s own, over the same memory and exactly those bytes', ({ port }) => {
    const memory = new Uint8Array([0x78, 0x7b, 0x7d, 0x78]);
    const bytes = new Uint8Array(memory.buffer, 1, 2);
    const adopted = port.adopt(bytes);
    assert.equal(port.owns(adopted), true);
    assert.equal(port.text(adopted), '{}');
    memory[1] = 0x5b;
    assert.equal(port.text(adopted), '[}', 'not a copy: a write to the memory is seen');
  });
}

module.exports = { registerHostBytesConformance };

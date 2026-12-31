'use strict'; // @test area=features layer=unit kind=behaviour
// The app-header guard moved into the engine (engine/transport/app-header-writes.js), where there is no Buffer and no URL global:
// it reads a body of bytes with the engine's UTF-8 decoder and an address with the host's `url` port. This pins that the two
// readings answer exactly what the Node ones did — `Buffer#toString('utf8')` and `new URL(text, base).pathname` — over corpora
// that reach their edges (ill-formed and truncated UTF-8, a byte order mark, subviews; dot segments, backslashes, escapes,
// addresses no parser reads), so every request the guard judged before is judged the same now.

const test = require('node:test');
const assert = require('node:assert/strict');
const { pathOfAddress, bodyTextOf } = require('../../../../../../plugins/model-apps/engine/transport/app-header-writes.js');
const { parseUrlFacts } = require('../../../../../../plugins/model-apps/scripts/host/contract-host.js');

// ---- the readings the guard made before it moved (lib/app-header-text.js at the commit before the move) --------------------
const decodeEscapes = (text) => text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
  try {
    return decodeURIComponent(run);
  } catch {
    return run;
  }
});
const RESOLVE_AGAINST = 'https://service-root.invalid/api/data/v9.0/';
function literalPathOf(address) {
  try {
    return decodeEscapes(String(address).split(/[?#]/, 1)[0]);
  } catch {
    return undefined;
  }
}
function oldPathOf(address) {
  let text;
  try {
    text = String(address);
  } catch {
    return undefined;
  }
  try {
    return decodeEscapes(new URL(text, RESOLVE_AGAINST).pathname);
  } catch {
    return literalPathOf(text);
  }
}
function oldBodyText(body) {
  try {
    if (typeof body === 'string') return body;
    if (body === undefined || body === null) return undefined;
    if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString('utf8');
    const json = JSON.stringify(body);
    return typeof json === 'string' ? json : undefined;
  } catch {
    return undefined;
  }
}

// A small deterministic generator, so the random part of a corpus is the same on every run.
function generator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state;
  };
}

test('a body of bytes reads as the same text Buffer#toString(\'utf8\') read', () => {
  const bom = [0xef, 0xbb, 0xbf];
  const json = [...Buffer.from('{"name":{"1033":"a"}}', 'utf8')];
  const named = [
    [], json, [...bom, ...json], [...bom], [...bom, ...bom, ...json],
    [0x80], [0xff], [0xc0, 0xaf], [0xc1, 0xbf], [0xe0, 0x80, 0x80], [0xe0, 0x9f, 0xbf], [0xed, 0xa0, 0x80], [0xed, 0xbf, 0xbf],
    [0xf0, 0x8f, 0xbf, 0xbf], [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80, 0x80, 0x80], [0xf0, 0x9f, 0x98], [0xe2, 0x82], [0xc3],
    [0x7b, 0xe2, 0x82, 0x22, 0x7d], [0xf0, 0x9f, 0x98, 0x80], [0xef, 0xbb], [0xef, 0xbb, 0xbf, 0xef], [0x00, 0x22, 0x00],
  ];
  const corpus = named.map((bytes) => Uint8Array.from(bytes));
  // Subviews: the bytes the view shows, not its whole buffer.
  const wide = Uint8Array.from([0xff, ...bom, ...json, 0xc0]);
  corpus.push(wide.subarray(1, wide.length - 1), wide.subarray(4), wide.subarray(0, 0), Buffer.from(wide.buffer, 2, 5));
  // A Buffer is a Uint8Array too, and a Uint8Array subclass is read as its bytes.
  corpus.push(Buffer.from([...bom, 0x41]), new (class Bytes extends Uint8Array {})([0xe2, 0x82, 0xac]));
  // A view whose buffer was transferred away (detached) holds no bytes.
  const moved = new ArrayBuffer(4);
  const detached = new Uint8Array(moved);
  structuredClone(moved, { transfer: [moved] });
  corpus.push(detached);
  const next = generator(0x5eed);
  for (let i = 0; i < 3000; i += 1) {
    const length = next() % 12;
    const bytes = new Uint8Array(length);
    // Mostly the bytes that start, continue or break a sequence, so the generator reaches the decoder's edges.
    const pool = [0x22, 0x41, 0x7b, 0x7d, 0x80, 0x9f, 0xa0, 0xbf, 0xc2, 0xdf, 0xe0, 0xed, 0xef, 0xf0, 0xf4, 0xf5, 0xbb, 0xff];
    for (let j = 0; j < length; j += 1) bytes[j] = next() % 4 === 0 ? next() % 256 : pool[next() % pool.length];
    corpus.push(bytes);
  }
  for (const bytes of corpus) {
    assert.equal(bodyTextOf(bytes), oldBodyText(bytes), `bytes ${bytes.byteLength ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('hex') : '(none)'}`);
  }
});

test('a body that is not bytes reads as it did: text as it is, anything else as its JSON, nothing for what cannot be sent', () => {
  const cyclic = {};
  cyclic.self = cyclic;
  const throwing = { toJSON() { throw new Error('no'); } };
  const corpus = ['', '{"name":1}', undefined, null, 0, false, { name: ['a'] }, [1, 2], cyclic, throwing, () => {}, Symbol('s'),
    new Uint16Array([0x41, 0x42]), new DataView(new ArrayBuffer(2)), new ArrayBuffer(3), 10n];
  for (const body of corpus) assert.deepEqual(bodyTextOf(body), oldBodyText(body), String(typeof body));
});

test('an address reads as the same path new URL(address, the service root) read, and as written where it read none', () => {
  const addresses = [
    'https://contoso.crm.dynamics.com/api/data/v9.0/appmodules(1)', 'https://contoso.crm.dynamics.com/api/data/v9.0/appmodules(1)?$select=name#x',
    'appmodules(1)', '/api/data/v9.0/appmodules(1)', '%61ppmodules(1)', 'app%6Dodules(1)/', '$batch', '/api/data/v9.0/$batch/.',
    '$batch/x/..', '$batch/%2e', '$batch/%2E%2E', 'x/../appmodules(1)', 'a\\b\\appmodules(1)', 'https://h\\api\\data\\v9.0\\$batch',
    '$1', '$1/', '$12?x', '//other.example/appmodules(1)', 'http://[bad', 'https://h:99999/appmodules(1)', 'https://:@/', ':::',
    '', ' ', '\tappmodules(1)\n', 'javascript:alert(1)', 'data:text/plain,appmodules(1)', 'file:///c:/appmodules(1)',
    'mailto:x@example.invalid', 'https://h/%C0%AF', 'https://h/%E2%82%AC/appmodules(%E2%82%AC)', '%', '%zz', '%%61',
    'https://h/a b/appmodules(1)', 'https://xn--nxasmq6b.example/appmodules(1)', 'https://h/\u00e9/appmodules(1)',
    'https://h/a/./b/../appmodules(1)', 'https://h/a/%2e/appmodules(1)', 'https://h?x', 'https://h#x', '?x', '#x',
    'HTTPS://H/API/DATA/V9.0/APPMODULES(1)', 'ws://h/appmodules(1)', 'blob:https://h/1',
    0, 12.5, null, undefined, true, { toString() { return 'appmodules(2)'; } }, { toString() { throw new Error('no'); } },
    Object.create(null), ['appmodules(1)'],
  ];
  const next = generator(0xa11);
  const pieces = ['/', '.', '..', '%2e', '%2E', '\\', '?', '#', '%', 'a', 'appmodules(1)', '$batch', ':', '@', 'https:', '//', ' ', '%41'];
  for (let i = 0; i < 2000; i += 1) {
    let text = '';
    const length = next() % 7;
    for (let j = 0; j < length; j += 1) text += pieces[next() % pieces.length];
    addresses.push(text, `https://h/${text}`);
  }
  for (const address of addresses) {
    let label;
    try { label = JSON.stringify(String(address)); } catch { label = '<unprintable>'; }
    assert.equal(pathOfAddress(address, parseUrlFacts), oldPathOf(address), label);
  }
});

test('a parse that fails by throwing, rather than answering null, is read as one that failed', () => {
  const throwing = () => { throw new Error('port broke'); };
  assert.equal(pathOfAddress('https://h/a/../appmodules(1)?x', throwing), 'https://h/a/../appmodules(1)');
  assert.equal(pathOfAddress('https://h/a/../appmodules(1)?x', () => null), 'https://h/a/../appmodules(1)');
});

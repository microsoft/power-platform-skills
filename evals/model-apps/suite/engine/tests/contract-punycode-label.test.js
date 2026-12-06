'use strict'; // @test area=support layer=recorded kind=golden
// engine/contract/punycode-label.js: the RFC 3492 decoder the engine uses to judge an ACE (`xn--`) host label itself, because
// conformant WHATWG parsers disagree on a label that does not decode (the facts corpus's unsettled inputs). Held to the RFC's own
// sample strings, to Node's IDNA on every IDN host of the facts corpus, and to the labels the engine refuses.
// See: https://www.rfc-editor.org/rfc/rfc3492#section-7.1

const test = require('node:test');
const assert = require('node:assert/strict');
const { domainToUnicode } = require('node:url');
const CORPUS = require('../../../../../plugins/model-apps/engine/support/url-facts.corpus.json');
const { loadBare } = require('./helpers/bare-vm.js');
const { decodePunycode, aceLabelsDecode } = require('../../../../../plugins/model-apps/engine/contract/punycode-label.js');

// RFC 3492 section 7.1 sample strings: the encoded form and the code points it decodes to.
const RFC_SAMPLES = [
  ['egbpdaj6bu4bxfgehfvwxn', [0x0644, 0x064A, 0x0647, 0x0645, 0x0627, 0x0628, 0x062A, 0x0643, 0x0644, 0x0645, 0x0648, 0x0634, 0x0639, 0x0631, 0x0628, 0x064A, 0x061F]],
  ['ihqwcrb4cv8a8dqg056pqjye', [0x4ED6, 0x4EEC, 0x4E3A, 0x4EC0, 0x4E48, 0x4E0D, 0x8BF4, 0x4E2D, 0x6587]],
  ['Proprostnemluvesky-uyb24dma41a', [0x0050, 0x0072, 0x006F, 0x010D, 0x0070, 0x0072, 0x006F, 0x0073, 0x0074, 0x011B, 0x006E, 0x0065, 0x006D, 0x006C, 0x0075, 0x0076, 0x00ED, 0x010D, 0x0065, 0x0073, 0x006B, 0x0079]],
  ['b1abfaaepdrnnbgefbadotcwatmq2g4l', [0x043F, 0x043E, 0x0447, 0x0435, 0x043C, 0x0443, 0x0436, 0x0435, 0x043E, 0x043D, 0x0438, 0x043D, 0x0435, 0x0433, 0x043E, 0x0432, 0x043E, 0x0440, 0x044F, 0x0442, 0x043F, 0x043E, 0x0440, 0x0443, 0x0441, 0x0441, 0x043A, 0x0438]],
  ['3B-ww4c5e180e575a65lsy2b', [0x0033, 0x5E74, 0x0042, 0x7D44, 0x91D1, 0x516B, 0x5148, 0x751F]],
  ['-> $1.00 <--', [0x002D, 0x003E, 0x0020, 0x0024, 0x0031, 0x002E, 0x0030, 0x0030, 0x0020, 0x003C, 0x002D]],
];

test('decodePunycode decodes every RFC 3492 sample string, in Node and in a bare V8 context', () => {
  const bare = loadBare({ module: 'contract/punycode-label.js' }).exports.module;
  for (const [encoded, points] of RFC_SAMPLES) {
    assert.equal(decodePunycode(encoded), String.fromCodePoint(...points), encoded);
    assert.equal(bare.decodePunycode(encoded), String.fromCodePoint(...points), encoded);
  }
});

test('decodePunycode refuses what does not decode', () => {
  for (const bad of ['é', 'a!', 'zz', '-', '-abc', '99999999999', 'bcher-kv', 'bcher-kvé']) assert.equal(decodePunycode(bad), null, bad);
  assert.equal(decodePunycode(''), '');
  assert.equal(decodePunycode(42), null);
});

test('every IDN host of the facts corpus has labels that decode, to what Node\'s IDNA reads', () => {
  const hosts = new Set();
  for (const c of CORPUS.cases) if (c.facts && /(^|\.)xn--/i.test(c.facts.hostname)) hosts.add(c.facts.hostname);
  assert.ok(hosts.size >= 4, `${hosts.size} IDN hosts`);
  for (const host of [...hosts, 'xn--nxasmq6b.example']) {
    assert.equal(aceLabelsDecode(host), true, host);
    const decoded = host.split('.').map((label) => (label.startsWith('xn--') ? decodePunycode(label.slice(4)) : label)).join('.');
    assert.equal(decoded, domainToUnicode(host), host);
  }
});

test('an ACE label that does not decode, decodes to nothing, to ASCII only or to a control character is refused', () => {
  const refused = [
    'xn--', 'xn--.example', 'xn--a.example', 'XN--A.example', 'xn--abc-.example', 'xn--zz.example', 'xn--bcher-kva.xn--.example',
    // U+009F, U+FFFF, U+FDD0 and a lone U+D800: a control, two noncharacters and a surrogate, which IDNA disallows.
    'xn--5a.example', 'xn--1n7c.example', 'xn--266c.example', 'xn--ib9b.example',
    `xn--${'a'.repeat(60)}.example`,
  ];
  for (const host of refused) assert.equal(aceLabelsDecode(host), false, host);
  for (const host of ['example.org', 'xn--bcher-kva.example', 'a.xn--ls8h.example', '127.0.0.1', '[::1]', '', 'xn-a.example']) {
    assert.equal(aceLabelsDecode(host), true, host);
  }
  assert.equal(aceLabelsDecode(undefined), false);
});

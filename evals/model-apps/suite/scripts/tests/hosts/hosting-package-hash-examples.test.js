'use strict'; // @test area=hosts layer=unit kind=pin
// The hashing examples a host and this engine share (.github/hosting-package/hash-examples.json). A digest that two languages compute
// binds an approval, so both must make the same text of the same value: RFC 8785, https://www.rfc-editor.org/rfc/rfc8785
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { PLUGIN_ROOT, REPO_ROOT } = require('../helpers/plugin-root.js');

const { canonicalJson } = require(path.join(PLUGIN_ROOT, 'engine', 'contract', 'canonical.js'));
const { sha256Hex } = require(path.join(PLUGIN_ROOT, 'engine', 'support', 'sha256.js'));
const EXAMPLES = require(path.join(REPO_ROOT, '.github', 'hosting-package', 'hash-examples.json'));

for (const { name, json, canonical, sha256 } of EXAMPLES.accept) {
  test(`hashed the same everywhere: ${name}`, () => {
    assert.equal(canonicalJson(JSON.parse(json)), canonical);
    // Node's own hash is the second opinion: the engine brings its own, because a hosted realm has none.
    assert.equal(crypto.createHash('sha256').update(canonical, 'utf8').digest('hex'), sha256);
    assert.equal(sha256Hex(canonical), sha256);
    assert.equal(canonicalJson(JSON.parse(canonical)), canonical, 'the canonical text is its own canonical text');
  });
}

test('no two examples of different values share a digest', () => {
  const digests = EXAMPLES.accept.map((e) => e.sha256);
  assert.equal(new Set(digests).size, digests.length);
});

// The examples to refuse are NOT RUN here: this engine makes no digest yet, so it has no reader that refuses one, and canonicalJson writes
// what it is given. The change that adds that reader runs it over them. Until then this holds each to the reason it states, so that a
// fixture that lost its fault (a mark written as six letters) is not handed to the other side.
const halves = (text) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
const everyValue = (v) => (v !== null && typeof v === 'object' ? Object.entries(v).flatMap(([name, member]) => [...(Array.isArray(v) ? [] : [name]), ...everyValue(member)]) : [v]);
const outside = (v) => typeof v === 'number' && !(Math.abs(v) <= Number.MAX_SAFE_INTEGER);
const FAULTS = {
  mark: (json) => json.charCodeAt(0) === 0xfeff && JSON.parse(json.slice(1)) !== undefined,
  syntax: (json) => { try { JSON.parse(json); return false; } catch { return json.charCodeAt(0) !== 0xfeff; } },
  // JSON.parse keeps the last of two: read back, the text is shorter by a member.
  duplicate: (json) => JSON.stringify(JSON.parse(json)).split(':').length < json.split(':').length,
  surrogate: (json) => everyValue(JSON.parse(json)).some((v) => typeof v === 'string' && halves(v)),
  range: (json) => everyValue(JSON.parse(json)).some((v) => outside(v) || v === 0),
};

test('each example to refuse has the fault it names, and no example to accept has one', () => {
  for (const { name, why, json } of EXAMPLES.refuse) assert.ok(FAULTS[why](json), name);
  assert.deepEqual([...new Set(EXAMPLES.refuse.map((e) => e.why))].sort(), Object.keys(FAULTS).sort());
  for (const { name, json } of EXAMPLES.accept) assert.ok(!everyValue(JSON.parse(json)).some((v) => outside(v) || (typeof v === 'string' && halves(v))), name);
});

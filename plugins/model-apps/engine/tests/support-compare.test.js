'use strict';
// engine/support/compare.js against the order JavaScript's own sort gives: compareOrdinal is UTF-16 code unit order, which is what
// Array.prototype.sort uses for strings with no comparator (ECMA-262 §23.1.3.30.2, IsLessThan on strings), and stableSort keeps equal
// items in their input order, as Array.prototype.sort has had to since ES2019. Neither may depend on a locale, so the test checks that
// localeCompare would have answered differently on the corpus.

const test = require('node:test');
const assert = require('node:assert/strict');
const { CORPUS, seeded, int, randomText, bareSupport } = require('./helpers/support-corpus.js');
const { compareOrdinal, stableSort } = require('../support/compare.js');

function strings(seed) {
  const next = seeded(seed);
  const out = [...CORPUS.texts, ...CORPUS.paths, 'a', 'B', 'b', 'A', 'ä', 'Z', 'z', '\uffff', '😀', '\ud83d', '\udc00', 'a\u0000', 'a', '10', '9', 'é', 'e\u0301'];
  for (let i = 0; i < 2000; i += 1) out.push(randomText(next, int(next, 6)));
  return out;
}

test('compareOrdinal is the order the default sort gives strings: UTF-16 code units, no locale', () => {
  const list = strings(701);
  assert.deepEqual(stableSort(list), [...list].sort());
  const next = seeded(702);
  for (let i = 0; i < 20000; i += 1) {
    const a = list[int(next, list.length)];
    const b = list[int(next, list.length)];
    const want = a < b ? -1 : a > b ? 1 : 0;
    assert.equal(compareOrdinal(a, b), want, `${JSON.stringify(a)} ${JSON.stringify(b)}`);
  }
  // Code unit order, not code point order: U+1F600 is written D83D DE00, which sorts before U+FFFF.
  assert.equal(compareOrdinal('😀', '\uffff'), -1);
  assert.equal(compareOrdinal('B', 'a'), -1);
  assert.equal('B'.localeCompare('a', 'en'), 1, 'a locale would order these the other way');
  assert.throws(() => compareOrdinal('a', 1), { code: 'SUPPORT_NOT_TEXT' });
});

test('stableSort keeps equal items in input order, returns a new array and leaves the input alone', () => {
  const next = seeded(703);
  for (let round = 0; round < 200; round += 1) {
    const items = Array.from({ length: int(next, 60) }, (_, i) => ({ key: String.fromCharCode(0x61 + int(next, 4)), i }));
    const before = items.slice();
    const byKey = (x, y) => compareOrdinal(x.key, y.key);
    const sorted = stableSort(items, byKey);
    assert.deepEqual(sorted, [...items].sort(byKey));
    for (let k = 1; k < sorted.length; k += 1) if (sorted[k - 1].key === sorted[k].key) assert.ok(sorted[k - 1].i < sorted[k].i);
    assert.deepEqual(items, before);
    assert.notEqual(sorted, items);
  }
  // A comparator that is not a function, or that answers something other than a number, is refused.
  assert.throws(() => stableSort(['a'], 'desc'), { code: 'SUPPORT_BAD_OPTION' });
  assert.throws(() => stableSort(['a', 'b'], () => '1'), { code: 'SUPPORT_BAD_OPTION' });
  assert.throws(() => stableSort('ab'), { code: 'SUPPORT_BAD_OPTION' });
  assert.throws(() => stableSort(['a', 1]), { code: 'SUPPORT_NOT_TEXT' });
});

test('the compare helpers run in a bare V8 context with no Node global', () => {
  const { module } = bareSupport('compare');
  assert.deepEqual(module.stableSort(['b', 'B', 'a', '😀', '\uffff']), ['B', 'a', 'b', '😀', '\uffff']);
});

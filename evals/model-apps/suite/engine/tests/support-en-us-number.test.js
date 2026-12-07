'use strict'; // @test area=support layer=unit kind=behaviour
// engine/support/en-us-number.js against the call it stands for, `n.toLocaleString('en-US')` — the call scripts/host/entity-provision.js
// made for the alternate key size message before the module moved into the engine. The table was recorded from that call; the sweep
// compares with it live, over integers past 2 ** 53, doubles from 1e-12 to 1e308, and decimals that end on a rounding tie. The module
// runs on bare V8 too, where no locale data exists.

const test = require('node:test');
const assert = require('node:assert/strict');
const { seeded, int, bareSupport } = require('./helpers/support-corpus.js');
const { enUsNumber } = require('../../../../../plugins/model-apps/engine/support/en-us-number.js');

const MAX = '179,769,313,486,231,570' + ',000'.repeat(97);
const RECORDED = [
  [0, '0'], [-0, '-0'], [1, '1'], [-1, '-1'], [5, '5'], [999, '999'], [1000, '1,000'], [-1000, '-1,000'], [1700, '1,700'],
  [1240, '1,240'], [1940, '1,940'], [18014398509482228, '18,014,398,509,482,228'], [2 ** 53, '9,007,199,254,740,992'],
  [2 ** 53 + 2, '9,007,199,254,740,994'], [-(2 ** 53), '-9,007,199,254,740,992'], [2 ** 70, '1,180,591,620,717,411,300,000'],
  [1e21, '1,000,000,000,000,000,000,000'], [2e21, '2,000,000,000,000,000,000,000'], [-2e21, '-2,000,000,000,000,000,000,000'],
  [1e23, '100,000,000,000,000,000,000,000'], [1.7976931348623157e308, MAX], [1e308, `100${',000'.repeat(102)}`],
  [Number.MAX_SAFE_INTEGER, '9,007,199,254,740,991'], [Number.MIN_VALUE, '0'], [2.5, '2.5'], [1.0005, '1.001'], [1.0015, '1.002'],
  [999.9995, '1,000'], [0.0005, '0.001'], [0.00049, '0'], [-0.0004, '-0'], [1e-7, '0'], [1e15 + 0.3, '1,000,000,000,000,000.2'],
  [123456.789, '123,456.789'], [-1234.5678, '-1,234.568'], [0.1 + 0.2, '0.3'], [Infinity, '∞'], [-Infinity, '-∞'], [NaN, 'NaN'],
];

test('a number is worded as en-US words it, over the recorded table', () => {
  for (const [n, words] of RECORDED) {
    assert.equal(n.toLocaleString('en-US'), words, `the table still holds what en-US says for ${n}`);
    assert.equal(enUsNumber(n), words, String(n));
  }
});

test('a number is worded as en-US words it, over a seeded sweep', () => {
  const next = seeded(0x6e756d);
  const samples = [];
  for (let i = 0; i < 4000; i += 1) {
    const sign = next() < 0.3 ? -1 : 1;
    samples.push(sign * int(next, 2 ** 53) * 2 ** int(next, 30));
    samples.push(sign * next() * 10 ** (int(next, 320) - 12));
    samples.push(sign * (int(next, 2e6) + 0.5) / 10 ** int(next, 7));
  }
  for (const n of samples) assert.equal(enUsNumber(n), n.toLocaleString('en-US'), String(n));
});

test('on bare V8, with no locale data, the words are the same', () => {
  const { module } = bareSupport('en-us-number');
  for (const [n, words] of RECORDED) assert.equal(module.enUsNumber(n), words, String(n));
});

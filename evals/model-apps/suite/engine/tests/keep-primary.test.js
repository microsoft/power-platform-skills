'use strict'; // @test area=build layer=unit kind=behaviour
// engine/support/keep-primary.js: a failure met while ending is kept on the run's error, or reported through the host's `report`
// port when the error cannot carry it. The port is required at entry (before the primary is touched or anything is reported), on
// Node and on the hosted realm alike, and the two reports a host has (the in-memory one and the Node binding's stderr) meet one
// contract.

const test = require('node:test');
const assert = require('node:assert/strict');
const { keepPrimary, memoryReport } = require('../../../../../plugins/model-apps/engine/support/keep-primary.js');
const node = require('../../../../../plugins/model-apps/scripts/host/keep-primary.js');
const { createHostedRealm } = require('./helpers/hosted-realm.js');

test('a missing report is refused by name before the primary is touched', () => {
  for (const report of [undefined, null, 'stderr', {}]) {
    const primary = new Error('stopped');
    assert.throws(() => keepPrimary(primary, 'settleFailure', new Error('could not end'), report), (e) => e instanceof TypeError && e.code === 'PORT_MISSING' && e.ports.join() === 'report');
    assert.equal(Object.prototype.hasOwnProperty.call(primary, 'settleFailure'), false, 'nothing was kept');
  }
});

// The report port's contract, held by both implementations: one line per failure that cannot be kept, handed exactly as made, in order,
// and nothing for a failure that is kept or that is the primary itself.
function reportConformance(name, make) {
  test(`report conformance: ${name}`, () => {
    const { report, lines } = make();
    const kept = new Error('stopped');
    assert.equal(keepPrimary(kept, 'settleFailure', new Error('could not end'), report), kept);
    assert.equal(keepPrimary(kept, 'settleFailure', kept, report), kept);
    assert.equal(keepPrimary(Object.freeze(new Error('frozen')), 'settleFailure', new Error('could not end'), report).message, 'frozen');
    assert.equal(keepPrimary('a string', 'disposeFailure', 'gone', report), 'a string');
    assert.equal(keepPrimary(kept, 'settleFailure', null, report), kept, 'already carrying one');
    assert.deepEqual(lines(), ['⚠ settleFailure: could not end\n', '⚠ disposeFailure: gone\n', '⚠ settleFailure: null\n']);
  });
}
reportConformance('memory', () => memoryReport());
reportConformance('Node stderr (scripts/host/keep-primary.js)', () => {
  const seen = [];
  return {
    report: (line) => {
      const write = process.stderr.write;
      process.stderr.write = (text) => { seen.push(text); return true; };
      try {
        return node.reportToStderr(line);
      } finally {
        process.stderr.write = write;
      }
    },
    lines: () => seen,
  };
});

test('the Node binding reports on stderr when no report is named', () => {
  const seen = [];
  const write = process.stderr.write;
  process.stderr.write = (text) => { seen.push(text); return true; };
  try {
    node.keepPrimary('a string', 'disposeFailure', new Error('gone'));
  } finally {
    process.stderr.write = write;
  }
  assert.deepEqual(seen, ['⚠ disposeFailure: gone\n']);
});

test('on the hosted realm: no report is a refusal, never a read of the host; a report receives the line', () => {
  const hosted = createHostedRealm({ entries: { keep: 'support/keep-primary.js' } });
  const { keep } = hosted.engine;
  let refusal;
  try {
    keep.keepPrimary('a string', 'settleFailure', 'gone');
  } catch (e) {
    refusal = { name: e.name, code: e.code, ports: [...e.ports] };
  }
  assert.deepEqual(refusal, { name: 'TypeError', code: 'PORT_MISSING', ports: ['report'] });
  const memory = keep.memoryReport();
  assert.equal(keep.keepPrimary('a string', 'settleFailure', 'gone', memory.report), 'a string');
  assert.deepEqual([...memory.lines()], ['⚠ settleFailure: gone\n']);
  assert.deepEqual(hosted.trespass(), []);
});

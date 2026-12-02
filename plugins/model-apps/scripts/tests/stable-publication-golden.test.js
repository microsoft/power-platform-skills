'use strict'; // @test area=build layer=recorded kind=golden
// The stable creates' publication side, pinned as recorded from the code before it moved into the engine: the managed table
// publisher (lib/managed-scope-publisher.js) routing a view's table, reading both layers, sending ONE PublishXml and confirming
// the debt; a PublishXml the service refused and the halt it makes (its finding, its cause, what `onHalt` is told) and the table
// refused again after it; a wiring with a part missing and a publisher without its store, refused before any work; the recovery
// of a view publish an earlier run lost (lib/view-publication-recovery.js) proved, unproved and unreadable, with every word it
// says and the halt the publisher then throws; the catalog intents of a spec's declared views and charts and the bound on the
// bytes one view or chart change may add to the binding store (lib/creates-stable-build.js), for keys with astral characters,
// lone surrogates and control characters (helpers/stable-publication-vectors.js). A changed answer can publish a table twice,
// put an unproved saved layer live or drop the approval a halt names, so the record is never regenerated to make this pass: a
// difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const GOLDEN = require('./fixtures/stable-publication-golden.json');
const V = require('../../engine/tests/helpers/stable-publication-vectors.js');

const plain = (v) => JSON.parse(JSON.stringify(v));

test('the managed table publisher routes, reads, sends one PublishXml, confirms, and halts exactly as recorded', async () => {
  assert.deepStrictEqual(plain(await V.publisherAnswers(require('../lib/managed-scope-publisher.js'))), GOLDEN.publisher);
});

test('the recovery of a lost view publish proves, refuses and words each outcome exactly as recorded', async () => {
  const answers = await V.recoveryAnswers({ ...require('../lib/managed-scope-publisher.js'), ...require('../lib/view-publication-recovery.js') });
  assert.deepStrictEqual(plain(answers), GOLDEN.recovery);
});

test('the catalog intents of the declared views and charts are the recorded ones', () => {
  assert.deepStrictEqual(V.intentAnswers(require('../lib/creates-stable-build.js')), GOLDEN.intents);
});

// The bound is module-private in the library file: it is read by compiling that file once more with one export appended.
function completionBytesProbe() {
  const file = path.join(__dirname, '..', 'lib', 'creates-stable-build.js');
  const m = new Module(file, module);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(`${fs.readFileSync(file, 'utf8')}\nmodule.exports.__probe = { completionBytesFor, FAMILY };`, file);
  return m.exports.__probe;
}

test('the completion bound of a view or chart change is the recorded number of bytes, astral, lone-surrogate and long keys included', () => {
  const { completionBytesFor, FAMILY } = completionBytesProbe();
  assert.deepStrictEqual({ view: FAMILY.view.mod.PARTS, chart: FAMILY.chart.mod.PARTS }, GOLDEN.parts);
  for (const c of GOLDEN.completionBytes) {
    assert.strictEqual(completionBytesFor(c.kind, c.key, c.table, c.app === '<undefined>' ? undefined : c.app, GOLDEN.parts[c.parts]), c.bytes, JSON.stringify(c.key).slice(0, 60));
  }
});

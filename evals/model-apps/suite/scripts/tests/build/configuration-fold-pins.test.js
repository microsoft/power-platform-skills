'use strict'; // @test area=build layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The configuration plan and create modules (host/configuration-artifacts.js, -create-plan.js, -create-bindings.js,
// -protected-sets.js, and the bindings -body-creates.js and -create-bridge.js), pinned at their old paths against answers recorded
// from the code before it moved into the engine (fixtures/configuration-fold-pins.json): the shape of every export, all the way into
// the tables, the hashes over awkward text, and every plan and apply of each kind (created, unchanged, updated, refused, adopted, the
// default create writer of the build runtime) against the real maker-SDK bundle and the strict in-memory org
// (helpers/configuration-fold-vectors.js): what each run decides, each request it sends in order with a hash of its body, the files it
// leaves, and that no bound value or connection reaches any of it. The faults at each write are pinned in
// configuration-fold-faults.test.js.
//
// CONFIGURATION_FOLD_PINS_RECORD=1 rewrites the fixture; only ever from the code the pins are meant to hold.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const V = require('../helpers/configuration-fold-vectors.js');

const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'configuration-fold-pins.json');
const RECORD = process.env.CONFIGURATION_FOLD_PINS_RECORD === '1';
const { libOrHost } = require('../helpers/lib-or-host.js');
const OLD_PATHS = ['configuration-artifacts', 'configuration-create-plan', 'configuration-create-bindings', 'configuration-protected-sets',
  'configuration-body-creates', 'configuration-create-bridge'];
const C = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
const answers = {};
let tmpRoot = null;
let restoreTimers = null;

test.before(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'configuration-fold-pins-'));
  restoreTimers = V.fastTimers();
});
test.after(() => {
  restoreTimers();
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  if (RECORD) fs.writeFileSync(FIXTURE, `${JSON.stringify(answers, null, 2)}\n`);
});

// Every section is compared on its own, so a failure names the section.
function pin(section, value) {
  answers[section] = value;
  if (RECORD) return;
  const recorded = JSON.parse(fs.readFileSync(FIXTURE, 'utf8').replace(/\r\n/g, '\n'));
  assert.deepEqual(value, recorded[section], section);
}

function constructible(fn) {
  try {
    Reflect.construct(String, [], fn);
    return true;
  } catch {
    return false;
  }
}

// What a value IS, all the way down: a caller that walks a table, reads a function's length or name, or constructs one finds what
// it found. Whether a collection is frozen is not part of it: the engine freezes what it exports.
function describe(v, depth = 0) {
  if (v === undefined) return { undefined: true };
  if (v === null || (typeof v !== 'object' && typeof v !== 'function')) return typeof v === 'bigint' ? { bigint: String(v) } : v;
  if (typeof v === 'function') {
    return { fn: v.name, length: v.length, kind: v.constructor.name, constructible: constructible(v), ownPrototype: Object.prototype.hasOwnProperty.call(v, 'prototype') };
  }
  if (depth > 8) return { deep: true };
  if (v instanceof RegExp) return { regexp: String(v) };
  if (v instanceof Set) return { set: [...v].map((x) => describe(x, depth + 1)) };
  if (v instanceof Map) return { map: [...v].map(([k, x]) => [describe(k, depth + 1), describe(x, depth + 1)]) };
  if (Array.isArray(v)) return { array: v.map((x) => describe(x, depth + 1)) };
  const proto = Object.getPrototypeOf(v);
  return { proto: proto === null ? null : proto === Object.prototype ? 'Object' : (proto.constructor && proto.constructor.name) || '?',
    keys: Object.fromEntries(Object.keys(v).map((k) => [k, describe(v[k], depth + 1)])) };
}

function shapeOf(mod) {
  return Object.keys(mod).map((name) => {
    const d = Object.getOwnPropertyDescriptor(mod, name);
    return { name, writable: d.writable, enumerable: d.enumerable, configurable: d.configurable, value: describe(d.value) };
  });
}

test('the old paths export the same names, in the same order, of the same kinds, lengths and tables', () => {
  pin('shapes', Object.fromEntries(OLD_PATHS.map((name) => [name, shapeOf(require(libOrHost(name)))])));
});

const settledSync = (fn) => {
  try {
    return { value: fn() };
  } catch (e) {
    return { threw: { message: String(e && e.message), code: e && e.code } };
  }
};

// Text a hash is taken over: non-ASCII, a character outside the basic plane, and a lone surrogate (a JSON string can hold one; the
// hash encodes it as UTF-8 does, as the replacement character).
const AWKWARD = ['plain', 'Ünïcödé', 'emoji \u{1F600}', 'lone \uD800 high', 'lone \uDC00 low', 'nul \u0000 byte', 'quote " back \\ slash'];

test('the hashes over awkward text answer the same', () => {
  const B = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js');
  const out = {};
  out.canonical = AWKWARD.map((s) => settledSync(() => C.canonicalConfigurationJson({ b: [s, 1, true, null], a: { z: s, y: -0.5 } })));
  out.canonicalRefused = [undefined, NaN, Infinity, { __proto__: null, constructor: 1 }, () => 1, 1n].map((v) => settledSync(() => C.canonicalConfigurationJson({ v })));
  out.records = AWKWARD.map((s) => {
    const spec = V.spec();
    spec.environmentVariables[2].description = s;
    spec.customApis[0].description = s;
    spec.duplicateDetectionRules[0].description = s;
    const id = (n) => `00000000-0000-0000-0000-00000000000${n}`;
    return settledSync(() => C.configurationManagedRecords({ managedBindings: [
      { kind: 'environmentVariable', key: 'contoso_ApiBase', id: id(1), origin: 'created', childIds: { value: id(2) } },
      { kind: 'customApi', key: 'contoso_Calc', id: id(3), origin: 'adopted', childIds: { 'request:a': id(4) }, adoptedChildIds: { 'response:r': id(5) } },
      { kind: 'duplicateRule', key: 'email', id: id(6), origin: 'found', childIds: { e: id(7) } },
    ] }, spec));
  });
  out.declarations = AWKWARD.map((s) => {
    const spec = V.spec();
    spec.environmentVariables[2].description = s;
    spec.customApis[0].displayName = s;
    return [
      settledSync(() => B.declarationSha256Of(spec, { kind: 'environmentVariable', key: 'contoso_ApiBase', solution: 'ContosoSol', rows: [] })),
      settledSync(() => B.declarationSha256Of(spec, { kind: 'customApi', key: 'contoso_Calc', solution: 'ContosoSol', rows: [], ruleState: undefined })),
    ];
  });
  pin('hashes', out);
});

for (const [name, run] of Object.entries(V.SCENARIOS)) {
  test(`the library route answers the same: ${name}`, async () => {
    const caseDir = fs.mkdtempSync(path.join(tmpRoot, 'case-'));
    const makeTemp = (prefix) => fs.mkdtempSync(path.join(caseDir, prefix));
    const norm = V.caseNormaliser([caseDir]);
    const { h, runs, dirs = [] } = await run({ C, makeTemp, norm });
    assert.deepEqual(h.org.unexpected, [], 'every request the case sends is one the org models');
    assert.deepEqual(V.leaks(runs, dirs), [], 'no bound value or connection reaches a record or a file');
    pin(`scenario:${name}`, runs);
  });
}

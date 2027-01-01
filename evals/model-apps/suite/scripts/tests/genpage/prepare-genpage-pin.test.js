'use strict'; // @test area=genpage layer=unit kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What preparing a page without deploying it answers (prepareGenpage), pinned from the code before its logic moved into the engine: the export
// surface (each export's kind, name and arity), the answer for each kind of input — a ready page, the vendored compiler and the engine's hash or a
// caller's own, every diagnostic the preparation reports, a compiler that cannot be loaded — and every refusal it throws (class, code, message,
// outcome). The answers are frozen all the way down, so that is pinned too. Nothing here names a folder or a platform: the answers hold hashes,
// codes, compiler messages and the vendored compiler's version only, so the golden is the same on every machine.
//
// The golden (fixtures/prepare-genpage-pin.json) is written with PREPARE_GENPAGE_PIN_RECORD=1; it is never re-recorded to make a change pass.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const prepareModule = require('../../../../../../plugins/model-apps/scripts/host/prepare-genpage.js');
const { loadVendoredTypeScript } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');
const { sha256Hex } = require('../../../../../../plugins/model-apps/engine/support/sha256.js');

const GOLDEN = path.join(SORTED_TESTS_DIR, 'fixtures', 'prepare-genpage-pin.json');
const RECORD = process.env.PREPARE_GENPAGE_PIN_RECORD === '1';
const COMPILER = path.join(PLUGIN_ROOT, 'scripts', 'host', 'typescript-compiler.js');

const PAGE = "import * as React from 'react';\nexport default function Page() { return <div>Hello</div>; }\n";
const TYPES = 'declare namespace RuntimeTypes { interface account { name: string } }\n';
const nested = (depth) => `export default function Page() { return ${'<div>'.repeat(depth)}x${'</div>'.repeat(depth)}; }\n`;

const CASES = {
  ready: [{ source: PAGE, name: 'Ready' }],
  everyField: [{ source: PAGE, name: 'Full', config: { dataSources: ['account', 'contact'], model: 'gpt' }, bindings: { connectorBindings: [{ a: 1 }], actionBindings: [] },
    navigation: { targetKeys: ['next'] }, runtimeTypes: TYPES }],
  bytesSource: [{ source: new TextEncoder().encode(PAGE) }],
  injectedCompiler: [{ source: PAGE, config: { dataSources: 'account' }, runtimeTypes: TYPES }, 'ts'],
  injectedCompilerFunction: [{ source: PAGE }, 'tsFunction'],
  injectedHash: [{ source: PAGE, navigation: [{ key: 'a' }] }, 'hash'],
  injectedBoth: [{ source: PAGE, bindings: { actionBindings: [{ name: 'x' }] } }, 'both'],
  nullDeps: [{ source: PAGE }, 'nullHash'],
  tablesWithoutTypes: [{ source: PAGE, config: { dataSources: ['account'] } }],
  configNotObject: [{ source: PAGE, config: 'account' }],
  configArray: [{ source: PAGE, config: ['account'] }],
  configExtraKey: [{ source: PAGE, config: { dataSources: ['account'], other: 1 } }],
  bindingsExtraKey: [{ source: PAGE, bindings: { connectorBindings: [], extra: true, more: 1 } }],
  bindingsNotJson: [{ source: PAGE, bindings: { connectorBindings: [{ at: new Date(0) }] } }],
  bindingsNotList: [{ source: PAGE, bindings: { connectorBindings: 'x' } }],
  sourceMissing: [{ name: 'none' }],
  sourceNumber: [{ source: 42 }],
  sourceBadUtf8: [{ source: new Uint8Array([0xff, 0xfe, 0x00]) }],
  navigationText: [{ source: PAGE, navigation: 'next' }],
  navigationNotJson: [{ source: PAGE, navigation: { at: () => 1 } }],
  runtimeTypesNotText: [{ source: PAGE, runtimeTypes: { account: 1 } }],
  runtimeTypesBroken: [{ source: PAGE, runtimeTypes: 'declare namespace RuntimeTypes { interface account { name: } \n' }],
  runtimeTypesNull: [{ source: PAGE, runtimeTypes: null, navigation: null, config: null, bindings: null }],
  parseError: [{ source: "export default function Page() { return <div>Hello</span>; }\n" }],
  structureProblem: [{ source: "import * as React from 'react';\nconst x = 1;\n" }],
  tooDeep: [{ source: nested(3000) }],
  refusedNull: [null],
  refusedArray: [[]],
  refusedText: ['page'],
  refusedUnknownKey: [{ source: PAGE, title: 'x', extra: 1 }],
  refusedHashNotFunction: [{ source: PAGE }, 'hashText'],
  refusedCompiler: [{ source: PAGE }, 'badCompiler'],
  depsNull: [{ source: PAGE }, 'null'],
  parseThrows: [{ source: PAGE, runtimeTypes: TYPES }, 'throwingParse'],
  parseOverflows: [{ source: PAGE }, 'overflowParse'],
};

function depsFor(kind, ts) {
  switch (kind) {
    case undefined: return undefined;
    case 'ts': return { typescript: ts };
    case 'tsFunction': return { typescript: () => ts };
    case 'hash': return { hash: (text) => sha256Hex(text) };
    case 'both': return { typescript: ts, hash: (text) => sha256Hex(text) };
    case 'nullHash': return { typescript: null, hash: null };
    case 'hashText': return { hash: 'sha256' };
    case 'badCompiler': return { typescript: { version: '5' } };
    case 'null': return null;
    case 'throwingParse': return { typescript: parseRaising(ts, () => new Error('parser broke')) };
    case 'overflowParse': return { typescript: parseRaising(ts, () => new RangeError('Maximum call stack size exceeded')) };
    default: throw new Error(`no deps kind ${kind}`);
  }
}

// The vendored compiler whose parse of the page and of the RuntimeTypes (the preparation's own parses, by their file names) throws; the structure gate's parses are untouched.
function parseRaising(ts, raise) {
  const spy = Object.create(ts);
  Object.defineProperty(spy, 'createSourceFile', { enumerable: true, value: (fileName, ...rest) => {
    if (fileName === 'page.tsx' || fileName === 'RuntimeTypes.d.ts') throw raise();
    return ts.createSourceFile(fileName, ...rest);
  } });
  return spy;
}

function frozenDeep(value) {
  if (!value || typeof value !== 'object') return true;
  return Object.isFrozen(value) && Object.values(value).every(frozenDeep);
}

function settle(fn) {
  try {
    const value = fn();
    return { value: JSON.parse(JSON.stringify(value)), frozen: frozenDeep(value) };
  } catch (error) {
    return { threw: { name: error && error.name, code: error && error.code, outcome: error && error.outcome, message: String(error && error.message), keys: Object.keys(error || {}).sort() } };
  }
}

function shapeOf(value) {
  if (typeof value !== 'function') return { type: typeof value, json: JSON.stringify(value) };
  let constructible = true;
  try { Reflect.construct(String, [], value); } catch { constructible = false; }
  return { type: 'function', name: value.name, length: value.length, constructible };
}

function capture() {
  const ts = loadVendoredTypeScript();
  const out = { exports: Object.fromEntries(Object.keys(prepareModule).sort().map((key) => [key, shapeOf(prepareModule[key])])), cases: {} };
  for (const [name, [input, kind]] of Object.entries(CASES)) {
    const deps = depsFor(kind, ts);
    out.cases[name] = settle(() => (deps === undefined ? prepareModule.prepareGenpage(input) : prepareModule.prepareGenpage(input, deps)));
  }
  // A vendored compiler that cannot be loaded: the preparation reports it and checks nothing with it. The loader is stood in for through
  // require's cache, at the path the preparation loads it from, and put back after.
  const resolved = require.resolve(COMPILER);
  const kept = require.cache[resolved];
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { loadVendoredTypeScript() { throw new Error('provenance check failed'); } } };
  try {
    out.cases.compilerUnavailable = settle(() => prepareModule.prepareGenpage({ source: PAGE, runtimeTypes: TYPES }));
  } finally {
    if (kept) require.cache[resolved] = kept; else delete require.cache[resolved];
  }
  return out;
}

test('prepareGenpage answers, refuses and exports exactly what it did before its logic moved into the engine', () => {
  const now = capture();
  if (RECORD) fs.writeFileSync(GOLDEN, `${JSON.stringify(now, null, 2)}\n`);
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  assert.deepEqual(now, golden);
  // The cases reach every branch they are named for: a guard against a case that silently answers like another.
  assert.equal(golden.cases.ready.value.ok, true);
  assert.equal(golden.cases.tooDeep.value.diagnostics[0].code, 'PAGE_NESTING_TOO_DEEP');
  assert.equal(golden.cases.compilerUnavailable.value.diagnostics[0].code, 'PAGE_COMPILER_UNAVAILABLE');
  assert.equal(golden.cases.refusedUnknownKey.threw.code, 'PREPARE_INPUT_INVALID');
  assert.equal(golden.cases.injectedCompiler.value.compiler.source, 'injected');
});

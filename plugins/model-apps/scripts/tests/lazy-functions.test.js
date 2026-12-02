'use strict'; // @test area=cli layer=unit kind=guard
// lib/lazy-functions.js hands an entry script forwarders to a heavy module's functions, loading the module at the first call. A name
// read through it is always a function, so a constant or a class taken that way would silently change type: this guard reads every
// such use (and every one-function `(...args) => require(...).name(...args)` forwarder) in the plugin's scripts and requires the
// module to check that each name is a plain function there. It also pins the forwarder: nothing loads before the first call, the
// call is a plain call with the caller's arguments and the export's own result or error.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { lazyFunctions } = require('../lib/lazy-functions.js');

const SCRIPTS = path.resolve(__dirname, '..');

function productFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'tests' && entry.name !== 'node_modules') out.push(...productFiles(full)); } else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

// The two shapes, e.g.
//   const { verifySpec, readerFor } = lazyFunctions(() => require('./lib/verify-spec.js'));
//   const makeGenpageSdk = (...args) => require('./lib/genpage-sdk.js').makeGenpageSdk(...args);
const GROUP = /const \{([^}]+)\} = lazyFunctions\(\(\) => require\('([^']+)'\)\)/g;
const SINGLE = /(?:const |, )(\w+) = \(\.\.\.args\) => require\('([^']+)'\)\.(\w+)\(\.\.\.args\)/g;

function uses() {
  const found = [];
  // The helper's own comment shows the shape with a placeholder module, so it is not a use.
  for (const file of productFiles(SCRIPTS).filter((f) => f !== require.resolve('../lib/lazy-functions.js'))) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(GROUP)) for (const name of m[1].split(',').map((s) => s.trim()).filter(Boolean)) found.push({ file, spec: m[2], name });
    for (const m of text.matchAll(SINGLE)) found.push({ file, spec: m[2], name: m[3] });
  }
  return found;
}

test('every name an entry takes lazily is a plain function of its module', () => {
  const found = uses();
  assert.ok(found.length >= 40, `the scan finds the entries' lazy names (${found.length})`);
  const wrong = [];
  for (const { file, spec, name } of found) {
    const value = require(path.resolve(path.dirname(file), spec))[name];
    const plain = typeof value === 'function' && !/^class\b/.test(Function.prototype.toString.call(value));
    if (!plain) wrong.push(`${path.relative(SCRIPTS, file)}: ${name} from ${spec} is ${typeof value === 'function' ? 'a class' : typeof value}`);
  }
  assert.deepEqual(wrong, []);
});

test('a forwarder loads nothing until its first call, then calls the export plainly with the same arguments, result and error', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-functions-'));
  try {
    const file = path.join(dir, 'probe.js');
    fs.writeFileSync(file, "'use strict'; globalThis.__lazyProbeLoads = (globalThis.__lazyProbeLoads || 0) + 1;\n"
      + 'module.exports = { add(a, b) { return [this, a + b]; }, fail() { throw Object.assign(new Error(\'probe\'), { code: \'PROBE\' }); } };\n');
    const { add, fail } = lazyFunctions(() => require(file));
    assert.equal(globalThis.__lazyProbeLoads, undefined, 'reading the names loads nothing');
    assert.equal(add.name, 'add');
    assert.deepEqual(add(2, 3), [undefined, 5], 'a plain call: no `this`, the export\'s own result');
    assert.equal(globalThis.__lazyProbeLoads, 1);
    assert.throws(() => fail(), { message: 'probe', code: 'PROBE' });
    assert.equal(globalThis.__lazyProbeLoads, 1, 'loaded once');
    assert.equal(lazyFunctions(() => require(file)).add === lazyFunctions(() => require(file)).add, false);
    const one = lazyFunctions(() => require(file));
    assert.equal(one.add, one.add, 'the same forwarder each time a name is read');
  } finally {
    delete globalThis.__lazyProbeLoads;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

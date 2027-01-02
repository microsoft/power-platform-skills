'use strict'; // @test area=architecture layer=root kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The vendored SDK's errors keep, in both plugins, the names the build this one replaced gave them: `name` and
// `constructor.name`, of every error class the core exports and of every link of the errors real SDK calls fail with
// (helpers/sdk-error-name-facts.js). The core is minified, so those names are the minifier's spellings; a rebuild that moved
// one (ConnectionError `D` -> `O`) would change what the plugins print, record and compare, even where nothing prints it, so
// the names are compared here as values - not through any output, record or digest they may also reach.
//
// fixtures/sdk-error-names.json was recorded from the replaced build's checkout, by the same helper. The vendor build keeps the
// spellings (scripts/_vendor-build/error-names.js) and refuses a build that cannot; this is the check on the shipped files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT, REPO_ROOT } = require('../helpers/plugin-root.js');
const { errorNameFacts } = require('../helpers/sdk-error-name-facts.js');
const { errorNameDifferences } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/error-names.js');

const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'sdk-error-names.json');
const BUILTIN = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'Object']);

test('the SDK errors both plugins meet carry the names the replaced build gave them: every exported error class, and every link of real failures', async () => {
  const { recordedFrom, ...recorded } = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  assert.ok(recordedFrom, 'the fixture says which build it was recorded from');
  // Not vacuous: the fixture holds the core's error classes for both plugins, and failures typed by several SDK classes.
  assert.ok(recorded.modelApps.length >= 30 && recorded.pcf.length >= 30, `exported error classes: ${recorded.modelApps.length}, ${recorded.pcf.length}`);
  const sdkSpellings = new Set(Object.values(recorded.failures).flat().map((link) => link.ctor).filter((c) => c && !BUILTIN.has(c)));
  assert.ok(sdkSpellings.size >= 3, `real failures meet several SDK error classes: ${[...sdkSpellings]}`);
  const now = await errorNameFacts(REPO_ROOT);
  assert.deepEqual(now.modelApps, recorded.modelApps, 'model-apps: the exported error classes');
  assert.deepEqual(now.pcf, recorded.pcf, 'pcf: the exported error classes');
  assert.deepEqual(Object.keys(now.failures), Object.keys(recorded.failures), 'the same failures');
  for (const [name, chain] of Object.entries(recorded.failures)) assert.deepEqual(now.failures[name], chain, name);
});

test('the provenance records the shipped spellings: each exported error class\'s own name, instance name and instance constructor name is one recorded entry', () => {
  const provenance = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.provenance.json'), 'utf8'));
  const entries = Object.values(provenance.errorConstructorNames || {});
  assert.ok(entries.length >= 30, `recorded error constructors: ${entries.length}`);
  const recorded = new Set(entries.map((e) => JSON.stringify([e.spelling, e.instanceName, e.instanceConstructorName])));
  const { modelApps } = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  for (const e of modelApps) {
    if (e.instanceName === null) continue;
    assert.ok(recorded.has(JSON.stringify([e.name, e.instanceName, e.instanceCtor])), `${e.export}: ${e.name}/${e.instanceName}/${e.instanceCtor} is recorded`);
  }
});

// The build's gate (error-names.js errorNameDifferences) compares all three names: a rename that moves only the instance's
// `name`, or only its `constructor.name`, is a difference, and so is a constructor added or lost.
test('the vendor build refuses a rename of only the instance name, only the constructor name, or the constructor, and a constructor added or lost', () => {
  const was = { a: { identity: 'class:<sdk>/e.ts#ConnectionError', spelling: 'D', instanceName: 'D', instanceConstructorName: 'D' } };
  const as = (patch) => ({ a: { ...was.a, ...patch } });
  assert.deepEqual(errorNameDifferences(was, as({})), []);
  assert.match(errorNameDifferences(was, as({ instanceName: 'O' })).join('\n'), /instanceName was "D", is "O"/);
  assert.match(errorNameDifferences(was, as({ instanceConstructorName: 'O' })).join('\n'), /instanceConstructorName was "D", is "O"/);
  assert.match(errorNameDifferences(was, as({ spelling: 'O' })).join('\n'), /spelling was "D", is "O"/);
  assert.match(errorNameDifferences(was, { ...as({}), b: { ...was.a, identity: 'class:<sdk>/f.ts#NewError' } }).join('\n'), /NewError: new in this core/);
  assert.match(errorNameDifferences(was, {}).join('\n'), /recorded, but not in this core/);
});

// A name that could not be measured (null: the constructor was never reached, or no argument list made an instance) is not a
// spelling, so two of them are not the same spelling: the gate refuses the constructor rather than pass it unchecked.
test('the vendor build refuses an error constructor it could not measure, on either side, even when both sides are unmeasured', () => {
  const was = { a: { identity: 'class:<sdk>/e.ts#ConnectionError', spelling: 'D', instanceName: 'D', instanceConstructorName: 'D' } };
  for (const field of ['spelling', 'instanceName', 'instanceConstructorName']) {
    const unmeasured = { a: { ...was.a, [field]: null } };
    assert.match(errorNameDifferences(unmeasured, unmeasured).join('\n'), new RegExp(`ConnectionError: ${field} could not be measured`), `${field}: null on both sides`);
    assert.match(errorNameDifferences(was, unmeasured).join('\n'), new RegExp(`ConnectionError: ${field} could not be measured`), `${field}: null in this core`);
    assert.match(errorNameDifferences(unmeasured, was).join('\n'), new RegExp(`ConnectionError: ${field} could not be measured`), `${field}: null in the record`);
  }
});

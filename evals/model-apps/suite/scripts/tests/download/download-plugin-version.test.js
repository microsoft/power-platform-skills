'use strict'; // @test area=download layer=unit kind=behaviour
// The download command line when this plugin's own version is unreadable, empty, not a version ('not-a-version'), digits with text
// after them ('9oops'), or such digits too many for a number (HUGE_VERSIONS). Its old/new pairs are the download oracle's `version-*` cases (helpers/download-oracle.js): their goldens were
// recorded with `record-download-oracle.js --scripts` from the last release before the download moved onto the engine (commit
// bf424bee), and download-oracle.test.js holds today's command line to each, spawned — exit code, both streams, every file and request.
// This file pins what those goldens say about the version, without a spawn, and the rule that lets the engine answer the same: the
// version the Node host hands it (host/app-spec.js enginePluginVersion) and the words its refusal is put back in (ownVersionWords).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const contract = require('../../../../../../plugins/model-apps/engine/contract/app-spec.js');
const { CASES, goldenFile } = require('../helpers/download-oracle.js');
const { HUGE_VERSIONS } = require('../helpers/huge-versions.js');
const { recordingsSkip } = require('../helpers/recordings-dir.js');

const skip = recordingsSkip('download-oracle');
const golden = (name) => JSON.parse(fs.readFileSync(goldenFile(name), 'utf8'));
const VERSIONS = ['unreadable', 'empty', 'not-a-version', '9oops'];
const WROTE_SPEC = (record) => record.exit === 0 && typeof record.files['out/app-spec.json'] === 'object';

test('before the switch, the download validated with the version as it stood: no floor, or one it met, wrote the spec', { skip }, () => {
  for (const version of VERSIONS) {
    for (const suffix of ['', '-bare', '-earlier-below', '-earlier-above']) assert.ok(CASES[`version-${version}${suffix}`], `${version}${suffix} is a case`);
    // The bare app's download writes no floor, so the version was never read.
    assert.ok(WROTE_SPEC(golden(`version-${version}-bare`)), `${version}: the bare app`);
    const words = version === 'unreadable' || version === 'empty'
      ? (floor) => new RegExp(`requires model-apps ${floor.replace(/\./g, '\\.')} or newer, but this plugin's own manifest version could not be read`)
      : (floor) => new RegExp(`requires model-apps ${floor.replace(/\./g, '\\.')} or newer, but the running plugin is ${version}\\.`);
    for (const [suffix, floor] of [['', '2.13.0'], ['-earlier-below', '2.27.0'], ['-earlier-above', '9.1.0']]) {
      const record = golden(`version-${version}${suffix}`);
      // '9oops' is compared by its digits, so it meets every floor below 9 — and only those.
      if (version === '9oops' && floor !== '9.1.0') { assert.ok(WROTE_SPEC(record), `${version}${suffix}`); continue; }
      assert.equal(record.exit, 1, `${version}${suffix}`);
      assert.match(record.stdout, /^\{"ok":false,"error":"downloaded App Spec failed validation"/, `${version}${suffix}`);
      assert.match(record.stdout, words(floor), `${version}${suffix}`);
      const { earlier } = CASES[`version-${version}${suffix}`];
      assert.deepEqual(Object.keys(record.files).filter((name) => !name.endsWith('/')), earlier ? ['out/app-spec.json'] : [], `${version}${suffix}: nothing written`);
      if (earlier) assert.equal(record.files['out/app-spec.json'].text, earlier.text, `${version}${suffix}: the earlier spec as it was`);
    }
    for (const suffix of ['', '-bare', '-earlier-below', '-earlier-above']) {
      const record = golden(`version-${version}${suffix}`);
      assert.doesNotMatch(`${record.stdout}${record.stderr}`, /createEngine|'facts' engine service/, `${version}${suffix}`);
    }
  }
});

test('before the switch, a version with more digits than a number holds met the floor as the number it read as, and wrote the spec', { skip }, () => {
  for (const label of Object.keys(HUGE_VERSIONS)) {
    for (const suffix of ['', '-bare']) {
      const record = golden(`version-${label}${suffix}`);
      assert.ok(WROTE_SPEC(record), `${label}${suffix}`);
      assert.doesNotMatch(`${record.stdout}${record.stderr}`, /createEngine|'facts' engine service|failed validation/, `${label}${suffix}`);
    }
  }
});

// host/app-spec.js with this plugin's manifests read as holding `version` (null: unreadable), loaded afresh: it keeps the version it read.
function libWith(version) {
  const lib = require.resolve('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
  const readFileSync = fs.readFileSync;
  fs.readFileSync = function manifest(file, ...rest) {
    if (typeof file === 'string' && path.basename(file) === 'plugin.json') {
      if (version === null) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      return JSON.stringify({ name: 'model-apps', version });
    }
    return readFileSync.call(this, file, ...rest);
  };
  delete require.cache[lib];
  try {
    const loaded = require(lib);
    loaded.pluginVersion();
    return loaded;
  } finally {
    fs.readFileSync = readFileSync;
    delete require.cache[lib];
  }
}

test('the engine is handed a version it takes, and refuses exactly the floors the version as it stands fails, in its words', () => {
  const floorErrors = (errors) => errors.filter((text) => text.startsWith('this spec requires model-apps '));
  // The floors a download can write: 2.13.0 or more (app membership, a theme, schema features), or an earlier spec's higher one.
  const floors = ['2.13.0', '2.21.0', '2.27.0', '9.0.0', '9.1.0', '10.0.0'];
  for (const version of [null, '', 'not-a-version', '9oops', '9', '2.27.0', '2.27.0-beta.1', '3.x', '-1', '9.1.0+build',
    // Digits too many for a number: compared as the Number they read as (1e21, Infinity), as before.
    ...Object.values(HUGE_VERSIONS), `2.${'9'.repeat(310)}x`, ' 9oops', '0009x']) {
    const lib = libWith(version);
    const handed = lib.enginePluginVersion();
    assert.ok(contract.isPluginVersion(handed), `${JSON.stringify(version)}: the engine takes ${handed}`);
    for (const floor of floors) {
      const spec = { minimumPluginVersion: floor };
      const before = floorErrors(contract.validateAppSpec(spec, { profile: 'structural' }, { pluginVersion: version }).errors);
      const engine = floorErrors(contract.validateAppSpec(spec, { profile: 'structural' }, { pluginVersion: handed }).errors);
      assert.deepEqual(lib.ownVersionWords(engine), before, `${JSON.stringify(version)} against ${floor}`);
    }
    assert.deepEqual(lib.ownVersionWords(['app.name is required']), ['app.name is required'], 'other errors are kept as they are');
  }
});

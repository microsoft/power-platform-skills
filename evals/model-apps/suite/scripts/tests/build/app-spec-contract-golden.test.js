'use strict'; // @test area=build layer=recorded kind=golden
// The App Spec contract must not change a single finding: every case in the frozen corpus (helpers/app-spec-contract-corpus.js)
// gives today exactly the text it gave when the corpus was written — `validateAppSpec` under every profile and downgrade,
// `lintAppSpec`, and `migrateAppSpec` (its output and what it left of its input).
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { readCorpus, runCase } = require('../helpers/app-spec-contract-corpus.js');

const corpus = readCorpus();
const manifestVersion = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, '.plugin', 'plugin.json'), 'utf8')).version;

// A spec may declare `minimumPluginVersion`, and the answer then depends on the running version. The corpus was written at one
// version; a release that bumps the manifest changes those few cases and nothing else, so they are compared only at that version.
const versionDependent = (c) => c.fn === 'validate' && /"minimumPluginVersion"/.test(corpus.specs[c.spec]);

function mismatches(api, { skipVersionDependent }) {
  const bad = [];
  for (const c of corpus.cases) {
    if (skipVersionDependent && versionDependent(c)) continue;
    const got = runCase(api, corpus.specs[c.spec], c);
    if (got !== c.out) bad.push({ fn: c.fn, spec: c.spec, opts: c.opts, expected: c.out.slice(0, 400), got: got.slice(0, 400) });
  }
  return bad;
}

test('the corpus covers every profile, the linter, the migrator and recorded suite calls', () => {
  const fns = new Set(corpus.cases.map((c) => c.fn));
  assert.deepStrictEqual([...fns].sort(), ['lint', 'migrate', 'validate']);
  const profiles = new Set(corpus.cases.filter((c) => c.fn === 'validate').map((c) => c.opts && c.opts.profile));
  for (const p of ['design', 'plan', 'deploy', 'structural']) assert.ok(profiles.has(p), p);
  assert.ok(corpus.cases.some((c) => c.recorded), 'recorded suite calls are part of the corpus');
  assert.ok(corpus.cases.length > 10000, `${corpus.cases.length} cases`);
});

test('scripts/lib gives every corpus case the recorded result', () => {
  const api = { ...require('../../../../../../plugins/model-apps/scripts/host/app-spec.js'), ...require('../../../../../../plugins/model-apps/engine/contract/spec-lint.js') };
  const bad = mismatches(api, { skipVersionDependent: manifestVersion !== corpus.pluginVersion });
  assert.deepStrictEqual(bad.slice(0, 5), [], `${bad.length} of ${corpus.cases.length} cases differ`);
});

test('engine/contract, called directly with the corpus version as its fact, gives every corpus case the recorded result', () => {
  const contract = require('../../../../../../plugins/model-apps/engine/contract/index.js');
  const facts = Object.freeze({ pluginVersion: corpus.pluginVersion, parseUrl: (text) => new URL(text) });
  const api = { ...contract, validateAppSpec: (spec, opts) => contract.validateAppSpec(spec, opts, facts) };
  const bad = mismatches(api, { skipVersionDependent: false });
  assert.deepStrictEqual(bad.slice(0, 5), [], `${bad.length} of ${corpus.cases.length} cases differ`);
});

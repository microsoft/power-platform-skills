'use strict';
// `local` against `hosting` for the authoring operations (spec.validate under each strictness profile, spec.lint, spec.render
// app/form/doc), in Node, on the shipped sample App Specs and a slice of the App Spec contract corpus. The strict-host tests
// compare each profile with itself across hosts; this is the comparison across profiles, so a change that moves only the safe
// answers (a finding dropped, a path misfiled, an authored text altered) fails the plugin's own suite. The two-host parity eval
// (evals/model-apps/engine) runs the same comparison, helpers/profile-agreement.js, on every App Spec.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createProfileEngines, operationsFor, agree, OPERATION_COUNT } = require('./helpers/profile-agreement.js');
const { readCorpus } = require('./helpers/app-spec-contract-corpus.js');

const SAMPLES = path.join(__dirname, '..', '..', 'samples');

// Corpus specs on which an operation throws under both profiles: a malformed shape the renderer or validator does not guard
// against (#70: entity columns that are not a list; #460: a web resource whose name is not a string). Both profiles must
// crash alike there, and nowhere else in this slice.
const CRASHES = new Set([
  'corpus#70 | spec.render app',
  ...['spec.validate design', 'spec.validate plan', 'spec.validate deploy', 'spec.validate structural', 'spec.lint', 'spec.render form']
    .map((label) => `corpus#460 | ${label}`),
]);

function fixtures() {
  const samples = fs.readdirSync(SAMPLES).filter((n) => /^app-spec\..+\.json$/.test(n)).sort()
    .map((n) => ({ name: `samples/${n}`, spec: JSON.parse(fs.readFileSync(path.join(SAMPLES, n), 'utf8').replace(/^\uFEFF/, '')) }));
  const corpus = readCorpus().specs;
  const picked = [...corpus.keys()].filter((i) => i % 250 === 0 || i === 70 || i === 460);
  return [...samples, ...picked.map((i) => ({ name: `corpus#${i}`, spec: JSON.parse(corpus[i]) }))];
}

test('local and hosting agree on verdict, findings and authored text, and crash alike only where both are known to', async () => {
  const engines = createProfileEngines();
  const problems = [];
  const crashed = [];
  const verdicts = new Set();
  const all = fixtures();
  assert.ok(all.length >= 12, `${all.length} fixtures`);
  for (const { name, spec } of all) {
    const operations = operationsFor(spec);
    assert.equal(operations.length, OPERATION_COUNT);
    for (const { label, request } of operations) {
      const [local, hosting] = [await engines.local(request), await engines.hosting(request)];
      const verdict = agree(local, hosting, label);
      verdicts.add(hosting.r && (hosting.r.ok ? (hosting.r.result.ok === false ? 'ok (spec invalid)' : 'ok') : hosting.r.error.code));
      if (verdict.status === 'crash') crashed.push(`${name} | ${label}`);
      else if (verdict.status !== 'equal') problems.push(`${name} ${label}: ${JSON.stringify(verdict)}`);
    }
  }
  assert.deepEqual(problems, []);
  assert.deepEqual(crashed.sort(), [...CRASHES].sort());
  // Clean answers alone would prove little: the slice must reach a spec the validator finds invalid and one an operation refuses.
  for (const verdict of ['ok', 'ok (spec invalid)', 'SPEC_INVALID']) assert.ok(verdicts.has(verdict), `no answer was ${verdict}: ${[...verdicts]}`);
});

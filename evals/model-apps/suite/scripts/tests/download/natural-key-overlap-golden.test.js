'use strict'; // @test area=download layer=recorded kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The managed download's persona proof over an app whose role association answers the SAME role on two pages
// (engine/tests/helpers/natural-key-vectors.js overlapAnswers), pinned as recorded from the code before the readers by natural key
// existed (fixtures/natural-key-overlap-golden.json): every call, in order - the second association page and every privilege read
// after it - the proof, the persona the prover answers (as JSON; the download's spec writer is not driven here) and the flow grants.
// The proof reads that answer as ok, and the strict reader (engine/read/natural-key.js readAppRoles) refusing the same answer must not
// change it: a variant that refuses the repeat skips the privilege reads and answers no persona, and fails here. One that drops the
// repeat is not seen here, nor by the download: persona-restore.js asks only whether the list includes the role. It is never
// regenerated to make this pass.
//   NATURAL_KEY_OVERLAP_RECORD=1 rewrites the fixture; only ever from the code the pin is meant to hold.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { overlapAnswers } = require('../../../engine/tests/helpers/natural-key-vectors.js');

const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'natural-key-overlap-golden.json');
const ENGINE = path.join(SORTED_TESTS_DIR, '..', '..', '..', '..', '..', 'plugins', 'model-apps', 'engine');
const nodeAnswers = async () => overlapAnswers(require(path.join(ENGINE, 'features', 'app', 'persona-restore.js')), require(path.join(ENGINE, 'contract', 'app-spec.js')).SDK_ROLE_MARKER);

test('a role answered on two association pages proves the persona as one page does, with every later read made', async () => {
  const answers = await nodeAnswers();
  if (process.env.NATURAL_KEY_OVERLAP_RECORD === '1') fs.writeFileSync(FIXTURE, `${JSON.stringify(answers, null, 2)}\n`);
  const golden = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  assert.deepEqual(answers, golden);
  // What the recording holds, so a recording made from a variant cannot pass for one made from the code.
  assert.equal(golden.single.proof.value.ok, true);
  for (const label of ['overlap', 'overlapCase']) {
    assert.equal(golden[label].proof.value.ok, true, label);
    assert.equal(golden[label].personaBytes, golden.single.personaBytes, `${label}: the same persona as one page`);
    assert.deepEqual(golden[label].grantsAccount, golden.single.grantsAccount, label);
    const withoutPage2 = golden[label].calls.filter(([method]) => method !== 'getAbsolute');
    assert.deepEqual(withoutPage2, golden.single.calls, `${label}: the reads of one page, and the second page between them`);
    assert.equal(golden[label].calls.filter(([method]) => method === 'getAbsolute').length, 1, label);
    assert.ok(golden[label].calls.findIndex(([m]) => m === 'getAbsolute') < golden[label].calls.findIndex(([m, t]) => m === 'queryRecords' && t === 'roleprivileges'), `${label}: the privilege reads follow the second page`);
  }
});

// The same scenarios on the engine's own modules in a bare-V8 realm, over an SDK made in that realm: every answer and call the one Node
// gives, and nothing reaching outside it.
test('the overlapping association proves the same persona in a bare-V8 realm as on Node', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const node = await nodeAnswers();
  const hosted = createHostedRealm({
    entries: { persona: 'features/app/persona-restore.js', appSpec: 'contract/app-spec.js' },
    helpers: { vectors: 'natural-key-vectors.js', hosted: 'natural-key-hosted.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const bare = JSON.parse(JSON.stringify(await copy.toHost(hosted.helpers.hosted.hostedOverlap)()));
  assert.deepEqual(bare, node);
  assert.deepEqual(bare, JSON.parse(fs.readFileSync(FIXTURE, 'utf8')));
  assert.deepEqual(hosted.trespass(), []);
});

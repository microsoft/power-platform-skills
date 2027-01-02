'use strict'; // @test area=build layer=unit kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What the build plan says a build will create or change (the writer's plan part: planFor, the live annotation of a dry run and the
// push preview's targets), over every App Spec the route oracle records a run of. Pinned as a golden of plain data captured from the
// part before it moved to the engine, so a change that alters one plan line, its order, a live state, a read the dry run makes or a
// word it warns with fails here. engine/tests/helpers/writer-plan-vectors.js makes the vectors (and says what each holds).
//
// The specs are kept in a fixture of their own, so the pin does not move when a recording is added or re-recorded and runs where the
// recordings are not installed. Regenerate (only for an intended change): the golden with UPDATE_GOLDENS=1; the spec list, from the
// recordings, with UPDATE_PLAN_SPECS=1 (then the golden too).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { planVectorsText } = require('../../../engine/tests/helpers/writer-plan-vectors.js');
const { migrateAppSpec } = require('../../../../../../plugins/model-apps/engine/contract/app-spec.js');
const { readGoldenText } = require('../helpers/golden-text.js');
const { recordingsDir } = require('../helpers/recordings-dir.js');
const plan = require('../../../../../../plugins/model-apps/engine/build/writer/plan.js');

const GOLDEN = path.join(SORTED_TESTS_DIR, 'golden', 'writer-plan-vectors.json');
const SPECS = path.join(SORTED_TESTS_DIR, 'fixtures', 'writer-plan-specs.json');

// Each recording's first line holds the run's inputs: its command line (`--spec @<file>`) and the files the run was given, the spec
// among them. One entry per distinct spec text, named by the first recording (operation/scenario, in sorted order) that runs it.
function specsFromRecordings() {
  const root = recordingsDir('route-oracle');
  const seen = new Map();
  for (const operation of fs.readdirSync(root).filter((d) => fs.statSync(path.join(root, d)).isDirectory()).sort()) {
    for (const file of fs.readdirSync(path.join(root, operation)).filter((f) => f.endsWith('.jsonl')).sort()) {
      const header = JSON.parse(fs.readFileSync(path.join(root, operation, file), 'utf8').split('\n')[0]);
      const argv = header.inputs.argv || [];
      const at = argv.indexOf('--spec');
      if (at < 0) continue;
      const name = argv[at + 1].replace(/^@/, '');
      const given = (header.inputs.files || []).find((f) => f.path.endsWith(`/${name}`));
      if (given && !seen.has(given.text)) seen.set(given.text, `${operation}/${file.slice(0, -'.jsonl'.length)}`);
    }
  }
  return [...seen].map(([text, name]) => ({ name, text }));
}

if (process.env.UPDATE_PLAN_SPECS === '1') fs.writeFileSync(SPECS, `${JSON.stringify(specsFromRecordings(), null, 1)}\n`);
const specsText = () => JSON.stringify(JSON.parse(fs.readFileSync(SPECS, 'utf8')));

test('the build plan says, for every spec the route oracle runs, what the golden holds (Node)', async () => {
  const specs = JSON.parse(specsText());
  assert.ok(specs.length >= 30, `the spec list holds ${specs.length} specs`);
  const vectors = await planVectorsText(plan, migrateAppSpec, specsText());
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(GOLDEN, vectors);
  assert.equal(vectors, readGoldenText(GOLDEN));
  // The pin must reach what it is for: every spec plans items, and the live annotation decided at least one create and read at least
  // once against each reader — an empty or all-error vector would pin nothing.
  const parsed = JSON.parse(vectors);
  assert.equal(parsed.length, specs.length);
  for (const v of parsed) {
    assert.ok(v.runs.every((r) => !r.error && r.items.length > 0), `${v.name}: every plan has items`);
    assert.ok(v.live.every((l) => !l.error && l.calls.length > 0), `${v.name}: the live annotation read`);
  }
  assert.ok(parsed.some((v) => v.live.some((l) => l.items.some((i) => i.state === 'create'))));
  assert.ok(parsed.some((v) => v.live.some((l) => l.items.some((i) => i.state === 'unknown'))));
  assert.ok(parsed.some((v) => v.live.some((l) => l.targets.some((t) => t !== null))), 'a preview target is pinned');
});

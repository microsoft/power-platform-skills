'use strict'; // @test area=support layer=unit kind=guard

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('./helpers/telemetry-fixtures.js');

const REPO_ROOT = path.resolve(PLUGIN_ROOT, '..', '..');
const OPT_OUT = 'POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT';
const SHARED_SOURCES = new Set([
  'shared/skills/**',
  'shared/telemetry/**',
  'plugins/power-pages/scripts/lib/telemetry/region/**',
]);

// scripts/run-tests.js reads the model-apps suite's selector from the checkout for --area and --changed; these are that selector.
const SELECTOR = ['test-select.js', 'test-changed.js', 'test-impact.js', 'test-stamp.js', 'test-shard.js', 'test-durations.json',
  'oracle-tests.js', 'architecture.js', 'write-generated.js', 'plugin-root.js', 'tree-readers.json'].map((name) => `evals/model-apps/suite/scripts/tests/helpers/${name}`);

function workflow(t, name) {
  const file = path.join(REPO_ROOT, '.github', 'workflows', name);
  if (!fs.existsSync(file)) {
    t.skip('workflows not present in an installed plugin');
    return null;
  }
  return fs.readFileSync(file, 'utf8');
}

for (const name of [
  'pcf-script-tests.yml', 'pcf-projects.yml', 'pcf-matrix-drift.yml', 'shared-telemetry-tests.yml',
  'validate-repository-metadata.yml',
]) {
  test(`${name} opts out of PCF telemetry transmission on every job`, (t) => {
    const text = workflow(t, name);
    if (text === null) return;
    // Trigger keys such as push/schedule also have four spaces. Count only
    // below jobs:, otherwise a fully opted-out workflow gets a false failure.
    const jobsAt = text.search(/^jobs:[ \t]*\r?$/m);
    assert.ok(jobsAt >= 0, 'workflow must declare jobs');
    const jobSection = text.slice(jobsAt);
    const jobs = [...jobSection.matchAll(/^ {4}([a-z0-9-]+):[ \t]*\r?$/gim)];
    const optOuts = (jobSection.match(new RegExp(OPT_OUT, 'g')) || []).length;
    assert.ok(jobs.length > 0, 'workflow must have jobs');
    assert.equal(optOuts, jobs.length, `every job needs an opt-out (${optOuts} set / ${jobs.length} jobs)`);
    for (let index = 0; index < jobs.length; index++) {
      const block = jobSection.slice(jobs[index].index, jobs[index + 1]?.index);
      // Count alone could pass with two variables in one job or a step-level env.
      // Require the opt-out under each job's env, at the repository's YAML indent.
      assert.match(block, new RegExp(`^ {8}env:[ \\t]*\\r?\\n(?: {12}[^\\n]*\\n)*? {12}${OPT_OUT}: "1"[ \\t]*\\r?$`, 'm'),
        `${jobs[index][1]} must opt out at job level`);
    }
  });
}

test('repository metadata CI tests the key exception before running its validator', (t) => {
  const text = workflow(t, 'validate-repository-metadata.yml');
  if (text === null) return;
  const testsAt = text.indexOf('run: node --test scripts/tests/validate-telemetry-ikeys.test.js');
  const validatorAt = text.indexOf('run: node scripts/validate-telemetry-ikeys.js');
  assert.ok(testsAt >= 0 && testsAt < validatorAt, 'synthetic key-collision regressions must run before validation');
});

test('both plugin workflows watch the corresponding shared telemetry config path', (t) => {
  for (const [name, watched] of [
    ['pcf-script-tests.yml', 'plugins/model-apps/scripts/lib/telemetry/ikey.json'],
    ['model-apps-script-tests.yml', 'plugins/pcf/scripts/lib/telemetry/ikey.json'],
  ]) {
    const text = workflow(t, name);
    if (text === null) return;
    assert.ok(text.slice(text.indexOf('paths:'), text.indexOf('jobs:')).includes(`- "${watched}"`),
      `${name} must watch ${watched} for same-PR key rotations`);
  }
});

test('PCF script CI watches every bundled telemetry source without widening unrelated scope', (t) => {
  const text = workflow(t, 'pcf-script-tests.yml');
  if (text === null) return;
  const globs = [];
  for (const line of text.slice(text.indexOf('paths:')).split(/\r?\n/).slice(1)) {
    const entry = /^\s+-\s+"([^"]+)"\s*$/.exec(line);
    if (entry) { globs.push(entry[1]); continue; }
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    break;
  }
  for (const source of SHARED_SOURCES) {
    assert.ok(globs.includes(source), `${source} must trigger PCF's copy drift tests`);
    assert.ok(fs.existsSync(path.join(REPO_ROOT, ...source.replace(/\/\*\*$/, '').split('/'))));
  }
  const { COPY_SETS } = require(path.join(REPO_ROOT, 'scripts', 'validate-plugin-copies.js'));
  const copySet = COPY_SETS.find((set) => set.name === 'pcf-from-model-apps');
  const modelSources = new Set([...copySet.verbatim.map((pair) => pair.source), copySet.subset.source]
    // The seven shared test helpers are copied from the model-apps suite, which lives outside the plugin.
    .filter((source) => source.startsWith('plugins/model-apps/') || source.startsWith('evals/model-apps/suite/')));
  for (const glob of globs) {
    assert.ok(glob.startsWith('plugins/pcf/') || glob.startsWith('evals/pcf/')
      || /^\.github\/workflows\/pcf-[\w-]+\.yml$/.test(glob) || glob === 'scripts/validate-plugin-copies.js'
      || SHARED_SOURCES.has(glob) || modelSources.has(glob) || SELECTOR.includes(glob), `unrelated CI filter: ${glob}`);
  }
  for (const source of SELECTOR) assert.ok(globs.includes(source), `a change to the selector PCF's runner reads must run its tests: ${source}`);
  for (const source of modelSources) assert.ok(globs.includes(source), `existing copied source must remain watched: ${source}`);
  // PCF's script tests also check its other workflows (path filters, telemetry opt-outs), so a change
  // to one of those alone must still run them.
  for (const name of ['pcf-script-tests.yml', 'pcf-projects.yml', 'pcf-matrix-drift.yml']) {
    assert.ok(globs.includes(`.github/workflows/${name}`), `.github/workflows/${name} must trigger the PCF script tests that check it`);
  }
});

// The eval tests and the full eval run read committed control projects, which a Windows checkout gives CRLF line ends, through the plugin's
// manifest and source gates, so they run on every system and Node version the script tests run on.
test('PCF eval CI runs on every system and Node version the script tests run on', (t) => {
  const text = workflow(t, 'pcf-script-tests.yml');
  if (text === null) return;
  const jobSection = text.slice(text.search(/^jobs:[ \t]*\r?$/m));
  const jobs = [...jobSection.matchAll(/^ {4}([a-z0-9-]+):[ \t]*\r?$/gim)];
  const block = (id) => {
    const index = jobs.findIndex((job) => job[1] === id);
    assert.ok(index >= 0, `${id} is a job`);
    return jobSection.slice(jobs[index].index, jobs[index + 1]?.index);
  };
  // `os: [ubuntu-latest, windows-latest, macos-latest]`, under the job's `matrix:`.
  const list = (job, key) => {
    const found = new RegExp(`^ {16}${key}:[ \\t]*\\[([^\\]\\r\\n]*)\\][ \\t]*\\r?$`, 'm').exec(job);
    return found && found[1].split(',').map((item) => item.trim());
  };
  const scripts = block('test-pcf-scripts');
  const evals = block('test-pcf-evals');
  assert.deepStrictEqual(list(scripts, 'os'), ['ubuntu-latest', 'windows-latest', 'macos-latest']);
  assert.deepStrictEqual(list(scripts, 'node'), ['20', '22']);
  assert.deepStrictEqual(list(evals, 'os'), list(scripts, 'os'), 'the eval job runs on every system the script tests run on');
  assert.deepStrictEqual(list(evals, 'node'), list(scripts, 'node'), 'and on every Node version');
  assert.match(evals, /^ {8}runs-on: \$\{\{ matrix\.os \}\}[ \t]*\r?$/m, 'on the system of its matrix entry');
  assert.match(evals, /^ {18}node-version: \$\{\{ matrix\.node \}\}[ \t]*\r?$/m, 'with the Node version of its matrix entry');
});

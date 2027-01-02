'use strict'; // @test area=features layer=root kind=pin
// An organization of English alone has nothing to do with languages, so what the plugin does there is what 2.31.1 does (fixtures/english-only-line.json.gz, recorded
// from it by record-english-only-line.js): the same requests in the same order, the same answers, warnings and stops, for a first build, an unchanged rebuild, an
// interrupted one gone on with, a publish still owed, and verify. What differs is listed here by name, each with its reason, and nothing else may.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { SCENARIOS, runLine } = require('../helpers/english-only-line.js');

const RECORDED = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'english-only-line.json.gz'))));
const CHECKOUT = path.resolve(__dirname, '..', '..', '..', '..', '..', '..');

const LANGUAGES = 'GET RetrieveProvisionedLanguages';
const DIFFERENCES = {
  'a declared dashboard is created without reading the installed languages': {
    why: '2.31.1 captioned a new tile in each of them; the caption is sent in the language of the build alone now',
    steps: ['built, rebuilt and verified #1', 'the create of the declared dashboard refused, and built again #1', 'the connection lost after the declared dashboard was created, and built again #1', 'the publish of the declared dashboard owed, and built again #1'],
    before: (requests) => without(requests, LANGUAGES),
  },
  'a plain dashboard held by an earlier build asks once which languages are installed': {
    why: 'with more than one the hold may have been the service\'s own caption in another language, and is looked at again; with English alone it stands',
    steps: ['the plain dashboard read otherwise than it was sent, so the build holds it, and built again #2'],
    now: (requests) => without(requests, LANGUAGES),
  },
  'verify reads whether a key is active': {
    why: 'not a change for languages: a key is checked with its index since 2.32.0',
    steps: Object.entries(SCENARIOS).flatMap(([name, steps]) => steps.flatMap(([step], i) => (step === 'verify' ? [`${name} #${i + 1}`] : []))),
    now: (requests) => requests.map((r) => r.replace('KeyAttributes,EntityKeyIndexStatus', 'KeyAttributes')),
  },
};
// The one request taken out: none or a second one is a difference nobody listed.
function without(requests, request) {
  const own = requests.filter((r) => r.trim() === request).length;
  assert.equal(own, 1, `${request}: ${own} times`);
  return requests.filter((r) => r.trim() !== request);
}

assert.deepEqual(Object.keys(RECORDED), Object.keys(SCENARIOS), 'the recording is of these scenarios');
for (const name of Object.keys(SCENARIOS)) {
  test(`in an organization of English alone the plugin does what 2.31.1 does: ${name}`, async () => {
    const now = (await runLine({ checkout: CHECKOUT, root: makeTempDir('english-line-'), only: [name] }))[name];
    assert.equal(now.length, RECORDED[name].length);
    now.forEach((step, i) => {
      const at = `${name} #${i + 1}`;
      let [was, is] = [RECORDED[name][i].requests, step.requests];
      for (const d of Object.values(DIFFERENCES)) if (d.steps.includes(at)) [was, is] = [d.before ? d.before(was) : was, d.now ? d.now(is) : is];
      // Verify reads the dashboards in the order the app lists them, which is that of their ids, and a plain one's is drawn anew in each run.
      if (step.step === 'verify') [was, is] = [[...was].sort(), [...is].sort()];
      assert.deepEqual(is, was, `${at}: what it sent`);
      assert.deepEqual([step.stop, step.answer && JSON.parse(step.answer), step.warnings], [RECORDED[name][i].stop, RECORDED[name][i].answer && JSON.parse(RECORDED[name][i].answer), RECORDED[name][i].warnings], `${at}: what it answered`);
    });
  });
}

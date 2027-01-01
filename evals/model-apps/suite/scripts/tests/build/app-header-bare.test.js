'use strict'; // @test area=build layer=unit kind=behaviour
// The app header writer part (engine/build/writer/app-header.js) runs where the hosting worker runs the engine. Two proofs:
//   - bundled the way a host bundles the engine and loaded in the hosted realm, it reaches for nothing the realm does not offer — the bare
//     loader would also run a module the bundler refuses, so passing in bare V8 alone is not enough;
//   - loaded in a bare V8 context, it makes the same requests of the app backend as the copy Node loads, and halts with the same texts.

const test = require('node:test');
const assert = require('node:assert/strict');

const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');

const MODULE = 'build/writer/app-header.js';
const nodeHeader = require(`../../../../../../plugins/model-apps/engine/${MODULE}`);
const bareHeader = loadBare({ header: MODULE }).exports.header;

test('the app header part bundles and loads in the hosted realm, reaching for nothing it does not offer', () => {
  const { engine, trespass } = createHostedRealm({ entries: { header: MODULE } });
  assert.deepStrictEqual(Object.keys(engine.header).sort(), Object.keys(nodeHeader).sort());
  assert.deepStrictEqual(trespass(), []);
});

// An app backend double: records every request in order and answers from `answers`, so the Node copy and the bare copy each get a fresh one.
function appBackend(answers) {
  const calls = [];
  const copy = JSON.parse(JSON.stringify(answers.artifact));
  const provision = {
    dataverse: {},
    async getArtifact(kind, id) { calls.push(['getArtifact', kind, id]); return copy; },
    async addElement(kind, id, at, value) { calls.push(['addElement', kind, id, at, value]); Object.assign(copy, value); },
    async updateElement(kind, id, at, value) { calls.push(['updateElement', kind, id, at, value]); copy[at.slice(1)] = value; },
    async removeElement(kind, id, at) { calls.push(['removeElement', kind, id, at]); delete copy[at.slice(1)]; },
    async pushArtifact(kind, id) { calls.push(['pushArtifact', kind, id]); return answers.push(); },
    async fetchArtifact(kind, id, opts) { calls.push(['fetchArtifact', kind, id, opts]); if (answers.fetchFails) throw new Error('offline'); },
    async listArtifacts(kind) { calls.push(['listArtifacts', kind]); return answers.listed || []; },
  };
  return { provision, calls };
}

// Runs one scenario against one copy of the part: the header edits, then the push, and answers the requests, the warnings and the halt.
async function drive(header, answers, spec) {
  const { provision, calls } = appBackend(answers);
  const warnings = [];
  const warn = (line) => warnings.push(line);
  let halt;
  try {
    await header.refuseUnpushedAppCopy(provision, 'app-1', 'Tickets');
    const edited = await header.applyAppHeader(provision, spec, 'app-1', { warn });
    await header.pushAppHeader(provision, 'app-1', 'Tickets', edited, undefined, warn);
  } catch (err) {
    halt = { message: err.message, code: err.code, phase: err.phase };
  }
  return { calls: JSON.parse(JSON.stringify(calls)), warnings, halt };
}

// Each scenario's answers are made fresh for each copy of the part: a push that answers differently the second time keeps a count.
const SCENARIOS = {
  'a never-published app refuses a routing description, and the reset fails': [
    () => ({ artifact: { name: 'Old', description: 'Old text' }, push: () => ({ saved: false, error: { code: 'APP_DRAFT_HEADER_NOT_WRITABLE' } }), fetchFails: true }),
    { app: { name: 'Tickets', description: 'New text', aiDescription: 'Routes tickets' } },
  ],
  'a never-published app refuses a text edit alone, which is put back and pushed again': [
    () => { let n = 0; return { artifact: { name: 'Old', description: 'Old text' }, push: () => (n++ ? { saved: true } : { saved: false, error: { code: 'APP_DRAFT_HEADER_NOT_WRITABLE' } }) }; },
    { app: { name: 'Tickets', description: 'New text' } },
  ],
  'a localized name is taken off the copy and kept': [
    () => ({ artifact: { name: { 1033: 'Old', 1036: 'Ancien' }, description: 'Old text' }, push: () => ({ saved: true }) }),
    { app: { name: 'Tickets', description: 'New text' } },
  ],
  'a workspace copy an earlier run left unpushed halts before any edit': [
    () => ({ artifact: { name: 'Old', description: 'Old text' }, push: () => ({ saved: true }), listed: [{ id: 'app-1', isDirty: true }] }),
    { app: { name: 'Tickets' } },
  ],
};

const HALTS = new Set(['a never-published app refuses a routing description, and the reset fails', 'a workspace copy an earlier run left unpushed halts before any edit']);

for (const [name, [answers, spec]] of Object.entries(SCENARIOS)) {
  test(`app header in bare V8 and on Node: ${name} — identical requests, warnings and halt text`, async () => {
    const onNode = await drive(nodeHeader, answers(), spec);
    const bare = await drive(bareHeader, answers(), spec);
    assert.ok(onNode.calls.length > 0);
    assert.deepStrictEqual(bare, onNode);
    assert.equal(Boolean(onNode.halt), HALTS.has(name), 'the scenario halts exactly when it should');
  });
}

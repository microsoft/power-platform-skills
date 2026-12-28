'use strict'; // @test area=build layer=unit kind=behaviour
// The artifact writer (engine/build/writer/run-artifacts.js) takes every port it or its artifact builder uses once, at setup: a caller
// that hands it no `url`, no ports at all, or a `url` whose getter throws is refused by name (PORT_MISSING) before any create is sent —
// never after a send, where the port error would replace the stop that names the id the create may have made. With its ports whole, a
// form create whose answer was lost stops with that id and the recovery step, as before. On Node and in bare V8 alike.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBare } = require('../../engine/tests/helpers/bare-vm.js');
const { createMemoryWriterPorts } = require('./helpers/memory-writer-ports.js');

const ID = '33333333-4444-4555-8666-777777777777';
const ENV = 'https://contoso.crm.dynamics.com';
// The SDK's stop for a form create whose answer the HTTP client marked lost (status 0 on the create POST), in a newer SDK's words: the
// build adds the spec field to bind the form by.
const SDK_SAID = `The form create returned no usable answer. The form may exist at ${ID}; no second create was sent. Inspect that ID before retrying.`;
const HALT = `${SDK_SAID} If it is your form, set \`forms[].formId\` to this ID and run the build again.`;
const lostCreate = () => Object.assign(new Error(SDK_SAID), {
  name: 'SdkError',
  code: 'ARTIFACT_CREATE_OUTCOME_UNKNOWN',
  cause: { name: 'ConnectionError', code: 'CONNECTION_ERROR', statusCode: 0, url: `${ENV}/api/data/v9.2/systemforms?$select=formid`, message: 'x' },
});

// The members of a phase run the form path of the artifact builder reads, with a provision whose push of the created form loses its answer.
function formRun(ports, sends) {
  return {
    spec: { app: { uniqueName: 'contoso_app' } },
    opts: { env: ENV, warn: () => {} },
    sol: { uniqueName: 'contoso_solution' },
    ports,
    runner: { run: (_phase, _label, fn) => fn() },
    readFresh: async () => null,
    createLeftBehind: () => null,
    createFormShell: async () => ID,
    createInPlace: async () => {},
    addSubgrids: async () => {},
    createdFormsThisRun: new Set(),
    noteSaved: () => {},
    provision: {
      pushArtifact: async (type, id) => { sends.push(`push ${type} ${id}`); throw lostCreate(); },
      addSolutionComponent: async () => { sends.push('add to solution'); },
    },
  };
}

const engines = () => [
  ['node', require('../../../../../plugins/model-apps/engine/build/writer/run-artifacts.js')],
  ['bare', loadBare({ artifacts: 'build/writer/run-artifacts.js' }).exports.artifacts],
];

test('the artifact writer refuses a run without its ports at setup, before any create is sent, on Node and in bare V8', async () => {
  const throwingUrl = () => Object.defineProperty({ ...createMemoryWriterPorts().ports }, 'url', { enumerable: true, get() { throw new Error('the url getter ran'); } });
  for (const [where, { setupArtifacts }] of engines()) {
    const cases = [
      ['no ports', {}, ['url.parse', 'leases.workspaceOf', 'makerSdk.load', 'stores.viewContinuations.readRecord', 'stores.viewContinuations.amendRecord', 'stores.viewContinuations.holdsDraftFile', 'entropy.uuid']],
      ['null ports', null, ['url.parse', 'leases.workspaceOf', 'makerSdk.load', 'stores.viewContinuations.readRecord', 'stores.viewContinuations.amendRecord', 'stores.viewContinuations.holdsDraftFile', 'entropy.uuid']],
      ['a throwing url getter', throwingUrl(), ['url.parse']],
    ];
    for (const [name, ports, missing] of cases) {
      const sends = [];
      const run = formRun(ports, sends);
      let refused = null;
      try {
        setupArtifacts(run);
        await run.attemptState.buildArtifact('form', { name: 'F', entityLogicalName: 'contoso_project' });
      } catch (error) {
        refused = error;
      }
      assert.equal(refused && refused.code, 'PORT_MISSING', `${where}, ${name}: ${refused && refused.message}`);
      assert.deepEqual([...refused.ports], missing, `${where}, ${name}`);
      assert.deepEqual(sends, [], `${where}, ${name}: sent before the refusal`);
    }
    // The run's `ports` member itself read once: a getter that throws is a run with none.
    const sends = [];
    const run = Object.defineProperty(formRun(undefined, sends), 'ports', { get() { throw new Error('the ports getter ran'); } });
    assert.throws(() => setupArtifacts(run), (e) => e.code === 'PORT_MISSING' && e.ports.length === 7, `${where}: a throwing ports getter`);
    assert.deepEqual(sends, []);
  }
});

test('with its ports whole, a lost form create stops with the id and the recovery step, on Node and in bare V8', async () => {
  for (const [where, { setupArtifacts }] of engines()) {
    const sends = [];
    const run = formRun(createMemoryWriterPorts().ports, sends);
    setupArtifacts(run);
    await assert.rejects(run.attemptState.buildArtifact('form', { name: 'F', entityLogicalName: 'contoso_project' }),
      (e) => e.name === 'BuildHalt' && e.code === 'ARTIFACT_CREATE_OUTCOME_UNKNOWN' && e.message === HALT && e.cause && e.cause.code === 'ARTIFACT_CREATE_OUTCOME_UNKNOWN', where);
    assert.deepEqual(sends, [`push form ${ID}`], where);
  }
});

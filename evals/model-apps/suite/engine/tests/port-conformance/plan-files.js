'use strict';
// Conformance cases for the `files` port of the `app.plan` operation (engine/contract/app-plan-ports.js PLAN_PORTS), for any host,
// over a clean workspace: no configuration create receipt, no quarantine, no copy an earlier plugin version left, no earlier apply.
//
//   registerPlanFilesConformance(label, async () => ({ files, workspace(), reported() }))
//
// workspace() answers a clean workspace folder, holding no source file; reported() the text written through `files.report` so far,
// joined. openPlanHost is not exercised: it builds a socket to the environment (its contract is in app-plan-ports.js; the route oracle
// holds the Node one); connections(env) is made, never called, for the same reason.

const test = require('node:test');
const assert = require('node:assert/strict');
const { PLAN_PORTS } = require('../../../../../../plugins/model-apps/engine/contract/app-plan-ports.js');

const SPEC = () => ({
  solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Tasks' },
  entities: [{ schemaName: 'contoso_Task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_Name', displayName: 'Name' } }],
});

function registerPlanFilesConformance(label, makeFixture) {
  const run = (name, body) => test(`${label}: plan files: ${name}`, async () => body(await makeFixture()));

  run('the port has every method the plan calls', async ({ files }) => {
    for (const method of PLAN_PORTS.files) assert.equal(typeof files[method], 'function', method);
  });

  run('report writes each text as it is, in order', async ({ files, reported }) => {
    files.report('\n▸ one\n');
    files.report('two');
    assert.equal(reported(), '\n▸ one\ntwo');
  });

  run('acknowledgeQuarantines: no id is an empty acknowledgment; an id the workspace does not hold is refused with a configuration-create code', async ({ files, workspace }) => {
    const dir = workspace();
    assert.deepEqual(files.acknowledgeQuarantines(dir, ''), { quarantineIds: [] });
    assert.throws(() => files.acknowledgeQuarantines(dir, 'q-none'), (e) => /^configuration-create-/.test(e.code));
  });

  run('a clean workspace passes both configuration guards', async ({ files, workspace }) => {
    const dir = workspace();
    assert.doesNotThrow(() => files.assertConfigurationCreatesClear(dir, { spec: SPEC(), env: 'https://contoso.crm.dynamics.com', languageCode: undefined, phases: undefined, quarantineAcknowledgment: undefined }));
    await files.assertLegacyConfigurationCopiesClean(dir);
  });

  run('lastApplied: a workspace no apply has written to answers a reader that finds no baseline', async ({ files, workspace }) => {
    const read = files.lastApplied(workspace());
    assert.equal(typeof read, 'function');
    assert.equal(read(), undefined);
  });

  run('appSourceFileErrors: a source the spec names that the app folder lacks is reported by name; a spec that names none has none', async ({ files, workspace }) => {
    const dir = workspace();
    const named = { ...SPEC(), webResources: [{ name: 'contoso_/scripts/x.js', displayName: 'X', type: 'js', contentPath: 'webresources/missing.js' }] };
    const errors = files.appSourceFileErrors(named, dir);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^webResource 'contoso_\/scripts\/x\.js': contentPath 'webresources\/missing\.js' /);
    assert.deepEqual(files.appSourceFileErrors(SPEC(), dir), []);
  });

  run('runId: each call a fresh id', async ({ files }) => {
    const first = files.runId();
    assert.equal(typeof first, 'string');
    assert.notEqual(files.runId(), first);
  });

  run('creates: each call a create port of its own (or none, when the host makes none)', async ({ files }) => {
    const first = files.creates();
    if (first === null) assert.equal(files.creates(), null);
    else assert.notEqual(files.creates(), first);
  });

  run('connections: the reader of the inventory of an environment is made without a read (or none, when the host has none)', async ({ files, reported }) => {
    const reader = files.connections('https://contoso.crm.dynamics.com');
    assert.ok(reader === undefined || typeof reader === 'function');
    assert.equal(reported(), '');
  });

  run('annotateContentHashes over contentReaderFor: a spec that names no source comes back equal, the given one unchanged', async ({ files, workspace }) => {
    const reader = files.contentReaderFor(workspace());
    assert.equal(typeof reader, 'function');
    const spec = SPEC();
    assert.deepEqual(files.annotateContentHashes(spec, reader), SPEC());
    assert.deepEqual(spec, SPEC());
  });

  run('publicationBarrier: each call a barrier of its own (or none, when the host has no barrier: a halt then holds every write)', async ({ files }) => {
    const first = files.publicationBarrier();
    const second = files.publicationBarrier();
    if (first === null) assert.equal(second, null);
    else assert.notEqual(first, second);
  });
}

module.exports = { registerPlanFilesConformance };

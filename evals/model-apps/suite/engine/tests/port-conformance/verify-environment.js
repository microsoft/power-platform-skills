'use strict';
// Conformance cases for app.verify's environment port (engine/contract/app-verify-ports.js), for any host: the members the verify run
// (engine/verify/verify-run.js) reads off the machine without sending a request — the workspace check and refusal, the environment's
// origin, the spec's folder, the workspace's records, the reader's hand-ins and its timer.
//
//   registerVerifyEnvironmentConformance(label, () => ({ port, folders: { existing, missing, link }, specPath, specFolder, done() }))
//     existing: a workspace folder with nothing in it; missing: a path where nothing is; link: a link to a folder (null when the host
//     cannot make one); specPath: a spec file's path, in the folder specFolder; done(): removes what the fixture made.
//
// Run on the in-memory port (engine/tests/verify-environment-conformance.test.js) and on the Node one
// (scripts/tests/hosts/verify-environment-conformance.test.js), so a proof run over the in-memory port says what the Node port does. The members
// that reach the environment (openClient, openSession, openPageBackend, isolatedReader, verifySpec) are held to the command line's requests
// by the route oracle's verify scenarios, which replay them on the Node port.

const test = require('node:test');
const assert = require('node:assert/strict');
const { VERIFY_RUN_PORTS, READER_HOST_MEMBERS } = require('../../../../../../plugins/model-apps/engine/contract/app-verify-ports.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const KEY = { environment: ORIGIN, appUniqueName: 'contoso_app' };

function registerVerifyEnvironmentConformance(label, makeFixture) {
  const run = (name, body) => test(`${label}: verify environment: ${name}`, async () => {
    const fixture = await makeFixture();
    try {
      await body(fixture);
    } finally {
      await fixture.done();
    }
  });

  run('every member of the contract is a function', ({ port }) => {
    for (const member of VERIFY_RUN_PORTS) assert.equal(typeof port[member], 'function', member);
  });

  run('readerHost() answers every hand-in of the reader as a function, the same object at each call', ({ port }) => {
    const host = port.readerHost();
    for (const member of READER_HOST_MEMBERS) assert.equal(typeof host[member], 'function', member);
    assert.equal(port.readerHost(), host);
  });

  run('checkWorkspace accepts a folder that exists', ({ port, folders }) => {
    assert.doesNotThrow(() => port.checkWorkspace(folders.existing));
  });

  run('checkWorkspace answers a path where nothing is as uninspectable, the reason the run reads as no baseline', ({ port, folders }) => {
    assert.throws(() => port.checkWorkspace(folders.missing), (err) => err instanceof Error && err.reason === 'uninspectable');
  });

  run('checkWorkspace refuses a link, for a reason that is not uninspectable', ({ port, folders }) => {
    if (folders.link === null) return;
    assert.throws(() => port.checkWorkspace(folders.link), (err) => err instanceof Error && err.reason === 'link');
  });

  run('workspaceRefusal answers the Error it is given, and an Error for anything else', ({ port }) => {
    const err = new Error('refused');
    assert.equal(port.workspaceRefusal(err), err);
    const made = port.workspaceRefusal('refused');
    assert.ok(made instanceof Error);
    assert.equal(made.message, 'refused');
  });

  run('environmentOrigin answers the canonical origin of an environment URL, and null for anything else', ({ port }) => {
    assert.equal(port.environmentOrigin('https://Contoso.CRM.dynamics.com/'), ORIGIN);
    assert.equal(port.environmentOrigin(ORIGIN), ORIGIN);
    assert.equal(port.environmentOrigin(`${ORIGIN}/api/data/v9.2/`), null);
    assert.equal(port.environmentOrigin('https://contoso.example.com'), null);
  });

  run('clientAuth answers a { getToken } and an empty auth as they are', ({ port }) => {
    const getToken = async () => 'token';
    assert.equal(port.clientAuth({ getToken }).getToken, getToken);
    assert.equal(port.clientAuth({}).getToken, undefined);
  });

  run('specFolder answers the folder of the spec file', ({ port, specPath, specFolder }) => {
    assert.equal(port.specFolder(specPath), specFolder);
  });

  run('a workspace with no records, or none at all, has no baseline and the empty view of managed bindings', ({ port, folders }) => {
    for (const workspaceDir of [folders.existing, folders.missing]) {
      assert.ok(!port.readBaseline(workspaceDir, KEY), workspaceDir);
      assert.deepEqual(port.readVerifyManifest({ workspaceDir, ...KEY, solutionUniqueName: 'contoso_solution' }), { revision: 0, groups: [], pending: [], invalid: [] });
    }
  });

  run('a timer the reader clears before it is due never fires', async ({ port }) => {
    const host = port.readerHost();
    let fired = false;
    const timer = host.setTimer(() => { fired = true; }, () => 5);
    host.clearTimer(timer);
    // Not unref'd: with the cleared timer gone, this wait is all that keeps the event loop alive until the assertion runs.
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(fired, false);
  });
}

module.exports = { registerVerifyEnvironmentConformance };

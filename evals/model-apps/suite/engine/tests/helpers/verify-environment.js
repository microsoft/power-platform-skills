'use strict';
// A memory environment for app.verify (engine/contract/app-verify-ports.js): every member the verify run takes, none of which touches a
// folder, a socket or a clock. Pure, so a bare realm can load it too.
//
//   memoryVerifyEnvironment(overrides?, machine?)   the members, each replaced by the override of the same name when one is given;
//                                                   `machine` ({ folders, links }) the folders checkWorkspace knows
//   memoryReaderHost(overrides?)          what its readerHost() answers: the reader's hand-ins, likewise
//
// Held to the same conformance cases as the Node environment (port-conformance/verify-environment.js).
//
// The defaults answer an app with nothing to compare: verifySpec reports `{ ok: true, checks: [], missing: [] }`, the workspace holds no
// baseline and no bindings, the session's SDK and the page backend are empty objects. A test hands in the members its case is about —
// most often verifySpec (the report) and openClient (it sees the run's `auth`, so the tokens the engine handed over).

const { VERIFY_RUN_PORTS } = require('../../../../../../plugins/model-apps/engine/contract/app-verify-ports.js');
const { dataverseOrigin } = require('../../../../../../plugins/model-apps/engine/contract/dataverse-origin.js');

const unread = (name) => () => { throw new Error(`memory verify environment: ${name} was not expected to be read`); };

function memoryReaderHost(overrides = {}) {
  const host = {
    readTranslationLabels: unread('readTranslationLabels'),
    readLiveForm: unread('readLiveForm'),
    readLiveDashboard: unread('readLiveDashboard'),
    readLiveRule: unread('readLiveRule'),
    readLiveBpf: unread('readLiveBpf'),
    configurationCheck: () => () => [],
    parseUrlFacts: () => ({}),
    ambientThemeRunFor: () => undefined,
    // No clock: a memory timer never fires (its delay is not asked for), and clearing it is a no-op.
    setTimer: () => ({}),
    clearTimer: () => {},
    ...overrides,
  };
  return host;
}

// A folder the memory machine has: `folders` exist, `links` are links; any other path does not exist, which checkWorkspace answers as
// the Node host does (an error whose `reason` is 'uninspectable', which the run reads as a folder with no baseline).
function memoryCheckWorkspace({ folders = [], links = [] } = {}) {
  return (workspaceDir) => {
    if (links.includes(workspaceDir)) throw Object.assign(new Error(`refusing to use ${workspaceDir} as an output directory: its final component is a symbolic link or junction`), { reason: 'link', code: 'UNSAFE_OUTPUT' });
    if (!folders.includes(workspaceDir)) throw Object.assign(new Error(`refusing to use ${workspaceDir} as an output directory: it could not be inspected (ENOENT)`), { reason: 'uninspectable', code: 'UNSAFE_OUTPUT' });
  };
}

// `machine` ({ folders, links }) is the memory machine's folders (memoryCheckWorkspace). Its workspaces hold no records: no baseline, and the
// empty view of managed bindings (engine/managed/declared-store-read.js readVerifyManifest for a workspace with no store).
function memoryVerifyEnvironment(overrides = {}, machine = {}) {
  const readerHost = memoryReaderHost();
  const environment = {
    checkWorkspace: memoryCheckWorkspace(machine),
    workspaceRefusal: (error) => (error instanceof Error ? error : new Error(String(error))),
    clientAuth: (auth) => auth,
    openClient: (env, auth) => ({ env, auth }),
    openSession: async () => ({ sdk: {}, dispose() {} }),
    openPageBackend: () => ({}),
    environmentOrigin: (env) => dataverseOrigin(env),
    readBaseline: () => null,
    readVerifyManifest: () => ({ revision: 0, groups: [], pending: [], invalid: [] }),
    // The folder part of the path, on either separator, as Node's path.dirname answers for a spec file's path.
    specFolder: (specPath) => specPath.replace(/[\\/][^\\/]*$/, ''),
    isolatedReader: () => unread('isolatedReader'),
    readerHost: () => readerHost,
    verifySpec: async () => ({ ok: true, checks: [], missing: [] }),
    ...overrides,
  };
  return environment;
}

// Every member fails the test when it is called (`fail` is the test's assert.fail): for a case the run must refuse before it asks the
// environment anything.
function untouchedVerifyEnvironment(fail) {
  return Object.fromEntries(VERIFY_RUN_PORTS.map((name) => [name, () => fail(`${name}: the environment was asked`)]));
}

// app.verify's run stood in by `run` for the length of `body()`, and its port calls emptied, so the engine binds nothing of the
// environment: for a test of the engine's boundary — what it makes of an answer, a warning or a token read — that needs answers and warnings
// no verification gives (a Map, a typed array, an Error as a warning). As engine-services.test.js watches a run, on the module's export.
async function withVerifyRun(run, body) {
  const op = require('../../../../../../plugins/model-apps/engine/operations/app-verify.js');
  const own = op.run;
  const calls = op.calls;
  op.run = run;
  op.calls = {};
  try {
    return await body();
  } finally {
    op.run = own;
    op.calls = calls;
  }
}

module.exports = { memoryVerifyEnvironment, memoryReaderHost, untouchedVerifyEnvironment, withVerifyRun };

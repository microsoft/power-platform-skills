'use strict';
// A memory environment for app.verify (engine/contract/app-verify-ports.js): every member the verify run takes, none of which touches a
// folder, a socket or a clock. Pure, so a bare realm can load it too.
//
//   memoryVerifyEnvironment(overrides?)   the members, each replaced by the override of the same name when one is given
//   memoryReaderHost(overrides?)          what its readerHost() answers: the reader's hand-ins, likewise
//
// The defaults answer an app with nothing to compare: verifySpec reports `{ ok: true, checks: [], missing: [] }`, the workspace holds no
// baseline and no bindings, the session's SDK and the page backend are empty objects. A test hands in the members its case is about —
// most often verifySpec (the report) and openClient (it sees the run's `auth`, so the tokens the engine handed over).

const { VERIFY_RUN_PORTS } = require('../../contract/app-verify-ports.js');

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
    // No clock: a memory timer never fires, and clearing it is a no-op.
    setTimer: () => ({}),
    clearTimer: () => {},
    ...overrides,
  };
  return host;
}

function memoryVerifyEnvironment(overrides = {}) {
  const readerHost = memoryReaderHost();
  const environment = {
    checkWorkspace: () => {},
    workspaceRefusal: (error) => error,
    openClient: (env, auth) => ({ env, auth }),
    openSession: async () => ({ sdk: {}, dispose() {} }),
    openPageBackend: () => ({}),
    environmentOrigin: (env) => String(env),
    readBaseline: () => undefined,
    readVerifyManifest: () => undefined,
    specFolder: () => '.',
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
  const op = require('../../operations/app-verify.js');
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

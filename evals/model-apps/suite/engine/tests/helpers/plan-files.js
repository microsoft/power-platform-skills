'use strict';
// A `files` port for the `app.plan` operation (engine/contract/app-plan-ports.js) over a test's own build. The plan runs in the
// engine as it does on the command line (engine/build/plan-run.js, plan-body.js); only the build's phases are the test's:
//
//   planFiles({ build: (command) => ({ ok: true, phases: [] }) })
//
// `build(command)` answers what the phases answered — the plan's payload, whose `ok` is the plan's — or throws. `command` is what
// the phases were handed: { env, spec, workspaceDir, previewPush } as the plan host was made with them, and `opts`, the options the
// plan body ran the phases with. `fail`, when given, is thrown as it is by the plan host's construction, before any phase runs.
// `report` receives the plan's progress text. `sources`, when given, are the app-folder paths (relative, `/`-separated) of the
// source files present: a page code file or web resource contentPath the spec names that is not among them is reported missing, as
// the Node check reports it; without `sources` every named source is present. Every other method answers as a clean workspace does:
// no receipt, no legacy copy, no earlier apply.

const { createContentHash } = require('../../../../../../plugins/model-apps/engine/state/content-hash.js');

function planFiles(options = {}) {
  const { build = () => ({ ok: true }), report = () => {}, sources } = options;
  const fails = Object.prototype.hasOwnProperty.call(options, 'fail');
  const present = Array.isArray(sources)
    ? createContentHash({
      sha256: () => { throw new Error('the memory plan files hash nothing'); },
      resolveAppSource: (appDir, rel) => {
        if (!sources.includes(rel)) throw new Error('is not in the app folder');
        return `${appDir}/${rel}`;
      },
    })
    : null;
  let runs = 0;
  return {
    report,
    appSourceFileErrors: (spec, appDir) => (present ? present.appSourceFileErrors(spec, appDir) : []),
    acknowledgeQuarantines: (workspaceDir, raw) => {
      // A clean workspace holds no quarantine, so any id named is one it does not hold (host/configuration-create-guard.js).
      if (String(raw || '').split(',').some((id) => id.trim())) throw Object.assign(new Error('configuration-create-approval-stale: no such quarantine'), { code: 'configuration-create-approval-stale' });
      return { quarantineIds: [] };
    },
    assertConfigurationCreatesClear: () => {},
    assertLegacyConfigurationCopiesClean: () => {},
    lastApplied: () => () => undefined,
    contentReaderFor: () => () => null,
    annotateContentHashes: (spec) => spec,
    runId: () => `memory-run-${++runs}`,
    creates: () => null,
    connections: () => undefined,
    publicationBarrier: () => null,
    openPlanHost: (env) => ({
      make: async (request) => {
        if (fails) throw options.fail;
        const built = {
          made: { cleanup() {} },
          runBuild: async (spec, opts) => build({ env, spec, workspaceDir: request.workspaceDir, previewPush: request.previewPush, opts }),
          settleOuter: ({ r, thrown }) => (thrown ? thrown.error : r),
        };
        return { built, transport: {}, provisionedLanguages: async () => [] };
      },
    }),
  };
}

// The smallest App Spec every validation profile admits: a plan of it reaches the build's phases.
const planSpec = () => ({
  solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Tasks' },
  entities: [{ schemaName: 'contoso_Task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_Name', displayName: 'Name' } }],
});

module.exports = { planFiles, planSpec };

'use strict';
// The ports of an apply (engine/contract/app-apply-ports.js, plus app.build's `files.appLease`), in memory: one workspace whose lease,
// journal, baseline and changed-only snapshot are entries of a Map, an environment that answers the sign-in check and the language reads,
// and a build (`environment.buildModelApp`) the caller gives. Every call is recorded, in order, as plain data (`trace`): the method, and
// the arguments that are strings, so a run in another realm (helpers/bare-vm.js) compares as data with a run on Node.
//
// The changed-only flow is the smallest one with the real flow's three answers: no-op when the workspace's baseline is the spec it is
// given, the build otherwise (and `full` when there is no baseline yet). What the flow decides in production is engine/build/changed-only.

/**
 * @param {{ build?: (spec: object, opts: object, deps: object) => object, workspace?: Map<string, unknown> }} [options]
 *   `build` answers the build (default: an applied build with no errors); `workspace` is shared between runs (an apply, then an apply again)
 */
function applyPorts({ build = () => ({ ok: true, applied: true, errors: [], warnings: [] }), workspace = new Map() } = {}) {
  const trace = [];
  const text = [];
  const note = (name, ...args) => { trace.push([name, ...args.filter((a) => typeof a === 'string')]); };
  const files = {
    report: (line) => { text.push(line()); return true; },
    appLease: async (scope, fn) => {
      note('files.appLease', scope.workspaceDir, scope.appUniqueName);
      if (workspace.has('lease')) throw Object.assign(new Error('build-locked'), { code: 'build-locked' });
      // A lock a dead build left behind is taken over with a warning, as host/app-operation-lease.js does.
      if (workspace.has('staleLease')) { workspace.delete('staleLease'); scope.warn(`took over a stale build lock of ${scope.appUniqueName}`); }
      workspace.set('lease', scope.appUniqueName);
      try { return await fn(Object.freeze({ appUniqueName: scope.appUniqueName })); } finally { workspace.delete('lease'); note('files.appLease.release'); }
    },
    acknowledgeQuarantines: (dir, raw) => { note('files.acknowledgeQuarantines', dir, raw); return []; },
    assertConfigurationCreatesClear: (dir) => { note('files.assertConfigurationCreatesClear', dir); },
    assertLegacyConfigurationCopiesClean: async (dir) => { note('files.assertLegacyConfigurationCopiesClean', dir); },
    resolvePath: (dir) => `/app/${dir()}`,
    confinedReader: (dir) => { note('files.confinedReader', dir); return () => null; },
    openJournal: (dir) => {
      note('files.openJournal', dir);
      return { path: `${dir}/build-log.jsonl`, statusPath: `${dir}/build-status.json`, record: (e) => note('journal.record', e && e.step), close: (e) => note('journal.close', e && e.status) };
    },
    readBaseline: (dir) => { note('files.readBaseline', dir); return workspace.has('baseline') ? JSON.parse(workspace.get('baseline')) : null; },
    baselineForBuild: (b) => b,
    invalidateSnapshot: (dir) => { note('files.invalidateSnapshot', dir); workspace.delete('snapshot'); },
    persistAppliedBaseline: (r, { spec, workspaceDir }) => {
      note('files.persistAppliedBaseline', workspaceDir);
      if (r && r.ok) { workspace.set('baseline', JSON.stringify(spec)); workspace.set('snapshot', JSON.stringify(spec)); }
    },
    protectedConfigurationFull: () => 'protected configuration is in play',
  };
  const environment = {
    // `admit` is a real entry pair's (engine/build/entry-pair.js), made only when an apply that grants asks for it, so an apply that grants
    // nothing (and a run in another realm) loads nothing more than before.
    openEntry: (binding) => {
      let pair;
      return { seal: () => {}, run: () => {}, admit: (spec, deps) => (pair || (pair = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js').entriesOver(async () => ({})).createEngineEntry(binding))).admit(spec, deps) };
    },
    transport: (env) => { note('environment.transport', env); return {}; },
    dataverseRequest: async (envUrl, method, apiPath) => { note('request', method, apiPath); return { UserId: 'user', OrganizationId: 'org' }; },
    readProvisionedLanguages: async (env) => { note('environment.readProvisionedLanguages', env); return [1033]; },
    readOrgLanguageCode: async (env) => { note('environment.readOrgLanguageCode', env); return 1033; },
    preflightAuth: async (env, { request }) => { note('environment.preflightAuth', env); await request(env, 'GET', 'WhoAmI'); return { ok: true }; },
    resolveAuthoringLanguage: async ({ envUrl }) => { note('environment.resolveAuthoringLanguage', envUrl); return 1033; },
    probeWorkspaceBinding: () => null,
    dataverseOrigin: (env) => env,
    appUniqueName: (spec) => spec.app.uniqueName || spec.app.name,
    gates: () => ({ workflow: () => false, managed: () => false }),
    make: async (input) => {
      note('environment.make', input.route, input.env);
      return {
        made: { sdk: {}, provisionSdk: {}, cleanup: () => note('made.cleanup') },
        settle: async () => { note('built.settle'); return { status: 'settled', cleanup: [] }; },
        settleOuter: async ({ r }) => r,
      };
    },
    makeGenpageSdk: () => ({ dispose: async () => [] }),
    verifySpec: async () => ({ ok: true }),
    inlineVerifyReader: () => ({}),
    engineBuildDeps: (built, run, { journal }) => ({ journal }),
    validateForBuild: () => ({ ok: true, errors: [] }),
    runChangedOnlyApply: async ({ spec, opts, deps }) => {
      const kept = workspace.has('snapshot') ? workspace.get('snapshot') : null;
      if (kept === JSON.stringify(spec)) { note('changedOnly.noop'); return { ok: true, changedOnly: { decision: 'noop' }, errors: [], warnings: [] }; }
      note('changedOnly.full');
      workspace.delete('snapshot');
      const r = await deps.buildModelApp(spec, opts, deps.buildDeps);
      return { ...r, changedOnly: { decision: 'full' } };
    },
    resolveLiveIdentity: async () => ({ orgId: 'org' }),
    buildModelApp: async (spec, opts, deps) => {
      note('environment.buildModelApp', opts.apply === true ? 'apply' : 'plan');
      const r = await build(spec, opts, deps);
      if (deps.journal) deps.journal.close({ status: r.ok ? 'ok' : 'halt' });
      return r;
    },
    discoverOpDiffState: async () => ({}),
  };
  return { files, environment, trace, text, workspace };
}

module.exports = { applyPorts };

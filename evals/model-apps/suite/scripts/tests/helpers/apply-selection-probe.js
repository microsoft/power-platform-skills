'use strict';
// Which implementation an apply selects, observed (apply-pins.test.js): the retained exports run in a child process whose stderr
// writer, `path.resolve` and envelope maker are replaced by tagged pass-through wrappers, and whose inputs replace them again while they
// are being read. A JavaScript call reads its callee before it evaluates its arguments, so the code before the apply moved called the
// implementation in place BEFORE the argument was read; a port that evaluates the argument first calls the one the argument installed.
// The answer names the implementation each call reached, with the value it reached it with:
//
//   writer     runBuildCommand's `⚠ <auth.error>` line, whose message installs a new stderr writer while it is formatted.
//   resolve    runBuildCommand's app folder, whose `opts.appDir` getter installs a new path.resolve while it is read.
//   envelope   runChangedOnlyApply's baseline envelope, whose identity's `orgId` getter installs a new maker on each read.
//
//   node apply-selection-probe.js <workdir>   prints one JSON line

const fs = require('fs');
const path = require('path');

const workDir = fs.realpathSync.native(process.argv[2]);
process.chdir(workDir);
const out = {};
const STOP = Object.assign(new Error('the probe stops the apply here'), { probeStop: true });

// Replaced on their modules before the entry loads, as the entry takes them at its import or at its first call: the identity check
// answers inconclusive (an apply goes on with a warning), the authoring language is settled, and the app folder's reader ends the run.
const auth = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const realWrite = process.stderr.write;
const writerTagged = (tag) => function write(chunk, ...rest) {
  if (typeof chunk === 'string' && chunk.startsWith('⚠ probe:')) {
    out.writer = { tag, line: chunk, receiver: this === process.stderr ? 'stderr' : typeof this };
    return true;
  }
  return Reflect.apply(realWrite, this, [chunk, ...rest]);
};
const message = { toString() { process.stderr.write = writerTagged('installed-while-formatting'); return 'probe: the identity check was inconclusive'; } };
auth.preflightAuth = async () => ({ ok: false, inconclusive: true, error: message });
require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js').resolveAuthoringLanguage = async () => 1033;
require('../../../../../../plugins/model-apps/scripts/host/deployed-baseline.js').confinedReader = (dir) => { out.confinedReader = path.relative(workDir, dir); throw STOP; };

const entry = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');
const flow = require('../../../../../../plugins/model-apps/scripts/host/changed-only-flow.js');
const snap = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot.js');

async function writerAndResolve() {
  const realResolve = path.resolve;
  const resolveTagged = (tag) => function resolve(...args) {
    if (args.length === 1 && args[0] === 'probe-app') out.resolve = { tag, value: path.relative(workDir, Reflect.apply(realResolve, this, args)), receiver: this === path ? 'path' : typeof this };
    return Reflect.apply(realResolve, this, args);
  };
  let appDirReads = 0;
  const opts = {
    apply: true,
    get appDir() { appDirReads += 1; path.resolve = resolveTagged(`installed-by-read-${appDirReads}`); return 'probe-app'; },
  };
  const workspaceDir = path.join(workDir, 'workspace');
  fs.mkdirSync(workspaceDir, { recursive: true });
  process.stderr.write = writerTagged('selected-first');
  path.resolve = resolveTagged('selected-first');
  try {
    await entry.runBuildCommand({ env: 'https://contoso.crm.dynamics.com', spec: SPEC, workspaceDir, opts, changedOnly: false });
    out.stopped = false;
  } catch (err) {
    out.stopped = err === STOP ? true : String(err && err.message).slice(0, 200);
  } finally {
    process.stderr.write = realWrite;
    path.resolve = realResolve;
  }
  out.appDirReads = appDirReads;
}

async function envelope() {
  const realMake = snap.makeEnvelope;
  let orgIdReads = 0;
  const makerTagged = (tag) => function makeEnvelope(...args) {
    out.envelope = { tag, orgIdReadsAtCall: orgIdReads, identity: args[0], receiver: this === snap ? 'module' : typeof this };
    return Reflect.apply(realMake, this, args);
  };
  const live = { envUrl: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_probe', appId: null, appIdKnown: true };
  Object.defineProperty(live, 'orgId', { enumerable: true, get() { orgIdReads += 1; snap.makeEnvelope = makerTagged(`installed-by-read-${orgIdReads}`); return 'org-probe'; } });
  const workspaceDir = path.join(workDir, 'changed-only');
  fs.mkdirSync(workspaceDir, { recursive: true });
  const spec = {
    solution: { uniqueName: 'S', publisherPrefix: 'new' },
    app: { name: 'App', icon: 'i1' },
    appShell: { areas: [{ label: 'M', groups: [{ subAreas: [{ page: 'overview' }] }] }] },
    entities: [{ schemaName: 'new_x', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
    views: [], charts: [], forms: [], commands: [], dashboards: [], webResources: [],
    pages: [{ key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'overview.tsx' } }],
    ai: {}, sampleData: {},
  };
  snap.makeEnvelope = makerTagged('selected-first');
  try {
    const r = await flow.runChangedOnlyApply({ spec, opts: { workspaceDir, apply: true }, deps: {
      log: () => {},
      buildModelApp: async () => ({ ok: true, dryRun: false, created: { app: 'app-probe', pages: { overview: 'page-probe' } }, verify: { ok: true } }),
      buildDeps: {},
      readContent: (rel) => (rel === 'overview.tsx' ? 'v1' : null),
      resolveLiveIdentity: async () => live,
    } });
    out.changedOnly = r && r.changedOnly ? r.changedOnly.decision : null;
  } finally {
    snap.makeEnvelope = realMake;
  }
}

const SPEC = {
  schemaVersion: 2,
  solution: { uniqueName: 'ContosoProbe', displayName: 'Contoso Probe', publisherPrefix: 'contoso' },
  app: { name: 'Probe', uniqueName: 'contoso_probe', description: 'Projects' },
  entities: [{ schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Plan', subAreas: [{ entity: 'contoso_project' }] }] }] },
};

(async () => {
  await writerAndResolve();
  await envelope();
  process.stdout.write(`${JSON.stringify(out)}\n`);
})().catch((err) => { process.stderr.write(`${err && err.stack ? err.stack : err}\n`); process.exitCode = 1; });

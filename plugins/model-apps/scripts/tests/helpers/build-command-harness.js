'use strict';
// The build command (build-model-app.js main), loaded over its real modules — the build lease's included — with doubles for what reaches an
// environment or the SDK (helpers/cli-harness.js): the auth check, the language read, the SDK's factory and its HTTP client, the journal, the
// engine, the verify and the baseline writer.
//
// Each double is handed `held()`, which answers whether the app's build lock is on disk right now. What the command prints goes through the real
// printer (emitResult), whose process exit is the harness's: `printed` says what it printed and whether the lock was still there at that moment.
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./temp-dirs.js');
const { loadCli } = require('./cli-harness.js');
const { seamRequires, seamInUse } = require('./old-route-seam.js');
const { engineAnswer, engineBody } = require('./engine-answer.js');
const { sha256 } = require('../../../engine/support/hash.js');
const realEntityProvision = require('../../lib/entity-provision.js');
const realSdkBuild = require('../../lib/sdk-build.js');
const realBaseline = require('../../lib/deployed-baseline.js');

const SCRIPTS = path.join(__dirname, '..', '..');
const ENV = 'https://contoso.crm.dynamics.com';

// The empty environment the engine route's sends are answered by, made on the first send. route-oracle-org.js makeOrg loads the fake
// itself, after setting the id source its recordings depend on, and refuses once the fake was loaded first; a test file that loaded the fake
// itself (helpers/fake-lifecycle-org.js) gets the same empty environment from it directly.
function emptyOrg() {
  if (require.cache[require.resolve('./fake-lifecycle-org.js')]) return require('./fake-lifecycle-org.js').createLifecycleOrg({ origin: ENV });
  return require('./route-oracle-org.js').makeOrg();
}

// An app folder holding `spec`, and the workspace the command makes beside it. `lock` is the app's build lock, named here the way the lease names it
// (its app unique name, lower-cased, hashed) rather than asked of the lease, so that a test using it runs on a build that has no lease at all.
function appFolder(spec) {
  const appDir = path.join(makeTempDir('build-command-'), 'app');
  fs.mkdirSync(appDir, { recursive: true });
  const specPath = path.join(appDir, 'app-spec.json');
  fs.writeFileSync(specPath, JSON.stringify(spec));
  const workspaceDir = path.join(appDir, '.maker-workspace');
  const app = realSdkBuild.appUniqueName(spec);
  return { appDir, specPath, workspaceDir, lock: path.join(workspaceDir, `app-build.${sha256(app.toLowerCase())}.lock`) };
}

// The command for `folder`'s spec, with `--apply` (unless `apply` is false: a dry run) and `argv`, and these doubles — each optional, each
// handed `held` first:
//   auth(held)              what the auth check answers (else `{ ok: true }`);
//   language(held)          the authoring language (else 1033);
//   makeSdk(held)           called as the SDK is made; it may throw;
//   openJournal(held)       called as the journal is opened (the real one is opened after it); it may throw;
//   engine(held, opts)      the engine (runSdkBuild) — `opts` is what buildModelApp hands it — and what it answers (else a success);
//   verify(held)            the inline verify (else a pass);
//   writeBaseline(held)     called as the baseline is written (the real one is written after it); it may throw;
//   live                    the live identity a --changed-only apply reads for the app (else the real read, which asks the environment);
//   modules                 further modules the command loads, by the id it requires them with (a test-loader fixture, never a production hook);
//   oldRouteSeam            true: the build runs on the old route seam (helpers/old-route-seam.js), whose doubles the ones above are;
//                           false: on the host the invocation chooses, as a maker's run has it. Defaults to whether this test file opted
//                           into the seam (useOldRouteSeam).
// `calls` lists, in order, which doubles ran.
function command(folder, { argv = [], apply = true, auth, language, makeSdk, openJournal, engine, verify, writeBaseline, live, modules = {}, oldRouteSeam = seamInUse() } = {}) {
  const held = () => fs.existsSync(folder.lock);
  const authCli = loadCli(path.join(SCRIPTS, 'lib', 'dataverse-auth.js'));
  const printed = { at: null, ok: null, heldThen: null, payload: null };
  const calls = [];
  const note = (what) => { calls.push(what); return held(); };
  const sdk = { initWorkspace: async () => {}, queryRecords: async () => [] };
  // On the engine route the SDK is made by the engine host's bases part (host/build-root-bases.js), not by the command's './lib/maker-sdk.js':
  // the host fixture names each preparation 'bases' as it starts, so the `sdk` double is called there and a throw from it is the bases' failure.
  // The host's root parts send on their own socket (helpers/engine-answer.js), answered by an empty environment of the stateful fake
  // (helpers/route-oracle-org.js makeOrg): the reads the root makes before the build body (the destructive-apply probe, the solution's
  // discovery) find nothing, and the body is the test's `engine` double, so no write reaches it unless that double sends one.
  const hostTrace = { push: (what) => { if (what === 'bases') { note('sdk'); if (makeSdk) makeSdk(held); } } };
  // A test that loads its own engine host (helpers/engine-entry-route.js) answers that host's socket itself.
  const seam = seamRequires(oldRouteSeam);
  const onEngine = Object.keys(seam).length === 0 && !Object.hasOwn(modules, './host/engine-build-host.js');
  let made = null;
  const org = () => (made || (made = emptyOrg()));
  const answered = onEngine ? engineAnswer((req) => org().request(req), { trace: hostTrace }) : null;
  const requires = {
    './lib/dataverse-auth.js': {
      ...authCli.exports,
      preflightAuth: async (env, opts = {}) => {
        note('auth');
        if (opts.request) await opts.request(env, 'GET', 'WhoAmI', null, { includeHeaders: true, ...opts.transport }).catch(() => {});
        return auth ? auth(held) : { ok: true };
      },
      // The engine route's bootstrap sends the sign-in check's WhoAmI through this (host/build-host-select.js engineBootstrap): the same
      // fake environment answers it. Every other read through it is refused, as the client below refuses it.
      dataverseRequest: async (env, method, endpoint) => {
        if (!onEngine || method !== 'GET' || endpoint !== 'WhoAmI') throw new Error('the build-command harness sends no request');
        const res = await org().request({ url: `${env}/api/data/v9.2/WhoAmI`, method, headers: {} });
        return { status: res.statusCode, data: JSON.parse(String(res.body)), headers: res.headers || {} };
      },
      emitResult: (ok, payload) => { printed.ok = ok; printed.payload = payload; printed.heldThen = held(); printed.at = calls.length; authCli.exports.emitResult(ok, payload); },
    },
    './lib/entity-provision.js': { ...realEntityProvision, resolveAuthoringLanguage: async () => { note('language'); return language ? language(held) : 1033; } },
    // The build command attaches the configuration create bridge (lib/configuration-create-bridge.js) to the SDK of every apply
    // that declares configuration, and the bridge requires a client with `post`. This harness mocks the engine, so no request is
    // ever sent; both methods throw to prove that.
    './lib/sdk-http-client.js': {
      createAzHttpClient: () => ({
        get: async () => { throw new Error('the build-command harness sends no request'); },
        post: async () => { throw new Error('the build-command harness sends no request'); },
      }),
      SQL_DEADLOCK_VICTIM: /Sql Number: 1205/,
    },
    './lib/maker-sdk.js': {
      createNodeWorkspaceStorage: (dir) => ({ dir }),
      createMakerSdk: () => { note('sdk'); if (makeSdk) makeSdk(held); return sdk; },
    },
    './lib/sdk-build.js': { ...realSdkBuild, runSdkBuild: async (s, o) => { note('engine'); return engine ? engine(held, o) : { ok: true, dryRun: false, created: {} }; } },
    './lib/genpage-sdk.js': { ...require('../../lib/genpage-sdk.js'), makeGenpageSdk: () => ({ dispose: async () => ({ left: [] }) }) },
    './lib/verify-spec.js': { ...require('../../lib/verify-spec.js'), verifySpec: async () => { note('verify'); return verify ? verify(held) : { ok: true, checks: [], missing: [] }; } },
    './lib/deployed-baseline.js': { ...realBaseline, writeBaseline: (...a) => { note('baseline'); if (writeBaseline) writeBaseline(held); return realBaseline.writeBaseline(...a); } },
  };
  if (live) {
    requires['./lib/changed-only-flow.js'] = { ...require('../../lib/changed-only-flow.js'), resolveLiveIdentity: async () => live };
  }
  if (openJournal) {
    const realJournal = require('../../lib/build-journal.js');
    requires['./lib/build-journal.js'] = { ...realJournal, openJournal: (...a) => { note('journal'); openJournal(held); return realJournal.openJournal(...a); } };
  }
  Object.assign(requires, seam);
  if (answered) Object.assign(requires, answered.host().modules, engineBody(requires));
  // Copied as descriptors, so a module given as a getter is read each time the command requires it (a test can see when that is).
  Object.defineProperties(requires, Object.getOwnPropertyDescriptors(modules));
  const cli = loadCli(path.join(SCRIPTS, 'build-model-app.js'), {
    argv: ['--env', ENV, '--spec', `@${folder.specPath}`, ...(apply ? ['--apply'] : []), ...argv],
    env: { PATH: path.dirname(process.execPath), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    requires,
  });
  return { cli, authCli, printed, calls, held, answered };
}

// What main() does with its outcome: a printed result ends the process (the harness's exit throws, with its code); an error it throws goes to
// main().catch, which prints it the same way — the harness has no main().catch, so the error itself is the rejection, and `heldThen` says whether
// the lock was still there when it came.
async function settle(run) {
  if (run.answered) run.answered.install();
  try {
    await run.cli.main();
    return { returned: true };
  } catch (e) {
    return e && e.exitCode !== undefined ? { exitCode: e.exitCode } : { thrown: e, heldThen: run.held() };
  } finally {
    if (run.answered) run.answered.close();
  }
}

module.exports = { appFolder, command, settle, ENV };

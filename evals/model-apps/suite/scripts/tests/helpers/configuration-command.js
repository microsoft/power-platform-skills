'use strict';
// One run of the build COMMAND (build-model-app.js main) with the SDK it makes itself over the real maker-SDK bundle, for the
// configuration tests (configuration-build-real-bundle.test.js) and for one OS process of their fresh-process tests
// (configuration-command-child.js). Only what reaches outside the process is a double: the transport (`org.request`, behind
// the plugin's own az-token client), the identity checks, the language read, the page backend and telemetry. Each SDK the
// command makes is watched for `initWorkspace`, which reads and writes local files only.
//
// `org` is anything with `origin`, `request(req)` and a `requests` array: the strict in-memory org in the test's process, or a
// proxy that forwards each request to it from a child process. `appDir` is the maker's app folder; the binding store lives
// under it, so a second run over the same folder (in this process or another) meets what the first left there.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { loadCli } = require('./cli-harness.js');
const { engineAnswer } = require('./engine-answer.js');

const SCRIPTS = path.join(PLUGIN_ROOT, 'scripts');

// `--allow-destructive` skips the read-only collision check, whose reads (app modules, forms) the strict org does not model.
// `onStorage(dir)` sees each SDK workspace folder the command makes; `liveIdentity` is the changed-only flow's live identity
// (an object, or a function returning one), none by default.
function runCommand(spec, { org, appDir, apply = true, argv = ['--stage', 'data', '--allow-destructive'], liveIdentity, onStorage } = {}) {
  const realHttp = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
  const realMakerSdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  fs.mkdirSync(appDir, { recursive: true });
  const specPath = path.join(appDir, 'app-spec.json');
  fs.writeFileSync(specPath, JSON.stringify(spec));
  const sdks = [];
  const authCli = loadCli(path.join(SCRIPTS, 'host', 'dataverse-auth.js'));
  // Each SDK the build makes is watched: its workspace folder (`onStorage`), and how often its workspace is prepared with how many
  // requests that sent (`sdks`).
  const makerSdk = {
    ...realMakerSdk,
    createNodeWorkspaceStorage: (dir) => {
      if (onStorage) onStorage(dir);
      return realMakerSdk.createNodeWorkspaceStorage(dir);
    },
    createMakerSdk: (o) => {
      const sdk = realMakerSdk.createMakerSdk(o);
      const seen = { scoped: !!o.solutionUniqueName, inits: 0, requestsAtInit: [] };
      const init = sdk.initWorkspace.bind(sdk);
      sdk.initWorkspace = async () => {
        seen.inits += 1;
        const before = org.requests.length;
        await init();
        seen.requestsAtInit.push(org.requests.length - before);
      };
      sdks.push(seen);
      return sdk;
    },
  };
  // On the engine route (the product's route for an apply) the root's parts send on a socket of their own, not through the client
  // below: that socket is answered by the same org (helpers/engine-answer.js), and the SDKs are made by the engine host's bases part,
  // which is loaded over the same watched maker-SDK module. The sign-in check is a double, so the WhoAmI it sends for the bootstrap's
  // identity (engine/build/host-select.js engineBootstrap) is answered here, never by the org: a run's requests are what the build sent.
  // The engine's connections part reads the connections through its socket, starting with the SDK's organisation lookup
  //   GET <origin>/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType'Default'
  // which the strict org does not model. That read is refused here, as `readConnections` below fails on the command's own read: the
  // binding stays unproven, and the org sees no request it was never asked to model. A 403 from Dataverse is the SDK's failure, not
  // a connectivity refusal (host/sdk-first.js), so pac is never asked, and it is not retried as a 5xx would be.
  const engine = engineAnswer((req) => (/\/RetrieveCurrentOrganization\(/.test(req.url)
    ? { statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'the connections are not read in this test' } }) }
    : org.request(req)), { makerSdk });
  const signIn = {
    preflightAuth: async (env, opts = {}) => {
      if (opts.request) await opts.request(env, 'GET', 'WhoAmI', null, { includeHeaders: true, ...opts.transport }).catch(() => {});
      return { ok: true };
    },
    dataverseRequest: async (env, method, endpoint) => {
      if (method !== 'GET' || endpoint !== 'WhoAmI') throw new Error(`${method} ${endpoint} is not the command's to send on the engine route`);
      return { status: 200, data: { UserId: '00000000-0000-0000-0000-0000000000aa', BusinessUnitId: '00000000-0000-0000-0000-0000000000bb', OrganizationId: '00000000-0000-0000-0000-0000000000cc' }, headers: {} };
    },
  };
  const cli = loadCli(path.join(SCRIPTS, 'build-model-app.js'), {
    argv: ['--env', org.origin, '--spec', `@${specPath}`, ...(apply ? ['--apply'] : []), '--non-interactive', ...argv],
    env: { PATH: path.dirname(process.execPath), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    requires: {
      './host/dataverse-auth.js': { ...authCli.exports, ...signIn },
      // The changed-only flow's live identity (a WhoAmI and an app lookup the org does not model).
      './host/changed-only-flow.js': { ...require('../../../../../../plugins/model-apps/scripts/host/changed-only-flow.js'), resolveLiveIdentity: async () => (typeof liveIdentity === 'function' ? liveIdentity() : liveIdentity || null) },
      './host/entity-provision.js': { ...require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js'), resolveAuthoringLanguage: async () => 1033 },
      // The connections a declared reference may be bound to (build-model-app.js `connections`). The real read asks the Azure CLI for
      // two tokens and then falls back to `pac connection list`: on a signed-in machine that is a real token and a real pac call, on a
      // CI runner a failure. A failed read is what the build already meets there (the binding stays unproven), so it is answered here.
      './list-connections.js': { ...require('../../../../../../plugins/model-apps/scripts/list-connections.js'), readConnections: async () => { throw new Error('the connections are not read in this test'); } },
      './host/sdk-http-client.js': {
        ...realHttp,
        createAzHttpClient: (env, o = {}) => realHttp.createAzHttpClient(env, { ...o, getToken: () => 'test-token-0123456789abcdef', request: (req) => org.request(req), sleep: async () => {} }),
      },
      './host/maker-sdk.js': makerSdk,

      './host/genpage-sdk.js': { ...require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js'), makeGenpageSdk: () => ({ dispose: async () => ({ left: [] }) }) },
      './lib/telemetry/skill-completed.js': { ...require('../../../../../../plugins/model-apps/scripts/lib/telemetry/skill-completed.js'), emitSkillCompleted: async () => {} },
      ...engine.host().modules,
    },
  });
  return (async () => {
    let exitCode;
    let thrown;
    engine.install();
    try {
      await cli.main();
    } catch (e) {
      if (e && e.exitCode !== undefined) exitCode = e.exitCode;
      else thrown = e;
    } finally {
      engine.close();
    }
    let payload;
    try { payload = JSON.parse(authCli.stdoutText()); } catch { payload = undefined; }
    return { org, appDir, sdks, exitCode, thrown, payload, stderr: [...cli.stderr, ...authCli.stderr].join('') };
  })();
}

module.exports = { runCommand };

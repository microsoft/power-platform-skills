'use strict';
// TEST CODE: the build writer (host/sdk-build.js runSdkBuild) called directly, for a test that asks it for some phases and reads what it
// did, over the route a maker's apply takes to it — the REAL vendored SDK over the plugin's own HTTP client and the stateful fake
// environment (helpers/fake-lifecycle-org.js), and the apply's own read-only grant admission first (helpers/grant-admission-for-test.js).
// A writer that grants security privileges takes no other route: it refuses an apply whose grants were not admitted, and it sends every
// grant through a view over the SDK's own HTTP client, so a stand-in SDK with no client of its own cannot grant at all. A test of what
// the security phase sends therefore reads the requests that reached the fake, and the fake's rows after them.
//
// `transport(request)` wraps the fake's transport, for a test that changes one answer (a refusal, a failure) on the way back.
// `failing` replaces methods of the provisioning SDK, for a test of how the build reads a failure the SDK raised (a typed refusal, a local
// error) that no HTTP answer can carry: each entry is `(real) => replacement`, `real` the method it replaces, under `provision` for the SDK
// itself and under `view` for each view the security phase opens over it. A replacement that throws sends nothing, so the view's checks
// still hold for every request the run does send.
const path = require('node:path');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { createLifecycleOrg } = require('./fake-lifecycle-org.js');
const { admitForTest } = require('./grant-admission-for-test.js');
const { makeTempDir } = require('./temp-dirs.js');
// A build of a spec that grants keeps an account of its tables under the config folder (scripts/host/first-build-account.js): never the real home's.
if (!process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR) require('./temp-dirs.js').ownConfigDir();
const { untrackedGrants } = require('./tracked-grants.js');

// A token long enough for the client's scrubber, never sent anywhere: the transport is the fake.
const TOKEN = 'direct-writer-route-token-0123456789';

/**
 * A fake environment and the writer over it.
 * @param {{ org?: object, orgOptions?: object, transport?: (request: Function) => Function }} [options]
 */
function directWriterRoute({ orgOptions, org = createLifecycleOrg(orgOptions), transport, failing } = {}) {
  const request = transport ? transport(org.request) : org.request;
  const asked = []; // every request the client makes, those a test answers itself included
  const client = createAzHttpClient(org.origin, { getToken: () => TOKEN, request: (req) => { asked.push(req); return request(req); }, sleep: async () => {} });
  const appDir = makeTempDir('direct-writer-');

  // The writer's run of `phases` of `spec`, as the apply runs it: admitted first, with the maker's `authorize` keys. Answers the writer's
  // result, the halt it threw, or the admission's refusal, with every request the run sent (admission's reads included).
  async function apply(spec, { phases, authorize = [], ...opts } = {}) {
    const mark = org.mark();
    asked.length = 0;
    const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('direct-sdk-')), instanceUrl: org.origin, httpClient: client, solutionUniqueName: spec.solution.uniqueName, languageCode: 1033 });
    const provisionSdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(path.join(appDir, '.maker-workspace')), instanceUrl: org.origin, httpClient: client, languageCode: 1033, createRecovery: 'adoptExact' });
    await provisionSdk.initWorkspace();
    const provision = failing ? withFailing(provisionSdk, failing) : provisionSdk;
    const buildOpts = { apply: true, phases, appDir, preResolvedLanguageCode: 1033, ...opts };
    const admitted = await admitForTest(spec, buildOpts, client, org.origin, authorize);
    if (admitted.refusal) return { refusal: admitted.refusal, sent: org.since(mark) };
    try {
      const result = await (admitted.runBuild || runSdkBuild)(spec, { ...admitted.opts, sdk, provisionSdk: provision });
      // Whatever a test is about: no run ends well that gave a role access on a table the last read does not cover.
      const untracked = result && result.ok ? untrackedGrants(org, spec, asked) : [];
      if (untracked.length) throw new Error(`access the last read of the tables' ids does not cover: ${untracked.join(', ')}`);
      return { result, sent: org.since(mark) };
    } catch (error) {
      return { error, sent: org.since(mark) };
    }
  }

  return { org, client, apply };
}

function withFailing(real, { provision = {}, view = {} }) {
  const over = (target, methods) => Object.assign(Object.create(target), Object.fromEntries(Object.entries(methods).map(([name, make]) => [name, make(typeof target[name] === 'function' ? target[name].bind(target) : undefined)])));
  return over(real, { withTransport: () => (wrap) => over(real.withTransport(wrap), view), ...provision });
}

// The writes among `sent`, as `METHOD path`.
const writesOf = (sent) => sent.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`);

module.exports = { directWriterRoute, writesOf };

'use strict'; // @test area=build layer=root kind=behaviour

const assert = require('node:assert/strict');
const test = require('node:test');
const { appFiles, command, watch } = require('../helpers/build-command-capture.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createConfigOrg } = require('../helpers/fake-config-org.js');
const { spec } = require('../helpers/route-oracle-org.js');
const maker = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const pages = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const verify = require('../../../../../../plugins/model-apps/scripts/host/verify-spec.js');
const barrier = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const observer = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const configuration = require('../../../../../../plugins/model-apps/scripts/host/configuration-transport.js');
const { isTranslationExport } = require('../../../../../../plugins/model-apps/scripts/host/translation-labels.js');

function kit(t) {
  const trace = [];
  const sdks = [];
  watch(t, barrier, 'createPublicationBarrier', () => trace.push('barrier'));
  watch(t, observer, 'createAttemptSendObserver', () => trace.push('observer'));
  watch(t, maker, 'createMakerSdk', () => trace.push('sdk'), (sdk, [opts]) => {
    sdks.push(opts);
    watch(t, sdk, 'initWorkspace', () => trace.push('init'));
    watch(t, sdk, 'dispose', () => trace.push('dispose SDK'));
  });
  return { trace, sdks };
}

test('today standalone verify makes one send-once client and shares it with its reader and lazy page backend, without either build gate', async (t) => {
  const { trace, sdks } = kit(t);
  const org = createLifecycleOrg();
  const files = appFiles(spec());
  watch(t, pages, 'makeGenpageSdk', ([, opts]) => {
    trace.push('page backend');
    assert.equal(opts.httpClient, run.cliClients[0].client);
  }, (backend) => watch(t, backend, 'dispose', () => trace.push('dispose page backend')));
  watch(t, verify, 'verifySpec', () => trace.push('verify'));
  const run = command('verify-model-app.js', {
    org, trace, argv: ['--env', org.origin, '--spec', `@${files.specPath}`],
  });
  const result = await run.run();
  assert.equal(result.exit, 1, 'the fake has no deployed app yet');
  assert.match(result.payload.missing.join(' '), /app/);
  assert.deepEqual(trace, ['transport', 'client', 'sdk', 'init', 'page backend', 'verify', 'dispose page backend', 'dispose SDK', 'exit 1']);
  const [{ opts, client }] = run.cliClients;
  assert.equal(opts.request, run.offline.request);
  assert.equal(opts.sendOnce, isTranslationExport);
  assert.equal(sdks[0].httpClient, client);
  assert.deepEqual(org.unexpected, []);
});

test('today standalone connection-reference create makes a configuration send-once client before its SDK, without either build gate', async (t) => {
  const { trace, sdks } = kit(t);
  const org = createConfigOrg();
  const run = command('create-connection-reference.js', {
    org, trace,
    argv: [org.origin, 'contoso_sharepoint', '/providers/Microsoft.PowerApps/apis/shared_sharepointonline'],
    request(req, endpoint) {
      if (req.method === 'GET' && endpoint === '/connectionreferences') trace.push('lookup');
      if (req.method === 'POST' && endpoint === '/connectionreferences') trace.push('send');
    },
  });
  const result = await run.run();
  assert.equal(result.exit, 0, result.stderr);
  assert.equal(result.payload.logicalName, 'contoso_sharepoint');
  assert.deepEqual(trace, ['transport', 'client', 'sdk', 'init', 'lookup', 'send', 'dispose SDK', 'exit 0']);
  const [{ opts, client }] = run.cliClients;
  assert.equal(opts.request, run.offline.request);
  assert.equal(opts.sendOnce, configuration.configurationSendOnce);
  assert.notEqual(sdks[0].httpClient, client, 'the command passes its noting wrapper, not the bare client');
  assert.deepEqual(org.unexpected, []);
});

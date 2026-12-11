'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The guards of dataverse.request on Node: every case of helpers/dataverse-request-guards.js run with the engine required as a host
// requires it, over the in-memory environment port. engine/tests/page-write-ops-bare-v8.test.js runs the same cases in a bare V8
// realm. A hosted case runs under the hosting profile with dataverse.request on (helpers/dataverse-request-guards.js probeEngineApi);
// the registered hosting profile has it on as well, for a host that supplies the environment port and the url service.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngineWithProfile } = require('../../../../../plugins/model-apps/engine/create-with-profile.js');
const registered = require('../../../../../plugins/model-apps/engine/index.js');
const { createMemoryEnvironment } = require('./helpers/memory-environment.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const { ENV, JWT, guardCases, runGuardCase, judgeGuardCase, probeEngineApi } = require('./helpers/dataverse-request-guards.js');

const engineApi = probeEngineApi(registered, createEngineWithProfile, registered.PROFILES);

const hostUrl = (text, base) => JSON.stringify(nodeUrlFacts(text, base));

for (const c of guardCases()) {
  test(`dataverse.request on Node: ${c.id}`, async () => {
    const out = JSON.parse(await runGuardCase(engineApi, createMemoryEnvironment, hostUrl, JSON.stringify(c), ENV, JWT));
    judgeGuardCase(assert, c, out);
  });
}
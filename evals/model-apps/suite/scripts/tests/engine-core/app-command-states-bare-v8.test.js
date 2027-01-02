'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The bare-V8 proof of the engine read operation app.commandStates. It sits here rather than beside the other read operations' proofs
// in engine/tests/write-ops-bare-v8.test.js because its Node side is the entry script scripts/list-command-states.js itself, which
// reaches scripts/host/node/ (through its az client); an engine test may not reach that folder, a plugin test may. The realms are
// the same: the engine bundled from the generated registry (engine/tests/helpers/registered-engine.js) evaluated in the strict
// realm that throws on any Node global (engine/tests/helpers/strict-sdk-realms.js engineRealm).
const test = require('node:test');
const assert = require('node:assert/strict');
const { registeredEngine } = require('../../../engine/tests/helpers/registered-engine.js');
const { engineRealm } = require('../../../engine/tests/helpers/strict-sdk-realms.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');

// The registered hosting profile has these cells 'later' or 'off' (engine/tests/hosted-scope.test.js); the engine here opens them
// (helpers/registered-engine.js hostingOn), so the hosted path a later change enables stays proved: safe diagnostics, the same ports.
const { engineDir } = registeredEngine({ hostingOn: ['app.commandStates'] });

// app.commandStates: its reads are the engine's own (features/commands/command-state-transport.js and command-state-read.js), so the
// proof is at the HTTP: in the bare realm, the engine's HTTP client over a byte transport to the command line's fake environment
// (scripts/tests/helpers/command-state-org.js) is the port, and the GETs that leave it — method, URL, headers, order, count — and the
// answer are set beside the ones scripts/list-command-states.js sends and prints on Node, through the plugin's az client and its
// throwaway SDK, for the same input.
function composeCommands(engineApi, http, outer) {
  const { org, root, token, hostSend, hostUrl } = outer;
  const url = { parse: (text, base) => JSON.parse(hostUrl(String(text), base === undefined ? undefined : String(base))) };
  const client = http.createHttpClient(org, {
    request: (opts) => hostSend(JSON.stringify({ method: opts.method, url: opts.url, headers: opts.headers })).then((text) => JSON.parse(text)),
    getToken: () => token,
    now: () => 0,
    random: () => 0.5,
    sleep: () => Promise.resolve(),
    parseDate: () => NaN,
    dataverseOrigin: (text) => (String(text).replace(/\/+$/, '').toLowerCase() === org ? org : null),
    url,
  });
  const environment = { commandStateGet: (target) => client.get(target), apiUrl: (p) => `${root}${p}` };
  const engineFor = (profile) => engineApi.createEngine({ environment }, { profile, capabilities: ['environment'], diagnostics: profile === 'local' ? 'full' : 'safe', services: { url } });
  return { run: (profile, inputText) => engineFor(profile).run({ op: 'app.commandStates', input: JSON.parse(inputText) }).then((answer) => JSON.stringify(answer)) };
}

test('app.commandStates in a bare V8 host sends the GETs the command line sends and answers what it prints, for the same input', async () => {
  const { listCommandStates } = require('../../../../../../plugins/model-apps/scripts/list-command-states.js');
  const { createCommandStateOrg, commandRow, ORIGIN, APP_ID } = require('../helpers/command-state-org.js');
  const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
  const NOTE = '44444444-4444-4444-8444-444444444444';
  const TICKET = '66666666-6666-4666-8666-666666666666';
  const makeOrg = () => createCommandStateOrg({
    tables: { contoso_note: { metadataId: NOTE }, contoso_ticket: { metadataId: TICKET } },
    rows: [
      commandRow('55555555-5555-4555-8555-555555555555', 'contoso_note', NOTE, { _appmoduleid_value: APP_ID }),
      commandRow('77777777-7777-4777-8777-777777777777', 'contoso_note', NOTE, { location: 1 }),
      commandRow('88888888-8888-4888-8888-888888888888', 'contoso_ticket', TICKET, { hidden: true }),
    ],
  });
  const sent = (org) => org.requests.map(({ method, url, headers }) => ({ method, url, headers: Object.fromEntries(Object.keys(headers).map((h) => [h.toLowerCase(), String(headers[h])]).sort()) }));
  const realms = engineRealm({ root: engineDir, more: { http: 'transport/http-client.js' } });
  for (const args of [{ app: 'contoso_Support' }, { app: 'contoso_Support', entity: 'contoso_note', location: 'HomeTab' }]) {
    const nodeOrg = makeOrg();
    const printed = await listCommandStates(ORIGIN, args, createAzHttpClient(ORIGIN, { getToken: () => 'test-token', request: nodeOrg.request, sleep: async () => {} }));
    const root = /^(https:\/\/[^/]+\/api\/data\/v9\.\d+)\//.exec(nodeOrg.requests[0].url)[1];
    for (const profile of ['local', 'hosting']) {
      const realmOrg = makeOrg();
      const hostSend = (text) => realmOrg.request(JSON.parse(text)).then((answer) => JSON.stringify(answer));
      const hostUrl = (text, base) => JSON.stringify(nodeUrlFacts(text, base));
      const driver = realms.realm.evaluate(`(${composeCommands.toString()})`, { filename: 'command-states-compose.js', owner: 'driver' })(realms.engineApi, realms.http,
        realms.bridge.toInner({ org: ORIGIN, root, token: 'test-token', hostSend, hostUrl }));
      const answer = JSON.parse(await driver.run(profile, JSON.stringify(args)));
      assert.equal(answer.ok, true, JSON.stringify(answer.error));
      assert.deepEqual(sent(realmOrg), sent(nodeOrg), `${profile} ${JSON.stringify(args)}`);
      assert.deepEqual(realmOrg.unexpected, []);
      if (profile === 'local') assert.deepEqual({ ok: true, ...answer.result }, JSON.parse(JSON.stringify(printed)), JSON.stringify(args));
      else assert.deepEqual([answer.result.count, answer.result.commands, answer.result.tables], [printed.count, printed.commands.length, printed.tables.length]);
    }
  }
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), [], 'the run left something behind in the engine realm');
});

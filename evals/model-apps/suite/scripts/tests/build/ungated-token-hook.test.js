'use strict'; // @test area=build layer=root kind=behaviour
// A client made without an explicit admission (every client the command line makes) tells its host's `noteToken` each bearer
// with ONE argument, as it always did, and reads nothing more of the object it was made with: a host that enforces the old
// arity, or a strict Proxy that throws on a lookup it does not serve, keeps working. Three makers are held to that: the
// engine's createHttpClient over a raw host, and the Node adapter host/sdk-http-client.js createAzHttpClient of this plugin
// and of pcf (a byte copy, checked by scripts/validate-plugin-copies.js; run here too, so its own entry is seen working).
//
// The expected lookups below were recorded from the modules as they were before any gate could be given to a client; an
// attempt's credential for a gate goes through a hook only an explicit composition supplies (`noteIssued`), never this one.
const { PLUGIN_ROOT, REPO_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ORG = 'https://contoso.crm.dynamics.com';
const TOKEN = `tok${'x'.repeat(40)}`;
const FRESH = `new${'y'.repeat(40)}`;
const MAKERS = [
  ['engine createHttpClient', path.join(PLUGIN_ROOT, 'engine', 'transport', 'http-client.js'), 'raw'],
  ['model-apps createAzHttpClient', path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'), 'node'],
  ['pcf createAzHttpClient', path.join(REPO_ROOT, 'plugins', 'pcf', 'scripts', 'host', 'sdk-http-client.js'), 'node'],
];
// Every lookup each maker makes on the object it is handed, in order, while it is made and while it sends (one GET, one
// POST, one GET answered 401 and then 200 after a fresh token): recorded from the modules before an admission existed.
const RAW_READS = ['request', 'getToken', 'now', 'random', 'sleep', 'parseDate', 'dataverseOrigin', 'url', 'url', 'dataverseOrigin', 'parseDate', 'url', 'tokenFailureMessage', 'noteToken', 'noteToken', 'toHostBytes', 'getToken', 'request', 'sendOnce', 'workflowEffectGate', 'admitScope', 'judgeAnswer', 'judgeFailure', 'judgeUrls', 'sleep', 'random', 'now', 'throttle'];
const NODE_READS = ['request', 'getToken', 'now', 'random', 'sleep', 'noteToken', 'sendOnce', 'workflowEffectGate', 'admitScope', 'judgeAnswer', 'judgeFailure', 'throttle', 'noteToken', 'noteToken', 'noteToken', 'noteToken'];

function strictHost(base, reads) {
  return new Proxy(base, {
    get: (t, key) => {
      reads.push(String(key));
      return Reflect.get(t, key);
    },
    has: (t, key) => { throw new Error(`the host was asked whether it has ${String(key)}`); },
    ownKeys: () => { throw new Error('the host was asked for its keys'); },
  });
}

async function trace([, file, kind]) {
  const notes = [];
  const reads = [];
  let issued = 0;
  const answers = [{ statusCode: 200, headers: {}, body: '{}' }, { statusCode: 204, headers: {}, body: '' }, { statusCode: 401, headers: {}, body: '' }, { statusCode: 200, headers: {}, body: '{}' }];
  const base = {
    request: async () => answers.shift(),
    getToken: () => (issued++ < 1 ? TOKEN : FRESH),
    now: () => 0,
    random: () => 0,
    sleep: async () => {},
    noteToken: function noteToken(...args) { notes.push({ count: arguments.length, args }); },
  };
  let client;
  if (kind === 'raw') {
    const { parseUrlFacts } = require('../../../../../../plugins/model-apps/scripts/host/contract-host.js');
    const { dataverseOrigin } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-origin.js');
    Object.assign(base, { url: { parse: parseUrlFacts }, parseDate: Date.parse, dataverseOrigin });
    client = require(file).createHttpClient(ORG, strictHost(base, reads));
  } else {
    client = require(file).createAzHttpClient(ORG, strictHost(base, reads));
  }
  await client.get(`${ORG}/api/data/v9.2/accounts`);
  await client.post(`${ORG}/api/data/v9.2/accounts`, {});
  await client.get(`${ORG}/api/data/v9.2/contacts`);
  return { notes, reads };
}

for (const maker of MAKERS) {
  test(`${maker[0]}: an ungated client tells noteToken each bearer with one argument and reads its host as it always did`, { skip: !fs.existsSync(maker[1]) && 'not in this checkout' }, async () => {
    const { notes, reads } = await trace(maker);
    assert.deepEqual(notes, [TOKEN, TOKEN, TOKEN, FRESH].map((t) => ({ count: 1, args: [t] })));
    assert.deepEqual(reads, maker[2] === 'raw' ? RAW_READS : NODE_READS);
  });
}

for (const maker of MAKERS.filter(([, , kind]) => kind === 'node')) {
  test(`${maker[0]}: the options beside its deps may be absent, empty or without a callback, and only a callback that was given is called, once`, { skip: !fs.existsSync(maker[1]) && 'not in this checkout' }, () => {
    const { createAzHttpClient } = require(maker[1]);
    const make = (...options) => createAzHttpClient(ORG, { getToken: () => TOKEN, request: async () => ({ statusCode: 200, headers: {}, body: '{}' }) }, ...options);
    for (const options of [[], [undefined], [null], [{}], [{ beginSignIn: undefined }], [{ beginSignIn: null }]]) assert.equal(typeof make(...options).get, 'function', JSON.stringify(options));
    let begun = 0;
    make({ beginSignIn: () => { begun += 1; } });
    assert.equal(begun, 1);
  });
}
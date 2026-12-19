'use strict';
// The bridge recorder and the run wiring the host-signed read tests share (host-signed-reads.test.js, host-signed-signer.test.js):
// a host-signing port that keeps every value the engine hands across to the host and every value handed back, the engine-signed
// control, and a session root over the engine's own run transport with a stand-in SDK. A TEST HELPER: Node is allowed here.

const assert = require('node:assert/strict');
const { composeHost } = require('../../../../../../plugins/model-apps/engine/ports/capabilities.js');
const { createSessionRoot } = require('../../../../../../plugins/model-apps/engine/gates/session-root.js');
const { createRunTransport } = require('../../../../../../plugins/model-apps/engine/transport/run-transport.js');
const ORIGIN = 'https://contoso.crm.dynamics.com';
const APPS = '/api/data/v9.2/appmodules';
const ENGINE_TOKEN = 'host-signed-reads-engine-placeholder-0123456789';
const ISSUANCE = Object.freeze({ issuanceId: 'issuance-0001', tenant: 'tenant-placeholder', subject: 'subject-placeholder', organisation: ORIGIN, audience: ORIGIN, generation: 'generation-1' });
const ATTESTED = Object.freeze({ issuanceId: 'issuance-0001', generation: 'generation-1', tenant: 'tenant-placeholder', subject: 'subject-placeholder', audience: ORIGIN });
const READ_HEADERS = ['Accept', 'OData-MaxVersion', 'OData-Version'];
const refusal = (code, message) => Object.assign(new Error(message), { code });
const FACTS = Object.freeze({ input: 'none', profile: 'hosting', localRecordFeatures: false });
const APP = Object.freeze({ name: 'app', role: 'scratch', purpose: 'scratch' });
const declare = () => ({ operation: 'app.read', facts: { ...FACTS }, families: [APP] });
const bytes = (text) => new Uint8Array(Buffer.from(text, 'utf8'));
const reply = (status, over = {}) => ({ kind: 'reply', status, headers: { 'content-type': ['application/json'] }, body: bytes('{"value":[]}'), attestation: { ...ATTESTED }, ...over });
// The same answer as an engine-signing host gives it: no attestation.
const unattested = (status) => { const answer = reply(status); delete answer.attestation; return answer; };

// THE BRIDGE RECORDER: a host-signing port. `answers` are taken in order, each an outcome or a function of the call.
function signingPort(answers, { issuance = ISSUANCE, audiences = ['dataverse'], credentials = 'host', extra = {} } = {}) {
  const bridge = [];
  const physical = [];
  const port = {
    credentials, audiences, idleTimeout: false, ...(issuance === null ? {} : { issuance: { ...issuance } }), ...extra,
    send(call) {
      bridge.push({ to: 'host', value: call });
      const next = answers.length > 1 ? answers.shift() : answers[0];
      const outcome = typeof next === 'function' ? next(call) : next;
      if (outcome.kind !== 'not-sent') physical.push(call);
      bridge.push({ to: 'engine', value: outcome });
      return Promise.resolve(outcome);
    },
  };
  return { port, bridge, physical, calls: () => bridge.filter((b) => b.to === 'host').map((b) => b.value) };
}
// The same, for the engine's own signing: the control every hosted count is compared with.
function enginePort(answers) {
  const recorded = signingPort(answers, { issuance: null, credentials: 'engine', extra: { tokens: { identity: () => 'profile-placeholder', read: () => ({ token: ENGINE_TOKEN, expiresOn: Date.UTC(2100, 0, 1), identity: 'profile-placeholder' }) } } });
  return recorded;
}

function partsOver(host, port, overrides = {}) {
  return {
    http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
    target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024, hosted: true,
    ...(port.credentials === 'engine' ? { getToken: () => ENGINE_TOKEN } : {}),
    ...overrides,
  };
}

// The stand-in SDK: one read, `queryRecords(set, options)`, through the client the root hands it; it answers what the client
// answered, and throws a failed answer as a service SDK does, its body in the message.
function sdkFactory() {
  const create = async ({ httpClient, instanceUrl }) => {
    const build = (client) => ({
      queryRecords: async (set, options) => {
        const answer = await client.get(/^https?:/.test(set) ? set : `${instanceUrl}${APPS.replace('appmodules', set)}`, options);
        if (answer.status >= 400) throw new Error(`The service answered ${answer.status}: ${typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.data)}`);
        return answer;
      },
      fetchArtifact: async () => ({}),
      resolveArtifact: async () => ({}),
      fetchArtifactList: async () => [],
      fetchEntityMetadata: async () => ({}),
      getSolution: async () => ({}),
      dataverse: { get: (path, options) => client.get(`${instanceUrl}${path}`, options), getAbsolute: (url) => client.get(url), apiUrl: (path) => `${instanceUrl}/api/data/v9.2/${path}` },
      async initWorkspace() {},
    });
    return { ...build(httpClient), dispose() {}, withTransport(wrap) { return build(wrap(httpClient)); } };
  };
  return { create };
}

// `wrap` stands between the transport and the root (the image-judgement case spies on the session's settings through it);
// `rootParts` are the root's own (the teardown session's `operation`).
function rootOver(host, recorded, overrides = {}, wrap = (made) => made, rootParts = {}) {
  const transport = wrap(createRunTransport(partsOver(host, recorded.port, overrides)));
  const root = createSessionRoot({
    storage: host.ports.storage, transport, createSession: sdkFactory().create, cancel: host.ports.cancel, clock: host.ports.clock,
    makeError: refusal, drainMs: 1000, profile: 'hosting', offers: [...composeHost({ ...host.ports, http: recorded.port }).offers, { capability: 'sdk' }], ...rootParts,
  });
  return { root, transport };
}
const read = (root, set = 'appmodules', options) => root.run(declare(), (sessions) => sessions.app.queryRecords(set, options));
// A read whose retries wait on the memory host's clock, which moves only when the test moves it: advanced until the read settles.
async function readWaiting(host, root, set, options) {
  let settled = false;
  const pending = read(root, set, options).finally(() => { settled = true; });
  for (let turns = 0; !settled && turns < 200; turns += 1) await host.time.advance(1000);
  assert.ok(settled, 'the read settled');
  return pending;
}
const headerPairs = (call) => call.headers.map(([name, value]) => `${name}: ${value}`);
const hasAuthorization = (call) => call.headers.some(([name]) => name.toLowerCase() === 'authorization');

module.exports = {
  ORIGIN, APPS, ENGINE_TOKEN, ISSUANCE, ATTESTED, READ_HEADERS, refusal, FACTS, APP, declare, bytes, reply, unattested,
  signingPort, enginePort, partsOver, sdkFactory, rootOver, read, readWaiting, headerPairs, hasAuthorization,
};

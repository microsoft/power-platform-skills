'use strict';
// The public entry's hosted engine over ports a test makes, for the operations a hosted engine runs natively: shared by their tests
// (scripts/tests/build/data-plan-live.test.js, engine/tests/app-list-hosted.test.js).
//
// The ports of one hosted run, written to run in either realm: `sendOut(callText)` answers `{ status, headers, body: [bytes] }` as text.
// `signed`: the host signs each read itself, for one issuance, and the run is handed no token. `app`: the app the host opened the run for, by its unique name or as
// { uniqueName, appId }; null for none.
function composePorts(E, sdkCore, sendOut, signed) {
  'use strict';
  let next = 1;
  const listeners = [];
  const state = { cancelled: false };
  const freeze = Object.freeze;
  const org = 'https://contoso.crm.dynamics.com';
  const issued = { issuanceId: 'issuance-1', generation: 'generation-1', tenant: 'tenant-placeholder', subject: 'subject-placeholder', audience: org };
  const ports = {
    cancel: freeze({
      isCancelled: () => state.cancelled,
      subscribe: (fn) => { listeners.push(fn); return () => { const at = listeners.indexOf(fn); if (at >= 0) listeners.splice(at, 1); }; },
    }),
    clock: freeze({ now: () => 1000, sleep: () => Promise.resolve({ kind: 'elapsed' }) }),
    entropy: freeze({
      uuid: () => `00000000-0000-4000-8000-${String(next++).padStart(12, '0')}`,
      bytes: (n) => { const out = new Uint8Array(n); for (let i = 0; i < n; i += 1) out[i] = (next++ * 37) % 256; return out; },
    }),
    url: E.createEngineUrl(),
    sdk: freeze({ core: sdkCore, attestation: freeze({ sha256: '0'.repeat(64), byteLength: 1 }) }),
    http: freeze({
      audiences: freeze(['dataverse']), idleTimeout: false,
      ...(signed ? { credentials: 'host', issuance: { ...issued, organisation: org } }
        : { credentials: 'engine', tokens: freeze({ identity: () => 'maker', read: () => ({ token: 'plan-token-0123456789abcdef', expiresOn: 9000000, identity: 'maker' }) }) }),
      send: (call) => sendOut(JSON.stringify({ method: call.method, url: call.url, body: call.body === undefined || call.body === null ? null : 'a body' })).then((text) => {
        const answer = JSON.parse(text);
        return { kind: 'reply', status: answer.status, headers: answer.headers, body: Uint8Array.from(answer.body), ...(signed ? { attestation: { ...issued } } : {}) };
      }),
    }),
  };
  return {
    cancel() { state.cancelled = true; for (const fn of [...listeners]) fn(); },
    run(op, inputText, app, hooksText) {
      const engine = E.createEngine({ profile: 'hosting', url: E.createEngineUrl(), pluginVersion: '99.0.0' });
      const invocation = { ports, target: org, deadlineMs: 10000000, maxResponseBytes: 4000000, ...(app === null ? {} : { app: typeof app === 'string' ? { uniqueName: app } : app }) };
      return engine.run({ op, input: JSON.parse(inputText) }, { ...JSON.parse(hooksText), invocation }).then((answer) => JSON.stringify(answer));
    },
  };
}

module.exports = { composePorts };

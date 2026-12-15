'use strict';
// The fixtures of the dispatch facets (engine/gates/dispatch-facets.js) on the engine's own parts only: the dispatch kit, a
// dashboard create's form and its receipt, a publish body, a fake store of the attempt records and a permit. The engine's
// tests build their runs on these, so none of them reaches a Node adapter (scripts/host/node) or a library module
// (scripts/lib) for a fixture. scripts/tests/helpers/gate-pairs-dispatch.js re-exports the same fixtures for the pairs it
// drives against the ambient route, so both sides of a pair read one definition.
//
// D_KIT (engine/gates/dispatch-facets.js checkDispatchKit) holds the answer rules of engine/managed/dashboard-create-answers.js
// bound to the engine's own SHA-256 and UTF-8 decoding and to an absolute URL's pathname read by helpers/node-url-facts.js —
// the same rules the library binds to Node's (scripts/host/dashboard-create-answers.js). Which bodies are bytes the rules
// decide themselves (any Uint8Array, of any realm), so a body that crossed a realm bridge needs no conversion.

const { createDashboardCreateAnswers } = require('../../../../../../plugins/model-apps/engine/managed/dashboard-create-answers.js');
const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/canonical.js');
const { sha256Hex } = require('../../../../../../plugins/model-apps/engine/support/sha256.js');
const { decodeUtf8, UTF8_MODES } = require('../../../../../../plugins/model-apps/engine/support/utf8.js');
const { nodeUrlFacts } = require('./node-url-facts.js');

const ORG = 'https://contoso.crm.dynamics.com';
const API = `${ORG}/api/data/v9.2`;

// As `new URL(text).pathname` answers it: a relative or malformed text is refused, never read as a path.
function absolutePathname(text) {
  const facts = nodeUrlFacts(String(text));
  if (!facts) throw new TypeError('not an absolute URL');
  return facts.pathname;
}
const answers = createDashboardCreateAnswers({ sha256Hex, bytesText: (bytes) => decodeUtf8(bytes, UTF8_MODES.REPLACE), absolutePathname });
const D_KIT = Object.freeze({
  createAnswered: (res, rootId) => answers.createAnswered(res, rootId),
  notStartedAnswer: (req, res, receipt) => answers.notStartedAnswer({ method: req.method, url: req.url, headers: req.headers, body: req.body }, res, receipt),
});

// The canonical body's SHA-256, as a receipt records the create it owns.
const sha256Of = (body) => sha256Hex(canonicalJson(body));

const ROOT = '0b7c5e3a-1d2f-4a6b-9c8d-7e6f5a4b3c2d';
const FORM = Object.freeze({ formid: ROOT, name: 'Declared Dashboard', type: 0, objecttypecode: 'none', formxml: '<form/>' });
const FORMS = `${API}/systemforms`;
const PUBLISH = `${API}/PublishXml`;
const DASHBOARD = '55555555-5555-4555-8555-555555555555';
// A PublishXml body naming `tables` (and `dashboards`), as the SDK sends one.
const publishOf = (tables, dashboards = []) => ({
  ParameterXml: `<importexportxml>${tables.length ? `<entities>${tables.map((t) => `<entity>${t}</entity>`).join('')}</entities>` : ''}${dashboards.length ? `<dashboards>${dashboards.map((d) => `<dashboard>${d}</dashboard>`).join('')}</dashboards>` : ''}</importexportxml>`,
});
// `role`: the connection the receipt is issued for, which the explicit side binds it to (the ambient side reads none).
const receiptOf = (store, over = {}) => ({ store, token: 'attempt-1', sendEpoch: 1, rootId: ROOT, bodySha256: sha256Of(FORM), role: 'dataverse', ...over });

/**
 * A store of the attempt records, writing every note to `trace`. `fail`: { method: message } throws on that note;
 * `hold`: { method: (label) => promise } answers that promise instead (a store over a remote records port: the note is
 * recorded when it settles); `odd`: { method: value } answers that value; `tokens` 'fresh' answers a new dispatch token
 * on every receipt dispatch note (the store minting one per send, not one per epoch).
 */
function fakeStore(trace, { fail = {}, hold = {}, odd = {}, tokens = 'same' } = {}) {
  let n = 0;
  const note = (name, label, value) => {
    trace.push(`note ${label}`);
    if (fail[name]) throw new Error(fail[name]);
    if (Object.prototype.hasOwnProperty.call(odd, name)) return odd[name];
    if (hold[name]) return hold[name](label).then(() => { trace.push(`noted ${label}`); return value; });
    return value;
  };
  return {
    noteAttemptDispatch: (token) => note('noteAttemptDispatch', `dispatch ${token}`, undefined),
    noteAttemptNotStarted: (token) => note('noteAttemptNotStarted', `not-started ${token}`, undefined),
    holdEpoch: (token, epoch, handOff) => handOff(),
    noteDashboardCreateDispatch: (token, { sendEpoch }) => note('noteDashboardCreateDispatch', `receipt-dispatch ${token}`,
      { dispatchToken: tokens === 'fresh' ? `dt-${++n}` : `dt-${sendEpoch}` }),
    noteDashboardCreateAnswer: (token, { dispatchToken }) => note('noteDashboardCreateAnswer', `receipt-answer ${token} ${dispatchToken}`, undefined),
  };
}

// A permit's arguments, its callbacks written to `trace`; `onDispatch` throws `throwOnDispatch` when given. `role` as in
// receiptOf.
const permitOf = (trace, token, scope, { throwOnDispatch = null, onRefused = null, role = 'dataverse' } = {}) => ({
  token,
  scope,
  role,
  onDispatch: () => { trace.push('permit dispatch'); if (throwOnDispatch) throw new Error(throwOnDispatch); },
  onWithheld: () => trace.push('permit withheld'),
  onRefused: onRefused || (() => trace.push('permit refused')),
});

module.exports = { ORG, API, D_KIT, sha256Of, ROOT, FORM, FORMS, PUBLISH, DASHBOARD, publishOf, receiptOf, fakeStore, permitOf };

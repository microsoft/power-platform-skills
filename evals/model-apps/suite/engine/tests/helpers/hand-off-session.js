'use strict';
// The logging session of the hand-off order pins (scripts/tests/gates/hand-off-order.test.js and its managed create half,
// scripts/tests/gates/hand-off-order-managed-create.test.js): the helpers whose calls are the port call's forms — request-form.js
// `requestHeaders`, `requestTarget` and utf8.js `encodeUtf8` — are wrapped to log BEFORE any module that reads them is
// loaded, so every module's own binding of them is the logging one. Require this module first in a test file (each test file
// runs in a process of its own), before anything that loads the transport.

const log = [];
const utf8 = require('../../../../../../plugins/model-apps/engine/support/utf8.js');
const form = require('../../../../../../plugins/model-apps/engine/transport/request-form.js');
for (const [mod, name, as] of [[utf8, 'encodeUtf8', 'encode'], [form, 'requestHeaders', 'headers'], [form, 'requestTarget', 'target']]) {
  const real = mod[name];
  mod[name] = function logged(...args) { log.push(as); return Reflect.apply(real, this, args); };
}

const { createMemoryHost } = require('./memory-host.js');
const { createRunTransport } = require('../../../../../../plugins/model-apps/engine/transport/run-transport.js');
const { createGateRun } = require('../../../../../../plugins/model-apps/engine/gates/gate-run.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const TOKEN = 'hand-off-order-token-0123456789';
const APPS = '/api/data/v9.2/appmodules';
const ROW = '/api/data/v9.2/accounts(11111111-1111-4111-8111-111111111111)';
const FORMS = '/api/data/v9.2/systemforms';
const FORM_ID = '22222222-2222-4222-8222-222222222222';
const refusal = (code, message) => Object.assign(new Error(message), { code });

function gatedSession(host, { admitSend = () => { log.push('policy'); }, observer = () => { log.push('observer'); }, pinned = null, barrier = null, managedCreate = null } = {}) {
  const http = { ...host.ports.http, send: (call) => { log.push('port'); return host.ports.http.send(call); } };
  const run = createRunTransport({
    http, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    getToken: (origin, options) => (options && options.fresh ? `${TOKEN}-fresh` : TOKEN),
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
    target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
    onDispatch: [observer],
  });
  const gateRun = createGateRun({ issue: run.claimGateIssuer(), managedCreate });
  if (pinned) gateRun.bindPinBarrier({ pinScreen: () => pinned, pinCreate: () => ({ release() {} }), publishScreen: () => ({ watch() { return { open: false }; } }) });
  if (barrier) gateRun.bindPinBarrier(barrier);
  const session = run.openSession({ admitSend, report: () => {}, gate: gateRun.connection('dataverse') });
  return { session, gateRun, root: gateRun.views({ clients: { dataverse: session.client } }) };
}

module.exports = { log, gatedSession, refusal, ORIGIN, TOKEN, APPS, ROW, FORMS, FORM_ID, createMemoryHost };
